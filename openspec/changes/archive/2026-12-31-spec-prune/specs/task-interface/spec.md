## MODIFIED Requirements
### Requirement: Launch the MCP control server from the CLI
The system SHALL provide an `mcp` subcommand (and a `piagentic-mcp` entry point) accepting `--db` and repeatable `--allowed-root`, starting the control MCP server on stdio; transport selection is available on the standalone entry point.

#### Scenario: Operator launches stdio server for a client
- **WHEN** an operator or MCP client runs the mcp command with an allowed root
- **THEN** the server starts on stdio ready for tool calls
## REMOVED Requirements
### Requirement: Approve a service run from the CLI
The system SHALL provide `dev-swarm approve <run_id>` (with a reject option) against a running service, honouring `DEV_SWARM_TOKEN` like other client commands.

#### Scenario: Approve from another terminal
- **WHEN** an operator runs the approve command for a waiting run
- **THEN** that run's gate resolves with the chosen decision
