import { ProviderUnavailableError, type SearchDocument, type SearchProvider, type SearchQuery, type SearchResult } from "../index";

const MAX_CONTENT_CHARS = 20_000;

interface FirecrawlItem {
  url?: string;
  title?: string;
  description?: string;
  snippet?: string;
  date?: string;
  markdown?: string;
  metadata?: Record<string, unknown>;
}

interface FirecrawlSearchResponse {
  success?: boolean;
  data?: { web?: FirecrawlItem[]; news?: FirecrawlItem[] };
  creditsUsed?: number;
  warning?: string;
}

const DATE_KEYS = [
  "publishedTime",
  "article:published_time",
  "og:article:published_time",
  "datePublished",
  "date",
  "dc.date",
  "pubdate",
  "parsely-pub-date",
  "sailthru.date",
];

function firstString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

/** Best-effort publication time. Relative phrases like "2 days ago" are ignored (unknown is safer than guessed). */
export function publishedAtOf(item: FirecrawlItem): Date | null {
  const candidates = [...DATE_KEYS.map((k) => firstString(item.metadata?.[k])), item.date ?? null];
  for (const c of candidates) {
    if (!c || /ago$/i.test(c.trim())) continue;
    const d = new Date(c);
    if (!Number.isNaN(d.getTime()) && d.getFullYear() > 1990) return d;
  }
  return null;
}

function publisherOf(item: FirecrawlItem, url: URL): string {
  return firstString(item.metadata?.["og:site_name"]) ?? firstString(item.metadata?.ogSiteName) ?? url.hostname.replace(/^www\./, "");
}

export class FirecrawlSearch implements SearchProvider {
  readonly name = "firecrawl";

  constructor(
    private readonly opts: {
      apiKey: string;
      baseUrl?: string;
      usdPerCredit: number;
      fetch?: typeof fetch;
      timeoutMs?: number;
      now?: () => Date;
    },
  ) {}

  async search(q: SearchQuery): Promise<SearchResult> {
    const started = performance.now();
    const doFetch = this.opts.fetch ?? fetch;
    const baseUrl = (this.opts.baseUrl ?? "https://api.firecrawl.dev").replace(/\/$/, "");
    let res: Response;
    try {
      res = await doFetch(`${baseUrl}/v2/search`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          query: q.query.slice(0, 500),
          limit: q.limit ?? 6,
          sources: [{ type: "web" }, { type: "news" }],
          ignoreInvalidURLs: true,
          timeout: 45_000,
          scrapeOptions: { formats: ["markdown"], onlyMainContent: true, removeBase64Images: true },
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000),
      });
    } catch (error) {
      throw new ProviderUnavailableError("firecrawl", `request failed: ${(error as Error).message}`);
    }
    if (!res.ok) {
      // 402 = out of credits and 401/403 = bad key: retrying won't help.
      const transient = res.status === 408 || res.status === 429 || res.status >= 500;
      throw new ProviderUnavailableError("firecrawl", `HTTP ${res.status}`, transient);
    }
    const body = (await res.json()) as FirecrawlSearchResponse;
    if (body.success === false) throw new ProviderUnavailableError("firecrawl", body.warning ?? "search failed");

    const retrievedAt = this.opts.now?.() ?? new Date();
    const documents: SearchDocument[] = [];
    for (const item of [...(body.data?.web ?? []), ...(body.data?.news ?? [])]) {
      if (!item.url) continue;
      let url: URL;
      try {
        url = new URL(item.url);
      } catch {
        continue;
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      const content = (item.markdown ?? item.description ?? item.snippet ?? "").slice(0, MAX_CONTENT_CHARS);
      if (!content.trim()) continue;
      documents.push({
        url: url.toString(),
        title: (item.title ?? firstString(item.metadata?.title) ?? url.hostname).trim(),
        publisher: publisherOf(item, url),
        publishedAt: publishedAtOf(item),
        retrievedAt,
        content,
      });
    }
    return {
      documents,
      costUsd: (body.creditsUsed ?? 0) * this.opts.usdPerCredit,
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
