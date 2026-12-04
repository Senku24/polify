import type { ContractSummary } from "@polify/schemas";
import { formatTime, formatUtc } from "@/lib/format";
import { VENUE_NAME } from "@/lib/venue";

const STATUS_TEXT: Record<ContractSummary["status"], string> = {
  open: "Open",
  closed: "Closed",
  resolved: "Resolved",
  unknown: "Status unknown",
};

/** The exact contract being analyzed: the chosen outcome leads, with a persistent link to the venue. */
export function ContractCard({ contract }: { contract: ContractSummary }) {
  const child = contract.outcomeLabel && contract.outcomeLabel !== contract.question;
  const sides = contract.yesLabel === "Yes" && contract.noLabel === "No" ? null : `YES is ${contract.yesLabel}, NO is ${contract.noLabel}`;
  return (
    <section className="card stack" aria-label="Contract">
      <div className="stack-tight">
        <h2 className="contract-q">{child ? contract.outcomeLabel : contract.question}</h2>
        {child && <p className="small muted">{contract.question}</p>}
      </div>
      <p className="small muted">
        {VENUE_NAME[contract.venue]} · {STATUS_TEXT[contract.status]}
        {contract.deadline && <> · Closes {formatTime(contract.deadline)}</>}
        {sides && <> · {sides}</>}
      </p>
      <dl className="facts">
        {contract.deadline && (
          <>
            <dt>Closes (UTC)</dt>
            <dd>{formatUtc(contract.deadline)}</dd>
          </>
        )}
        <dt>Contract ID</dt>
        <dd className="mono">{contract.nativeId}</dd>
      </dl>
      <div className="links">
        <a href={contract.url} target="_blank" rel="noreferrer noopener">
          Open on {VENUE_NAME[contract.venue]} ↗
        </a>
        {contract.rulesUrl && contract.rulesUrl !== contract.url && (
          <a href={contract.rulesUrl} target="_blank" rel="noreferrer noopener">
            Official rules ↗
          </a>
        )}
      </div>
    </section>
  );
}
