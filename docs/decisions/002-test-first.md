# ADR 002 · Versioned design freeze and test-first development

**Status — Partially superseded by [ADR 004](004-hybrid-tdd.md) (preserved as historical record).** The versioned freeze, contract-first design, negative controls, and test-before-code discipline remain active. The single global gate requiring 100% of all implementation-specific module tests before any implementation is superseded by [ADR 004](004-hybrid-tdd.md) (global contract/safety readiness `GREADY` plus per-workstream incremental TDD).

**Owner direction accepted for planning.** The owner requested a modified TDD sequence, the ability to revise every decision and a combination of parallel and sequential work. The detailed gates in [EXECUTION.md](../EXECUTION.md) implement that direction and remain open to improvement.

## Problem and choice

Different chats can invent conflicting assumptions about prices, order state, authentication and error shapes. Writing tests individually after coding allows those differences to become entrenched. Freeze a complete revision of the intended behaviour and contracts, write executable tests across the whole scope, inspect red evidence and only then start application implementation. Coordinate independent work through owned files, one baseline and explicit integration checkpoints.

## Alternatives and consequences

Purely sequential work delays independent feedback. Unrestricted parallel development lets a producer and consumer both pass incompatible private tests. Per-feature test-first work alone allows some modules to ship before shared expectations exist. A permanent freeze blocks corrections. Versioned snapshots plus controlled revisions preserve a known target while allowing improvement.

Up-front tests require more early design and fixture maintenance. Keep the suite meaningful with independent negative controls and later real integrations. Only affected work pauses for a contract change. Record superseding decisions and old results. No current revision is frozen and no application suite has run.
