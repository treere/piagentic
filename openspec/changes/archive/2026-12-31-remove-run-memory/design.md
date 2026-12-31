# Design: remove-run-memory

## Context

`memoryDigest(store, workspace)` reads the last 5 terminal runs
from the run store and renders date/outcome/task/error lines,
capped at 2000 chars. The executor (service path) and
`runTaskEntry` (CLI/library path, when a store is configured)
inject it into the planner prompt and the coder brief. It is
never persisted on the run record and has no event or UI surface
(the visibility requirement was pruned in `spec-prune`).

## Decisions

### Delete, don't enrich
Enriching the digest (plan summaries, review verdicts, changed
files) plus visibility would be a bigger, speculative feature;
the current thin version's value is marginal (error strings are
often cryptic, and the two store files — service DB vs CLI
`.piagentic_runs/runs.db` — make the effective memory depend on
how piagentic was invoked). With no concrete pull from real
usage, deletion beats investment.

### Pure per-run inputs
After removal, prompts are determined by task + workspace +
pipeline config (+ optional human feedback / gate answers).
Within-run adaptation is preserved through attempt records,
last-failure lines, review verdicts in the coder brief, the
shared context pack and per-agent session continuity.

## Risks

- A repeated submission of a previously failed task loses the
  "this already failed with error X" hint. Within-run retries
  (the common loop) are unaffected.
