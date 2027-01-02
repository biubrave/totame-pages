# Quickstart — TOTAME Lead Outcome Audit (v1.3.1)

> Repository engine **1.3.1** keeps the default rules **1.0** and evidence schema **2.0**. A positive `grace_minutes` opts into rules **1.1** and schema **3.0**. Check the [live health response](https://api.totame.com/api/v1/health) for the deployed version. By default expect 12 fields per finding, ten summary counters and `duplicate_time_checks`. The client can also replay legacy 1.0, 1.1 and 1.2 results with the original CSV. See [MCP setup](INTEGRATIONS.md) for the published stdio package.

Section 3 retains a versioned engine 1.3.0 response as a compatibility example, including its original hashes. Its `engine_version` describes that example; use the live health response for the currently deployed version.

The official [PyPI MCP package](https://pypi.org/project/totame-lead-outcome-audit-mcp/) and [public MCP source](https://github.com/biubrave/totame-mcp) provide the HTTPS wrapper. See [MCP setup](INTEGRATIONS.md) for installation. The separate engine CLI and offline verification examples below require an existing copy of the engine source; that engine is not included in the public MCP repository or PyPI wrapper.

Requirements for the engine examples: **Python 3.11+** (standard library only). `curl` and Node.js 18+ examples below use no extra packages either.

## 1. Offline run for existing engine-source users (zero network)

This section requires a previously obtained copy of the engine source. For a public starter without that source, use the HTTPS example in section 2 or the [browser workspace](../../app/). From the engine checkout's `backend/` directory:

```sh
python3 -m totame_api.client audit ../app/sample-template.csv \
  --local --output-json /tmp/totame-result.json --export-csv /tmp/totame-evidence.csv &&
python3 -m totame_api.client verify /tmp/totame-result.json --csv ../app/sample-template.csv
```

`verify` returns `verification_status` (`verified` | `failed` | `insufficient_evidence`), `reason`, `not_proven` and per-check `status` (`passed` | `failed` | `not_run`). It prints `"ok": true` and exits `0` **only** for `verified`, which requires `--csv`. A failed check takes precedence (exit `6`). Without the original CSV an otherwise consistent report yields `insufficient_evidence`, `ok: false`, exit `7`, even when the unkeyed hashes are internally consistent.

- `summary_consistency` — all summary counters recomputed from `findings` (eleven on schema 3.0, ten on 2.0, four exact on 1.1, lower-bound `notification_issues` on legacy 1.0);
- `reference_integrity` — (schema 1.1/2.0/3.0) the `duplicate_of` graph, `flags`, `resolved_duplicate_of`, `row_index`, `rule_id`, `raw_observed_status` normalisation, `duplicate_integrity` and (2.0+) `duplicate_time_checks` are recomputed from the findings themselves and must match exactly. Editing a flag/root/counter and recomputing `result_sha256` therefore still fails verification;
- `result_sha256` — canonical JSON hash recomputed over `summary` + `findings` + `input_sha256` + versions and, for schema 3.0, `retry_window` (when present; `not_run` on legacy 1.0);
- `input_sha256` — SHA-256 of the `--csv` bytes equals `input_sha256` (`not_run` without `--csv`);
- `offline_replay` — running the local engine on `--csv` reproduces `summary`, every finding field in order and the derived counters: all 12 fields on schemas 2.0 and 3.0 using the saved retry window when present, 11 fields on legacy 1.1 (direct-target-only time comparison), the 4 original keys on legacy 1.0 (`not_run` without `--csv`).

A failed check yields `verification_status: "failed"`, exit `6`, with a concrete `reason` such as `result_sha256_mismatch`, `reference_integrity_mismatch`, `offline_replay_mismatch` or `csv_rejected`. A malformed result yields `invalid_result`. `not_proven` always includes `source_authenticity`, `export_completeness`, `actual_crm_delivery` and `notification_receipt`, plus `offline_replay_equivalence` when replay did not pass.

**What verification does and does not prove.** `result_sha256` proves internal hash consistency only; anyone can recompute an unkeyed checksum after editing a report. `input_sha256` + `offline_replay` prove that the supplied CSV bytes produce these findings on this engine. They are **not** digital signatures and do not prove who produced a result, that a matching CSV and report were not both fabricated, that the export is complete, or that the declared `expected_status`, `observed_status`, `duplicate_of` or `notification_status` values are true in the customer's source systems. TOTAME is a read-only single-CSV audit, not independent external-system forensics or continuous monitoring.

## 2. Call the HTTPS API with curl

This example works from any directory and needs only `curl`. It downloads a public synthetic CSV; substitute an approved anonymised CSV for your own audit.

```sh
curl -fsS https://totame.com/app/sample-template.csv -o /tmp/totame-sample.csv &&
curl -fsS https://api.totame.com/api/v1/health && \
curl -fsS -X POST https://api.totame.com/api/v1/audits \
  -F "file=@/tmp/totame-sample.csv;type=text/csv" > /tmp/live-result.json
```

Users with the separate engine source can then run `python3 -m totame_api.client verify /tmp/live-result.json --csv /tmp/totame-sample.csv` from `backend/` for offline replay. Receiving JSON from the API alone does not verify the report.

### Optional retry window

For engine 1.3+ add `-F grace_minutes=30` to the curl request or `--grace-minutes 30` to the CLI audit command. Use the original submission `event_time` with `Z` or a numeric offset. A would-be missing delivery less than 30 minutes old becomes `pending` until the next fresh snapshot. The missing counters exclude it. A pending delivery by itself exits 0 with `--fail-on-exceptions`. See [time boundaries, overlapping exports and backfills](API.md#retry-window).

## 3. Real request / response examples

### 3.1 Sample input CSV

Save as `/tmp/leads.csv` (UTF-8, no PII — only random event IDs):

```csv
event_id,expected_status,observed_status,duplicate_of,notification_status,event_time
ok1,delivered,delivered,,ok,2026-12-27T10:00:00Z
miss1,delivered,missing,,failed,2026-12-27T10:01:00Z
dup1,delivered,duplicate,ok1,,2026-12-27T09:59:00Z
nf1,delivered,delivered,,unconfirmed,2026-12-27T10:08:00Z
```

### 3.2 Engine 1.3.0 default response (4 findings shown in full shape)

`POST /api/v1/audits` returns `200 OK`, `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`:

```json
{
  "audit_id": "aud_0123456789abcdef",
  "summary": {
    "received": 2, "missing": 1, "duplicates": 1, "notification_issues": 2,
    "missing_confirmed": 1, "missing_unknown": 0,
    "duplicates_resolved": 1, "duplicates_unresolved": 0,
    "notification_issues_primary": 1, "notification_issues_additional": 1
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
      "event_id": "miss1", "expected_status": "delivered", "observed_status": "missing",
      "finding": "missing", "row_index": 2, "rule_id": 2,
      "duplicate_of": null, "resolved_duplicate_of": null,
      "notification_status": "failed", "event_time": "2026-12-27T10:01:00Z",
      "flags": [], "raw_observed_status": "missing"
    },
    {
      "event_id": "dup1", "expected_status": "delivered", "observed_status": "duplicate",
      "finding": "duplicate", "row_index": 3, "rule_id": 1,
      "duplicate_of": "ok1", "resolved_duplicate_of": "ok1",
      "notification_status": "none", "event_time": "2026-12-27T09:59:00Z",
      "flags": ["duplicate_before_original"], "raw_observed_status": "duplicate"
    },
    {
      "event_id": "nf1", "expected_status": "delivered", "observed_status": "delivered",
      "finding": "notification_unconfirmed", "row_index": 4, "rule_id": 4,
      "duplicate_of": null, "resolved_duplicate_of": null,
      "notification_status": "unconfirmed", "event_time": "2026-12-27T10:08:00Z",
      "flags": [], "raw_observed_status": "delivered"
    }
  ],
  "input_sha256": "4973d1657c569647a2ea56d986040befc6749debb4347a21c828b4e0f1137ec1",
  "result_sha256": "e847d9bf74959e538a6c0a18532abd7534da2a3568ad38092c53f5a35785a406",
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

Notice in this example: `miss1` is `missing` in `finding` **and** its notification failed (`notification_status: "failed"`). That is why `summary.notification_issues` (2) is larger than the primary notification findings (1): `notification_issues_primary=1`, `notification_issues_additional=1`. One row is not silently dropped; secondary signals are separated so consumers can avoid double-counting rows. Legacy 1.1.0 responses omit the six split counters, `raw_observed_status` and `duplicate_time_checks`; the client and verifier still handle them.

### 3.3 Python client (in-process or remote)

```python
import sys
sys.path.insert(0, "backend")  # or set PYTHONPATH=backend

from totame_api.client import post_audit, audit_local
from totame_api.evidence import verify_result

raw = open("/tmp/leads.csv", "rb").read()

# Option A: offline engine, zero network
local_res = audit_local(raw)

# Option B: remote HTTPS API (rejects plain http:// on non-loopback hosts)
remote_res = post_audit(
    raw,
    base_url="https://api.totame.com",
    timeout=30,
    retries=2,  # retries 429 / 5xx, honoring Retry-After header (seconds or HTTP-date)
)

verdict = verify_result(remote_res, raw_csv=raw)
assert verdict["verification_status"] == "verified", verdict
# Without raw_csv, verify_result(remote_res) returns ok=False,
# verification_status="insufficient_evidence" and reason="input_csv_unavailable".
# CLI --fail-on-exceptions exits 10 on confirmed exceptions and 11 on unknown-only.
```

## 4. Node.js (18+) fetch + independent hash check

Works with Node's built-in `fetch`, `FormData`, `Blob`, `crypto` — no npm dependencies. This example checks hashes only, not offline replay. The runnable `backend/examples/quickstart.mjs` returns exit `7` with `verification_status: "insufficient_evidence"` / `reason: "offline_replay_not_run"` when its hash checks pass or cannot run; a mismatch returns `failed` / exit `6`. It never returns a `verified` verdict. Use the Python verifier with the original CSV for full replay.

```js
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const raw = readFileSync('/tmp/leads.csv');
const form = new FormData();
form.append('file', new Blob([raw], { type: 'text/csv' }), 'upload.csv');

const resp = await fetch('https://api.totame.com/api/v1/audits', { method: 'POST', body: form });
const result = await resp.json();
if (!resp.ok) {
  // result = { status, code, message } ; resp.headers.get('retry-after') on 429/503
  throw new Error(`${resp.status} ${result.code}: ${result.message}`);
}

// Canonical JSON: recursively sort object keys, no whitespace.
// Safe here because every string in the canonical payload is ASCII by contract.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  }
  return v;
}
const sha256 = s => createHash('sha256').update(s).digest('hex');

const inputOk = result.input_sha256 == null ? null : result.input_sha256 === sha256(raw);
let resultHashOk = null;
if (result.result_sha256 != null) {
  const payload = {
    engine_version: result.engine_version,
    rules_version: result.rules_version,
    input_sha256: result.input_sha256,
    summary: result.summary,
    findings: result.findings, // must be the UNMODIFIED findings array
  };
  if (result.evidence_schema_version === '3.0') payload.retry_window = result.retry_window;
  resultHashOk = result.result_sha256 === sha256(JSON.stringify(sortKeys(payload)));
}
const failedHash = inputOk === false ? 'input_sha256' : resultHashOk === false ? 'result_sha256' : null;
console.log({
  status: resp.status, summary: result.summary, inputOk, resultHashOk,
  verification_status: failedHash ? 'failed' : 'insufficient_evidence',
  reason: failedHash ? `${failedHash}_mismatch` : 'offline_replay_not_run',
});
// Legacy 1.0.x responses have neither hash: null means not_run, never passed.
// Even matching hashes are insufficient: this JavaScript example does not run the engine.
// Full replay: python3 -m totame_api.client verify RESULT.json --csv ORIGINAL.csv
process.exit(failedHash ? 6 : 7);
```

## 5. Canonical hash specification (`result_sha256`)

1. Start with `engine_version`, `rules_version`, `input_sha256`, `summary` and `findings`. For schema 3.0 only, include a sixth key, `retry_window`, exactly as returned. This binds the minutes and UTC instant to the result.
   - Never include `audit_id` (random per-request correlation ID), `evidence_schema_version`, `duplicate_integrity` or `duplicate_time_checks` at the top level. `duplicate_integrity` and `duplicate_time_checks` are derived from `findings`, so tampering with flags/roots/times also changes `result_sha256` and fails verification.
2. Serialize as JSON:
   - keys sorted lexicographically (`sort_keys=True`) at **every** nesting level (root, `summary`, each finding object);
   - separators `,` and `:` with **no spaces** (`separators=(",", ":")`);
   - `ensure_ascii=True` in Python (all values are ASCII by construction, so output is pure ASCII and identical to key-sorted `JSON.stringify` in JavaScript);
   - encode as UTF-8.
3. `result_sha256 = sha256_hex(canonical_bytes)` (lowercase hex).

`input_sha256 = sha256_hex(exact_uploaded_csv_bytes)` — computed **before** CSV parsing, so line endings (`\n` vs `\r\n`), BOM, and column ordering all matter. Uploading a byte-different re-save produces a different `input_sha256` even if findings are identical.

## 6. Flags, counters and time checks (additive evidence, do not change `finding`)

Flags are ordered deterministically as below; a row can carry 0 or more flags:

| Flag | Exact meaning |
|---|---|
| `duplicate_cycle` | Row's `duplicate_of` chain enters a cycle and this row is **in** the cycle (`a→b→a`). Rows outside the cycle pointing into it are *not* cycle members (`resolved_duplicate_of` is `null`). |
| `orphan_duplicate_of` | `duplicate_of` is non-empty and that `event_id` does not exist in this file. |
| `indirect_duplicate_of` | Row is not a cycle member, its `duplicate_of` target exists and is itself a duplicate-marked row (e.g. `d→c→a` where `c` is a duplicate of `a`). |
| `duplicate_before_original` | At least one comparable check found this row's `event_time` strictly earlier than its direct `duplicate_of` target, or earlier than its resolved root when the chain resolves to a root different from the direct target. Timezone-aware timestamps compare as instants; naive timestamps compare only with naive; naive/aware mixes are skipped, never guessed; blank times are not evaluated. |
| `duplicate_time_comparison_skipped` | At least one comparison for this duplicate row was skipped because one timestamp was naive and the other timezone-aware. Skipped is not passed. |
| `observed_status_unknown` | Raw input `observed_status` was `unknown`; `observed_status` remains `missing` for compatibility and `raw_observed_status` is `"unknown"`. |

`resolved_duplicate_of`: follows non-cyclic `duplicate_of` links (cycle members stop with `null`); if the terminal target is not itself duplicate-marked, returns that `event_id`; if the chain ends in a cycle or orphan reference, returns `null`.

`duplicate_integrity` counts rows carrying each of the first four graph flags and never includes the last two flags; only duplicate rows with a `duplicate_of` reference can carry those four flags. `duplicate_time_checks` counts comparisons: `executed`, `flagged_before_original`, `skipped_incomparable`, `not_evaluated_missing_time`. One duplicate row can yield two comparisons (direct target and distinct resolved root), so comparison counts can exceed row counts. `summary` split counters are additive within each pair (`missing_confirmed + missing_unknown = missing`, `duplicates_resolved + duplicates_unresolved = duplicates`, `notification_issues_primary + notification_issues_additional = notification_issues`); `received + missing + pending + duplicates + count(finding == "none") = len(findings)` (pending is zero when absent. `none` occurs for `not_expected` + non-delivered observations); `notification_issues` overlaps with primary findings; `duplicate_integrity` flags overlap with each other on the same duplicate rows. See `docs/API.md` for the full counter-overlap table.

## 7. CLI reference

```sh
python3 -m totame_api.client audit FILE.csv [options]
python3 -m totame_api.client verify RESULT.json [--csv ORIGINAL.csv] [--compact]
# RESULT.json may be '-' to read result JSON from stdin
```

| Option (`audit`) | Effect |
|---|---|
| `--local` | Use bundled offline engine (no network call). |
| `--grace-minutes N` | Optional delivery retry window, default 0. Applies to local and remote audits. |
| `--url URL` | API base URL (default `https://api.totame.com`; plain `http://` allowed **only** for loopback `127.0.0.1` / `localhost` / `::1`). |
| `--timeout SEC` | HTTP timeout 1–120s (default 30). |
| `--retries N` | Retries on 429/5xx (0–5, default 0). Honors `Retry-After` up to 120 seconds per retry; longer delays return the original error without retrying early. |
| `--output-json OUT.json` | Write full JSON result to disk. |
| `--export-csv OUT.csv` | Write 15-column evidence CSV with UTF-8 BOM (`audit_id`, `input_sha256`, `result_sha256` first, then row detail and `raw_observed_status` last). Formula-injection prefixes (`=`, `+`, `-`, `@`) are escaped with leading `'` on exported cells. |
| `--summary-only` | Print JSON without `findings` list (still includes `summary` and hashes). |
| `--compact` | Single-line JSON output. |
| `--fail-on-exceptions` | Exit `10` on confirmed exceptions (`missing_confirmed`, `duplicates`, or `notification_issues` > 0); exit `11` when only unknown observations (`missing_unknown > 0`, no confirmed exceptions) need investigation. Legacy 1.1 responses without `missing_confirmed` are conservatively treated as confirmed. |

Multipart requests from the client always use a fixed filename `upload.csv` (your local filename is never sent to the server). Non-loopback `http://` URLs and URLs with embedded userinfo/query/fragment are rejected before any socket opens.

### CLI exit codes

| Exit | Meaning |
|---|---|
| `0` | Success (`verify`: `verification_status == "verified"` with original CSV replay passed). |
| `2` | Usage / local file read/write error / insecure or invalid `--url` / invalid JSON input to `verify`. |
| `4` | CSV or HTTP 4xx rejection (`invalid_csv`, `personal_data_detected`, `rate_limited` after retries, …). Error message never echoes cell values. |
| `5` | Network error, timeout, or HTTP 5xx. |
| `6` | `verify` failed (`verification_status: "failed"`: hash/summary/reference/replay mismatch, CSV rejected, or invalid result). |
| `7` | `verify` could not complete because the original CSV was not supplied (`verification_status: "insufficient_evidence"`); never treated as a pass. |
| `10` | `audit --fail-on-exceptions` found confirmed exceptions (`missing_confirmed`/`duplicates`/`notification_issues` > 0). |
| `11` | `audit --fail-on-exceptions` found only unknown observations needing investigation (`missing_unknown > 0`, no confirmed exceptions). |

## 8. Error handling matrix

Always check HTTP status, then `body.code` (not message text):

| HTTP | `code` | Retry automatically? | Recommended action |
|---|---|---|---|
| 400 | `missing_columns`, `unexpected_columns`, `invalid_csv`, `invalid_value`, `no_events`, `empty_file`, `invalid_encoding` | No | Fix CSV header/values against the 6-column whitelist. Re-map PII columns to random `event_id` on **your** side before uploading. |
| 400 | `personal_data_detected`, `credential_detected` | No | Do **not** retry the same bytes. Strip the offending column/value; server names the column only, never the value. |
| 400 | `missing_file`, `unexpected_field`, `invalid_multipart`, `invalid_request` | Only if client code is fixed | Multipart must contain exactly one part named `file`. |
| 405 / 403 / 404 / 411 / 415 / 408 | `method_not_allowed`, `forbidden`, `not_found`, `length_required`, `unsupported_media_type`, `request_timeout` | Only `request_timeout` (408) once with backoff | Check URL `/api/v1/audits`, `Content-Length` (avoid chunked-only uploads to Nginx), multipart `Content-Type`. |
| 413 | `file_too_large`, `too_many_events` | No | Split file into ≤10,000-row / ≤5 MB chunks **locally** before uploading. |
| 429 | `rate_limited` | Yes — honor `Retry-After` | Max 12 POST/min per source IP; batch or back off. |
| 503 | `busy` (or `unavailable` from Nginx) | Yes — honor `Retry-After` (usually 2s) | Max 4 concurrent audits; queue locally and serialize bursts. |
| 500 | `internal_error` | Once with backoff | Report time + `X-Request` context if needed (never paste raw CSV with PII into a public issue). |

## 9. OpenAPI and machine-readable contract

`backend/docs/openapi.json` is an OpenAPI 3.1.0 specification covering `GET /api/v1/health` and `POST /api/v1/audits` (plus OPTIONS preflight), schemas for `AuditResult`, `Finding`, `Summary`, `DuplicateIntegrity`, `DuplicateTimeChecks`, and examples for every documented error `code`. Tests assert its schema property sets, full flag vocabulary and error enum match the actual engine output keys and error codes.
