import { Router } from "express";
import { createAnalysis, getStatus, retryAnalysis, selectCandidate } from "@polify/core";
import { CreateAnalysisBody, SelectionBody } from "@polify/schemas";
import { HttpError } from "../middleware/errors";
import { requireUser } from "../middleware/session";

export const analysesRouter = Router();
analysesRouter.use(requireUser);

const statusUrl = (id: string) => `/api/analyses/${id}`;

analysesRouter.post("/", async (req, res) => {
  const key = req.header("idempotency-key");
  if (!key) throw new HttpError(400, "missing_idempotency_key", "Idempotency-Key header is required");
  const body = CreateAnalysisBody.parse(req.body);
  const { request, replayed } = await createAnalysis(req.userId!, body, key);
  if (replayed) res.setHeader("idempotent-replayed", "true");
  res.status(202).location(statusUrl(request.id)).json({ id: request.id, state: request.state, statusUrl: statusUrl(request.id) });
});

analysesRouter.get("/:id", async (req, res) => {
  const status = await getStatus(req.userId!, req.params.id);
  if (!status) throw new HttpError(404, "not_found", "Analysis not found");
  res.setHeader("cache-control", "no-store");
  res.json(status);
});

analysesRouter.post("/:id/selection", async (req, res) => {
  const { candidateId } = SelectionBody.parse(req.body);
  await selectCandidate(req.userId!, req.params.id, candidateId);
  res.status(202).json({ id: req.params.id, statusUrl: statusUrl(req.params.id) });
});

analysesRouter.post("/:id/retry", async (req, res) => {
  await retryAnalysis(req.userId!, req.params.id);
  res.status(202).json({ id: req.params.id, statusUrl: statusUrl(req.params.id) });
});
