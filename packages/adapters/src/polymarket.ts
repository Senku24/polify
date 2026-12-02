import type { BookLevel, FeeSchedule, NormalizedBook } from "@polify/schemas";
import { createHttp, type FetchLike, type GetJson } from "./http";
import type { MarketStatus, ResolveResult, VenueAdapter, VenueMarket, VenueResolution, VenueRules } from "./types";

/* ---------- raw Gamma / CLOB shapes (only the fields we read) ---------- */

interface GammaMarket {
  id: string;
  slug: string;
  question: string;
  conditionId: string;
  outcomes: string | null; // JSON-encoded array
  outcomePrices: string | null;
  clobTokenIds: string | null; // JSON-encoded array
  endDate: string | null;
  active: boolean;
  closed: boolean;
  acceptingOrders?: boolean;
  enableOrderBook?: boolean;
  resolutionSource?: string | null;
  description?: string | null;
  groupItemTitle?: string | null;
  orderPriceMinTickSize?: number | null;
  feesEnabled?: boolean | null;
  feeType?: string | null;
  feeSchedule?: { rate?: number; exponent?: number; takerOnly?: boolean } | null;
  umaResolutionStatuses?: string | string[] | null;
  events?: { slug: string; id: string }[] | null;
}

interface GammaEvent {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  endDate?: string | null;
  resolutionSource?: string | null;
  markets?: GammaMarket[];
}

interface ClobBook {
  timestamp?: string;
  bids: { price: string; size: string }[];
  asks: { price: string; size: string }[];
  tick_size?: string;
}

const LOCALE = /^[a-z]{2}(-[a-z]{2})?$/i;
const SITE = "https://polymarket.com";

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function statusOf(m: GammaMarket): MarketStatus {
  if (m.closed) {
    const uma = Array.isArray(m.umaResolutionStatuses) ? m.umaResolutionStatuses : parseJsonArray(m.umaResolutionStatuses ?? null);
    const prices = parseJsonArray(m.outcomePrices);
    return uma.includes("resolved") || prices.includes("1") ? "resolved" : "closed";
  }
  if (m.active && m.acceptingOrders !== false && m.enableOrderBook !== false) return "open";
  return "closed";
}

export function toVenueMarket(m: GammaMarket, eventSlug: string | null): VenueMarket {
  const outcomes = parseJsonArray(m.outcomes);
  const tokens = parseJsonArray(m.clobTokenIds);
  let unsupportedReason: string | null = null;
  if (outcomes.length !== 2 || tokens.length !== 2) unsupportedReason = `${outcomes.length}-outcome market (only binary contracts are supported)`;
  else if (m.enableOrderBook === false) unsupportedReason = "market has no order book";
  const evSlug = eventSlug ?? m.events?.[0]?.slug ?? null;
  const url = evSlug ? `${SITE}/event/${evSlug}/${m.slug}` : `${SITE}/market/${m.slug}`;
  return {
    venue: "polymarket",
    nativeId: m.conditionId,
    eventId: evSlug,
    question: m.question,
    outcomeLabel: m.groupItemTitle?.trim() || null,
    yesLabel: outcomes[0] ?? "Yes",
    noLabel: outcomes[1] ?? "No",
    yesOutcomeId: tokens[0] ?? "",
    noOutcomeId: tokens[1] ?? "",
    deadline: m.endDate ? new Date(m.endDate) : null,
    timezone: "UTC",
    status: statusOf(m),
    url,
    rulesUrl: url,
    tickSize: String(m.orderPriceMinTickSize ?? "0.01"),
    standardBinary: unsupportedReason === null,
    unsupportedReason,
    meta: { marketSlug: m.slug, ...(evSlug ? { eventSlug: evSlug } : {}) },
  };
}

function levels(raw: { price: string; size: string }[], dir: "asc" | "desc"): BookLevel[] {
  return raw
    .filter((l) => Number(l.size) > 0)
    .map((l) => ({ price: l.price, size: l.size }))
    .sort((a, b) => (dir === "asc" ? 1 : -1) * (Number(a.price) - Number(b.price)));
}

export interface PolymarketOptions {
  gammaUrl: string;
  clobUrl: string;
  fetch?: FetchLike;
  now?: () => Date;
}

export class PolymarketAdapter implements VenueAdapter {
  readonly venue = "polymarket" as const;
  private readonly get: GetJson;
  private readonly now: () => Date;

  constructor(private readonly opts: PolymarketOptions) {
    this.get = createHttp({ venue: "polymarket", fetch: opts.fetch });
    this.now = opts.now ?? (() => new Date());
  }

  private async eventBySlug(slug: string): Promise<GammaEvent | null> {
    const rows = await this.get<GammaEvent[]>(`${this.opts.gammaUrl}/events?slug=${encodeURIComponent(slug)}`);
    return rows?.[0] ?? null;
  }

  private async marketBySlug(slug: string): Promise<GammaMarket | null> {
    const rows = await this.get<GammaMarket[]>(`${this.opts.gammaUrl}/markets?slug=${encodeURIComponent(slug)}`);
    return rows?.[0] ?? null;
  }

  private eventResult(ev: GammaEvent): ResolveResult {
    const children = (ev.markets ?? []).map((m) => toVenueMarket(m, ev.slug));
    if (children.length === 0) return { kind: "not_found" };
    if (children.length === 1) return { kind: "market", market: children[0]! };
    return { kind: "event", eventId: ev.slug, title: ev.title, children };
  }

