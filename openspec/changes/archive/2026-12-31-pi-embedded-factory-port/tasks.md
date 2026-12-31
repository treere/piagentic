# Tasks: pi-embedded-factory-port

## 1. Scaffold + config (parity: pipeline-config, project-config, config-directory)
- [x] npm ESM TS package, Pi SDK pinned, smol-toml
- [x] `src/config.ts`: TOML parse, agents/steps/done_when/project/mcp, `.devswarm/` prompt+skill files, precedence explicit > dir > flat > named > default
- [x] `validate-config` + `init` (minimal/full) commands
- [x] Tests: config parse/resolution (tests/config.test.ts)

## 2. Git + deterministic roles (parity: git-closure, workspace-tooling)
- [x] `src/git.ts`: status/branch/worktree/commit/push/PR/merge/diff/stash
- [x] Tester = argv runner (incomplete without argv); integrator = deterministic commit/push/PR/auto-merge

## 3. Orchestrator (parity: agent-orchestration, run-context, budget-and-stall-guards, human-approval-gates, risk-based-merge, task-classification)
- [x] Pipeline interpreter: phases, retry_step bounded by maxIterations, `when` gating, done_when criteria
- [x] Workspace lock (in-process), worktree/commit_to_base/base-branch preparation, cleanup + on_failure hook
- [x] Context pack after plan; coder brief with failure/verdict/test tail; memory digest injection (planner/coder only)
- [x] Token accounting from session usage + max_tokens budget stop; stall gate → approval

## 4. Pi embedded sessions (parity: dev-agent-roles, agent-native-tools, agent-skills, mcp-servers)
- [x] `SessionFactory` interface + Pi implementation (ModelRuntime, `provider/id`, thinking level)
- [x] Role tool mapping; guard extension (workspace/.git); coder `run_check` custom tool
- [x] JSON structured outputs for planner/coder/reviewer; reviewer diff injection + risk floors

## 5. Store + executor + CLI (parity: run-history, run-queue, run-cancellation, run-memory, usage-accounting, operational-hardening)
- [x] `node:sqlite` store: runs/events/memory/pause-meta, prune, stats
- [x] Executor: per-workspace FIFO, persisted queue restore, INTERRUPTED marking, cancel, approve, promote, pause-on-failure
- [x] CLI: run/serve/submit/watch/status/history/export/stats/prune/queue/config/memory/init/validate-config/cleanup-branches/mcp

## 6. Service + dashboard (parity: service-api, web-ui, project-workspace-ui, ui-submit, ui-diff)
- [x] HTTP routes + SSE streams + token/allowed-root guardrails
- [x] Dashboard static UI ported (same contracts)

## 7. MCP control server (parity: control-mcp-server)
- [x] `@modelcontextprotocol/sdk` server: projects/runs/queue/memory/stats/approve tools, stdio + loopback HTTP

## 8. Verification
- [x] Unit/e2e tests with fake Pi sessions (retry loop, done_when, incomplete verification)
- [x] Typecheck + build + service smoke (health/projects/dashboard)
- [x] Live eval smoke against a real model — `opencode-go/iceman-contributor-free` on a scratch JS repo (add `multiply` + test): DONE after fixes for sqlite parent dir, session timeout/eviction, reviewer test-rewrite floor
- [x] Post-live fix series applied (WAL store, retry_from name-over-phase, explicit-kind `when` precedence + quoted literals, cross-session token accounting, UI queued-first sort) with regression tests (tests/store.test.ts, routing/token cases in tests/factory.test.ts) and delta specs (task-classification, usage-accounting)
- [x] `when` conditions validated at config load (unknown kind/risk literals, ordering ops on kind, malformed expressions are errors) + tests + spec scenario
- [x] Local diff integrated: `.piagentic` config dir primary (legacy `.devswarm` fallback) + tests, live agent-event enrichment (coalesced progress, tool summaries), `lastStepEvent` store query, UI event rendering/paint throttling — with fixes (queue project filter, progress redaction, README + config-directory delta spec)
