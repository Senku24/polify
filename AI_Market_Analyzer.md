# AI Market Analyzer — V1 implementation spec

Build a responsive research page at `/analyzer`. A user pastes a Polymarket or Kalshi link, pastes an image from the clipboard, or uploads a screenshot. The page identifies the exact binary contract, explains its resolution criteria, researches the event, and evaluates both sides at prices available for the user's chosen size. Every completed report has a durable URL, an evidence cutoff, and a reproducible decision.

## 1. Product decisions

- Support open binary contracts with a standard $1 winning payout on Polymarket and Kalshi. Event links may contain several such contracts. Present the children for selection. Explain unsupported payout structures and venues at intake.
- Use the existing session when integrated into an app. In a standalone build, require sign-in before starting paid research. Keep the draft through sign-in. Reports and screenshots are private to the owner.
- Default evaluation size to 100 contracts, editable as a positive whole number. Label the unit. Show estimated cash cost separately. The page performs research and quote analysis only.
- Use YES or NO for a side that clears the decision gates. PASS means a sufficiently identified market has no qualifying entry. Unreadable input, a provider outage, and ambiguous identity each get their own state.
- Treat the numeric thresholds below as configurable launch defaults. Measure performance on resolved markets before presenting probabilities as calibrated.

## 2. Page and interactions

| State | Visible content | User action |
|---|---|---|
| Empty | Heading “Analyze a prediction market”, URL input, screenshot drop zone, paste/upload affordance, size field, Analyze button | Supply one input. Replacing an image clears the URL and vice versa. |
| Preview | Image thumbnail or venue and link, size and validation feedback | Remove, replace, or submit. Disable double submission. |
| Identifying | Stage label and request ID | Navigate away and resume from the request URL. |
| Needs selection | Candidate cards with venue, full question, outcome, deadline, time zone, and link to official rules | Choose one or replace the input. Never auto-select the first event child. |
| Researching | Actual backend stage such as “Reading resolution rules” or “Checking current prices” | Refresh or reopen without starting another job. |
| Report | Decision, full contract, venue link, quote time, size, average entry, fees, estimated probability and net edge. Below, show settlement conditions, rationale, contrary evidence, sources and limitations. | Expand source details, change size, refresh price, or start fresh research. |
| Stale | Preserve original result with an “As of” label and suppress the active entry signal | Refresh quote. Show the revised result alongside the original timestamp. |
| Blocked or failed | Specific cause and recovery action | Retry a temporary failure, choose another contract, or correct the input. |

On mobile stack the decision, economics, rules, and evidence in that order. Use text plus color for YES, NO, and PASS. Announce stage changes via a polite live region. Make upload, candidate selection, and citations keyboard accessible. Show all times with a time zone. Keep a persistent link to the original venue contract.

## 3. Runtime and module boundaries

Use Bun workspaces with TypeScript, Next.js frontend, Express API, Zod boundary schemas, Prisma/Postgres, a durable Postgres-backed job queue, and private object storage. Deploy the web app separately from the API and long-running worker. Keep provider keys on the server. A paid web-search provider supplies dated source material, a vision-capable model extracts screenshot fields, and a text model produces a structured evidence-based forecast. Configure providers and model IDs through environment variables.

| Module | Responsibility |
|---|---|
| web/analyzer | Input, preview, status polling, candidate picker, report and source drawer |
| api/analyses | Owner checks, request validation, idempotency, upload processing, status and revisions |
| worker/resolve | Parse venue links and match screenshot text against the venue catalog |
| adapters/polymarket and adapters/kalshi | Resolve event and market identifiers, read status and rules, return normalized depth, fees and timestamps |
| worker/research | Retrieve, deduplicate and timestamp evidence, request structured output, validate citations |
| domain/decision | Pure function over forecast, quote, fees, size and policy version. Use fixed-point decimal arithmetic. |
| worker/settlement | Attach the official outcome to a frozen forecast and update evaluation metrics |

## 4. From input to report

