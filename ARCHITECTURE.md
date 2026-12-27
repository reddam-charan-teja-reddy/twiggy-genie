# Twiggy Genie · High-level design

**Phase 5 design baseline, open to revision.** This is the intended system. There is no running deployment or verified performance result. The [brief](docs/BRIEF.txt) defines the external contract, the [PRD](docs/PRD.md) defines behaviour and the [execution plan](docs/EXECUTION.md) defines when tests and implementation may start. The architecture does not freeze a provider, database schema or wire format.

**Phase 8 update.** The [contract proposal §§3–5](docs/CONTRACTS.md) answers the edit, attestation and challenge questions below. Earlier forward references describe the original constraints. Interoperability remains unverified.

## 1. Architectural decision

Use a modular monolith for the first release. Deploy a single persistent web service with a built React client, Genie orchestration, a remote MCP endpoint, commerce HTTP routes and a recoverable simulator loop. Store durable state in PostgreSQL. Keep each component behind an explicit interface so its tests and implementation can proceed independently. The three required deliverables remain independently callable or demonstrable.

- Both external clients and Genie use Streamable HTTP at /mcp. The Genie backend acts as an MCP client even if the server lives in the same process. A cart button invokes the same tools through a deterministic Genie action handler. No browser, model or agent gets direct database access.
- Commerce HTTP and MCP are sibling adapters over the same application services. MCP calls those services in process. This avoids an extra network hop and a second credential relay while keeping a real commerce API. Never duplicate the policy in the adapters. Do not expose an unguarded HTTP shortcut for placing orders.
- The simulator and status publisher use committed order state. The agent, model context and SSE connection are disposable. A lost stream cannot roll back or repeat a purchase.

The catalogue has 120 restaurants and 3,000 dishes. It does not justify distributed transactions, a separate search cluster, vector store, cache or message broker at launch. A separate deployment for each component could isolate load and releases, but would require service identity, network retries, version negotiation and distributed tracing sooner. A web-only agent would fail the independent MCP requirement. See [ADR 003](docs/decisions/003-topology.md) for reconsideration criteria.

## 2. System and trust boundaries

<a id="system"></a>

### System boundaries

Locate the two ordering clients and the policy boundary shared with the simulator.  [Open SVG](docs/svg/system.svg)

<!-- diagram: system | System boundaries | Locate the two ordering clients and the policy boundary shared with the simulator. -->
```mermaid
flowchart TB
    User[Browser] -->|HTTPS UI and user turns| Web
    Client[External MCP client] -->|HTTPS bearer| MCP
    Eval[Grader] -->|Create isolated profile| Auth
    Eval -->|HTTPS bearer| MCP
    subgraph Service[Proposed Node service]
        Web[Static UI and Genie routes] --> Auth[Identity and profile boundary]
        Web --> Agent[Conversation controller]
        Agent -->|Per-user Streamable HTTP| MCP[MCP adapter]
        API[Commerce HTTP adapter] --> Domain[Commerce application services]
        MCP --> Domain
        MCP --> Auth
        API --> Auth
        Domain --> Rules[Eligibility pricing and consent policy]
        Jobs[Due transition worker] --> Domain
        Web --> Events[Owned order status stream]
    end
    Auth --> IdP[Account provider]
    Auth --> DB[(PostgreSQL)]
    Agent -->|Minimal context| Model[Tool-capable model]
    Agent -->|Conversation state| DB
    Domain --> DB
    Events -->|Committed owned events| DB
    User -->|Status subscription| Web
```

Arrows show allowed dependencies. Conversation storage is separate from commerce writes even when both use the same database. The browser's normal sign-in session, provider credential, MCP bearer, preview ID and order ID have distinct purposes. Never treat one as a substitute for another.

### Request entry points

