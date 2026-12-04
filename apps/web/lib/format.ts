// dateStyle/timeStyle can't be combined with timeZoneName, so spell the fields out.
const FIELDS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

/** Every displayed time carries a time zone: the viewer's local zone, labelled. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "No date listed";
  return new Intl.DateTimeFormat(undefined, FIELDS).format(new Date(iso));
}

export function formatUtc(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { ...FIELDS, timeZone: "UTC" }).format(new Date(iso));
}

/** Show a decimal string exactly (no float rounding), padded to at least `minDp` places. */
export function exact(value: string, minDp = 2): string {
  const neg = value.startsWith("-");
  const [int = "0", frac = ""] = (neg ? value.slice(1) : value).split(".");
  const digits = frac.padEnd(minDp, "0");
  const body = digits ? `${int}.${digits}` : int;
  return neg ? `−${body}` : body;
}

/**
 * Round a decimal string half away from zero to `dp` places using integer
 * arithmetic (no float error), then trim trailing zeros down to `minDp`.
 */
export function roundDecimal(value: string, dp: number, minDp = 0): string {
  const neg = value.startsWith("-");
  const [int = "0", frac = ""] = (neg ? value.slice(1) : value).split(".");
  let n = BigInt(int + frac.padEnd(dp, "0").slice(0, dp));
  if (Number(frac[dp] ?? "0") >= 5) n += 1n;
  const digits = n.toString().padStart(dp + 1, "0");
  let out = dp > 0 ? `${digits.slice(0, -dp)}.${digits.slice(-dp)}` : digits;
  if (dp > minDp) out = out.replace(new RegExp(`0{1,${dp - minDp}}$`), "").replace(/\.$/, "");
  return neg && n !== 0n ? `-${out}` : out;
}

/**
 * USD amount from a decimal string for display: at least `minDp` and at most
 * `maxDp` places, e.g. usd("0.9891088", 3, 4) → "$0.9891", usd("-0.02") → "−$0.02".
 * The stored value stays exact; callers show it in a tooltip where it matters.
 */
export function usd(value: string | null | undefined, minDp = 2, maxDp = minDp + 2): string {
  if (value === null || value === undefined) return "n/a";
  const s = exact(roundDecimal(value, maxDp, minDp), minDp);
  return s.startsWith("−") ? `−$${s.slice(1)}` : `$${s}`;
}

/** Probability string → percentage, e.g. "0.1234" → "12.34%". */
export function pct(value: string | null | undefined): string {
  if (value === null || value === undefined) return "n/a";
  const n = Number(value) * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}%`;
}
