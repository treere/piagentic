# risk-based-merge Specification

## Purpose
TBD - created by archiving change risk-based-merge-policy. Update Purpose after archive.
## Requirements
### Requirement: Post-change risk assessment with deterministic floors
After review, run context SHALL carry `risk` (low|medium|high) from the reviewer verdict, raised to at least the deterministic floor implied by sensitive paths, lockfiles, and diff size. A `risk_assessed` event SHALL record level, reason, and signals.

#### Scenario: Sensitive path cannot be low risk
- **WHEN** a change touches auth/ code and the model rates it low
- **THEN** the assessed risk is at least medium with the path signal recorded

#### Scenario: Trivial docs change
- **WHEN** a docs-only change has no floor signals
- **THEN** assessed risk is low unless the model rates higher

### Requirement: Conditional approval gates
A step MAY declare `gate_if` with an expression over `kind` and `risk`; the approval wait SHALL fire only when the expression is true (or `gate = true`). Unassessed `risk` SHALL be the literal `unknown` for evaluation.

#### Scenario: Gate only on risky integration
- **WHEN** integrate has `gate_if = 'risk != "low"'` and assessed risk is low
- **THEN** integration proceeds without asking

#### Scenario: Unknown risk asks
- **WHEN** gate_if is evaluated before any review (risk unknown) and the expression is `risk != "low"`
- **THEN** approval is requested (fail-safe)

### Requirement: Risk-gated auto-merge
When `[project] auto_merge_below` is set and assessed risk is at or below it, the integrator SHALL merge the task branch into the base branch (ff-only, else merge commit; conflicts abort cleanly and fail integration). Auto-merge SHALL NOT occur for unknown risk, and SHALL NOT target main/master unless that base branch was explicitly configured. Pushing a default branch remains refused.

#### Scenario: Low-risk change merges itself
- **WHEN** risk=low, threshold=low, and the pipeline reaches integrate
- **THEN** the base branch contains the change and the result records the merge commit

#### Scenario: High-risk change is not merged
- **WHEN** assessed risk exceeds the threshold
- **THEN** integration ends on the task branch as today (push/PR per existing flags)

