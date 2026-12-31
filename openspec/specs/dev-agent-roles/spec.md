# dev-agent-roles Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Specialized agents with typed contracts
Planner, coder and reviewer SHALL be Pi sessions whose structured results (plan, change summary, verdict) are obtained as validated JSON final messages; unparseable output fails the step (retryable per pipeline config). Tester and integrator SHALL remain deterministic code (command runner and git closure) with no model calls.

#### Scenario: Unparseable structured output fails the step
- **WHEN** the planner's final message contains no valid JSON object with a summary
- **THEN** the step fails with an unparseable-output error and the pipeline retry/failure routing applies

### Requirement: Role responsibilities are separated
The system SHALL constrain each agent to role-appropriate tools and responsibilities.

#### Scenario: Reviewer evaluates without modifying code
- **WHEN** the reviewer agent runs
- **THEN** it can read workspace state and run reports but it SHALL NOT write source files or perform git mutations

#### Scenario: Integrator is the only role that commits
- **WHEN** a run reaches the integrate phase
- **THEN** only the integrator performs git commit/push actions and only after a passing verification and approving review

#### Scenario: Mutation tools trigger a warning on read-only roles
- **WHEN** a config grants `write` or `git_write` to an agent used in a review-like step
- **THEN** loading succeeds but the run record notes the widened grant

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

### Requirement: Agents receive structured context briefs
The system SHALL provide the coder with a structured brief (plan, latest review verdict, latest test output, recent command outputs, prior failures, and the project memory digest when present) and the reviewer with diff, report, and recent command outputs, instead of a single feedback string. Planner input additionally includes the project memory digest when present.

#### Scenario: Coder retry includes full verdict and output
- **WHEN** a run returns to implementation after a failed test or rejected review
- **THEN** the coder receives the failure details, the complete verdict or output tail, and prior diff context so it can address the reported issues

#### Scenario: Planner sees recent project history
- **WHEN** a planner step runs for a workspace with prior terminal runs
- **THEN** its prompt includes the bounded history digest before proposing a plan

### Requirement: Planner reports the task kind
The planner's output SHALL include `kind` (one of `bugfix`, `feature`, `refactor`, `docs`, `chore`, defaulting to `feature` for legacy shapes), and the no-model fallback SHALL classify via keyword heuristic instead of always returning the same kind.

#### Scenario: Legacy plan payload loads
- **WHEN** a stored plan JSON without `kind` is parsed
- **THEN** it loads with kind `feature`

### Requirement: Reviewer can run without a preceding coder step
When a reviewer step is reached with a plan and test report but no coder-produced change, the system SHALL synthesize the change under review from the workspace (git status paths union current-branch diff files) and proceed. Missing plan or test report SHALL still fail the step.

#### Scenario: Review-only pipeline on a committed branch
- **WHEN** a pipeline checks out a branch, runs tests, then reaches the reviewer with no coder step
- **THEN** the reviewer runs against the branch's changed files and can approve or reject

#### Scenario: Missing plan still fails
- **WHEN** a reviewer step is reached without any planner step
- **THEN** the step fails as before (nothing to review yet)

### Requirement: Reviewer verdict carries assessed risk
The reviewer output SHALL include `risk`, `risk_reason`, and `risk_signals`; the final risk SHALL be at least the deterministic floor for the diff.

#### Scenario: Model optimism bounded by floor
- **WHEN** the model rates a lockfile-changing diff low
- **THEN** the verdict risk is at least medium citing the lockfile signal

