## MODIFIED Requirements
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
### Requirement: The read tool grant enables native read tools
Planner, coder and reviewer agents SHALL receive Pi native read-only tools (read/grep/find/ls) resolved inside the workspace; the declared tool grant is advisory and role defaults decide the actual toolset.

#### Scenario: Coder keeps read tools
- **WHEN** a coder's declared tools omit `read`
- **THEN** its session still receives the native read-only toolset
## REMOVED Requirements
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
