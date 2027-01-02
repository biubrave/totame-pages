/* ==========================================================================
   TOTAME Lead Outcome Audit — production workspace logic (A+ integration)
   Preserved contracts:
     - API: POST https://api.totame.com/api/v1/audits, multipart field `file`,
       credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer'.
     - Local CSV structural validation (UTF-8, <=5 MB, <=10,000 rows, 6 columns).
     - 22 s AbortController timeout + active user cancel; run-sequence race guard.
     - Independent states: failure (error) vs cancel / timeout (neutral, result
       unconfirmed) vs notification_failed vs notification_unconfirmed.
     - 429 rate_limited & 503 busy with Retry-After countdown & live display.
     - Filter, search, sort, pagination, filtered CSV export, URL ?finding= sync.
     - Evidence inspector (5 numbered parts), Method modal, keyboard model.
     - Zero cookies, zero localStorage/sessionStorage/IndexedDB, zero telemetry,
       zero external fonts/scripts; no recorded/fake fallback data ever.
   ========================================================================== */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // Production API is fixed by design — never overridable from URL parameters,
  // so a crafted link cannot redirect a user's CSV upload to another host.
  const API_BASE = 'https://api.totame.com';
  const API_PATH = '/api/v1/audits';
  const REQUEST_TIMEOUT_MS = 22000;
  const { checkFile, inspectCsv, formatBytes } = TotameCsv;

  const fileInput = $('file');
  const drop = $('dropzone');
  const start = $('start-audit');

  // Volatile memory only. Never persisted to cookies, localStorage, sessionStorage,
  // IndexedDB or Cache API.
  let selectedFile = null;
  let validated = false;
  let localHeaders = [];
  let localRowMap = new Map(); // event_id -> { ...csvColumns, __line, __raw }
  let fileReadToken = 0;

  let activeController = null;
  let abortCause = null; // 'user' | 'timeout' | null
  let runSeq = 0; // monotonically increasing run token to discard stale responses
  let timeoutId = null;
  let elapsedTimer = null;
  let requestStartedAt = 0;
  let retryTimer = null; // Retry-After countdown timer
  let retryDeadline = 0;

  let auditResult = null;
  let ordinalByEventId = new Map();
  let filteredCache = [];
  let currentPageItems = [];
  let currentPageButtons = [];
  const viewState = { filter: 'all', search: '', sort: 'original', page: 1, pageSize: 25 };

  let selectedEventId = null;
  let lastTriggerBtn = null;
  let savedScrollY = 0;
  let searchDebounce = null;
  let selectedIsSample = false;
  let pendingSample = null;
  let sampleAutoStarted = false;

  let methodLastTrigger = null;
  let methodLastTab = 'rules';

  const FINDING_ORDER = [
    'received', 'missing', 'duplicate',
    'notification_failed', 'notification_unconfirmed', 'none'
  ];
  // Keyboard 1–6 maps to the documented six classification rules in priority order.
  const RULE_KEY_ORDER = [
    'duplicate', 'missing', 'notification_failed',
    'notification_unconfirmed', 'received', 'none'
  ];
  const VALID_FILTERS = ['all', 'exceptions', 'notif-issues', 'primary-received', 'unverifiable', ...Object.keys({
    received: 1, missing: 1, duplicate: 1, notification_failed: 1, notification_unconfirmed: 1, none: 1
  })];

  const FINDING_META = {
    received: {
      label: 'Received',
      priority: 5,
      meaning: 'Delivery was observed at the destination and no failed or unconfirmed notification status was supplied for this row. Rows marked not_expected that arrived as delivered are also counted in summary.received.',
      boundary: 'Observed delivery in the supplied export. It does not independently authenticate the destination system or prove that a downstream sales action occurred.'
    },
    missing: {
      label: 'Not observed',
      priority: 1,
      meaning: 'The row expected delivery (expected_status = delivered), but the supplied observed_status was missing or unknown. The API normalises unknown to missing in the response.',
      boundary: '“Not observed” means delivery is not evidenced in this file. It is NOT proof that the platform failed to deliver, nor does it identify a root cause. Verify in the source system before acting.'
    },
    duplicate: {
      label: 'Duplicate',
      priority: 2,
      meaning: 'The row had a non-empty duplicate_of reference or observed_status = duplicate. Duplicate classification takes precedence over missing and notification findings.',
      boundary: 'Duplicate status comes from supplied references/flags only. Two receipts show multiple events; meaning unresolved. Event type, attempt ID, outcome and correlation ID are needed to interpret them. Two receipts alone do not establish two writes or a duplicate.'
    },
    notification_failed: {
      label: 'Notification failed',
      priority: 3,
      meaning: 'Delivery was observed, while notification_status reported a failure (for example failed or error). The event counts in summary.received and its notification problem counts in summary.notification_issues.',
      boundary: 'Describes the reported notification status in this CSV. Why the notification failed (provider, credentials, routing, template) cannot be determined from these fields.'
    },
    notification_unconfirmed: {
      label: 'Notification unconfirmed',
      priority: 4,
      meaning: 'Delivery was observed, but notification_status was unknown, pending or unconfirmed. It is kept separate from failure so uncertainty is never mislabelled.',
      boundary: 'Unconfirmed is neither a confirmed notification nor a confirmed failure. Check the notification provider’s delivery log to confirm.'
    },
    none: {
      label: 'Not expected',
      priority: 6,
      meaning: 'expected_status was not_expected and delivery was not observed (or observed with a non-delivery status). No delivery discrepancy is asserted.',
      boundary: 'Only states consistency with a not_expected flag in the supplied file. Why the row was flagged not_expected is outside this audit’s scope.'
    }
  };

  const RULE_TITLES = {
    1: 'Duplicate — duplicate_of is set, or observed_status is duplicate.',
    2: 'Not observed — expected delivered, observed missing or unknown.',
    3: 'Notification failed — delivery observed, notification status is failed or error.',
    4: 'Notification unconfirmed — delivery observed, notification status is unknown or pending.',
    5: 'Received — delivery observed, no notification issue.',
    6: 'Not expected — nothing expected and nothing observed as delivered.'
  };

  const metaFor = (key) => FINDING_META[key] || FINDING_META.none;
  const safeKey = (key) => Object.prototype.hasOwnProperty.call(FINDING_META, key) ? key : 'none';
  const fullFindingLabel = (key) => metaFor(safeKey(key)).label;
  const shortFindingLabel = (key) => ({
    received: 'Received', missing: 'Not observed', duplicate: 'Duplicates',
    notification_failed: 'Notif. failed', notification_unconfirmed: 'Unconfirmed', none: 'Not expected'
  }[safeKey(key)]);

  // Documented notification buckets & rule derivation (display explanation only;
  // the finding shown and exported is ALWAYS the API-returned finding).
  function notifBucket(v) {
    const s = String(v || '').trim().toLowerCase();
    if (['', 'not_applicable', 'na', 'n/a', 'none'].includes(s)) return 'none';
    if (['confirmed', 'sent', 'delivered', 'ok', 'success'].includes(s)) return 'ok';
    if (['failed', 'error'].includes(s)) return 'failed';
    return 'unconfirmed';
  }

  // summary.received counts every delivery-observed non-duplicate row (exactly
  // findings in these three buckets), so KPI, chip count and filtered rows align.
  function isReceivedBucket(k) {
    return k === 'received' || k === 'notification_failed' || k === 'notification_unconfirmed';
  }

  // summary.notification_issues counts every failed/unconfirmed notification
  // status (including on missing/duplicate rows). Prefer API bucket (schema 1.1),
  // then the in-memory local CSV row, then primary finding fallback.
  function rowHasNotificationIssue(f) {
    if (typeof f.notification_status === 'string') {
      const b = f.notification_status.trim().toLowerCase();
      if (b === 'failed' || b === 'unconfirmed') return true;
      if (b === 'none' || b === 'ok') return false;
    }
    const local = localRowMap.get(String(f.event_id ?? '').trim());
    if (local && typeof local.notification_status === 'string') {
      const b = notifBucket(local.notification_status);
      return b === 'failed' || b === 'unconfirmed';
    }
    const k = safeKey(f.finding);
    return k === 'notification_failed' || k === 'notification_unconfirmed';
  }

  // Presentation only: never rewrite the hashed finding, rule or observed_status.
  // A declared missing status must not become unknown. Legacy responses may
  // lack raw status; use the local source, then explicit unknown evidence only.
  function isException(k) { return k !== 'received' && k !== 'none'; }

  function rawObservedStatus(f) {
    if (typeof f.raw_observed_status === 'string') return f.raw_observed_status.trim().toLowerCase();
    const local = localRowMap.get(String(f.event_id ?? '').trim());
    if (local && typeof local.observed_status === 'string') return local.observed_status.trim().toLowerCase();
    if (f.observed_status === 'unknown' || (Array.isArray(f.flags) && f.flags.includes('observed_status_unknown'))) return 'unknown';
    return null;
  }

  function isUnverifiable(f) { return rawObservedStatus(f) === 'unknown'; }
  function primaryFindingLabel(k) { return k === 'received' ? 'Received only (no notification issue)' : fullFindingLabel(k); }
  function primaryFilter(k) { return k === 'received' ? 'primary-received' : k; }

  function matchesFilter(f, filter) {
    const k = safeKey(f.finding);
    if (filter === 'all') return true;
    if (filter === 'exceptions') return isException(k);
    if (filter === 'notif-issues') return rowHasNotificationIssue(f);
    if (filter === 'received') return isReceivedBucket(k);
    if (filter === 'primary-received') return k === 'received';
    if (filter === 'unverifiable') return isUnverifiable(f);
    return k === filter;
  }

  function primaryCounts(findings) {
    const counts = Object.fromEntries(FINDING_ORDER.map(k => [k, 0]));
    findings.forEach(f => { counts[safeKey(f.finding)] += 1; });
    return counts;
  }

  async function sha256HexOfBlob(blob) {
    try {
      if (!window.crypto || !window.crypto.subtle || !blob) return null;
      const buf = await blob.arrayBuffer();
      const digest = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (_) { return null; }
  }

  function classifyRow(r) {
    if (!r) return null;
    // Match the engine's case-insensitive, trimmed status tokens; retain raw CSV elsewhere.
    r = { ...r, expected_status: String(r.expected_status || '').trim().toLowerCase(),
      observed_status: String(r.observed_status || '').trim().toLowerCase(),
      duplicate_of: String(r.duplicate_of || '').trim() };
    const notif = notifBucket(r.notification_status);
    const deliveredObserved = r.observed_status === 'delivered' &&
      (r.expected_status === 'delivered' || r.expected_status === 'not_expected');
    let n, because = [];
    if (r.duplicate_of || r.observed_status === 'duplicate') {
      n = 1;
      if (r.duplicate_of) because.push('duplicate_of = ' + r.duplicate_of);
      if (r.observed_status === 'duplicate') because.push('observed_status = duplicate');
    } else if (r.expected_status === 'delivered' && (r.observed_status === 'missing' || r.observed_status === 'unknown')) {
      n = 2;
      because.push('expected_status = delivered');
      because.push('observed_status = ' + r.observed_status + (r.observed_status === 'unknown' ? ' (normalised to missing)' : ''));
    } else if (deliveredObserved && notif === 'failed') {
      n = 3;
      because.push('delivery observed');
      because.push('notification_status = ' + r.notification_status);
    } else if (deliveredObserved && notif === 'unconfirmed') {
      n = 4;
      because.push('delivery observed');
      because.push('notification_status = ' + r.notification_status);
    } else if (deliveredObserved) {
      n = 5;
      because.push('delivery observed');
      because.push(notif === 'ok' ? 'notification_status = ' + r.notification_status : 'no notification issue');
    } else {
      n = 6;
      because.push('expected_status = not_expected');
      because.push('observed_status = ' + r.observed_status);
    }
    return { n, title: RULE_TITLES[n], because, notif };
  }

  // ---------- Theme (follows OS; no persistence) ----------
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
  function updateThemeMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', cssVar('--paper'));
  }
  updateThemeMeta();

  // ---------- Status chip & validation line ----------
  function setChip(state, text) {
    const chip = $('status-chip');
    if (!chip) return;
    chip.setAttribute('data-s', state);
    $('status-text').textContent = text;
  }

  function setValidation(message, tone) {
    const el = $('validation');
    el.textContent = message;
    el.classList.toggle('is-error', tone === 'error');
    el.classList.toggle('is-ok', tone === 'ok');
    $('val-dot').className = 'val-dot' + (tone === 'ok' ? ' is-ok' : tone === 'error' ? ' is-error' : '');
  }

  // ---------- Banner: error (red, alert) vs info (neutral slate, status) ----------
  function showBanner(kind, title, detail, codeLabel, retryLabel) {
    const el = $('error-banner');
    el.setAttribute('data-kind', kind);
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    $('error-title').textContent = title;
    $('error-detail').textContent = detail;
    if ($('error-guidance')) $('error-guidance').hidden = true;
    const codeEl = $('error-code');
    if (codeLabel) { codeEl.textContent = codeLabel; codeEl.hidden = false; }
    else codeEl.hidden = true;
    $('error-retry').textContent = retryLabel || 'Re-run audit';
    el.hidden = false;
  }

  function hideBanner() {
    $('error-banner').hidden = true;
  }

  // ---------- Retry-After countdown (429 / 503 busy) ----------
  function parseRetryAfterSeconds(value) {
    if (value === null || value === undefined || value === '') return 0;
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return Math.min(3600, Math.ceil(num));
    const when = Date.parse(String(value));
    if (!Number.isNaN(when)) return Math.max(1, Math.min(3600, Math.ceil((when - Date.now()) / 1000)));
    return 0;
  }

  function clearRetryCountdown() {
    if (retryTimer !== null) { window.clearInterval(retryTimer); retryTimer = null; }
    retryDeadline = 0;
  }

  function isRetryCountdownActive() {
    return retryDeadline > Date.now();
  }

  function startRetryCountdown(seconds, baseMessage) {
    clearRetryCountdown();
    const sec = Math.min(3600, Math.max(0, Math.floor(seconds)));
    if (!sec) {
      updateRetryButtonsState();
      return;
    }
    retryDeadline = Date.now() + sec * 1000;
    const tick = () => {
      const remain = Math.max(0, Math.ceil((retryDeadline - Date.now()) / 1000));
      if (remain <= 0) {
        clearRetryCountdown();
        $('error-detail').textContent = baseMessage + ' You can retry now.';
        $('error-retry').textContent = 'Re-run audit';
        updateRetryButtonsState();
        return;
      }
      $('error-detail').textContent = baseMessage + ' Retry after ' + remain + ' seconds.';
      $('error-retry').textContent = 'Retry in ' + remain + 's';
      updateRetryButtonsState();
    };
    tick();
    retryTimer = window.setInterval(tick, 250);
  }

  function updateRetryButtonsState() {
    const held = isRetryCountdownActive();
    const canRun = Boolean(selectedFile && validated) && !activeController;
    start.disabled = !canRun || held;
    $('error-retry').disabled = !canRun || held;
    $('rerun-audit').disabled = Boolean(activeController) || held;
    if ($('run-sample')) $('run-sample').disabled = Boolean(activeController || pendingSample) || held;
    if (!held && $('error-retry').textContent.startsWith('Retry in ')) {
      $('error-retry').textContent = 'Re-run audit';
    }
  }

  function expandIntake() {
    $('intake-panel').hidden = false;
    $('source-bar').hidden = true;
  }

  function collapseIntake() {
    $('intake-panel').hidden = true;
    $('source-bar').hidden = false;
    if ($('source-kind-tag')) $('source-kind-tag').hidden = !selectedIsSample;
    if ($('sample-guide')) $('sample-guide').hidden = !selectedIsSample;
    if ($('next-steps-title') && $('next-steps-body')) {
      $('next-steps-title').textContent = selectedIsSample
        ? 'Ready to check your own lead export?'
        : 'Run another file or send feedback.';
      $('next-steps-body').textContent = selectedIsSample
        ? 'The sample used 12 fixed synthetic rows, never customer data. Run an anonymised CSV from your own workflow, or share feedback on how the workspace handled this sample.'
        : 'Test a fresh anonymised export, or tell us where a finding or rule needs clarification. Feedback messages should include aggregate counts only — never personal data or raw lead rows.';
    }
    if (selectedFile) {
      $('source-bar-name').textContent = selectedFile.name || 'CSV file';
      $('source-bar-meta').textContent = localRowMap.size.toLocaleString('en-US') + ' rows · ' + formatBytes(selectedFile.size);
    }
  }

  async function setFile(file, options) {
    const isSampleRun = Boolean(file && options && options.isSample);
    if (!isSampleRun) cancelPendingSample();
    const token = ++fileReadToken;
    if (activeController) {
      abortCause = 'user';
      activeController.abort();
    }
    selectedFile = null;
    selectedIsSample = false;
    if ($('sample-guide')) $('sample-guide').hidden = true;
    validated = false;
    localHeaders = [];
    localRowMap = new Map();
    expandIntake();
    start.disabled = true;
    start.textContent = 'Start read-only audit →';
    clearResults();
    clearFindingParamFromUrl();
    hideBanner();
    clearRetryCountdown();
    closeInspector(false);

    $('file-row').hidden = !file;
    $('file-row').classList.remove('file-invalid');
    setChip('idle', 'Ready');

    if (!file) {
      setValidation('File checks run locally before upload.', 'neutral');
      return;
    }

    $('file-name').textContent = file.name || '(unnamed file)';
    $('file-meta').textContent = formatBytes(file.size);
    setValidation('Checking CSV structure locally…', 'neutral');
    return checkFile(file).then((check) => {
      if (token !== fileReadToken) return;
      if (!check.ok) {
        $('file-row').classList.add('file-invalid');
        setValidation(check.message, 'error');
        return;
      }
      selectedFile = file;
      selectedIsSample = isSampleRun;
      validated = true;
      localHeaders = check.headers;
      localRowMap = new Map();
      const idIdx = check.headers.indexOf('event_id');
      check.data.forEach((row, idx) => {
        const obj = {};
        check.headers.forEach((h, i) => { obj[h] = (row[i] || '').trim(); });
        obj.__line = check.sources[idx].line;
        obj.__raw = check.sources[idx].raw;
        localRowMap.set((row[idIdx] || '').trim(), obj);
      });
      $('file-meta').textContent = formatBytes(file.size) + ' · ' + check.data.length.toLocaleString('en-US') + ' rows';
      start.disabled = false;
      setValidation(check.data.length + ' rows · columns valid. Confirm data is anonymised before upload.', 'ok');
    }).catch(() => {
      if (token !== fileReadToken) return;
      $('file-row').classList.add('file-invalid');
      setValidation('File checks failed. Choose the file again.', 'error');
    });
  }

  // ---------- Submission, 22 s timeout & real API integration ----------
  function clearResults() {
    $('export-panel').open = false;
    document.body.classList.remove('has-results');
    $('jump-to-export').hidden = true;
    $('results').hidden = true;
    $('results').setAttribute('aria-busy', 'false');
    $('audit-id').textContent = 'PENDING';
    $('copy-audit-id').hidden = true;
    // Hidden result panels survive between selections. Discard their old data
    // and any detached row button whose click handler still retains a finding.
    lastTriggerBtn = null;
    window.clearTimeout(searchDebounce);
    searchDebounce = null;
    for (const field of ['title', 'position', 'stamp', 'expected', 'observed', 'meaning',
                         'csv-line', 'raw-line', 'local-fields', 'api-fields', 'json', 'rule', 'boundary', 'evidence-state']) {
      $('inspector-' + field).replaceChildren();
    }
    if (!selectedFile) {
      $('file-name').textContent = $('file-meta').textContent = '—';
    }
    $('source-bar-name').textContent = $('source-bar-meta').textContent = '—';
    $('feedback-audit').setAttribute('href', '/contact/#feedback');
    $('notif-scope-note').textContent = $('notif-scope-note').title = '';
    $('view-summary').textContent = $('page-info').textContent = '';
    for (const id of ['received', 'missing', 'duplicates']) {
      $(id).closest('.kpi').querySelector('.kpi-sub').textContent = '';
    }
    $('input-sha-badge').title = '';
    $('input-sha-badge').textContent = '';
    $('input-sha-badge').hidden = true;
    $('input-sha-sep').hidden = true;
    $('copy-input-sha').hidden = true;
    $('integrity-scope-note').hidden = true;
    $('integrity-scope-note').textContent = '';
    ['total-events', 'received', 'missing', 'duplicates', 'notifications', 'none-count'].forEach((id) => { $(id).textContent = '—'; });
    document.querySelectorAll('[data-stat]').forEach((el) => { el.textContent = '—'; });
    document.querySelectorAll('.kpi.has-value').forEach((el) => el.classList.remove('has-value'));
    $('notif-extra-note').textContent = '';
    $('finding-rows').replaceChildren();
    $('composition-bar').replaceChildren();
    $('composition-legend').replaceChildren();
    $('composition-total').textContent = '—';
    $('anomaly-strip').replaceChildren();
    $('strip-caption').textContent = '';
    $('table-empty').hidden = true;
    document.querySelectorAll('[data-count-for]').forEach((el) => { el.textContent = '—'; });
    auditResult = null;
    ordinalByEventId = new Map();
    filteredCache = [];
    currentPageItems = [];
    currentPageButtons = [];
    selectedEventId = null;
    viewState.filter = 'all';
    viewState.search = '';
    viewState.sort = 'original';
    viewState.page = 1;
    $('evidence-search').value = '';
    $('evidence-sort').value = 'original';
    syncFilterControls();
  }

  function startProgressUi() {
    requestStartedAt = Date.now();
    $('elapsed-time').textContent = '0.0';
    $('submit-progress').hidden = false;
    elapsedTimer = window.setInterval(() => {
      $('elapsed-time').textContent = ((Date.now() - requestStartedAt) / 1000).toFixed(1);
    }, 100);
  }

  function stopProgressUi() {
    if (elapsedTimer !== null) { window.clearInterval(elapsedTimer); elapsedTimer = null; }
    if (timeoutId !== null) { window.clearTimeout(timeoutId); timeoutId = null; }
    $('submit-progress').hidden = true;
  }

  function fallbackHttpMessage(status) {
    if (status === 413) return 'The CSV or request exceeded the 5 MB / 10,000-row limit (HTTP 413). Reduce the file and try again.';
    if (status === 429) return 'Audit rate limit reached (HTTP 429). Please wait before running another audit.';
    if (status === 408) return 'The upload took too long and was closed by the service (HTTP 408). Check your connection and try again.';
    if (status === 500) return 'The audit service hit an unexpected error (HTTP 500). Nothing was stored; please try again shortly.';
    if (status === 502 || status === 503 || status === 504) return 'The audit service is temporarily unavailable (HTTP ' + status + '). Nothing was stored; please try again shortly.';
    return 'Audit service unavailable (HTTP ' + status + ').';
  }

  async function runAudit(trigger) {
    if (!selectedFile || !validated || activeController || isRetryCountdownActive()) return;
    const moveFocus = trigger && document.activeElement === trigger;
    cancelPendingSample();

    const fileToSend = selectedFile;
    const controller = new AbortController();
    const myRun = ++runSeq;
    activeController = controller;
    abortCause = null;

    closeInspector(false);
    hideBanner();
    clearResults();
    expandIntake(); // keep Cancel context & Start visible while running; collapse on success
    $('completed-time').textContent = 'Audit in progress…';
    $('results').setAttribute('aria-busy', 'true');

    start.disabled = true;
    $('rerun-audit').disabled = true;
    $('error-retry').disabled = true;
    start.textContent = 'Submitting…';
    setValidation('Submitting anonymised CSV to the audit service…', 'neutral');
    setChip('running', 'Auditing…');
    startProgressUi();
    if (moveFocus) focusAndReveal($('cancel-audit'), $('submit-progress'));

    timeoutId = window.setTimeout(() => {
      if (activeController === controller) {
        abortCause = 'timeout';
        controller.abort();
      }
    }, REQUEST_TIMEOUT_MS);

    const localHashPromise = sha256HexOfBlob(fileToSend);
    try {
      const body = new FormData();
      body.append('file', fileToSend, 'upload.csv'); // Keep the original filename in this tab.
      const response = await fetch(API_BASE + API_PATH, {
        method: 'POST',
        body,
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer'
      });
      const retryAfter = response.headers.get('Retry-After');
      const data = await response.json().catch(() => null);
      if (myRun !== runSeq || activeController !== controller) return;
      // Collapse the progress banner BEFORE rendering results and computing scroll
      // target so layout above the target never shifts under the sticky masthead.
      stopProgressUi();

      if (!response.ok) {
        const message = (data && typeof data.message === 'string' && data.message) ? data.message : fallbackHttpMessage(response.status);
        const err = new Error(message);
        err.status = response.status;
        err.code = (data && typeof data.code === 'string' && data.code) || ('http_' + response.status);
        err.retryAfter = retryAfter;
        throw err;
      }

      const s = data && data.summary;
      const okSummary = s && Number.isFinite(s.received) && Number.isFinite(s.missing)
        && Number.isFinite(s.duplicates) && Number.isFinite(s.notification_issues);
      if (!data || typeof data.audit_id !== 'string' || !data.audit_id || !okSummary || !Array.isArray(data.findings)) {
        const err = new Error('The API response does not match the audit contract.');
        err.code = 'invalid_response';
        throw err;
      }

      const localInputSha256 = await localHashPromise;
      if (myRun !== runSeq || activeController !== controller) return;
      renderResults(data, localInputSha256);
      collapseIntake();
      setValidation('Audit completed. Review the evidence and limitations below.', 'ok');
      start.textContent = 'Re-run audit →';
      setChip('done', 'Audit complete · ' + data.findings.length.toLocaleString('en-US') + ' events');
      focusAndReveal($('results-heading'), $('results'));
    } catch (error) {
      if (myRun !== runSeq || activeController !== controller) return;
      stopProgressUi(); // collapse progress bar above banner before scroll calculation
      renderFailure(error, controller);
      start.textContent = 'Start read-only audit →';
    } finally {
      if (activeController === controller && myRun === runSeq) {
        stopProgressUi();
        activeController = null;
        $('results').setAttribute('aria-busy', 'false');
        updateRetryButtonsState();
      }
    }
  }

  // Independent handling:
  //  - user cancel / timeout (result unconfirmed): NEUTRAL info banner, chip idle,
  //    validation neutral (not red), no stale results, retry available.
  //  - real HTTP / network / contract failure: RED error banner, role="alert",
  //    chip error, retry available (subject to Retry-After on 429/503).
  function renderFailure(error, controller) {
    clearResults();
    expandIntake();
    $('completed-time').textContent = 'Last run returned no result';

    if ((controller && controller.signal.aborted) || (error && error.name === 'AbortError')) {
      if (abortCause === 'timeout') {
        const msg = 'The audit request timed out after 22 seconds. No result was confirmed; please try again.';
        showBanner('info', 'Audit timed out — result unconfirmed', msg, 'TIMEOUT 22S · UNCONFIRMED', 'Re-run audit');
        renderErrorGuidance('client_timeout', 0, msg);
        setValidation(msg, 'neutral');
        setChip('idle', 'Audit timed out (unconfirmed)');
      } else {
        const msg = 'The audit request was cancelled locally. No result was returned.';
        showBanner('info', 'Audit request cancelled', msg, 'CANCELLED', 'Re-run audit');
        setValidation(msg, 'neutral');
        setChip('idle', 'Audit cancelled');
      }
      focusAndReveal($('error-banner'), $('error-banner'));
      return;
    }

    let title = 'Audit could not be completed';
    let message = (error && error.message) ? error.message : 'Audit failed with an unexpected error.';
    let codeLabel = '';
    let retrySeconds = 0;

    if (error instanceof TypeError && !(error && error.status)) {
      title = 'Audit service could not be reached';
      message = 'The audit service could not be reached. Check your internet connection and try again. Your file was not stored. If you are viewing a local preview, cross-origin API reads require https://totame.com.';
      codeLabel = 'NETWORK / CORS';
    } else {
      const status = error && error.status;
      const code = error && error.code;
      if (status) codeLabel = 'HTTP ' + status + (code && code !== 'http_' + status ? ' · ' + code : '');
      else if (code) codeLabel = String(code).toUpperCase();
      if (status === 429 || code === 'rate_limited') {
        title = 'Rate limit reached';
        retrySeconds = parseRetryAfterSeconds(error && error.retryAfter) || 15; // conservative fallback if Retry-After is absent/unreadable
        if (!/retry after/i.test(message)) message = message.replace(/\s+$/, '') + ' Retry after ' + retrySeconds + ' seconds.';
      } else if (status === 400 || status === 413 || status === 415) {
        title = status === 413 ? 'File or row limit exceeded' : status === 415 ? 'Upload format not accepted' : 'CSV rejected by audit API';
      } else if (status === 408) {
        title = 'Upload timed out';
      } else if (status === 500 || status === 502 || status === 504) {
        title = 'Audit service error';
      } else if (status === 503) {
        title = code === 'busy' ? 'Audit service is busy' : 'Audit service unavailable';
        retrySeconds = parseRetryAfterSeconds(error && error.retryAfter) || 2;
      }
    }

    showBanner('error', title, message, codeLabel, 'Re-run audit');
    renderErrorGuidance(codeLabel === 'NETWORK / CORS' ? 'network_error' : String((error && error.code) || ''), (error && error.status) || 0, message);
    setValidation(message, 'error');
    setChip('error', 'Audit failed');
    if (retrySeconds > 0) startRetryCountdown(retrySeconds, message.replace(/\s*Retry after \d+ seconds\.?/i, ''));
    focusAndReveal($('error-banner'), $('error-banner'));
  }

  function focusAndReveal(focusEl, scrollEl) {
    try { focusEl.focus({ preventScroll: true }); } catch (_) { /* noop */ }
    if (scrollEl && typeof window.scrollTo === 'function') {
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const mast = document.querySelector('.mast');
      const headH = mast ? mast.getBoundingClientRect().height : 0;
      const docTop = window.scrollY + scrollEl.getBoundingClientRect().top;
      const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const targetY = Math.min(maxY, Math.max(0, docTop - headH - 12));
      window.scrollTo({ top: targetY, behavior: reduced ? 'auto' : 'smooth' });
    }
  }

  // ---------- Results summary, assertions & distribution ----------
  function missingBreakdown(summary, total) {
    const { missing_confirmed: declared, missing_unknown: unknown } = summary;
    if (Number.isInteger(declared) && declared >= 0 && Number.isInteger(unknown) && unknown >= 0
        && declared + unknown === summary.missing) {
      return declared + ' declared missing · ' + unknown + ' unknown';
    }
    // Older engines only returned the combined count.
    return pct(summary.missing, total) + '% of ' + total + ' events';
  }

  function renderResults(data, localInputSha256) {
    const isPlainObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
    auditResult = {
      auditId: data.audit_id,
      summary: data.summary,
      findings: data.findings.filter((f) => f && typeof f === 'object'),
      completedAt: new Date(),
      inputSha256: (typeof data.input_sha256 === 'string' && data.input_sha256) ? data.input_sha256 : (localInputSha256 || null),
      resultSha256: (typeof data.result_sha256 === 'string' && data.result_sha256) ? data.result_sha256 : null,
      engineVersion: typeof data.engine_version === 'string' ? data.engine_version : null,
      rulesVersion: typeof data.rules_version === 'string' ? data.rules_version : null,
      evidenceSchemaVersion: typeof data.evidence_schema_version === 'string' ? data.evidence_schema_version : null,
      duplicateIntegrity: isPlainObj(data.duplicate_integrity) ? data.duplicate_integrity : null,
      duplicateTimeChecks: isPlainObj(data.duplicate_time_checks) ? data.duplicate_time_checks : null
    };
    ordinalByEventId = new Map();
    auditResult.findings.forEach((f, i) => ordinalByEventId.set(String(f.event_id), i + 1));
    viewState.filter = 'all';
    try {
      const qf = new URLSearchParams(window.location.search).get('finding');
      if (qf && VALID_FILTERS.includes(qf)) viewState.filter = qf;
    } catch (_) {}
    viewState.search = '';
    viewState.sort = 'original';
    viewState.page = 1;
    $('evidence-search').value = '';
    $('evidence-sort').value = 'original';

    const total = auditResult.findings.length;
    $('first-exception').disabled = !auditResult.findings.some((f) => isException(safeKey(f.finding)));
    const failedN = auditResult.findings.filter((f) => f.finding === 'notification_failed').length;
    const unconfN = auditResult.findings.filter((f) => f.finding === 'notification_unconfirmed').length;
    const noneN = auditResult.findings.filter((f) => f.finding === 'none').length;

    $('audit-id').textContent = auditResult.auditId;
    $('copy-audit-id').hidden = false;
    renderHashAndIntegrityNotes();
    $('completed-time').textContent = 'Completed ' + auditResult.completedAt.toLocaleTimeString('en-GB', { hour12: false }) + ' local';

    $('total-events').textContent = String(total);
    $('received').textContent = String(auditResult.summary.received);
    $('missing').textContent = String(auditResult.summary.missing);
    $('duplicates').textContent = String(auditResult.summary.duplicates);
    $('notifications').textContent = String(auditResult.summary.notification_issues);
    $('none-count').textContent = String(noneN);
    document.querySelectorAll('[data-stat="notif_failed"]').forEach((el) => { el.textContent = String(failedN); });
    document.querySelectorAll('[data-stat="notif_unconfirmed"]').forEach((el) => { el.textContent = String(unconfN); });

    const setSub = (id, val) => { const sub = $(id).closest('.kpi').querySelector('.kpi-sub'); if (sub) sub.textContent = val; };
    if (total > 0) {
      setSub('received', pct(auditResult.summary.received, total) + '% of ' + total + ' events');
      setSub('missing', missingBreakdown(auditResult.summary, total));
      setSub('duplicates', pct(auditResult.summary.duplicates, total) + '% of ' + total + ' events');
    } else {
      setSub('received', 'no events'); setSub('missing', 'no events'); setSub('duplicates', 'no events');
    }

    const tileFlag = (id, n) => {
      const on = Number(n) > 0;
      $(id).classList.toggle('has-value', on);
      const card = $(id).closest('.kpi');
      if (card) card.classList.toggle('has-value', on);
    };
    tileFlag('missing', auditResult.summary.missing);
    tileFlag('duplicates', auditResult.summary.duplicates);
    tileFlag('kpi-notif-card', auditResult.summary.notification_issues);
    document.querySelector('.kpi-m-failed').classList.toggle('has-value', failedN > 0);
    document.querySelector('.kpi-m-unconf').classList.toggle('has-value', unconfN > 0);

    const extraOnOtherRows = Math.max(0, auditResult.summary.notification_issues - failedN - unconfN);
    $('notif-extra-note').textContent = extraOnOtherRows > 0
      ? '· ' + extraOnOtherRows + ' more on other findings'
      : '';

    renderComposition();
    renderChipCounts();
    updateScopeNote();
    syncFilterControls();
    refreshFiltered();
    renderTable();
    document.body.classList.add('has-results');
    $('results').hidden = false;
    $('jump-to-export').hidden = false;
    renderMatrix(); // Measure the visible panel before drawing.
    $('results').setAttribute('aria-busy', 'false');
  }

  function pct(part, total) {
    if (!total) return '0';
    return ((part / total) * 100).toFixed(total >= 1000 ? 0 : 1).replace(/\.0$/, '');
  }

  function renderComposition() {
    const findings = auditResult.findings;
    const total = findings.length;
    const counts = primaryCounts(findings);

    const bar = $('composition-bar');
    const legend = $('composition-legend');
    bar.replaceChildren();
    legend.replaceChildren();

    FINDING_ORDER.forEach((key) => {
      const n = counts[key];
      if (total > 0 && n > 0) {
        // Use intrinsic SVG widths so the chart needs no inline styles.
        const seg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        seg.setAttribute('class', 'composition-seg sw-' + key);
        seg.setAttribute('width', ((n / total) * 100) + '%');
        const title = document.createElementNS(seg.namespaceURI, 'title');
        title.textContent = primaryFindingLabel(key) + ': ' + n + ' (' + pct(n, total) + '%)';
        seg.appendChild(title);
        bar.appendChild(seg);
      }
      if (n > 0) {
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'legend-filter';
        button.setAttribute('data-filter', primaryFilter(key));
        button.setAttribute('aria-pressed', 'false');
        button.setAttribute('aria-label', 'Filter primary classification: ' + primaryFindingLabel(key) + ', ' + n + ' rows');
        button.addEventListener('click', () => applyFilter(primaryFilter(key)));
        const sw = document.createElement('span');
        sw.className = 'legend-swatch sw sw-' + key;
        sw.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = key === 'received' ? 'Received only' : shortFindingLabel(key);
        const cnt = document.createElement('span');
        cnt.className = 'legend-count';
        cnt.textContent = String(n);
        const pc = document.createElement('span');
        pc.className = 'legend-pct';
        pc.textContent = pct(n, total) + '%';
        button.append(sw, label, cnt, pc);
        li.appendChild(button);
        legend.appendChild(li);
      }
    });

    const exCount = FINDING_ORDER.reduce((acc, k) => acc + (isException(k) ? counts[k] : 0), 0);
    $('composition-total').textContent = total.toLocaleString('en-US') + ' exclusive total · ' + exCount + (exCount === 1 ? ' exception' : ' exceptions');
    const summaryText = FINDING_ORDER.filter((k) => counts[k] > 0)
      .map((k) => primaryFindingLabel(k) + ' ' + counts[k]).join(', ');
    bar.setAttribute('aria-label', 'Primary classification (exclusive total ' + total + '): ' + (summaryText || 'no findings'));
  }

  function renderChipCounts() {
    const counts = Object.fromEntries(VALID_FILTERS.map(filter =>
      [filter, auditResult.findings.filter(f => matchesFilter(f, filter)).length]));
    document.querySelectorAll('[data-count-for]').forEach((el) => {
      el.textContent = String(counts[el.getAttribute('data-count-for')] ?? 0);
    });
    const labels = {
      all: 'All findings', exceptions: 'Exceptions', missing: 'Not observed',
      duplicate: 'Duplicates', notification_failed: 'Primary: notification failed',
      notification_unconfirmed: 'Primary: notification unconfirmed', received: 'Delivery observed (overlapping)', none: 'Not expected',
      'primary-received': 'Primary: received only', unverifiable: 'Unverifiable (raw unknown)'
    };
    $('mobile-filter-select').querySelectorAll('option').forEach((opt) => {
      const v = opt.value;
      if (v === 'notif-issues') opt.textContent = 'Notification issues (' + counts['notif-issues'] + ')';
      else if (labels[v]) opt.textContent = labels[v] + ' (' + (counts[v] || 0) + ')';
    });
  }

  function updateScopeNote() {
    const notifPrimary = auditResult.findings.filter((f) =>
      f.finding === 'notification_failed' || f.finding === 'notification_unconfirmed'
    ).length;
    const diff = auditResult.summary.notification_issues - notifPrimary;
    const note = $('notif-scope-note');
    note.textContent = 'Primary classification is exclusive: each row appears once in the chart. Overlapping observations: delivery observed (' + auditResult.summary.received + ') includes primary Received, Notification failed and Notification unconfirmed. Notification issues (' + auditResult.summary.notification_issues + ') span all primary findings, including Not observed, Duplicate and Not expected. Do not add overlapping counts to the exclusive total.';
    note.title = notifPrimary + ' primary · ' + diff + ' additional (other findings)';
  }

  // ---------- Anomaly strip: display-only canvas (A+ round-2) ----------
  const GAP_GROUPED = 3, GAP_DENSITY = 1, MAX_CELL = 12, MIN_CELL = 2, MAX_HEIGHT = 240;
  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

  function cellPattern(ctx, kind, red, size) {
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const x = c.getContext('2d');
    x.fillStyle = red; x.strokeStyle = red;
    if (kind === 'duplicate') {
      x.lineWidth = Math.max(1, size / 8);
      x.beginPath();
      x.moveTo(-2, size + 2); x.lineTo(size + 2, -2);
      x.moveTo(-2, size / 3); x.lineTo(size / 3, -2);
      x.moveTo(size * 2 / 3, size + 2); x.lineTo(size + 2, size * 2 / 3);
      x.stroke();
    } else if (kind === 'notification_failed') {
      const w = Math.max(1, size / 6);
      x.fillRect(size * 0.08, 0, w, size);
      x.fillRect(size * 0.42, 0, w, size);
      x.fillRect(size * 0.75, 0, w, size);
    } else if (kind === 'notification_unconfirmed') {
      const r = Math.max(0.8, size / 9);
      x.beginPath();
      x.arc(size * 0.25, size * 0.25, r, 0, 6.2832);
      x.arc(size * 0.75, size * 0.75, r, 0, 6.2832);
      x.fill();
    }
    return ctx.createPattern(c, 'repeat');
  }

  function drawCell(ctx, finding, x, y, size, pal, pats, patterned) {
    ctx.save();
    ctx.translate(x, y);
    if (finding === 'received') { ctx.fillStyle = pal.mark; ctx.fillRect(0, 0, size, size); }
    else if (finding === 'none') {
      if (size < 6) { ctx.fillStyle = pal.mark; ctx.fillRect(0, 0, size, size); }
      else { ctx.strokeStyle = pal.mark; ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, size - 1, size - 1); }
    } else if (finding === 'missing' || !patterned) { ctx.fillStyle = pal.red; ctx.fillRect(0, 0, size, size); }
    else {
      ctx.fillStyle = pats[finding]; ctx.fillRect(0, 0, size, size);
      ctx.strokeStyle = pal.red; ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
    }
    ctx.restore();
  }

  function paintCanvas(cv, items, cols, size, gap, pal) {
    const rows = Math.ceil(items.length / cols);
    const w = cols * (size + gap) - gap, h = Math.max(1, rows * (size + gap) - gap);
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr));
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const patterned = size >= 8;
    const pats = patterned ? {
      duplicate: cellPattern(ctx, 'duplicate', pal.red, size),
      notification_failed: cellPattern(ctx, 'notification_failed', pal.red, size),
      notification_unconfirmed: cellPattern(ctx, 'notification_unconfirmed', pal.red, size)
    } : null;
    for (let i = 0; i < items.length; i++) {
      drawCell(ctx, safeKey(items[i].finding), (i % cols) * (size + gap), Math.floor(i / cols) * (size + gap), size, pal, pats, patterned);
    }
    return { w, h };
  }

  function renderMatrix() {
    if (!auditResult) return;
    const host = $('anomaly-strip');
    if (!host) return;
    const evs = auditResult.findings;
    const n = evs.length;
    if (!n) { host.replaceChildren(); $('strip-caption').textContent = '0 rows.'; return; }

    const byHour = {}, order = [];
    evs.forEach((f) => {
      const local = localRowMap.get(String(f.event_id ?? '').trim());
      const et = (local && local.event_time) || '';
      const m = /[T ](\d{2}):/.exec(et);
      const h = m ? m[1] + ':00' : 'no time';
      if (!(h in byHour)) { byHour[h] = []; order.push(h); }
      byHour[h].push(f);
    });

    const grouped = order.length <= 8 && n <= 1500 && !(order.length === 1 && order[0] === 'no time');
    const pal = { mark: cssVar('--mark') || '#8A8880', red: cssVar('--red') || '#B3261E' };
    host.replaceChildren();
    let caption = '';

    if (grouped) {
      const size = MAX_CELL, gap = GAP_GROUPED;
      order.forEach((h, idx) => {
        const row = document.createElement('div');
        row.className = 'mrow';
        const lbl = document.createElement('span');
        lbl.className = 'h';
        lbl.textContent = h + ' · ' + byHour[h].length;
        const cells = document.createElement('div');
        cells.className = 'cells';
        row.append(lbl, cells);
        host.appendChild(row);
        const availW = Math.max(60, cells.clientWidth || (host.clientWidth - 74) || 460);
        const cols = Math.max(1, Math.floor((availW + gap) / (size + gap)));
        const cv = document.createElement('canvas');
        cv.setAttribute('aria-hidden', 'true');
        cells.appendChild(cv);
        paintCanvas(cv, byHour[h], cols, size, gap, pal);
        void idx;
      });
      $('strip-mode').textContent = 'grouped by event_time hour';
      caption = n + ' cells · grouped by event_time hour · display only · hatched/filled red cells are exceptions, grey cells are received/none. Inspect rows in the table below.';
      host.setAttribute('aria-label', 'Anomaly strip: one cell per event row, grouped by hour. Display only — use the event table to inspect a row.');
    } else {
      const hostW = host.clientWidth || Math.min(520, window.innerWidth - 64);
      const avail = Math.max(200, hostW);
      const gapD = GAP_DENSITY;
      const fit = Math.floor(Math.sqrt(MAX_HEIGHT * avail / n)) - gapD;
      const sizeD = Math.max(MIN_CELL, Math.min(MAX_CELL, fit));
      const colsD = Math.max(1, Math.floor((avail + gapD) / (sizeD + gapD)));
      const row = document.createElement('div');
      row.className = 'mrow';
      const cells = document.createElement('div');
      cells.className = 'cells';
      const cv = document.createElement('canvas');
      cv.setAttribute('aria-hidden', 'true');
      cells.appendChild(cv);
      row.appendChild(cells);
      host.appendChild(row);
      paintCanvas(cv, evs, colsD, sizeD, gapD, pal);
      $('strip-mode').textContent = 'file order · density overview';
      caption = n + ' cells · file order · ' + sizeD + 'px cells (density overview) · red = exception, grey/outline = no exception. Display only — use the table below.';
      host.setAttribute('aria-label', 'Anomaly strip: ' + n + ' cells in file order, density overview. Display only — use the event table to inspect a row.');
    }
    $('strip-caption').textContent = caption;
  }

  // ---------- Reproducibility hash & integrity notes ----------
  function renderHashAndIntegrityNotes() {
    if (!auditResult) return;
    const badge = $('input-sha-badge');
    const validHash = typeof auditResult.inputSha256 === 'string' && /^[0-9a-f]{64}$/.test(auditResult.inputSha256);
    $('input-sha-sep').hidden = !validHash;
    badge.hidden = !validHash;
    $('copy-input-sha').hidden = !validHash;
    if (validHash) {
      badge.textContent = 'sha256 ' + auditResult.inputSha256.slice(0, 12) + '…';
      badge.title = 'Input CSV SHA-256: ' + auditResult.inputSha256
        + (auditResult.resultSha256 ? '\nResult SHA-256: ' + auditResult.resultSha256 : '\n(Computed locally in your browser from the uploaded file bytes; server response has no result hash)') ;
    } else {
      badge.textContent = '';
    }
    const iNote = $('integrity-scope-note');
    if (auditResult.duplicateIntegrity) {
      const di = auditResult.duplicateIntegrity;
      const labels = [
        ['orphan_duplicate_of', 'orphan duplicate_of reference'],
        ['duplicate_cycle', 'duplicate reference cycle member'],
        ['indirect_duplicate_of', 'indirect duplicate chain row'],
        ['duplicate_before_original', 'timestamp earlier than original']
      ];
      const found = labels.map(([k, label]) => Number(di[k]) > 0 ? (Number(di[k]) + ' ' + label) : null).filter(Boolean);
      const prefix = auditResult.resultSha256
        ? ('Result hash ' + auditResult.resultSha256.slice(0, 12) + '… · identical CSV bytes yield the same result hash (audit_id is per request). ')
        : '';
      iNote.textContent = found.length
        ? prefix + 'Reference checks flagged: ' + found.join(' · ') + '. Flags explain references and do not change the six primary findings.'
        : prefix + 'No duplicate reference flags reported.';
      const checks = auditResult.duplicateTimeChecks;
      if (checks && (checks.skipped_incomparable || checks.not_evaluated_missing_time)) {
        const detail = [checks.executed + ' run'];
        if (checks.skipped_incomparable) detail.push(checks.skipped_incomparable + ' skipped (mixed time zone information)');
        if (checks.not_evaluated_missing_time) detail.push(checks.not_evaluated_missing_time + ' skipped (missing timestamp)');
        iNote.textContent += ' Duplicate time comparisons · ' + detail.join(' · ') + '.';
      }
      iNote.hidden = false;
    } else {
      iNote.hidden = true;
      iNote.textContent = '';
    }
  }

  // ---------- Filter / search / sort / table ----------
  function computeFiltered() {
    if (!auditResult) return [];
    const q = viewState.search.trim().toLowerCase();
    const filter = viewState.filter;
    let list = auditResult.findings.filter((f) => {
      if (!matchesFilter(f, filter)) return false;
      if (q && String(f.event_id ?? '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    if (viewState.sort === 'priority') {
      list = list.map((f, i) => ({ f, i })).sort((a, b) => {
        const pa = metaFor(a.f.finding).priority - metaFor(b.f.finding).priority;
        return pa !== 0 ? pa : a.i - b.i;
      }).map((x) => x.f);
    } else if (viewState.sort === 'id-asc' || viewState.sort === 'id-desc') {
      const dir = viewState.sort === 'id-asc' ? 1 : -1;
      list = list.slice().sort((a, b) => {
        const x = String(a.event_id ?? ''), y = String(b.event_id ?? '');
        return x < y ? -dir : x > y ? dir : 0;
      });
    } else if (viewState.sort === 'time') {
      list = list.slice().sort((a, b) => {
        const la = localRowMap.get(String(a.event_id ?? '').trim());
        const lb = localRowMap.get(String(b.event_id ?? '').trim());
        const ta = (la && la.event_time) || '', tb = (lb && lb.event_time) || '';
        return ta < tb ? -1 : ta > tb ? 1 : 0;
      });
    }
    return list;
  }

  function refreshFiltered() {
    filteredCache = computeFiltered();
  }

  function renderTable() {
    if (!auditResult) return;
    const total = filteredCache.length;
    const size = viewState.pageSize;
    const totalPages = Math.max(1, Math.ceil(total / size));
    if (viewState.page > totalPages) viewState.page = totalPages;
    if (viewState.page < 1) viewState.page = 1;

    const startIdx = (viewState.page - 1) * size;
    const pageItems = filteredCache.slice(startIdx, startIdx + size);
    currentPageItems = pageItems;
    currentPageButtons = [];

    const tbody = $('finding-rows');
    tbody.replaceChildren();

    pageItems.forEach((item) => {
      const key = safeKey(item.finding);
      const tr = document.createElement('tr');
      if (selectedEventId !== null && item.event_id === selectedEventId) tr.className = 'is-selected';

      // Column 0: Event ID — textContent must remain exactly event_id (legacy contract)
      const tdEvent = document.createElement('td');
      tdEvent.setAttribute('data-label', 'Event ID');
      const cellWrap = document.createElement('div');
      cellWrap.className = 'event-cell-inner';
      const dot = document.createElement('span');
      dot.className = 'row-dot ' + key;
      dot.setAttribute('aria-hidden', 'true');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'event-btn';
      btn.textContent = String(item.event_id ?? '—');
      btn.setAttribute('aria-label', 'Inspect event ' + String(item.event_id ?? ''));
      cellWrap.append(dot, btn);
      tdEvent.appendChild(cellWrap);

      // Column 1: Expected
      const tdExp = document.createElement('td');
      tdExp.setAttribute('data-label', 'Expected');
      const expSpan = document.createElement('span');
      expSpan.className = 'mono-status ' + (item.expected_status === 'delivered' || item.expected_status === 'not_expected' ? 'st-' + item.expected_status : '');
      expSpan.textContent = String(item.expected_status ?? '—');
      tdExp.appendChild(expSpan);

      // Column 2: Observed
      const tdObs = document.createElement('td');
      tdObs.setAttribute('data-label', 'Observed');
      const obsSpan = document.createElement('span');
      const obsCls = ['delivered', 'missing', 'duplicate', 'not_expected'].includes(item.observed_status) ? 'st-' + item.observed_status : '';
      obsSpan.className = 'mono-status' + (obsCls ? ' ' + obsCls : '');
      obsSpan.textContent = String(item.observed_status ?? '—');
      tdObs.appendChild(obsSpan);
      if (isUnverifiable(item)) {
        const state = document.createElement('span');
        state.className = 'evidence-state';
        state.textContent = 'Unverifiable · raw unknown';
        tdObs.appendChild(state);
      }

      // Column 3: Finding — className strictly "finding <key>", textContent strictly label
      const tdFind = document.createElement('td');
      tdFind.setAttribute('data-label', 'Finding');
      tdFind.className = 'finding ' + key;
      const fnd = document.createElement('span');
      fnd.className = 'fnd' + (isException(key) ? ' ex' : '');
      const mark = document.createElement('i');
      mark.className = key;
      mark.setAttribute('aria-hidden', 'true');
      const lbl = document.createElement('span');
      lbl.textContent = fullFindingLabel(key);
      fnd.append(mark, lbl);
      tdFind.appendChild(fnd);

      // Column 4 (after the 4 contract columns): Notification from source CSV
      const tdNotif = document.createElement('td');
      tdNotif.className = 'col-notif';
      tdNotif.setAttribute('data-label', 'Notification');
      const local = localRowMap.get(String(item.event_id ?? '').trim());
      const rawNotif = local && local.notification_status ? local.notification_status : '—';
      const nb = notifBucket(rawNotif);
      if (nb === 'failed' || nb === 'unconfirmed') tdNotif.classList.add('bad');
      const nSpan = document.createElement('span');
      nSpan.className = 'notif-cell';
      nSpan.textContent = rawNotif;
      tdNotif.appendChild(nSpan);

      tr.append(tdEvent, tdExp, tdObs, tdFind, tdNotif);
      tr.addEventListener('click', () => { openInspector(item, btn, true); });
      tbody.appendChild(tr);
      currentPageButtons.push(btn);
    });

    $('table-empty').hidden = pageItems.length > 0;
    $('view-summary').textContent = total === 0
      ? '0 matching findings (of ' + auditResult.findings.length.toLocaleString('en-US') + ')'
      : 'Showing ' + (startIdx + 1).toLocaleString('en-US') + '–' + (startIdx + pageItems.length).toLocaleString('en-US') +
        ' of ' + total.toLocaleString('en-US') + ' matching · ' + auditResult.findings.length.toLocaleString('en-US') + ' audited';
    $('reset-filters').hidden = !(viewState.filter !== 'all' || viewState.search !== '' || viewState.sort !== 'original');
    $('page-info').textContent = 'Page ' + viewState.page + ' of ' + totalPages;
    $('page-prev').disabled = viewState.page <= 1;
    $('page-next').disabled = viewState.page >= totalPages;

    syncFilterControls();
    updateInspectorPosition();
  }

  function syncFilterControls() {
    document.querySelectorAll('#composition-legend [data-filter]').forEach((button) => {
      button.setAttribute('aria-pressed', button.getAttribute('data-filter') === viewState.filter ? 'true' : 'false');
    });
    document.querySelectorAll('#filter-chips .ftab').forEach((chip) => {
      const active = chip.getAttribute('data-filter') === viewState.filter;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const ms = $('mobile-filter-select');
    if (ms && ms.value !== viewState.filter) {
      const hasOpt = [...ms.options].some((o) => o.value === viewState.filter);
      ms.value = hasOpt ? viewState.filter : 'all';
    }
    document.querySelectorAll('.kpi-grid [data-kpi-filter]').forEach((el) => {
      const k = el.getAttribute('data-kpi-filter');
      const active = viewState.filter !== 'all' && k === viewState.filter;
      el.classList.toggle('is-active-filter', active);
    });
  }

  function syncUrlFilter() {
    try {
      const url = new URL(window.location.href);
      if (viewState.filter && viewState.filter !== 'all') url.searchParams.set('finding', viewState.filter);
      else url.searchParams.delete('finding');
      history.replaceState(null, '', url.toString());
    } catch (_) { /* ignore restricted history contexts */ }
  }

  function applyFilter(filterKey) {
    if (!auditResult) return;
    viewState.filter = VALID_FILTERS.includes(filterKey) ? filterKey : 'all';
    viewState.page = 1;
    syncUrlFilter();
    refreshFiltered();
    renderTable();
  }

  function resetFilters() {
    viewState.filter = 'all'; viewState.search = ''; viewState.sort = 'original'; viewState.page = 1;
    $('evidence-search').value = '';
    $('evidence-sort').value = 'original';
    syncUrlFilter();
    if (auditResult) { refreshFiltered(); renderTable(); }
  }

  // ---------- Evidence Inspector (docked on >=1024px, full-screen modal <1024px) ----------
  function isNarrowViewport() { return window.innerWidth < 1024; }

  function populateInspector(item) {
    selectedEventId = item.event_id;
    const key = safeKey(item.finding);
    $('inspector-title').textContent = String(item.event_id ?? '—');

    const stampWrap = $('inspector-stamp');
    stampWrap.replaceChildren();
    const stamp = document.createElement('span');
    stamp.className = 'fnd' + (isException(key) ? ' ex' : '');
    const mark = document.createElement('i');
    mark.className = key;
    mark.setAttribute('aria-hidden', 'true');
    const slbl = document.createElement('span');
    slbl.textContent = fullFindingLabel(key);
    stamp.append(mark, slbl);
    stampWrap.appendChild(stamp);

    $('inspector-expected').textContent = String(item.expected_status ?? '—');
    $('inspector-observed').textContent = String(item.observed_status ?? '—');
    $('inspector-observed-box').className = 'compare-box' + (key === 'missing' ? ' box-missing' : key === 'duplicate' ? ' box-duplicate' : '');
    $('inspector-meaning').textContent = metaFor(key).meaning;
    const evidenceState = $('inspector-evidence-state');
    evidenceState.hidden = !isUnverifiable(item);
    evidenceState.textContent = evidenceState.hidden ? '' : 'Unverifiable: raw observed_status = unknown supplies no delivery confirmation. The API finding, rule and normalised observed_status remain unchanged.';

    const local = localRowMap.get(String(item.event_id ?? '').trim());

    $('inspector-csv-line').textContent = local && local.__line ? ('line ' + local.__line + ' · local memory') : 'local memory';
    const rawHost = $('inspector-raw-line');
    rawHost.replaceChildren();
    const rawStr = local && local.__raw ? local.__raw : Object.keys(item).map((k) => String(item[k] ?? '')).join(',');
    const tokens = rawStr.split(',');
    tokens.forEach((t, i) => {
      if (i > 0) { rawHost.appendChild(document.createTextNode(',')); rawHost.appendChild(document.createElement('wbr')); }
      const s = document.createElement('span');
      s.className = 'tok';
      s.textContent = t;
      rawHost.appendChild(s);
    });

    const dlCsv = $('inspector-local-fields');
    dlCsv.replaceChildren();
    if (local && localHeaders.length) {
      localHeaders.forEach((h) => addKv(dlCsv, h, local[h] === '' ? '(blank)' : local[h]));
    } else {
      addKv(dlCsv, 'local CSV row', 'unavailable');
    }

    const dlApi = $('inspector-api-fields');
    dlApi.replaceChildren();
    addKv(dlApi, 'audit_id', String(auditResult ? auditResult.auditId : '—'));
    addKv(dlApi, 'event_id', String(item.event_id ?? '—'));
    addKv(dlApi, 'expected_status', String(item.expected_status ?? '—'));
    addKv(dlApi, 'observed_status', String(item.observed_status ?? '—'));
    if ('raw_observed_status' in item) addKv(dlApi, 'raw_observed_status', String(item.raw_observed_status));
    addKv(dlApi, 'finding', String(item.finding ?? '—'));
    if ('row_index' in item) addKv(dlApi, 'row_index', String(item.row_index));
    if ('rule_id' in item) addKv(dlApi, 'rule_id', String(item.rule_id));
    if ('duplicate_of' in item) addKv(dlApi, 'duplicate_of (API)', item.duplicate_of == null ? '(null)' : String(item.duplicate_of));
    if ('resolved_duplicate_of' in item) addKv(dlApi, 'resolved_duplicate_of', item.resolved_duplicate_of == null ? '(null)' : String(item.resolved_duplicate_of));
    if ('notification_status' in item) addKv(dlApi, 'notification_status (bucket)', String(item.notification_status));
    if (Array.isArray(item.flags)) addKv(dlApi, 'flags', item.flags.length ? item.flags.join(' | ') : '(none)');

    const apiObj = item;
    $('inspector-json').textContent = JSON.stringify(apiObj, null, 2);

    // Classification basis: derived from local CSV row by documented rules,
    // cross-checked with authoritative API finding.
    const ruleHost = $('inspector-rule');
    ruleHost.replaceChildren();
    const cls = classifyRow(local);
    const rn = document.createElement('span');
    rn.className = 'rn';
    const basisTitle = document.createElement('div');
    const ul = document.createElement('ul');
    ul.className = 'because';
    if (cls) {
      rn.textContent = 'RULE ' + cls.n + ' OF 6 · API FINDING: ' + String(item.finding);
      basisTitle.textContent = cls.title;
      cls.because.forEach((b) => { const li = document.createElement('li'); li.textContent = b; ul.appendChild(li); });
      if (cls.notif) {
        const li = document.createElement('li');
        li.textContent = 'notification bucket (derived): ' + cls.notif;
        ul.appendChild(li);
      }
          } else {
      rn.textContent = 'API FINDING: ' + String(item.finding);
      basisTitle.textContent = fullFindingLabel(key);
      const li = document.createElement('li');
      li.textContent = 'Local CSV row unavailable; finding is taken from the API response.';
      ul.appendChild(li);
    }
    ruleHost.append(rn, basisTitle, ul);

    let boundary = metaFor(key).boundary;
    if (key === 'missing' && isUnverifiable(item)) {
      boundary = 'Raw CSV value for observed_status is “unknown”; the API normalised it to “missing”. This states that delivery was not observed in the export — it never proves non-delivery.';
    }
    $('inspector-boundary').textContent = boundary;
    updateInspectorPosition();
  }

  function addKv(dl, term, value) {
    const wrap = document.createElement('div');
    wrap.className = 'kv-item';
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    wrap.append(dt, dd);
    dl.appendChild(wrap);
  }

  function syncGridAndOverlay() {
    const open = !$('inspector').hidden;
    const narrow = isNarrowViewport();
    $('records-grid').classList.toggle('docked', open && !narrow);
    $('records-grid').classList.toggle('closed', !(open && !narrow));
    $('inspector').setAttribute('aria-modal', open && narrow ? 'true' : 'false');
    $('inspector-backdrop').hidden = true; // full-screen mobile sheet is opaque; desktop is docked non-modal
    if (open && narrow) document.body.classList.add('overlay-open');
    else if ($('method-modal').hidden) document.body.classList.remove('overlay-open');
  }

  function openInspector(item, triggerBtn, focusClose) {
    if (!$('inspector').hidden) {
      // Already open: keep original saved scroll position
    } else {
      savedScrollY = window.scrollY;
    }
    $('inspector').hidden = false;
    populateInspector(item);
    if (triggerBtn) lastTriggerBtn = triggerBtn;
    $('inspector-body').scrollTop = 0;
    syncGridAndOverlay();
    highlightSelectedRow();
    if (focusClose || isNarrowViewport()) {
      try { $('inspector-close').focus({ preventScroll: true }); } catch (_) { /* noop */ }
    }
  }

  function resolveTriggerFocus() {
    if (lastTriggerBtn && lastTriggerBtn.matches('[data-sample-inspect]')) return lastTriggerBtn;
    if (selectedEventId !== null) {
      for (let i = 0; i < currentPageItems.length; i++) {
        if (currentPageItems[i] && currentPageItems[i].event_id === selectedEventId && currentPageButtons[i] && currentPageButtons[i].isConnected) {
          lastTriggerBtn = currentPageButtons[i];
          return lastTriggerBtn;
        }
      }
    }
    if (lastTriggerBtn && lastTriggerBtn.isConnected) return lastTriggerBtn;
    return $('evidence-search');
  }

  function closeInspector(restoreFocus) {
    const wasOpen = !$('inspector').hidden;
    if (!wasOpen) return;
    const target = restoreFocus ? resolveTriggerFocus() : null;
    const selId = selectedEventId;
    $('inspector').hidden = true;
    $('inspector-backdrop').hidden = true;
    selectedEventId = null;
    if ($('method-modal').hidden) document.body.classList.remove('overlay-open');
    $('records-grid').classList.remove('docked');
    $('records-grid').classList.add('closed');
    highlightSelectedRow();
    void selId;
    if (target) {
      try { target.focus({ preventScroll: true }); } catch (_) { /* noop */ }
      if (wasOpen && typeof savedScrollY === 'number') window.scrollTo(0, savedScrollY);
    }
  }

  function highlightSelectedRow() {
    document.querySelectorAll('#finding-rows tr').forEach((tr, idx) => {
      const item = currentPageItems[idx];
      tr.classList.toggle('is-selected', Boolean(item && selectedEventId !== null && item.event_id === selectedEventId));
    });
  }

  function updateInspectorPosition() {
    if ($('inspector').hidden || selectedEventId === null) return;
    const idx = filteredCache.findIndex((f) => f.event_id === selectedEventId);
    $('inspector-position').textContent = idx >= 0 ? (idx + 1) + ' of ' + filteredCache.length : 'filtered out';
    $('inspector-prev').disabled = idx <= 0;
    $('inspector-next').disabled = idx === -1 || idx >= filteredCache.length - 1;
  }

  function selectByIndex(idx, keepFocusMode) {
    if (idx < 0 || idx >= filteredCache.length) return;
    const targetItem = filteredCache[idx];
    const targetPage = Math.floor(idx / viewState.pageSize) + 1;
    const wasOpen = !$('inspector').hidden;
    if (targetPage !== viewState.page) {
      viewState.page = targetPage;
      renderTable();
    }
    if (wasOpen) {
      populateInspector(targetItem);
      highlightSelectedRow();
      if (!keepFocusMode) $('inspector-body').scrollTop = 0;
    } else {
      const btn = currentPageButtons[idx - (viewState.page - 1) * viewState.pageSize] || null;
      openInspector(targetItem, btn, false);
    }
  }

  function stepInspector(delta, moveDomFocus) {
    if (!auditResult || filteredCache.length === 0) return;
    let idx = filteredCache.findIndex((f) => f.event_id === selectedEventId);
    if (idx === -1) idx = delta > 0 ? -1 : 0;
    const nextIdx = Math.max(0, Math.min(filteredCache.length - 1, idx + delta));
    if (nextIdx === idx && $('inspector').hidden === false) return;
    selectByIndex(nextIdx, false);
    if (moveDomFocus) {
      const btn = currentPageButtons[nextIdx - (viewState.page - 1) * viewState.pageSize];
      if (btn) try { btn.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  function jumpToFirstException() {
    if (!auditResult) return;
    let idx = filteredCache.findIndex((f) => isException(safeKey(f.finding)));
    if (idx < 0 && (viewState.filter !== 'all' || viewState.search !== '')) {
      resetFilters();
      idx = filteredCache.findIndex((f) => isException(safeKey(f.finding)));
    }
    if (idx < 0) return;
    const targetItem = filteredCache[idx];
    const targetPage = Math.floor(idx / viewState.pageSize) + 1;
    if (targetPage !== viewState.page) { viewState.page = targetPage; renderTable(); }
    const btn = currentPageButtons[idx - (viewState.page - 1) * viewState.pageSize] || null;
    openInspector(targetItem, btn, true);
    if (!isNarrowViewport()) {
      const tr = btn ? btn.closest('tr') : null;
      if (tr) tr.scrollIntoView({ block: 'nearest' });
    }
  }

  function scrollInspectorTo(sectionId) {
    const body = $('inspector-body');
    const target = $(sectionId);
    if (!target) return;
    const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 8;
    body.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  }

  // ---------- Copy helpers ----------
  async function copyText(text, btn, label) {
    if (!text) return;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.className = 'sr-only';
        document.body.appendChild(ta);
        try {
          ta.select();
          copied = document.execCommand('copy');
        } finally {
          ta.remove();
          btn.focus({ preventScroll: true });
        }
      }
    } catch (_) { copied = false; }
    const original = label || btn.textContent;
    const snippet = btn.dataset.copyTarget && $(btn.dataset.copyTarget);
    if (!copied && snippet) window.getSelection().selectAllChildren(snippet);
    btn.textContent = copied ? 'Copied' : (snippet ? 'Copy selection' : 'Select');
    window.setTimeout(() => { btn.textContent = original; }, 1600);
  }

  // ---------- Method & rules modal ----------
  function setMethodTab(tab) {
    methodLastTab = ['rules', 'limits', 'privacy'].includes(tab) ? tab : 'rules';
    document.querySelectorAll('.mtab').forEach((b) => {
      const active = b.getAttribute('data-mtab') === methodLastTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.setAttribute('tabindex', active ? '0' : '-1');
    });
    ['rules', 'limits', 'privacy'].forEach((key) => {
      $('mpanel-' + key).hidden = key !== methodLastTab;
    });
  }

  function openMethodModal(tab) {
    methodLastTrigger = document.activeElement;
    setMethodTab(tab || 'rules');
    $('method-modal').hidden = false;
    $('method-backdrop').hidden = false;
    document.body.classList.add('overlay-open');
    try { $('method-close').focus({ preventScroll: true }); } catch (_) { /* noop */ }
  }

  function closeMethodModal() {
    const wasOpen = !$('method-modal').hidden;
    $('method-modal').hidden = true;
    $('method-backdrop').hidden = true;
    document.body.classList.toggle('overlay-open', !$('inspector').hidden && isNarrowViewport());
    if (wasOpen && methodLastTrigger && methodLastTrigger.isConnected) {
      try { methodLastTrigger.focus({ preventScroll: true }); } catch (_) { /* noop */ }
    }
  }

  function trapFocusIn(container, event) {
    const focusables = [...container.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')]
      .filter((el) => el.getClientRects().length > 0 && !el.closest('[hidden]'));
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !container.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---------- Export & session (filtered set, CSV-injection safe) ----------
  // Plain-language hand-over text and a record of what was (and was not)
  // checked. Counts and hashes only: no event IDs, cell values or file name.
  function buildSummaryText(result, findings = result.findings) {
    const counts = primaryCounts(findings), n = findings.length;
    const lines = [
      'Lead outcome audit ' + result.auditId,
      'Selected view: ' + n + ' of ' + result.findings.length + ' audited rows (matches filtered CSV; all matching pages).',
      'Primary classification (exclusive total): ' + n,
      ...FINDING_ORDER.map(k => primaryFindingLabel(k) + ': ' + counts[k]),
      'Overlapping observations (do not add to the exclusive total):',
      'Delivery observed: ' + findings.filter(f => matchesFilter(f, 'received')).length,
      'Delivery expected but not observed: ' + counts.missing,
      'Marked as duplicate: ' + counts.duplicate,
      'Rows with a failed or unconfirmed notification: ' + findings.filter(rowHasNotificationIssue).length,
      'Unverifiable delivery (raw unknown; overlaps primary findings): ' + findings.filter(isUnverifiable).length
    ];
    lines.push('Unknown means insufficient delivery evidence; declared missing is kept distinct. Legacy records without raw status may not expose this distinction.');
    lines.push('Two receipts show multiple events; meaning unresolved. Event type / attempt ID / outcome / correlation ID are needed; receipts alone do not establish two writes or a duplicate.');
    lines.push('This describes the supplied CSV only. It did not query the CRM, and export completeness is not verified. Evidence JSON and manifest cover the full audit.');
    if (result.resultSha256) lines.push('Full audit result_sha256 (not a hash of this selected view): ' + result.resultSha256);
    return lines.join('\n');
  }

  function buildManifest(result, isSample) {
    return {
      audit_id: result.auditId,
      synthetic_sample: Boolean(isSample),
      completed_at_utc: result.completedAt.toISOString(),
      input_sha256: result.inputSha256,
      result_sha256: result.resultSha256,
      engine_version: result.engineVersion,
      rules_version: result.rulesVersion,
      evidence_schema_version: result.evidenceSchemaVersion,
      row_count: result.findings.length,
      summary: result.summary,
      to_be_completed_by_you: {
        export_window_start: null,
        export_window_end: null,
        export_timezone: null,
        export_filters: null,
        pagination_complete: null
      },
      not_verified: ['export completeness', 'CRM state', 'notification receipt'],
      reminder: 'Automation platforms keep run history for a limited time. Keep the source exports and this CSV.'
    };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportFilteredCsv() {
    if (!auditResult || filteredCache.length === 0) return;
    const escapeCell = (value) => {
      let s = String(value ?? '');
      if (/^[=+\-@]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    // First 4 columns keep the original order; the remaining columns preserve
    // the evidence needed to explain and re-verify each row outside this tab.
    const headers = [
      'event_id', 'expected_status', 'observed_status', 'finding',
      'rule_id', 'row_index', 'duplicate_of', 'resolved_duplicate_of',
      'notification_status', 'event_time', 'flags', 'source_csv_line',
      'audit_id', 'input_sha256', 'result_sha256', 'raw_observed_status'
    ];
    const lines = [headers.map(escapeCell).join(',')];
    filteredCache.forEach((f) => {
      const id = String(f.event_id ?? '').trim();
      const local = localRowMap.get(id);
      const legacyRule = RULE_KEY_ORDER.indexOf(f.finding) + 1;
      const ruleId = (typeof f.rule_id === 'number') ? f.rule_id : (legacyRule || '');
      const rowIndex = (typeof f.row_index === 'number') ? f.row_index : (ordinalByEventId.get(id) || '');
      const dupOf = (f.duplicate_of !== undefined && f.duplicate_of !== null)
        ? f.duplicate_of
        : (local && local.duplicate_of ? local.duplicate_of : '');
      const notifRaw = local && local.notification_status !== undefined
        ? local.notification_status
        : (f.notification_status ?? '');
      const evTime = local && local.event_time !== undefined ? local.event_time : (f.event_time ?? '');
      lines.push([
        f.event_id, f.expected_status, f.observed_status, f.finding,
        ruleId, rowIndex, dupOf, (f.resolved_duplicate_of ?? ''),
        notifRaw, evTime, Array.isArray(f.flags) ? f.flags.join('|') : '',
        (local && local.__line) ? local.__line : '',
        auditResult.auditId, auditResult.inputSha256 || '', auditResult.resultSha256 || '',
        f.raw_observed_status ?? (local && local.observed_status ? local.observed_status.toLowerCase() : '')
      ].map(escapeCell).join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, 'totame-findings-' + String(auditResult.auditId).replace(/[^a-zA-Z0-9_-]/g, '') + '.csv');
  }

  // Exports the exact canonical API response fields (unmodified findings order
  // and values) so result_sha256 stays verifiable via CLI verify. On a legacy
  // v1.0 API response (no server hashes), export the exact legacy envelope
  // without injecting partial hash metadata, so CLI verify with --csv passes
  // cleanly via offline replay verification.
  function exportEvidenceJson() {
    if (!auditResult) return;
    const payload = {
      audit_id: auditResult.auditId,
      summary: auditResult.summary,
      findings: auditResult.findings
    };
    if (auditResult.resultSha256) {
      payload.input_sha256 = auditResult.inputSha256;
      payload.result_sha256 = auditResult.resultSha256;
    }
    if (auditResult.engineVersion) payload.engine_version = auditResult.engineVersion;
    if (auditResult.rulesVersion) payload.rules_version = auditResult.rulesVersion;
    if (auditResult.evidenceSchemaVersion) payload.evidence_schema_version = auditResult.evidenceSchemaVersion;
    if (auditResult.duplicateIntegrity) payload.duplicate_integrity = auditResult.duplicateIntegrity;
    if (auditResult.duplicateTimeChecks) payload.duplicate_time_checks = auditResult.duplicateTimeChecks;
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
    downloadBlob(blob, 'totame-evidence-' + String(auditResult.auditId).replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
  }

  function clearSession() {
    cancelPendingSample();
    if (activeController) {
      ++runSeq; // invalidate in-flight handlers immediately
      abortCause = 'user';
      activeController.abort();
      activeController = null;
      stopProgressUi();
    }
    ++fileReadToken;
    clearRetryCountdown();
    fileInput.value = '';
    selectedFile = null;
    selectedIsSample = false;
    validated = false;
    localHeaders = [];
    localRowMap = new Map();
    $('file-row').hidden = true;
    $('file-row').classList.remove('file-invalid');
    expandIntake();
    closeInspector(false);
    hideBanner();
    clearResults();
    start.textContent = 'Start read-only audit →';
    start.disabled = true;
    $('rerun-audit').disabled = false;
    $('error-retry').disabled = true;
    setValidation('File checks run locally before upload.', 'neutral');
    setChip('idle', 'Ready');
    $('completed-time').textContent = 'No audit completed in this session';
    if ($('sample-guide')) $('sample-guide').hidden = true;
    clearFindingParamFromUrl();
    updateRetryButtonsState();
    focusAndReveal($('choose-file'), $('intake-panel'));
  }

  // ---------- Wiring ----------
  $('choose-file').addEventListener('click', (event) => { event.stopPropagation(); if (!activeController) fileInput.click(); });
  drop.addEventListener('click', (event) => { if (!event.target.closest('button, a') && !activeController) fileInput.click(); });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
    fileInput.value = ''; // allow re-selecting the same filename after editing or a failed run
    setFile(f);
  });
  $('remove-file').addEventListener('click', (event) => {
    event.stopPropagation();
    fileInput.value = '';
    setFile(null);
    focusAndReveal($('choose-file'), $('intake-panel'));
  });

  ['dragenter', 'dragover'].forEach((type) => {
    drop.addEventListener(type, (event) => {
      event.preventDefault(); event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      drop.classList.add('drag');
    });
  });
  drop.addEventListener('dragleave', (event) => {
    if (event.relatedTarget && drop.contains(event.relatedTarget)) return;
    drop.classList.remove('drag');
  });
  drop.addEventListener('drop', (event) => {
    event.preventDefault(); event.stopPropagation();
    drop.classList.remove('drag');
    if (activeController) return;
    const files = event.dataTransfer ? event.dataTransfer.files : null;
    fileInput.value = '';
    setFile(files && files.length ? files[0] : null);
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  for (const id of ['start-audit', 'rerun-audit', 'error-retry']) {
    $(id).addEventListener('click', (event) => runAudit(event.currentTarget));
  }
  $('error-dismiss').addEventListener('click', hideBanner);
  $('clear-session').addEventListener('click', clearSession);
  $('cancel-audit').addEventListener('click', () => {
    if (!activeController) return;
    abortCause = 'user';
    activeController.abort();
  });
  $('change-file').addEventListener('click', () => {
    expandIntake();
    try { $('choose-file').focus({ preventScroll: true }); } catch (_) {}
    $('intake-panel').scrollIntoView({ behavior: 'auto', block: 'start' });
  });

  function copyCurrentAuditId() {
    const id = $('audit-id').textContent;
    if (!id || id === 'PENDING') return;
    copyText(id, $('copy-audit-id'), 'Copy ID');
  }
  $('copy-audit-id').addEventListener('click', copyCurrentAuditId);

  $('filter-chips').addEventListener('click', (event) => {
    const chip = event.target.closest('.ftab');
    if (chip) applyFilter(chip.getAttribute('data-filter'));
  });
  $('mobile-filter-select').addEventListener('change', (event) => applyFilter(event.target.value));

  document.querySelector('.kpi-grid').addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-kpi-filter]');
    if (!trigger) return;
    // Clicking an active filter toggles back to All (A+ quick-facet ergonomics)
    const k = trigger.getAttribute('data-kpi-filter');
    if (k === viewState.filter && k !== 'all') applyFilter('all');
    else applyFilter(k);
  });

  $('evidence-search').addEventListener('input', (event) => {
    const value = event.target.value;
    if (searchDebounce !== null) window.clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(() => {
      viewState.search = value;
      viewState.page = 1;
      if (auditResult) { refreshFiltered(); renderTable(); }
    }, 120);
  });
  $('evidence-sort').addEventListener('change', (event) => {
    viewState.sort = event.target.value;
    viewState.page = 1;
    if (auditResult) { refreshFiltered(); renderTable(); }
  });
  $('page-size').addEventListener('change', (event) => {
    const size = parseInt(event.target.value, 10);
    if (size > 0) { viewState.pageSize = size; viewState.page = 1; renderTable(); }
  });
  $('reset-filters').addEventListener('click', resetFilters);
  $('empty-reset').addEventListener('click', resetFilters);
  $('page-prev').addEventListener('click', () => { viewState.page -= 1; renderTable(); });
  $('page-next').addEventListener('click', () => { viewState.page += 1; renderTable(); });
  $('first-exception').addEventListener('click', jumpToFirstException);
  $('export-findings').addEventListener('click', exportFilteredCsv);
  $('export-evidence-json').addEventListener('click', exportEvidenceJson);
  $('copy-summary').addEventListener('click', () => {
    if (auditResult) copyText(buildSummaryText(auditResult, filteredCache), $('copy-summary'), 'Copy view summary');
  });
  $('export-manifest').addEventListener('click', () => {
    if (!auditResult) return;
    const json = JSON.stringify(buildManifest(auditResult, selectedIsSample), null, 2);
    downloadBlob(new Blob([json], { type: 'application/json' }), 'totame-evidence-manifest-' + auditResult.auditId + '.json');
  });
  $('copy-input-sha').addEventListener('click', (e) => {
    copyText(auditResult && auditResult.inputSha256 ? auditResult.inputSha256 : '', e.currentTarget, 'Copy input hash');
  });

  // Keyboard navigation within table rows via ArrowUp / ArrowDown
  $('finding-rows').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const idx = currentPageButtons.indexOf(document.activeElement);
    if (idx === -1) return;
    event.preventDefault();
    const next = idx + (event.key === 'ArrowDown' ? 1 : -1);
    if (next >= 0 && next < currentPageButtons.length) currentPageButtons[next].focus();
  });

  $('inspector-close').addEventListener('click', () => closeInspector(true));
  $('inspector-foot-close').addEventListener('click', () => closeInspector(true));
  $('inspector-backdrop').addEventListener('click', () => closeInspector(true));
  $('inspector-prev').addEventListener('click', () => stepInspector(-1));
  $('inspector-next').addEventListener('click', () => stepInspector(1));
  document.querySelectorAll('.inspector-jump [data-scroll-to]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      scrollInspectorTo(link.getAttribute('data-scroll-to'));
    });
  });
  $('copy-event-id-btn').addEventListener('click', (e) => copyText(String(selectedEventId ?? ''), e.currentTarget, 'Copy event id'));
  $('copy-event-json').addEventListener('click', (e) => copyText($('inspector-json').textContent, e.currentTarget, 'Copy JSON'));

  $('open-method-top').addEventListener('click', () => openMethodModal('rules'));
  document.querySelectorAll('[data-open-method]').forEach((btn) => {
    btn.addEventListener('click', () => openMethodModal(btn.getAttribute('data-open-method') || 'rules'));
  });
  $('method-close').addEventListener('click', closeMethodModal);
  $('method-backdrop').addEventListener('click', closeMethodModal);
  document.querySelectorAll('.mtab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => setMethodTab(tabBtn.getAttribute('data-mtab')));
  });
  $('method-modal').querySelector('.method-tabs').addEventListener('keydown', (event) => {
    const tabs = ['rules', 'limits', 'privacy'];
    let idx = tabs.indexOf(methodLastTab);
    if (event.key === 'ArrowRight') idx = (idx + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') idx = (idx - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') idx = 0;
    else if (event.key === 'End') idx = tabs.length - 1;
    else return;
    event.preventDefault();
    setMethodTab(tabs[idx]);
    document.querySelector('.mtab[data-mtab="' + tabs[idx] + '"]').focus();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('method-modal').hidden) { event.preventDefault(); closeMethodModal(); return; }
      if (!$('inspector').hidden) { event.preventDefault(); closeInspector(true); return; }
      const tag0 = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag0 === 'input' || tag0 === 'select') document.activeElement.blur();
      return;
    }
    if (event.key === 'Tab') {
      if (!$('method-modal').hidden) trapFocusIn($('method-modal'), event);
      else if (!$('inspector').hidden && isNarrowViewport()) trapFocusIn($('inspector'), event);
      return;
    }

    const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (document.activeElement && document.activeElement.isContentEditable);
    if (event.ctrlKey || event.metaKey || event.altKey || !$('method-modal').hidden) return;

    if (event.key === '/' && !typing && $('inspector').hidden && !$('results').hidden) {
      event.preventDefault();
      try { $('evidence-search').focus({ preventScroll: false }); } catch (_) {}
      return;
    }
    if (typing || !auditResult || $('results').hidden) return;

    if (event.key === 'j') { event.preventDefault(); stepInspector(1, false); }
    else if (event.key === 'k') { event.preventDefault(); stepInspector(-1, false); }
    else if (event.key === 'f') { event.preventDefault(); jumpToFirstException(); }
    else if (event.key === '0') { applyFilter('all'); }
    else if (event.key >= '1' && event.key <= '6') {
      applyFilter(primaryFilter(RULE_KEY_ORDER[parseInt(event.key, 10) - 1]));
    }
  });

  window.addEventListener('resize', () => {
    if (!$('inspector').hidden) syncGridAndOverlay();
  }, { passive: true });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => { if (auditResult) renderMatrix(); }, 150);
  }, { passive: true });

  // ---------- Sample trial, clean filter URL & feedback hand-off ----------
  function clearFindingParamFromUrl() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('finding')) return;
      url.searchParams.delete('finding');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (_) { /* ignore restricted history contexts */ }
  }

  function cancelPendingSample() {
    if (!pendingSample) return;
    pendingSample.abort();
    pendingSample = null;
    updateRetryButtonsState();
  }

  async function runSampleAudit(event) {
    if (activeController || pendingSample) return;
    const trigger = event && event.currentTarget;
    const progressFocus = typeof $ === 'function' ? $('validation') : null;
    if (trigger && progressFocus && document.activeElement === trigger) {
      progressFocus.focus({ preventScroll: true });
    }
    const request = new AbortController();
    pendingSample = request;
    updateRetryButtonsState();
    setValidation('Loading built-in synthetic sample CSV…', 'neutral');
    try {
      const response = await fetch('/app/sample-audit.csv', {
        method: 'GET',
        headers: { 'Accept': 'text/csv' },
        credentials: 'omit',
        cache: 'no-store',
        signal: request.signal
      });
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error('Could not load the sample CSV from this site (HTTP ' + response.status + ').');
      const buffer = await response.arrayBuffer();
      if (request.signal.aborted) return;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
      const sampleFile = new File([text], 'totame-synthetic-sample.csv', { type: 'text/csv' });
      await setFile(sampleFile, { isSample: true });
      if (request.signal.aborted) return;
      if (validated && selectedIsSample && selectedFile === sampleFile) {
        pendingSample = null;
        runAudit(trigger ? progressFocus : undefined);
      } else {
        setValidation('The built-in sample failed local validation. Please download it and check your browser, or choose your own CSV.', 'error');
      }
    } catch (err) {
      if (request.signal.aborted) return;
      const msg = (err && err.name === 'EncodingError')
        ? 'The sample CSV could not be decoded as UTF-8.'
        : ((err && err.message) ? err.message : 'The sample CSV could not be loaded. Check your connection and try again.');
      setValidation(msg + ' You can retry the sample or choose your own file.', 'error');
      setChip('error', 'Sample load failed');
      focusAndReveal($('intake-panel'), $('intake-panel'));
    } finally {
      // A cancelled request may settle after a newer sample has started.
      if (pendingSample === request) {
        pendingSample = null;
        updateRetryButtonsState();
      }
    }
  }

  // Builds a mailto: containing ONLY aggregate counts, source type and the random
  // correlation audit_id. Never includes file names, event IDs or CSV cell values.
  function buildFeedbackMailto() {
    if (!auditResult) return '/contact/#feedback';
    const s = auditResult.summary || {};
    const total = auditResult.findings.length;
    const summaryLine = [
      total.toLocaleString('en-US') + ' rows audited',
      'received ' + Number(s.received ?? 0),
      'not observed ' + Number(s.missing ?? 0),
      'duplicates ' + Number(s.duplicates ?? 0),
      'notification issues ' + Number(s.notification_issues ?? 0)
    ].join(' · ');
    const lines = [
      'TOTAME Lead Outcome Audit — feedback',
      '',
      'Workspace: https://totame.com/app/',
      'Source type: ' + (selectedIsSample ? 'Built-in synthetic sample' : 'User-supplied anonymised CSV'),
      'Audit ID (per-response reference only; not stored by the API): ' + auditResult.auditId,
      'Aggregate summary: ' + summaryLine,
      '',
      'Privacy note: please do not paste e-mail addresses, phone numbers or raw lead rows.',
      'What I expected:',
      '',
      'What I observed instead:'
    ];
    return 'mailto:hello@totame.com?subject=' + encodeURIComponent('[Feedback] Lead Outcome Audit') +
      '&body=' + encodeURIComponent(lines.join('\n'));
  }

  $('run-sample').addEventListener('click', runSampleAudit);
  function openRecipe() {
    if (window.location.hash === '#automation') $('automation').open = true;
    if (window.location.hash === '#mcp-setup') $('mcp-setup').closest('details').open = true;
  }
  window.addEventListener('hashchange', openRecipe);
  openRecipe();
  $('next-upload-own').addEventListener('click', () => { $('change-file').click(); });
  $('feedback-audit').addEventListener('click', (event) => {
    event.currentTarget.setAttribute('href', buildFeedbackMailto());
  });

  // Deep link /app/?sample=1 from Products or external shares runs the synthetic
  // sample once, then removes the trigger parameter so refresh never auto-submits.
  (function autoStartSampleFromUrl() {
    let requested = false;
    try { requested = new URLSearchParams(window.location.search).get('sample') === '1'; } catch (_) {}
    if (!requested || sampleAutoStarted) return;
    sampleAutoStarted = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('sample');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (_) {}
    const token = fileReadToken;
    window.setTimeout(() => { if (token === fileReadToken) runSampleAudit(); }, 0);
  }());

  // ---------- Actionable error guidance (code -> numbered next steps + matching rules tab) ----------
  function renderErrorGuidance(code, status, detailText) {
    const box = $('error-guidance');
    const list = $('error-steps');
    const refBtn = $('error-open-rules');
    if (!box || !list || !refBtn) return;
    let steps = [];
    let tab = 'rules';
    let tabLabel = 'CSV format & rules';

    if (code === 'personal_data_detected') {
      tab = 'privacy'; tabLabel = 'Privacy & allowed data';
      steps = [
        'Remove e-mail addresses, phone numbers or personal identifiers from the column named in the message (values are never echoed).',
        'Use short random IDs or UUIDs in event_id and duplicate_of.',
        'The API rejected this upload. Select the cleaned file below and run the audit again.'
      ];
    } else if (code === 'credential_detected') {
      tab = 'privacy'; tabLabel = 'Privacy & security';
      steps = [
        'Remove API keys, tokens or secret-looking strings from the column named above.',
        'Replace long identifiers with random short IDs such as evt_001 (UUIDs are allowed).',
        'Re-select the cleaned file and run a new audit.'
      ];
    } else if (code === 'invalid_value') {
      tab = 'rules'; tabLabel = 'Value rules';
      steps = [
        'Check the column named in the message against its allowed values — statuses are trimmed and case-insensitive, but tokens must be exact.',
        'In your spreadsheet, filter that column to spot non-standard labels (spaces, extra values or typos).',
        'Choose the corrected CSV file and run again; local validation now flags value errors before upload.'
      ];
    } else if (['invalid_csv', 'missing_columns', 'unexpected_columns', 'no_events', 'empty_file', 'invalid_encoding'].includes(code)) {
      tab = 'rules'; tabLabel = 'CSV format rules';
      if (code === 'invalid_csv' && /line length/i.test(String(detailText || ''))) {
        steps = [
          'A physical line exceeds 8,192 characters (counting the line break). This usually comes from missing newlines between records, runaway spaces, or a quote merging many rows into one line.',
          'Check line endings and quotes in a text editor so each event record sits on its own line with properly closed quotes.',
          'Re-export clean UTF-8 CSV with only the 6 allowed columns and select the corrected file.'
        ];
      } else if (code === 'unexpected_columns') {
        steps = [
          'Keep only the 6 allowed columns: event_id, expected_status, observed_status, duplicate_of, notification_status, event_time.',
          'Delete extra CRM export columns (names, e-mails, notes) — the API rejects unsupported columns without listing their names.',
          'Download the 2-row template below to compare exact header spelling and order.'
        ];
      } else {
        steps = [
          'Export as plain UTF-8 CSV with comma delimiters and properly quoted text fields.',
          'Include event_id, expected_status and observed_status as exact header names, and at least one event row.',
          'Compare with the downloadable template and select the file again.'
        ];
      }
    } else if (status === 413 || code === 'file_too_large' || code === 'too_many_events') {
      tab = 'limits'; tabLabel = 'File & row limits';
      steps = [
        'Reduce each CSV to at most 10,000 event rows and 5 MB (limits apply to both the API and the local engine).',
        'Split by date range or source form into separate files and run each audit individually.',
        'Export each result before starting the next batch so evidence is not lost.'
      ];
    } else if (status === 429 || code === 'rate_limited') {
      tab = 'limits'; tabLabel = 'Rate limits';
      steps = [
        'Wait for the countdown above — Start and Retry buttons unlock automatically when the window expires.',
        'Close any duplicate tabs submitting from the same network IP (public limit: 12 audits/minute).',
        'For recurring batches, use the local CLI with --local (in Developer tools below) so runs never consume shared quota.'
      ];
    } else if (status === 503 || status === 502 || status === 504 || status === 500) {
      tab = 'limits'; tabLabel = 'Service limits';
      steps = [
        'This is a service-side or gateway condition, not a verdict on your CSV data.',
        'Retry when the button is enabled — your selected file is still held only in this tab’s memory.',
        'Nothing from a failed request was stored on the server.'
      ];
    } else if (code === 'network_error') {
      tab = 'limits'; tabLabel = 'Endpoint & CORS limits';
      steps = [
        'Check your internet connection and re-run — audits are read-only and safe to retry.',
        'If this is a local preview (for example http://127.0.0.1), the browser blocks reading production API responses unless the page origin is https://totame.com.',
        'Use Developer tools below to call the API with curl/CLI or run the offline engine locally.'
      ];
    } else if (status === 408 || code === 'request_timeout') {
      tab = 'limits'; tabLabel = 'Timeout limits';
      steps = [
        'The server closed the upload at its 20-second total body-read deadline; no result was produced.',
        'Retry on a more stable connection, or split a large file into smaller batches (still ≤10,000 rows and ≤5 MB each).',
        'Browser timeout is 22 seconds and is cancellable via Cancel; nothing from a timed-out upload is stored.'
      ];
    } else if (code === 'client_timeout') {
      tab = 'limits'; tabLabel = 'Timeout limits';
      steps = [
        'No result was confirmed for this request; do not treat any previous summary as current.',
        'Try a smaller file first (for example ≤1,000 rows) to verify connectivity, then scale up.',
        'Re-running is read-only and side-effect free.'
      ];
    } else {
      steps = [
        'Review the message and code shown above against the documented CSV format and service limits.',
        'Re-select your file after correcting the named field, or download the clean template to compare.',
        'If the problem persists, use Send feedback with result summary — never attach personal data.'
      ];
    }

    list.replaceChildren();
    steps.forEach((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      list.appendChild(li);
    });
    refBtn.setAttribute('data-open-method', tab);
    refBtn.textContent = tabLabel;
    box.hidden = false;
  }

  // ---------- Guided synthetic sample -> real evidence inspector ----------
  function openSampleEvidence(trigger) {
    const eventId = trigger.dataset.sampleInspect;
    if (!auditResult || !selectedIsSample) return;
    resetFilters();
    const idx = filteredCache.findIndex((f) => String(f.event_id) === String(eventId));
    if (idx < 0) return;
    selectByIndex(idx, false);
    lastTriggerBtn = trigger;
    if (!isNarrowViewport()) {
      $('inspector-close').focus({ preventScroll: true });
      const insp = $('inspector');
      if (insp && !insp.hidden) {
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        insp.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      }
    }
  }

  document.querySelectorAll('[data-sample-inspect]').forEach((btn) => {
    btn.addEventListener('click', () => openSampleEvidence(btn));
  });

  // Copy snippets reusing existing clipboard helper (no network calls)
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    const label = btn.textContent.trim();
    btn.addEventListener('click', () => {
      const target = $(btn.getAttribute('data-copy-target'));
      if (target) copyText(target.textContent, btn, label);
    });
  });

  // Keep the chart, browser chrome and logo in sync when the site changes theme.
  (function watchThemeLogoSrc() {
    if (!window.MutationObserver) return;
    const ensure = () => {
      updateThemeMeta();
      if (auditResult) renderMatrix();
      const dark = currentTheme() === 'dark';
      const img = document.querySelector(dark ? '.mast .logo-dark' : '.mast .logo-light');
      if (img && img.dataset.src && !img.getAttribute('src')) img.setAttribute('src', img.dataset.src);
    };
    new MutationObserver(ensure).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }());

  // Read-only harness hook for non-invasive QA assertions (no state mutation APIs)
  Object.defineProperty(window, '__totameAudit', {
    value: {
      version: 'aplus-1.0',
      // Pure, side-effect-free local CSV check for differential QA tests.
      validateCsvText: (text) => {
        const r = inspectCsv(String(text));
        return { ok: Boolean(r.ok), message: r.ok ? '' : String(r.message || '') };
      },
      getState: () => ({
        theme: currentTheme(),
        hasFile: Boolean(selectedFile), validated,
        running: Boolean(activeController),
        auditId: auditResult ? auditResult.auditId : null,
        resultCount: auditResult ? auditResult.findings.length : 0,
        filteredCount: filteredCache.length,
        view: { ...viewState },
        selectedEventId,
        retryHoldSeconds: isRetryCountdownActive() ? Math.max(0, Math.ceil((retryDeadline - Date.now()) / 1000)) : 0
      })
    },
    writable: false
  });
})();
