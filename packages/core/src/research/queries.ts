import { authorityDomains, keywords } from "./evidence";

export interface QueryInput {
  question: string;
  outcomeLabel: string | null;
  deadline: Date | null;
  settlementAuthority: string | null;
  rulesText: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Search queries built from the exact contract: the question itself, the named
 * settlement authority's own site, the latest reporting before the deadline,
 * and a query aimed at contrary evidence.
 */
export function buildQueries(input: QueryInput, now: Date): string[] {
  const subject =
    input.outcomeLabel && !input.question.toLowerCase().includes(input.outcomeLabel.toLowerCase())
      ? `${input.question} ${input.outcomeLabel}`
      : input.question;
  const terms = keywords(subject, 8).join(" ");
  const when = input.deadline ?? now;
  const period = `${MONTHS[when.getUTCMonth()]} ${when.getUTCFullYear()}`;
  const queries = [subject.replace(/\?$/, "")];

  const domains = authorityDomains(input.settlementAuthority, input.rulesText);
  if (domains[0]) queries.push(`site:${domains[0]} ${terms}`);
  else if (input.settlementAuthority) queries.push(`${input.settlementAuthority} ${terms} official`.slice(0, 300));

  queries.push(`${terms} latest ${period}`);
  queries.push(`${terms} unlikely OR doubts OR risks OR against`);
  return [...new Set(queries.map((q) => q.replace(/\s+/g, " ").trim()))];
}
