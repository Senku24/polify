# AI Market Analyzer — Build Plan

## Context
`AI_Market_Analyzer.md` specifies a V1 research page at `/analyzer`: a user supplies a Polymarket/Kalshi link or a screenshot, the system identifies the exact binary contract, freezes its rules, researches the event with dated evidence, forecasts a YES probability, prices both sides against the live book for the chosen size, and publishes an immutable, reproducible report (YES / NO / PASS, or a specific blocked state). The repo is empty except the spec, so this is a greenfield standalone build.

**Decisions taken:** Better Auth (standalone sign-in), provider-agnostic LLM layer (Claude default + OpenAI-compatible adapter), Firecrawl as the paid search provider, Vercel (web) + Render (API, worker, Postgres) + Cloudflare R2 (private storage). Stack fixed by spec: Bun workspaces, TypeScript, Next.js, Express, Zod, Prisma/Postgres, Postgres-backed queue.

## Repository layout
```
apps/
  web/        Next.js (App Router) — /analyzer, /analyzer/[id], sign-in      [spec: web/analyzer]
  api/        Express — auth, uploads, analyses routes                         [spec: api/analyses]
  worker/     long-running job runner: resolve, research, pricing, settlement,
              catalog sync, upload expiry                                      [spec: worker/*]
packages/
  schemas/    Zod boundary schemas shared by web/api/worker (tagged state union, errors, report)
  db/         Prisma schema, migrations, client, seed
  domain/     decision.ts (pure, decimal), fill.ts (book walk), fees/ (per venue), policy.ts
  adapters/   polymarket/, kalshi/ — normalized Market, Rules, Book, FeeSchedule
  providers/  llm/ (interface + anthropic + openai-compatible), search/ (firecrawl), storage/ (R2/S3)
  queue/      Postgres job table: enqueue-in-tx, lease claim (FOR UPDATE SKIP LOCKED), retry/backoff
  config/     env parsing (Zod), thresholds/policy defaults, model IDs, prompt versions
fixtures/     recorded venue responses, replay fixture, test screenshots
```
Decimal arithmetic: `decimal.js` in `domain`, Prisma `Decimal(18,8)` columns; never JS floats for money/probability.

## Data model (packages/db/prisma/schema.prisma)
- Better Auth tables (`user`, `session`, `account`, `verification`).
- `AnalysisRequest` — ownerId, inputKind (url|upload), inputRef, quantity, state, stage, version, attemptCount, selectedMarketId, idempotencyKey, payloadHash, errorCode, recoveryAction, timestamps. `@@unique([ownerId, idempotencyKey])`.
- `Upload` — ownerId, objectKey, mime, width, height, bytes, sha256, expiresAt, deletedAt.
- `Market` — venue, nativeId, eventId, question, outcome IDs (yes/no token or ticker), deadline, timezone, status, url. `@@unique([venue, nativeId])`.
- `RuleVersion` — marketId, ruleText, ruleHash, settlementAuthority, deadline, tz, retrievedAt (immutable; `@@unique([marketId, ruleHash])`).
- `CatalogEntry` — venue, nativeId, eventId, title, outcome label, deadline, threshold/unit, tsvector + pg_trgm indexes (screenshot matching).
- `AnalysisCandidate` — requestId, requestVersion, marketId, matchEvidence (json), conflictingQualifiers (json).
- `Forecast` — marketId, ruleVersionId, evidenceCutoff, modelId, promptVersion, pYes (nullable), low/high (nullable), abstainReason, rationale, contraryEvidence, missingInfo, evidenceQuality, cacheKey.
- `Evidence` — forecastId, sourceId, title, publisher, url, canonicalUrl, publishedAt?, retrievedAt, passage, clusterKey (dedupe). `ClaimEvidence` link table (claim text ↔ evidence IDs, flagged bool).
- `QuoteSnapshot` — marketId, venueTime, observedAt, status, depth (json per outcome: [{price, size}] normalized USD/contract), feeInputs (json), feeKnown bool.
- `ReportRevision` — requestId, revision, forecastId, quoteId, quantity, policyVersion, verdict (YES|NO|PASS|RESEARCH_ONLY), perSide (json: entry, fees, cost, pointEdge, conservativeEdge, maxQualifyingPrice), reasons[]. `@@unique([requestId, revision])`.
- `Resolution` — marketId, outcome, payout, settledAt, source, corrections (json history).
- `Job` — kind, payload, runAt, leaseUntil, leasedBy, attempts, maxAttempts, lastError, status. Index (status, runAt).
- `ProviderCall` — jobId, provider, latencyMs, costUsd, ok (ops metrics; no raw user input).

All state transitions: `UPDATE ... WHERE id=? AND version=?` → bump version; zero rows = lost race, abort. Request + first `Job` row inserted in one transaction (same-transaction queue insert satisfies the outbox requirement).

## Pipeline (worker)
State machine: `queued → resolving → (needs_selection ↺) → researching → pricing → ready`; any → `blocked` (typed, user-recoverable) or `failed` (after retries). Stage strings persisted for UI ("Reading resolution rules", "Searching sources", "Checking current prices"...).

