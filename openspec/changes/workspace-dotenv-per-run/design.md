# Design: workspace-dotenv-per-run

## Context

`loadDotEnv(dir)` in `src/api.ts` already implements the right loader:
first existing file wins between `<dir>/.env` and `./.env`, simple
`KEY=value` parsing with optional quotes/export. It is used only by
`runTaskEntry` (CLI/library path). The executor path in
`src/executor.ts` calls `runTask` directly and passes no `env`, so
command steps inherit the service process environment wholesale.

The orchestrator already supports per-run env: `RunOptions.env` flows
into `runArgv` for tester/command steps and the `on_failure` hook,
merged as `{ ...process.env, ...env }` — file wins over real env,
opposite of the baseline spec.

## Decisions

### Reuse the loader, pass env per run
`execute()` calls `loadDotEnv(req.workspaceDir)` and passes the result
as the run's `env`. No `process.env` mutation anywhere: each run's
commands spawn with their own merged environment object, so parallel
runs for different workspaces are isolated by construction and nothing
needs restoring afterwards. This satisfies the baseline scenario
"two projects keep separate env values" for command steps.

### Real environment wins per-key
Flip the merge in `runArgv` to `{ ...env, ...process.env }`: an
explicitly exported variable in the service/CLI process always beats
the file. Values only in the file still apply. This matches the
baseline wording and the principle that operators can override repo
defaults from the shell.

### Command steps only, by design
Agent sessions run in-process (Pi) and read `process.env` at call
time; per-run mutation there would race between parallel workers.
That is acceptable because model credentials with Pi embedded live in
the Pi auth store / service process environment — the workspace
`.env` was never the model-credential channel in this architecture
(unlike agentic's custom-endpoint gateway). Documented in README so
nobody expects repo `.env` to carry provider keys.

## Risks

- The cwd fallback (`./.env`) in a long-lived service means the
  directory `serve` was launched from acts as a shared default for
  workspaces without their own `.env`. Retained for parity with the
  CLI loader; workspace file always takes precedence when present.
- `.env` parsing stays intentionally simple (no interpolation, no
  multiline): sufficient for the flat KEY=value files repos carry.
