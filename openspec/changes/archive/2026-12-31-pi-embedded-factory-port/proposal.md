# Proposal: pi-embedded-factory-port

## Why

`../agentic` (dev-swarm, Python + pydantic-ai) works but carries a large
hand-rolled harness: model construction and degradation ladder (`llm.py`),
capability/history compaction (`capability.py`), MCP toolsets (`mcp.py`).
Rebuilding the same automatic software factory on **Pi embedded**
(`@earendil-works/pi-coding-agent` SDK, `createAgentSession`) lets Pi provide
the agent loop, tools, compaction, skills, MCP and model/auth — we only write
the factory: pipeline interpreter, git closure, store, executor, service,
dashboard, MCP control server and CLI.

## What Changes

- New TypeScript package `piagentic` (ESM, Node ≥22) replicating dev-swarm's
  behavior with **full feature parity** (chosen scope), while Pi replaces
  pydantic-ai as harness.
- **BREAKING (behavioral)**: no heuristic fallback when no model is
  configured. Pi embedded requires a model; misconfiguration fails loudly.
- **BREAKING (coder)**: atomic structured patches are replaced by Pi native
  `edit`/`write` tools, guarded by a `tool_call` extension (workspace
  confinement, `.git` protection). Optional coder `run_check` tool keeps the
  fixed-argv semantics.
- Same `devswarm.toml` / `.devswarm/pipeline.toml` schema as agentic —
  existing project configs keep working unchanged.
- Model strings are Pi's `provider/model-id`, resolved through Pi's
  `ModelRuntime` (auth + `models.json`, including OpenAI-compatible custom
  endpoints). No bespoke env-key resolution or degradation ladder.
- History compaction strategies are Pi-native (compaction setting); the six
  custom strategies of agentic are not ported.
- Baseline specs under `openspec/specs/` are copied from agentic and adjusted
  only where the deviations above apply (delta specs in this change).

## Capabilities

### New Capabilities
- (none — behavior is inherited from agentic specs)

### Modified Capabilities
- `agent-orchestration`: agent steps run as Pi embedded sessions; no
  heuristic fallback.
- `dev-agent-roles`: coder writes via native Pi tools under a guard
  extension; tester/integrator stay deterministic.
- `run-context`: compaction delegated to Pi; per-role in-memory sessions
  replace hand-harvested message histories.

## Impact

- New codebase in this repo (`src/`, `tests/`, `openspec/`); `../agentic`
  untouched.
- Runtime deps: `@earendil-works/pi-coding-agent` (pinned), `smol-toml`,
  `@modelcontextprotocol/sdk`, `zod`. Store uses built-in `node:sqlite`.
- CLI subcommand surface mirrors dev-swarm (`run`, `serve`, `submit`,
  `watch`, `status`, `history`, `export`, `stats`, `prune`, `queue`,
  `config`, `memory`, `init`, `validate-config`, `cleanup-branches`, `mcp`).
