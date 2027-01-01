# Proposal: scoped-submit-tools

## Why

The triage use case — an agent that analyzes user feedback, classifies
it, and queues the resulting tasks autonomously — should not be given
the generic MCP control surface (submit/cancel/answer/promote/push:
far more power than triage needs, and dangerous unattended), nor does
it need daemon-side fan-out machinery yet. The middle ground chosen
with the user: **scoped native tools** declared in the agent's
existing `tools` list, limited by construction.

## What Changes

- Agents MAY declare reserved tool names `submit_task` and
  `list_recent_tasks` in `tools` (same declarative convention as the
  existing pseudo-name `command` → `bash`). Piagentic recognizes them
  as native tools, never as Pi built-ins.
- `submit_task` is schema-bound (`title`, `description`, `kind` enum,
  `priority` enum) and server-guarded: the workspace is fixed to the
  calling run's workspace (no directory/push/worktree/cancel/answer
  parameters exist), kinds/priorities are validated, submissions are
  capped per run (20), and duplicate titles (normalized) against
  queued/running/recent runs are rejected with an error the agent can
  act on. Successful submissions queue as child runs inheriting the
  parent run's config with `taskKind` from the classification, linked
  via `parentRunId` (+ recorded `priority`) on the stored request.
- `list_recent_tasks` is read-only: recent runs of the workspace
  (id, task title, status) for dedup decisions.
- Plumbing reuses the capture-tool machinery: the executor provides
  bound callbacks through `RunOptions` → orchestrator →
  `SessionRequest`, and `agent-session` injects Pi custom tools only
  when the backends are present and the agent declared the names.
  In-process only: no HTTP, no token in pipeline files.
- Out of scope (possible later stages): daemon-side fan-out from a
  plan artifact, periodic/scheduled triage, priority-based queue
  reordering beyond submission order.

## Impact

- Specs affected: `agent-config` (new requirement for reserved scoped
  tool names and their guardrails).
- Tests: new `tests/triage-tools.test.ts` — scripted triage agent
  classifies/dedups/queues child runs linked to the parent;
  submission cap bounds a runaway agent.
