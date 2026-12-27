# Next Conversation Continuation Prompt (Phases 16–17 · Live Gemini Evals, Walkthrough & Final Audit)

Copy and paste the prompt below to start the next conversation cleanly with zero prior chat history:

```markdown
# TWIGGY GENIE — PHASES 16–17 CONTINUATION PROMPT
## Single-Context Sequential Execution (`LIVE-GEMINI`, 40-Case Live Evals, `WALKTHROUGH.md` & Final Closure Audit)

You are continuing development of the **Twiggy Genie** project (India AI Open Round 2, AI Engineer Build) in a fresh conversation without access to prior chat history. The workspace is the sole authoritative project memory.

## 1. Execution & Prompt-Cache Policy (Mandatory)
- **Do NOT spawn implementation or test-authoring subagents.** Execute all remaining live verification, evaluation runs, documentation (`docs/WALKTHROUGH.md`, `README.md`, `docs/OPERATIONS.md`), and any defect fixes (`RED -> minimum fix -> GREEN`) **sequentially inside this single warm main conversation** to maximize prompt-cache hits and avoid cold-context re-reads (`docs/PHASE-12.md §6`).
- **Keep subagents strictly for:**
  1. **One fresh, read-only independent closure reviewer subagent** at Phase 15–17 / Release closure covering the full implementation, live/offline evidence, and documentation set (`AGENTS.md`), spawning a recheck subagent *only* if a blocking mismatch is found.
  2. *(Optional exception only if needed)* A scoped browser/Playwright debug run *only* if verbose DOM/log output would bloat the main cached context.
- **Carry-forward requirement:** Preserve this exact single-context sequential + 1-reviewer policy in any future `docs/NEXT-CHAT.md`.
- **Google Cloud CLI (`gcloud`) Guardrails:** Follow the `google-cloud-developer` plugin (`gcloud` and `cloud-run-basics` rules): validate leaf syntax via `gcloud help <leaf_command>`, pass `--configuration=twiggy-genie --project=project-0e1550ca-a541-4456-b73 --quiet` (never touch `default` or `gen-lang-client-0821936526`), include attribution, and never commit or print secrets from `.env`.

## 2. Mandatory Conversation-Start Orientation
Read once at start before editing code (do NOT read raw 3,825-line `docs/contracts/v1.json` or full `docs/CASEBOOK.md`):
1. `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/WORK.md`, `docs/PHASE-12.md` (`§6`), `docs/ROADMAP.md`
2. `docs/EXECUTION.md` (§6), `docs/PREFREEZE.md`, `docs/VERIFICATION.md`, `docs/OPERATIONS.md`, `docs/WALKTHROUGH.md`

Reconcile live workspace state first with one compound command:
`npm run verify:docs; npm run typecheck; npm run build; npx vitest run tests/harness tests/workstreams tests/contract tests/safety tests/integration tests/system/conversation-matrix.test.ts tests/system/mcp-adversarial-matrix.test.ts tests/system/harden-security-perf.test.ts tests/system/extras-scope.test.ts; npm run test:browser`

## 3. Verified State Entering This Chat (Phase 15 Deployed & Verified)
- **Active Baseline:** `F003` (`docs/baselines/F003.md`; `F001` & `F002` preserved immutably; `28/28` SHA-256 digests verified).
- **Cloud Run Deployment (`project-0e1550ca-a541-4456-b73`, `asia-southeast1`):**
  - Live URL: `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (revision `twiggy-genie-00003-d96`, `--min-instances=0 --max-instances=1`, `--no-invoker-iam-check`).
  - Verified `LIVE-DB` (Neon PostgreSQL `17.12` isolated `twiggy_genie` DB), `LIVE-MCP` (`2025-11-25` discovery + ₹343 checkout, `D0002` veg & `D0010` peanut rejections, missing/replay rejection, HTTPS SSE order stream, `Origin` `200`/`403` guard, clean Cloud Run logs).
  - Note: Google Frontend reserves `/healthz` externally on `*.run.app`; use `GET /` and `POST /api/eval/token` for external checks.
- **Gitignored `.env`:** Contains local runtime `DATABASE_URL`, `TEST_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, and `TWIGGY_LIVE_URL`.
- **Remaining Blocker (`LIVE-GEMINI`):** The `GEMINI_API_KEY` on `project-0e1550ca-a541-4456-b73` returns HTTP `402` (*prepayment credits depleted*), and the owner requested zero spend and disallowed `gen-lang-client-0821936526`.

## 4. Exact Next Actions
1. Ask the owner for a working free-tier (unbilled project) `GEMINI_API_KEY` (or explicit approval of an alternative free-tier provider/model revision per `EXECUTION.md §6`), update `.env` and Cloud Run (`gcloud run services update`), and verify `tests/system/live-drivers.test.ts` passes `3/3`.
2. Execute Phase 16 live 40-case evaluation (`packages/obs` against live `GoogleModelInterpreter`, 25-case priority batch first if quota-limited) and publish measured metrics + cost ledger in `README.md` alongside historical offline records.
3. Update `docs/WALKTHROUGH.md` with any real live failure trace/fix if encountered, run the full Parent Pre-Audit Gate (`verify:docs`, `typecheck`, `build`, all offline Vitest + Playwright + `live-drivers.test.ts` + `live-postgres.test.ts`), invoke **one** fresh read-only independent Phase 15–17 closure reviewer (`AGENTS.md`), remediate any findings, record the audit in `docs/REVIEWS.md`, update `WORK.md`/`HANDOFF.md`/`ROADMAP.md`/`NEXT-CHAT.md`, scan diff for secrets, and push to `https://github.com/reddam-charan-teja-reddy/twiggy-genie`.
```
