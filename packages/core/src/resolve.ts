import { parseVenueUrl, VenueUnavailableError, type AdapterRegistry, type VenueMarket } from "@polify/adapters";
import { prisma, type Prisma } from "@polify/db";
import { enqueue } from "@polify/queue";
import { freezeRules, toVenueMarket, upsertMarket } from "./markets";
import { blockData, STAGES, transition, type TransitionData } from "./requests";

/** Above this many supported children, ask for the specific market link instead of a giant picker. */
export const MAX_CANDIDATES = 100;

const VENUE_NAME = { polymarket: "Polymarket", kalshi: "Kalshi" } as const;

class StaleTransition extends Error {}

export interface ResolveContext {
  adapters: AdapterRegistry;
  /** 1-based attempt number of the current job and its retry budget. */
  attempt: number;
  maxAttempts: number;
}

/**
 * Qualifiers that differ across candidates, so each card says what makes it
 * distinct (outcome, deadline, side meaning). Identical qualifiers are omitted.
 */
export function conflictingQualifiers(children: VenueMarket[]): string[][] {
  const outcomes = new Set(children.map((c) => c.outcomeLabel ?? c.question));
  const deadlines = new Set(children.map((c) => c.deadline?.toISOString() ?? "none"));
  const sides = new Set(children.map((c) => `${c.yesLabel}/${c.noLabel}`));
  return children.map((c) => {
    const q: string[] = [];
    if (outcomes.size > 1) q.push(`Outcome: ${c.outcomeLabel ?? c.question}`);
    if (deadlines.size > 1) q.push(`Closes: ${c.deadline ? c.deadline.toISOString() : "no deadline listed"}`);
    if (sides.size > 1) q.push(`Sides: ${c.yesLabel} / ${c.noLabel}`);
    return q;
  });
}

async function setState(requestId: string, version: number, data: TransitionData): Promise<number | null> {
  return transition(prisma, requestId, version, data);
}

/** Validate a single contract, freeze its rules and hand off to research — all in one transaction. */
async function freezeAndAdvance(requestId: string, version: number, market: VenueMarket, ctx: ResolveContext): Promise<void> {
  const venue = VENUE_NAME[market.venue];
  if (!market.standardBinary) {
    await setState(requestId, version, blockData("unsupported_payout", `This ${venue} contract isn't supported: ${market.unsupportedReason}.`));
    return;
  }
  if (market.status !== "open") {
    await setState(requestId, version, blockData("market_closed", `This ${venue} market is ${market.status} and can't be traded.`));
    return;
  }
  const rules = await ctx.adapters[market.venue].getRules(market);
  if (rules.status !== "open") {
    await setState(requestId, version, blockData("market_closed", `This ${venue} market is ${rules.status} and can't be traded.`));
    return;
  }
  if (!rules.text.trim()) {
    await setState(requestId, version, blockData("provider_unavailable", `${venue} returned no resolution rules for this market.`));
    return;
  }
  await prisma.$transaction(async (tx) => {
    const row = await upsertMarket(tx, { ...market, rulesUrl: rules.rulesUrl ?? market.rulesUrl });
    const rv = await freezeRules(tx, row.id, rules);
    const next = await transition(tx, requestId, version, {
      state: "researching",
      stage: STAGES.researchQueued,
      selectedMarketId: row.id,
      ruleVersionId: rv.id,
    });
    if (next === null) throw new StaleTransition();
    await enqueue(tx, { kind: "analysis.research", payload: { requestId, version: next }, dedupeKey: `research:${requestId}:v${next}` });
  });
}

