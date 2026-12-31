# piagentic

Automatic software factory: observable team of [Pi](https://pi.dev)-embedded
agents that turn a task + a target repo directory into a validated, committed
change. TypeScript port of `../agentic` (dev-swarm), same pipeline TOML,
same CLI/HTTP/MCP contracts — Pi (`createAgentSession`) is the harness.

Pipeline: `PLAN → IMPLEMENT → TEST → REVIEW → INTEGRATE`, bounded retries,
commits on `agent/<run-id>-<slug>` branches (configurable), optional
worktrees, push/PR, service + dashboard, MCP control server.

## Setup

Requires Node ≥22 and git. Models/credentials come from your Pi setup
(`~/.pi/agent`, `pi auth`, `models.json`); model strings are `provider/id`.

```bash
npm install
npm run build
```

## Usage

```bash
# scaffold pipeline config in a repo (minimal .piagentic/pipeline.toml)
piagentic init --dir /path/to/repo   # then set your test argv in [[steps]] test

# run a task (commits on a task branch; no push by default)
piagentic run --task "Add retry to the API client" --dir /path/to/repo

# different model per step / push / PR / worktree via pipeline TOML + flags
piagentic run --task "..." --dir /path/to/repo --model anthropic/claude-sonnet-4-5 --push --open-pr

# service + dashboard
piagentic serve --port 8765 --db .dev_swarm.db
piagentic submit --task "..." --dir /path/to/repo --server http://127.0.0.1:8765
piagentic watch <run-id> --server http://127.0.0.1:8765

# history
piagentic history --outcome FAILED --workspace myproj --since 7d
piagentic stats --workspace myproj
piagentic validate-config .piagentic
```

Pipeline config: `.piagentic/pipeline.toml` / `.piagentic.toml` in the
target repo (same schema as dev-swarm). Legacy `.devswarm/pipeline.toml`
and `devswarm.toml` are still honoured. Precedence: `--config` >
`.piagentic/pipeline.toml` > `.devswarm/pipeline.toml` >
`.piagentic.toml` > `devswarm.toml` > named pipeline > built-in default.

Known deviations from `../agentic` (see
`openspec/changes/pi-embedded-factory-port/`): no heuristic no-model
fallback (fails loudly), coder uses Pi native edit/write under a guard
extension instead of atomic patches, compaction is Pi-native.

## Development

```bash
npm run typecheck
npm test        # config + factory e2e with fake Pi sessions (offline)
npm run build
```
