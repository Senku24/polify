import type { BookLevel, FeeSchedule, NormalizedBook } from "@polify/schemas";
import { D, fmt, ONE } from "@polify/domain";
import { createHttp, type FetchLike, type GetJson } from "./http";
import type { MarketStatus, ResolveResult, VenueAdapter, VenueMarket, VenueResolution, VenueRules } from "./types";

/* ---------- raw Kalshi shapes (only the fields we read) ---------- */

interface KMarket {
  ticker: string;
  event_ticker: string;
  market_type: string;
  title: string;
  yes_sub_title?: string;
  no_sub_title?: string;
  status: string;
  close_time?: string;
  notional_value_dollars?: string;
  price_ranges?: { start: string; end: string; step: string }[];
  rules_primary?: string;
  rules_secondary?: string;
  result?: string;
  settlement_value_dollars?: string;
}

interface KEvent {
  event_ticker: string;
  series_ticker: string;
  title: string;
  sub_title?: string;
  mutually_exclusive?: boolean;
  settlement_sources?: { name: string; url: string }[];
  markets?: KMarket[];
}

interface KSeries {
  ticker: string;
  fee_type?: string;
  fee_multiplier?: number;
  contract_terms_url?: string;
  settlement_sources?: { name: string; url: string }[];
}

/** Bids as [priceDollars, size] pairs. */
interface KOrderbook {
  orderbook_fp?: { yes_dollars?: [string, string][] | null; no_dollars?: [string, string][] | null };
}

const SITE = "https://kalshi.com";
const TAKER_FEE_FEE_TYPES = new Set(["quadratic", "quadratic_with_maker_fees"]);

function statusOf(s: string): MarketStatus {
  switch (s) {
    case "active":
    case "open":
      return "open";
    case "settled":
    case "finalized":
    case "determined":
      return "resolved";
    case "closed":
    case "inactive":
    case "initialized":
    case "unopened":
    case "paused":
      return "closed";
    default:
      return "unknown";
  }
}

function minTick(m: KMarket): string {
  const steps = (m.price_ranges ?? []).map((r) => new D(r.step)).filter((s) => s.gt(0));
  return steps.length ? fmt(D.min(...steps))! : "0.01";
}

export function toVenueMarket(m: KMarket, ev: Pick<KEvent, "series_ticker" | "event_ticker">): VenueMarket {
  let unsupportedReason: string | null = null;
  if (m.market_type !== "binary") unsupportedReason = `${m.market_type} market (only binary contracts are supported)`;
  else if (m.notional_value_dollars && !new D(m.notional_value_dollars).eq(1)) {
    unsupportedReason = `contract pays $${m.notional_value_dollars}, not the standard $1`;
  }
  const series = ev.series_ticker;
  return {
    venue: "kalshi",
    nativeId: m.ticker,
    eventId: ev.event_ticker,
    question: m.title,
    outcomeLabel: m.yes_sub_title?.trim() || null,
    yesLabel: "Yes",
    noLabel: "No",
    yesOutcomeId: m.ticker,
    noOutcomeId: m.ticker,
    deadline: m.close_time ? new Date(m.close_time) : null,
    timezone: "UTC",
    status: statusOf(m.status),
    url: `${SITE}/markets/${series.toLowerCase()}`,
    rulesUrl: null,
    tickSize: minTick(m),
    standardBinary: unsupportedReason === null,
    unsupportedReason,
    meta: { seriesTicker: series, eventTicker: ev.event_ticker },
  };
}

/**
 * Kalshi books list only bids. A YES ask at price p is a NO bid at 1 − p (and
 * vice versa); sizes carry over unchanged.
 */
export function complementAsks(bids: [string, string][] | null | undefined): BookLevel[] {
  return (bids ?? [])
    .filter(([, size]) => new D(size).gt(0))
    .map(([price, size]) => ({ price: fmt(ONE.sub(new D(price)))!, size: fmt(new D(size))! }))
    .sort((a, b) => new D(a.price).cmp(new D(b.price)));
}

function bidsOf(bids: [string, string][] | null | undefined): BookLevel[] {
  return (bids ?? [])
    .filter(([, size]) => new D(size).gt(0))
    .map(([price, size]) => ({ price: fmt(new D(price))!, size: fmt(new D(size))! }))
    .sort((a, b) => new D(b.price).cmp(new D(a.price)));
}

export interface KalshiOptions {
  apiUrl: string;
  fetch?: FetchLike;
  now?: () => Date;
  /** Base taker rate before the series multiplier (published schedule: 0.07). */
  takerRate?: string;
  /** Balance precision the order cost is aligned to: 0.01 (retail/FCM) or 0.0001 (direct member). */
  balancePrecision?: string;
}

export class KalshiAdapter implements VenueAdapter {
  readonly venue = "kalshi" as const;
  private readonly get: GetJson;
  private readonly now: () => Date;

  constructor(private readonly opts: KalshiOptions) {
    this.get = createHttp({ venue: "kalshi", fetch: opts.fetch });
    this.now = opts.now ?? (() => new Date());
  }

  private async event(ticker: string): Promise<KEvent | null> {
    const r = await this.get<{ event: KEvent; markets?: KMarket[] }>(
      `${this.opts.apiUrl}/events/${encodeURIComponent(ticker)}?with_nested_markets=true`,
    );
    if (!r) return null;
    return { ...r.event, markets: r.event.markets ?? r.markets ?? [] };
  }

  private async market(ticker: string): Promise<KMarket | null> {
    const r = await this.get<{ market: KMarket }>(`${this.opts.apiUrl}/markets/${encodeURIComponent(ticker)}`);
    return r?.market ?? null;
  }

