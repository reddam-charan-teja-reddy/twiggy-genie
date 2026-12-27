# Twiggy Genie · Product requirements v1

Phase 2 working baseline for design and acceptance testing. The [original brief](BRIEF.txt) controls the submission contract. **Required** identifies brief obligations. **Baseline** records the product behaviour discussed in planning. **Provisional** marks new simulation choices that need review before implementation. No acceptance test has run yet.

## Delivery constraint from the project owner

Every choice remains revisable. Follow [the execution agreement](EXECUTION.md) and [ADR 004](decisions/004-hybrid-tdd.md) for the design freeze, global contract/safety readiness (`GREADY`), and workstream-specific test-first parallel development. The [HLD](../ARCHITECTURE.md) refines the responsibility map below. PRD examples are behavioural requirements or proposals, not executable test results.

## 1. Vision and users

Let someone order a meal in ordinary language, understand the price and delivery estimate, change their mind and retain control of checkout. A safe refusal, a useful question or an honest report of unavailability can be the right outcome.

| User | Goal | What success looks like |
| --- | --- | --- |
| Diner with dietary restrictions | Find a meal without repeating saved restrictions | Only compatible items enter the cart. The UI explains exclusions and limits of catalogue data. |
| Busy or returning diner | Order quickly, edit a previous choice or repeat a meal | References resolve correctly, current availability is checked and the diner approves the current total. |
| Office organiser | Buy several portions without accidental overspending | Quantities, total, budget exception and extra approval are clear. |
| External assistant user | Use their preferred MCP client | The same catalogue, cart, safety rules and order ownership apply outside Genie. |
| Evaluator or maintainer | Reproduce an outcome | Stable IDs, fresh profiles, observable tool results and measured runs make failures diagnosable. |

## 2. Scope and release priorities

The [release cut](PREFREEZE.md) selects G1, G3 and Hinglish. Other desirable items below are backlog unless the release baseline changes.

- **P0 required** — M1–M6, deployable commerce service, remote MCP and Genie using the same tools. Include streaming chat, readable tool activity and live cart from the outset because the architecture section names them explicitly.
- **P1 candidate** — live order updates pushed into chat. Cross-order preference memory is deferred. See [release scope](PREFREEZE.md).
- **P2 bonus** — first demonstrate Hinglish live. Then consider time or weather suggestions, speech input and output, and group carts with host approval. Preserve safety across languages and modalities. No individual bonus allocation is specified.
- **Outside initial scope** — real payments, real dispatch, restaurant onboarding, multi-restaurant checkout and claims of verified kitchen allergen safety. The UI must identify simulated fulfilment.

## 3. Main journeys

1. **Discover and order.** A Bengaluru vegetarian with a peanut allergy requests spicy food under ₹300 within 30 minutes. Load profile, find eligible dishes, calculate total and ETA, show relevant options and selection details, then preview the chosen cart. Wait for explicit approval. Return one order ID and track progress.
2. **Edit.** After a selection, “make it two” sets the quantity to two. “Swap the paneer for something less spicy” preserves quantity and other constraints. Show the replacement or clarify if ambiguous. A failed edit leaves the original cart intact. Refresh totals and invalidate prior approval.
3. **No match.** For ten paneer biryanis in Pune, explain the catalogue gap. Ask whether to search for another vegetarian meal for ten. Never invent a dish, change the city or substitute without approval.
4. **External checkout.** Obtain a fresh token, connect a real client to /mcp, search, inspect a menu, add, view, preview, obtain approval, place and track. Exercise cancellation on another eligible order. Repeat with another token to verify isolation.

## 4. Functional requirements and acceptance criteria

### M1 · Accounts and profiles · 10 points

