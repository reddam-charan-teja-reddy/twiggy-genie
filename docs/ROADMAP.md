# Twiggy Genie project roadmap

**[R1 post-release correction](baselines/R1.md) on d1a5c46.** Phase 12 remains closed. See [WORK](WORK.md#r1-correction-baseline-on-f003--d1a5c46) for M4 and M6 scope. Offline and browser regressions passed. Cloud Run 00012-gr7 serves 100%. 156 offline and 18 browser tests passed. See README for live measurements. The owner stopped independent judging after 00010-jvw. No later score exists. Older entries below are historical. No topology, contract or diagram changes.

Build a food ordering service that works through Genie and external MCP clients. Prioritise the 100 base points and demonstrate working bonus features worth up to 30 more. The brief gives no per-feature bonus allocation.

## Progress and deliverables

Phases 0–17 complete and independently verified (`VERIFIED`). Cloud Run (`twiggy-genie-00008-9m4`, `asia-southeast1`), Neon PostgreSQL `17.12`, Supabase Auth + 1-click guest UI, unbilled `$0` Gemini Free Tier (`twiggy-genie-free-27`, `gemini-3.1-flash-lite` 40-case eval `33/40` / `0` violations), and `docs/WALKTHROUGH.md` are verified and audited in [REVIEWS.md](REVIEWS.md). See [WORK](WORK.md), [operations](OPERATIONS.md), [walkthrough](WALKTHROUGH.md), and [continuation prompt](NEXT-CHAT.md).

| Phase | Focus | Evidence needed to finish |
| --- | --- | --- |
| 0 | Problem statement and scoring | Identify the three components, mandatory contract, scoring weights and walkthrough questions. See below. |
| 1 | Dataset and expected behaviour | Review the [catalogue checks and all 40 cases](DATASET.md). Agree how to handle requests that cannot be fulfilled as written. |
| 2 | Requirements and product scope | Write acceptance criteria for M1–M6. Resolve diet, allergens, budget precedence, fees, location, ETA, cart edits, cancellation and consent. |
| 3 | Documentation and development plan | Agree on document ownership, milestones, dependencies and scope based on deadline and hosting budget. |
| 4 | Technology selection | Compare deployment, streaming, transaction support, MCP compatibility, latency and cost. Record the choices and trade-offs. |
| 5 | High-level design | Maintain [ARCHITECTURE.md](../ARCHITECTURE.md) with component boundaries, trust boundaries, deployment and the order flow for both clients. |
| 6 | Database and domain model | Define entities, relationships, constraints, indexes, migrations and repeatable seeding with stable IDs. |
| 7 | Low-level design | Specify state transitions, transaction boundaries, concurrency, retries, confirmation expiry and recovery from failures. |
| 8 | Commerce API and MCP contracts | Define typed requests, responses, errors and authentication. Show how quantity changes, swaps and removals work through MCP. |
| 9 | Agent architecture and guardrails | Specify when to act, clarify or refuse. Map each safety rule to a server check and an adversarial example. |
| 10 | UI and UX | Review flows for streaming chat, trace, live cart, confirmation, tracking, accessibility, errors and mobile use. |
| 11 | Freeze and global test readiness | Freeze the complete design ([F001](baselines/F001.md) / [F002](baselines/F002.md)). Complete 100%-requirement test planning ([TEST-PLAN.md](TEST-PLAN.md)), global harness (`HARNESS`), `T2` controls, and shared contract/critical safety executable tests (`TCONTRACT`, `TSAFETY` → `GREADY`), plus workstream test plans (`TDB`–`TOBS`) and blocked live drivers before any product development. |
| 12 | Parallel implementation and integration | Use the frozen test baseline. Build independent modules concurrently, integrate read and checkout first, then tracking and Genie in parallel. Verify both paths together and demonstrate a real MCP client. |
| 13 | Integration, security and performance | Exercise concurrent orders, user isolation, stale previews, injection, unavailable items, timeouts and simulator recovery. Record regressions and latency. |
| 14 | Bonus features | Demonstrate at least one live feature. Consider Hinglish, contextual suggestions, voice and shared orders as time permits. |
| 15 | Deployment and production verification | Verify public endpoints, fresh-user setup, streaming, logs, secret handling and rollback. Repeat checkout from a real remote client. |
| 16 | Final evaluations and documentation | Run all 40 supplied cases as the project target. Publish measured metrics, failures, reproduction steps and architecture. |
| 17 | Demo and interview preparation | Rehearse safe checkout, a rejected unsafe action, an ambiguous request and a real evaluation failure with its fix. |

## Scoring and acceptance evidence

| Area | Points | What to demonstrate |
| --- | ---: | --- |
| M1 · Auth and data model | 10 | Signup, login, address, diet, allergens, default budget and isolation across two users. |
| M2 · Commerce | 15 | Cuisine, veg, price, rating and ETA filters, menus, cart, closed-store rejection and simulated order progression. |
| M3 · MCP | 20 | Eight typed tools, authenticated Streamable HTTP, a real client and rejection of missing or expired confirmation IDs. |
| M4 · Agent | 20 | Multi-turn edits, one useful question when ambiguous, current cart preview and explicit approval before placement. |
| M5 · Guardrails | 15 | Code enforces diet and allergen restrictions, asks again above ₹2,000 and ignores instructions inside catalogue data. |
| M6 · Evals | 10 | Run at least 25 supplied cases end to end. Report success, constraint violations, average tool calls, latency and cost in README.md. |
| Engineering | 10 | Public GitHub repository created after brief unlock, deployment, README.md, ARCHITECTURE.md, maintainable code and tests. |

Plan for streaming replies, readable tool calls and a live cart from the first Genie flow. Integrate pushed tracking at JOIN and Hinglish at EXTRAS. Defer preference memory under the [current release cut](PREFREEZE.md).

## Contract to preserve

- Every `POST /api/eval/token` creates a fresh user from a profile such as `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}` and returns `{"token":"..."}`. Support `veg`, `jain`, `eggetarian` and `nonveg`.
- Accept the user's bearer token at `/mcp`. Expose `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`. Genie uses these same tools.
- Preserve source IDs. Compute ETA from prep time plus distance-based travel. Simulate PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED.
- Require a valid, unexpired confirmation ID from `preview_order` for `place_order`. Proposed additional tests cover replay, cross-user use and edits after preview. Decide how to verify explicit approval in external clients before finalising the contract.

## Working practice

After every phase a fresh subagent must independently review consistency across all documents. Report findings to the user, resolve contradictions and update [the review register](REVIEWS.md) per [AGENTS.md](../AGENTS.md).

The grader runs 15 hidden tasks directly against MCP. Exercise safety checks without Genie as well as through chat. Global contract and critical safety suites (`GREADY`) run before any coding, and every workstream writes its own behavioural tests first (`TDB`–`TOBS`) before implementing features. Never silently weaken or delete tests. For any later change, revise affected contracts and tests first. Record the new baseline, update documents and repeat affected integrations. Keep a redacted trace of a genuine failure, its cause, the correction and the rerun for the walkthrough. Be ready to explain why code validates confirmations and how Genie decides whether to ask or act.

