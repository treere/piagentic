# usage-accounting Specification

## Purpose
TBD - created by archiving change correctness-usage-budget. Update Purpose after archive.
## Requirements
### Requirement: Record token usage per agent step
The system SHALL capture input/output token usage from each model call (native and custom-endpoint paths) and record it on the step event; heuristic steps record no usage.

#### Scenario: Coder call records its tokens
- **WHEN** an agent step completes a model call
- **THEN** its step event includes `tokens_in` and `tokens_out` as reported by the provider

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

