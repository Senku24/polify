import {
  parseStructured,
  ProviderUnavailableError,
  type LlmProvider,
  type SearchDocument,
  type SearchProvider,
  type StructuredRequest,
  type StructuredResponse,
} from "@polify/providers";
import type { ForecastOutput } from "../src/index";

const TOPICS = ["inflation report", "labor market", "treasury yields", "bank lending", "housing starts", "consumer spending", "wage growth", "dollar strength", "energy prices", "retail sales"];
const OUTLETS = ["Ledger", "Courier", "Gazette", "Herald", "Tribune", "Monitor", "Observer", "Sentinel", "Dispatch", "Chronicle"];

export function doc(n: number, over: Partial<SearchDocument> = {}): SearchDocument {
  const topic = TOPICS[n % TOPICS.length]!;
  return {
    url: `https://news${n}.example.com/fed/story-${n}?utm_source=x`,
    title: `${OUTLETS[n % OUTLETS.length]} on ${topic} ahead of the Fed`,
    publisher: `${OUTLETS[n % OUTLETS.length]}`,
    publishedAt: new Date("2026-12-01T12:00:00Z"),
    retrievedAt: new Date(),
    content: `${OUTLETS[n % OUTLETS.length]} examines the latest ${topic} figures released this week (series ${n}).\n\nThe Federal Reserve is expected to decide on interest rates in December; analysts surveyed (${n}) see a 50 bps decrease as unlikely given inflation data.`,
    ...over,
  };
}

export class FakeSearch implements SearchProvider {
  readonly name = "fake-search";
  queries: string[] = [];
  constructor(
    private docs: SearchDocument[],
    private opts: { failWith?: ProviderUnavailableError; costUsd?: number } = {},
  ) {}
  async search(q: { query: string }) {
    this.queries.push(q.query);
    if (this.opts.failWith) throw this.opts.failWith;
    // Each query returns the same pool, as a real engine often does; dedupe must cope.
    return { documents: this.docs, costUsd: this.opts.costUsd ?? 0.01, latencyMs: 5 };
  }
}

type Reply = Partial<ForecastOutput> | { refuse: true } | { raw: string } | { error: ProviderUnavailableError };

export const goodForecast = (over: Partial<ForecastOutput> = {}): ForecastOutput => ({
  abstain: false,
  abstain_reason: null,
  probability_yes: 0.12,
  range_low: 0.06,
  range_high: 0.2,
  rationale: "Inflation data makes a 50 bps cut unlikely.",
  claims: [{ text: "Analysts see a 50 bps cut as unlikely.", evidence_ids: ["E1", "E2"], stance: "supports_no" }],
  contrary_evidence: ["Labor market softening could prompt a larger cut."],
  missing_information: ["The December dot plot"],
  evidence_quality: "moderate",
  ...over,
});

/** Replies in order; the last reply repeats. Records every prompt it saw. */
export class FakeLlm implements LlmProvider {
  readonly name = "anthropic" as const;
  prompts: string[] = [];
  constructor(private replies: Reply[]) {}
  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    this.prompts.push(req.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n"));
    const reply = this.replies[Math.min(this.prompts.length - 1, this.replies.length - 1)]!;
    const base = { model: req.model, usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.01 }, latencyMs: 3 };
    if ("error" in reply) throw reply.error;
    if ("refuse" in reply) return { ...base, value: null, raw: "", issues: ["declined"], refused: true };
    const raw = "raw" in reply ? reply.raw : JSON.stringify(goodForecast(reply as Partial<ForecastOutput>));
    const { value, issues } = parseStructured(raw, req.schema);
    return { ...base, value, raw, issues, refused: false };
  }
}
