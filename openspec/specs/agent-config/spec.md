# agent-config Specification

## Purpose
TBD - created by archiving change configurable-pipeline. Update Purpose after archive.
## Requirements
### Requirement: Define agents declaratively
The system SHALL load agent definitions from TOML config (file or `.devswarm/` directory), each with a unique name, a purpose statement, a personality (system prompt) — inline or via `purpose_file`/`system_prompt_file` — an optional model override, a tool allowlist chosen from a fixed vocabulary (`read`, `write`, `command`, `git_read`, `git_write`), and an optional list of MCP servers (`mcp`).

#### Scenario: Valid agent file loads
- **WHEN** an operator provides a config with well-formed agent definitions
- **THEN** the system instantiates each agent with its purpose, personality, model, and restricted tool set

#### Scenario: Unknown tool is rejected
- **WHEN** an agent definition lists a tool outside the fixed vocabulary
- **THEN** config loading fails with an error naming the agent and the unknown tool, before any workspace is touched

#### Scenario: Duplicate agent name is rejected
- **WHEN** two agent definitions share the same name
- **THEN** config loading fails with an error naming the duplicated name

#### Scenario: Prompt file content is inlined at load
- **WHEN** an agent sets `system_prompt_file` pointing at an existing file
- **THEN** the agent uses the file content, resolved relative to the config directory

#### Scenario: Unknown MCP server is rejected
- **WHEN** an agent lists an MCP server with no matching declaration
- **THEN** config loading fails with an error naming the agent and the server, before any workspace is touched

#### Scenario: Agent attaches an existing skill
- **WHEN** an agent sets `skills = ["ponytail"]` and `.devswarm/skills/ponytail/SKILL.md` exists
- **THEN** loading succeeds and the skill content is available to the agent's model calls

#### Scenario: Agent attaches a missing skill
- **WHEN** an agent sets `skills` naming a skill without a `SKILL.md` file
- **THEN** config loading fails with an error naming the agent and the skill

### Requirement: Validate configs without running
The system SHALL provide a `validate-config` CLI command that checks a config file or directory and reports all problems without touching any workspace.

#### Scenario: Operator checks a bad config
- **WHEN** a user runs validate-config on a file with an unknown agent reference or tool
- **THEN** the command exits non-zero and prints each problem with its location

#### Scenario: Operator checks a directory config
- **WHEN** a user runs validate-config on a `.devswarm/` directory
- **THEN** prompt files and MCP references are validated along with the pipeline

### Requirement: Role-named agents may be implicit
A step referencing `agent.<role>` where `<role>` is one of planner/coder/tester/reviewer/integrator SHALL resolve to the built-in default agent for that role when no `[[agents]]` block defines that name. An explicit block for the same name SHALL take precedence wholesale.

#### Scenario: Steps without agent blocks
- **WHEN** a pipeline's steps use `agent.planner`..`agent.integrator` with no `[[agents]]` section
- **THEN** the config loads and behaves as the default pipeline for those steps

#### Scenario: Explicit block overrides the implicit default
- **WHEN** a pipeline defines `[[agents]] name = "coder"` with a custom model
- **THEN** coder steps use that definition, not the implicit default

### Requirement: The read tool grant enables native read tools
An agent whose resolved tools include `read` SHALL receive the native read toolset when a model is configured; an agent without `read` SHALL NOT receive it, regardless of role.

#### Scenario: Read removed disables native tools
- **WHEN** a coder's tools are set to `["write"]` only
- **THEN** its model calls run without the read toolset (role tool requirements still validated as today)

### Requirement: Per-agent native tool mode
Agent definitions SHALL accept `native_tools` (`auto` default, `on`, `off`) controlling native tool attempts on custom endpoints. Invalid values SHALL be rejected at config load.

#### Scenario: Operator disables probing
- **WHEN** an agent sets `native_tools = "off"`
- **THEN** its custom-endpoint calls never attempt toolsets

### Requirement: Agents may declare a fallback model
Agent definitions SHALL accept `fallback_model` (model string, optional). When set, model failures of the API/empty-response class SHALL retry against the fallback model before the step fails.

#### Scenario: Primary provider down
- **WHEN** the primary model returns server errors and a fallback_model is configured
- **THEN** the call is retried on the fallback model and the step can still succeed

#### Scenario: No fallback configured
- **WHEN** no fallback_model is set and the primary fails transiently
- **THEN** same-model retries apply (RetryOnModelErrors) before giving up

### Requirement: Integrator merge eligibility inputs
The integrator SHALL receive the run's assessed risk and the project auto-merge threshold/base branch via its context, and SHALL treat unknown risk as ineligible.

#### Scenario: Unknown risk never merges
- **WHEN** integrate runs without a preceding review (risk unknown) and auto_merge_below is set
- **THEN** no merge occurs and the task branch is left as today

