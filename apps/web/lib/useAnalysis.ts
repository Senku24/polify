"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisStatus } from "@polify/schemas";
import { ApiError, getAnalysis } from "./api";

const RUNNING = new Set(["queued", "resolving", "researching", "pricing"]);

/** Poll every 2 s while work is running, backing off to 10 s after the first 30 s. Stops when nothing is running. */
export function nextDelay(elapsedMs: number): number {
  if (elapsedMs < 30_000) return 2_000;
  if (elapsedMs < 120_000) return 5_000;
  return 10_000;
}

export function useAnalysis(id: string) {
  const [status, setStatus] = useState<AnalysisStatus | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const started = useRef(Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tick = useRef(0);

  const load = useCallback(async () => {
    const my = ++tick.current;
    if (timer.current) clearTimeout(timer.current);
    try {
      const s = await getAnalysis(id);
      if (my !== tick.current) return;
      setStatus(s);
      setError(null);
      if (RUNNING.has(s.state)) {
        timer.current = setTimeout(load, nextDelay(Date.now() - started.current));
      }
    } catch (err) {
      if (my !== tick.current) return;
      const apiErr = err instanceof ApiError ? err : new ApiError(0, "network", "Connection lost. Retrying…");
      setError(apiErr);
      if (apiErr.status !== 404 && apiErr.status !== 401) timer.current = setTimeout(load, 5_000);
    }
  }, [id]);

  /** Re-poll from the fast cadence, e.g. after the user selects or retries. */
  const refresh = useCallback(() => {
    started.current = Date.now();
    void load();
  }, [load]);

  useEffect(() => {
    void load();
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
      tick.current++;
    };
  }, [load]);

  return { status, error, refresh };
}