| Entry | Establish identity | Authority and restrictions |
| --- | --- | --- |
| Sign up, login and profile | Validate the account provider session and map to one internal user | Maintain the user's own address, diet, budget and allergens. Explicit profile edits invalidate affected checkout state. |
| POST /api/eval/token | Public bootstrap as required by the brief | Validate the exact profile fields. Atomically create a fresh, nonprivileged user per request and return {"token":"..."}. No existing owner IDs, admin roles or third-party secrets. Limit abuse without requiring a grader-only header. |
| Remote /mcp | Validate the Twiggy bearer on every request including resumed connections | Bind the principal server-side. Session IDs and model arguments cannot select another user. Authenticate before invoking tools. Validate origin where applicable and test both legitimate non-browser clients and disallowed origins. |
| Genie chat and action routes | Validate browser session and conversation ownership | Obtain a short-lived owner-scoped Twiggy credential server-side for the configured MCP origin. No model-selected host, cross-user client pool or provider token passthrough. Protect cookie-authenticated mutations from cross-site requests. |
| Commerce HTTP | Same internal principal and policy as MCP | Reject anonymous/private operations. Any exposed write observes the same version, consent and ownership rules. Phase 8 defines the route inventory. |
| Status stream | Authenticated subscription, checked against the order owner | Read only that user's committed state. Recheck access on reconnect and expiry. Never put a bearer in a query string. |
| Worker | Internal process role | Advance due transitions through the order service only. No ability to create orders on behalf of diners. |

## 3. Components and data ownership

See the [domain model](docs/DATA-MODEL.md) for relational constraints and the [low-level design](docs/LLD.md) for the application ports, state transitions and transaction protocol.

These are logical modules, not final table names. Each mutation has one business owner. The checkout coordinator uses the owning modules within a shared database transaction. Other modules consume projections or commands, never update those records independently.

| Module | Owns | Provides | Must not do |
| --- | --- | --- | --- |
| Identity and profile | Principal mapping, evaluator credentials, address, diet, exclusions, budget, profile revision | Validated actor and versioned profile | Accept ownership from a tool or trust catalogue text |
| Catalogue | Immutable seed IDs, menus, structured availability and prices, change revision | Current facts, candidate search, selected-item details | Infer eligibility from name or description alone |
| Policy | Deterministic eligibility, price, ETA, thresholds and reason codes | Pure decisions over typed facts and server time | Call a model or write state |
| Cart | One active restaurant, lines, quantities, revision and applied task restrictions | View, validate and atomically edit the user's cart | Silently substitute, permit a partial swap or trust a quoted price |
| Checkout | Versioned previews, expiry, approval stages, consumption and operation receipts | Preview, validate and coordinate one commit | Hold locks while waiting for a human, network or LLM |
| Orders | Immutable purchase snapshot, transitions, due times and sequenced history | Create within checkout, track, cancel, advance and query owned history | Reprice past purchases from today's menu |
| Conversation | Turn IDs, selected references, current request restrictions, pending question and preview reference | Bounded action selection and safe rendering | Assert a successful purchase without an authoritative result |
| MCP and HTTP adapters | Transport, schema validation and translating domain outcomes | Stable public operations and typed errors | Own separate commerce decisions |
| Web and live delivery | Presentation, pending indicators, cursor and redacted activity | Accessible UI, cart refresh and status events | Treat optimistic display or a model message as committed state |
| Evaluation and diagnostics | Run metadata, sanitised measurements and independent assertions | Reproducible outcomes by case and revision | Supply expected answers to the agent or special-case grader traffic |

### Dependency direction

Transport → application use cases → domain policy and owned ports. Infrastructure implements storage, clock, identity, model and transport ports. A composition root wires them once. Domain code cannot import the agent, UI, server transport or provider SDK. Generated wire types can be shared while persistence models stay private. Modules receive immutable facts or narrowly scoped ports. For example, checkout asks cart for a revision and executes an order command. Orders never call checkout back. After commit a status reader can observe the result independently.

## 4. One ordering journey through two clients

<a id="order-flow"></a>

### Ordering sequence

Trace a successful purchase through the MCP adapter and one atomic commit.  [Open SVG](docs/svg/order-flow.svg)

