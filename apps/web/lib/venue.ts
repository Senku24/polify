/** Client-side mirror of the server allowlist, for instant preview feedback only. The server re-validates. */
export type Venue = "polymarket" | "kalshi";

export const VENUE_NAME: Record<Venue, string> = { polymarket: "Polymarket", kalshi: "Kalshi" };

const HOSTS: Record<string, Venue> = { "polymarket.com": "polymarket", "kalshi.com": "kalshi" };

export type UrlCheck = { ok: true; venue: Venue; url: string } | { ok: false; message: string };

export function checkVenueUrl(raw: string): UrlCheck {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: "" };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, message: "Paste the full link, starting with https://" };
  }
  if (url.protocol !== "https:") return { ok: false, message: "Only https:// links are accepted." };
  const venue = HOSTS[url.hostname.toLowerCase().replace(/^www\./, "")];
  if (!venue) return { ok: false, message: "Only Polymarket and Kalshi links are supported." };
  return { ok: true, venue, url: url.toString() };
}
