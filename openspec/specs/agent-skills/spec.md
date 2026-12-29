# agent-skills Specification

## Purpose
TBD - created by archiving change devswarm-dir-and-mcp. Update Purpose after archive.
## Requirements
### Requirement: Attach skill packs to agents
The system SHALL support `.devswarm/skills/<name>/SKILL.md` skill packs attached per agent via `skills = [...]`, injecting each pack's content into the agent's system prompt at load time.

#### Scenario: Coder runs with the ponytail skill
- **WHEN** the coder agent sets `skills = ["ponytail"]` and the skill exists
- **THEN** its model calls include the skill content in the system prompt

#### Scenario: Missing skill fails fast
- **WHEN** an agent lists a skill with no `.devswarm/skills/<name>/SKILL.md`
- **THEN** loading fails with an error naming the agent and the skill

### Requirement: Scaffold an example skill with init
The system SHALL make `init` write `.devswarm/skills/example/SKILL.md` (a minimal documented template) alongside the pipeline and agent prompts.

#### Scenario: Init creates the example skill
- **WHEN** a user runs init on a workspace without project config
- **THEN** the example skill exists and validate-config passes on the directory