1. **resolve** — URL: hostname allowlist (`polymarket.com`, `kalshi.com`), parse slug/ticker, adapter lookup. Event with >1 binary child → write candidates, `needs_selection` (never auto-pick). Unsupported payout/venue/closed → `blocked` with reason. Screenshot: vision model extracts {venue, question, side, date, threshold, unit, displayedQuote} via Zod-validated structured output → catalog search (FTS + trigram + structured filters on venue/date/threshold) → exactly one candidate with matching material qualifiers proceeds; ambiguity → candidates; zero → blocked "paste the venue URL".
2. **freeze rules** — fetch rules/status, persist `Market` + `RuleVersion`, link to request.
3. **research** — check forecast cache (market, ruleHash, cutoff window ≤15 min shortened near close, model+prompt version). Otherwise: build queries from exact event + deadline + authority (plus a contrary-evidence query); Firecrawl search + scrape; canonicalize URLs, dedupe by canonical URL and title/content similarity cluster; record publishedAt/retrievedAt; drop anything published after cutoff. Per-job spend cap.
4. **forecast** — prompt contains only frozen rules + labeled evidence blocks (`[E1]...`, marked untrusted). Structured output: pYes, [low, high] containing pYes, claims with evidence IDs, contrary evidence, missing info, evidence quality. Zod validate + citation-ID check; one repair attempt; unsupported claims removed/flagged; insufficient evidence → abstain (pYes null).
5. **pricing** — recheck rules hash + status (material change → invalidate, re-research); fetch fresh book + fee schedule; run `domain/decision`. Price service down → `RESEARCH_ONLY` revision with retry.
6. **publish** — single transaction: forecast, evidence links, quote snapshot, report revision, request → `ready`.
7. **settlement** (cron) — poll resolved markets, write `Resolution`, compute Brier for every numeric forecast (incl. PASS) and midpoint baseline when both sides present; voids/missing baselines kept separate.
8. **housekeeping** (cron) — catalog sync per venue, delete upload originals after 24 h, cancel expired/abandoned jobs, lease reaper.

Queue: claim with `FOR UPDATE SKIP LOCKED` + lease (e.g. 60 s, heartbeat), bounded exponential backoff, transient vs permanent error classification.

## Venue adapters (packages/adapters)
Common interface: `resolveUrl(url)`, `getMarket(id)`, `getRules(id)`, `getBook(id)` → `{yesAsks, noAsks, yesBids, noBids, observedAt, venueTime}`, `getFees(id)`, `listCatalog(cursor)`, `getResolution(id)`.
- **Polymarket**: Gamma API for event/market by slug (outcome token IDs, rules/description, end date, resolution source); CLOB `/book?token_id=` per outcome token; fee rate from market/CLOB data. Unknown fee → `feeKnown=false`.
- **Kalshi**: events/markets by ticker, rules_primary/secondary; orderbook returns YES bids and NO bids only → YES asks = 1 − NO bids, NO asks = 1 − YES bids, sizes preserved; taker fee formula (configurable) with per-order cent round-up.
- Recorded fixtures for deterministic tests; separate live smoke tests behind an env flag.

## Decision engine (packages/domain) — pure
`decide({forecast, book, fees, quantity, policy, now}) → {verdict, perSide, reasons[]}`
- `fill(asks, qty)`: walk ascending; partial depth → `insufficient_depth`.
- `entry = gross/filled`, `cost = entry + fees/filled`, `pointEdge = p − cost`, `consEdge = pLow − cost`; NO range = [1−high, 1−low].
- Gates (policy v1, configurable): open status, research sufficient, full depth, fees known, quote age ≤30 s, pointEdge ≥ 0.03, consEdge > 0. Pick qualifying side with larger consEdge; else PASS with machine reasons (`stale_quote`, `fee_unknown`, `insufficient_depth`, `edge_below_min`, `conservative_edge_nonpositive`, `abstained`, `market_closed`).
- `maxQualifyingPrice`: solve on valid venue ticks when fees depend on price.
- Fixture test: asks 40@0.58 + 60@0.60, qty 100 → entry 0.592; fee $1 → cost 0.602; p=0.60 → YES edge −0.002; NO cost 0.42 → −0.02; verdict PASS.

