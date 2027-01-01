# agent-config Specification

## Purpose
TBD - created by archiving change configurable-pipeline. Update Purpose after archive.
## Requirements
### Requirement: Define agents declaratively
The system SHALL load agent definitions from TOML config (file or `.piagentic/` directory, legacy `.devswarm/` honoured), each with a unique name, purpose, system prompt (inline or via `system_prompt_file`), optional model override, a tool list, skills, and optional MCP servers (`mcp`).

#### Scenario: Valid agent file loads
- **WHEN** an operator provides a config with well-formed agent definitions
- **THEN** the system instantiates each agent with its purpose, personality, model, and restricted tool set

#### Scenario: Prompt file content is inlined at load
- **WHEN** an agent sets `system_prompt_file` pointing at an existing file
- **THEN** the agent uses the file content, resolved relative to the config directory

#### Scenario: Unknown MCP server fails the step
- **WHEN** an agent lists an MCP server with no matching declaration
- **THEN** session creation fails naming the agent and the server, before any model call

#### Scenario: Agent attaches an existing skill
- **WHEN** an agent sets `skills = ["ponytail"]` and the skill file exists under the config directory
- **THEN** loading succeeds and the skill content is available to the agent's model calls

#### Scenario: Agent attaches a missing skill
- **WHEN** an agent sets `skills` naming a skill without a `SKILL.md` file
- **THEN** config loading fails with an error naming the skill

### Requirement: Validate configs without running
The system SHALL provide a `validate-config` CLI command that parses a config file or directory (validating TOML shape, `when` expressions and gate fields) and reports problems without touching any workspace.

#### Scenario: Operator checks a bad config
- **WHEN** a user runs validate-config on a file with invalid TOML or an invalid when/gate
- **THEN** the command exits non-zero naming the problem

#### Scenario: Operator checks a directory config
- **WHEN** a user runs validate-config on a `.piagentic/` directory
- **THEN** the scaffolded pipeline and referenced prompt files validate

### Requirement: Role-named agents may be implicit
A step referencing `agent.<name>` where `<name>` is one of planner/coder/reviewer SHALL resolve to the implicit default agent for that name when no `[[agents]]` block defines it. An explicit block for the same name SHALL take precedence wholesale. Git integration is a step type (`uses = "integrate"`), not an agent.

#### Scenario: Steps without agent blocks
- **WHEN** a pipeline's steps use `agent.planner`..`agent.integrator` with no `[[agents]]` section
- **THEN** the config loads and behaves as the default pipeline for those steps

#### Scenario: Explicit block overrides the implicit default
- **WHEN** a pipeline defines `[[agents]] name = "coder"` with a custom model
- **THEN** coder steps use that definition, not the implicit default

### Requirement: The read tool grant enables native read tools
Agents SHALL receive Pi native read-only tools (read/grep/find/ls) as their base toolset resolved inside the workspace; write tools additionally require a declared `write` tool plus the project write gate, and a declared `command` tool grants bash.

#### Scenario: Coder keeps read tools
- **WHEN** a coder's declared tools omit `read`
- **THEN** its session still receives the native read-only toolset

### Requirement: Integrator merge eligibility inputs
The integrator SHALL receive the run's assessed risk and the project auto-merge threshold/base branch via its context, and SHALL treat unknown risk as ineligible.

#### Scenario: Unknown risk never merges
- **WHEN** integrate runs without a preceding review (risk unknown) and auto_merge_below is set
- **THEN** no merge occurs and the task branch is left as today

### Requirement: Scoped native task-submission tools
Agents MAY declare the reserved tool names `submit_task` and `list_recent_tasks` in `tools` (same declarative convention as `command` → `bash`). Piagentic SHALL inject them as native tools bound to the calling run: `submit_task` accepts only `title`, `description`, `kind` (bugfix|feature|refactor|docs|chore) and `priority` (low|normal|high|urgent) — no directory, push, worktree, cancel or answer parameters — and SHALL enforce server-side guards: workspace fixed to the calling run's, a per-run submission cap, and rejection of titles duplicating queued/running/recent runs in the workspace. Successful submissions SHALL be queued as child runs inheriting the parent run's config with the classified `taskKind`, linked to the parent via `parentRunId` with the `priority` recorded. `list_recent_tasks` SHALL be read-only (run id, task title, status). The reserved names SHALL never be passed to the agent session as built-in tools.

#### Scenario: Triage agent queues classified work
- **WHEN** an agent declaring `submit_task` submits a task with a valid kind and priority
- **THEN** a child run is queued in the same workspace with that taskKind, linked to the submitting run as parent

#### Scenario: Duplicate and invalid submissions are rejected in-band
- **WHEN** the agent submits a duplicate title or an unknown kind
- **THEN** the tool returns an error describing the reason and no run is created

#### Scenario: Runaway agent hits the cap
- **WHEN** an agent submits more tasks than the per-run cap allows
- **THEN** further submissions are rejected with a cap error while already-queued children proceed

