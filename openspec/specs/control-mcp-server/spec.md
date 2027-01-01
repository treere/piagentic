# control-mcp-server Specification

## Purpose
TBD - created by archiving change human-approval-gates. Update Purpose after archive.
## Requirements
### Requirement: Answer a waiting run over MCP
The MCP control server SHALL provide a `run_answer` tool (run_id, decision `approve`|`revise`|`reject`, optional text) resolving a pending gate, erroring when the run is unknown or not waiting.

#### Scenario: MCP client answers a gated run
- **WHEN** an MCP client calls the answer tool for a waiting run
- **THEN** the gated step proceeds (or revises/fails per decision) and the decision is visible in run events

### Requirement: Expose project and run control as MCP tools
The system SHALL provide typed MCP tools to list projects, list a project's runs, submit a task, fetch run status, tail run events, retry and cancel a run, fetch a run's branch diff, and summarize usage/outcome statistics, with structured JSON results matching the HTTP API's shapes. The MCP server SHALL be a stateless client of the daemon HTTP API: it SHALL NOT own a run store or executor, and every tool SHALL be implemented as a call to the daemon (default `http://127.0.0.1:8765`, overridable with `--server`).

#### Scenario: Client submits and follows a run
- **WHEN** an MCP client calls the submit tool for a valid workspace and then polls status/events tools
- **THEN** a run is created through the same executor path as the HTTP API and its lifecycle is observable tool by tool

#### Scenario: Client reads a run diff
- **WHEN** an MCP client calls the diff tool for a finished run with a committed branch
- **THEN** it receives per-file stats and the truncated unified diff (404-class errors for unknown runs, conflict-class for runs without a branch)

#### Scenario: Daemon unreachable
- **WHEN** an MCP client calls any tool while the daemon is not reachable
- **THEN** the tool returns an error naming the daemon as unreachable and starts nothing

### Requirement: Enforce service-identical safety semantics
MCP submissions SHALL be validated by the daemon with the same semantics as HTTP submissions (workspace exists, is a git repository, within the daemon's configured allowed roots, safe defaults: no push, no PR, no worktree unless requested), surfacing failures as tool errors with the same messages. The MCP process itself SHALL NOT enforce its own allowed roots or open the store.

#### Scenario: Workspace outside allowed roots
- **WHEN** an MCP client submits to a workspace outside the configured roots
- **THEN** the tool errors and no run is started

### Requirement: Serve over stdio by default with optional HTTP transport
The system SHALL run as an MCP server over stdio when launched without transport options, and SHALL support a streamable-HTTP transport via explicit host/port flags, in both cases backed by the same store and executor configuration (db path, allowed roots, optional pipeline config override).

#### Scenario: Client launches the server as a subprocess
- **WHEN** an MCP client starts the server command with allowed roots
- **THEN** tools become available without any separately running HTTP service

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

