# Proposal: openspec-factory-template

## Why

OpenSpec works best when it is not just documentation but the pipeline
itself: a run first authors the change artifacts (proposal, spec deltas,
design, tasks), validates and checkpoints them, then plans/implements
against them, ticks the tasks, and archives. This authoring cycle is
already proven in production use on a downstream project, where it is
encoded entirely in that repo's `.piagentic/pipeline.toml` plus a handful
of deterministic Python helper scripts and per-phase skills/prompts.

piagentic has every primitive needed (`when` gating, command steps with
retry, `commit_to_base`, skill injection, prompt files, `on_failure`
hooks) but ships only a minimal pipeline template, so every repo that
wants the OpenSpec factory cycle must hand-write the pipeline, agents,
skills and scripts from scratch. Ponytail-style guidance, by contrast,
already works as a plain skill: it needs no pipeline structure.

## What Changes

- New opt-in scaffold: `piagentic init --openspec` writes a complete
  OpenSpec-factory setup into the target repo:
  - `.piagentic/pipeline.toml` — authoring phases (proposal → specs →
    merge/check → design → tasks → artifacts check → `openspec validate`),
    a checkpoint commit of the artifacts, then plan → implement →
    verify (incl. OpenSpec validation) → tick-tasks → integrate →
    archive steps. Every run goes through the full cycle; there is no
    kind-based bypass.
  - `.piagentic/agents/*.md` — per-phase agent prompts (proposal,
    specs, design, tasks writers, planner, coder), generalized from the
    proven downstream versions.
  - `.piagentic/skills/` — `openspec`, `openspec-proposal`,
    `openspec-specs`, `openspec-design`, `openspec-tasks`, `ponytail`.
  - `scripts/` — the generic deterministic glue (active-change guard,
    spec-delta merge/check, artifacts check, checkpoint, task ticking,
    post-run archive, park-on-failure) under the same names used by the
    proven setup, plus a `factory/backlog.md` stub.
  - `openspec/config.yaml` starter (`specs/`, `changes/archive/`) when
    the repo has no `openspec/` yet. No OpenSpec binary is invoked.
- `init` never overwrites existing files; plain `init` (minimal/full)
  behavior is unchanged.
- No orchestrator/store/service changes: the template uses only existing
  pipeline primitives.

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `config-directory`: `init --openspec` scaffolds the factory template
  described above.

## Impact

- New template assets under `src/templates/openspec/` (shipped in the
  package like `src/ui/`); ~60 lines of CLI copy logic in `init`.
- Target repos gain a `python3` expectation for the helper scripts
  (already the case in the proven setup). Repos not using `--openspec`
  are unaffected.
- Out of scope: native `openspec.*` step types in the orchestrator;
  repo-specific steps (protected-file lists, custom review scripts,
  preflight checks) remain per-repo customizations documented in the
  README; migrating the downstream repo that inspired this template.
