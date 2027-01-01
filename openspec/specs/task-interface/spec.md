# task-interface Specification

## Purpose
TBD - created by archiving change pydantic-ai-dev-swarm. Update Purpose after archive.
## Requirements
### Requirement: Submit a task via CLI
The system SHALL provide a CLI command to start a run by specifying a task description and a target workspace directory.

#### Scenario: CLI starts a run
- **WHEN** a user invokes the run command with `--task` and `--dir`
- **THEN** the system validates inputs, starts the orchestrated run, and prints the run id and final outcome

#### Scenario: Invalid workspace is rejected
- **WHEN** a user provides a `--dir` that does not exist or is not a git repository
- **THEN** the CLI exits with a clear error and no workspace changes are made

#### Scenario: CLI submits to the service
- **WHEN** a user invokes the submit command with `--task`, `--dir`, and `--server`
- **THEN** the CLI posts the task to the service, prints the returned run id immediately, and exits without waiting for completion

#### Scenario: Project file is used without flags
- **WHEN** a user invokes run without `--config` on a workspace containing `.piagentic.toml`
- **THEN** the run executes the project file's pipeline

#### Scenario: Explicit config overrides discovery
- **WHEN** a user invokes run with `--config` on a workspace containing `.piagentic.toml`
- **THEN** the run executes the explicit file, ignoring the project file

### Requirement: Inspect run status and result
The system SHALL expose run status and final result (outcome, phase, summary, branch/commit when present) through the CLI.

#### Scenario: User inspects a completed run
- **WHEN** a user requests status for a known run id
- **THEN** the system displays the recorded outcome and integration summary

### Requirement: Core run callable independent of transport
The system SHALL expose a programmatic core entry (e.g. `run_task(task, workspace_dir, config)`) that returns a structured run result.

#### Scenario: Core invoked without CLI
- **WHEN** a caller invokes the core entry with a valid task and workspace
- **THEN** it receives a typed result object containing run id, outcome, and reports without depending on CLI parsing

### Requirement: Watch a service run from the CLI
The system SHALL provide a CLI watch command that streams a service run's events to the terminal until the run finishes.

#### Scenario: User watches a running run
- **WHEN** a user invokes watch with a known run id and reachable server
- **THEN** the CLI prints phase transitions and verdicts live and exits with status 0 on DONE and non-zero on FAILED

### Requirement: Scaffold a project config with init
The system SHALL provide an `init` command writing a commented starter `.piagentic/pipeline.toml` into a workspace, refusing to overwrite without `--force`.

#### Scenario: User initializes a project
- **WHEN** a user runs init on a workspace without existing project config
- **THEN** the starter file is created and passes validation

#### Scenario: Init protects existing files
- **WHEN** a user runs init on a workspace that already has `.piagentic/pipeline.toml` without `--force`
- **THEN** the command fails without modifying the file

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

### Requirement: Non-loopback serve requires a token
The `serve` command SHALL refuse a non-loopback `--host` unless `PIAGENTIC_TOKEN` is set. Loopback binds are unchanged. `--workers` SHALL size the executor pool.

#### Scenario: LAN bind without token
- **WHEN** an operator runs serve with `--host 0.0.0.0` and no token env
- **THEN** the command exits non-zero with an explanatory message

### Requirement: CLI task kind flags
`dev-swarm run` and `dev-swarm submit` SHALL accept `--task-kind` with the same values as the service field (`auto` default).

#### Scenario: Force routing from the terminal
- **WHEN** an operator runs with `--task-kind bugfix`
- **THEN** the run's routing uses bugfix even if classified otherwise

### Requirement: Init scaffolds a minimal setup in the current directory by default
The `init` command SHALL target the current directory when `--dir` is omitted, and SHALL write a minimal `.piagentic/pipeline.toml` (standard steps, verify command, done_when, guidance comments) without prompt or skill files. `--full` SHALL reproduce the previous verbose scaffold. Existing overwrite refusals (`--force` required) and workspace validation SHALL be unchanged.

#### Scenario: Fresh repo onboarding
- **WHEN** an operator runs `dev-swarm init` inside a git repository with no config
- **THEN** a minimal valid `.piagentic/pipeline.toml` appears and no other files are created

#### Scenario: Refuses to clobber
- **WHEN** init runs where `.piagentic/` or `.piagentic.toml` already exists without `--force`
- **THEN** it exits non-zero and leaves the existing config untouched

#### Scenario: Verbose scaffold on request
- **WHEN** an operator runs `dev-swarm init --full`
- **THEN** the previous full scaffold (pipeline copy, agent prompt files, example skill) is produced

### Requirement: CLI pipeline selection flag
`dev-swarm run` and `dev-swarm submit` SHALL accept `--pipeline NAME` selecting a named pipeline file in the target workspace.

#### Scenario: Run the bugfix pipeline from the terminal
- **WHEN** an operator runs with `--pipeline bugfix`
- **THEN** the bugfix pipeline file is resolved and used for the run

### Requirement: CLI queue listing
`piagentic queue` SHALL list queued runs (position, workspace, age) from the daemon over HTTP, without starting anything, and SHALL support resuming a paused workspace queue and promoting a queued run to the front of its workspace queue.

#### Scenario: Terminal queue check
- **WHEN** an operator runs the queue command while tasks wait
- **THEN** entries print in FIFO order with positions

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

