"use client";
import { useRef, useState } from "react";
import type { ReportDto } from "@polify/schemas";
import { ApiError, refreshAnalysis, repriceAnalysis } from "@/lib/api";
import { newKey } from "@/lib/draft";
import { Icon } from "./Icon";

/**
 * Change size / refresh the quote (reprice, reusing the research) and start fresh
 * research (new evidence cutoff). One idempotency key per intended action, reused
 * if the same action is retried after a network error.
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
  const inFlight = useRef(false);

  const parsed = Number(quantity);
  const validSize = /^\d+$/.test(quantity) && parsed > 0 && parsed <= 1_000_000;

  async function reprice() {
    if (!validSize || inFlight.current) return;
    inFlight.current = true;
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
      setMessage({ text: err instanceof Error ? err.message : "The quote didn't refresh. Try again.", needsResearch });
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function refresh() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy("refresh");
    setMessage(null);
    try {
      await refreshAnalysis(requestId);
      onChanged(); // stay busy until the new state replaces this view
    } catch (err) {
      inFlight.current = false;
      setBusy(null);
      setMessage({ text: err instanceof Error ? err.message : "Fresh research didn't start. Try again.", needsResearch: false });
    }
  }

  const sizeChanged = validSize && parsed !== report.quantity;
  const label =
    report.verdict === "RESEARCH_ONLY" ? "Retry pricing" : sizeChanged ? `Reprice at ${parsed.toLocaleString("en-US")}` : "Refresh quote";

  return (
    <div className="stack" aria-label="Update this report" role="group">
      <div className="decision-actions">
        <div className="size">
          <label htmlFor="reprice-size">Size</label>
          <div className="field" data-invalid={!validSize ? "true" : undefined}>
            <input
              id="reprice-size"
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value.replace(/[^\d]/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && reprice()}
              aria-invalid={!validSize || undefined}
              aria-describedby="reprice-hint"
            />
            <span className="adorn">contracts</span>
          </div>
        </div>
        <button type="button" className="btn" onClick={reprice} disabled={!validSize || busy !== null} aria-busy={busy === "reprice"}>
          {!sizeChanged && <Icon name="refresh" size={14} />}
          {busy === "reprice" ? "Checking prices…" : label}
        </button>
      </div>
      <div className="spread">
        <p id="reprice-hint" className={`small ${validSize ? "muted" : "error"}`}>
          {validSize
            ? stale || sizeChanged
              ? "Reads a fresh order book and fees, and keeps this research."
              : "Keeps this research. Fresh research sets a new evidence cutoff."
            : "Enter a whole number of contracts from 1 to 1,000,000."}
        </p>
        <button type="button" className="quiet" onClick={refresh} disabled={busy !== null} aria-busy={busy === "refresh"}>
          {busy === "refresh" ? "Starting research…" : "Start fresh research"}
        </button>
      </div>
      {message && (
        <p className="small error" role="alert">
          {message.text}
          {message.needsResearch && (
            <>
              {" "}
              <button type="button" className="quiet" onClick={refresh} disabled={busy !== null}>
                Start fresh research
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
