# Next Conversation Continuation Prompt (Phases 15–17 · Cloud Run Deploy, Gemini Key/Evals, `OPERATIONS.md`, `WALKTHROUGH.md` & Release Closure)

Copy and paste the prompt below to start the next conversation cleanly with zero prior chat history:

```markdown
# TWIGGY GENIE — PHASES 15–17 CONTINUATION PROMPT
## Single-Context Sequential Execution (Cloud Run Deploy, Gemini Evals, `OPERATIONS.md`, `WALKTHROUGH.md` & Final Audit)

You are continuing development of the **Twiggy Genie** project (India AI Open Round 2, AI Engineer Build) in a fresh conversation without access to prior chat history. The workspace is the sole authoritative project memory.

## 1. Execution & Prompt-Cache Policy (Mandatory)
- **Do NOT spawn implementation or test-authoring subagents.** Execute all remaining GCP/Cloud Run deployment, live verification, 40-case evaluation runs, documentation (`docs/OPERATIONS.md`, `docs/WALKTHROUGH.md`, `README.md`), and any defect fixes (`RED -> minimum fix -> GREEN`) **sequentially inside this single warm main conversation** to maximize prompt-cache hits and avoid cold-context re-reads (`docs/PHASE-12.md §6`).
- **Keep subagents strictly for:**
  1. **One fresh, read-only independent closure reviewer subagent** at Phase 15–17 / Release closure covering the full implementation, live/offline evidence, and documentation set (`AGENTS.md`), spawning a recheck subagent *only* if a blocking mismatch is found.
  2. *(Optional exception only if needed)* A scoped browser/Playwright debug run *only* if verbose DOM/log output would bloat the main cached context.
- **Carry-forward requirement:** Preserve this exact single-context sequential + 1-reviewer policy in any future `docs/NEXT-CHAT.md`.
- **Google Cloud CLI (`gcloud`) Guardrails:** Follow the installed `google-cloud-developer` plugin (`gcloud` skill): always validate leaf command syntax via `gcloud help <leaf_command>` before proposing or executing commands, pass `--configuration=twiggy-genie --project=<PROJECT_ID> --quiet` (NEVER touch the `default` configuration), include `CLOUDSDK_METRICS_REQUEST_ATTRIBUTION` per `references/attribution.md`, use data-reduction flags (`--limit`, `--filter`, `--format`), and NEVER run `gcloud services enable`, `gcloud billing *`, IAM modifications, or API key creation without explicit user approval in chat. Never commit or print secrets (`DATABASE_URL`, `GEMINI_API_KEY`, `SUPABASE_ANON_KEY`, tokens).

## 2. Mandatory Conversation-Start Orientation
Read once at start before editing code (do NOT read raw 3,825-line `docs/contracts/v1.json` or full `docs/CASEBOOK.md`):
1. `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/WORK.md`, `docs/PHASE-12.md` (`§6`), `docs/ROADMAP.md`
2. `docs/EXECUTION.md` (§6 baseline revision rules), `docs/PREFREEZE.md` (₹4,000 ceiling, Gemini/Cloud Run/Supabase limits), `docs/VERIFICATION.md` (M1–M6 metrics, isolated Genie runner), `docs/DELIVERY.md`
3. Check `.gitignore` and verify zero secrets are tracked in git.

Reconcile live workspace state first with one compound command:
`npm run verify:docs; npm run typecheck; npm run build; npx vitest run tests/harness tests/workstreams tests/contract tests/safety tests/integration tests/system/conversation-matrix.test.ts tests/system/mcp-adversarial-matrix.test.ts tests/system/harden-security-perf.test.ts tests/system/extras-scope.test.ts; npm run test:browser; git status --short`

## 3. Verified State Entering This Chat (Phase 15 Partially Complete)
- **Active Baseline:** `F003` (`docs/baselines/F003.md`; `F001` & `F002` preserved immutably; `28/28` SHA-256 digests verified).
- **Public GitHub Repo & CI:** `https://github.com/reddam-charan-teja-reddy/twiggy-genie` (`main`, commit `fe7c515`, `.gitattributes` `* -text` preserves exact `F003` line endings). GitHub Actions CI run `52077022636` passed on Node `24.22.1` & `26.15.1`.
- **Offline Suite:** `141/141` Vitest tests passing across `30/30` files + `14/14` Playwright browser tests passing across `desktop-1280` & `mobile-320`.
- **Live PostgreSQL 17.12 (`LIVE-DB` — VERIFIED):** Neon PostgreSQL `17.12` (`170012`, isolated database `twiggy_genie` in `ap-southeast-1`) passed `tests/system/live-postgres.test.ts` (`2/2`: idempotent 17-relation DDL migrations, batched 120/3000 dataset seed preserving 430 zero-spice rows, `/api/eval/token`, MCP `2025-11-25` ₹343 checkout + `D0002` veg & `D0010` peanut rejections + `R005` `₹2,114` `BUDGET -> NORMAL -> HIGH`, `S24`/`S29` concurrency barriers, and FK-safe retention cleanup).
- **Production Wiring Verified:** `packages/app/src/main.ts` (`npm start`), `Dockerfile`, `render.yaml`, `GoogleModelInterpreter` auto-wiring in `packages/app/src/index.ts`, and `trust proxy` (`1` in `production`) in `packages/server/src/index.ts`; verified `npm start` smoke check against Neon DB (`/healthz` `mode:postgres`, `/`, `/api/eval/token` `no-store`, `/mcp` 8 tools).
- **Supabase Auth Verified:** `https://ggkrwoqwjcjxblziyqfk.supabase.co` probed (`GET /auth/v1/settings` `200`, `SupabaseProviderVerifier` rejects `invalid.jwt` with `403` -> `UNAUTHENTICATED`).
- **Google Cloud CLI (`gcloud` v596.0.2) Installed & Authenticated:**
  - Binary: `C:\Users\c9014\AppData\Local\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd`
  - Isolated configuration: `--configuration=twiggy-genie` signed in as `charantejaoff@gmail.com` (leaving `default` config untouched).
  - Accessible projects:
    1. `gen-lang-client-0821936526` (`Default Gemini Project`, `#664420959607`): only `generativelanguage.googleapis.com` enabled, `0` API keys.
    2. `project-0e1550ca-a541-4456-b73` (`My First Project`, `#983951176609`): `aiplatform.googleapis.com`, `generativelanguage.googleapis.com`, etc. enabled; existing API key `"accio"` returned HTTP `402` ("prepayment credits depleted"); Vertex AI test calls returned `404`; Cloud Run (`run.googleapis.com`), Cloud Build (`cloudbuild.googleapis.com`), and Artifact Registry (`artifactregistry.googleapis.com`) are NOT enabled yet.

