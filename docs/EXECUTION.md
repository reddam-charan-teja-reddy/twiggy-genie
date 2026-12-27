# Working agreement · Hybrid contract-first, global safety gates, and workstream TDD

**Status.** Revised in Phase 11 per [ADR 004](decisions/004-hybrid-tdd.md) (superseding the monolithic global-test barrier of [ADR 002](decisions/002-test-first.md)). Baseline [F001](baselines/F001.md) and [F002](baselines/F002.md) are preserved immutably; permanent multi-chat continuity is recorded under [F003](baselines/F003.md). Phase 12 parallel implementation and sub-phase scheduling follow [PHASE-12.md](PHASE-12.md) and [WORK.md](WORK.md). Use [the readiness record](PREFREEZE.md) and [TEST-PLAN.md](TEST-PLAN.md) for gate-specific evidence.

## 1. Two kinds of order

The roadmap orders design decisions. This file orders test preparation, build work and integration. A milestone in [DELIVERY.md](DELIVERY.md) describes an integrated result. Work on its components can proceed earlier once their prerequisites are met. The gates below implement the hybrid methodology ([ADR 004](decisions/004-hybrid-tdd.md)):

1. **Design first, Phases 5–10.** Write down complete, testable decisions, models, APIs, behavioural expectations and boundaries. Test scenarios and examples are welcome. Do not start building the application yet. The offline source audit is catalogue analysis.
2. **Freeze F, start of Phase 11.** Create one versioned baseline of the whole intended release (`F001`, revised under §6 as `F002`). Freeze means concurrent contributors can rely on that revision. It remains changeable through the process below.
3. **Global preparation, Phase 11.** Complete 100%-requirement test planning ([VERIFICATION.md](VERIFICATION.md) and [TEST-PLAN.md](TEST-PLAN.md)), build the shared test infrastructure (`HARNESS`), and implement global mandatory executable tests covering shared contracts (`TCONTRACT`) and critical cross-cutting safety & scoring oracles (`TSAFETY`). Establish negative controls and meaningful red evidence to pass Global Readiness (`GREADY`) before `BASE` or any production code starts.
4. **Workstream TDD and parallel development, Phase 12 onward.** Each workstream (`DB`, `ID`, `CAT`, `CART`, `CHECK`, `LIFE`, `EDGE`, `GENIE`, `WEB`, `OBS`) satisfies its own workstream readiness gate (`TDB`–`TOBS`) without waiting for unrelated implementation-specific suites. Every feature follows: *Write test → Demonstrate meaningful failure → Implement minimum correct functionality → Pass → Refactor → Run regression → Integrate continuously (`READ`, `BUY`, `TRACK`, `CHAT`, `JOIN`) → Independently verify*. Replace mocks progressively as producer and consumer become ready. Complete `TSYSTEM` before `HARDEN`.
5. **Changes anytime.** Reopen affected decisions when evidence warrants it. For a changed requirement, defect, or newly discovered edge case, update the baseline when needed and write the new or corrected failing test before the corresponding implementation. Recheck impacted consumers and preserve unaffected work.

## 2. Freeze F · what “everything” includes

The original freeze manifest is preserved at [F001](baselines/F001.md) and superseded for Hybrid TDD workflow by [F002](baselines/F002.md). [Candidate hashes](baselines/candidate.json) are a change-detection aid only. Each issued baseline records actual commit or file fingerprints for each input, owner by module, scope, open items, interface versions, fixture revision and relationships so it is reconstructible in a clean checkout. Never stamp a design frozen simply because a document exists.

