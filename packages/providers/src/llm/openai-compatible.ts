import {
  parseStructured,
  ProviderUnavailableError,
  type LlmProvider,
  type StructuredRequest,
  type StructuredResponse,
} from "../index";

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Any endpoint implementing the OpenAI chat-completions contract with
 * `response_format: json_schema`. Costs are reported as zero unless priced
 * via `usdPerMTok`, since the operator chooses the backend.
 */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly name = "openai-compatible" as const;

  constructor(
    private readonly opts: {
      baseUrl: string;
      apiKey?: string;
      usdPerMTok?: { input: number; output: number };
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {}

  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    const started = performance.now();
    const doFetch = this.opts.fetch ?? fetch;
    const content = req.content.map((c) =>
      c.type === "text"
        ? { type: "text", text: c.text }
        : { type: "image_url", image_url: { url: `data:${c.mediaType};base64,${c.base64}` } },
    );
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
          max_tokens: req.maxTokens ?? 16_000,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content },
          ],
          response_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true } },
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 300_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError("openai-compatible", `request failed: ${(error as Error).message}`);
    }
    if (!res.ok) {
      const transient = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new ProviderUnavailableError("openai-compatible", `HTTP ${res.status}`, transient);
    }
    const body = (await res.json()) as ChatCompletion;
    const choice = body.choices?.[0];
    const inputTokens = body.usage?.prompt_tokens ?? 0;
    const outputTokens = body.usage?.completion_tokens ?? 0;
    const price = this.opts.usdPerMTok;
    const usage = {
      inputTokens,
      outputTokens,
      costUsd: price ? (inputTokens * price.input + outputTokens * price.output) / 1_000_000 : 0,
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
