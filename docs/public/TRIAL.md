# Lead Outcome Audit · authorised trial

Use one anonymised CSV to compare expected deliveries with recorded outcomes. The customer keeps source access, credentials and the ID mapping. A synthetic rehearsal does not count as a customer trial.

## Try the workflow with synthetic data

1. Download the [10-row form-to-CRM example](../../app/scenarios/automation-success-crm-anomaly.csv) and open the [workspace](../../app/).
2. Choose the CSV and select **Start read-only audit**. This sends only the example CSV to the TOTAME API for in-memory processing. No CRM account or connection is needed.
3. Look for 4 received, 4 declared missing and 2 **Unverifiable** rows. Select a row to inspect the supplied values and the rule that produced the finding. Select **Export full evidence JSON** above the event table. Keep the original synthetic CSV if you want to replay the audit later with the separate engine.

## Before working with real records

Agree in writing on the question, source systems, time window and time zone, permitted fields, processing location, reviewer, recipients, retention and deletion date. Keep the authorisation reference in the private trial record. If permission is missing, use only the synthetic example. Do not put trial files, identifiers or correspondence in this repository, a public issue or an alert.

## Prepare one CSV on your machine

1. Pick one flow and one time window. Export the original form submissions and the CRM activity or receipt history separately. Record the time zone, filters, pagination and expected delivery delay. A successful workflow step or a snapshot of current CRM contacts cannot establish delivery for a particular submission.
2. Start from the form export and match each submission to a CRM receipt by the same stable submission reference in both systems. Keep unmatched submissions in your local worksheet. If no shared reference exists, stop the comparison and check whether the workflow can supply one. Keep names, email addresses and telephone numbers out of the match and the audit file.
3. For each expected delivery, use `delivered` when the local lookup confirms a corresponding receipt. Use `missing` only when the agreed lookup supports absence after the expected delay. Use `unknown` when evidence is incomplete or ambiguous, including an unconfirmed export window or an unresolved match. Check repeat activity by hand before labelling a duplicate. Give each distinct event a unique opaque ID and preserve known duplicate references with `duplicate_of`.
4. Export the three required columns shown below. Keep the two original exports and the ID mapping on your machine. Use the browser workspace only if the agreed processing location permits sending the single anonymised file to the TOTAME API. If it does not, keep the review local.

| Source | Suggested local preparation |
| --- | --- |
| n8n | Pair trigger records with downstream lookup results. Keep the trigger reference and relevant execution time. Drop node payloads. |
| Make | Join the initial scenario bundle to destination lookup results. Preserve unmatched bundles and retry references. |
| Zapier | Match trigger history with destination records in a customer-controlled batch. Keep task outcomes separate from notification receipts. |
| HubSpot | Match expected submissions to CRM records using the agreed external reference. Exclude contact properties and free text. |

These are mapping suggestions. Platform access and history retention vary. Follow the [field mapping](field_mapping.md) for status tokens and limits. Export UTF-8 with one header row. Use unique opaque IDs and apply the same local mapping to references. Check for collisions. Drop names, email addresses, phone numbers, credentials, URLs, raw payloads and every extra column **before** running the audit.

```csv
event_id,expected_status,observed_status,duplicate_of,notification_status,event_time
```

The first three columns are required. The last three are optional. Record time offsets when known. Leave unavailable optional fields empty.

## Rehearse and verify offline

