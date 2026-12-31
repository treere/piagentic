## REMOVED Requirements

### Requirement: CLI memory management
`dev-swarm memory` SHALL list a workspace's entries from `--db` (default `.dev_swarm.db`), support `--forget <id>` for one entry and `--clear-all` for the workspace. `--dir` defaults to the current directory.

#### Scenario: Terminal cleanup
- **WHEN** an operator runs memory --forget 3 against the service db
- **THEN** entry 3 for that workspace is removed and the rest remain
