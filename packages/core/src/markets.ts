import type { VenueMarket, VenueRules } from "@polify/adapters";
import type { Market, Prisma, RuleVersion, Tx } from "@polify/db";
import { sha256 } from "./requests";

function marketData(m: VenueMarket) {
  return {
    eventId: m.eventId,
    question: m.question,
    outcomeLabel: m.outcomeLabel,
    yesOutcomeId: m.yesOutcomeId,
    noOutcomeId: m.noOutcomeId,
    yesLabel: m.yesLabel,
    noLabel: m.noLabel,
    tickSize: m.tickSize,
    deadline: m.deadline,
    timezone: m.timezone,
    status: m.status,
    standardBinary: m.standardBinary,
    unsupportedReason: m.unsupportedReason,
    url: m.url,
    rulesUrl: m.rulesUrl,
    meta: m.meta as Prisma.InputJsonValue,
  };
}

/** Insert or refresh the local copy of a venue contract, keyed by (venue, nativeId). */
export function upsertMarket(tx: Tx, m: VenueMarket): Promise<Market> {
  const data = marketData(m);
  return tx.market.upsert({
    where: { venue_nativeId: { venue: m.venue, nativeId: m.nativeId } },
    create: { venue: m.venue, nativeId: m.nativeId, ...data },
    update: data,
  });
}

/** Rebuild the adapter view of a stored market so adapters can be called with it. */
export function toVenueMarket(row: Market): VenueMarket {
  return {
    venue: row.venue,
    nativeId: row.nativeId,
    eventId: row.eventId,
    question: row.question,
    outcomeLabel: row.outcomeLabel,
    yesLabel: row.yesLabel,
    noLabel: row.noLabel,
    yesOutcomeId: row.yesOutcomeId,
    noOutcomeId: row.noOutcomeId,
    deadline: row.deadline,
    timezone: row.timezone,
    status: row.status,
    url: row.url,
    rulesUrl: row.rulesUrl,
    tickSize: row.tickSize,
    standardBinary: row.standardBinary,
    unsupportedReason: row.unsupportedReason,
    meta: (row.meta ?? {}) as Record<string, string>,
  };
}

/**
 * Hash of every rule input that can change settlement. Any change produces a
 * new immutable RuleVersion and invalidates forecasts made under the old one.
 */
export function ruleHash(r: Pick<VenueRules, "text" | "settlementAuthority" | "deadline" | "timezone">): string {
  return sha256(
    JSON.stringify({
      text: r.text.replace(/\r\n/g, "\n").trim(),
      authority: r.settlementAuthority ?? null,
      deadline: r.deadline?.toISOString() ?? null,
      timezone: r.timezone,
    }),
  );
}

/** Freeze rules: reuse the version if the hash is unchanged, otherwise write a new immutable row. */
export async function freezeRules(tx: Tx, marketId: string, rules: VenueRules): Promise<RuleVersion> {
  const hash = ruleHash(rules);
  const existing = await tx.ruleVersion.findUnique({ where: { marketId_ruleHash: { marketId, ruleHash: hash } } });
  if (existing) return existing;
  // Upsert with an empty update: a concurrent writer of the same version wins harmlessly.
  return tx.ruleVersion.upsert({
    where: { marketId_ruleHash: { marketId, ruleHash: hash } },
    update: {},
    create: {
      marketId,
      ruleText: rules.text,
      ruleHash: hash,
      settlementAuthority: rules.settlementAuthority,
      deadline: rules.deadline,
      timezone: rules.timezone,
      status: rules.status,
      retrievedAt: rules.retrievedAt,
    },
  });
}
