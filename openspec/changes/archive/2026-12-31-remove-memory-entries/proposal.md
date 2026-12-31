# Proposal: remove-memory-entries

## Why

The project-memory *entries* subsystem (a `memory` table with
list/delete endpoints on HTTP, CLI and MCP, plus a dashboard card)
has no writer: the agent `remember` tool that was supposed to
populate it was never implemented in this codebase (and the
requirement was pruned in `spec-prune`). The table can only be
written by direct store access, so in practice it is always empty
and every surface around it is dead code. The memory mechanism
that actually works — the bounded digest of recent runs per
workspace, injected into planner/coder prompts — is a separate
system and is unaffected.

## What Changes

- Remove the `memory` table and its store methods (`addMemory`,
  `listMemory`, `deleteMemory`, `clearMemory`) from `RunStore`.
  Existing databases keep the now-unused table on disk; nothing
  reads it afterwards.
- Remove the HTTP endpoints `GET/DELETE /projects/{id}/memory[/{entry_id}]`.
- Remove the CLI `memory` command and MCP tools
  `memory_list` / `memory_delete`.
- Remove the Memory card from the dashboard project view.
- Remove the corresponding spec requirements:
  `service-api` "Project memory endpoints",
  `control-mcp-server` "Inspect project memory over MCP" and
  "Delete memory entries over MCP", `task-interface`
  "CLI memory management".

## Capabilities

### Modified Capabilities
- `service-api`, `control-mcp-server`, `task-interface`: memory-entry surfaces removed

## Impact

- Code: `src/store.ts`, `src/service.ts`, `src/cli.ts`,
  `src/mcp-server.ts`, `src/ui/app.js`; tests updated
  (`tests/service.test.ts` memory test becomes a 404 assertion).
- No migration: old DB files keep an orphaned `memory` table that
  nothing touches. The `run-memory` capability (submit-time digest
  from past runs) is untouched.
- Out of scope: implementing a `remember` tool (rejected: no
  current use; can return as its own change if ever needed).