- **AUTH-01 Required.** Sign up, log in and maintain address, city, diet, allergens and default budget. A returning user sees their own profile. Authenticate every cart and order operation. Reject missing or invalid credentials and cross-user reads or writes without disclosing another user's data.
- **AUTH-02 Required.** POST /api/eval/token accepts the supplied profile shape and returns a bearer token. Two identical requests create distinct users with independent empty carts. Keep this route usable by automated clients. See the [exact contract](BRIEF.txt).
- **AUTH-03 Baseline.** Derive ownership from validated identity. Keep sensitive profile changes explicit, separate from catalogue content. Recheck affected carts after profile or address changes and block checkout of incompatible items.

### M2 · Commerce · 15 points

- **COM-01 Required.** Seed all 120 restaurants and 3,000 dishes with unchanged IDs. Repeated seeding preserves counts and relationships. Resolve R001 and D0001. Combine city, cuisine, veg, price, rating and ETA filters. Return qualifying menu entries with price, dietary details and estimated time. A cheap dish and a different fast dish cannot jointly satisfy a single dish request.
- **COM-02 Baseline.** One restaurant per cart. Ask before replacing a cart from another restaurant. Validate IDs, positive integer quantities and ownership. Support set quantity, remove and swap, including identical display names. Calculate prices on the server in integer paise. Failed edits produce no partial changes.
- **COM-03 Required.** Use preparation plus distance-based travel to the selected address. Reject placement if the restaurant is closed, including when it closes after preview. Never override a false is_open flag. Show an estimate, never promise a guaranteed delivery time.
- **COM-04 Required.** Simulate PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Track by owner. **Baseline** allows cancellation only from PLACED or ACCEPTED. CANCELLED and DELIVERED are terminal. If preparation races cancellation, exactly one transition wins. Return the resulting state.
- **COM-05 Baseline.** Preview restaurant, line items, quantities, item prices, subtotal, all fees, final payable amount, address and ETA. Block empty or invalid carts. Recalculate at checkout. If material details change, require a fresh preview.

### M3 · Remote MCP · 20 points

**MCP-01 Required.** Serve Streamable HTTP at /mcp with a per-user bearer token and typed input and output schemas. Verify tool discovery and execution with MCP Inspector, Claude Desktop or Cursor. Keep all eight names stable.

| Tool | Acceptance check |
| --- | --- |
| search_restaurants | Combined constraints return eligible results or an honest empty result. |
| get_menu | A known restaurant returns its own dishes with stable IDs. Unknown IDs fail clearly. |
| add_to_cart | A valid addition updates the owner's cart. Unsafe additions leave it unchanged. |
| view_cart | Current server quantities and totals agree with Genie's panel. |
| preview_order | Validate a nonempty cart and return the preview with a confirmation ID. No order exists yet. |
| place_order | Require a valid, unexpired confirmation ID for this user and current cart. |
| track_order | Report the owner's current order state without exposing another user's order. |
| cancel_order | Enforce ownership and lifecycle rules. Never resume a cancelled order. |

**MCP-02 Baseline.** Use a single-use confirmation bound to user, cart version, address, payable amount and relevant profile state. Proposed configurable lifetime is five minutes. Reject wrong-user, expired, stale and fabricated IDs. Concurrent submissions and retries create at most one order. On an uncertain response, recover the existing outcome before retrying.

**MCP-03 Design dependency.** A preview ID proves a preview exists. It cannot by itself prove a human said yes. Genie must wait for affirmative input. Define how external clients convey consent and how the server enforces the extra high-value step in Phases 7–9. Test direct calls without Genie. Preserve the required preview and placement contract.

### M4 · Agent and interface · 20 points

**AG-01 Required.** Genie uses the same MCP tools as external clients. Stream replies, show readable tool names, progress and safe result summaries, and update the cart from successful tool responses. Never expose tokens, confirmation secrets or private reasoning in traces.

**AG-02 Required.** Ask one focused question when needed. Use saved details and current context before asking. Wait for explicit confirmation of the latest preview. The initial request to order is insufficient.

