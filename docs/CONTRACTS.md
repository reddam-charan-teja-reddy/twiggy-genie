# Phase 8 · Commerce, MCP and streaming contracts

Proposed v1 design for agreement before freeze. The [brief](BRIEF.txt) fixes the evaluation route and shape, bearer access, /mcp, eight tool names and preview requirement. Other field names and defaults below are Twiggy design choices. [Candidate v0.1.2](contracts/v1.json) is the OpenAPI 3.1 description. Its x-mcp.tools references shared components. Resolve references before advertising standalone object schemas. TurnEvent and OrderEvent describe one decoded stream event. Proposal describes the internal interpreter. Before freeze review the definitions, pin SDK/protocol and compare every example with both consumers. Do not run application tests until the test phase.

## 1. Conventions

UTF-8 JSON. In this document ? means optional, T[] means array, | means alternatives, null is explicit. Reject unexpected input properties, ambiguous aliases and unrecognised enum values. Opaque references are nonempty strings scoped by authenticated owner. Never parse display names as IDs. UTC instants use RFC 3339. Revisions and sequences are positive safe integers. All wire prices and budgets are INR rupees to at most two decimal places. Convert decimal amounts exactly to integer paise once at the boundary. Distances use km and durations whole minutes. Validate finite values and checked totals. Profiles and input caps permit zero. Quantities are integers 1–100 per dish with 250 total units.

| Shared type | Fields |
| --- | --- |
| ProfileInput | diet: veg, jain, eggetarian or nonveg. allergens: string[]. city: supported source city. budget: INR. All four required for evaluation. |
| Profile | diet, allergens, city, budget: INR or null, address: Destination or null, profile_rev: revision |
| Destination | label: string, lat: decimal, lng: decimal, simulated: boolean. Only the server assigns simulated. |
| Ref | cart_id: opaque, cart_rev: revision |
| Task | optional exclude_allergens: string[], diet: diet enum, max_total: INR, exclusive: boolean default false, max_eta: minutes, min_spice and max_spice: integers 0–5, cuisine: string. exclusive requires max_total. |
| Restaurant | restaurant_id: source ID, name, city, cuisine: strings, rating: 0–5, is_open: boolean, open_hours: string |
| Dish | dish_id, restaurant_id: source IDs, name: string, veg_type: veg or nonveg or egg, jain_friendly: boolean, allergens: string[], spice_level: 0–5, price: INR, prep_minutes: integer, rating: 0–5, eta_minutes: integer or null |
| Line | dish_id, name, quantity, unit_price: INR, line_total: INR, allergens: string[], veg_type, jain_friendly |
| Totals | subtotal, fees, total: INR, currency: literal INR |
| Cart | ref: Ref or null, restaurant: Restaurant or null, lines: Line[], totals: Totals, task: Task, eta_minutes: integer or null, review_required: boolean, violations: string[] |
| Quote | confirmation_id: opaque, expires_at: instant, cart: Cart, address: Destination, step: BUDGET or NORMAL, high_required: boolean, effective_diet_types: string[], require_jain: boolean, exclude_allergens: string[] |
| Order | order_id: opaque, restaurant_id, restaurant_name, lines: Line[], totals: Totals, address: Destination, eta_minutes, placed_at: instant, status: lifecycle state, seq: revision |
| Page | cursor?: opaque, limit?: 1–50 default 20. next_cursor is null at end. Bind cursors to actor, filters and stable sort. |

Catalogue IDs retain R001 and D0001 style. Empty cart returns null ref when no row exists, empty lines, zero totals and null ETA. Task dietary restrictions intersect with the profile. Combine exclusions by union. Omission preserves existing task constraints. A replacement explicit budget affects only this cart. Unresolved allergy information blocks unsafe action. A caller must convey new restrictions, since MCP never sees an external conversation automatically.

## 2. Identity and transport

