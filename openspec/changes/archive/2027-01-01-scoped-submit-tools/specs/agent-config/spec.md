# agent-config — delta

## ADDED Requirements

### Requirement: Scoped native task-submission tools
Agents MAY declare the reserved tool names `submit_task` and `list_recent_tasks` in `tools` (same declarative convention as `command` → `bash`). Piagentic SHALL inject them as native tools bound to the calling run: `submit_task` accepts only `title`, `description`, `kind` (bugfix|feature|refactor|docs|chore) and `priority` (low|normal|high|urgent) — no directory, push, worktree, cancel or answer parameters — and SHALL enforce server-side guards: workspace fixed to the calling run's, a per-run submission cap, and rejection of titles duplicating queued/running/recent runs in the workspace. Successful submissions SHALL be queued as child runs inheriting the parent run's config with the classified `taskKind`, linked to the parent via `parentRunId` with the `priority` recorded. `list_recent_tasks` SHALL be read-only (run id, task title, status). The reserved names SHALL never be passed to the agent session as built-in tools.

#### Scenario: Triage agent queues classified work
- **WHEN** an agent declaring `submit_task` submits a task with a valid kind and priority
- **THEN** a child run is queued in the same workspace with that taskKind, linked to the submitting run as parent

#### Scenario: Duplicate and invalid submissions are rejected in-band
- **WHEN** the agent submits a duplicate title or an unknown kind
- **THEN** the tool returns an error describing the reason and no run is created

#### Scenario: Runaway agent hits the cap
- **WHEN** an agent submits more tasks than the per-run cap allows
- **THEN** further submissions are rejected with a cap error while already-queued children proceed
