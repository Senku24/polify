import { describe, expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { loadEnv } from "@polify/config";
import { AnthropicProvider, createProviders, FirecrawlSearch, llmCostUsd, OpenAICompatibleProvider, OpenAIProvider, ProviderUnavailableError } from "../src/index";

const Out = z.object({ answer: z.number().min(0).max(1) });
const req = (model = "claude-opus-5-5") => ({
  model,
  system: "sys",
  content: [{ type: "text" as const, text: "hi" }],
  jsonSchema: { type: "object", properties: { answer: { type: "number" } }, required: ["answer"], additionalProperties: false },
  schema: Out,
  schemaName: "out",
});

function fakeClient(reply: Partial<Anthropic.Beta.BetaMessage>, seen: unknown[] = []) {
  const message = {
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    stop_details: null,
    content: [],
    usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    ...reply,
  };
  return {
    beta: {
      messages: {
        create: async (params: unknown) => {
          seen.push(params);
          return message;
        },
      },
    },
  } as unknown as Anthropic;
}

describe("anthropic provider", () => {
  test("sends structured output, adaptive thinking and default fallbacks; validates the reply", async () => {
    const seen: any[] = [];
    const llm = new AnthropicProvider({ client: fakeClient({ content: [{ type: "text", text: '{"answer":0.4}', citations: null }] as any }, seen) });
    const res = await llm.structured(req());
    expect(res.value).toEqual({ answer: 0.4 });
    expect(res.usage.costUsd).toBeCloseTo(llmCostUsd("claude-opus-5-5", 1000, 500), 10);
    expect(seen[0]).toMatchObject({
      thinking: { type: "adaptive" },
      fallbacks: "default",
      betas: ["server-side-fallback-2026-07-01"],
      output_config: { format: { type: "json_schema" } },
    });
  });

  test("models without fallback support omit the parameter", async () => {
    const seen: any[] = [];
    const llm = new AnthropicProvider({ client: fakeClient({ content: [{ type: "text", text: '{"answer":1}' }] as any }, seen) });
    await llm.structured(req("claude-haiku-5-5"));
    expect(seen[0].fallbacks).toBeUndefined();
  });

  test("refusal and out-of-range values are reported, not returned as data", async () => {
    const refused = await new AnthropicProvider({
      client: fakeClient({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } as any }),
    }).structured(req());
    expect(refused).toMatchObject({ value: null, refused: true });
    const invalid = await new AnthropicProvider({ client: fakeClient({ content: [{ type: "text", text: '{"answer":3}' }] as any }) }).structured(req());
    expect(invalid.value).toBeNull();
    expect(invalid.issues[0]).toContain("answer");
  });
});

function fakeFetch(status: number, body: unknown, seen: { url: string; body: any }[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

const completion = (content: string, extra: Record<string, unknown> = {}) => ({
  model: "gpt-5-2025-08-07",
  choices: [{ message: { content, refusal: null }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1000, completion_tokens: 500 },
  ...extra,
});

describe("openai provider", () => {
  test("gpt-5 gets reasoning parameters, strict json_schema and table pricing", async () => {
    const seen: { url: string; body: any }[] = [];
    const llm = new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(200, completion('{"answer":0.25}'), seen) });
    const res = await llm.structured({ ...req("gpt-5"), effort: "max" });
    expect(res.value).toEqual({ answer: 0.25 });
    expect(seen[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(seen[0]!.body).toMatchObject({
      model: "gpt-5",
      max_completion_tokens: 16_000,
      reasoning_effort: "high",
      response_format: { type: "json_schema", json_schema: { name: "out", strict: true } },
    });
    expect(seen[0]!.body.max_tokens).toBeUndefined();
    expect(seen[0]!.body.messages[0].role).toBe("developer");
    expect(res.usage.costUsd).toBeCloseTo(llmCostUsd("gpt-5", 1000, 500), 10);
    expect(res.usage.costUsd).toBeGreaterThan(0);
  });

  test("bad keys and exhausted quota are permanent with the API's reason; rate limits are transient", async () => {
    const auth = await new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(401, { error: { code: "invalid_api_key", message: "Incorrect API key" } }) })
      .structured(req("gpt-5"))
      .catch((e) => e);
    expect(auth).toBeInstanceOf(ProviderUnavailableError);
    expect((auth as ProviderUnavailableError).transient).toBe(false);
    expect((auth as Error).message).toContain("invalid_api_key");
    const quota = await new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } }) })
      .structured(req("gpt-5"))
      .catch((e) => e);
    expect((quota as ProviderUnavailableError).transient).toBe(false);
    const limited = await new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(429, { error: { code: "rate_limit_exceeded", message: "slow down" } }) })
      .structured(req("gpt-5"))
      .catch((e) => e);
    expect((limited as ProviderUnavailableError).transient).toBe(true);
  });

  test("refusals and truncation are reported, not returned as data", async () => {
    const refused = await new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(200, { choices: [{ message: { content: null, refusal: "no" }, finish_reason: "stop" }] }) }).structured(req("gpt-5"));
    expect(refused).toMatchObject({ value: null, refused: true });
    const cut = await new OpenAIProvider({ apiKey: "k", fetch: fakeFetch(200, completion('{"ans', { choices: [{ message: { content: '{"ans' }, finish_reason: "length" }] })) }).structured(req("gpt-5"));
    expect(cut.value).toBeNull();
    expect(cut.issues[0]).toContain("token limit");
  });

  test("compatible endpoints keep max_tokens and are costed at zero", async () => {
    const seen: { url: string; body: any }[] = [];
    const llm = new OpenAICompatibleProvider({ baseUrl: "http://localhost:11434/v1/", fetch: fakeFetch(200, completion('{"answer":1}'), seen) });
    const res = await llm.structured(req("gpt-5"));
    expect(seen[0]!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(seen[0]!.body.max_tokens).toBe(16_000);
    expect(seen[0]!.body.reasoning_effort).toBeUndefined();
    expect(res.usage.costUsd).toBe(0);
  });
});

