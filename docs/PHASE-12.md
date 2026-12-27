# Phase 12 · Parallel Implementation, Incremental TDD & Progressive Integration Plan

**R1 post-release correction on d1a5c46.** Phase 12 remains closed. See [WORK](WORK.md#r1-correction-baseline-on-f003--d1a5c46) for M4 and M6 scope. Offline and browser regressions passed. Cloud Run 00012-gr7 serves 100%. 156 offline and 18 browser tests passed. See README for live measurements. The owner stopped independent judging after 00010-jvw. No later score exists. Older entries below are historical. No topology, contract or diagram changes.

**Active Baseline:** [F003](baselines/F003.md) (amending [F002](baselines/F002.md) for permanent multi-chat continuity in `AGENTS.md` and `docs/NEXT-CHAT.md`; preserving [F001](baselines/F001.md) and [F002](baselines/F002.md) immutably).
**Starting Revision:** `N/A (pre-repo workspace snapshot; F002 -> F003)` — verified against raw workspace files (no Git repository initialized yet per [BRIEF.txt](BRIEF.txt) public-repo-after-unlock note).
**Methodology:** Hybrid contract-first, global safety gate (`GREADY`), and per-workstream incremental TDD ([ADR 004](decisions/004-hybrid-tdd.md), [EXECUTION.md](EXECUTION.md)).
**Authorisation:** Application development, parallel subagent execution, and mandatory independent review gates are explicitly authorised by the project owner.

---

## 1. Purpose and Maintenance

This document is the authoritative Phase 12 execution blueprint referenced from [AGENTS.md](../AGENTS.md), [README.md](../README.md), [HANDOFF.md](HANDOFF.md), [ROADMAP.md](ROADMAP.md), [EXECUTION.md](EXECUTION.md), and [WORK.md](WORK.md). Update it whenever a sub-phase boundary closes, workstream ownership or scheduling changes, a baseline revision occurs, or a blocker alters the critical path. Live task states and observed test counts reside in [WORK.md](WORK.md).

---

## 2. Verified Readiness State Entering Phase 12

All Phase 11 `GREADY` prerequisites were re-verified on `2026-12-26`:
- `python scripts/check_design.py` → `exit 0` (`18` HTTP paths, `21` operations, `40` schemas, `8` MCP tools, `42` DAG nodes / `65` edges, `28` `F002` inputs verified).
- `python scripts/audit_dataset.py` → `exit 0` (`120` restaurants, `3,000` dishes, `430` zero-spice entries, `40` casebook rows verified).
- `node scripts/render-docs.cjs --check` → `exit 0` (`21` diagrams verified).
- `npm audit --audit-level=high` → `0` vulnerabilities across `239` packages.
- `npm run typecheck` → `exit 0` (`typescript@7.1.2`, `skipLibCheck: false`, `exactOptionalPropertyTypes: true`).
- `npm run test:harness` → `12/12 PASS` (5 self-tests + 7 `T2` negative controls `CTRL-01`..`CTRL-07`).
- `npm run test:browser` → `2/2 PASS` (Playwright `desktop-1280` & `mobile-320`).
- `npm run test:contract` → `5 PASS` (4 schema checks + live MCP SDK v2.6.0 `2025-11-25` loopback), `9 EXPECTED_RED` (`UnimplementedPortError` / `expectDomainErrorCode`).
- `npm run test:safety` → `1 PASS` (40-case oracle), `11 EXPECTED_RED` (`UnimplementedPortError` / `expectDomainErrorCode`).
- `npm run test:workstreams` → `3 EXPECTED_RED` (`TCART`, `TLIFE`, `TGENIE` starters).
- `npm run test:system` → `3 BLOCKED_EXTERNAL_PREREQUISITE` (`TEST_DATABASE_URL`, `TWIGGY_LIVE_URL`, `GEMINI_API_KEY` unset; Docker Desktop daemon stopped).

---

## 3. Sub-Phase Grouping & Exit Criteria

Sub-phases follow the 42-node / 65-edge DAG in [EXECUTION.md §4](EXECUTION.md) without adding artificial cross-lane delays.

<a id="phase12-plan"></a>

### Phase 12 sub-phase execution flow

Group the Phase 12 workstreams and progressive integration gates into four incremental sub-phases (`12A`–`12D`) while respecting the underlying dependency graph. [Open SVG](svg/phase12-plan.svg)

<!-- diagram: phase12-plan | Phase 12 sub-phase execution flow | Group the Phase 12 workstreams and progressive integration gates into four incremental sub-phases while respecting the underlying dependency graph. -->
```mermaid
flowchart TD
    R[Readiness and F003] --> B[BASE Shared Foundation]
    B --> W1A[DB + ID + CAT]
    B --> E[EDGE]
    B --> W1C[CART + CHECK + LIFE]
    B --> W2[GENIE + WEB + OBS]
    W1A --> G1[READ Gate]
    E --> G1
    G1 --> G2[BUY Gate]
    W1C --> G2
    G2 --> G3[TRACK Gate]
    G2 --> G4[CHAT Gate]
    W2 --> G4
    G3 --> G5[JOIN Gate]
    G4 --> G5
```

#### Phase 12A — Readiness, Continuity, `BASE` & First-Wave Foundation (`DB`, `ID`, `CAT`)
- **Scope:**
  1. Reconcile stale Phase 11 status text across `README.md`, `HANDOFF.md`, `ROADMAP.md`, `WORK.md`.
  2. Establish permanent multi-chat continuity in `AGENTS.md` and `docs/NEXT-CHAT.md`, create `docs/PHASE-12.md` + `phase12-plan` SVG, and issue `F003`.
  3. Implement `BASE`: workspace package layout (`packages/*`), `tsconfig` / build scripts, validated env/config (`packages/core`), shared frozen contract types & Zod/JSON-schema bindings (`packages/contracts`), error taxonomy (`DomainError` / `ErrorEnvelope`), clock/ID abstractions, redaction logger interface, and composition root skeleton (`packages/app`).
  4. Independent review of `F003` + `BASE`.
  5. Author incremental workstream TDD suites `TDB`, `TID`, `TCAT` (red-verified) and implement `DB`, `ID`, `CAT` concurrently to green, including PostgreSQL 17 SQL DDL migrations (`packages/db/migrations/`), `pg` persistence adapter + strict relational offline `MemoryStore` double (for unprovisioned `TEST_DATABASE_URL`), `POST /api/eval/token` + session/CSRF/profile isolation (`packages/identity`), and catalogue search/menu/haversine ETA/pure policy (`packages/catalogue`).
- **Exit Criteria:** `check_design.py`, `audit_dataset.py`, `render-docs.cjs --check`, `npm run typecheck`, `npm run build`, `test:harness` (`12/12`), `TDB` (`8/8`), `TID` (`4/4`), `TCAT` (`8/8`), `tests/integration/db-id-cat.test.ts` (`1/1`) green; `TCONTRACT` identity/catalogue cases green (`10/14`, remaining `4` expected red for 12B `CART`/`CHECK`/`LIFE`); `SAFE-01`/`SAFE-03`/430 zero-spice verified at 12A via `TCAT`, `TDB`, `TCONTRACT`, and `db-id-cat` integration (`TSAFETY` `1/12` pass / `11` red transitions as `CART`/`CHECK`/`LIFE`/`GENIE` wire in); fresh independent reviews completed for `F003`/`BASE` and Phase 12A closure, and `docs/NEXT-CHAT.md` updated.

#### Phase 12B — Core Commerce (`CART`, `CHECK`, `LIFE`, `EDGE`) & Gates `READ` → `BUY`
- **Scope:** Author `TCART`, `TCHECK`, `TLIFE`, `TEDGE`; implement `packages/cart`, `packages/checkout`, `packages/orders`, and `packages/server` (Express `/api/v1/*` + Streamable HTTP `/mcp` `2025-11-25` + `Idempotency-Key` + rate limits + 64 KiB body cap); wire `putProfile` active-cart `REVIEW` invalidation (`LLD.md §2` item 3) across `ID`/`DB`/`CART`; pass `READ` (`DB + ID + CAT + EDGE`) and `BUY` (`READ + CART + CHECK + LIFE` including concrete R001/D0001 script, R005 `₹2,000`/`₹2,114`, `STATUS` recovery, and 20x concurrency barriers).
- **Exit Criteria:** All `TCONTRACT` and `TSAFETY` commerce/race suites pass against real `packages/*` implementations; `READ` and `BUY` gates pass with real Express + MCP SDK loopback client; fresh independent reviews at handoffs and `READ`/`BUY` gates.

#### Phase 12C — Agent, Frontend, Observability (`GENIE`, `WEB`, `OBS`) & Gates `TRACK` + `CHAT`
- **Scope (Main-Agent Sequential Single-Context Execution per `§6`):** Execute sequentially in one warm main conversation (`GENIE` → `OBS` → `WEB` → `TRACK` → `CHAT`, without spawning implementation or test-authoring subagents): author `TGENIE`/`TWEB`/`TOBS` red tests and implement `packages/genie` (controller, `Proposal` validation, `source_spans`, in-memory challenge slot, MCP HTTP client, `@ai-sdk/google` adapter + deterministic double), `packages/obs` (redacted logger, metrics, 40-case eval runner & scorer), and `packages/web` (React 19 + Vite 8 accessible desktop/mobile UI, `Displayed` ack, streaming cart/options/approval/tracking, SSE reconnect); then pass `TRACK` and `CHAT` gates sequentially.
- **Exit Criteria:** `TGENIE`, `TWEB`, `TOBS`, Playwright desktop `1280px` & mobile `320px` E2E against live local server, `TRACK` simulator/cancel races, and `CHAT` deterministic Genie flows pass; one fresh read-only independent closure review completed (`TRACK + CHAT`).

#### Phase 12D — Integrated `JOIN` Verification & Phase 12 Closure
- **Scope (Main-Agent Sequential Single-Context Execution per `§6`):** Complete `JOIN` (`TRACK + CHAT`) in the main conversation (`LIVE-01` pushed order-status SSE + mid-stream credential/session revocation/expiry re-check + `Last-Event-ID` reconnect + two-user isolation, real external `@modelcontextprotocol/client` alongside browser Genie session, browser live SSE tracking & profile modal/reload polish, `OBS` token usage + isolated `EVAL` runner wiring, full Phase 12 regression `125/125` Vitest + `8/8` Playwright, and honest inventory of blocked external prerequisites `TEST_DATABASE_URL`, `GEMINI_API_KEY`, `SUPABASE_URL`, `TWIGGY_LIVE_URL`).
- **Exit Criteria:** All Phase 12 acceptance criteria in `WORK.md` / `PHASE-12.md` verified (`JOIN` gate passed), full-documentation independent Phase 12 closure review recorded in `REVIEWS.md`, and `docs/NEXT-CHAT.md` prepared for Phase 13 (`TSYSTEM` / `HARDEN`) preserving the single-context sequential policy.

---

## 4. Workstream Ownership, Test Suites & Dependencies

Disjoint file ownership follows [F001 §10](baselines/F001.md) and [F002 §3](baselines/F002.md). Phase 12A and 12B used disjoint parallel workstreams; from **Phase 12C onward (including Phase 12D and Phase 13+)**, the **main agent executes all remaining lanes sequentially in a single cached context** (`§6` item 1) while preserving the same disjoint module boundaries and test suites.

| Workstream | Test Suite | Owned Code Paths | Owned Test Paths | Prereqs | Integration Consumers |
| --- | --- | --- | --- | --- | --- |
| `BASE` | `THARNESS` | `package.json`, `tsconfig*.json`, `packages/contracts/**`, `packages/core/**`, `packages/app/**` | `tests/harness/**`, `tests/workstreams/base/**` | `GREADY` | All `DB`–`OBS` |
| `DB` | `TDB` | `packages/db/**` | `tests/workstreams/db/**` | `BASE`, `TDB` | `ID`, `CAT`, `CART`, `CHECK`, `LIFE`, `GENIE`, `READ` |
| `ID` | `TID` | `packages/identity/**` | `tests/workstreams/id/**` | `BASE`, `TID` | `EDGE`, `READ`, `BUY` |
| `CAT` | `TCAT` | `packages/catalogue/**` | `tests/workstreams/cat/**` | `BASE`, `TCAT` | `CART`, `CHECK`, `EDGE`, `READ` |
| `CART` | `TCART` | `packages/cart/**` | `tests/workstreams/cart/**` | `BASE`, `TCART` | `CHECK`, `EDGE`, `BUY` |
| `CHECK` | `TCHECK` | `packages/checkout/**` | `tests/workstreams/check/**` | `BASE`, `TCHECK` | `EDGE`, `BUY` |
| `LIFE` | `TLIFE` | `packages/orders/**` | `tests/workstreams/life/**` | `BASE`, `TLIFE` | `CHECK`, `EDGE`, `BUY`, `TRACK`, `JOIN` |
| `EDGE` | `TEDGE` | `packages/server/**` | `tests/workstreams/edge/**` | `BASE`, `TEDGE` | `READ`, `BUY`, `GENIE`, `WEB` |
| `GENIE` | `TGENIE` | `packages/genie/**` | `tests/workstreams/genie/**` | `BASE`, `TGENIE` | `EDGE`, `CHAT`, `JOIN` |
| `WEB` | `TWEB` | `packages/web/**` | `tests/workstreams/web/**` | `BASE`, `TWEB` | `CHAT`, `JOIN` |
| `OBS` | `TOBS` | `packages/obs/**` | `tests/workstreams/obs/**` | `BASE`, `TOBS` | `EDGE`, `GENIE`, `CHAT`, `HARDEN` |

**Shared Resource Ownership (Main Agent Only):**
- Root manifests (`package.json`, `package-lock.json`, `tsconfig*.json`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`).
- Central progress & planning docs (`AGENTS.md`, `README.md`, `docs/WORK.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, `docs/REVIEWS.md`, `docs/PHASE-12.md`, `docs/NEXT-CHAT.md`).
- Shared contract/type exports (`packages/contracts/**`) and composition root (`packages/app/**`).
- Database migration sequence numbering (`packages/db/migrations/` serialized through `DB` owner + main agent review).

---

## 5. Risks, Blocking Conditions & Rollback Strategy

| Risk / Blocker | Scope & Impact | Mitigation / Fallback |
| --- | --- | --- |
| No running PostgreSQL 17 daemon (`TEST_DATABASE_URL` unset, Docker stopped) | Blocks live Postgres 17 DDL/race execution (`LIVE-DB`) | Ship complete Postgres 17 SQL migrations + `pg.Pool` adapter AND a strict relational `MemoryStore` enforcing all 17 relations, lock ordering, and unique constraints for offline TDD; mark `LIVE-DB` `BLOCKED_EXTERNAL_PREREQUISITE` until daemon is available. |
| No `GEMINI_API_KEY` (`LIVE-GEMINI` unset) | Blocks live AI Studio model evaluation | Implement real `@ai-sdk/google` adapter (`ai@7.1.20` + `@ai-sdk/google@4.0.149`) alongside `FakeModelInterpreter`; keep live model quality explicitly unverified until key is supplied. |
| `@supabase/auth-js` `webauthn.dom.d.ts` vs Node `tsconfig.json` | Importing `@supabase/supabase-js` fails `tsc --noEmit` under `skipLibCheck: false` + `exactOptionalPropertyTypes: true` | `packages/identity` verifies Supabase bearer tokens via standard `fetch` against `${SUPABASE_URL}/auth/v1/user` (`SupabaseProviderVerifier`), preserving `skipLibCheck: false` without adding DOM libs to server TS. |
| Cross-workstream schema or port drift | Type mismatch or silent contract divergence | Single owner for `packages/contracts`, strict `exactOptionalPropertyTypes: true`, `TCONTRACT` producer-consumer checks at every gate. |
| Test-double masking disconnected production code | False green suite | Progressive port wiring in `packages/app` and replacement of `createUnimplementedPorts` with real composition factory at each gate; track remaining doubles explicitly in `WORK.md`. |

**Rollback Strategy:**
- Never mutate `F001.md`, `F002.md`, or `F003.md`. Any design/contract change follows [EXECUTION §6](EXECUTION.md) (update authority, revise tests to fail first, publish new baseline revision).
- Schema changes use additive expand-first SQL migrations in `packages/db/migrations/`.
- Subagent changes remain isolated to their assigned `packages/<lane>` and `tests/workstreams/<lane>` paths and can be reverted per-directory without corrupting sibling lanes.

---

## 6. Token Usage & Prompt-Cache Optimization Protocol (Phase 12C–12D & Phase 13+)

Analysis of Phases 12A–12B showed that cold-start implementation subagents repeatedly re-read shared contracts, stores, and specs, breaking prompt-prefix cache hits and forcing double reads at integration. Since deadlines are deferred, maximizing single-context cache reuse takes priority over parallel wall-clock speed. Apply these rules across **Phase 12C, Phase 12D, and all subsequent phases (Phase 13+)** without reducing verification rigor:

1. **Main-agent sequential execution in one cached context (no implementation/test-authoring subagents from 12C onward):** Do **not** spawn parallel implementation subagents or delegate feature coding or test writing to subagents. Execute all remaining lanes and gates (`GENIE` → `OBS` → `WEB` → `TRACK` → `CHAT` in 12C, `JOIN` in 12D, and Phase 13+ work) **sequentially inside the single warm main conversation**, keeping the full modified TDD loop (`write T* tests → verify meaningful RED → implement minimum code → verify GREEN → integrate`). Reserve subagents strictly for:
   - **One fresh, read-only independent closure reviewer subagent** per sub-phase/phase closure covering coincident boundaries (`TRACK + CHAT` at 12C, `JOIN` + Phase 12 closure at 12D, and Phase 13+ closures per [AGENTS.md](../AGENTS.md)).
   - **(Optional exception only if needed)** A scoped browser/Playwright debug run *only* when verbose DOM/log output would bloat the main cached context.
2. **Eliminate throwaway test doubles when upstream packages exist:** Starting in 12B and continuing through 12C+, all lanes and integration gates run directly against `createMemoryDatabase()`, `createIdentityService()`, `createCatalogueService()`, `createCartService()`, `createCheckoutService()`, `createOrdersService()`, `createHttpServer()`, and `createApplication()`—no duplicate DB or commerce stubs.
3. **Never read raw `v1.json` (3,825 lines) or full `CASEBOOK.md`:** Rely on the compact TypeScript authorities (`packages/contracts/src/index.ts`, `packages/core/src/{stores,ports,errors,clock,logger}.ts`, `packages/catalogue/src/policy.ts`, existing `packages/*`) and targeted `StartLine`/`EndLine` slices of `AGENT.md` / `UX.md` / `LLD.md` / `CONTRACTS.md` / `VERIFICATION.md` located via `rg -n` (or `Select-String`).
4. **Coincident boundary reviews, parent pre-audit gate & blocking-only rechecks:**
   - Per `AGENTS.md`, run **one** fresh read-only closure review covering coincident workstream handoffs + integration gates (`{GENIE, WEB, OBS, TRACK, CHAT}` at 12C closure; `JOIN` + Phase 12 closure at 12D; Phase 13+ closures), rather than separate full-repo audits per sub-step.
   - **Parent Pre-Audit Gate (before invoking the fresh reviewer):** Run deterministic checks (`rg` / `Select-String` for shared lock-key prefix parity and zero `tests/` imports in `packages/`, `verify:docs`, `typecheck`, `build`, full Vitest/Playwright suites, and `WORK.md`/`HANDOFF.md` parity) so mechanical mismatches never trigger a second recheck subagent.
   - **Scoped Reviewer Brief & Blocking-Only Recheck:** Supply the fresh reviewer with the exact changed file list, active baseline (`F003`), gate IDs, and verified command outputs so it focuses on real two-way defects, races, and contract mismatches; spawn a fresh recheck subagent **only** if a blocking mismatch is found.
   - Keep volatile execution schedules and operational notes in non-fingerprinted `docs/PHASE-12.md` and `docs/WORK.md` so `AGENTS.md` / `EXECUTION.md` / `F003` hashes do not churn unnecessarily.
5. **Compound verification commands & prefix-stable Genie prompts:**
   - Run `npm run typecheck; npm run build; npx vitest run ...` in single compound commands with concise output to avoid repeated context bloat.
   - In `packages/genie` (Phase 12C), place Genie's static system instruction and `Proposal` schema description first (byte-identical across turns and users) and append dynamic cart/options/user turn context at the end, maximizing Gemini prefix-cache hits and minimizing per-turn input token cost within the ₹4,000 budget.



Release clarification under section 6. Keep all remaining work sequential in the main conversation. Only one fresh full read-only closure reviewer for Phases 15-17, with a new recheck only for a blocking mismatch. Optional scoped browser debugging only for excessive output. Phase 12 stays closed.
