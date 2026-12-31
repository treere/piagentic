# config-directory — delta

## MODIFIED Requirements

### Requirement: Scaffold the directory with init
The system SHALL make `init` write `.piagentic/pipeline.toml` (default flow) plus one prompt file per agent under `.piagentic/agents/`, referenced from the pipeline, refusing to overwrite an existing `.piagentic/` without `--force`. With `--openspec`, `init` SHALL additionally scaffold the OpenSpec factory template: the multi-phase authoring pipeline, per-phase agent prompts and skills (including `ponytail` as a plain skill), the generic helper scripts under `scripts/`, a `factory/backlog.md`, and — when the repo has no `openspec/` directory yet — a starter `openspec/config.yaml` with `specs/` and `changes/archive/` layout. Template copies SHALL never overwrite existing files.

#### Scenario: Init creates the directory layout
- **WHEN** a user runs init on a workspace without `.piagentic/`
- **THEN** the directory, pipeline, and five prompt files are created and validate-config passes on the directory

#### Scenario: Init --openspec scaffolds the factory template
- **WHEN** a user runs init --openspec on a workspace without `.piagentic/` or `openspec/`
- **THEN** the authoring pipeline, phase agents/skills, helper scripts, factory backlog and openspec starter are created, and validate-config passes on the scaffolded pipeline

#### Scenario: Init never overwrites
- **WHEN** a user runs init (with or without --openspec) on a workspace that already has `.piagentic/pipeline.toml`
- **THEN** existing files are left untouched and the skipped files are reported
