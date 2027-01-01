# run-queue — delta

## ADDED Requirements

### Requirement: One queue authority behind every client
All submissions (HTTP, CLI, MCP) SHALL enter the daemon's single per-workspace FIFO queues. No other process SHALL maintain its own executor queue or restore queued runs: queue positions, promotion, pause/resume and gate answers SHALL be served from the daemon's in-memory scheduling state backed by the persisted store.

#### Scenario: Cross-client queue coherence
- **WHEN** a run is submitted via MCP while another runs via HTTP on the same workspace
- **THEN** the MCP-submitted run waits behind the running one and both clients report the same queue position for it
