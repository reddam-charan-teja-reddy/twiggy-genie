# Next Conversation Continuation Prompt (Phases 0–17 Verified · Maintenance & Demo Verification)

Copy and paste the prompt below to start any follow-up conversation cleanly with zero prior chat history:

```markdown
# TWIGGY GENIE — POST-RELEASE CONTINUATION PROMPT
## Single-Context Sequential Execution (Demo Rehearsal, Maintenance & Verification)

You are continuing work on **Twiggy Genie** (India AI Open Round 2, AI Engineer Build) in a fresh conversation without access to prior chat history. The workspace is the sole authoritative project memory.

## 1. Execution & Prompt-Cache Policy (Mandatory)
- **Do NOT spawn implementation or test-authoring subagents.** Execute any further verification, demo rehearsal, or targeted defect fixes (`RED -> minimum fix -> GREEN`) **sequentially inside this single warm main conversation** to maximize prompt-cache hits and avoid cold-context re-reads (`docs/PHASE-12.md §6`).
- **Keep subagents strictly for:**
  1. **One fresh, read-only independent closure reviewer subagent** after any substantive change (`AGENTS.md`), spawning a recheck subagent *only* if a blocking mismatch is found.
  2. *(Optional exception only if needed)* A scoped browser/Playwright debug run *only* if verbose DOM/log output would bloat the main cached context.
- **Carry-forward requirement:** Preserve this exact single-context sequential + 1-reviewer policy in any future `docs/NEXT-CHAT.md`.
- **Google Cloud CLI (`gcloud`) Guardrails:** Follow the `google-cloud-developer` plugin (`gcloud` and `cloud-run-basics` rules): validate leaf syntax via `gcloud help <leaf_command>`, pass `--configuration=twiggy-genie --project=project-0e1550ca-a541-4456-b73 --quiet` (never touch `default` or `gen-lang-client-0821936526`), include attribution, keep `.env` gitignored, and never commit or print secrets.

## 2. Mandatory Conversation-Start Orientation
Read once at start before editing code (do NOT read raw 3,825-line `docs/contracts/v1.json` or full `docs/CASEBOOK.md`):
1. `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/WORK.md`, `docs/PHASE-12.md` (`§6`), `docs/ROADMAP.md`
2. `docs/OPERATIONS.md`, `docs/WALKTHROUGH.md`, `docs/REVIEWS.md`, `docs/EXECUTION.md` (`§6`)

Reconcile live workspace state first with clean offline checks (no live `.env` vars exported during offline runs):
`npm run verify:docs; npm run typecheck; npm run build; npx vitest run tests/harness tests/workstreams tests/contract tests/safety tests/integration tests/system/conversation-matrix.test.ts tests/system/mcp-adversarial-matrix.test.ts tests/system/harden-security-perf.test.ts tests/system/extras-scope.test.ts; npm run test:browser`

To run live suites cleanly, load `.env` in an isolated step and run sequentially:
`npx vitest run tests/system/live-postgres.test.ts; npx vitest run tests/system/live-drivers.test.ts`

## 3. Verified Release State (Phases 0–17 Closed & `VERIFIED`)
- **Active Baseline:** `F003` (`docs/baselines/F003.md`; `F001` & `F002` preserved immutably; `28/28` SHA-256 digests and `22/22` diagrams verified).
- **Public GitHub Repo:** `https://github.com/reddam-charan-teja-reddy/twiggy-genie` (`main`).
- **Live Cloud Run Service (`project-0e1550ca-a541-4456-b73`, `asia-southeast1`):**
  - URL: `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (revision `twiggy-genie-00008-9m4`, zero-cost `--min-instances=0 --max-instances=1`, `--no-invoker-iam-check`; supports Email/Password Supabase Auth + 1-click `Quick Demo Diner (1-click guest)` via `POST /api/v1/session/demo` + live Chromium verified).
  - `LIVE-DB`: Neon PostgreSQL `17.12` (`twiggy_genie`) verified (`live-postgres.test.ts` `2/2`, `live-drivers.test.ts` `LIVE-DB`).
  - `LIVE-MCP`: Remote `2025-11-25` MCP checkout + `Origin` `200`/`403` guard + HTTPS SSE verified (`GFE` reserves `/healthz` externally; use `GET /` and `POST /api/eval/token`).
  - `LIVE-GEMINI`: `$0` Free Tier `gemini-3.1-flash-lite` in unbilled GCP project `twiggy-genie-free-27` (`live-drivers.test.ts` `3/3`; Phase 16 40-case `scripts/eval-live.mjs`: `33/40` strict successes, `0` violations, `2.375` avg tools, `2110.55 ms` mean / `2887 ms` p95 latency, `20,792` in / `2,883` out tokens, `₹0` billed cost).
- **Gitignored `.env`:** Contains runtime `DATABASE_URL`, `TEST_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, and `TWIGGY_LIVE_URL`.
```
