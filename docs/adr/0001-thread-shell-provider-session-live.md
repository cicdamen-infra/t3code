# Thread shells say whether the provider session is live

## Context

The running sessions view lists threads whose provider session is still attached between turns, so idle runtimes can be found and stopped. Clients only hold thread shells for every thread; provider sessions live in thread detail, which carries the full history and is too heavy to load for every listed thread.

## Decision

`OrchestrationV2ThreadShell` carries an optional `providerSessionLive`: whether the thread's latest provider session for its current provider instance is neither `stopped` nor `error`. Both shell builders in `ProjectionStore.ts` derive it from the same session `lastError` already comes from (`threadShellFromProjection` in memory, the `provider_session_status` column in the SQL snapshot), and servers send it only when true, so threads without a live session cost no bytes on the wire.

Every thread event already re-reads that thread's shell for the shell stream, so session attach, update and detach events push the change without new plumbing.

## Consequences

- This is a change to upstream-owned code: the shell contract, its wire policy and `ProjectionStore.ts`. On upstream syncs, conflicts there are expected; keep the field next to `lastError` in each place.
- Older servers omit the field, so their idle sessions don't appear in the view; clients read it as false.
- If upstream adds its own session liveness to the shell, switch the view to it and drop this field.
