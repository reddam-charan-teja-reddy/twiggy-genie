# Phase 7 · Low-level design

**Design for review, not a frozen interface or implementation.** Read [architecture](../ARCHITECTURE.md), [data ownership](DATA-MODEL.md), [PRD](PRD.md) and [execution gates](EXECUTION.md) together. These signatures describe logical inputs and results. They do not add mandatory MCP arguments. Phase 8 defines wire names, formats, examples, compatibility and consent transport. No executable product tests or source code belong to this phase.

## 1. Module seams and ownership

Use one composition root to provide repositories, transactions, clock, model and identity integrations. An actor is built only by a validated credential boundary. It contains owner, credential identity, trusted channel and scopes. The gateway strips any user-supplied actor, server-only status, price, approval flags or internal policy verdict. Subsequent domain use cases enforce authorisation independently of the UI.

| Lane | Internal operation and return | Required ports and behaviour |
| --- | --- | --- |
| ID | issueEvaluation(profile) → token. authenticate(credential) → Actor. changeProfile(actor, expectedRevision, patch) → ProfileView | IdentityStore, server clock and credential issuer. Fresh account per evaluation request, one mapped subject per normal member. |
| CAT | search(actor, query, task) → CandidatePage. menu(actor, restaurantId, filters) → MenuView | ProfileReader, CatalogueReader, Eligibility, TravelEstimator. Stable ordering and per-item reasons where safe. |
| CAT policy | assess(profile, constraints, restaurant, lines, pricingPolicy) → QuoteFacts or violations | Pure input values. No repository calls, no model and no side effects. The caller selects current facts. |
| CART | read(actor) → CartView. edit(actor, operation, expectedCart, restrictions, mutationContext) → CartView | UnitOfWork, cart and catalogue repositories, policy, receipts. Single atomic edit. |
| CHECK | preview(actor, expectedCart, task) → QuoteView. decide(actor, previewRef, stepEvidence, requestKey) → NextStep, Declined or Placed | UnitOfWork, credential, profile, cart, quote, approval, order writer and receipt ports. Only this use case can commit placement. |
| LIFE | track(actor, orderId) → OrderView. cancel(actor, orderId, requestKey) → OrderView. advanceDue(orderId, expectedSeq) → Transition or NoChange | OrderStore and clock. The internal worker has only the transition permission. |
| LIFE stream | readEvents(actor, orderId, afterSeq) → Snapshot or EventPage | Owned history and sequence checks. No order writes. |
| EDGE | invoke(transportContext, operation, unknownInput) → validated projection or safe error | Authentication, typed decoding, application interfaces, output validation and trace sink. MCP and commerce HTTP map to the same commands. |
| GENIE | receive(actor, conversation, clientTurnKey, input, questionRef?) → TurnStream. acknowledgeDisplay(actor, questionRef) → DisplayState | ConversationStore, bounded model port, MCP client and display acknowledgements. No SQL cart mutations. |
| WEB | submitTurn, displayPreview, submitDecision, renderCart, resumeTracking | Typed action client, turn stream and status stream. Disable duplicate submissions for convenience. The server remains authoritative. |
| OBS | record(span, safe outcome, elapsed, usage?) and score(run, captured trace, independent expectation) | Redacting logger and evaluation-only readers. Keep observations separate from model context. |

The consumer owns its narrow port and test double. A producer implements the frozen port once. No service owns another module's writes. Within a transaction, pass the same transaction-bound repositories to the owning commands. Nested commands cannot start independent commits. The application never imports UI types or calls the model from policy code.

## 2. Profile, search, pricing and ETA

### Profile resolution

