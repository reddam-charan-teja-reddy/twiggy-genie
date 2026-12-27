# Independent phase reviews

The project owner requires a fresh read-only reviewer at each phase boundary. See [workspace instructions](../AGENTS.md). The parent publishes the review to the user and records findings, actions, outstanding choices and verification here. Review status is separate from execution status. Earlier phases 0–4 predate this instruction. The Phase 5 review includes their current documentation.

## Phase 5 · Retrospective review

Independent reviewer found three issues. The parent corrected each before Phase 6 review.

- **High — STACK validation sequence.** Real product verification conflicted with pre-development readiness. Separate test-only controls before READY from READ, BUY, TRACK, CHAT and RELEASE checks.
- **Medium — EXECUTION and DELIVERY.** Selected LIVE-01 now joins at JOIN. Other frozen G scope goes through EXTRAS, an explicit RELEASE dependency alongside HARDEN.
- **Medium — VERIFICATION C23 and S25.** Added separate successful and refused second steps, first-step replay and expired, edited and wrong-owner challenge cases. These are planned assertions only.

The reviewer also confirmed the offline audit passed. No product tests ran.

## Phase 6 · Domain and persistence review

The independent reviewer confirmed previous fixes and identified four areas.

- **High — answer replay.** DATA-MODEL now includes a displayed question bound to one preview, actor, conversation and step. A partial unique index prevents one Genie turn approving two previews. HLD lock ordering includes the conversation and question. C21 includes a concurrent replay case. LLD must check and consume the same bound answer within one transaction.
- **Medium — composite references.** Added explicit unique targets for owner and conversation-scoped turn, preview and question references.
- **Medium — release sequencing.** COMBINED now joins HARDEN and EXTRAS before RELEASE and requires regression on the final revision.
- **Low — status drift.** Updated the handoff history and execution status.

The reviewer reported a passing source audit and local links. No executable application work. External consent remains an explicit Phase 8 design decision.

## Phase 7 · Low-level design review

The independent reviewer confirmed the earlier corrections and raised three issues, now addressed in the design.

- **High — external approval ambiguity.** LLD section 4 distinguishes explicit BUDGET evidence, a fresh NORMAL challenge after an exception and a separate HIGH challenge. Enforce trusted origin for preview and receipt access. S25 covers keyless replay and channel mismatch.
- **High — answer identity.** DATA-MODEL turn now persists the immutable submitted question and input fingerprint. LLD specifies conflict on changed input under a reused key, then a locked comparison with the displayed question. C24 covers mismatched submissions.
- **Medium — HLD recovery and proof timing.** Scoped allowable retries to keyed writes and explained keyless adds. The locking design needs future race tests before it is proven.

The reviewer checked the source audit, links and dependency ordering. The parent reran documentation checks after corrections. Phase 8 must still define wire compatibility and distinguish client attestation from verifiable human consent. No production tests or migrations were run.

## Phase 8 · Independent contract review

The read-only reviewer compared the documents with the original brief and source evidence. Five findings addressed across the design.

- High, §§4–5. STATUS now uses owner, channel and recorded purchase linkage even after expiry. Identical committed replay precedes live cart checks.
- High, §4. Commerce stores the verifier. Genie holds a short-lived private challenge in memory and re-previews if it disappears. This prevents accidental exposure in chat and unsupported restart assumptions.
- Medium, §6. The event and reconnect share one PendingQuestion projection. PublicQuote omits the old step.
- Medium, §3. Preview accepts only an unchanged task or omission. Changes go through a versioned edit.

- Medium, PRD Q11/Q12/Q14, HLD and LLD. Linked the selected edit and consent proposals while preserving original design context.

The parent also aligned incomplete onboarding and browser-session revocation with DATA-MODEL. Offline audit and link checks are separate from runtime interoperability. Schemas, provider versions and client trials still need verification.

## Phase 9 · Independent agent and integration review

The reviewer checked the documentation set, Phase 8 corrections, source audit and graph. Three issues were addressed by the parent.

- High, DATA-MODEL turn, AGENT §5 and CONTRACTS §6. A lost response after commit could leave neither a question nor a visible order. Persist the attempted preview on the server before dispatch. Restore the safe checkout projection via STATUS independently of the latest turn. C28 covers reconnect after a newer turn.
- Medium, CONTRACTS §6 and AGENT §3. Text approvals and refusals require the displayed question reference as button actions do. C21 includes missing and stale bindings.
- Medium, AGENT §4 and CONTRACTS §6. Clarifications stream as text then waiting, independent of checkout questions and their approval state.

The parent checked links, eight required tool names, execution ordering and the offline catalogue again after updates. No model, transport, transaction or browser behaviour has been executed. SDK compatibility, free-text extraction and live recovery still require evidence.

## Retrospective diagram review before Phase 10

Five original editable figures became 18 indexed views. The parent inspected a rendered contact sheet, corrected ER label contrast and changed two long rows to vertical flows. High finding in ARCHITECTURE ordering sequence: the original sketch collected both approvals before PLACE. Corrected to normal approval, PLACE, server-issued HIGH challenge and independent second response before commit. Low finding about progress tracking resolved in WORK. Independent recheck passed on 18 SVGs, including Edge text bounds, source anchors and all 33 nodes and 47 edges. Presentation-app font substitution remains untested.

## Phase 10 · Independent UX review

The reviewer checked all 20 diagrams, Edge text bounds, links, anchors, source audit and exact dependency parity. Medium finding in UX surfaces corrected by separating user approval from PLACED, next question, stale state and unknown outcome recovery. Medium finding in CONTRACTS §6 corrected by typing ANSWER as an object whose false value is an explicit bound decline. Low WORK status and diagram impact updated. Parent regenerated the atlas and rechecked it. The diagrams do not prove product accessibility or real browser behaviour. No presentation editor compatibility claim.

## Phase 11 pre-freeze checkpoint · budget and contract revision

Independent reviewer checked the planning set, official inputs, v0.1.1, dependency graph and diagrams. This is not phase closure.

- Medium, PREFREEZE §5. JOIN proves live tracking. EXTRAS integrates Hinglish before COMBINED. Corrected the earlier schedule and added six explicit language cases in VERIFICATION.
- Medium, PREFREEZE §2. Gemini access is conditional. The configured credential failed metadata lookup. No generation, activation or purchase occurred.
- Low, HANDOFF. Distinguished completed static checks from pending client interoperability.

Independent checks passed for the 40 resolved schemas, 21 rendered diagrams including browser text bounds, links, 33 nodes and 47 edges, and source audit. Parent rechecked after corrections. No diagram flow change was necessary because the scheduling text now matches the graph. Actual quota, managed DB version, activation pricing, platform access and end-to-end compatibility are not verified. Require a new independent review at phase closure.

## Phase 11 handoff · independent audit and fresh recheck

Owner deferred calendar deadlines and credentials. These reviews cover design only, not Phase 11 closure. Both reviewers inspected the documentation, source inputs, schemas, diagram renders and gate ordering. Parent corrections follow.

