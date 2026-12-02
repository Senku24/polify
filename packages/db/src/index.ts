import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";

const globalForPrisma = globalThis as unknown as { __polifyPrisma?: PrismaClient };

/** Process-wide Prisma client (reused across hot reloads in dev). */
export const prisma: PrismaClient =
  globalForPrisma.__polifyPrisma ?? new PrismaClient({ log: ["warn", "error"] });

if (process.env.NODE_ENV !== "production") globalForPrisma.__polifyPrisma = prisma;

export type Tx = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;
