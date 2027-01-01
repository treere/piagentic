# Tasks: scoped-submit-tools

- [x] models/store: triage types (TASK_KINDS, TriageTaskInput, TaskSubmitter, RecentTaskLister) and StoredRequest parentRunId/priority linkage
- [x] executor: bound submitter (enum validation, per-run cap of 20, duplicate-title rejection, child config inherits parent with classified taskKind) and recent-task lister
- [x] orchestrator/agent-session: forward backends into SessionRequest when declared; inject Pi custom tools + allowlist; reserved names never reach the built-in tool list
- [x] tests: scripted triage agent queues classified children linked to parent (dedup + invalid kind rejected); submission cap test
- [x] verify: full gates (format/typecheck/knip/lint/test/build/spec validate), archive change, commit, CI