| Design input | Required contents before freezing | Primary consumers |
| --- | --- | --- |
| Requirements and scope | PRD IDs, official contract, scoring, official case interpretations, feature flags, selected extras, exclusions, error outcomes and quality budgets | Every lane |
| HLD and stack | Service boundaries, runtime and dependency pins, hosting requirements, protocol version, trust assumptions, environment and provider configuration including model identifiers and behaviour limits | Platform, integrations, evaluation |
| Domain and persistence | Entity fields, required vs nullable, identities, constraints, indexes, relation ownership, units, timezone, migration order, seed and fixture fingerprints, retention | Storage, commerce, auth, jobs |
| Use cases and states | Commands, return types, policy tables, lifecycle and consent state machines, clock rules, idempotency, locks, retries, timeout and recovery semantics | Commerce, mocks, model controller |
| Public and internal contracts | Commerce HTTP and evaluation endpoints, MCP tools and metadata, auth, versioning, headers, status/error schemas, edit and consent flows, application ports, stream events and sequence cursors | All producers and consumers |
| Agent and UX | Tool permissions, turn context and stop rules, model settings, prompt revision, transcript fixtures, user actions, accessibility, loading states and reconnect behaviour | Agent, UI, browser tests |
| Test oracles and operations | Traceability IDs, independent expected outcomes, environment matrix, commands to be provided, deployment and rollback assumptions, observability and redaction, live-run budget and allowed skips | Testing, CI and release |

Before F, resolve incompatible assumptions jointly at the owning interface. Walk the same checkout, expired preview, edit, additional approval, failed placement, cancellation race and reconnect across every document. Review exact fields, amounts, limits, ordering, identifiers and error visibility. Every blocking question must have an answer. A deferred feature needs an explicit scope exclusion and no dependencies from the active release. A later addition gets its own freeze and tests before implementation. Never defer a required capability under this label.

Dependency research may use documentation, recorded examples and non-product inspection. Move runnable integration experiments into the post-freeze test harness. If a technology fails a compatibility check, revise the baseline and affected tests before coding. A selected model or provider configuration is a design choice until actual evidence exists.

## 3. Hybrid readiness gates and test integrity

### Six explicit readiness gates

1. **Global Design Readiness (`FREEZE`):** Architecture, 17-relation data model, OpenAPI/MCP contracts (`v1.json`), guardrails, UX, 100%-requirement test plan ([VERIFICATION.md](VERIFICATION.md) + [TEST-PLAN.md](TEST-PLAN.md)), and lane ownership are frozen and independently reviewed.
2. **Global Test Infrastructure Readiness (`HARNESS`):** Test-only package manifests, Vitest/Playwright runners, CI definitions, black-box HTTP/MCP/SSE/eval drivers, isolated DB strategy, `FakeClock`, deterministic IDs, concurrency barriers, synthetic failure injection, `FakeModelInterpreter`, canonical dataset/adversarial fixtures, generated contract schema validators, and `T2` negative controls are verified without production handlers, routes, policies, migrations, or UI.
3. **Shared Contract & Critical Safety Readiness (`GREADY` = `TCONTRACT` + `TSAFETY`):** Global mandatory executable tests are written, verified with `T2` known-bad controls, and show meaningful failing assertions against test ports before `BASE` starts:
   - `TCONTRACT`: OpenAPI/MCP schema validation (all 40 schemas, 18 HTTP paths, 8 MCP tools), producer-consumer contract compatibility, auth/CSRF/ownership boundaries, and cross-module error semantics.
   - `TSAFETY`: Shared domain invariants, dietary & allergen restrictions (`SAFE-01`), budget enforcement & `> ₹2,000` high-value approval (`SAFE-02`), confirmation state machine & duplicate-order prevention, critical checkout acceptance cases (e.g. `R001`/`D0001`, veg/peanut rejections, `₹2,000` vs `₹2,114`), prompt-injection controls (`SAFE-03`), critical transaction/concurrency expectations, and official 40-case / `C01–C30` / `S01–S30` scoring oracles.
