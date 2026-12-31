## REMOVED Requirements

### Requirement: Project memory endpoints
The service SHALL expose `GET /projects/{id}/memory` (entries newest-first, bounded) and `DELETE /projects/{id}/memory/{entry_id}` (workspace-scoped), both token-gated like other project routes, 404 for unknown project or entry.

#### Scenario: Operator inspects memory
- **WHEN** a client fetches a project's memory
- **THEN** it receives that workspace's entries only

#### Scenario: Delete is scoped
- **WHEN** a client deletes an entry id belonging to another workspace via this project's route
- **THEN** the response is 404 and the other entry remains
