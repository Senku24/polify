"use client";
import { use } from "react";
import Link from "next/link";
import { BlockedView } from "@/components/BlockedView";
import { CandidatePicker } from "@/components/CandidatePicker";
import { ContractCard } from "@/components/ContractCard";
import { Icon } from "@/components/Icon";
import { Report } from "@/components/Report";
import { RulesPanel } from "@/components/RulesPanel";
import { useAnalysis } from "@/lib/useAnalysis";
import { checkVenueUrl, VENUE_NAME } from "@/lib/venue";

const STATE_LABEL: Record<string, string> = {
  queued: "Queued",
  resolving: "Finding the contract",
  needs_selection: "Choose a contract to continue",
  researching: "Researching",
  pricing: "Checking current prices",
  ready: "Report ready",
  blocked: "Stopped",
  failed: "Stopped",
};

const RUNNING = ["queued", "resolving", "researching", "pricing"];

function dotTone(state: string | undefined): string {
  if (!state) return "";
  if (RUNNING.includes(state)) return "dot-running";
  if (state === "ready") return "dot-ready";
  if (state === "needs_selection") return "dot-urgent";
  if (state === "blocked" || state === "failed") return "dot-bad";
  return "";
}

export default function AnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { status, error, refresh } = useAnalysis(id);
  const stage = status ? (status.stage ?? STATE_LABEL[status.state]) : error ? "" : "Loading";
  const venue = status?.input.url ? checkVenueUrl(status.input.url) : null;
  const venueName = venue?.ok ? VENUE_NAME[venue.venue] : "the venue";

  return (
    <main className="stack">
      <nav>
        <Link href="/analyzer" className="back">
          <Icon name="back" size={14} />
          New analysis
        </Link>
      </nav>

      {/* Polite live region: stage changes are announced without stealing focus. */}
      {stage && (
        <p className="stage" aria-live="polite" aria-atomic="true">
          <span className={`dot ${dotTone(status?.state)}`} aria-hidden="true" />
          <span key={stage} className="ease-in">
            {stage}
          </span>
        </p>
      )}

      {!status && !error && (
        <section className="card stack" aria-hidden="true">
          <div className="skeleton" style={{ width: "30%", height: 12 }} />
          <div className="skeleton" style={{ width: "80%", height: 22 }} />
          <div className="skeleton" style={{ width: "55%", height: 12 }} />
        </section>
      )}

      {error?.status === 404 && (
        <section className="card stack" role="alert">
          <h2>We couldn't find this analysis</h2>
          <p className="small muted">The link may be wrong, or the analysis belongs to another account.</p>
          <div>
            <Link className="btn" href="/analyzer">
              Start a new analysis
            </Link>
          </div>
        </section>
      )}
      {error?.status === 401 && (
        <section className="card stack" role="alert">
          <h2>Sign in to see this analysis</h2>
          <div>
            <Link className="btn" href={`/sign-in?next=/analyzer/${id}`}>
              Sign in
            </Link>
          </div>
        </section>
      )}
      {error && error.status !== 404 && error.status !== 401 && (
        <p className="small error" role="status">
          {error.message}
        </p>
      )}

      {status && (status.state === "queued" || status.state === "resolving") && (
        <p className="small muted">Finding the exact contract on {venueName}. You can close this page; the analysis keeps running.</p>
      )}

      {status?.state === "needs_selection" && (
        <CandidatePicker requestId={status.id} eventTitle={status.eventTitle} candidates={status.candidates} onSelected={refresh} />
      )}

      {status && (status.state === "researching" || status.state === "pricing") && (
        <>
          <p className="small muted">
            Pricing {status.quantity.toLocaleString("en-US")} contracts. You can close this page; the report appears here when it's ready.
          </p>
          <ContractCard contract={status.contract} />
          {status.rules && <RulesPanel rules={status.rules} />}
        </>
      )}

      {status?.state === "ready" && <Report requestId={status.id} report={status.report} history={status.history} onChanged={refresh} />}

      {status && (status.state === "blocked" || status.state === "failed") && (
        <BlockedView requestId={status.id} error={status.error} onRetried={refresh} />
      )}

      {status && (
        <p className="meta">
          Request <span className="mono">{status.id}</span>
          {status.input.url && status.state !== "ready" && status.state !== "researching" && status.state !== "pricing" && (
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
