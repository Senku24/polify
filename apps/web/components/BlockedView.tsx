"use client";
import { useState } from "react";
import Link from "next/link";
import type { RecoveryAction } from "@polify/schemas";
import { retryAnalysis } from "@/lib/api";
import { Icon } from "./Icon";

/** Outcome-first titles; the message below carries the specific cause. */
const TITLE: Record<string, string> = {
  unsupported_venue: "Only Polymarket and Kalshi links work",
  unsupported_payout: "This contract type isn't supported yet",
  invalid_url: "This link can't be analyzed",
  market_not_found: "The venue has no market at this link",
  market_closed: "This market is no longer trading",
  unreadable_image: "The screenshot couldn't be read",
  no_screenshot_match: "No market matches the screenshot",
  ambiguous_identity: "Too many contracts match",
  provider_unavailable: "A data provider didn't respond",
  rules_changed: "The market's rules keep changing",
  rate_limited: "You've reached the hourly research limit",
  internal: "The analysis stopped",
};

/** Specific cause plus the one recovery action that fits it. */
export function BlockedView({
  requestId,
  error,
  onRetried,
}: {
  requestId: string;
  error: { code: string; message: string; recovery: RecoveryAction };
  onRetried: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  async function retry() {
    setBusy(true);
    setRetryError(null);
    try {
      await retryAnalysis(requestId);
      onRetried(); // stay busy until the new state replaces this view
    } catch (err) {
      setBusy(false);
      setRetryError(err instanceof Error ? err.message : "The retry didn't start. Try again.");
    }
  }

  return (
    <section className="card stack" role="alert">
      <h2 className="row" style={{ alignItems: "center" }}>
        <Icon name="warning" />
        {TITLE[error.code] ?? "The analysis stopped"}
      </h2>
      <p className="small" style={{ color: "var(--ink2)" }}>
        {error.message}
      </p>
      {retryError && <p className="small error">{retryError}</p>}
      <div className="actions">
        {error.recovery === "retry" && (
          <button type="button" className="btn" onClick={retry} disabled={busy} aria-busy={busy} style={{ minWidth: 120 }}>
            {busy ? "Retrying…" : "Try again"}
          </button>
        )}
        {(error.recovery === "correct_input" || error.recovery === "paste_url") && (
          <Link className="btn" href="/analyzer">
            {error.recovery === "paste_url" ? "Paste a market link" : "Use a different link"}
          </Link>
        )}
        {error.recovery === "choose_another" && (
          <Link className="btn" href="/analyzer">
            Choose another contract
          </Link>
        )}
        {error.recovery === "wait" && <span className="small muted">Try again in a few minutes.</span>}
      </div>
    </section>
  );
}