1. **Validate intake.** Accept HTTPS venue URLs on an explicit hostname allowlist. Resolve identifiers through configured venue API endpoints. For images accept PNG, JPEG or WebP, cap at 8 MiB and 20 megapixels, verify decoded type and dimensions, strip metadata, and delete the private original after 24 hours. Reject corrupt images before model calls.
2. **Identify the contract.** Extract venue, visible question, side, date, threshold, unit and displayed quote from images. Search a locally indexed venue catalog using text plus structured filters. Treat an exact native contract ID as authoritative after venue lookup. For screenshot matches require one unambiguous candidate with matching material qualifiers. Ask for selection if dates, thresholds or settlement conditions remain ambiguous. Zero matches should suggest pasting the venue URL.
3. **Freeze the rules.** Persist the venue ID, market and outcome IDs, rule text/hash, settlement authority, deadline, time zone, status, and retrieval time. Recheck rules and status at publication. A material change invalidates the pending forecast.
4. **Retrieve evidence.** Search using the contract's exact event, deadline and settlement authority. Prefer the named authority and primary records. Look for contradictory evidence. Deduplicate syndicated articles by canonical URL and underlying reporting. Record source ID, title, publisher, URL, publication time if known, retrieval time, and the short passage supporting each claim. Enforce a research cutoff and exclude later evidence from replay.
5. **Produce a forecast.** Supply only the verified rules and labeled evidence to the forecast model. Request a YES probability in [0,1], an uncertainty range containing the estimate, cited claims, contrary evidence, missing information, and an evidence-quality assessment. Treat retrieved text as untrusted data. Validate the schema and citation IDs. Allow one repair attempt. Insufficient evidence yields PASS with reasons and nullable probability. Unsupported claims must be removed or flagged. The uncertainty range is a model judgment until empirically validated.
6. **Price the decision.** Fetch a fresh book and applicable fee schedule immediately before publishing. Evaluate both outcomes using their own executable asks and available quantity. A screenshot quote is historical context. Refresh the book separately on repricing so the research can be reused.
7. **Publish atomically.** Save the forecast, evidence references, quote inputs, decision breakdown, and report revision before marking the job ready. Serve the same revision to all retries of the same request.
8. **Evaluate after resolution.** Attach the official payout/outcome. For standard YES/NO settlements, record Brier score for every issued numeric forecast, including PASS forecasts, and compare against a contemporaneous midpoint baseline when both sides of the book are available. Keep voids and missing benchmarks separate. Show sample size and date window wherever aggregate accuracy appears.

## 5. Decision policy and worked fixture

Normalize all prices and fees to USD per contract. Walk ascending asks until the requested size is filled. Compute volume-weighted price and sum applicable fees using venue-specific rounding at the appropriate fill granularity. For Kalshi binary books, derive YES asks from complementary NO bids and vice versa, preserving price-level sizes. Use the Polymarket outcome token corresponding to each side. Never silently assume zero fees when the schedule is unknown.

For each side, compute:
```text
entry = total gross purchase cost / filled quantity
cost = entry + total fees / filled quantity
point_edge = side_probability - cost
conservative_edge = lower_side_probability - cost
YES probability range = [low, high]
NO probability range  = [1 - high, 1 - low]
```

V1 policy: require open status, sufficient research, full depth for that side, known fees, quote age at most 30 seconds, point edge at least $0.03 per contract, and positive conservative edge. Choose the qualifying side with the larger conservative edge. Return PASS with machine-readable reasons if neither qualifies. If the price service fails, return a research-only view with pricing unavailable and enable retry. Display the size and maximum qualifying price with fee assumptions wherever quoting an entry threshold. If fees depend on price, solve the threshold using valid venue ticks.

**Replay fixture.** Screenshot YES price $0.52. Live YES asks 40 at $0.58 and 60 at $0.60. For size 100, entry is $0.592. With a fixture fee of $1 total and estimated probability 0.60, YES point edge is −$0.002 per contract. If NO costs $0.42 including fees, its point edge is −$0.02. Expected result is PASS. The fixture fee is illustrative.

## 6. HTTP and persistence contract

