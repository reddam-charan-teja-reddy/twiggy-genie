# Phase 3 · Development and documentation plan

## How to use this plan

The [18-phase roadmap](ROADMAP.md) orders decisions. The [execution agreement](EXECUTION.md) and [ADR 004](decisions/004-hybrid-tdd.md) control the freeze, global contract/safety readiness (`GREADY`), workstream-specific incremental TDD, and parallel build graph. This document describes integrated outcomes. Its dependencies determine when milestones can be demonstrated, not when each contributor starts. The owner removed calendar pressure and deferred live credentials. Keep the ₹4,000 total ceiling. See [the release cut](PREFREEZE.md). Repository URL and live environment remain unverified. Use dependencies and exit evidence instead of fictional dates, staff assignments or progress percentages. The project owner decides scope and spending. The implementing contributor maintains the corresponding document and tests in the same change.

## Documentation map

| Phase | Authority or planned file | Required content and review |
| --- | --- | --- |
| 0–1 | [Brief](BRIEF.txt), [source guide](../twiggy-dataset/README.md), [review](DATASET.md), [casebook](CASEBOOK.md) | Frozen requirements, source anomalies and reproducible counts. Never edit raw inputs to create an easier evaluation. |
| 2 | [PRD](PRD.md) | User behaviour, IDs, priorities, unanswered Q01–Q18 and acceptance boundaries. Amend explicitly if product choices change. |
| 3 | This document and [verification](VERIFICATION.md) | Milestones, dependencies, documentation owners by task, scoring coverage, test IDs and metric definitions. |
| 4 | [Stack](STACK.md) and [ADR 001](decisions/001-stack.md) | Trade-offs, external sources, unresolved dependencies, validation experiments and reversal conditions. |
| 5 | [Root ARCHITECTURE.md](../ARCHITECTURE.md) | System context, both client paths, deployment, trust boundaries, checkout sequence, outage handling, cost and scaling. Make this the submission document. |
| 6 | [Domain model](DATA-MODEL.md) | ERD, keys and ownership, amounts, timestamps, constraints, indexes, retention, migrations and re-seeding. |
| 7 | [Low-level design](LLD.md) | Module responsibilities, signatures, state machines, lock ordering, retries, consent, restart recovery and error taxonomy. |
| 8 | [Contract design](CONTRACTS.md) plus planned generated schemas | HTTP routes and examples, all tool inputs/outputs, transport, error retryability, token lifecycle, edit semantics and real-client procedure. |
| 9 | [Agent design](AGENT.md) | Ask versus act decision table, conversation state, memory, model context, policy matrix, injection handling and limits. |
| 10 | [UX design](UX.md) | Desktop and mobile layouts, accessible navigation, cart, tracking, permission prompts, loading, empty, offline and recovery states. |
| 11 | Freeze manifests ([F001](baselines/F001.md) preserved, [F002](baselines/F002.md) active), [TEST-PLAN.md](TEST-PLAN.md), global harness & `GREADY` suites (`TCONTRACT`, `TSAFETY`), workstream test plans (`TDB`–`TOBS`) | Versioned freeze followed by 100%-requirement test planning, shared harness, `T2` controls, global mandatory contract/safety tests, red evidence, live drivers and blocked-environment tracking. |
| 12–14 | Implementation, tests, changelog and decision records | Each increment links requirement, implementation, test, observable evidence, migration risk and rollback. |
| 15–16 | Planned docs/OPERATIONS.md, eval reports and root README | Setup from clean clone, environment variables without secrets, deployment, health checks, rollback, redacted logs, measured results and limitations. |
| 17 | Planned docs/WALKTHROUGH.md | Demonstrate the deployed flows and explain one real issue with before-and-after evidence. |

Avoid maintaining two competing specifications. A new decision record states date, status, requirement, alternatives under the same criteria, choice, why, consequences, verification and superseded record. Distinguish proposed, accepted, rejected and superseded. Link to the actual evidence. Do not fabricate acceptance dates.

## Integration milestones after the Phase 11 test gate

