import type { FeeSchedule } from "@polify/schemas";
import { ceilTo, D, ONE, ZERO, type Dec } from "./decimal";
import type { FillLevel } from "./fill";

const MICRO = new D("0.000001");

/**
 * Total fees for buying the given fill levels. Returns null when the schedule
 * is unknown — callers must never treat that as zero.
 *
 * Each price level is treated as a separate fill. That is never cheaper than
 * the venue's own per-order accounting, so displayed costs are conservative.
 */
export function feesForFill(schedule: FeeSchedule, levels: readonly FillLevel[]): Dec | null {
  if (schedule.kind === "unknown") return null;
  if (levels.length === 0) return ZERO;
  switch (schedule.kind) {
    case "none":
      return ZERO;
    case "flat_total":
      return new D(schedule.total);
    case "kalshi_quadratic": {
      const rate = new D(schedule.rate);
      const tradeFees = levels.reduce(
        (sum, l) => sum.add(ceilTo(rate.mul(l.size).mul(l.price).mul(ONE.sub(l.price)), MICRO)),
        ZERO,
      );
      const gross = levels.reduce((sum, l) => sum.add(l.size.mul(l.price)), ZERO);
      // The balance change is aligned up to the member's precision; the excess is a rounding fee.
      return ceilTo(gross.add(tradeFees), new D(schedule.balancePrecision)).sub(gross);
    }
    case "polymarket_rate": {
      const rate = new D(schedule.rate);
      return levels.reduce((sum, l) => {
        const variance = l.price.mul(ONE.sub(l.price)).pow(schedule.exponent);
        return sum.add(l.size.mul(rate).mul(variance).toDecimalPlaces(5, D.ROUND_HALF_UP));
      }, ZERO);
    }
  }
}

/** Human-readable fee assumption shown next to every quoted entry threshold. */
export function describeFees(schedule: FeeSchedule): string {
  switch (schedule.kind) {
    case "unknown":
      return `Fee schedule unknown — entry not evaluated${schedule.detail ? ` (${schedule.detail})` : ""}`;
    case "none":
      return `No trading fee (${schedule.source})`;
    case "flat_total":
      return `Flat $${schedule.total} per order (${schedule.source})`;
    case "kalshi_quadratic":
      return `Taker fee ${schedule.rate} × C × P × (1−P), order cost rounded up to $${schedule.balancePrecision} (${schedule.source})`;
    case "polymarket_rate":
      return `Taker fee ${schedule.rate} × C × (P × (1−P))${schedule.exponent === 1 ? "" : `^${schedule.exponent}`} (${schedule.source})`;
  }
}
