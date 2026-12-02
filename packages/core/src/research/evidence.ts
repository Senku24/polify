import type { SearchDocument } from "@polify/providers";
import { sha256 } from "../requests";

/** A source selected for the forecast, labelled E1…En in the order shown to the model. */
export interface EvidenceItem {
  sourceId: string;
  title: string;
  publisher: string | null;
  url: string;
  canonicalUrl: string;
  publishedAt: Date | null;
  retrievedAt: Date;
  /** Exactly the excerpt the model saw, stored for replay and display. */
  passage: string;
  clusterKey: string;
}

const TRACKING_PARAM = /^(utm_|fbclid$|gclid$|dclid$|mc_|ref$|ref_src$|referrer$|cmpid$|ocid$|smid$|taid$|guccounter$|outputtype$|amp$|cid$|icid$|s_cid$|ito$)/i;

/** Normalize a URL so the same article reached via tracking links, AMP or `www.` dedupes to one key. */
export function canonicalizeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw.trim();
  }
  url.hash = "";
  url.protocol = "https:";
  url.hostname = url.hostname.toLowerCase().replace(/^(www|m|amp)\./, "");
  const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b));
  url.search = new URLSearchParams(params).toString();
  let path = url.pathname.replace(/\/amp\/?$/i, "/").replace(/\/amp\//i, "/").replace(/\.amp(\.html)?$/i, "$1");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  url.pathname = path;
  return url.toString();
}

const STOPWORDS = new Set(
  "the a an and or of to in on for by with at from is are be will was were this that these those as it its into than then after before over under about between during above below up down out off again further once more most other some such no nor not only own same so too very can just should now what which who whom when where why how all any both each few new news says said".split(
    " ",
  ),
);

export function keywords(text: string, limit = 10): string[] {
  const seen = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z0-9][a-z0-9'.%$-]*/g) ?? []) {
    const word = w.replace(/[.'-]+$/, "");
    if (word.length < 3 && !/^\d+$/.test(word)) continue;
    if (STOPWORDS.has(word)) continue;
    seen.add(word);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

function shingles(text: string, n = 2): Set<string> {
  const words = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOPWORDS.has(w));
  const out = new Set<string>();
  for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(" "));
  if (out.size === 0 && words.length) out.add(words.join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Strip markdown noise so excerpts read as prose. */
function clean(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/**
 * The most relevant paragraphs (by keyword hits) up to `maxChars`, kept in
 * document order so the excerpt reads naturally.
 */
export function bestPassage(content: string, terms: string[], maxChars = 1800): string {
  const paragraphs = clean(content)
    .split(/\n{2,}|\n(?=[#*-] )/)
    .map((p) => p.replace(/\n/g, " ").replace(/^#+\s*/, "").trim())
    .filter((p) => p.length >= 40);
  if (paragraphs.length === 0) return clean(content).slice(0, maxChars);
  const scored = paragraphs.map((p, i) => {
    const lower = p.toLowerCase();
    const hits = terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
    return { i, p, hits };
  });
  const ranked = [...scored].sort((a, b) => b.hits - a.hits || a.i - b.i);
  const chosen: typeof scored = [];
  let total = 0;
  for (const s of ranked) {
    if (chosen.length > 0 && s.hits === 0) break;
    if (total + s.p.length > maxChars && chosen.length > 0) continue;
    chosen.push(s);
    total += s.p.length + 2;
    if (total >= maxChars) break;
  }
  const text = chosen
    .sort((a, b) => a.i - b.i)
    .map((s) => s.p)
    .join("\n\n");
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1).replace(/\s+\S*$/, "")}…`;
}

/** Domains named in the rules or settlement authority: their pages are preferred as primary records. */
export function authorityDomains(...texts: (string | null | undefined)[]): string[] {
  const found = new Set<string>();
  for (const t of texts) {
    for (const m of (t ?? "").matchAll(/\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:gov|org|com|net|edu|int|io|us|uk|eu|ca|au|de|fr|jp|in))\b/gi)) {
      const host = m[1]!.toLowerCase().replace(/^www\./, "");
      if (!/(polymarket|kalshi)\./.test(host)) found.add(host);
    }
  }
  return [...found];
}

const onDomain = (url: string, domains: string[]) => {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
};

export interface SelectionOptions {
  cutoff: Date;
  terms: string[];
  authority: string[];
  max: number;
}

export interface Selection {
  items: EvidenceItem[];
  droppedAfterCutoff: number;
  droppedDuplicates: number;
}

/**
 * Enforce the cutoff, dedupe by canonical URL and by near-identical title or
 * opening text (syndicated copies of the same reporting), prefer the named
 * authority's own pages, then label the survivors E1…En.
 */
export function selectEvidence(docs: SearchDocument[], opts: SelectionOptions): Selection {
  let droppedAfterCutoff = 0;
  let droppedDuplicates = 0;
  const ordered = docs
    .map((d, rank) => ({ d, rank, primary: onDomain(d.url, opts.authority) }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || a.rank - b.rank);

  const kept: { doc: SearchDocument; canonical: string; title: Set<string>; lead: Set<string>; cluster: string; passage: string }[] = [];
  const seenUrls = new Set<string>();
  for (const { d } of ordered) {
    if (d.publishedAt && d.publishedAt.getTime() > opts.cutoff.getTime()) {
      droppedAfterCutoff++;
      continue;
    }
    const canonical = canonicalizeUrl(d.url);
    if (seenUrls.has(canonical)) {
      droppedDuplicates++;
      continue;
    }
    seenUrls.add(canonical);
    const title = shingles(d.title);
    const lead = shingles(clean(d.content).slice(0, 600), 3);
    const twin = kept.find((k) => jaccard(k.title, title) >= 0.6 || jaccard(k.lead, lead) >= 0.5);
    if (twin) {
      droppedDuplicates++;
      continue;
    }
    const passage = bestPassage(d.content, opts.terms);
    if (!passage) continue;
    kept.push({ doc: d, canonical, title, lead, cluster: sha256(canonical).slice(0, 16), passage });
    if (kept.length >= opts.max) break;
  }

  const items = kept.map((k, i) => ({
    sourceId: `E${i + 1}`,
    title: k.doc.title.slice(0, 300),
    publisher: k.doc.publisher,
    url: k.doc.url,
    canonicalUrl: k.canonical,
    publishedAt: k.doc.publishedAt,
    retrievedAt: k.doc.retrievedAt,
    passage: k.passage,
    clusterKey: k.cluster,
  }));
  return { items, droppedAfterCutoff, droppedDuplicates };
}
