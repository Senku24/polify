import type { Env } from "@polify/config";
import { prisma, Prisma, type Tx } from "@polify/db";
import {
  ProviderUnavailableError,
  type Effort,
  type LlmProvider,
  type SearchDocument,
  type SearchProvider,
} from "@polify/providers";
import { enqueue } from "@polify/queue";
import { blockData, STAGES, transition } from "../requests";
import { cacheWindowMs, findCachedForecast, forecastCacheKey } from "./cache";
import { authorityDomains, keywords, selectEvidence, type EvidenceItem } from "./evidence";
import {
  FORECAST_PROMPT_VERSION,
  ForecastInvalidError,
  generateForecast,
  insufficientEvidence,
  type ValidatedForecast,
} from "./forecast";
import { buildQueries } from "./queries";

export interface ResearchSettings {
  model: string;
  effort: Effort;
  maxSources: number;
  minSources: number;
  spendCapUsd: number;
  cacheMaxMin: number;
  /** Results requested per search query. */
  perQuery?: number;
}

export interface ResearchContext {
  providers: { forecast: LlmProvider | null; search: SearchProvider | null; missing: string[] };
  settings: ResearchSettings;
  attempt: number;
  maxAttempts: number;
  jobId?: string;
  now?: () => Date;
}

export interface ResearchJobPayload {
  requestId: string;
  version: number;
  /** Refresh: ignore cached forecasts and research with a new cutoff. */
  fresh?: boolean;
}

class StaleTransition extends Error {}

/** Share of the per-job budget that searching may use; the rest is reserved for the forecast. */
const SEARCH_BUDGET_SHARE = 0.3;

async function recordCall(
  data: { provider: string; operation: string; latencyMs: number; costUsd: number; ok: boolean; errorCode?: string | null },
  ids: { jobId?: string; requestId: string },
) {
  // Operational metrics only: never the query text, prompt or user input.
  await prisma.providerCall.create({
    data: { ...data, costUsd: new Prisma.Decimal(data.costUsd.toFixed(6)), errorCode: data.errorCode ?? null, jobId: ids.jobId ?? null, requestId: ids.requestId },
  });
}

async function setStage(requestId: string, version: number, stage: string) {
  await prisma.analysisRequest.updateMany({ where: { id: requestId, version }, data: { stage } });
}

async function persistForecast(
  tx: Tx,
  input: {
    marketId: string;
    ruleVersionId: string;
    cutoff: Date;
    modelId: string;
    cacheKey: string;
    costUsd: number;
    queries: string[];
    forecast: ValidatedForecast;
    evidence: EvidenceItem[];
  },
): Promise<string> {
  const f = input.forecast;
  const row = await tx.forecast.create({
    data: {
      marketId: input.marketId,
      ruleVersionId: input.ruleVersionId,
      evidenceCutoff: input.cutoff,
      modelId: input.modelId,
      promptVersion: FORECAST_PROMPT_VERSION,
      pYes: f.pYes,
      pLow: f.pLow,
      pHigh: f.pHigh,
      abstainReason: f.abstainReason,
      rationale: f.rationale,
      contraryEvidence: f.contraryEvidence,
      missingInfo: f.missingInfo,
      evidenceQuality: f.evidenceQuality,
      citationFailures: f.citationFailures,
      costUsd: new Prisma.Decimal(input.costUsd.toFixed(6)),
      cacheKey: input.cacheKey,
      queries: input.queries,
    },
  });
  if (input.evidence.length) {
    await tx.evidence.createMany({
      data: input.evidence.map((e) => ({ forecastId: row.id, ...e })),
    });
  }
  const evidenceRows = await tx.evidence.findMany({ where: { forecastId: row.id }, select: { id: true, sourceId: true } });
  const idOf = new Map(evidenceRows.map((e) => [e.sourceId, e.id]));
  for (const claim of f.claims) {
    await tx.claim.create({
      data: {
        forecastId: row.id,
        text: claim.text,
        stance: claim.stance,
        flagged: claim.flagged,
        links: { create: claim.evidenceIds.flatMap((sid) => (idOf.has(sid) ? [{ evidenceId: idOf.get(sid)! }] : [])) },
      },
    });
  }
  return row.id;
}

