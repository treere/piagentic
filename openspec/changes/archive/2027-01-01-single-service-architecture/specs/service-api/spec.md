# service-api — delta

## ADDED Requirements

### Requirement: Aggregate statistics over HTTP
The service SHALL expose `GET /stats` returning aggregate run statistics (counts by outcome, success rate, averages, top failing steps, token totals overall/per-model/per-workspace), optionally scoped by a `workspace` query parameter.

#### Scenario: Stats scoped to a workspace
- **WHEN** a client requests `/stats?workspace=<path>`
- **THEN** the response contains statistics computed over that workspace's runs only

### Requirement: Prune old runs over HTTP
The service SHALL expose `POST /prune` accepting `older_than_days` and `dry_run`. With `dry_run` true it SHALL return the count of deletable runs without deleting anything; otherwise it SHALL delete terminal runs (with their events) older than the cutoff and return the deleted count. Queued and running runs SHALL never be pruned.

#### Scenario: Dry-run prune preview
- **WHEN** a client posts `/prune` with `dry_run: true`
- **THEN** the response reports how many runs would be deleted and the store is unchanged

#### Scenario: Prune never touches active runs
- **WHEN** a client posts `/prune` with `dry_run: false`
- **THEN** only terminal runs older than the cutoff are deleted and queued/running runs remain

### Requirement: Daemon is the sole owner of execution state
The `serve` daemon SHALL be the only process owning the run store, executor queue, worker pool and gate registry. Startup recovery (interrupted runs closed, queued runs restored) SHALL happen only in the daemon; every other component (CLI, MCP) SHALL reach that state exclusively through the HTTP API.

#### Scenario: Clients observe one consistent queue
- **WHEN** runs are submitted through different clients (HTTP, CLI, MCP)
- **THEN** all clients see the same queue positions and run states from the daemon's single queue
