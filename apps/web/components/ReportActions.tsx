"use client";
import { useRef, useState } from "react";
import type { ReportDto } from "@polify/schemas";
import { ApiError, refreshAnalysis, repriceAnalysis } from "@/lib/api";
import { newKey } from "@/lib/draft";

/**
 * Change size / refresh quote (reprice, reusing the research) and start fresh
 * research (new cutoff). One idempotency key per intended action, reused if the
 * same action is retried after a network error.
 */
export function ReportActions({
  requestId,
  report,
  stale,
  onChanged,
}: {
  requestId: string;
  report: ReportDto;
  stale: boolean;
  onChanged: () => void;
}) {
  const [quantity, setQuantity] = useState(String(report.quantity));
  const [busy, setBusy] = useState<"reprice" | "refresh" | null>(null);
  const [message, setMessage] = useState<{ text: string; needsResearch: boolean } | null>(null);
  const pending = useRef<{ quantity: number; key: string } | null>(null);

  const parsed = Number(quantity);
  const validSize = Number.isInteger(parsed) && parsed > 0 && parsed <= 1_000_000;

  async function reprice() {
    if (!validSize) return;
    setBusy("reprice");
    setMessage(null);
    if (pending.current?.quantity !== parsed) pending.current = { quantity: parsed, key: newKey() };
    try {
      await repriceAnalysis(requestId, parsed, pending.current.key);
      pending.current = null;
      onChanged();
    } catch (err) {
      const needsResearch = err instanceof ApiError && (err.code === "requires_refresh" || err.code === "rules_changed");
      if (err instanceof ApiError && err.status < 500 && err.status !== 503) pending.current = null;
      setMessage({ text: err instanceof Error ? err.message : "Couldn't refresh the quote.", needsResearch });
    } finally {
      setBusy(null);
    }
  }

  async function refresh() {
    setBusy("refresh");
    setMessage(null);
    try {
      await refreshAnalysis(requestId);
      onChanged();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Couldn't start fresh research.", needsResearch: false });
    } finally {
      setBusy(null);
    }
  }

  const sizeChanged = validSize && parsed !== report.quantity;
  const primaryLabel = report.verdict === "RESEARCH_ONLY" ? "Retry pricing" : sizeChanged ? "Reprice at this size" : "Refresh quote";

  return (
    <section className="card stack" aria-label="Update this report">
      <div className="actions-row">
        <div>
          <label htmlFor="reprice-size">Size (contracts)</label>
          <input
            id="reprice-size"
            inputMode="numeric"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value.trim())}
            aria-invalid={!validSize}
            aria-describedby="reprice-help"
          />
        </div>
        <button type="button" onClick={reprice} disabled={!validSize || busy !== null} aria-busy={busy === "reprice"} className={stale || sizeChanged || report.verdict === "RESEARCH_ONLY" ? undefined : "secondary"}>
          {busy === "reprice" ? "Checking prices…" : primaryLabel}
        </button>
        <button type="button" className="secondary" onClick={refresh} disabled={busy !== null} aria-busy={busy === "refresh"}>
          {busy === "refresh" ? "Starting…" : "Start fresh research"}
        </button>
      </div>
      <p id="reprice-help" className="muted small">
        {validSize
          ? "Repricing reads a fresh order book and fee schedule and reuses this research. Fresh research sets a new evidence cutoff."
          : "Enter a whole number of contracts between 1 and 1,000,000."}
      </p>
      {message && (
        <p className="error" role="alert">
          {message.text}
          {message.needsResearch && (
            <>
              {" "}
              <button type="button" className="link" onClick={refresh} disabled={busy !== null}>
                Start fresh research
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}