This section requires an existing copy of the separate engine source, which is not included in the public MCP wrapper. Without that source, use the [browser workspace](../../app/) or [public HTTPS example](QUICKSTART.md#2-call-the-https-api-with-curl) only if the agreed processing location permits sending the CSV to the TOTAME API. Run from the engine checkout's `backend/` using Python 3.11+ and a POSIX shell. The example creates a private temporary directory with synthetic data. For an authorised trial use an approved private location outside the checkout and a byte-for-byte copy of the approved CSV. Never open and resave the original in a spreadsheet.

```sh
trial="$(mktemp -d "${TMPDIR:-/tmp}/totame-trial.XXXXXXXX")" || exit 1
printf 'Trial directory %s\n' "$trial"
cp ../app/scenarios/duplicate-leads-risk.csv "$trial/original.csv" &&
python3 -m totame_api.client audit "$trial/original.csv" --local --summary-only \
  --output-json "$trial/result.json" --export-csv "$trial/evidence.csv" &&
python3 -m totame_api.client verify "$trial/result.json" --csv "$trial/original.csv"
```

The [duplicate-leads scenario](../../app/scenarios/duplicate-leads-risk.csv) has 10 synthetic rows. Expected results are listed below. A matching replay can contain exceptions.

- `verified` (0) means the original bytes reproduce the report. Record the verdict and both hashes.
- `failed` (6) means at least one check failed, even if the CSV is absent. Stop delivery and investigate the reported reason.
- `insufficient_evidence` (7) means the remaining checks passed but the original CSV was unavailable. Obtain the original bytes and rerun. Treat any other error as incomplete.

### Try a specific scenario

Each synthetic CSV has 10 rows. Rerun the block above with the file you want to try. Replace `../app/scenarios/duplicate-leads-risk.csv` in the `cp` command with the matching path below. Use a fresh trial directory for each run.

| Scenario | Expected result on engine 1.3.1 (default grace window) | What to check |
| --- | --- | --- |
| [Automation succeeded but CRM records disagree](../../app/scenarios/automation-success-crm-anomaly.csv) | 4 received and 6 not observed. Of those 6, the CSV declares 4 missing and records 2 as unknown. | Check the export window and filters. Look up the two unknown events before inferring a loss. |
| [Duplicate leads](../../app/scenarios/duplicate-leads-risk.csv) | 3 received and 7 duplicates. Four references resolve. Two rows form a cycle and one points to an absent event. | Trace the indirect reference and review both timestamp inversions. One cycle member also has an inversion, so flags overlap. |
| [Delivery and notification disagree](../../app/scenarios/delivery-notification-mismatch.csv) | 7 received, 2 declared missing and 1 duplicate. Of 5 notification issues, 3 are primary findings, 1 overlaps a missing row and 1 overlaps a duplicate. | Compare receipt times with notification logs. Count each event once. |

### Fix rejected input

Correct the export locally. Repeat the audit and verification with the corrected bytes.

| Error code | What to check |
| --- | --- |
| `file_unreadable` or `invalid_encoding` | Check the path and read permissions. Export as UTF-8. |
| `missing_columns` or `unexpected_columns` | Restore the three required headers and remove every unsupported column. |
| `no_events` or `invalid_csv` | Include at least one data row. Check column counts, quoting and unique `event_id` values. Give each repeat its own ID and link it with `duplicate_of`. |
| `invalid_value` | Check the [allowed status values](field_mapping.md), references and ISO-8601 dates or timestamps. |
| `personal_data_detected` or `credential_detected` | Stop. Remove sensitive values from every column and replace source IDs with opaque local IDs before retrying. |

## Copy into the private handoff

| Item | Complete before delivery |
| --- | --- |
| Scope | Trial reference, authorisation reference, UTC window, sources, excluded records, row count |
| Finding | Question, result in one sentence, example row index and rule, evidence limitations, recommended manual check |
| Delivery | Received __ · declared missing __ · unknown __ · no finding __ |
| Duplicates | Resolved __ · unresolved __ · loops, orphan references and time comparisons skipped __ |
| Notifications | Primary __ · additional __ · identify overlaps without adding them as events |
| Evidence | Engine __ · rules __ · schema __ · input_sha256 __ · result_sha256 __ |
| Replay | Reviewer __ · time UTC __ · verification_status __ · reason __ |
| Follow-up | Approved recipient and channel __ · delivery UTC __ · retention deadline __ · deletion confirmed __ · usefulness confirmed by recipient __ |

Retain the complete JSON and original CSV under the agreed controls. Share only approved materials. The CLI evidence CSV (15 columns) and browser CSV (16 columns, possibly filtered) are views, never replay inputs. A second reviewer should run the verification command on the retained pair. Record authorisation, receipt of material, delivery and feedback separately.

**Limits to include with the report.** Replay establishes consistency with the supplied file. It cannot establish source authenticity, export completeness, actual CRM delivery or notification receipt. A resolved reference alone does not justify deletion. Investigate unknown observations and skipped comparisons before taking action.
