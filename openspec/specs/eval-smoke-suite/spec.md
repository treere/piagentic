# eval-smoke-suite Specification

## Purpose
TBD - created by archiving change eval-smoke-suite. Update Purpose after archive.
## Requirements
### Requirement: Deterministic end-to-end eval scenarios
The test suite SHALL include scripted-model scenarios covering: toolreading bugfix through the real pipeline, risk-gate pause/resume ordering, and memory recall visibility — all offline and deterministic.

#### Scenario: Scripted coder reads then patches
- **WHEN** the bugfix eval runs
- **THEN** the pipeline completes DONE and the target file contains the fix produced from tool-read content

### Requirement: Live eval is opt-in only
A live-model scenario SHALL run only when `DEV_SWARM_EVAL_LIVE=1` is set; otherwise it SHALL be skipped without network access.

#### Scenario: Default run skips live eval
- **WHEN** the suite runs without the env flag
- **THEN** the live scenario reports skipped and no model call is made

