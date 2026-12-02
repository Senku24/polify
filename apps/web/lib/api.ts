import type { AnalysisStatus } from "@polify/schemas";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } }).error;
    throw new ApiError(res.status, err?.code ?? "error", err?.message ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export async function createAnalysis(input: { url: string; quantity: number }, idempotencyKey: string) {
  const res = await fetch("/api/analyses", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify(input),
  });
  return parse<{ id: string; state: string; statusUrl: string }>(res);
}

export async function getAnalysis(id: string, signal?: AbortSignal) {
  return parse<AnalysisStatus>(await fetch(`/api/analyses/${encodeURIComponent(id)}`, { cache: "no-store", signal }));
}

export async function selectCandidate(id: string, candidateId: string) {
  const res = await fetch(`/api/analyses/${encodeURIComponent(id)}/selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ candidateId }),
  });
  return parse<{ id: string }>(res);
}

export async function retryAnalysis(id: string) {
  return parse<{ id: string }>(await fetch(`/api/analyses/${encodeURIComponent(id)}/retry`, { method: "POST" }));
}

export async function repriceAnalysis(id: string, quantity: number, idempotencyKey: string) {
  const res = await fetch(`/api/analyses/${encodeURIComponent(id)}/reprice`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ quantity }),
  });
  return parse<{ id: string; revision: number }>(res);
}

export async function refreshAnalysis(id: string) {
  return parse<{ id: string }>(await fetch(`/api/analyses/${encodeURIComponent(id)}/refresh`, { method: "POST" }));
}
