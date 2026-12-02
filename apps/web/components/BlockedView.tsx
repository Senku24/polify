"use client";
import { useState } from "react";
import Link from "next/link";
import type { RecoveryAction } from "@polify/schemas";
import { retryAnalysis } from "@/lib/api";

const TITLE: Record<string, string> = {
  unsupported_venue: "Unsupported venue",
  unsupported_payout: "Unsupported contract type",
  invalid_url: "That link can't be used",
  market_not_found: "Market not found",
  market_closed: "Market closed",
  unreadable_image: "Image couldn't be read",
  no_screenshot_match: "No matching market",
  ambiguous_identity: "Too many possible contracts",
  provider_unavailable: "A data provider is unavailable",
  rules_changed: "Rules changed",
  rate_limited: "Too many requests",
  internal: "Something went wrong",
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
      onRetried();
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : "Retry failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" role="alert">
      <h2>{TITLE[error.code] ?? "Analysis stopped"}</h2>
      <p>{error.message}</p>
      {retryError && <p className="error">{retryError}</p>}
      <div className="row">
        {error.recovery === "retry" && (
          <button type="button" onClick={retry} disabled={busy} aria-busy={busy}>
            {busy ? "Retrying…" : "Try again"}
          </button>
        )}
        {(error.recovery === "correct_input" || error.recovery === "paste_url") && (
          <Link className="button" href="/analyzer">
            {error.recovery === "paste_url" ? "Paste a market link" : "Correct the input"}
          </Link>
        )}
        {error.recovery === "choose_another" && (
          <Link className="button" href="/analyzer">
            Choose another contract
          </Link>
        )}
        {error.recovery === "wait" && <span className="muted">Please wait a few minutes before trying again.</span>}
      </div>
    </section>
  );
}
