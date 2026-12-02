import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  parseStructured,
  ProviderUnavailableError,
  type LlmContent,
  type LlmProvider,
  type StructuredRequest,
  type StructuredResponse,
} from "../index";
import { llmCostUsd } from "./pricing";

/** Models that accept the server-side `fallbacks: "default"` refusal routing. */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function toBlocks(content: LlmContent[]): BetaContentBlockParam[] {
  return content.map((c) =>
    c.type === "text"
      ? { type: "text", text: c.text }
      : { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.base64 } },
  );
}

/** Classify SDK errors: rate limits, overload and network faults are transient; auth/request errors are not. */
function toProviderError(error: unknown): ProviderUnavailableError {
  if (error instanceof Anthropic.RateLimitError) return new ProviderUnavailableError("anthropic", "rate limited");
  if (error instanceof Anthropic.InternalServerError) return new ProviderUnavailableError("anthropic", `server error ${error.status}`);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderUnavailableError("anthropic", "connection failed");
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new ProviderUnavailableError("anthropic", "credentials rejected", false);
  }
  if (error instanceof Anthropic.APIError) {
    const transient = error.status === 408 || error.status === 409 || (error.status ?? 0) >= 500;
    // Keep the API's own reason (e.g. "credit balance is too low") for server logs; it never reaches users.
    const reason = (error.error as { error?: { type?: string; message?: string } } | undefined)?.error;
    const detail = reason ? ` ${reason.type ?? ""}: ${(reason.message ?? "").slice(0, 200)}` : "";
    return new ProviderUnavailableError("anthropic", `API error ${error.status}${detail}`, transient);
  }
  return new ProviderUnavailableError("anthropic", (error as Error)?.message ?? "unknown error", false);
}

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic" as const;
  private readonly client: Anthropic;

  constructor(opts: { apiKey?: string; client?: Anthropic } = {}) {
    // Without an explicit key the SDK resolves credentials from the environment.
    this.client = opts.client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    const started = performance.now();
    const withFallback = FALLBACK_MODELS.has(req.model);
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create({
        model: req.model,
        max_tokens: req.maxTokens ?? 16_000,
        ...(withFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
        thinking: { type: "adaptive" },
        output_config: { effort: req.effort ?? "high", format: { type: "json_schema", schema: req.jsonSchema } },
        system: req.system,
        messages: [{ role: "user", content: toBlocks(req.content) }],
      });
    } catch (error) {
      throw toProviderError(error);
    }

    const latencyMs = Math.round(performance.now() - started);
    const inputTokens =
      message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0);
    const outputTokens = message.usage.output_tokens;
    const usage = { inputTokens, outputTokens, costUsd: llmCostUsd(message.model, inputTokens, outputTokens) };
    const base = { model: message.model, usage, latencyMs };

    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category ?? "unspecified";
      return { ...base, value: null, raw: "", issues: [`model declined the request (${category})`], refused: true };
    }
    const raw = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (message.stop_reason === "max_tokens") {
      return { ...base, value: null, raw, issues: ["output was cut off at the token limit"], refused: false };
    }
    const { value, issues } = parseStructured(raw, req.schema);
    return { ...base, value, raw, issues, refused: false };
  }
}
