## REMOVED Requirements
### Requirement: Trace each run end-to-end
The system SHALL emit an observability trace per run, with spans for agent invocations and tool calls, compatible with Logfire/OpenTelemetry.

#### Scenario: Run produces nested spans
- **WHEN** a run executes agents and tools
- **THEN** a run-level trace contains child spans for each agent phase and each tool call with duration and outcome

#### Scenario: Failures are recorded on spans
- **WHEN** an agent or tool fails
- **THEN** the corresponding span records the error status and a redacted error message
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
