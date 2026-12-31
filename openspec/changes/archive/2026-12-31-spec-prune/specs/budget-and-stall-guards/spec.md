## MODIFIED Requirements
### Requirement: Token budget breaches fail the run immediately
When cumulative known token usage crosses the run `max_tokens` budget between steps, the run SHALL end FAILED with a budget-exceeded error naming the amounts, without heuristic fallback.

#### Scenario: Budget exceeded between steps
- **WHEN** cumulative usage after a step exceeds max_tokens
- **THEN** the run ends FAILED promptly with a budget-exceeded error and no integrate step runs
## REMOVED Requirements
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
