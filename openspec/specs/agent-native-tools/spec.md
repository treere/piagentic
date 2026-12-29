# agent-native-tools Specification

## Purpose
TBD - created by archiving change coder-tools-and-history. Update Purpose after archive.
## Requirements
### Requirement: Planner and coder models can read the workspace natively
When a model is configured and the agent's tools include `read`, the agent SHALL receive bounded read-only tools (`read_file`, `list_files`, `grep`) resolved inside the workspace. Writes SHALL remain structured output applied by the harness; no native write tool SHALL be exposed.

#### Scenario: Coder inspects a file before patching
- **WHEN** a coder with a model and `read` tool runs in a repo
- **THEN** it can read file contents via tools before returning its edits

#### Scenario: Read tool cannot escape the workspace
- **WHEN** a read tool is asked for a path outside the workspace
- **THEN** the call fails without returning outside content

### Requirement: Agent conversations continue across attempts within a run
Within one run, calls to the same agent SHALL continue that agent's message history, so retries see the agent's own prior outputs and tool results.

#### Scenario: Coder retry sees its previous attempt
- **WHEN** a coder step fails and the pipeline retries it
- **THEN** the next coder call's history includes its previous output

### Requirement: Model calls accept the run cancellation token
Model calls made for a run SHALL be cancellable via the run's cancel signal while in flight.

#### Scenario: Cancel during a long model call
- **WHEN** the operator cancels while a planner/coder model call is running
- **THEN** the call aborts promptly and the run resolves CANCELLED without heuristic fallback writes

### Requirement: Custom endpoints probe native tool support once, then degrade permanently
For a custom model with read tools attached in `auto` mode, the system SHALL attempt the structured+tools call; on a compatibility-class failure (unsupported feature or gateway 4xx) it SHALL complete the same call via the text+parse path and SHALL NOT attempt tools for that model again in this process. Transient failures SHALL degrade for that call only without being remembered.

#### Scenario: Gateway rejects tool definitions
- **WHEN** the first tool-enabled call to a custom gateway fails with an unsupported-feature error
- **THEN** the step still completes via the text path, and later calls to that model skip the probe

#### Scenario: Transient network error does not poison the cache
- **WHEN** a tool-enabled call fails with a connection error
- **THEN** that call completes via the text path, but the next call probes tools again

### Requirement: Cancel and misconfiguration never degrade
`RunCancelled` and `ModelConfigError` SHALL propagate in every native_tools mode and SHALL NOT be recorded as tool-unsupported.

#### Scenario: Operator cancels during the probe call
- **WHEN** cancel fires during a tool-enabled custom call
- **THEN** the cancellation propagates and no text-path retry is attempted

### Requirement: Forced mode fails loudly
With `native_tools = "on"`, a failed tool-enabled call SHALL propagate as a step failure instead of degrading to the text path.

#### Scenario: Forced tools on an incapable gateway
- **WHEN** a custom gateway rejects tool definitions and the agent forces `on`
- **THEN** the step fails with the underlying error visible

### Requirement: Custom endpoints degrade through prompted-output tools
For custom models with read toolsets in auto mode, a structured-output compatibility failure SHALL retry the same call with PromptedOutput and the same toolsets attached, remembering the structured stage as unsupported for that model. A prompted-stage compatibility failure SHALL fall back to the text-only path and remember the model as tool-unsupported.

#### Scenario: Gateway rejects named tool_choice but accepts tool calls
- **WHEN** the structured attempt fails with a 400 on tool_choice
- **THEN** the same call completes via prompted output with read tools active, and later calls skip the structured stage

#### Scenario: Gateway rejects tools entirely
- **WHEN** the prompted attempt also fails compatibility checks
- **THEN** the call completes via the text-only path and tools are not attempted again for that model

### Requirement: Agents can record project memory through a native tool
When a memory store is bound to the run, planner/coder agents SHALL receive a `remember(content, tags?)` tool that persists a bounded entry scoped to the workspace, tagged with the source run. Without a store, the tool SHALL NOT be attached.

#### Scenario: Coder records a gotcha
- **WHEN** a coder calls remember during a run with content about a repo convention
- **THEN** the entry is stored under that workspace with the run id as source

#### Scenario: No store, no tool
- **WHEN** a run executes without a memory store bound
- **THEN** the agent's toolset contains no remember tool

### Requirement: Tool results are secret-redacted before reaching the model
Read-tool outputs SHALL pass through the platform redaction (secret patterns and exact registered values) before being returned to the model.

#### Scenario: Reading a file containing a credential
- **WHEN** read_file opens a file containing a registered secret value
- **THEN** the tool result shows the redacted placeholder instead of the value

### Requirement: Tool activity streams as run events when a sink is bound
When an event sink is registered, function tool calls and results during model calls SHALL be emitted as `tool_call`/`tool_result` events with tool name, call id, and redacted previews. Without a sink, no streaming capability SHALL be attached.

#### Scenario: Coder reads files during a long call
- **WHEN** a coder with read tools runs under the service
- **THEN** subscribers see tool_call events before the step completes

#### Scenario: Plain CLI run unchanged
- **WHEN** no sink is registered
- **THEN** no event-stream capability is attached to the agent

### Requirement: Opt-in coder write tools with in-loop checks
When `[project] coder_write_tools = true`, the coder SHALL additionally receive a bounded `write_file` native tool (escape-safe, `.git`-rejecting, size-capped) and may use `run_check` (when configured) after writing, all within one model call. When the setting is off (default), writes SHALL remain structured output applied atomically by the harness.

#### Scenario: Incremental fix loop
- **WHEN** coder_write_tools is on and the coder writes a file then runs the check
- **THEN** a failing check is visible to the model in the same call and it can correct the file before returning

#### Scenario: Default unchanged
- **WHEN** coder_write_tools is off
- **THEN** the coder receives no write tool and edits land via the atomic structured path

### Requirement: Changed files derive from disk in write-tool mode
In write-tool mode the reported `changed_files` SHALL be derived from git status after the call (unioned with any structured edits returned), so review and diff surfaces reflect exactly what was written.

#### Scenario: Partial progress survives a failed attempt
- **WHEN** a coder call writes two files then the step fails later
- **THEN** the written files remain in the working tree for the retry attempt

