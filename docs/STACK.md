# Phase 4 · Technology comparison and recommendation

**Recommended design baseline, pending review and compatibility checks.** The original alternatives below are superseded for release planning by [the ₹4,000 release candidate](PREFREEZE.md). No application packages were installed or services provisioned. The later credential metadata check failed. Live compatibility remains unverified. [ADR 001](decisions/001-stack.md) captures its status.

## Sequence and decision status

The [HLD](../ARCHITECTURE.md) uses this proposal as a working baseline. Resolve design choices before the Phase 11 freeze. Run test-only compatibility checks in the post-freeze test harness before product development as specified by [EXECUTION.md](EXECUTION.md). If a choice fails, publish a revised baseline and update its tests first. Deployment trials needing the actual product remain release checks.

## Decision criteria

Prioritise the public evaluator contract, correctness under concurrent checkout, shared tool behaviour, time to first working path, streaming usability, operational cost and reproducibility. Compare complexity against 120 restaurants and 3,000 dishes. Larger hypothetical scale alone does not justify extra services. A single language can reduce duplicated contracts but cannot replace validation at external boundaries.

## Recommended combination

| Concern | Proposed default | Why and how to verify |
| --- | --- | --- |
| Workspace | TypeScript strict mode, Node.js 26.15.1 LTS candidate, npm workspaces, one lockfile | Shared request types and one runtime for UI, server, tools and evals. Verify clean install and production build on Windows and target Linux. Python 3.12 remains only an offline audit dependency. |
| Web | React with Vite, accessible HTML, CSS variables and a small component layer | Chat, options and side cart are interactive. Serve static build and API from one origin initially. Check focus order, screen-reader announcements, narrow-screen checkout and reconnect. |
| Server | Express with TypeScript, schema validation via Zod | Keep public /mcp and /api/eval/token at the root. Route adapters call one commerce domain. Ensure middleware preserves MCP headers, streaming, errors and body handling. Validate input and output against real clients. |
| MCP | Official TypeScript SDK on server, HTTP client for Genie, Inspector for independent acceptance | Use Streamable HTTP. Verify discovery of all eight tools, authenticated calls, output schemas and error handling in both clients. Do not build a custom wire protocol. |
| Persistence | Managed PostgreSQL, candidate Supabase. SQL migrations, node-postgres driver and parameterised queries | Foreign keys and transactions suit carts, approvals and order snapshots. Verify constraints and rollback using real Postgres. Bind a transaction to one connection. Competing previews for one cart must not commit twice. |
| Sign-in | Supabase Auth candidate for normal web signup and login. Separate short-lived application bearer for evaluator identities | Map both paths to one internal owner and identical policy. Keep provider and app credentials distinct. Test stale, wrong-audience and cross-user requests. Never grant evaluator admin or general token-minting rights. |
| Agent | AI SDK with a bounded application-controlled loop and remote MCP client | Model proposes actions. Application tracks outstanding question, preview and allowed action. Use real tool outputs, stop for user input and account for usage. Confirm the adapter forwards per-user auth, error details and structured results. |
| Model | First trial a tool-capable Gemini model via the Google provider. The [release candidate](PREFREEZE.md) selects gemini-3.1-flash-lite pending quota verification. | Validate the pinned candidate during CHAT for proposal accuracy, Hinglish, refusals, latency and measured cost. No claim of eligibility for a free tier. |
| Realtime | Stream the chat reply over HTTP and use SSE for pushed status. Durable order state in Postgres | Orders update in one direction. Browser reconnects fetch current state. Do not put bearer credentials in URLs. Test disconnects, stale tabs, buffering and duplicate events. |
| Simulator | Initially one scheduled polling loop reading due transitions from Postgres | Persist due time and expected prior status. Reconcile overdue work after restart. Protect transitions against multiple workers. Split to a separate worker only when runtime or load requires it. |
| Testing | Vitest, HTTP integration tests, real Postgres, official MCP client and Inspector, Playwright, TypeScript eval runner | Keep fast deterministic checks separate from live model runs. Exercise actual HTTP transport, auth and database for integration. Browser tests verify the same cart seen by MCP. |
| Operations | GitHub Actions, structured redacted logs, request IDs, health checks, container-capable Node host such as Render | Verify public TLS, port binding, long responses, cold start, shutdown and migrations. Hosting choice is contingent on uptime, budget and region. |

## Alternatives considered

