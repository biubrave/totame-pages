/* Shared by the home page and workspace. No network or storage access. */
const TotameCsv = (() => {
  'use strict';

  const MAX_FILE_BYTES = 5 * 1024 * 1024;
  const MAX_ROWS = 10000;
  const MAX_LINE_CHARS = 8192;
  const REQUIRED = ['event_id', 'expected_status', 'observed_status'];
  const ALLOWED = [...REQUIRED, 'duplicate_of', 'notification_status', 'event_time'];
  const EXPECTED_VALUES = new Set(['delivered', 'not_expected']);
  const OBSERVED_VALUES = new Set(['delivered', 'missing', 'duplicate', 'unknown']);
  const NOTIFICATION_OK = new Set(['confirmed', 'sent', 'delivered', 'ok', 'success']);
  const NOTIFICATION_FAILED = new Set(['failed', 'error']);
  const NOTIFICATION_UNCONFIRMED = new Set(['unknown', 'pending', 'unconfirmed', 'not_confirmed', 'not sure']);
  const NOTIFICATION_NONE = new Set(['', 'not_applicable', 'na', 'n/a', 'none']);

  // ---------- CSV parsing & local structural validation ----------
  function parseCSV(text) {
    // 4-state FSM matching Python csv.reader(strict=True):
    // 0 = start of field, 1 = unquoted field, 2 = quoted field, 3 = just saw closing quote.
    const rows = [], sources = [];
    // The API counts nonblank records. The inspector and CSV export also need
    // the exact source text and starting physical line of each such record.
    let start = 0, startLine = 1, line = 1;
    let row = [], cell = '', state = 0, unclosedQuote = false, malformedQuote = false;
    const pushRow = (end) => {
      row.push(cell);
      if (row.some((value) => value.trim() !== '')) {
        rows.push(row);
        sources.push({ line: startLine, raw: text.slice(start, end) });
      }
      row = []; cell = ''; state = 0;
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (state === 2) {
        if (c === '"') state = 3;
        else {
          if (c === '\r' || (c === '\n' && text[i - 1] !== '\r')) line++;
          cell += c;
        }
        continue;
      }
      if (state === 3) {
        if (c === '"') { cell += '"'; state = 2; continue; }
        if (c !== ',' && c !== '\n' && c !== '\r') malformedQuote = true;
      }
      if (c === ',') { row.push(cell); cell = ''; state = 0; continue; }
      if (c === '\n' || c === '\r') {
        pushRow(i);
        if (rows.length > MAX_ROWS + 1) return { rows, sources };
        if (c === '\r' && text[i + 1] === '\n') i++;
        start = i + 1;
        startLine = ++line;
        continue;
      }
      if (c === '"' && state === 0 && cell === '') { state = 2; continue; }
      cell += c; state = 1;
    }
    if (state === 2) unclosedQuote = true;
    pushRow(text.length);
    return { rows, sources, unclosedQuote, malformedQuote };
  }

  const EVENT_REF_RE = /^[A-Za-z0-9_.:+\-]{1,128}$/;
  const CELL_RESERVED_RE = /^(?:nan|null|none|undefined)$/i;
  const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
  const PHONE_RES = [
    /^\+\d[\d\s().\-]{6,}\d$/,
    /^\(\d{2,4}\)\s*\d{3,4}[-.\s]?\d{3,4}$/,
    /^\d{3}[-.\s]\d{3}[-.\s]\d{4}$/,
    /^1[3-9]\d{9}$/,
    /^[2-9]\d{2}[2-9]\d{6}$/,
    /^\d{3}[-.\s]\d{4}[-.\s]\d{4}$/
  ];
  const CREDENTIAL_RE = /(password|passwd|pwd\s*[:=]|secret|api[_\-\s]?key|access[_\-\s]?token|refresh[_\-\s]?token|auth[_\-\s]?token|bearer\s|authorization\s*:|private[_\-\s]?key|sk-[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9\-]{8,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})/i;
  const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
  const EVENT_TIME_PARTS_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

  function cellSafetyError(value, column, lineNo) {
    if (!value) return '';
    const rowLabel = lineNo ? ('Row ' + lineNo + ', ') : '';
    if (value.indexOf('@') !== -1 || EMAIL_RE.test(value)) {
      return rowLabel + "column '" + column + "' appears to contain an e-mail address. Remove personal data and use random IDs such as evt_001.";
    }
    for (let i = 0; i < PHONE_RES.length; i++) {
      if (PHONE_RES[i].test(value)) {
        return rowLabel + "column '" + column + "' appears to contain a phone number. Remove personal data before uploading.";
      }
    }
    if (CREDENTIAL_RE.test(value)) {
      return rowLabel + "column '" + column + "' appears to contain a credential or secret. Remove it before uploading.";
    }
    if (value.length >= 32 && /^[A-Za-z0-9_\-]+$/.test(value)) {
      const dashes = (value.match(/-/g) || []).length;
      if (/[A-Za-z]/.test(value) && /\d/.test(value) && !UUID_RE.test(value) && dashes <= 1) {
        return rowLabel + "column '" + column + "' appears to contain a token or key. Remove credentials before uploading.";
      }
    }
    const digits = value.replace(/[\s().\-]/g, '');
    if (/^\d+$/.test(digits) && digits.length >= 11) {
      return rowLabel + "column '" + column + "' appears to contain a phone number or personal identifier. Remove personal data before uploading.";
    }
    return '';
  }

  function isValidEventTime(value) {
    if (!value) return true;
    if (value.length > 40) return false;
    const m = EVENT_TIME_PARTS_RE.exec(value);
    if (!m) return false;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    if (year < 1 || month < 1 || month > 12) return false;
    const leap = (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0));
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (day < 1 || day > daysInMonth) return false;
    if (m[4] !== undefined) {
      const hour = Number(m[4]), minute = Number(m[5]), second = m[6] !== undefined ? Number(m[6]) : 0;
      if (hour > 23 || minute > 59 || second > 59) return false;
      const tz = m[8];
      if (tz && tz !== 'Z') {
        const tm = /^([+-])(\d{2}):?(\d{2})$/.exec(tz);
        if (!tm) return false;
        const totalMinutes = Number(tm[2]) * 60 + Number(tm[3]);
        if (totalMinutes >= 24 * 60) return false;
      }
    }
    return true;
  }

  function normaliseNotificationToken(raw) {
    const v = String(raw || '').trim().toLowerCase();
    if (NOTIFICATION_NONE.has(v)) return 'none';
    if (NOTIFICATION_OK.has(v)) return 'ok';
    if (NOTIFICATION_FAILED.has(v)) return 'failed';
    if (NOTIFICATION_UNCONFIRMED.has(v)) return 'unconfirmed';
    return null;
  }

  function inspectCsv(text) {
    if (CONTROL_RE.test(text)) return { ok: false, message: 'The file is not a plain-text CSV file (control or binary characters detected).' };
    // Physical line length mirror of backend StringIO iteration: the measured
    // line length INCLUDES its terminator (\n = 1, \r = 1, \r\n = 2); EOF has none.
    let lineChars = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 13) {
        const crlf = text.charCodeAt(i + 1) === 10;
        if (lineChars + (crlf ? 2 : 1) > MAX_LINE_CHARS) {
          return { ok: false, message: 'A line exceeds the maximum supported line length of 8192 characters (line break included).' };
        }
        if (crlf) i++;
        lineChars = 0;
      } else if (code === 10) {
        if (lineChars + 1 > MAX_LINE_CHARS) {
          return { ok: false, message: 'A line exceeds the maximum supported line length of 8192 characters (line break included).' };
        }
        lineChars = 0;
      } else {
        lineChars++;
      }
    }
    if (lineChars > MAX_LINE_CHARS) {
      return { ok: false, message: 'A line exceeds the maximum supported line length of 8192 characters.' };
    }
    const parsed = parseCSV(text);
    if (parsed.unclosedQuote || parsed.malformedQuote) return { ok: false, message: 'The CSV is malformed: check quoting, escaped quotes ("") and delimiters.' };
    const rows = parsed.rows;
    if (!rows.length) return { ok: false, message: 'The uploaded file is empty.' };

    const headers = (rows[0] || []).map((v) => v.replace(/^\uFEFF/, '').trim().toLowerCase());
    if (headers.some((h) => h === '')) return { ok: false, message: 'The header row contains an empty column name.' };
    if (new Set(headers).size !== headers.length) return { ok: false, message: 'The header row contains duplicate column names.' };

    const missing = REQUIRED.filter((c) => !headers.includes(c));
    if (missing.length) return { ok: false, message: 'Missing required columns: ' + missing.join(', ') + '. Required columns are event_id, expected_status, observed_status.' };

    const unexpected = headers.filter((h) => !ALLOWED.includes(h));
    if (unexpected.length) {
      // Do not echo rejected header names (same privacy rule as the API).
      return { ok: false, message: 'Unsupported column(s) in the CSV. Only these 6 columns are accepted: ' + ALLOWED.join(', ') + '.' };
    }

    const data = rows.slice(1), sources = parsed.sources.slice(1);
    const width = headers.length;
    const errors = [];
    const fail = (message) => { errors.push(message); };
    if (data.length === 0) return { ok: false, message: 'The CSV contains headers but no event rows.' };
    if (data.length > MAX_ROWS) return { ok: false, message: 'Maximum 10,000 event rows per audit.' };

    // Value-level rules mirror the read-only API contract so invalid files and
    // personal data / credentials are caught in this tab BEFORE any upload.
    const idx = (name) => headers.indexOf(name);
    const colEvent = idx('event_id'), colExpected = idx('expected_status'), colObserved = idx('observed_status');
    const colDup = idx('duplicate_of'), colNotif = idx('notification_status'), colTime = idx('event_time');
    const cell = (row, i) => (i === -1 ? '' : String(row[i] || '').trim());
    const seenIds = new Set();

    for (let r = 0; r < data.length; r++) {
      const row = data[r], lineNo = sources[r].line;
      const prefix = 'Row ' + lineNo + ', ';
      if (row.length !== width) { fail('Row ' + lineNo + ' has ' + row.length + ' field(s), but the header has ' + width + ' column(s). Check quoting and delimiters.'); continue; }
      const eventId = cell(row, colEvent);
      if (!eventId) { fail(prefix + "column 'event_id' must not be empty."); continue; }
      let safety = cellSafetyError(eventId, 'event_id', lineNo);
      if (safety) { fail(safety); continue; }
      if (!EVENT_REF_RE.test(eventId) || CELL_RESERVED_RE.test(eventId)) {
        { fail(prefix + "column 'event_id' must be 1–128 characters of letters, digits, underscore, dot, colon, plus or hyphen (e.g. evt_001)."); continue; }
      }
      if (seenIds.has(eventId)) { fail(prefix + "column 'event_id' must be unique within a file; a repeated event_id was found."); continue; }
      seenIds.add(eventId);

      const expected = cell(row, colExpected).toLowerCase();
      if (!EXPECTED_VALUES.has(expected)) {
        { fail(prefix + "column 'expected_status' must be 'delivered' or 'not_expected'."); continue; }
      }

      const observedRaw = cell(row, colObserved).toLowerCase();
      if (!OBSERVED_VALUES.has(observedRaw)) {
        { fail(prefix + "column 'observed_status' must be 'delivered', 'missing', 'duplicate' or 'unknown'."); continue; }
      }

      const dupOf = cell(row, colDup);
      if (dupOf) {
        safety = cellSafetyError(dupOf, 'duplicate_of', lineNo);
        if (safety) { fail(safety); continue; }
        if (!EVENT_REF_RE.test(dupOf) || dupOf === eventId || CELL_RESERVED_RE.test(dupOf)) {
          { fail(prefix + "column 'duplicate_of' must reference a different event_id using letters, digits, underscore, dot, colon, plus or hyphen."); continue; }
        }
      }

      const notifRaw = cell(row, colNotif);
      safety = cellSafetyError(notifRaw, 'notification_status', lineNo);
      if (safety) { fail(safety); continue; }
      if (normaliseNotificationToken(notifRaw) === null) {
        { fail(prefix + "column 'notification_status' must be blank, not_applicable, confirmed (or sent/delivered/ok/success), failed, or unknown/pending/unconfirmed."); continue; }
      }

      const eventTime = cell(row, colTime);
      if (eventTime) {
        safety = cellSafetyError(eventTime, 'event_time', lineNo);
        if (safety) { fail(safety); continue; }
      }
      if (!isValidEventTime(eventTime)) {
        { fail(prefix + "column 'event_time' must be a valid ISO-8601 date or timestamp (for example 2026-12-27T10:00:00Z)."); continue; }
      }
    }

    if (errors.length) {
      const shown = errors.slice(0, 10);
      if (errors.length > shown.length) shown.push('…and ' + (errors.length - shown.length) + ' more row(s).');
      const message = errors.length === 1 ? errors[0] : errors.length + ' rows need fixing:\n' + shown.join('\n');
      return { ok: false, message, errors };
    }

    return { ok: true, headers, data, sources };
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  async function checkFile(file) {
    if (!String(file.name || '').toLowerCase().endsWith('.csv')) {
      return { ok: false, message: 'Please choose a .csv file.' };
    }
    if (!file.size) return { ok: false, message: 'The file is empty (0 bytes).' };
    if (file.size > MAX_FILE_BYTES) {
      return { ok: false, message: 'File exceeds the 5 MB limit (' + formatBytes(file.size) + ' selected).' };
    }

    let bytes;
    try {
      bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = reject;
        reader.readAsArrayBuffer(file);
      });
    } catch (_) {
      return { ok: false, message: 'The selected file could not be read. Please choose it again.' };
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (_) {
      return { ok: false, message: 'The CSV must be UTF-8 encoded plain text.' };
    }
    return inspectCsv(text);
  }

  return Object.freeze({ checkFile, inspectCsv, formatBytes });
})();
