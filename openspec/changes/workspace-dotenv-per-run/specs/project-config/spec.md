# project-config — delta

## MODIFIED Requirements

### Requirement: Declare the pipeline inside the project
The system SHALL look for project configuration in the workspace root — a `.piagentic/` directory first, then `.piagentic.toml`, with legacy `.devswarm/` and `devswarm.toml` still honoured as fallbacks — and use it as that project's pipeline and agent configuration when no explicit `--config` is given. The workspace `.env` (precedence: workspace `.env` > cwd `.env`, real process env always wins per-key) SHALL be applied scoped to that run's command and test steps only, on both the CLI and service paths; it SHALL never leak into other runs of the same service process, and `process.env` SHALL NOT be mutated (model credentials remain owned by the Pi auth store / service process environment).

#### Scenario: Project file drives the run
- **WHEN** a workspace contains a valid project pipeline file and no explicit config is provided
- **THEN** the run executes that project's pipeline and agents

#### Scenario: Project directory takes precedence over the file
- **WHEN** a workspace contains both a config directory pipeline and a single-file config
- **THEN** the run executes the directory's pipeline

#### Scenario: No project file falls back to default
- **WHEN** a workspace contains no project config file or directory and no explicit config is provided
- **THEN** the run executes the built-in default pipeline, exactly as before

#### Scenario: Broken project file fails fast
- **WHEN** the workspace pipeline config is unparseable or invalid
- **THEN** the submit fails before anything runs, naming the file path and the reason (CLI exit non-zero / HTTP 422), never silently falling back

#### Scenario: Two projects keep separate env values
- **WHEN** two sequential submits in one service process target workspaces whose `.env` files define the same key differently
- **THEN** each run's command steps observe its own workspace value, a variable present in the real process environment wins over both files, and the process env is unchanged afterwards
