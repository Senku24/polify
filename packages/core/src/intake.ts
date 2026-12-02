import { parseVenueUrl } from "@polify/adapters";
import { prisma, type AnalysisRequest } from "@polify/db";
import { enqueue } from "@polify/queue";
import type { CreateAnalysisBody } from "@polify/schemas";
import { chargeResearch } from "./actions";
import { isUniqueViolation, payloadHash, STAGES, transition } from "./requests";

export class IntakeError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 429 | 501 | 503, readonly code: string, message: string) {
    super(message);
  }
}

export interface CreateResult {
  request: Pick<AnalysisRequest, "id" | "state">;
  /** True when the idempotency key matched an earlier identical request. */
  replayed: boolean;
}

/**
 * Dedupe per request version: a resume enqueued right after a transition never
 * collides with the previous step's job that is still finishing.
 */
const resolveJob = (requestId: string, version: number) =>
  ({ kind: "analysis.resolve", payload: { requestId }, dedupeKey: `resolve:${requestId}:v${version}` }) as const;

/**
 * Create an analysis request. Same owner + key + payload returns the original
 * request; same key with a different payload is a 409. The request row and its
 * first job are written in one transaction.
 */
export async function createAnalysis(
  ownerId: string,
  body: CreateAnalysisBody,
  idempotencyKey: string,
  opts: { researchPerHour?: number } = {},
): Promise<CreateResult> {
  if (!/^[\w-]{8,128}$/.test(idempotencyKey)) {
    throw new IntakeError(400, "invalid_idempotency_key", "Idempotency-Key must be 8–128 URL-safe characters");
  }
  let url: string | null = null;
  if (body.url) {
    const parsed = parseVenueUrl(body.url);
    if (!parsed.ok) throw new IntakeError(400, parsed.code, parsed.message);
    url = parsed.url.toString();
  }
  if (body.uploadId) {
    // Screenshot intake arrives in Phase 3.
    throw new IntakeError(501, "screenshots_unavailable", "Screenshot analysis isn't available yet. Paste the market link instead.");
  }
  const hash = payloadHash({ url, uploadId: body.uploadId, quantity: body.quantity });

  const existing = await prisma.analysisRequest.findUnique({
    where: { ownerId_idempotencyKey: { ownerId, idempotencyKey } },
    select: { id: true, state: true, payloadHash: true },
  });
  if (existing) return replay(existing, hash);

  try {
    const request = await prisma.$transaction(async (tx) => {
      const created = await tx.analysisRequest.create({
        data: {
          ownerId,
          inputKind: url ? "url" : "upload",
          inputUrl: url,
          uploadId: body.uploadId ?? null,
          quantity: body.quantity,
          idempotencyKey,
          payloadHash: hash,
          stage: STAGES.queued,
        },
        select: { id: true, state: true, version: true },
      });
      await chargeResearch(tx, ownerId, created.id, "create", opts.researchPerHour ?? Infinity);
      await enqueue(tx, resolveJob(created.id, created.version));
      return created;
    });
    return { request, replayed: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // A concurrent call with the same key won the race.
    const winner = await prisma.analysisRequest.findUniqueOrThrow({
      where: { ownerId_idempotencyKey: { ownerId, idempotencyKey } },
      select: { id: true, state: true, payloadHash: true },
    });
    return replay(winner, hash);
  }
}

function replay(existing: { id: string; state: AnalysisRequest["state"]; payloadHash: string }, hash: string): CreateResult {
  if (existing.payloadHash !== hash) {
    throw new IntakeError(409, "idempotency_conflict", "This Idempotency-Key was already used with a different request.");
  }
  return { request: { id: existing.id, state: existing.state }, replayed: true };
}

/**
 * Accept a candidate issued for the request's current version. A second or
 * stale selection fails the version check and returns 409; work resumes once.
 */
export async function selectCandidate(ownerId: string, requestId: string, candidateId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const request = await tx.analysisRequest.findFirst({ where: { id: requestId, ownerId } });
    if (!request) throw new IntakeError(404, "not_found", "Analysis not found");
    if (request.state !== "needs_selection") {
      throw new IntakeError(409, "stale_selection", "This analysis is no longer waiting for a choice.");
    }
    const candidate = await tx.analysisCandidate.findFirst({ where: { id: candidateId, requestId } });
    if (!candidate || candidate.requestVersion !== request.version) {
      throw new IntakeError(409, "stale_selection", "That option is out of date. Reload and choose again.");
    }
    const next = await transition(tx, requestId, request.version, {
      state: "resolving",
      stage: STAGES.readingRules,
      selectedMarketId: candidate.marketId,
    });
    if (next === null) throw new IntakeError(409, "stale_selection", "This analysis changed. Reload and choose again.");
    await enqueue(tx, resolveJob(requestId, next));
  });
}

/** Re-run a request blocked by a temporary failure. */
export async function retryAnalysis(ownerId: string, requestId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const request = await tx.analysisRequest.findFirst({ where: { id: requestId, ownerId } });
    if (!request) throw new IntakeError(404, "not_found", "Analysis not found");
    if (!(request.state === "blocked" || request.state === "failed") || request.recoveryAction !== "retry") {
      throw new IntakeError(409, "not_retryable", "This analysis can't be retried.");
    }
    const next = await transition(tx, requestId, request.version, {
      state: "queued",
      stage: STAGES.queued,
      errorCode: null,
      errorMessage: null,
      recoveryAction: null,
    });
    if (next === null) throw new IntakeError(409, "conflict", "This analysis changed. Reload and try again.");
    await enqueue(tx, resolveJob(requestId, next));
  });
}
