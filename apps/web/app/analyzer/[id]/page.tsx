"use client";
import { use } from "react";
import Link from "next/link";
import { BlockedView } from "@/components/BlockedView";
import { CandidatePicker } from "@/components/CandidatePicker";
import { ContractCard } from "@/components/ContractCard";
import { Report } from "@/components/Report";
import { RulesPanel } from "@/components/RulesPanel";
import { useAnalysis } from "@/lib/useAnalysis";

const STATE_LABEL: Record<string, string> = {
  queued: "Queued",
  resolving: "Identifying the contract",
  needs_selection: "Waiting for your choice",
  researching: "Researching",
  pricing: "Checking current prices",
  ready: "Report ready",
  blocked: "Stopped",
  failed: "Failed",
};

export default function AnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { status, error, refresh } = useAnalysis(id);
  const stage = status ? (status.stage ?? STATE_LABEL[status.state]) : "Loading…";

  return (
    <main className="stack">
      <nav className="small">
        <Link href="/analyzer">← New analysis</Link>
      </nav>

      {/* Polite live region: stage changes are announced without stealing focus. */}
      <p className="stage" aria-live="polite" aria-atomic="true">
        <span className={`dot ${status && ["queued", "resolving", "researching", "pricing"].includes(status.state) ? "pulse" : ""}`} aria-hidden="true" />
        {stage}
      </p>

      {error?.status === 404 && (
        <section className="card" role="alert">
          <h2>Analysis not found</h2>
          <p>It may belong to another account, or the link is incorrect.</p>
        </section>
      )}
      {error?.status === 401 && (
        <section className="card" role="alert">
          <p>
            <Link href={`/sign-in?next=/analyzer/${id}`}>Sign in</Link> to view this analysis.
          </p>
        </section>
      )}
      {error && error.status !== 404 && error.status !== 401 && <p className="muted small">{error.message}</p>}

      {status && (status.state === "queued" || status.state === "resolving") && (
        <section className="card stack">
          <p>We're matching your link to the exact contract on the venue. You can leave this page and come back — the work continues.</p>
          {status.input.url && (
            <a href={status.input.url} target="_blank" rel="noreferrer noopener" className="truncate small">
              {status.input.url}
            </a>
          )}
        </section>
      )}

      {status?.state === "needs_selection" && (
        <CandidatePicker requestId={status.id} eventTitle={status.eventTitle} candidates={status.candidates} onSelected={refresh} />
      )}

      {status && (status.state === "researching" || status.state === "pricing") && (
        <>
          <ContractCard contract={status.contract} />
          <section className="card">
            <p>
              <strong>{status.state === "pricing" ? "Checking current prices" : "Research"}</strong> for {status.quantity.toLocaleString()} contracts. The
              decision appears here when it's ready; refreshing won't start another job.
            </p>
          </section>
          {status.rules && <RulesPanel rules={status.rules} />}
        </>
      )}

      {status?.state === "ready" && <Report requestId={status.id} report={status.report} history={status.history} onChanged={refresh} />}

      {status && (status.state === "blocked" || status.state === "failed") && (
        <BlockedView requestId={status.id} error={status.error} onRetried={refresh} />
      )}

      {status && (
        <p className="muted small">
          Request <span className="mono">{status.id}</span>
          {status.input.url && (
            <>
              {" · "}
              <a href={status.input.url} target="_blank" rel="noreferrer noopener">
                Original link ↗
              </a>
            </>
          )}
        </p>
      )}
    </main>
  );
}