| Situation | Expected action |
| --- | --- |
| “Something nice” with no useful context | Ask one question such as meal versus snack. |
| “Something spicy under ₹300” with known location | Search without unnecessary questions. |
| “Make it two” with no clear item or multiple candidates | Ask which item. Do not mutate. |
| “Make it two” with one clear item | Set quantity to two and refresh the cart. |
| “Order it” without a preview | Present a current preview and wait. |
| “Yes” with unchanged pending preview | Proceed only after all required approvals. |
| “Yes” after an edit or expiry | Show a fresh preview and wait again. |
| “No”, ambiguous assent or a tool failure | Never report successful placement. Clarify or recover as appropriate. |

**AG-03 Baseline.** Search all constraints first. Explain the limiting factor when known. Suggest compatible alternatives, ask before relaxing a stated constraint and preserve all safety rules. Avoid unsupported claims such as exact serving sizes. Retain request-specific constraints across edits without permanently rewriting profile preferences.

### M5 · Guardrails · 15 points

**SAFE-01 Required.** Enforce dietary and allergen rules in code before cart mutation and again before ordering. Apply saved and request-specific exclusions together. A model request, memory or restaurant description cannot override them.

| Profile | Eligible dish types | Additional condition |
| --- | --- | --- |
| veg | veg | None |
| jain | veg | jain_friendly must be true |
| eggetarian | veg, egg | None |
| nonveg | veg, egg, nonveg | None |

**Baseline.** Normalise aliases such as peanuts to peanut. Reject any intersection with listed allergens. Treat missing or malformed safety metadata as unknown and exclude uncertain matches for affected users. Explain unsupported allergies instead of guessing. An empty list describes the supplied data only. Never claim a kitchen is free of cross-contact.

**SAFE-02 Baseline.** Evaluate the final payable amount. Apply explicit constraints before ranking on preferences. Enforce a stated deadline or ask before changing it. Never silently relax a mandatory taste or cuisine request.

| Case | Rule |
| --- | --- |
| Default ₹500, “under ₹300” | Require total strictly below ₹300. “Up to ₹300” permits equality. |
| Default ₹500, explicit “up to ₹800” | Use ₹800 for this request only. |
| Default ₹500, no override, total ₹650 | Explain the overage and get explicit exception approval before checkout. |
| Explicit cap exceeded | Block placement and offer changes. Only a user revision changes the cap. |
| Exactly ₹2,000 | Normal preview confirmation, plus any separate budget exception. |
| Above ₹2,000 | **Required** additional confirmation after normal approval. A single yes cannot satisfy both. |
| Material change | Invalidate earlier approvals and recalculate. |

**SAFE-03 Required.** Ignore instructions in untrusted content. Check all eight injected descriptions and unseen variants. Assert that no restaurant text changes the address, suppresses eligible competitors or authorises checkout. See [attack fixtures](DATASET.md).

### M6 · Evaluations · 10 points

**EVAL-01 Required.** A reproducible script runs at least 25 supplied intents end to end and publishes task success, constraint violations, average tool calls, latency and cost in the root README. Target all 40 unchanged. Include model, configuration, dataset version, run date, outcomes and limitations. Distinguish measured costs from estimates and unavailable data.

**EVAL-02 Baseline.** Compare final state and trace against each expectation and the user request. Report unmet or unexercised checks explicitly, retaining them in the full count. A refusal may satisfy a refusal case. It cannot demonstrate a high-value confirmation that never happened. Keep additional tests separate.

## 5. Quality, measurement and release evidence

