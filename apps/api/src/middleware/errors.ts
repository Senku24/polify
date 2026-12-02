import type { NextFunction, Request, Response } from "express";
import { IntakeError } from "@polify/core";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Uniform error body. Never echoes request bodies or uploads into logs. */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError || err instanceof IntakeError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  const bodyErr = err as { type?: string; status?: number };
  if (bodyErr?.type === "entity.parse.failed" || bodyErr?.type === "entity.too.large") {
    res.status(bodyErr.status ?? 400).json({ error: { code: "invalid_body", message: "Request body could not be read" } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: { code: "invalid_request", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") },
    });
    return;
  }
  console.error(JSON.stringify({ level: "error", requestId: req.requestId, path: req.path, message: (err as Error)?.message }));
  res.status(500).json({ error: { code: "internal", message: "Unexpected error" } });
}
