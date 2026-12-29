# ui-submit Specification

## Purpose
TBD - created by archiving change ui-submit-and-diff. Update Purpose after archive.
## Requirements
### Requirement: Submit runs from the dashboard
The system SHALL provide a submit modal (task, workspace directory or project context, max-iterations, push flag) with inline validation that posts to `POST /runs` and navigates to the live run detail on success. Opened from a project, the workspace is prefilled and locked to that project; opened globally, it offers a picker of known projects plus a custom path. Model selection is not offered here: models are configured per agent/step in the project pipeline.

#### Scenario: User submits from the browser
- **WHEN** a user fills the form with a workspace inside the allowed roots and submits
- **THEN** the dashboard shows the new run detail and follows its live progress

#### Scenario: User submits inside a project
- **WHEN** a user opens submit from a project view and submits a task
- **THEN** the run targets that project with the workspace locked in the modal

#### Scenario: Server rejects the workspace
- **WHEN** the service responds 422 for a workspace outside the allowed roots
- **THEN** the modal displays the rejection reason inline without navigating away

### Requirement: Retry a finished run with identical parameters
The system SHALL offer an inline two-step retry action on finished runs that resubmits the persisted original request as a new run, with toast feedback on busy workspaces.

#### Scenario: User retries a failed run
- **WHEN** a user confirms retry on a run with outcome FAILED
- **THEN** a new run starts with identical parameters and the dashboard follows it

#### Scenario: Retry on a busy workspace
- **WHEN** a user confirms retry on a run whose workspace has an active run
- **THEN** the service responds 409 and the dashboard reports that the workspace is busy via toast