- High, CONTRACTS §§4–6, LLD §5, AGENT §5 and UX. A pre-dispatch crash could leave UNKNOWN indefinitely. Added read-only NOT_PLACED after serialized expiry or terminal invalidation with no purchase. Committed purchases win. Updated v0.1.2, C28, UX and recovery SVGs.
- High, DATA-MODEL and PREFREEZE §4. Replaced conflicting evidence deletion requirements with scrubbed metadata, retained unresolved references and FK-safe cleanup order.
- Medium, LLD and CONTRACTS. Explicitly revalidate safe REVIEW carts at preview. Preserve exclusions through repeated ADD and CLEAR. Use a versioned CONSTRAINTS edit for tightened limits.
- Medium, UX, PRD and AGENT. Use the owned receipt or ask for an order ID. No assumed history endpoint. Record manual destination and coordinate fallback.
- Fresh recheck confirmed the preceding fixes and reported medium intermediate approval ambiguity. Parent added internal AWAITING_NEXT and a separate reconnect projection in DATA-MODEL, CONTRACTS, LLD and AGENT, plus C23 coverage. Low stale HLD references now point to the current design and Phase 11 freeze.

The parent reran all three offline checks after correction. Candidate covers 27 design files. Structure checks passed for 18 paths, 21 operations, 40 schemas, eight MCP mappings, links, scenario IDs, the task graph, 21 SVGs and the source dataset. Actual runtime behaviour, costs and provider availability remain unverified. No product tests or phase promotion.

## Phase 11 · Freeze gate review and recheck (`docs/baselines/F001.md`)

A fresh independent read-only reviewer audited `docs/baselines/F001.md` against all 27 candidate inputs, `candidate.json`, `pins.json`, `v1.json`, `EXECUTION.md`, and the offline scripts:

- **Critical (initial freeze review):** Three SHA-256 transcription errors in `F001.md` §1 (`docs/BRIEF.txt`, `docs/DATASET.md`, `docs/decisions/001-stack.md`). Fixed from `candidate.json` and verified programmatically against raw file bytes (`27/27` match).
- **Medium (initial freeze review):** Missing lane-to-design-input and disjoint-path mapping in `F001.md` §10, and premature `ISSUED` status before recheck plus missing Git/script provenance note. Added full 27-lane post-design ownership mapping table matching `EXECUTION.md` §4, set status to pre-recheck, and recorded `Git provenance: N/A` and non-fingerprinted verification tooling.
- **Low (initial freeze review + recheck):** Relation count in `F001.md` §5 (`16` → `17 Relations`) and §9 (`16 tables` → `17 relations`), plus `409 PROFILE_REQUIRED` omission in `CONTRACTS.md` §5 summary table. Corrected both `17` counts in `F001.md` and explicitly froze `409 PROFILE_REQUIRED` and `expected_profile_rev` conflict mapping in `F001.md` §6 without churning `CONTRACTS.md`.

Fresh recheck reviewer verified all 5 prior items resolved (`27/27` SHA-256 match, `64/64` links valid, `check_design.py`, `audit_dataset.py`, and `render-docs.cjs --check` exit `0`), flagged only the remaining §9 `16 tables` typo prior to issuance, and confirmed readiness once fixed. Parent fixed §9 and issued `F001.md`. Runtime dependencies (`pins.json` lockfile/Node `26.15.1` vs local `v24.22.1`), PostgreSQL races, live model access, browser execution, and remote MCP remain deferred to `HARNESS` and downstream gates.

## Phase 11 · Hybrid TDD methodology audit (`ADR 004` / `F002.md`)

A fresh independent read-only auditor reviewed the Hybrid TDD revision (`ADR 004`, `F002.md`, `F001.md` preservation, `EXECUTION.md`, `TEST-PLAN.md`, `check_design.py`, all affected docs, and 21 diagrams) and returned a **Conditional Pass** (zero Critical or High findings):

- **Medium (Finding 1):** `WORK.md` marked `HARNESS` as `Active` before `F002` issuance and `HANDOFF.md` described `TEST-PLAN.md` as unwritten despite it being drafted. Corrected `WORK.md` and `HANDOFF.md` to track `TEST-PLAN.md` drafted and `HARNESS` infra starting post-`F002` issuance.
- **Low (Findings 2–4):** Cleaned up stale pre-`F001` sentences in `WORK.md`, `EXECUTION.md §2`, and `PREFREEZE.md`; clarified in `TEST-PLAN.md §2` that `BASE` extends parent-owned `HARNESS` manifests; strengthened `scripts/check_design.py` to assert `anc[tw] == anc['HARNESS'] | {'HARNESS'}` for all workstream test nodes `TDB`–`TOBS`.

All offline checks (`check_design.py`, `audit_dataset.py`, `render-docs.cjs --check`) and `28/28` `F002.md` SHA-256 digests were re-verified after remediation and `F002.md` was issued (`F001.md` preserved unchanged).

## Phase 11 · Readiness & Comprehensive Dependency/Runtime Audit (`GREADY` + `DEPENDENCY-AUDIT.md`)

1. **Final Phase 11 Readiness Audit (first pass):** A fresh read-only auditor verified `F001`/`F002` hashes (`28/28`), `42`-node/`65`-edge DAG, `HARNESS` (`12/12`), `test:browser` (`2/2`), `TCONTRACT`, `TSAFETY`, workstream starters, and `live-drivers`, returning a **Conditional Pass** with 2 Medium findings (`moneySchema` tautological refinement in `contracts.ts` and latent `TSAFETY` setup/S29/`peanuts` assertions) and 2 Low findings (`CTRL-05`..`07` helper reuse and Node `24` vs `26` reconciliation).
2. **Comprehensive Dependency, Runtime, CI, MCP SDK & Stack Audit ([DEPENDENCY-AUDIT.md](DEPENDENCY-AUDIT.md)):**
   - Verified all 22 declared dependencies against live npm registry (`2026-12-26`), confirming all 22 are current stable releases with `0` deprecations, `0` duplicate lockfile versions, and `0` `npm audit` vulnerabilities (`239` resolved packages).
   - Resolved Node `24.22.1` vs `26.15.1` LTS inconsistency via `.node-version`/`.nvmrc` (`26.15.1`), `package.json` `packageManager: npm@12.2.3` and bounded `engines` (`>=24.22.1 <27.0.0`), and `.github/workflows/ci.yml` dual-LTS matrix (`26.15.1`, `24.22.1`) using SHA-pinned `actions/checkout@v7.0.1`, `actions/setup-node@v7.2.0`, `actions/setup-python@v7.1.0`, `permissions: { contents: read }`, and `npm ci --ignore-scripts`.
   - Proved MCP SDK v2.6.0 (`fromJsonSchema` + per-request `McpServer` + `createMcpExpressApp` + `StreamableHTTPClientTransport`) over live loopback in `tests/contract/mcp-sdk-interoperability.test.ts` (`2025-11-25`, 8 tools, `type: object`, `403` origin check, `structuredContent`, `isError: true`).
   - Enabled `skipLibCheck: false` and `exactOptionalPropertyTypes: true` in `tsconfig.json`, fixed 5 strict optionality issues in `drivers.ts`/`fake-model.ts`, fixed `moneySchema` + `TSAFETY` setups/S29/`peanuts`, and exported `CTRL-05`..`07` helpers in `bad-controls.ts`.
   - Documented `@ai-sdk/google` `gemini-3.1-flash-lite` vs `gemini-3.1-flash-lite-preview`/`gemini-3.5-flash-lite` note and PostgreSQL 17 Supabase pooling rules without mutating `F002` frozen inputs (`28/28` hashes preserved intact).
