# Resume Twiggy Genie in a fresh chat

## Instructions from the project owner

Work collaboratively in phases. Maximise rubric coverage, production quality, usability, correctness and realism. The owner expects later development in a separate chat that cannot see prior discussion. Preserve reasoning, rejected options, edge cases, test inputs, evidence and unknowns in files. Summaries alone are insufficient. Do not demand prior chat history, assume paid access or invent missing decisions.

## Starting state and next action

The project owner adopted a **hybrid contract-first, global safety gate (`GREADY`), and workstream-specific incremental TDD** sequence ([ADR 004](decisions/004-hybrid-tdd.md)) and **explicitly authorised Phase 12 application development, parallel subagents, and multi-chat continuation**. Preserve earlier baselines (`F001` and `F002` preserved immutably; `F003` adds permanent multi-chat continuity rules in `AGENTS.md` and `docs/NEXT-CHAT.md`) and update affected tests before implementing changes. The [execution agreement](EXECUTION.md) supersedes older linear or 100%-global-gate wording. Read it alongside [PHASE-12.md](PHASE-12.md) and [NEXT-CHAT.md](NEXT-CHAT.md) before scheduling work.

**Current state.** Phases 0–14 (`GREADY`, Phase 12 `BASE`–`WEB`/`READ`–`JOIN`, Phase 13 `TSYSTEM` & `HARDEN`, and **Phase 14 `EXTRAS` & `COMBINED`**) are **`VERIFIED` and closed** (`141/141` offline Vitest tests across `30/30` files + `14/14` Playwright browser tests passing). **Phase 15 (`RELEASE`) is in progress:** public GitHub repository `https://github.com/reddam-charan-teja-reddy/twiggy-genie` is created and green on GitHub Actions (`Twiggy Genie CI` run `52077022636`, Node 24 & 26); **Neon PostgreSQL 17.12 (`LIVE-DB`)** is verified in `tests/system/live-postgres.test.ts` (`2/2` pass on isolated `twiggy_genie` DB with 17-relation DDL, batched 120/3000 seed, ₹343 + D0002/D0010 + R005 >₹2,000, `S24`/`S29` barriers, and FK-safe retention); production entrypoint `packages/app/src/main.ts` (`npm start`), `Dockerfile`, `render.yaml`, `GoogleModelInterpreter` auto-wiring, and `trust proxy` are verified; Supabase Auth endpoint (`https://ggkrwoqwjcjxblziyqfk.supabase.co`) is verified against `SupabaseProviderVerifier` (`GET /auth/v1/settings` `200`, invalid JWT `403` -> `UNAUTHENTICATED`); and `gcloud` CLI (`v596.0.2`) is installed with an isolated `twiggy-genie` configuration authenticated as `charantejaoff@gmail.com` (projects `gen-lang-client-0821936526` and `project-0e1550ca-a541-4456-b73`, leaving `default` untouched). **Remaining blockers:** Gemini key on `project-0e1550ca-a541-4456-b73` returns HTTP `402` (prepayment credits depleted) and Cloud Run/Build APIs are not yet enabled (`gcloud` skill requires explicit owner approval before `gcloud services enable` / API key creation). Proceed with Phases 15–17 (`LIVE-GEMINI`, Cloud Run deploy -> `TWIGGY_LIVE_URL` / `LIVE-MCP`, 40-case evals, `OPERATIONS.md`, `WALKTHROUGH.md`, README metrics, and final independent closure audit).

**Next action — Follow [NEXT-CHAT.md](NEXT-CHAT.md) and [WORK.md](WORK.md).** Every subsequent conversation must start by reading `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/EXECUTION.md`, `docs/WORK.md`, and `docs/NEXT-CHAT.md`, reconciling actual workspace files against documented state, and resuming from the earliest valid incomplete task.

- Run `python scripts/check_design.py` with Python 3.12, openapi-spec-validator 0.9.0 and jsonschema 4.26.0, then `python scripts/audit_dataset.py` and `node scripts/render-docs.cjs --check`. [Diagram setup](DIAGRAMS.md) uses isolated documentation tools. The candidate fingerprints hand-authored inputs, source files and embedded Mermaid, excluding moving status files, generated SVGs and the register itself. Byte changes including newline conversion trigger review. Only after an intentional reviewed revision may the parent use `python scripts/check_design.py --snapshot` to replace the candidate file.
- Run mandatory fresh read-only independent reviews at every Phase 12 sub-phase, workstream handoff, and integration gate per [AGENTS.md](../AGENTS.md). Keep test-only artefacts separate from production packages.
- Static validation of v0.1.2 establishes schema structure only. Never claim a real SDK, race, browser, deployment or provider result from offline checks. Block only the integration that actually lacks access. Record blocked drivers, deterministic negative controls and outstanding evidence. Preserve fresh independent review at each promotion and phase closure.

## Read in this order

1. [Original brief](BRIEF.txt), [source guide](../twiggy-dataset/README.md) and [roadmap](ROADMAP.md). The competition contract outranks implementation suggestions. The guide describes intended fields. Actual files determine observed values. Report conflicts explicitly.
2. [Dataset findings](DATASET.md) and [casebook](CASEBOOK.md). Verify data via `python scripts/audit_dataset.py` before relying on counts. Each original profile, text and expected JSON appears with the case ID. The generated file is evidence about fixture availability only.
3. [Product requirements](PRD.md), including conversation policy, all 18 questions, user journeys and bonus acceptance behaviour. Product defaults are working assumptions. The owner agreed to proceed with planning, not to every implementation choice.
4. [Delivery plan](DELIVERY.md) and [verification matrix](VERIFICATION.md). Follow dependencies and preserve redacted evidence. C01–C30 and S01–S30 are planned custom scenarios, not executed tests or leaked grader prompts.
5. [Technology comparison](STACK.md) and [proposed decision](decisions/001-stack.md). A suggestion is not an adoption record. Do not infer provider access or price from a link.

