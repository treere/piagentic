# operational-hardening Specification

## Purpose
TBD - created by archiving change audit-fixes. Update Purpose after archive.
## Requirements
### Requirement: Commands cannot deadlock on large output
The command runner SHALL drain stdout/stderr while the command runs, so output larger than the OS pipe buffer does not block the command until timeout.

#### Scenario: Verbose test command completes
- **WHEN** a pipeline command prints more than 64KB and exits 0 quickly
- **THEN** the runner returns its exit code and bounded tail without timing out

### Requirement: Coder writes cannot touch git internals
Workspace file writes SHALL reject any path containing a `.git` segment.

#### Scenario: Model tries to overwrite git state
- **WHEN** the coder returns an edit or file under `.git/`
- **THEN** the write is rejected and the step fails without modifying git state

### Requirement: Integrator retry reuses an existing commit
When the task branch already carries this run's commit and the tree is clean, a retried integrate step SHALL reuse that commit instead of failing with "nothing to commit".

#### Scenario: Push failed, integrate retried
- **WHEN** the branch commit exists and the working tree is clean
- **THEN** integration succeeds with the existing commit and retries publication