1. Validate the profile shape, supported city, diet, finite nonnegative budget and canonical allergen list. Reject unsupported terms with a clear reason rather than discarding them. Deduplicate recognised aliases. One city-only evaluation profile gets a labelled simulated location. An unconfigured member may browse by city but cannot get a destination-specific ETA or check out without the missing details.
2. Create evaluator identity, profile and credential verifier in one transaction. Return the bearer only after commit. Repeating this endpoint means a new account even for identical input. Never apply cart-style deduplication to token creation.
3. Check active account, audience, credential expiry and revocation before operations. For writes revalidate under the owner lock. A changed checkout-related profile increments its revision, locks the active cart if present, advances its revision and marks it REVIEW. Block old previews by revision mismatch immediately. No need to lock every old conversation to revoke them.
4. In REVIEW re-evaluate all retained lines. Mark conflicts visibly. Do not add unsafe items or silently delete user data. Allow removal, safe replacement or a deliberate emptying operation to repair the cart. Never approve or place until the entire retained set passes. preview_order may perform safe revalidation under lock after checking the submitted revision. Only if every retained line passes may it mark CURRENT, update checked_profile_rev, advance the revision once and issue a quote bound to the resulting revision. Reject unresolved conflicts with no quote.

### Policy evaluation

- Resolve dish facts by restaurant and dish IDs. Compute allowed types from SAFE-01, intersect with additional task restrictions and require jain_friendly when applicable. Union all exclusions. Treat unknown safety inputs as unresolved. Reject invalid catalogue or untrusted metadata. Do not derive dietary safety from marketing copy.
- Apply city and current availability, then candidate eligibility, then requested numerical and taste constraints. One eligible dish must satisfy all item-level requirements. For additions check the proposed cart, including retained lines. Restaurant rating and dish rating remain separate. Use exact matches before looser suggestions. Within equal request fit prefer shorter ETA, higher dish rating, lower price, then restaurant ID and dish ID. Stable ordering prevents changing what “second” means.
- Determine total in paise by summing checked quantity × current price plus all itemised fees. v1 provisional extra fees are zero. A strict “under” means less than. A maximum means less than or equal. An explicit ceiling supersedes the saved default for this task. Reject a proposed mutation exceeding a hard limit. A default-only overage may remain in cart but requires separate approval. Editing down or clearing an already invalid cart remains possible.
- For v1 use the maximum prep time among the selected lines. Travel minutes = ceiling of 60 × distance in km / 20. Use a 6,371 km sphere, radians and haversine distance with the intermediate bounded to [0,1]. Round only at the end of travel. Zero distance contributes zero. Compare prep plus travel to the inclusive “within” limit. Forecasts assume parallel prep, a single destination and no queue or traffic data.
- Preserve source spice 0. Propose ≥4 for “spicy” and strictly less than the referenced dish for “less spicy”. Explain missing matches and request permission before changing user intent. For “light” do not infer calories. Retain additional allergy exclusions across edits. A model suggestion cannot remove an exclusion.

Return facts or classified explanations. A timeout must never look like zero matches. The policy result used to render a recommendation carries no authority to commit later.

## 3. Cart mutation algorithm

**Internal operations.** Add increases an existing dish by the requested delta. SetQuantity specifies an absolute quantity. Remove addresses the exact line. Swap substitutes one line while preserving quantity unless explicitly changed. Switch replaces the entire cart only after explicit permission. Clear removes all lines and the selected restaurant. Updating task constraints is separate from changing the saved profile. See the backward-compatible [edit union](CONTRACTS.md).

