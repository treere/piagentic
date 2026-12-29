# dev-agent-roles — delta

## MODIFIED Requirements

### Requirement: Coder applies changes based on plan and feedback
The coder SHALL apply changes by editing files directly with Pi's native `edit`/`write` tools inside the workspace. A guard extension SHALL block writes outside the workspace and anywhere inside `.git`. When the project declares `coder_check`, the coder SHALL additionally receive a `run_check` tool that runs exactly that fixed argv (output capped and secret-redacted). Structured coder output is a JSON final message (`summary`, `changed_files`); changed files are derived from git status when omitted.

#### Scenario: Coder writes within workspace
- **WHEN** the coder creates or edits a file inside the workspace
- **THEN** the change lands in the working tree and is committed by the integrator step on the task branch

#### Scenario: Write into .git is blocked
- **WHEN** the coder attempts to write a path inside `.git` or outside the workspace
- **THEN** the tool call is blocked by the guard extension with an explanatory reason and the run does not commit that change

#### Scenario: Coder verifies with run_check when configured
- **WHEN** the project sets `coder_check` argv and the coder calls `run_check`
- **THEN** exactly that argv runs in the workspace with a timeout and capped, redacted output is returned to the coder

### Requirement: Specialized agents with typed contracts
Planner, coder and reviewer SHALL be Pi sessions whose structured results (plan, change summary, verdict) are obtained as validated JSON final messages; unparseable output fails the step (retryable per pipeline config). Tester and integrator SHALL remain deterministic code (command runner and git closure) with no model calls.

#### Scenario: Unparseable structured output fails the step
- **WHEN** the planner's final message contains no valid JSON object with a summary
- **THEN** the step fails with an unparseable-output error and the pipeline retry/failure routing applies
