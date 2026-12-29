# commit-to-base Specification

## Purpose
TBD - created by archiving change commit-to-base-policy. Update Purpose after archive.
## Requirements
### Requirement: Direct-commit mode lands on the current branch
When `[project] commit_to_base = true`, integration SHALL commit on the current named branch without creating or switching branches, record `base_commit` as the pre-commit HEAD, and SHALL NOT auto-merge or open a PR (PR skipped with a warning).

#### Scenario: Personal repo run
- **WHEN** a run with commit_to_base integrates on branch `notes`
- **THEN** the commit lands on `notes`, no `agent/*` branch is created, and the result branch is `notes`

#### Scenario: Detached HEAD rejected
- **WHEN** integration runs with commit_to_base on a detached HEAD
- **THEN** integration fails with a clear error and nothing is committed

### Requirement: Direct-commit retries are idempotent
A retried integrate step in commit-to-base mode SHALL reuse the existing HEAD commit when the tree is clean and HEAD is this run's `agent(<run-id>): …` commit.

#### Scenario: Retry after successful direct commit
- **WHEN** integrate is retried after its commit succeeded
- **THEN** it returns that commit instead of failing with "nothing to commit"

### Requirement: Push semantics in direct-commit mode
With `allow_push`, the current branch SHALL be pushed when it is not a default branch. Pushing main/master SHALL be skipped with a warning (the local commit stands). Committing directly to a default branch that was not explicitly configured as base SHALL emit a run warning.

#### Scenario: Push to feature branch
- **WHEN** commit_to_base runs on branch `dev-work` with allow_push
- **THEN** `dev-work` is pushed

#### Scenario: Implicit main warns
- **WHEN** commit_to_base runs on `main` without an explicit base_branch
- **THEN** the run carries a direct-to-default-branch warning and no push is attempted

