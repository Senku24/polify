import type { Forecast, Tx } from "@polify/db";
import { sha256 } from "../requests";

/** Forecasts are reusable only for the same contract, rule text, model and prompt. */
export function forecastCacheKey(marketId: string, ruleHash: string, modelId: string, promptVersion: string): string {
  return sha256(`${marketId}|${ruleHash}|${modelId}|${promptVersion}`);
}

/**
 * Reuse window: `maxMin` minutes, shortened near closing to 1/24 of the time
 * left (never below one minute), and zero once the deadline has passed.
 */
export function cacheWindowMs(now: Date, deadline: Date | null, maxMin: number): number {
  const max = maxMin * 60_000;
  if (!deadline) return max;
  const left = deadline.getTime() - now.getTime();
  if (left <= 0) return 0;
  return Math.min(max, Math.max(60_000, left / 24));
}

/** Most recent forecast under the key whose evidence cutoff is still inside the window. */
export function findCachedForecast(tx: Tx, key: string, now: Date, windowMs: number): Promise<Forecast | null> {
  if (windowMs <= 0) return Promise.resolve(null);
  return tx.forecast.findFirst({
    where: { cacheKey: key, evidenceCutoff: { gte: new Date(now.getTime() - windowMs) } },
    orderBy: { evidenceCutoff: "desc" },
  });
}
