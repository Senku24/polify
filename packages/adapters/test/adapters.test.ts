import { describe, expect, test } from "bun:test";
import { decide, POLICY_V1 } from "@polify/domain";
import { complementAsks, createAdapters, createHttp, parseVenueUrl, VenueUnavailableError } from "../src/index";
import {
  FIXTURE_ADAPTER_CONFIG,
  fixtureFetch,
  loadFixture as load,
  pmMarket,
  pmMulti,
  pmSingle,
} from "../../../fixtures/venues/fixture-fetch";

const NOW = new Date("2026-12-03T00:00:00Z");

const adapters = () => createAdapters({ ...FIXTURE_ADAPTER_CONFIG, fetch: fixtureFetch(), now: () => NOW });

describe("parseVenueUrl", () => {
  test("accepts allowlisted https hosts, with or without www", () => {
    expect(parseVenueUrl("https://polymarket.com/event/x")).toMatchObject({ ok: true, venue: "polymarket" });
    expect(parseVenueUrl("https://www.kalshi.com/markets/kxfed")).toMatchObject({ ok: true, venue: "kalshi" });
  });
  test.each([
    ["http://polymarket.com/event/x", "invalid_url"],
    ["https://polymarket.com.evil.io/event/x", "unsupported_venue"],
    ["https://evilpolymarket.com/event/x", "unsupported_venue"],
    ["https://user:pw@kalshi.com/markets/x", "invalid_url"],
    ["https://kalshi.com:8443/markets/x", "invalid_url"],
    ["https://manifold.markets/x", "unsupported_venue"],
    ["not a url", "invalid_url"],
  ])("rejects %s", (raw, code) => {
    expect(parseVenueUrl(raw)).toMatchObject({ ok: false, code });
  });
});

describe("Polymarket adapter", () => {
  const pm = adapters().polymarket;

  test("event URL with several children returns them all for selection", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/event/${pmMulti[0].slug}`));
    expect(r.kind).toBe("event");
    if (r.kind !== "event") return;
    expect(r.children.length).toBe(pmMulti[0].markets.length);
    expect(r.children.every((c) => c.standardBinary)).toBe(true);
    expect(new Set(r.children.map((c) => c.nativeId)).size).toBe(r.children.length);
  });

  test("event + market slug resolves to exactly that child", async () => {
    const child = pmMulti[0].markets[2];
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/event/${pmMulti[0].slug}/${child.slug}?tid=123`));
    expect(r).toMatchObject({ kind: "market", market: { nativeId: child.conditionId, outcomeLabel: child.groupItemTitle } });
  });

  test("single-market event resolves directly; locale prefix is ignored", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/es/event/${pmSingle[0].slug}`));
    expect(r.kind).toBe("market");
  });

  test("/market/<slug> resolves", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/market/${pmMarket[0].slug}`));
    expect(r).toMatchObject({ kind: "market", market: { yesLabel: "Yes", noLabel: "No", status: "open" } });
  });

  test("unknown slug is not_found", async () => {
    expect((await pm.resolveUrl(new URL("https://polymarket.com/event/nope"))).kind).toBe("not_found");
  });

  test("book uses each outcome token's own asks, sorted ascending", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/market/${pmMarket[0].slug}`));
    if (r.kind !== "market") throw new Error("expected market");
    const book = await pm.getBook(r.market);
    expect(book.yesAsks.length).toBeGreaterThan(0);
    expect(book.noAsks.length).toBeGreaterThan(0);
    const prices = book.yesAsks.map((l) => Number(l.price));
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(book.observedAt).toBe(NOW.toISOString());
    expect(book.venueTime).not.toBeNull();
  });

  test("fees come from the market's feeSchedule", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/market/${pmMarket[0].slug}`));
    if (r.kind !== "market") throw new Error("expected market");
    expect(await pm.getFees(r.market)).toMatchObject({ kind: "polymarket_rate", rate: "0.01", exponent: 1 });
  });

  test("rules carry description and resolution source", async () => {
    const r = await pm.resolveUrl(new URL(`https://polymarket.com/market/${pmMarket[0].slug}`));
    if (r.kind !== "market") throw new Error("expected market");
    const rules = await pm.getRules(r.market);
    expect(rules.text.length).toBeGreaterThan(50);
    expect(rules.settlementAuthority).toContain("federalreserve.gov");
  });
});