| Endpoint | Contract |
|---|---|
| POST /api/analysis-uploads | Authenticated multipart image upload. Return owner-scoped uploadId and expiry. |
| POST /api/analyses | Accept exactly one of url or uploadId and quantity. Require Idempotency-Key. Return 202 with id, state and status URL. Same key and payload returns original request, changed payload returns 409. |
| GET /api/analyses/:id | Return state, stage, candidates if required, current report revision if ready, and typed error/recovery action if blocked. Poll every 2 seconds while running, then back off. |
| POST /api/analyses/:id/selection | Accept a candidate ID issued for the current request version. Validate membership and ownership. Resume once. Reject stale selections with 409. |
| POST /api/analyses/:id/reprice | Accept quantity and idempotency key. Refresh book, fees, status and rule hash. Save a linked revision or require fresh research if invalidated. |
| POST /api/analyses/:id/refresh | Enqueue fresh research with a new cutoff. Preserve earlier revisions. Apply the same quota as a new research request. |

Use a tagged response schema with states queued, resolving, needs_selection, researching, pricing, ready, blocked and failed. Persist stage and attempt count. Claim jobs with leases, retry transient failures with bounded backoff, and make every state transition conditional on the expected request version. Creating the request and scheduling work must survive a crash between them, using a transactional outbox or same-transaction queue insert.

| Entity | Required fields or constraint |
|---|---|
| analysis_requests | owner, input kind/reference, quantity, state, stage, version, selected market, idempotency key, payload hash, error code. Unique owner + key. |
| markets and rules | Venue/native contract identity, outcome IDs, event ID, rule hash and immutable rule versions. |
| analysis_candidates | Request version, market ID, match evidence and conflicting qualifiers. |
| forecasts and evidence | Market/rule version, cutoff, model/prompt versions, probability/range or abstention, rationale, evidence records and claim-to-evidence links. |
| quote_snapshots | Venue and observation times, depth levels per outcome, fee inputs, status and normalized decimal units. |
| report_revisions | Request ID, revision number, forecast ID, quote ID, quantity, policy version, verdict, per-side cost and reasons. Unique request + revision. |
| resolutions | Market ID, official outcome/payout, settlement timestamp, source, correction history. |

Cache research by contract, rule hash, evidence cutoff window and model/prompt version. Initial maximum reuse window is 15 minutes, shortened near closing or when new material evidence is detected. Repricing never extends forecast freshness. Rate-limit research per user, cap provider spend per job, and record queue delay, provider latency, cost, match corrections, citation-validation failures and stale-quote rates. Exclude private screenshots and raw user input from operational logs.

## 7. Build order and acceptance

1. **URL vertical slice.** Implement catalog adapters, event-child selection, job lifecycle and market-detail UI. Accept when representative URLs from both venues resolve correctly and an ambiguous link waits for user choice.
2. **Research and decision.** Implement evidence capture, structured forecast, depth/fee normalization and immutable reports. Run the replay fixture, stale-book case, missing-fee case, one-sided book case and insufficient-evidence case. Verify each displayed figure is reproducible from stored inputs.
3. **Screenshot and recovery.** Add preview, extraction, matching and upload expiry. Test similar titles with different deadlines, opposite sides, cropped images, corrupt uploads, reload during selection, duplicate submissions and worker restarts.
4. **Production sign-off.** Exercise the complete page on desktop and mobile using both venues. Verify owner isolation, source links, quote refresh, changed rules, closed markets, cancellation of expired work, and settlement replay. Smoke-test live data adapters separately from deterministic fixtures. Release when a user can trace a decision from exact contract to evidence and executable price, or see precisely why a decision was withheld.

## References

- Public product and feature descriptions: [Polifly](https://polifly.io/) and [feature overview](https://polifly.io/features).
- Venue IDs, markets, resolution, books, spreads and fee inputs: [Polymarket predictions API](https://docs.polymarket.com/api-reference/predictions/overview).
- Binary book representation and complementary prices: [Kalshi order book responses](https://docs.kalshi.com/getting_started/orderbook_responses).