4. **Individual Workstream Readiness (`TDB`–`TOBS` → `DB`–`OBS`):** Before writing production code for any feature slice, the workstream must satisfy: (a) frozen lane design/contracts and `GREADY` / `BASE` availability; (b) stable upstream contract interfaces (using canonical doubles where siblings are not yet built); (c) documented acceptance criteria and fixtures; (d) disjoint file ownership in [WORK.md](WORK.md); and (e) executable tests for that feature slice (`TDB`–`TOBS`) written FIRST and demonstrating meaningful red or negative-control failure. Unfinished implementation-specific tests in an unrelated workstream (e.g. frontend component tests in `TWEB`) never block another ready workstream (e.g. `ID` or `DB`).
5. **Cross-Workstream Integration Readiness (`READ`, `BUY`, `TRACK`, `CHAT`, `JOIN`, `HARDEN`, `EXTRAS`, `COMBINED`):** Producer and consumer replace mocks progressively as soon as both sides pass their lane tests. Each integration gate runs both sides' contract suites, real transport/DB checks, and previously integrated regressions. `TSYSTEM` (full cross-stack `C01`–`C30`, `S01`–`S30`, security, load/latency, and deployment checks) completes before `HARDEN` without blocking `BASE` or early parallel lanes.
6. **Release Readiness (`RELEASE`):** Deployed persistent service, real remote MCP client (`2025-11-25`), verified 40-case evaluation metrics in `README.md`, cost ledger within ₹4,000, rollback verification, `WALKTHROUGH.md`, and final independent audit.

### Red evidence, controls, and test integrity

| Observed result before implementation | Meaning | Can it count as red evidence? |
| --- | --- | --- |
| Test fails its intended assertion against an unimplemented test port or deliberately incomplete response | Behaviour missing and test discriminates | Yes, label the target and preserve output |
| Dependency import fails, test cannot compile, bad path or malformed fixture | Harness error | No. Fix test plumbing. |
| No deployed URL, API key, running server or production DB | External prerequisites absent | No. Keep the executable test written and marked blocked in the visibility register. Require a deterministic offline control now and real run before accepting the integration gate. |
| Schema fixtures and harness self-tests already pass | Test infrastructure or existing source fact verified | Record green accurately. Do not invent an initial failure. |
| Mock-only happy path passes | Consumer can use the fixture | Never proof the real provider works. |

**Test Integrity.** Implementation agents must never silently weaken, delete, skip, or rewrite existing acceptance tests to make incorrect code pass. Do not enable a blanket "expected failure" switch. If an expectation is genuinely wrong: (1) document the discrepancy and cite the authoritative requirement; (2) explain the proposed correction; (3) obtain independent review; (4) update the baseline revision and test; and (5) preserve prior failure evidence. Newly discovered edge cases remain extensible throughout development and require a failing test before implementing the fix.

## 4. Parallel dependency graph

Each row is a deliverable with one writer role. Rows with all prerequisites met may proceed together. A comma means all listed outputs are needed. Workstream test nodes (`TDB`–`TOBS`) depend only on `HARNESS` (never on sibling implementation lanes) so test authoring and workstream readiness proceed independently. Only tasks with a stable interface and separate writable paths run together.

