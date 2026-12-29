# run-memory Specification

## Purpose
TBD - created by archiving change run-memory. Update Purpose after archive.
## Requirements
### Requirement: Build a bounded project memory digest at submit
The system SHALL derive, at submit time, a digest of the workspace's most recent terminal runs (date, task, outcome, failing step or verdict, bounded error summary), newest-first, secret-redacted, under a total character budget.

#### Scenario: Project with failure history
- **WHEN** a new run is submitted for a workspace with prior terminal runs
- **THEN** a digest of the most recent runs is built and carried by the run

#### Scenario: Project without history
- **WHEN** a workspace has no prior terminal runs
- **THEN** the digest is empty and behavior is unchanged

### Requirement: Inject memory where it informs decisions
The system SHALL include the digest in the planner's input and in the coder brief (after the latest-failure section), and SHALL NOT inject it into reviewer or integrator inputs.

#### Scenario: Coder sees prior failures
- **WHEN** the coder runs for a project whose last run failed at the test step
- **THEN** its brief contains a project-history section naming that failure

### Requirement: Keep the digest immutable during a run
The system SHALL snapshot the digest at submit; retries within the run reuse the same digest while attempt feedback accumulates separately.

#### Scenario: Retry brief stays stable
- **WHEN** a run retries after a failure
- **THEN** the history section is identical to the first attempt's, with new attempt detail added on top

