# piagentic

Automatic software factory: observable team of [Pi](https://pi.dev)-embedded
agents that turn a task + a target repo directory into a validated, committed
change. TypeScript port of `../agentic` (dev-swarm), same pipeline TOML,
same CLI/HTTP/MCP contracts — Pi (`createAgentSession`) is the harness.

Pipeline: `PLAN → IMPLEMENT → TEST → REVIEW → INTEGRATE`, bounded retries,
commits on `agent/<run-id>-<slug>` branches (configurable), optional
worktrees, push/PR, service + dashboard, MCP control server.

## Setup

Requires Node ≥26 and git. Models/credentials come from your Pi setup
(`~/.pi/agent`, `pi auth`, `models.json`); model strings are `provider/id`.

```bash
npm install
npm run build
```

## Usage

Piagentic follows the Docker model: one daemon (`serve`) owns the run
store, queue, workers and gates; the CLI and the dashboard are thin
clients of its HTTP API, and the MCP control tools are served by the
daemon itself at `/mcp` (Streamable HTTP — point agent clients at
`http://127.0.0.1:8765/mcp`). The CLI never works offline: even
`config`, `init`, `validate-config` and `cleanup-branches` are daemon
operations (only `serve` and help run locally).

```bash
# start the daemon (owns all state; leave it running)
piagentic serve --port 8765 --db .piagentic.db

# scaffold pipeline config in a repo (minimal .piagentic/pipeline.toml)
piagentic init --dir /path/to/repo   # then set your test argv in [[steps]] test

# run a task through the daemon, attached to its live events
# (commits on a task branch; no push by default; gates prompt on stdin)
piagentic run --task "Add retry to the API client" --dir /path/to/repo

# different model per step / push / PR / worktree via pipeline TOML + flags
piagentic run --task "..." --dir /path/to/repo --model anthropic/claude-sonnet-4-5 --push --open-pr

# fire-and-forget + follow
piagentic submit --task "..." --dir /path/to/repo --server http://127.0.0.1:8765
piagentic watch <run-id> --server http://127.0.0.1:8765
piagentic cancel <run-id> | piagentic answer <run-id> --decision approve
piagentic diff <run-id> | piagentic retry <run-id>

# project registry (persisted in the daemon; seeded at startup from --allowed-root scans)
piagentic projects
piagentic project add /path/to/repo
piagentic project remove <project-id>

# history (from the daemon)
piagentic history --outcome FAILED --workspace myproj --since 7d
piagentic stats --workspace myproj
piagentic validate-config .piagentic --server http://127.0.0.1:8765
```

Pipeline config: `.piagentic/pipeline.toml` / `.piagentic.toml` in the
target repo (same schema as dev-swarm; the legacy `.devswarm/` locations
are no longer honoured). Precedence: `--config` > named pipeline >
`.piagentic/pipeline.toml` > `.piagentic.toml` > built-in default.
Agents can also declare the scoped native tools `submit_task` and
`list_recent_tasks` in `tools` (e.g. a triage agent that classifies
feedback and queues bounded, kind-tagged child runs linked to it).
Agents declare what they produce with `capture_as` (`plan` | `changes` |
`review` | `none`, required) plus optional `brief` (`full` | `task`),
`include_diff`, `risk_floor` and `build_context` flags — there is no
agent "role": implicit agents `planner`/`coder`/`reviewer` exist as
named defaults, and git integration is a step type (`uses = "integrate"`).
Agents that triage incoming work can declare the scoped native tools
`submit_task` / `list_recent_tasks` in `tools`: bounded, schema-checked
submission of classified child runs in their own workspace (per-run cap,
duplicate rejection, no push/worktree/cancel surface).

A workspace `.env` file is loaded per run (workspace first, then cwd
`.env`) and applied to that run's command/test steps on both the CLI
and service paths; the real process environment always wins per-key,
and values never leak between runs. Model credentials are not read
from `.env` — they come from your Pi auth setup. Runs also take a
cross-process workspace lock (a per-workspace lock file in the OS temp
dir, stolen automatically when the holder process is gone), so a CLI
run and a service run on the same repo can no longer interleave.

## Run artifacts

Each run records typed artifacts on its result: `Plan` (planner:
summary, kind, steps, files to touch — the latter drives the shared
context pack), `TestReport` (`verify = true` command steps),
`ReviewVerdict` (reviewer, after deterministic risk floors are applied
on top of the model's verdict), and `IntegrationResult` (integrator's
git closure: branch, commits, push/PR facts). The coder has no stored
artifact by design: its changes are read back from `git status`, never
trusted from model output. Internal state types track retry attempts
(`AttemptRecord` lines in the coder brief), gate checkpoints
(`CheckpointInfo`), and suspended-run resumption (`ResumeState`,
stored once under `result.suspension` together with its `GateState`).

## Skills

Declare packs in `.piagentic/skills/<name>/SKILL.md` and attach them per
agent with `skills = [...]`. Delivery is project-configurable:
`[project] skills_mode = "inline"` (default — content injected into the
system prompt at load), `"native"` (pack paths registered with Pi's
skill loader and loaded on demand), or `"off"` (declarations ignored).
Ambient Pi skill discovery (`~/.pi/agent/skills`, `<repo>/.pi/skills`)
is off unless `[project] ambient_skills = true` — factory sessions only
ever see skills the pipeline declares, plus ambient ones you opt into.
Missing skill files fail pipeline loading in inline/native modes.

## Human gates: suspend & resume

Any step can declare `gate = true`, with optional `gate_prompt`,
`gate_timeout`/`gate_on_timeout` and `gate_revise_from`. At a gate the
run **suspends** instead of blocking: it checkpoint-commits the
workspace on the task branch, releases the worker and the workspace
lock, and other queued runs proceed. The motivating flow is consent
before implementation: the model authors an OpenSpec proposal, the run
suspends, and you approve, request revisions, or reject when you're
ready.

Answer from the dashboard gate card, `POST /runs/{id}/answer`
(`{decision: "approve"|"revise"|"reject", text?}`), or the MCP `run_answer` tool. `approve` resumes at the gated
step with your text in the coder brief; `revise` jumps back to the
gate's revise-from step (default: first authoring step) with your text
as feedback, re-validates, re-checkpoints and asks again, bounded by
`max_iterations`; `reject` fails the run. Gate state persists across
service restarts; timeouts are evaluated lazily against the persisted
deadline when you answer. `commit_to_base` runs park their checkpoint
on a temporary `agent/<run>-wip` branch and reset your branch back to
the pre-run commit, so the workspace is released cleanly; on resume
they continue on the temp branch and the integrator fast-forwards your
branch onto it (if your branch moved meanwhile, integration fails
cleanly with the temp branch preserved for a manual merge).

## Agent-side MCP servers (opt-in)

Declare servers in the pipeline TOML and attach them per agent:

```toml
[mcp.servers.github]
command = "docker"
args = ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server", "stdio"]

[[agents]]
name = "coder"
role = "coder"
mcp = ["github"]
```

Stdio (`command`/`args`/`env`/`cwd`) and streamable HTTP (`url`/`headers`)
servers are supported. Only pipeline-declared servers connect — the
user's global Pi `mcp.json` servers are never inherited into factory
sessions. A server that fails to start degrades to a warning event and
the run continues without its tools. Trust note: a repo's MCP servers
run its commands — serving untrusted checkouts means trusting their
server definitions like their code. The TOML `tools` allowlist per
server is parsed but not yet enforced (all tools of an attached server
are exposed).

Known deviations from `../agentic` (see
`openspec/changes/archive/2026-12-31-pi-embedded-factory-port/`): no
heuristic no-model fallback (fails loudly), coder uses Pi native
edit/write under a guard extension instead of atomic patches,
compaction is Pi-native, and structured outputs are captured via
`submit_plan`/`submit_changes`/`submit_review` tools (JSON-text
fallback if a model never calls them). The living spec baseline is in
`openspec/specs/`; completed changes are under
`openspec/changes/archive/`.

## Development

```bash
npm run typecheck
npm test        # config, store, factory e2e & suspend/resume with fake Pi sessions (offline)
npm run build
```
