# Engineering diagrams

Open the first column for editable Mermaid, explanations and constraints. Download the standalone SVG for a slide or offline viewing. These are proposed designs, not execution evidence. Earlier chat sketches are consolidated here using the current approval, lifecycle and dependency rules.

<!-- start -->

| Editable source | Purpose | Export |
| --- | --- | --- |
| [Development and independent review](../AGENTS.md#review) | Check progress and document changes before closing each task or phase. | [SVG](svg/review.svg) |
| [System boundaries](../ARCHITECTURE.md#system) | Locate the two ordering clients and the policy boundary shared with the simulator. | [SVG](svg/system.svg) |
| [Ordering sequence](../ARCHITECTURE.md#order-flow) | Trace a successful purchase through the MCP adapter and one atomic commit. | [SVG](svg/order-flow.svg) |
| [Order lifecycle](../ARCHITECTURE.md#lifecycle) | Identify legal transitions and the cancellation cutoff. | [SVG](svg/lifecycle.svg) |
| [Runtime architecture and safety boundaries](../README.md#readme-architecture) | Detailed end-to-end runtime architecture across browser/MCP entry points, auth isolation, Genie controller, MCP tools, code guardrails, and PostgreSQL 17. | [SVG](svg/readme-architecture.svg) |
| [Agent decision loop](AGENT.md#agent) | Separate retrieval and interpretation from payment authority. | [SVG](svg/agent.svg) |
| [Untrusted data and policy enforcement](AGENT.md#guardrails) | Show how hostile catalogue text is contained even when a model proposes an unsafe action. | [SVG](svg/guardrails.svg) |
| [Authentication and token isolation](CONTRACTS.md#auth) | Distinguish member sessions, server-issued Genie credentials and fresh grader profiles. | [SVG](svg/auth.svg) |
| [Data ownership](DATA-MODEL.md#ownership) | Follow foreign keys from account and catalogue to checkout and history. | [SVG](svg/ownership.svg) |
| [Consent evidence relationships](DATA-MODEL.md#evidence) | Trace a displayed question back to the exact submitted answer. | [SVG](svg/evidence.svg) |
| [Parallel development dependencies](EXECUTION.md#dependencies) | Map all 42 work items and 65 prerequisite edges from section 4. | [SVG](svg/dependencies.svg) |
| [Hybrid test-first workflow](EXECUTION.md#tdd) | Combine global design freeze, global shared contract and critical safety readiness, and per-workstream incremental TDD. | [SVG](svg/tdd.svg) |
| [Changing a baseline](EXECUTION.md#revision) | Keep unaffected lanes moving while a decision is reopened. | [SVG](svg/revision.svg) |
| [Checkout and approval stages](LLD.md#checkout) | Distinguish a budget exception from normal approval and the high-value challenge. | [SVG](svg/checkout.svg) |
| [Transaction lock order](LLD.md#locks) | Give concurrent writers one resource acquisition order. | [SVG](svg/locks.svg) |
| [Lost placement response](LLD.md#recovery) | Trace reconciliation when a commit succeeds but the reply disappears. | [SVG](svg/recovery.svg) |
| [Command and storage interfaces](LLD.md#components) | Identify the only path that may commit a purchase. | [SVG](svg/components.svg) |
| [Phase 12 sub-phase execution flow](PHASE-12.md#phase12-plan) | Group the Phase 12 workstreams and progressive integration gates into four incremental sub-phases while respecting the underlying dependency graph. | [SVG](svg/phase12-plan.svg) |
| [Product overview](PRD.md#overview) | Compare the diner and evaluator entry points. | [SVG](svg/overview.svg) |
| [Responsive ordering surfaces](UX.md#surfaces) | Keep one shared cart and one active approval surface across layouts. | [SVG](svg/surfaces.svg) |
| [Question display and response](UX.md#display) | Prevent an invisible question or stale tab from approving an order. | [SVG](svg/display.svg) |
| [Independent evaluator path](VERIFICATION.md#grader) | Explain why a direct tool test must verify the persisted outcome. | [SVG](svg/grader.svg) |
| [Official Genie evaluation path](VERIFICATION.md#runner) | Separate the trusted scripted Genie run from direct grader calls. | [SVG](svg/runner.svg) |

<!-- stop -->

## Regeneration

Run from the workspace root with Node.js and Edge installed. On another platform set CHROME_PATH to an installed Chromium executable and use the operating system temporary directory for the same isolated dependencies. No application packages are required.

```powershell
npm install --prefix "$env:TEMP\twiggy-doc-tools" --no-audit --no-fund --ignore-scripts mermaid@11.12.2 puppeteer-core@24.32.0
node scripts/render-docs.cjs
node scripts/render-docs.cjs --check
```

The renderer reads Markdown from the root, docs and docs/decisions. Add new documentation directories to its list if needed. Keep a unique HTML anchor and a diagram comment directly before each Mermaid fence, following an existing example. Update the title, purpose, explanatory text and link. The central table and SVGs are generated. Never hand-edit exports. Check mode compares every dependency arrow to the execution table, re-renders sources, validates source fingerprints, XML, labels, dimensions and browser image decoding, and checks index consistency and stale files. Visually inspect the actual output as well. A render check cannot validate business rules.
