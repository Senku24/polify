"use client";
import { useEffect } from "react";
import type { SourceDto } from "@polify/schemas";
import { formatTime } from "@/lib/format";

/** Open the source drawer a citation link points at (and on load for a #source-E3 deep link). */
function openFromHash() {
  const id = decodeURIComponent(window.location.hash.slice(1));
  if (!id.startsWith("source-")) return;
  const el = document.getElementById(id);
  if (el instanceof HTMLDetailsElement) {
    el.open = true;
    el.querySelector("summary")?.focus();
  }
}

/** Expandable, keyboard-accessible source list; each entry shows the exact excerpt the model saw. */
export function Sources({ sources }: { sources: SourceDto[] }) {
  useEffect(() => {
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  return (
    <section className="card stack" aria-labelledby="sources-h">
      <h2 id="sources-h">Sources ({sources.length})</h2>
      {sources.length === 0 && <p className="muted">No sources were used.</p>}
      <div className="sources">
        {sources.map((s) => (
          <details key={s.id} id={`source-${s.id}`} className="source">
            <summary>
              <span className="badge">{s.id}</span> <strong>{s.title}</strong>
              <span className="muted small">
                {" "}
                · {s.publisher ?? new URL(s.url).hostname} · {s.publishedAt ? `published ${formatTime(s.publishedAt)}` : "publication date unknown"}
                {!s.cited && " · not cited"}
              </span>
            </summary>
            <div className="stack-tight">
              <blockquote className="passage">{s.passage}</blockquote>
              <p className="small">
                <a href={s.url} target="_blank" rel="noreferrer noopener nofollow">
                  Open source ↗
                </a>{" "}
                <span className="muted">· retrieved {formatTime(s.retrievedAt)}</span>
              </p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
