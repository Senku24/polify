import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createAdapters } from "@polify/adapters";
import { prisma } from "@polify/db";
import { claim } from "@polify/queue";
import { FIXTURE_ADAPTER_CONFIG, fixtureFetch, pmMarket, pmMulti, type FixtureFetchOptions } from "../../../fixtures/venues/fixture-fetch";
import { createAnalysis, getStatus, IntakeError, retryAnalysis, runResolve, selectCandidate } from "../src/index";

const OWNER = "test-owner-a";
const OTHER = "test-owner-b";
const KALSHI_EVENT = "https://kalshi.com/markets/kxnewpope/new-pope/kxnewpope-70";
const PM_SINGLE = `https://polymarket.com/market/${pmMarket[0].slug}`;

const ctx = (opts: FixtureFetchOptions = {}, attempt = 1, maxAttempts = 5) => ({
  adapters: createAdapters({ ...FIXTURE_ADAPTER_CONFIG, fetch: fixtureFetch(opts) }),
  attempt,
  maxAttempts,
});

let keyN = 0;
const key = () => `test-key-${Date.now()}-${keyN++}`;

async function reset() {
  await prisma.job.deleteMany({});
  await prisma.analysisRequest.deleteMany({});
  await prisma.ruleVersion.deleteMany({});
  await prisma.market.deleteMany({});
}

beforeAll(async () => {
  await reset();
  await prisma.user.deleteMany({ where: { id: { in: [OWNER, OTHER] } } });
  for (const id of [OWNER, OTHER]) await prisma.user.create({ data: { id, name: id, email: `${id}@example.test` } });
});
beforeEach(reset);
afterAll(async () => {
  await reset();
  await prisma.user.deleteMany({ where: { id: { in: [OWNER, OTHER] } } });
  await prisma.$disconnect();
});

async function created(url: string, quantity = 100) {
  const { request } = await createAnalysis(OWNER, { url, quantity }, key());
  return request.id;
}

describe("intake", () => {
  test("creates the request and its resolve job atomically", async () => {
    const id = await created(KALSHI_EVENT);
    const jobs = await prisma.job.findMany({ where: { kind: "analysis.resolve" } });
    expect(jobs.length).toBe(1);
    expect(jobs[0]!.payload).toEqual({ requestId: id });
  });

  test("same key + same payload replays the original; changed payload is 409", async () => {
    const k = key();
    const a = await createAnalysis(OWNER, { url: KALSHI_EVENT, quantity: 100 }, k);
    const b = await createAnalysis(OWNER, { url: KALSHI_EVENT, quantity: 100 }, k);
    expect(b).toMatchObject({ replayed: true, request: { id: a.request.id } });
    const err = await createAnalysis(OWNER, { url: KALSHI_EVENT, quantity: 200 }, k).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IntakeError);
    expect((err as IntakeError).status).toBe(409);
    expect(await prisma.job.count()).toBe(1);
  });

  test("concurrent duplicate submissions create exactly one request", async () => {
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => createAnalysis(OWNER, { url: KALSHI_EVENT, quantity: 100 }, k)),
    );
    expect(new Set(results.map((r) => r.request.id)).size).toBe(1);
    expect(await prisma.analysisRequest.count()).toBe(1);
  });

  test("the same key is independent per owner", async () => {
    const k = key();
    const a = await createAnalysis(OWNER, { url: KALSHI_EVENT, quantity: 100 }, k);
    const b = await createAnalysis(OTHER, { url: KALSHI_EVENT, quantity: 100 }, k);
    expect(a.request.id).not.toBe(b.request.id);
  });

  test("unsupported venue is rejected at intake without creating a request", async () => {
    const err = await createAnalysis(OWNER, { url: "https://manifold.markets/x", quantity: 100 }, key()).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: "unsupported_venue" });
    expect(await prisma.analysisRequest.count()).toBe(0);
  });
});

describe("resolve: multi-child event waits for a choice", () => {
  test("Kalshi event → needs_selection with every open child, never auto-picked", async () => {
    const id = await created(KALSHI_EVENT);
    await runResolve(id, ctx());
    const s = await getStatus(OWNER, id);
    expect(s?.state).toBe("needs_selection");
    if (s?.state !== "needs_selection") return;
    expect(s.candidates.length).toBe(6);
    expect(s.eventTitle).toContain("Pope");
    expect(s.candidates.every((c) => c.conflictingQualifiers.some((q) => q.startsWith("Outcome:")))).toBe(true);
    const r = await prisma.analysisRequest.findUniqueOrThrow({ where: { id } });
    expect(r.selectedMarketId).toBeNull();
  });

  test("Polymarket event → needs_selection", async () => {
    const id = await created(`https://polymarket.com/event/${pmMulti[0].slug}`);
    await runResolve(id, ctx());
    const s = await getStatus(OWNER, id);
    expect(s?.state).toBe("needs_selection");
    if (s?.state === "needs_selection") expect(s.candidates.length).toBe(pmMulti[0].markets.length);
  });

  test("selection resumes once; a second or stale selection is 409", async () => {
    const id = await created(KALSHI_EVENT);
    await runResolve(id, ctx());
    const s = await getStatus(OWNER, id);
    if (s?.state !== "needs_selection") throw new Error("expected needs_selection");
    const ppar = s.candidates.find((c) => c.nativeId === "KXNEWPOPE-70-PPAR")!;

    await selectCandidate(OWNER, id, ppar.candidateId);
    const again = await selectCandidate(OWNER, id, ppar.candidateId).catch((e: unknown) => e);
    expect(again).toMatchObject({ status: 409 });
    expect(await prisma.job.count({ where: { kind: "analysis.resolve", status: "pending" } })).toBe(2); // initial + resume

    // Finish identification with the chosen contract.
    await prisma.job.updateMany({ where: { kind: "analysis.resolve" }, data: { status: "done", dedupeKey: null } });
    await runResolve(id, ctx());
    const after = await getStatus(OWNER, id);
    expect(after?.state).toBe("researching");
    if (after?.state !== "researching") return;
    expect(after.contract).toMatchObject({ venue: "kalshi", nativeId: "KXNEWPOPE-70-PPAR", outcomeLabel: "Pietro Parolin" });
    expect(after.rules?.text).toContain("Pietro Parolin");
    expect(after.rules?.settlementAuthority).toContain("the Vatican");
    const research = await claim("t", ["analysis.research"], 1000);
    expect(research?.payload).toMatchObject({ requestId: id });
  });

  test("a candidate from an earlier version is rejected", async () => {
    const id = await created(KALSHI_EVENT);
    await runResolve(id, ctx());
    const cand = await prisma.analysisCandidate.findFirstOrThrow({ where: { requestId: id } });
    await prisma.analysisRequest.update({ where: { id }, data: { version: { increment: 1 } } });
    expect(await selectCandidate(OWNER, id, cand.id).catch((e: unknown) => e)).toMatchObject({ status: 409 });
  });
});

