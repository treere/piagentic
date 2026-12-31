# Design: openspec-factory-template

## Context

The reference setup encodes the whole OpenSpec cycle in the target repo:
pipeline steps author each artifact with a dedicated agent+skill,
deterministic Python scripts do the mechanical glue, and a checkpoint
commit lands the validated artifacts on the base branch before
implementation starts. Every run goes through authoring and archives its
own change at the end; there is no apply/chore bypass (a downstream
variant gates authoring on `kind != "chore"`, but the template keeps the
cycle unconditional). Failed runs park the unfinished change under
`factory/parked/` via the `on_failure` hook so the next run is not blocked.

piagentic today can express all of this — the downstream pipeline runs
on piagentic unmodified — but the setup must be recreated by hand in
every repo.

## Goals / Non-Goals

**Goals:** `init --openspec` gives a new repo the proven factory cycle
in one command, with zero core changes and zero overwrites. Template
assets ship in the npm package (like `src/ui/`) and are copied verbatim
into the target repo, where they remain editable per-repo customizations.

**Non-Goals:** native `openspec.*` step types in the orchestrator;
invoking the `openspec` binary from `init`; converting the helper
scripts to TypeScript subcommands; touching repos that use plain `init`.

## Decisions

### Template-only, no core changes
The scaffold is data: `src/templates/openspec/` containing
`pipeline.toml`, `agents/*.md`, `skills/*/SKILL.md`, `scripts/*.py`,
`factory/backlog.md` and an `openspec/config.yaml` starter. `init
--openspec` copies the tree recursively, skipping files that already
exist. All pipeline behavior comes from existing primitives: `when`
gating for the authoring phase, command steps for checks and scripts,
`commit_to_base` for checkpoint/integrate-on-main, skills injection for
phase guidance, `on_failure` for parking.

### Generic scripts, same names
Eight scripts carry over with their proven names and contracts:
`guard_no_active.py` (feature runs require no active change),
`merge_spec_deltas.py` (restore scenarios LLM authors omit from
MODIFIED blocks), `check_specs.py`, `check_artifacts.py` (proposal/
design/tasks presence and shape), `checkpoint_spec.py` (commit only
`openspec/changes/<slug>/`), `tick_tasks.py` (tick remaining checkboxes
after gates pass), `archive_after_run.py` (sync deltas, archive, commit),
`park_change.py` (move unfinished change to `factory/parked/`).
Project-specific scripts (preflight, file protection, custom review)
stay out of the template and are documented as customization points.
Assumption: target repos have `python3`, as the reference setup does.

### Pipeline shape
Authoring steps run unconditionally on every run (the active-change
guard also runs first on every run, which is consistent with
archive-at-end plus park-on-failure keeping the workspace clean); each
authoring agent retries its own step; `check-specs` retries back to `author-specs`;
`verify-author` runs `openspec validate --all --strict` and retries to
author-specs on failure, so malformed artifacts self-heal instead of
failing the run. After `checkpoint`, the normal plan → implement →
format → verify (`verify = true`, placeholder gate command for the repo
to adapt) → tick → integrate → archive flow runs. `done_when` requires
plan, tests and commit; reviewer approval is not a hard gate in the
reference setup and stays configurable.

### Ponytail stays a skill
`ponytail` ships as one template skill among the OpenSpec phase skills,
injected into planner/coder prompts only. It gets no steps, no scripts,
no core support — style guidance, exactly as today.

## Risks / Trade-offs

- Template scripts assume a single active change directory convention;
  repos with parallel OpenSpec changes need script adjustments (they
  remain editable copies).
- The verify gate command is a placeholder (`npm test`); repos must
  adapt it to their own gate or `done_when.tests_passed` will be wrong.
- Copied scripts drift from the template over time; regeneration is
  intentionally not offered (`init` never overwrites). Upgrades are
  manual, matching how the reference repo evolved its copies.
