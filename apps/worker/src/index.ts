import { createAdapters } from "@polify/adapters";
import { loadEnv } from "@polify/config";
import {
  blockData,
  policyFromEnv,
  researchSettingsFromEnv,
  runPrice,
  runResearch,
  runResolve,
  transition,
  type PriceJobPayload,
  type ResearchJobPayload,
} from "@polify/core";
import { createProviders } from "@polify/providers";
import { prisma } from "@polify/db";
import { reapExhausted, runWorker, type JobHandler, type JobKind } from "@polify/queue";
import { hostname } from "node:os";

const env = loadEnv();

const adapters = createAdapters({
  polymarketGammaUrl: env.POLYMARKET_GAMMA_URL,
  polymarketClobUrl: env.POLYMARKET_CLOB_URL,
  kalshiApiUrl: env.KALSHI_API_URL,
});

const providers = createProviders(env);
const policy = policyFromEnv(env);
const research = researchSettingsFromEnv(env);
if (providers.missing.length) {
  console.warn(JSON.stringify({ level: "warn", msg: "research providers not configured; research requests will be blocked", missing: providers.missing }));
}

const requestIdOf = (payload: unknown): string => {
  const id = (payload as { requestId?: unknown })?.requestId;
  if (typeof id !== "string") throw new Error("job payload missing requestId");
  return id;
};

/** Handlers are registered per phase: resolve (P1), research/price (P2), uploads/catalog (P3), settlement (P4). */
const handlers: Partial<Record<JobKind, JobHandler>> = {
  "analysis.resolve": (job) =>
    runResolve(requestIdOf(job.payload), { adapters, attempt: job.attempts, maxAttempts: job.maxAttempts }),
  "analysis.research": (job) =>
    runResearch(job.payload as unknown as ResearchJobPayload, {
      providers,
      settings: research,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
      jobId: job.id,
    }),
  "analysis.price": (job) =>
    runPrice(job.payload as unknown as PriceJobPayload, { adapters, policy, attempt: job.attempts, maxAttempts: job.maxAttempts }),
};

/**
 * Jobs whose final lease expired (worker crashed on the last attempt) are dead;
 * move their requests to a retryable blocked state so nothing hangs forever.
 */
async function reap(): Promise<void> {
  const ids = await reapExhausted();
  if (ids.length === 0) return;
  const jobs = await prisma.job.findMany({ where: { id: { in: ids }, kind: { startsWith: "analysis." } } });
  for (const job of jobs) {
    const request = await prisma.analysisRequest.findUnique({ where: { id: requestIdOf(job.payload) } });
    if (!request || ["ready", "blocked", "failed", "needs_selection"].includes(request.state)) continue;
    await transition(prisma, request.id, request.version, blockData("internal", "Processing stopped unexpectedly. Try again."));
  }
}

const controller = new AbortController();
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 4);
const base = `${hostname()}:${process.pid}`;

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(JSON.stringify({ level: "info", msg: "worker draining", sig }));
    controller.abort();
  });
}

const reaper = setInterval(() => void reap().catch((e) => console.error(JSON.stringify({ level: "error", msg: "reap failed", message: String(e) }))), 30_000);

console.log(JSON.stringify({ level: "info", msg: "worker started", concurrency, kinds: Object.keys(handlers) }));
await Promise.all(
  Array.from({ length: concurrency }, (_, i) =>
    runWorker({
      workerId: `${base}#${i}`,
      handlers,
      signal: controller.signal,
      onError: (job, error, outcome) =>
        console.error(JSON.stringify({ level: "error", jobId: job.id, kind: job.kind, attempt: job.attempts, outcome, message: (error as Error)?.message })),
    }),
  ),
);
clearInterval(reaper);
await prisma.$disconnect();
