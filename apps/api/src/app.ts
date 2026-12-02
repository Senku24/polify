import express, { type Express } from "express";
import { toNodeHandler } from "better-auth/node";
import { prisma } from "@polify/db";
import { auth } from "./auth";
import { errorHandler } from "./middleware/errors";
import { requireUser } from "./middleware/session";
import { analysesRouter } from "./routes/analyses";

export function createApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    req.requestId = (req.header("x-request-id") ?? crypto.randomUUID()).slice(0, 64);
    res.setHeader("x-request-id", req.requestId);
    next();
  });

  // Better Auth must see the raw body, so mount it before express.json().
  app.all("/api/auth/{*any}", toNodeHandler(auth));

  app.use(express.json({ limit: "32kb" }));

  app.get("/healthz", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true });
  });

  app.get("/api/me", requireUser, (req, res) => {
    res.json({ userId: req.userId });
  });

  app.use("/api/analyses", analysesRouter);
  // Phase 3: upload router mounts here.

  app.use(errorHandler);
  return app;
}
