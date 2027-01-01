# run-cancellation Specification

## Purpose
TBD - created by archiving change ui-run-controls. Update Purpose after archive.
## Requirements
### Requirement: Cancel an active run cooperatively
The system SHALL expose run cancellation such that an active run stops promptly at the next safe point and is recorded with outcome `CANCELLED`, preserving partial recorded history and any produced artifacts.

#### Scenario: Operator cancels a running run
- **WHEN** a cancel is accepted for an active run
- **THEN** the run stops within seconds, the record shows `CANCELLED` with partial history, and the workspace lock is released

#### Scenario: Cancel during a long command step
- **WHEN** a run is inside a command step when cancel arrives
- **THEN** the child process is terminated and the run ends as `CANCELLED` without waiting for the command timeout

#### Scenario: Cancel lands mid LLM call
- **WHEN** cancel arrives during an agent model call
- **THEN** the in-flight call completes and the run stops before the next step

### Requirement: Cancel endpoint semantics
The system SHALL expose `DELETE /runs/{id}` returning `202` for active runs (winding down asynchronously), `404` for unknown ids, and `409` for already-terminal runs.

#### Scenario: Cancel an active run
- **WHEN** a client deletes an active run id
- **THEN** the service responds `202` and the run reaches `CANCELLED`

#### Scenario: Cancel a finished run
- **WHEN** a client deletes a terminal run id
- **THEN** the service responds `409` and the record is unchanged

### Requirement: Cancel button in the run detail
The system SHALL show a cancel action in the run detail only while the run is active, reflecting wind-down until the terminal outcome arrives.

#### Scenario: User cancels from the browser
- **WHEN** a user triggers cancel on an active run
- **THEN** the detail shows the run winding down and ends on the `CANCELLED` state

### Requirement: Cancellation interrupts in-flight model calls
Cancelling a run SHALL abort an in-flight model call via the framework cancellation token, and the resulting cancellation SHALL NOT trigger heuristic fallback behavior for that step.

#### Scenario: No fallback writes after cancel
- **WHEN** a coder model call is cancelled mid-flight
- **THEN** the run ends CANCELLED and no fallback file (e.g. AGENT_RUN.md) is written for that step

