# run-observability Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Trace each run end-to-end
The system SHALL emit an observability trace per run, with spans for agent invocations and tool calls, compatible with Logfire/OpenTelemetry.

#### Scenario: Run produces nested spans
- **WHEN** a run executes agents and tools
- **THEN** a run-level trace contains child spans for each agent phase and each tool call with duration and outcome

#### Scenario: Failures are recorded on spans
- **WHEN** an agent or tool fails
- **THEN** the corresponding span records the error status and a redacted error message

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

### Requirement: Bound the stored event tail
The system SHALL cap the number of stored events per run and report truncation.

#### Scenario: High-volume run exceeds the cap
- **WHEN** a run emits more events than the configured per-run limit
- **THEN** the store keeps the most recent events and marks the record as truncated

### Requirement: Model calls carry hard usage limits
Every model call SHALL carry a total-token limit derived from the run's max_tokens (when set) and a tool-calls limit guardrail. Breaches SHALL fail the step visibly instead of completing silently over budget.

#### Scenario: Single call exceeds budget
- **WHEN** one model call would exceed the run's token budget
- **THEN** the call is cut by the framework limit and the step fails with feedback

### Requirement: Per-agent histories stay bounded within a run
Seeded message histories SHALL be trimmed to a bounded number of complete turns (first turn plus most recent), never splitting a tool call from its result.

#### Scenario: Long retry chain
- **WHEN** an agent's history exceeds the turn cap
- **THEN** the next call receives a trimmed history whose tool pairs remain intact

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

