## MODIFIED Requirements
### Requirement: Submit accepts pipeline_name
`POST /runs` SHALL accept optional `pipeline_name`, stored with the submit parameters so retries resolve the same named pipeline; an unknown pipeline name is rejected with 422 at submit.

#### Scenario: Named submit over HTTP
- **WHEN** a client submits with `pipeline_name = "review-only"`
- **THEN** the run executes that pipeline file and records source `named:<path>`
### Requirement: Project payloads list available named pipelines
Project summaries SHALL include `pipelines`: the sorted names of named pipeline files discoverable in that workspace (`.piagentic/pipelines/*.toml` and legacy `.devswarm/pipelines/*.toml` stems), so clients can populate a picker without extra requests.

#### Scenario: Dashboard picker data
- **WHEN** a client fetches `GET /projects` for a repo with `.piagentic/pipelines/bugfix.toml`
- **THEN** that project's entry lists `"bugfix"` in `pipelines`
### Requirement: Current step in run summaries and detail fallbacks
Run summaries SHALL include `current_step` for executing runs (null otherwise), and run detail SHALL include the stored submit options (task_kind, model, skip_approvals).

#### Scenario: Executing run shows its step
- **WHEN** a client lists runs while one is executing
- **THEN** its summary names the currently executing step
### Requirement: Queue endpoint and payload fields
The service SHALL provide `GET /queue` returning ordered queued entries, and run payloads SHALL include `queue_position` (null unless QUEUED). Submit SHALL return 409 for a busy workspace in in-place mode; worktree submits are accepted.

#### Scenario: Busy workspace submit is rejected
- **WHEN** a client submits in-place while a run executes on that workspace
- **THEN** the response is 409 and no run is created
## REMOVED Requirements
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
### Requirement: Recall is visible per run
Submit SHALL emit a `memory_recalled` event (count and entry ids) when recalled entries were injected into the run's digest.

#### Scenario: Run history shows recalled knowledge
- **WHEN** a run starts with matching memory entries
- **THEN** its event stream contains memory_recalled with those ids