async function offerCandidates(
  requestId: string,
  version: number,
  eventTitle: string,
  eventId: string,
  children: VenueMarket[],
): Promise<void> {
  const venue = children[0] ? VENUE_NAME[children[0].venue] : "the venue";
  const binary = children.filter((c) => c.standardBinary);
  const open = binary.filter((c) => c.status === "open");
  if (open.length === 0) {
    const data =
      binary.length > 0
        ? blockData("market_closed", `Every contract in this ${venue} event is closed.`)
        : blockData("unsupported_payout", `This ${venue} event has no standard binary contracts.`);
    await setState(requestId, version, data);
    return;
  }
  if (open.length > MAX_CANDIDATES) {
    await setState(
      requestId,
      version,
      blockData("ambiguous_identity", `This ${venue} event has ${open.length} open contracts. Open the specific market and paste its link.`),
    );
    return;
  }
  const qualifiers = conflictingQualifiers(open);
  await prisma.$transaction(async (tx) => {
    const next = await transition(tx, requestId, version, { state: "needs_selection", stage: STAGES.awaitingChoice });
    if (next === null) throw new StaleTransition();
    for (const [i, child] of open.entries()) {
      const row = await upsertMarket(tx, child);
      await tx.analysisCandidate.create({
        data: {
          requestId,
          requestVersion: next,
          marketId: row.id,
          matchEvidence: {
            source: "event_url",
            eventId,
            eventTitle,
            excludedClosed: binary.length - open.length,
            excludedUnsupported: children.length - binary.length,
          } satisfies Prisma.InputJsonValue,
          conflictingQualifiers: qualifiers[i] ?? [],
        },
      });
    }
  });
}

/**
 * Worker step: identify the exact contract for a request. Either hands off to
 * research, asks the user to choose, or blocks with a typed cause. Transient
 * venue failures rethrow so the queue retries; on the last attempt the request
 * is blocked with a retry action instead.
 */
export async function runResolve(requestId: string, ctx: ResolveContext): Promise<void> {
  const r = await prisma.analysisRequest.findUnique({ where: { id: requestId }, include: { selectedMarket: true } });
  if (!r || (r.state !== "queued" && r.state !== "resolving")) return; // stale or duplicate job

  let version = r.version;
  if (r.state === "queued") {
    const next = await setState(r.id, version, {
      state: "resolving",
      stage: r.selectedMarket ? STAGES.readingRules : STAGES.identifying,
      attemptCount: r.attemptCount + 1,
    });
    if (next === null) return;
    version = next;
  }

  try {
    if (r.selectedMarket) {
      await freezeAndAdvance(r.id, version, toVenueMarket(r.selectedMarket), ctx);
      return;
    }
    if (r.inputKind !== "url" || !r.inputUrl) {
      await setState(r.id, version, blockData("unreadable_image", "Screenshot analysis isn't available yet. Paste the market link."));
      return;
    }
    const parsed = parseVenueUrl(r.inputUrl);
    if (!parsed.ok) {
      await setState(r.id, version, blockData(parsed.code, parsed.message));
      return;
    }
    const result = await ctx.adapters[parsed.venue].resolveUrl(parsed.url);
    const venue = VENUE_NAME[parsed.venue];
    switch (result.kind) {
      case "not_found":
        await setState(r.id, version, blockData("market_not_found", `We couldn't find that market on ${venue}. Check the link and try again.`));
        return;
      case "unsupported":
        await setState(r.id, version, blockData("unsupported_payout", result.reason));
        return;
      case "market":
        await freezeAndAdvance(r.id, version, result.market, ctx);
        return;
      case "event":
        await offerCandidates(r.id, version, result.title, result.eventId, result.children);
        return;
    }
  } catch (error) {
    if (error instanceof StaleTransition) return;
    const lastAttempt = ctx.attempt >= ctx.maxAttempts;
    if (error instanceof VenueUnavailableError) {
      if (error.transient && !lastAttempt) {
        await prisma.analysisRequest.updateMany({ where: { id: r.id, version }, data: { stage: STAGES.venueRetry } });
        throw error;
      }
      await setState(r.id, version, blockData("provider_unavailable", `${VENUE_NAME[error.venue]} isn't responding right now. Try again shortly.`));
      return;
    }
    if (!lastAttempt) throw error;
    await setState(r.id, version, blockData("internal", "We couldn't identify this market due to an unexpected error.", "failed"));
  }
}
