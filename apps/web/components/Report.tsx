"use client";
import { useEffect, useState } from "react";
import type { ReasonCode, ReportDto, RevisionSummary, SideBreakdown } from "@polify/schemas";
import { formatTime, pct, usd } from "@/lib/format";
import { VENUE_NAME } from "@/lib/venue";
import { ContractCard } from "./ContractCard";
import { ReportActions } from "./ReportActions";
import { RulesPanel } from "./RulesPanel";
import { Sources } from "./Sources";

const REASON_TEXT: Record<ReasonCode, string> = {
  market_closed: "The market isn't open for trading.",
  abstained: "Research couldn't support a probability estimate.",
  insufficient_depth: "The order book doesn't have enough contracts at any price for this size.",
  fee_unknown: "The venue's fee schedule is unknown, so costs can't be evaluated.",
  stale_quote: "The quote was too old when the decision was made.",
  edge_below_min: "The estimated edge is below the minimum after fees.",
  conservative_edge_nonpositive: "At the low end of the probability range, the edge isn't positive.",
  pricing_unavailable: "Prices couldn't be read from the venue.",
};

const VERDICT_TEXT: Record<ReportDto["verdict"], string> = {
  YES: "YES",
  NO: "NO",
  PASS: "PASS",
  RESEARCH_ONLY: "Research only",
};

/** Re-render when `at` passes so a quote turns stale on screen without a reload. */
function useNowPast(at: string | null): boolean {
  const target = at ? new Date(at).getTime() : null;
  const [past, setPast] = useState(() => (target === null ? false : Date.now() > target));
  useEffect(() => {
    if (target === null) return;
    const left = target - Date.now();
    if (left <= 0) {
      setPast(true);
      return;
    }
    setPast(false);
    const t = setTimeout(() => setPast(true), left + 50);
    return () => clearTimeout(t);
  }, [target]);
  return past;
}

function headline(r: ReportDto, chosen: SideBreakdown | undefined, stale: boolean): string {
  const size = `${r.quantity.toLocaleString()} contracts`;
  switch (r.verdict) {
    case "YES":
    case "NO": {
      const label = r.verdict === "YES" ? r.contract.yesLabel : r.contract.noLabel;
      return `${r.verdict} (${label}) ${stale ? "cleared" : "clears"} every gate for ${size} at ${usd(chosen?.cost, 3, 4)} per contract all-in${stale ? " at the quoted prices" : ""}.`;
    }
    case "PASS":
      return `Neither side has a qualifying entry for ${size}.`;
    case "RESEARCH_ONLY":
      return "The research is complete, but prices couldn't be read, so no entry was evaluated.";
  }
}

function Decision({ report, stale }: { report: ReportDto; stale: boolean }) {
  const chosen = report.sides.find((s) => s.side === report.verdict);
  const tone = stale ? "pass" : report.verdict === "YES" ? "yes" : report.verdict === "NO" ? "no" : "pass";
  return (
    <section className={`card stack decision decision-${tone}`} aria-labelledby="decision-h">
      <div className="row">
        <span className={`verdict verdict-${tone}`} id="decision-h">
          {VERDICT_TEXT[report.verdict]}
          {stale && report.quote ? <span className="sr-only"> (as of {formatTime(report.quote.observedAt)}, signal suppressed)</span> : null}
        </span>
        <span className="muted small">Revision {report.revision}</span>
      </div>
      <p className="contract-q">{report.contract.question}</p>
      {report.contract.outcomeLabel && report.contract.outcomeLabel !== report.contract.question && (
        <p>
          <strong>Outcome:</strong> {report.contract.outcomeLabel}
        </p>
      )}
      <p>{headline(report, chosen, stale)}</p>
      {stale && report.quote && (
        <p className="notice" role="status">
          <strong>As of {formatTime(report.quote.observedAt)}.</strong> This quote is more than{" "}
          {Math.round((new Date(report.quote.staleAt).getTime() - new Date(report.quote.observedAt).getTime()) / 1000)} seconds old, so
          the entry signal is suppressed. Refresh the quote for a current decision.
        </p>
      )}
      {report.reasons.length > 0 && (
        <ul className="reasons">
          {report.reasons.map((r) => (
            <li key={r}>{REASON_TEXT[r]}</li>
          ))}
        </ul>
      )}
      <p className="small">
        <a href={report.contract.url} target="_blank" rel="noreferrer noopener">
          Open on {VENUE_NAME[report.contract.venue]} ↗
        </a>
      </p>
    </section>
  );
}

const ROWS: { label: string; value: (s: SideBreakdown) => string; raw?: (s: SideBreakdown) => string | null }[] = [
  { label: "Estimated probability", value: (s) => (s.probability ? `${pct(s.probability)} (low ${pct(s.lowProbability)})` : "—") },
  { label: "Contracts fillable", value: (s) => Number(s.filled).toLocaleString() },
  { label: "Average entry", value: (s) => usd(s.entry, 3, 4), raw: (s) => s.entry },
  { label: "Fees (total)", value: (s) => usd(s.totalFees, 2, 4), raw: (s) => s.totalFees },
  { label: "Cost per contract", value: (s) => usd(s.cost, 3, 4), raw: (s) => s.cost },
  { label: "Estimated cash cost", value: (s) => usd(s.cashCost, 2, 2), raw: (s) => s.cashCost },
  { label: "Net edge per contract", value: (s) => usd(s.pointEdge, 3, 4), raw: (s) => s.pointEdge },
  { label: "Edge at low probability", value: (s) => usd(s.conservativeEdge, 3, 4), raw: (s) => s.conservativeEdge },
  { label: "Max qualifying price", value: (s) => usd(s.maxQualifyingPrice, 2, 4), raw: (s) => s.maxQualifyingPrice },
];

