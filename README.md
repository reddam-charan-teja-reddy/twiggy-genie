# Twiggy Genie

Order food through an external MCP assistant or Twiggy’s own streaming chat. Both paths must use the same per-user tools and enforce the same commerce rules. Fulfilment is simulated.

**Phase 14 Complete & Closed (`VERIFIED`, Phases 15–17 `RELEASE` / live evals / walkthrough next):** Design frozen at [F001](docs/baselines/F001.md), Hybrid TDD workflow adopted at [F002](docs/baselines/F002.md), and continuity/Phase 12 baseline issued at [F003](docs/baselines/F003.md). Phases 0–14 (`BASE`–`WEB`, `READ`–`JOIN`, `TSYSTEM`, `HARDEN`, `EXTRAS`, `COMBINED`) are verified and independently audited in [REVIEWS.md](docs/REVIEWS.md): `BONUS-01` Hinglish live browser E2E & failure-path parity (`HI-01`–`HI-06`), `BONUS-02`..`04`/`MEM-01` exclusion checks, secondary `UX.md §5` browser checks (failed allergy banner, `Decline` modal close + `NOT_PLACED`, live `UNKNOWN` commit recovery, modal/chat long text wrapping), `appendDeltaText` streaming parity, and `TxOverlay` read-cloning optimization (**`141/141` offline Vitest tests across `30/30` files; `[HARDEN BENCHMARK] reads(n=100) mean=17.83ms p95=25.98ms`, `writes(n=50) mean=15.32ms p95=21.15ms`; `14/14` Playwright browser tests passing** across `desktop-1280` & `mobile-320`). [Read the Phase 12 plan](docs/PHASE-12.md), [new-chat handoff](docs/HANDOFF.md), and [next-chat prompt](docs/NEXT-CHAT.md). Live external provider trials (`GEMINI_API_KEY`, `SUPABASE_URL`), PostgreSQL 17 daemon runs (`TEST_DATABASE_URL`), remote `/mcp` (`TWIGGY_LIVE_URL`), deployment, and live end-to-end scores remain pending (`BLOCKED_EXTERNAL_PREREQUISITE`).

| Question | Document |
| --- | --- |
| Where are all the editable diagrams and exports? | [Diagram atlas](docs/DIAGRAMS.md) |
| What fits the ₹4,000 release? | [Pre-freeze decisions](docs/PREFREEZE.md) and [OpenAPI candidate](docs/contracts/v1.json) |
| What exactly did the organiser require? | [Original text](docs/BRIEF.txt) and [source data guide](twiggy-dataset/README.md) |
| What is the sequence and grading contract? | [Roadmap](docs/ROADMAP.md) |
| What does the dataset contain and where are its traps? | [Data findings](docs/DATASET.md) and [all 40 profiles, prompts, expectations and counts](docs/CASEBOOK.md) |
| What should the product do and which questions remain? | [PRD and Q01–Q18](docs/PRD.md) |
| How does the system work? | [High-level architecture](ARCHITECTURE.md) and [topology decision](docs/decisions/003-topology.md) |
| How is data owned and versioned? | [Domain and data model](docs/DATA-MODEL.md) |
| How do checkout, retries and approval work? | [Low-level design](docs/LLD.md) |
| What crosses service boundaries? | [Contract design](docs/CONTRACTS.md) |
| When does Genie clarify, act or stop? | [Agent design](docs/AGENT.md) |
| How does the ordering interface behave? | [Responsive UX](docs/UX.md) |
| What work is active? | [Work register](docs/WORK.md) |
| Who checks phase consistency? | [Review instructions](AGENTS.md) and [review register](docs/REVIEWS.md) |
| What must happen before coding? | [Hybrid TDD gates, dependency graph and revision process](docs/EXECUTION.md), [ADR 004](docs/decisions/004-hybrid-tdd.md), and [historical ADR 002](docs/decisions/002-test-first.md) |
| What gets built when? | [Delivery and documentation plan](docs/DELIVERY.md) |
| How will we prove safety and score honestly? | [Traceability, 60 custom scenarios and metrics](docs/VERIFICATION.md) |
| Which technologies are proposed and why? | [Comparison](docs/STACK.md) and [decision record](docs/decisions/001-stack.md) |

Run `python scripts/audit_dataset.py` with Python 3.12 from the root to check the supplied data against the casebook. It uses the standard library and makes no network calls. This is an offline consistency check only.

Before submission add real setup commands, deployment URLs, environment variable names, token instructions, MCP configuration, tested client versions, measured evaluation results and confirm the architecture still matches the release. Do not publish guessed values.
