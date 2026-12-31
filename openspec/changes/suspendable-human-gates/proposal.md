# Proposal: suspendable-human-gates

## Why

Today a human gate (approval step or stall escalation) blocks the whole
execution slot: the executor worker and the workspace lock are held while
nobody may answer for minutes or hours, any other queued work behind it
stalls, a service restart loses the pending decision, and the human can
only say yes/no — there is no channel to tell the model *what* to change.
Long-running factory usage (overnight runs, LAN/phone dashboard) makes
this painful: the expensive resource (a human) is the slowest, yet the
pipeline reserves everything else around it.

The motivating use case: the model authors an OpenSpec proposal (and
specs/design/tasks) autonomously, but must **not start implementing
without the human's consent**. The run should suspend right after
authoring/checkpoint, free capacity for other work, and let the human
approve, ask for revisions (re-author with feedback), or reject — from
the dashboard, phone included — whenever they get to it.

## What Changes

- Human gates become **suspendable**: at a gate the run persists its
  resume state, checkpoint-commits the workspace, releases the worker
  and the workspace lock, and ends its turn as `SUSPENDED` (status
  `AWAITING_HUMAN`). Other runs — same workspace included — proceed.
- **Resume with feedback**: a human answers via
  `POST /runs/{id}/answer` with a decision (`approve` / `revise` /
  `reject`) and optional free text. The answer is recorded as an event,
  the run is re-enqueued, workspace state is restored from the checkpoint,
  and execution continues: approve executes the gated step with the text
  injected into the coder brief; revise jumps back to the authoring
  step configured on the gate (default: the first authoring step) with
  the text as authoring feedback, re-validates and re-checkpoints, then
  asks again (bounded by the iteration budget); reject fails the run
  naming the gated step. Existing `POST /runs/{id}/approve` keeps
  working as an alias for approve/reject.
- **Durable gates**: gate state (step, prompt, deadline, checkpoint,
  accumulated plan/test/review/iterations) lives in the store, survives
  restarts, and is visible in run payloads (`awaiting_approval` becomes a
  gate object). Gate timeouts (`gate_timeout` / `gate_on_timeout`) are
  evaluated lazily against the persisted deadline when an answer arrives
  or the run is listed overdue — no timer threads.
- **Gate config parity** with the baseline spec: any step may declare
  `gate = true` plus optional `gate_prompt`, `gate_timeout` and
  `gate_on_timeout`; the existing `uses = "approval"` step remains as sugar.
- CLI sync runs keep the blocking stdin gate (now able to capture free
  text); the service/MCP paths are non-blocking. Cancelling a suspended
  run terminates it without touching the workspace (already clean) and
  reports the checkpoint branch for manual recovery.
- Workspace hygiene at suspend: dirty tree is checkpoint-committed on
  the task branch; worktrees are removed (branch persists); in-place
  runs check the original branch back out. `commit_to_base` runs park
  the checkpoint on a temporary `agent/<run>-wip` branch and reset the
  current branch to the pre-run commit, so the workspace is released
  cleanly; on resume they continue on the temp branch and integrate
  fast-forwards the original branch onto it (failing cleanly, branch
  preserved, if the original branch moved meanwhile).

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `human-approval-gates`: gates suspend and resume instead of pausing in
  place; answers carry optional feedback text; timeouts use persisted
  deadlines; `gate = true` step configuration.
- `service-api`: `POST /runs/{id}/answer` (with `/approve` as alias),
  gate object in run payloads, `SUSPENDED`/`AWAITING_HUMAN` run state.

## Impact

- `src/orchestrator.ts`: gate abstraction (`humanGate` returning an answer
  or a suspend signal), resume entry point with persisted step index and
  context, `SUSPENDED` outcome.
- `src/executor.ts`: in-memory approval promises replaced by persisted
  gates + re-enqueue on answer; worker/lock release at suspend.
- `src/store.ts`: gate + resume-state fields in the run payload (no schema
  migration needed beyond JSON payload evolution), startup sweep keeps
  `AWAITING_HUMAN` runs suspended instead of INTERRUPTED.
- `src/service.ts` / `src/ui/` / `src/mcp-server.ts` / `src/cli.ts`:
  answer endpoint + feedback textarea in the gate card, `run_answer` MCP
  tool (with `run_approve` delegating), CLI stdin gate text capture.
- Out of scope: multiple simultaneous human questions per run; scheduled
  wake-ups without an answer; suspending mid-step (only at step
  boundaries).
