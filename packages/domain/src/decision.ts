import type { FeeSchedule, NormalizedBook, ReasonCode, Side, SideBreakdown, Verdict } from "@polify/schemas";
import { D, fmt, ONE, type Dec } from "./decimal";
import { feesForFill } from "./fees";
import { walkAsks } from "./fill";

export interface Policy {
  version: string;
  /** Minimum point edge in USD per contract. */
  minPointEdge: string;
  /** Maximum quote age in seconds. */
  maxQuoteAgeS: number;
}

export const POLICY_V1: Policy = { version: "v1", minPointEdge: "0.03", maxQuoteAgeS: 30 };

export type ForecastInput =
  | { abstained: false; pYes: string; low: string; high: string }
  | { abstained: true; reason: string };

export interface DecisionInput {
  forecast: ForecastInput;
  book: NormalizedBook;
  fees: FeeSchedule;
  quantity: number;
  marketStatus: "open" | "closed" | "resolved" | "unknown";
  policy: Policy;
  now: Date;
}

export interface DecisionResult {
  verdict: Verdict;
  sides: SideBreakdown[];
  /** Union of blocking reasons when PASS; empty otherwise. */
  reasons: ReasonCode[];
  chosen: Side | null;
}

interface SideProb {
  p: Dec;
  low: Dec;
}

function sideProbabilities(f: ForecastInput): Record<Side, SideProb> | null {
  if (f.abstained) return null;
  const p = new D(f.pYes);
  const low = new D(f.low);
  const high = new D(f.high);
  if (low.gt(p) || high.lt(p) || low.lt(0) || high.gt(1)) {
    throw new Error("forecast range must satisfy 0 <= low <= p <= high <= 1");
  }
  return { YES: { p, low }, NO: { p: ONE.sub(p), low: ONE.sub(high) } };
}

/**
 * Highest per-contract price on the venue tick grid at which this side still
 * clears both edge gates for `quantity` contracts, with fees evaluated at that
 * price. Null when fees are unknown or no forecast exists.
 */
export function maxQualifyingPrice(
  prob: SideProb,
  fees: FeeSchedule,
  quantity: number,
  tick: Dec,
  minPointEdge: Dec,
): Dec | null {
  if (fees.kind === "unknown") return null;
  const qty = new D(quantity);
  for (let price = ONE.sub(tick); price.gt(0); price = price.sub(tick)) {
    const fee = feesForFill(fees, [{ price, size: qty }]);
    if (fee === null) return null;
    const cost = price.add(fee.div(qty));
    if (prob.p.sub(cost).gte(minPointEdge) && prob.low.sub(cost).gt(0)) return price;
  }
  return null;
}

function evaluateSide(side: Side, input: DecisionInput, probs: Record<Side, SideProb> | null): {
  breakdown: SideBreakdown;
  conservativeEdge: Dec | null;
  pointEdge: Dec | null;
} {
  const asks = side === "YES" ? input.book.yesAsks : input.book.noAsks;
  const fill = walkAsks(asks, input.quantity);
  const totalFees = fill.filled.gt(0) ? feesForFill(input.fees, fill.levels) : null;
  const prob = probs?.[side] ?? null;
  const minPointEdge = new D(input.policy.minPointEdge);
  const reasons: ReasonCode[] = [];

  if (input.marketStatus !== "open") reasons.push("market_closed");
  if (!prob) reasons.push("abstained");
  if (!fill.complete) reasons.push("insufficient_depth");
  if (input.fees.kind === "unknown") reasons.push("fee_unknown");
  const ageS = (input.now.getTime() - new Date(input.book.observedAt).getTime()) / 1000;
  if (ageS > input.policy.maxQuoteAgeS || ageS < -5) reasons.push("stale_quote");

  const entry = fill.filled.gt(0) ? fill.gross.div(fill.filled) : null;
  const cost = entry && totalFees ? entry.add(totalFees.div(fill.filled)) : null;
  const pointEdge = cost && prob ? prob.p.sub(cost) : null;
  const conservativeEdge = cost && prob ? prob.low.sub(cost) : null;

  if (pointEdge && pointEdge.lt(minPointEdge)) reasons.push("edge_below_min");
  if (conservativeEdge && conservativeEdge.lte(0)) reasons.push("conservative_edge_nonpositive");

  const mqp = prob ? maxQualifyingPrice(prob, input.fees, input.quantity, new D(input.book.tickSize), minPointEdge) : null;

  return {
    pointEdge,
    conservativeEdge,
    breakdown: {
      side,
      probability: fmt(prob?.p),
      lowProbability: fmt(prob?.low),
      filled: fmt(fill.filled)!,
      entry: fmt(entry),
      totalFees: fmt(totalFees),
      cost: fmt(cost),
      cashCost: totalFees && fill.filled.gt(0) ? fmt(fill.gross.add(totalFees)) : null,
      pointEdge: fmt(pointEdge),
      conservativeEdge: fmt(conservativeEdge),
      maxQualifyingPrice: fmt(mqp),
      reasons,
    },
  };
}

/**
 * Pure V1 decision: evaluate both sides at their own executable asks and pick
 * the qualifying side with the larger conservative edge, else PASS.
 */
export function decide(input: DecisionInput): DecisionResult {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) throw new Error("quantity must be a positive integer");
  const probs = sideProbabilities(input.forecast);
  const yes = evaluateSide("YES", input, probs);
  const no = evaluateSide("NO", input, probs);
  const sides = [yes.breakdown, no.breakdown];

  const qualifying = [yes, no].filter((s) => s.breakdown.reasons.length === 0);
  if (qualifying.length === 0) {
    const reasons = [...new Set(sides.flatMap((s) => s.reasons))];
    return { verdict: "PASS", sides, reasons, chosen: null };
  }
  qualifying.sort((a, b) => {
    const byCons = b.conservativeEdge!.cmp(a.conservativeEdge!);
    return byCons !== 0 ? byCons : b.pointEdge!.cmp(a.pointEdge!);
  });
  const chosen = qualifying[0]!.breakdown.side;
  return { verdict: chosen, sides, reasons: [], chosen };
}

/** Research-only result when the price service is unavailable. */
export function researchOnly(): Pick<DecisionResult, "verdict" | "reasons"> {
  return { verdict: "RESEARCH_ONLY", reasons: ["pricing_unavailable"] };
}
