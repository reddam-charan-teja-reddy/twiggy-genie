# ADR 001 · Proposed initial stack

**Status — Proposed at Phase 4.** No binding user selection, credentials, deployment or successful compatibility experiment is recorded. See [technology comparison](../STACK.md) for alternatives and exit checks.

## Context

Three deliverables share per-user ordering rules. Grading runs direct authenticated MCP tasks. A web-only implementation would leave safety gaps. The catalogue is small enough for structured search. The most consequential failures involve stale state, cross-user data, unconfirmed checkout and inaccurate reporting.

## Proposal

Use a TypeScript workspace with React and Vite, Express, official MCP TypeScript SDK, a bounded AI SDK loop over HTTP MCP, PostgreSQL and an application-owned simulator. Use SSE for one-way order updates. Trial Supabase for managed storage and login, Gemini for model tool calling and a persistent Node web service for deployment. Keep those providers replaceable.

## Consequences

Shared schemas reduce drift but need runtime validation and real-client checks. Keeping operations in one initial service reduces deployment overhead but couples restart behaviour. Persist approval and order state. SQL gives explicit concurrency control but requires migrations and transaction tests. A managed identity provider does not solve the public evaluation route or independent proof of user consent. Those remain design work.

## Acceptance and reversal

Record an explicit review outcome separately from technical validation. Before treating the stack as verified, link real-client, database race, identity, model and deployed streaming evidence. If a candidate fails, evaluate its replacement under the same workload and publish a superseding decision with reasons. Do not silently change choices or retroactively mark a proposal as approved.
