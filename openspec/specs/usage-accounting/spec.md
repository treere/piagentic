# usage-accounting Specification

## Purpose
TBD - created by archiving change correctness-usage-budget. Update Purpose after archive.
## Requirements
### Requirement: Record token usage per agent step
The system SHALL capture input/output token usage from each model call and record it on the step event (`tokens_in`/`tokens_out`, as a delta since the agent session's previous step, including the session's first call). The run-level token total SHALL be the sum of usage across all agent sessions in the run (not the maximum single session), and SHALL be monotonic even if a session is evicted after a step timeout.

#### Scenario: Coder call records its tokens
- **WHEN** an agent step completes a model call
- **THEN** its step event includes `tokens_in` and `tokens_out` as reported by the provider, including for the session's first call

#### Scenario: Run total sums across sessions
- **WHEN** planner, coder and reviewer sessions each report usage in one run
- **THEN** the run's recorded total equals the sum across sessions and is the value checked against `max_tokens`

#### Scenario: Provider omits usage
- **WHEN** a provider returns no usage information
- **THEN** the step event omits token fields (read as unknown), and no values are fabricated

### Requirement: Enforce an optional per-run token budget
The system SHALL accept an optional `max_tokens` (0 = unlimited) and, between steps, end the run as FAILED with a budget-exceeded error when cumulative known usage exceeds it.

#### Scenario: Budget exceeded mid-run
- **WHEN** cumulative usage crosses the configured budget after a step
- **THEN** the run stops, releases the workspace lock, and reports the budget error (no integrate step runs)

#### Scenario: Unlimited by default
- **WHEN** `max_tokens` is unset or 0
- **THEN** no budget enforcement applies

### Requirement: Aggregate usage in stats
The system SHALL include total input/output tokens (overall, per model, and per workspace where known) in `stats` output.

#### Scenario: User checks cost drivers
- **WHEN** a user runs stats
- **THEN** token totals per model are printed alongside outcome/duration aggregates

