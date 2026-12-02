import type { z } from "zod";

/* ---------- LLM (provider-agnostic) ---------- */

export type LlmContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/png" | "image/jpeg" | "image/webp"; base64: string };

export interface StructuredRequest<T> {
  model: string;
  system: string;
  content: LlmContent[];
  schema: z.ZodType<T>;
  /** JSON Schema name shown to the provider. */
  schemaName: string;
  maxTokens?: number;
}

export interface StructuredResponse<T> {
  /** Parsed output, or null with the raw text when validation failed. */
  value: T | null;
  raw: string;
  issues: string[];
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  latencyMs: number;
}

export interface LlmProvider {
  name: "anthropic" | "openai-compatible";
  structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>>;
}

/* ---------- Web search ---------- */

export interface SearchQuery {
  query: string;
  /** Exclude anything published after this instant (research cutoff). */
  publishedBefore?: Date;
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

export interface SearchProvider {
  name: string;
  search(q: SearchQuery): Promise<{ documents: SearchDocument[]; costUsd: number; latencyMs: number }>;
}

/* ---------- Private object storage ---------- */

export interface ObjectStorage {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

export class ProviderUnavailableError extends Error {
  constructor(readonly provider: string, message: string) {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}
