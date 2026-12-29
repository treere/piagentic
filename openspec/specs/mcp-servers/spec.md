# mcp-servers Specification

## Purpose
TBD - created by archiving change devswarm-dir-and-mcp. Update Purpose after archive.
## Requirements
### Requirement: Declare MCP servers in config
The system SHALL support `[mcp.servers.<name>]` definitions with stdio (`command`, optional `args`/`env`) or HTTP (`url`, optional `headers`) transports plus an optional `tools` allowlist, and per-agent attach via `mcp = [...]` referencing declared servers.

#### Scenario: Agent declares a known server
- **WHEN** an agent lists a declared server in `mcp`
- **THEN** loading succeeds and the server is available to that agent's model calls

#### Scenario: Agent references an unknown server
- **WHEN** an agent lists a server with no matching `[mcp.servers.<name>]`
- **THEN** loading fails with an error naming the agent and the server

### Requirement: Activate MCP only with a real model
The system SHALL run MCP-attached agents with their servers as toolsets only when a model resolves; otherwise it SHALL skip MCP, keep the typed output contract, and record a warning on the run.

#### Scenario: Heuristic fallback ignores MCP safely
- **WHEN** an agent with servers attached runs without a configured model
- **THEN** the step completes via fallback, MCP is not contacted, and a warning is recorded

#### Scenario: Tool allowlist is enforced
- **WHEN** a server declares a `tools` allowlist
- **THEN** the agent can only call the listed tools through that server

