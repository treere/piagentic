## MODIFIED Requirements
## ADDED Requirements
### Requirement: auto_merge_below configuration
[project] SHALL accept `auto_merge_below` (`off|low|medium|high`, default `off`); integration SHALL auto-merge only when the reviewer-assessed risk is strictly below the threshold.

#### Scenario: Below threshold merges
- **WHEN** reviewer risk is low and auto_merge_below is medium
- **THEN** the task branch is merged into the base branch at integrate

#### Scenario: Unknown risk never merges
- **WHEN** integrate runs without a preceding review and auto_merge_below is set
- **THEN** no merge occurs and the task branch is left as today
## REMOVED Requirements
### Requirement: gate_if and auto_merge_below configuration
Steps SHALL accept `gate_if` (expression over kind/risk, validated like `when`). `[project]` SHALL accept `auto_merge_below` (`off|low|medium|high`, default `off`).

#### Scenario: Invalid gate_if rejected at load
- **WHEN** a pipeline declares `gate_if = 'risk == "extreme"'`
- **THEN** config loading fails naming the unknown risk literal
### Requirement: Unknown-agent validation exempts role names
Config validation SHALL accept step agent references that name a known role (implicit default) and SHALL still reject references to undefined non-role agent names at load.

#### Scenario: Non-role typo still rejected
- **WHEN** a step uses `agent.planer` (not a role, not defined)
- **THEN** config loading fails naming the unknown agent
