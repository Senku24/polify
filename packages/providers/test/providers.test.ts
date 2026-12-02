import { describe, expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AnthropicProvider, FirecrawlSearch, llmCostUsd, ProviderUnavailableError } from "../src/index";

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

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
}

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
