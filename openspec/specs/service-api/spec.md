# service-api Specification

## Purpose
TBD - created by archiving change swarm-service-ui. Update Purpose after archive.
## Requirements
### Requirement: Submit a task asynchronously over HTTP
The system SHALL expose `POST /runs` accepting a task description, workspace directory, and run options, and SHALL return a run id immediately while execution continues in the background.

#### Scenario: Successful submission
- **WHEN** a client posts a valid task and an existing git workspace
- **THEN** the service responds `202` with the run id and starts the orchestrated run in the background

#### Scenario: Invalid workspace is rejected
- **WHEN** a client posts a `--dir` equivalent that does not exist or is not a git repository
- **THEN** the service responds `422` with a clear error and starts nothing

#### Scenario: Workspace outside allowed roots is rejected
- **WHEN** roots are configured and a client posts a workspace outside all of them
- **THEN** the service responds `422` with a clear error and starts nothing

#### Scenario: Invalid project config is rejected
- **WHEN** the target workspace contains an unparseable or invalid `.piagentic.toml`
- **THEN** the service responds `422` naming the file and the reason, and starts nothing

#### Scenario: Busy workspace queues instead of rejecting
- **WHEN** a client submits a task for a workspace that already has an active run
- **THEN** the service responds `202`, the new run waits `QUEUED` behind the active one, and the response includes its queue position

#### Scenario: Pipeline resolves per submit from the workspace
- **WHEN** two submits target workspaces with different `.piagentic.toml` files
- **THEN** each run executes its own workspace's pipeline, snapshotted at submit time

### Requirement: List and inspect runs
The system SHALL expose `GET /runs` (newest first) and `GET /runs/{id}` returning the recorded outcome, iteration count, and integration summary (branch/commit when present).

#### Scenario: Client lists runs
- **WHEN** a client calls `GET /runs`
- **THEN** it receives run summaries ordered by creation time, newest first

#### Scenario: Client inspects an unknown run
- **WHEN** a client calls `GET /runs/{id}` with an unknown id
- **THEN** the service responds `404`

### Requirement: Stream run events live
The system SHALL expose `GET /runs/{id}/events` as a server-sent events stream that first replays stored events and then tails new ones until the run finishes.

#### Scenario: Client watches a running run
- **WHEN** a client opens the event stream for an active run
- **THEN** it receives past events followed by live phase-transition and verdict events, and the stream ends after the final outcome event

#### Scenario: Stream for unknown run
- **WHEN** a client opens the event stream for an unknown id
- **THEN** the service responds `404`

### Requirement: Persist the submit request with the run
The system SHALL store the original submit parameters on the run record so retry can resubmit them exactly, migrating existing databases without data loss.

#### Scenario: Retry reads stored parameters
- **WHEN** a client retries a run recorded before this change
- **THEN** the service either uses the migrated record or responds with a clear message if parameters are absent

### Requirement: Cancel an active run over HTTP
The system SHALL expose `DELETE /runs/{id}` accepting cancellation for active runs (`202`), rejecting unknown ids (`404`) and already-terminal runs (`409`).

#### Scenario: Client cancels an active run
- **WHEN** a client deletes an active run id
- **THEN** the service responds `202` and the run record transitions to `CANCELLED` with partial history

### Requirement: Discover projects over HTTP
The system SHALL expose `GET /projects` returning project summaries from its persistent project registry, each with a stable path-hash id, config presence/source, run count, last outcome/time, and active flag. The registry SHALL be seeded once at startup from a bounded scan of the allowed roots (directories that are git repositories or carry `.piagentic` config, up to depth 3) plus distinct workspaces in run history; `POST /projects` SHALL register a validated path (`{path}` within the allowed roots, a git repository or carrying `.piagentic` config), `DELETE /projects/{id}` SHALL unregister it without touching run history, and every successful submit SHALL auto-register its workspace.

#### Scenario: Client lists projects
- **WHEN** a client calls `GET /projects`
- **THEN** it receives summaries sorted by last activity, including repositories with zero runs