1. Validate ID formats and quantities before starting a write. Proposed maximum is 100 units per dish after merging and 250 units per cart. Reject fractions, zero, negative and oversized results. Remove is explicit. A failed edit never consumes a checkout approval.
2. Lock owner and current cart. If there is no cart, a read returns a virtual empty view. First successful add creates an active cart at revision 1 and writes the initial lines at revision 2. A failing first add rolls back the insert. Serialize concurrent first additions on the owner.
3. Check for an existing operation receipt before testing stale revisions. Same request key with a different canonical payload returns a conflict. A completed retry returns its previous scoped outcome. Fetch current state separately if it has since changed.
4. Require current identity and revision for destructive edits and references to presented choices. Reject references to another cart even if both have the same numeric revision. For a basic add without a revision, serialize the delta against the current eligible same-restaurant cart. If no stable caller key exists, two identical calls may be two intended adds. Do not advertise automatic retry safety for that case.
5. Construct a complete candidate cart in memory. Verify all retained lines against current facts. ADD sets task constraints only on creation. On an existing cart require omission or exact repetition. CONSTRAINTS may tighten diet and add exclusions but may never weaken those protections. CLEAR preserves the task. ABANDON with explicit agreement ends it. A newly disclosed exclusion takes priority over preserving a convenient cart. Persist the restriction independently of a failed add, flag an existing conflicting cart for review and stop. The attempted addition itself must leave line items unchanged. Record the constraint update as a distinct user-authorised action.
6. For an actual change, apply line removals before changing the restaurant key and inserting replacements, inside the same transaction. Increment rev once per effective edit. A repeated absolute set to the current quantity has no effect. A committed switch, edit or changed restriction makes old previews stale. Persist the operation receipt with the change. Return only after commit.

Example. A cart with one D0101 line at quantity 2 receives “make it two”. The quantity stays two. A second add of two with a new operation key instead raises it to four. Swapping into an existing line merges quantities only when the proposed total and intended result are explicit and valid. A failed swap keeps both original quantities.

## 4. Preview, questions and placement

A preview is a persisted offer tied to one actor, origin and cart revision. It is not a permission to edit the cart. Quoting acquires current facts in the transaction order below. Validate identity, nonempty cart, current profile, location, open restaurant, contents, restrictions, amount and ETA. Freeze relevant facts and approval requirements. Reject any hard violation. Compute expires_at from the authoritative issue instant plus the proposed five minutes. No waiting for a model, network or user inside the transaction.

| Current state | Accepted input | Atomic result |
| --- | --- | --- |
| New quote, default overage | Issue quote | NEED_BUDGET. Explain amount and default. |
| New quote, no overage | Issue quote | NEED_NORMAL. Display complete quote. |
| NEED_BUDGET | Distinct affirmative exception | Record BUDGET, keep this total only and transition to NEED_NORMAL. Show the full preview and ask for placement. |
| NEED_NORMAL, total ≤200,000 paise | Valid normal approval | Record NORMAL and execute the placement transaction. |
| NEED_NORMAL, total >200,000 paise | Valid normal approval | Record NORMAL, move to NEED_HIGH and issue a fresh single-use challenge bound to the same quote and amount. No order yet. |
| NEED_HIGH | Separate valid answer to current challenge | Record HIGH and execute placement. |
| Any waiting stage | Explicit refusal | DECLINED, void the pending question, no order. The cart remains editable. |
| Any waiting stage | Expiry or relevant facts changed | Reject and require a new quote. Treat it as INVALID even if cleanup has not updated the row. |
| CONSUMED | Identical authorised retry | Return the existing outcome or already-processed status. Never create another order. |

A high-value overage against a default can require three separate affirmative actions. A user who changes the amount or address gets a fresh preview without inherited approvals. Exactly ₹2,000 uses ordinary approval. Server-side expiry applies at equality. Never extend the lifetime of a preview when an extra question is asked.

### Genie question binding

