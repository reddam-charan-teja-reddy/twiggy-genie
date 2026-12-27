# Dependency, Runtime, Tooling & Technology Decision Audit

**Audit Date:** 2026-12-26
**Active Baseline:** [F002](baselines/F002.md) (superseding workflow of preserved [F001](baselines/F001.md)); no material frozen-input changes required (`28/28` `F002` digests preserved intact).
**Status:** Verified offline & via live npm/GitHub/Node.js/MCP-SDK-loopback checks; live external provider runs (`TEST_DATABASE_URL`, `GEMINI_API_KEY`, `SUPABASE_URL`, `TWIGGY_LIVE_URL`) remain deferred per owner direction.

---

## 1. Authoritative Sources Consulted

- **Node.js Release Index:** `https://nodejs.org/dist/index.json` (queried 2026-12-26)
- **npm Registry Metadata & Lockfile:** `https://registry.npmjs.org/<pkg>`, `npm audit --json`, `npm ls --depth=0`, `package-lock.json` (239 resolved packages, 0 duplicates, 0 vulnerabilities)
- **GitHub Releases & Tag SHAs:** `https://api.github.com/repos/actions/{checkout,setup-node,setup-python}` (queried 2026-12-26)
- **MCP TypeScript SDK & Protocol:** Installed `@modelcontextprotocol/{server,client,express,node}@2.6.0/2.0.3/2.1.3` `.d.mts` declarations + live Express/Client loopback test against `docs/contracts/v1.json` (`2025-11-25`)
- **AI SDK & Gemini Docs:** Installed `ai@7.1.20` & `@ai-sdk/google@4.0.149` `.d.ts` + `ai.google.dev` Gemini Flash-Lite pricing/model docs
- **Supabase & Render Docs:** `supabase.com/docs` (PostgreSQL 17 default/standard; 18 not yet GA), `render.com/docs/node-version` (Node `26.15.1` default; upper-bounded `engines` recommendation)

---

## 2. Live Dependency Verification Matrix (All 22 Declared Packages)

All 22 packages in [package.json](../package.json) match [pins.json](contracts/pins.json) 1:1, match `package-lock.json` and `node_modules` verbatim, have **zero deprecations**, **zero `npm audit` advisories**, and **zero duplicate transitive package versions** in `package-lock.json`.

### Production Dependencies (12)

| Package | Declared / Installed / Lock | Latest Stable (Release Date) | Next / Pre Tag | Node Engine | Key Peer Deps | Status & Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| `@ai-sdk/google` | `4.0.149` | `4.0.149` (`2026-12-23`) | `4.0.0-beta.85` | `>=22` | `zod: ^3.25.76 \|\| ^4.1.8` | Retain (`4.0.149`); verify live Gemini model ID |
| `@modelcontextprotocol/client` | `2.6.0` | `2.6.0` (`2026-12-17`) | `—` | `>=20` | `—` | Retain; verified `2025-11-25` loopback |
| `@modelcontextprotocol/express` | `2.0.3` | `2.0.3` (`2026-12-17`) | `2.0.0-alpha.4` | `>=20` | `express: ^4.18 \|\| ^5`, `server: ^2.6.0` | Retain; verified `403` Origin validation |
| `@modelcontextprotocol/node` | `2.1.3` | `2.1.3` (`2026-12-17`) | `—` | `>=20` | `server: ^2.6.0` | Retain; verified `NodeStreamableHTTPServerTransport` |
| `@modelcontextprotocol/server` | `2.6.0` | `2.6.0` (`2026-12-17`) | `—` | `>=20` | `—` | Retain; instantiate per request; use `fromJsonSchema` |
| `@supabase/supabase-js` | `2.121.0` | `2.121.0` (`2026-12-21`) | `3.0.0-next.29` | `>=22.0.0` | `@opentelemetry/api: >=1.0.0` | Retain (`2.121.0`; avoid `3.0.0-next`) |
| `ai` | `7.1.20` | `7.1.20` (`2026-12-23`) | `7.0.0-beta.187` | `>=22` | `zod: ^3.25.76 \|\| ^4.1.8` | Retain (`7.1.20`) |
| `express` | `5.3.0` | `5.3.0` (`2026-10-09`) | `—` | `>=18` | `—` | Retain (`5.3.0`) |
| `pg` | `8.23.1` | `8.23.1` (`2026-09-30`) | `8.14.2-alpha.1` | `>=16.0.0` | `pg-native: >=3.0.1` (opt) | Retain (`8.23.1`) |
| `react` | `19.3.1` | `19.3.1` (`2026-10-14`) | `19.3.0-canary` | `>=0.10.0` | `—` | Retain (`19.3.1`) |
| `react-dom` | `19.3.1` | `19.3.1` (`2026-10-14`) | `19.3.0-canary` | `—` | `react: ^19.3.1` | Retain (`19.3.1`) |
| `zod` | `4.6.7` | `4.6.7` (`2026-10-12`) | `3.25.0-beta` | `—` | `—` | Retain (`4.6.7`) |

