import { prisma, type AnalysisRequest, type Market, type RuleVersion } from "@polify/db";
import {
  AnalysisStatus,
  type CandidateDto,
  type ContractSummary,
  type ErrorCode,
  type FrozenRulesDto,
  type RecoveryAction,
} from "@polify/schemas";
import { loadRevision, reportDto, revisionHistory } from "./report";
import { RECOVERY } from "./requests";

export function contractSummary(m: Market): ContractSummary {
  return {
    venue: m.venue,
    nativeId: m.nativeId,
    eventId: m.eventId,
    question: m.question,
    outcomeLabel: m.outcomeLabel,
    yesLabel: m.yesLabel,
    noLabel: m.noLabel,
    deadline: m.deadline?.toISOString() ?? null,
    timezone: m.timezone,
    url: m.url,
    rulesUrl: m.rulesUrl,
    status: m.status,
  };
}

function rulesDto(r: RuleVersion | null): FrozenRulesDto | null {
  if (!r) return null;
  return { text: r.ruleText, hash: r.ruleHash, settlementAuthority: r.settlementAuthority, retrievedAt: r.retrievedAt.toISOString() };
}

type RequestWithRelations = AnalysisRequest & { selectedMarket: Market | null; ruleVersion: RuleVersion | null };

function errorOf(r: AnalysisRequest) {
  const code = (r.errorCode ?? "internal") as ErrorCode;
  return {
    code,
    message: r.errorMessage ?? "Something went wrong.",
    recovery: (r.recoveryAction ?? RECOVERY[code]) as RecoveryAction,
  };
}

/**
 * Owner-scoped status DTO. Returns null for requests the owner can't see, so
 * callers answer 404 without revealing whether the ID exists.
 */
export async function getStatus(ownerId: string, id: string): Promise<AnalysisStatus | null> {
  const r: RequestWithRelations | null = await prisma.analysisRequest.findFirst({
    where: { id, ownerId },
    include: { selectedMarket: true, ruleVersion: true },
  });
  if (!r) return null;

  const base = {
    id: r.id,
    version: r.version,
    stage: r.stage,
    quantity: r.quantity,
    input: { kind: r.inputKind, url: r.inputUrl },
    createdAt: r.createdAt.toISOString(),
  };

  let dto: unknown;
  switch (r.state) {
    case "queued":
    case "resolving":
      dto = { ...base, state: r.state };
      break;
    case "needs_selection": {
      const rows = await prisma.analysisCandidate.findMany({
        where: { requestId: r.id, requestVersion: r.version },
        include: { market: true },
        orderBy: { createdAt: "asc" },
      });
      const candidates: CandidateDto[] = rows.map((c) => ({
        ...contractSummary(c.market),
        candidateId: c.id,
        conflictingQualifiers: (c.conflictingQualifiers as string[]) ?? [],
      }));
      const evidence = (rows[0]?.matchEvidence ?? {}) as { eventTitle?: string };
      dto = { ...base, state: r.state, eventTitle: evidence.eventTitle ?? null, candidates };
      break;
    }
    case "researching":
    case "pricing":
      if (!r.selectedMarket) throw new Error(`request ${r.id} in ${r.state} without a market`);
      dto = { ...base, state: r.state, contract: contractSummary(r.selectedMarket), rules: rulesDto(r.ruleVersion) };
      break;
    case "ready": {
      const rev = await loadRevision(r.id);
      if (!rev) throw new Error(`request ${r.id} is ready without a revision`);
      dto = { ...base, state: r.state, report: reportDto(rev, new Date()), history: await revisionHistory(r.id) };
      break;
    }
    case "blocked":
    case "failed":
      dto = { ...base, state: r.state, error: errorOf(r) };
      break;
  }
  // Validate our own output so the API never serves a shape the client can't parse.
  return AnalysisStatus.parse(dto);
}
