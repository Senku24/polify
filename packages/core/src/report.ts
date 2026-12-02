import { isDeepStrictEqual } from "node:util";
import { prisma, type Prisma } from "@polify/db";
import { decide, describeFees, type DecisionResult, type Policy } from "@polify/domain";
import {
  FeeSchedule,
  NormalizedBook,
  type ClaimDto,
  type ReasonCode,
  type ReportDto,
  type RevisionSummary,
  type SideBreakdown,
  type SourceDto,
} from "@polify/schemas";
import { forecastInput, researchOnlyResult } from "./pricing";
import { contractSummary } from "./status";

const revisionInclude = {
  quote: true,
  forecast: {
    include: {
      ruleVersion: true,
      evidence: { orderBy: { sourceId: "asc" } },
      claims: { include: { links: { include: { evidence: { select: { sourceId: true } } } } }, orderBy: { id: "asc" } },
    },
  },
  request: { include: { selectedMarket: true } },
} satisfies Prisma.ReportRevisionInclude;

export type LoadedRevision = Prisma.ReportRevisionGetPayload<{ include: typeof revisionInclude }>;

export function loadRevision(requestId: string, revision?: number): Promise<LoadedRevision | null> {
  return prisma.reportRevision.findFirst({
    where: { requestId, ...(revision ? { revision } : {}) },
    orderBy: { revision: "desc" },
    include: revisionInclude,
  });
}

const iso = (d: Date) => d.toISOString();
/** "E10" sorts after "E9". */
const bySourceNumber = (a: { sourceId: string }, b: { sourceId: string }) => Number(a.sourceId.slice(1)) - Number(b.sourceId.slice(1));

function limitationsFor(rev: LoadedRevision, sources: SourceDto[], claims: ClaimDto[]): string[] {
  const out = ["The probability and its range are model judgments; they have not yet been calibrated against resolved markets."];
  if (rev.quote) {
    out.push("Prices are a snapshot taken at the quote time; the order book moves, so refresh the quote before relying on an entry.");
    out.push("Fees are computed per price level, which is never cheaper than the venue's own per-order accounting.");
  } else {
    out.push("Prices couldn't be read when this report was published, so no entry was evaluated.");
  }
  const undated = sources.filter((s) => !s.publishedAt).length;
  if (undated) out.push(`${undated} source${undated === 1 ? " has" : "s have"} no known publication date.`);
  const flagged = claims.filter((c) => c.flagged).length;
  if (flagged) out.push(`${flagged} claim${flagged === 1 ? "" : "s"} lacked a valid citation and ${flagged === 1 ? "is" : "are"} marked unsupported.`);
  return out;
}

/** Build the report DTO for a stored revision. `now` decides only the stale flag. */
export function reportDto(rev: LoadedRevision, now: Date): ReportDto {
  const market = rev.request.selectedMarket;
  if (!market) throw new Error(`revision ${rev.id} has no market`);
  const f = rev.forecast;
  const policy = rev.policy as unknown as Policy;

  const claims: ClaimDto[] = f.claims.map((c) => ({
    text: c.text,
    evidenceIds: c.links.map((l) => l.evidence.sourceId).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
    stance: c.stance as ClaimDto["stance"],
    flagged: c.flagged,
  }));
  const cited = new Set(claims.flatMap((c) => c.evidenceIds));
  const sources: SourceDto[] = [...f.evidence].sort(bySourceNumber).map((e) => ({
    id: e.sourceId,
    title: e.title,
    publisher: e.publisher,
    url: e.url,
    publishedAt: e.publishedAt ? iso(e.publishedAt) : null,
    retrievedAt: iso(e.retrievedAt),
    passage: e.passage,
    cited: cited.has(e.sourceId),
  }));

  let quote: ReportDto["quote"] = null;
  if (rev.quote) {
    const staleAt = new Date(rev.quote.observedAt.getTime() + policy.maxQuoteAgeS * 1000);
    quote = {
      observedAt: iso(rev.quote.observedAt),
      venueTime: rev.quote.venueTime ? iso(rev.quote.venueTime) : null,
      feeAssumption: describeFees(FeeSchedule.parse(rev.quote.fees)),
      marketStatus: rev.quote.status,
      stale: now.getTime() > staleAt.getTime(),
      staleAt: iso(staleAt),
    };
  }

  return {
    revision: rev.revision,
    verdict: rev.verdict,
    policyVersion: rev.policyVersion,
    quantity: rev.quantity,
    decidedAt: iso(rev.decidedAt),
    contract: contractSummary(market),
    rules: {
      text: f.ruleVersion.ruleText,
      hash: f.ruleVersion.ruleHash,
      settlementAuthority: f.ruleVersion.settlementAuthority,
      retrievedAt: iso(f.ruleVersion.retrievedAt),
    },
    quote,
    forecast: {
      id: f.id,
      probability: f.pYes?.toString() ?? null,
      low: f.pLow?.toString() ?? null,
      high: f.pHigh?.toString() ?? null,
      evidenceCutoff: iso(f.evidenceCutoff),
      evidenceQuality: f.evidenceQuality,
      rationale: f.rationale,
      contraryEvidence: (f.contraryEvidence as string[]) ?? [],
      missingInformation: (f.missingInfo as string[]) ?? [],
      claims,
      abstainReason: f.abstainReason,
      modelId: f.modelId,
      promptVersion: f.promptVersion,
    },
    sides: rev.sides as unknown as SideBreakdown[],
    reasons: rev.reasons as unknown as ReasonCode[],
    sources,
    limitations: limitationsFor(rev, sources, claims),
  };
}

/** Re-run the decision from stored inputs only (forecast, quote, fees, size, policy, decision time). */
export function recompute(rev: LoadedRevision): DecisionResult {
  if (!rev.quote) return researchOnlyResult(rev.forecast);
  return decide({
    forecast: forecastInput(rev.forecast),
    book: NormalizedBook.parse(rev.quote.book),
    fees: FeeSchedule.parse(rev.quote.fees),
    quantity: rev.quantity,
    marketStatus: rev.quote.status,
    policy: rev.policy as unknown as Policy,
    now: rev.decidedAt,
  });
}

/** True when every stored figure of the revision equals a fresh recomputation. */
export function verifyRevision(rev: LoadedRevision): boolean {
  const again = recompute(rev);
  // Deep equality, not string equality: jsonb does not preserve object key order.
  return again.verdict === rev.verdict && isDeepStrictEqual(again.sides, rev.sides) && isDeepStrictEqual(again.reasons, rev.reasons);
}

export async function revisionHistory(requestId: string): Promise<RevisionSummary[]> {
  const rows = await prisma.reportRevision.findMany({
    where: { requestId },
    orderBy: { revision: "asc" },
    include: { quote: { select: { observedAt: true } }, forecast: { select: { evidenceCutoff: true } } },
  });
  return rows.map((r) => {
    const sides = r.sides as unknown as SideBreakdown[];
    const chosen = r.verdict === "YES" || r.verdict === "NO" ? sides.find((s) => s.side === r.verdict) : undefined;
    return {
      revision: r.revision,
      verdict: r.verdict,
      quantity: r.quantity,
      decidedAt: iso(r.decidedAt),
      quoteObservedAt: r.quote ? iso(r.quote.observedAt) : null,
      evidenceCutoff: iso(r.forecast.evidenceCutoff),
      chosenCost: chosen?.cost ?? null,
    };
  });
}
