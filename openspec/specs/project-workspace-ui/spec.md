# project-workspace-ui Specification

## Purpose
TBD - created by archiving change project-workspace-ui. Update Purpose after archive.
## Requirements
### Requirement: Browse known projects
The system SHALL provide a Projects view listing known projects (discovered under the configured allowed roots and from run history) with name, path, config presence, run count, last outcome/time, and an active-run badge.

#### Scenario: User opens the projects list
- **WHEN** a user navigates to the Projects view
- **THEN** each known project appears as a card/row with its summary, sorted by last activity

#### Scenario: Project without runs yet
- **WHEN** a discovered repository has no recorded runs
- **THEN** it still appears (zero runs) so a task can be created in it

### Requirement: Open a project and see only its runs
The system SHALL provide a project view at a deep-linkable URL showing the project's header (path, config source) and only that workspace's runs, updating live.

#### Scenario: User works inside a project
- **WHEN** a user opens a project
- **THEN** the runs table shows only that project's runs, live-updating through outcomes

### Requirement: Create tasks inside a project
The system SHALL let a user create a task scoped to the open project (workspace prefilled and locked in the submit modal), and let global submit pick a project from known projects or a custom path.

#### Scenario: Submit from the project view
- **WHEN** a user clicks New task in a project view and submits
- **THEN** the run targets that project without editing the workspace field

#### Scenario: Submit from the global view
- **WHEN** a user opens submit globally and picks a known project
- **THEN** the workspace is filled from the picker and the run starts there

