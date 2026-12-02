import { prisma, Prisma, type Job, type Tx } from "@polify/db";

export type JobKind =
  | "analysis.resolve"
  | "analysis.research"
  | "analysis.price"
  | "analysis.reprice"
  | "catalog.sync"
  | "uploads.expire"
  | "settlement.poll";

export interface EnqueueInput {
  kind: JobKind;
  payload: Prisma.InputJsonValue;
  runAt?: Date;
  /** At most one live (pending/running) job per key. Cleared when the job finishes. */
  dedupeKey?: string;
  maxAttempts?: number;
}

/**
 * Insert a job inside the caller's transaction so the job exists iff the
 * surrounding business write commits (same-transaction outbox).
 */
export async function enqueue(tx: Tx, input: EnqueueInput): Promise<Job> {
  // Raw insert so runAt/createdAt come from the database clock: Prisma fills
  // @default(now()) client-side, and host/DB clock skew would delay claims.
  // Truncate (not round) to the column's millisecond precision: casting now()
  // to timestamp(3) rounds, which can place runAt up to 0.5 ms in the future.
  const id = crypto.randomUUID();
  const payload = JSON.stringify(input.payload);
  const rows = await tx.$queryRaw<Job[]>`
    INSERT INTO "Job" (id, kind, payload, "dedupeKey", "maxAttempts", "runAt", "createdAt", "updatedAt")
    VALUES (${id}, ${input.kind}, ${payload}::jsonb, ${input.dedupeKey ?? null}, ${input.maxAttempts ?? 5},
            COALESCE(${input.runAt ?? null}::timestamp, date_trunc('milliseconds', now())), now(), now())
    RETURNING *`;
  return rows[0]!;
}

/**
 * Atomically claim the next runnable job: a pending job whose runAt has passed,
 * or a running job whose lease expired (its worker died). Uses SKIP LOCKED so
 * concurrent workers never claim the same row.
 */
export async function claim(workerId: string, kinds: readonly JobKind[], leaseMs: number): Promise<Job | null> {
  const rows = await prisma.$queryRaw<Job[]>`
    UPDATE "Job" SET
      status = 'running',
      "leasedBy" = ${workerId},
      "leaseUntil" = now() + (${leaseMs}::int * interval '1 millisecond'),
      attempts = attempts + 1,
      "updatedAt" = now()
    WHERE id = (
      SELECT id FROM "Job"
      WHERE kind = ANY(${kinds as string[]}::text[])
        AND attempts < "maxAttempts"
        AND (
          (status = 'pending' AND "runAt" <= now())
          OR (status = 'running' AND "leaseUntil" < now())
        )
      ORDER BY "runAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING *`;
  return rows[0] ?? null;
}

/** Extend the lease while a long step runs. Returns false if the lease was lost. */
export async function heartbeat(jobId: string, workerId: string, leaseMs: number): Promise<boolean> {
  const count = await prisma.$executeRaw`
    UPDATE "Job" SET "leaseUntil" = now() + (${leaseMs}::int * interval '1 millisecond'), "updatedAt" = now()
    WHERE id = ${jobId} AND "leasedBy" = ${workerId} AND status = 'running'`;
  return count === 1;
}

export async function complete(jobId: string, workerId: string): Promise<boolean> {
  const { count } = await prisma.job.updateMany({
    where: { id: jobId, leasedBy: workerId, status: "running" },
    data: { status: "done", leaseUntil: null, dedupeKey: null },
  });
  return count === 1;
}

/** Bounded exponential backoff with full jitter. */
export function backoffMs(attempt: number, baseMs = 2_000, maxMs = 5 * 60_000, rand = Math.random): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + (rand() * ceiling) / 2);
}

export class PermanentJobError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

/**
 * Record a failure. Transient failures are rescheduled with backoff until
 * maxAttempts; permanent failures (or exhausted retries) go to `dead`.
 * Returns the resulting status.
 */
export async function fail(
  job: Pick<Job, "id" | "attempts" | "maxAttempts">,
  workerId: string,
  error: unknown,
  opts: { permanent?: boolean } = {},
): Promise<"pending" | "dead" | "lost"> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  const dead = opts.permanent || error instanceof PermanentJobError || job.attempts >= job.maxAttempts;
  const count = dead
    ? await prisma.$executeRaw`
        UPDATE "Job" SET status = 'dead', "leaseUntil" = NULL, "dedupeKey" = NULL, "lastError" = ${message}, "updatedAt" = now()
        WHERE id = ${job.id} AND "leasedBy" = ${workerId} AND status = 'running'`
    : await prisma.$executeRaw`
        UPDATE "Job" SET status = 'pending', "leaseUntil" = NULL, "leasedBy" = NULL, "lastError" = ${message},
          "runAt" = now() + (${backoffMs(job.attempts)}::int * interval '1 millisecond'), "updatedAt" = now()
        WHERE id = ${job.id} AND "leasedBy" = ${workerId} AND status = 'running'`;
  if (count === 0) return "lost";
  return dead ? "dead" : "pending";
}

/** Mark running jobs whose lease expired after their final attempt as dead. Returns their ids. */
export async function reapExhausted(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "Job" SET status = 'dead', "dedupeKey" = NULL, "leaseUntil" = NULL,
      "lastError" = COALESCE("lastError", 'lease expired on final attempt'), "updatedAt" = now()
    WHERE status = 'running' AND "leaseUntil" < now() AND attempts >= "maxAttempts"
    RETURNING id`;
  return rows.map((r) => r.id);
}

/** Cancel live jobs matching a payload field, e.g. all jobs for an abandoned request. */
export async function cancelWhere(kind: JobKind, payloadPath: string, value: string): Promise<number> {
  const { count } = await prisma.job.updateMany({
    where: {
      kind,
      status: { in: ["pending", "running"] },
      payload: { path: [payloadPath], equals: value },
    },
    data: { status: "cancelled", dedupeKey: null, leaseUntil: null },
  });
  return count;
}

export type JobHandler = (job: Job, ctx: { workerId: string; heartbeat: () => Promise<boolean> }) => Promise<void>;

export interface WorkerOptions {
  workerId: string;
  handlers: Partial<Record<JobKind, JobHandler>>;
  leaseMs?: number;
  idleMs?: number;
  signal?: AbortSignal;
  onError?: (job: Job, error: unknown, outcome: string) => void;
}

/** Poll-claim-run loop. One job at a time per loop; run several loops for concurrency. */
export async function runWorker(opts: WorkerOptions): Promise<void> {
  const leaseMs = opts.leaseMs ?? 60_000;
  const idleMs = opts.idleMs ?? 500;
  const kinds = Object.keys(opts.handlers) as JobKind[];
  while (!opts.signal?.aborted) {
    const job = await claim(opts.workerId, kinds, leaseMs);
    if (!job) {
      await Bun.sleep(idleMs);
      continue;
    }
    const handler = opts.handlers[job.kind as JobKind];
    const timer = setInterval(() => void heartbeat(job.id, opts.workerId, leaseMs), leaseMs / 3);
    try {
      if (!handler) throw new PermanentJobError(`no handler for ${job.kind}`);
      await handler(job, { workerId: opts.workerId, heartbeat: () => heartbeat(job.id, opts.workerId, leaseMs) });
      await complete(job.id, opts.workerId);
    } catch (error) {
      const outcome = await fail(job, opts.workerId, error);
      opts.onError?.(job, error, outcome);
    } finally {
      clearInterval(timer);
    }
  }
}
