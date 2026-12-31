# Proposal: workspace-dotenv-per-run

## Why

The workspace `.env` is currently honored only on the synchronous CLI
path (`runTaskEntry` loads `<workspace>/.env`, falling back to `./.env`).
Runs submitted to the service never load it: their command/test steps
inherit the environment of whatever process launched `serve`. So a repo
whose tests or scripts need its own `.env` values works from the CLI
and silently misbehaves (or fails) via the service — exactly the
primary way to drive the factory. There is also a precedence bug on
the CLI path: file values currently override the real process
environment, inverting the documented "real env always wins per-key".

## What Changes

- The executor loads the target workspace's `.env` per run (same
  loader and precedence as the CLI: workspace `.env` first, then cwd
  `.env`) and passes it into the run, so service-submitted runs get
  the same command-step environment as CLI runs.
- Precedence fix: the real process environment wins per-key over file
  values (`{...fileEnv, ...process.env}`), matching the baseline spec.
- Scope stays command steps only (tester argv, command steps,
  `on_failure` hook): the env object travels per-run into `spawn`, so
  concurrent runs for different workspaces never leak values into each
  other and `process.env` is never mutated. Model credentials are
  unaffected — with Pi embedded they come from the Pi auth store /
  service process environment, by design.
- README documents the semantics.

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `project-config`: workspace `.env` applied per run also on the
  service path, with real-env-wins precedence, scoped to command steps.

## Impact

- `src/executor.ts`: load workspace `.env` at execute time, pass as
  run `env`. `src/orchestrator.ts`: flip the merge order in `runArgv`.
  No config schema changes; `.env` values are never persisted (events
  already redact secrets, and env values themselves are not recorded).
- Out of scope: mutating `process.env` per run for agent sessions
  (racy under parallel workers; model auth is Pi-owned); an explicit
  `--env-file` flag (the loader's workspace→cwd chain already covers
  the common cases).
