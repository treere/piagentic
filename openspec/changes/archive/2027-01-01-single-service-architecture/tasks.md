# Tasks: single-service-architecture

- [x] service: add `GET /stats` and `POST /prune` endpoints
- [x] mcp-server: rewrite as stateless HTTP client shim (`--server`, token forwarding, daemon-unreachable errors); drop store/executor/git imports
- [x] cli: convert `run` to attach client (submit + SSE + gate poll/stdin answer); convert `status`/`history`/`export`/`stats`/`queue`/`prune` to HTTP; add `cancel`/`answer`/`diff`/`retry`; remove local RunStore paths and `runTaskEntry` use; update help + `mcp` verb flags
- [x] tests: service contracts for `/stats` + `/prune`; MCP shim against scripted daemon (submit/status/events/queue/stats + unreachable daemon); CLI client against scripted daemon (run attach happy path, stdin gate answer, unreachable daemon error)
- [x] docs: README architecture/CLI section matches daemon+clients model
- [x] verify: format, typecheck, knip, lint, tests, build, openspec validate; archive change
