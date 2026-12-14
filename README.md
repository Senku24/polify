# Polify: Market Analyzer

Paste a Polymarket or Kalshi link and get a YES, NO or PASS decision for a chosen position size.

![Polify report: a NO verdict with the edge after fees and the all-in cost](docs/screenshots/04-report.png)

## About

Polify is a decision tool for prediction markets. The analyzer identifies the exact contract, freezes its settlement rules, researches the event with dated sources, forecasts a probability, and prices both sides against the live order book and fees. Every report is immutable and reproducible from its stored inputs.

### Features

- **Exact contract resolution:** a Polymarket or Kalshi link resolves to one binary contract, and multi-contract events ask you to pick one.
- **Frozen settlement rules:** the rules are stored with a version hash, so a later change on the venue is detected.
- **Dated research:** sources come from Firecrawl search and are kept only if published before the evidence cutoff.
- **Cited forecasts:** the LLM gives a probability with a range, and every claim must cite evidence IDs or the forecast is flagged or abstains.
- **Order-book pricing:** both sides are priced at your size by walking the live book, with venue fees and a conservative edge at the low end of the range.
- **Immutable reports:** each revision keeps its inputs, so a report can be reproduced, and a stale quote pauses the signal until you refresh it.
- **Pluggable providers:** OpenAI by default, or Anthropic or any OpenAI-compatible endpoint.

## How it works

1. **Resolve** the link to one binary contract. Multi-contract events wait for you to choose.
2. **Freeze rules** so a later change to the venue's rules is detected.
3. **Research** the event with Firecrawl, keeping only sources published before the evidence cutoff.
4. **Forecast** with an LLM. Claims must cite evidence IDs, and an unsupported forecast abstains.
5. **Price** both sides at your size, after fees, with a conservative edge at the low end of the range.
6. **Publish** a revision with a verdict: YES, NO, PASS, or research only.

A quote older than the policy limit pauses the signal until you refresh it. Refreshing reuses the research; starting fresh research sets a new evidence cutoff.

## Screenshots

| Sign in | Paste a market link |
| --- | --- |
| ![Sign-in page](docs/screenshots/01-sign-in.png) | ![Analyzer with a Kalshi link and a size of 100 contracts](docs/screenshots/02-analyzer.png) |
| **Research in progress** | **Pick a contract from a multi-contract event** |
| ![Analysis page while the forecast is being written, with the frozen rules shown](docs/screenshots/03-in-progress.png) | ![Contract picker for a six-contract Kalshi event](docs/screenshots/08-choose-contract.png) |

**Both sides priced at your size, after fees**

![Table comparing YES and NO: probability, average entry, fees, all-in cost and edge](docs/screenshots/05-both-sides.png)

**Forecast with cited claims, and the sources behind it**

![Forecast card with a 4% estimate, its range, claims citing evidence IDs, contrary evidence and missing information](docs/screenshots/06-forecast.png)

![Sources card listing the cited evidence](docs/screenshots/07-sources.png)

These screenshots come from a local run of the full stack (web, API, worker and Postgres). The venue data is the recorded Kalshi fixtures in `fixtures/venues`, and research and forecasting used local stand-in providers, so the forecast text and the "Sample source" entries are placeholders, not real analysis.

## Stack

Bun workspaces, TypeScript, Next.js (App Router), Express, Better Auth, Prisma with Postgres, Zod, and a Postgres-backed job queue.

```
apps/
  web/      Next.js UI: /analyzer, /analyzer/[id], /sign-in
  api/      Express: auth, /api/analyses, /api/me
  worker/   Job runner: resolve, research, forecast, pricing
packages/
  schemas/  Shared Zod types for the API and UI
  db/       Prisma schema and migrations
  domain/   Pure decision logic and fee models (decimal arithmetic)
  adapters/ Polymarket and Kalshi clients
  providers/ LLM (OpenAI by default), search (Firecrawl), storage
  queue/    Job table with leases and retries
  core/     Pipeline steps shared by the worker and tests
  config/   Environment parsing and policy defaults
```

## Requirements

- [Bun](https://bun.sh) 1.3.13 or later
- Docker, for the local Postgres
- An OpenAI API key and a Firecrawl API key

## Getting started

```bash
bun install
cp .env.example .env        # then fill in the keys and BETTER_AUTH_SECRET
bun run db:up              # Postgres on localhost:54329
bun run db:generate
cd packages/db && bunx prisma migrate deploy && cd ../..
```

Run the three services in separate terminals:

```bash
cd apps/api && bun run dev      # http://localhost:4000
cd apps/worker && bun run dev
cd apps/web && bun run dev      # http://localhost:3000
```

Then open http://localhost:3000/analyzer, sign up, and paste a market link.

## Configuration

Key variables in `.env` (see `.env.example` for the full list):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Session signing and the web origin |
| `OPENAI_API_KEY` | Required for the default LLM provider |
| `LLM_FORECAST_MODEL`, `LLM_VISION_MODEL` | Defaults `gpt-5` and `gpt-5-mini` |
| `FIRECRAWL_API_KEY` | Research search |
| `POLICY_MIN_POINT_EDGE`, `POLICY_MAX_QUOTE_AGE_S` | Decision thresholds |
| `RESEARCH_SPEND_CAP_USD`, `RESEARCH_RATE_LIMIT_PER_HOUR` | Spend and rate limits per analysis |

The LLM provider can be `openai`, `anthropic`, or `openai-compatible` through `LLM_*_PROVIDER`.

## Commands

| Command | What it does |
| --- | --- |
| `bun run typecheck` | Typecheck every package and app |
| `bun test` | Run the test suite (needs Postgres; tests refuse non-`_test` databases) |
| `bun run db:migrate` | Create and apply a dev migration |
| `bun run db:generate` | Regenerate the Prisma client |

## Testing

The test suite covers the decision engine, fee and book-walk math, the queue's leases and retries, idempotency, owner isolation, and the forecast pipeline with fake LLM and search providers. Venue adapters are tested against recorded fixtures in `fixtures/`. LLM and search providers are faked in tests.

CI (`.github/workflows/ci.yml`) runs migrations, a schema-drift check, typecheck and tests against Postgres.

## Design

The UI follows the house style in [DESIGN.md](DESIGN.md). The full product spec is in [AI_Market_Analyzer.md](AI_Market_Analyzer.md), and the phased build plan is in [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md).

## Status

Phase 2 (research, forecasting, pricing and immutable reports) is built and tested. Phase 3 (screenshot input and recovery) and Phase 4 (settlement metrics and deployment) are planned.

## Disclaimer

Reports are model-generated analysis for information only. They are not financial advice, and the probabilities have not yet been calibrated against resolved markets.
