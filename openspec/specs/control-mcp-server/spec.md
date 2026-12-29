# control-mcp-server Specification

## Purpose
TBD - created by archiving change human-approval-gates. Update Purpose after archive.
## Requirements
### Requirement: Approve a waiting run over MCP
The MCP control server SHALL provide a `run_approve` tool (run_id, decision) resolving a pending gate, erroring when the run is unknown or not waiting.

#### Scenario: MCP client approves a gated run
- **WHEN** an MCP client calls the approve tool for a waiting run
- **THEN** the gated step proceeds and the decision is visible in run events

### Requirement: Expose project and run control as MCP tools
The system SHALL provide typed MCP tools to list projects, list a project's runs, submit a task, fetch run status, tail run events, retry and cancel a run, fetch a run's branch diff, and summarize usage/outcome statistics, with structured JSON results matching the HTTP API's shapes.

#### Scenario: Client submits and follows a run
- **WHEN** an MCP client calls the submit tool for a valid workspace and then polls status/events tools
- **THEN** a run is created through the same executor path as the HTTP API and its lifecycle is observable tool by tool

#### Scenario: Client reads a run diff
- **WHEN** an MCP client calls the diff tool for a finished run with a committed branch
- **THEN** it receives per-file stats and the truncated unified diff (404-class errors for unknown runs, conflict-class for runs without a branch)

### Requirement: Enforce service-identical safety semantics
The system SHALL apply the same workspace validation (exists, git repository, configured allowed roots), per-workspace busy lock, and safe defaults (no push, no PR, no worktree unless requested) to MCP submissions as to HTTP submissions, surfacing failures as tool errors with the same messages.

#### Scenario: Workspace outside allowed roots
- **WHEN** an MCP client submits to a workspace outside the configured roots
- **THEN** the tool errors and no run is started

#### Scenario: Busy workspace
- **WHEN** an MCP client submits to a workspace with an active run
- **THEN** the tool errors as busy and the active run is untouched

### Requirement: Serve over stdio by default with optional HTTP transport
The system SHALL run as an MCP server over stdio when launched without transport options, and SHALL support a streamable-HTTP transport via explicit host/port flags, in both cases backed by the same store and executor configuration (db path, allowed roots, optional pipeline config override).

#### Scenario: Client launches the server as a subprocess
- **WHEN** an MCP client starts the server command with allowed roots
- **THEN** tools become available without any separately running HTTP service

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

### Requirement: Inspect project memory over MCP
The MCP control server SHALL provide a `memory_list` tool returning a workspace's memory entries (newest first, bounded), erroring for unknown projects. It SHALL NOT expose other workspaces' entries.

#### Scenario: Client reads memory
- **WHEN** an MCP client lists memory for a known project
- **THEN** it receives that project's entries only

### Requirement: MCP submit accepts pipeline_name
The `run_submit` tool SHALL accept an optional `pipeline_name` argument with the same validation and resolution as the HTTP field.

#### Scenario: MCP client selects a workflow
- **WHEN** an MCP client submits with `pipeline_name = "review-only"`
- **THEN** the review-only pipeline runs and its source is recorded

### Requirement: MCP queue listing and queued cancel
The MCP server SHALL provide `queue_list`, and run cancellation SHALL handle queued runs (removal) distinctly from running ones.

#### Scenario: MCP client manages the queue
- **WHEN** a client lists the queue and cancels a queued entry
- **THEN** positions update and the cancelled entry never executes

### Requirement: Manage queued runs over MCP
The MCP server SHALL provide `queue_update` (partial parameter edit, queued-only) and `queue_promote` (move to head of its workspace queue) tools, alongside `queue_list` and queued-aware cancellation.

#### Scenario: MCP client reprioritizes
- **WHEN** a client promotes a queued run
- **THEN** that run is next for its workspace while other workspaces are unaffected

### Requirement: Delete memory entries over MCP
The `memory_delete` tool SHALL delete one entry scoped to the resolved project/workspace, erroring on unknown project or entry.

#### Scenario: MCP client prunes a bad memory
- **WHEN** a client deletes an entry by id for the right project
- **THEN** later memory_list calls no longer include it