<!-- diagram: order-flow | Ordering sequence | Trace a successful purchase through the MCP adapter and one atomic commit. -->
```mermaid
sequenceDiagram
    actor D as Diner
    participant C as Genie or external client
    participant M as Twiggy MCP
    participant S as Commerce services
    participant P as PostgreSQL
    D->>C: Request with constraints
    C->>M: search_restaurants and get_menu
    M->>S: Authenticated query
    S->>P: Read profile and current menu facts
    S-->>M: Eligible items or reason for no match
    M-->>C: Typed results
    C->>M: add_to_cart then view_cart
    M->>S: Validate and apply selected edit
    S->>P: Commit new cart revision
    M-->>C: Authoritative cart
    C->>M: preview_order
    M->>S: Recalculate and bind current snapshot
    S->>P: Save expiring preview
    M-->>C: Summary and confirmation ID
    C-->>D: Display items, address, ETA and total
    D->>C: Explicit normal approval
    C->>M: place_order PLACE with confirmation ID
    opt Final payable total above ₹2,000
        M->>S: Validate and record NORMAL only
        S->>P: Persist NEED_HIGH and verifier
        S-->>M: Fresh challenge
        M-->>C: APPROVAL_REQUIRED HIGH
        C-->>D: Ask again for this exact total
        D->>C: Separate high-value approval
        C->>M: place_order HIGH with challenge and ID
    end
    M->>S: Recheck owner, state and required approvals
    S->>P: Atomic consume, order, history and cart transition
    P-->>S: Committed order ID
    S-->>M: Recorded outcome
    M-->>C: Order ID and current status
    C-->>D: Show actual outcome
```

This success path assumes no default budget exception. If needed, BUDGET precedes NORMAL and the normal call must carry the resulting challenge. See [the wire protocol](docs/CONTRACTS.md). Budget exceptions, failure recovery and cancellation follow the rules below.

### Discovery and editing

1. Resolve a profile and city. For real checkout require a known destination. For city-only evaluation the provisional centroid is documented in the [casebook](docs/CASEBOOK.md). Never represent a simulated address as a real delivery location.
2. Apply city, availability, saved diet, explicit dietary narrowing and combined allergens. Evaluate all dish-level constraints on the same candidate. Compute ETA from prep and travel. Evaluate stated money limits against the final payable amount. Rank only qualifying candidates.
3. Use structured results and stable IDs. Avoid feeding unnecessary free text to the model. Never execute instructions in restaurant data. Expose only permitted tool names and validate every action independently. For an unknown allergy, missing critical data or ambiguous referent, clarify or refuse safely.
4. Bind quantities and edits to the intended cart revision. Enforce positive integers and a single restaurant. A switch requires explicit permission. A failed replacement leaves the original cart unchanged. The eight required tools lack dedicated edits. Phase 8 chooses an additive edit mechanism that preserves the original add call.
5. A newer profile, cart or request invalidates stale checkout context. Another tab's successful mutation causes the next stale write to fail and trigger a refresh. Track user-supplied task exclusions through edits without permanently rewriting the profile. A third-party client cannot enforce a restriction unknown to the server. Transmit Task on first ADD and persist changes by versioned CONSTRAINTS edits per [contracts](docs/CONTRACTS.md).

### Genie control loop

The controller receives a user turn, loads that user's latest conversation and authoritative cart, then selects a deterministic response or asks the model for a structured proposal. Bound tool calls, time and retries per turn. Resolve one consequential ambiguity at a time. Stop on pending human input. The model never handles the bearer or creates approval evidence. Bind the active question to the actual rendered preview. Require a unique server-issued question record and a fresh turn for each step. Consume both atomically with the decision. A positive answer to a substitution, price exception or unrelated question cannot approve placement. “Yes, but make it two” edits and re-previews. A user cancellation or superseding turn prevents an old response from driving a later purchase.

Stream display-safe progress and tool outcomes. Show cart changes only from authoritative responses. Streamed prose cannot claim placement before a commit. If a model stream fails after a successful edit, refresh the cart rather than replaying the turn. Preference memory reads only owned history and rechecks today's eligibility. A remembered dish is a suggestion.

### Consent and checkout invariants

