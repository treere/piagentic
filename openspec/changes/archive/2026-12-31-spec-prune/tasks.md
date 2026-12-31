# Tasks: spec-prune

## 1. Delta specs
- [x] REMOVED requirements for everything unimplemented: custom-endpoint ladder/modes, fallback model, remember tool, exact-value redaction, atomic patches, OS lock, aggregate history reads, verification invalidation, Logfire tracing, hard per-call limits, history trimming, event tail cap, daily budget, budget/recall events, MCP resources + submit overrides, CLI approve, gate_if, unknown-agent validation, early-stop identical failures, budget announcement, queue-duration requirement
- [x] MODIFIED (trimmed to implemented subset): agent declaration/validation/read-grant, native read tools, cancellation scope, coder write tools, token budget timing, pipeline_name, named-pipeline discovery, current_step payload, queue endpoint + busy-409 semantics, when grammar, run-queue submit semantics, MCP launch flags
- [x] `auto_merge_below` split out as its own ADDED requirement

## 2. Apply + cleanup
- [x] `openspec validate spec-prune --strict` passes
- [x] Archive the change (syncs deltas into baseline specs); delete the emptied `emacs-integration` and `eval-smoke-suite` spec directories if the sync leaves them behind
- [x] `openspec validate --all --strict` passes (capability count drops by 2)

## 3. Verification
- [x] `npm test` still green (docs-only change; guards against accidental code edits)
- [x] Commit + push
