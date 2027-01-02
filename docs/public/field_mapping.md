# TOTAME field mapping (raw source → 6-column anonymised CSV)

This mapping is the contract used by `reference_workflow.py`, the synthetic kit and the platform reference configs. The machine-readable copy is `field_mapping.json`.

## 1. Raw synthetic source shape

`backend/integrations/synthetic/raw-events.json` represents a typical CRM/form export record. It intentionally contains fields that must **never** be uploaded:

| Raw field | Meaning | Upload? |
|---|---|---|
| `record_id` | Internal CRM/form record identifier (pseudonymised before upload) | Only via HMAC pseudonym → `event_id` / `duplicate_of` |
| `form_expected` | Whether delivery was expected | → `expected_status` |
| `crm_observed` | Destination observation | → `observed_status` |
| `duplicate_of_record` | Raw reference to another record (if duplicate) | → pseudonymised `duplicate_of` |
| `notify_result` | Raw notification outcome | → canonical `notification_status` |
| `occurred_at` | Event timestamp | → `event_time` |
| `contact_email`, `full_name`, `notes` | **Must be dropped** | **Never uploaded** |

Any column not in the six-column allowlist is rejected by the API (`400 unexpected_columns`). Any e-mail/phone/credential-like value in an allowed column is rejected (`400 personal_data_detected` / `credential_detected`). Dropping fields is therefore a hard requirement, not a formatting preference.

## 2. Column mapping

| Target column | Source | Transform / allowed values |
|---|---|---|
| `event_id` (required) | `record_id` | HMAC-SHA256(local_salt, record_id), lowercase hex, first 12 chars, prefix `evt_`. 1–128 chars `[A-Za-z0-9_.:+-]`, unique, never `none/null/nan/undefined`. Keep the salt on your side. |
| `expected_status` (required) | `form_expected` | lowercase/trim → `delivered` or `not_expected` |
| `observed_status` (required) | `crm_observed` | lowercase/trim → `delivered`, `missing`, `duplicate` or `unknown`. Engine 1.2.0 preserves `unknown` in `raw_observed_status`, flags `observed_status_unknown` and normalises `observed_status` to `missing`. Only rows with primary finding `missing` count toward `summary.missing_unknown`. An unknown observation can also have primary finding `duplicate` or `none`. |
| `duplicate_of` (optional) | `duplicate_of_record` | empty, or pseudonymised reference using the same HMAC/prefix/12-char rule. Must not equal own `event_id`; unresolved references are allowed and flagged `orphan_duplicate_of` |
| `notification_status` (optional) | `notify_result` | canonical token via table below; blank allowed |
| `event_time` (optional) | `occurred_at` | ISO-8601 date or timestamp, max 40 chars, e.g. `2026-12-28T09:00:00Z`. For a retry window, use the original submission time with Z or an explicit offset. |

### Notification token mapping

| Raw token(s) | Sent token | Meaning |
|---|---|---|
| `confirmed`, `sent`, `delivered`, `ok`, `success` | `confirmed` | notification ok |
| `failed`, `error` | `failed` | notification failed |
| `unknown`, `pending`, `unconfirmed`, `not_confirmed`, `not sure` | `unconfirmed` | notification unconfirmed (never labelled failed) |
| blank, `not_applicable`, `na`, `n/a`, `none` | *(empty)* | no notification applicable |

## 3. Workflow branching (aggregate counts only)

- With positive `grace_minutes` on 1.3.0, recheck `pending` deliveries on the next overlapping export. Route independent notification issues normally.
- On engine 1.2.0+, branch on the split counters:
  - **Confirmed exception** (CLI/`reference_workflow.py` `--fail-on-exceptions` exit `10`): `summary.missing_confirmed > 0` or `summary.duplicates > 0` or `summary.notification_issues > 0`.
  - **Investigate only** (exit `11`): no confirmed exception, but `summary.missing_unknown > 0` (raw `unknown` observations, not proven failures).
  - `summary.missing = missing_confirmed + missing_unknown`; `summary.notification_issues = notification_issues_primary + notification_issues_additional`; `summary.duplicates = duplicates_resolved + duplicates_unresolved`.
  - `notification_issues` overlaps with primary finding buckets: a `missing` or `duplicate` row can also have a failed/unconfirmed notification. Do not sum `missing + duplicates + notification_issues` as a unique-row anomaly total; `notification_issues_additional` exposes those hidden secondary signals separately. `duplicate_integrity` flags overlap with each other on duplicate rows and are not additive anomaly counts.
- Legacy 1.1.0 responses lack the split counters; treat their combined `missing` as confirmed (exit `10`) to stay conservative.
- Alert fields allowed: `audit_id`, `summary`, `input_sha256`, `result_sha256`, `engine_version`, `duplicate_integrity`, `duplicate_time_checks`.
- Never send raw CSV, event IDs from customer data, contact details or credentials to Slack/e-mail/tickets.
- Keep the original anonymised CSV on your side if you later need a `verified` verdict: `verify` with `--csv` performs input-hash checking and offline replay; without it an otherwise consistent report yields `insufficient_evidence` (`ok: false`, CLI exit `7`).

## 4. Field-level privacy checklist

- [ ] Drop all source fields except the six mapped columns (never "rename" e-mail/name/phone/notes columns).
- [ ] Pseudonymise IDs with a local secret salt; do not upload the salt.
- [ ] Never put free text, URLs, message bodies, tokens or credentials in any cell.
- [ ] Use random IDs like `evt_001` or HMAC hex; UUIDs are allowed; 32+ char random tokens are rejected.
- [ ] Verify before upload with local validation (`reference_workflow.py` / CLI `--local`) and keep the original CSV bytes on your side for later replay verification.