  async resolveUrl(url: URL): Promise<ResolveResult> {
    let parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] && LOCALE.test(parts[0]) && parts[1]) parts = parts.slice(1);
    const [kind, first, second] = parts;

    if (kind === "event" && first) {
      const ev = await this.eventBySlug(first);
      if (!ev) return { kind: "not_found" };
      if (second) {
        const m = (ev.markets ?? []).find((x) => x.slug === second);
        return m ? { kind: "market", market: toVenueMarket(m, ev.slug) } : { kind: "not_found" };
      }
      return this.eventResult(ev);
    }
    if (kind === "market" && first) {
      const m = await this.marketBySlug(first);
      return m ? { kind: "market", market: toVenueMarket(m, null) } : { kind: "not_found" };
    }
    // Other layouts (e.g. /sports/.../<event-slug>): try the last segment as an event, then a market.
    const last = parts.at(-1);
    if (!last) return { kind: "not_found" };
    const ev = await this.eventBySlug(last);
    if (ev) return this.eventResult(ev);
    const m = await this.marketBySlug(last);
    return m ? { kind: "market", market: toVenueMarket(m, null) } : { kind: "not_found" };
  }

  private async rawMarket(conditionId: string): Promise<GammaMarket | null> {
    const rows = await this.get<GammaMarket[]>(`${this.opts.gammaUrl}/markets?condition_ids=${encodeURIComponent(conditionId)}`);
    return rows?.find((m) => m.conditionId === conditionId) ?? null;
  }

  async getMarket(nativeId: string): Promise<VenueMarket | null> {
    const m = await this.rawMarket(nativeId);
    return m ? toVenueMarket(m, null) : null;
  }

  async getRules(market: VenueMarket): Promise<VenueRules> {
    const m = (market.meta.marketSlug && (await this.marketBySlug(market.meta.marketSlug))) || (await this.rawMarket(market.nativeId));
    if (!m) throw new Error(`polymarket market ${market.nativeId} disappeared`);
    const source = m.resolutionSource?.trim() || null;
    return {
      text: (m.description ?? "").trim(),
      settlementAuthority: source ?? "UMA Optimistic Oracle (per market description)",
      deadline: m.endDate ? new Date(m.endDate) : null,
      timezone: "UTC",
      status: statusOf(m),
      retrievedAt: this.now(),
      rulesUrl: market.rulesUrl,
    };
  }

  async getBook(market: VenueMarket): Promise<NormalizedBook> {
    const [yes, no] = await Promise.all(
      [market.yesOutcomeId, market.noOutcomeId].map((t) =>
        this.get<ClobBook>(`${this.opts.clobUrl}/book?token_id=${encodeURIComponent(t)}`),
      ),
    );
    const observedAt = this.now().toISOString();
    if (!yes || !no) {
      // CLOB returns 404 for markets without a live book: treat as empty depth.
      return { yesAsks: [], noAsks: [], yesBids: [], noBids: [], observedAt, venueTime: null, tickSize: market.tickSize };
    }
    const ts = yes.timestamp ? Number(yes.timestamp) : NaN;
    return {
      yesAsks: levels(yes.asks, "asc"),
      yesBids: levels(yes.bids, "desc"),
      noAsks: levels(no.asks, "asc"),
      noBids: levels(no.bids, "desc"),
      observedAt,
      venueTime: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
      tickSize: yes.tick_size ?? market.tickSize,
    };
  }

  async getFees(market: VenueMarket): Promise<FeeSchedule> {
    const m = await this.rawMarket(market.nativeId);
    if (!m) return { kind: "unknown", detail: "market not returned by Gamma" };
    if (m.feesEnabled === false) return { kind: "none", source: "Polymarket market data: fees disabled" };
    const fs = m.feeSchedule;
    if (m.feesEnabled && fs && typeof fs.rate === "number" && Number.isFinite(fs.rate)) {
      return {
        kind: "polymarket_rate",
        rate: String(fs.rate),
        exponent: fs.exponent && fs.exponent > 0 ? fs.exponent : 1,
        source: `Polymarket market data (${m.feeType ?? "fee schedule"})`,
      };
    }
    return { kind: "unknown", detail: "feesEnabled without a readable feeSchedule" };
  }

  async listCatalog(cursor: string | null): Promise<{ markets: VenueMarket[]; next: string | null }> {
    const offset = cursor ? Number(cursor) : 0;
    const limit = 100;
    const rows =
      (await this.get<GammaMarket[]>(`${this.opts.gammaUrl}/markets?active=true&closed=false&limit=${limit}&offset=${offset}`)) ?? [];
    return { markets: rows.map((m) => toVenueMarket(m, null)), next: rows.length === limit ? String(offset + limit) : null };
  }

  async getResolution(market: VenueMarket): Promise<VenueResolution | null> {
    const m = await this.rawMarket(market.nativeId);
    if (!m || statusOf(m) !== "resolved") return null;
    const [yes, no] = parseJsonArray(m.outcomePrices);
    const outcome = yes === "1" ? "YES" : no === "1" ? "NO" : "VOID";
    return { outcome, payoutYes: yes ?? null, settledAt: this.now(), source: "Polymarket Gamma outcomePrices" };
  }
}
