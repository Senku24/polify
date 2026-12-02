import { prisma } from "@polify/db";

/** Delete everything the core tests create, children before parents. Test databases only. */
export async function resetDb(): Promise<void> {
  const [row] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (!row?.db.endsWith("_test")) throw new Error(`resetDb refused: "${row?.db}" is not a *_test database`);
  await prisma.job.deleteMany({});
  await prisma.reportRevision.deleteMany({});
  await prisma.analysisRequest.deleteMany({});
  await prisma.forecast.deleteMany({});
  await prisma.quoteSnapshot.deleteMany({});
  await prisma.ruleVersion.deleteMany({});
  await prisma.market.deleteMany({});
  await prisma.researchQuotaEvent.deleteMany({});
  await prisma.providerCall.deleteMany({});
}

export async function ensureUsers(ids: string[]): Promise<void> {
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  for (const id of ids) await prisma.user.create({ data: { id, name: id, email: `${id}@example.test` } });
}
