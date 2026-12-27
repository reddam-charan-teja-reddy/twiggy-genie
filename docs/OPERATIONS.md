# Twiggy Genie operations

**Phases 15–17 Cloud Run deployment, `LIVE-DB`, `LIVE-MCP`, and `$0` `LIVE-GEMINI` verified, 27 December 2026.** The owner selected Google Cloud Run (`asia-southeast1`, zero-cost scale-to-zero `--min-instances=0 --max-instances=1`) and Neon PostgreSQL `17.12` (`ap-southeast-1`, isolated `twiggy_genie` database) in place of the initial Render + Supabase-DB proposal, while retaining Supabase Auth (`https://ggkrwoqwjcjxblziyqfk.supabase.co`) and an unbilled Gemini Free Tier project (`twiggy-genie-free-27`). The topology delta is reconciled below under [EXECUTION §6](EXECUTION.md) while preserving [F003](baselines/F003.md).

## Topology delta reconciliation (`EXECUTION.md §6`)

| Component | Frozen `F001` / `PREFREEZE.md §2` proposal | Phase 15–17 release deployment | Justification & invariant parity |
| --- | --- | --- | --- |
| App hosting | Render `0.5c-512mb` starter web service (`render.yaml` preserved as optional/superseded blueprint) | Google Cloud Run `asia-southeast1` (`1 vCPU`, `512 MiB`, `--min-instances=0`, `--max-instances=1`, `--no-invoker-iam-check`, rev `twiggy-genie-00008-9m4`) | Zero-spend scale-to-zero approved by owner; durable `next_due_at` order catch-up on wake preserves the sleep/wake simulator contract (`LIVE-MCP` + `TRACK` verified); no contract or schema change. |
| Relational DB | Supabase PostgreSQL 17 | Neon PostgreSQL `17.12` (`ap-southeast-1`, isolated `twiggy_genie` DB) | Same PostgreSQL 17 engine, `001_initial_schema.sql` / `002_indexes.sql` DDL, `pg_advisory_xact_lock`, and FK-safe retention (`LIVE-DB` `2/2` pass). |
| Auth verifier | Supabase Auth | Supabase Auth (`https://ggkrwoqwjcjxblziyqfk.supabase.co`) | Unchanged (`403` -> `UNAUTHENTICATED` verified against `SupabaseProviderVerifier`). |
| Model provider | Gemini 3.1 Flash-Lite (`₹4,000` budget ceiling) | `gemini-3.1-flash-lite` in unbilled GCP project `twiggy-genie-free-27` (`$0` Free Tier) | Avoided prepaid billing (`project-0e1550ca-a541-4456-b73` HTTP `402` / `gen-lang-client-0821936526` excluded); kept pinned model ID and ₹0 billed spend. |

No API contract (`v1.json`), SQL schema, or vendor-neutral architecture diagram (`ARCHITECTURE.md`, `docs/svg/system.svg`, `003-topology.md`) changed; `28/28` `F003` hashes remain intact.

## Live Cloud Run deployment (`project-0e1550ca-a541-4456-b73`)

- **Canonical Service URL:** `https://twiggy-genie-3ksbsy2dlq-as.a.run.app` (alternate deterministic URL: `https://twiggy-genie-983951176609.asia-southeast1.run.app`; `PUBLIC_ORIGIN` and `MCP_ORIGIN` cover both origins and reject untrusted origins with `403`).
- **Region & Scaling:** `asia-southeast1`, `--no-invoker-iam-check`, `--min-instances=0`, `--max-instances=1`, `--cpu=1`, `--memory=512Mi`, `--port=3000`.
- **Active revision** `twiggy-genie-00015-m2n` at `100%` (`LATEST`). Digest `sha256:34c07e8ce5825c5201bd6f2ad0c7fc93ee2e4bcf99dae36115935b314932f8fd`. Deployed from final source including M4 `recentTurns` context, generic meal/descriptor normalization (`light dinner` -> soft-ranked `DISCOVER` with grounded explanations), non-sticky cuisine topic switches, same-turn `/mcp` client reuse, `getConversation` `try...finally` `mcp.close()` wrapping `trackOrder`, and `HttpServerInstance.stop()` SSE teardown ordering (`packages/server/src/index.ts`). Verified live in Chromium (`Quick Demo Diner` -> Bengaluru onboarding -> `"Get me something light for dinner"` `3418ms` -> Select `Masala Dosa (Large)` `335ms` -> `"do kar do"` `1554ms` `Qty 2` ₹544) and `npm run test:live` (`5/5`). Rollback targets: `00012-gr7` / `00010-jvw`. No migration or secrets changed.
- **Historical R1 revision** `twiggy-genie-00010-jvw` at 100% traffic, image digest `sha256:af4483d88bbb84c02b4179d86f44b17e24dc01f65d1b53e0583b29d5cbbf336c`. Staged via `gcloud run deploy twiggy-genie --source=. --region=asia-southeast1 --project=project-0e1550ca-a541-4456-b73 --configuration=twiggy-genie --no-traffic`, checked readiness, then routed 100% with `run services update-traffic`. The intermediate build 00009-pn9 never served traffic. No credentials, migrations, scaling or model changes. Rollback target 00008-9m4.
- **Previous revision & image:** `twiggy-genie-00008-9m4` (previously `100%` traffic) running `asia-southeast1-docker.pkg.dev/project-0e1550ca-a541-4456-b73/cloud-run-source-deploy/twiggy-genie@sha256:54adcb245f57c8a2d0760f1cb4a5880b2c2d57a97ebd63c8f759a3fd0af64927` built from `Dockerfile` via `.gcloudignore` (excludes `.env`, `.git`, `node_modules/`, `dist/`, `tests/`).
- **Verified Remote Checks:**
  - `GET /` → `200 text/html` (built React UI).
  - `POST /api/eval/token` → `200`, `Cache-Control: no-store`; `Origin` guard returns `200` on allowed origins and `403` on `https://evil.example.com`.
  - `LIVE-MCP` (`tests/system/live-drivers.test.ts` + remote MCP SDK `2.6.0` `2025-11-25` E2E): `8` tools discovered, `D0001` (`₹343`) checkout `PLACED`, `D0002` `DIET_CONFLICT`, `D0010` `ALLERGEN_CONFLICT`, missing `confirmation_id` rejected, replay rejected (`ALREADY_PROCESSED`), `GET /api/v1/orders/:id/events` SSE `200 text/event-stream`, and `cancel_order` `CANCELLED`.
  - **Cloud Run GFE `/healthz` note:** Google Frontend reserves `/healthz` externally on `*.run.app` (returning Google `404` HTML externally while container `/healthz` remains `200` locally and inside Cloud Run). Verify external liveness with `GET /` and `POST /api/eval/token`.
  - **Cloud Run Logs & Live Browser UI:** Inspected `stdout`/`stderr` logs via `gcloud logging read` (`00006-bzj` clean, zero secrets/tokens leaked); verified `00007-b98` Postgres FK cleanup (`deleteOwnerInFkOrder`) and `00008-9m4` live Chromium E2E (`Quick Demo Diner (1-click guest)` -> Bengaluru profile onboarding -> `"veg food under 300"` -> Hinglish `"do kar do"` `Qty 2` `₹184` -> `Place order` -> `Order Tracking` `PLACED -> ACCEPTED` SSE). Also exposes `GET /api/v1/auth/config` (`mode: "supabase"`) for Email/Password login and `POST /api/v1/session/demo`.

