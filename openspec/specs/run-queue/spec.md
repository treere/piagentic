# run-queue Specification

## Purpose
TBD - created by archiving change run-queue. Update Purpose after archive.
## Requirements
### Requirement: Submits always queue instead of failing busy
A valid submit SHALL be accepted into a QUEUED state even when its workspace already has a running or queued run, in every isolation mode; queued runs for a workspace SHALL execute one at a time in submission order, and worktree runs SHALL use unique keys and never block on the parent workspace.

#### Scenario: Same-workspace burst
- **WHEN** three tasks are submitted to one workspace while the first is running
- **THEN** all are accepted QUEUED and execute in submission order, one at a time

#### Scenario: Cross-workspace progress not blocked
- **WHEN** the queue head waits on a busy workspace and pool workers are free
- **THEN** runs for other workspaces start without waiting for the blocked head

### Requirement: Queue state is observable with positions
Queued runs SHALL expose their per-workspace queue position and global FIFO order through the queue snapshot surfaces; a run's position SHALL update as earlier same-workspace entries start or are cancelled.

#### Scenario: Operator checks the queue
- **WHEN** a client lists the queue
- **THEN** it sees queued runs in order with positions and enqueue times

### Requirement: Queued runs can be cancelled before starting
Cancelling a QUEUED run SHALL remove it from the queue, mark it CANCELLED without executing any step, and report the queued cancellation distinctly from a running cancellation.

#### Scenario: Withdraw a queued task
- **WHEN** an operator cancels the second queued run for a workspace
- **THEN** it never executes, later entries move up one position, and the first still runs

### Requirement: Dead-process queued rows are swept at startup
Queued rows owned by a dead process SHALL be marked INTERRUPTED by the startup sweep, exactly like stale RUNNING rows.

#### Scenario: Restart with pending queue
- **WHEN** the service restarts and finds QUEUED rows from the dead process
- **THEN** they become INTERRUPTED and no phantom queue entries remain

### Requirement: Dashboard queue management
The web UI SHALL surface queued runs everywhere runs are shown: a QUEUED pill with per-workspace position in run lists and the project view, a queue panel on the runs view listing pending entries in FIFO order with cancel actions, and a queued-state banner with cancel on the run detail page. Updates SHALL arrive via the existing runs-feed SSE without manual refresh.

#### Scenario: Operator watches the queue drain
- **WHEN** several runs are queued for one workspace
- **THEN** the runs list shows their positions live, and each starts in order as the previous finishes

#### Scenario: Cancel from the queue panel
- **WHEN** an operator clicks cancel on a queued entry in the panel
- **THEN** the entry disappears from the queue, positions advance, and the run detail shows it CANCELLED without ever executing

### Requirement: Queued runs can be modified before they start
A QUEUED run's mutable submit parameters (task text, max_tokens, max_iterations, pipeline_name, task_kind, model/flags) SHALL be editable while queued, with the same validation as submit. The workspace of a queued run SHALL NOT be changeable (cancel and re-submit instead). Editing a running or terminal run SHALL be rejected.

#### Scenario: Fix a typo in a queued task
- **WHEN** an operator edits the task text of the second queued run
- **THEN** when its turn comes it executes with the new text

#### Scenario: Edit after start is rejected
- **WHEN** an operator tries to edit a run that already started
- **THEN** the edit is rejected and execution is unaffected

### Requirement: Queued runs can be promoted within their workspace queue
A queued run MAY be promoted to the head of its own workspace's queue (behind any currently running entry). Relative order of other entries SHALL be preserved.

#### Scenario: Urgent fix jumps the local queue
- **WHEN** an operator promotes the third queued run for a workspace
- **THEN** it becomes next to start for that workspace, ahead of the other two

### Requirement: Queued runs survive service restart
At startup, QUEUED rows owned by a dead process SHALL be re-enqueued (params reconstructed from stored requests) in original submission order instead of being interrupted. RUNNING rows SHALL still be marked INTERRUPTED.

#### Scenario: Restart with pending queue
- **WHEN** the service restarts with QUEUED rows from the previous process
- **THEN** those runs execute after restart in their original order

#### Scenario: Corrupt stored request
- **WHEN** a dead-process QUEUED row has no usable stored request
- **THEN** it is marked INTERRUPTED with an explanatory error

### Requirement: Shared per-run context pack
The run SHALL build one bounded context pack (file tree + planner-declared files' contents, capped and redacted) consumed by planner, coder brief and reviewer prompt instead of each role re-listing the repo.

#### Scenario: Coder brief carries the pack
- **WHEN** the planner declares files_to_touch
- **THEN** the coder brief includes those files' capped contents without new tool reads
EOF
cat > /tmp/dq2.py << 'PY'
PY

### Requirement: One queue authority behind every client
All submissions (HTTP, CLI, MCP) SHALL enter the daemon's single per-workspace FIFO queues. No other process SHALL maintain its own executor queue or restore queued runs: queue positions, promotion, pause/resume and gate answers SHALL be served from the daemon's in-memory scheduling state backed by the persisted store.

#### Scenario: Cross-client queue coherence
- **WHEN** a run is submitted via MCP while another runs via HTTP on the same workspace
- **THEN** the MCP-submitted run waits behind the running one and both clients report the same queue position for it

