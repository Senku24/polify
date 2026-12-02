import { VenueUnavailableError, type AdapterRegistry, type VenueMarket, type VenueRules } from "@polify/adapters";
import type { Env } from "@polify/config";
import { prisma, Prisma, type Forecast, type Market, type ReportRevision, type Tx } from "@polify/db";
import { decide, type DecisionResult, type ForecastInput, type Policy } from "@polify/domain";
import { enqueue } from "@polify/queue";
import type { FeeSchedule, NormalizedBook, SideBreakdown } from "@polify/schemas";
import { freezeRules, ruleHash, toVenueMarket } from "./markets";
import { blockData, STAGES, transition } from "./requests";

export interface MarketSnapshot {
  rules: VenueRules;
  book: NormalizedBook;
  fees: FeeSchedule;
}

/** Fresh rules, book and fee schedule, fetched together right before a decision. */
export async function fetchSnapshot(adapters: AdapterRegistry, market: VenueMarket): Promise<MarketSnapshot> {
  const adapter = adapters[market.venue];
  const [rules, book, fees] = await Promise.all([adapter.getRules(market), adapter.getBook(market), adapter.getFees(market)]);
  return { rules, book, fees };
}

/** Stored forecast → decision input. Always built from persisted values so replays match exactly. */
export function forecastInput(f: Pick<Forecast, "pYes" | "pLow" | "pHigh" | "abstainReason">): ForecastInput {
  if (f.pYes === null || f.pLow === null || f.pHigh === null) {
    return { abstained: true, reason: f.abstainReason ?? "abstained" };
  }
  return { abstained: false, pYes: f.pYes.toString(), low: f.pLow.toString(), high: f.pHigh.toString() };
}

/** Research-only result when prices couldn't be read: probabilities shown, no entry evaluated. */
export function researchOnlyResult(f: Pick<Forecast, "pYes" | "pLow" | "pHigh">): DecisionResult {
  const side = (s: "YES" | "NO"): SideBreakdown => {
    const p = f.pYes === null ? null : s === "YES" ? f.pYes : new Prisma.Decimal(1).sub(f.pYes);
    const low = f.pYes === null ? null : s === "YES" ? f.pLow : new Prisma.Decimal(1).sub(f.pHigh!);
    return {
      side: s,
      probability: p === null ? null : p.toString(),
      lowProbability: low === null ? null : low.toString(),
      filled: "0",
      entry: null,
      totalFees: null,
      cost: null,
      cashCost: null,
      pointEdge: null,
      conservativeEdge: null,
      maxQualifyingPrice: null,
      reasons: ["pricing_unavailable"],
    };
  };
  return { verdict: "RESEARCH_ONLY", sides: [side("YES"), side("NO")], reasons: ["pricing_unavailable"], chosen: null };
}

export interface WriteRevisionInput {
  requestId: string;
  forecast: Forecast;
  market: Market;
  snapshot: { book: NormalizedBook; fees: FeeSchedule; status: VenueRules["status"] } | null;
  quantity: number;
  policy: Policy;
  decidedAt: Date;
  repriceKey?: string;
}

/**
 * Persist the quote inputs and the decision as the next immutable revision.
 * Every number in the revision is derived from rows written here.
 */
export async function writeRevision(tx: Tx, input: WriteRevisionInput): Promise<ReportRevision> {
  let quoteId: string | null = null;
  let result: DecisionResult;
  if (input.snapshot) {
    const { book, fees, status } = input.snapshot;
    const quote = await tx.quoteSnapshot.create({
      data: {
        marketId: input.market.id,
        observedAt: new Date(book.observedAt),
        venueTime: book.venueTime ? new Date(book.venueTime) : null,
        status,
        book: book as unknown as Prisma.InputJsonValue,
        fees: fees as unknown as Prisma.InputJsonValue,
      },
    });
    quoteId = quote.id;
    result = decide({
      forecast: forecastInput(input.forecast),
      book,
      fees,
      quantity: input.quantity,
      marketStatus: status,
      policy: input.policy,
      now: input.decidedAt,
    });
    if (status !== input.market.status) await tx.market.update({ where: { id: input.market.id }, data: { status } });
  } else {
    result = researchOnlyResult(input.forecast);
  }
  const last = await tx.reportRevision.aggregate({ where: { requestId: input.requestId }, _max: { revision: true } });
  return tx.reportRevision.create({
    data: {
      requestId: input.requestId,
      revision: (last._max.revision ?? 0) + 1,
      forecastId: input.forecast.id,
      quoteId,
      quantity: input.quantity,
      policyVersion: input.policy.version,
      policy: input.policy as unknown as Prisma.InputJsonValue,
      verdict: result.verdict,
      sides: result.sides as unknown as Prisma.InputJsonValue,
      reasons: result.reasons,
      repriceKey: input.repriceKey ?? null,
      decidedAt: input.decidedAt,
    },
  });
}