#### Scenario: No roots configured
- **WHEN** the service runs without `--allowed-root`
- **THEN** discovery falls back to history-derived projects only

### Requirement: Filter runs by workspace
The system SHALL accept an optional `workspace` query parameter on `GET /runs` and on the runs live feed, restricting results to that workspace.

#### Scenario: Client scopes the list to one project
- **WHEN** a client calls `GET /runs?workspace=<abs-path>`
- **THEN** only runs for that workspace are returned/streamed

### Requirement: Submit options for publication and isolation
The system SHALL accept optional `open_pr` and `worktree` booleans and an optional `base_branch` string on run submission (defaults: false/false/""), persist them with the run request, expose `pr_url` in run records when a PR was created, and include `worktree_supported`, `worktree_default`, and `base_branch` in project summaries.

#### Scenario: Client requests a PR
- **WHEN** a client submits with push enabled and `open_pr=true`
- **THEN** the resulting run record carries the PR URL when creation succeeded

#### Scenario: Client requests worktree isolation
- **WHEN** a client submits with `worktree=true`
- **THEN** the run executes in its own worktree and concurrent submits to the same repo are not lock-blocked

#### Scenario: Client names a base branch
- **WHEN** a client submits with `base_branch` set to an existing local branch
- **THEN** the run starts from that branch instead of the checked-out HEAD

#### Scenario: Unknown base branch
- **WHEN** a client submits with a `base_branch` that does not exist locally
- **THEN** the service responds 422 and starts nothing

### Requirement: Approve a waiting run over HTTP
The service SHALL provide `POST /runs/{id}/answer` accepting a `decision` (`approve`, `revise` or `reject`) and optional free `text`, returning 404 for unknown runs and 409 when the run is not waiting at a gate. Run payloads SHALL include `awaiting_approval` as a gate object (`step`, `kind`, `prompt`, `asked_at`, `deadline_at`, `overdue`) or null, suspended runs SHALL report status `AWAITING_HUMAN`, and waiting runs SHALL show phase `approval`.

#### Scenario: Dashboard approves with feedback
- **WHEN** a client answers a suspended run with decision `approve` and text
- **THEN** the run resumes from its checkpoint with the text injected into the next coder brief, and subscribers see `approval_granted`

#### Scenario: Answering a run that is not waiting
- **WHEN** a client answers a running-but-ungated or finished run
- **THEN** the response is 409 and the run is unaffected

### Requirement: Submit can skip approvals
`POST /runs` SHALL accept `skip_approvals` (default false), stored with the run's submit parameters for retry parity.

#### Scenario: Retry preserves the skip decision
- **WHEN** a skipped-approval run is retried
- **THEN** the retry also auto-approves gates

### Requirement: API routes can require a shared token
When a token is configured (`PIAGENTIC_TOKEN` env or `--token`), API routes SHALL reject requests without a matching `x-piagentic-token` header (or `?token=` for event streams). Static UI files remain reachable without it.

#### Scenario: Unauthenticated API call
- **WHEN** a token is configured and a client calls an API route without it
- **THEN** the response is 401 and no run state changes

#### Scenario: Authenticated API call
- **WHEN** a client sends the configured token
- **THEN** the request proceeds as before

### Requirement: Executor shuts down with the app and stale runs are closed at startup
On app shutdown the executor SHALL mark in-flight runs interrupted; on startup, `RUNNING` rows created by a previous process SHALL be marked INTERRUPTED.

#### Scenario: Service restarts mid-run
- **WHEN** the service starts with stale RUNNING rows from a dead process
- **THEN** those runs show INTERRUPTED instead of RUNNING forever

### Requirement: Submit accepts a task kind override
`POST /runs` SHALL accept `task_kind` (`auto` default; one of the taxonomy kinds otherwise), stored in the run's submit parameters so retries preserve it. Invalid values SHALL be rejected with 422.

#### Scenario: Override survives retry
- **WHEN** a run submitted with `task_kind = "bugfix"` is retried
- **THEN** the retry also routes as bugfix regardless of planner output

