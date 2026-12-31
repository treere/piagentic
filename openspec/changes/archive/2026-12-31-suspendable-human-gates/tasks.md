# Tasks: suspendable-human-gates

## 1. Config + types
- [x] `src/config.ts`: StepDef gains `gate`, `gate_prompt`, `gate_timeout`, `gate_on_timeout`, `gate_revise_from` (validated: timeout >= 0, policy abort|approve, revise target names an existing step); `uses = "approval"` normalized off `gate` in parse
- [x] `src/models.ts`: outcome union gains `SUSPENDED`; GateRequest/GateAnswer/GateState/ResumeState types

## 2. Orchestrator: suspendable gates
- [x] Replace `approve` callback with `humanGate` (GateRequest → GateAnswer | SuspendSignal); gate check before any gated step; stall escalation uses kind "stall"; `skip_approvals` auto-approves without suspending
- [x] Suspend path: snapshot resume state (step index, iterations, phaseHistory, plan, testReport, review, tokensUsed, capped contextPack, recent attempts), checkpoint commit via git helpers, geometry release (worktree remove / checkout original branch; commit_to_base stays reserved), emit gate_requested + run_suspended, return SUSPENDED result; emit checkpoint info in events
- [x] Resume entry: `runTask(..., { resume })` restores geometry from checkpoint (checkout branch / recreate worktree at checkpoint commit), skips steps before stored index, injects stored human feedback into coder/planner briefs, emits run_resumed; reject at gate fails naming the step; timeout policy applied by caller-provided answer resolution
- [x] Consent gate flow: `revise` answer resumes at `gate_revise_from` (default first authoring step) with feedback in authoring briefs, increments iterations, re-runs authoring/validation/checkpoint and re-asks the gate; approve executes the gated (implement) step
- [x] Cancel safety: abort during gate wait (CLI blocking mode) unchanged; suspended runs need no workspace action on cancel

## 3. Executor + store: durable suspended runs
- [x] Remove in-memory approval promises; executor gate handler persists gate + resume state, frees worker/workspace, pumps next queued run
- [x] `answer(runId, {decision, text})`: 404/409 semantics, lazy timeout evaluation (approval_timeout event; abort fails run / approve auto-approves), record approval event with redacted text, re-enqueue at workspace queue front and pump
- [x] Startup: AWAITING_HUMAN runs survive restart (not swept to INTERRUPTED); suspended run exposes gate object + overdue flag in summaries
- [x] Cancel of a suspended run: CANCELLED, checkpoint branch reported, workspace untouched
- [x] `commit_to_base` suspension via temp `agent/<run>-wip` branch (current branch reset to pre-run commit, workspace released); resume continues on the temp branch and integrate fast-forwards the original branch, failing cleanly with the temp branch preserved if it moved meanwhile (+ tests)

## 4. API + UI + MCP + CLI
- [x] Service: POST /runs/{id}/answer {decision, text?}; /approve delegates (decision + optional text); run payloads carry gate object instead of step-name string for awaiting_approval
- [x] UI: gate card shows prompt, snapshot context (changed files, test/review tails, diff link), textarea feedback, Approve / Reject buttons; runs list pill for SUSPENDED/AWAITING_HUMAN; overdue badge
- [x] MCP: run_answer tool (decision + text); run_approve delegates to it
- [x] CLI: sync `run` gate reads free text from stdin when gate_prompt present and feeds it into the brief; `status` shows suspended gate info from local store

## 5. Tests
- [x] Orchestrator: gate suspends (fake gate), workspace checkpointed + original branch restored, other run on same workspace proceeds; resume with text feedback reaches coder brief and finishes DONE
- [x] Executor/store: suspended run survives "restart" (new Executor over same store file), answer resumes it; cancel while suspended; lazy timeout abort and auto-approve paths
- [x] Service contract: /answer 404/409, /approve alias compat, gate object shape in payloads
- [x] Regression: skip_approvals never suspends; stall gate suspends with kind stall and approve resets streak; commit_to_base suspend keeps workspace reserved
- [x] Consent scenario: authoring steps write artifacts, gate on implement suspends before any code change; revise with text re-authors (feedback visible in author brief) and re-asks; approve then implements; reject fails without implementing

## 6. Docs + spec
- [x] Delta specs (this change): human-approval-gates MODIFIED (suspend/resume, feedback text, persisted deadlines, gate config), service-api MODIFIED (answer endpoint + gate payload)
- [x] README: suspendable gates section (semantics, commit_to_base limitation, answer via UI/API/CLI)
- [x] `openspec validate --strict` passes; full suite + typecheck green
