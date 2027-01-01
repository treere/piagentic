# task-interface — delta

## MODIFIED Requirements

### Requirement: Foreground CLI runs prompt at gates
`piagentic run` SHALL act as a daemon client: it submits the task over HTTP, streams the run's events to the terminal, and SHALL prompt on stdin when the daemon reports the run awaiting approval (approve/revise/reject plus optional feedback), posting the answer back to the daemon within the same invocation, unless `--skip-approvals` is given, in which case gates auto-approve daemon-side. The CLI SHALL NOT execute runs in-process.

#### Scenario: Operator approves at the terminal
- **WHEN** a foreground run reaches a gate and the operator answers approve
- **THEN** the gated step proceeds in the same invocation

#### Scenario: Stdin closes at a gate
- **WHEN** stdin reaches EOF while a gate is pending in a foreground run
- **THEN** the gate is rejected with the reason recorded in the run's events instead of hanging

### Requirement: Launch the MCP control server from the CLI
The system SHALL provide an `mcp` subcommand accepting `--server URL` (daemon base URL, default `http://127.0.0.1:8765`) and optional `--transport stdio|http`, `--host` and `--port`, starting the stateless MCP client shim. It SHALL NOT accept `--db` or `--allowed-root` (the daemon owns the store and root policy).

#### Scenario: Operator launches the shim against a non-default daemon
- **WHEN** an operator runs `piagentic mcp --server http://127.0.0.1:9999`
- **THEN** the MCP tools it serves read and submit runs on the daemon at that URL

### Requirement: CLI queue listing
`piagentic queue` SHALL list queued runs (position, workspace, age) from the daemon over HTTP, without starting anything, and SHALL support resuming a paused workspace queue and promoting a queued run to the front of its workspace queue.

#### Scenario: Terminal queue check
- **WHEN** an operator runs the queue command while tasks wait
- **THEN** entries print in FIFO order with positions

## ADDED Requirements

### Requirement: CLI commands require a reachable daemon
Run-related CLI commands (`run`, `submit`, `watch`, `status`, `history`, `export`, `stats`, `prune`, `queue`, `cancel`, `answer`, `diff`, `retry`) SHALL talk to the daemon at `--server` (default `http://127.0.0.1:8765`) and SHALL NOT read or write a local run store. When the daemon is unreachable the command SHALL exit non-zero with a message naming the daemon and how to start it.

#### Scenario: Daemon down
- **WHEN** an operator runs `piagentic status <id>` with no daemon listening
- **THEN** the command exits non-zero reporting the daemon is not reachable

### Requirement: CLI run control verbs
The system SHALL provide `cancel <run-id>`, `answer <run-id>` (with `--decision approve|revise|reject` and optional `--feedback`), `diff <run-id>` and `retry <run-id>` commands operating on daemon runs over HTTP.

#### Scenario: Cancel a queued run from the terminal
- **WHEN** an operator runs `piagentic cancel <run-id>` for a queued run
- **THEN** the daemon cancels it and the command reports success

#### Scenario: Answer a suspended run from the terminal
- **WHEN** an operator runs `piagentic answer <run-id> --decision approve` for a waiting run
- **THEN** the run resumes under the same invocation's successor execution and the command reports the applied outcome
