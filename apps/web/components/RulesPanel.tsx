import type { FrozenRulesDto } from "@polify/schemas";
import { formatTime } from "@/lib/format";

/** The rules exactly as frozen for this analysis, with their hash for traceability. */
export function RulesPanel({ rules }: { rules: FrozenRulesDto }) {
  return (
    <section className="card stack" aria-labelledby="rules-h">
      <h2 id="rules-h">Settlement conditions</h2>
      {rules.settlementAuthority && (
        <p>
          <strong>Settlement source:</strong> {rules.settlementAuthority}
        </p>
      )}
      <div className="rules-text">{rules.text}</div>
      <p className="muted small">
        Rules retrieved {formatTime(rules.retrievedAt)} · version <span className="mono">{rules.hash.slice(0, 12)}</span>
      </p>
    </section>
  );
}
