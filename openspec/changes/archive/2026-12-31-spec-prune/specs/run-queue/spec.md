## MODIFIED Requirements
### Requirement: Submits always queue instead of failing busy
A valid submit SHALL be accepted into a QUEUED state when its workspace has queued runs; in in-place mode while a run is executing on that workspace, submit SHALL instead return 409 busy. Worktree runs SHALL use unique keys and never block on the parent workspace.

#### Scenario: Same-workspace burst
- **WHEN** three tasks are submitted to one workspace while the first is running in-place
- **THEN** the second submit returns 409 busy instead of queueing behind the executing run

#### Scenario: Cross-workspace progress not blocked
- **WHEN** the queue head waits on a busy workspace and pool workers are free
- **THEN** runs for other workspaces start without waiting for the blocked head
## REMOVED Requirements
### Requirement: Execution duration excludes queue wait
Runs SHALL record `started_at` when execution begins (QUEUED -> RUNNING transition). Displayed/aggregated execution durations SHALL be computed from `started_at` (falling back to `created_at` for legacy rows), while age continues to measure from submission. Queue wait (started_at - created_at) SHALL be derivable from the same fields.

#### Scenario: Queued run latency split
- **WHEN** a run waits 60s in queue then executes for 10s
- **THEN** its reported execution duration is 10s, not 70s, and the queue wait is visible separately
