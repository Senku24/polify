"use client";
import { useState } from "react";
import Link from "next/link";
import type { CandidateDto } from "@polify/schemas";
import { ApiError, selectCandidate } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { VENUE_NAME } from "@/lib/venue";

/**
 * Accessible single-choice list (native radios: arrow keys move, space selects).
 * Nothing is pre-selected: the user must choose explicitly.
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
  const shown = q
    ? candidates.filter((c) => `${c.question} ${c.outcomeLabel ?? ""}`.toLowerCase().includes(q))
    : candidates;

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
        setError("These options changed. They've been reloaded — please choose again.");
        setChoice(null);
        onSelected();
        return;
      }
      setError(err instanceof Error ? err.message : "Couldn't save your choice.");
    }
  }

  return (
    <section className="stack">
      <div>
        <h2>Which contract do you mean?</h2>
        <p className="muted">
          {eventTitle ? <>“{eventTitle}” contains {candidates.length} contracts. </> : null}
          Choose the exact one to analyze.
        </p>
      </div>

      {candidates.length > 8 && (
        <div>
          <label htmlFor="cand-filter">Filter</label>
          <input id="cand-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type to narrow the list" />
        </div>
      )}

      <fieldset className="candidates">
        <legend className="sr-only">Contracts</legend>
        {shown.map((c) => (
          <label key={c.candidateId} className={`candidate card ${choice === c.candidateId ? "selected" : ""}`}>
            <input
              type="radio"
              name="candidate"
              value={c.candidateId}
              aria-label={`${c.outcomeLabel && c.outcomeLabel !== c.question ? `${c.outcomeLabel} — ` : ""}${c.question}, closes ${formatTime(c.deadline)}`}
              checked={choice === c.candidateId}
              onChange={() => setChoice(c.candidateId)}
            />
            <span className="stack-tight">
              <span className="row small">
                <span className="badge">{VENUE_NAME[c.venue]}</span>
                <span className="muted">Closes {formatTime(c.deadline)}</span>
              </span>
              <strong>{c.question}</strong>
              {c.outcomeLabel && c.outcomeLabel !== c.question && <span>Outcome: {c.outcomeLabel}</span>}
              {(c.yesLabel !== "Yes" || c.noLabel !== "No") && (
                <span className="small">
                  YES = {c.yesLabel} · NO = {c.noLabel}
                </span>
              )}
              <a href={c.rulesUrl ?? c.url} target="_blank" rel="noreferrer noopener" className="small">
                Official rules ↗
              </a>
            </span>
          </label>
        ))}
        {shown.length === 0 && <p className="muted">No contracts match “{filter}”.</p>}
      </fieldset>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="row sticky-actions">
        <button type="button" onClick={confirm} disabled={!choice || busy} aria-busy={busy}>
          {busy ? "Saving…" : "Analyze this contract"}
        </button>
        <Link href="/analyzer">Replace input</Link>
      </div>
    </section>
  );
}
