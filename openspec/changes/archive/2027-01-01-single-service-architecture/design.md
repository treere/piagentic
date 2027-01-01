# Design: single-service-architecture

## Context

Verified current wiring: `startService` (service.ts) and
`createMcpControlServer` (mcp-server.ts) each build `RunStore` +
`Executor(store, factory, 4)` + `restoreQueue()`. The CLI mixes three
modes: in-process sync `runTaskEntry`, HTTP client (`submit`, `watch`,
`status --server`), and direct DB reads (`status`, `history`, `export`,
`stats`, `prune`, `queue` without `--server`). HTTP already exposes
everything the other surfaces need — submit/list/detail (detail
includes the events array), SSE streams, queue list/resume, projects,
diff, retry, answer, promote, PATCH edit, cancel — except aggregate
statistics and prune.

## Decisions

1. **Daemon = `serve`, HTTP-only surface.** The daemon process hosts
   the only store/executor pair. Two endpoints are added because the
   clients genuinely need daemon-side data: `GET /stats` (wraps the
   existing `computeStats(store, workspace)`) and `POST /prune`
   (`{older_than_days, dry_run}` → `{count, deleted}`; deletion uses
   the existing `store.prune`). No other new routes: run events for
   snapshots come from the detail payload's `events` array.

2. **MCP = stateless translation shim.** Same 14 tool names/schemas and
   stdio/streamable-HTTP transports; handlers become `fetch` calls to
   the daemon. Tool output shapes stay as before where they were
   already HTTP-shaped (submit returns run_id/queue info, answer
   returns `{ok, applied}`); `run_diff` now returns the HTTP diff body
   (`files/base/diff/stat/truncated`), which is what the baseline spec
   already promised ("matching the HTTP API's shapes"). Auth token is
   forwarded from `DEV_SWARM_TOKEN`. Daemon-side allowed-roots and
   config validation produce the errors, so messages stay identical.

3. **CLI = docker-style client.** `run` attaches: `POST /runs`, SSE
   progress to stderr, a 400 ms poll of the run detail for
   `awaiting_approval`; when a gate appears the operator is prompted on
   stdin (same approve/revise/reject + feedback parsing as the old
   foreground gate) and the answer is posted to `/answer`. EOF on
   stdin at a gate rejects the gate (visible in run events) instead of
   hanging. Terminal status ends the attachment; exit code is 0 iff
   outcome is DONE. `status/history/export/stats/queue/prune` go over
   HTTP (history filters outcome/since client-side on the summarized
   payloads). New verbs `cancel`, `answer`, `diff`, `retry` round out
   the surface so no capability requires curl. `init`,
   `validate-config`, `config`, `cleanup-branches` stay local — they
   operate on files/git, never on run state.

4. **Unreachable daemon is a first-class error.** All client fetches
   fail with `piagentic daemon not reachable at <server> — start it
   with: piagentic serve` and exit 1 (MCP tools surface it as a tool
   error). No silent fallback to local execution — that fallback was
   the inconsistency being removed.

## Risks / alternatives rejected

- *MCP embedded in the daemon as a second protocol listener*: would
  keep stdio agents needing a shim anyway (a daemon cannot be spawned
  per stdio client), so the shim exists either way; making it a pure
  HTTP client is strictly simpler and keeps one canonical API.
- *Keeping a `--local` CLI run mode*: reintroduces the second
  execution path and its separate DB. Rejected; the library entry
  remains available to embedders/tests.
- *Breaking scripts using `piagentic run` without a daemon*: accepted
  per the Docker model; error message names the fix.
