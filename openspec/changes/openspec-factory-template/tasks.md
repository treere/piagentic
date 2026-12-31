# Tasks: openspec-factory-template

## 1. Template assets (src/templates/openspec/)
- [ ] `pipeline.toml`: authoring phases ungated — every run authors its change (proposal → specs → merge/check → design → tasks → artifacts check → openspec validate → checkpoint), then plan → implement → verify (placeholder gate argv, commented) → verify-openspec → tick-tasks → our-review hook left as documented customization point → integrate → archive; `[project] commit_to_base = true`, `cleanup_on_failure = true`, `on_failure` park hook
- [ ] `agents/*.md`: generalized per-phase prompts (proposal-writer, specs-writer, design-writer, tasks-writer, planner, coder) — contract: read active change + main specs, never edit `openspec/specs/` or `changes/archive/` directly, tool-efficiency rules, English artifacts
- [ ] `skills/`: openspec, openspec-proposal, openspec-specs, openspec-design, openspec-tasks, ponytail (phase skills injected per agent in pipeline)
- [ ] `scripts/*.py`: generic guard_no_active, merge_spec_deltas, check_specs, check_artifacts, checkpoint_spec, tick_tasks, archive_after_run, park_change (single-active-change discovery, repo root relative to script location)
- [ ] `factory/backlog.md` stub + `openspec/config.yaml` starter (context/rules placeholders, gate command note) with `specs/` and `changes/archive/` layout

## 2. CLI: init --openspec
- [ ] `src/cli.ts`: `--openspec` flag on `init`; recursive template copy that never overwrites existing files (reports created vs skipped); scaffold `openspec/` starter only when missing; plain `init` unchanged
- [ ] Package build copies `src/templates` into `dist/` alongside `ui/` (fix the copy step if needed so existing dist trees do not nest/stale)

## 3. Tests
- [ ] `init --openspec` on a temp git repo creates pipeline/agents/skills/scripts/factory + openspec starter; `validate-config` passes on the scaffolded pipeline
- [ ] Re-running `init --openspec` overwrites nothing (content unchanged, skipped reported)
- [ ] Script smoke: tick_tasks ticks checkboxes in a scratch change; checkpoint_spec commits only `openspec/changes/<slug>/` paths; merge_spec_deltas restores a missing scenario into a MODIFIED block

## 4. Docs + spec
- [ ] README: "OpenSpec factory mode" section (what --openspec scaffolds, full-cycle-per-run semantics, park/restore flow, customization points: verify argv, preflight/review/protect steps)
- [ ] Delta spec (this change): config-directory MODIFIED for `init --openspec`
- [ ] `openspec validate --strict` passes for this change

## 5. Verification
- [ ] `npm run typecheck` clean; `npm test` green; `npm run build` ships templates in dist
- [ ] Manual smoke: `init --openspec` in a scratch repo, then a run against it authors, implements and archives its change end to end (a chore-kind task included)
