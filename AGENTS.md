# Twiggy Genie workspace instructions

Read README.md, docs/HANDOFF.md and docs/EXECUTION.md before continuing. The owner deferred deadlines and credentials. Never gate offline design, freeze or deterministic test work on paid access. Respect the current phase. Treat the supplied brief and dataset as read-only sources. Keep proposals, verified observations and implemented behaviour distinct.

## Required phase-end review

The project owner explicitly requests a fresh independent subagent after **every phase**, including phases completed together in one chat. After updating the phase documents and status, delegate a read-only review of the entire documentation set and relevant source or test evidence to a new reviewer. Do not have the reviewer review its own edits or spawn further reviewers. The parent owns corrections.

Require a report with phase, scope, severity, file and section, conflict or risk, recommended correction and residual uncertainty. Check the original brief, source guide, contracts, data model, architecture, tests, dependency order, handoff and claims about actual work. Record findings even when there are none in docs/REVIEWS.md. Report them to the user in the same turn. Correct issues within scope, recheck the affected documents and show what remains open. Do not advance dependent work on a known blocking contradiction. If delegation is unavailable, disclose the missing independent review and leave it pending.

This is a documentation and evidence review. It never substitutes for executable tests. Do not freeze, implement or deploy simply because a reviewer saw no contradiction.

## Why each document exists

Paths below are under docs/ unless labelled root. Read the relevant authority before editing. Keep source facts, design proposals, adopted baselines and observed execution separate.

| Document | Why it exists and when to update |
| --- | --- |
| Root README.md | Entry point and eventual reproducible submission. Update current stage, links and verified setup/results. |
| Root AGENTS.md | Persistent workflow, review, diagram, and multi-chat continuity responsibilities. Maintain when the owner changes the working agreement. |
| DIAGRAMS.md and svg/ | Locate each visual and its portable export. Regenerate with scripts/render-docs.cjs whenever an owning diagram changes. |
| HANDOFF.md | Resume without chat history. Keep current action, blockers, evidence and exceptional continuity notes. |
| NEXT-CHAT.md | Current verified copy-paste-ready continuation or recovery prompt for starting the next conversation. Regenerate at every sub-phase end or interruption. |
| ROADMAP.md | Ordered phases and scoring obligations. Update at every transition. |
| BRIEF.txt and root twiggy-dataset/README.md | Original grading contract and supplied field guide. Preserve as received. |
| DATASET.md and CASEBOOK.md | Interpret anomalies and reproduce all 40 inputs. Only regenerate the casebook via the offline audit after reviewing source changes. |
| PRD.md | Product intent, requirement IDs and trade-offs. Reconcile changed behaviour before coding. |
| DELIVERY.md | Deliverables and integrated demonstrations. Update when scope or promotion conditions change. |
| EXECUTION.md | Freeze rules, task dependencies, revision process and parallel ownership. Recheck the graph after scheduling changes. |
| PHASE-12.md | Authoritative Phase 12 sub-phase plan, ownership, integration gates, risks, rollback, and exit criteria. Update on sub-phase closure or schedule changes. |
| WORK.md | Live task register. Locate the actual owner, revision, path conflicts, progress and evidence before scheduling. |
| VERIFICATION.md | Trace requirements to planned cases and metric definitions. Keep measured results separate. |
| REVIEWS.md | Independent findings, remediation and unresolved risks. Append after every review. |
| STACK.md and decisions/001-stack.md | Compare technologies and record the proposed selection and validation status. |
| decisions/002-test-first.md, decisions/004-hybrid-tdd.md and decisions/003-topology.md | Explain the workflow and deployment trade-offs. ADR 004 supersedes the monolithic global-test gate of ADR 002 while preserving test-first discipline. |
| Root ARCHITECTURE.md | System boundaries, trust, deployment and recovery. Reconcile with integrated behaviour. |
| DATA-MODEL.md | Persistence ownership, constraints and migration order. Update with affected schema decisions. |
| LLD.md | Transaction rules, concurrency, ports and state machines. Update with behaviour changes. |
| baselines/candidate.json and root scripts/check_design.py | Detect pre-freeze changes and validate document structure. A candidate is not a freeze. Never regenerate to hide drift. |
| PREFREEZE.md and contracts/pins.json | Preserve the ₹4,000 total release scope and candidate dependency inventory. Reconcile before F001. |
| contracts/v1.json | Machine-readable HTTP, MCP, event and proposal shapes. Update with CONTRACTS.md and validate before freeze. |
| CONTRACTS.md | Consumer and producer agreement for HTTP, MCP, events and errors. Version before changing either side. |
| AGENT.md (Phase 9) | Governs conversation state, model access, context, consent and adversarial handling. |
| UX.md and planned TEST-PLAN.md and baselines/ | Specify accessible interactions, test oracles and the exact frozen inputs to reproduce each release. |
| Planned OPERATIONS.md and WALKTHROUGH.md | Record verified deployment and recovery procedures, then demonstration steps and an actual failure with its fix. |

