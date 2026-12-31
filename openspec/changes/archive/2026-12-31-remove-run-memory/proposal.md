# Proposal: remove-run-memory

## Why

The cross-run memory digest (last 5 terminal runs for a workspace,
injected into planner/coder prompts) is the last hidden-state
coupling between otherwise independent runs: prompts depend on
whatever a store file happened to record before, the service and
CLI paths keep separate stores (hence separate "memories"), and
the digest itself carries only outcome+error lines — too poor to
transfer real knowledge, too invisible to debug (no event, no UI,
not stored on the run record). Within-run learning (attempt
history, coder briefs, context pack, session continuity) is
unaffected and carries the actual retry value.

Removing it makes every run a pure function of (task, workspace,
pipeline): same inputs, same prompts, regardless of history.

## What Changes

- Remove `memoryDigest()` from the store and all plumbing:
  executor and `runTaskEntry` no longer compute or pass a digest;
  `RunOptions.memoryDigest` and `RunTaskOptions.useMemory` go away;
  planner prompt and coder brief lose the
  "Memory from previous runs" section.
- Remove the `run-memory` spec capability entirely (all three
  requirements) and its spec directory.
- No other behavior changes: within-run attempt history, briefs,
  context pack, skills and session continuity stay as they are.

## Capabilities

### Modified Capabilities
- `run-memory` (capability removed)

## Impact

- Code: `src/store.ts`, `src/executor.ts`, `src/api.ts`,
  `src/orchestrator.ts` (small deletions only).
- Out of scope: reintroducing a richer, visible cross-run memory
  (would return as its own designed change if ever needed).
