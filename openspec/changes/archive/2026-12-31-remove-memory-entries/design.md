# Design: remove-memory-entries

## Context

Two different things share the word "memory" in this codebase:
(1) the submit-time digest built from recent terminal runs
(`memoryDigest` in `store.ts`), injected into planner/coder
prompts — fully implemented and tested; (2) a structured
per-workspace entries table exposed over HTTP/CLI/MCP/UI —
readable and deletable but never written by any production code
path (the `remember` agent tool that would populate it was
pruned from the specs as unimplemented in `spec-prune`).

## Decisions

### Delete the entries subsystem entirely
Remove table, store methods, endpoints, CLI command, MCP tools
and UI card in one change. Partial removal (e.g. keeping the
table for hypothetical future writers) preserves the confusing
part: surfaces that always show empty. If a future need for
agent-written memory appears, it should arrive as its own
designed change (writer tool + scoping + injection semantics),
not grow back from an empty shell.

### No DB migration
Existing `.piagentic.db` files keep the orphaned `memory` table;
nothing reads or writes it after this change, and new databases
simply never create it. Avoiding a migration keeps the change
trivially reversible in code.

### Digest memory is the surviving concept
`run-memory` spec requirements (bounded digest, injection points,
immutability during a run) stay exactly as they are — they never
depended on the entries table.

## Risks

- External clients calling the removed endpoints/tools get
  404/unknown-tool errors instead of empty lists. Acceptable:
  the surfaces returned empty in every real deployment.
