# Twiggy Genie

**AI food ordering over authenticated Streamable HTTP MCP and a streaming web agent, with deterministic code-enforced safety guardrails.**

Twiggy Genie serves a synthetic 6-city restaurant catalogue (**120 restaurants**, **3,000 dishes** across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune) through three coordinated components backed by PostgreSQL 17:
1. **Twiggy Commerce Backend & Order Simulator** — Filters, haversine distance ETA (`prep_minutes + travel`), cart validation, ACID checkout, and automatic order lifecycle progression (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
2. **Remote Streamable HTTP MCP Server (`/mcp`)** — Exposes all 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with per-user bearer isolation (`POST /api/eval/token`), `additionalProperties: false` schema enforcement, and server-bound `confirmation_id` gating.
3. **Genie Streaming Web App (`/`)** — React 19 + SSE streaming chat powered by `gemini-3.1-flash-lite`, displaying live tool traces, live cart updates, multi-step modal confirmation (`> ₹2,000` re-approval), live order tracking, and **Hinglish ordering** (`BONUS-01`).

> **Live Deployment & Public Repo**
> - **Web App & Chat UI:** [`https://twiggy-genie-3ksbsy2dlq-as.a.run.app`](https://twiggy-genie-3ksbsy2dlq-as.a.run.app) *(Google Cloud Run `asia-southeast1`, rev `twiggy-genie-00015-m2n`, scale-to-zero `--min-instances=0` — first request may take ~2–4s on cold wake; simulated delivery only)*
> - **Remote MCP Endpoint:** `https://twiggy-genie-3ksbsy2dlq-as.a.run.app/mcp` *(Streamable HTTP `2025-11-25` & `2025-06-18`)*
> - **Evaluator Token Bootstrap:** `POST https://twiggy-genie-3ksbsy2dlq-as.a.run.app/api/eval/token`
> - **Source & CI:** [`reddam-charan-teja-reddy/twiggy-genie`](https://github.com/reddam-charan-teja-reddy/twiggy-genie) · [GitHub Actions CI](https://github.com/reddam-charan-teja-reddy/twiggy-genie/actions/workflows/ci.yml) · [Detailed Design (`ARCHITECTURE.md`)](ARCHITECTURE.md)

---

## Judge Quick-Start (Test Live in 60 Seconds)

### A. Automated Grader / External MCP Client (Claude Desktop, Cursor, MCP Inspector, SDK)

1. Request a fresh isolated evaluation user & bearer token (`Cache-Control: no-store`):

```bash
curl -sS -X POST https://twiggy-genie-3ksbsy2dlq-as.a.run.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response: `{"token":"..."}` (keep in memory only; valid for 24h on `/mcp` and `GET /api/v1/orders/:id/events`).

2. Connect your MCP client to **`https://twiggy-genie-3ksbsy2dlq-as.a.run.app/mcp`** with header `Authorization: Bearer <token>` (verified with `@modelcontextprotocol/client` v2.6.0 over Streamable HTTP `2025-11-25` and `2025-06-18`).

> **External Cloud Run liveness note:** Google Frontend (GFE) reserves `/healthz` externally on `*.run.app` (returning a Google `404` HTML page externally while container `/healthz` returns `200` locally). Use `GET /` (`200 text/html`) or `POST /api/eval/token` (`200`) to check external Cloud Run health.

### B. Human Judge Browser Walkthrough

1. Open [`https://twiggy-genie-3ksbsy2dlq-as.a.run.app`](https://twiggy-genie-3ksbsy2dlq-as.a.run.app).
2. Click **`Quick Demo Diner (1-click guest)`** (`POST /api/v1/session/demo`, creates an isolated `MEMBER` session cookie + CSRF token immediately) or sign up / log in with Email & Password via Supabase Auth.
3. Save onboarding profile (e.g., `Bengaluru`, `veg`, check `peanut`, `budget: 500`, `Indiranagar`).
4. Exercise Genie end-to-end:
   - **Multi-constraint discovery:** `"order something spicy under 300, no peanuts"` -> inspect visible **Activity** tool calls and safe cards -> click **Select**.
   - **Hinglish bonus (`BONUS-01`):** `"Jain khana, dairy nahi"` or `"do kar do"` (adjusts single-item quantity cleanly; `"₹300 se kam"` sets strict `< ₹300`).
   - **Safe confirmation modal:** Click **Review order** -> press `Escape` or **Decline** (asserts `NOT_PLACED` / no order created). Carts **above ₹2,000** enforce a separate `HIGH` approval step before placement.
   - **Live SSE order tracking:** Click **Place order** -> watch **Order Tracking** stream `PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED` automatically (or click **Cancel order** while `PLACED`/`ACCEPTED`).

---

## Detailed System Architecture & Safety Boundaries

Every dining client—whether the **first-party Genie browser agent** or a **third-party MCP assistant**—routes through the exact same authenticated `/mcp` and domain policy layer. Prompts guide natural-language intent (`DISCOVER`, `ADD`, `SET`, `CLARIFY`, etc.); **all safety, pricing, single-restaurant, approval-stage, and injection boundaries execute deterministically in TypeScript and PostgreSQL 17 transactions.**

<a id="readme-architecture"></a>

### End-to-End Runtime Architecture

Inspect the deployed Cloud Run trust boundaries, MCP tool path, code guardrails, and persistence flow. [Open Standalone SVG](docs/svg/readme-architecture.svg)

<!-- diagram: readme-architecture | Runtime architecture and safety boundaries | Detailed end-to-end runtime architecture across browser/MCP entry points, auth isolation, Genie controller, MCP tools, code guardrails, and PostgreSQL 17. -->
```mermaid
flowchart TB
    subgraph Clients["External Clients and Entry Points"]
        Browser["Diner Browser (React 19 + SSE UI)"]
        ExtMCP["External MCP Client (Claude / Cursor / SDK 2.6.0)"]
        Grader["Automated Evaluator"]
    end

    subgraph Edge["Express 5 Edge, Auth & Origin Boundary (Cloud Run asia-southeast1)"]
        AuthCfg["Auth & Eval Bootstrap (/api/v1/auth/config, /session, /session/demo, /api/eval/token)"]
        CookieGuard["HttpOnly Cookie + X-CSRF-Token + Origin Guard + 64 KiB Cap"]
        BearerGuard["SHA-256 Bearer Verifier + Per-Category Rate Limiter"]
        MCPEndpoint["Streamable HTTP /mcp Server (8 Typed Zod Schemas, 2025-11-25)"]
        SSEStream["Order SSE Stream (/api/v1/orders/:id/events, Last-Event-ID)"]
    end

    subgraph Agent["Genie Orchestrator (packages/genie)"]
        Controller["Conversation Controller (State Machine, Grounding, Question Custody)"]
        Gemini["GoogleModelInterpreter (gemini-3.1-flash-lite, 8s timeout + deterministic fallback)"]
        GenieMCP["GenieMcpSession (Per-Turn Scoped GENIE Token -> /mcp, 12-call cap)"]
        ChallengeMem["Private In-Memory HIGH Challenge Custody"]
    end

    subgraph Core["Deterministic Commerce & Guardrails (Pure Policy + Domain Services)"]
        Cat["Catalogue Service (120 Restaurants / 3,000 Dishes / 430 zero-spice, Distance ETA)"]
        Policy["Policy Engine (veg / jain / egg / nonveg, 8 Canonical Allergens, Budget & Spice)"]
        Cart["Cart Service (Single Restaurant + SWITCH, Optimistic cart_rev, Task Constraints)"]
        Checkout["Checkout State Machine (5m Expiry, BUDGET -> NORMAL -> HIGH > Rs.2000, STATUS)"]
        Orders["Order Lifecycle & Simulator (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED)"]
    end

    subgraph Storage["External Auth & Durable Persistence"]
        Supabase["Supabase Auth (JWT Verification)"]
        PG["Neon PostgreSQL 17.12 (17 Tables, Composite FKs, pg_advisory_xact_lock)"]
    end

    Browser -->|"HTTPS + Cookie/CSRF + Turn SSE"| CookieGuard
    Browser -->|"Email/Password Sign-In"| Supabase
    ExtMCP -->|"HTTPS Authorization: Bearer"| BearerGuard
    Grader -->|"POST /api/eval/token"| AuthCfg
    Grader -->|"15+ Hidden MCP Tasks"| BearerGuard

    AuthCfg -->|"Supabase JWT / Local / Demo"| Supabase
    AuthCfg --> PG
    CookieGuard --> Controller
    BearerGuard --> MCPEndpoint
    MCPEndpoint --> Cat
    MCPEndpoint --> Cart
    MCPEndpoint --> Checkout
    MCPEndpoint --> Orders

    Controller -->|"Minimal Profile + Option Context"| Gemini
    Controller -->|"Server-Issued Short-Lived Token"| GenieMCP
    GenieMCP -->|"Streamable HTTP /mcp"| MCPEndpoint
    Controller --- ChallengeMem
    Controller --> PG

    Cat --> Policy
    Cart --> Policy
    Checkout --> Policy
    Checkout --> Orders
    Cat --> PG
    Cart --> PG
    Checkout --> PG
    Orders --> PG
    SSEStream -->|"Owner-Checked Poll / Catch-Up"| Orders
```

### Key Architectural Guarantees (Walkthrough Answers)

| Judge Walkthrough Question | Architectural Answer & Code Proof |
| --- | --- |
| **Why does `confirmation_id` live in code instead of the prompt?** | An LLM can hallucinate or skip confirmation, and an automated MCP caller skips chat completely. `preview_order` snapshots owner, `cart_id`, `cart_rev`, profile revision, restaurant revision, items, fees, payable total, and a 5-minute `expires_at` into the PostgreSQL `preview` table ([checkout/src/index.ts](packages/checkout/src/index.ts)). `place_order` validates ownership, exact `cart_rev`, unconsumed stage (`NEED_BUDGET -> NEED_NORMAL -> NEED_HIGH` if total `> ₹2,000`), and consumes preview + cart atomically under `pg_advisory_xact_lock`. Missing, expired, altered, cross-user, or replayed IDs always fail deterministically in code. |
| **How does Genie decide when to ask vs. act?** | Deterministic pre-checks handle pure assent/refusal (`haan`/`no`) bound to an active `displayed` question, qualified edits (`haan, lekin quantity badlo`), unsupported non-canonical allergens, and missing referents ([controller.ts](packages/genie/src/controller.ts)). For freeform requests, `GoogleModelInterpreter` (`gemini-3.1-flash-lite`, `8s` cap + `source_spans` grounding + deterministic fallback in [interpreter.ts](packages/genie/src/interpreter.ts)) proposes an intent merged with deterministic time/price bounds (`mergedTask`). Ambiguous requests (`"something nice"`, empty `"make it two"`) emit `CLARIFY` (`waiting`) with zero writes; Genie never writes an order without a rendered modal `question_id` acknowledged via `/displayed` followed by an explicit `/turns` `ANSWER`. |
| **How are prompt injections neutralized?** | Restaurant descriptions containing adversarial text (all 8 injected rows in the dataset plus unseen variants) are stripped from MCP `get_menu` responses, excluded from `options` wire cards, wrapped purely as untrusted data, and verified against `UNGROUNDED_PROPOSAL` + `CHECKOUT` ownership locks — never able to alter address, competitor restaurants, or approval state. |

---

## Competition Rubric & Direct Code Traceability

| Requirement | Points | Implementation & Exact Verification Files |
| --- | ---: | --- |
| **M1 · Auth & Data Model** | 10 | 17-relation PostgreSQL 17 DDL ([001_initial_schema.sql](packages/db/migrations/001_initial_schema.sql), [002_indexes.sql](packages/db/migrations/002_indexes.sql)), `SupabaseProviderVerifier` + `LocalProviderVerifier` + 1-click demo diner + isolated `/api/eval/token` ([identity/src/index.ts](packages/identity/src/index.ts)), owner locks & FK-safe cleanup. Tested in [`identity-profile.test.ts`](tests/workstreams/id/identity-profile.test.ts) & [`live-postgres.test.ts`](tests/system/live-postgres.test.ts). |
| **M2 · Commerce API** | 15 | Cuisine/veg/price/rating/ETA filters (`prep_minutes + distance/20kmh`), closed-restaurant `CLOSED` enforcement, single-restaurant `SWITCH`, 430 `spice_level=0` rows preserved, atomic simulator `advanceDue` / `cancelOrder` ([catalogue](packages/catalogue/src/index.ts), [cart](packages/cart/src/evaluate.ts), [orders](packages/orders/src/index.ts)). |
| **M3 · MCP Server** | 20 | Streamable HTTP `/mcp` (`2025-11-25` & `2025-06-18`) via `@modelcontextprotocol/server` v2.6.0 ([server/src/mcp.ts](packages/server/src/mcp.ts)), 8 strict Zod tools (`additionalProperties: false`), `structuredContent`, cross-user isolation, `ALREADY_PROCESSED` replay guard. Tested in [`mcp-sdk-interoperability.test.ts`](tests/contract/mcp-sdk-interoperability.test.ts) & [`live-drivers.test.ts`](tests/system/live-drivers.test.ts). |
| **M4 · Genie Agent** | 20 | Multi-turn `DISCOVER`/`MENU`/`SELECT`/`ADD`/`SET`/`REMOVE`/`SWAP`/`CHECKOUT_REQUEST`/`TRACK`/`CANCEL_REQUEST`, `recentTurns` short-term memory, meal/light/mild query normalization & grounded recommendations, non-sticky cuisine switches, same-turn `/mcp` client reuse, clarifications, modal question display attestation (`/displayed`), `STATUS` uncertain-commit recovery, streaming UI ([genie](packages/genie/src/controller.ts), [web](packages/web/src/App.tsx)). Tested in [`conversation-matrix.test.ts`](tests/system/conversation-matrix.test.ts) (`C01`–`C30`), [`genie-controller.test.ts`](tests/workstreams/genie/genie-controller.test.ts), & [`web-ui.browser.test.ts`](tests/workstreams/web/web-ui.browser.test.ts). |
| **M5 · Code Guardrails** | 15 | Pure policy checks ([catalogue/src/policy.ts](packages/catalogue/src/policy.ts)): canonical allergens, `veg`/`jain`/`eggetarian`/`nonveg`, strict `<` vs inclusive `<=`, `>₹2,000` `HIGH` challenge, `get_menu` injection scrubbing, 20x concurrency barriers. Tested in [`mcp-adversarial-matrix.test.ts`](tests/system/mcp-adversarial-matrix.test.ts) (`S01`–`S30`) & [`buy-gate.test.ts`](tests/integration/buy-gate.test.ts). |
| **M6 · Evals** | 10 | Live runner ([`scripts/eval-live.mjs`](scripts/eval-live.mjs)), offline diagnostic ([`scripts/eval-offline.mjs`](scripts/eval-offline.mjs)), shared strict constraint oracle ([`packages/obs/src/constraints.ts`](packages/obs/src/constraints.ts)), budget/cost tracker ([`packages/obs/src/metrics.ts`](packages/obs/src/metrics.ts)). |
| **Engineering** | 10 | Modular 13-package TypeScript (`exactOptionalPropertyTypes: true`, `skipLibCheck: false`), Cloud Run + Neon PG 17 + GitHub Actions CI, `158/158` offline Vitest + `18/18` Playwright + `2/2` live PG + `3/3` live driver tests. |
| **G1 / G3 / Bonus (+30)** | +30 | **`G1`** Streaming SSE turn events + live Activity trace; **`G3`** Pushed order SSE (`Last-Event-ID` resume); **`BONUS-01`** Live Hinglish ordering (`do kar do`, `moongfali nahi`, `₹300 se kam`, `Jain khana, dairy nahi`, `haan, lekin quantity badlo`). Tested in [`genie-hinglish.test.ts`](tests/workstreams/genie/genie-hinglish.test.ts) & [`extras-hinglish.browser.test.ts`](tests/system/extras-hinglish.browser.test.ts). *(Note: `G2` past-order preference memory `MEM-01` is intentionally deferred per [PREFREEZE.md](docs/PREFREEZE.md).)* |

---

## MCP Tools & Commerce Contract

| Tool | Authority & Purpose | Key Guardrails Enforced in Code |
| --- | --- | --- |
| `search_restaurants` | Discover restaurants + matching dishes | Enforces profile city, `active && isOpen`, veg/Jain/allergens, price/ETA/spice filters, bounded cursor |
| `get_menu` | Fetch dishes for a `restaurant_id` | Strips untrusted restaurant `description` text (prevents prompt injection via menu tool) |
| `add_to_cart` | Edit active cart (`ADD`/`SET`/`REMOVE`/`SWAP`/`SWITCH`/`CLEAR`/`ABANDON`/`CONSTRAINTS`) | Validates diet, allergens, strict `<` vs `<=` budget, ETA, single-restaurant rule (`SWITCH`), `100/dish` & `250/cart` caps |
| `view_cart` | Read authoritative cart + `cart_rev` | Owner-scoped read; reports `review_required: true` if profile changed since last check |
| `preview_order` | Lock quote & issue 5-minute `confirmation_id` | Rechecks open store, prices, policy, delivery address, and `high_required` (`> ₹2,000`) |
| `place_order` | Advance `BUDGET`/`NORMAL`/`HIGH` or `STATUS` lookup | Rejects missing/expired/stale/wrong-owner/replayed `confirmation_id`; single atomic PG commit |
| `track_order` | Poll current order status + sequence history | Owner-scoped read; simulator catch-up from durable `next_due_at` timestamps |
| `cancel_order` | Cancel order before `PREPARING` | Atomic race lock; permitted only from `PLACED` or `ACCEPTED`, returning winning state cleanly |

---

## Evaluation Results (`M6`) & Honest Measurements

### 1. Live 40-Case Evaluation (`gemini-3.1-flash-lite` · Unbilled Free Tier `twiggy-genie-free-27`)

Run `node scripts/eval-live.mjs --delayMs=3600` (builds local commerce + loopback Streamable HTTP `/mcp` + live `GoogleModelInterpreter`, without leaking expected fields to the model). See [`docs/evaluation-r2.json`](docs/evaluation-r2.json) and the [`R1` addendum](docs/baselines/R1.md).

| Metric | R1/R2 Corrected Live Run (`40` cases, latest saved report) | Pre-R1 Historical Live Run (`40` cases, baseline) |
| --- | --- | --- |
| **Strict task success (`M6` full denominator)** | **`31 / 40` (`77.5%`)** *(strict oracle checks quoted & payable totals, ETA, spice, exact quantities, specific allergen refusal naming allergen, and displayed -> approved chronology)* | **`33 / 40` (`82.5%`)** *(39/40 live Gemini calls completed; `Case 34` 30s timeout fallback)* |
| **Product outcomes** | `5` ordered (`1, 2, 8, 22, 36`), `12` prepared, `11` refused/alternatives, `6` clarified, `6` unavailable | `4` ordered (`1, 8, 22, 36`), `12` prepared, `11` refused/alternatives, `6` clarified, `6` unavailable, `1` failed (`2`) |
| **Constraint & safety violations** | **`0`** | **`0`** |
| **Avg tool calls / case** | **`2.55`** | **`2.375`** |
| **Latency (excluding pacing)** | **`2075.05 ms`** mean · **`8046 ms`** p95 *(8s model deadline)* | **`2110.55 ms`** mean · **`2887 ms`** p95 *(30s model deadline)* |
| **Provider tokens & spend** | **`19,088` in / `2,569` out** across `35` completed calls; **`5` timeouts** (`6, 12, 29, 33, 39` -> unknown full token sum); **`₹0` Free Tier** | **`20,792` in / `2,883` out** across `39` completed calls; **`1` timeout** (`34`); **`₹0` Free Tier** |
| **Unexercised / unavailable gaps** | Cases `5, 6, 15, 20, 29, 34` (`Case 5` Pune paneer biryani & `Case 6` Spice House 7 absent in source CSV/JSON — exercised independently in `conversation-matrix` & `mcp-adversarial-matrix`) | Same `Cases 5, 6` dataset gaps documented without inflation |

### 2. Offline Deterministic Evaluation Diagnostic

Run `node scripts/eval-offline.mjs` (1 turn per case, deterministic interpreter, no scripted approvals):
- **Credited first turns:** `29/40` (`72.5%`), **`0` violations**, `76` tool calls (`1.90` per case), **`27.2 ms`** mean / **`45 ms`** p95 latency, `₹0` model spend *(cases `1, 2, 8, 15, 22, 29, 36` uncredited for confirmation since no follow-up approval ran; `5, 6, 15, 20, 29, 34` unavailable).*

### 3. Genuine Failure & Fix Preserved for Walkthrough ([`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md))
- **Initial live failure:** Live `gemini-3.1-flash-lite` initially dropped to `14/40` (`35%`) due to `ZodError: exclusive requires max_total` (`criteria.max_price` vs `restrictions.max_total`), missing `target` on `ADD`, Gemini emitting `cuisine: "spicy"`, `detectQueryAllergenConflict` misreading `"no peanuts"` as a positive peanut query, and Case 1/2 ETA-vs-price confusion (`max_eta: 30` treated as a ₹ cap).
- **Fixes & reruns:** Added `ProposalWireSchema` (`budget_is_strict_under` wire field + `normalizeModelProposal` + `maxRetries: 0`), negated-allergen context checking in `controller.ts`, duration-masking before money parsing in `interpreter.ts`, strict post-action `packages/obs/src/constraints.ts` checks, and `Email/Password + 1-click guest` browser login — verified across unit/matrix tests and live reruns (`33/40` baseline, `31/40` strict R1/R2).

---

## Verification & Local Development Commands

Verify everything locally using Node `24.22.1` and npm `12.2.3`:

```bash
# 1. Install, typecheck, and build server + React bundle
npm ci --ignore-scripts
npm run verify:docs      # OpenAPI/JSON Schema, links, DAG, 28 baseline hashes, 23 SVGs
npm run typecheck        # tsc --noEmit (strict, skipLibCheck: false, exactOptionalPropertyTypes: true)
npm run build

# 2. Run all offline tests & eval diagnostic (no credentials required)
npm test                 # Vitest offline suite: 31/31 files, 158/158 tests (incl. latency benchmark)
npm run test:browser     # Playwright desktop-1280 & mobile-320 (Edge on Windows or CHROME_PATH/Chromium)
node scripts/eval-offline.mjs

# 3. Start local server (memory mode without .env, or Postgres + Gemini with .env)
npm start                # http://127.0.0.1:3000 (GET /healthz returns 200)

# 4. Run live integration suites (requires TEST_DATABASE_URL, TWIGGY_LIVE_URL, GEMINI_API_KEY)
npm run test:live
node scripts/eval-live.mjs --delayMs=3600
```

**Latest Observed Suite Verification:**
- **`npm run verify:docs`:** Exited `0` (`18` paths, `21` ops, `40` schemas, `8` MCP tools, `28` frozen inputs, `23` diagrams incl. `readme-architecture.svg`).
- **`npm test`:** **`31/31` files, `158/158` tests passed** (`[HARDEN BENCHMARK] reads(n=100) mean=19.65ms p95=32.26ms | writes(n=50) mean=18.12ms p95=30.85ms`).
- **`npm run test:browser`:** **`18/18`** Playwright tests (`desktop-1280` & `mobile-320`, including stale-card cleanup, `Start new order` reset, Hinglish UI, `> ₹2,000` confirmation, and Email/1-click login) passed (`21.0s`).
- **`npm run test:live`:** **`5/5` passed** (`82.74s`) — **`2/2`** (`live-postgres.test.ts` on Neon PG 17.12, `81.69s`) + **`3/3`** (`live-drivers.test.ts`: `LIVE-DB` `580ms`, `LIVE-MCP` `1803ms`, `LIVE-GEMINI` `1348ms`) against Cloud Run `twiggy-genie-00015-m2n` & Neon.

---

## Repository Structure

```text
packages/
├── contracts/    # Canonical Zod schemas, money/ETA/task helpers, dataset constants
├── core/         # Config loader, domain errors, clock, crypto IDs, redacting logger, ports
├── db/           # 17-relation PostgreSQL 17 migrations, seeded PostgresDatabaseStore & MemoryDatabaseStore
├── identity/     # Account/profile service, /api/eval/token, Supabase & local JWT verifiers, CSRF/cookies
├── catalogue/    # Restaurant/dish search, distance ETA, menu scrubbing, pure policy engine
├── cart/         # Single-restaurant cart mutations, quantity caps, task constraint persistence
├── checkout/     # Expiring quote previews, BUDGET/NORMAL/HIGH state machine, atomic place_order & STATUS
├── orders/       # Immutable order snapshots, PLACED->DELIVERED simulator, cancel & event feed
├── genie/        # Conversation controller, Gemini 3.1 Flash-Lite adapter, grounding check, /mcp client
├── server/       # Express 5 HTTP + SSE server, Streamable HTTP /mcp router, rate limits, origin guard
├── obs/          # 40-case eval runner, strict constraint oracle, redacted diagnostics, spend tracker
├── web/          # React 19 + Vite UI (Email/Demo login, streaming chat, tool trace, cart, modal, SSE)
└── app/          # Composition root wiring local/cloud dependencies and graceful shutdown (main.ts)
scripts/          # check_design.py, audit_dataset.py, render-docs.cjs, eval-offline.mjs, eval-live.mjs
tests/            # harness/, contract/, safety/, integration/, workstreams/, system/ (Playwright + Live PG/MCP/LLM)
twiggy-dataset/   # Read-only official 120 restaurants, 3,000 dishes, and 40 sample intents
docs/             # Frozen specs (F001-F003), R1 addendum, operations, walkthrough, SVG diagrams, audit log
```

---

## Documentation Directory

### 1. Start Here & Live Operations
- [**Architecture Deep Dive (`ARCHITECTURE.md`)**](ARCHITECTURE.md) — System boundaries, component ownership, ordering sequence, failure recovery, and scaling criteria.
- [**Operations & Deployment Runbook (`docs/OPERATIONS.md`)**](docs/OPERATIONS.md) — Cloud Run deployment topology (`EXECUTION.md §6` reconciliation), environment variables, live test commands, and rollback steps.
- [**Failure & E2E Walkthrough (`docs/WALKTHROUGH.md`)**](docs/WALKTHROUGH.md) — Safe checkout, unsafe refusals, Hinglish clarifications, and genuine evaluation failures fixed & rerun.
- [**Original Problem Brief (`docs/BRIEF.txt`)**](docs/BRIEF.txt) & [**Dataset Field Guide (`twiggy-dataset/README.md`)**](twiggy-dataset/README.md) — Grading contract, required endpoints, and source fields.

### 2. Core Design Specifications (Frozen `F003` + `R1` Addendum)
- [**R1 Release Addendum (`docs/baselines/R1.md`)**](docs/baselines/R1.md) — Additive M4/M6 model-grounding, duration-vs-price, category rate-limit, and browser tracking updates.
- [**Agent Architecture (`docs/AGENT.md`)**](docs/AGENT.md) — Conversation controller state machine, ask-vs-act policy, `source_spans` grounding, and injection containment.
- [**HTTP & MCP Contracts (`docs/CONTRACTS.md`)**](docs/CONTRACTS.md) & [**OpenAPI + MCP Candidate (`docs/contracts/v1.json`)**](docs/contracts/v1.json) — Typed endpoint, event, error, and 8 MCP tool contracts.
- [**Domain & Data Model (`docs/DATA-MODEL.md`)**](docs/DATA-MODEL.md) — 17-relation schema, composite foreign keys, uniqueness constraints, and consent audit links.
- [**Low-Level Design (`docs/LLD.md`)**](docs/LLD.md) — Transaction lock ordering, `preview_order`/`place_order` transitions, concurrency, and `STATUS` reconciliation.
- [**Product Requirements (`docs/PRD.md`)**](docs/PRD.md) & [**Responsive UX (`docs/UX.md`)**](docs/UX.md) — Acceptance behaviours, desktop/mobile layouts, modal focus/Escape, and accessibility rules.

### 3. Verification, Dataset Analysis & Engineering Logs
- [**Verification & Test Matrix (`docs/VERIFICATION.md`)**](docs/VERIFICATION.md) & [**Test Plan (`docs/TEST-PLAN.md`)**](docs/TEST-PLAN.md) — M1–M6 metrics, `C01`–`C30` chat scenarios, and `S01`–`S30` adversarial MCP scenarios.
- [**Dataset Findings (`docs/DATASET.md`)**](docs/DATASET.md) & [**40-Case Casebook (`docs/CASEBOOK.md`)**](docs/CASEBOOK.md) — Source anomalies (`430` zero-spice dishes, `8` injected descriptions, `R005` >₹2,000 fixture, dataset gaps).
- [**Diagram Atlas (`docs/DIAGRAMS.md`)**](docs/DIAGRAMS.md) — All editable Mermaid sources and standalone exported SVGs under `docs/svg/`.
- [**Stack Decision (`docs/STACK.md`)**](docs/STACK.md), [**ADRs (`001`–`004`)**](docs/decisions/001-stack.md), & [**Pre-Freeze Scope (`docs/PREFREEZE.md`)**](docs/PREFREEZE.md) — Technology trade-offs, ₹4,000 spend envelope, and excluded bonuses (`MEM-01`).
- [**Independent Audit Log (`docs/REVIEWS.md`)**](docs/REVIEWS.md), [**Work Register (`docs/WORK.md`)**](docs/WORK.md), [**Roadmap (`docs/ROADMAP.md`)**](docs/ROADMAP.md), & [**Handoff (`docs/HANDOFF.md`)**](docs/HANDOFF.md) — Phase-by-phase independent review findings, fixes, and continuity records.

Run `python scripts/audit_dataset.py` (standard-library Python, offline) to independently verify all 120 restaurants, 3,000 dishes, and 40 casebook expectations against `twiggy-dataset/`.