| Milestone | Depends on | Build and demonstrate | Stop conditions |
| --- | --- | --- | --- |
| A · Reproducible foundation | Global `GREADY` gate (`TCONTRACT`, `TSAFETY`) + `TDB` for `DB` | Extend the test workspace with the production build, DB migrations and repeatable seed once `GREADY` and `TDB` pass their red gates. Reuse post-freeze test harness compatibility results. | Reject lost IDs, spice-zero failures, leaked secrets or a non-streaming proxy. |
| B · Identity and read path | A | Signup, login, isolated profile and evaluation token. Search and get_menu from Inspector with a real bearer. Include one location, then all cities. | A second profile sees private state, inconsistent filters or missing dietary data. |
| C · First checkout | B | Cart, view, preview and placement, all mandatory safety checks and explicit approval. Use the concrete script below. Test a stale preview and retry before adding UI complexity. | A missing or invalid confirmation works, or a denial mutates the cart. |
| D · Lifecycle and edits | C | Tracking, cancellation, durable simulation, quantity change, removal, atomic swap and concurrent checkout. Verify all eight tools remotely. | Restart loses status, duplicates an order or reverses a terminal state. |
| E · Genie vertical journey | C for checkout, D only at combined tracking check | Connect streaming chat to the same tools. Add trace, options, cart panel, clarification, confirmation and mobile controls. Connect the prewritten evaluation harness to the first real turn. | Agent calls a private ordering shortcut, leaks credentials or cannot recover after a failed edit. |
| F · Hardening | D and E | Run official baseline plus custom suites, concurrency, integration, security, provider failure and browser checks. Preserve the original failure before fixing. | Unexplained safety failure, hidden data leakage or unverifiable results. |
| G · Additional user value | JOIN, repeat F on combined revision | Integrate Hinglish at EXTRAS. Pushed tracking belongs to JOIN. Defer memory, contextual suggestions, voice and group orders. | Any added path bypasses constraints or undermines core reliability. |
| H · Release and demonstration | F and G scope decision, combined regression | Deploy, test public endpoints from a real client, run final evaluations against a frozen commit, publish measured results and rehearse walkthrough. | Clean clone fails, routes are inaccessible, evaluator needs undocumented credentials or evidence is incomplete. |

### First thin checkout and its controls

Create a fresh Bengaluru veg profile, no exclusions, ₹500. Open R001 and locate D0001 at ₹343. Add one, view cart and preview. Verify quantity, price, address fallback and calculated ETA. Attempt placement with no confirmation ID first. Expect no order. Complete the agreed confirmation protocol and place once, then retry and count orders. Use a fresh profile for D0002 and verify veg rejection. With a separate peanut-allergic profile, reject D0010. These are test instructions. No server has executed them.

Integrate this as soon as BUY prerequisites pass because it tests identity, remote tool plumbing, commerce, totals and transactional safety at once. A demo with only positive outcomes can hide a broken guardrail. Replay the journey through Genie in E, then public deployment in H.

## Branches, review and releases

- Current workspace has no Git repository. The brief requires a public GitHub repo created after unlock. Record actual creation details when available. Never infer unlock time from file timestamps. Review supplied materials and credentials before publication.
- Proposed workflow uses a releasable main and short-lived branches such as feat/cart-preview and fix/stale-confirmation. Prefer small vertical changes. A change description includes requirement IDs, risks, test commands with observed outcomes, screenshots or redacted traces where helpful and rollback steps. No invented team approvals.
- Use the test readiness and promotion rules in [EXECUTION.md](EXECUTION.md) for the pre-implementation red baseline. Keep development, CI, staging and release data separate. Commit migrations and dependency lockfiles. Exclude credentials, local environments, raw private conversations and bearer tokens. Keep provider keys server-side. Require deterministic checks before merge. Run live checks only within verified quota and authorised remaining spend. Never treat mock results as live evidence.
- Tag the evaluated revision only after verifying the deployed build matches it. Record database migration version, prompt and model IDs and catalogue fingerprints. Prefer backwards-compatible changes. If rollout fails, stop traffic to the faulty version, return to the last compatible release and reconcile uncertain orders before retrying.

## Definition of done

At each phase boundary run a fresh independent documentation review per [workspace instructions](../AGENTS.md) and record findings in [reviews](REVIEWS.md).

For each change, confirm positive, negative and boundary cases, relevant ownership checks, deterministic tests, error recovery, observable diagnostics without secrets and updated docs. For UI changes also check narrow screens, keyboard operation and loading/error states. For a transaction also prove retry behaviour, expiry and races. For an agent change compare the same frozen cases before and after. Mark incomplete checks and reasons. Do not claim green CI without a run.

For release, reconcile [the score matrix](VERIFICATION.md) against evidence, including the real-client demonstration. Show at least 25 official cases, aim for all 40, and report every skipped or unreachable check. Publish setup and test-token steps, deployment URLs and architecture. Demonstrate one live bonus if available. Walk through why code validates the preview, how clarification is chosen and one real measured failure.

## Limits and trade-offs

When time is short, cut multiple bonus implementations, weather integration, elaborate memory and optional infrastructure before reducing required safety, real-client or evaluation work. When model cost is constrained, develop with deterministic fixtures, then reserve verified capacity for risk cases and official end-to-end evidence. Never conflate these. If deployment is uncertain, test transport and streaming on the target host before polishing the interface. An unavailable host threatens the entire external evaluation.