## Development documentation and independent progress control

During implementation apply this process at each workstream handoff, integration gate and phase end. A single fresh review can cover coincident boundaries on the same revision.

1. The main agent is accountable for plan adherence and is the only writer of central progress files. Assign each contributor disjoint paths, baseline, acceptance IDs, dependencies and documentation responsibilities in WORK.md. Check the actual tree before starting. Never guess completion from the preceding chat.
2. Each contributor returns changed paths, reason and requirement IDs, affected interfaces, docs updated or why unaffected, before/after test evidence, unresolved failures and rollback. Report at start, blockage, changed scope and handoff. The parent may delegate a scoped documentation update to a separate writer. That writer cannot certify the change.
3. The parent compares the actual diff and test evidence with the frozen revision and planned scope. Update every impacted authority and progress record before review. Record drift instead of silently editing the plan to match implementation. Follow EXECUTION section 6 for changes, including tests before changed behaviour.
4. Delegate a fresh read-only audit. Give the reviewer the baseline, task IDs, changed revision, diff, evidence paths and pending status. Require a two-way check of code against docs and planned requirements against actual evidence. Verify dependencies, negative tests, commands, stale examples, generated schemas, migrations, observability, remaining risks and progress claims. Report unverified claims as such. For phase closure always review the full documentation set.
5. Parent fixes issues, reruns relevant checks and records findings, disposition and the next owner. Obtain a fresh recheck for a blocking development mismatch. No promotion without passing evidence and current docs. If unavailable, mark review pending. Report progress, deviations, fixes and open risks to the user.

Preserve only durable project facts in HANDOFF when losing them would materially affect a future decision. Record the decision, reason, evidence, consequence and reconsideration trigger. Prefer links to the authoritative section. Never save private deliberation, secrets, speculative results or raw sensitive transcripts.

<a id="review"></a>

### Development and independent review

Check progress and document changes before closing each task or phase. During design, evidence means document and source checks. During development it includes the diff and actual test runs. A missing reviewer leaves review pending. [Open SVG](docs/svg/review.svg)

<!-- diagram: review | Development and independent review | Check progress and document changes before closing each task or phase. -->
```mermaid
flowchart TD
    A[Check baseline and WORK] --> B[Assign disjoint paths]
    B --> C[Execute approved work]
    C --> D[Gather evidence and update docs]
    D --> E[Fresh read-only reviewer]
    E --> F{Mismatch?}
    F -->|Yes| G[Parent reports and corrects]
    G --> D
    F -->|No| H[Record review and actual progress]
    H --> I[Check next integration gate]
```

## Diagrams are required engineering documentation

Preserve every significant diagram shown in chat in its owning Markdown document before finishing the turn. Use editable Mermaid, a stable anchor, a purpose, a written walkthrough and relevant failure cases. Preserve the current meaning of earlier sketches when reconciling changes. Keep [the diagram index](docs/DIAGRAMS.md) and standalone SVGs current via [the renderer](scripts/render-docs.cjs). Update affected visuals in the same change as architecture, models, contracts, UX or workflows. Include diagram impact and rationale in WORK and the handoff.

Every independent review must explicitly check diagram completeness against the task and conversation, rendering correctness including visual legibility and clipping, Markdown anchors, SVG parity, and semantic consistency with the design, contracts, dependency table and evidence. Run the documented check when available. Report omissions or unavailable checks in REVIEWS. Parent fixes and rechecks before promotion. Never use a screenshot as the only editable source.

## Permanent multi-chat continuity policy

Development may span multiple conversations without shared chat history. The workspace is the sole authoritative project memory.

- **On conversation start:** Read `AGENTS.md`, `README.md`, `docs/HANDOFF.md`, `docs/EXECUTION.md`, `docs/WORK.md`, `docs/PHASE-12.md` (when in Phase 12), and `docs/NEXT-CHAT.md`. Verify the active baseline, inspect the live workspace tree, reconcile documented progress against actual files/test outputs, check pending independent reviews, and resume from the earliest valid incomplete task.
- **Continuous preservation:** Update `docs/WORK.md`, `docs/HANDOFF.md`, `docs/REVIEWS.md`, `docs/PHASE-12.md`, `docs/ROADMAP.md`, and affected engineering/diagram authorities at every significant milestone without waiting for context exhaustion.
- **Mandatory automatic continuation prompt:** After completing any agreed sub-phase (or checkpointing an interrupted conversation), the main agent must reconcile all subagent work, complete applicable tests and independent reviews, verify the workspace stands on its own without chat history, and write a verified, self-contained, copy-paste-ready continuation (or clearly marked recovery) prompt to [docs/NEXT-CHAT.md](docs/NEXT-CHAT.md) and display the matching prompt in the final response.

