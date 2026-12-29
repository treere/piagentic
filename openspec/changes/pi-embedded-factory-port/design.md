# Design: pi-embedded-factory-port

## Context

dev-swarm turns `task + target repo` into a validated, committed change via
`PLAN → IMPLEMENT → TEST → REVIEW → INTEGRATE` with bounded retries. Only
planner/coder/reviewer call the model; tester and integrator are
deterministic. Pi 1.12.0 embedded SDK (`createAgentSession`) provides
sessions, native tools (`read/grep/find/ls/edit/write/bash`), events,
compaction, skills discovery, MCP extension, and model/auth via
`ModelRuntime`. Our factory owns everything around the sessions.

## Goals / Non-Goals

**Goals:** full behavioral parity with agentic (33 spec capabilities),
identical TOML config and HTTP/MCP/CLI contracts, offline-testable core via
an injected `SessionFactory`.

**Non-Goals:** heuristic no-model mode; custom-endpoint degradation ladder;
six custom compaction strategies; atomic patch application; binary-compatible
SQLite store with the Python service.

## Decisions

### One Pi session per (role, run), reused across retries
`SessionManager.inMemory(cwd)` per agent name, cached in the orchestrator for
the run's duration and disposed in `finally`. History across retries comes
free from Pi; the coder brief (failure line, verdict, last test output,
recent step outputs, memory digest) is still built explicitly — it is the
contract that made retries effective in agentic.

### Structured outputs via JSON final message
Pi sessions return text (`messages` → last assistant text). Planner/coder/
reviewer prompts demand a JSON-only final object; we extract the outermost
`{...}`, validate fields, and fail the step (retryable) on parse errors.
A capture-tool was considered and rejected for v1: JSON-parse is simpler and
model-agnostic, at the cost of occasional parse retries.

### Tool mapping from agentic vocabulary
`read → [read, grep, find, ls]`; coder additionally gets `edit/write` (gated
by `coder_write_tools` / per-agent `write_tools`) and a custom `run_check`
tool when `coder_check` is configured (fixed argv, output capped/redacted).
Reviewer/planner are read-only; the reviewer receives the computed diff in
its prompt instead of git tools. Tester steps with `argv` run directly —
no model spend.

### Guard extension
Inline extension via `DefaultResourceLoader.extensionFactories`: `tool_call`
handler blocks `edit`/`write` outside the workspace or inside `.git`.
Reviewer-side deterministic floors (test-runner config changes, test-file
rewrites, deletions) force rejection and raise risk — same policy as agentic.

### Deterministic tester/integrator, git via spawn
`git.ts` ports `tools_git.py` with `spawnSync("git", …)`: task branches,
worktrees, `commit_to_base`, push-mai-main/master, PR via `gh`/`glab`,
risk-gated auto-merge. No LLM in these paths.

### Storage & execution
`node:sqlite` (Node 24 built-in, no native build) for runs/events/memory/
queue-pause meta. Executor: per-workspace FIFO queues, global worker cap,
persisted `queued` runs re-enqueued at startup, `running` marked
`INTERRUPTED`, cooperative cancel via `AbortController` + `session.abort()`,
approval gates as promises resolved by service/CLI/MCP.

### Service & control planes
`node:http` service with the same routes as FastAPI version + SSE
(polling the store), static dashboard copied from agentic (same API
contracts). MCP control server via `@modelcontextprotocol/sdk` (stdio
default; HTTP loopback-only) driving the same executor/store. CLI parses
args with `node:util`-style manual parsing — no CLI framework dependency.

## Risks / Trade-offs

- Pi API churn → pin `@earendil-works/pi-coding-agent` exactly (1.12.0).
- JSON-mode structured output is weaker than pydantic structured outputs on
  small models → mitigated by step retries and strict field validation.
- `node:sqlite` is experimental in Node 24 → isolated behind `store.ts`;
  fallback is `better-sqlite3` if the API bites.
- Native edit/write is less transactional than atomic patches → guard
  extension + reviewer risk floors compensate only partially (accepted,
  documented in delta specs).
