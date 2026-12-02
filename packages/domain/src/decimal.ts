import DecimalLib from "decimal.js";

/** Isolated Decimal constructor: 40 significant digits, banker-free half-up rounding. */
export const D = DecimalLib.clone({ precision: 40, rounding: DecimalLib.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export const ZERO = new D(0);
export const ONE = new D(1);

/** Canonical decimal string (no exponent, no trailing zeros), at most 8 dp. */
export function fmt(d: Dec | null | undefined): string | null {
  if (d === null || d === undefined) return null;
  const s = d.toDecimalPlaces(8, D.ROUND_HALF_UP).toFixed();
  if (!s.includes(".")) return s === "-0" ? "0" : s;
  const trimmed = s.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

/** Round up to a multiple of `step` (e.g. 0.01 for whole cents). */
export function ceilTo(d: Dec, step: Dec): Dec {
  return d.div(step).ceil().mul(step);
}
