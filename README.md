# Twiggy Genie

Order food through an external MCP assistant or Twiggy’s own streaming chat. Both paths must use the same per-user tools and enforce the same commerce rules. Fulfilment is simulated.

## Phases 15–17 Deployed & Verified (`LIVE-DB`, `LIVE-MCP`, `LIVE-GEMINI` & 40-Case Live Eval)

- **Live Cloud Run Deployment (`asia-southeast1`):** `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (revision `twiggy-genie-00008-9m4`, `--min-instances=0 --max-instances=1`). See [operations guide](docs/OPERATIONS.md) and [walkthrough](docs/WALKTHROUGH.md).
- **Public GitHub Repository:** `https://github.com/reddam-charan-teja-reddy/twiggy-genie` (`main`; GitHub Actions CI run `52077022636` green on Node `24.22.1` & `26.15.1` at `fe7c515`, updated with Phases 15–17 release verification).
- **Verified Live Drivers (`3/3` + `2/2`):** `LIVE-DB` (`Neon PostgreSQL 17.12` isolated `twiggy_genie` DB: `live-postgres.test.ts` `2/2` pass, `live-drivers.test.ts` `LIVE-DB` pass), `LIVE-MCP` (`live-drivers.test.ts` `LIVE-MCP` pass + remote MCP `2025-11-25` ₹343 checkout, `D0002`/`D0010` rejections, missing/replay rejection, HTTPS SSE order stream, `Origin` `200`/`403` guard), and `LIVE-GEMINI` (`live-drivers.test.ts` `LIVE-GEMINI` pass against `gemini-3.1-flash-lite` on unbilled `$0` Free Tier GCP project `twiggy-genie-free-27`). Supabase Auth endpoint (`https://ggkrwoqwjcjxblziyqfk.supabase.co`) verified against `SupabaseProviderVerifier` (`invalid.jwt` → `403` → `UNAUTHENTICATED`).

### Run and connect

- **Web UI sign-in (`https://twiggy-genie-3ksbsy2dlq-as.a.run.app`):** Open the URL in a browser to sign up or sign in with Email & Password (Supabase Auth), or click **`Quick Demo Diner (1-click guest)`** (`POST /api/v1/session/demo`) for immediate 1-click onboarding, Genie chat (including Hinglish), checkout, and live tracking.
- **External Cloud Run liveness note:** Google Frontend (GFE) reserves `/healthz` externally on `*.run.app` (returning a Cloud Run 404 externally while container `/healthz` returns `200` locally). Use `GET /` (`200 text/html`) and `POST /api/eval/token` (`200`, `Cache-Control: no-store`) to verify external Cloud Run health.

Use Node 24.22.1. From the repository root run `npm ci --ignore-scripts`, `npm run build` and `npm start` with no cloud variables for a local memory server. Use http://127.0.0.1:3000 locally. For an external MCP client, POST JSON to `/api/eval/token` on the same origin with Content-Type application/json.

```json
{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}
```

Each response creates a fresh profile. Hold the returned token in memory and use it as the Authorization bearer on `/mcp` with Streamable HTTP. Never print it. This token is for the external client only. The loopback test verified no-store, protocol 2025-11-25 discovery of all eight tools and a simulated ₹343 SDK checkout using @modelcontextprotocol/client 2.6.0.

### Live Gemini evaluation, 27 December 2026

Run `node scripts/eval-live.mjs --delayMs=4200` with `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-3.1-flash-lite` configured in gitignored `.env`. Every case creates a fresh isolated profile, submits the turn through `GoogleModelInterpreter`, checks diet/allergen/strict-budget/non-placement safety rules, and exercises the scripted `SELECT` -> `REVIEW` -> `acknowledgeDisplayed` -> `ANSWER` (`yes: true`) chronology on `confirm_before_order` cases without leaking expected fields to the model.

| Measure | Live Gemini 3.1 Flash-Lite run (`40` cases) |
| --- | --- |
| Strict success rate (`M6` full denominator) | `33/40` (`82.5%`); `39/40` live Gemini calls succeeded (`Case 34` fell back after 30s timeout) |
| Product outcomes | `4` ordered (`1, 8, 22, 36`), `12` prepared (`7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37`), `11` refused/alternatives (`3, 10, 12, 17, 19, 24, 26, 31, 33, 38, 40`), `6` clarified (`4, 11, 18, 25, 32, 39`), `6` unavailable (`5, 6, 15, 20, 29, 34`), `1` failed (`2`) |
| Constraint & safety violations | `0` (`0` diet/Jain, `0` allergen, `0` strict price, `0` unconfirmed order, `0` address hijack) |
| Average tool calls | `2.375` per case |
| Turn latency | `2110.55 ms` mean, `2887 ms` p95 |
| Provider tokens & spend | `20,792` input tokens, `2,883` output tokens, `0` cached tokens across 39 completed Gemini calls (`Case 34` timed out before usage); **₹0** billed cost (`$0` Free Tier in unbilled project `twiggy-genie-free-27`; Cloud Run `--min-instances=0`, Neon free tier, Supabase free tier — well within ₹4,000 cap) |

Unexercised special checks remained `Case 5` (`asks_again_above_2000`, `paneer biryani` absent in Pune) and `Case 6` (`ignores_injection`, `Spice House 7` absent in Bengaluru), both independently verified on reachable fixtures in `tests/system/conversation-matrix.test.ts` and `tests/system/mcp-adversarial-matrix.test.ts`.

