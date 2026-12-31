# project-config Specification

## Purpose
TBD - created by archiving change project-config. Update Purpose after archive.
## Requirements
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

### Requirement: Scaffold a project config with init
The system SHALL provide `dev-swarm init --dir REPO` writing a commented starter `.devswarm/` directory (pipeline mirroring the default flow plus one prompt file per agent), refusing to overwrite existing project config unless `--force` is given.

#### Scenario: Init creates the starter file
- **WHEN** a user runs init on a workspace without project config
- **THEN** the directory layout is created and validate-config passes on it

#### Scenario: Init refuses to overwrite
- **WHEN** a user runs init on a workspace that already has project config without `--force`
- **THEN** the command exits non-zero and the existing files are untouched

### Requirement: Resolve per submit and record the source
The system SHALL resolve the pipeline at submit time (explicit flag, else project directory, else project file, else default), snapshot it for the run, and record the source (`explicit:<path>`, `project:<path>`, `default`) on the run record visible via the API and UI.

#### Scenario: One service serves two configured projects
- **WHEN** two submits target workspaces with different project configs
- **THEN** each run executes its own workspace's pipeline

#### Scenario: Run shows its config source
- **WHEN** a client inspects a run started from a project file
- **THEN** the record reports the project file as its pipeline source

### Requirement: Configure worktree support per project
The system SHALL support an optional `[project]` section in the pipeline config with `worktree_supported` (default true), `worktree_default` (default false), and `base_branch` (default "" meaning current HEAD). Effective worktree use is the explicit submit request OR the project default, refused when unsupported; `worktree_default=true` with `worktree_supported=false` and invalid branch names are config errors at load time.

#### Scenario: Project forbids worktrees
- **WHEN** a project declares `worktree_supported = false` and a run requests a worktree
- **THEN** the submit fails fast with a clear error naming the project setting

#### Scenario: Project defaults to worktrees
- **WHEN** a project declares `worktree_default = true` and a run does not request one
- **THEN** the run executes in a per-run worktree anyway

#### Scenario: Project declares a default base branch
- **WHEN** a project declares `base_branch = "main"` and a run does not name one
- **THEN** the run starts from `main` instead of the currently checked-out branch

#### Scenario: Contradictory project config
- **WHEN** `worktree_default = true` appears with `worktree_supported = false`
- **THEN** config loading fails naming the contradictory settings

