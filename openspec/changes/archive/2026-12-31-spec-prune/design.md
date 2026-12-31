# Design: spec-prune

## Context

An audit cross-checked every baseline requirement title against the
codebase (plus full texts of suspect capabilities). Findings fell
into three buckets: (1) requirements describing Python-era machinery
that Pi embedded replaces or makes moot; (2) requirements for
features never built in this codebase and not wanted; (3)
requirements whose core behavior exists but whose text overclaims
(grammar, queueing, limits, visibility).

## Decisions

### Remove, don't implement
For bucket (1) and (2) the decision is deletion, not implementation:
the custom-endpoint ladder, fallback models, native-tools modes,
Logfire spans, exact-value redaction registry, OS file locks,
atomic patches, Emacs client and live eval suite all belonged to
the predecessor's problem shape. Nothing in current usage needs
them; keeping them would force either dead implementation work or
perpetually red specs.

### Trim partials to the implemented subset
For bucket (3) the requirement stays but its text and scenarios
shrink to what the code actually does: subset `when` grammar,
409-on-busy submits, between-step token budget, step-boundary
cancellation, role-based toolsets, Pi-native compaction (by
removing the trimming/limits requirements that Pi now owns).
`auto_merge_below` survives as its own requirement split out of
the removed `gate_if` compound requirement.

### Whole capabilities deleted
`emacs-integration` and `eval-smoke-suite` exist only as specs
(no code, no tests, no tooling). All their requirements are
removed and the spec directories deleted on archive, so
`openspec list --specs` reflects only capabilities the product
actually has.

## Risks

- Future contributors lose the record of *why* these behaviors are
  absent; mitigated by archived change history remaining readable.
- Trimmed requirements encode current limitations (e.g. no
  cross-process lock) as accepted behavior; if a future need
  arises, it must come back as a new change — deliberately.