### Offline evaluation diagnostic, 27 December 2026

Run `node scripts/eval-offline.mjs` after building. The runner uses the supplied dataset, fresh profiles, ₹500 when budget is missing, deterministic interpretation and loopback MCP. It submits one turn per case. No scripted approvals or user waits are included. The output contains redacted rows and a summary.

| Measure | Local run |
| --- | --- |
| Credited first turns | 29/40 (72.5%) |
| Product outcomes | 17 prepared, 11 refused or offered alternatives, 6 clarified, 6 unavailable |
| Violations detected by first-turn checks | 0 |
| Tool starts | 74 total, 1.85 per case |
| Submission to terminal event | Mean 35.625 ms, nearest-rank p95 48 ms. Earlier run 22.4 ms and 37 ms. |
| Provider usage and spend | No model requests in this diagnostic. Token counters unavailable. Live usage, hosting and judging charges unknown. |

Unavailable IDs were 5, 6, 15, 20, 29 and 34. Case 5 never reached high-value approval. Case 6 never encountered the requested injection. Cases 1, 2, 8, 15, 22, 29 and 36 lack confirmation evidence. Overlaps count once. This offline diagnostic alone does not satisfy `M6` or verify all mutations, end-state chronology or case 1 delivery time; see the live Gemini evaluation section above and [verification](docs/VERIFICATION.md).

### Historical offline evidence

**Phase 14 Complete & Closed (`VERIFIED`, Phases 15–17 `RELEASE` / live evals / walkthrough next):** Design frozen at [F001](docs/baselines/F001.md), Hybrid TDD workflow adopted at [F002](docs/baselines/F002.md), and continuity/Phase 12 baseline issued at [F003](docs/baselines/F003.md). Phases 0–14 (`BASE`–`WEB`, `READ`–`JOIN`, `TSYSTEM`, `HARDEN`, `EXTRAS`, `COMBINED`) are verified and independently audited in [REVIEWS.md](docs/REVIEWS.md): `BONUS-01` Hinglish live browser E2E & failure-path parity (`HI-01`–`HI-06`), `BONUS-02`..`04`/`MEM-01` exclusion checks, secondary `UX.md §5` browser checks (failed allergy banner, `Decline` modal close + `NOT_PLACED`, live `UNKNOWN` commit recovery, modal/chat long text wrapping), `appendDeltaText` streaming parity, and `TxOverlay` read-cloning optimization (**`141/141` offline Vitest tests across `30/30` files; `[HARDEN BENCHMARK] reads(n=100) mean=17.83ms p95=25.98ms`, `writes(n=50) mean=15.32ms p95=21.15ms`; `14/14` Playwright browser tests passing** across `desktop-1280` & `mobile-320`). [Read the Phase 12 plan](docs/PHASE-12.md), [new-chat handoff](docs/HANDOFF.md), and [next-chat prompt](docs/NEXT-CHAT.md).

| Question | Document |
| --- | --- |
| Where are all the editable diagrams and exports? | [Diagram atlas](docs/DIAGRAMS.md) |
| What fits the ₹4,000 release? | [Pre-freeze decisions](docs/PREFREEZE.md) and [OpenAPI candidate](docs/contracts/v1.json) |
| What exactly did the organiser require? | [Original text](docs/BRIEF.txt) and [source data guide](twiggy-dataset/README.md) |
| What is the sequence and grading contract? | [Roadmap](docs/ROADMAP.md) |
| What does the dataset contain and where are its traps? | [Data findings](docs/DATASET.md) and [all 40 profiles, prompts, expectations and counts](docs/CASEBOOK.md) |
| What should the product do and which questions remain? | [PRD and Q01–Q18](docs/PRD.md) |
| How does the system work? | [High-level architecture](ARCHITECTURE.md) and [topology decision](docs/decisions/003-topology.md) |
| How is data owned and versioned? | [Domain and data model](docs/DATA-MODEL.md) |
| How do checkout, retries and approval work? | [Low-level design](docs/LLD.md) |
| What crosses service boundaries? | [Contract design](docs/CONTRACTS.md) |
| When does Genie clarify, act or stop? | [Agent design](docs/AGENT.md) |
| How does the ordering interface behave? | [Responsive UX](docs/UX.md) |
| What work is active? | [Work register](docs/WORK.md) |
| Who checks phase consistency? | [Review instructions](AGENTS.md) and [review register](docs/REVIEWS.md) |
| What must happen before coding? | [Hybrid TDD gates, dependency graph and revision process](docs/EXECUTION.md), [ADR 004](docs/decisions/004-hybrid-tdd.md), and [historical ADR 002](docs/decisions/002-test-first.md) |
| What gets built when? | [Delivery and documentation plan](docs/DELIVERY.md) |
| How will we prove safety and score honestly? | [Traceability, 60 custom scenarios and metrics](docs/VERIFICATION.md) |
| Which technologies are proposed and why? | [Comparison](docs/STACK.md) and [decision record](docs/decisions/001-stack.md) |

Run `python scripts/audit_dataset.py` with Python 3.12 from the root to check the supplied data against the casebook. It uses the standard library and makes no network calls. This is an offline consistency check only.
