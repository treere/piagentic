# Proposal: spec-prune

## Why

The baseline specs were copied wholesale from the Python predecessor
and never pruned. An audit against the implementation found roughly
twenty requirements that are not implemented (custom-endpoint
degradation ladder, Emacs client, Logfire tracing, daily token
budget, MCP resources, `remember` tool, fallback models, `gate_if`,
live eval suite, ...) or only partially hold (full `when` grammar,
"submits always queue", OS workspace lock, hard per-call limits) —
while deliberate deviations (native coder edits, Pi compaction,
busy-409) are documented elsewhere. Specs that over-promise are
worse than no specs: they mislead every future change.

## What Changes

- **Remove** every requirement that is not implemented and not
  wanted: the custom-endpoint ladder and related modes, Emacs
  integration (whole capability), eval-smoke suite (whole
  capability), Logfire tracing, hard per-call usage limits, history
  trimming, per-run event tail cap, OS file lock, exact-value secret
  redaction registry, atomic patches, aggregate-only history reads,
  verification invalidation, identical-failure early stop,
  `budget_warning` announcement, daily token budget, budget-event
  and memory-recall visibility, MCP read resources and MCP
  submit kind/pipeline overrides, CLI approve command,
  `gate_if`, unknown-agent load validation, fallback model,
  per-agent native-tools mode, queue-wait-excluded durations.
- **Trim** partially true requirements to the implemented subset:
  `when` grammar (equality/ordering + `&&`), busy-409 submit
  semantics, role-based read tools, between-step token budget,
  cancellation at step boundaries, coder write tools default-on,
  pipeline-name resolution without slug validation, named-pipeline
  discovery paths, `current_step` without start timestamp.
- No code changes: this change only makes the specs honest.
  Deliberate deviations already documented in archived changes
  (no heuristic fallback, native edits, Pi-native compaction) are
  unaffected.

## Capabilities

### Modified Capabilities
- `agent-config`, `agent-native-tools`, `budget-and-stall-guards`,
  `control-mcp-server`, `operational-hardening`, `pipeline-config`,
  `run-observability`, `run-queue`, `service-api`,
  `task-classification`, `task-interface` (requirements removed/trimmed)
- `emacs-integration`, `eval-smoke-suite` (capabilities removed entirely)

## Impact

- Docs only: `openspec/specs/` shrinks to implemented behavior.
- Out of scope: implementing any removed item; changing runtime
  behavior; touching archived change history.
