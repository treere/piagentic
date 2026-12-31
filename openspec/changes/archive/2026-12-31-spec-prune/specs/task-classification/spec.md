## MODIFIED Requirements
### Requirement: Steps route by kind conditions
A step MAY declare `when`, a condition over `kind` (`==`/`!=`) or `risk` (all comparison operators), combined with `&&`; values MAY be bare or quoted. The effective kind SHALL be the operator `task_kind` when set, else the planner kind, else the heuristic classification. False conditions SHALL skip the step (recorded, no retry budget), and conditions SHALL be validated at config load.

#### Scenario: Bugfix pipeline routes per kind
- **WHEN** a `kind == "bugfix"` reproduce step and a `kind == "feature"` design step exist in one pipeline
- **THEN** a bugfix run executes only the reproduce step (design step recorded as skipped), and vice versa

#### Scenario: Retry lands in a skipped branch
- **WHEN** a retry jump targets a step whose `when` is false for this run's kind
- **THEN** execution flows forward to the next matching step instead of running the skipped step

#### Scenario: Typo in a kind literal is a load error
- **WHEN** a pipeline declares `when = "kind == \"bugffix\""`
- **THEN** config loading fails naming the unknown kind