```http
POST /api/eval/token
Content-Type: application/json

{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

Return HTTP 200 with exactly `{"token":"<opaque>"}` and Cache-Control no-store. No prior authentication. Every successful request creates a fresh isolated EVAL profile and EXTERNAL credential. No reuse by profile or idempotency key. Resolve the city-only simulated destination as in [DATA-MODEL](DATA-MODEL.md). A missing budget in an official intent requires a recorded runner default, not mutation of the source. Reject bad profiles with 422. No admin role or user ID input.

- For the official Genie suite, a trusted CLI in an isolated evaluation deployment calls the same fresh-profile identity service in process, creates an owned conversation and issues a short-lived GENIE credential scoped to that user and conversation. Bind the conversation using a server-only session context. Invoke the ordinary turn controller and real HTTP MCP path with normal policy and display acknowledgements from the scripted client. This is separate from direct external token checks. No public token exchange, caller-selected owner, provider login bypass on web routes or test-only tool behaviour. Keep expected outcomes outside the controller. Report the scripted surface separately from the real browser suite.
- Proposed normal account flow uses provider signup/login in the web client. POST /api/v1/session with {} exchanges a verified provider access token in Authorization for a Secure HttpOnly same-site browser session, returning {authenticated:true}. Create the member and an empty incomplete profile atomically on first exchange. Require onboarding before ordering. Onboarding uses PUT /api/v1/profile to complete the initial profile or replace it with expected_profile_rev on later writes. Body is ProfileInput plus address? {label,lat,lng} and expected_profile_rev?. GET /api/v1/profile returns Profile after onboarding or 409 PROFILE_REQUIRED before it. Reject commerce for incomplete profiles. Both refer only to the current account. Enforce origin and X-CSRF-Token checks on cookie writes. Issue X-CSRF-Token on session creation and GET /api/v1/session with valid cookie, returning {authenticated:true} with Cache-Control no-store. On reload use this GET before submitting cookie writes. Never cache a prior session’s CSRF value. DELETE /api/v1/session revokes the browser session and associated Genie credentials, returning 204.
- POST /api/v1/credentials with authenticated browser session and {} creates a member EXTERNAL bearer and returns {credential_id,token,expires_at} once. DELETE /api/v1/credentials/{credential_id} revokes only the owner's credential and returns 204. Proposed external lifetime 24 hours. GENIE credentials last 15 minutes and are issued only to the backend using a verified member or evaluation-runner identity. Browser and model never receive them. Do not accept user-selected channel labels.
- Commerce and MCP requests send Authorization: Bearer <token>. Authenticate every call, check audience, origin where applicable, expiry and ownership. No token in URLs. For Genie writes attach trusted conversation and turn IDs at the server adapter via Twiggy-Conversation and Twiggy-Turn headers, bound to the actual GENIE credential and stored turn. Reject these headers for EXTERNAL callers. Only the controller can supply Twiggy-Question for an answer. Enforce the same checks on commerce HTTP.
- Proposed interoperability target is [MCP Streamable HTTP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Negotiate initialize, notifications/initialized, tools/list and tools/call. POST /mcp with JSON content and Accept application/json, text/event-stream. Use the negotiated MCP-Protocol-Version afterwards. Prefer stateless request processing, JSON responses for requests, 202 for accepted notifications and 405 on GET if no standalone event stream. MCP transport and Twiggy tracking SSE are separate. Confirm supported revisions and real-client behaviour before claiming compatibility.
- Use [MCP typed results](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). Advertise object inputSchema and outputSchema for each tool. Domain success is the object specified below, with no wrapper. Return structuredContent plus equivalent serialised JSON text for compatibility. A tool error uses isError true with the error object below. Model access is through a redacted projection. No raw descriptions, approval tokens or secret headers are forwarded by Genie.

## 3. One tool and route matrix

Each HTTP route below is relative to /api/v1. POST bodies use the tool input except path parameters. GET reads use named query parameters. HTTP success is 200 with the same result object. Place requests that require another interaction are successful protocol replies with a non-placed outcome. Do not turn them into order confirmations.

| MCP tool | Commerce HTTP | Typed input | Success object |
| --- | --- | --- | --- |
| search_restaurants | POST /restaurants/search | Page plus optional city, cuisine, query: strings, veg_only: boolean, max_price: INR per dish, min_rating: 0–5 restaurant score, max_eta: minutes, task: Task | {results:[{restaurant:Restaurant,matches:Dish[]}],next_cursor:string or null} |
| get_menu | POST /restaurants/{restaurant_id}/menu | restaurant_id required, Page, task?: Task, query?: string | {restaurant:Restaurant,dishes:Dish[],next_cursor:string or null} |
| add_to_cart | POST /cart/edits | Edit below | Cart |
| view_cart | GET /cart | {} | Cart |
| preview_order | POST /previews | {expected?:Ref,task?:Task} | Quote |
| place_order | POST /orders | {confirmation_id:string,action?:PLACE or BUDGET or HIGH or DECLINE or STATUS,challenge?:string,request_id?:string} | Decision below |
| track_order | GET /orders/{order_id} | {order_id:string} | Order |
| cancel_order | POST /orders/{order_id}/cancel | {order_id:string,request_id?:string} | Order with CANCELLED or a typed conflict |

Search and menu are read-only. Reject a city mismatching the destination rather than silently shopping across cities. Apply policy to individual dish candidates and keep options in stable order per [LLD](LLD.md). No match returns an empty page. Closed restaurants may have an inspectable menu with is_open false but cannot receive orders. Search excludes closed stores. Show only listed allergen information. Search prices do not override whole-cart limits. Preview may atomically revalidate a REVIEW cart and quote the resulting fresh revision if every line passes current policy. Report conflicts otherwise. At preview omit task or repeat the exact canonical stored task. A material task change must first go through the versioned constraints edit, otherwise return TASK_UPDATE_REQUIRED.

### Edit union

Preserve simple `{"dish_id":"D0001","quantity":1}`. action defaults to ADD. Accept optional request_id for all variants. expected is a Ref. On a successful material edit advance the revision once. Never accept an owner, price or arbitrary patch.

| action | Required fields | Rules |
| --- | --- | --- |
| ADD | dish_id | quantity defaults to 1. Optional expected and task. Add a delta. Same restaurant only. |
| SET | expected, dish_id, quantity | Absolute quantity. Repeating unchanged quantity is a no-op. |
| REMOVE | expected, dish_id | Delete the exact line. |
| SWAP | expected, dish_id, replacement_dish_id | Same restaurant, preserve quantity. Reject ambiguous merges pending clarification. |
| SWITCH | expected, dish_id, switch_confirmed:true | New restaurant, optional quantity default 1. Validate first, replace atomically. Require deliberate user agreement in Genie. |
| CLEAR | expected | Remove lines, preserve task exclusions until the task ends. |
| ABANDON | expected, end_task_confirmed:true | Close this cart and invalidate its previews after deliberate user agreement. Return the empty virtual cart. |
| CONSTRAINTS | expected, task | Persist revised restrictions as a distinct action. New conflicting exclusions mark REVIEW and block checkout. Saved profile always wins over weaker requests. |

To set a first task send task on ADD. On an existing cart ADD may omit task or repeat its canonical value only. Reject other changes with TASK_UPDATE_REQUIRED. CONSTRAINTS merges exclusions by union and allowed diets by intersection. Never remove exclusions or broaden the diet in this task, even after CLEAR. ABANDON closes that task and never changes profile restrictions. For an existing cart, update restrictions before attempting a conflicting add. To revise a cap explicitly send max_total and exclusive together. Reject unknown actions or variant-incompatible fields. Start a new task with ADD after ABANDON. Never silently drop allergy restrictions.

## 4. Approval protocol and examples

Decision is one of {outcome:"PLACED",order:Order}, {outcome:"APPROVAL_REQUIRED",step:BUDGET|NORMAL|HIGH,confirmation_id,total,expires_at,challenge?:string}, {outcome:"DECLINED"} or {outcome:"UNKNOWN" or "NOT_PLACED"}. Recheck the exact quote for every approval. STATUS reads recorded results even after consumption or quote expiry. Proposed expiry is five minutes from issue. A new quote does not confer consent. The challenge is opaque, bound to owner, origin, amount, preview and current stage. The commerce record stores its verifier only. For Genie, the controller holds the raw value only in a private in-memory slot keyed by owner, conversation, preview, question and step, expiring with the challenge. Never include it in the browser, model, logs, persistent turn or receipt. On rotation, decline or use remove the slot. On loss or restart invalidate and re-preview before asking again. Omit a challenge for ordinary placement and BUDGET. Use a fresh request_id for each distinct step. DECLINE ends a waiting quote without ordering.

| Quote stage | Accepted action | Result |
| --- | --- | --- |
| NEED_BUDGET | Ordinary PLACE | Return BUDGET required, no approval written. |
| NEED_BUDGET | Explicit BUDGET for this quote after agreement | Record exception only. Return NORMAL required with a new challenge. |
| NEED_NORMAL | PLACE or omitted action plus confirmation_id, including NORMAL challenge only after budget exception | With total ≤₹2,000 place once. Above it record normal approval and return HIGH required with a different challenge. |
| NEED_HIGH | HIGH plus the current challenge after a second answer | Commit one order if still valid. |
| Any waiting stage | DECLINE | Close quote. All previous answers become unusable. |

A stale or missing required challenge cannot advance the stage. Replaying BUDGET never counts as PLACE. A duplicate ordinary PLACE cannot satisfy HIGH. An EXTERNAL call attests the client's action. It cannot independently establish an actual human answer. No extra login for the grader. For GENIE, require a displayed server question and distinct stored user turn for each step. Bind both through the verified headers. The model cannot request placement directly. A lost challenge requires fresh preview and revocation of the old challenge. Phase 8 chooses **replacement on re-preview for the same owner, cart and origin when a live challenge exists**. Lock affected previews in stable ID order, invalidate their active challenges and keep ordinary unchallenged previews subject to the one-purchase invariant.

**Illustrative calls, not execution logs.** A Bengaluru veg profile with ₹500, no exclusions and R001/D0001 yields ₹343 before fees under the current assumptions. Use add_to_cart then view_cart, preview_order with {} and display the quote. Only after approval send `{"confirmation_id":"P1"}`. Expect PLACED and one order. Never use a sample ID in a real call.

For the Pune R005 fixture with ₹2,114 and sufficient budget, the first `{"confirmation_id":"P2","request_id":"n1"}` yields APPROVAL_REQUIRED with HIGH. After a separate answer send `{"confirmation_id":"P2","action":"HIGH","challenge":"H2","request_id":"h1"}`. Changing the cart first must produce STALE_PREVIEW. At exactly ₹2,000 the extra step is absent. For a default overage, explicitly send BUDGET first, then PLACE with its returned NORMAL challenge, then HIGH if applicable.

## 5. Errors, idempotency and recovery

Error object is {error:{code:string,message:string,retryable:boolean,trace_id:string}}. Do not expose another owner's data. Distinguish transport authentication failures from domain errors. Use protocol errors for malformed MCP requests or unknown tools. A domain denial is a tool result, not an invented HTTP status inside JSON-RPC.

| HTTP | Codes | Recovery |
| --- | --- | --- |
| 400 / 422 | INVALID_INPUT, UNSUPPORTED_ALLERGY | Fix input. Unknown safety terms never imply safe. |
| 401 / 403 | UNAUTHENTICATED, FORBIDDEN_ORIGIN | Renew authorised session or correct client. |
| 404 | NOT_FOUND | Unknown and wrong-owner IDs are indistinguishable. |
| 409 | STALE_CART, STALE_PREVIEW, EXPIRED_PREVIEW, INVALID_STEP, REQUEST_CONFLICT, TASK_UPDATE_REQUIRED, CANCEL_WINDOW_CLOSED, ALREADY_PROCESSED | Refresh current state. Never reuse stale approval. |
| 422 | DIET_CONFLICT, ALLERGEN_CONFLICT, CLOSED, BUDGET_LIMIT, ETA_LIMIT, EMPTY_CART, DESTINATION_REQUIRED | Explain conflict and ask before alternatives. |
| 413 | PAYLOAD_TOO_LARGE | Reduce body below the 64 KiB ceiling. |
| 429 / 503 | RATE_LIMITED, TEMPORARY_FAILURE, COMMIT_UNKNOWN | Respect Retry-After where supplied. Reconcile writes first. |

Example rejection: `{"error":{"code":"ALLERGEN_CONFLICT","message":"This dish lists peanut.","retryable":false,"trace_id":"t1"}}`. Confirm no changed lines via view_cart. Only transient read failures allow automatic retry. Trace IDs are diagnostic, never deduplication keys.

Map HTTP Idempotency-Key to request_id for edit, place and cancel. Reject conflicting header and body. A nonempty opaque key up to 128 characters scopes one canonical request per owner and operation. Validate trusted origin before replay. Same key and changed semantic payload is REQUEST_CONFLICT. Check identical committed replay after ownership and channel validation but before live cart, stage or expiry checks. Stable replay window proposed 48 hours. Save references, never repeat secret challenges from logs. Unrecoverable challenge replies require re-preview. No guarantee for unkeyed ADD. Use view_cart before further action.

For uncertain placement use only place_order with the original confirmation_id and action STATUS. Proposed additive action STATUS is **read-only** and accepts only confirmation_id plus action. Look up the matching owner/channel purchase or receipt without executing a write. Check owner, authenticated channel and purchase linkage only, even after quote expiry or cart closure. Return PLACED with the order if committed. Otherwise serialize against placement by taking the same owner, cart and preview locks on the primary and reading the purchase again in a fresh statement. STATUS changes no records. Return NOT_PLACED only for a retained DECLINED or INVALID preview or at server expiry when no earlier transaction can still commit and all later attempts must fail. A waiting offer returns UNKNOWN. Unavailable storage, lock timeout or missing records are never proof of non-placement. Keep this offer until resolved. A NOT_PLACED result permits a new preview and fresh consent, never automatic resubmission. Never retry a placement with a new confirmation until resolved. Cancel uses track_order to reconcile. Retain uniqueness after receipt expiry. For Genie recovery bind the original owner, origin and conversation, including after a newer turn. STATUS is exempt from current question and write-turn checks. Approval mutations are not.

## 6. Browser and event interfaces

All routes here use the authenticated browser session and /api/v1 prefix. The controller resolves the internal actor. It never forwards the browser cookie to MCP. Each action uses a fresh user turn and the remote MCP path.

- POST /conversations {} → {conversation_id}. POST /conversations/{id}/turns accepts {client_turn_key,input,question_id?}. input is either {text:string} or {action:SELECT|EDIT|REVIEW|ANSWER|TRACK|CANCEL,payload:object}. SELECT supplies displayed option_id, EDIT a validated Edit, REVIEW an expected cart Ref for preview_order, ANSWER supplies {yes:boolean} where false means DECLINE with the same displayed question binding and true permits only the current stage, TRACK or CANCEL an owned order_id. ANSWER and free-text checkout assent or refusal require the exact displayed question_id captured at submission. Reject missing or stale binding without acting. Do not infer a reference from the latest question. Reject changed payloads on reused keys. Response is a streamed sequence.
- POST /conversations/{id}/questions/{question_id}/displayed {} → {displayed:true} only for the current rendered preview. Repeat acknowledgements are idempotent. GET /conversations/{id} returns {conversation_id,latest_turn_id?,pending_question?,checkout?,cart:Cart} from owned state. Reconcile cart using view_cart through MCP. Never recover approval by guessing from transcript text. checkout is {state:PENDING or UNKNOWN or NOT_PLACED} or {state:PLACED,order:Order}. Omit when no relevant attempt remains. On successfully handled APPROVAL_REQUIRED expose only pending_question, omitting checkout. AWAITING_NEXT is internal only. If an earlier reply was lost, reconcile the uncertain attempt before displaying another question. Before decision dispatch persist the server-only attempted preview reference on the turn. On reload find unresolved attempts independently of current pointers, use STATUS first, then restore the owned order or report uncertainty. Never return the preview handle. Definitive non-placement ends the pending block. Display NOT_PLACED until the next deliberate checkout. Never expose an older completed order as the result of the latest attempt.
- Turn events use text/event-stream data objects {turn_id,seq,type,payload}. Types are text_delta {text}, tool_start {name}, tool_end {name,ok,summary}, options {items:[{option_id,restaurant:Restaurant,dish:Dish}]}, cart {cart:Cart}, question {question_id,step,quote:public quote}, order {order:Order}, error {error} and done {status:complete|waiting|failed}. PublicQuote = Quote without confirmation_id or step. No challenges are exposed. PendingQuestion is exactly {question_id,step:BUDGET|NORMAL|HIGH,quote:PublicQuote} in both the question event and pending_question on reconnect. The event step is authoritative. PublicQuote retains effective_diet_types: string[], require_jain: boolean and exclude_allergens: string[] from the offer snapshot so the user can review the combined restrictions. Reserve question for checkout only. Send ordinary clarifications as text_delta then done waiting, with separate pending_kind and no checkout reference. Ignore stale turn events. On disconnect fetch the snapshot, never replay the user command automatically.
- GET /orders/{order_id}/events uses authenticated SSE with Last-Event-ID = last observed sequence. Emit snapshot with Order, then status {order_id,status,seq,occurred_at}. Event ID equals sequence. Resume after last authorised sequence, deduplicate older events, refresh on gaps and close at terminal state or expiry. Browser polling fallback uses Genie TRACK. Conversation GET returns the latest active turn identifier or omits it before the first turn. A missing pending question is omitted. A reconnect with no private challenge slot must invalidate the outstanding challenge before soliciting another answer. This route never changes order state.

### Illustrative denial and recovery sequence

A cart at revision 2 is displayed in two tabs. One sends {"action":"SET","expected":{"cart_id":"C1","cart_rev":2},"dish_id":"D0001","quantity":2,"request_id":"m1"}. The second sends REMOVE against revision 2 after the first commit. Return STALE_CART and refresh through view_cart. Never silently apply the old removal to the changed state. A repeat of the exact first request may return its prior outcome. Reuse of m1 with quantity 3 fails REQUEST_CONFLICT.

## 7. Contract promotion

Before freeze include all action variants, public projections, presence rules and errors in generated definitions. Compare both sides for each variant. Keep existing names and defaults. Prefer optional additive fields. Breaking changes require a revision, migration, consumer checks and a compatibility path for /mcp and /api/eval/token. In Phase 11 write request, response, invalid-input, stale, cross-channel, challenge replay, reconnect and header tests using separate producer and consumer assertions. At READ connect Inspector using a fresh token, discover names and schemas and query R001. At BUY exercise valid and invalid placement. At TRACK verify cancellation and lifecycle. At CHAT compare actual Genie traces against the same tools. Record actual client versions and outcomes only after execution.

<a id="auth"></a>

### Authentication and token isolation

Distinguish member sessions, server-issued Genie credentials and fresh grader profiles. Both calls require validation. The browser cookie cannot invoke MCP. A member can also issue a separate external credential. Neither channel may spend a preview from the other. [Open SVG](svg/auth.svg)

<!-- diagram: auth | Authentication and token isolation | Distinguish member sessions, server-issued Genie credentials and fresh grader profiles. -->
```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Identity service
    participant G as Genie backend
    participant E as Evaluator
    participant M as MCP
    B->>A: Exchange verified provider token
    A-->>B: Browser cookie
    B->>G: Authenticated turn
    G->>A: Resolve session and owner
    A-->>G: Short-lived GENIE bearer
    G->>M: Tool call with trusted turn context
    E->>A: POST /api/eval/token with profile
    A-->>E: Fresh EXTERNAL bearer
    E->>M: Independent tool call
    M->>A: Validate actor and scope per call
    A-->>M: Bound owner or denial
```
