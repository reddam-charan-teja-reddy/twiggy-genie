# Next Conversation Continuation Prompt (Phases 15–17 · `RELEASE`, Deployment, Live Evals & Walkthrough)

Copy and paste the prompt below to start the next conversation cleanly with zero prior chat history:

```markdown
# TWIGGY GENIE — PHASES 15–17 CONTINUATION PROMPT
## Single-Context Sequential Execution (`RELEASE`, Live DB/MCP/Gemini Verification, 40-Case Evals & Walkthrough)

You are continuing development of the **Twiggy Genie** project (India AI Open Round 2, AI Engineer Build) in a fresh conversation without access to prior chat history. The workspace is the sole authoritative project memory.

## 1. Execution & Prompt-Cache Policy (Mandatory for Phase 15+)
- **Do NOT spawn implementation or test-authoring subagents.** Execute all remaining setup, live verification, evaluation runs, documentation (`OPERATIONS.md`, `WALKTHROUGH.md`, `README.md`), and any defect fixes (`RED -> minimum fix -> GREEN`) **sequentially inside this single warm main conversation** to maximize prompt-cache hits and avoid cold-context re-reads (`docs/PHASE-12.md §6`).
- **Keep subagents strictly for:**
  1. **One fresh, read-only independent closure reviewer subagent** at phase/release closure covering the full implementation, live/offline evidence, and documentation set (`AGENTS.md`), spawning a recheck subagent *only* if a blocking mismatch is found.
  2. *(Optional exception only if needed)* A scoped browser/Playwright debug run *only* if verbose DOM/log output would bloat the main cached context.
- **Carry-forward requirement:** Preserve this exact single-context sequential + 1-reviewer policy in every future `docs/NEXT-CHAT.md`.

## 2. Mandatory Conversation-Start Orientation
Read once at start before editing code (do NOT read raw 3,825-line `docs/contracts/v1.json` or full `docs/CASEBOOK.md`; use `Select-String` + targeted `StartLine`/`EndLine` slices for design docs):
1. `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/WORK.md`, `docs/PHASE-12.md` (`§6` single-context cache protocol), `docs/ROADMAP.md`
2. `docs/EXECUTION.md` (42-node/65-edge dependency DAG, `RELEASE` gate, §6 baseline revision rules)
3. Targeted slices of `docs/PREFREEZE.md` (₹4,000 spend ceiling, Render/Supabase/Gemini envelopes, quotas, cleanup), `docs/VERIFICATION.md` (M1–M6 metrics, isolated Genie runner), `docs/DELIVERY.md` (deliverables & walkthrough expectations), and `docs/REVIEWS.md` (Phase 14 closure notes).

Reconcile live workspace state first with one compound command:
`npm run verify:docs; npm run typecheck; npm run build; npx vitest run tests/harness tests/workstreams tests/contract tests/safety tests/integration tests/system/conversation-matrix.test.ts tests/system/mcp-adversarial-matrix.test.ts tests/system/harden-security-perf.test.ts tests/system/extras-scope.test.ts; npm run test:browser; npx vitest run tests/system/live-drivers.test.ts`

## 3. Verified Current State (Phase 14 Complete & Closed)
- **Active Baseline:** `F003` (`docs/baselines/F003.md`, `ISSUED`; `F001` & `F002` preserved immutably; `28/28` SHA-256 digests verified).
- **Revision:** `N/A` (pre-repo workspace snapshot; public GitHub repo created after brief unlock).
- **Phases 0–14 Completed & Independently Verified (`VERIFIED`):**
  - `GREADY` (`HARNESS` `12/12`, `DEPENDENCY-AUDIT.md` `0` advisories).
  - Phase 12 (`BASE`–`WEB`, `READ`–`JOIN`), Phase 13 (`TSYSTEM` `C01`–`C30` & `S01`–`S30` + `HARDEN`), and Phase 14 (`EXTRAS` + `COMBINED`):
    - `tests/system/extras-hinglish.browser.test.ts` (`4/4` Playwright across `desktop-1280` & `mobile-320`): `BONUS-01` Hinglish live browser E2E (`HI-01`–`HI-06` + failure/safety parity) and secondary `UX.md §5` checks (failed allergy banner, `Decline` modal close + `NOT_PLACED`, live `UNKNOWN` -> `Check status` -> `NOT_PLACED` -> fresh placement, modal/chat long text wrapping without overflow).
    - `tests/system/extras-scope.test.ts` (`2/2`): verified `BONUS-02`..`04` & `MEM-01` remain cleanly excluded per `PREFREEZE.md`.
    - `packages/db/src/memory-store.ts` (`TxOverlay.valuesWhere`/`findWhere` read-cloning fix), `packages/web/src/state.ts` (`appendDeltaText` batch/incremental `text_delta` parity), `packages/web/src/App.tsx` (post-`ANSWER` / `questionId` snapshot sync for `Decline` & live `UNKNOWN`), and `packages/web/src/styles.css` (`overflow-wrap: anywhere` on `.warn-banner` & `.modal-panel`).
  - **Total verified offline suite:** **`141/141` Vitest tests passing across `30/30` files** (`[HARDEN BENCHMARK] reads(n=100) mean=17.83ms p95=25.98ms | writes(n=50) mean=15.32ms p95=21.15ms`) + **`14/14` Playwright browser tests passing** across `desktop-1280` & `mobile-320`.
- **Blocked External Prerequisites (`BLOCKED_EXTERNAL_PREREQUISITE` — do NOT fabricate or activate paid billing without explicit owner approval):**
  - `TEST_DATABASE_URL` unset (no local Postgres 17 daemon) -> `LIVE-DB` blocked.
  - `TWIGGY_LIVE_URL` unset (no deployed/running public service) -> `LIVE-MCP` remote host blocked.
  - `GEMINI_API_KEY` & `SUPABASE_URL` unset -> deferred per owner (`₹4,000` ceiling; do NOT activate paid billing).

## 4. Phases 15–17 Sequential Plan (`RELEASE`, Live Verification & Submission Prep)
1. **Check External Prerequisites Before Any Live Run:**
   - Ask the user which external credentials/environments are now provisioned (`TEST_DATABASE_URL` for PostgreSQL 17, `SUPABASE_URL` + `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, Render deployment / `TWIGGY_LIVE_URL`, public GitHub repo URL). Never fabricate live runs or activate paid billing autonomously.
