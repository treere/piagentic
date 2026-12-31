# config-directory — delta

## MODIFIED Requirements

### Requirement: Load project config from a directory
The system SHALL accept a `.piagentic/` directory (containing `pipeline.toml`) as the primary project config location, and SHALL still honour the legacy `.devswarm/` directory as fallback, resolving prompt and MCP references relative to the directory actually loaded. Discovery precedence SHALL be: explicit `--config`, then `.piagentic/pipeline.toml`, then `.devswarm/pipeline.toml`, then the single-file forms `.piagentic.toml` then `devswarm.toml`, then named pipelines (looked up under `pipelines/` in either config directory), then the built-in default.

#### Scenario: Directory config drives the run
- **WHEN** a workspace contains `.piagentic/pipeline.toml`
- **THEN** the run executes that pipeline with prompts loaded from its files

#### Scenario: Legacy directory still loads
- **WHEN** a workspace contains only `.devswarm/pipeline.toml`
- **THEN** discovery still loads it, but a `.piagentic/pipeline.toml` in the same workspace wins

#### Scenario: Missing pipeline file inside the directory
- **WHEN** neither `.piagentic/` nor `.devswarm/` contains `pipeline.toml` and no single-file config exists
- **THEN** discovery falls through to the built-in default pipeline

### Requirement: Scaffold the directory with init
The system SHALL make `init` write `.piagentic/pipeline.toml` (minimal scaffold by default, full built-in pipeline copy plus example skill with `--full`), and SHALL leave an existing pipeline file untouched when one is already present.

#### Scenario: Init creates the directory layout
- **WHEN** a user runs init on a workspace without `.piagentic/`
- **THEN** `.piagentic/pipeline.toml` is created and validate-config passes on the directory

#### Scenario: Init never overwrites an existing pipeline
- **WHEN** a user runs init on a workspace that already has `.piagentic/pipeline.toml`
- **THEN** the existing file is left untouched
