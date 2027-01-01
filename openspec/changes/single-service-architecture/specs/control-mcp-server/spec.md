# control-mcp-server — delta

## MODIFIED Requirements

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
