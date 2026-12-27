# Phase 6 · Domain and persistence design

**Proposed PostgreSQL design.** No schema, migration or seed has been executed. This document defines persistence semantics for the [HLD](../ARCHITECTURE.md). Phase 8 owns public fields. DB rows must never be serialised directly as tool results. Revisions below are domain counters, independent of contract freeze versions.

## 1. Relationships and ownership

<a id="ownership"></a>

### Data ownership

Follow foreign keys from account and catalogue to checkout and history.  [Open SVG](svg/ownership.svg)

<!-- diagram: ownership | Data ownership | Follow foreign keys from account and catalogue to checkout and history. -->
```mermaid
erDiagram
    CATALOGUE_IMPORT {
        string source_revision UK
    }
    ACCOUNT ||--|| PROFILE : has
    ACCOUNT ||--o{ CREDENTIAL : authenticates
    ACCOUNT ||--o{ CART : owns
    ACCOUNT ||--o{ RECEIPT : scopes
    ACCOUNT ||--o{ CONVERSATION : owns
    CONVERSATION ||--o{ TURN : contains
    RESTAURANT ||--|{ DISH : offers
    RESTAURANT o|--o{ CART : supplies
    CART ||--o{ CART_LINE : contains
    DISH ||--o{ CART_LINE : identifies
    CART ||--o{ PREVIEW : quotes
    PREVIEW ||--o{ QUESTION : prompts
    CONVERSATION ||--o{ QUESTION : displays
    QUESTION o|--o| APPROVAL : supports
    PREVIEW ||--o{ APPROVAL : records
    PREVIEW ||--o| PURCHASE : converts
    CART ||--o| PURCHASE : closes
    PURCHASE ||--|{ PURCHASE_LINE : snapshots
    PURCHASE ||--|{ ORDER_EVENT : records
```

Catalogue import is a standalone provenance record with no per-row foreign key. A cart is one checkout attempt over many edits. After successful placement it never reopens. A repeat meal starts a new cart. One user has at most one active cart across Genie and external assistants. A conversation is not a cart. Multiple conversations and tabs can see the same cart, but their pending questions cannot authorise one another.

### Notation and common constraints

- Unmarked fields are required. A trailing ? means nullable. id, owner and internal references are UUIDs. owner means account.id. Catalogue references use the supplied text IDs. PK is primary key, U is unique. All private roots have owner and U(owner,id) where needed for composite references. Every owner-bearing reference includes the same owner. Nested lines and events inherit owner through their parent and are read through an owner-qualified join.
- rev and seq are positive bigint counters starting at 1. Compare revisions before writing. Never use a timestamp as the only concurrency guard. Times are timezone-aware instants stored in UTC. India-local time is for presentation and any future operating-hours rule. Server time decides expiry. Coordinates are decimal degrees, both present or both absent, latitude within ±90 and longitude within ±180.
- Money uses nonnegative bigint paise, INR only. Convert rupee input exactly once with decimal arithmetic. Reject excess precision, unsafe integer conversion and arithmetic overflow. Price × quantity and total sums must fit the agreed wire range. Use checked bounded enums or text checks for statuses. Arrays are deduplicated canonical values, never a comma-separated blob.
- Every JSON document below has an explicit schema version, required keys and validation at the owning boundary. Reject unsupported versions. Keep query keys, identity, totals, state, expiry and revision in typed columns. Do not use JSON to bypass referential integrity. Each root records created_at and mutable roots record updated_at.

## 2. Identity, preferences and source data

