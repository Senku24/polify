/**
 * Live smoke tests against real venue APIs. Opt-in: `LIVE=1 bun test packages/adapters/test/live.test.ts`.
 * Kept separate from the deterministic fixture tests; failures here mean a venue changed shape or is down.
 */
import { describe, expect, test } from "bun:test";
import { createAdapters } from "../src/index";

const live = process.env.LIVE === "1";
const adapters = createAdapters({
  polymarketGammaUrl: "https://gamma-api.polymarket.com",
  polymarketClobUrl: "https://clob.polymarket.com",
  kalshiApiUrl: "https://api.elections.kalshi.com/trade-api/v2",
});

describe.skipIf(!live)("live venues", () => {
  test("Polymarket: a top open event resolves, prices and fees load", async () => {
    const res = await fetch("https://gamma-api.polymarket.com/events?active=true&closed=false&limit=5&order=volume24hr&ascending=false");
    const [ev] = (await res.json()) as { slug: string }[];
    const r = await adapters.polymarket.resolveUrl(new URL(`https://polymarket.com/event/${ev!.slug}`));
    expect(["market", "event"]).toContain(r.kind);
    const market = r.kind === "market" ? r.market : r.kind === "event" ? r.children.find((c) => c.status === "open")! : null;
    expect(market).not.toBeNull();
    const [book, fees, rules] = await Promise.all([
      adapters.polymarket.getBook(market!),
      adapters.polymarket.getFees(market!),
      adapters.polymarket.getRules(market!),
    ]);
    expect(book.yesAsks.length + book.noAsks.length).toBeGreaterThan(0);
    expect(fees.kind).not.toBe("unknown");
    expect(rules.text.length).toBeGreaterThan(0);
  }, 60_000);

  test("Kalshi: a multi-child event resolves, prices and fees load", async () => {
    const r = await adapters.kalshi.resolveUrl(new URL("https://kalshi.com/markets/kxnewpope/new-pope/kxnewpope-70"));
    expect(r.kind).toBe("event");
    if (r.kind !== "event") return;
    const market = r.children.find((c) => c.status === "open")!;
    const [book, fees, rules] = await Promise.all([
      adapters.kalshi.getBook(market),
      adapters.kalshi.getFees(market),
      adapters.kalshi.getRules(market),
    ]);
    expect(book.observedAt).toBeTruthy();
    expect(fees.kind).toBe("kalshi_quadratic");
    expect(rules.text.length).toBeGreaterThan(0);
  }, 60_000);
});
