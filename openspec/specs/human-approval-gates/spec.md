# human-approval-gates Specification

## Purpose
TBD - created by archiving change human-approval-gates. Update Purpose after archive.
## Requirements
### Requirement: Steps can require human approval before executing
A pipeline step marked `gate = true` SHALL pause the run before that step executes until a human approves or rejects. No step SHALL be gated unless configured.

#### Scenario: Plan approval before coding
- **WHEN** a gated coder step is reached and the human approves
- **THEN** the step executes and the approval is recorded as an event

#### Scenario: Rejection stops the run
- **WHEN** a human rejects at a gate
- **THEN** the run ends FAILED naming the gated step, and no later step executes

### Requirement: Gate timeout policy is configurable per step
The gate timeout policy SHALL be configurable per gated step via `gate_timeout` seconds (0 = wait indefinitely) and `gate_on_timeout` of `abort` (default) or `approve`.

#### Scenario: Nobody answers in time
- **WHEN** the timeout elapses with no decision and the policy is `abort`
- **THEN** the run ends FAILED and an `approval_timeout` event is recorded

#### Scenario: Timeout auto-approves
- **WHEN** the timeout elapses with no decision and the policy is `approve`
- **THEN** the gated step proceeds and the auto-approval is recorded

### Requirement: Cancel wins over a pending gate
Cancelling a run that is waiting at a gate SHALL resolve it as CANCELLED promptly, without executing the gated step.

#### Scenario: Operator cancels while waiting
- **WHEN** cancel is signalled during an approval wait
- **THEN** the run ends CANCELLED and the gated step never executes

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

