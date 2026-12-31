# service-api — delta

## MODIFIED Requirements

### Requirement: Approve a waiting run over HTTP
The service SHALL provide `POST /runs/{id}/answer` accepting a `decision` (`approve` or `reject`) and optional free `text`, returning 404 for unknown runs and 409 when the run is not waiting at a gate; `POST /runs/{id}/approve` SHALL remain as an alias accepting `decision`/`approved` and optional `text`. Run payloads SHALL include `awaiting_approval` as a gate object (`step`, `kind`, `prompt`, `asked_at`, `deadline_at`, `overdue`) or null, suspended runs SHALL report status `AWAITING_HUMAN`, and waiting runs SHALL show phase `approval`.

#### Scenario: Dashboard approves with feedback
- **WHEN** a client answers a suspended run with decision `approve` and text
- **THEN** the run resumes from its checkpoint with the text injected into the next coder brief, and subscribers see `approval_granted`

#### Scenario: Answering a run that is not waiting
- **WHEN** a client answers a running-but-ungated or finished run
- **THEN** the response is 409 and the run is unaffected

#### Scenario: Approving via the legacy alias
- **WHEN** a client posts `{decision: "approve"}` to `/runs/{id}/approve`
- **THEN** the run resumes exactly as with `/answer`