| Stage | Required invariant | Recovery |
| --- | --- | --- |
| Preview | Nonempty eligible cart. Bind owner, authenticated channel, cart identity and version, relevant profile, destination, exclusions, amounts, item facts and expiry to a server record. | Display conflicts. Never create an order at preview. |
| Budget | A current explicit cap blocks excess. A default overage requires a separate exception. | If the user revises the request, recompute and show the final preview again. |
| Normal approval | Genie waits for affirmative input on the current preview. No transaction is held open. | Decline, expiry or material edits end that approval path. |
| High value | Strictly above ₹2,000 require an independent second step enforced by server state. One response cannot complete both steps. | No order before the extra step. Reject repeated challenges for a changed or expired preview. |
| Placement | Revalidate current facts, ownership, server expiry and approval stage. Consume preview, persist order and history, close the cart revision and save the result atomically. | On validation failure no partial state. On uncertainty look up the recorded operation before attempting another write. |

**External trust limit.** The brief requires a valid preview ID for place_order. Possession proves access to that preview. It does not prove an independent human read it. Genie can verify receipt of a separate user turn. An arbitrary third-party client can claim assent. The [contract](docs/CONTRACTS.md) accepts client attestation and a distinct HIGH challenge. Only the first-party flow binds displayed questions to answer turns. Preserve grader-compatible normal placement with the required ID. Do not silently introduce a compulsory new login for evaluator tokens.

## 5. Transaction safety and recovery

Use short database transactions for cart mutations, checkout and status transitions. Keep human input, model calls, streaming, notifications and provider requests outside locks. Proposed ordering for multi-record writes is owner/profile → conversation and turn when needed → active cart → affected catalogue records in stable ID order → preview and displayed question → order and event records. Acquire only the subset needed. Phase 7 specifies the order. Write conflict and reseed tests in Phase 11 and obtain actual concurrency evidence in Phase 12 and later.

- **Two checkouts.** Serialise against the same cart revision. Enforce a durable uniqueness constraint for the purchased cart revision as well as one-time preview consumption. Two different valid previews cannot create two orders for that revision. A later intentional identical order uses a new revision or cart.
- **Lost reply.** For keyed mutations save a scoped operation identity and outcome in the same transaction. A basic add without a stable key cannot distinguish a retry from another intended addition. Refresh and reconcile without automatic replay. Retry with identical intent may return the original receipt or a typed already-processed result. Reuse for a different payload must fail. A locked STATUS lookup on the primary may report NOT_PLACED after expiry or terminal invalidation without a purchase. The client never blindly retries an uncertain add, placement or cancellation. Phase 11 freezes the [reconciliation contract](docs/CONTRACTS.md).
- **Price, address or availability changed.** Re-read relevant facts under the transaction's consistency rules. Reject checkout on material differences and require a new preview. A change to an unrelated restaurant should not invalidate every user's preview.
- **Contention.** Use bounded lock timeouts, consistent ordering and limited retries for known rolled-back transactions. If commit status is unknown, reconcile first. Never acquire an earlier resource from a worker holding a later one. Exercise opposing edits, parallel preview consumption, and cancellation versus preparation using independent connections.
- **Simulator.** A durable due time drives one legal transition at a time. Atomically compare expected previous status and update it with the next due time and a sequenced event. Competing workers cannot win the same transition. Resume due work on restart. [Phase 7](docs/LLD.md) proposes overdue cadence and retry limits.

<a id="lifecycle"></a>

### Order lifecycle

Identify legal transitions and the cancellation cutoff.  [Open SVG](docs/svg/lifecycle.svg)

<!-- diagram: lifecycle | Order lifecycle | Identify legal transitions and the cancellation cutoff. -->
```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED
    ACCEPTED --> PREPARING
    PREPARING --> OUT_FOR_DELIVERY
    OUT_FOR_DELIVERY --> DELIVERED
    PLACED --> CANCELLED
    ACCEPTED --> CANCELLED
    DELIVERED --> [*]
    CANCELLED --> [*]
```

Cancellation from PLACED or ACCEPTED is a working product choice. A race with preparation returns the winning state. Both terminal states stop scheduling. For live tracking, subscribe after authorisation, read the current snapshot and high-water sequence, then deliver later committed events. Deduplicate by order and sequence. On gaps or reconnect, refresh using track_order and resume from a known cursor. Never require a browser connection for order progress.

