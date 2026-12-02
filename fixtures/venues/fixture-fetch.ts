/**
 * Test helper: routes venue API URLs (gamma.test, clob.test, kalshi.test) to the
 * recorded fixtures in this folder. Unknown paths return 404.
 */
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const DIR = new URL("./", import.meta.url);
export const loadFixture = (p: string): Promise<any> => Bun.file(new URL(p, DIR)).json();

export const pmMulti = await loadFixture("polymarket/event-multi.json");
export const pmSingle = await loadFixture("polymarket/event-single.json");
export const pmMarket = await loadFixture("polymarket/market-by-slug.json");
const [tokYes, tokNo] = JSON.parse(pmMarket[0].clobTokenIds);

const KALSHI_ROUTES: Record<string, string> = {
  "/events/KXNEWPOPE-70": "kalshi/event-multi.json",
  "/events/KXELONMARS-99": "kalshi/event-single.json",
  "/markets/KXNEWPOPE-70-PPAR": "kalshi/market.json",
  "/markets/KXELONMARS-99/orderbook": "kalshi/orderbook.json",
  "/series/KXNEWPOPE": "kalshi/series.json",
};

export interface FixtureFetchOptions {
  calls?: string[];
  /** Rewrite a fixture body before it is served, e.g. to mark a market closed. */
  transform?: (url: URL, body: any) => any;
  /** Throw a network error for matching URLs (simulates resets). */
  failWhen?: (url: URL) => boolean;
}

export function fixtureFetch(opts: FixtureFetchOptions = {}): FetchLike {
  return async (input) => {
    opts.calls?.push(input);
    const u = new URL(input);
    if (opts.failWhen?.(u)) throw new Error("ECONNRESET (simulated)");
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(status === 200 && opts.transform ? opts.transform(u, structuredClone(body)) : body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const q = u.searchParams;
    if (u.hostname === "gamma.test") {
      if (u.pathname === "/events") {
        if (q.get("slug") === pmMulti[0].slug) return json(pmMulti);
        if (q.get("slug") === pmSingle[0].slug) return json(pmSingle);
        return json([]);
      }
      if (u.pathname === "/markets") {
        if (q.get("slug") === pmMarket[0].slug || q.get("condition_ids") === pmMarket[0].conditionId) return json(pmMarket);
        return json([]);
      }
    }
    if (u.hostname === "clob.test" && u.pathname === "/book") {
      if (q.get("token_id") === tokYes) return json(await loadFixture("polymarket/book-yes.json"));
      if (q.get("token_id") === tokNo) return json(await loadFixture("polymarket/book-no.json"));
    }
    if (u.hostname === "kalshi.test") {
      const file = KALSHI_ROUTES[u.pathname];
      if (file) return json(await loadFixture(file));
    }
    return json({ error: { code: "not_found" } }, 404);
  };
}

export const FIXTURE_ADAPTER_CONFIG = {
  polymarketGammaUrl: "https://gamma.test",
  polymarketClobUrl: "https://clob.test",
  kalshiApiUrl: "https://kalshi.test",
} as const;