describe("resolve: single contract", () => {
  test("Polymarket market URL freezes rules and queues research", async () => {
    const id = await created(PM_SINGLE);
    await runResolve(id, ctx());
    const s = await getStatus(OWNER, id);
    expect(s?.state).toBe("researching");
    if (s?.state !== "researching") return;
    expect(s.contract.nativeId).toBe(pmMarket[0].conditionId);
    expect(s.rules?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("re-resolving the same rules reuses the frozen rule version", async () => {
    await runResolve(await created(PM_SINGLE), ctx());
    await runResolve(await created(PM_SINGLE), ctx());
    expect(await prisma.ruleVersion.count()).toBe(1);
    expect(await prisma.market.count()).toBe(1);
  });

  test("a closed market is blocked with choose_another", async () => {
    const id = await created(PM_SINGLE);
    await runResolve(id, ctx({ transform: (u, b) => (u.pathname === "/markets" ? b.map((m: any) => ({ ...m, closed: true })) : b) }));
    expect(await getStatus(OWNER, id)).toMatchObject({ state: "blocked", error: { code: "market_closed", recovery: "choose_another" } });
  });

  test("a non-$1 Kalshi contract is blocked as unsupported", async () => {
    const id = await created("https://kalshi.com/markets/kxelonmars/elon-mars/kxelonmars-99");
    await runResolve(
      id,
      ctx({ transform: (_u, b) => (b.event ? { event: { ...b.event, markets: b.event.markets.map((m: any) => ({ ...m, notional_value_dollars: "10.0000" })) } } : b) }),
    );
    expect(await getStatus(OWNER, id)).toMatchObject({ state: "blocked", error: { code: "unsupported_payout" } });
  });

  test("unknown market is blocked with correct_input", async () => {
    const id = await created("https://polymarket.com/event/does-not-exist");
    await runResolve(id, ctx());
    expect(await getStatus(OWNER, id)).toMatchObject({ state: "blocked", error: { code: "market_not_found", recovery: "correct_input" } });
  });
});

describe("resolve: failures and recovery", () => {
  const down = { failWhen: () => true };

  test("transient venue failure rethrows for the queue to retry, then blocks on the last attempt", async () => {
    const id = await created(KALSHI_EVENT);
    await expect(runResolve(id, ctx(down, 1, 2))).rejects.toThrow();
    expect((await getStatus(OWNER, id))?.stage).toContain("retrying");
    await runResolve(id, ctx(down, 2, 2));
    expect(await getStatus(OWNER, id)).toMatchObject({ state: "blocked", error: { code: "provider_unavailable", recovery: "retry" } });
  }, 20_000);

  test("retry re-queues a temporarily blocked request", async () => {
    const id = await created(KALSHI_EVENT);
    await runResolve(id, ctx(down, 1, 1));
    await prisma.job.updateMany({ data: { status: "done", dedupeKey: null } });
    await retryAnalysis(OWNER, id);
    expect((await getStatus(OWNER, id))?.state).toBe("queued");
    await runResolve(id, ctx());
    expect((await getStatus(OWNER, id))?.state).toBe("needs_selection");
  }, 20_000);

  test("a duplicate resolve job for a finished request is a no-op", async () => {
    const id = await created(PM_SINGLE);
    await runResolve(id, ctx());
    const before = await prisma.analysisRequest.findUniqueOrThrow({ where: { id } });
    await runResolve(id, ctx());
    const after = await prisma.analysisRequest.findUniqueOrThrow({ where: { id } });
    expect(after.version).toBe(before.version);
  });
});

describe("owner isolation", () => {
  test("another owner can't read, select or retry", async () => {
    const id = await created(KALSHI_EVENT);
    await runResolve(id, ctx());
    expect(await getStatus(OTHER, id)).toBeNull();
    const cand = await prisma.analysisCandidate.findFirstOrThrow({ where: { requestId: id } });
    expect(await selectCandidate(OTHER, id, cand.id).catch((e: unknown) => e)).toMatchObject({ status: 404 });
    expect(await retryAnalysis(OTHER, id).catch((e: unknown) => e)).toMatchObject({ status: 404 });
  });
});
