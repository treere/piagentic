# dev-agent-roles Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Specialized agents with typed contracts
The system SHALL implement distinct pydantic-ai agents for planning, coding, testing, reviewing, and integrating, each with a typed dependency set and a validated Pydantic output model.

#### Scenario: Agent returns validated structured output
- **WHEN** an agent completes its phase
- **THEN** its result is validated against the phase output model (e.g. plan, test report, review verdict) before the orchestrator consumes it

#### Scenario: Invalid agent output is treated as a phase failure
- **WHEN** an agent produces output that fails validation or a required tool call errors
- **THEN** the orchestrator records the failure and applies the phase failure/retry policy

#### Scenario: Agent runs with its configured personality
- **WHEN** an agent definition provides a purpose and system prompt
- **THEN** the agent uses them for its model call while keeping its role's typed output contract and tool allowlist

#### Scenario: Agent runs with the effective model from the precedence chain
- **WHEN** a step, agent definition, and run-level model are set
- **THEN** the agent's model call uses the step's model first, else the agent definition's, else the run-level model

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
The system SHALL provide the coder agent with the task, the plan, and any prior test/review feedback for the current run.

#### Scenario: Retry includes failure feedback
- **WHEN** a run returns to implementation after a failed test or rejected review
- **THEN** the coder receives the failure details and prior diff context so it can address the reported issues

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