## 4. Exact Next Actions (In Order)
1. **Confirm Owner Approvals & Missing Values First:**
   - Ask the user for explicit approval to:
     a) Create an API key on `gen-lang-client-0821936526` (`gcloud services api-keys create`) to test whether Google AI Studio Free Tier (`gemini-2.5-flash-lite` or `gemini-3.1-flash-lite`) works without `402`, **OR** get a working `GEMINI_API_KEY` / alternative free-tier provider approval (if switching model from `gemini-3.1-flash-lite`, follow `EXECUTION.md §6` baseline revision first).
     b) Confirm which GCP project (`project-0e1550ca-a541-4456-b73` vs `gen-lang-client-0821936526`) has their \$300 trial / billing account linked, and approve enabling `run.googleapis.com`, `cloudbuild.googleapis.com`, and `artifactregistry.googleapis.com` to deploy to **Cloud Run (`asia-southeast1`)**.
     c) Re-request the secret connection/env values for runtime testing (`TEST_DATABASE_URL` / `DATABASE_URL` for Neon `twiggy_genie`, `SUPABASE_ANON_KEY`, and working `GEMINI_API_KEY`) without saving them into git.
2. **Phase 15 Completion (`RELEASE` Deployment & `LIVE-MCP`):**
   - Deploy `Dockerfile` to Cloud Run (`asia-southeast1`, `--allow-unauthenticated`, `--port=3000`, env vars `NODE_ENV=production`, `HOST=0.0.0.0`, `DATABASE_URL`, `PUBLIC_ORIGIN`, `MCP_ORIGIN`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`).
   - Run `tests/system/live-drivers.test.ts` (`LIVE-DB`, `LIVE-MCP` against `TWIGGY_LIVE_URL`, `LIVE-GEMINI`), verify streaming SSE, TLS, `/api/eval/token` `no-store`, log redaction, real remote MCP client checkout, and rollback procedure.
   - Author `docs/OPERATIONS.md` with verified setup, env var names (no secrets), Cloud Run deploy, health checks, rollback, and redacted log guidance.
3. **Phase 16 (Live 40-Case Evals & Release Metrics):**
   - Run the live 40-case dataset evaluation via `packages/obs` (`runDatasetEvaluation`) against the deployed/live `GoogleModelInterpreter` (25-case priority batch first if RPM/RPD quota-limited, respecting the ₹4,000 ceiling in `PREFREEZE.md`), and publish measured strict success rate, product outcomes, constraint violations, average tool calls, p95 latency, token counts, and cost ledger in `README.md` alongside (never overwriting) historical offline results.
4. **Phase 17 (`docs/WALKTHROUGH.md` & Final Independent Release Audit):**
   - Author `docs/WALKTHROUGH.md` preserving one genuine failure trace, root cause, fix, and rerun, plus safe checkout, unsafe refusal, and ambiguous Hinglish/English clarification flows.
   - Run the full Parent Pre-Audit Gate (`verify:docs`, `typecheck`, `build`, all offline Vitest + `test:browser` + `live-drivers.test.ts` + `live-postgres.test.ts`, zero `tests/` imports in `packages/**`, zero secrets in git), invoke **one** fresh read-only independent closure reviewer subagent (`AGENTS.md`), remediate any findings, record the audit in `docs/REVIEWS.md`, update `docs/WORK.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, `README.md`, and `docs/NEXT-CHAT.md`, and push the verified final state to `https://github.com/reddam-charan-teja-reddy/twiggy-genie`.
```
