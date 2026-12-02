import { createHash } from "node:crypto";
import { prisma, Prisma, type AnalysisState, type Tx } from "@polify/db";
import type { ErrorCode, RecoveryAction } from "@polify/schemas";

/** User-visible stage labels; the UI shows whatever the backend is actually doing. */
export const STAGES = {
  queued: "Queued",
  identifying: "Identifying the contract",
  awaitingChoice: "Waiting for you to choose a contract",
  readingRules: "Reading resolution rules",
  venueRetry: "Venue temporarily unavailable — retrying",
  researchQueued: "Queued for research",
  reusing: "Reusing recent research",
  searching: "Searching sources",
  reading: "Reading sources",
  forecasting: "Writing the forecast",
  researchRetry: "Research provider temporarily unavailable — retrying",
  pricing: "Checking current prices",
  rulesChanged: "Resolution rules changed — researching again",
} as const;

/** Every typed failure maps to exactly one recovery action shown in the UI. */
export const RECOVERY: Record<ErrorCode, RecoveryAction> = {
  unsupported_venue: "correct_input",
  unsupported_payout: "choose_another",
  invalid_url: "correct_input",
  market_not_found: "correct_input",
  market_closed: "choose_another",
  unreadable_image: "correct_input",
  no_screenshot_match: "paste_url",
  ambiguous_identity: "paste_url",
  provider_unavailable: "retry",
  rules_changed: "retry",
  rate_limited: "wait",
  internal: "retry",
};

export interface TransitionData {
  state?: AnalysisState;
  stage?: string | null;
  selectedMarketId?: string | null;
  ruleVersionId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  recoveryAction?: string | null;
  attemptCount?: number;
  researchCycles?: number;
}

/**
 * Compare-and-set on the request version. Returns the new version, or null if
 * another actor moved the request first (the caller must abandon its step).
 */
export async function transition(
  tx: Tx,
  requestId: string,
  expectedVersion: number,
  data: TransitionData,
): Promise<number | null> {
  const { count } = await tx.analysisRequest.updateMany({
    where: { id: requestId, version: expectedVersion },
    data: { ...data, version: { increment: 1 } },
  });
  return count === 1 ? expectedVersion + 1 : null;
}

/** Move a request to `blocked` with a typed cause and its recovery action. */
export function blockData(code: ErrorCode, message: string, state: "blocked" | "failed" = "blocked"): TransitionData {
  return { state, stage: null, errorCode: code, errorMessage: message, recoveryAction: RECOVERY[code] };
}

/** Canonical payload hash for idempotency: same key + same hash → same request. */
export function payloadHash(payload: { url?: string | null; uploadId?: string | null; quantity: number }): string {
  const canonical = JSON.stringify({ url: payload.url ?? null, uploadId: payload.uploadId ?? null, quantity: payload.quantity });
  return createHash("sha256").update(canonical).digest("hex");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export { prisma };
