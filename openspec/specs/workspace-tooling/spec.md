# workspace-tooling Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Workspace-scoped filesystem tools
The system SHALL expose file read/write/list tools that resolve paths relative to the operator-selected workspace root and SHALL reject any path that escapes that root.

#### Scenario: Path escape is blocked
- **WHEN** an agent requests a file operation targeting a path outside the workspace root (including via symlink/`..`)
- **THEN** the tool rejects the operation and records a policy error

#### Scenario: File operations stay within workspace
- **WHEN** an agent reads or writes a valid in-workspace path
- **THEN** the operation executes against the target workspace and the result is returned to the agent

### Requirement: Scoped command execution
The system SHALL run shell/test commands with the working directory set to the workspace root and SHALL enforce a configurable timeout.

#### Scenario: Verify step runs its declared command
- **WHEN** a `verify = true` command step declaring `argv` executes
- **THEN** the command executes in the workspace root and the report records exit code, stdout, and stderr (bounded)

#### Scenario: Verify step without argv is incomplete
- **WHEN** a `verify = true` command step declares no `argv`
- **THEN** it reports incomplete with a message directing the operator to declare verification in the pipeline TOML, and the run cannot go DONE

#### Scenario: Command timeout is enforced
- **WHEN** a command exceeds the configured timeout
- **THEN** the tool terminates the command and reports a timeout failure

### Requirement: Git operations are workspace-bound and policy-guarded
The system SHALL provide git tools (status, diff, branch, commit, push) that operate on the target repository and enforce integration policy.

#### Scenario: Direct push to default branch is refused
- **WHEN** an integration step attempts to push to the repository default branch (`main` or `master`)
- **THEN** the git tool refuses the push and returns a policy error

#### Scenario: Commit is created on a task branch
- **WHEN** integration commits an approved change
- **THEN** the commit is created on a task-named branch (not the default branch) with a structured message referencing the run/task

### Requirement: Worktree and PR operations
The system SHALL provide git tools to create/remove a per-run worktree on a named branch and to open a pull request from a task branch via `gh`/`glab` when available, always workspace-bound and never targeting the default branch.

#### Scenario: Worktree lifecycle
- **WHEN** tooling creates a worktree for a run
- **THEN** the checkout sits on the task branch and removal leaves the branch and its commits intact

#### Scenario: PR creation refusal cases
- **WHEN** PR creation is requested without a remote or available CLI
- **THEN** the tool reports what is missing instead of failing the commit

