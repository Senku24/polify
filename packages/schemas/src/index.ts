import { z } from "zod";

/* ---------- primitives ---------- */

/** Decimal values cross every boundary as strings to avoid float drift. */
export const DecimalString = z.string().regex(/^-?\d+(\.\d+)?$/, "expected a decimal string");
export type DecimalString = z.infer<typeof DecimalString>;

export const Venue = z.enum(["polymarket", "kalshi"]);
export type Venue = z.infer<typeof Venue>;

export const Side = z.enum(["YES", "NO"]);
export type Side = z.infer<typeof Side>;

export const Quantity = z.coerce.number().int().positive().max(1_000_000);

export const AnalysisState = z.enum([
  "queued",
  "resolving",
  "needs_selection",
  "researching",
  "pricing",
  "ready",
  "blocked",
  "failed",
]);
export type AnalysisState = z.infer<typeof AnalysisState>;

export const RUNNING_STATES: readonly AnalysisState[] = ["queued", "resolving", "researching", "pricing"];

export const Verdict = z.enum(["YES", "NO", "PASS", "RESEARCH_ONLY"]);
export type Verdict = z.infer<typeof Verdict>;

/** Machine-readable reasons a side failed the decision gates. */
export const ReasonCode = z.enum([
  "market_closed",
  "abstained",
  "insufficient_depth",
  "fee_unknown",
  "stale_quote",
  "edge_below_min",
  "conservative_edge_nonpositive",
  "pricing_unavailable",
]);
export type ReasonCode = z.infer<typeof ReasonCode>;

/** Typed causes for blocked / failed requests, each mapped to a recovery action. */
export const ErrorCode = z.enum([
  "unsupported_venue",
  "unsupported_payout",
  "invalid_url",
  "market_not_found",
  "market_closed",
  "unreadable_image",
  "no_screenshot_match",
  "ambiguous_identity",
  "provider_unavailable",
  "rules_changed",
  "rate_limited",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const RecoveryAction = z.enum(["retry", "choose_another", "correct_input", "paste_url", "wait"]);
export type RecoveryAction = z.infer<typeof RecoveryAction>;

/* ---------- request bodies ---------- */

export const CreateAnalysisBody = z
  .object({
    url: z.string().url().optional(),
    uploadId: z.string().min(1).optional(),
    quantity: Quantity.default(100),
  })
  .refine((b) => (b.url ? 1 : 0) + (b.uploadId ? 1 : 0) === 1, {
    message: "Provide exactly one of url or uploadId",
  });
export type CreateAnalysisBody = z.infer<typeof CreateAnalysisBody>;

export const SelectionBody = z.object({ candidateId: z.string().min(1) });
export const RepriceBody = z.object({ quantity: Quantity });

/* ---------- books & fees ---------- */

export const BookLevel = z.object({ price: DecimalString, size: DecimalString });
export type BookLevel = z.infer<typeof BookLevel>;

/** Executable asks per side, normalized to USD per $1-payout contract, ascending by price. */
export const NormalizedBook = z.object({
  yesAsks: z.array(BookLevel),
  noAsks: z.array(BookLevel),
  yesBids: z.array(BookLevel),
  noBids: z.array(BookLevel),
  observedAt: z.string().datetime(),
  venueTime: z.string().datetime().nullable(),
  tickSize: DecimalString,
});
export type NormalizedBook = z.infer<typeof NormalizedBook>;

export const FeeSchedule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unknown"), detail: z.string().optional() }),
  z.object({ kind: z.literal("none"), source: z.string() }),
  /**
   * Kalshi: per fill trade fee = ceil_6dp(rate × C × P × (1 − P)), where rate = 0.07 × series multiplier;
   * the order's balance change is then rounded up to `balancePrecision` (0.01 retail/FCM, 0.0001 direct).
   */
  z.object({ kind: z.literal("kalshi_quadratic"), rate: DecimalString, balancePrecision: DecimalString, source: z.string() }),
  /** Polymarket taker fee per fill = C × rate × (P × (1 − P))^exponent, rounded to 5 dp. */
  z.object({ kind: z.literal("polymarket_rate"), rate: DecimalString, exponent: z.number().int().positive(), source: z.string() }),
  /** Fixed total fee for the order, used by fixtures. */
  z.object({ kind: z.literal("flat_total"), total: DecimalString, source: z.string() }),
]);
export type FeeSchedule = z.infer<typeof FeeSchedule>;

/* ---------- response DTOs ---------- */

