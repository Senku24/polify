import type { ContractSummary } from "@polify/schemas";
import { formatTime, formatUtc } from "@/lib/format";
import { VENUE_NAME } from "@/lib/venue";

const STATUS_TEXT: Record<ContractSummary["status"], string> = {
  open: "Open",
  closed: "Closed",
  resolved: "Resolved",
  unknown: "Status unknown",
};

/** Full contract identity with a persistent link to the original venue contract. */
export function ContractCard({ contract, heading = "h2" }: { contract: ContractSummary; heading?: "h2" | "h3" }) {
  const H = heading;
  const sides =
    contract.yesLabel === "Yes" && contract.noLabel === "No"
      ? null
      : `YES = ${contract.yesLabel} · NO = ${contract.noLabel}`;
  return (
    <section className="card stack" aria-label="Contract">
      <div className="row">
        <span className="badge">{VENUE_NAME[contract.venue]}</span>
        <span className={`status status-${contract.status}`}>{STATUS_TEXT[contract.status]}</span>
      </div>
      <H className="contract-q">{contract.question}</H>
      {contract.outcomeLabel && contract.outcomeLabel !== contract.question && (
        <p>
          <strong>Outcome:</strong> {contract.outcomeLabel}
        </p>
      )}
      {sides && (
        <p>
          <strong>Sides:</strong> {sides}
        </p>
      )}
      <dl className="facts">
        <dt>Closes</dt>
        <dd>
          {formatTime(contract.deadline)}
          {contract.deadline && <span className="muted small"> ({formatUtc(contract.deadline)})</span>}
        </dd>
        <dt>Contract ID</dt>
        <dd className="mono">{contract.nativeId}</dd>
      </dl>
      <div className="row">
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
