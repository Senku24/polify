import type { z } from "zod";

/* ---------- LLM (provider-agnostic) ---------- */

export type LlmContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/png" | "image/jpeg" | "image/webp"; base64: string };

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StructuredRequest<T> {
  model: string;
  system: string;
  content: LlmContent[];
  /** Plain JSON Schema sent to the provider (no numeric bounds: those are enforced by `schema`). */
  jsonSchema: Record<string, unknown>;
  /** Authoritative validator applied to the parsed output. */
  schema: z.ZodType<T>;
  /** Name shown to providers that require one. */
  schemaName: string;
  maxTokens?: number;
  effort?: Effort;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface StructuredResponse<T> {
  /** Parsed and validated output, or null with `issues` explaining why. */
  value: T | null;
  raw: string;
  issues: string[];
  /** The model that actually served the request (may differ after a server-side fallback). */
  model: string;
  refused: boolean;
  usage: LlmUsage;
  latencyMs: number;
}

export interface LlmProvider {
  name: "anthropic" | "openai" | "openai-compatible";
  structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>>;
}

/* ---------- Web search ---------- */

export interface SearchQuery {
  query: string;
  limit?: number;
}

export interface SearchDocument {
  url: string;
  title: string;
  publisher: string | null;
  publishedAt: Date | null;
  retrievedAt: Date;
  /** Main-content markdown, truncated. */
  content: string;
}

export interface SearchResult {
  documents: SearchDocument[];
  costUsd: number;
  latencyMs: number;
}

export interface SearchProvider {
  name: string;
  search(q: SearchQuery): Promise<SearchResult>;
}

/* ---------- Private object storage ---------- */

export interface ObjectStorage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

/** Upstream provider failure. `transient` failures (429, 5xx, network) are worth retrying. */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly transient = true,
  ) {
    super(`${provider}: ${message}`);
    this.name = "ProviderUnavailableError";
  }
}

/** Parse a model's text output as JSON and validate it. */
export function parseStructured<T>(raw: string, schema: z.ZodType<T>): { value: T | null; issues: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { value: null, issues: ["output was not valid JSON"] };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { value: parsed.data, issues: [] };
  return {
    value: null,
    issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
  };
}

export { AnthropicProvider } from "./llm/anthropic";
export { OPENAI_BASE_URL, OpenAICompatibleProvider, OpenAIProvider } from "./llm/openai-compatible";
export { llmCostUsd } from "./llm/pricing";
export { FirecrawlSearch } from "./search/firecrawl";
export { createProviders, type Providers } from "./factory";
