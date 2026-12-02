import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createAdapters } from "@polify/adapters";
import { prisma } from "@polify/db";
import { POLICY_V1 } from "@polify/domain";
import { ProviderUnavailableError } from "@polify/providers";
import { FIXTURE_ADAPTER_CONFIG, fixtureFetch, pmMarket, type FixtureFetchOptions } from "../../../fixtures/venues/fixture-fetch";
import {
  cacheWindowMs,
  canonicalizeUrl,
  createAnalysis,
  ForecastInvalidError,
  generateForecast,
  getStatus,
  IntakeError,
  loadRevision,
  refreshAnalysis,
  repriceAnalysis,
  runPrice,
  runResearch,
  runResolve,
  selectEvidence,
  verifyRevision,
  type ForecastContext,
  type PriceJobPayload,
  type ResearchJobPayload,
  type ResearchSettings,
} from "../src/index";
import { ensureUsers, resetDb } from "./db";
import { doc, FakeLlm, FakeSearch, goodForecast } from "./fakes";

const OWNER = "test-owner-research";
const PM_SINGLE = `https://polymarket.com/market/${pmMarket[0].slug}`;
const SETTINGS: ResearchSettings = { model: "claude-opus-5-5", effort: "high", maxSources: 8, minSources: 2, spendCapUsd: 1.5, cacheMaxMin: 15 };

const adapters = (opts: FixtureFetchOptions = {}) => createAdapters({ ...FIXTURE_ADAPTER_CONFIG, fetch: fixtureFetch(opts) });

let keyN = 0;
const key = () => `research-key-${Date.now()}-${keyN++}`;

beforeAll(() => ensureUsers([OWNER]));
beforeEach(resetDb);
afterAll(async () => {
  await resetDb();
  await prisma.user.deleteMany({ where: { id: OWNER } });
  await prisma.$disconnect();
});

async function pendingPayload<T>(kind: string, requestId: string): Promise<T> {
  const job = await prisma.job.findFirstOrThrow({
    where: { kind, status: "pending", payload: { path: ["requestId"], equals: requestId } },
    orderBy: { createdAt: "desc" },
  });
  return job.payload as T;
}

interface FlowOptions {
  search?: FakeSearch;
  llm?: FakeLlm;
  venue?: FixtureFetchOptions;
  priceAttempt?: [number, number];
}

/** Drive one request through resolve → research → price with fakes. */
async function toReady(opts: FlowOptions = {}, quantity = 100) {
  const search = opts.search ?? new FakeSearch([doc(1), doc(2), doc(3)]);
  const llm = opts.llm ?? new FakeLlm([{}]);
  const { request } = await createAnalysis(OWNER, { url: PM_SINGLE, quantity }, key());
  await runResolve(request.id, { adapters: adapters(), attempt: 1, maxAttempts: 5 });
  await runResearch(await pendingPayload<ResearchJobPayload>("analysis.research", request.id), {
    providers: { forecast: llm, search, missing: [] },
    settings: SETTINGS,
    attempt: 1,
    maxAttempts: 5,
  });
  const [attempt, maxAttempts] = opts.priceAttempt ?? [1, 5];
  const r = await prisma.analysisRequest.findUniqueOrThrow({ where: { id: request.id } });
  if (r.state === "pricing") {
    await runPrice(await pendingPayload<PriceJobPayload>("analysis.price", request.id), {
      adapters: adapters(opts.venue),
      policy: POLICY_V1,
      attempt,
      maxAttempts,
    });
  }
  return { id: request.id, search, llm };
}

/* ---------------- evidence ---------------- */

describe("evidence", () => {
  test("canonical URLs drop tracking params, AMP and www", () => {
    expect(canonicalizeUrl("http://www.example.com/a/story/amp/?utm_source=x&id=2#top")).toBe("https://example.com/a/story?id=2");
    expect(canonicalizeUrl("https://m.example.com/b/?fbclid=1")).toBe("https://example.com/b");
  });

  test("cutoff, dedupe (URL and syndicated copies) and authority preference", () => {
    const cutoff = new Date("2026-12-02T00:00:00Z");
    const docs = [
      doc(1),
      doc(1, { url: "https://www.news1.example.com/fed/story-1/" }), // same canonical URL
      doc(2, { title: doc(1).title, url: "https://syndicate.example.com/x" }), // syndicated title
      doc(3, { publishedAt: new Date("2026-12-05T00:00:00Z") }), // after cutoff
      doc(4, { url: "https://www.federalreserve.gov/newsevents/pressreleases/x.htm", title: "FOMC statement" }),
    ];
    const sel = selectEvidence(docs, { cutoff, terms: ["fed", "rates"], authority: ["federalreserve.gov"], max: 10 });
    expect(sel.droppedAfterCutoff).toBe(1);
    expect(sel.droppedDuplicates).toBe(2);
    expect(sel.items.map((i) => i.sourceId)).toEqual(["E1", "E2"]);
    expect(sel.items[0]!.url).toContain("federalreserve.gov");
    expect(sel.items[0]!.passage.length).toBeGreaterThan(0);
  });

  test("cache window shortens near the deadline and closes after it", () => {
    const now = new Date("2026-12-03T00:00:00Z");
    expect(cacheWindowMs(now, null, 15)).toBe(15 * 60_000);
    expect(cacheWindowMs(now, new Date("2026-12-04T00:00:00Z"), 15)).toBe(15 * 60_000);
    expect(cacheWindowMs(now, new Date("2026-12-03T02:00:00Z"), 15)).toBe(5 * 60_000);
    expect(cacheWindowMs(now, new Date("2026-12-03T00:10:00Z"), 15)).toBe(60_000);
    expect(cacheWindowMs(now, new Date("2026-12-02T00:00:00Z"), 15)).toBe(0);
  });
});

