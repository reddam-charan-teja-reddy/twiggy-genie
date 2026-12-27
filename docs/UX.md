# Phase 10 · Genie interface and interaction design

**Proposal for freeze review.** The UI is designed here, not built. [Product requirements](PRD.md) define the outcomes, [wire contracts](CONTRACTS.md) define visible fields and [agent rules](AGENT.md) determine when the interface must wait. Use this document to write browser tests after freeze. All copy and amounts below are illustrative.

## 1. Surfaces and layout

The primary task is a single conversation with a visible, editable order. Keep the active destination and profile one action away. Show “Simulated delivery” in checkout and tracking. Avoid stock photos that imply an exact dish or portion. Use a warm ivory canvas, dark ink text, deep teal primary controls and an amber warning surface. Pair diet and status colours with text. Use a readable system sans serif, a 16 px body baseline, 1.5 line height and tabular amounts. Confirm contrast under real themes before release.

| Surface | Desktop at 1,024 CSS px and above | Narrow screens and zoom |
| --- | --- | --- |
| App shell | Centred content up to 1,280 px. Top bar with Genie, city, address selector, tracking and profile. Chat and a 344 px cart separated by 24 px. | Single column. Compact city, profile and labelled cart count. No horizontal scrolling at 320 px. Wrap long names. |
| Chat | Transcript with sender labels, compact activity rows and inline structured options. Pin composer within the chat area. | One card per row. Preserve draft as keyboard opens. Keep newest output reachable without forcing scroll while reading earlier messages. |
| Cart | Persistent panel with lines, totals, ETA and Review order. | Sticky cart summary above composer opens a full-height dialog. Close returns to the invoking control. Never duplicate enabled approval actions between dialog and transcript. |
| Approval | One active inline quote. Cart remains editable. Previous quotes show inactive labels. | Review opens a single full-screen dialog with the same quote and step. Preserve edits on dismiss. Dismiss is not approval or cancellation. |
| Tracking | Owned order summary and progress timeline. | Compact current status with expandable history when available. Show latest confirmed state even while reconnecting. |

Signup and login use the configured account provider. After session exchange, an incomplete profile opens setup. Collect city, diet, listed allergies, default budget and destination. Offer a manual address plus coordinate selection with a labelled pin or numeric fallback. Never fabricate a residential address. Require coordinates for ETA and checkout. Explain that allergy information reflects menu labels and cannot verify kitchen cross-contact. Show current city and restrictions before first search. A profile conflict refreshes authoritative data and marks the cart for review.

## 2. Discovery and cart

| State | Information and control | Outcome |
| --- | --- | --- |
| Empty chat | “What would you like to eat?” plus editable examples for budget, time and diet | Examples populate a draft. Only Send submits it. |
| Streaming | Show actual tool name, plain-language action, pending/success/error and expandable safe summary | Do not expose raw payloads. Stop interrupts generation, never implies a committed order was cancelled. |
| Options | Restaurant and dish names, variant, price, veg type, Jain flag, listed allergens, spice, ratings and ETA if known | Use stable option ID. Show uncertainty explicitly. Allow a typed selection or button. |
| Ambiguous | One short question, such as “Which item should I make two?” | Answer in the composer. Never present a checkout approval control. |
| No match | Explain the known blocker and nearest eligible alternative if present | Request agreement before relaxing a requirement. Service failure uses different copy. |
| Line edit | Accessible quantity controls, remove, swap and restaurant-switch confirmation | Disable pending mutation, keep old values until success and announce the confirmed change. Show why an unsafe replacement failed. |
| Empty cart | No stale totals or active checkout | Return to chat. CLEAR retains task restrictions. Ending a task requires explicit agreement. |
| Review required | Identify conflicting lines or changed destination | Allow repair or removal. Revalidate before preview. Never silently substitute. |

Persist only the visible safe projection. Keep tool activity summaries separate from natural-language output. Use option IDs and stable line references, not list indices, for click handlers. Do not trust cached totals after re-entry.

## 3. Checkout copy and accessibility

A review must show restaurant, quantities, unit and line prices, fees including zero, final payable total, delivery address, ETA, current restrictions and simulation notice. Make Edit cart and Decline available at every step. Display one active question only.

| Step | Example label at ₹2,114 | What an affirmative action permits |
| --- | --- | --- |
| BUDGET | Allow ₹2,114 for this order | Exceed the saved default once. Explain that further approval is required. |
| NORMAL | Continue to final check for ₹2,114 | Above ₹2,000 request the HIGH challenge. For ordinary totals label the button “Place order for ₹343” using the actual total. |
| HIGH | Confirm and place order for ₹2,114 | Submit the separate high-value decision. No advance on a held key or duplicate tap. |

