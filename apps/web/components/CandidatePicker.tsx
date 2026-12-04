"use client";
import { useState } from "react";
import Link from "next/link";
import type { CandidateDto } from "@polify/schemas";
import { ApiError, selectCandidate } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { Flow } from "./Flow";
import { Icon } from "./Icon";

/**
 * Accessible single-choice list (native radios: arrow keys move, space selects).
 * Nothing is pre-selected: the user must choose explicitly. The outcome that
 * tells contracts apart leads each row.
 */
export function CandidatePicker({
  requestId,
  eventTitle,
  candidates,
  onSelected,
}: {
  requestId: string;
  eventTitle: string | null;
  candidates: CandidateDto[];
  onSelected: () => void;
}) {
  const [choice, setChoice] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const q = filter.trim().toLowerCase();
  const shown = q ? candidates.filter((c) => `${c.question} ${c.outcomeLabel ?? ""}`.toLowerCase().includes(q)) : candidates;
  const chosenHidden = choice !== null && !shown.some((c) => c.candidateId === choice);
  const title = (c: CandidateDto) => (c.outcomeLabel && c.outcomeLabel !== c.question ? c.outcomeLabel : c.question);

  async function confirm() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await selectCandidate(requestId, choice);
      onSelected();
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.status === 409) {
        setError("The contract list changed, so it was reloaded. Choose again.");
        setChoice(null);
        onSelected();
        return;
      }
      setError(err instanceof Error ? err.message : "Your choice wasn't saved. Try again.");
    }
  }

  return (
    <section className="stack">
      <h2 style={{ fontSize: 21, letterSpacing: "-0.02em", lineHeight: 1.2 }}>
        {eventTitle ? `Which of the ${candidates.length} contracts in “${eventTitle}”?` : `Which of these ${candidates.length} contracts?`}
      </h2>

      {candidates.length > 8 && (
        <div className="search">
          <label htmlFor="cand-filter" className="sr-only">
            Filter contracts
          </label>
          <div className="field">
            <Icon name="search" size={14} />
            <input id="cand-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name" autoComplete="off" />
          </div>
          <span className="small muted" aria-live="polite">
            <Flow value={shown.length} /> of {candidates.length}
          </span>
        </div>
      )}

      <fieldset className="candidates">
        <legend className="sr-only">Contracts</legend>
        {shown.map((c) => (
          <label key={c.candidateId} className="candidate card" data-selected={choice === c.candidateId ? "true" : undefined}>
            <input
              type="radio"
              name="candidate"
              value={c.candidateId}
              aria-label={`${title(c)}, closes ${formatTime(c.deadline)}`}
              checked={choice === c.candidateId}
              onChange={() => setChoice(c.candidateId)}
            />
            <span className="stack-tight" style={{ flex: 1 }}>
              <span className="cand-title">{title(c)}</span>
              <span className="small muted">
                Closes {formatTime(c.deadline)}
                {(c.yesLabel !== "Yes" || c.noLabel !== "No") && <> · YES is {c.yesLabel}, NO is {c.noLabel}</>}
                {" · "}
                <a href={c.rulesUrl ?? c.url} target="_blank" rel="noreferrer noopener">
                  Rules ↗
                </a>
              </span>
            </span>
          </label>
        ))}
        {shown.length === 0 && <p className="small muted">No contracts match “{filter}”.</p>}
      </fieldset>

      {error && (
        <p className="small error" role="alert">
          {error}
        </p>
      )}

      <div className="actions sticky-actions">
        <button type="button" className="btn" onClick={confirm} disabled={!choice || chosenHidden || busy} aria-busy={busy} style={{ minWidth: 176 }}>
          {busy ? "Starting analysis…" : "Analyze this contract"}
        </button>
        {!choice && <span className="small muted">Pick one above to continue.</span>}
        {chosenHidden && <span className="small muted">Your choice is hidden by the filter. Clear it to continue.</span>}
        <Link href="/analyzer" className="quiet" style={{ marginLeft: "auto" }}>
          Use a different link
        </Link>
      </div>
    </section>
  );
}