| Relation | Fields and constraints | Ownership and access |
| --- | --- | --- |
| account | id PK, kind MEMBER or EVAL, issuer? text, subject? text, state ACTIVE or DISABLED, purge_after? instant. U(issuer,subject) for members. Require both for members and neither for fresh eval users. | Identity. Map a verified external subject once. Never link eval and member identities by matching profile fields. |
| credential | id PK, owner, digest U, audience, client_kind BROWSER, GENIE or EXTERNAL, parent_session_id? FK to same-owner BROWSER credential, eval_conversation_id? FK to same-owner conversation, expires_at, revoked_at?. Only issued server-side. | Identity. Store a verifier, never a raw bearer. BROWSER is cookie-only and cannot access MCP. Revoke session-bound GENIE children on logout. GENIE uses exactly one of parent_session_id or eval_conversation_id. The latter is for isolated runner-created EVAL users only. Add its composite FK after conversation creation. Check account state, audience, expiry and revocation. Index owner and expiry for revocation and cleanup. |
| profile | owner PK, rev, onboarded boolean, diet?, allergens text[], city?, address_label? text, lat?, lng?, location_kind UNSET, USER or SIMULATED, default_budget? paise | Identity. Require diet and city on onboarded profiles. Create a pending member profile with no diet or city before onboarding. Deny commerce until complete. Evaluator profiles are complete at creation. One selected destination for v1. USER requires address and coordinates. SIMULATED limited to evaluation. UNSET blocks destination-dependent checkout. Change of any checkout-relevant field increments rev. |
| restaurant | id PK R001–R120 in v1, name, city, cuisine, description text, lat, lng, rating decimal, open_hours text, is_open boolean, price_band smallint 1–4, active boolean, rev | Catalogue. Keep untrusted prose separate from structured decisions. Index (city,is_open,cuisine). Stable IDs outlive availability. |
| dish | id PK D0001–D3000 in v1, restaurant_id FK, name, veg_type, jain_friendly boolean, spice_level smallint 0–5, allergens text[], unit_price paise, prep_minutes positive integer, rating decimal, active boolean, rev. U(restaurant_id,id). | Catalogue. Index (restaurant_id,veg_type,unit_price). Preserve repeated names and explicit empty arrays. Reject malformed imports. |
| catalogue_import | id PK, source_revision text U, fingerprints JSON, counts JSON, applied_at | Storage. Publish the import marker only in the transaction activating validated changes. |

Diet set is veg, jain, eggetarian and nonveg. Dish types are veg, egg and nonveg. The source allergen vocabulary is dairy, egg, gluten, peanut, shellfish, soy and tree_nut. Unknown restrictions must produce an explicit unresolved condition, never silent omission. Do not activate an incomplete profile as if it had no restrictions. A location fallback for a city-only evaluator is the arithmetic mean of all source restaurant coordinates in that city. Label it simulated and snapshot the resolved coordinates. Do not silently move a profile after reseeding.

## 3. Cart and checkout

| Relation | Fields and constraints | Why |
| --- | --- | --- |
| cart | id PK, owner, state ACTIVE, PURCHASED or ABANDONED, rev, restaurant_id? FK, constraints JSON, validation_state CURRENT or REVIEW, checked_profile_rev. Partial U(owner) for ACTIVE. U(id,restaurant_id). | Cart. Empty active cart has no restaurant. All edits, restriction changes and review invalidations advance the version. REVIEW requires successful atomic revalidation before issuing any quote. Placement remains blocked until then. |
| cart_line | cart_id, restaurant_id, dish_id, quantity positive integer. PK(cart_id,dish_id). Composite FKs (cart_id,restaurant_id) and (restaurant_id,dish_id). | Cart. Both FKs enforce one restaurant. Switching replaces lines atomically. Price is re-read, never accepted from the caller. |
| preview | id PK, owner, cart_id, cart_rev, profile_rev, restaurant_id, restaurant_rev, policy_rev text, origin GENIE or EXTERNAL, conversation_id?, stage, issued_at, expires_at, subtotal, fees, total, eta_minutes, snapshot JSON, challenge_digest?, challenge_expires_at?. U(owner,cart_id,cart_rev,id), U(owner,conversation_id,id). | Checkout. The unguessable confirmation handle refers to this row. Scope by owner and authenticated channel. The optional challenge verifier may represent the current post-budget NORMAL or HIGH step. Rotate on each transition. Never log the handle. Genie requires the owning conversation. Index (owner,cart_id,cart_rev) and expiry. |
| question | id PK, owner, conversation_id, preview_id, step, displayed_at?, expires_at, status PENDING, DISPLAYED, ANSWERED or VOID, answer_turn_id? U. U(owner,conversation_id,id), U(preview_id,step,id). | Genie. Composite FKs to the same owner and conversation for preview and answer turn. At most one PENDING or DISPLAYED per conversation. A replacement voids the old prompt. |
| approval | preview_id FK, question_id? U, step BUDGET, NORMAL or HIGH, evidence_kind USER_TURN or CLIENT_ATTESTATION, evidence_ref, recorded_at. PK(preview_id,step), U(preview_id,evidence_ref). | Checkout. Store provenance and a reference, never the bearer or raw utterance. For USER_TURN require question_id and unique evidence_ref across all Genie approvals by partial unique index. Composite FK (preview_id,step,question_id) must refer to the answered question. Check its answer_turn_id equals evidence_ref. External attestations have no Genie question. A distinct event per step. The same response cannot satisfy multiple stages. |
| receipt | owner, origin, operation text, request_key text, payload_digest, resource_id?, outcome_code, safe_result JSON, expires_at. PK(owner,operation,request_key). | Owning command writes inside its transaction. Reuse for different content is an error. Store only safe references and projection data. Recheck ownership before replay. No authentication or approval secrets. |

