"use client";
import { useState } from "react";
import type { FrozenRulesDto } from "@polify/schemas";
import { formatTime } from "@/lib/format";

const LONG = 600;

/** The rules exactly as frozen for this analysis, with their hash for traceability. */
export function RulesPanel({ rules }: { rules: FrozenRulesDto }) {
  const long = rules.text.length > LONG;
  const [open, setOpen] = useState(false);
  return (
    <section className="card stack" aria-labelledby="rules-h">
      <h2 id="rules-h">How it settles</h2>
      {rules.settlementAuthority && (
        <p className="small">
          <span className="muted">Source </span>
          {/^https?:\/\//.test(rules.settlementAuthority) ? (
            <a href={rules.settlementAuthority} target="_blank" rel="noreferrer noopener" className="truncate" style={{ display: "inline-block", maxWidth: "100%", verticalAlign: "bottom" }}>
              {rules.settlementAuthority.replace(/^https?:\/\/(www\.)?/, "")}
            </a>
          ) : (
            rules.settlementAuthority
          )}
        </p>
      )}
      <div id="rules-text" className="rules-text" data-clamped={long && !open ? "true" : undefined}>
        {rules.text}
      </div>
      <div className="spread">
        <p className="meta">
          Rules frozen {formatTime(rules.retrievedAt)} · version <span className="mono">{rules.hash.slice(0, 12)}</span>
        </p>
        {long && (
          <button type="button" className="quiet" aria-expanded={open} aria-controls="rules-text" onClick={() => setOpen((o) => !o)}>
            {open ? "Show less" : "Show all rules"}
          </button>
        )}
      </div>
    </section>
  );
}
