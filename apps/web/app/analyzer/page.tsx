"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Flow } from "@/components/Flow";
import { Icon } from "@/components/Icon";
import { authClient } from "@/lib/auth-client";
import { ApiError, createAnalysis } from "@/lib/api";
import { clearDraft, loadDraft, newKey, saveDraft } from "@/lib/draft";
import { checkVenueUrl, VENUE_NAME } from "@/lib/venue";

const DEFAULT_QTY = "100";
const MAX_QTY = 1_000_000;

export default function AnalyzerPage() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const [url, setUrl] = useState("");
  const [quantity, setQuantity] = useState(DEFAULT_QTY);
  const [key, setKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const restored = useRef(false);
  const urlInput = useRef<HTMLInputElement>(null);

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
  const qtyValid = /^\d+$/.test(quantity) && qty > 0 && qty <= MAX_QTY;
  const urlProblem = !check.ok && (url !== "" || touched) ? check.message || "Paste a Polymarket or Kalshi link." : null;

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
    setTouched(true);
    if (submitting) return;
    if (!check.ok) {
      urlInput.current?.focus();
      return;
    }
    if (!qtyValid) return;
    if (isPending) return;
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
      setError(err instanceof Error ? err.message : "The analysis didn't start. Try again.");
    }
  }

  return (
    <main className="stack-lg">
      <div>
        <h1>Is this market worth buying at your size?</h1>
        <p className="lede">
          Paste a Polymarket or Kalshi link. You get YES, NO or PASS, priced against the live order book and fees, with the evidence
          behind it.
        </p>
      </div>

      <form className="card stack" onSubmit={onSubmit} noValidate>
        <div>
          <label htmlFor="url">Market link</label>
          <div className="field" data-invalid={urlProblem ? "true" : undefined}>
            {check.ok && <span className="adorn">{VENUE_NAME[check.venue]}</span>}
            <input
              ref={urlInput}
              id="url"
              type="url"
              inputMode="url"
              placeholder="Paste a Polymarket or Kalshi link"
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              onBlur={() => url && setTouched(true)}
              aria-describedby="url-hint"
              aria-invalid={urlProblem ? true : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            {url && (
              <button type="button" className="clear" onClick={() => { onUrlChange(""); urlInput.current?.focus(); }} aria-label="Clear link">
                <Icon name="clear" size={14} />
              </button>
            )}
          </div>
          <p id="url-hint" className={`hint ${urlProblem ? "error" : ""}`} aria-live="polite">
            {urlProblem ?? (check.ok ? "If the event has several contracts, you'll pick one next." : "")}
          </p>
        </div>

        <div>
          <label htmlFor="qty">Size</label>
          <div className="field field-narrow" data-invalid={!qtyValid ? "true" : undefined}>
            <input
              id="qty"
              inputMode="numeric"
              pattern="[0-9]*"
              value={quantity}
              onChange={(e) => onQuantityChange(e.target.value.replace(/[^\d]/g, ""))}
              aria-describedby="qty-hint"
              aria-invalid={!qtyValid || undefined}
            />
            <span className="adorn">contracts</span>
          </div>
          <p id="qty-hint" className={`hint ${qtyValid ? "" : "error"}`}>
            {qtyValid ? (
              <>
                Pays <Flow value={qty} format={(v) => `$${v.toLocaleString("en-US")}`} /> if your side wins. The cost comes from the live order book.
              </>
            ) : (
              `Enter a whole number of contracts from 1 to ${MAX_QTY.toLocaleString("en-US")}.`
            )}
          </p>
        </div>

        {error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}

        <div className="actions">
          <button type="submit" className="btn" disabled={submitting || !qtyValid} aria-busy={submitting} style={{ minWidth: 148 }}>
            {submitting ? "Starting…" : "Analyze market"}
          </button>
          {!isPending && !session && <span className="small muted">You'll sign in next. Your link and size are kept.</span>}
        </div>
      </form>
    </main>
  );
}
