import {
  parseStructured,
  ProviderUnavailableError,
  type Effort,
  type LlmProvider,
  type StructuredRequest,
  type StructuredResponse,
} from "../index";
import { llmCostUsd } from "./pricing";

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface ProviderOptions {
  baseUrl: string;
  apiKey?: string;
  /** Overrides the built-in price table (USD per million tokens). */
  usdPerMTok?: { input: number; output: number };
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** OpenAI reasoning models take `reasoning_effort` and `max_completion_tokens` instead of `max_tokens`. */
function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o\d)/.test(model);
}

/** OpenAI accepts minimal/low/medium/high; our higher tiers map to its highest. */
function openAiEffort(effort: Effort | undefined): "low" | "medium" | "high" | undefined {
  if (!effort) return undefined;
  return effort === "low" || effort === "medium" ? effort : "high";
}

/** Pull the API's own reason out of an error body for server logs; never shown to users. */
async function errorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { type?: string; code?: string; message?: string } };
    const e = body.error;
    if (!e) return "";
    return ` ${e.code ?? e.type ?? ""}: ${(e.message ?? "").slice(0, 200)}`;
  } catch {
    return "";
  }
}

/**
 * Chat-completions client with `response_format: json_schema` (strict).
 * `OpenAIProvider` targets api.openai.com; `OpenAICompatibleProvider` targets any
 * endpoint that implements the same contract (costed at zero unless priced).
 */
class ChatCompletionsProvider {
  constructor(
    private readonly providerName: LlmProvider["name"],
    private readonly opts: ProviderOptions,
    private readonly reasoningAware: boolean,
  ) {}

  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    const started = performance.now();
    const doFetch = this.opts.fetch ?? fetch;
    const content = req.content.map((c) =>
      c.type === "text"
        ? { type: "text", text: c.text }
        : { type: "image_url", image_url: { url: `data:${c.mediaType};base64,${c.base64}` } },
    );
    const maxTokens = req.maxTokens ?? 16_000;
    const reasoning = this.reasoningAware && isReasoningModel(req.model);
    const effort = reasoning ? openAiEffort(req.effort) : undefined;
    let res: Response;
    try {
      res = await doFetch(`${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: req.model,
          ...(reasoning ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
          ...(effort ? { reasoning_effort: effort } : {}),
          messages: [
            { role: reasoning ? "developer" : "system", content: req.system },
            { role: "user", content },
          ],
          response_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 300_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError(this.providerName, `request failed: ${(error as Error).message}`);
    }
    if (!res.ok) {
      const detail = await errorDetail(res);
      if (res.status === 401 || res.status === 403) {
        throw new ProviderUnavailableError(this.providerName, `credentials rejected (HTTP ${res.status})${detail}`, false);
      }
      // 429 is transient for rate limits but permanent when the account has no quota left.
      const quotaExhausted = res.status === 429 && /insufficient_quota|billing/i.test(detail);
      const transient = !quotaExhausted && (res.status === 408 || res.status === 429 || res.status >= 500);
      throw new ProviderUnavailableError(this.providerName, `HTTP ${res.status}${detail}`, transient);
    }
    const body = (await res.json()) as ChatCompletion;
    const choice = body.choices?.[0];
    const inputTokens = body.usage?.prompt_tokens ?? 0;
    const outputTokens = body.usage?.completion_tokens ?? 0;
    const price = this.opts.usdPerMTok;
    const usage = {
      inputTokens,
      outputTokens,
      costUsd: price
        ? (inputTokens * price.input + outputTokens * price.output) / 1_000_000
        : this.reasoningAware
          ? llmCostUsd(req.model, inputTokens, outputTokens)
          : 0,
    };
    const base = { model: body.model ?? req.model, usage, latencyMs: Math.round(performance.now() - started) };
    if (choice?.message?.refusal) {
      return { ...base, value: null, raw: "", issues: ["model declined the request"], refused: true };
    }
    const raw = choice?.message?.content ?? "";
    if (choice?.finish_reason === "length") {
      return { ...base, value: null, raw, issues: ["output was cut off at the token limit"], refused: false };
    }
    const { value, issues } = parseStructured(raw, req.schema);
    return { ...base, value, raw, issues, refused: false };
  }
}

/** OpenAI's own API (gpt-5 family and other reasoning models), priced from the built-in table. */
export class OpenAIProvider extends ChatCompletionsProvider implements LlmProvider {
  readonly name = "openai" as const;
  constructor(opts: Omit<ProviderOptions, "baseUrl"> & { baseUrl?: string }) {
    super("openai", { ...opts, baseUrl: opts.baseUrl ?? OPENAI_BASE_URL }, true);
  }
}

/** Any other endpoint implementing the OpenAI chat-completions contract. */
export class OpenAICompatibleProvider extends ChatCompletionsProvider implements LlmProvider {
  readonly name = "openai-compatible" as const;
  constructor(opts: ProviderOptions) {
    super("openai-compatible", opts, false);
  }
}
