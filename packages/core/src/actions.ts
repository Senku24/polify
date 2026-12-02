import { VenueUnavailableError, type AdapterRegistry } from "@polify/adapters";
import { prisma, type Tx } from "@polify/db";
import type { Policy } from "@polify/domain";
import { enqueue } from "@polify/queue";
import { IntakeError } from "./intake";
import { freezeRules, ruleHash, toVenueMarket } from "./markets";
import { fetchSnapshot, writeRevision, type MarketSnapshot } from "./pricing";
import { isUniqueViolation, STAGES, transition } from "./requests";

const KEY_PATTERN = /^[\w-]{8,128}$/;

/**
 * Per-user hourly research quota shared by new analyses and refreshes. An
 * advisory lock per owner serializes the count-then-insert.
 */
export async function chargeResearch(tx: Tx, ownerId: string, requestId: string, kind: "create" | "refresh", perHour: number): Promise<void> {
  // Every paid pass is recorded, even when no limit is configured, so usage stays measurable.
  if (Number.isFinite(perHour)) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`quota:${ownerId}`}))`;
    const since = new Date(Date.now() - 3_600_000);
    const used = await tx.researchQuotaEvent.count({ where: { ownerId, createdAt: { gte: since } } });
    if (used >= perHour) {
      throw new IntakeError(429, "rate_limited", `Research is limited to ${perHour} analyses per hour. Try again later.`);
    }
  }
  await tx.researchQuotaEvent.create({ data: { ownerId, requestId, kind } });
}

export interface RepriceContext {
  adapters: AdapterRegistry;
  policy: Policy;
  /** Forecasts older than this need fresh research instead of a reprice. */
  forecastMaxAgeH: number;
  now?: () => Date;
}

export interface RepriceResult {
  revision: number;
  replayed: boolean;
}

/**
 * Reprice a ready report at a (possibly new) size with a fresh book, fees,
 * status and rule hash. Reuses the latest forecast — repricing never extends
 * its freshness. Idempotent per key; changed rules require fresh research.
 */
export async function repriceAnalysis(
  ownerId: string,
  requestId: string,
  quantity: number,
  idempotencyKey: string,
  ctx: RepriceContext,
): Promise<RepriceResult> {
  if (!KEY_PATTERN.test(idempotencyKey)) {
    throw new IntakeError(400, "invalid_idempotency_key", "Idempotency-Key must be 8–128 URL-safe characters");
  }
  const now = ctx.now ?? (() => new Date());
  const r = await prisma.analysisRequest.findFirst({ where: { id: requestId, ownerId }, include: { selectedMarket: true } });
  if (!r) throw new IntakeError(404, "not_found", "Analysis not found");

  const replay = async (): Promise<RepriceResult | null> => {
    const existing = await prisma.reportRevision.findUnique({ where: { requestId_repriceKey: { requestId, repriceKey: idempotencyKey } } });
    if (!existing) return null;
    if (existing.quantity !== quantity) {
      throw new IntakeError(409, "idempotency_conflict", "This Idempotency-Key was already used with a different size.");
    }
    return { revision: existing.revision, replayed: true };
  };
  const earlier = await replay();
  if (earlier) return earlier;

  if (r.state !== "ready" || !r.selectedMarket) throw new IntakeError(409, "not_ready", "Only a finished report can be repriced.");
  const latest = await prisma.reportRevision.findFirst({
    where: { requestId },
    orderBy: { revision: "desc" },
    include: { forecast: { include: { ruleVersion: true } } },
  });
  if (!latest) throw new IntakeError(409, "not_ready", "Only a finished report can be repriced.");
  const forecast = latest.forecast;
  const ageH = (now().getTime() - forecast.evidenceCutoff.getTime()) / 3_600_000;
  if (ageH > ctx.forecastMaxAgeH) {
    throw new IntakeError(409, "requires_refresh", `The research is more than ${ctx.forecastMaxAgeH} hours old. Start fresh research instead.`);
  }

  const market = r.selectedMarket;
  let snapshot: MarketSnapshot;
  try {
    snapshot = await fetchSnapshot(ctx.adapters, toVenueMarket(market));
  } catch (error) {
    if (error instanceof VenueUnavailableError) {
      throw new IntakeError(503, "provider_unavailable", "The venue isn't responding right now. Try refreshing the quote again shortly.");
    }
    throw error;
  }

  if (ruleHash(snapshot.rules) !== forecast.ruleVersion.ruleHash) {
    // The forecast was made under different rules: record them and require fresh research.
    await prisma.$transaction(async (tx) => {
      const rv = await freezeRules(tx, market.id, snapshot.rules);
      await tx.analysisRequest.updateMany({ where: { id: requestId, version: r.version }, data: { ruleVersionId: rv.id } });
    });
    throw new IntakeError(409, "rules_changed", "The market's resolution rules changed since this research. Start fresh research to update the report.");
  }

  try {
    const rev = await prisma.$transaction(async (tx) => {
      const current = await tx.analysisRequest.findUnique({ where: { id: requestId }, select: { state: true } });
      if (current?.state !== "ready") throw new IntakeError(409, "not_ready", "This analysis changed. Reload and try again.");
      return writeRevision(tx, {
        requestId,
        forecast,
        market,
        snapshot: { book: snapshot.book, fees: snapshot.fees, status: snapshot.rules.status },
        quantity,
        policy: ctx.policy,
        decidedAt: now(),
        repriceKey: idempotencyKey,
      });
    });
    return { revision: rev.revision, replayed: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Same key raced us (→ replay) or another reprice took this revision number (→ retry once).
    const raced = await replay();
    if (raced) return raced;
    return repriceAnalysis(ownerId, requestId, quantity, idempotencyKey, ctx);
  }
}

/**
 * Start fresh research for a ready report with a new evidence cutoff. Earlier
 * revisions are kept; the same hourly quota as a new analysis applies.
 */
export async function refreshAnalysis(ownerId: string, requestId: string, opts: { researchPerHour: number }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const r = await tx.analysisRequest.findFirst({ where: { id: requestId, ownerId } });
    if (!r) throw new IntakeError(404, "not_found", "Analysis not found");
    if (r.state !== "ready") throw new IntakeError(409, "not_ready", "Only a finished report can be refreshed.");
    await chargeResearch(tx, ownerId, requestId, "refresh", opts.researchPerHour);
    const next = await transition(tx, requestId, r.version, { state: "researching", stage: STAGES.researchQueued, researchCycles: 0 });
    if (next === null) throw new IntakeError(409, "conflict", "This analysis changed. Reload and try again.");
    // Fresh research prices the size the user last looked at, not the original intake size.
    const latest = await tx.reportRevision.findFirst({ where: { requestId }, orderBy: { revision: "desc" }, select: { quantity: true } });
    if (latest && latest.quantity !== r.quantity) await tx.analysisRequest.update({ where: { id: requestId }, data: { quantity: latest.quantity } });
    await enqueue(tx, { kind: "analysis.research", payload: { requestId, version: next, fresh: true }, dedupeKey: `research:${requestId}:v${next}` });
  });
}
