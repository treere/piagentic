# control-mcp-server — delta

## MODIFIED Requirements

### Requirement: Expose project and run control as MCP tools
The daemon SHALL serve the MCP control tools itself at the Streamable HTTP endpoint `/mcp` (same listener and token auth as the REST API), with tools bound directly to the daemon's store and executor: list projects, list a project's runs, submit a task, fetch run status, tail run events, retry and cancel a run, fetch a run's branch diff, and summarize usage/outcome statistics, with structured JSON results matching the HTTP API's shapes. There SHALL NOT be a separate MCP process or `piagentic mcp` command; when the daemon is up, HTTP and MCP are both up.

#### Scenario: Client submits and follows a run
- **WHEN** an MCP client calls the submit tool for a valid workspace and then polls status/events tools
- **THEN** a run is created through the same executor path as the HTTP API and its lifecycle is observable tool by tool

#### Scenario: Client reads a run diff
- **WHEN** an MCP client calls the diff tool for a finished run with a committed branch
- **THEN** it receives per-file stats and the truncated unified diff (404-class errors for unknown runs, conflict-class for runs without a branch)

#### Scenario: MCP endpoint requires the daemon token
- **WHEN** the daemon is configured with a token and an MCP client connects without it
- **THEN** the request is rejected like any other API route and no tool executes

### Requirement: Enforce service-identical safety semantics
MCP submissions SHALL be validated in-process with the same semantics as HTTP submissions (workspace exists, is a git repository, within the daemon's configured allowed roots, safe defaults: no push, no PR, no worktree unless requested), surfacing failures as tool errors with the same messages. Successful submissions SHALL auto-register the workspace in the project registry, exactly like HTTP submits.

#### Scenario: Workspace outside allowed roots
- **WHEN** an MCP client submits to a workspace outside the configured roots
- **THEN** the tool errors and no run is started