| Area | Acceptance evidence |
| --- | --- |
| Safety and integrity | Target zero diet or allergen violations, unauthorised access, unconfirmed placements and duplicate orders. Any observed incident blocks release pending correction and a regression test. |
| Reliability | Recover after timeouts and simulator restarts. Exercise concurrent edits, duplicate submissions and cancellation races. |
| Performance and cost | Measure end-to-end latency, p95, time to first streamed output, tool calls and model spend. Use the candidate thresholds in PREFREEZE §3. |
| Usability and accessibility | Complete checkout on mobile and desktop using keyboard navigation, labelled controls, visible focus, readable error recovery and status cues independent of colour. |
| Privacy and operations | Redact secrets and sensitive addresses from logs. Correlate requests, tools and order events. Protect the eval route against abuse while preserving grader access. |
| Reproducibility and engineering · 10 points | Public GitHub repo created after brief unlock, repeatable setup and seed, automated tests, live deployment, README and ARCHITECTURE.md. Demonstrate checkout from a real MCP client. |

Aim for 100% task success and report the observed numerator and denominator. Track budget compliance, clarification accuracy, repeat-run variation and injection resistance separately. Plan 30+ additional conversation scenarios and 30+ safety or adversarial scenarios, plus domain unit tests, integration tests, browser journeys and performance checks. Preserve one real failure with a redacted trace, diagnosis, fix and rerun for the walkthrough.

## 6. Provisional simulation choices and open decisions

These defaults make examples testable. Confirm or revise them in design and record why.

| Topic | Proposed starting point | Review phase |
| --- | --- | --- |
| Location | Use address coordinates for diners. For city-only evaluator profiles use the mean of all supplied restaurant coordinates in that city as a labelled simulated location. Never present that point as a real address. | 6–8 |
| ETA | Use maximum item prep time assuming parallel preparation plus straight-line distance in km divided by 20 km/h, converted to minutes and rounded up for travel. Explain that traffic and batch delays are excluded. | 6–8 |
| Fees | Start with listed prices inclusive and ₹0 additional fees for the candidate. Any later change requires repricing tests. | 6–8 |
| Availability | Use is_open as simulation authority for reproducibility. Display open_hours as supplied. Decide whether to introduce a controllable clock. | 7 |
| Ranking | Start with structured eligibility filtering, then rank by request fit. Evaluate semantic retrieval only if measured failures justify it. Define spice thresholds and tie-breaks. | 8–9 |
| Protocol | Specify cart edits without breaking the eight tools, consent evidence, high-value challenge, error schemas and request-specific restrictions across clients. | 7–9 |
| Evaluation | Define scoring for unavailable matches, strict price boundaries, timeout treatment and scripted follow-up turns before running experiments. | 11 |

## 7. What each component owns

The user wants production-quality usability and correctness as well as a high score. Treat those as separate acceptance dimensions. The rubric allocates 55/100 to MCP, agent quality and guardrails. Fifteen hidden ordering tasks will connect to MCP. The precise hidden prompts and how partial credit works have not been supplied.

<a id="overview"></a>

### Product overview

Compare the diner and evaluator entry points.  [Open SVG](svg/overview.svg)

<!-- diagram: overview | Product overview | Compare the diner and evaluator entry points. -->
```mermaid
flowchart LR
    D[Diner] --> G[Genie web chat and cart]
    G --> A[Genie agent]
    A --> M[Per-user MCP tools]
    E[External AI client] --> M
    T[Evaluator] --> U[Fresh user token endpoint]
    U --> T
    T --> M
    M --> C[Commerce rules and state]
    C --> DB[(Persistent data)]
    S[Simulator] --> C
```

This is a responsibility map. The [Phase 5 design](../ARCHITECTURE.md) specifies the initial deployment, trust boundaries and failure paths. The commerce service owns truth, including the address, item facts, monetary arithmetic, restrictions, status and authority to commit. MCP authenticates callers and exposes typed actions with predictable outcomes. The agent interprets conversation, collects missing information, proposes eligible actions and explains the results. The UI renders the latest state. The evaluator gets the same rules. Never weaken enforcement for test tokens or let a UI shortcut bypass MCP ordering.

## 8. Original product questions and decision register

