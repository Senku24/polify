"use client";
import { useEffect, useState } from "react";
import type { ReasonCode, ReportDto, RevisionSummary, SideBreakdown } from "@polify/schemas";
import { exact, formatTime, usd } from "@/lib/format";
import { VENUE_NAME } from "@/lib/venue";
import { Flow, Money, Percent } from "./Flow";
import { Icon } from "./Icon";
import { ReportActions } from "./ReportActions";
import { RulesPanel } from "./RulesPanel";
import { Sources, openSource } from "./Sources";

const VERDICT_TEXT: Record<ReportDto["verdict"], string> = {
  YES: "YES",
  NO: "NO",
  PASS: "PASS",
  RESEARCH_ONLY: "Research only",
};

/** True once `at` has passed; re-renders at that moment so a quote turns stale without a reload. */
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

/** Seconds since `iso`, ticking once a second while `active`. */
function useAgeSeconds(iso: string | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000)) : 0;
}

const ageText = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`);

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));

function best(sides: SideBreakdown[], pick: (s: SideBreakdown) => string | null): SideBreakdown | undefined {
  return [...sides].filter((s) => pick(s) !== null).sort((a, b) => Number(pick(b)) - Number(pick(a)))[0];
}

/** Reasons with the numbers behind them, so a PASS says by how much. */
function reasonText(code: ReasonCode, r: ReportDto): string {
  const size = r.quantity.toLocaleString("en-US");
  switch (code) {
    case "market_closed":
      return "The market isn't open for trading.";
    case "abstained":
      return "The research couldn't support a probability estimate.";
    case "insufficient_depth": {
      const [y, n] = [r.sides.find((s) => s.side === "YES"), r.sides.find((s) => s.side === "NO")];
      return `The book offers ${Number(y?.filled ?? 0).toLocaleString("en-US")} YES and ${Number(n?.filled ?? 0).toLocaleString("en-US")} NO contracts, fewer than ${size}.`;
    }
    case "fee_unknown":
      return "The venue's fee schedule is unknown, so the cost can't be checked.";
    case "stale_quote":
      return "The quote was too old when the decision was made.";
    case "edge_below_min": {
      const b = best(r.sides, (s) => s.pointEdge);
      return b ? `The best edge after fees is ${usd(b.pointEdge, 4, 4)} a contract on ${b.side}, below the policy minimum.` : "The edge after fees is below the policy minimum.";
    }
    case "conservative_edge_nonpositive": {
      const b = best(r.sides, (s) => s.conservativeEdge);
      return b ? `At the low end of the forecast range, the best edge is ${usd(b.conservativeEdge, 4, 4)} a contract on ${b.side}.` : "At the low end of the forecast range, neither side has a positive edge.";
    }
    case "pricing_unavailable":
      return "Prices couldn't be read from the venue.";
  }
}

function Decision({ requestId, report, stale, onChanged }: { requestId: string; report: ReportDto; stale: boolean; onChanged: () => void }) {
  const c = report.contract;
  const child = c.outcomeLabel && c.outcomeLabel !== c.question;
  const chosen = report.sides.find((s) => s.side === report.verdict);
  const sideLabel = report.verdict === "YES" ? c.yesLabel : report.verdict === "NO" ? c.noLabel : null;
  const age = useAgeSeconds(report.quote?.observedAt ?? null, stale);

  return (
    <section className="card stack" aria-labelledby="decision-h">
      <div className="stack-tight">
        <h1 className="contract-q">{child ? c.outcomeLabel : c.question}</h1>
        <p className="small muted">
          {child && <>{c.question} · </>}
          {VENUE_NAME[c.venue]}
          {c.deadline && <> · Closes {formatTime(c.deadline)}</>} ·{" "}
          <a href={c.url} target="_blank" rel="noreferrer noopener">
            Open on {VENUE_NAME[c.venue]} ↗
          </a>
        </p>
      </div>

      <div className="verdict-row" id="decision-h">
        <span className="verdict" data-stale={stale ? "true" : undefined}>
          {VERDICT_TEXT[report.verdict]}
        </span>
        {sideLabel && sideLabel.toLowerCase() !== report.verdict.toLowerCase() && <span className="verdict-side">{sideLabel}</span>}
        {chosen?.cost && (
          <span className="verdict-price">
            at <Money value={chosen.cost} dp={4} /> a contract
          </span>
        )}
        {stale && <span className="sr-only">Signal paused: the quote is out of date.</span>}
      </div>

      {(report.verdict === "YES" || report.verdict === "NO") && chosen?.pointEdge && chosen.conservativeEdge && (
        <p className="edge-line" data-stale={stale ? "true" : undefined}>
          Edge after fees is <Money value={chosen.pointEdge} dp={4} className="good" /> a contract, and{" "}
          <Money value={chosen.conservativeEdge} dp={4} className="good" /> at the low end of the forecast range. All-in cost for{" "}
          <Flow value={report.quantity} format={(n) => n.toLocaleString("en-US")} /> contracts is {chosen.cashCost ? <Money value={chosen.cashCost} dp={2} /> : "n/a"}.
        </p>
      )}
      {report.verdict === "PASS" && <p style={{ color: "var(--ink2)" }}>Neither side is worth buying for <Flow value={report.quantity} format={(n) => n.toLocaleString("en-US")} /> contracts.</p>}
      {report.verdict === "RESEARCH_ONLY" && <p style={{ color: "var(--ink2)" }}>The research is done, but the venue's prices couldn't be read, so no entry was priced.</p>}

      {report.reasons.length > 0 && (
        <ul className="reasons small">
          {report.reasons.map((code) => (
            <li key={code}>{reasonText(code, report)}</li>
          ))}
        </ul>
      )}

      {stale && report.quote && (
        <p className="stale-note" role="status">
          <span className="pill pill-urgent">
            <Icon name="stale" size={14} />
            Quote <Flow value={age} format={ageText} /> old
          </span>
          Signal paused until you refresh the quote.
        </p>
      )}

      <hr className="divider" />
      <ReportActions requestId={requestId} report={report} stale={stale} onChanged={onChanged} />
    </section>
  );
}

type Row = { label: string; value: (s: SideBreakdown) => string | null; render: (v: string) => React.ReactNode; tone?: boolean };

const ROWS: Row[] = [
  { label: "Estimated probability", value: (s) => s.probability, render: (v) => <Percent value={v} /> },
  { label: "Low estimate", value: (s) => s.lowProbability, render: (v) => <Percent value={v} /> },
  { label: "Contracts on offer", value: (s) => s.filled, render: (v) => <Flow value={Number(v)} format={(n) => n.toLocaleString("en-US")} /> },
  { label: "Average entry", value: (s) => s.entry, render: (v) => <Money value={v} dp={4} /> },
  { label: "Fees", value: (s) => s.totalFees, render: (v) => <Money value={v} dp={2} /> },
  { label: "Cost per contract", value: (s) => s.cost, render: (v) => <Money value={v} dp={4} /> },
  { label: "All-in cost", value: (s) => s.cashCost, render: (v) => <Money value={v} dp={2} /> },
  { label: "Edge after fees", value: (s) => s.pointEdge, render: (v) => <Money value={v} dp={4} />, tone: true },
  { label: "Edge at low estimate", value: (s) => s.conservativeEdge, render: (v) => <Money value={v} dp={4} />, tone: true },
  { label: "Highest price that still qualifies", value: (s) => s.maxQualifyingPrice, render: (v) => <Money value={v} dp={3} /> },
];

function Economics({ report, stale }: { report: ReportDto; stale: boolean }) {
  const [showExact, setShowExact] = useState(false);
  const sides = [report.sides.find((s) => s.side === "YES")!, report.sides.find((s) => s.side === "NO")!];
  const head = (side: "YES" | "NO") => {
    const label = side === "YES" ? report.contract.yesLabel : report.contract.noLabel;
    return label.toLowerCase() === side.toLowerCase() ? side : `${side} · ${label}`;
  };
  return (
    <section className="card stack" aria-labelledby="econ-h" data-stale={stale ? "true" : undefined}>
      <div className="spread">
        <h2 id="econ-h">
          Both sides at <Flow value={report.quantity} format={(n) => n.toLocaleString("en-US")} /> contracts
        </h2>
        <label className="switch">
          <input type="checkbox" checked={showExact} onChange={(e) => setShowExact(e.target.checked)} />
          Exact values
        </label>
      </div>
      <div className="table-wrap">
        <table className="econ">
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Measure</span>
              </th>
              <th scope="col">{head("YES")}</th>
              <th scope="col">{head("NO")}</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {sides.map((s) => {
                  const v = row.value(s);
                  const n = num(v);
                  const tone = row.tone && n !== null ? (n > 0 ? "good" : n < 0 ? "bad" : undefined) : undefined;
                  return (
                    <td key={s.side} className={tone} data-chosen={s.side === report.verdict ? "true" : undefined}>
                      {v === null ? <span className="na">n/a</span> : showExact ? exact(v, 0) : row.render(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="facts">
        <dt>Quote</dt>
        <dd>{report.quote ? formatTime(report.quote.observedAt) : "Not available"}</dd>
        <dt>Fees</dt>
        <dd>{report.quote?.feeAssumption ?? "Not reported"}</dd>
        <dt>Decided</dt>
        <dd>
          {formatTime(report.decidedAt)} · revision {report.revision} · policy {report.policyVersion}
        </dd>
      </dl>
    </section>
  );
}

function ForecastSection({ report }: { report: ReportDto }) {
  const f = report.forecast;
  return (
    <section className="card stack" aria-labelledby="forecast-h">
      <h2 id="forecast-h">Forecast</h2>
      {f.probability ? (
        <div className="verdict-row">
          <Percent value={f.probability} className="big-number" />
          <span className="muted">
            chance of YES · range {f.low && f.high ? <><Percent value={f.low} /> to <Percent value={f.high} /></> : "n/a"}
            {f.evidenceQuality && <> · {f.evidenceQuality} evidence</>}
          </span>
        </div>
      ) : (
        <p>
          <strong style={{ fontWeight: 600 }}>No estimate.</strong> {f.abstainReason}
        </p>
      )}
      <p style={{ color: "var(--ink2)" }}>{f.rationale}</p>
      {f.claims.length > 0 && (
        <div className="stack-tight">
          <h3>Claims</h3>
          <ul className="claims">
            {f.claims.map((c, i) => (
              <li key={i} className={c.flagged ? "flagged" : undefined}>
                {c.text}
                {c.evidenceIds.map((id) => (
                  <a key={id} className="cite" href={`#source-${id}`} aria-label={`Source ${id}`} onClick={() => openSource(`source-${id}`)}>
                    {id}
                  </a>
                ))}
                {c.flagged && <span className="small bad"> No valid citation</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {f.contraryEvidence.length > 0 && (
        <div className="stack-tight">
          <h3>Against this view</h3>
          <ul>
            {f.contraryEvidence.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {f.missingInformation.length > 0 && (
        <div className="stack-tight">
          <h3>Would change the estimate</h3>
          <ul>
            {f.missingInformation.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="meta">
        Evidence up to {formatTime(f.evidenceCutoff)} · <span className="mono">{f.modelId}</span> · prompt <span className="mono">{f.promptVersion}</span>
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
              <th scope="col">Quote</th>
              <th scope="col">Evidence up to</th>
            </tr>
          </thead>
          <tbody>
            {[...history].reverse().map((h) => (
              <tr key={h.revision} aria-current={h.revision === current ? "true" : undefined}>
                <th scope="row">
                  {h.revision}
                  {h.revision === current && <span className="pill pill-quiet current-tag">Current</span>}
                </th>
                <td>
                  {VERDICT_TEXT[h.verdict]}
                  {h.chosenCost ? ` at ${usd(h.chosenCost, 4, 4)}` : ""}
                </td>
                <td>{h.quantity.toLocaleString("en-US")}</td>
                <td>{h.quoteObservedAt ? formatTime(h.quoteObservedAt) : <span className="na">No quote</span>}</td>
                <td>{formatTime(h.evidenceCutoff)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Report page body. Order: decision → economics → rules → evidence. */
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
      <Decision requestId={requestId} report={report} stale={stale} onChanged={onChanged} />
      {report.quote && <Economics report={report} stale={stale} />}
      <RulesPanel rules={report.rules} />
      <ForecastSection report={report} />
      <Sources sources={report.sources} />
      <section className="card stack" aria-labelledby="limits-h">
        <h2 id="limits-h">Limits of this report</h2>
        <ul className="small" style={{ color: "var(--ink2)" }}>
          {report.limitations.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      </section>
      <History history={history} current={report.revision} />
      <p className="meta">
        Contract ID <span className="mono">{report.contract.nativeId}</span>
      </p>
    </>
  );
}
