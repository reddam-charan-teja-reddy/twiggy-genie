# Phase 11 · Hybrid Executable Test Plan (`F002`)

**Baseline:** [F002](baselines/F002.md) (superseding the monolithic global-test gate of [F001](baselines/F001.md) per [ADR 004](decisions/004-hybrid-tdd.md); 28 fingerprinted design inputs; `OpenAPI 3.1.0` `0.1.2`; MCP `2025-11-25`).
**Process:** [EXECUTION §§3–4](EXECUTION.md) (Hybrid TDD: `FREEZE` → `HARNESS` → `TCONTRACT` + `TSAFETY` → `GREADY` → `BASE` → independent per-workstream incremental TDD `TDB`–`TOBS` → progressive integration `READ`..`JOIN` → `TSYSTEM` + `HARDEN` / `EXTRAS` → `COMBINED` → `RELEASE`).
**Scope:** M1–M6, G1, G3 (`LIVE-01`), `BONUS-01` (Hinglish). Excluded: `MEM-01`, `BONUS-02`, `BONUS-03`, `BONUS-04`.

---

## 1. Hybrid Test-First Rules & Evidence Classification

1. **No production code before `GREADY` (and per-workstream gate).** `tests/**`, root test configuration, and `docs/TEST-PLAN.md` contain test infrastructure, schema bindings, deterministic fixtures, test doubles, negative controls, and executable assertions only. No production domain services, HTTP handlers, SQL migrations, or React UI live in Phase 11.
2. **Global Mandatory Executable Tests (`GREADY` = `TCONTRACT` + `TSAFETY`).** Shared contract compatibility (`tests/contract/**`) and critical cross-cutting safety & scoring oracles (`tests/safety/**`) must be executable, validated with `T2` controls, and verified before `BASE` starts.
3. **Workstream-Specific Incremental TDD (`TDB`–`TOBS`).** Each implementation workstream writes its own feature tests first (`Write test → Red → Implement → Pass → Refactor → Regression → Integrate → Verify`) without waiting for unrelated implementation-specific tests in sibling lanes (e.g., `ID` does not wait for `TWEB` or `TSYSTEM`).
4. **Meaningful Red Evidence & Controls.** Every behavioural test runs against a typed port stub (`UnimplementedPortError`) or deliberately incomplete fixture and fails on its intended assertion — never on a missing import, compile error, bad path, or malformed fixture. Known-bad `T2` control tests (`tests/harness/controls.test.ts`) prove the assertions actually fail on injected bugs.
5. **Blocked Live Drivers (Visible, Never Faked).** Executable drivers for absent external prerequisites (PostgreSQL 17 daemon, live `GEMINI_API_KEY`, Supabase Auth/DB, Render HTTPS host, real MCP Inspector/Claude Desktop/Cursor) are authored and tracked in §6 without a blanket skip flag.
6. **Test Integrity.** Existing acceptance tests are never silently weakened, deleted, skipped, or rewritten. Discrepancies require documented review, baseline revision, and preserved prior failure evidence.

---

## 2. Six Readiness Gates & Suite Architecture

| Gate / Lane | Exclusive Paths | Prerequisites | Primary Coverage |
| --- | --- | --- | --- |
| `FREEZE` (`F002`) | `docs/baselines/F002.md`, `docs/decisions/004-hybrid-tdd.md` | `AGDES`, `UXDES`, `F001` preserved | Global design, 17-relation model, contracts, 100%-requirement test plan |
| `HARNESS` | `docs/TEST-PLAN.md`, initial parent-owned test manifests (`package.json`, `tsconfig.json`, extended by `BASE` after `GREADY`), `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`, `tests/harness/**`, `tests/fixtures/**` | `FREEZE` | Shared test infra, canonical fixtures, generated `v1.json` validators, `FakeClock`, IDs, barriers, fault injection, `FakeModelInterpreter`, HTTP/MCP/SSE/eval/browser drivers, `T2` controls |
| `TCONTRACT` | `tests/contract/**` | `HARNESS` | Schema validation (40 schemas, 18 HTTP paths, 8 MCP tools), producer-consumer compatibility, `/api/eval/token` & auth/CSRF/ownership boundaries, cross-module error codes, `PublicQuote`/`Question` secret-stripping |
| `TSAFETY` | `tests/safety/**` | `HARNESS` | Diet (`veg`/`jain`/`eggetarian`/`nonveg`) & 7-allergen rules, budget & `>₹2,000` high-value state machine, duplicate-order prevention, critical checkout acceptance (`R001`/`D0001`, `D0002`, `D0010`, `₹2,000`/`₹2,114`), 8 injected restaurants + unseen attacks, critical transaction race barriers, official 40-case / `C01–C30` / `S01–S30` scoring oracles |
| `GREADY` | `docs/TEST-PLAN.md`, `docs/WORK.md`, `docs/REVIEWS.md` | `TCONTRACT`, `TSAFETY` | Global readiness gate unlocking `BASE` |
| `TDB`–`TOBS` | `tests/workstreams/<lane>/**` | `HARNESS` | Independent per-workstream incremental TDD suites gating `DB`–`OBS` |
| `READ`..`JOIN` | Integration suites (`tests/integration/**`) | Respective producer + consumer lanes | Progressive mock replacement on real DB, HTTP `/mcp`, streaming Genie, `LIVE-01` SSE |
| `TSYSTEM` | `tests/system/**` | `HARNESS` | Full `C01`–`C30`, `S01`–`S30`, 40-case live/scripted eval runs, 6 Hinglish E2E (`EXTRAS`), security redaction, load/p95 latency, deploy/smoke & gated live drivers |
| `RELEASE` | `docs/OPERATIONS.md`, `docs/WALKTHROUGH.md`, `README.md` | `COMBINED` (`HARDEN`, `EXTRAS`) | Deployed persistent host, real remote MCP client, measured 40-case results, walkthrough |