| Decision | Alternatives under the same workload | Trade-off and reversal trigger |
| --- | --- | --- |
| React + Vite | Next.js or separate frontend and backend hosts | Next offers server-rendered routes and integrated server functions. The core is signed-in chat with an existing HTTP server. Prefer fewer hosting boundaries initially. Reconsider if public discovery pages or a required deployment target need SSR. |
| Express | NestJS or FastAPI | Nest gives strong module conventions with more framework structure. FastAPI gives Python typing and a convenient Python AI ecosystem but adds a second runtime for this UI. Prefer Express while scope stays compact. Revisit if SDK integration or existing team expertise favours another. |
| Postgres | MongoDB or in-process SQLite | Documents fit snapshots. Orders also require ownership joins, uniqueness and transactional reconciliation. SQLite could simplify a local prototype but would reduce parity with the managed target. Prefer one Postgres engine locally and remotely. |
| SQL driver | Prisma or Drizzle | Generated types improve routine queries. Explicit SQL makes conditional updates and lock order visible. Budget for mapping and migration tests. Reconsider a typed query layer if mapping defects dominate. |
| Supabase | Neon plus separate identity provider, or self-hosted database and auth | Bundling reduces setup and separates account credentials from domain operations. Separate providers improve portability but add configuration. Revisit on region, pooling, identity integration, spend or availability constraints. |
| AI SDK loop | LangGraph, OpenAI Agents SDK or provider-native tool calling | Graph workflows help complex branching. A provider-native client reduces adapters but couples tool handling. Start with explicit states and one bounded loop. Change if transport errors lose information or recovery logic becomes hard to test. |
| Model provider | Compare available Gemini, Groq-hosted and OpenRouter-routed tool-capable models | Service name is not a model ID. Record actual model, route and settings. Compare identical inputs and retries. Eliminate options with unresolved safety or tool-schema failures before comparing cost. |
| SSE | WebSocket or periodic client polling | WebSocket suits bidirectional collaboration but adds session management. Polling is acceptable for fallback refresh only, not proof of pushed tracking. Revisit for group editing. |
| Hosting | Render-style persistent service versus serverless routes or separate containers | A persistent process simplifies streaming and due-work recovery. A serverless target may require external scheduling and transport tests. Separate services add identity propagation and monitoring. Change if a measured limit warrants it. |
| Retrieval | SQL filters and deterministic ranking versus embeddings or a vector store | Hard constraints are structured. Search may need synonyms and spelling tolerance. Measure missed valid matches before adding retrieval. Always revalidate candidate IDs against current commerce data. |
| Shared state | Postgres first versus Redis, queues or a separate workflow engine | Avoid extra operational dependencies for the initial workload. Introduce only after measuring job backlog, fan-out or contention. Never make volatile memory the sole source of a valid approval. |

## Validation by stage

Freeze candidate pins before writing tests. Before `GREADY` use test-only doubles, SDK schema checks, shared contract/critical safety tests (`TCONTRACT`, `TSAFETY`), and independent negative controls. Write workstream tests (`TDB`–`TOBS`) before each lane's code, and prepare live drivers without requiring a working product for `GREADY`. Execute identity and initial transport at `READ`, checkout races at `BUY`, recovery at `TRACK`, model and Genie adapter checks at `CHAT`, and deployment checks at `RELEASE`. A real dependency failure reopens the affected baseline.

1. **Transport spike.** Pin a compatible SDK and protocol version after checking release notes. Test initialize, discover and call using Inspector and Genie's adapter, first locally then through the target proxy. Use two concurrent identities. Verify auth on each request, origin handling, version negotiation, errors, cancellation and streaming. Test prohibited origin and a legitimate non-browser client. Inspect the public paths exactly as the evaluator will.
2. **Storage spike.** Use two database connections and a barrier to race two place attempts against one cart. Verify exactly one order, stable confirmation consumption and no partial rows after an injected failure. Run through the selected pool mode. Test a worker restart and a cancellation race.
3. **Identity spike.** Verify normal login and fresh eval tokens reach the same ownership checks. Never forward a third-party access token to an unintended audience. Test profile isolation, logout, token expiry, no admin credentials in browser bundles and no bearer in traces.
4. **Model trial.** Use fresh sessions with cases 1, 3, 4, 5, 6, 11, a contextual edit, actual injected descriptions, a high-value sequence and a Hinglish request. Keep model-visible inputs identical across candidates. Run repeat trials within budget. Record valid arguments, constraints, approvals, success, time, calls and cost. Do not call a model selected based on advertised features alone.
5. **Hosting trial.** From outside the host verify the token route, authenticated /mcp, streamed first chunk before completion, SSE reconnect, simulator progress when no browser is open and recovery after restart. Record actual plan, region, timeouts and cost. If the host sleeps, validate recovery and choose another plan if grader availability suffers.
6. **Reproducibility.** Record candidate runtime and dependency pins at freeze. Verify or revise them through these checks. Record exact versions, schema revision, commands, provider terms applicable to the chosen model and measured results. Require the same seed and test behaviour in CI. An unavailable provider remains an explicit blocker for live evidence.

## Costs and implementation boundaries

The [candidate plan](PREFREEZE.md) supersedes the earlier free-only constraint. The total cap is ₹4,000 including judging. Estimate monthly fixed hosting and database spend separately from per-run inference, optional speech, weather and observability. Compute projected run spend from measured mean cost per case × cases × repeat count plus retests. Keep paid calls off unless explicitly enabled within the recorded allocation. Record the source and date for every price. A new chat must not invent a zero-cost plan, model version, API key, endpoint or latency.

Keep the three required components logically distinct. A proposed first deployment serves static UI, agent endpoints, commerce routes and MCP under one origin, with remote HTTP even for Genie tool calls. Shared domain logic may serve commerce and MCP adapters in-process. The Phase 5 design selects shared application services in process for MCP and commerce HTTP adapters. Neither option permits Genie to bypass MCP. Persist user and checkout state outside the model and process. No deployment topology has been approved.

## Primary references consulted

- [Official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [AI SDK MCP tools](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools) for the proposed server and client integration. Recheck compatibility when pinning.
- [Versioned MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) for Streamable HTTP and origin handling. This reference does not select the final protocol revision.
- [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html) for concurrency design and [Supabase Auth](https://supabase.com/docs/guides/auth) for account sign-in options.
- [AI SDK Google provider](https://ai-sdk.dev/providers/ai-sdk-providers/google) and [Render web services](https://render.com/docs/web-services) for candidate integrations. Documentation is not evidence of an actual deployment or successful evaluation.