## HTTP API (apps/api)
Better Auth mounted at `/api/auth/*`. Web proxies `/api/*` to the API via Next.js rewrites so cookies stay first-party. Middleware: session required, owner scoping on every lookup (404 for others' IDs), Zod validation, per-user research rate limit, request IDs, log redaction (no screenshots/raw input).
- `POST /api/analysis-uploads` — multipart (multer memory, 8 MiB cap) → `sharp`: decode, verify real type ∈ {png,jpeg,webp}, ≤20 MP, re-encode to strip metadata → R2 private put → `{uploadId, expiresAt}`.
- `POST /api/analyses` — exactly one of url|uploadId + quantity; `Idempotency-Key` required; payload hash; same key+hash → original; different hash → 409; 202 `{id, state, statusUrl}`.
- `GET /api/analyses/:id` — tagged union by state; candidates; current revision; typed error + recovery.
- `POST /:id/selection` — candidate must belong to current request version; else 409; resume once.
- `POST /:id/reprice` — idempotent; new quote + linked revision, or `requires_refresh` if rules changed/forecast stale.
- `POST /:id/refresh` — new cutoff, new forecast, prior revisions kept, quota applied.

## Web (apps/web)
- `/analyzer` — empty → preview → submit (URL input, drop zone, clipboard paste, upload, quantity field labeled "contracts" + estimated cash shown separately). Image replaces URL and vice versa. Sign-in gate keeps draft (sessionStorage + upload ID) through Better Auth redirect. Double-submit disabled; idempotency key generated per draft.
- `/analyzer/[id]` — polls GET every 2 s while running, backoff after; renders identifying, needs_selection (keyboard-navigable candidate cards w/ venue, full question, outcome, deadline+tz, rules link), researching (real stage), report, stale, blocked/failed.
- Report: decision badge (text + color), contract + persistent venue link, quote time (with tz), size, avg entry, fees, probability + range, net edge, max qualifying price w/ fee assumptions; then settlement conditions, rationale, contrary evidence, sources drawer (expandable, keyboard accessible), limitations. Stale state keeps original with "As of" and suppresses active signal; reprice shows revised result next to original timestamp. Size change → reprice.
- Mobile order: decision → economics → rules → evidence. `aria-live="polite"` for stage changes. All times rendered with time zone.

## Build order (matches spec §7)
**Phase 0 — Foundation:** Bun workspace, TS configs, lint/format, `config` env schema, Prisma schema + migrations, docker-compose Postgres for dev, Better Auth in API + sign-in page in web, queue package with tests, CI (typecheck, test, migrate check).
**Phase 1 — URL vertical slice:** both adapters (resolve, market, rules, book), resolve worker, event-child selection, job lifecycle + version-conditional transitions, GET/POST analyses + selection, analyzer intake + status + candidate picker + market-detail view. *Accept:* representative URLs from both venues resolve; a multi-child event waits for choice.
**Phase 2 — Research & decision:** Firecrawl provider, evidence capture/dedupe/cutoff, LLM provider interface + Claude/OpenAI-compatible impls, forecast schema + citation validation + repair, `domain/decision` with fee modules, pricing + atomic publish, report UI, reprice/refresh, forecast cache. *Accept:* replay fixture, stale-book, missing-fee, one-sided-book, insufficient-evidence cases pass; every displayed number recomputes from stored inputs (a `recompute(revisionId)` test).
**Phase 3 — Screenshot & recovery:** upload endpoint + sharp pipeline + R2, preview/paste UI, vision extraction, catalog sync + FTS/trigram matching, upload expiry job. *Accept tests:* similar titles different deadlines, opposite sides, cropped images, corrupt uploads, reload during selection, duplicate submissions, worker kill/restart mid-job.
**Phase 4 — Production sign-off:** settlement worker + Brier/baseline metrics, ops metrics (queue delay, provider latency/cost, match corrections, citation failures, stale-quote rate), rate limits + spend caps, Render (api, worker, Postgres) + Vercel + R2 deploy config, Playwright desktop/mobile e2e on both venues, owner-isolation tests, live adapter smoke tests separate from fixtures.

## Key environment variables
`DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `API_ORIGIN`, `R2_*` (account, bucket, keys), `FIRECRAWL_API_KEY`, `LLM_VISION_PROVIDER/MODEL`, `LLM_FORECAST_PROVIDER/MODEL` (default OpenAI gpt-5; vision gpt-5-mini), `OPENAI_API_KEY` (or `ANTHROPIC_API_KEY` with provider `anthropic`), `OPENAI_COMPAT_BASE_URL/API_KEY`, `POLYMARKET_GAMMA_URL`, `POLYMARKET_CLOB_URL`, `KALSHI_API_URL`, policy thresholds (`POLICY_MIN_POINT_EDGE`, `POLICY_MAX_QUOTE_AGE_S`, ...), `RESEARCH_SPEND_CAP_USD`.

## Verification
- `bun test` across packages: decision fixture + edge cases, fill/fee math (Kalshi complement + rounding), queue leases/retries/crash recovery, idempotency (same key/same payload, 409 on change), stale selection 409, owner isolation.
- Adapter tests against recorded fixtures; `LIVE=1 bun test adapters` smoke tests hitting real Polymarket/Kalshi endpoints.
- Forecast pipeline tests with a fake LLM + fake search provider (schema repair, bad citation IDs, abstention).
- Local end-to-end: `docker compose up db`, `bun run dev` (web+api+worker), paste a real Polymarket event URL and a Kalshi URL, select a child, watch stages, confirm report, change size → reprice, kill worker mid-research and confirm resume.
- Playwright: full flow desktop + mobile viewport, keyboard-only candidate selection and source drawer, live-region announcements.