export interface PricingContext {
  adapters: AdapterRegistry;
  policy: Policy;
  attempt: number;
  maxAttempts: number;
  /** Rules-change re-research passes allowed before blocking. */
  maxResearchCycles?: number;
  now?: () => Date;
}

export interface PriceJobPayload {
  requestId: string;
  version: number;
  forecastId: string;
}

class StaleTransition extends Error {}

/**
 * Worker step: re-check rules and status, read a fresh book and fee schedule,
 * decide, and publish the revision and the `ready` state in one transaction.
 * Changed rules invalidate the forecast and send the request back to research.
 */
export async function runPrice(payload: PriceJobPayload, ctx: PricingContext): Promise<void> {
  const now = ctx.now ?? (() => new Date());
  const r = await prisma.analysisRequest.findUnique({
    where: { id: payload.requestId },
    include: { selectedMarket: true, ruleVersion: true },
  });
  if (!r || r.state !== "pricing" || r.version !== payload.version) return;
  if (!r.selectedMarket || !r.ruleVersion) throw new Error(`request ${r.id} is pricing without frozen rules`);
  const market = r.selectedMarket;
  const forecast = await prisma.forecast.findUniqueOrThrow({ where: { id: payload.forecastId } });

  let snapshot: MarketSnapshot | null = null;
  try {
    snapshot = await fetchSnapshot(ctx.adapters, toVenueMarket(market));
  } catch (error) {
    if (!(error instanceof VenueUnavailableError)) throw error;
    if (error.transient && ctx.attempt < ctx.maxAttempts) {
      await prisma.analysisRequest.updateMany({ where: { id: r.id, version: r.version }, data: { stage: STAGES.venueRetry } });
      throw error;
    }
    // Price service down: publish the research with pricing marked unavailable; reprice can retry later.
  }

  try {
    if (snapshot && ruleHash(snapshot.rules) !== r.ruleVersion.ruleHash) {
      const rules = snapshot.rules;
      if (r.researchCycles >= (ctx.maxResearchCycles ?? 2)) {
        await transition(prisma, r.id, r.version, blockData("rules_changed", "The market's resolution rules keep changing. Try again once they settle."));
        return;
      }
      await prisma.$transaction(async (tx) => {
        const rv = await freezeRules(tx, market.id, rules);
        const next = await transition(tx, r.id, r.version, {
          state: "researching",
          stage: STAGES.rulesChanged,
          ruleVersionId: rv.id,
          researchCycles: r.researchCycles + 1,
        });
        if (next === null) throw new StaleTransition();
        await enqueue(tx, { kind: "analysis.research", payload: { requestId: r.id, version: next, fresh: true }, dedupeKey: `research:${r.id}:v${next}` });
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await writeRevision(tx, {
        requestId: r.id,
        forecast,
        market,
        snapshot: snapshot ? { book: snapshot.book, fees: snapshot.fees, status: snapshot.rules.status } : null,
        quantity: r.quantity,
        policy: ctx.policy,
        decidedAt: now(),
      });
      const next = await transition(tx, r.id, r.version, { state: "ready", stage: null });
      if (next === null) throw new StaleTransition();
    });
  } catch (error) {
    if (error instanceof StaleTransition) return;
    if (ctx.attempt < ctx.maxAttempts) throw error;
    await transition(prisma, r.id, r.version, blockData("internal", "Publishing the report failed unexpectedly. Try again.", "failed"));
  }
}

/** Decision policy from configuration; the snapshot is stored with every revision. */
export function policyFromEnv(env: Pick<Env, "POLICY_VERSION" | "POLICY_MIN_POINT_EDGE" | "POLICY_MAX_QUOTE_AGE_S">): Policy {
  return { version: env.POLICY_VERSION, minPointEdge: env.POLICY_MIN_POINT_EDGE, maxQuoteAgeS: env.POLICY_MAX_QUOTE_AGE_S };
}
