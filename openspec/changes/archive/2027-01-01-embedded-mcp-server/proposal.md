# Proposal: embedded-mcp-server

## Why

Since the single-service refactor, the daemon (`serve`) is the sole
owner of store, executor, queue and gates, and every other component
is a thin HTTP client — except MCP, which still runs as a separate
shim process (`piagentic mcp`, stdio or its own HTTP transport on
8766) translating each tool call into a REST round-trip. That extra
process exists only because MCP clients historically spawn servers
over stdio; modern clients (OpenCode, Claude Code) accept remote
Streamable HTTP MCP URLs natively. Embedding the MCP endpoint in the
daemon removes the shim process entirely: the daemon serves REST,
SSE/UI and MCP from the one already-running process, tools bind
directly to the daemon's executor/store (no HTTP self-calls, no token
forwarding, no "daemon not reachable" failure mode for the MCP
surface), and lifecycle becomes uniform — `serve` up means HTTP and
MCP both up.

## What Changes

- **Daemon (`serve`)**: hosts a Streamable HTTP MCP endpoint at
  `/mcp` on the same listener (behind the same token auth as the REST
  API). A fresh `McpServer` is created per request (stateless
  transport), with tools bound to the daemon's single store/executor.
  Successful `run_submit` calls auto-register the workspace in the
  project registry, exactly like HTTP submits.
- **MCP shim removed**: `src/mcp-server.ts` no longer contains a
  process bootstrap (no stdio, no standalone HTTP listener, no
  `--server` client mode, no private store/executor). It exports only
  the tool factory the daemon mounts. The `piagentic mcp` CLI verb is
  removed.
- **Client migration**: MCP clients configure
  `url: http://127.0.0.1:8765/mcp` (plus `x-piagentic-token` header
  when the daemon requires a token) instead of spawning
  `piagentic mcp` over stdio. No local configuration was found using
  the stdio form. Clients that only speak stdio would need a bridge;
  none is provided (documented limitation).
- **Core unchanged**: executor/store/orchestrator untouched. Project
  helpers (`projectIdForPath`, `discoverProjects`, `isProjectDir`)
  move from `service.ts` to `store.ts` so both the daemon and the MCP
  tools share them without circular imports.

## Impact

- Breaking (intended): `piagentic mcp` command and stdio transport
  gone; MCP clients must use the daemon `/mcp` URL.
- Specs affected: `control-mcp-server` (embedded endpoint semantics
  replace stateless-shim semantics; safety enforced in-process).
- Tests: MCP control coverage reconnects as a real Streamable HTTP
  client against the scripted daemon.
