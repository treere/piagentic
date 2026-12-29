# pipeline-config Specification

## Purpose
TBD - created by archiving change configurable-pipeline. Update Purpose after archive.
## Requirements
### Requirement: Define pipelines as ordered steps
The system SHALL load an ordered step list from the TOML config where each step is either an agent call (`uses = "agent.<name>"`) or a deterministic action (`uses = "command"` with `argv`, or `uses = "fail"` with `message`), with a per-step retry budget and an on-failure policy (`retry_step` or `abort`).

#### Scenario: Default flow runs unchanged
- **WHEN** no config file is provided
- **THEN** the embedded default config reproduces the plan/implement/test/review/integrate flow with identical outcomes

#### Scenario: Deterministic command step runs
- **WHEN** a pipeline contains a command step (e.g. a formatter or linter)
- **THEN** the orchestrator runs it in the workspace and treats nonzero exit or timeout as step failure per its on-failure policy

#### Scenario: Step references an unknown agent
- **WHEN** a step uses `agent.<name>` with no matching agent definition
- **THEN** config loading fails with an error naming the step and the missing agent

#### Scenario: Agent step declares its own model
- **WHEN** an agent step sets `model`
- **THEN** that step's model call uses it, overriding the agent definition's model and the run-level model

#### Scenario: Project file is discovered automatically
- **WHEN** a workspace contains `devswarm.toml` and no explicit config is given
- **THEN** loading resolves to the project file per the flag > project file > default precedence

#### Scenario: Step model may come from a project directory step
- **WHEN** an agent step in `.devswarm/pipeline.toml` sets `model`
- **THEN** the same step-over-agent-over-run precedence applies, resolved at submit time

### Requirement: Enforce an explicit definition of done
The system SHALL evaluate a `done_when` condition block (plan present, verification passed, approval recorded, commit created) at pipeline end, and SHALL mark the run DONE only when it holds.

#### Scenario: Weakened done condition is explicit
- **WHEN** a config declares a weaker `done_when` than the default
- **THEN** the run record surfaces which done criteria were waived

### Requirement: StepDef approval gate fields
Step definitions SHALL accept `gate` (bool, default false), `gate_timeout` (seconds, default 0, must be >= 0), and `gate_on_timeout` (`abort` | `approve`, default `abort`), validated at config load.

#### Scenario: Invalid gate timeout rejected
- **WHEN** a pipeline declares a negative `gate_timeout`
- **THEN** config loading fails naming the file and field

### Requirement: StepDef when field
Step definitions SHALL accept `when` (string, default empty = always run). The expression SHALL be validated at load: only `kind` comparisons against the task-kind taxonomy, composed with `and`/`or`/`not`, are accepted.

#### Scenario: Malformed expression rejected
- **WHEN** a pipeline declares `when = "kind === bugfix"` or references unknown names
- **THEN** config loading fails with the step name and reason

### Requirement: Unknown-agent validation exempts role names
Config validation SHALL accept step agent references that name a known role (implicit default) and SHALL still reject references to undefined non-role agent names at load.

#### Scenario: Non-role typo still rejected
- **WHEN** a step uses `agent.planer` (not a role, not defined)
- **THEN** config loading fails naming the unknown agent

### Requirement: Named pipeline resolution
When a pipeline name is requested, resolution SHALL look for `.devswarm/pipelines/<name>.toml` then `<name>.pipeline.toml` at the workspace root, returning source `named:<path>`. Names not matching `[A-Za-z0-9_-]+` SHALL be rejected. Unknown names SHALL fail listing the searched locations. Precedence SHALL be explicit config > named pipeline > default discovery.

#### Scenario: Bugfix pipeline by name
- **WHEN** a run requests pipeline `bugfix` and `.devswarm/pipelines/bugfix.toml` exists
- **THEN** that file is used and the run source is `named:<path>`

#### Scenario: Unknown name fails clearly
- **WHEN** a run requests a name with no matching file
- **THEN** resolution fails listing the searched paths and no run starts

#### Scenario: Traversal rejected
- **WHEN** a name contains separators or dots
- **THEN** it is rejected before any file access

### Requirement: gate_if and auto_merge_below configuration
Steps SHALL accept `gate_if` (expression over kind/risk, validated like `when`). `[project]` SHALL accept `auto_merge_below` (`off|low|medium|high`, default `off`).

#### Scenario: Invalid gate_if rejected at load
- **WHEN** a pipeline declares `gate_if = 'risk == "extreme"'`
- **THEN** config loading fails naming the unknown risk literal

### Requirement: commit_to_base project setting
`[project]` SHALL accept `commit_to_base` (bool, default false). Effective worktree resolution SHALL reject worktree use when the policy is on.

#### Scenario: Worktree request under direct-commit policy
- **WHEN** a run requests a worktree in a commit_to_base project
- **THEN** resolution fails naming the conflict and no run starts

### Requirement: cleanup_on_failure project setting
`[project]` SHALL accept `cleanup_on_failure` (bool, default false). When on, an in-place (non-worktree) run ending FAILED or CANCELLED with a dirty workspace SHALL stash leftovers as `dev-swarm-<run_id>` (untracked included) before releasing the workspace lock, record a `cleanup` event and a run warning, and append the stash label to the run error. Stash failures SHALL record `cleanup_failed` plus a warning without masking the original error. DONE runs, worktree runs, and a clean workspace SHALL NOT stash.

#### Scenario: Next queued run starts clean
- **WHEN** a failed in-place run leaves modified and untracked files with cleanup_on_failure on
- **THEN** the workspace is clean after the run, the stash is listed as `dev-swarm-<run_id>`, and the following run's base-branch checkout proceeds

### Requirement: coder_write_tools project setting
`[project]` SHALL accept `coder_write_tools` (bool, default false) and `coder_check` (argv list, default empty). `coder_check` without write tools still exposes `run_check` on the pre-edit tree.

#### Scenario: Check-only configuration
- **WHEN** only `coder_check` is set
- **THEN** the coder can run the check tool but writes still land via structured edits

