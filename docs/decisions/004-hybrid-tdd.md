# ADR 004 · Hybrid Contract-First, Global Safety Gates, and Workstream-Specific TDD

**Status — Accepted for Phase 11 (2026-12-26), superseding the monolithic global-test barrier of [ADR 002](002-test-first.md).** Preserves [ADR 002](002-test-first.md) as historical evidence. Issued under [EXECUTION §6](../EXECUTION.md) as baseline revision [F002](../baselines/F002.md) (preserving [F001](../baselines/F001.md) immutably).

## Context

Under [ADR 002](002-test-first.md), 100% of executable application tests across every module (`TDOMAIN`, `TWIRE`, `TCLIENT`, `TSYSTEM`) had to be completed and verified red at a single global `READY` gate before `BASE` or any module implementation could start. That single gate creates unnecessary sequential blocking across parallel agents and chats (for example, blocking authentication or database work until every frontend Playwright component test is written), while delaying incremental feedback within independent workstreams.

## Decision

Adopt a seven-part hybrid methodology:

1. **Contract-first development.** Freeze architecture, 17-relation data model, OpenAPI/MCP contracts (`v1.json`), guardrails, and UX specifications before coding.
2. **Global test planning.** Maintain 100% requirement-to-test traceability, scenario inventories (`40` official intents, `C01`–`C30`, `S01`–`S30`, `6` Hinglish cases), and independent scoring oracles in [VERIFICATION.md](../VERIFICATION.md) and [TEST-PLAN.md](../TEST-PLAN.md).
3. **Global executable readiness (`GREADY`).** Before `BASE` or any production code starts, complete:
   - **Global Design Readiness (`FREEZE`):** Frozen design baseline (`F002`).
   - **Global Test Infrastructure Readiness (`HARNESS`):** Shared test workspace, Vitest/Playwright runners, canonical fixtures, generated contract bindings/validators, deterministic clock/IDs, concurrency barriers, fault injection, fake model double, environment isolation, CI definition, and passing `T2` negative controls.
   - **Shared Contract & Critical Safety Readiness (`TCONTRACT` + `TSAFETY` → `GREADY`):** Executable shared tests for API/MCP schema validation, producer-consumer compatibility, auth/ownership boundaries, cross-module error semantics, dietary/allergen guardrails, budget & `> ₹2,000` high-value approvals, confirmation state machine, duplicate-order prevention, critical checkout acceptance cases, critical transaction/concurrency expectations, prompt-injection controls, and official evaluation scoring oracles.
4. **Workstream-specific incremental TDD.** Each implementation lane (`DB`, `ID`, `CAT`, `CART`, `CHECK`, `LIFE`, `EDGE`, `GENIE`, `WEB`, `OBS`) has its own prerequisite test gate (`TDB`..`TOBS`) and readiness criteria, independent of unrelated lanes. Within each lane, every feature follows: *Write test → Demonstrate meaningful failure → Implement minimum correct functionality → Pass → Refactor → Regression → Integrate continuously → Independently verify*.
5. **Parallel implementation & progressive integration.** Independent lanes build against verified contracts and canonical doubles, replacing mocks progressively at `READ`, `BUY`, `TRACK`, `CHAT`, and `JOIN`. Full system/load/deployment suites (`TSYSTEM`) gate `HARDEN` without blocking `BASE` or early parallel lanes.
6. **Continuous integration & test integrity.** Implementation agents may never silently weaken, delete, skip, or rewrite acceptance tests. Discrepancies require documented review, baseline update, and preserved prior failure evidence. Newly discovered edge cases require failing tests before fixes.
7. **Independent verification.** Preserve fresh read-only reviews at every phase, workstream handoff, and integration gate per [AGENTS.md](../../AGENTS.md).

## Consequences

- **Positive:** Preserves strict contract-first safety and shared-boundary protection while unlocking genuine parallel workstream TDD without cross-lane bottlenecks.
- **Trade-off:** Requires maintaining explicit readiness criteria at six levels (Global Design, Global Test Infrastructure, Shared Contract & Critical Safety, Individual Workstream, Cross-Workstream Integration, and Release) and ensuring `check_design.py` enforces both global safety prerequisites and workstream-test independence.
- **Reconciliation:** [EXECUTION.md](../EXECUTION.md), [DELIVERY.md](../DELIVERY.md), [VERIFICATION.md](../VERIFICATION.md), [TEST-PLAN.md](../TEST-PLAN.md), [WORK.md](../WORK.md), [ROADMAP.md](../ROADMAP.md), [HANDOFF.md](../HANDOFF.md), [PREFREEZE.md](../PREFREEZE.md), [STACK.md](../STACK.md), [PRD.md](../PRD.md), [AGENTS.md](../../AGENTS.md), [README.md](../../README.md), and `scripts/check_design.py` are updated together under `F002`.
