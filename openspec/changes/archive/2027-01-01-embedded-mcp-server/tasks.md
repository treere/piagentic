# Tasks: embedded-mcp-server

- [x] store: move projectIdForPath/discoverProjects/isProjectDir helpers from service.ts
- [x] mcp-server: rewrite as daemon-bound tool factory (direct store/executor calls, run_submit auto-registers, HTTP-shaped run_diff); remove transports/main/shim client
- [x] service: mount per-request stateless MCP transport at /mcp behind existing token auth
- [x] cli: remove the `mcp` verb
- [x] tests: MCP control via real Streamable HTTP client against scripted daemon (submit/status/events/diff/queue/stats)
- [x] docs: README daemon/MCP sections; archive change after gates pass
