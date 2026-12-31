# human-approval-gates Specification

## Purpose
TBD - created by archiving change human-approval-gates. Update Purpose after archive.
## Requirements
### Requirement: Steps can require human approval before executing
A pipeline step marked `gate = true` SHALL suspend the run before that step executes until a human answers approve or reject; the existing `uses = "approval"` step SHALL behave as a gate-only step. Suspending SHALL persist the gate and resume state, checkpoint-commit the workspace, release the worker and (except for `commit_to_base` runs) the workspace lock, and mark the run `SUSPENDED`/`AWAITING_HUMAN`; other queued runs SHALL proceed meanwhile. No step SHALL be gated unless configured.

#### Scenario: Plan approval before coding
- **WHEN** a gated coder step is reached and the human approves
- **THEN** the run resumes from its checkpoint, the gated step executes, and the approval is recorded as an event

#### Scenario: Rejection stops the run
- **WHEN** a human rejects at a gate
- **THEN** the run ends FAILED naming the gated step, no later step executes, and the checkpoint branch is reported for recovery

#### Scenario: Other work proceeds while suspended
- **WHEN** a run suspends at a gate in branch or worktree mode
- **THEN** its worker slot and workspace lock are released and the next queued run for the workspace executes

### Requirement: Gate timeout policy is configurable per step
The gate timeout policy SHALL be configurable per gated step via `gate_timeout` seconds (0 = wait indefinitely) and `gate_on_timeout` of `abort` (default) or `approve`, evaluated lazily against the persisted deadline when an answer arrives or the gate is listed overdue; no timer needs to be running for the policy to apply.

#### Scenario: Nobody answers in time
- **WHEN** the deadline has elapsed with no decision and the policy is `abort`, and an answer is attempted or the run is inspected past the deadline
- **THEN** the run ends FAILED with an `approval_timeout` event recorded and the workspace remains clean

#### Scenario: Timeout auto-approves
- **WHEN** the deadline has elapsed with no decision and the policy is `approve`
- **THEN** resuming applies an auto-approval, the gated step proceeds, and the auto-approval is recorded

### Requirement: Cancel wins over a pending gate
Cancelling a run that is waiting at a gate SHALL resolve it as CANCELLED promptly, without executing the gated step; cancelling a suspended run SHALL terminate it without any workspace action (the checkpoint already left the tree clean) and SHALL report the checkpoint branch.

#### Scenario: Operator cancels while waiting
- **WHEN** cancel is signalled during an approval wait
- **THEN** the run ends CANCELLED and the gated step never executes

#### Scenario: Operator cancels while suspended
- **WHEN** a suspended run is cancelled via the API
- **THEN** the run ends CANCELLED, its checkpoint branch remains for manual recovery, and the workspace is untouched

### Requirement: Approval can be skipped per submit, audibly
A submit SHALL be able to set `skip_approvals`, causing gates to resolve immediately as approved with an event recording the auto-approval.

#### Scenario: Trusted automation skips gates
- **WHEN** a run is submitted with `skip_approvals` and reaches a gate
- **THEN** the gated step proceeds without waiting and the auto-approval event is stored

### Requirement: A gate without an approver fails loudly
If a gate is reached with no approval transport available, the run SHALL fail with an explicit error instead of hanging.

#### Scenario: Library run hits a gate
- **WHEN** `run_pipeline` reaches a gated step with no waiter configured
- **THEN** the run ends FAILED naming the missing approver

### Requirement: Stalls can escalate to an approval gate
When `stall_gate_after` is set (>= 2) and a step's identical-failure count reaches it, the run SHALL pause on an approval gate for that step (reason `stall`) instead of failing. Approving SHALL reset the step's failure counter and resume normal retry routing; rejecting, timing out, or having no waiter SHALL fail the run as no-progress.

#### Scenario: Human breaks a semantic deadlock
- **WHEN** a step fails identically twice with `stall_gate_after = 2` and the human approves at the escalation
- **THEN** the run resumes retrying instead of failing

#### Scenario: Rejection keeps today's fast-fail
- **WHEN** the human rejects the stall escalation
- **THEN** the run ends FAILED with the no-progress error

#### Scenario: Default behavior unchanged
- **WHEN** `stall_gate_after` is 0 (default)
- **THEN** the second identical failure fails the run as before, with no gate asked

### Requirement: Suspended runs checkpoint and release the workspace
On suspension the system SHALL commit any dirty tree as a checkpoint commit on the run's task branch (`wip(<run-id>): checkpoint before gate <step>`), remove the run's worktree if any (the branch persists), and in in-place branch mode check the original branch back out; `commit_to_base` runs SHALL park the checkpoint on a temporary `agent/<run>-wip` branch and reset the current branch to the pre-run commit so the workspace is released, and on resume SHALL continue on the temp branch and fast-forward the original branch at integration (failing cleanly with the temp branch preserved if the original branch moved meanwhile). The checkpoint commit and branch SHALL be recorded in the gate state.

#### Scenario: Dirty tree is checkpointed on suspend
- **WHEN** a run with uncommitted coder changes reaches a gate
- **THEN** a checkpoint commit containing those changes exists on the task branch, the original branch is checked out clean, and another run can execute in the same workspace

#### Scenario: Resume restores the checkpoint
- **WHEN** a suspended run is resumed after an answer
- **THEN** execution continues from the checkpoint commit (branch checked out or worktree recreated there) at the gated step without re-running completed steps

### Requirement: Human feedback text reaches the model on resume
An answer MAY carry free text alongside its decision; the text SHALL be recorded (secret-redacted) as an event and SHALL be injected into the coder brief (and planner brief on later retries) of the resumed run, so the model can act on the human's instructions rather than only a yes/no.

#### Scenario: Feedback changes the implementation
- **WHEN** a human approves a gate with text "use the existing helper instead"
- **THEN** the resumed run's coder brief contains that text and the approval event records it

### Requirement: Consent before implementation
A gate placed on the first implementation step SHALL let a human review the authored OpenSpec artifacts (proposal, spec deltas, design, tasks) and the plan before any application code is written; the human SHALL be able to approve, request revisions, or reject, and a revision request SHALL re-run authoring with the human's text as feedback and ask again, bounded by the run iteration budget.

#### Scenario: Human consents to the authored proposal
- **WHEN** the model has authored and checkpointed the change artifacts and the human approves at the implement gate
- **THEN** the implementation step executes and the authorized artifacts are the ones implemented

#### Scenario: Human requests a revised proposal
- **WHEN** the human answers `revise` with text at the implement gate
- **THEN** authoring re-runs from the gate's revise target with that text in the authoring brief, artifacts are re-validated and re-checkpointed, and the gate is asked again instead of implementing

#### Scenario: Human rejects the proposal
- **WHEN** the human answers `reject` at the implement gate
- **THEN** no application code is written, the run ends FAILED naming the gate, and the checkpointed artifacts remain on the reported branch for manual recovery