3. **Independent Dependency & Readiness Audit (post-audit challenge):** A fresh independent read-only reviewer verified `22/22` packages (`0` deprecations, `0` duplicates, `0` advisories), `F001`/`F002` integrity, SHA-pinned CI `v7` actions, `Node 26.15.1`/`24.24.0` LTS status, `moneySchema`, `typecheck`, `test:harness` (`12/12`), `test:browser` (`2/2`), and `mcp-sdk-interoperability` (`2025-11-25` loopback), returning **Conditional Pass** with 1 Medium test-setup finding (`S24`/`S29` sequential setup before barriers) and 2 Low findings (`engines.npm` `>=11.19.1` vs `24.22.1`, minor `WORK.md`/`DEPENDENCY-AUDIT.md`/fallback checks). Parent resolved all 3 items and re-ran all checks. `GREADY` is verified.

## Phase 12A · `F003` & `BASE` Independent Audit and Recheck

1. **Initial `F003` + `BASE` Independent Audit:** A fresh read-only reviewer audited the `F003` continuity/Phase 12 plan files and `BASE` (`packages/contracts`, `packages/core`, `packages/app`, `tests/workstreams/base`), verifying `0` Critical/High findings, `28/28` `F003` SHA-256 digests, zero `tests/**` imports in `packages/**`, zero embedded secrets, and `0` errors on `audit_dataset.py`, `render-docs.cjs --check`, `typecheck`, `test:base` (`6/6`), and `test:harness` (`12/12`). Returned **Conditional** with 3 Medium findings (`F-01` `phase12-plan` diagram edges contradicting `EXECUTION.md §4`, `F-02` stale `BASE` status/paths in `WORK.md`, `F-03` missing 16/40 `v1.json` Zod schemas in `packages/contracts` + `tests/harness/{contracts,ports}.ts` duplication) and 2 Low findings (`F-04` `Clock` injection in `StructuredLogger`, `F-05` `SIMULATOR_DELAYS_MS` env parsing / `npm` engine note).
2. **Parent Remediation & Fresh Independent Recheck:** Parent resolved `F-01`–`F-05` (fixed `phase12-plan` edges and regenerated `docs/svg/phase12-plan.svg`, exported all `40/40` `v1.json` schemas in `packages/contracts`, deduplicated `tests/harness/{contracts,ports}.ts`, implemented `Clock` on `FakeClock` and injected it into `StructuredLogger`, and updated `WORK.md` + `candidate.json`). A **fresh** read-only reviewer verified all `F-01`–`F-05` resolved (`verify:docs` exit `0`, `typecheck` exit `0`, `build` exit `0`, `test:base` `6/6`, `test:harness` `12/12`, `28/28` `F003` digests), noted one non-blocking Low improvement on `SIMULATOR_DELAYS_MS` malformed JSON handling (subsequently hardened with `try/catch` and unit-tested), and approved promoting `F003` to `ISSUED` and `BASE` to `VERIFIED`.

## Phase 12A · Closure Independent Audit & Remediation (`DB`, `ID`, `CAT`, `12A-WIRE`)

1. **Initial Phase 12A Closure Audit:** A fresh read-only auditor checked `packages/{core,contracts,db,identity,catalogue,app}`, SQL migrations, `tests/workstreams/{base,db,id,cat}`, `tests/integration/db-id-cat.test.ts`, `tests/contract/*`, `tests/safety/*`, and docs/diagrams (`verify:docs` exit `0`, `npm audit` `0`, `typecheck` exit `0`, `build` exit `0`, `12A` suites `27/27` pass, `test:harness` `12/12` pass, `test:contract` `10/14` pass / `4` expected red, `test:safety` `1/12` pass / `11` expected red). Returned **Conditional Pass** (`0` Critical/High) with 4 Medium and 2 Low findings:
   - **M-01:** `IdentityService` used lock prefix `account:${owner}` while `DatabaseStore` used `owner:${owner}`, and `exchangeSession` locked only `provider:${issuer}:${subject}` for existing members.
   - **M-02:** `deleteOrderGroupInFkOrder` / `purgeOrderGroupInOrder` cleared `turn.submitted_question_id` only for turns matching `resulting_order_id` or `attempted_preview_id`, leaving a latent FK violation if another turn referenced a question from the purged preview.
   - **M-03:** `TestIdentityDb` (`TID` double) returned `profile_rev: 1` after onboarding a `rev: 1` pending profile while `DB` stores incremented to `rev: 2`, and `putProfile` -> active-cart `REVIEW` hook (`LLD §2`) needed explicit Phase 12B tracking.
   - **M-04:** `docs/PHASE-12.md` 12A exit criteria needed clarification distinguishing 12A `SAFE-01`/`SAFE-03` evidence (`TCAT`/`TDB`/`TCONTRACT`) from full `TSAFETY` (`1/12` pass, `11` red for 12B/12C), and `docs/NEXT-CHAT.md` awaited 12A closure prompt generation.
   - **L-01 / L-02:** `PostgresDatabaseStore` relied on default `READ COMMITTED` instead of explicit `BEGIN ISOLATION LEVEL READ COMMITTED`, and incremented `conversationsScrubbed` even when an already-scrubbed expired conversation had no new changes.
2. **Parent Remediation & Token/Cache Plan Update:** Standardized `owner:${owner}` across `packages/identity` and `packages/db` (`exchangeSession` now pre-reads existing member ID and acquires sorted `['owner:...', 'provider:...']`); fixed `submitted_question_id` cleanup in both `MemoryDatabaseStore` and `PostgresDatabaseStore` + added M-02 regression fixture in `db-schema-seed.test.ts`; aligned `packages/identity` + `TestIdentityDb` onboarding `profile_rev: 2` and tracked `putProfile` active-cart `REVIEW` hook in 12B; clarified `PHASE-12.md` 12A exit criteria and added Section 6 Token Usage & Prompt-Cache Optimization Protocol; fixed `L-01` and `L-02` in `postgres-store.ts`.
3. **Fresh Independent Remediation Recheck:** A fresh read-only reviewer verified `M-01`–`M-04`, `L-01`–`L-02`, `docs/PHASE-12.md §6`, `28/28` `F003` hashes intact, `verify:docs` exit `0`, `typecheck` exit `0`, `build` exit `0`, `12A` suites `27/27` pass, `test:harness` `12/12` pass, `test:contract` `10/14` pass (`4` expected red for 12B), and `test:safety` `1/12` pass (`11` expected red for 12B/12C). Approved promoting Phase 12A (`DB`, `ID`, `CAT`, `TDB`, `TID`, `TCAT`, `12A-WIRE`) to `VERIFIED` and starting Phase 12B.

