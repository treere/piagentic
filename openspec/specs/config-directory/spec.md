# config-directory Specification

## Purpose
TBD - created by archiving change devswarm-dir-and-mcp. Update Purpose after archive.
## Requirements
### Requirement: Load project config from a directory
The system SHALL accept a `.devswarm/` directory (containing `pipeline.toml`) wherever a config file is accepted (`--config`, `validate-config`, discovery), resolving prompt and MCP references relative to it.

#### Scenario: Directory config drives the run
- **WHEN** a workspace contains `.devswarm/pipeline.toml`
- **THEN** the run executes that pipeline with prompts loaded from its files

#### Scenario: Missing pipeline file inside the directory
- **WHEN** `.devswarm/` exists without `pipeline.toml`
- **THEN** loading fails with an error naming the expected file

### Requirement: Reference prompt content from files
The system SHALL support `purpose_file` and `system_prompt_file` on agent definitions (paths relative to the config directory), inlining content at load; setting both inline and file forms, or pointing at a missing file, SHALL fail validation naming the path.

#### Scenario: Long prompt lives in a file
- **WHEN** an agent sets `system_prompt_file = "agents/reviewer.md"`
- **THEN** the agent uses the file content as its system prompt

#### Scenario: Inline and file conflict
- **WHEN** an agent sets both `system_prompt` and `system_prompt_file`
- **THEN** loading fails with an error naming the agent and the conflict

### Requirement: Scaffold the directory with init
The system SHALL make `init` write `.devswarm/pipeline.toml` (default flow) plus one prompt file per agent under `.devswarm/agents/`, referenced from the pipeline, refusing to overwrite an existing `.devswarm/` without `--force`.

#### Scenario: Init creates the directory layout
- **WHEN** a user runs init on a workspace without `.devswarm/`
- **THEN** the directory, pipeline, and five prompt files are created and validate-config passes on the directory

### Requirement: Minimal directory layout is a single pipeline file
A minimal `.devswarm/` setup SHALL consist of `pipeline.toml` alone; prompt files (`agents/*.md`) and skill packs remain supported when a project adds them.

#### Scenario: Minimal setup validates and runs
- **WHEN** only `.devswarm/pipeline.toml` (minimal scaffold) exists in a repo
- **THEN** config discovery loads it and a run executes the standard steps

