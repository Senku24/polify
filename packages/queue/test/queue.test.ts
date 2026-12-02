import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { prisma } from "@polify/db";
import { backoffMs, claim, complete, enqueue, fail, PermanentJobError, reapExhausted } from "../src/index";

const KIND = "analysis.resolve" as const;

beforeEach(async () => {
  await prisma.job.deleteMany({});
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("queue", () => {
  test("job inserted in a rolled-back transaction never exists", async () => {
    await prisma
      .$transaction(async (tx) => {
        await enqueue(tx, { kind: KIND, payload: { requestId: "r1" } });
        throw new Error("rollback");
      })
      .catch(() => {});
    expect(await prisma.job.count()).toBe(0);
  });

  test("concurrent claims never return the same job", async () => {
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < 10; i++) await enqueue(tx, { kind: KIND, payload: { i } });
    });
    const claims = await Promise.all(Array.from({ length: 15 }, (_, i) => claim(`w${i}`, [KIND], 30_000)));
    const ids = claims.filter((j) => j !== null).map((j) => j!.id);
    expect(ids.length).toBe(10);
    expect(new Set(ids).size).toBe(10);
  });

  test("future runAt is not claimed", async () => {
    await enqueue(prisma, { kind: KIND, payload: {}, runAt: new Date(Date.now() + 60_000) });
    expect(await claim("w", [KIND], 30_000)).toBeNull();
  });

  test("expired lease is reclaimed by another worker (crash recovery)", async () => {
    await enqueue(prisma, { kind: KIND, payload: {} });
    const first = await claim("dead-worker", [KIND], 1);
    expect(first).not.toBeNull();
    await Bun.sleep(20);
    const second = await claim("live-worker", [KIND], 30_000);
    expect(second?.id).toBe(first!.id);
    expect(second?.attempts).toBe(2);
    // the crashed worker can no longer complete it
    expect(await complete(first!.id, "dead-worker")).toBe(false);
    expect(await complete(first!.id, "live-worker")).toBe(true);
  });

  test("transient failure reschedules with backoff; exhaustion goes dead", async () => {
    await enqueue(prisma, { kind: KIND, payload: {}, maxAttempts: 2 });
    const j1 = (await claim("w", [KIND], 30_000))!;
    expect(await fail(j1, "w", new Error("timeout"))).toBe("pending");
    const after = await prisma.job.findUniqueOrThrow({ where: { id: j1.id } });
    expect(await claim("w", [KIND], 30_000)).toBeNull(); // backoff not elapsed
    // DB clock, not the host's: host/DB skew would leave runAt in the future.
    await prisma.$executeRaw`UPDATE "Job" SET "runAt" = date_trunc('milliseconds', now()) WHERE id = ${j1.id}`;
    const j2 = (await claim("w", [KIND], 30_000))!;
    expect(await fail(j2, "w", new Error("timeout"))).toBe("dead");
  });

  test("permanent failure goes dead immediately", async () => {
    await enqueue(prisma, { kind: KIND, payload: {} });
    const j = (await claim("w", [KIND], 30_000))!;
    expect(await fail(j, "w", new PermanentJobError("bad input"))).toBe("dead");
  });

  test("dedupe key blocks a second live job and is released on completion", async () => {
    await enqueue(prisma, { kind: KIND, payload: {}, dedupeKey: "req-1" });
    await expect(enqueue(prisma, { kind: KIND, payload: {}, dedupeKey: "req-1" })).rejects.toThrow();
    const j = (await claim("w", [KIND], 30_000))!;
    await complete(j.id, "w");
    await enqueue(prisma, { kind: KIND, payload: {}, dedupeKey: "req-1" });
    expect(await prisma.job.count()).toBe(2);
  });

  test("reapExhausted kills jobs whose final lease expired", async () => {
    await enqueue(prisma, { kind: KIND, payload: {}, maxAttempts: 1 });
    await claim("w", [KIND], 1);
    await Bun.sleep(20);
    expect((await reapExhausted()).length).toBe(1);
  });

  test("backoff is bounded and grows", () => {
    const mid = () => 0.5;
    expect(backoffMs(1, 1000, 60_000, mid)).toBe(750);
    expect(backoffMs(3, 1000, 60_000, mid)).toBe(3000);
    expect(backoffMs(30, 1000, 60_000, mid)).toBe(45_000);
  });
});