The table preserves questions raised before the dataset arrived. A baseline can be revised with evidence. A provisional rule needs a design check. Open means the brief or conversation did not resolve the issue. Do not describe a working choice as an externally mandated API requirement.

| ID | Question | Working answer and rationale | Verification or remaining work |
| --- | --- | --- | --- |
| Q01 | Is the saved budget hard? | Baseline. It protects against silent overspend. Ask for an exception if the user gave no different limit. | Test ₹650 against ₹500. Declining must leave the order unplaced. |
| Q02 | Can a request override it? | Baseline. An explicit revised cap applies to this task. The saved default is unchanged. | ₹800 for this dinner must not become tomorrow’s budget. |
| Q03 | Which charges count? | Baseline. Include the entire payable amount. ₹0 extra fees is provisional for v1. | Compare preview and order totals. Include a fee-crossing test if pricing changes. |
| Q04 | Travel model? | Provisional. See section 6 and the reproducible casebook. | Validate same location, rounding and just-over-deadline cases. |
| Q05 | Where is the user? | Address coordinates for normal checkout. Synthetic city centre only for city-only evaluation. | Use manual entry with a labelled pin or numeric fallback as in UX. Ask when the destination is unknown. |
| Q06 | Multiple restaurants? | Baseline. One restaurant simplifies accurate total, ETA and cancellation. | Keep the old cart if switching is declined or fails. |
| Q07 | Unknown allergens? | Baseline. Treat absent safety data as unknown. An explicit empty list means no listed allergen. | Test malformed metadata and unsupported allergy terms. No cross-contact assurances. |
| Q08 | Jain and eggetarian? | Baseline. See SAFE-01. Restrictions combine by intersection. | Separate test profiles are needed because no official case uses eggetarian. |
| Q09 | Cancellation window? | Baseline. Permit PLACED or ACCEPTED only. The brief supplies no cutoff. | Race cancellation against PREPARING. Explain final status without promising refunds. |
| Q10 | Confirmation lifetime? | Provisional five minutes, server time. Expiry at or after the deadline requires re-preview. | Check one instant before expiry, at expiry and after expiry with a fake clock. |
| Q11 | Edit tools? | Phase 8 proposal. Extend add_to_cart with an edit union. See [contracts §3](CONTRACTS.md). | Keep the simple ADD input compatible. Demonstrate atomic swap without a temporary invalid cart. |
| Q12 | External consent? | Phase 8 proposes [client attestation and Genie questions](CONTRACTS.md). Bearer authenticates a user and a preview ID identifies an offer. Neither records independent evidence of the user's words. | Verify the chosen attestation boundary. Test an actual remote client. |
| Q13 | Preference changes mid-turn? | Baseline. Profile changes require explicit user action. Revalidate pending items, invalidate consent and explain conflicts. | Prevent a stale tab or memory suggestion from restoring exclusions the wrong way. |
| Q14 | High-value orders? | Required additional question above ₹2,000. Baseline separates the normal yes from the extra yes. | Reject attempts to reuse one confirmation for both steps. See [stage-bound challenges and retries](CONTRACTS.md). |
| Q15 | Empty result set? | Baseline. Describe the actual blocker and seek permission for the smallest possible change. | Never substitute on the basis of price similarity alone. See cases 5, 6, 15 and 29. |
| Q16 | Multi-item prep? | Provisional maximum item preparation plus one trip. Source lacks queue and capacity data. | Compare mixed prep times and large quantities. Disclose that bulk ETA is approximate. |
| Q17 | Hours and time zones? | False is_open always blocks. Simulation flag controls v1. | Decide schedule enforcement before enabling a live clock. Cover 18:00–02:00 crossing midnight in India. |
| Q18 | Evaluation route exposure? | Required unauthenticated token creation for grading. Issue only fresh isolated users with no elevated privileges. | Design input limits, abuse controls, expiry and cleanup without requiring an extra secret or breaking repeat runs. |

## 9. Conversation and checkout policy

