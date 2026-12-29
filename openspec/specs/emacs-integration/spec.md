# emacs-integration Specification

## Purpose
TBD - created by archiving change emacs-integration. Update Purpose after archive.
## Requirements
### Requirement: Submit runs from Emacs
The system SHALL provide an Emacs command that prompts for a task (prefilled from the active region when present) and a workspace (defaulting to the current project root), posts to `POST /runs`, and opens the follow buffer for the new run.

#### Scenario: User submits from a project
- **WHEN** a user runs the submit command inside a project with the server reachable
- **THEN** a run is created and its follow buffer opens, tracking to terminal outcome

#### Scenario: Server unreachable
- **WHEN** the service cannot be reached
- **THEN** Emacs shows a clear error message without freezing the editor

### Requirement: List and inspect runs
The system SHALL provide an auto-refreshing runs buffer (tabulated list) and a detail buffer (header, phase history, verdicts, branch/commit, warnings) with RET navigation from list to detail.

#### Scenario: User browses runs
- **WHEN** a user opens the list and presses RET on a row
- **THEN** the detail buffer shows the run's current state and keeps updating while active

### Requirement: Retry, cancel, and view diffs from Emacs
The system SHALL offer retry/cancel actions on finished/active runs and render the branch diff in `diff-mode` via the existing endpoints.

#### Scenario: User retries a failed run
- **WHEN** a user triggers retry in a detail buffer
- **THEN** a new run starts with identical parameters and its buffer opens

#### Scenario: User views the diff
- **WHEN** a user requests the diff of a run with a committed branch
- **THEN** the unified patch renders in `diff-mode` with hunk navigation

