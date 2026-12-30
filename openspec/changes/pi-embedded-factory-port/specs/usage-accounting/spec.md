# usage-accounting — delta

## MODIFIED Requirements

### Requirement: Record token usage per agent step
The system SHALL capture input/output token usage from each model call and
record it on the step event (`tokens_in`/`tokens_out`, as a delta since the
agent session's previous step, including the session's first call). The
run-level token total SHALL be the sum of usage across all agent sessions
in the run (not the maximum single session), and SHALL be monotonic even if
a session is evicted after a step timeout.

#### Scenario: Coder call records its tokens
- **WHEN** an agent step completes a model call
- **THEN** its step event includes `tokens_in` and `tokens_out` as reported by the provider, including for the session's first call

#### Scenario: Run total sums across sessions
- **WHEN** planner, coder and reviewer sessions each report usage in one run
- **THEN** the run's recorded total equals the sum across sessions and is the value checked against `max_tokens`

#### Scenario: Provider omits usage
- **WHEN** a provider returns no usage information
- **THEN** the step event omits token fields (read as unknown), and no values are fabricated