- A server-created question references owner, conversation, preview, stage and expiry. The controller persists its pending pointer before emitting display data. Only an acknowledgement from the owning client for the current question moves PENDING to DISPLAYED. This records a display event, not proof of human comprehension. A dropped stream can re-render the current question.
- At receipt store immutable submitted_question_id and a fingerprint of the canonical user action, text and question. Answers require the displayed question ID. Before updating current_turn_id, look up client_turn_key under the conversation lock. Exact duplicates return prior result or progress without rerunning tools. Reject changed text or question under that key, even during an in-flight turn. Do not infer which question was answered from the most recent row when the request arrives. Different question, owner, stage, preview, expiry or superseded turn means no approval. Treat “yes, but change…” as an edit. Only unambiguous affirmative user actions can advance approval.
- Under one transaction require stored submitted_question_id to equal the locked DISPLAYED question and the conversation’s current question. Validate current turn, stored action, pending pointers and snapshot. Mark the question ANSWERED with that turn and insert the matching approval. The uniqueness rules in [the data model](DATA-MODEL.md) prohibit using the same answer for a second step or preview. Set a new question for the next step or clear pointers on completion. A rejection never consumes another user's valid question.
- If two browser tabs race, the owner and conversation locks order their writes. A replaced question becomes VOID. A stale answer is rejected. If a placement already committed, the losing tab refreshes the order. A later message cannot retroactively revoke a committed purchase.

### External clients

Require authenticated actor channel = preview.origin before looking up approval outcomes or consuming evidence. Even the same owner cannot use an external token to act on a Genie offer or vice versa. Check receipt origin before any replay.

In NEED_BUDGET an ordinary placement returns the budget exception requirement without recording approval. Only explicit BUDGET evidence bound to this owner, preview, amount and stage can approve the exception. It never places. Issue a fresh single-use NORMAL challenge on that transition. Require its response on a separate normal action for this branch only. A replayed exception or delayed earlier place request cannot count even without a request key. Rotate the verifier on entering NEED_HIGH. Bind each challenge to owner, quote, amount, step and expiry. Invalidate and re-preview if the challenge response is lost. Ordinary within-budget purchases need no budget challenge.

A normal authorised place request containing a valid external preview ID and any applicable post-exception evidence represents the client's placement attestation. It cannot prove human intent. Do not require an unrelated Genie conversation or special evaluator exemption. For a high-value purchase the first valid request must stop at NEED_HIGH. Require a separate subsequent interaction with fresh challenge evidence tied to the same owner, preview, amount and stage. Store only the challenge verifier. A replay of the initial call must never complete the extra step. If a challenge response is lost and cannot safely be recovered, invalidate it and re-preview. Define the exact compatibility mechanism, explicit budget exception and any stronger first-party human verification in Phase 8. Never claim a second protocol interaction proves two human answers.

## 5. Storage, contention and recovery

Propose PostgreSQL READ COMMITTED transactions with explicit locks and uniqueness constraints. All command handlers use one connection per transaction. A read used to display UI is advisory. Never rely on an earlier unlocked read as final authority.

| Order | Resource class | Discipline |
| --- | --- | --- |
| 1 | Account, credential and profile | Owner first for user mutations. Credential revocation and profile updates follow the same order. |
| 2 | Conversation, turn | When applicable, check current user input and expected question. Never hold across a remote MCP or model request. |
| 3 | Cart, lines | Lock active cart and affected lines by stable ID. A new cart is protected by owner lock and partial uniqueness. |
| 4 | Restaurant, dishes | Read consistent current facts with shared locks for ordering. Imports acquire conflicting write locks in restaurant then sorted dish order. No catalogue writer calls into user state. |
| 5 | Preview, question, approvals | Recheck binding, stage and expiry after waiting. No reverse acquisition of a conversation lock. |
| 6 | Purchase, lines and events | Only order service writes. Worker starts here and never locks an earlier class. |
| 7 | Receipt | Insert completion result last. Earlier deduplication lookup under owner lock is a nonlocking read. |

A handler may skip unneeded classes. Sort within each class. If an opaque preview must be resolved to locate earlier objects, read just the owner-filtered IDs without a lock, acquire in order and revalidate that the binding is unchanged. Avoid cross-owner transactions. Never upgrade a shared lock out of order. An import locks all involved restaurants before any dishes. Mark stale previews logically by revision, avoiding mass cleanup on the write path.