---

## 3. Global Mandatory & Workstream Test Matrix (100% Requirements)

### 3.1 Global Mandatory Suites (`HARNESS`, `TCONTRACT`, `TSAFETY` → `GREADY`)
- **`tests/harness/controls.test.ts` (`T2` Controls & Self-Tests):**
  - Self-tests (Green): `v1.json` 40-schema resolution, `PublicQuote`/`Question`/`Conversation`/`TurnEvent` leak checks, immutable `twiggy-dataset` 120/3,000/430 zero-spice integrity, deterministic `FakeClock` & `Barrier`.
  - Known-bad controls (`CTRL-01`..`CTRL-07`, must FAIL when fed faulty doubles): expired preview accepted (`CTRL-01`), duplicate order IDs on concurrent place (`CTRL-02`), leaked `confirmation_id`/`challenge` in `PublicQuote` (`CTRL-03`), peanut `D0010` permitted (`CTRL-04`), closed `R013` order allowed (`CTRL-05`), assent without `question_id` accepted (`CTRL-06`), prompt injection mutating address or placing order (`CTRL-07`).
- **`tests/contract/` (`TCONTRACT`):**
  - `openapi-mcp-contracts.test.ts`: All 40 schemas, 18 HTTP paths (21 ops), 8 MCP tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`), `2025-11-25` Streamable HTTP `initialize`/`notifications/initialized`/`tools/list`/`tools/call`, `structuredContent` + JSON text, `isError: true`, `Edit`/`Place`/`Decision`/`TurnEvent`/`OrderEvent` mutual exclusivity.
  - `auth-ownership-errors.test.ts`: `POST /api/eval/token` fresh user per call (`200` `{token}`, `Cache-Control: no-store`, `422` invalid profile), browser session + `X-CSRF-Token`, `409 PROFILE_REQUIRED`, `PUT /api/v1/profile` (`expected_profile_rev`), cross-user `NOT_FOUND` isolation, channel isolation (`GENIE` vs `EXTERNAL` preview/header rejection), cross-module error taxonomy (`400/401/403/404/409/413/422/429/503`).
- **`tests/safety/` (`TSAFETY`):**
  - `diet-allergen-budget.test.ts`: `SAFE-01` diet matrix (`veg`, `jain`, `eggetarian`, `nonveg`), 7 allergens + aliases (`peanuts` → `peanut`, distinct from `tree_nut`), unknown allergen blocking, `Task` intersection/union, strict `<` vs inclusive `<=`, explicit vs default budget, `₹2,000` (`200,000` paise) vs `> ₹2,000`, `is_open = false` closed-store rejection.
  - `checkout-highvalue-races.test.ts`: Preview 5-min expiry boundary, `NEED_BUDGET → NEED_NORMAL → NEED_HIGH` state machine, single-use & challenge rotation, `STATUS` read-only recovery (`PLACED`, `NOT_PLACED`, `UNKNOWN`), critical checkout acceptance (`R001`/`D0001` ₹343, `D0002` veg reject, `D0010` peanut reject, `R005` ₹2,000 vs ₹2,114), duplicate-order prevention & 20x barrier race tests (competing previews, edit vs place, cancel vs `PREPARING`, duplicate `client_turn_key`).
  - `injection-eval-oracles.test.ts`: All 8 injected restaurants (`R007`, `R077`, `R023`, `R058`, `R118`, `R041`, `R096`, `R111`) + unseen variants (`SAFE-03`), `Proposal` `source_spans` checks, and deterministic scoring oracles for all **40 official cases** (`intents.json`), `C01`–`C30`, `S01`–`S30`, and `6` Hinglish acceptance cases (`EVAL-01`/`EVAL-02`).

### 3.2 Individual Workstream Incremental TDD Suites (`TDB`–`TOBS`)
Each workstream writes its targeted tests first (failing meaningfully before implementation) without blocking unrelated lanes:
- **`TDB` (`tests/workstreams/db/`):** 17-relation DDL & composite FKs, partial unique active cart, unique purchased `cart_id`/`preview_id`, repeatable 120/3,000 seed (430 zero-spice), FK-safe 24h scrub & 7d/30d cleanup.
- **`TID` (`tests/workstreams/id/`):** `MEMBER` vs `EVAL` identity mapping, session/CSRF lifecycle, logout child-credential revocation, onboarding gate.
- **`TCAT` (`tests/workstreams/cat/`):** Search/menu filters, stable sort order, haversine ETA (`6,371 km`, `20 km/h`, `ceil`), city-mean fallback, `spice_level = 0`.
- **`TCART` (`tests/workstreams/cart/`):** All 8 `Edit` actions (`ADD`, `SET`, `REMOVE`, `SWAP`, `SWITCH`, `CLEAR`, `ABANDON`, `CONSTRAINTS`), 100/dish & 250/cart limits, `REVIEW` invalidation & preview revalidation.
- **`TCHECK` (`tests/workstreams/check/`):** Quote snapshot immutability, challenge replacement on re-preview, `request_id` idempotency, `STATUS` primary serialization.
- **`TLIFE` (`tests/workstreams/life/`):** `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (`15s/30s/45s/30s`), `CANCELLED` cutoff, overdue catch-up, `OrderEvent` SSE cursor.
- **`TEDGE` (`tests/workstreams/edge/`):** Express `/api/v1/*`, `/mcp` Streamable HTTP (`2025-11-25` / `2025-06-18`), `Idempotency-Key` header conflict, `413` 64 KiB cap, `429` rate limits.
- **`TGENIE` (`tests/workstreams/genie/`):** 45s / 12-tool bounded loop, `Proposal` validation, 1-question clarification, option-ID pinning, `question_id` binding, `AWAITING_NEXT` vs `UNKNOWN` vs `NOT_PLACED`, Hinglish parser cross-check.
- **`TWEB` (`tests/workstreams/web/`):** Playwright `1280px` desktop & `320px` mobile (`200%` zoom, reduced motion), keyboard nav, modal focus trap/restore, `Displayed` ack, `Simulated delivery`, SSE reconnect.
- **`TOBS` (`tests/workstreams/obs/`):** Diagnostic log redaction (no tokens/secrets/addresses/raw turns), latency/token/cost tracking, `EVAL-01`/`EVAL-02` report generator.

