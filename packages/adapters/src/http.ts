import type { Venue } from "@polify/schemas";
import { VenueUnavailableError } from "./types";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  venue: Venue;
  fetch?: FetchLike;
  timeoutMs?: number;
  retries?: number;
  /** Base delay for exponential backoff between retries. */
  backoffMs?: number;
}

/**
 * GET JSON from a public venue API. Returns null on 404. Retries network
 * errors (both venues intermittently reset connections), timeouts, 429 and 5xx
 * with exponential backoff; anything else is surfaced immediately.
 */
export function createHttp(opts: HttpOptions) {
  const doFetch = opts.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const retries = opts.retries ?? 3;
  const backoffMs = opts.backoffMs ?? 400;

  return async function getJson<T>(url: string): Promise<T | null> {
    let lastError = "unknown error";
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await Bun.sleep(backoffMs * 2 ** (attempt - 1));
      try {
        const res = await doFetch(url, {
          headers: { accept: "application/json", "user-agent": "market-analyzer/0.1" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 404) return null;
        if (res.status === 429 || res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          continue;
        }
        if (!res.ok) throw new VenueUnavailableError(opts.venue, `HTTP ${res.status} from ${new URL(url).pathname}`, false);
        return (await res.json()) as T;
      } catch (error) {
        if (error instanceof VenueUnavailableError) throw error;
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    throw new VenueUnavailableError(opts.venue, `${new URL(url).pathname}: ${lastError}`, true);
  };
}

export type GetJson = ReturnType<typeof createHttp>;