**Placement transaction.** Resolve authenticated owner and existing receipt first. Acquire applicable locks above. Re-read current cart, profile, restaurant, dishes, preview and evidence. Recompute policy from authoritative facts. Compare all material quote inputs including policy revision, totals, location, ETA and effective restrictions. Reject if expired using current server time after contention. If approval is incomplete commit only the permitted step. Otherwise create one purchase and immutable lines, append PLACED at seq 1, set next_due_at, mark cart PURCHASED and quote CONSUMED, persist the scoped receipt and clear the pending Genie question. All writes succeed together or roll back. Only committed results reach the client.

**Idempotency.** Key by owner, operation and caller request identity. Compare canonical semantic payloads excluding credentials, request timestamps and trace IDs. For placement also enforce uniqueness of both purchased cart and preview. An old replay without a matching receipt cannot purchase a closed cart. Never return another user's result. Reusing a request key with different inputs fails. Restrict replay of sensitive projections to the same authorised context. Receipts contain safe outcome references only. A lost preview response can be replaced with a newly validated preview. Do not copy raw challenges into logs or receipts.

**Intermediate response.** A confirmed APPROVAL_REQUIRED is AWAITING_NEXT, not an uncertain placement. Persist the next question and state together. Reconnect displays only pending_question. Every new answer uses a new turn. Reserve RESOLVED for a definitive non-placement.

**STATUS resolution.** Use an owner-scoped transaction on the primary. Acquire owner, relevant cart and preview in normal lock order, then read the purchase in a fresh READ COMMITTED statement. Every placement must hold these locks through commit and check current wall time after contention. A committed purchase wins even after expiry. Without a purchase, a locked expired or terminally invalidated offer returns NOT_PLACED. A still-spendable offer returns UNKNOWN. Never use a replica, transaction-start clock or missing record to prove failure. STATUS writes no business state. The controller may separately mark the attempt RESOLVED after a definitive result.

**Failures.** Propose a two-second lock wait and at most two retries with jitter for confirmed transaction rollbacks on deadlock or serialization failure, within the request deadline. Abort cleanly on deadline. A lost commit acknowledgement is not a confirmed rollback. Read the durable receipt or owner-scoped order before deciding whether another action is safe. An unknown write with no reconciliation key stays uncertain. A new connection never retries it blindly.

| Interleaving | Expected invariant and test observation |
| --- | --- |
| Two distinct previews of one cart placed simultaneously | One purchase and one seq 1 event. Second caller sees stale or existing owned result. |
| Edit versus placement | Edit first invalidates offer. Placement first closes cart and stale edit cannot modify purchased items. |
| Price or availability change after preview | Relevant committed change prevents old checkout. Unrelated menu import cannot invalidate the entire catalogue. |
| Profile update versus pending normal or high approval | One serial order. Update first invalidates both stages. Placed order retains its immutable snapshot. |
| Concurrent first and second approval attempts | A fresh answer must follow an issued challenge. Two retries of one turn never satisfy both. |
| Crash after order insert but before receipt | Transaction rolls back purchase, event and approval together. A post-commit crash yields one recoverable receipt. |
| Worker versus cancel | The first valid transition wins under the purchase lock. The other command rereads the current state. |

## 6. Simulator and events

| State | Allowed next state | Proposed demo delay |
| --- | --- | --- |
| PLACED | ACCEPTED or user cancellation | 15 seconds |
| ACCEPTED | PREPARING or user cancellation | 30 seconds |
| PREPARING | OUT_FOR_DELIVERY | 45 seconds |
| OUT_FOR_DELIVERY | DELIVERED | 30 seconds |
| DELIVERED or CANCELLED | None | No next_due_at |

