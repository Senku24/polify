import type { FeeSchedule, NormalizedBook, Venue } from "@polify/schemas";

export type MarketStatus = "open" | "closed" | "resolved" | "unknown";

/** A single binary contract as seen by the rest of the system. */
export interface VenueMarket {
  venue: Venue;
  /** Authoritative native ID: Polymarket conditionId, Kalshi market ticker. */
  nativeId: string;
  eventId: string | null;
  question: string;
  /** Distinguishes children of an event, e.g. "50+ bps decrease" or a candidate name. */
  outcomeLabel: string | null;
  /** What each side means: "Yes"/"No", or e.g. "Over"/"Under", "Spurs"/"Raptors". */
  yesLabel: string;
  noLabel: string;
  /** Polymarket CLOB token IDs; Kalshi uses the market ticker for both. */
  yesOutcomeId: string;
  noOutcomeId: string;
  deadline: Date | null;
  timezone: string;
  status: MarketStatus;
  url: string;
  rulesUrl: string | null;
  tickSize: string;
  /** True only for two-outcome contracts paying exactly $1 to the winner. */
  standardBinary: boolean;
  /** Why the contract is unsupported, when standardBinary is false. */
  unsupportedReason: string | null;
  /** Venue-specific lookup keys (Polymarket slugs, Kalshi series ticker). */
  meta: Record<string, string>;
}

export interface VenueRules {
  text: string;
  settlementAuthority: string | null;
  deadline: Date | null;
  timezone: string;
  status: MarketStatus;
  retrievedAt: Date;
  rulesUrl: string | null;
}

export type ResolveResult =
  | { kind: "market"; market: VenueMarket }
  | { kind: "event"; eventId: string; title: string; children: VenueMarket[] }
  | { kind: "not_found" }
  | { kind: "unsupported"; reason: string };

export interface VenueResolution {
  outcome: "YES" | "NO" | "VOID";
  payoutYes: string | null;
  settledAt: Date;
  source: string;
}

export interface VenueAdapter {
  venue: Venue;
  /** Look up a venue URL (hostname already allowlisted). */
  resolveUrl(url: URL): Promise<ResolveResult>;
  getMarket(nativeId: string): Promise<VenueMarket | null>;
  getRules(market: VenueMarket): Promise<VenueRules>;
  getBook(market: VenueMarket): Promise<NormalizedBook>;
  getFees(market: VenueMarket): Promise<FeeSchedule>;
  listCatalog(cursor: string | null): Promise<{ markets: VenueMarket[]; next: string | null }>;
  getResolution(market: VenueMarket): Promise<VenueResolution | null>;
}

/** Upstream venue failure. `transient` failures (resets, timeouts, 429, 5xx) are safe to retry. */
export class VenueUnavailableError extends Error {
  constructor(readonly venue: Venue, message: string, readonly transient = true) {
    super(`${venue}: ${message}`);
    this.name = "VenueUnavailableError";
  }
}
