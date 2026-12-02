import type { NextFunction, Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      requestId?: string;
    }
  }
}

/** Reject unauthenticated calls; downstream handlers scope every lookup by req.userId. */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) {
    res.status(401).json({ error: { code: "unauthenticated", message: "Sign in to continue" } });
    return;
  }
  req.userId = session.user.id;
  next();
}
