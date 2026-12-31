# budget-and-stall-guards Specification

## Purpose
TBD - created by archiving change budget-and-stall-guards. Update Purpose after archive.
## Requirements
### Requirement: Token budget breaches fail the run immediately
When cumulative known token usage crosses the run `max_tokens` budget between steps, the run SHALL end FAILED with a budget-exceeded error naming the amounts, without heuristic fallback.

#### Scenario: Budget exceeded between steps
- **WHEN** cumulative usage after a step exceeds max_tokens
- **THEN** the run ends FAILED promptly with a budget-exceeded error and no integrate step runs

### Requirement: Stall threshold configurable per run
`stall_gate_after` SHALL be accepted on submit surfaces (service field, MCP argument, CLI flag, RunConfig), validated >= 0, and preserved across retries via stored submit parameters.

#### Scenario: Retry preserves escalation setting
- **WHEN** a run with stall_gate_after=2 is retried
- **THEN** the retry also escalates at 2 identical failures instead of failing immediately