**Cart constraints** carry extra exclusions, permitted dish types, explicit Jain requirement, optional maximum amount and inclusive flag, optional ETA ceiling, selected mandatory preferences and unresolved safety terms. Derive effective restrictions by intersection and union with the current profile. A lower priority preference cannot broaden the saved diet. Keep a task revision through cart.rev. Scope constraints to this cart. A new cart does not inherit a one-off budget.

**Preview snapshot** is an immutable quote with address, coordinates and source, restaurant ID and display name, ordered lines with source IDs, names, versions, unit prices, quantities and subtotals, effective restrictions, pricing and ETA inputs, fee breakdown and approval requirements. Enforce total = subtotal + fees and sum of line amounts in the quote builder. Only stage, challenge and lifecycle metadata can change afterwards. Expiry is strictly after issue. Proposed stages are NEED_BUDGET, NEED_NORMAL, NEED_HIGH, CONSUMED, DECLINED and INVALID. Expiry also applies by time without waiting for cleanup. No approval exists for a materially edited quote.

A preview deliberately stores a historical cart_rev rather than referencing the mutable cart revision as a foreign key. Reference the stable (owner,cart_id) instead. Compare versions at commit. This permits subsequent edits without deleting evidence. The same logic applies to profile and catalogue revisions.

## 4. Purchase history, simulation and dialogue

| Relation | Fields and constraints | Access and invariants |
| --- | --- | --- |
| purchase | id PK, owner, cart_id U, cart_rev, preview_id U, restaurant_id, restaurant_name, address_snapshot JSON, subtotal, fees, total, eta_minutes, placed_at, state, seq, next_due_at?. Composite FK (owner,cart_id,cart_rev,preview_id) to preview. | Orders. One purchase per cart across all previews. Immutable amounts and destination. Only lifecycle metadata advances. Index (owner,placed_at,id) for history and (next_due_at,id) on nonterminal rows. |
| purchase_line | purchase_id FK, line_no positive integer, source_dish_id text, name, quantity, unit_price, line_total, food_facts JSON. PK(purchase_id,line_no). | Orders. Freeze food classification and listed allergen facts. Check quantity and arithmetic. No mutable menu lookup required for receipts. |
| order_event | purchase_id FK, seq, state, occurred_at, cause PLACE, SIMULATE or CANCEL. PK(purchase_id,seq). | Orders. Append within same transaction as status. PLACED is seq 1. Current purchase.seq equals latest committed event. Replay by ordered sequence after checking parent ownership. |
| conversation | id PK, owner, rev, current_turn_id?, current_question_id?, pending_kind?, pending_preview_id?, pending_cart_id?, expected_cart_rev?, references JSON, task_context JSON, expires_at | Genie. Keep displayed option IDs and ordering. Scope pending references by owner. Clear expired, rejected or superseded questions. Draft constraints before cart creation live here, then flow into commerce explicitly. |
| turn | id PK, owner, conversation_id, ordinal, client_turn_key, submitted_question_id?, input_fingerprint, attempted_preview_id?, checkout_state?, resulting_order_id?, state RECEIVED, RUNNING, COMPLETE, FAILED or SUPERSEDED, input_text?, display_result?, tool_summary JSON, lease_until?. U(owner,conversation_id,id), U(conversation_id,ordinal), U(conversation_id,client_turn_key). | Genie. Deduplicate retransmission and recover abandoned work. Keep only necessary user-visible content, never model reasoning or credentials. |

For a Genie decision persist an immutable server-only attempted_preview_id and checkout_state PENDING before dispatch. Bind (owner,conversation_id,attempted_preview_id) to the matching preview. On a confirmed APPROVAL_REQUIRED response move that turn to AWAITING_NEXT and persist the next question pointer in one controller transaction. This intermediate state does not block the next turn and never projects as NOT_PLACED. Record UNKNOWN for uncertain commit, PLACED with an owner-bound resulting_order_id after confirmed success, or RESOLVED for a definitive non-placement, including NOT_PLACED after expiry. Project this latest resolved outcome as NOT_PLACED until the next checkout. Add the optional purchase reference after creating purchase. Preserve unresolved references across later turns and conversation expiry until reconciled. Index (owner,conversation_id,checkout_state,ordinal) to recover attempts independently of current question pointers. Never include private references in display data.

On receipt persist the submitted question reference and canonical input fingerprint immutably. Answers require a reference. Add FK (owner,conversation_id,submitted_question_id) to question(owner,conversation_id,id) after both tables exist. A reused key with a different question or input is a conflict.

