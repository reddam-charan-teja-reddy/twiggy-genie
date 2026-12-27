# Twiggy Genie

Order food through an external MCP assistant or Twiggy’s own streaming chat. Both paths must use the same per-user tools and enforce the same commerce rules. Fulfilment is simulated.

## Phase 15 Deployed (`LIVE-DB` & `LIVE-MCP` Verified; Phase 16 `LIVE-GEMINI` Blocked)

- **Live Cloud Run Deployment (`asia-southeast1`):** `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (revision `twiggy-genie-00003-d96`, `--min-instances=0 --max-instances=1`). See [operations guide](docs/OPERATIONS.md) and [walkthrough](docs/WALKTHROUGH.md).
- **Public GitHub Repository:** `https://github.com/reddam-charan-teja-reddy/twiggy-genie` (`main`; GitHub Actions CI green on Node `24.22.1` & `26.15.1` at `fe7c515`).
- **Verified Live Drivers:** `LIVE-DB` (`Neon PostgreSQL 17.12` isolated `twiggy_genie` DB: `live-postgres.test.ts` `2/2` pass, `live-drivers.test.ts` `LIVE-DB` pass) and `LIVE-MCP` (`live-drivers.test.ts` `LIVE-MCP` pass + remote MCP `2025-11-25` ₹343 checkout, `D0002`/`D0010` rejections, missing/replay rejection, HTTPS SSE order stream, `Origin` `200`/`403` guard). Supabase Auth endpoint (`https://ggkrwoqwjcjxblziyqfk.supabase.co`) verified against `SupabaseProviderVerifier` (`invalid.jwt` → `403` → `UNAUTHENTICATED`).
- **Remaining Blocker (`LIVE-GEMINI`):** Current GCP Gemini API key on `project-0e1550ca-a541-4456-b73` returns HTTP `402` (*prepayment credits depleted*); Phase 16 live 40-case Gemini evals and Phase 17 final closure audit remain pending a funded or free-tier `GEMINI_API_KEY`.

### Run and connect

Use Node 24.22.1. From the repository root run `npm ci --ignore-scripts`, `npm run build` and `npm start` with no cloud variables for a local memory server. Use http://127.0.0.1:3000 locally. For an external MCP client, POST JSON to `/api/eval/token` on the same origin with Content-Type application/json.

```json
{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}
```

Each response creates a fresh profile. Hold the returned token in memory and use it as the Authorization bearer on `/mcp` with Streamable HTTP. Never print it. This token is for the external client only. The loopback test verified no-store, protocol 2025-11-25 discovery of all eight tools and a simulated ₹343 SDK checkout using @modelcontextprotocol/client 2.6.0.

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

Unavailable IDs were 5, 6, 15, 20, 29 and 34. Case 5 never reached high-value approval. Case 6 never encountered the requested injection. Cases 1, 2, 8, 15, 22, 29 and 36 lack confirmation evidence. Overlaps count once. The diagnostic does not verify all mutations, end-state chronology or case 1 delivery time. Live M6 remains open. Publish remote results separately under [verification](docs/VERIFICATION.md).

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