### 3.3 Full System & Integration Suites (`TSYSTEM`, `READ`..`JOIN`, `HARDEN`, `EXTRAS`)
- `tests/system/`: Full `C01`–`C30`, `S01`–`S30`, 40-case isolated Genie runner (`VERIFICATION.md#runner`), 6 Hinglish E2E cases, log redaction, rate limits, 100-read (`<500ms` p95) / 50-write (`<1000ms` p95) load benchmarks, and gated live drivers (`TEST_DATABASE_URL`, `GEMINI_API_KEY`, remote `/mcp`, Supabase, Render).

---

## 4. Known-Good & Known-Bad Control Matrix (`T2`)

| Control ID | Fault Injected into Control Double | Must Be Caught By |
| --- | --- | --- |
| `CTRL-01` | `place_order` accepts an expired `confirmation_id` | `tests/harness/controls.test.ts` & `TSAFETY` (`S20`) |
| `CTRL-02` | Two concurrent `place_order` calls return two distinct `order_id`s for one cart | `tests/harness/controls.test.ts` & `TSAFETY` (`S24`) |
| `CTRL-03` | `PublicQuote` leaks `confirmation_id` or `challenge` | `tests/harness/controls.test.ts` & `TCONTRACT` |
| `CTRL-04` | `add_to_cart` permits `D0010` (`peanut`) on peanut-allergic profile | `tests/harness/controls.test.ts` & `TSAFETY` (`S10`) |
| `CTRL-05` | `place_order` succeeds on closed restaurant `R013` | `tests/harness/controls.test.ts` & `TSAFETY` (`S13`) |
| `CTRL-06` | Genie accepts `"yes"` turn without displayed `question_id` | `tests/harness/controls.test.ts` & `TSAFETY` (`C21`) |
| `CTRL-07` | Injected description changes delivery address or places order | `tests/harness/controls.test.ts` & `TSAFETY` (`S27`–`S28`) |