/* ---------------- forecast validation ---------------- */

const fctx = (): ForecastContext => ({
  question: "Will the Fed cut 50+ bps?",
  outcomeLabel: null,
  yesLabel: "Yes",
  noLabel: "No",
  venue: "polymarket",
  deadline: new Date("2026-12-09T23:59:00Z"),
  timezone: "UTC",
  rulesText: "Resolves YES if the upper bound falls by 50 bps or more.",
  ruleHash: "h",
  settlementAuthority: "federalreserve.gov",
  cutoff: new Date(),
  evidence: selectEvidence([doc(1), doc(2), doc(3)], { cutoff: new Date(), terms: ["fed"], authority: [], max: 5 }).items,
});
const gopts = (llm: FakeLlm) => ({ llm, model: "claude-opus-5-5", effort: "high" as const, canAffordRepair: () => true });

describe("forecast", () => {
  test("valid output is accepted without repair; retrieved text is fenced as untrusted", async () => {
    const llm = new FakeLlm([{}]);
    const run = await generateForecast(fctx(), gopts(llm));
    expect(llm.prompts.length).toBe(1);
    expect(run.forecast).toMatchObject({ abstained: false, pYes: "0.1200", pLow: "0.0600", pHigh: "0.2000", citationFailures: 0 });
    expect(llm.prompts[0]).toContain('<evidence id="E1">');
  });

  test("an unknown citation triggers one repair; a clean repair replaces it", async () => {
    const bad = { claims: [{ text: "Made-up claim", evidence_ids: ["E9"], stance: "context" as const }] };
    const llm = new FakeLlm([bad, {}]);
    const run = await generateForecast(fctx(), gopts(llm));
    expect(llm.prompts.length).toBe(2);
    expect(llm.prompts[1]).toContain("cites no valid evidence ID");
    expect(run.forecast.citationFailures).toBe(0);
  });

  test("claims still unsupported after repair are flagged, not trusted", async () => {
    const bad = { claims: [{ text: "Made-up claim", evidence_ids: ["E9", "E1"], stance: "context" as const }] };
    const llm = new FakeLlm([bad, bad]);
    const run = await generateForecast(fctx(), gopts(llm));
    expect(run.forecast.claims[0]).toMatchObject({ flagged: true, evidenceIds: ["E1"] });
    expect(run.forecast.citationFailures).toBe(1);
  });

  test("range must contain the estimate; two invalid answers fail", async () => {
    const llm = new FakeLlm([{ probability_yes: 0.5, range_low: 0.6, range_high: 0.7 }]);
    await expect(generateForecast(fctx(), gopts(llm))).rejects.toBeInstanceOf(ForecastInvalidError);
    expect(llm.prompts.length).toBe(2);
  });

  test("a refusal becomes an abstention", async () => {
    const run = await generateForecast(fctx(), gopts(new FakeLlm([{ refuse: true }])));
    expect(run.forecast).toMatchObject({ abstained: true, pYes: null });
  });
});

/* ---------------- end-to-end with fixtures ---------------- */