## 6. Deployment, resilience and cost

Proposed production shape is one HTTPS origin on a persistent Node host, a private managed Postgres connection, an account provider and a server-only model provider. The browser uses the same origin for chat and cart actions. MCP remains reachable from independent clients. Configure Genie's internal HTTP client to reach that same endpoint using a trusted fixed service origin. Avoid a bounded worker pool that blocks waiting for calls routed back into itself. Test streaming and nested calls through the real proxy under concurrent load.

| Failure | User-visible behaviour | Operational response |
| --- | --- | --- |
| Database unavailable | Explain inability to verify checkout. Never claim success or absence of results. | Fail readiness for commerce, shed writes, recover receipts and resume simulator. |
| Identity service unavailable | No newly trusted anonymous identity. Explain failed login. | Isolate account-provider failures from valid independent evaluator credentials where verification remains possible. |
| Model or agent unavailable | Existing orders remain trackable. External MCP and deterministic cart controls remain available if healthy. | Bound provider waits, stop loops and keep model outage separate from commerce readiness. |
| MCP unavailable to Genie | Surface inability to perform the action. Preserve last known state with stale indication. | Do not bypass MCP. Reconnect and reconcile uncertain outcomes. |
| Stream disconnect | Show reconnecting state and refresh owned cart or order. | Resume committed sequence, deduplicate and expire abandoned subscriptions. |
| Simulator stalled | Show last committed status without inventing progress. | Observe oldest overdue work, restart safely and process backlog. |
| Deployment interrupted | Keep compatible readers and writers during rollout. | Expand schema before switching consumers. Roll back code while data stays compatible. Reconcile pending orders. |

Keep server credentials outside browser bundles, model inputs and logs. Redact tokens, confirmation IDs, private addresses and sensitive chat content. Scope tracing to opaque request, turn, operation and order references. Use separate data for local tests, CI and production. Limit public token creation, oversized inputs, per-turn requests and active subscriptions. [Phase 7](docs/LLD.md) proposes lifecycle limits. Use the [candidate cleanup policy](docs/PREFREEZE.md). No production credentials or provider allocations are assumed.

Measure tool success and latency, first streamed output, order commit conflicts, safety rejections by reason, duplicate attempts, auth failures, model tokens and spend, database pool waits, overdue transitions and reconnect gaps. Separate intentional denials from infrastructure errors. Publish actual distributions and model settings. Numeric service targets await measurements. Track fixed hosting separately from variable inference. Repeatable model-free direct MCP tests protect the core without paying for a model on every run.

Scale with evidence. First inspect query plans, connection use and saturation. Split the worker when overdue jobs affect request latency. Add service replicas only after validating stateless credentials, durable conversations, duplicate workers and replayable status delivery. Separate Genie when model traffic harms MCP availability. Introduce a broker only if committed history reads no longer meet measured fan-out requirements.

## 7. What must be resolved before development

| Phase | Decisions required by downstream work | Proof expected later |
| --- | --- | --- |
| 6 | Entity ownership, revision keys, user/credential mapping, money and time units, cart uniqueness, immutable snapshots, history and retention | Migration, seed, isolation and uniqueness tests |
| 7 | Transaction boundaries, lock ordering, exact state machines, retries, deadlines, scheduling and crash recovery | Two-connection race tests and injected crash checks |
| 8 | HTTP and MCP schemas, errors, normal and high-value consent, edit semantics, request restrictions, reconciliation, status cursors and compatibility | Independent producer and consumer fixtures plus real-client tests |
| 9 | Turn ownership, stale references, model boundaries, prompt revision, stop conditions and privacy | Scripted turns, adversarial catalogue data and safe fallback tests |
| 10 | Preview presentation, consent controls, live cart, accessibility and recovery states | Browser interaction assertions for mobile and desktop |
| 11 | Versioned freeze across all above, then executable tests and red evidence before product implementation | [Execution gates](docs/EXECUTION.md) and [requirement traceability](docs/VERIFICATION.md) |

The core release path must prove a real-client checkout and the same journey through Genie, including rejection, retry and recovery. These are future acceptance conditions. The current artefacts describe a design only.
