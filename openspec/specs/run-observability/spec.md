# run-observability Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Structured run events and logs
The system SHALL record structured events for state transitions, agent verdicts, and final run outcome.

#### Scenario: State transition is logged
- **WHEN** the orchestrator moves between phases
- **THEN** an event is emitted containing run id, from/to phase, and timestamp

#### Scenario: Agent step records model and duration
- **WHEN** an agent step completes
- **THEN** its event includes the effective model (or `heuristic`), wall-clock duration, and token usage when the provider reports it

#### Scenario: Final result is inspectable
- **WHEN** a run finishes (DONE or FAILED)
- **THEN** the run record includes outcome, phase history, iteration count, `finished_at` stamped at exit (so durations are real), and references to produced artifacts (branch/commit, test report)

#### Scenario: Events are persisted to the run store
- **WHEN** any run event is emitted for a service-managed run
- **THEN** the event is appended to the queryable run store in addition to traces/logs, so it can be replayed and streamed later

### Requirement: Secret-safe telemetry
The system SHALL redact secrets and sensitive environment values from logged tool arguments and trace attributes.

#### Scenario: Secret value is not emitted
- **WHEN** a tool call includes an argument or environment value marked sensitive
- **THEN** the emitted trace/log contains a redacted placeholder instead of the raw value

### Requirement: Streamed tool events persist like step events
`tool_call` and `tool_result` events SHALL be stored in the run event stream and replayed to late subscribers identically to other kinds.

#### Scenario: Late subscriber replays tool activity
- **WHEN** a client opens the event stream after tool calls happened
- **THEN** the replay includes the tool_call/tool_result events in order

### Requirement: Throttled progress events during long steps
When a sink is bound, tool-event streaming SHALL emit a `progress` event (tool-call count, elapsed ms) at most every ~10 tool events during a step, so long executions show liveness without flooding the store.

#### Scenario: Long coder step stays visible
- **WHEN** a coder performs dozens of tool calls
- **THEN** subscribers see periodic progress events between tool_call events