export const ContractSummary = z.object({
  venue: Venue,
  nativeId: z.string(),
  eventId: z.string().nullable(),
  question: z.string(),
  outcomeLabel: z.string().nullable(),
  yesLabel: z.string(),
  noLabel: z.string(),
  deadline: z.string().datetime().nullable(),
  timezone: z.string(),
  url: z.string().url(),
  rulesUrl: z.string().url().nullable(),
  status: z.enum(["open", "closed", "resolved", "unknown"]),
});
export type ContractSummary = z.infer<typeof ContractSummary>;

export const FrozenRulesDto = z.object({
  text: z.string(),
  hash: z.string(),
  settlementAuthority: z.string().nullable(),
  retrievedAt: z.string().datetime(),
});
export type FrozenRulesDto = z.infer<typeof FrozenRulesDto>;

export const CandidateDto = ContractSummary.extend({
  candidateId: z.string(),
  conflictingQualifiers: z.array(z.string()),
});
export type CandidateDto = z.infer<typeof CandidateDto>;

export const SideBreakdown = z.object({
  side: Side,
  probability: DecimalString.nullable(),
  lowProbability: DecimalString.nullable(),
  filled: DecimalString,
  entry: DecimalString.nullable(),
  totalFees: DecimalString.nullable(),
  cost: DecimalString.nullable(),
  cashCost: DecimalString.nullable(),
  pointEdge: DecimalString.nullable(),
  conservativeEdge: DecimalString.nullable(),
  maxQualifyingPrice: DecimalString.nullable(),
  reasons: z.array(ReasonCode),
});
export type SideBreakdown = z.infer<typeof SideBreakdown>;

export const SourceDto = z.object({
  id: z.string(),
  title: z.string(),
  publisher: z.string().nullable(),
  url: z.string().url(),
  publishedAt: z.string().datetime().nullable(),
  retrievedAt: z.string().datetime(),
  passage: z.string(),
});

export const ClaimDto = z.object({
  text: z.string(),
  evidenceIds: z.array(z.string()),
  flagged: z.boolean(),
});

export const ReportDto = z.object({
  revision: z.number().int().positive(),
  verdict: Verdict,
  policyVersion: z.string(),
  quantity: z.number().int().positive(),
  contract: ContractSummary,
  rules: z.object({ text: z.string(), hash: z.string(), settlementAuthority: z.string().nullable() }),
  quote: z
    .object({ observedAt: z.string().datetime(), feeAssumption: z.string(), stale: z.boolean() })
    .nullable(),
  forecast: z.object({
    probability: DecimalString.nullable(),
    low: DecimalString.nullable(),
    high: DecimalString.nullable(),
    evidenceCutoff: z.string().datetime(),
    evidenceQuality: z.string().nullable(),
    rationale: z.string(),
    contraryEvidence: z.array(z.string()),
    missingInformation: z.array(z.string()),
    claims: z.array(ClaimDto),
    abstainReason: z.string().nullable(),
  }),
  sides: z.array(SideBreakdown),
  reasons: z.array(ReasonCode),
  sources: z.array(SourceDto),
  createdAt: z.string().datetime(),
});
export type ReportDto = z.infer<typeof ReportDto>;

const base = {
  id: z.string(),
  version: z.number().int(),
  stage: z.string().nullable(),
  quantity: z.number().int().positive(),
  input: z.object({ kind: z.enum(["url", "upload"]), url: z.string().nullable() }),
  createdAt: z.string().datetime(),
};

/** GET /api/analyses/:id — tagged by state. */
export const AnalysisStatus = z.discriminatedUnion("state", [
  z.object({ ...base, state: z.literal("queued") }),
  z.object({ ...base, state: z.literal("resolving") }),
  z.object({ ...base, state: z.literal("researching"), contract: ContractSummary, rules: FrozenRulesDto.nullable() }),
  z.object({ ...base, state: z.literal("pricing"), contract: ContractSummary, rules: FrozenRulesDto.nullable() }),
  z.object({
    ...base,
    state: z.literal("needs_selection"),
    eventTitle: z.string().nullable(),
    candidates: z.array(CandidateDto),
  }),
  z.object({ ...base, state: z.literal("ready"), report: ReportDto, revisions: z.array(z.number().int()) }),
  z.object({
    ...base,
    state: z.literal("blocked"),
    error: z.object({ code: ErrorCode, message: z.string(), recovery: RecoveryAction }),
  }),
  z.object({
    ...base,
    state: z.literal("failed"),
    error: z.object({ code: ErrorCode, message: z.string(), recovery: RecoveryAction }),
  }),
]);
export type AnalysisStatus = z.infer<typeof AnalysisStatus>;

export const CreateAnalysisResponse = z.object({
  id: z.string(),
  state: AnalysisState,
  statusUrl: z.string(),
});

export const ApiError = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
