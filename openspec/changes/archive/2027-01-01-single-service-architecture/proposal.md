# Proposal: single-service-architecture

## Why

Today piagentic has two independent execution hosts sharing only a
SQLite file: `piagentic serve` (HTTP daemon) and `piagentic mcp` each
construct their own `RunStore` + `Executor` and call `restoreQueue()`.
Run both and you get two schedulers with in-memory queues and gate
registries on one DB — cross-process safety rests only on the workspace
file lock and SQLite WAL. The CLI is a third, inconsistent path: `run`
executes in-process through the synchronous library entry (bypassing the
executor entirely, separate default DB), while `status`/`history`/
`stats`/`export`/`prune` read the DB file directly and only
`submit`/`watch`/`status --server` talk to the daemon.

The target model is Docker's: one daemon owns all state and execution;
every other component is a thin, stateless client. `serve` is the sole
owner of store/executor/queue/gates; HTTP is the canonical API (all
endpoints the MCP tools and CLI verbs need already exist except
statistics and prune); the MCP control server becomes a translation
shim over HTTP; the CLI becomes a client whose `run` attaches to a
daemon run (submit + live events + stdin gate answers), exactly like
`docker run` attaches to a container.

## What Changes

- **Daemon (`serve`)**: sole owner of `RunStore` + `Executor`. Gains
  `GET /stats` (aggregate statistics, previously computed by MCP/CLI
  from the store directly) and `POST /prune` (dry-run count or delete
  old terminal runs). Startup restore (`markInterruptedRunning` +
  `restoreQueue`) happens only here.
- **MCP control server**: stateless shim. Removes its private
  store/executor; each of the 14 tools translates to an HTTP call to
  the daemon (`--server URL`, default `http://127.0.0.1:8765`). The
  stdio entry point and tool names/schemas are unchanged, so existing
  agent configurations keep working; allowed-roots enforcement moves
  entirely to the daemon (the shim's `--db`/`--allowed-root` options
  go away). Unreachable daemon surfaces as a clear tool error.
- **CLI**: pure client for everything run-related. `run` submits to
  the daemon and attaches: live SSE progress on stderr, stdin prompts
  when the daemon reports a run awaiting approval, answers posted back
  via `/answer`; exit code reflects the outcome. `status`, `history`,
  `export`, `stats`, `queue` read from the daemon (no `--db` local
  reads anymore); `prune` calls the daemon endpoint (preview without
  `--yes`); new verbs `cancel`, `answer`, `diff`, `retry` complete the
  client surface. Commands that never touched run state stay local:
  `init`, `validate-config`, `config`, `cleanup-branches`. When the
  daemon is unreachable, commands exit non-zero with a
  "daemon not reachable — start it with `piagentic serve`" message.
- **Core unchanged**: `Executor`, `RunStore`, orchestrator, config and
  the synchronous library entry `runTaskEntry` are untouched (the
  library entry remains for tests/embedders, no longer used by the CLI).

## Impact

- Breaking (intended, Docker-style): `piagentic run/status/history/
  queue/stats/export/prune` and the MCP server require a running
  daemon; standalone in-process CLI execution and `--db` local reads
  are removed. `piagentic mcp` loses `--db`/`--allowed-root`, gains
  `--server`.
- Specs affected: `service-api` (new `/stats`, `/prune`; daemon sole
  ownership), `control-mcp-server` (stateless shim semantics),
  `task-interface` (attach-style foreground runs, daemon-backed queue
  listing, MCP launch options, new run-control verbs), `run-history`
  (daemon-mediated browse/export/stats/prune), `run-queue` (one queue
  authority behind every client).
- Tests: MCP control coverage added (shim against a scripted daemon);
  CLI client coverage added (spawned CLI against a scripted daemon,
  including a stdin gate answer); service contracts for `/stats` and
  `/prune`.