## Local setup

Use Node 24.22.1 (or 26.15.1) and the checked-in lockfile. Start in the repository root with no cloud or database variables exported for offline memory mode, or populate a gitignored `.env` from `.env.example`.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run typecheck
npm.cmd run build
node scripts/eval-offline.mjs
npm.cmd start
```

Visit `http://127.0.0.1:3000/` and `GET /healthz` (`mode: "offline"` locally, `"postgres"` when `DATABASE_URL` is set). For Playwright browser checks run `npm.cmd run test:browser`. For `npm.cmd run verify:docs` use Python 3.12, `openapi-spec-validator 0.9.0`, `jsonschema 4.26.0`, and the [isolated diagram tools](DIAGRAMS.md).

## Runtime variables and isolation

| Variables | Scope |
| --- | --- |
| `NODE_ENV`, `HOST`, `PORT` | `production`, `0.0.0.0`, `3000` (Cloud Run injects `PORT`). |
| `PUBLIC_ORIGIN`, `MCP_ORIGIN` | Allowed HTTPS origins (`https://twiggy-genie-3ksbsy2dlq-as.a.run.app` and `https://twiggy-genie-983951176609.asia-southeast1.run.app`). |
| `DATABASE_URL` | TLS Neon connection for the isolated `twiggy_genie` database. Startup applies migrations (`001_initial_schema.sql`, `002_indexes.sql`), seeds 120 restaurants / 3,000 dishes / 430 zero-spice rows, and runs retention cleanup. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Optional member JWT verification (`GET /auth/v1/user`). Omitting either selects `LocalProviderVerifier`. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Active restricted key for `gemini-3.1-flash-lite` in unbilled GCP project `twiggy-genie-free-27` (`$0` Free Tier; owner forbade using `gen-lang-client-0821936526` or prepaying credits on `project-0e1550ca-a541-4456-b73`). Verified in `LIVE-GEMINI` and `scripts/eval-live.mjs`. |
| `TEST_DATABASE_URL`, `TWIGGY_LIVE_URL` | Test runner variables only. Keep `TEST_DATABASE_URL` isolated from judging data because `tests/system/live-postgres.test.ts` executes future-dated `runRetentionCleanup`. |

Never commit `.env`, print credentials, or expose secrets in container build layers or logs.

## Verification commands (`tests/system/live-*.test.ts`)

```powershell
# Load local gitignored .env into process env first, then:
npx.cmd vitest run tests/system/live-drivers.test.ts
npx.cmd vitest run tests/system/live-postgres.test.ts
node scripts/eval-live.mjs --delayMs=4200
```

All three live drivers (`LIVE-DB`, `LIVE-MCP`, `LIVE-GEMINI`) execute against Neon PostgreSQL 17.12, Cloud Run (`TWIGGY_LIVE_URL`), and unbilled Gemini Free Tier (`gemini-3.1-flash-lite`).

## Rollback procedure

1. Stop traffic or evaluation runs on unsafe outcomes, auth errors, or secret leakage. Do not reverse migrations or blindly retry uncertain placements (`STATUS` resolves unconfirmed quotes).
2. Inspect available revisions and route 100% traffic back to a verified healthy revision:

```powershell
gcloud run revisions list --service=twiggy-genie --project=project-0e1550ca-a541-4456-b73 --configuration=twiggy-genie --region=asia-southeast1 --limit=10 --quiet
gcloud run services update-traffic twiggy-genie --project=project-0e1550ca-a541-4456-b73 --configuration=twiggy-genie --region=asia-southeast1 --to-revisions=twiggy-genie-00010-jvw=100 --quiet
```

3. Re-run `LIVE-MCP` (`tests/system/live-drivers.test.ts -t "LIVE-MCP"`), `GET /`, `Origin` negative control (`403`), and order SSE verification before resuming evaluation.
