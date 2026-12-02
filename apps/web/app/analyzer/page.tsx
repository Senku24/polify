"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { ApiError, createAnalysis } from "@/lib/api";
import { clearDraft, loadDraft, newKey, saveDraft } from "@/lib/draft";
import { checkVenueUrl, VENUE_NAME } from "@/lib/venue";

const DEFAULT_QTY = "100";

export default function AnalyzerPage() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const [url, setUrl] = useState("");
  const [quantity, setQuantity] = useState(DEFAULT_QTY);
  const [key, setKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restored = useRef(false);

  // Restore an unsent draft (e.g. after the sign-in redirect).
  useEffect(() => {
    const d = loadDraft();
    if (d) {
      setUrl(d.url);
      setQuantity(d.quantity);
      setKey(d.idempotencyKey);
    } else {
      setKey(newKey());
    }
    restored.current = true;
  }, []);

  useEffect(() => {
    if (restored.current && key) saveDraft({ url, quantity, idempotencyKey: key });
  }, [url, quantity, key]);

  const check = useMemo(() => checkVenueUrl(url), [url]);
  const qty = Number(quantity);
  const qtyValid = /^\d+$/.test(quantity) && qty > 0 && qty <= 1_000_000;
  const canSubmit = check.ok && qtyValid && !submitting;

  function onUrlChange(v: string) {
    setUrl(v);
    setError(null);
    setKey(newKey()); // a different input is a different request
  }

  function onQuantityChange(v: string) {
    setQuantity(v);
    setKey(newKey());
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !check.ok) return;
    if (!session) {
      router.push("/sign-in?next=/analyzer");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await createAnalysis({ url: check.url, quantity: qty }, key);
      clearDraft();
      router.push(`/analyzer/${res.id}`);
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError && err.status === 401) {
        router.push("/sign-in?next=/analyzer");
        return;
      }
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <main>
      <h1>Analyze a prediction market</h1>
      <p className="muted">
        Paste a Polymarket or Kalshi link. We identify the exact contract, read its resolution rules, research the event and
        evaluate both sides at prices available for your size.
      </p>

      <form className="card stack" onSubmit={onSubmit} noValidate>
        <div>
          <label htmlFor="url">Market link</label>
          <input
            id="url"
            type="url"
            inputMode="url"
            placeholder="https://polymarket.com/event/…  or  https://kalshi.com/markets/…"
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            aria-describedby="url-help"
            aria-invalid={url !== "" && !check.ok}
            autoComplete="off"
          />
          <p id="url-help" className={url && !check.ok ? "error small" : "muted small"}>
            {url && !check.ok ? check.message : "Event links with several contracts will ask you to choose one."}
          </p>
        </div>

        <div className="dropzone" aria-disabled="true">
          <strong>Screenshot upload</strong>
          <span className="muted small">Coming soon. For now, paste the market link.</span>
        </div>

        <div>
          <label htmlFor="qty">Size (contracts)</label>
          <input
            id="qty"
            inputMode="numeric"
            pattern="[0-9]*"
            value={quantity}
            onChange={(e) => onQuantityChange(e.target.value.replace(/[^\d]/g, ""))}
            aria-describedby="qty-help"
            aria-invalid={!qtyValid}
            style={{ maxWidth: 200 }}
          />
          <p id="qty-help" className={qtyValid ? "muted small" : "error small"}>
            {qtyValid
              ? "Each contract pays $1 if it wins. Estimated cash cost is shown with the live quote."
              : "Enter a whole number of contracts greater than zero."}
          </p>
        </div>

        {check.ok && (
          <div className="preview" aria-live="polite">
            <span className="badge">{VENUE_NAME[check.venue]}</span>
            <a href={check.url} target="_blank" rel="noreferrer noopener" className="truncate">
              {check.url}
            </a>
            <button type="button" className="link" onClick={() => onUrlChange("")}>
              Remove
            </button>
          </div>
        )}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="row">
          <button type="submit" disabled={!canSubmit} aria-busy={submitting}>
            {submitting ? "Starting…" : "Analyze"}
          </button>
          {!isPending && !session && <span className="muted small">You'll be asked to sign in. Your draft is kept.</span>}
          {session && (
            <span className="muted small">
              Signed in as {session.user.email} ·{" "}
              <button type="button" className="link" onClick={() => authClient.signOut()}>
                Sign out
              </button>
            </span>
          )}
        </div>
      </form>
    </main>
  );
}
