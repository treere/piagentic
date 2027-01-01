# run-history Specification

## Purpose
TBD - created by archiving change run-history. Update Purpose after archive.
## Requirements
### Requirement: Browse run history from the CLI
The system SHALL provide a `history` command listing runs from the daemon over HTTP with filters (outcome, workspace substring, since/until, task substring) and a per-run timeline view. The CLI SHALL NOT open the store database directly.

#### Scenario: User lists failed runs on a repo
- **WHEN** a user runs history filtered by outcome FAILED and a workspace path
- **THEN** only matching runs are listed newest-first with outcome, duration, and branch

#### Scenario: User inspects one run
- **WHEN** a user requests a single run id
- **THEN** the CLI prints its timeline (phases, verdicts, iterations) from stored events fetched from the daemon

### Requirement: Export a post-mortem bundle
The system SHALL provide an `export` command writing a run's full record (record + ordered events + verdicts + diff stat) as JSON (default, machine-readable) or Markdown (chronological narrative), to stdout or a file, fetched from the daemon over HTTP.

#### Scenario: User exports JSON for scripting
- **WHEN** a user exports a known run as JSON
- **THEN** the output contains the run record, all stored events in order, and verdicts

#### Scenario: User exports Markdown for a review
- **WHEN** a user exports a known run as Markdown
- **THEN** the output narrates header, timeline, verdicts, failures, and diff stat

#### Scenario: Export of unknown run
- **WHEN** a user exports an unknown run id
- **THEN** the command exits non-zero with a clear message

### Requirement: Aggregate run statistics
The system SHALL provide a `stats` command reporting counts by outcome, success rate, average iterations/duration, top failing steps, and per-workspace breakdown, honoring the same filters as history, computed by the daemon (`GET /stats`) over HTTP.

#### Scenario: User checks a repo's health
- **WHEN** a user runs stats filtered to a workspace
- **THEN** it prints outcome counts, success rate, averages, and the most failing steps

### Requirement: Prune old runs safely
The system SHALL provide a `prune --older-than <duration>` command that previews deletions by default (`--dry-run` behavior) and deletes runs with their events in one transaction only with explicit `--yes`, executed by the daemon over HTTP (`POST /prune`).

#### Scenario: User previews retention
- **WHEN** a user runs prune without `--yes`
- **THEN** it prints how many runs and events would be deleted and deletes nothing

#### Scenario: Prune refuses unbounded deletes
- **WHEN** a user runs prune without `--older-than`
- **THEN** the command exits non-zero without touching the store