### Development Dependencies (10)

| Package | Declared / Installed / Lock | Latest Stable (Release Date) | Next / Pre Tag | Node Engine | Key Peer Deps | Status & Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| `@playwright/test` | `1.66.1` | `1.66.1` (`2026-12-17`) | `1.67.0-alpha` | `>=20` | `—` | Retain; verified `desktop-1280` & `mobile-320` |
| `@types/express` | `5.0.6` | `5.0.6` (`2025-12-01`) | `—` | `—` | `{}` | Retain (`5.0.6`) |
| `@types/node` | `26.6.12` | `26.6.12` (`2026-12-10`) | `—` | `—` | `{}` | Retain (`26.6.12`); CI tests `26.15.1` + `24.22.1` |
| `@types/pg` | `8.23.1` | `8.23.1` (`2026-08-17`) | `—` | `—` | `{}` | Retain (`8.23.1`) |
| `@types/react` | `19.3.4` | `19.3.4` (`2026-12-14`) | `—` | `—` | `{}` | Retain (`19.3.4`) |
| `@types/react-dom` | `19.3.0` | `19.3.0` (`2026-09-09`) | `—` | `—` | `@types/react: ^19.3.0` | Retain (`19.3.0`) |
| `@vitejs/plugin-react` | `6.4.0` | `6.4.0` (`2026-12-22`) | `6.0.0-beta.0` | `^20.19 \|\| >=22.12` | `vite: ^8.0.0` | Retain (`6.4.0`) |
| `typescript` | `7.1.2` | `7.1.2` (`2026-12-17`) | `7.2.0-dev` | `>=16.20.0` | `—` | Retain (`7.1.2`) |
| `vite` | `8.4.6` | `8.4.6` (`2026-12-24`) | `8.5.0-beta.0` | `^20.19 \|\| >=22.12` | `@types/node` | Retain (`8.4.6`) |
| `vitest` | `5.1.2` | `5.1.2` (`2026-11-25`) | `5.2.0-beta.3` | `^22.12 \|\| ^24 \|\| >=26` | `vite: ^6.4 \|\| ^7 \|\| ^8`, `@types/node` | Retain (`5.1.2`) |

---

## 3. Runtime Consistency Findings & Resolution

- **Verified Node.js LTS Status:** `v26.15.1` (`Lithium`, `2026-12-17`, bundled npm `11.21.3`) is the newest Active LTS and Render's current default for newly created services. `v24.24.0` (`Krypton`, `2026-12-07`) is the previous LTS (`v24.22.1` installed locally on Windows with npm `12.2.3`). `v27.0.0-alpha.0.5.0` is prerelease and excluded.
- **Prior Inconsistency Found:** `pins.json` targeted `26.15.1` / `@types/node@26.6.12`, while local dev ran `24.22.1`, `package.json` had unbounded `>=24.22.1` without `packageManager`, `.node-version`/`.nvmrc` were absent, and `.github/workflows/ci.yml` tested only Node `24`.
- **Resolution Applied (without mutating global local environment or `F002` pins):**
  1. Added [.node-version](../.node-version) and [.nvmrc](../.nvmrc) pinned to `26.15.1` (Render/nvm parity).
  2. Updated [package.json](../package.json) with `"packageManager": "npm@12.2.3"` and upper-bounded `"engines": { "node": ">=24.22.1 <27.0.0", "npm": ">=11.21.3" }`.
  3. Updated [.github/workflows/ci.yml](../.github/workflows/ci.yml) to run a dual-LTS matrix `['26.15.1', '24.22.1']`, catching any accidental Node-26-only API usage while verifying the `26.15.1` deployment target.

---

## 4. GitHub Actions & CI Hardening

- **Outdated Actions Found & Upgraded:**
  - `actions/checkout@v4` → pinned to `@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1` (`2026-07-20`)
  - `actions/setup-node@v4` → pinned to `@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0` (`2026-12-02`)
  - `actions/setup-python@v5` → pinned to `@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0` (`2026-10-22`)
- **Security & TDD Gate Enforcement:** Added minimal `permissions: { contents: read }`, `npm ci --ignore-scripts`, `npm audit --audit-level=high`, `check_design.py`, `audit_dataset.py`, `typecheck`, `test:harness`, and `test:browser` (with Chromium installed on `26.15.1`), while keeping Phase 12+ behavioral suites (`test:contract`, `test:safety`, `test:workstreams`) explicitly commented until Phase 12 implementation so red pre-implementation tests are neither falsely green nor blocking `HARNESS` CI.

---

## 5. MCP SDK & Protocol Audit (`20 Marks`)