| ID | Requires | Writer and output |
| --- | --- | --- |
| HLD | — | Architecture baseline and reviewable open decisions |
| DATA | HLD | Domain modeller defines persistence and identity boundaries |
| LLD | DATA | Use-case owner defines transitions, ports, atomicity and retries |
| API | LLD | Contract owner defines typed HTTP, tool, event and error schemas |
| AGDES | API | Agent designer proposes intended behaviour and transcripts for review |
| UXDES | API | UI designer specifies interactions against proposed contracts |
| FREEZE | AGDES, UXDES | Integrator reconciles both journeys and all Phase 6–10 artefacts, then records F |
| HARNESS | FREEZE | Shared test infrastructure, canonical fixtures, generated validators, CI and T2 controls |
| TCONTRACT | HARNESS | Global shared API/MCP schema, producer-consumer, auth-boundary and error tests |
| TSAFETY | HARNESS | Global critical safety, diet/allergen/budget/high-value/duplicate/injection/race tests and eval oracles |
| GREADY | TCONTRACT, TSAFETY | Global readiness gate (shared contract and critical safety evidence verified) |
| BASE | GREADY | Platform composition skeleton, build, config and shared generated bindings |
| TDB | HARNESS | Storage lane incremental TDD suite (migrations, 17-relation constraints, seed, cleanup) |
| TID | HARNESS | Identity lane incremental TDD suite (signup/login, `/api/eval/token`, isolation, CSRF) |
| TCAT | HARNESS | Catalogue lane incremental TDD suite (search, menu, haversine ETA, pure policy) |
| TCART | HARNESS | Cart lane incremental TDD suite (single-restaurant, 8 Edit actions, Task rules) |
| TCHECK | HARNESS | Checkout lane incremental TDD suite (previews, BUDGET/NORMAL/HIGH, atomic place, STATUS) |
| TLIFE | HARNESS | Orders/simulator lane incremental TDD suite (lifecycle, cancel race, SSE events) |
| TEDGE | HARNESS | Server adapter lane incremental TDD suite (Express routes, `/mcp` Streamable HTTP, limits) |
| TGENIE | HARNESS | Agent lane incremental TDD suite (`Proposal` validation, turn leases, question binding, MCP client) |
| TWEB | HARNESS | Frontend lane incremental TDD suite (desktop/mobile UI, modal/focus a11y, SSE reconnect) |
| TOBS | HARNESS | Observability lane incremental TDD suite (redaction, metrics, eval runner & scorer) |
| DB | BASE, TDB | Storage owner implements migrations, seed, clean reset and upgrade checks |
| ID | BASE, TID | Identity owner implements auth, profile and eval token services |
| CAT | BASE, TCAT | Catalogue owner implements search, menu, eligibility and ETA |
| CART | BASE, TCART | Cart owner implements edits, version checks and receipts |
| CHECK | BASE, TCHECK | Checkout owner implements preview, multi-step approval and placement |
| LIFE | BASE, TLIFE | Orders owner implements history, transitions, simulator and status read model |
| EDGE | BASE, TEDGE | Adapter owner implements HTTP and `/mcp` adapters |
| GENIE | BASE, TGENIE | Agent owner implements conversation controller and HTTP MCP client |
| WEB | BASE, TWEB | UI owner implements accessible views and interaction logic |
| OBS | BASE, TOBS | Observability owner implements redaction, tracing and eval scorer |
| READ | DB, ID, CAT, EDGE | Integrate two-owner identity, seed, token, menu and search on real transport |
| BUY | READ, CART, CHECK, LIFE | Integrate server policies, preview, order creation, retries and race tests |
| TRACK | BUY | Verify lifecycle, edits, cancellation and simulator recovery on real orders |
| CHAT | BUY, GENIE, WEB, OBS | Verify streaming Genie checkout through the real MCP path |
| JOIN | TRACK, CHAT | Verify pushed tracking (`LIVE-01`), end-to-end isolation, failures and all integrated contracts |
| TSYSTEM | HARNESS | Complete cross-stack `C01`–`C30`, `S01`–`S30`, 40-case runner, security, load and deploy checks |
| HARDEN | JOIN, TSYSTEM | Full regression, reproducible evaluations, security and performance review |
| EXTRAS | JOIN | Integrate frozen G/bonus features (`BONUS-01` Hinglish) with tests written first |
| COMBINED | HARDEN, EXTRAS | Rerun HARDEN on the combined revision if EXTRAS changed it. Otherwise verify identical revision. |
| RELEASE | COMBINED | Verify deployed client, measured runs, rollback and walkthrough |

**Why independent starts are possible.** After `GREADY` passes, `BASE` provides the shared skeleton. Each lane (`DB`..`OBS`) only requires `BASE` plus its own workstream tests (`TDB`..`TOBS`), which can be authored independently of sibling lanes. No lane waits for unrelated implementation-specific tests (for instance, `ID` does not wait for `TWEB` or `TSYSTEM`). Progressive integration replaces doubles with real implementations at `READ`, `BUY`, `TRACK`, `CHAT`, and `JOIN`. Real storage adapters are exercised with `DB` at `READ`/`BUY`.

**Milestone correspondence.** A covers `BASE` and `DB`. B matches `READ`. C matches `BUY`. D matches `TRACK` and E matches `CHAT`, then `JOIN`. F covers `HARDEN` (with `TSYSTEM`). `LIVE-01` integrates at `JOIN`. `BONUS-01` Hinglish develops with its own workstream tests and integrates at `EXTRAS` before `COMBINED`. H matches `RELEASE`. The first integrated checkout remains the [concrete R001 script](DELIVERY.md).