function Economics({ report }: { report: ReportDto }) {
  const [yes, no] = [report.sides.find((s) => s.side === "YES")!, report.sides.find((s) => s.side === "NO")!];
  return (
    <section className="card stack" aria-labelledby="econ-h">
      <h2 id="econ-h">Economics for {report.quantity.toLocaleString()} contracts</h2>
      <div className="table-wrap">
        <table className="econ">
          <thead>
            <tr>
              <th scope="col">Per side</th>
              <th scope="col">YES · {report.contract.yesLabel}</th>
              <th scope="col">NO · {report.contract.noLabel}</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                <td title={row.raw?.(yes) ?? undefined}>{row.value(yes)}</td>
                <td title={row.raw?.(no) ?? undefined}>{row.value(no)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="facts small">
        <dt>Quote time</dt>
        <dd>{report.quote ? formatTime(report.quote.observedAt) : "Unavailable"}</dd>
        <dt>Fee assumption</dt>
        <dd>{report.quote?.feeAssumption ?? "—"}</dd>
        <dt>Decided</dt>
        <dd>
          {formatTime(report.decidedAt)} · policy {report.policyVersion}
        </dd>
      </dl>
      <p className="muted small">
        Each contract pays $1 if its side wins. Max qualifying price is the highest price on the venue's tick grid at which the side
        would still clear both edge gates for this size, with fees evaluated at that price. Amounts are
        rounded for display; hover a figure for the exact stored value.
      </p>
    </section>
  );
}

function Forecast({ report }: { report: ReportDto }) {
  const f = report.forecast;
  return (
    <section className="card stack" aria-labelledby="forecast-h">
      <h2 id="forecast-h">Forecast</h2>
      {f.probability ? (
        <p>
          <strong>YES probability {pct(f.probability)}</strong> (range {pct(f.low)}–{pct(f.high)}) · evidence quality {f.evidenceQuality ?? "n/a"}
        </p>
      ) : (
        <p>
          <strong>No probability estimate.</strong> {f.abstainReason}
        </p>
      )}
      <p>{f.rationale}</p>
      {f.claims.length > 0 && (
        <div className="stack-tight">
          <h3>Claims</h3>
          <ul className="claims">
            {f.claims.map((c, i) => (
              <li key={i} className={c.flagged ? "flagged" : undefined}>
                {c.text}{" "}
                {c.evidenceIds.map((id) => (
                  <a key={id} className="cite" href={`#source-${id}`} aria-label={`Source ${id}`}>
                    [{id}]
                  </a>
                ))}
                {c.flagged && <span className="small error"> Unsupported — no valid citation</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {f.contraryEvidence.length > 0 && (
        <div className="stack-tight">
          <h3>Contrary evidence</h3>
          <ul>
            {f.contraryEvidence.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {f.missingInformation.length > 0 && (
        <div className="stack-tight">
          <h3>Missing information</h3>
          <ul>
            {f.missingInformation.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="muted small">
        Evidence cutoff {formatTime(f.evidenceCutoff)} · model <span className="mono">{f.modelId}</span> · prompt{" "}
        <span className="mono">{f.promptVersion}</span>
      </p>
    </section>
  );
}

function History({ history, current }: { history: RevisionSummary[]; current: number }) {
  if (history.length < 2) return null;
  return (
    <section className="card stack" aria-labelledby="history-h">
      <h2 id="history-h">Revisions</h2>
      <div className="table-wrap">
        <table className="econ">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Decision</th>
              <th scope="col">Size</th>
              <th scope="col">Quote time</th>
              <th scope="col">Evidence cutoff</th>
            </tr>
          </thead>
          <tbody>
            {[...history].reverse().map((h) => (
              <tr key={h.revision} aria-current={h.revision === current ? "true" : undefined}>
                <th scope="row">{h.revision}</th>
                <td>
                  {VERDICT_TEXT[h.verdict]}
                  {h.chosenCost ? ` at ${usd(h.chosenCost, 3, 4)}` : ""}
                </td>
                <td>{h.quantity.toLocaleString()}</td>
                <td>{h.quoteObservedAt ? formatTime(h.quoteObservedAt) : "—"}</td>
                <td>{formatTime(h.evidenceCutoff)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Report page body. Mobile order: decision → economics → rules → evidence. */
export function Report({
  requestId,
  report,
  history,
  onChanged,
}: {
  requestId: string;
  report: ReportDto;
  history: RevisionSummary[];
  onChanged: () => void;
}) {
  const stale = useNowPast(report.quote?.staleAt ?? null) && report.quote !== null;
  return (
    <>
      <Decision report={report} stale={stale} />
      <ReportActions requestId={requestId} report={report} stale={stale} onChanged={onChanged} />
      {report.quote && <Economics report={report} />}
      <ContractCard contract={report.contract} />
      <RulesPanel rules={report.rules} />
      <Forecast report={report} />
      <Sources sources={report.sources} />
      <section className="card stack" aria-labelledby="limits-h">
        <h2 id="limits-h">Limitations</h2>
        <ul>
          {report.limitations.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      </section>
      <History history={history} current={report.revision} />
    </>
  );
}
