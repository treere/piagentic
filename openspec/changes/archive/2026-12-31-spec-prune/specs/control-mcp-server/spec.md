## REMOVED Requirements
### Requirement: Expose read resources for projects and runs
The system SHALL expose read-only MCP resources for the project list, a project's runs, a run record, and a run's event tail, mirroring the corresponding tool reads.

#### Scenario: Client reads a run as a resource
- **WHEN** a client reads the run resource for a known id
- **THEN** it receives the same record payload as the status tool
### Requirement: MCP submit accepts a task kind override
The `run_submit` tool SHALL accept an optional `task_kind` argument with the same values and default as the HTTP field.

#### Scenario: MCP client forces a kind
- **WHEN** an MCP client submits with `task_kind = "refactor"`
- **THEN** the run routes steps as refactor regardless of planner output
### Requirement: MCP submit accepts pipeline_name
The `run_submit` tool SHALL accept an optional `pipeline_name` argument with the same validation and resolution as the HTTP field.

#### Scenario: MCP client selects a workflow
- **WHEN** an MCP client submits with `pipeline_name = "review-only"`
- **THEN** the review-only pipeline runs and its source is recorded
