# Tasks: remove-memory-entries

## 1. Store
- [x] `src/store.ts`: drop the `memory` table DDL, `MemoryEntry` interface and `addMemory`/`listMemory`/`deleteMemory`/`clearMemory` methods (digest code untouched)

## 2. Surfaces
- [x] `src/service.ts`: remove `GET/DELETE /projects/{id}/memory[/{entry_id}]` routes (simplify the project route regex)
- [x] `src/cli.ts`: remove the `memory` command and its help line
- [x] `src/mcp-server.ts`: remove `memory_list` and `memory_delete` tools
- [x] `src/ui/app.js`: remove the Memory card, `loadMemory()` and its call from the project view

## 3. Tests + specs
- [x] `tests/service.test.ts`: replace the memory-endpoints test with an assertion that the routes are gone (404)
- [x] Delta specs (this change): REMOVED Project memory endpoints / Inspect+Delete memory over MCP / CLI memory management
- [x] `openspec validate remove-memory-entries --strict`, archive, `openspec validate --all --strict`

## 4. Verification
- [x] `npm run typecheck` clean; `npm test` green; `npm run build` ok
- [x] Commit + push
