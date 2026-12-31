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
- **WHEN** the target workspace contains an unparseable or invalid `devswarm.toml`
- **THEN** the service responds `422` naming the file and the reason, and starts nothing

#### Scenario: Busy workspace is rejected
- **WHEN** a client submits a task for a workspace that already has an active run
- **THEN** the service responds `409` and leaves the active run untouched

#### Scenario: Pipeline resolves per submit from the workspace
- **WHEN** two submits target workspaces with different `devswarm.toml` files
- **THEN** each run executes its own workspace's pipeline, snapshotted at submit time

### Requirement: List and inspect runs
The system SHALL expose `GET /runs` (newest first) and `GET /runs/{id}` returning the recorded outcome, phase, phase history, iteration count, and integration summary (branch/commit when present).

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
The system SHALL expose `GET /projects` returning project summaries merged from git repositories under the configured allowed roots (bounded scan) and distinct workspaces in run history, each with a stable path-hash id, config presence/source, run count, last outcome/time, and active flag.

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
The service SHALL provide `POST /runs/{id}/answer` accepting a `decision` (`approve` or `reject`) and optional free `text`, returning 404 for unknown runs and 409 when the run is not waiting at a gate; `POST /runs/{id}/approve` SHALL remain as an alias accepting `decision`/`approved` and optional `text`. Run payloads SHALL include `awaiting_approval` as a gate object (`step`, `kind`, `prompt`, `asked_at`, `deadline_at`, `overdue`) or null, suspended runs SHALL report status `AWAITING_HUMAN`, and waiting runs SHALL show phase `approval`.

#### Scenario: Dashboard approves with feedback
- **WHEN** a client answers a suspended run with decision `approve` and text
- **THEN** the run resumes from its checkpoint with the text injected into the next coder brief, and subscribers see `approval_granted`

#### Scenario: Answering a run that is not waiting
- **WHEN** a client answers a running-but-ungated or finished run
- **THEN** the response is 409 and the run is unaffected

#### Scenario: Approving via the legacy alias
- **WHEN** a client posts `{decision: "approve"}` to `/runs/{id}/approve`
- **THEN** the run resumes exactly as with `/answer`

### Requirement: Submit can skip approvals
`POST /runs` SHALL accept `skip_approvals` (default false), stored with the run's submit parameters for retry parity.

#### Scenario: Retry preserves the skip decision
- **WHEN** a skipped-approval run is retried
- **THEN** the retry also auto-approves gates

### Requirement: API routes can require a shared token
When a token is configured (`DEV_SWARM_TOKEN` env or `create_app(auth_token=...)`), API routes SHALL reject requests without a matching `X-DevSwarm-Token` header (or `?token=` for event streams). Static UI files remain reachable without it.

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

### Requirement: Daily token budget gates submission
When `DEV_SWARM_DAILY_TOKEN_BUDGET` is set (> 0), submits SHALL be rejected before starting when the workspace's recorded token usage for today already meets or exceeds the budget.

#### Scenario: Over-budget workspace
- **WHEN** today's usage for the workspace is at the cap and a new run is submitted
- **THEN** submission fails with a budget error and no run is created

### Requirement: Budget events are stored like other step events
`budget_warning` and budget/no-progress failures SHALL appear in the run's stored event stream with the same shapes as other step events, so existing history/stats consumers keep working.

#### Scenario: Post-mortem shows the stop reason
- **WHEN** a run stops for budget or no-progress
- **THEN** its event stream contains the terminating event/error text

### Requirement: Submit accepts pipeline_name
`POST /runs` SHALL accept optional `pipeline_name`, validated as a slug and stored with the submit parameters so retries resolve the same named pipeline. Invalid names SHALL be rejected with 422.

#### Scenario: Named submit over HTTP
- **WHEN** a client submits with `pipeline_name = "review-only"`
- **THEN** the run executes that pipeline file and records source `named:<path>`

### Requirement: Project payloads list available named pipelines
Project summaries SHALL include `pipelines`: the sorted names of named pipeline files discoverable in that workspace (`.devswarm/pipelines/*.toml` stems and root `<name>.pipeline.toml` stems), so clients can populate a picker without extra requests.

#### Scenario: Dashboard picker data
- **WHEN** a client fetches `GET /projects` for a repo with `.devswarm/pipelines/bugfix.toml`
- **THEN** that project's entry lists `"bugfix"` in `pipelines`

### Requirement: Queue endpoint and payload fields
The service SHALL provide `GET /queue` returning ordered queued entries, and run payloads SHALL include `queue_position` (null unless QUEUED). Submit SHALL NOT return 409 for a busy workspace anymore.

#### Scenario: Busy workspace submit succeeds as queued
- **WHEN** a client submits to a workspace with an active run
- **THEN** the response is 202 with a run id whose payload shows QUEUED and its position

### Requirement: Edit queued runs over HTTP
The service SHALL provide `PATCH /runs/{id}` accepting mutable submit fields for QUEUED runs only (409 otherwise, 404 unknown), applying the stored request and pending execution parameters atomically. `POST /runs/{id}/promote` SHALL move a queued run to the head of its workspace queue (409 when not queued).

#### Scenario: Edit via dashboard form
- **WHEN** a client patches a queued run's task text
- **THEN** the queued execution uses the new text when it starts

### Requirement: Project memory endpoints
The service SHALL expose `GET /projects/{id}/memory` (entries newest-first, bounded) and `DELETE /projects/{id}/memory/{entry_id}` (workspace-scoped), both token-gated like other project routes, 404 for unknown project or entry.

#### Scenario: Operator inspects memory
- **WHEN** a client fetches a project's memory
- **THEN** it receives that workspace's entries only

#### Scenario: Delete is scoped
- **WHEN** a client deletes an entry id belonging to another workspace via this project's route
- **THEN** the response is 404 and the other entry remains

### Requirement: Recall is visible per run
Submit SHALL emit a `memory_recalled` event (count and entry ids) when recalled entries were injected into the run's digest.

#### Scenario: Run history shows recalled knowledge
- **WHEN** a run starts with matching memory entries
- **THEN** its event stream contains memory_recalled with those ids

### Requirement: Current step in run summaries and detail fallbacks
Run summaries SHALL include current_step and current_step_started_at. Run detail SHALL include the stored submit options (task_kind, model, skip_approvals) and fall back to classified/risk_assessed event values for kind/risk when no plan/review exists.

#### Scenario: Pipeline without planner or reviewer
- **WHEN** a run has classified and risk_assessed events but no plan or review
- **THEN** its detail carries classified_kind and assessed_risk from those events

### Requirement: Self-describing per-run SSE payloads
Per-run event streams SHALL send unnamed events whose JSON payload contains the event kind, including a terminal done payload.

#### Scenario: SSE consumer
- **WHEN** a client streams /runs/{id}/events
- **THEN** every data payload parses as JSON with a kind field, and the final payload has kind=done