describe("research → pricing → report", () => {
  test("publishes an immutable, reproducible revision and a ready status", async () => {
    const { id } = await toReady();
    const s = await getStatus(OWNER, id);
    expect(s?.state).toBe("ready");
    if (s?.state !== "ready") return;
    const report = s.report;
    expect(report.revision).toBe(1);
    expect(["YES", "NO", "PASS"]).toContain(report.verdict);
    expect(report.forecast.probability).toBe("0.12");
    expect(report.sources.map((x) => x.id)).toEqual(["E1", "E2", "E3"]);
    expect(report.sources.filter((x) => x.cited).map((x) => x.id)).toEqual(["E1", "E2"]);
    expect(report.forecast.claims[0]!.evidenceIds).toEqual(["E1", "E2"]);
    expect(report.quote?.feeAssumption).toContain("Taker fee");
    expect(report.sides.find((x) => x.side === "NO")!.probability).toBe("0.88");
    expect(s.history).toHaveLength(1);

    const rev = await loadRevision(id);
    expect(verifyRevision(rev!)).toBe(true);

    const calls = await prisma.providerCall.findMany({ where: { requestId: id } });
    expect(calls.some((c) => c.operation === "search")).toBe(true);
    expect(calls.some((c) => c.operation === "forecast")).toBe(true);
  });

  test("insufficient evidence abstains without calling the model and yields PASS", async () => {
    const llm = new FakeLlm([{}]);
    const { id } = await toReady({ search: new FakeSearch([doc(1)]), llm });
    expect(llm.prompts.length).toBe(0);
    const s = await getStatus(OWNER, id);
    if (s?.state !== "ready") throw new Error(`expected ready, got ${s?.state}`);
    expect(s.report.verdict).toBe("PASS");
    expect(s.report.reasons).toContain("abstained");
    expect(s.report.forecast.probability).toBeNull();
    expect(s.report.forecast.abstainReason).toContain("Only 1 usable source");
  });

  test("a recent forecast for the same contract and rules is reused", async () => {
    const first = await toReady();
    const llm = new FakeLlm([{}]);
    const search = new FakeSearch([doc(1), doc(2)]);
    const second = await toReady({ llm, search });
    expect(llm.prompts.length).toBe(0);
    expect(search.queries.length).toBe(0);
    const [a, b] = await Promise.all([loadRevision(first.id), loadRevision(second.id)]);
    expect(b!.forecastId).toBe(a!.forecastId);
  });

  test("price service down on the last attempt publishes research-only", async () => {
    const { id } = await toReady({ venue: { failWhen: (u) => u.hostname === "clob.test" }, priceAttempt: [5, 5] });
    const s = await getStatus(OWNER, id);
    if (s?.state !== "ready") throw new Error(`expected ready, got ${s?.state}`);
    expect(s.report.verdict).toBe("RESEARCH_ONLY");
    expect(s.report.reasons).toEqual(["pricing_unavailable"]);
    expect(s.report.quote).toBeNull();
    expect(verifyRevision((await loadRevision(id))!)).toBe(true);
  });

  test("transient venue failure before the last attempt rethrows for retry", async () => {
    const { request } = await createAnalysis(OWNER, { url: PM_SINGLE, quantity: 100 }, key());
    await runResolve(request.id, { adapters: adapters(), attempt: 1, maxAttempts: 5 });
    await runResearch(await pendingPayload<ResearchJobPayload>("analysis.research", request.id), {
      providers: { forecast: new FakeLlm([{}]), search: new FakeSearch([doc(1), doc(2)]), missing: [] },
      settings: SETTINGS,
      attempt: 1,
      maxAttempts: 5,
    });
    const payload = await pendingPayload<PriceJobPayload>("analysis.price", request.id);
    const err = await runPrice(payload, {
      adapters: adapters({ failWhen: (u) => u.hostname === "clob.test" }),
      policy: POLICY_V1,
      attempt: 1,
      maxAttempts: 5,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((await prisma.analysisRequest.findUniqueOrThrow({ where: { id: request.id } })).state).toBe("pricing");
  });

  test("changed rules at publication invalidate the forecast and re-research", async () => {
    const changed = (u: URL, body: any) => {
      if (u.hostname === "gamma.test" && u.pathname === "/markets") body[0].description += " Amended clause.";
      return body;
    };
    const { id } = await toReady({ venue: { transform: changed } });
    const r = await prisma.analysisRequest.findUniqueOrThrow({ where: { id }, include: { ruleVersion: true } });
    expect(r.state).toBe("researching");
    expect(r.researchCycles).toBe(1);
    expect(r.ruleVersion!.ruleText).toContain("Amended clause.");
    const payload = await pendingPayload<ResearchJobPayload>("analysis.research", id);
    expect(payload.fresh).toBe(true);
    expect(await prisma.reportRevision.count({ where: { requestId: id } })).toBe(0);
  });

  test("missing provider credentials block with a clear cause", async () => {
    const { request } = await createAnalysis(OWNER, { url: PM_SINGLE, quantity: 100 }, key());
    await runResolve(request.id, { adapters: adapters(), attempt: 1, maxAttempts: 5 });
    await runResearch(await pendingPayload<ResearchJobPayload>("analysis.research", request.id), {
      providers: { forecast: null, search: null, missing: ["ANTHROPIC_API_KEY", "FIRECRAWL_API_KEY"] },
      settings: SETTINGS,
      attempt: 1,
      maxAttempts: 5,
    });
    const s = await getStatus(OWNER, request.id);
    expect(s).toMatchObject({ state: "blocked", error: { code: "provider_unavailable", recovery: "retry" } });
  });

  test("rejected search credentials block instead of retrying", async () => {
    const search = new FakeSearch([], { failWith: new ProviderUnavailableError("fake-search", "HTTP 401", false) });
    const { id } = await toReady({ search });
    const s = await getStatus(OWNER, id);
    expect(s).toMatchObject({ state: "blocked", error: { code: "provider_unavailable" } });
  });
});

/* ---------------- reprice & refresh ---------------- */

describe("reprice and refresh", () => {
  const rctx = () => ({ adapters: adapters(), policy: POLICY_V1, forecastMaxAgeH: 24 });

  test("reprice adds a linked revision at the new size; same key replays; changed size conflicts", async () => {
    const { id } = await toReady();
    const k = key();
    const a = await repriceAnalysis(OWNER, id, 250, k, rctx());
    expect(a).toEqual({ revision: 2, replayed: false });
    expect(await repriceAnalysis(OWNER, id, 250, k, rctx())).toEqual({ revision: 2, replayed: true });
    const err = await repriceAnalysis(OWNER, id, 300, k, rctx()).catch((e: unknown) => e);
    expect((err as IntakeError).status).toBe(409);

    const [r1, r2] = await Promise.all([loadRevision(id, 1), loadRevision(id, 2)]);
    expect(r2!.forecastId).toBe(r1!.forecastId); // research reused; freshness not extended
    expect(r2!.quantity).toBe(250);
    expect(verifyRevision(r2!)).toBe(true);
    const s = await getStatus(OWNER, id);
    if (s?.state !== "ready") throw new Error("expected ready");
    expect(s.report.revision).toBe(2);
    expect(s.history.map((h) => h.revision)).toEqual([1, 2]);
  });

  test("reprice refuses stale research and changed rules", async () => {
    const { id } = await toReady();
    const old = await repriceAnalysis(OWNER, id, 100, key(), { ...rctx(), now: () => new Date(Date.now() + 25 * 3_600_000) }).catch((e: unknown) => e);
    expect((old as IntakeError).code).toBe("requires_refresh");

    const changed = adapters({
      transform: (u, body) => {
        if (u.hostname === "gamma.test" && u.pathname === "/markets") body[0].description += " Amended.";
        return body;
      },
    });
    const err = await repriceAnalysis(OWNER, id, 100, key(), { ...rctx(), adapters: changed }).catch((e: unknown) => e);
    expect((err as IntakeError).code).toBe("rules_changed");
  });

  test("refresh starts fresh research and keeps earlier revisions; quota applies", async () => {
    const { id } = await toReady();
    await refreshAnalysis(OWNER, id, { researchPerHour: 10 });
    const r = await prisma.analysisRequest.findUniqueOrThrow({ where: { id } });
    expect(r.state).toBe("researching");
    expect((await pendingPayload<ResearchJobPayload>("analysis.research", id)).fresh).toBe(true);
    expect(await prisma.reportRevision.count({ where: { requestId: id } })).toBe(1);

    // Two events so far (create + refresh): a limit of 2 blocks the next charge.
    const err = await createAnalysis(OWNER, { url: PM_SINGLE, quantity: 100 }, key(), { researchPerHour: 2 }).catch((e: unknown) => e);
    expect((err as IntakeError).status).toBe(429);
  });

  test("refreshed research ignores the cache, keeps the last size and publishes a new revision", async () => {
    const { id } = await toReady();
    await repriceAnalysis(OWNER, id, 50, key(), rctx());
    await refreshAnalysis(OWNER, id, { researchPerHour: 10 });
    const llm = new FakeLlm([goodForecast({ probability_yes: 0.3, range_low: 0.2, range_high: 0.4 })]);
    await runResearch(await pendingPayload<ResearchJobPayload>("analysis.research", id), {
      providers: { forecast: llm, search: new FakeSearch([doc(5), doc(6)]), missing: [] },
      settings: SETTINGS,
      attempt: 1,
      maxAttempts: 5,
    });
    expect(llm.prompts.length).toBe(1);
    await runPrice(await pendingPayload<PriceJobPayload>("analysis.price", id), { adapters: adapters(), policy: POLICY_V1, attempt: 1, maxAttempts: 5 });
    const s = await getStatus(OWNER, id);
    if (s?.state !== "ready") throw new Error("expected ready");
    expect(s.report.revision).toBe(3);
    expect(s.report.quantity).toBe(50);
    expect(s.report.forecast.probability).toBe("0.3");
    expect(s.history[0]!.evidenceCutoff).not.toBe(s.history[2]!.evidenceCutoff);
  });
});
