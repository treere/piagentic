## REMOVED Requirements

### Requirement: Inspect project memory over MCP
The MCP control server SHALL provide a `memory_list` tool returning a workspace's memory entries (newest first, bounded), erroring for unknown projects. It SHALL NOT expose other workspaces' entries.

#### Scenario: Client reads memory
- **WHEN** an MCP client lists memory for a known project
- **THEN** it receives that project's entries only

### Requirement: Delete memory entries over MCP
The `memory_delete` tool SHALL delete one entry scoped to the resolved project/workspace, erroring on unknown project or entry.

#### Scenario: MCP client prunes a bad memory
- **WHEN** a client deletes an entry by id for the right project
- **THEN** later memory_list calls no longer include it
