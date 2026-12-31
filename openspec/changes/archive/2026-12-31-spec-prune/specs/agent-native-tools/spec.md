## MODIFIED Requirements
### Requirement: Planner and coder models can read the workspace natively
When a model is configured, planner/coder/reviewer agents SHALL receive Pi native read-only tools (read/grep/find/ls) resolved inside the workspace cwd; coder additionally receives edit/write when write tools are enabled.

#### Scenario: Coder inspects a file before patching
- **WHEN** a coder with a model runs in a repo
- **THEN** it can read file contents via tools before editing

#### Scenario: Read tool cannot escape the workspace
- **WHEN** a read tool is asked for a path outside the workspace
- **THEN** the call fails without returning outside content
### Requirement: Model calls accept the run cancellation token
Cancellation SHALL be observed at step boundaries and long model calls SHALL be bounded by the per-step timeout, which aborts the session; a cancelled run SHALL NOT fall back to heuristic writes.

#### Scenario: Cancel during a long model call
- **WHEN** the operator cancels while a planner/coder model call is running
- **THEN** the run resolves CANCELLED at the next step boundary without executing further steps
### Requirement: Opt-in coder write tools with in-loop checks
When `[project] coder_write_tools = true` (the default), the coder SHALL receive Pi native edit/write tools (guarded against escaping the workspace or touching `.git`) and may use `run_check` when configured, all within one model call; when off, the coder receives no write tools.

#### Scenario: Incremental fix loop
- **WHEN** coder_write_tools is on and the coder writes a file then runs the check
- **THEN** a failing check is visible to the model in the same call and it can correct the file before returning

#### Scenario: Write tools off
- **WHEN** coder_write_tools is off
- **THEN** the coder receives no write tool
## REMOVED Requirements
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
