# Integrations — CLI, MCP, Workflow Tools & Agent Automation (v1.3.1)

For host-specific setup, start with the [Agent quickstart](AGENT-QUICKSTART.md):
Codex, VS Code, Claude/Cursor, local plugins and the remote-MCP boundary.

All integration paths preserve TOTAME's core security boundary: **TOTAME never holds your CRM credentials, mailbox tokens, or database passwords**. You map and pseudonymise events into 6 non-PII columns on your side, send only those columns (or run the engine 100% offline), and verify the deterministic evidence output independently.

> Repository engine **1.3.1** keeps the default rules **1.0** and evidence schema **2.0**. A positive `grace_minutes` opts into rules **1.1** and schema **3.0**. Check the [live health response](https://api.totame.com/api/v1/health) for the deployed version. See the [field mapping](field_mapping.md), [public API examples](QUICKSTART.md#2-call-the-https-api-with-curl) and [synthetic trial scenarios](TRIAL.md#try-a-specific-scenario).

> **Requirements:** Python 3.11+ for the repository CLI, SDK and offline MCP module (`python3 --version` must print 3.11 or newer; use `python3.11` if your default `python3` is older). Node.js 18+ for the Node example. No third-party packages are needed. Runnable starters live in `backend/examples/`.

---

## 1. Model Context Protocol (MCP)

### Published stdio package · online audits

PyPI [totame-lead-outcome-audit-mcp](https://pypi.org/project/totame-lead-outcome-audit-mcp/0.1.6/) 0.1.6 is listed in the Official MCP Registry as [com.totame/lead-outcome-audit](https://registry.modelcontextprotocol.io/v0.1/servers/com.totame%2Flead-outcome-audit/versions/0.1.6). The [public MCP repository](https://github.com/biubrave/totame-mcp) contains the HTTPS wrapper and source installation instructions. It does not contain the separate offline engine. Install uv and ensure the client can find `uvx` on PATH. Add this config to a client that supports `mcpServers`, then restart it. If the section already exists, merge the server entry.

```json
{
  "mcpServers": {
    "totame-lead-outcome-audit": {
      "command": "uvx",
      "args": ["totame-lead-outcome-audit-mcp@0.1.6"]
    }
  }
}
```

The handshake reports the installed package version. The older 0.1.2 distributions report `0.1.1`.

The client launches `uvx totame-lead-outcome-audit-mcp@0.1.6` locally. It negotiates the implemented legacy stdio protocols `2024-11-05`, `2025-03-26`, `2025-06-18` and `2025-11-25`, and sends audit inputs to `https://api.totame.com`. It does not implement newer per-request discovery. Remove personal data and secrets before submitting anything.

| Tool | Arguments | Expected result |
|---|---|---|
| `totame_health` | `{}` | `status: ok`, deployed API version |
| `totame_sample_audit` | `{}` | Two synthetic rows, one received and one missing with an unconfirmed notification |
| `totame_audit_csv` | `{"csv_text":"event_id,expected_status,observed_status\ndemo-1,delivered,missing\n"}` | One confirmed missing row in the supplied data |

Version 0.1.6 retains offline startup diagnostics (`uvx totame-lead-outcome-audit-mcp@0.1.6 --self-check`) and macOS/Linux/Windows client examples in the [public MCP README](https://github.com/biubrave/totame-mcp). The self-check makes no API calls; normal audits use public HTTPS. Version 0.1.6 sets `isError: true` on HTTP audit errors and returns the API error body in `content[0].text`. Require `summary` and `findings` before consuming an audit. For `status: 400`, correct the CSV according to `code` and `message`.

### Separate repository module · offline option

From `backend/`, run `python3.11 -m totame_api.mcp_server --offline-only` to keep CSV processing local. The flag disables remote submission. Omit it only to enable the remote tool. This module negotiates `2024-11-05`, `2025-03-26` or `2025-06-18`. The following tool names and response conventions apply only to this module.

For clients that support `cwd`, replace the path below with the absolute path to the checkout’s `backend` directory.

```json
{
  "mcpServers": {
    "totame-audit-offline": {
      "command": "python3.11",
      "args": ["-m", "totame_api.mcp_server", "--offline-only"],
      "cwd": "/path/to/totame-cli"
    }
  }
}
```

All three tools declare `additionalProperties: false` and are read-only with respect to external systems.

Both audit tools accept optional integer `grace_minutes` (default 0). With a positive value, a would-be missing row inside the [retry window](API.md#retry-window) gets `finding=pending` and counts only in `summary.pending` for delivery. The published PyPI wrapper 0.1.6 uses the default mode.

#### 1. `audit_csv_local`
Offline audit on your machine. No network traffic.

| Param | Type | Required | Notes |
|---|---|---|---|
| `csv_text` | string | one of `csv_text`/`csv_path` | Full UTF-8 CSV (≤5 MB, ≤10,000 rows). Mutually exclusive with `csv_path`. |
| `csv_path` | string | one of `csv_text`/`csv_path` | Local CSV path. Mutually exclusive with `csv_text`. |
| `grace_minutes` | integer | no | 0–2147483647, default 0. |
| `max_findings` | integer | no | 0–10000, default `200`. Truncates returned `findings` only; `summary` and hashes cover all rows. |

#### 2. `audit_csv_remote`
POSTs anonymised CSV text to `/api/v1/audits` (multipart field `file`, fixed filename `upload.csv`).

| Param | Type | Required | Notes |
|---|---|---|---|
| `csv_text` | string | yes | UTF-8 CSV text. |
| `base_url` | string | no | Default `https://api.totame.com`. Plain `http://` allowed only on loopback. |
| `timeout_seconds` | number | no | 1–60s, default 30. |
| `grace_minutes` | integer | no | 0–2147483647, default 0. |
| `max_findings` | integer | no | Default 200. |

Disabled with `--offline-only`.

#### 3. `verify_audit_result`
Independently verifies a full audit result object (legacy engine 1.0, legacy engine 1.1 / evidence schema 1.0, and evidence schemas 2.0 and 3.0): summary consistency, reference-graph/flag/`duplicate_integrity` recomputation (plus `duplicate_time_checks` and `raw_observed_status` on schemas 2.0 and 3.0), hash recomputation, and offline replay from `csv_text` (full 12-field comparison on schemas 2.0 and 3.0 using the saved retry window when present, 11-field comparison on legacy 1.1 with direct-target-only time checks, 4-key comparison on legacy 1.0). Returns the same machine-readable verdict object as `verify_result`: `ok` is true only for `verification_status: "verified"`, which requires `csv_text` for input-hash checking and replay. Without `csv_text` an otherwise consistent report yields `insufficient_evidence` (`ok: false`, `reason: "input_csv_unavailable"`), never a pass. Hashes are unkeyed checksums for reproducibility/tamper detection, not signatures of origin or proof of business facts; see `API.md`.

| Param | Type | Required | Notes |
|---|---|---|---|
| `result` | object | yes | Full, **untruncated** audit result JSON. |
| `csv_text` | string | no (required for `verified`) | Original CSV text to verify `input_sha256` and run offline replay. Without it an otherwise consistent result yields `insufficient_evidence` (`ok: false`). Failed checks take precedence, including for legacy reports. |

### Repository module response and error conventions

- Success returns `isError: false` plus both `content[0].text` (JSON string) and `structuredContent` (object). Audit tools return `summary` (10 counters by default, 11 with grace), hashes, `duplicate_integrity`, `duplicate_time_checks` (1.2.0+), `findings_total`, `findings_truncated` and the returned slice of `findings` (12 fields per finding on 1.2.0). `verify_audit_result` returns the verification verdict (`ok`, `verification_status`, `reason`, `not_proven`, `checks` with per-check `status` of `passed`/`failed`/`not_run`). A completed verification with `verification_status: "failed"` or `"insufficient_evidence"` is still a normal tool result with `isError: false`; inspect the verdict fields. Domain/input errors return `isError: true`.
- **Truncation rule for agents:** if `findings_truncated` is `true`, passing that returned slice back into `verify_audit_result` will intentionally fail `result_sha256` recomputation (`verification_hint` in the response says this explicitly). To verify a large result, either call with `max_findings: 10000` (or ≥ total row count) or run `audit_csv_local` on the same bytes and compare `summary`/`result_sha256`.
- Domain errors (bad CSV, PII detected, offline-only blocked, unreadable file, network failure) return **tool results with `isError: true`**. Read `status`, `code` and `message` in `structuredContent`. Client errors also include `retry_after`. For example, offline mode rejects remote calls with `code: "offline_only_enabled"`.
- Protocol errors use standard JSON-RPC codes: unknown method `-32601`, unknown tool / invalid params `-32602`, parse error `-32700` (the server keeps reading subsequent lines after a bad line). MCP `notifications/*` messages receive no response body.

### Direct stdio test without an MCP client

```sh
cd backend
python3 - <<'EOF'
import json, subprocess
proc = subprocess.run(
    ["python3", "-m", "totame_api.mcp_server", "--offline-only"],
    input="\n".join([
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}}}),
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                    "params": {"name": "audit_csv_local",
                               "arguments": {"csv_text": "event_id,expected_status,observed_status\ne1,delivered,missing\n", "max_findings": 10}}}),
    ]) + "\n",
    text=True, capture_output=True, check=True,
)
for line in proc.stdout.splitlines():
    print(json.loads(line))
EOF
```

---

## 2. Python SDK surface (embedded, stdlib only)

The following SDK and offline module examples require an existing copy of the engine source. Import `totame_api` from `backend/` on `PYTHONPATH`. The [standalone MCP wrapper](https://github.com/biubrave/totame-mcp) calls the live HTTPS API and does not expose the offline verifier.

| Function / Class | Module | Purpose |
|---|---|---|
| `run_audit(raw_bytes, grace_minutes=0, *, as_of=None) -> dict` | `totame_api.audit` | In-memory engine. Pass a timezone-aware datetime as `as_of` for reproducible offline audits. Raises `totame_api.errors.ApiError` on invalid/PII input. |
| `audit_local(raw_bytes, *, grace_minutes=0) -> dict` | `totame_api.client` | Alias wrapper around `run_audit` returning the standard result dict. |
| `post_audit(raw_bytes, base_url=..., timeout=..., retries=..., opener=None, sleep_fn=..., *, grace_minutes=0)` | `totame_api.client` | Multipart HTTPS client with `Retry-After` support (honors delays up to 120 seconds; longer delays return the original error without an early retry); raises `AuditClientError` for HTTP 4xx/5xx JSON errors (preserving server `code`/`message`), config errors, and transport failures. |
| `AuditClientError(status, code, message, retry_after)` | `totame_api.client` | Exception carrying HTTP status, machine `code`, and parsed `retry_after` seconds (`float` or `None`). |
| `build_evidence_csv(result) -> str` | `totame_api.client` | Renders the 15-column evidence CSV string (no BOM; `raw_observed_status` is appended last; empty string for legacy results without it). |
| `verify_result(result, raw_csv=None) -> dict` | `totame_api.evidence` | Non-throwing verification returning `{"ok", "verification_status", "reason", "not_proven", "checks"}`. `ok` is true only for `verification_status == "verified"`, which requires `raw_csv` so `input_sha256` and offline replay can run. Without `raw_csv` an otherwise consistent report yields `insufficient_evidence` (`ok: false`). Each check has `status` (`passed`/`failed`/`not_run`) and boolean `ok`. |
| `compute_result_sha256(...)` / `canonical_json_bytes(...)` | `totame_api.evidence` | Canonical hashing primitives if you construct evidence envelopes yourself. |

### Error handling pattern in Python

```python
from totame_api.client import post_audit, AuditClientError
from totame_api.errors import ApiError

try:
    result = post_audit(csv_bytes, base_url="https://api.totame.com", retries=2)
except AuditClientError as exc:
    # Remote HTTP 4xx/5xx (exc.code is server code like 'personal_data_detected' or 'rate_limited'),
    # or transport/config failure (exc.status == 0). exc.retry_after set on 429/503 when server sent it.
    print("Remote/API failure:", exc.status, exc.code, exc.retry_after)

# Local offline audit raises ApiError (e.g. 400 personal_data_detected, 413 too_many_events):
try:
    from totame_api.client import audit_local
    local_result = audit_local(csv_bytes)
except ApiError as exc:
    print("Local CSV rejected:", exc.status, exc.code, exc.message)
```

---

## 3. Automation platforms (n8n / Make / Zapier) — customer-side recipe

Because TOTAME's public API is unauthenticated and rate-limited per IP (12 POST/min, 4 concurrent), and CORS only allows browser reads from `https://totame.com`, **server-side workflow calls do not use CORS at all** (CORS is irrelevant outside browsers).

**Important limits today:**
- The public API has **no per-customer API keys**. Keep calls within the shared limits. Offline processing and self-hosting require an independently authorised copy of the separate engine source; the public MCP package does not provide it.
- Never send `email`, `name`, `phone`, `company`, message bodies, or webhook secrets in the CSV. TOTAME rejects unexpected columns and PII-like values.

### Reference workflow: n8n / Make / Zapier → TOTAME

> **Public starter:** use the [field mapping](field_mapping.md), [HTTPS request examples](QUICKSTART.md#2-call-the-https-api-with-curl) and [downloadable synthetic scenarios](TRIAL.md#try-a-specific-scenario). The [n8n workflow](totame-audit-verified.workflow.json) is available separately. Make, Zapier and the simple n8n recipe here are **reference configurations based on official platform documentation**, not executed on hosted accounts. The n8n verified workflow has a historical end-to-end local n8n run against engine 1.1.0; this change does not claim a new hosted-platform run. CLI, SDK and offline module examples require an existing copy of the separate engine source.

1. **Schedule overlapping exports.** For example, check the last 48 hours every hour. Cover the retry horizon plus the next run and any backfill delay. Refresh observations, keep the original timezone-aware submission time and include each stable ID once per file. Deduplicate alerts across runs in your own workflow.
2. **Read source expectations** (your form/webhook log or CRM leads created in window): keep only `(event_id, expected_status, event_time)`.
   - In n8n: `Code` node projects fields to `{event_id: randomOrHashId, expected_status: "delivered", ...}`.
   - Follow the [field mapping](field_mapping.md) for both `event_id` and `duplicate_of`. Keep the secret local and use `evt_` plus the first 12 hexadecimal digits of the HMAC-SHA256 of the local record ID. Check for collisions before export. Full 64-character digests can trigger credential screening. Never use raw email or IDs that embed personal data.
3. **Read observed deliveries** (CRM search/API or delivery log): map `observed_status` to `delivered`/`missing`/`duplicate`/`unknown`, set `duplicate_of` if your side detects a duplicate reference, and map notification outcome to `notification_status` (`ok` / `failed` / `unconfirmed`).
4. **Aggregate to CSV text** (n8n `Convert to File` → CSV with **only** the 6 allowlisted columns; Make `Text aggregator` → CSV; Python/local step `run_audit`).
5. **Submit or run locally**. On engine 1.3.0 set the optional Form-Data text part `grace_minutes` (CLI `--grace-minutes`) to the longest delivery retry window. Recheck pending deliveries on the next export. Keep routing notification failures separately.
   - HTTP Request node: `POST https://api.totame.com/api/v1/audits`, Body Type `Form-Data`, field name `file` (type File, binary data) — expect JSON response `summary` + `findings` + hashes (engine `1.2.0` includes split missing/duplicate/notification counters, `raw_observed_status` and `duplicate_time_checks`).
   - Or Execute Command / local worker: `python3 -m totame_api.client audit batch.csv --local --fail-on-exceptions --output-json result.json --export-csv evidence.csv`. Exit code `10` means confirmed exceptions (`missing_confirmed`, `duplicates` or `notification_issues` > 0); exit code `11` means only `missing_unknown > 0` observations need investigation. Legacy 1.1 responses without `missing_confirmed` are treated conservatively as confirmed (exit `10`).
6. **Evidence archive & alerting**:
   - Retain the full `result.json` and original `batch.csv` in approved private storage. Replay requires both files.
   - Keep alerts and tickets limited to counts and audit identifiers such as `audit_id` and `result_sha256`. Keep CSVs, reports and row identifiers out of notifications.
   - To challenge or audit a past report: `python3 -m totame_api.client verify result.json --csv batch.csv`. Without `--csv` an otherwise consistent report yields `verification_status: "insufficient_evidence"`, `ok: false`, exit `7`; a matching unkeyed hash is never treated as verified evidence. Even `verified` only shows that the supplied CSV bytes reproduce the findings on this engine — it does not authenticate the source system or prove external delivery truth.

### GitHub Actions / CI gate example

```yaml
- name: Audit and verify an anonymised CSV offline
  working-directory: backend
  shell: bash
  run: |
    status=0
    python3 -m totame_api.client audit anonymised.csv \
      --local --summary-only --output-json audit.json --fail-on-exceptions || status=$?
    if [[ $status == 0 || $status == 10 || $status == 11 ]]; then
      python3 -m totame_api.client verify audit.json --csv anonymised.csv || exit $?
    fi
    exit "$status"
```

---

## 4. Feasibility notes: official SDK package & hosted MCP

| Option | Feasibility today | Assessment |
|---|---|---|
| Pure stdlib Python CLI + importable module (this branch) | **Implemented & tested** | Zero dependencies, runs anywhere Python 3.11+ exists; best immediate path. |
| [PyPI MCP wrapper](https://pypi.org/project/totame-lead-outcome-audit-mcp/) | PyPI 0.1.6 | Local stdio process; sends audit inputs over HTTPS. The `totame_api` Python SDK and offline verifier remain source-only. |
| Offline stdio MCP server | **Implemented & tested** (`mcp_server.py`) | Requires a stdio client that starts the module in the repository’s `backend` directory. |
| Remote hosted MCP server (HTTP/SSE transport) | Technically feasible on existing VPS | **Not implemented** — deliberately deferred: public unauthenticated remote MCP would amplify abuse surface without per-customer API keys (`#16`). Revisit after `#16`. |
| OpenAPI-generated TS/Go/Python HTTP clients | `backend/docs/openapi.json` is 3.1.0 | Feasible now with standard OpenAPI generators (client-side only; no runtime dependency added to TOTAME). |