Simulation is deliberately accelerated. Display that distinction from the food ETA. Delay values are configuration proposals. Use an injected clock in tests. A worker polls due IDs in bounded batches, locks one purchase per transaction, skips busy rows and verifies expected sequence, state and due time. Advance exactly one step per commit, append the event at seq + 1 and set the next deadline relative to the previous due instant. After downtime, repeat bounded passes until caught up. Do not skip history or run cancellation backwards. Cancel only while current stored state allows it. If already cancelled, return the existing owned outcome. Repeated delivery or cancellation never emits duplicate terminal events.

An owned stream reads current state and high-water seq, then queries committed events after that seq. Use durable history for catch-up. A gap, invalid cursor or reconnect triggers an owned snapshot refresh. Duplicate or older sequence numbers are ignored. Stop on terminal status, credential expiry, revocation or disconnect. Do not keep an open database transaction for a subscriber. Tracking still works via track_order when live push is disabled.

## 7. Agent, errors and operability

Allocate a monotone conversation ordinal under lock. The turn state moves RECEIVED → RUNNING → COMPLETE or FAILED. A newer intent can mark an older turn SUPERSEDED. Record the expected turn on each Genie mutation and verify it inside the commerce transaction. A model or stream operation must not keep a DB lock. Expired leases require reconciliation of outstanding writes before resumption. An old callback can update diagnostics but cannot place an order or replace a newer user's answer.

Proposed limits are 12 tool invocations per turn, 45 seconds total per turn and one retry for transient read failures within that limit. Stop earlier on a pending clarification, unresolved safety issue, approval or uncertain mutation. Use structured tool traces with redacted arguments and a visible recovery action. Responses should report only actual results. Phase 9 owns the final model and prompt policy.

| Internal outcome | Client action | Automatic replay |
| --- | --- | --- |
| Invalid identity or expired credential | Authenticate again, discard private pending UI | Never repeat a write automatically |
| Unknown or unowned resource | Same neutral message | None |
| Invalid input or unsupported allergy | Correct or clarify | None |
| Diet, allergen, closed, budget or deadline conflict | Explain safe alternatives and preserve previous lines | None |
| Stale revision, question or preview | Refresh, preview and obtain new approval | No old approvals |
| Additional approval required | Show specific amount and wait for new input | None |
| Request key conflict | Reconcile previous outcome | None |
| Transient read failure | Show retry if exhausted | Bounded reads only |
| Unknown commit | Communicate uncertainty and look up operation | No blind write retry |

Provisional lifetimes for design testing are five-minute previews, challenges no longer than their parent, 15-minute Genie MCP credentials, 24-hour evaluator credentials and 48-hour mutation receipts. Reject expired credentials before every privileged operation. Propose 24-hour idle conversation expiry, purge inactive evaluation records after seven days once all orders are terminal, and remove abandoned quotes and raw dialogue after their dependencies and replay windows close. Keep consumed quote references needed by purchases. Apply the competition-only retention policy and rate limits in PREFREEZE §4. Verify provider-specific controls when provisioning. Protect the public bootstrap against excessive requests without blocking ordinary repeated automated tests. Never log user addresses, model secrets or confirmation evidence.

## 8. Handoff to Phase 8

The [Phase 8 proposal §§3–5](CONTRACTS.md) now specifies the edit union, client attestation, challenge custody and STATUS recovery. The original checklist follows for freeze review.

Define each public route, request, response, example, error code, owner derivation and compatibility guarantee. Include MCP discovery and Streamable HTTP authentication, typed outputs, basic add compatibility, atomic edits, task constraint transport, optional caller keys, quote and challenge recovery, budget and high-value sequences, turn and question references, receipt reconciliation, replay-safe event cursors and redaction. Document which client statements are attestations. The brief fixes the eight tool names, evaluation token shape and placement requirement. Do not convert these internal signatures into extra mandatory wire fields without checking grader compatibility.

For Phase 11 map each interleaving to an independent barrier-controlled test using separate connections. Test both legal outcomes where ordering matters. Use the [execution agreement](EXECUTION.md) and [scenario matrix](VERIFICATION.md). No contract freeze or application code is authorised by this document alone.