6. [High-level design](../ARCHITECTURE.md), [execution agreement](EXECUTION.md), [hybrid TDD record](decisions/004-hybrid-tdd.md), [historical workflow record](decisions/002-test-first.md) and [topology record](decisions/003-topology.md). These capture the latest design and process changes.

## Non-negotiable facts to carry forward

- The brief requires a public GitHub repository created after unlock. Owner deferred deadlines and credentials. Keep ₹4,000 total including judging. Gemini is the candidate. OpenRouter requires a recorded revision. See [pre-freeze decisions](PREFREEZE.md). Exact cutoff, repo URL and provider quotas remain unverified. Do not use timestamps to infer them.
- POST /api/eval/token must create a fresh isolated profile each time. The token is a bearer for /mcp. Preserve all four diet values including eggetarian, all eight required names and the source IDs. See [the contract](BRIEF.txt) before writing schemas.
- The grader connects directly for 15 tasks. Genie cannot be the sole enforcement point. Place requires a valid unexpired preview ID. Genie must show the preview and wait for explicit approval. Above ₹2,000 ask again. External clients attest actions. Only Genie tracks actual displayed questions and answer turns. Never claim an ID alone proves human intent.
- Source reality matters. A 1–5-only spice check drops 430 rows. The 40 cases have 13 request texts. Case 5 requests unavailable Pune paneer biryani, case 6 names an absent restaurant and R007 is actually Dosa Junction 7. Test reachable high-value and injection paths independently. Preserve unexercised checks in the report.
- M6 requires at least 25 sample cases end to end and five metrics in the README. Aim for all 40. A safe refusal can succeed when expected. A failed lookup does not prove injection resistance. Preserve one genuine failure and rerun for the walkthrough.
- The core score is 100. Bonus is up to 30 with no supplied breakdown. Hinglish is the proposed first live bonus. Protect safety, real-client compatibility and measured evaluation ahead of optional work.

## Diagram maintenance

Read [the atlas](DIAGRAMS.md) alongside each design. The root instructions require diagram updates and independent visual checks at every boundary. Source Mermaid lives in its owning document. Use the isolated renderer to regenerate portable exports and check them.

## Continuity notes worth retaining

- A lost placement reply could otherwise trigger another purchase. [STATUS](CONTRACTS.md) checks the original quote even after expiry. Never treat UNKNOWN as permission to try a fresh checkout. A serialized NOT_PLACED after expiry or terminal invalidation permits a new review. Revisit if a durable operation ledger replaces this interface.
- A high-value challenge survives only in the controller’s private memory. Reconnect can recover a displayed question but cannot recreate the secret. Require fresh preview after loss. Revisit custody before adding multiple Genie replicas.
- For development, [WORK.md](WORK.md) is the parent-owned live register. Follow [AGENTS.md](../AGENTS.md) for mandatory change reports, evidence comparisons and fresh independent reviews. Preserve only project facts that a new contributor might otherwise lose.
- **Single-context cache policy (Phase 12C onward, including Phase 13+):** Execute all implementation, incremental TDD (`T*` red → green), and integration work sequentially in the main conversation (`PHASE-12.md §6`) to preserve prompt-cache hits and avoid cold-context re-reads. Reserve subagents strictly for mandatory fresh read-only independent closure reviews (and an optional scoped Playwright debug run only if verbose DOM/log output would bloat the main cached context).

## Change log and continuity rule

| Work | Evidence | Limits |
| --- | --- | --- |
| Phase 0 | Original brief and roadmap | No additional organiser page supplied. |
| Phase 1 revisited | JSON/CSV comparisons, ID checks, fingerprints, 40-case probe and named fixtures | Travel, thresholds and zero extra fees are assumptions. No real addresses or application calls. |
| Phase 2 revisited | PRD, decision register, product behaviours and acceptance cases | Original questions carried into the Phase 8 proposal. |
| Phase 3 | Milestones A–H, document map, workflow, verification and score matrix | No actual tests implemented beyond the source audit. |
| Phase 4 | Proposed stack, comparison and ADR 001 | No version compatibility, prices, credentials, timing or deployment verified. |
| Phase 5 | HLD, dependency graph, freeze and change workflow, integration responsibilities | No freeze or build. Stack and topology are revisable. |
| Phase 6 | [Domain design](DATA-MODEL.md), relationships, revision and lifecycle constraints | No migrations or freeze. |
| Phase 7 | [Low-level design](LLD.md), command contracts, checked state transitions, contention and recovery | Internal design only. See Phase 8 for proposed public transport. |
| Phase 8 | [Wire design](CONTRACTS.md), editing, consent, events and retries | Proposed types. Candidate definitions now present. Runtime interoperability pending. |
| Phase 9 | [Controller design](AGENT.md), privilege boundaries and expected transcripts | No live model trial. |
| Phase 10 | [UX design](UX.md), responsive flows and consent accessibility | No browser product or usability tests. |

After each phase update this file, the root README and roadmap together. Record what changed, why, affected IDs, rejected alternatives, test commands and actual outcomes, blockers, open decisions and the exact next action. Link new evidence. If a note and a live result disagree, preserve both and explain the discrepancy. Never rewrite historical results to match a new target.
