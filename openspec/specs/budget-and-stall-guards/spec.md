# budget-and-stall-guards Specification

## Purpose
TBD - created by archiving change budget-and-stall-guards. Update Purpose after archive.
## Requirements
### Requirement: Token budget breaches fail the run immediately
When a model call breaches its usage limit, the step SHALL fail without heuristic fallback, no retries SHALL be spent on it, and the run SHALL end FAILED with a token-budget error naming the step.

#### Scenario: Per-call cap breached
- **WHEN** a coder call exceeds the run's token budget (max_tokens set)
- **THEN** the run ends FAILED promptly with a budget-exceeded error and no placeholder fallback file is written for that step

### Requirement: Identical repeated failures stop early
When the same step fails twice in a row with the same normalized failure feedback, the run SHALL stop with a no-progress error instead of exhausting the iteration budget.

#### Scenario: Hopeless task repeats itself
- **WHEN** a step's failure feedback repeats verbatim on the next attempt
- **THEN** the run ends FAILED naming the repeated failure, without further attempts

#### Scenario: Different failures keep retrying
- **WHEN** consecutive failures on a step have different feedback
- **THEN** normal retry budget applies unchanged

### Requirement: Unlimited budgets are announced
A run started with no token budget (`max_tokens = 0`) SHALL emit a `budget_warning` event at start.

#### Scenario: Uncapped long run
- **WHEN** a run starts with max_tokens 0
- **THEN** subscribers see a budget_warning event for that run id

### Requirement: Stall threshold configurable per run
`stall_gate_after` SHALL be accepted on submit surfaces (service field, MCP argument, CLI flag, RunConfig), validated >= 0, and preserved across retries via stored submit parameters.

#### Scenario: Retry preserves escalation setting
- **WHEN** a run with stall_gate_after=2 is retried
- **THEN** the retry also escalates at 2 identical failures instead of failing immediately

