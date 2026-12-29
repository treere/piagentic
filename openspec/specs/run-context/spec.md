# run-context Specification

## Purpose
TBD - created by archiving change rich-step-feedback. Update Purpose after archive.
## Requirements
### Requirement: Keep a structured attempt history per run
The system SHALL record an attempt entry (step name, kind, success, summary, bounded detail) for every executed step, newest-first, instead of overwriting a single feedback string.

#### Scenario: Retry sees prior attempts
- **WHEN** a run returns to implementation after failures
- **THEN** the context holds each failed attempt with its step, summary, and detail within budget

#### Scenario: History is bounded
- **WHEN** attempts exceed the context budget
- **THEN** oldest detail is dropped first while the newest attempts stay complete

### Requirement: Capture command outputs as shared context
The system SHALL store bounded stdout/stderr tails of command steps keyed by step name, available to later agent steps in the same run.

#### Scenario: Coder sees lint output
- **WHEN** a command step ran before a coder retry
- **THEN** the coder brief includes that step's output tail

### Requirement: Build budgeted role briefs
The system SHALL assemble per-role briefs (coder: plan + latest review verdict with requested changes + latest test output + recent commands; reviewer: diff + report + recent command outputs) within a total budget, newest-first.

#### Scenario: Reviewer verdict reaches the coder whole
- **WHEN** a review rejects with requested changes
- **THEN** the next coder brief contains the full verdict, not a collapsed line

#### Scenario: Stored tails are secret-safe
- **WHEN** command output contains secret-looking values
- **THEN** the briefed text is redacted like other telemetry

### Requirement: Shared context pack per run
The run context SHALL carry one bounded context pack (file tree plus planner-declared files_to_touch contents, capped and redacted), built once and consumed by planner prompt, coder brief, and reviewer prompt.

#### Scenario: Pack built after planning
- **WHEN** the planner declares files_to_touch
- **THEN** later roles receive those contents from the pack without re-reading the files