async function handOffToPricing(tx: Tx, requestId: string, version: number, forecastId: string) {
  const next = await transition(tx, requestId, version, { state: "pricing", stage: STAGES.pricing });
  if (next === null) throw new StaleTransition();
  await enqueue(tx, { kind: "analysis.price", payload: { requestId, version: next, forecastId }, dedupeKey: `price:${requestId}:v${next}` });
}

/** Run every query, tolerating individual transient failures as long as some succeed. */
async function searchAll(
  search: SearchProvider,
  queries: string[],
  budgetUsd: number,
  perQuery: number,
  ids: { jobId?: string; requestId: string },
): Promise<{ documents: SearchDocument[]; costUsd: number; issued: string[] }> {
  const documents: SearchDocument[] = [];
  const issued: string[] = [];
  let costUsd = 0;
  let lastError: ProviderUnavailableError | null = null;
  for (const query of queries) {
    if (issued.length > 0 && costUsd >= budgetUsd) break;
    issued.push(query);
    try {
      const res = await search.search({ query, limit: perQuery });
      costUsd += res.costUsd;
      documents.push(...res.documents);
      await recordCall({ provider: search.name, operation: "search", latencyMs: res.latencyMs, costUsd: res.costUsd, ok: true }, ids);
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) throw error;
      await recordCall({ provider: search.name, operation: "search", latencyMs: 0, costUsd: 0, ok: false, errorCode: error.transient ? "transient" : "rejected" }, ids);
      if (!error.transient) throw error;
      lastError = error;
    }
  }
  if (documents.length === 0 && lastError) throw lastError;
  return { documents, costUsd, issued };
}

/**
 * Worker step: gather dated evidence and produce a validated forecast for the
 * frozen contract, then hand off to pricing in the same transaction. A recent
 * forecast for the same contract, rules, model and prompt is reused.
 */