- **Split Packages Verified:** `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/express@2.0.3`, `@modelcontextprotocol/node@2.1.3` are current, non-deprecated, and support MCP `2025-11-25` (with `2025-06-18` fallback).
- **Critical SDK Findings Proved via Live Loopback Test ([mcp-sdk-interoperability.test.ts](../tests/contract/mcp-sdk-interoperability.test.ts)):**
  1. Stateless HTTP mode (`NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined })`) requires instantiating a fresh `McpServer` per request (`res.on('close', ...)` cleanup); reusing one `McpServer` throws `Use a separate Server instance per connection`.
  2. `fromJsonSchema(resolvedOpenApiSchema)` preserves top-level `"type": "object"`, `"oneOf"`, and `"additionalProperties": false` in `tools/list` for all 8 Twiggy tools, whereas raw `z.union(...)` emits `anyOf` and drops `additionalProperties: false`.
  3. `@modelcontextprotocol/express` `createMcpExpressApp` enforces `Host`/`Origin` validation (`403` on disallowed `Origin`, while permitting legitimate non-browser clients without `Origin`).
  4. Both `structuredContent` + `content[0].text` JSON and `isError: true` domain errors round-trip cleanly through `Client` + `StreamableHTTPClientTransport`.

---

## 6. AI SDK, Model, Database, Frontend & TypeScript Audit

- **AI SDK (`ai@7.1.20` + `@ai-sdk/google@4.0.149`):** Justified and minimal (`generateText`, `Output.object`, `stepCountIs`, `maxRetries`, `abortSignal`, token usage accounting). No duplicate vendor SDK. **Model ID Note:** `@ai-sdk/google@4.0.149`'s typed `GoogleModelIds` lists `gemini-3.1-flash-lite-preview`, `gemini-2.5-flash-lite`, and `gemini-3.5-flash-lite` (while accepting any `(string & {})` such as `gemini-3.1-flash-lite`, which docs note graduated from preview and was succeeded by `gemini-3.5-flash-lite`). Verify exact accessible model ID against AI Studio when `GEMINI_API_KEY` is provided.
- **Database & Auth (`pg@8.23.1`, `@supabase/supabase-js@2.121.0`, PostgreSQL `17`):** Supabase defaults to **PostgreSQL 17** (`18` not yet GA on Supabase). In Phase 12 `DB`/`CHECK`, bind one pooled connection per `READ COMMITTED` transaction (`pool.connect()` -> `BEGIN` -> `SET LOCAL lock_timeout = '2000ms'` -> `COMMIT/ROLLBACK` -> `release()`) and keep transaction-pooler (port `6543`) compatibility in mind.
- **TypeScript Strictness ([tsconfig.json](../tsconfig.json)):**
  - Verified `tsc --noEmit --skipLibCheck false` passes with `0` errors across all 22 packages — enabled `"skipLibCheck": false`.
  - Enabled `"exactOptionalPropertyTypes": true` and fixed 5 optional-property issues (`fetch({ body: undefined })` etc.) in [drivers.ts](../tests/harness/drivers.ts) and [fake-model.ts](../tests/harness/fake-model.ts).
- **Security & Supply-Chain:** `npm audit --audit-level=high` → `0` vulnerabilities across `239` packages (`136` prod, `103` dev, `51` optional); `0` duplicate lockfile versions; `--ignore-scripts` clean.
- **Stack Fit Review:** Single Express 5 + React 19/Vite 8 + Postgres 17 monolith with `/mcp` Streamable HTTP and AI SDK controller fits 120 restaurants / 3,000 dishes, ₹4,000 ceiling, and 100+30 rubric without overengineering (no Redis, broker, ORM, or Next.js SSR needed).

---

## 7. Verification Evidence, Remaining Risks & Re-Audit Triggers

- **Executed Checks (2026-12-26 after all audit fixes):**
  - `python scripts/check_design.py`, `python scripts/audit_dataset.py`, `node scripts/render-docs.cjs --check` → **PASS (exit 0)**; `28/28` `F002` hashes unchanged and verified.
  - `npm audit --audit-level=high` → **PASS (`0` vulnerabilities)**.
  - `npm run typecheck` (`skipLibCheck: false`, `exactOptionalPropertyTypes: true`) → **PASS (exit 0)**.
  - `npm run test:harness` → **12/12 PASS**; `npm run test:browser` → **2/2 PASS** (`desktop-1280` & `mobile-320`).
  - `npm run test:contract` → **5 PASS** (including live MCP SDK v2.6.0 `2025-11-25` loopback), **9 meaningful RED** (`UnimplementedPortError` / `expectDomainErrorCode`).
  - `npm run test:safety` → **1 PASS** (40-case oracle), **11 meaningful RED** (`UnimplementedPortError` / `expectDomainErrorCode`).
- **Remaining Risks:** Live PostgreSQL 17 races (`TEST_DATABASE_URL`), `gemini-3.1-flash-lite` quota/model-ID access (`GEMINI_API_KEY`), Supabase Auth (`SUPABASE_URL`), and Render TLS/streaming (`TWIGGY_LIVE_URL`) remain blocked until live credentials/services are provided.
- **Re-Audit Triggers:** Before Phase 12 `BASE` or whenever changing Node/PostgreSQL major versions, adding/updating dependencies in `package.json`, modifying `pins.json`, or verifying live AI Studio / Supabase / Render environments.