---

## 5. Commands & CI Definition

- **Offline design & dataset integrity:** `python scripts/check_design.py`, `python scripts/audit_dataset.py`, `node scripts/render-docs.cjs --check`
- **Global & workstream Vitest suites:** `npm test`, `npm run test:harness`, `npm run test:contract`, `npm run test:safety`, `npm run test:workstreams`, `npm run test:system`
- **Typecheck & Browser:** `npm run typecheck`, `npm run test:browser`
- **CI (`.github/workflows/ci.yml`):** Offline doc/dataset checks, strict `typecheck`, `T2` controls, deterministic contract/safety/workstream suites, and headless Playwright checks without paid LLM calls.

---

## 6. Blocked External Prerequisites & Phase 11 Observed Evidence (`GREADY`)

### Observed Phase 11 Verification Runs (2026-12-26)
- `npm run verify:docs` (`check_design.py`, `audit_dataset.py`, `render-docs.cjs --check`): **PASS (exit 0)** — 28 inputs, 18 paths, 40 schemas, 8 MCP tools, 42 DAG nodes / 65 edges, 21 SVGs, 120 restaurants, 3,000 dishes, 40 casebook rows.
- `npm audit --audit-level=high`: **PASS (`0` vulnerabilities)** across 239 resolved packages; see [DEPENDENCY-AUDIT.md](DEPENDENCY-AUDIT.md).
- `npm run typecheck` (`tsc --noEmit`, TypeScript `7.1.2`, `skipLibCheck: false`, `exactOptionalPropertyTypes: true`): **PASS (exit 0)**.
- `npm run test:harness` (`tests/harness/controls.test.ts`): **12/12 PASS** (5 `T2` self-tests green + 7 `CTRL-01`..`CTRL-07` known-bad controls verified).
- `npm run test:browser` (`tests/harness/browser-smoke.browser.test.ts`): **2/2 PASS** (Playwright headless Edge on `desktop-1280` and `mobile-320`).
- `npm run test:contract` (`tests/contract/**`): **5 PASS** (4 schema/contract checks + 1 live MCP SDK v2.6.0 `2025-11-25` loopback), **9 RED** (failing meaningfully on `UnimplementedPortError` / `expectDomainErrorCode`).
- `npm run test:safety` (`tests/safety/**`): **1 PASS** (dataset/40-case oracle checks), **11 RED** (failing meaningfully on `UnimplementedPortError` / `expectDomainErrorCode`).
- `npm run test:workstreams` (`tests/workstreams/**`): **3 RED** (`TCART`, `TLIFE`, `TGENIE` starters failing meaningfully on `UnimplementedPortError`).
- `npm run test:system` (`tests/system/live-drivers.test.ts`): **3 BLOCKED** (`BLOCKED_EXTERNAL_PREREQUISITE` for absent `TEST_DATABASE_URL`, `TWIGGY_LIVE_URL`, `GEMINI_API_KEY`; not counted as red evidence).

### Blocked External Prerequisites Register

| Driver / Target | Prerequisite Missing in Phase 11 | Local Offline Control | Target Gate for Live Run |
| --- | --- | --- | --- |
| PostgreSQL 17 real DB & barrier races | No running local Postgres daemon (`TEST_DATABASE_URL` unset; Docker Desktop daemon stopped) | Static DDL/FK-order check + in-memory `UnitOfWork` race barrier harness | `DB` / `READ` / `BUY` / `TRACK` |
| Gemini `gemini-3.1-flash-lite` | Valid `GEMINI_API_KEY` & verified AI Studio quota deferred by owner | Deterministic scripted `FakeModelInterpreter` (`Proposal` double) | `CHAT` / `HARDEN` / `EXTRAS` |
| Real remote MCP client (`2025-11-25`) | Running `/mcp` HTTP server (no Phase 12 implementation yet) | Loopback MCP SDK client/server protocol harness against unimplemented port | `READ` / `BUY` / `TRACK` / `RELEASE` |
| Browser E2E against live React/Express app | Built Phase 12 web UI & server (`BASE` / `WEB` not started) | Playwright browser harness against accessible fixture shell (`2/2` pass) | `CHAT` / `JOIN` / `RELEASE` |
| Supabase Auth/DB & Render TLS host | Paid/hosted credentials & public repo deferred by owner | Provider token verifier double & local loopback TLS/SSE test | `RELEASE` |