export async function runResearch(payload: ResearchJobPayload, ctx: ResearchContext): Promise<void> {
  const now = ctx.now ?? (() => new Date());
  const r = await prisma.analysisRequest.findUnique({
    where: { id: payload.requestId },
    include: { selectedMarket: true, ruleVersion: true },
  });
  if (!r || r.state !== "researching" || r.version !== payload.version) return; // stale or duplicate job
  if (!r.selectedMarket || !r.ruleVersion) throw new Error(`request ${r.id} is researching without frozen rules`);
  const market = r.selectedMarket;
  const rules = r.ruleVersion;
  const ids = { jobId: ctx.jobId, requestId: r.id };
  const { forecast: llm, search } = ctx.providers;
  const s = ctx.settings;

  if (!llm || !search) {
    await transition(prisma, r.id, r.version, blockData("provider_unavailable", `Research isn't configured on this server (missing ${ctx.providers.missing.join(", ")}).`));
    return;
  }

  try {
    const cacheKey = forecastCacheKey(market.id, rules.ruleHash, s.model, FORECAST_PROMPT_VERSION);
    if (!payload.fresh) {
      const cached = await findCachedForecast(prisma, cacheKey, now(), cacheWindowMs(now(), market.deadline, s.cacheMaxMin));
      if (cached) {
        await setStage(r.id, r.version, STAGES.reusing);
        await prisma.$transaction((tx) => handOffToPricing(tx, r.id, r.version, cached.id));
        return;
      }
    }

    const cutoff = now();
    await setStage(r.id, r.version, STAGES.searching);
    const queries = buildQueries(
      { question: market.question, outcomeLabel: market.outcomeLabel, deadline: market.deadline, settlementAuthority: rules.settlementAuthority, rulesText: rules.ruleText },
      cutoff,
    );
    const found = await searchAll(search, queries, s.spendCapUsd * SEARCH_BUDGET_SHARE, s.perQuery ?? 6, ids);

    await setStage(r.id, r.version, STAGES.reading);
    const terms = keywords(`${market.question} ${market.outcomeLabel ?? ""}`, 12);
    const selection = selectEvidence(found.documents, {
      cutoff,
      terms,
      authority: authorityDomains(rules.settlementAuthority, rules.ruleText),
      max: s.maxSources,
    });

    let forecast: ValidatedForecast;
    let modelId = s.model;
    let llmCost = 0;
    if (selection.items.length < s.minSources) {
      forecast = insufficientEvidence(selection.items.length, s.minSources);
    } else {
      await setStage(r.id, r.version, STAGES.forecasting);
      try {
        const run = await generateForecast(
          {
            question: market.question,
            outcomeLabel: market.outcomeLabel,
            yesLabel: market.yesLabel,
            noLabel: market.noLabel,
            venue: market.venue,
            deadline: market.deadline,
            timezone: market.timezone,
            rulesText: rules.ruleText,
            ruleHash: rules.ruleHash,
            settlementAuthority: rules.settlementAuthority,
            cutoff,
            evidence: selection.items,
          },
          {
            llm,
            model: s.model,
            effort: s.effort,
            canAffordRepair: (spent) => found.costUsd + 2 * spent <= s.spendCapUsd,
          },
        );
        for (const c of run.calls) await recordCall({ provider: llm.name, operation: "forecast", ...c }, ids);
        forecast = run.forecast;
        modelId = run.modelId;
        llmCost = run.usage.costUsd;
      } catch (error) {
        if (error instanceof ProviderUnavailableError) {
          await recordCall({ provider: llm.name, operation: "forecast", latencyMs: 0, costUsd: 0, ok: false, errorCode: error.transient ? "transient" : "rejected" }, ids);
        }
        throw error;
      }
    }

    await prisma.$transaction(async (tx) => {
      const forecastId = await persistForecast(tx, {
        marketId: market.id,
        ruleVersionId: rules.id,
        cutoff,
        modelId,
        cacheKey,
        costUsd: found.costUsd + llmCost,
        queries: found.issued,
        forecast,
        evidence: selection.items,
      });
      await handOffToPricing(tx, r.id, r.version, forecastId);
    });
  } catch (error) {
    if (error instanceof StaleTransition) return;
    const lastAttempt = ctx.attempt >= ctx.maxAttempts;
    if (error instanceof ProviderUnavailableError) {
      if (error.transient && !lastAttempt) {
        await setStage(r.id, r.version, STAGES.researchRetry);
        throw error;
      }
      // Operators need the provider's reason (billing, credentials, bad request); users get the generic message.
      console.error(JSON.stringify({ level: "error", msg: "research blocked by provider", requestId: r.id, provider: error.provider, transient: error.transient, detail: error.message }));
      const message = error.transient
        ? "The research provider isn't responding right now. Try again shortly."
        : "The research provider rejected the request. Check the server's provider configuration, then retry.";
      await transition(prisma, r.id, r.version, blockData("provider_unavailable", message));
      return;
    }
    if (!lastAttempt) throw error;
    const message =
      error instanceof ForecastInvalidError
        ? "The forecast didn't pass validation after a repair attempt. Try again."
        : "Research stopped due to an unexpected error. Try again.";
    await transition(prisma, r.id, r.version, blockData("internal", message, "failed"));
  }
}

export function researchSettingsFromEnv(env: Env): ResearchSettings {
  return {
    model: env.LLM_FORECAST_MODEL,
    effort: env.LLM_FORECAST_EFFORT,
    maxSources: env.RESEARCH_MAX_SOURCES,
    minSources: env.RESEARCH_MIN_SOURCES,
    spendCapUsd: Number(env.RESEARCH_SPEND_CAP_USD),
    cacheMaxMin: env.FORECAST_CACHE_MAX_MIN,
  };
}
