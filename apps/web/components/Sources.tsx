"use client";
import { useEffect } from "react";
import type { SourceDto } from "@polify/schemas";
import { formatTime } from "@/lib/format";

/** Open the source a citation link points at (and on load for a #source-E3 deep link). */
function openFromHash() {
  openSource(window.location.hash.slice(1));
}

/** Open a source by element id (ids are plain ASCII, so the hash needs no decoding). */
export function openSource(id: string) {
  if (!id.startsWith("source-")) return;
  const el = document.getElementById(id);
  if (el instanceof HTMLDetailsElement) {
    el.open = true;
    el.querySelector("summary")?.focus();
  }
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Expandable, keyboard-accessible source list; each entry shows the exact passage the model saw. */
export function Sources({ sources }: { sources: SourceDto[] }) {
  useEffect(() => {
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  const cited = sources.filter((s) => s.cited).length;
  return (
    <section className="card stack" aria-labelledby="sources-h">
      <h2 id="sources-h">
        Sources <span className="muted" style={{ fontWeight: 400 }}>· {cited} of {sources.length} cited</span>
      </h2>
      {sources.length === 0 && <p className="small muted">The forecast used no sources.</p>}
      <div className="sources">
        {sources.map((s) => (
          <details key={s.id} id={`source-${s.id}`} className="source">
            <summary>
              <span className="src-id">{s.id}</span>
              <span className="stack-tight">
                <span className="src-title">{s.title}</span>
                <span className="small muted">
                  {s.publisher ?? host(s.url)} · {s.publishedAt ? formatTime(s.publishedAt) : "No publish date"}
                  {!s.cited && " · Not cited"}
                </span>
              </span>
            </summary>
            <blockquote className="passage">{s.passage}</blockquote>
            <p className="small src-foot">
              <a href={s.url} target="_blank" rel="noreferrer noopener nofollow">
                Read on {host(s.url)} ↗
              </a>{" "}
              <span className="meta">· retrieved {formatTime(s.retrievedAt)}</span>
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
