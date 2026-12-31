# Tasks: workspace-dotenv-per-run

## 1. Executor path
- [x] `src/executor.ts`: in `execute()`, load `loadDotEnv(req.workspaceDir)` and pass it as the run's `env` to `runTask` (same loader/precedence as the CLI path)

## 2. Precedence fix
- [x] `src/orchestrator.ts`: `runArgv` merges `{ ...env, ...process.env }` so the real environment wins per-key over file values

## 3. Tests
- [x] Executor: a tester command step that requires a variable only present in the workspace `.env` passes via the service/executor path (previously failed)
- [x] Precedence: a variable set in both the real env and the workspace `.env` resolves to the real-env value in command steps
- [x] Isolation: two sequential executor runs for workspaces whose `.env` files define the same key differently each observe their own value; `process.env` unchanged afterwards
- [x] Loader unit: workspace `.env` wins over cwd `.env`; cwd file used only when the workspace has none

## 4. Docs + spec
- [x] README: workspace `.env` semantics (per-run, command steps, real env wins, model credentials are Pi-owned)
- [x] Delta spec (this change): project-config MODIFIED for per-run `.env` on the service path
- [x] `openspec validate --strict` passes; full suite + typecheck green
