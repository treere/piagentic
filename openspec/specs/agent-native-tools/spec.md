# agent-native-tools Specification

## Purpose
TBD - created by archiving change coder-tools-and-history. Update Purpose after archive.
## Requirements
### Requirement: Planner and coder models can read the workspace natively
When a model is configured, planner/coder/reviewer agents SHALL receive Pi native read-only tools (read/grep/find/ls) resolved inside the workspace cwd; coder additionally receives edit/write when write tools are enabled.

#### Scenario: Coder inspects a file before patching
- **WHEN** a coder with a model runs in a repo
- **THEN** it can read file contents via tools before editing

#### Scenario: Read tool cannot escape the workspace
- **WHEN** a read tool is asked for a path outside the workspace
- **THEN** the call fails without returning outside content

### Requirement: Agent conversations continue across attempts within a run
Within one run, calls to the same agent SHALL continue that agent's message history, so retries see the agent's own prior outputs and tool results.

#### Scenario: Coder retry sees its previous attempt
- **WHEN** a coder step fails and the pipeline retries it
- **THEN** the next coder call's history includes its previous output

### Requirement: Model calls accept the run cancellation token
Cancellation SHALL be observed at step boundaries and long model calls SHALL be bounded by the per-step timeout, which aborts the session; a cancelled run SHALL NOT fall back to heuristic writes.

#### Scenario: Cancel during a long model call
- **WHEN** the operator cancels while a planner/coder model call is running
- **THEN** the run resolves CANCELLED at the next step boundary without executing further steps

### Requirement: Tool activity streams as run events when a sink is bound
When an event sink is registered, function tool calls and results during model calls SHALL be emitted as `tool_call`/`tool_result` events with tool name, call id, and redacted previews. Without a sink, no streaming capability SHALL be attached.

#### Scenario: Coder reads files during a long call
- **WHEN** a coder with read tools runs under the service
- **THEN** subscribers see tool_call events before the step completes

#### Scenario: Plain CLI run unchanged
- **WHEN** no sink is registered
- **THEN** no event-stream capability is attached to the agent

### Requirement: Opt-in coder write tools with in-loop checks
When `[project] coder_write_tools = true` (the default), the coder SHALL receive Pi native edit/write tools (guarded against escaping the workspace or touching `.git`) and may use `run_check` when configured, all within one model call; when off, the coder receives no write tools.

#### Scenario: Incremental fix loop
- **WHEN** coder_write_tools is on and the coder writes a file then runs the check
- **THEN** a failing check is visible to the model in the same call and it can correct the file before returning

#### Scenario: Write tools off
- **WHEN** coder_write_tools is off
- **THEN** the coder receives no write tool

### Requirement: Changed files derive from disk in write-tool mode
In write-tool mode the reported `changed_files` SHALL be derived from git status after the call (unioned with any structured edits returned), so review and diff surfaces reflect exactly what was written.

#### Scenario: Partial progress survives a failed attempt
- **WHEN** a coder call writes two files then the step fails later
- **THEN** the written files remain in the working tree for the retry attempt