  private async series(ticker: string): Promise<KSeries | null> {
    const r = await this.get<{ series: KSeries }>(`${this.opts.apiUrl}/series/${encodeURIComponent(ticker)}`);
    return r?.series ?? null;
  }

  private eventResult(ev: KEvent): ResolveResult {
    const children = (ev.markets ?? []).map((m) => toVenueMarket(m, ev));
    if (children.length === 0) return { kind: "not_found" };
    if (children.length === 1) return { kind: "market", market: children[0]! };
    return { kind: "event", eventId: ev.event_ticker, title: ev.title, children };
  }

  async resolveUrl(url: URL): Promise<ResolveResult> {
    const parts = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p).toUpperCase());
    const start = parts[0] === "MARKETS" || parts[0] === "EVENTS" ? 1 : 0;
    const segs = parts.slice(start);
    if (segs.length === 0) return { kind: "not_found" };

    // Tickers appear in the URL as the last segment (event or market), with the series first.
    for (const candidate of [...segs].reverse()) {
      const ev = await this.event(candidate);
      if (ev) return this.eventResult(ev);
      const m = await this.market(candidate);
      if (m) {
        const parent = await this.event(m.event_ticker);
        return { kind: "market", market: toVenueMarket(m, parent ?? { series_ticker: segs[0]!, event_ticker: m.event_ticker }) };
      }
      if (!/\d/.test(candidate)) break; // a series ticker: stop trying slugs
    }

    // Series page: present every open child across its open events.
    const series = segs[0]!;
    const r = await this.get<{ events: KEvent[] }>(
      `${this.opts.apiUrl}/events?series_ticker=${encodeURIComponent(series)}&status=open&with_nested_markets=true&limit=50`,
    );
    const events = r?.events ?? [];
    if (events.length === 0) return { kind: "not_found" };
    if (events.length === 1) return this.eventResult(events[0]!);
    const children = events.flatMap((ev) => (ev.markets ?? []).map((m) => toVenueMarket(m, ev)));
    return { kind: "event", eventId: series, title: `${series} (all open events)`, children };
  }

  async getMarket(nativeId: string): Promise<VenueMarket | null> {
    const m = await this.market(nativeId);
    if (!m) return null;
    const ev = await this.event(m.event_ticker);
    return toVenueMarket(m, ev ?? { series_ticker: m.event_ticker.split("-")[0]!, event_ticker: m.event_ticker });
  }

  async getRules(market: VenueMarket): Promise<VenueRules> {
    const [m, ev, series] = await Promise.all([
      this.market(market.nativeId),
      this.event(market.meta.eventTicker ?? market.eventId ?? ""),
      this.series(market.meta.seriesTicker ?? ""),
    ]);
    if (!m) throw new Error(`kalshi market ${market.nativeId} disappeared`);
    const sources = ev?.settlement_sources?.length ? ev.settlement_sources : (series?.settlement_sources ?? []);
    const text = [m.rules_primary, m.rules_secondary].map((s) => s?.trim()).filter(Boolean).join("\n\n");
    return {
      text,
      settlementAuthority: sources.length ? sources.map((s) => s.name).join(", ") : null,
      deadline: m.close_time ? new Date(m.close_time) : null,
      timezone: "UTC",
      status: statusOf(m.status),
      retrievedAt: this.now(),
      rulesUrl: series?.contract_terms_url ?? null,
    };
  }

  async getBook(market: VenueMarket): Promise<NormalizedBook> {
    const r = await this.get<KOrderbook>(`${this.opts.apiUrl}/markets/${encodeURIComponent(market.nativeId)}/orderbook`);
    const ob = r?.orderbook_fp ?? {};
    return {
      yesAsks: complementAsks(ob.no_dollars),
      noAsks: complementAsks(ob.yes_dollars),
      yesBids: bidsOf(ob.yes_dollars),
      noBids: bidsOf(ob.no_dollars),
      observedAt: this.now().toISOString(),
      venueTime: null,
      tickSize: market.tickSize,
    };
  }

  async getFees(market: VenueMarket): Promise<FeeSchedule> {
    const series = await this.series(market.meta.seriesTicker ?? "");
    if (!series) return { kind: "unknown", detail: "series not found" };
    if (!series.fee_type || !TAKER_FEE_FEE_TYPES.has(series.fee_type) || typeof series.fee_multiplier !== "number") {
      return { kind: "unknown", detail: `unrecognized fee_type ${series.fee_type ?? "(missing)"}` };
    }
    const rate = new D(this.opts.takerRate ?? "0.07").mul(series.fee_multiplier);
    return {
      kind: "kalshi_quadratic",
      rate: fmt(rate)!,
      balancePrecision: this.opts.balancePrecision ?? "0.01",
      source: `Kalshi series ${series.ticker} (${series.fee_type}, multiplier ${series.fee_multiplier})`,
    };
  }

  async listCatalog(cursor: string | null): Promise<{ markets: VenueMarket[]; next: string | null }> {
    const q = new URLSearchParams({ status: "open", limit: "100", with_nested_markets: "true" });
    if (cursor) q.set("cursor", cursor);
    const r = await this.get<{ events: KEvent[]; cursor?: string }>(`${this.opts.apiUrl}/events?${q}`);
    const markets = (r?.events ?? []).flatMap((ev) => (ev.markets ?? []).map((m) => toVenueMarket(m, ev)));
    return { markets, next: r?.cursor || null };
  }

  async getResolution(market: VenueMarket): Promise<VenueResolution | null> {
    const m = await this.market(market.nativeId);
    if (!m || statusOf(m.status) !== "resolved") return null;
    const outcome = m.result === "yes" ? "YES" : m.result === "no" ? "NO" : "VOID";
    return { outcome, payoutYes: m.settlement_value_dollars ?? null, settledAt: this.now(), source: "Kalshi market result" };
  }
}
