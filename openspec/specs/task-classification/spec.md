# task-classification Specification

## Purpose
TBD - created by archiving change task-kind-routing. Update Purpose after archive.
## Requirements
### Requirement: Tasks are classified into kinds
Every run SHALL classify its task into exactly one kind (`bugfix`, `feature`, `refactor`, `docs`, `chore`): by the planner when it runs, otherwise by a deterministic keyword heuristic over the task text. The classification SHALL be recorded as a `classified` event with its source.

#### Scenario: Planner classifies a bugfix
- **WHEN** a run with a planner step fixes a crash
- **THEN** the run context kind is `bugfix` and a `classified` event names source `planner`

#### Scenario: No-model heuristic classification
- **WHEN** no planner step runs (or no model is configured)
- **THEN** the kind comes from the task text keywords (e.g. a task mentioning a crash classifies `bugfix`)

### Requirement: Operator override wins over classification
A submit MAY set `task_kind` (default `auto`); when set, it SHALL override planner and heuristic classification for the whole run and be preserved across retries.

#### Scenario: Operator forces docs routing
- **WHEN** a run is submitted with `task_kind = "docs"` and the planner says `feature`
- **THEN** routing uses `docs` and the override is visible in events

### Requirement: Steps route by kind conditions
A step MAY declare `when`, a condition over `kind` (`==`, `!=`, `in`, `not in`, combined with `and`/`or`/`not`). Steps whose condition is false SHALL be skipped: recorded as skipped, consuming no retry budget, and never gated. Conditions SHALL be validated at config load (unknown kinds or malformed expressions are errors).

#### Scenario: Bugfix pipeline routes per kind
- **WHEN** a `kind == "bugfix"` reproduce step and a `kind == "feature"` design step exist in one pipeline
- **THEN** a bugfix run executes only the reproduce step (design step recorded as skipped), and vice versa

#### Scenario: Retry lands in a skipped branch
- **WHEN** a retry jump targets a step whose `when` is false for this run's kind
- **THEN** execution flows forward to the next matching step instead of running the skipped step

#### Scenario: Typo in a kind literal is a load error
- **WHEN** a pipeline declares `when = "kind == \"bugffix\""`
- **THEN** config loading fails naming the unknown kind

