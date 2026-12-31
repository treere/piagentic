# Design: suspendable-human-gates

## Context

Current gates are in-process promises: `Executor.approve()` resolves a
promise the orchestrator is awaiting, holding `runningByWorkspace`, a
worker slot and (in-place) the checked-out task branch. The decision is
boolean-only and evaporates on restart (`markInterruptedRunning` sweeps
running runs). The baseline spec already describes richer semantics —
`gate = true` steps, `gate_timeout`/`gate_on_timeout`, cancel-wins,
stall escalations — that the implementation only partially covers.

## Goals / Non-Goals

**Goals:** a gate must cost no executor capacity; the workspace must be
left clean and reusable; the human must be able to send text that reaches
the model; everything needed to resume must survive a restart; existing
approve endpoints/UI keep working.

**Non-Goals:** mid-step suspension; background timers that auto-answer
exactly at deadlines (lazy evaluation instead); multi-question gates.

## Decisions

### Gate abstraction in the orchestrator
Replace `approve?: (runId, step) => Promise<boolean>` with
`humanGate?: (req: GateRequest) => Promise<GateAnswer | SuspendSignal>`.
`GateRequest = { step, kind: "approval" | "stall", prompt?, context }`
where context carries the snapshot the human needs (plan summary, last
test report tail, review verdict, changed files + diff stat).
`GateAnswer = { decision: "approve" | "revise" | "reject", text?: string }`
(`revise` is only meaningful on gates configured with a revise target).
The CLI supplies a blocking stdin implementation; the executor supplies
one that persists the gate and returns the suspend signal immediately.
Stall escalation reuses the same path (kind `stall`).

### Suspension protocol (workspace hygiene)
On suspend the orchestrator/executor, in order:
1. Build the gate snapshot (step index, iterations, phase history, plan,
   test report, review, tokens, capped context pack and recent attempts).
2. Checkpoint the workspace via the existing git helpers:
   dirty tree → `commitAll` on the task branch with a
   `wip(<run-id>): checkpoint before gate <step>` message (clean tree →
   record HEAD). Record `{ branch, commit, baseCommit, originalBranch,
   worktree }`.
3. Release geometry: remove the worktree if any (branch persists);
   in-place non-`commit_to_base` runs check the original branch back out
   (tree is clean post-commit).
4. Persist run with status `AWAITING_HUMAN` and outcome `SUSPENDED`
   (new non-terminal outcome), emit `gate_requested` + `run_suspended`,
   release busy-workspace and worker slot, pump the queue.

`commit_to_base` runs release the workspace via a temporary branch:
the checkpoint commit is also pointed at by `agent/<run>-wip`, and the
current branch is reset back to the pre-run base commit (tree clean at
the base state). On resume the run checks the temp branch out; its
integrate step then fast-forwards the original branch onto the temp
branch — if the original branch moved during suspension, integration
fails cleanly with the temp branch preserved for a manual merge instead
of interleaving histories. (No stash: invisible, conflict-prone on pop,
and fragile with multiple suspended runs.)

### Resume protocol
`POST /runs/{id}/answer {decision, text?}` (alias: `/approve`):
- 404 unknown, 409 not awaiting a gate;
- lazy timeout check: if `gate_timeout > 0` and now > deadline, apply
  `gate_on_timeout` (`abort` → record `approval_timeout`, fail the run;
  `approve` → treat as approve with an auto-approval event);
- record `approval_granted`/`approval_rejected` with the text (redacted);
- persist the answer, re-enqueue the run at the front of its workspace
  queue, pump. On pump, `runTask` re-enters with resume state: recreate
  geometry from the checkpoint (checkout branch / recreate worktree at
  the checkpoint commit), skip steps before the stored index (emitting
  `run_resumed`), then execute the gated step. Answer text is stored on
  the run context and injected into the coder brief (and planner brief
  on later retries) as `human_feedback`; stall approvals reset the
  failure streak as today; reject fails the run naming the gated step;
  `revise` instead resumes at the gate's `gate_revise_from` step (see
  Consent gate below) with the text as authoring feedback.

Cancel while suspended: mark `CANCELLED`, report the checkpoint branch
in the run record; no workspace action needed (already clean).

### Consent gate after authoring (primary use case)
The motivating flow is an OpenSpec-authoring pipeline: author steps
write proposal/specs/design/tasks, `verify-author` validates them, and a
checkpoint commits the artifacts — then the run suspends at a gate
placed on the first implementation step (conventionally `implement`, so
the human also sees the planner's plan) before any application code is
written. Answer semantics at such a gate:

- `approve` (+ optional text): execute the gated step; text joins the
  coder brief as feedback.
- `revise` (+ text): jump back to the gate's `revise_from` step
  (default: the first authoring step, e.g. `author-proposal`) with the
  human text injected into the authoring briefs; authoring, validation
  and checkpoint re-run, then the gate is asked again. Each revise loop
  increments the run iteration counter, so `max_iterations` bounds the
  conversation.
- `reject`: fail the run naming the gate, checkpoint branch reported.

This turns the gate from a yes/no blocker into the human-in-the-loop
review point of the OpenSpec cycle: the model writes, the human
consents or redirects, other runs proceed meanwhile.

### Persistence shape
No new tables: extend the JSON payload of the run record with
`gate` and `resume` fields (store already round-trips the full record).
Startup: `markInterruptedRunning` must skip `AWAITING_HUMAN` rows;
suspended runs are listed with their gate object and overdue flag.
`awaiting_approval` in API payloads becomes
`{ step, kind, prompt, asked_at, deadline_at, overdue } | null`
(back-compat: clients testing truthiness keep working).

### Step config
`StepDef` gains `gate: boolean`, `gate_prompt: string`,
`gate_timeout: number`, `gate_on_timeout: "abort" | "approve"` and
`gate_revise_from: string` (step name to jump to on a `revise` answer),
parsed and validated in `config.ts` (timeout >= 0, policy enum,
revise target must name an existing step). Orchestrator
checks `step.gate` before executing any step; `uses = "approval"` is
normalized to a gate-only step. `skip_approvals` resolves gates
immediately (recorded auto-approval) exactly as today, without suspending.

## Risks / Trade-offs

- Checkpoint commits add visible `wip(...)` commits on task branches;
  the integrator's final commit sits on top — acceptable and auditable,
  and the alternative (stash) hides state and conflicts on resume.
- Resume re-runs the gated step's agent with a fresh session; in-session
  conversation continuity is lost (the coder brief + feedback text carry
  the context, as with retries today).
- Lazy timeouts mean an unanswered gate with `gate_on_timeout = abort`
  stays `AWAITING_HUMAN` (flagged overdue) until someone answers or
  cancels it; no slot is held meanwhile, so this is safe.
- `commit_to_base` suspension uses a temp wip branch; if the original
  branch moved during suspension, the resumed integrate step fails
  cleanly (temp branch preserved) rather than merging automatically —
  a deliberate safe default over surprise merge commits.
