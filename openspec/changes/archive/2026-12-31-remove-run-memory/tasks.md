# Tasks: remove-run-memory

## 1. Code removal
- [x] `src/store.ts`: delete `memoryDigest()`
- [x] `src/executor.ts`: stop importing/passing the digest
- [x] `src/api.ts`: drop digest computation, `memoryDigest` pass and the `useMemory` option
- [x] `src/orchestrator.ts`: drop `RunOptions.memoryDigest` and its injections in the planner prompt and coder brief

## 2. Spec
- [x] Delta spec (this change): REMOVED all `run-memory` requirements; delete `openspec/specs/run-memory/` on archive
- [x] `openspec validate remove-run-memory --strict`, archive, `openspec validate --all --strict`

## 3. Verification
- [x] `npm run typecheck` clean; `npm test` green; `npm run build` ok
- [x] Commit + push
