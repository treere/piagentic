# agent-skills Specification

## Purpose
TBD - created by archiving change devswarm-dir-and-mcp. Update Purpose after archive.
## Requirements
### Requirement: Attach skill packs to agents
The system SHALL support `skills/<name>/SKILL.md` packs attached per agent via `skills = [...]`, delivered per `[project] skills_mode`: `inline` (default) injects pack content into the agent system prompt at load, `native` registers pack paths with the harness skill loader for on-demand loading, `off` ignores declarations; missing files fail validation in inline/native modes. Ambient harness skill discovery SHALL be off unless `[project] ambient_skills = true`.

#### Scenario: Coder runs with the ponytail skill
- **WHEN** the coder agent sets `skills = ["ponytail"]`, the skill exists, and skills_mode is inline (default)
- **THEN** its model calls include the skill content in the system prompt

#### Scenario: Missing skill fails fast
- **WHEN** an agent lists a skill with no `skills/<name>/SKILL.md` and skills_mode is inline or native
- **THEN** loading fails with an error naming the agent and the skill

#### Scenario: Native mode registers paths without inlining
- **WHEN** skills_mode is native and an agent declares a skill
- **THEN** the session receives the skill pack path and the system prompt does not contain the pack content

#### Scenario: Ambient discovery is opt-in
- **WHEN** a workspace contains ambient harness skills and `ambient_skills` is unset
- **THEN** factory sessions do not load them

### Requirement: Scaffold an example skill with init
The system SHALL make `init` write `.piagentic/skills/example/SKILL.md` (a minimal documented template) alongside the pipeline and agent prompts.

#### Scenario: Init creates the example skill
- **WHEN** a user runs init on a workspace without project config
- **THEN** the example skill exists and validate-config passes on the directory