Render the complete current question and acknowledge its display before enabling approval. On mobile do not acknowledge a hidden dialog. An acknowledgement is a rendering event, never consent. Both text and button answers must carry the displayed question ID. Disable obsolete controls on edits, new questions, expiry or loss of connection. Require a fresh user action after each step. Never autofocus the affirmative control. Use a neutral heading as initial focus, trap focus within a modal and restore it on close. Enter in a focused composer sends the draft, Shift+Enter inserts a line break. Respect text composition. Escape dismisses a dialog without approving anything.

Keep visible focus, logical tab order, labelled controls, 44 px target sizes where practical and text alternatives for icons. Announce completed messages and status changes in a polite live region, not every token. Use assertive announcements only for blocking errors. Support reduced motion and 200% zoom. Check light and dark text contrast, keyboard-only navigation, screen-reader naming and focus recovery in actual browsers.

## 4. Interrupted and terminal states

| Situation | Response | Prohibited behaviour |
| --- | --- | --- |
| Lost cart reply | Refresh via view_cart. Show “Checking your cart…” | Repeating a keyless add |
| Stale quote | Disable it, fetch current cart, offer a new preview | Carrying old consent across a change |
| Challenge lost | Require fresh preview after checking any uncertain placement | Inventing the secret or resubmitting assent |
| Lost placement reply | “Checking whether your order went through.” Restore the attempted preview on the server and reconcile via STATUS. Show Check again after expiry. NOT_PLACED permits fresh review. | Showing a new Place button while outcome is unknown |
| Disconnected status stream | Show last confirmed state and reconnect. Refresh snapshot on gaps | Animating speculative progress |
| Cancellation | Show the specific owned order. Ask if target or intent is unclear. Hide or disable cancel after ACCEPTED. | Promising success before server state arrives |
| Delivered or cancelled | Announce terminal status and stop updates | Reusing the old order as an active cart |
| Session expiry | Reauthenticate, clear private projections and reload owned state | Replaying the previous submission automatically |

Recover the order ID from the current owned conversation or ask the user to supply it. Show a copyable ID on the receipt. Recheck ownership through track_order. Do not assume an order-list route or cross-order memory.

## 5. Required evidence after freeze

Exercise desktop and mobile end to end. Cover the eligible ₹343 checkout, failed allergy mutation, keyboard-only quantity changes, duplicate taps, stale tabs, ordinary versus high-value confirmation, missing submitted question, expired challenge, unknown commit and reconnect. Pair each UI observation with an owned server state check. Test reduced motion, long translations and narrow widths. Use C01–30 and S01–30 from [verification](VERIFICATION.md). Use the v0.1.2 projections. New fields require a contract revision and updated consumer tests.

<a id="surfaces"></a>

### Responsive ordering surfaces

Keep one shared cart and one active approval surface across layouts. Desktop and mobile are alternative presentations of the same revision. Closing a dialog leaves the task intact. Only a confirmed result opens tracking. [Open SVG](svg/surfaces.svg)

<!-- diagram: surfaces | Responsive ordering surfaces | Keep one shared cart and one active approval surface across layouts. -->
```mermaid
flowchart TD
    A[Sign in and complete profile] --> B[Chat and options]
    B --> D[Desktop side cart]
    B --> M[Mobile cart summary]
    M --> S[Cart dialog]
    S --> R[Review current quote]
    D --> R
    R -->|Edit| B
    R -->|Decline| B
    R -->|Bound approval| V{Server result}
    V -->|Next question| R
    V -->|Stale| B
    V -->|Unknown| X[Check STATUS without retry]
    X -->|NOT_PLACED| B
    X -->|Still unknown| H[Block new placement]
    H -->|Recheck after expiry| X
    X -->|PLACED| O[Confirmed order]
    V -->|PLACED| O
    O --> T[Owned status and cancellation]
```

<a id="display"></a>

### Question display and response

Prevent an invisible question or stale tab from approving an order. No challenge secret reaches the browser. If the response is lost, use the recovery flow rather than another affirmative turn. [Open SVG](svg/display.svg)

<!-- diagram: display | Question display and response | Prevent an invisible question or stale tab from approving an order. -->
```mermaid
sequenceDiagram
    actor D as Diner
    participant W as Web client
    participant G as Genie
    participant M as MCP
    G-->>W: Public quote and question ID
    W-->>D: Show complete current step
    W->>G: Display acknowledgement
    G-->>W: Enable current question
    D->>W: Fresh answer
    W->>G: Turn key and displayed question ID
    alt Missing or stale reference
        G-->>W: Disable and refresh
    else Current and explicit
        G->>M: Send one bound decision
        M-->>G: Next step or recorded result
        G-->>W: New question or outcome
    end
```