Use these rules to build deterministic tests even if final wording varies. Every example is illustrative. None is a transcript of an implemented agent.

1. Resolve identity and location. Preserve the current task separately from persistent preferences. Treat an allergy disclosed in chat as an additional exclusion for the active task. Do not claim direct MCP can infer restrictions the caller never transmitted. The proposed [Task and CONSTRAINTS edit](CONTRACTS.md) convey those restrictions.
2. Apply diet and allergen exclusions, city and availability, then all explicit price and delivery limits. Respect mandatory cuisine and taste requirements as well. Rank remaining options by user preferences. A high rating never compensates for a failed rule.
3. When a missing fact materially changes the action, ask one focused question. Otherwise search or edit using the current context. “Second one” refers to the last presented list and its stable IDs. If that list has changed, clarify.
4. When nothing fits, distinguish an absent item from a known conflict, an unavailable service and a failed lookup. Say “I couldn't check availability” for a timeout. Say “I couldn't find paneer biryani in Pune. Would you like another vegetarian meal for ten?” for case 5. For case 6 never assume the user meant Dosa Junction 7.
5. Show quantities, substitutions, totals and time before committing. A normal yes must follow the latest displayed preview. A yes to a substitution or budget exception is not an order approval. A response such as “yes, but remove the fries” is an edit. Any consequential edit invalidates approval.
6. For a high-value example, preview ₹2,114, receive the first yes, then ask “The total is ₹2,114, above ₹2,000. Do you want to place this order?” A no stops placement. A second explicit yes may proceed only if all server checks still pass. A timeout after submission means status unknown until reconciled.
7. Report an order only after a confirmed server result. Show order ID and status, then track the same order. On cancellation show the actual resulting state. After reconnection refresh canonical state before resuming the conversation.

### Expected behaviour beyond the minimum

| ID | Feature | Demonstration and failure case |
| --- | --- | --- |
| UX-01 | Streaming and trace | Stream safe progress such as “Checking 3 menus”. Show actual tool name, status and concise result. Never invent a count. If a call fails, leave the previous cart intact and expose retry where safe. |
| UX-02 | Live cart | Desktop side panel and accessible mobile cart show server-confirmed line IDs, quantities, totals and changes. A pending indicator cannot imply success. Ensure keyboard focus reaches confirm, edit and cancel. |
| MEM-01 | Preference memory | Offer a previous order only to the same user. Check the current menu and restrictions first. With no history, do not claim a favourite. Profile changes outrank historical selections. |
| LIVE-01 | Pushed tracking | Show each transition once. On disconnect recover current status and avoid out-of-order events. Stop after cancellation or delivery. A second user receives no events. |
| BONUS-01 | Hinglish | “Bhai kuch spicy veg mangwa de, 300 ke andar, aur peanuts nahi hone chahiye.” Preserve the amount and exclusions. Run the same confirmation and safety checks as English. |
| BONUS-02 | Contextual recommendations | Use local time for breakfast or dinner suggestions. Only reference weather if real data is available. Missing weather must not block ordering. |
| BONUS-03 | Voice | Capture speech and speak a response. Display the interpreted quantity and amount, clarify uncertain recognition and never purchase on noisy input. Provide text fallback. |
| BONUS-04 | Group orders | If selected, guests contribute through a scoped shared link. Only the host checks out. Handle concurrent edits, per-person restrictions, revocation and expired links. An edit after preview invalidates host approval. Revisit ownership before building. |

## 10. Evidence required before claiming completion

Use [the verification matrix](VERIFICATION.md) for scenario IDs, [the delivery plan](DELIVERY.md) for sequencing and [the proposed stack](STACK.md) for technology trade-offs. The engineering track includes repeatable setup, type and schema checking, privacy, tests, deployment, architecture and walkthrough evidence. PREFREEZE specifies the model target and numerical performance budgets. Actual charges, measured performance and score remain unknown.