## Phase 12B · Coincident Closure Audit (`CART`, `CHECK`, `LIFE`, `EDGE`, `READ`, `BUY`)

A fresh independent read-only auditor reviewed the Phase 12B implementation, shared store extensions (`packages/core/src/stores.ts`, `packages/db/src/{types,memory-store,postgres-store}.ts`), `ID.putProfile` active-cart `REVIEW` hook (`packages/identity/src/index.ts`), `CART` (`packages/cart/src/*`), `CHECK` (`packages/checkout/src/index.ts`), `LIFE` (`packages/orders/src/index.ts`), `EDGE` (`packages/server/src/*`), composition wiring (`packages/app/src/index.ts`), all workstream/contract/safety/integration tests, and updated progress documents (`docs/WORK.md`, `docs/HANDOFF.md`, `README.md`) under baseline `F003`.

- **Verdict:** **PASS** (`0` Critical, `0` High, `0` Medium, `3` non-blocking Low observations).
- **Auditor-Executed Checks:** Static scans on `packages/**` for `tests/` imports and embedded secrets (`0` matches); `npm run verify:docs` exit `0` (`18 21 40 8`, `28/28` `F003` digests, `22` diagrams); `npm run typecheck` exit `0` (`skipLibCheck: false`, `exactOptionalPropertyTypes: true`); `npm run build` exit `0`; `99/99` tests passing across `18` files (`THARNESS` `12/12`, `base` `6/6`, `TDB` `8/8`, `TID` `4/4`, `TCAT` `8/8`, `TCART` `9/9`, `TCHECK` `8/8`, `TLIFE` `8/8`, `TEDGE` `7/7`, `TCONTRACT` `14/14`, `diet-allergen-budget` `5/5`, `checkout-highvalue-races` `4/4` including 20x `S24` & `S29` races, `db-id-cat` `1/1`, `read-gate` `2/2`, `buy-gate` `3/3`); `npm run test:browser` `2/2`; remaining 12C Genie reds (`injection-eval-oracles` `1/3` pass / `2` red, `genie-hinglish` `0/1`); `npm run test:system` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`.
- **Non-Blocking Low Observations (carried forward cleanly):**
  1. **Order SSE credential re-validation (`packages/server/src/routes.ts` lines 476–529 vs `LLD.md §6`):** Order SSE `pollOnce` checks terminal state and client disconnect, but does not yet re-check credential expiry/revocation on subsequent poll ticks. Tracked for Phase 12D `JOIN` (`LIVE-01` pushed SSE).
  2. **Symmetric `pendingCartId`/`expectedCartRev` cleanup on re-preview (`packages/checkout/src/index.ts` lines 671–682):** Re-preview invalidation of a live-challenged `GENIE` preview clears `currentQuestionId`, `pendingPreviewId`, and `pendingKind`, while leaving `pendingCartId` and `expectedCartRev` until `DECLINE`/next preview. Tracked to align symmetrically alongside Phase 12C `GENIE` wiring.
  3. **Lexicographical lock-key sort order (`memory-store.ts` / `postgres-store.ts` vs `LLD.md §5`):** `withTransaction` deduplicates and sorts lock keys alphabetically (`cart: < conv: < owner: < preview: < purchase:`), ensuring a strict deadlock-free total order across all callers (confirmed by 20x `S24` & `S29` races; `advanceDue` locks only `purchase:${orderId}`). No code change needed.
- **Residual Uncertainties:** `PostgresDatabaseStore` SQL queries, advisory locks, DDL migrations, and FK-order retention SQL were audited statically against `001_initial_schema.sql` and `MemoryDatabaseStore` parity, but live execution (`LIVE-DB`) remains `BLOCKED_EXTERNAL_PREREQUISITE` (`TEST_DATABASE_URL` unset). Live Gemini (`GEMINI_API_KEY`) and remote `/mcp` (`TWIGGY_LIVE_URL`) remain deferred/blocked until Phases 12C–15.
- **Disposition:** Phase 12B (`CART`, `CHECK`, `LIFE`, `EDGE`, `READ`, `BUY`) promoted to `VERIFIED`; Phase 12C (`GENIE`, `WEB`, `OBS`, `TRACK`, `CHAT`) unlocked.

## Phase 12C · Coincident Closure Audit & Targeted Recheck (`GENIE`, `OBS`, `WEB`, `TRACK`, `CHAT`)

1. **Initial Phase 12C Closure Audit:** A fresh independent read-only auditor reviewed all Phase 12C additions and edits (`packages/contracts/src/index.ts`, `packages/core/src/stores.ts`, `packages/db/src/{memory-store,postgres-store}.ts`, `packages/identity/src/index.ts`, `packages/checkout/src/index.ts`, `packages/server/src/{index,mcp,routes}.ts`, `packages/app/src/index.ts`, `packages/genie/src/{controller,interpreter,mcp-client,index}.ts`, `packages/obs/src/{metrics,eval-runner,index}.ts`, `packages/web/**`, `package.json`, `tsconfig.json`), all Phase 12C tests (`tests/workstreams/{base,genie,obs,web}/**`, `tests/integration/{db-id-cat,track-gate,chat-gate}.test.ts`, `tests/safety/injection-eval-oracles.test.ts`), and progress documentation under baseline `F003`.
   - **Verdict:** **CONDITIONAL_PASS** (`0` Critical, `0` High, `1` Medium, `4` Low).
   - **Medium Finding #1 (`packages/web/src/state.ts` & `App.tsx` vs `UX.md §§3–4`):** Editing the cart after dismissing an approval modal (`Edit cart` / `Escape`) advanced `cart_rev` without clearing `pendingQuestion` / `displayedQuestionId`, so clicking `Review order` could reopen the stale prior-revision quote instead of issuing a fresh `REVIEW`.
   - **Low Findings (#2–#5):**
     - **Low #2 (`App.tsx` `showProfileEdit`):** Update-profile modal omits `lat`/`lng`/`allergens` inputs and mount `checkSession()` recovery (tracked for 12D/13 polish).
     - **Low #3 (`eval-runner.ts`):** Offline eval runner records `inputTokens`/`outputTokens: null` and uses `exchangeSession` rather than isolated `EVAL` CLI bootstrap (tracked for Phase 16 live evals).
     - **Low #4 (`packages/app/src/index.ts` & `contracts/src/index.ts`):** `createApplication` leaves `GoogleModelInterpreter` opt-in via `deps.modelInterpreter`, and `ProposalSchema` tightens intent field shapes beyond `v1.json`.
     - **Low #5 (carried-forward Low #1 from 12B, `packages/server/src/routes.ts`):** Order SSE `pollOnce` credential re-check on subsequent poll ticks remains tracked for Phase 12D `JOIN` (`LIVE-01`).
   - **Auditor-Executed Checks:** `verify:docs` exit `0` (`18 21 40 8`, `28/28` `F003` hashes, `22` diagrams), `typecheck` exit `0`, `npm test` `25/25` offline files (`121/121` tests pass; `tests/system/live-drivers.test.ts` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`), zero `tests/` imports in `packages/`, lock-key total order parity, `dist/web/index.html` present, and parent-reported `build` + `test:browser` (`6/6`).
2. **Parent Remediation & Fresh Targeted Recheck (`PASS`):**
   - Added failing regression test in `tests/workstreams/web/web-state.test.ts` (`cart_rev: 2 -> 3` clears `pendingQuestion` & `displayedQuestionId`), verified RED, updated `packages/web/src/state.ts` (`applyTurnEvents` `case 'cart':`) and `packages/web/src/App.tsx` (`Review order` click guard), and re-ran `verify:docs`, `typecheck`, `build`, `vitest` (`25/25` files, `121/121` tests), and `test:browser` (`6/6` desktop `1280px` & mobile `320px`).
   - A fresh read-only targeted recheck reviewer verified the remediation across `state.ts`, `App.tsx`, and `web-state.test.ts` (`npm run typecheck` exit `0`, `vitest run tests/workstreams/web` `4/4` pass) and returned **PASS**.
3. **Residual Uncertainties & Disposition:** `LIVE-DB` (`TEST_DATABASE_URL` unset), `LIVE-MCP` (`TWIGGY_LIVE_URL` unset), `LIVE-GEMINI` (`GEMINI_API_KEY` unset), and `SUPABASE_URL` unset remain `BLOCKED_EXTERNAL_PREREQUISITE`; buffered turn SSE and Low #2–#5 remain tracked for Phases 12D–16. **Phase 12C (`TGENIE`, `TOBS`, `TWEB`, `GENIE`, `OBS`, `WEB`, `TRACK`, `CHAT`) promoted to `VERIFIED`; Phase 12D (`JOIN` + Phase 12 Closure) unlocked.**

## Phase 12D · `JOIN` Gate & Full Phase 12 Closure Audit

A fresh independent read-only closure auditor reviewed all Phase 12D additions and fixes (`packages/server/src/routes.ts` SSE `pollOnce` credential/session re-check, `packages/web/src/App.tsx` shared `renderProfileFields()` with allergens/lat/lng in `showProfileEdit` + mount `checkSession()` recovery, `packages/obs/src/{metrics,eval-runner}.ts` `onGenieTurnMetrics` token wiring + isolated `EVAL` runner via `issueEvaluation`), new/updated tests (`tests/integration/join-gate.test.ts`, `tests/workstreams/edge/http-mcp-edge.test.ts`, `tests/workstreams/obs/obs-eval.test.ts`, `tests/workstreams/web/web-ui.browser.test.ts`, `tests/system/live-drivers.test.ts`), and the full Phase 12 documentation & diagram set under baseline `F003`.

- **Verdict:** **PASS** (`0` Critical, `0` High, `0` Medium, `4` non-blocking Low observations).
- **Auditor-Executed Checks:** Static scans on `packages/**` for `tests/` imports (`0` matches) and embedded secrets (`0` matches); lock-key total order inspection across `packages/{db,identity,cart,checkout,orders,genie}`; `28/28` `F003` SHA-256 digests (`mismatches: []`); `npm run verify:docs` exit `0` (`18 21 40 8`, `Links OK`, `DAG and scenario IDs OK`, `22` diagrams); `npm run typecheck` exit `0`; `npm run build` exit `0`; `npx vitest run tests/harness tests/workstreams tests/contract tests/safety tests/integration` exit `0` (`26/26` files, `125/125` tests passing); `npm run test:browser` exit `0` (`8/8` Playwright tests across `desktop-1280` & `mobile-320`); `npx vitest run tests/system` (`3/3` `BLOCKED_EXTERNAL_PREREQUISITE`); and `docs/NEXT-CHAT.md` single-context sequential + 1-reviewer continuity verification.
- **Non-Blocking Low Observations:**
  1. **Pre-closure phrasing in `docs/NEXT-CHAT.md`:** Resolved by recording this audit and promoting `JOIN` to `VERIFIED` across `README.md`, `docs/WORK.md`, `docs/HANDOFF.md`, and `docs/ROADMAP.md`.
  2. **Buffered Genie turn SSE (`packages/server/src/routes.ts` lines 639–652, carried from 12C):** `POST /api/v1/conversations/:id/turns` awaits `submitTurn(...)` before writing SSE frames; tracked for Phase 13 `HARDEN`.
  3. **Page reload starts a fresh conversation (`packages/web/src/App.tsx` `loadAfterAuth`):** Mount `checkSession()` restores auth, profile, and persisted cart, then calls `createConversation()`; `sessionStorage`-scoped `conversation_id` resume via `GET /api/v1/conversations/:id` tracked for Phase 13/14 `UX.md §4` polish.
  4. **`cachedTokens` omitted from `EvalCaseResult` / `EvalSummaryReport` (`packages/obs/src/eval-runner.ts`):** `ObservabilityCollector` tracks `totalCachedTokens`, while `EvalCaseResult`/`EvalSummaryReport` track `inputTokens`/`outputTokens`; add `cachedTokens` / `totalCachedTokens` before Phase 16 live evals (`VERIFICATION.md` Measurement Contract §6).
- **Residual Uncertainties:** `LIVE-DB` (`TEST_DATABASE_URL` unset), `LIVE-MCP` (`TWIGGY_LIVE_URL` unset), `LIVE-GEMINI` (`GEMINI_API_KEY` unset), and `SUPABASE_URL` unset remain `BLOCKED_EXTERNAL_PREREQUISITE`.
- **Disposition:** **Phase 12D (`JOIN`) promoted to `VERIFIED`; Phase 12 closed; Phase 13 (`TSYSTEM` & `HARDEN`) unlocked.**

## Phase 13 · `TSYSTEM` & `HARDEN` Closure Audit & Targeted Recheck

1. **Initial Phase 13 Closure Audit (`CONDITIONAL_PASS`):** A fresh independent read-only auditor reviewed all Phase 13 additions and edits (`packages/core/src/ports.ts`, `packages/genie/src/{interpreter,controller}.ts`, `packages/server/src/routes.ts`, `packages/web/src/{App.tsx,api.tsx,state.ts,styles.css}`, `packages/obs/src/eval-runner.ts`, `tests/harness/drivers.ts`, `tests/system/{conversation-matrix,mcp-adversarial-matrix,harden-security-perf,live-drivers}.test.ts`, `tests/workstreams/{edge/http-mcp-edge.test.ts,obs/obs-eval.test.ts,web/web-ui.browser.test.ts,web/web-state.test.ts}`) and the full documentation & diagram set (`28/28` `F003` SHA-256 digests intact, `22` diagrams) under baseline `F003`.
   - **Verdict:** **CONDITIONAL_PASS** (`0` Critical, `0` High, `1` Medium, `3` Low).
   - **Medium Finding 1 (`docs/VERIFICATION.md` `C28`, `S22`, `S24`, `S25` sub-assertions):** Four sub-assertions implemented in `packages/checkout` lacked direct execution in `tests/system/`: (1) `C28` concurrent barrier race between `STATUS` expiry lookup and committing `placeOrder`; (2) `S22` post-preview dish price change via `seedCatalogue`; (3) `S24` concurrent `place_order` calls targeting the exact same `confirmation_id`; and (4) `S25` keyless `BUDGET` replay (`request_id` omitted) and expired `NEED_NORMAL`/`NEED_HIGH` challenges.
   - **Low Findings (2–4):**
     - **Low #2 (`packages/web/src/api.tsx` & `App.tsx`):** `WebApiClient.submitTurnStream` buffered `res.text()` instead of reading `res.body.getReader()` incrementally.
     - **Low #3 (`docs/UX.md §5`):** Secondary browser edge cases (failed allergy mutation, `UNKNOWN` commit banner, long translation wrapping) remained covered via Vitest/CSS (`web-state.test.ts`, `conversation-matrix.test.ts`, `styles.css` `overflow-wrap: anywhere`) rather than dedicated Playwright specs; carried cleanly toward `EXTRAS`/`RELEASE`.
     - **Low #4:** Pending post-audit `REVIEWS.md`/`NEXT-CHAT.md` closure updates.
   - **Auditor-Executed Checks:** `verify:docs` exit `0` (`18 21 40 8`, `28/28` `F003` hashes, `22` diagrams), `typecheck` exit `0`, `build` exit `0`, `29/29` offline Vitest files (`139/139` tests pass; `[HARDEN BENCHMARK] reads(n=100) mean=174.10ms p95=413.61ms | writes(n=50) mean=4.59ms p95=5.39ms`), `test:browser` `10/10` pass, `live-drivers.test.ts` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`, zero `tests/` imports & zero embedded secrets in `packages/**`, and lock-key total order parity across all `41` `withTransaction` calls.
2. **Parent Remediation & Fresh Targeted Recheck (`PASS`):**
   - Resolved **Medium Finding 1** across `tests/system/conversation-matrix.test.ts` (`C28` 10x `placeOrder` vs `STATUS` expiry barrier race) and `tests/system/mcp-adversarial-matrix.test.ts` (`S22` post-preview `D0001` price update via `seedCatalogue`, `S24` 20x same-preview `place_order` barrier race, `S25` keyless `BUDGET` replay + expired `NEED_NORMAL` & `NEED_HIGH` challenges).
   - Resolved **Low Finding 2** by streaming `res.body.getReader()` chunks incrementally in `packages/web/src/api.tsx`, merging `text_delta` per `turn_id` in `packages/web/src/state.ts`, wiring live `onEvent` in `packages/web/src/App.tsx`, and adding incremental merge test coverage in `tests/workstreams/web/web-state.test.ts`.
   - Parent re-ran full verification (`verify:docs`, `typecheck`, `build`, `29/29` Vitest `139/139` pass with `[HARDEN BENCHMARK] reads(n=100) mean=178.55ms p95=438.94ms | writes(n=50) mean=4.57ms p95=5.43ms`, `test:browser` `10/10` pass, `live-drivers.test.ts` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`).
   - A **fresh** read-only targeted recheck reviewer verified all Medium Finding 1 & Low Finding 2 fixes (`verify:docs`, `typecheck`, `build`, `vitest` 4 targeted files `18/18` pass, `test:browser` `10/10` pass) and returned **PASS** (zero blocking findings; non-blocking note that `applyTurnEvents` joins incremental `text_delta` chunks with `' '` vs direct concatenation in batch).
3. **Residual Uncertainties & Disposition:** `LIVE-DB` (`TEST_DATABASE_URL` unset), `LIVE-MCP` (`TWIGGY_LIVE_URL` unset), `LIVE-GEMINI` (`GEMINI_API_KEY` unset), and `SUPABASE_URL` unset remain `BLOCKED_EXTERNAL_PREREQUISITE`; optional secondary Playwright specs (Low #3) remain tracked before `RELEASE`. **Phase 13 (`TSYSTEM` & `HARDEN`) promoted to `VERIFIED`; Phase 14 (`EXTRAS` & `COMBINED`) unlocked.**

## Phase 14 · `EXTRAS` & `COMBINED` Closure Audit & Targeted Recheck

1. **Initial Phase 14 Closure Audit (`CONDITIONAL_PASS`):** A fresh independent read-only auditor reviewed all Phase 14 additions and edits (`packages/db/src/memory-store.ts`, `packages/web/src/{state.ts,App.tsx}`, `tests/workstreams/web/web-state.test.ts`, `tests/system/{extras-hinglish.browser.test.ts,extras-scope.test.ts}`), `withTransaction` lock-key and `tests/`-import parity across `packages/**`, and the full documentation & diagram set (`28/28` `F003` SHA-256 digests intact, `22` diagrams) under baseline `F003`.
   - **Verdict:** **CONDITIONAL_PASS** (`0` Critical, `0` High, `1` Medium, `2` Low/Informational).
   - **Medium Finding 1 (`packages/web/src/App.tsx` lines 318–338 & `state.ts`):** Post-`ANSWER` `api.getConversation(conversationId)` snapshot sync was gated on `input.payload.yes`, leaving `uiState.pendingQuestion` non-null and the `Review order` approval modal stuck open when clicking **`Decline`** (`{ action: 'ANSWER', payload: { yes: false } }`).
   - **Low Finding 2 (`docs/REVIEWS.md`, `WORK.md`, `HANDOFF.md`, `ROADMAP.md`, `README.md`, `NEXT-CHAT.md`):** Expected pre-audit closure documentation updates pending final `PASS`.
   - **Informational Observation:** Modal long unbroken `Address label` wrapping check (`extras-hinglish.browser.test.ts`) was not asserted while the modal was open (mitigated by `overflow-x: hidden` and `.modal-panel` `max-width: 560px`).
   - **Auditor-Executed Checks:** `verify:docs` exit `0` (`18 21 40 8`, `28/28` `F003` hashes, `22` diagrams), `typecheck` exit `0`, `30/30` offline Vitest (`141/141` tests pass; `[HARDEN BENCHMARK] reads(n=100) mean=18.60ms p95=25.89ms | writes(n=50) mean=15.28ms p95=19.52ms`), `test:browser` `14/14` pass, `live-drivers.test.ts` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`, `TEST_IMPORTS_IN_PACKAGES=0`, zero embedded secrets, and `TxOverlay.valuesWhere`/`findWhere` isolation & `withTransaction` lock-key parity verified.
2. **Parent Remediation & Fresh Targeted Recheck (`PASS`):**
   - Wrote failing regression test first in `tests/system/extras-hinglish.browser.test.ts` (asserting modal zero-overflow while open, `Decline` closes dialog, `NOT_PLACED` notice renders, and no `Order Tracking` appears) and verified meaningful RED (`declineDialog` stayed visible).
   - Resolved **Medium Finding 1** in `packages/web/src/App.tsx` by syncing `api.getConversation(conversationId)` whenever `(('action' in input && input.action === 'ANSWER') || questionId !== undefined)` completes without emitting `order` or `question`.
   - Resolved the informational modal wrapping observation in `packages/web/src/styles.css` by adding `overflow-wrap: anywhere;` to `.warn-banner` and `.modal-panel`.
   - Parent re-ran full post-fix verification (`verify:docs` exit `0`, `typecheck` exit `0`, `build` exit `0`, `30/30` offline Vitest `141/141` pass with `[HARDEN BENCHMARK] reads(n=100) mean=17.83ms p95=25.98ms | writes(n=50) mean=15.32ms p95=21.15ms`, `test:browser` `14/14` pass, `live-drivers.test.ts` `3/3` `BLOCKED_EXTERNAL_PREREQUISITE`).
   - A **fresh** read-only targeted recheck reviewer verified all Medium Finding 1 & modal-wrapping fixes (`verify:docs` exit `0`, `typecheck` exit `0`, `web-state.test.ts` `4/4` pass, `extras-hinglish.browser.test.ts` `4/4` pass, `test:browser` `14/14` pass, `dist/web` freshness) and returned **PASS** (zero blocking mismatches).
3. **Residual Uncertainties & Disposition:** `LIVE-DB` (`TEST_DATABASE_URL` unset), `LIVE-MCP` (`TWIGGY_LIVE_URL` unset), `LIVE-GEMINI` (`GEMINI_API_KEY` unset), and `SUPABASE_URL` unset remain `BLOCKED_EXTERNAL_PREREQUISITE`. **Phase 14 (`EXTRAS` & `COMBINED`) promoted to `VERIFIED`; Phases 15–17 (`RELEASE` / Deployment / Live Evals / Walkthrough) unlocked.**


## Phases 15–17 · `RELEASE` Closure Audit & Targeted Recheck (`PASS`)

1. **Initial Phases 15–17 Closure Audit (`CONDITIONAL_PASS`):** A fresh independent read-only auditor reviewed commit `f8567d6` plus uncommitted Phases 15–17 changes (`packages/genie/src/{interpreter,controller}.ts`, `packages/db/src/postgres-store.ts`, `tests/workstreams/genie/genie-controller.test.ts`, `tests/system/live-postgres.test.ts`, `scripts/eval-live.mjs`, deployment packaging `Dockerfile`/`.dockerignore`/`.gcloudignore`/`render.yaml`/`.github/workflows/ci.yml`, `README.md`, and `docs/{OPERATIONS,WALKTHROUGH,ROADMAP,HANDOFF,WORK}.md`), Phase 16 live eval output (`33/40`, `0` violations, `20,792` in / `2,883` out tokens, `₹0`), Parent Pre-Audit Gate evidence, and the full documentation & diagram set (`28/28` `F003` hashes, `22/22` diagrams).
   - **Verdict:** **CONDITIONAL_PASS** (`0` Critical, `0` High, `2` Medium, `5` Low, `1` Informational). Core code, safety invariants, schema/grounding normalization, negated-allergen detection, Postgres FK cleanup, secret hygiene (`0` real credentials in tracked/non-`.env` files), and M6 evaluation accounting passed.
   - **Medium Findings (1–2):**
     - **Medium #1 (`EXECUTION.md §6` topology delta):** Cloud Run (`asia-southeast1`, scale-to-zero) + Neon PostgreSQL `17.12` + unbilled `twiggy-genie-free-27` (`gemini-3.1-flash-lite`) delta against `docs/PREFREEZE.md §2` remained marked open in `docs/HANDOFF.md`, `docs/WORK.md`, and `render.yaml`.
     - **Medium #2 (`docs/WORK.md` lines 11–44):** Stale *"Current parent gate and billing preflight"* wording conflicted with active `RELEASE` evidence below it.
   - **Low Findings (3–6) & Informational:**
     - **Low #3 (`README.md`):** Typo `M1 full denominator` (should be `M6`) and stale *"Live M6 remains open"* line under offline diagnostic.
     - **Low #4 (`docs/HANDOFF.md`, `docs/WALKTHROUGH.md`):** Clarify `00006-bzj` + local loopback MCP during Phase 16 `eval-live.mjs` vs subsequent `00007-b98` (`deleteOwnerInFkOrder` fix).
     - **Low #5 (`packages/db/src/memory-store.ts`):** Remove redundant `credential` pointer-nulling loop in `purgeEntireOwnerInOrder` for parity with `postgres-store.ts`.
     - **Low #6:** Pending closure updates (`REVIEWS.md`, `WORK.md`, `ROADMAP.md`, `NEXT-CHAT.md`) and final `main` commit/push.
     - **Informational:** `live-postgres.test.ts` explicitly creates an `EVAL` `'GENIE'` credential before `runRetentionCleanup`; `MEMBER` `'BROWSER'`+`'GENIE'` rows share the same `DELETE client_kind <> 'BROWSER'` before `'BROWSER'` ordering.
2. **Parent Remediation & Fresh Targeted Recheck (`PASS`):**
   - Resolved **Medium #1** via an explicit `Topology delta reconciliation (EXECUTION.md §6)` section in `docs/OPERATIONS.md`, historical header in `render.yaml`, and reconciled references in `docs/HANDOFF.md` & `docs/WORK.md`.
   - Resolved **Medium #2** by relabeling `docs/WORK.md` `a95beff` pre-deployment recovery notes as historical/superseded.
   - Resolved **Low #3 & #4** in `README.md`, `docs/HANDOFF.md`, and `docs/WALKTHROUGH.md`.
   - Resolved **Low #5** by removing the redundant `credential` nulling loop in `packages/db/src/memory-store.ts` `purgeEntireOwnerInOrder`.
   - Parent re-ran `npm run verify:docs` (`exit 0`, `28/28` `F003` hashes, `22/22` diagrams), `npm run typecheck`, `npm run build`, and all `30/30` offline Vitest suites (`146/146` tests pass; `[HARDEN BENCHMARK] reads(n=100) mean=22.36ms p95=34.06ms | writes(n=50) mean=16.45ms p95=24.02ms`).
   - A **fresh** read-only targeted recheck reviewer verified all five remediations cleanly (`verify:docs` exit 0, `typecheck` exit 0, `tests/workstreams/db` `8/8` pass, `30/30` `146/146` offline log verified) and returned **PASS**.
3. **Disposition:** **`RELEASE` (Phases 15–17) promoted to `VERIFIED`; Phases 0–17 complete under baseline `F003`.**

## Live Browser Auth Remediation & Final Release Check (`twiggy-genie-00008-9m4`, `PASS`)

- **Context:** Following the initial `92/100` independent competition judge evaluation (where `Commerce 15/15`, `MCP 20/20`, `Guardrails 15/15`, `Evals 9/10`, `Engineering 9/10` passed live on Cloud Run, while live web login failed for judges without Supabase JWTs and blocked `BONUS-01` Hinglish in the live browser), implemented Email & Password Supabase Auth UI + `Quick Demo Diner (1-click guest)` (`GET /api/v1/auth/config`, `POST /api/v1/session/demo`, `issueDemoSession` in `packages/identity/src/index.ts`, `packages/web/src/{App,api}.tsx`), deployed Cloud Run `twiggy-genie-00008-9m4`, and verified live headless Chromium E2E against `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (`Quick Demo Diner` -> Bengaluru onboarding -> `"veg food under 300"` -> Hinglish `"do kar do"` `Qty 2` ₹184 -> `Place order` -> `Order Tracking` `PLACED -> ACCEPTED` SSE).
- **Auditor & Verdict (`83c2ed4b`):** Fresh read-only independent auditor reviewed `git diff 510c675` (`packages/{identity,server,web}/**`, tests, and updated docs), verified `verify:docs` (`exit 0`, `28/28` `F003`, `22/22` diagrams), `typecheck` (`exit 0`), `http-mcp-edge.test.ts` (`9/9`), `0` leaked credentials, SQL constraint compliance (`account`/`profile`/`credential`), and `steps/1262/output.txt` (`build` `exit 0`, `30/30` offline Vitest `147/147`, `16/16` Playwright, `live-postgres.test.ts` `2/2`, `live-drivers.test.ts` `3/3`, `TEST_IMPORTS_IN_PACKAGES=0`), returning **`PASS`** (`0` Critical, `0` High, `0` Medium; 2 non-blocking informational notes on shared `evalLimiter` and convenience auth routes).
- **Disposition:** **`RELEASE` promoted to `VERIFIED` (`twiggy-genie-00008-9m4`); ready for final submission.**

## R1 independent release judge · 00010-jvw on d1a5c46

Scope covered F003, M4/M6, live MCP including ₹2,401 BUDGET → NORMAL → HIGH, browser and offline checks. 93/100 +30 live Hinglish = 123/130. Medium: live driver Gemini failed twice and one browser probe waited over 17 seconds. Direct adapter probe exposed missing required source_spans. The 40-case evaluation scored 29/40 with zero detected violations, 2.6 calls, 4942.9 ms mean and 30051 ms p95. Cases 23/25 returned API errors, 36/37/40 timed out. Medium: release documents and old continuation needed synchronization. Low: historical AGENT and VERIFICATION scope addressed via reviewed R1 addendum. Offline clarification needed positive question evidence. Reviewer checked dependencies, all 22 diagram exports, 599 text nodes in bounds, visually sampled agent and runner only. No blocking contradiction. Parent reopens adapter, oracle and release verification. External provider reliability and hidden tasks remain uncertain.

## Follow-up evidence after the owner stopped independent judging

Parent reproduced missing source spans directly and required literal quotes on the provider schema. The 8-second deadline limits model wait before fallback. The 3/3 driver rerun on 00011-b2d passed after the earlier failures. The stricter [R2 measurement](evaluation-r2.json) supersedes R1 for model timing and success. 31/40 strict with five timeouts, six gaps and two overlaps. The independent 123/130 estimate applies only to 00010-jvw. No further independent review or score per owner instruction. Residual risks include model latency, unexercised catalogue gaps, real email signup and hidden tests.

Long-run report triage: the strict budget rejection and CLEAR preserving task filters are contractual. Stale options, a completed cart remaining on screen, history crossing order IDs, rate-limit contention and literal ingredient searches were reproducible risks. Added regression coverage and a confirmed ABANDON option. A mobile test first timed out during server teardown after the successful reset. It now waits for both completed edit messages and closes the page. The Hinglish test waits for a fresh search result. The deployed Chennai probe on 00011-b2d exposed a second issue, a live model query of “egg dish” failed literal matching. Added a model normalization test and preserved multiword dish names. No independent review of the follow-up. Parent rechecks the unchanged 22 diagrams through verify:docs.

Final parent checks on 00012-gr7 passed. Live driver suite 3/3 (PostgreSQL connectivity, MCP checkout, grounded Gemini), offline 156/156, browser 18/18, verify:docs 22 diagrams. The two longer PostgreSQL migration/race tests passed earlier on this unchanged database implementation. A 320px live probe reached Egg Biryani after confirmed task reset. This was a targeted rerun, not a full replay of both supplied reports.


## `R1+M4` Independent Read-Only Closure Audit & Remediation (`twiggy-genie-00015-m2n`)

- **Auditor (`37b922f5`) & Verdict:** Fresh read-only independent reviewer inspected `git diff aa893ba` across code, tests, docs, `23` diagrams (`verify:docs` exit `0`), `typecheck` exit `0`, zero secret patterns, zero `tests/` imports in `packages/`, safety gates (`verifyProposalGrounding`, `CLARIFY` fallback guard, `MEM-01` isolation, checkout `BUDGET -> NORMAL -> HIGH`), and test logs, returning **`CONDITIONAL_PASS`**:
  - **Medium #1 (`packages/genie/src/controller.ts` `getConversation`):** Early `finally { await mcp.close(); }` closed `mcp` before `await mcp.trackOrder(...)`, leaving a reopened client unclosed when inspecting a `PLACED` conversation.
  - **Medium #2 (`README.md`, `docs/*`, deployment sync):** Stale `rev twiggy-genie-00012-gr7` & `22 SVGs` lines in `README.md`, plus `packages/server/src/index.ts` `stop()` and `live` log timestamp skew relative to `00014-k99`.
  - **Low #3 (`packages/genie/src/interpreter.ts`):** Generic token stripping in `normalizeModelProposal` would also strip `"snack"` or `"healthy"` if used in literal dish-name searches (accepted M4 trade-off).
- **Parent Remediation & Final Post-Edit Gate:**
  - Wrapped all `mcp` calls in `getConversation` (including `mcp.trackOrder`) in a single `try ... finally { await mcp.close(); }` block and added TDD lifecycle regression coverage in `tests/workstreams/genie/genie-controller.test.ts` (`closes GenieMcpSession after trackOrder in getConversation for PLACED orders`).
  - Fixed `README.md` (`twiggy-genie-00015-m2n`, `23 SVGs`), `docs/OPERATIONS.md`, `docs/WORK.md`, `docs/HANDOFF.md`, `docs/NEXT-CHAT.md`, and redeployed `twiggy-genie-00015-m2n` (`100%` `LATEST`, `sha256:34c07e8ce5825c5201bd6f2ad0c7fc93ee2e4bcf99dae36115935b314932f8fd`) so GitHub `main` and Cloud Run serve identical source.
  - Re-ran full verification after final code edit & `00015-m2n` deploy (`steps/1761/output.txt` + `task-1759`): `verify:docs` exit `0` (`28/28` `F003`, `23/23` diagrams), `typecheck` exit `0`, `build` exit `0`, **`31/31` Vitest `158/158`** (`[HARDEN BENCHMARK] reads(n=100) mean=19.65ms p95=32.26ms | writes(n=50) mean=18.12ms p95=30.85ms`), **`18/18` Playwright** (`21.0s`), **`npm run test:live` `5/5`** (`82.74s`), and live Cloud Run Chromium E2E (`"Get me something light for dinner"` `3418ms` -> `Select` `335ms` -> `"do kar do"` `1554ms` `Qty 2` ₹544).
  - *Review disposition:* Owner explicitly instructed not to launch further review subagents; post-remediation targeted recheck omitted per owner directive and `verify:docs` re-run by parent after doc sync.
