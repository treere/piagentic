# task-classification — delta

## MODIFIED Requirements

### Requirement: Steps route by kind conditions
A step MAY declare `when`, a condition over `kind` using `==`/`!=` (and ordering operators for `risk`), combined with `&&`. Values MAY be bare or quoted identifiers (`kind == "bugfix"` and `kind == bugfix` are equivalent). The effective kind for evaluating `when` SHALL be: the operator's explicit `task_kind` when set (even before any planner step has run), else the planner-reported kind, else the heuristic classification. Conditions SHALL be validated at config load: unknown kind/risk literals, ordering operators on `kind`, and malformed expressions are load errors naming the offending value and step. Steps whose condition is false SHALL be skipped: recorded as skipped, consuming no retry budget, and never gated.

#### Scenario: Bugfix pipeline routes per kind
- **WHEN** a `kind == "bugfix"` reproduce step and a `kind == "feature"` design step exist in one pipeline
- **THEN** a bugfix run executes only the reproduce step (design step recorded as skipped), and vice versa

#### Scenario: Explicit task_kind wins before the plan step
- **WHEN** a run is submitted with `task_kind = "feature"`, the task text heuristically classifies as bugfix, and a step declares `when = 'kind == "bugfix"'`
- **THEN** that step is skipped, because the explicit operator kind governs `when` evaluation from the first step

#### Scenario: Quoted when literals
- **WHEN** a step declares `when = 'kind != "chore"'`
- **THEN** the condition evaluates normally for any kind (quoted and bare literals are equivalent)

#### Scenario: Typo in a kind literal is a load error
- **WHEN** a pipeline declares `when = 'kind == "bugffix"'`
- **THEN** config loading fails naming the unknown kind `bugffix` and the step
