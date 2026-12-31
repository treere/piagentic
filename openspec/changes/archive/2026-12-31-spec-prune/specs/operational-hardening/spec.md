## REMOVED Requirements
### Requirement: Workspace lock is released by the OS on process death
Cross-process workspace locking SHALL use an OS-held file lock, so a killed process cannot leave the workspace busy forever.

#### Scenario: Process dies holding the lock
- **WHEN** a process holding the workspace lock exits without unlocking
- **THEN** the next run can acquire the lock
### Requirement: Workspace secrets are redacted by exact value
Values loaded from a workspace `.env` snapshot SHALL be registered for redaction so they do not appear in stored events or exports.

#### Scenario: Secret leaks into command output
- **WHEN** command output contains a value from the workspace `.env`
- **THEN** the stored event payload shows the redacted placeholder instead
### Requirement: Coder patches apply atomically
All coder edits for a step SHALL be validated in memory before any file is written.

#### Scenario: Second edit anchor missing
- **WHEN** one edit in a batch does not match its file
- **THEN** no file from that batch is modified
### Requirement: Verification does not survive code changes
A passing verification step SHALL stop counting once the coder successfully changes code afterwards.

#### Scenario: Code changes after tests pass
- **WHEN** the pipeline runs coder after a passing test step and then finishes
- **THEN** `done_when.tests_passed` is reported unmet unless verification runs again
### Requirement: History reads do not load full run blobs
Project summarization and statistics SHALL use light-column/aggregate queries instead of loading every run row and querying events per run.

#### Scenario: Stats over a large store
- **WHEN** stats are computed over thousands of runs
- **THEN** results are the same as before, computed from aggregate queries
