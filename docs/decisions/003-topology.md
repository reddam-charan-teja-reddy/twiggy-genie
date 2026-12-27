# ADR 003 · Shared commerce services and a remote MCP boundary

**Phase 5 design choice, revisable.** See [the HLD](../../ARCHITECTURE.md) and [stack proposal](../STACK.md). No runtime has been provisioned.

## Context and decision

The grader calls MCP directly. Genie must exercise the same public tool contract and the commerce backend must remain independently testable. Deploy the web, commerce, MCP and simulator modules together initially with PostgreSQL outside the process. MCP and commerce HTTP call shared use cases. The Genie backend uses an authenticated HTTP MCP client, never the commerce use cases directly. Live status delivery is an owner-scoped read path over committed history.

## Alternatives

Separate deployables give stronger runtime isolation but increase network failure and credential propagation work. An in-process shortcut from Genie to domain services would leave the tested MCP path different from the product path. An MCP adapter calling an internal commerce HTTP endpoint adds another hop within the proposed single service. In-process shared commands retain one policy boundary with fewer retries.

## Risks and review conditions

The process shares failure and resource limits. A request that blocks while consuming the only slot needed for a nested MCP request can stall the service. Use asynchronous operations, release database resources before outbound calls, bound concurrency and test saturation. Persist simulator and confirmation state across restarts. Split the web agent or worker if measured contention, hosting limits, privacy or deployment independence requires it. Retain compatibility by running identical external and Genie checkout tests before rollout.