2. **Phase 15 (`RELEASE` Deployment & Live Driver Verification):**
   - When `TEST_DATABASE_URL` is available: run `PostgresDatabaseStore` migrations (`001_initial_schema.sql`, `002_indexes.sql`), seed, FK-safe cleanup, and `LIVE-DB` (`tests/system/live-drivers.test.ts` + DB race tests against real Postgres 17).
   - When `TWIGGY_LIVE_URL` & `SUPABASE_URL` are available: verify `LIVE-MCP` (`2025-11-25` remote client), HTTPS/TLS, `/api/eval/token` `no-store`, streaming SSE, log redaction, and rollback procedure; document verified steps in `docs/OPERATIONS.md`.
3. **Phase 16 (Live 40-Case Evals & Release Metrics):**
   - When `GEMINI_API_KEY` is verified (respecting AI Studio RPM/TPM/daily quotas and the `₹4,000` total budget ledger in `packages/obs` / `PREFREEZE.md`): run all 40 official cases (25-case priority batch first if quota-limited), record actual token burn, cost ledger, strict success rate, product outcomes, constraint violations, average tool calls, and p95 latency in `README.md` without altering historical offline records.
4. **Phase 17 (`WALKTHROUGH.md` & Final Independent Release Audit):**
   - Author `docs/WALKTHROUGH.md` preserving one genuine failure trace, root cause, fix, and rerun, plus safe checkout, unsafe refusal, and ambiguous Hinglish/English clarification flows.
   - Run the Parent Pre-Audit Gate (`verify:docs`, `typecheck`, `build`, full Vitest, `test:browser`, `live-drivers.test.ts`, zero `tests/` imports in `packages/**`), invoke **one** fresh read-only independent closure reviewer subagent (`AGENTS.md`), remediate any findings, record the audit in `docs/REVIEWS.md`, and update `docs/WORK.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, `README.md`, and `docs/NEXT-CHAT.md`.
```