### Requirement: Health endpoint
The service SHALL expose `GET /health` returning status, version, and active-run count without requiring the API token.

#### Scenario: Supervisor probes liveness
- **WHEN** a supervisor calls /health
- **THEN** it receives 200 with the service state and no run data

### Requirement: Submit accepts pipeline_name
`POST /runs` SHALL accept optional `pipeline_name`, stored with the submit parameters so retries resolve the same named pipeline; an unknown pipeline name is rejected with 422 at submit.

#### Scenario: Named submit over HTTP
- **WHEN** a client submits with `pipeline_name = "review-only"`
- **THEN** the run executes that pipeline file and records source `named:<path>`

### Requirement: Project payloads list available named pipelines
Project summaries SHALL include `pipelines`: the sorted names of named pipeline files discoverable in that workspace (`.piagentic/pipelines/*.toml` stems), so clients can populate a picker without extra requests.

#### Scenario: Dashboard picker data
- **WHEN** a client fetches `GET /projects` for a repo with `.piagentic/pipelines/bugfix.toml`
- **THEN** that project's entry lists `"bugfix"` in `pipelines`

### Requirement: Queue endpoint and payload fields
The service SHALL provide `GET /queue` returning ordered queued entries, and run payloads SHALL include `queue_position` (null unless QUEUED).

#### Scenario: Busy workspace submit is rejected
- **WHEN** a client submits in-place while a run executes on that workspace
- **THEN** the response is 409 and no run is created

### Requirement: Edit queued runs over HTTP
The service SHALL provide `PATCH /runs/{id}` accepting mutable submit fields for QUEUED runs only (409 otherwise, 404 unknown), applying the stored request and pending execution parameters atomically. `POST /runs/{id}/promote` SHALL move a queued run to the head of its workspace queue (409 when not queued).

#### Scenario: Edit via dashboard form
- **WHEN** a client patches a queued run's task text
- **THEN** the queued execution uses the new text when it starts

### Requirement: Current step in run summaries and detail fallbacks
Run summaries SHALL include `current_step` for executing runs (null otherwise), and run detail SHALL include the stored submit options (task_kind, model, skip_approvals).

#### Scenario: Executing run shows its step
- **WHEN** a client lists runs while one is executing
- **THEN** its summary names the currently executing step

### Requirement: Self-describing per-run SSE payloads
Per-run event streams SHALL send unnamed events whose JSON payload contains the event kind, including a terminal done payload.

#### Scenario: SSE consumer
- **WHEN** a client streams /runs/{id}/events
- **THEN** every data payload parses as JSON with a kind field, and the final payload has kind=done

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

### Requirement: Daemon-mediated filesystem operations
The service SHALL expose the filesystem operations the CLI delegates to it: `POST /validate-config` (validate a config file or workspace directory readable by the daemon, 422 with the reason when invalid or missing), `POST /init` (scaffold `.piagentic/pipeline.toml` under an allowed root, idempotently refusing to overwrite an existing pipeline), and `POST /cleanup-branches` (list merged agent branches, deleting them only when `dry_run` is false). `GET /projects/{id}/config` SHALL return the resolved pipeline in the canonical summary shape shared with the daemon-backed CLI `config` command, plus the project's config files. The CLI SHALL NOT perform these operations against its local filesystem; only `serve` and help run locally.

#### Scenario: Validate a broken config via the daemon
- **WHEN** a client posts `/validate-config` for a path whose TOML is unparseable
- **THEN** the service responds 422 naming the reason and nothing is executed

#### Scenario: Init scaffolds once
- **WHEN** a client posts `/init` twice for the same directory
- **THEN** the first creates `.piagentic/pipeline.toml` and the second reports it already exists, leaving the file untouched

#### Scenario: Cleanup preview deletes nothing
- **WHEN** a client posts `/cleanup-branches` with `dry_run: true`
- **THEN** it receives the merged agent branch list and no branch is deleted
