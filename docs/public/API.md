# TOTAME Lead Outcome Audit API — v1

Read-only CSV audit service. The service receives an anonymised CSV, validates it, and returns an outcome summary plus one finding per event. It never connects to a CRM, mailbox, or database, never executes workflows, and never stores the uploaded file.

- Base path: `/api/v1`
- Content type: `application/json; charset=utf-8`
- Auth: none (the service holds no customer data and no secrets). CORS is a browser read permission only, never authentication or access control.
- CORS: strict allowlist, default `https://totame.com` only (see [CORS](#cors)). No wildcard, no credentials.
- Repository engine **1.3.1** keeps the default rules **1.0** and evidence schema **2.0**. A positive `grace_minutes` opts into rules **1.1** and schema **3.0**. Check the [live health response](https://api.totame.com/api/v1/health) for the deployed version. The version alone does not identify the source commit.
- Companion docs: [QUICKSTART.md](QUICKSTART.md) (curl/Python/Node + canonical hash recipe + CLI exit codes), [INTEGRATIONS.md](INTEGRATIONS.md) (MCP server, SDK surface, n8n/Make/Zapier recipes), [field_mapping.md](field_mapping.md) (CSV field mapping), [TRIAL.md](TRIAL.md) (trial checklist), [openapi.json](openapi.json) (OpenAPI 3.1.0 spec).

### Backward compatibility (`1.0.0` → `1.1.0` → `1.2.0`)

`1.1.0` added evidence fields; `1.2.0` (evidence schema `2.0`) is another **additive** change on `POST /api/v1/audits`:
- URL paths, HTTP methods, request multipart field `file`, CSV column whitelist, PII/credential screening, limits, CORS policy, error `code` values and classification rules 1–6 are unchanged.
- The original four keys of every `finding` (`event_id`, `expected_status`, `observed_status`, `finding`) and the original four `summary` counters (`received`, `missing`, `duplicates`, `notification_issues`) keep their exact values and meanings. In particular `observed_status` still normalises raw `unknown` to `missing`, so existing readers keep working.
- Additive per-finding field: `raw_observed_status` preserves the lower-cased input value (`delivered`, `missing`, `duplicate`, `unknown`); `flags` may additionally carry `duplicate_time_comparison_skipped` and `observed_status_unknown`.
- Additive `summary` counters: `missing_confirmed`, `missing_unknown`, `duplicates_resolved`, `duplicates_unresolved`, `notification_issues_primary`, `notification_issues_additional`.
- Additive top-level object `duplicate_time_checks`; `duplicate_integrity` remains the four duplicate-graph flag counters and is **not** expanded.
- `duplicate_before_original` now compares a duplicate row against its direct `duplicate_of` target **and** its resolved root when the two differ; naive/aware timestamp mixes are reported as skipped instead of silently passing.
- Verification semantics changed: `verify_result` now returns `verification_status` (`verified` | `failed` | `insufficient_evidence`), `reason`, `not_proven` and per-check `status`; `ok` is true only for `verified`. A failed check yields `failed` even without the CSV. If the other checks pass but the CSV is unavailable, the verdict is `insufficient_evidence` (`ok: false`). See [Verification, CLI and MCP](#verification-cli-and-mcp).
- Clients that strictly validate exact finding/summary key sets, assume `flags` has only four values, or treat `verify_result().ok == true` without supplying the CSV must be updated before consuming a 1.2.0 package. `verify_result` still reads legacy `1.0.x` / `1.1.0` results and replays them on request.

## GET /api/v1/health

Example for engine 1.3.0

```json
{
  "status": "ok",
  "service": "totame-api",
  "api_version": "v1",
  "version": "1.3.0",
  "time": "2026-12-30T12:00:00Z"
}
```

Always 200 when the process is running. `Cache-Control: no-store`.

## POST /api/v1/audits

Submit `multipart/form-data` with one CSV named `file` and an optional `grace_minutes` text field (default 0).

```sh
curl -sS -F "file=@sample-template.csv;type=text/csv" https://api.totame.com/api/v1/audits
```

Limits:

| Limit | Value | Response when exceeded |
|---|---|---|
| CSV size | 5 MB (5,242,880 bytes) | 413 `file_too_large` |
| Request body | 5 MB + 256 KB multipart overhead (6 MB at Nginx) | 413 `file_too_large` |
| Event rows | 10,000 (non-blank data rows; parsing stops at the 10,001st) | 413 `too_many_events` |
| Physical line length | 8,192 characters | 400 `invalid_csv` |
| Audit requests per client IP | 12 per minute (sliding window) | 429 `rate_limited` + `Retry-After` |
| Concurrent audits | 4 | 503 `busy` + `Retry-After: 2` |
| Concurrent uploads (request-body reads) | 8 | 503 `busy` + `Retry-After: 2` |
| Reading one request body | 20 seconds **total** (overall deadline, not per socket read); idle/slow headers are also closed after 20 seconds | 408 `request_timeout` (headers: connection closed) |

### CSV format

UTF-8 text (a leading BOM is allowed), comma-separated, first row is the header. Header names are trimmed, lower-cased and must be unique.

| Column | Required | Allowed values |
|---|---|---|
| `event_id` | yes | 1–128 chars of letters, digits, `_ . : + -`; unique within the file; not `none`/`null`/`nan`/`undefined` |
| `expected_status` | yes | `delivered`, `not_expected` |
| `observed_status` | yes | `delivered`, `missing`, `duplicate`, `unknown` |
| `duplicate_of` | no | another `event_id` (same character rules, not itself); empty when not a duplicate |
| `notification_status` | no | blank / `not_applicable` / `na` / `n/a` / `none` → no issue; `confirmed` / `sent` / `delivered` / `ok` / `success` → ok; `failed` / `error` → failed; `unknown` / `pending` / `unconfirmed` / `not_confirmed` / `not sure` → unconfirmed |
| `event_time` | no | ISO-8601 date or timestamp, e.g. `2026-12-27` or `2026-12-27T10:00:00Z` |

**No other columns are accepted.** A file containing any other header (for example `name`, `email`, `phone`, `message`, `token`) is rejected with 400 `unexpected_columns`, and the rejected column names are not echoed back.

### Retry window

Choose `grace_minutes` to cover the longest expected delivery retry. Send it once as a **multipart text field** with 1–10 decimal digits (integer 0–2147483647). Keep the original submission timestamp in the optional CSV column `event_time`. A blank or malformed minutes field returns `400 invalid_value`. Repeated fields and file-valued minutes return `400 unexpected_field`. Omit the field when calling older servers.

```sh
curl -sS -F "file=@leads.csv;type=text/csv" -F "grace_minutes=30" https://api.totame.com/api/v1/audits
```

- **Omitted or zero** keeps the six original rules, ten counters, and the original hash recipe. There is no `retry_window` or `summary.pending`. The version bump itself changes the result hash.
- **Positive** adds `retry_window` (for example `{"grace_minutes":30,"as_of":"2027-01-01T12:00:00Z"}`) and `summary.pending`, including when the count is zero. The engine reads the UTC clock once per audit. HTTP callers cannot override that instant.
- For a non-duplicate expected delivery with raw observation `missing` or `unknown`, use `pending` (rule ID 7) when **0 ≤ as_of − event_time < grace_minutes** in minutes. At noon with 30 minutes of grace, 11:31 UTC is pending and 11:30 UTC is missing. Both observations retain their normalised and raw status. Route alerts by `finding` or the summary, never by `observed_status` alone.
- Use `Z` or a numeric UTC offset. Absent columns, blanks, dates without a time, timestamps without a zone, future times and elapsed windows leave the original classification intact. Invalid dates and malformed timestamps still reject the file with `400 invalid_value` after safety screening. Notification issues remain independent.
- Each call audits one snapshot. For hourly checks, re-export overlapping data (for example, the last 48 hours), long enough to cover retries, the next run and late backfills. Refresh observations, keep one row per stable `event_id` within each file and suppress repeat alerts for the same unresolved gap in the calling workflow. A new audit can move a pending delivery to received or missing. Replaying the original report preserves its original decision.

### Personal data and credential screening

Before auditing, every cell is screened. Values that look like an e-mail address (any `@`), a phone number (international, US, Chinese mobile, or 11+ digits), a credential keyword (`password`, `secret`, `api_key`, `token`, `bearer`, known key prefixes such as `sk-`, `ghp_`, `AKIA`, JWT), or a 32+ character random token are rejected with 400 `personal_data_detected` or `credential_detected`. The error names only the column, never the value. UUIDs are allowed as `event_id`. Use random IDs such as `evt_001`.

### Classification rules

Each event gets exactly one `finding`, using the first matching rule:

1. `duplicate` — `duplicate_of` is not empty, or `observed_status` is `duplicate`.
2. For `expected_status=delivered` with `observed_status` equal to `missing` or `unknown`, assign `pending` (ID 7) [inside the retry window](#retry-window) and `missing` (ID 2) otherwise. `observed_status` is still normalised to `missing` for compatibility, but raw `unknown` is preserved in `raw_observed_status: "unknown"` and flagged `observed_status_unknown`; it means delivery was not confirmed in the supplied data, **not** that delivery is proven to have failed. Use `summary.missing_confirmed` for explicit missing observations outside grace and `summary.missing_unknown` for observations that need investigation.
3. `notification_failed` — the event was received (`delivered` expected and observed, or `not_expected` but observed as `delivered`) and `notification_status` is failed/error.
4. `notification_unconfirmed` — same as (3) but the notification status is unknown/pending/unconfirmed. Never reported as a failure.
5. `received` — delivery was observed and there is no notification issue.
6. `none` — `expected_status=not_expected` and nothing was observed (or observed as something other than delivered).

Notes:

- `not_expected` with `observed_status=delivered` counts as `received` (the unexpected delivery is shown in the findings).
- Notification issues on `pending`, `missing` or `duplicate` rows retain the delivery finding. They are still counted in `summary.notification_issues` and broken out as `notification_issues_additional`.
- Findings describe the supplied fields only. They never claim a root cause, and they are not an independent authentication of the source system. A single-CSV audit does not prove that the export is complete or that the source system reported the truth.

### Summary consistency and counter relationships

For every successful response, with `findings` as the detail:

| Summary field | Equals / relationship |
|---|---|
| `summary.received` | number of findings with `finding` in {`received`, `notification_failed`, `notification_unconfirmed`} |
| `summary.pending` | number of `pending` findings (schema 3.0 only, treat as zero when absent). Excluded from all missing counters |
| `summary.missing` | number of findings with `finding == "missing"`; equals `missing_confirmed + missing_unknown` |
| `summary.missing_confirmed` | `finding == "missing"` and `raw_observed_status == "missing"` (explicitly declared missing in the supplied CSV; not independent proof of a real-world omission) |
| `summary.missing_unknown` | `finding == "missing"` and `raw_observed_status == "unknown"` (needs investigation; not proven failure) |
| `summary.duplicates` | number of findings with `finding == "duplicate"`; equals `duplicates_resolved + duplicates_unresolved` |
| `summary.duplicates_resolved` | `finding == "duplicate"` with a non-null `resolved_duplicate_of` (reference resolves to a terminal root; this does not establish a legitimate business duplicate or an anomaly-free timestamp) |
| `summary.duplicates_unresolved` | `finding == "duplicate"` with `resolved_duplicate_of == null` (orphan reference, cycle member, or chain without a resolvable root; or `observed_status=duplicate` with no `duplicate_of`) |
| `summary.notification_issues` | number of findings with `notification_status` in {`failed`, `unconfirmed`} |
| `summary.notification_issues_primary` | number of findings whose primary `finding` is `notification_failed` or `notification_unconfirmed` |
| `summary.notification_issues_additional` | number of rows with `notification_status` in {`failed`, `unconfirmed`} whose primary `finding` is not a notification finding (i.e. `missing`, `pending`, `duplicate` or `none`); equals `notification_issues - notification_issues_primary` |
| `len(findings)` | number of non-blank data rows in the CSV; equals `received + missing + pending + duplicates + count(finding == "none")` |

**Which counters can be added, and which overlap:**
- `missing_confirmed + missing_unknown = missing`; `duplicates_resolved + duplicates_unresolved = duplicates`; `notification_issues_primary + notification_issues_additional = notification_issues`.
- `received + missing + pending + duplicates + count(finding == "none") = len(findings)` — each row has exactly one primary finding bucket. `finding == "none"` occurs when `expected_status=not_expected` and `observed_status` is not `delivered`; it has no summary counter of its own but is directly countable from `findings`.
- `notification_issues` (and its split) **overlaps with the primary finding counters**: a `missing`, `pending` or `duplicate` row can also carry a failed/unconfirmed notification, so `notification_issues` is an additional signal on that same row, not another row. Do not sum `missing + duplicates + notification_issues` to count unique affected rows; one row can contribute to more than one counter. `notification_issues_additional` makes those hidden secondary signals explicit without inventing a second row.
- `duplicate_integrity` counters overlap with each other and are subsets of `duplicates`: only duplicate rows with a `duplicate_of` reference can carry the four graph flags, and one duplicate row may carry several (for example `indirect_duplicate_of` plus `duplicate_before_original`). They count rows carrying each flag, not independent anomalies; do not add them to `duplicates` or treat their sum as an anomaly total. `observed_status_unknown` is independent of the graph and can also appear on `missing`, `pending` or `none` rows.
- `duplicate_time_checks` counts timestamp **comparisons**, not rows: a single duplicate row compares against its direct target and (when distinct and resolvable) its resolved root, so `executed + skipped_incomparable + not_evaluated_missing_time` is the number of attempted comparisons, and `flagged_before_original` can exceed the number of rows carrying `duplicate_before_original` (for example a 3-row chain yields 3 comparisons / 2 flagged rows).

Because rule 1 (`duplicate`) and rule 2 (`missing`) outrank rules 3–4, a row can have `finding == "missing"` while its notification also failed. Every finding exposes the normalised `notification_status` bucket (`none|ok|failed|unconfirmed`) and, since schema 2.0, `raw_observed_status`; therefore all summary counters are exactly derivable from `findings` alone. On legacy 1.1.0 responses only the four base counters exist; on 1.0.0 responses `notification_issues` can only be lower-bound checked. `verify_result` verifies each schema's exact derivation.

### Success response — 200 (engine 1.3.0, grace off, evidence schema 2.0)

Example input:
`event_id,expected_status,observed_status,duplicate_of,notification_status,event_time` with rows `ok1` (delivered, ok), `dup1` (duplicate of `ok1`, `event_time` one minute before `ok1`), and `miss1` (missing, notification `failed`).

```json
{
  "audit_id": "aud_5c94a2557658d536",
  "summary": {
    "received": 1,
    "missing": 1,
    "duplicates": 1,
    "notification_issues": 1,
    "missing_confirmed": 1,
    "missing_unknown": 0,
    "duplicates_resolved": 1,
    "duplicates_unresolved": 0,
    "notification_issues_primary": 0,
    "notification_issues_additional": 1
  },
  "findings": [
    {
      "event_id": "ok1", "expected_status": "delivered", "observed_status": "delivered",
      "finding": "received", "row_index": 1, "rule_id": 5,
      "duplicate_of": null, "resolved_duplicate_of": null,
      "notification_status": "ok", "event_time": "2026-12-27T10:00:00Z",
      "flags": [], "raw_observed_status": "delivered"
    },
    {
      "event_id": "dup1", "expected_status": "delivered", "observed_status": "duplicate",
      "finding": "duplicate", "row_index": 2, "rule_id": 1,
      "duplicate_of": "ok1", "resolved_duplicate_of": "ok1",
      "notification_status": "none", "event_time": "2026-12-27T09:59:00Z",
      "flags": ["duplicate_before_original"], "raw_observed_status": "duplicate"
    },
    {
      "event_id": "miss1", "expected_status": "delivered", "observed_status": "missing",
      "finding": "missing", "row_index": 3, "rule_id": 2,
      "duplicate_of": null, "resolved_duplicate_of": null,
      "notification_status": "failed", "event_time": "2026-12-27T10:01:00Z",
      "flags": [], "raw_observed_status": "missing"
    }
  ],
  "input_sha256": "6d577e43e7e94a698d3663dc99707cac94cd340ec79bdd3b571b27922f51e7da",
  "result_sha256": "5653f752a411b1bdf21dd50c56d3086bb63f11868cd47c0e144d6bc6ba19150e",
  "engine_version": "1.3.0",
  "rules_version": "1.0",
  "evidence_schema_version": "2.0",
  "duplicate_integrity": {
    "duplicate_cycle": 0,
    "orphan_duplicate_of": 0,
    "indirect_duplicate_of": 0,
    "duplicate_before_original": 1
  },
  "duplicate_time_checks": {
    "executed": 1,
    "flagged_before_original": 1,
    "skipped_incomparable": 0,
    "not_evaluated_missing_time": 0
  }
}
```

`audit_id` is `aud_` followed by 16 random hex characters (a correlation ID for that response only; nothing is stored under it; **excluded** from `result_sha256`). The `input_sha256`/`result_sha256` values above are the exact values for the example CSV bytes.

`finding` values and their fixed `rule_id`:
`duplicate`=1, `missing`=2, `notification_failed`=3, `notification_unconfirmed`=4, `received`=5, `none`=6, `pending`=7 (checked immediately before `missing` when enabled).

#### Per-finding fields in schemas 2.0 and 3.0

| Field | Type | Meaning |
|---|---|---|
| `event_id` | string | Input event identifier. |
| `expected_status` | `"delivered"` \| `"not_expected"` | Lower-cased input expected status. |
| `observed_status` | `"delivered"` \| `"missing"` \| `"duplicate"` | Compatibility view; raw `unknown` is normalised to `"missing"` here. |
| `raw_observed_status` | `"delivered"` \| `"missing"` \| `"duplicate"` \| `"unknown"` | Lower-cased input `observed_status` before normalisation. **Added in 1.2.0.** |
| `finding` | string | One primary classification, including `pending` only in schema 3.0. |
| `row_index` | integer (1-based) | Position among non-blank data rows in the CSV (header excluded, fully blank rows skipped). `findings[k].row_index` matches upload order. |
| `rule_id` | integer 1–7 | Stable ID for the primary finding. Evaluation order is 1, 7, 2, 3, 4, 5, 6. |
| `duplicate_of` | string or `null` | Raw `duplicate_of` reference from CSV (`null` when blank). |
| `resolved_duplicate_of` | string or `null` | Non-duplicate root `event_id` reached by following `duplicate_of` links, stopping at a row that is not duplicate-marked; `null` if no reference, broken/orphan reference, or chain ends in a cycle. |
| `notification_status` | `"none"` \| `"ok"` \| `"failed"` \| `"unconfirmed"` | Normalised notification bucket (independent of primary `finding`). |
| `event_time` | string | Trimmed input `event_time` (may be non-normalised ISO string or `""` if blank). |
| `flags` | array of strings | Zero or more flags in fixed order from the set below. Flags never change primary `finding`. |

#### `flags`, `duplicate_integrity` and `duplicate_time_checks` (schemas 2.0 and 3.0)

`flags` array order always follows: `duplicate_cycle`, `orphan_duplicate_of`, `indirect_duplicate_of`, `duplicate_before_original`, `duplicate_time_comparison_skipped`, `observed_status_unknown`.

| Flag | Condition | Counted in |
|---|---|---|
| `duplicate_cycle` | Row belongs to a directed cycle in the `duplicate_of` graph (self-loops disallowed at CSV validation; 2-cycles `a↔b`, longer cycles detected in O(N) time, iterative — no recursion). | `duplicate_integrity.duplicate_cycle` |
| `orphan_duplicate_of` | Non-empty `duplicate_of` value is not present as any row's `event_id` in this file. | `duplicate_integrity.orphan_duplicate_of` |
| `indirect_duplicate_of` | Row is **not** a cycle member and its direct `duplicate_of` target exists and is itself duplicate-marked (`d→c→a`). | `duplicate_integrity.indirect_duplicate_of` |
| `duplicate_before_original` | At least one comparable timestamp check found this row strictly earlier than the direct `duplicate_of` target or, when the chain resolves to a different root, the resolved root. Naive timestamps compare only with naive; timezone-aware compare as instants; blank timestamps are not evaluated. | `duplicate_integrity.duplicate_before_original` (row count) |
| `duplicate_time_comparison_skipped` | At least one timestamp check involving this duplicate row was skipped because the two timestamps mixed naive and timezone-aware forms. Never guessed, never treated as passed. | No `duplicate_integrity` counter; see `duplicate_time_checks.skipped_incomparable` (comparison count) |
| `observed_status_unknown` | Input `raw_observed_status` was `unknown`. Independent of primary `finding`. | No `duplicate_integrity` counter; see `summary.missing_unknown` for missing rows |

`duplicate_integrity` is **always exactly four counters** — the count of findings carrying each of the four duplicate-graph flags above. Counters overlap (one row can carry several flags) and count rows, not independent anomalies.

`duplicate_time_checks` reports time-comparison coverage at the comparison level:

| Field | Meaning |
|---|---|
| `executed` | Comparable comparisons actually performed (direct target, plus resolved root when it differs and resolves). |
| `flagged_before_original` | Executed comparisons where the duplicate row's time was strictly earlier than the comparison target. Counts comparisons; one row can contribute two. |
| `skipped_incomparable` | Comparisons skipped because one timestamp is naive and the other is timezone-aware. Never counted as executed/passed. |
| `not_evaluated_missing_time` | Comparisons not attempted because one or both timestamps were blank. |

For each duplicate row with an existing direct target, the engine compares against the direct target; for a row in an acyclic chain with a resolved root different from the direct target it performs a second comparison against that root. Orphan targets do not produce a comparison; cycle members do not resolve a root and compare only against their direct target. Graph algorithms are iterative (O(N) memory/time) and tested on 10,000-node chains and 10,000-node cycles without recursion-limit errors. Duplicate `event_id` values are still rejected as a whole file with `400 invalid_csv` (contract unchanged).

#### Deterministic hashes and replay

- `input_sha256` = lowercase hex SHA-256 of the exact uploaded file bytes.
- `result_sha256` = lowercase hex SHA-256 of the UTF-8 canonical JSON of these five keys by default: `{"engine_version", "rules_version", "input_sha256", "summary", "findings"}`, serialized with keys sorted at every level, separators `,` and `:` (no spaces), `ensure_ascii=True`.
- Schema 3.0 adds a sixth canonical key, `retry_window`, with both `grace_minutes` and `as_of`. Each new audit can have a different result hash. Use the recorded window for replay. The checksum cannot authenticate the clock or establish that the chosen retry duration was appropriate.
- Identical CSV bytes, engine and rules versions, and the same optional retry window always yield identical `result_sha256` and `input_sha256`, even though `audit_id` differs. Changing any byte of input or any character/flag/summary value in the canonical payload changes `result_sha256`. `duplicate_integrity` and `duplicate_time_checks` are deterministically derived from `findings` (and therefore covered indirectly by `result_sha256`), but are not separate canonical payload keys.
- `evidence_schema_version` is `"2.0"` for the 12-key finding / 10-key summary layout introduced with engine `1.2.0`. Engine `1.1.0` used schema `"1.0"` with 11-key findings and 4-key summaries.

Hashes are unkeyed checksums, not signatures. For the exact cross-language recipe, verification CLI, and legacy replay verification, see [QUICKSTART.md](QUICKSTART.md).

## CORS

The browser workspace at `https://totame.com` is the only cross-origin caller allowed to read responses. The allowlist is `TOTAME_API_CORS_ORIGINS` (default `https://totame.com`); entries must be exact `https://host[:port]` origins — `*`, `http://`, paths and wildcards are rejected. The Nginx vhost carries the same allowlist in its `map` blocks; keep both in sync.

- **Not access control.** CORS only tells browsers whether a page may read the response. Requests from other origins (and requests without `Origin`) are still processed normally; they simply receive no `Access-Control-Allow-*` header. There are no cookies, tokens or sessions, and `Access-Control-Allow-Credentials` is never sent.
- **Origin matching.** The `Origin` request header is compared by exact, case-normalised string equality (multiple `Origin` headers count as none). Only a match is echoed in `Access-Control-Allow-Origin`; `*` is never used.

### Actual requests (GET, POST)

For an allowlisted `Origin`, success responses **and every error response** (400, 404, 405, 408, 411, 413, 415, 429, 500, 503) carry:

| Header | Value |
|---|---|
| `Access-Control-Allow-Origin` | `https://totame.com` |
| `Access-Control-Expose-Headers` | `Retry-After, Allow` |
| `Vary` | `Origin` |

For any other `Origin` the response is unchanged except that no `Access-Control-Allow-Origin` or `Access-Control-Expose-Headers` is sent (and `Vary: Origin` is still present). Requests without `Origin` (local curl, monitoring) get no CORS headers at all.

### Preflight (OPTIONS)

A preflight is `OPTIONS` with both `Origin` and `Access-Control-Request-Method`. Plain `OPTIONS` without them is still `405 method_not_allowed` with `Allow`.

| Request | Response |
|---|---|
| Allowed origin, `OPTIONS /api/v1/audits`, requested method `POST` | `204` no body; `Access-Control-Allow-Methods: POST` |
| Allowed origin, `OPTIONS /api/v1/health`, requested method `GET` | `204` no body; `Access-Control-Allow-Methods: GET` |
| Allowed origin, any `Access-Control-Request-Headers` drawn from `Accept`, `Content-Type` | `204` with `Access-Control-Allow-Headers: Accept, Content-Type`, `Access-Control-Max-Age: 600`, `Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers` |
| Allowed origin, requested method not allowed on that path | `405 method_not_allowed` + `Allow` (no `Access-Control-Allow-Methods`) |
| Allowed origin, requested header outside `Accept`, `Content-Type` | `403 header_not_allowed` |
| Allowed origin, unknown path | `404 not_found` |
| Origin missing or not on the allowlist | `403 origin_not_allowed`, **no** `Access-Control-Allow-*` header |

A successful `204` preflight carries `Access-Control-Allow-Origin`, never `Access-Control-Allow-Credentials`, and no `Content-Length`. Preflights are not rate limited and do not consume the audit quota.

### Responses generated by Nginx

The vhost for `api.totame.com` hides the upstream CORS headers and emits them itself with the same allowlist, so errors produced by Nginx before or instead of the API stay readable by the workspace: `403` (`forbidden`, disallowed method), `404` (unknown path), `413 file_too_large` (request body over 6 MB), and `503 unavailable` (502/503/504 when the API is stopped, unreachable or times out). For an allowlisted `Origin` each of these carries `Access-Control-Allow-Origin: https://totame.com`, `Access-Control-Expose-Headers: Retry-After, Allow` and `Vary: Origin`; for any other origin no `Access-Control-Allow-*` header is present.

### Error responses

Every non-2xx response is JSON with a human-readable `message` (matching the frontend contract), plus `status` and `code`:

```json
{ "status": 400, "code": "missing_columns", "message": "Missing required columns: observed_status. Required columns are event_id, expected_status, observed_status." }
```

For a structurally valid CSV, HTTP 400 cell-validation responses also include
an ordered `issues` array and a `truncated` boolean. Existing clients can keep
reading `status`, `code`, and `message`: these retain the first error's existing
status, code, and message. No new error codes are introduced.

```json
{
  "status": 400,
  "code": "invalid_value",
  "message": "Column 'expected_status' must be 'delivered' or 'not_expected'.",
  "issues": [
    {
      "row": 2,
      "column": "expected_status",
      "code": "invalid_value",
      "message": "Column 'expected_status' must be 'delivered' or 'not_expected'."
    },
    {
      "row": 3,
      "column": "event_id",
      "code": "invalid_csv",
      "message": "A row has an empty event_id."
    }
  ],
  "truncated": false
}
```

- Each issue contains only `row`, `column`, `code`, and `message`. `row` is the
  one-based non-empty CSV record number, counting the header as record 1; the
  first event is record 2. Blank records are ignored. A quoted record can span
  physical lines, so this is not a physical line number. Successful findings'
  existing `row_index` continues to count events from 1.
- Issues follow event order, then the fixed validation order `event_id`,
  `expected_status`, `observed_status`, `duplicate_of`, `notification_status`,
  `event_time`, regardless of header order. At most one issue is emitted per
  cell, preserving the existing validation precedence within that cell.
  Missing or duplicate event IDs, invalid values, and detected personal data
  or credentials can all appear in the same response. The entire audit is
  rejected; no partial findings or evidence hashes are returned.
- `column` is always one of those six allowlisted names. Messages are fixed
  validator text: no cell values, event IDs, filenames, unsupported header
  names, or uploaded content are echoed or logged. Remove any personal data
  or credentials before retrying, even when another error appears first.
- At most **100 issues** are returned. `truncated: true` means at least one
  further issue was found and validation stopped; it is not an exact total.
  Exactly 100 issues with no further errors returns `truncated: false`.
  Correct the listed errors and retry to discover any remaining errors.
- Format, encoding, header, file-size, event-count, and request/transport errors
  still stop immediately and may contain only the original three fields.
  Clients must accept responses without `issues` or `truncated`. Existing
  file, row, line-length, request-timeout and concurrency limits still apply.
- The published HTTPS MCP wrapper preserves the HTTP error body, including
  these fields. Existing Python remote-client/CLI and repository-local MCP
  error adapters continue to expose their original single-error surface.

| HTTP | `code` | When |
|---|---|---|
| 400 | `empty_file` | zero-byte file / empty body / no content |
| 400 | `invalid_csv` | malformed quoting, binary/control characters, wrong field count (row number only), empty or duplicate header, missing/empty or duplicate `event_id` |
| 400 | `invalid_encoding` | not UTF-8 |
| 400 | `missing_columns` | required column absent (names listed) |
| 400 | `unexpected_columns` | any column outside the six allowed |
| 400 | `no_events` | header only, no event rows |
| 400 | `invalid_value` | value outside the allowed vocabulary (value is never echoed) |
| 400 | `personal_data_detected` / `credential_detected` | cell looks like an e-mail, phone, identifier, token or credential (column named only) |
| 400 | `missing_file` | no multipart field named `file` |
| 400 | `unexpected_field` | unknown or repeated parts, or a file uploaded as `grace_minutes` |
| 400 | `invalid_multipart` | multipart body or boundary missing/unreadable |
| 400 | `invalid_request` | bad or missing-chunked framing, body ended early |
| 403 | `origin_not_allowed` | CORS preflight from an origin not on the allowlist (no CORS grant) |
| 403 | `header_not_allowed` | CORS preflight asking for a request header other than `Accept` / `Content-Type` |
| 403 | `forbidden` | method rejected by Nginx `limit_except` on `/api/v1/` (for example DELETE, TRACE) |
| 405 | `method_not_allowed` | wrong method (includes `Allow` header) |
| 408 | `request_timeout` | upload did not finish within the read timeout |
| 411 | `length_required` | no `Content-Length` header |
| 413 | `file_too_large` / `too_many_events` | over 5 MB / over 10,000 rows (also returned by Nginx for bodies over 6 MB) |
| 415 | `unsupported_media_type` | not `multipart/form-data` |
| 429 | `rate_limited` | per-IP limit; includes `Retry-After` seconds |
| 503 | `busy` / `unavailable` | concurrency limit reached, or Nginx could not reach the API |
| 404 | `not_found` | unknown path |
| 500 | `internal_error` | unexpected failure (no details exposed) |

Every response (including the `204` preflight) carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; connections are closed after each response.

## Data handling and privacy

- **In memory only.** The uploaded bytes and every parsed row exist only for the duration of the request and are released when it ends. Nothing is written to disk by the API. The Nginx vhost uses `proxy_request_buffering off` so uploads are streamed and not written to a temporary file either.
- **No logging of content.** The access log line contains only `time, client, method, path, status, duration_ms, bytes_in, bytes_out`. No request body, CSV cell, file name, header value, or query string is logged. Error messages never contain cell values or file names. Internal errors log only the event name.
- **No outbound access.** The service makes no network connections; systemd restricts it to loopback.
- **No persistence or state.** No database, no cache, no cookies, no sessions. `audit_id` is random and not stored anywhere.
- **Read-only.** The service cannot modify anything in any customer system.
- **Rate limiting** is in-memory per client IP (behind Nginx the real client IP is taken from `X-Real-IP`, trusted only from loopback).

## Verification, CLI and MCP

The HTTP server remains a small read-only audit service. Verification and agent integration are provided by three stdlib-only modules shipped alongside it (never invoked implicitly by the HTTP server).

### `verify_result(result, raw_csv=None)` — three-state verdicts

Always returns a machine-readable verdict:

```json
{
  "ok": false,
  "verification_status": "insufficient_evidence",
  "reason": "input_csv_unavailable",
  "not_proven": [
    "source_authenticity", "export_completeness", "actual_crm_delivery",
    "notification_receipt", "offline_replay_equivalence"
  ],
  "checks": [
    {"name": "summary_consistency", "status": "passed", "ok": true, "...": "..."},
    {"name": "reference_integrity", "status": "passed", "ok": true},
    {"name": "result_sha256", "status": "passed", "ok": true},
    {"name": "input_sha256", "status": "not_run", "ok": false},
    {"name": "offline_replay", "status": "not_run", "ok": false}
  ]
}
```

- `verification_status`:
  - `verified` — all applicable checks passed **and** the original CSV bytes were supplied and replayed successfully on the local engine. Only this status sets `ok: true`. `reason` is `offline_replay_verified`.
  - `failed` — at least one applicable check failed. `reason` is one of `summary_consistency_mismatch`, `reference_integrity_mismatch`, `result_sha256_mismatch`, `input_sha256_mismatch`, `offline_replay_mismatch`, `csv_rejected`, or `invalid_result`.
  - `insufficient_evidence` — no check failed, but the original CSV was not supplied so replay could not run. `reason` is `input_csv_unavailable`. A matching unkeyed hash alone is **never** promoted to `verified`.
- `not_proven` always lists the limits that no single-CSV audit establishes: `source_authenticity`, `export_completeness`, `actual_crm_delivery`, `notification_receipt`; it additionally includes `offline_replay_equivalence` whenever offline replay did not pass.
- Each check keeps `name` and boolean `ok` (true only when `status == "passed"`), and adds `status`: `passed` | `failed` | `not_run`.

Checks:
- `summary_consistency` — all counters for the detected schema recomputed from `findings` (eleven exact counters on 3.0, ten on 2.0, four exact on 1.1, exact except lower-bound `notification_issues` on legacy 1.0).
- `reference_integrity` (schema 1.1/2.0/3.0) — recomputes the `duplicate_of` graph, flags, resolved roots, raw-observed normalisation, `row_index`, `rule_id`, the four `duplicate_integrity` counters and (2.0+) `duplicate_time_checks` from the findings. Schema 3.0 also checks the missing/pending boundary against `retry_window`. This catches edits to evidence fields even when someone recomputes the unkeyed `result_sha256`.
- `result_sha256` — canonical hash recomputed when present; `not_run` for hash-less legacy 1.0.
- `input_sha256` — SHA-256 of the supplied CSV bytes compared with the result; `not_run` without CSV.
- `offline_replay` — with CSV bytes, re-runs the local engine: schema 3.0 reuses the recorded window and compares the same fields as 2.0. Schema 2.0 compares summary, every field of every 12-key finding, `duplicate_integrity` and `duplicate_time_checks`; legacy 1.1 compares the 4-key summary, 11-key findings and `duplicate_integrity` (using direct-target-only legacy time comparisons); legacy 1.0 compares the 4-key summary and original 4 finding keys.
- `verifiability_material` (`not_run`) — legacy 1.0 result without CSV: only summary consistency could be checked.

### What verification does and does not prove

- **Hash consistency** (`result_sha256`): the report fields match the recorded unkeyed checksum. Anyone can recompute it after editing, so it proves consistency, not truth or origin.
- **Original-evidence replay** (`input_sha256` + `offline_replay`): the supplied CSV bytes produce these findings on this engine. This detects a report edited without changing the CSV, but it only proves equivalence between the supplied CSV and the report. If someone fabricates both a CSV and a matching report, replay still passes.
- **Business-fact authenticity** is never proven by this pipeline: TOTAME does not connect to a CRM, mailbox, or database, does not authenticate the uploader, and cannot establish export completeness, real delivery, real notification receipt, or data truth in external systems. Unkeyed checksums are not signatures, and no signing/KMS/blockchain infrastructure is added.

### CLI, evidence CSV and MCP

- `totame_api.client` — Python API (`post_audit`, `audit_local`, `build_evidence_csv`, `AuditClientError`) and CLI `python3 -m totame_api.client audit ...` / `verify ...`.
  - Use `audit --grace-minutes 30` locally or over HTTP, or pass `grace_minutes=30` to `audit_local` or `post_audit`. Pending alone does not trigger `--fail-on-exceptions`. Save the full JSON and original CSV for replay.
  - CLI exit codes: `0` success/verified; `2` usage/local error/invalid JSON; `4` CSV or HTTP 4xx rejection; `5` network/5xx; `6` verification failed; **`7`** verification `insufficient_evidence` (for example `verify` without `--csv`); `10` `audit --fail-on-exceptions` found confirmed exceptions (`missing_confirmed`, `duplicates` or `notification_issues` > 0); **`11`** `audit --fail-on-exceptions` found only unknown observations (`missing_confirmed == 0`, `duplicates == 0`, `notification_issues == 0`, `missing_unknown > 0`) that need investigation. Legacy 1.1 responses without `missing_confirmed` are treated conservatively as confirmed for exit 10.
  - Evidence CSV has 15 columns: the original 14 plus `raw_observed_status` appended last (empty string if absent). Existing column indices are unchanged.
  - Client rejects non-loopback plain `http://`, URLs with userinfo/query/fragment, and always uploads under fixed multipart filename `upload.csv`.
- Published MCP wrapper: `uvx totame-lead-outcome-audit-mcp@0.1.4` calls the public API via `totame_health`, `totame_sample_audit` and `totame_audit_csv`. See [setup and version details](INTEGRATIONS.md).
- `totame_api.mcp_server` — separate repository MCP stdio server (`python3 -m totame_api.mcp_server [--offline-only]`) exposing `audit_csv_local`, `audit_csv_remote`, `verify_audit_result`. `verify_audit_result` returns the same verdict object as `verify_result`; without `csv_text` an otherwise consistent report returns `verification_status: "insufficient_evidence"`, `ok: false`, never `verified`. Local tools work offline; remote tools inherit the server version they contact.

See [QUICKSTART.md](QUICKSTART.md) and [INTEGRATIONS.md](INTEGRATIONS.md) for runnable examples.