describe("Kalshi adapter", () => {
  const k = adapters().kalshi;

  test("event URL with several children returns them for selection", async () => {
    const r = await k.resolveUrl(new URL("https://kalshi.com/markets/kxnewpope/new-pope/kxnewpope-70"));
    expect(r.kind).toBe("event");
    if (r.kind !== "event") return;
    expect(r.children.length).toBe(6);
    expect(r.children[0]).toMatchObject({ yesOutcomeId: r.children[0]!.nativeId, meta: { seriesTicker: "KXNEWPOPE" } });
  });

  test("market ticker URL resolves to that market", async () => {
    const r = await k.resolveUrl(new URL("https://kalshi.com/markets/kxnewpope/new-pope/kxnewpope-70-ppar"));
    expect(r).toMatchObject({ kind: "market", market: { nativeId: "KXNEWPOPE-70-PPAR", outcomeLabel: "Pietro Parolin" } });
  });

  test("single-market event resolves directly", async () => {
    const r = await k.resolveUrl(new URL("https://kalshi.com/markets/kxelonmars/elon-mars/kxelonmars-99"));
    expect(r).toMatchObject({ kind: "market", market: { nativeId: "KXELONMARS-99", standardBinary: true } });
  });

  test("YES asks are the complement of NO bids, sizes preserved", () => {
    expect(complementAsks([["0.40", "10"], ["0.42", "5"], ["0.30", "0"]])).toEqual([
      { price: "0.58", size: "5" },
      { price: "0.6", size: "10" },
    ]);
  });

  test("book from recorded orderbook: best YES ask = 1 − best NO bid", async () => {
    const r = await k.resolveUrl(new URL("https://kalshi.com/markets/kxelonmars/elon-mars/kxelonmars-99"));
    if (r.kind !== "market") throw new Error("expected market");
    const book = await k.getBook(r.market);
    const ob = (await load("kalshi/orderbook.json")).orderbook_fp;
    const bestNoBid = Math.max(...ob.no_dollars.map(([p]: [string]) => Number(p)));
    expect(Number(book.yesAsks[0]!.price)).toBeCloseTo(1 - bestNoBid, 10);
    expect(Number(book.noBids[0]!.price)).toBe(bestNoBid);
  });

  test("fees from series fee_type; missing series is unknown, never zero", async () => {
    const pope = await k.getMarket("KXNEWPOPE-70-PPAR");
    expect(await k.getFees(pope!)).toMatchObject({ kind: "kalshi_quadratic", rate: "0.07", balancePrecision: "0.01" });
    const r = await k.resolveUrl(new URL("https://kalshi.com/markets/kxelonmars/elon-mars/kxelonmars-99"));
    if (r.kind !== "market") throw new Error("expected market");
    expect((await k.getFees(r.market)).kind).toBe("unknown");
  });

  test("rules join primary/secondary and name settlement sources", async () => {
    const pope = await k.getMarket("KXNEWPOPE-70-PPAR");
    const rules = await k.getRules(pope!);
    expect(rules.text).toContain("Pietro Parolin");
    expect(rules.settlementAuthority).toContain("the Vatican");
    expect(rules.rulesUrl).toContain("contract_terms");
  });

  test("unknown ticker is not_found", async () => {
    expect((await k.resolveUrl(new URL("https://kalshi.com/markets/notreal/x/notreal-99"))).kind).toBe("not_found");
  });
});

describe("end-to-end on fixtures", () => {
  test("Kalshi book + fees feed the decision engine", async () => {
    const k = adapters().kalshi;
    const pope = (await k.getMarket("KXNEWPOPE-70-PPAR"))!;
    const book = { ...(await adapters().kalshi.getBook({ ...pope, nativeId: "KXELONMARS-99" })) };
    const r = decide({
      forecast: { abstained: false, pYes: "0.10", low: "0.05", high: "0.15" },
      book,
      fees: await k.getFees(pope),
      quantity: 100,
      marketStatus: "open",
      policy: POLICY_V1,
      now: NOW,
    });
    expect(["YES", "NO", "PASS"]).toContain(r.verdict);
    expect(r.sides[0]!.totalFees).not.toBeNull();
  });
});

describe("http retries", () => {
  test("retries connection resets then succeeds", async () => {
    let n = 0;
    const get = createHttp({
      venue: "kalshi",
      backoffMs: 1,
      fetch: async () => {
        if (++n < 3) throw new Error("ECONNRESET");
        return new Response('{"ok":true}', { status: 200 });
      },
    });
    expect(await get<{ ok: boolean }>("https://x.test/a")).toEqual({ ok: true });
    expect(n).toBe(3);
  });

  test("gives up with a transient VenueUnavailableError", async () => {
    const get = createHttp({ venue: "polymarket", backoffMs: 1, retries: 2, fetch: async () => new Response("", { status: 503 }) });
    const err = (await get("https://x.test/a").catch((e: unknown) => e)) as VenueUnavailableError;
    expect(err).toBeInstanceOf(VenueUnavailableError);
    expect(err.transient).toBe(true);
  });

  test("4xx other than 404/429 is not retried", async () => {
    let n = 0;
    const get = createHttp({ venue: "polymarket", backoffMs: 1, fetch: async () => (n++, new Response("", { status: 400 })) });
    const err = (await get("https://x.test/a").catch((e: unknown) => e)) as VenueUnavailableError;
    expect(err.transient).toBe(false);
    expect(n).toBe(1);
  });
});
