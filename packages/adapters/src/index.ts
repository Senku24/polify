import type { Venue } from "@polify/schemas";
import type { FetchLike } from "./http";
import { KalshiAdapter } from "./kalshi";
import { PolymarketAdapter } from "./polymarket";
import type { VenueAdapter } from "./types";

export * from "./types";
export { createHttp, type FetchLike } from "./http";
export { PolymarketAdapter } from "./polymarket";
export { KalshiAdapter, complementAsks } from "./kalshi";

/** Exact hostnames accepted at intake (after lowercasing and stripping a leading `www.`). */
export const VENUE_HOSTS: Record<string, Venue> = {
  "polymarket.com": "polymarket",
  "kalshi.com": "kalshi",
};

export type ParsedVenueUrl =
  | { ok: true; venue: Venue; url: URL }
  | { ok: false; code: "invalid_url" | "unsupported_venue"; message: string };

/** Validate an intake URL against the HTTPS + hostname allowlist. Never fetches anything. */
export function parseVenueUrl(raw: string): ParsedVenueUrl {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, code: "invalid_url", message: "That doesn't look like a link. Paste the full market URL." };
  }
  if (url.protocol !== "https:") return { ok: false, code: "invalid_url", message: "Only https:// links are accepted." };
  if (url.username || url.password || url.port) return { ok: false, code: "invalid_url", message: "Unexpected link format." };
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const venue = VENUE_HOSTS[host];
  if (!venue) {
    return {
      ok: false,
      code: "unsupported_venue",
      message: "Only Polymarket (polymarket.com) and Kalshi (kalshi.com) links are supported.",
    };
  }
  return { ok: true, venue, url };
}

export interface AdapterConfig {
  polymarketGammaUrl: string;
  polymarketClobUrl: string;
  kalshiApiUrl: string;
  kalshiBalancePrecision?: string;
  fetch?: FetchLike;
  now?: () => Date;
}

export type AdapterRegistry = Record<Venue, VenueAdapter>;

export function createAdapters(cfg: AdapterConfig): AdapterRegistry {
  return {
    polymarket: new PolymarketAdapter({
      gammaUrl: cfg.polymarketGammaUrl,
      clobUrl: cfg.polymarketClobUrl,
      fetch: cfg.fetch,
      now: cfg.now,
    }),
    kalshi: new KalshiAdapter({
      apiUrl: cfg.kalshiApiUrl,
      balancePrecision: cfg.kalshiBalancePrecision,
      fetch: cfg.fetch,
      now: cfg.now,
    }),
  };
}