Use composite FKs (owner,id,current_turn_id), (owner,id,current_question_id) and (owner,id,pending_preview_id) from conversation to U(owner,conversation_id,id) on each referenced table. pending_cart_id uses the same owner. Check the current question points to the pending preview and expected step before accepting an answer. A pending preview must belong to the same owner and conversation. Insert conversation first with nullable pointers, insert the turn or preview, then set pointers in a short transaction. Define cyclic optional references after both tables exist. No synchronous dependency from orders back to chat. For an approval from a Genie turn validate its actor, question, channel and displayed preview against server records. For external clients retain only attestation metadata. Phase 8 settles the exact binding and wire mechanism.

### Example lifecycle and tests to write after freeze

For a fresh eligible Bengaluru cart at R001, add one D0001 at ₹343. If the empty cart started at revision 1, the first add yields revision 2 and subtotal 34,300 paise. Two previews P and Q can refer to revision 2. Setting quantity to two produces revision 3 and 68,600 paise. Neither old ID can buy the new cart. An unchanged ₹500 saved budget now requires an exception. With approval on a fresh quote, exactly one purchase, its lines and event 1 commit. Two competing previews cannot create two purchases because cart_id is unique. A future order uses a new cart. These are design examples, not observed results.

| Risk | Database protection | Application proof required |
| --- | --- | --- |
| Two first additions | Lock owner and enforce one active cart | No lost update or accidental duplicate on retry |
| Cross-user linkage | Owner-scoped references and joins | Wrong-owner IDs produce no data or mutation |
| Mixed restaurants | Two composite FKs on cart_line | Failed switch restores previous lines |
| Changed profile or menu | Revision and immutable snapshot | Recheck even when the UI still displays old facts |
| Two previews, one cart | Unique purchase.cart_id and preview_id | Concurrent transactions return at most one purchase |
| Cancel versus simulator | Lock purchase and append unique sequence | No sequence gap or terminal resurrection |
| Duplicate turn | Unique conversation and client_turn_key | Reuse the prior result without replaying tools |

## 5. Data lifecycle and migration order

1. Establish shared monetary, status and identity constraints, account, credentials and profile. Then create catalogue tables and import metadata.
2. Create cart and lines, conversation without optional back-references, turns, preview, question, approval and receipts. Add optional owner-scoped pointers when both ends exist. Create purchase, lines and events. Index lookup and due-work paths. Keep migration IDs serialised by the storage owner.
3. Validate source pairs, IDs, names, coordinates, allergen arrays and references in staging. For v1 require 120 restaurants, 3,000 dishes, 25 per restaurant and all 430 zero-spice entries. Preserve them. Convert rupees to paise once. Compare source fingerprint and normalized facts. Unchanged imports do not increment revisions. Lock changed restaurants then dishes in stable ID order. Commit only after all validations. Never truncate user tables.
4. Retire removed menu entries with active=false. Existing carts require revalidation. Never rewrite purchase snapshots. On incompatible schema changes expand first, backfill, verify old and new readers, then retire old columns after cutover. Restore compatible code if a rollout fails. Never erase committed purchases as rollback.
5. Limit direct writes by module. Keep private customer data out of public catalogue responses, traces, model context and analytics. Avoid cascade deletion from identity into live orders. Cancel or finish outstanding simulated work before purging an expired test account. Revoke credentials immediately on deactivation. Delete dependent records in reverse order, clearing optional pointers first. Purge private snapshots and text when no longer required. Scope any member erasure policy explicitly before a real launch.

The [retention schedule](PREFREEZE.md) governs deletion. For referenced evidence, redact content first and keep metadata-only rows until FK-safe deletion. Expired quotes remain available for unresolved STATUS. Phase 7 defines quantity limits. Confirm the public ID formats, task restriction transport, challenge replay, validation errors and subscription cursors in Phase 8. No changes to supplied fixture files are required.

<a id="evidence"></a>

### Consent evidence relationships

Trace a displayed question back to the exact submitted answer. A submitted reference is not approval. Several submissions may refer to one prompt, but only one accepted answer can support its step. External attestations lack a Genie question. [Open SVG](svg/evidence.svg)

<!-- diagram: evidence | Consent evidence relationships | Trace a displayed question back to the exact submitted answer. -->
```mermaid
erDiagram
    CONVERSATION ||--o{ TURN : receives
    CONVERSATION ||--o{ QUESTION : displays
    PREVIEW ||--o{ QUESTION : binds
    QUESTION o|--o{ TURN : submitted_reference
    TURN o|--o| QUESTION : accepted_answer
    QUESTION o|--o| APPROVAL : supports
    PREVIEW ||--o{ APPROVAL : records
    PREVIEW ||--o| PURCHASE : authorizes
```
