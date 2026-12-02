import { Router } from "express";
import { createAdapters } from "@polify/adapters";
import { loadEnv } from "@polify/config";
import { createAnalysis, getStatus, policyFromEnv, refreshAnalysis, repriceAnalysis, retryAnalysis, selectCandidate } from "@polify/core";
import { CreateAnalysisBody, RepriceBody, SelectionBody } from "@polify/schemas";
import { HttpError } from "../middleware/errors";
import { requireUser } from "../middleware/session";

const env = loadEnv();
const adapters = createAdapters({
  polymarketGammaUrl: env.POLYMARKET_GAMMA_URL,
  polymarketClobUrl: env.POLYMARKET_CLOB_URL,
  kalshiApiUrl: env.KALSHI_API_URL,
});
const policy = policyFromEnv(env);

export const analysesRouter = Router();
analysesRouter.use(requireUser);

const statusUrl = (id: string) => `/api/analyses/${id}`;

analysesRouter.post("/", async (req, res) => {
  const key = req.header("idempotency-key");
  if (!key) throw new HttpError(400, "missing_idempotency_key", "Idempotency-Key header is required");
  const body = CreateAnalysisBody.parse(req.body);
  const { request, replayed } = await createAnalysis(req.userId!, body, key, { researchPerHour: env.RESEARCH_RATE_LIMIT_PER_HOUR });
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

/** Fresh book, fees, status and rule hash at a (possibly new) size; reuses the existing research. */
analysesRouter.post("/:id/reprice", async (req, res) => {
  const key = req.header("idempotency-key");
  if (!key) throw new HttpError(400, "missing_idempotency_key", "Idempotency-Key header is required");
  const { quantity } = RepriceBody.parse(req.body);
  const result = await repriceAnalysis(req.userId!, req.params.id, quantity, key, {
    adapters,
    policy,
    forecastMaxAgeH: env.FORECAST_REPRICE_MAX_H,
  });
  if (result.replayed) res.setHeader("idempotent-replayed", "true");
  res.status(201).json({ id: req.params.id, revision: result.revision, statusUrl: statusUrl(req.params.id) });
});

/** New research with a new evidence cutoff; earlier revisions are kept. */
analysesRouter.post("/:id/refresh", async (req, res) => {
  await refreshAnalysis(req.userId!, req.params.id, { researchPerHour: env.RESEARCH_RATE_LIMIT_PER_HOUR });
  res.status(202).json({ id: req.params.id, statusUrl: statusUrl(req.params.id) });
});
