# agent-orchestration — delta

## MODIFIED Requirements

### Requirement: Run a task as a bounded stateful workflow
The system SHALL execute each task as a run that progresses through ordered phases (plan, implement, test, review, integrate) and SHALL record the current phase and outcome. Agent steps SHALL run as embedded Pi sessions (`createAgentSession`) created per role for the duration of the run. There SHALL be no heuristic fallback: when no model is resolvable through Pi's ModelRuntime, the step/run SHALL fail loudly with a configuration error instead of synthesizing results.

#### Scenario: Successful run completes
- **WHEN** an operator submits a valid task and target workspace with a resolvable Pi model
- **THEN** the orchestrator runs the phases in order and marks the run `DONE` only after integration succeeds

#### Scenario: Missing model fails loudly
- **WHEN** an agent step runs and no model is configured/available in Pi
- **THEN** the run ends `FAILED` with an error naming the model resolution problem, and no changes are claimed as model-produced

#### Scenario: Verification or review failure triggers bounded retry
- **WHEN** the test phase fails or the reviewer returns a non-approving verdict
- **THEN** the orchestrator routes the run back to implementation with feedback and increments an iteration counter

#### Scenario: Retry budget exhausted
- **WHEN** the iteration counter exceeds the configured maximum
- **THEN** the run stops with a `FAILED` outcome and a report of the last failing phase and errors

#### Scenario: Configured pipeline drives execution
- **WHEN** an operator provides a pipeline config file
- **THEN** the orchestrator interprets its steps, per-step retries, and failure routing instead of the hardcoded phase sequence, while still recording phase history and outcome

#### Scenario: Worktree runs execute in isolation
- **WHEN** a run is submitted with worktree isolation
- **THEN** all steps operate inside the per-run worktree and it is removed afterwards regardless of outcome