## 5. Coordination across concurrent chats and branches

1. Start from the same commit and freeze ID. Record task ID, writer, owned paths, upstream revision, dependencies, consumers, test command, status and handoff in a shared work register before simultaneous implementation. Use [the work register](WORK.md) under the [main instructions](../AGENTS.md). No assignments or active branches exist yet.
2. Use short-lived branches and separate worktrees or equivalent isolated checkouts. Never allow two writers to edit a shared file concurrently. The integrator owns root manifests, lockfile, CI, composition root and shared contract generation. The storage owner allocates migration order. Feature writers request changes through the owner. Avoid concurrent package installs or schema generation into one workspace.
3. Give each test worker a separate schema or database, ports, temporary files, profile and clock. No global reset against a shared database. Concurrency tests intentionally share only their own isolated fixture using independent connections and explicit barriers. Preserve immutable reference fixtures.
4. Merge small changes against the newest integration revision. Run producer and consumer tests, then the nearest real integration suite. Serialize shared migrations and lockfile updates. Disable unfinished external routes until full policy checks pass. A conflict in semantics requires revalidation, even when Git reports a clean merge.
5. If blocked, record the missing contract or evidence, owner and the smallest unblock action. Continue independent lanes. If A waits for B and B waits for A, stop those tasks, extract the shared contract or fixture into a predecessor and re-evaluate the graph. Never hold a shared file or database lock while waiting on a human decision.
6. End each task with the actual revision, changed files, commands and results, test-double limitations, outstanding failures, next consumer and rollback information. The next chat checks the live tree and register before assuming a dependency is ready.

## 6. Revising any decision

Design, stack, models, API shapes, tests, branch policy and this process can all change. Preserve the original competition contract and historical evidence. If a requested change conflicts with the brief, explain the impact and preserve a compatible external path. Use an ordinary documented correction for editorial changes. For behaviour changes use the sequence below.

1. Describe the problem and evidence, affected requirement and test IDs, current baseline, alternatives and expected benefit. Distinguish a bug in code, a bad requirement, an incorrect oracle and an enhancement.
2. Identify affected producers, consumers, stored data, migrations, cached state, model prompts, docs, metrics and release compatibility. Pause only work relying on the unstable interface. Unaffected lanes can continue pinned to their known revision.
3. Update the authoritative design and decision history. For breaking changes prefer additive expansion → migrate readers and writers → verify → retire old shape after consumers have switched. Record rollback and data implications. Publish a new baseline with a precise diff and any updated task dependencies.
4. Before implementing changed behaviour, revise the expected outcomes and add regression tests. Demonstrate the failure on the previous implementation or an appropriate negative control. If an oracle was faulty, preserve the old result and explain the corrected expectation independently. Do not weaken an assertion merely to make CI pass.
5. Rebase affected lanes onto the new baseline, regenerate shared fixtures once and run both sides of each boundary. Reopen the affected joins and downstream evidence. Do not combine incompatible revisions or metrics. Restore the previous compatible combination if validation fails.

**Example.** Introducing a delivery fee changes cart totals, budget comparisons, preview validity and the extra confirmation threshold. Revise the pricing policy, API examples, UI breakdown, high-value controls and eval oracles first. A ₹2,000 subtotal plus ₹1 now needs extra approval. Add that failing regression and retain an exact ₹2,000 final-total control before changing the calculator. Reject previously issued previews whose payable amount changed. Catalogue import work can continue if its contract is unaffected.

<a id="dependencies"></a>

### Parallel development dependencies

Map all 42 work items and 65 prerequisite edges from section 4. Global contract (`TCONTRACT`) and critical safety (`TSAFETY`) gate `GREADY` and `BASE`. Each workstream (`DB`–`OBS`) writes its own incremental test suite (`TDB`–`TOBS`) independently before implementing, then integrates progressively through `READ`, `BUY`, `TRACK`, `CHAT`, `JOIN`, `HARDEN`, `EXTRAS`, `COMBINED`, and `RELEASE`. [Open SVG](svg/dependencies.svg)