<a id="checkout"></a>

### Checkout and approval stages

Distinguish a budget exception from normal approval and the high-value challenge. Every transition rechecks the stage and expiry. The normal step after a budget exception needs fresh evidence. At exactly INR 2,000 omit only the high-value step. [Open SVG](svg/checkout.svg)

<!-- diagram: checkout | Checkout and approval stages | Distinguish a budget exception from normal approval and the high-value challenge. -->
```mermaid
flowchart TD
    V[Validate offer] --> H{Hard conflict?}
    H -->|Yes| X[Stop and explain]
    H -->|No| B{Default overage?}
    B -->|Yes| E[Ask for exception]
    E -->|Granted| N[Show normal preview]
    E -->|Declined| X
    B -->|No| N
    N -->|Declined| X
    N -->|Approved| T{Above INR 2000?}
    T -->|Yes| A[Issue separate high-value question]
    A -->|Declined| X
    A -->|Approved| R{Current facts and evidence valid?}
    T -->|No| R
    R -->|No| Z[Recompute and re-preview]
    R -->|Yes| W[Commit purchase and receipt]
```

<a id="locks"></a>

### Transaction lock order

Give concurrent writers one resource acquisition order. Skip unused classes, acquire peers in stable order and keep network waits outside the transaction. The simulator starts at purchase and cannot call back into earlier locks. [Open SVG](svg/locks.svg)

<!-- diagram: locks | Transaction lock order | Give concurrent writers one resource acquisition order. -->
```mermaid
flowchart TD
    A[Owner and profile] --> B[Conversation and turn]
    B --> C[Cart and lines]
    C --> D[Restaurant then dishes]
    D --> E[Preview and approvals]
    E --> F[Purchase and history]
    F --> G[Receipt]
```

<a id="recovery"></a>

### Lost placement response

Trace reconciliation when a commit succeeds but the reply disappears. STATUS is read-only. Even after quote expiry the linked purchase can be recovered. An unresolved lookup does not justify another placement. After expiry, a locked authoritative check can release an abandoned attempt. [Open SVG](svg/recovery.svg)

<!-- diagram: recovery | Lost placement response | Trace reconciliation when a commit succeeds but the reply disappears. -->
```mermaid
sequenceDiagram
    participant G as Genie
    participant T as Turn store
    participant M as MCP
    participant P as Purchase store
    G->>T: Persist attempted preview and PENDING
    G->>M: Submit bound decision
    opt Placement reached commit
        M->>P: Atomic order and receipt
    end
    M--xG: Reply lost
    G->>T: Recover attempt on reload
    G->>M: STATUS with original preview
    M->>P: Serialize and reread on primary
    alt Committed
        M-->>G: PLACED and owned order
        G->>T: Save recovered order reference
    else Expired or closed without purchase
        M-->>G: NOT_PLACED
        G->>T: Resolve and allow fresh review
    else Unresolved
        M-->>G: UNKNOWN
        G->>T: Keep checkout blocked
    end
```

<a id="components"></a>

### Command and storage interfaces

Identify the only path that may commit a purchase. Checkout passes a single transaction to participating ports. The order writer cannot commit independently. Subscribers read committed history only. [Open SVG](svg/components.svg)

<!-- diagram: components | Command and storage interfaces | Identify the only path that may commit a purchase. -->
```mermaid
flowchart TD
    A[MCP adapter] --> B[Authenticated command]
    H[Commerce HTTP adapter] --> B
    B --> C[Cart service]
    B --> K[Checkout coordinator]
    C --> P[Pure policy]
    K --> P
    K --> V[Validate approval evidence]
    V --> O[Order writer]
    O --> T[Shared transaction]
    T --> D[(PostgreSQL)]
    D --> R[Committed event reader]
    R --> S[Owned stream]
```