describe("provider factory", () => {
  const base = { DATABASE_URL: "postgresql://x/y_test", FIRECRAWL_API_KEY: "fc" };
  test("defaults to OpenAI gpt-5 and reports a missing OPENAI_API_KEY", () => {
    const env = loadEnv({ ...base });
    expect(env.LLM_FORECAST_PROVIDER).toBe("openai");
    expect(env.LLM_FORECAST_MODEL).toBe("gpt-5");
    expect(env.LLM_VISION_MODEL).toBe("gpt-5-mini");
    expect(createProviders(env)).toMatchObject({ forecast: null, missing: ["OPENAI_API_KEY"] });
    expect(createProviders(loadEnv({ ...base, OPENAI_API_KEY: " sk-test " })).forecast?.name).toBe("openai");
  });
  test("anthropic remains selectable", () => {
    const p = createProviders(loadEnv({ ...base, LLM_FORECAST_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "a" }));
    expect(p.forecast?.name).toBe("anthropic");
  });
});

describe("firecrawl search", () => {
  const now = new Date("2026-12-03T00:00:00Z");

  test("parses web and news results with publication dates and cost", async () => {
    const fc = new FirecrawlSearch({
      apiKey: "test",
      usdPerCredit: 0.002,
      now: () => now,
      fetch: fakeFetch(200, {
        success: true,
        creditsUsed: 5,
        data: {
          web: [
            { url: "https://www.example.com/a", title: "A", markdown: "Body A", metadata: { "article:published_time": "2026-12-01T10:00:00Z", "og:site_name": "Example" } },
            { url: "javascript:alert(1)", title: "bad", markdown: "x" },
            { url: "https://empty.example.com", title: "empty", markdown: "" },
          ],
          news: [{ url: "https://news.example.com/b", title: "B", snippet: "Body B", date: "3 hours ago" }],
        },
      }),
    });
    const res = await fc.search({ query: "fed" });
    expect(res.costUsd).toBeCloseTo(0.01, 10);
    expect(res.documents.map((d) => d.url)).toEqual(["https://www.example.com/a", "https://news.example.com/b"]);
    expect(res.documents[0]).toMatchObject({ publisher: "Example", retrievedAt: now });
    expect(res.documents[0]!.publishedAt?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(res.documents[1]!.publishedAt).toBeNull(); // relative dates are not guessed
  });

  test("credit exhaustion is permanent; rate limits are transient", async () => {
    const out = await new FirecrawlSearch({ apiKey: "t", usdPerCredit: 0, fetch: fakeFetch(402, {}) }).search({ query: "q" }).catch((e) => e);
    expect(out).toBeInstanceOf(ProviderUnavailableError);
    expect((out as ProviderUnavailableError).transient).toBe(false);
    const limited = await new FirecrawlSearch({ apiKey: "t", usdPerCredit: 0, fetch: fakeFetch(429, {}) }).search({ query: "q" }).catch((e) => e);
    expect((limited as ProviderUnavailableError).transient).toBe(true);
  });
});