<!-- diagram: dependencies | Parallel development dependencies | Map all 42 work items and 65 prerequisite edges from section 4. -->
```mermaid
flowchart TD
    HLD --> DATA
    DATA --> LLD
    LLD --> API
    API --> AGDES
    API --> UXDES
    AGDES --> FREEZE
    UXDES --> FREEZE
    FREEZE --> HARNESS
    HARNESS --> TCONTRACT
    HARNESS --> TSAFETY
    TCONTRACT --> GREADY
    TSAFETY --> GREADY
    GREADY --> BASE
    HARNESS --> TDB
    HARNESS --> TID
    HARNESS --> TCAT
    HARNESS --> TCART
    HARNESS --> TCHECK
    HARNESS --> TLIFE
    HARNESS --> TEDGE
    HARNESS --> TGENIE
    HARNESS --> TWEB
    HARNESS --> TOBS
    HARNESS --> TSYSTEM
    BASE --> DB
    TDB --> DB
    BASE --> ID
    TID --> ID
    BASE --> CAT
    TCAT --> CAT
    BASE --> CART
    TCART --> CART
    BASE --> CHECK
    TCHECK --> CHECK
    BASE --> LIFE
    TLIFE --> LIFE
    BASE --> EDGE
    TEDGE --> EDGE
    BASE --> GENIE
    TGENIE --> GENIE
    BASE --> WEB
    TWEB --> WEB
    BASE --> OBS
    TOBS --> OBS
    DB --> READ
    ID --> READ
    CAT --> READ
    EDGE --> READ
    READ --> BUY
    CART --> BUY
    CHECK --> BUY
    LIFE --> BUY
    BUY --> TRACK
    BUY --> CHAT
    GENIE --> CHAT
    WEB --> CHAT
    OBS --> CHAT
    TRACK --> JOIN
    CHAT --> JOIN
    JOIN --> HARDEN
    TSYSTEM --> HARDEN
    JOIN --> EXTRAS
    HARDEN --> COMBINED
    EXTRAS --> COMBINED
    COMBINED --> RELEASE
```

<a id="tdd"></a>

### Hybrid test-first workflow

Combine global design freeze, global shared contract and critical safety readiness (`GREADY`), and per-workstream incremental TDD (`Write test → Red → Implement → Pass → Refactor → Integrate`). An unavailable external service is never red evidence. [Open SVG](svg/tdd.svg)

<!-- diagram: tdd | Hybrid test-first workflow | Combine global design freeze, global shared contract and critical safety readiness, and per-workstream incremental TDD. -->
```mermaid
flowchart TD
    A[Contract-first design and test plan] --> F[Freeze baseline]
    F --> H[Build global harness and controls]
    H --> G[Shared contract and critical safety tests]
    G --> Q{GREADY?}
    Q -->|No| G
    Q -->|Yes| W[Workstream tests before feature code]
    W --> R[Demonstrate meaningful red failure]
    R --> D[Implement minimum code and pass]
    D --> I[Progressive CI integration]
    I --> V[Hardening and release verification]
```

<a id="revision"></a>

### Changing a baseline

Keep unaffected lanes moving while a decision is reopened. Never combine incompatible revisions. Reopen the relevant gates and preserve the earlier evidence so a future contributor can explain the change. [Open SVG](svg/revision.svg)

<!-- diagram: revision | Changing a baseline | Keep unaffected lanes moving while a decision is reopened. -->
```mermaid
flowchart TD
    N[New evidence] --> A[Identify impacted consumers]
    A --> U[Unaffected lanes stay pinned]
    A --> B[Revise design and record rationale]
    B --> C[Publish baseline diff]
    C --> D[Change tests and demonstrate failure]
    D --> E[Implement correction]
    E --> G[Recheck consumers and joins]
    U --> G
    G --> H[Record compatible results and update docs]
```
