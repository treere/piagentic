# ui-diff Specification

## Purpose
TBD - created by archiving change ui-submit-and-diff. Update Purpose after archive.
## Requirements
### Requirement: Expose the run branch diff over HTTP
The system SHALL expose `GET /runs/{id}/diff` returning per-file stat plus the unified diff of the run branch against its base, truncated with an explicit flag when over the cap.

#### Scenario: Client fetches a finished run's diff
- **WHEN** a client calls the diff endpoint for a DONE run with a committed branch
- **THEN** it receives file stats and the unified diff, or a truncation notice when capped

#### Scenario: Diff for unknown run
- **WHEN** a client calls the diff endpoint with an unknown id
- **THEN** the service responds `404`

#### Scenario: Run without a branch yet
- **WHEN** a client calls the diff endpoint for a run with no committed branch
- **THEN** the service responds `409` with a clear message

### Requirement: Render the diff in the run detail
The system SHALL render the diff in a dedicated tab with a per-file list (additions/deletions), the unified patch with copy buttons, and a truncation notice when capped.

#### Scenario: User opens diff of a finished run
- **WHEN** a user opens the Diff tab of a DONE run
- **THEN** per-file additions/deletions and the unified patch are displayed with copy support

