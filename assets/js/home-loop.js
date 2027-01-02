/* ==========================================================================
   TOTAME Homepage Visual Evolution V2 — progressive enhancement
   Vanilla JS only. No frameworks, no CDN, no trackers, no cookies,
   no localStorage/sessionStorage. Core content renders without JavaScript.
   ========================================================================== */
(function () {
  'use strict';

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* 2. Pause decorative CSS loop flow when tab hidden */
  function syncVisibility() {
    document.body.classList.toggle('page-hidden', document.hidden);
  }
  document.addEventListener('visibilitychange', syncVisibility);
  syncVisibility();

  /* 4. Audit classification — mirrors backend/totame_api/audit.py (read-only reference)
        Rules:
        - unknown observed_status is reported as "missing" (never a claimed cause)
        - finding priority: duplicate > missing > notification_failed/unconfirmed > received > none
        - notification_issues counts failed + unconfirmed independently of finding priority */
  var NOTIF_OK = ['confirmed', 'sent', 'delivered', 'ok', 'success'];
  var NOTIF_FAIL = ['failed', 'error'];
  var NOTIF_UNC = ['unknown', 'pending', 'unconfirmed', 'not_confirmed', 'not sure'];
  var NOTIF_NONE = ['', 'not_applicable', 'na', 'n/a', 'none'];

  function normaliseNotification(raw) {
    var v = String(raw == null ? '' : raw).trim().toLowerCase();
    if (NOTIF_NONE.indexOf(v) !== -1) return 'none';
    if (NOTIF_OK.indexOf(v) !== -1) return 'ok';
    if (NOTIF_FAIL.indexOf(v) !== -1) return 'failed';
    if (NOTIF_UNC.indexOf(v) !== -1) return 'unconfirmed';
    return 'invalid';
  }

  var EVENT_REF_RE = /^[A-Za-z0-9_.:+\-]{1,128}$/;
  var CELL_RESERVED_RE = /^(?:nan|null|none|undefined)$/i;

  function auditInputError(code, safeMsg) {
    var e = new Error(safeMsg); // Never include the cell value in the message (privacy parity).
    e.code = code;
    e.status = 400;
    return e;
  }

  // CAPABILITY BOUNDARY (read carefully):
  // classifyRow() mirrors ONLY single-row status/ref normalization & finding classification
  // rules from backend/totame_api/audit.py (lines 265-360) for rows already cleared by full
  // CSV validation. It is used solely on fixed built-in synthetic demo strings in this page.
  // It is NOT a replacement for full CSV validation, which remains exclusively in backend
  // audit.py and the /app/ upload flow (homepage itself performs zero CSV uploads). Full CSV
  // validation includes (and is NOT implemented here):
  //   - file size <= 5 MB and row count <= 10,000 (413 file_too_large / too_many_events)
  //   - UTF-8 / utf-8-sig BOM decoding, NUL and control-character rejection
  //   - strict CSV quoting/delimiter parsing, header normalization, missing/duplicate/extra columns
  //   - row column-count width checks, non-empty data rows, unique event_id across the file
  //   - PII / phone / email / credential / long-token / card-digit safety screening (_check_cell_safety)
  //   - event_time ISO-8601 format and calendar-validity checks (_parse_event_time)
  function classifyRow(row) {
    // Mirror backend cell() = (row[i] or "").strip() and audit.py row-level validation order (lines 265-308).
    var eventId = String(row.event_id == null ? '' : row.event_id).trim();
    if (!eventId) throw auditInputError('invalid_csv', 'A row has an empty event_id.');
    if (!EVENT_REF_RE.test(eventId) || CELL_RESERVED_RE.test(eventId)) {
      throw auditInputError('invalid_value', 'Column event_id format is invalid.');
    }
    var expected = String(row.expected_status == null ? '' : row.expected_status).trim().toLowerCase();
    if (expected !== 'delivered' && expected !== 'not_expected') {
      throw auditInputError('invalid_value', "Column expected_status must be 'delivered' or 'not_expected'.");
    }
    var observedRaw = String(row.observed_status == null ? '' : row.observed_status).trim().toLowerCase();
    if (['delivered', 'missing', 'duplicate', 'unknown'].indexOf(observedRaw) === -1) {
      throw auditInputError('invalid_value', 'Column observed_status value is invalid.');
    }
    var observedOut = observedRaw === 'unknown' ? 'missing' : observedRaw;
    var dupRef = String(row.duplicate_of == null ? '' : row.duplicate_of).trim();
    if (dupRef && (!EVENT_REF_RE.test(dupRef) || dupRef === eventId || CELL_RESERVED_RE.test(dupRef))) {
      throw auditInputError('invalid_value', 'Column duplicate_of must reference a different valid event_id.');
    }
    var notifNorm = normaliseNotification(row.notification_status);
    if (notifNorm === 'invalid') {
      throw auditInputError('invalid_value', 'Column notification_status value is invalid.');
    }
    var isDuplicate = Boolean(dupRef) || observedRaw === 'duplicate';
    var summary = { received: 0, missing: 0, duplicates: 0, notification_issues: 0 };
    if (notifNorm === 'failed' || notifNorm === 'unconfirmed') summary.notification_issues += 1;

    var finding = 'none';
    if (isDuplicate) {
      summary.duplicates += 1;
      finding = 'duplicate';
    } else if (expected === 'delivered' && observedRaw !== 'delivered') {
      summary.missing += 1;
      finding = 'missing';
    } else if ((expected === 'delivered' || expected === 'not_expected') && observedRaw === 'delivered') {
      summary.received += 1;
      if (notifNorm === 'failed') finding = 'notification_failed';
      else if (notifNorm === 'unconfirmed') finding = 'notification_unconfirmed';
      else finding = 'received';
    }
    return {
      event_id: eventId,
      expected_status: expected,
      observed_status: observedOut,
      finding: finding,
      observedRaw: observedRaw,
      dupRef: dupRef,
      notifRaw: String(row.notification_status || ''),
      notifNorm: notifNorm,
      isDuplicate: isDuplicate,
      summary: summary
    };
  }
  // Exposed read-only for automated parity tests against Python run_audit.
  window.__homeAuditClassifier = { classifyRow: classifyRow, normaliseNotification: normaliseNotification };

  /* 5. Five-stage product trace controller */
  var CSV_HEADER = 'event_id,expected_status,observed_status,duplicate_of,notification_status,event_time';
  var SCENARIOS = {
    normal: {
      label: 'Normal — received',
      row: { event_id: 'evt_2041', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'confirmed', event_time: '2026-12-28T09:14:00Z' },
      meaning: "This lead was expected to arrive, is recorded as delivered in CRM, has no duplicate reference, and its owner notification is confirmed. Finding = 'received'.",
      boundary: "It says nothing about lead quality, buyer intent or conversion — only about delivery, duplication and notification records in the supplied data."
    },
    missing: {
      label: 'Exception — missing in CRM',
      row: { event_id: 'evt_2058', expected_status: 'delivered', observed_status: 'missing', duplicate_of: '', notification_status: '', event_time: '2026-12-28T09:22:00Z' },
      meaning: "A delivery was expected, but the supplied CRM export did not observe it. Finding = 'missing' and the missing summary counter increases by 1.",
      boundary: "It does not prove why the lead did not arrive — form error, webhook drop or sync delay are all possible and need separate logs. Note: an 'unknown' observed_status is also reported as missing in output."
    },
    duplicate: {
      label: 'Exception — duplicate record',
      row: { event_id: 'evt_2063', expected_status: 'delivered', observed_status: 'duplicate', duplicate_of: 'evt_2059', notification_status: 'not_applicable', event_time: '2026-12-28T09:31:00Z' },
      meaning: "The record has observed_status 'duplicate' and references evt_2059 in duplicate_of. Finding = 'duplicate', which takes priority over missing and notification labels.",
      boundary: "It flags the duplicated record for human review — it does not decide commercial impact or contact the lead on anyone's behalf."
    },
    failed: {
      label: 'Exception — notification failed',
      row: { event_id: 'evt_2080', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'failed', event_time: '2026-12-28T09:39:00Z' },
      meaning: "The lead reached the CRM, but notification_status is 'failed' (normalised from failed/error). Finding = 'notification_failed' and notification_issues increases by 1.",
      boundary: "It reports a failed owner-notification record in the CSV — it does not say whether anyone was notified through another channel or cause a message to be sent."
    },
    unconfirmed: {
      label: 'Needs verification — notification unconfirmed',
      row: { event_id: 'evt_2072', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'pending', event_time: '2026-12-28T09:47:00Z' },
      meaning: "The lead reached the CRM (delivery observed), but notification_status is 'pending'. It is counted in notification_issues and flagged 'notification_unconfirmed'.",
      boundary: "It does not say the notification failed — 'unconfirmed' means we do not yet have delivery proof, and is never merged with 'notification_failed' (failed/error)."
    }
  };

  function kvPairs(list) {
    return list.map(function (pair) { return { k: pair[0], v: pair[1] }; });
  }

  function buildStageViews(res) {
    var crmState = 'neutral', crmVerdict = 'Not expected', crmNote = "expected_status is 'not_expected' — handled under the not-expected branch of the rules.";
    if (res.observedRaw === 'duplicate') {
      crmState = 'flag'; crmVerdict = 'Duplicate reported'; crmNote = "observed_status is 'duplicate' — passed forward to the duplicate rule.";
    } else if (res.expected_status === 'delivered' && res.observedRaw === 'delivered') {
      crmState = 'pass'; crmVerdict = 'Delivery observed'; crmNote = 'Expected and observed both equal delivered. Proceed to duplicate and notification checks.';
    } else if (res.expected_status === 'delivered') {
      crmState = 'flag'; crmVerdict = 'Not observed';
      crmNote = res.observedRaw === 'unknown'
        ? "Raw observed_status 'unknown' is reported as 'missing' in output — a statement about data, never a claimed cause."
        : "Expected delivered, but 'missing' in supplied data. Reports the gap in the data, never its cause.";
    } else if (res.observedRaw === 'delivered') {
      crmState = 'pass'; crmVerdict = 'Observed (not expected)'; crmNote = "observed_status is delivered even though delivery was 'not_expected' — evaluated under the rule's received branch.";
    }

    var dupState = res.isDuplicate ? 'flag' : 'pass';
    var dupVerdict = res.isDuplicate ? 'Duplicate' : 'No duplicate';
    var dupNote = res.isDuplicate
      ? "Duplicate label has priority 1 — it outranks missing and notification labels in the single finding field."
      : 'No duplicate_of reference and observed_status is not duplicate. Continue to owner notification check.';

    var notifState = 'neutral', notifVerdict = 'Not specified', notifNote = 'Blank or not_applicable — no notification claim is made and notification_issues is not increased.';
    if (res.notifNorm === 'ok') { notifState = 'pass'; notifVerdict = 'Confirmed'; notifNote = 'Notification value normalises to ok (confirmed / sent / delivered / ok / success).'; }
    else if (res.notifNorm === 'failed') { notifState = 'flag'; notifVerdict = 'Failed'; notifNote = "notification_failed — counted in notification_issues. If row is not duplicate/missing, sets finding to notification_failed."; }
    else if (res.notifNorm === 'unconfirmed') { notifState = 'pending'; notifVerdict = 'Unconfirmed'; notifNote = 'Pending / unknown stays UNCONFIRMED (not failure). Counted in notification_issues and kept visually distinct.'; }

    var outKind = res.finding === 'received' || res.finding === 'none' ? 'pass' : (res.finding === 'notification_unconfirmed' ? 'pending' : 'flag');

    return [
      { state: 'pass', verdict: 'Row loaded', kvs: [['event_id', res.event_id], ['expected', res.expected_status]], note: 'Reads event_id and expected_status from a row already cleared by full CSV validation.' },
      { state: crmState, verdict: crmVerdict, kvs: [['observed', res.observed_status], ['raw', res.observedRaw]], note: crmNote },
      { state: dupState, verdict: dupVerdict, kvs: [['duplicate_of', res.dupRef || '—'], ['priority', '1 (highest)']], note: dupNote },
      { state: notifState, verdict: notifVerdict, kvs: [['raw', res.notifRaw || '(blank)'], ['class', res.notifNorm]], note: notifNote },
      { state: outKind, verdict: res.finding, kvs: [['notif. issue', res.summary.notification_issues ? '+1' : '0'], ['priority', res.finding === 'duplicate' ? 'duplicate' : (res.finding === 'missing' ? 'missing' : 'notif / received')]], note: 'Emits finding label, this row’s counter contributions and event-linked evidence for human review and CSV export.' }
    ];
  }

  function stateClass(state) {
    if (state === 'flag') return 'rail-flag';
    if (state === 'pending') return 'rail-pending';
    return '';
  }
  function stateKind(state) {
    if (state === 'flag') return 'exception';
    if (state === 'pending') return 'pending';
    return 'received';
  }
  function railLineClass(state) {
    if (state === 'flag') return 'rail-flag-line';
    if (state === 'pending') return 'rail-pending-line';
    return 'rail-ink-line';
  }


  /* Synthetic demo records (shared by Hero & Anatomy) */
    var HERO_ROWS = {
      evt_2041: {
        scenario: 'normal', kind: 'received', finding: 'received',
        row: { event_id: 'evt_2041', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'confirmed', event_time: '2026-12-28T09:14:00Z' },
        parts: [
          { t: 'Expected ' }, { code: 'delivered' }, { t: ', observed ' }, { code: 'delivered' },
          { t: ', notice ' }, { code: 'confirmed' }, { t: ' (ok). Finding ' }, { code: 'received' }, { t: '.' }
        ]
      },
      evt_2058: {
        scenario: 'missing', kind: 'exception', finding: 'missing',
        row: { event_id: 'evt_2058', expected_status: 'delivered', observed_status: 'missing', duplicate_of: '', notification_status: '', event_time: '2026-12-28T09:22:00Z' },
        parts: [
          { t: 'Expected ' }, { code: 'delivered' }, { t: ', observed ' }, { code: 'missing' },
          { t: ' in supplied CSV. Finding ' }, { code: 'missing' }, { t: ' — states the gap, never guesses the cause.' }
        ]
      },
      evt_2063: {
        scenario: 'duplicate', kind: 'exception', finding: 'duplicate',
        row: { event_id: 'evt_2063', expected_status: 'delivered', observed_status: 'duplicate', duplicate_of: 'evt_2059', notification_status: 'not_applicable', event_time: '2026-12-28T09:31:00Z' },
        parts: [
          { t: 'Observed ' }, { code: 'duplicate' }, { t: ', references ' }, { code: 'evt_2059' },
          { t: '. Finding ' }, { code: 'duplicate' }, { t: ' outranks missing and notice labels.' }
        ]
      },
      evt_2072: {
        scenario: 'unconfirmed', kind: 'pending', finding: 'notification_unconfirmed',
        row: { event_id: 'evt_2072', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'pending', event_time: '2026-12-28T09:47:00Z' },
        parts: [
          { t: 'Delivered in CRM, notice ' }, { code: 'pending' }, { t: '. Finding ' },
          { code: 'notification_unconfirmed' }, { t: ' — counted in notification_issues, not treated as failure.' }
        ]
      },
      evt_2080: {
        scenario: 'failed', kind: 'exception', finding: 'notification_failed',
        row: { event_id: 'evt_2080', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'failed', event_time: '2026-12-28T09:39:00Z' },
        parts: [
          { t: 'Delivered in CRM, notice ' }, { code: 'failed' }, { t: '. Finding ' },
          { code: 'notification_failed' }, { t: ' — counted in notification_issues (distinct from unconfirmed).' }
        ]
      },
      evt_2091: {
        scenario: 'normal', kind: 'received', finding: 'received',
        row: { event_id: 'evt_2091', expected_status: 'delivered', observed_status: 'delivered', duplicate_of: '', notification_status: 'sent', event_time: '2026-12-28T09:55:00Z' },
        parts: [
          { t: 'Expected ' }, { code: 'delivered' }, { t: ', observed ' }, { code: 'delivered' },
          { t: ', notice ' }, { code: 'sent' }, { t: ' (ok). Finding ' }, { code: 'received' }, { t: '.' }
        ]
      }
    };

    window.HERO_ROWS_DATA = HERO_ROWS;


  /* Unified Motion Core (shared controller) */
/* TOTAME Motion Prototype Core — shared business rules, motion tokens & state machine.
   Pure vanilla JS, zero external requests. Deterministic clock support via __heroMotion. */
(function () {
  'use strict';

  var TOKENS = {
    // Measured on stripe.com: primary arrival curve (597 instances)
    easeOutSpatial: 'cubic-bezier(0.25, 1, 0.5, 1)',
    // Measured on linear.app / motion.dev: symmetric state transition
    easeInOutSoft: 'cubic-bezier(0.4, 0, 0.6, 1)',
    easeOutUI: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
    // Duration tiers (ms)
    durMicro: 120,
    durState: 180,
    durSurface: 260,
    durSpatial: 420,
    // Trace choreography: one primary mover at a time
    travelMs: 2100,     // 420ms per gate x 5 — below Stripe's 500ms guidance
    holdMs: 750,        // read pause once landed in destination bay
    batchSize: 6
  };
  TOKENS.stepMs = TOKENS.travelMs + TOKENS.holdMs; // 2850ms
  TOKENS.batchMs = TOKENS.stepMs * 6;              // 17100ms + settle
  window.MOTION_TOKENS = TOKENS;

  var mqRM = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  function isReduced() { return !!mqRM.matches; }

  // Critical-damped spring (bounce=0 default per Apple WWDC23; velocity preserved on retarget)
  function Spring(initial, perceptualDuration, bounce) {
    this.x = initial || 0;
    this.v = 0;
    this.target = this.x;
    this.dur = perceptualDuration || 0.36;
    this.bounce = typeof bounce === 'number' ? bounce : 0;
  }
  Spring.prototype.step = function (dt) {
    var remaining = dt;
    while (remaining > 0.0001) {
      var h = Math.min(remaining, 1 / 120);
      remaining -= h;
      var w = 4.605 / Math.max(0.08, this.dur); // 99% envelope at perceptual duration
      var z = Math.max(0.35, 1 - this.bounce * 0.85);
      var y = this.x - this.target;
      if (Math.abs(y) < 0.0001 && Math.abs(this.v) < 0.0001) { this.x = this.target; this.v = 0; continue; }
      if (z >= 0.999) {
        var e = Math.exp(-w * h);
        var nv = (this.v - w * (this.v + w * y) * h) * e;
        this.x = this.target + (y + (this.v + w * y) * h) * e;
        this.v = nv;
      } else {
        var wd = w * Math.sqrt(1 - z * z);
        var env = Math.exp(-z * w * h);
        var c = Math.cos(wd * h), s = Math.sin(wd * h);
        var A = y, B = (this.v + z * w * y) / wd;
        this.x = this.target + env * (A * c + B * s);
        this.v = env * ((wd * B - z * w * A) * c - (wd * A + z * w * B) * s);
      }
    }
    return this.x;
  };
  Spring.prototype.settled = function () { return Math.abs(this.x - this.target) < 0.0005 && Math.abs(this.v) < 0.0005; };
  window.MotionSpring = Spring;

  // Smooth helpers
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  // Continuous non-stopping velocity modulation (never stops fully at gates, avoids linear robotics)
  function softCruiseGentle(u) {
    u = clamp(u, 0, 1);
    return u - 0.0045 * Math.sin(2 * Math.PI * 5 * u); // velocity in [0.86, 1.14] — smooth, never stops
  }
  function easeOutCubic(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }

  // Cubic Bezier sampling with arc-length table (constant physical speed along curve)
  function CubicPath(p0, p1, p2, p3) {
    this.p0 = p0; this.p1 = p1; this.p2 = p2; this.p3 = p3;
    this.table = [];
    var N = 240, prev = this.raw(0), acc = 0;
    this.table.push({ u: 0, len: 0 });
    for (var i = 1; i <= N; i++) {
      var u = i / N, pt = this.raw(u);
      acc += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      this.table.push({ u: u, len: acc });
      prev = pt;
    }
    this.total = acc || 1;
  }
  CubicPath.prototype.raw = function (u) {
    var v = 1 - u, a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
    return {
      x: a * this.p0.x + b * this.p1.x + c * this.p2.x + d * this.p3.x,
      y: a * this.p0.y + b * this.p1.y + c * this.p2.y + d * this.p3.y
    };
  };
  CubicPath.prototype.at = function (s) {
    s = clamp(s, 0, 1);
    var targetLen = s * this.total, lo = 0, hi = this.table.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (this.table[mid].len < targetLen) lo = mid + 1; else hi = mid;
    }
    var i = Math.max(1, lo), a = this.table[i - 1], b = this.table[i];
    var t = b.len > a.len ? (targetLen - a.len) / (b.len - a.len) : 0;
    return this.raw(lerp(a.u, b.u, clamp(t, 0, 1)));
  };

  // Centripetal Catmull-Rom spline passing through all control points, with arc-length table
  function SplinePath(points) {
    this.pts = points;
    this.rawPts = [];
    var segs = points.length - 1;
    var per = 48;
    for (var i = 0; i < segs; i++) {
      var p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
      for (var j = 0; j < per; j++) {
        var t = j / per;
        this.rawPts.push(centripetal(p0, p1, p2, p3, t));
      }
    }
    this.rawPts.push(points[points.length - 1]);
    // Build arc length table and exact fractional positions of waypoints
    this.table = [];
    var acc = 0;
    this.table.push(0);
    for (var k = 1; k < this.rawPts.length; k++) {
      acc += Math.hypot(this.rawPts[k].x - this.rawPts[k - 1].x, this.rawPts[k].y - this.rawPts[k - 1].y);
      this.table.push(acc);
    }
    this.total = acc || 1;
    this.fracAtIndex = function (ptIndex) {
      var rawIdx = ptIndex * per;
      if (ptIndex === points.length - 1) rawIdx = this.rawPts.length - 1;
      return this.table[rawIdx] / this.total;
    }.bind(this);
  }
  function centripetal(p0, p1, p2, p3, t) {
    function tj(ti, a, b) { return ti + Math.pow(Math.max(0.0001, Math.hypot(b.x - a.x, b.y - a.y)), 0.5); }
    var t0 = 0, t1 = tj(t0, p0, p1), t2 = tj(t1, p1, p2), t3 = tj(t2, p2, p3);
    function lerpP(pa, pb, ta, tb, tt) {
      var w = (tt - ta) / Math.max(0.00001, tb - ta);
      return { x: pa.x + (pb.x - pa.x) * w, y: pa.y + (pb.y - pa.y) * w };
    }
    // Barry-Goldman formulation on parameter interval [t1, t2]
    var tt = t1 + (t2 - t1) * t;
    var A1 = lerpP(p0, p1, t0, t1, tt);
    var A2 = lerpP(p1, p2, t1, t2, tt);
    var A3 = lerpP(p2, p3, t2, t3, tt);
    var B1 = lerpP(A1, A2, t0, t2, tt);
    var B2 = lerpP(A2, A3, t1, t3, tt);
    return lerpP(B1, B2, t1, t2, tt);
  }
  SplinePath.prototype.at = function (s) {
    s = clamp(s, 0, 1);
    var target = s * this.total, lo = 0, hi = this.table.length - 1;
    while (lo < hi) { var m = (lo + hi) >> 1; if (this.table[m] < target) lo = m + 1; else hi = m; }
    var i = Math.max(1, lo), a = this.table[i - 1], b = this.table[i];
    var t = b > a ? (target - a) / (b - a) : 0;
    var pA = this.rawPts[i - 1], pB = this.rawPts[i];
    return { x: lerp(pA.x, pB.x, clamp(t, 0, 1)), y: lerp(pA.y, pB.y, clamp(t, 0, 1)) };
  };

  function findingKind(f) {
    return (f === 'received' || f === 'none') ? 'received' : (f === 'notification_unconfirmed' ? 'pending' : 'exception');
  }
  function stateCls(st) {
    return st === 'pass' ? 'is-pass' : st === 'flag' ? 'is-flag' : st === 'pending' ? 'is-pend' : 'is-neutral';
  }
  function setMonoLabel(el, text) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    var parts = String(text).split('_');
    parts.forEach(function (part, i) {
      el.appendChild(document.createTextNode(i < parts.length - 1 ? part + '_' : part));
      if (i < parts.length - 1) el.appendChild(document.createElement('wbr'));
    });
  }
  function setEvParts(el, parts) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    parts.forEach(function (part) {
      if (part.code != null) {
        var c = document.createElement('code'); c.textContent = part.code; el.appendChild(c);
      } else {
        el.appendChild(document.createTextNode(part.t));
      }
    });
  }
  // In-place KV reconciliation (no DOM teardown flash; keyed by dt label)
  function renderKvStable(dl, pairs) {
    if (!dl) return;
    var existing = {};
    Array.prototype.slice.call(dl.children).forEach(function (wrap) {
      var dt = wrap.querySelector('dt');
      if (dt) existing[dt.textContent] = wrap;
    });
    var used = {};
    pairs.forEach(function (p) {
      var k = String(p[0]), v = String(p[1]);
      var wrap = existing[k];
      if (wrap && !used[k]) {
        used[k] = true;
        var dd = wrap.querySelector('dd');
        if (dd && dd.textContent !== v) {
          dd.textContent = v;
          if (dd.animate && !isReduced()) {
            dd.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: TOKENS.durState, easing: 'ease-out' });
          }
        }
        dl.appendChild(wrap); // reorder if needed
      } else {
        wrap = document.createElement('div');
        var ndt = document.createElement('dt'); ndt.textContent = k;
        var ndd = document.createElement('dd'); ndd.className = 'mono'; ndd.textContent = v;
        wrap.appendChild(ndt); wrap.appendChild(ndd);
        dl.appendChild(wrap);
        used[k] = true;
      }
    });
    Array.prototype.slice.call(dl.children).forEach(function (wrap) {
      var dt = wrap.querySelector('dt');
      if (dt && !used[dt.textContent]) dl.removeChild(wrap);
    });
  }

  /* Gate thresholds in normalized channel coordinate s ∈ [0,1].
     Gate centers spaced so CSV ingest starts at s=0.02 and Evidence emits at s=0.80; s>0.86 is transit-to-bay. */
  var GATE_S = [0.02, 0.20, 0.38, 0.56, 0.74];
  var EMIT_S = 0.80;
  function stageFromS(s) {
    if (s < GATE_S[1]) return 1;
    if (s < GATE_S[2]) return 2;
    if (s < GATE_S[3]) return 3;
    if (s < GATE_S[4]) return 4;
    return 5; // stage 5 active check (finding emitted once s >= EMIT_S)
  }

  function createController(opts) {
    var direction = opts.direction; // 'A' | 'B' | 'C'
    var stageRoot = document.getElementById('motion-stage');
    var heroWin = document.querySelector('.product-window');
    var rowEls = Array.prototype.slice.call(document.querySelectorAll('.pw-row'));
    var rowBtns = Array.prototype.slice.call(document.querySelectorAll('.pw-row-btn'));
    var filterBtns = Array.prototype.slice.call(document.querySelectorAll('.pw-filter'));
    var ROW_ORDER = rowEls.map(function (tr) { return tr.getAttribute('data-pw-row'); });
    var ROW_BY_ID = {};
    rowEls.forEach(function (tr) { ROW_BY_ID[tr.getAttribute('data-pw-row')] = tr; });
    var HERO_ROWS = window.HERO_ROWS_DATA;
    var CLASSIFIED = {};
    ROW_ORDER.forEach(function (id) { CLASSIFIED[id] = classifyRow(HERO_ROWS[id].row); });

    // KPI cards: file-level totals always constant 4 / 1 / 1 / 2 (truthful contract); unit ticks animate on emission.
    var KPI_KEYS = ['received', 'missing', 'duplicates', 'notification_issues'];
    var fullAgg = { received: 0, missing: 0, duplicates: 0, notification_issues: 0 };
    ROW_ORDER.forEach(function (id) {
      KPI_KEYS.forEach(function (k) { fullAgg[k] += CLASSIFIED[id].summary[k]; });
    });
    var kpiCards = Array.prototype.slice.call(document.querySelectorAll('.pw-kpi'));
    kpiCards.forEach(function (card, ci) {
      var num = card.querySelector('.pw-kpi-num');
      if (num) num.textContent = String(fullAgg[KPI_KEYS[ci]] || 0);
      var bar = card.querySelector('.pw-kpi-bar');
      if (bar && !bar.children.length) {
        for (var i = 0; i < 6; i++) { bar.appendChild(document.createElement('i')); }
      }
    });

    var elLiveState = document.getElementById('hero-live-state');
    var elLivePill = document.getElementById('hero-live-pill');
    var elProgress = document.getElementById('hero-live-progress');
    var elToggle = document.getElementById('hero-live-toggle');
    var elReplay = document.getElementById('hero-live-replay');
    var elBatchCells = document.getElementById('hl-bm-cells');
    var elReadout = document.getElementById('hl-active-readout');
    var elTrackFill = document.getElementById('hero-track-fill');
    var elPacket = document.getElementById('hero-packet'); // legacy compat element (visually hidden in new skins)
    var elHlVals = [1, 2, 3, 4, 5].map(function (n) { return document.getElementById('hl-val-' + n); });
    var elHlStages = Array.prototype.slice.call(document.querySelectorAll('.hl-stage'));

    var pwiMode = document.getElementById('pwi-mode');
    var pwiId = document.getElementById('pwi-event-id');
    var pwiTime = document.getElementById('pwi-event-time');
    var crmStep = document.getElementById('pwi-step-crm'), crmB = document.getElementById('pwi-badge-crm'), crmSub = document.getElementById('pwi-sub-crm');
    var dupStep = document.getElementById('pwi-step-dedup'), dupB = document.getElementById('pwi-badge-dedup'), dupSub = document.getElementById('pwi-sub-dedup');
    var ntfStep = document.getElementById('pwi-step-notice'), ntfB = document.getElementById('pwi-badge-notice'), ntfSub = document.getElementById('pwi-sub-notice');
    var outStep = document.getElementById('pwi-step-out'), outC = document.getElementById('pwi-out-counter'), outBox = document.getElementById('pwi-finding-out');
    var evBar = document.getElementById('pw-evidence-bar'), evTag = document.getElementById('pw-ev-tag'), evText = document.getElementById('pw-ev-text'), evTrace = document.getElementById('pw-trace-link');

    // Trace runtime state
    var simT = 0;
    var status = isReduced() ? 'reduced' : 'playing'; // playing | paused | manual | complete | reduced
    var userTouched = false;
    var curId = ROW_ORDER[0];
    var curStage = 1;
    var curS = 0;          // continuous position along record's path 0..1
    var curEmitted = false;
    function defaultMapChannel(s) { return { stage: stageFromS(s), emitted: s >= EMIT_S }; }
    var mapChannel = opts.mapChannel || defaultMapChannel;
    var tracedSet = {};    // committed rows (s >= EMIT_S or settled)
    var inspectedCacheKey = '';
    var filterMode = 'all';
    var hoverOverrideId = null;
    var inView = !('IntersectionObserver' in window);
    var manualDrive = false;
    var holdTargetId = null;
    var rafId = null;
    var lastWall = 0;
    var lastFocusBoundary = -1;

    // Visual springs for UI retargeting (bay settle / focus lift)
    var springs = {};
    ROW_ORDER.forEach(function (id, i) {
      springs[id] = { s: new Spring(0, 0.5, 0), lift: new Spring(0, 0.32, 0), focus: new Spring(0, 0.28, 0), idx: i };
    });
    var passProgress = {}; // 0..1 emission glow envelope per row
    ROW_ORDER.forEach(function (id) { passProgress[id] = new Spring(0, 0.35, 0); });

    // Group classification for three honest finding lanes (2 + 2 + 2 = 6):
    // lane 0: Clean receipt (finding = received) — evt_2041, evt_2091
    // lane 1: Notice attention (notification_failed, notification_unconfirmed) — evt_2080 (failed), evt_2072 (unconfirmed)
    // lane 2: CRM gap / repeat (missing, duplicate) — evt_2058 (missing), evt_2063 (duplicate)
    function laneOf(id) {
      var f = CLASSIFIED[id].finding;
      if (f === 'received' || f === 'none') return 0;
      if (f === 'notification_failed' || f === 'notification_unconfirmed') return 1;
      return 2;
    }
    var laneSlots = [[], [], []];
    ROW_ORDER.forEach(function (id) { laneSlots[laneOf(id)].push(id); });
    var slotIndexOf = {};
    Object.keys(laneSlots).forEach(function (l) { laneSlots[l].forEach(function (id, si) { slotIndexOf[id] = si; }); });

    function computeAgg() {
      var m = { received: 0, missing: 0, duplicates: 0, notification_issues: 0, unconfirmed: 0, failed: 0 };
      ROW_ORDER.forEach(function (id) {
        if (!tracedSet[id]) return;
        var c = CLASSIFIED[id];
        KPI_KEYS.forEach(function (k) { m[k] += c.summary[k]; });
        if (c.notifNorm === 'unconfirmed') m.unconfirmed++;
        if (c.notifNorm === 'failed') m.failed++;
      });
      return m;
    }

    function visibleOrder() {
      var v = ROW_ORDER.filter(function (id) { return ROW_BY_ID[id] && !ROW_BY_ID[id].hidden; });
      return v.length ? v : ROW_ORDER.slice();
    }

    function snapshot(nowMs) {
      return {
        direction: direction,
        status: status,
        simT: nowMs != null ? nowMs : simT,
        curId: curId,
        stage: curStage,
        s: curS,
        emitted: curEmitted || !!tracedSet[curId],
        tracedSet: Object.assign({}, tracedSet),
        agg: computeAgg(),
        fullAgg: fullAgg,
        laneOf: laneOf,
        laneSlots: laneSlots,
        slotIndexOf: slotIndexOf,
        rowOrder: ROW_ORDER.slice(),
        isReduced: isReduced(),
        springs: springs,
        passProgress: passProgress
      };
    }

    function renderInspector(id, st, emitted, modeText) {
      var c = CLASSIFIED[id];
      if (!c) return;
      var key = [id, st, emitted ? 1 : 0, modeText].join('|');
      if (key === inspectedCacheKey) return;
      var prevKey = inspectedCacheKey;
      inspectedCacheKey = key;
      if (pwiMode) pwiMode.textContent = modeText;
      if (pwiId) pwiId.textContent = id;
      if (pwiTime) {
        var et = String(HERO_ROWS[id].row.event_time || '');
        pwiTime.textContent = et.indexOf('T') !== -1 ? et.slice(11) : et;
        pwiTime.title = 'CSV event_time: ' + et;
      }
      if (st >= 2) {
        crmStep.setAttribute('data-state', (c.expected_status === 'delivered' && c.observedRaw !== 'delivered') || c.observedRaw === 'duplicate' ? 'flag' : 'pass');
        crmB.textContent = c.observed_status;
        crmSub.textContent = 'expected ' + c.expected_status + ' → observed ' + c.observedRaw;
      } else {
        crmStep.setAttribute('data-state', 'queued');
        crmB.textContent = 'queued';
        crmSub.textContent = 'awaiting CRM match check';
      }
      if (st >= 3) {
        dupStep.setAttribute('data-state', c.isDuplicate ? 'flag' : 'pass');
        dupB.textContent = c.isDuplicate ? 'duplicate' : 'clear';
        dupSub.textContent = c.dupRef ? 'duplicate_of → ' + c.dupRef : (c.observedRaw === 'duplicate' ? 'observed_status = duplicate' : 'duplicate_of empty · clear');
      } else {
        dupStep.setAttribute('data-state', 'queued');
        dupB.textContent = 'queued';
        dupSub.textContent = 'awaiting duplicate check';
      }
      if (st >= 4) {
        ntfStep.setAttribute('data-state', c.notifNorm === 'failed' ? 'flag' : (c.notifNorm === 'unconfirmed' ? 'pending' : (c.notifNorm === 'ok' ? 'pass' : 'neutral')));
        ntfB.textContent = c.notifNorm;
        ntfSub.textContent = 'notification_status: "' + (c.notifRaw || '(blank)') + '" → ' + c.notifNorm;
      } else {
        ntfStep.setAttribute('data-state', 'queued');
        ntfB.textContent = 'queued';
        ntfSub.textContent = 'awaiting owner notice check';
      }
      if (emitted) {
        var kind = findingKind(c.finding);
        outStep.setAttribute('data-finding-kind', kind);
        while (outBox.firstChild) outBox.removeChild(outBox.firstChild);
        var sp = document.createElement('span');
        sp.className = 'finding-pill ' + (kind === 'received' ? 'fp-received' : kind === 'pending' ? 'fp-pending' : 'fp-exception');
        setMonoLabel(sp, c.finding);
        outBox.appendChild(sp);
        var deltas = [];
        if (c.summary.received) deltas.push('received +1');
        if (c.summary.missing) deltas.push('missing +1');
        if (c.summary.duplicates) deltas.push('duplicates +1');
        if (c.summary.notification_issues) deltas.push('notice_issue +1');
        if (outC) outC.textContent = deltas.length ? deltas.join(' · ') : '0 counter delta';
      } else {
        outStep.setAttribute('data-finding-kind', 'partial');
        while (outBox.firstChild) outBox.removeChild(outBox.firstChild);
        var pend = document.createElement('span');
        pend.className = 'finding-pill is-queued-pill';
        pend.textContent = 'emits at stage 5';
        outBox.appendChild(pend);
        if (outC) outC.textContent = 'emits at stage 5/5';
      }
      if (prevKey) {
        var chain = document.getElementById('pwi-chain');
        if (chain && chain.animate && !isReduced()) {
          chain.animate([{ opacity: 0.72 }, { opacity: 1 }], { duration: 150, easing: 'linear' });
        }
      }
    }

    function renderLedgerUI(snap) {
      var statusMap = {
        playing: 'LIVE TRACE', paused: 'PAUSED', manual: 'SELECTED',
        complete: 'TRACE COMPLETE', reduced: 'STATIC TRACE'
      };
      var badgeTxt = statusMap[status] || 'READY';
      if (elLiveState && elLiveState.textContent !== badgeTxt) elLiveState.textContent = badgeTxt;
      if (elLivePill) {
        elLivePill.classList.toggle('is-live', status === 'playing');
        elLivePill.classList.toggle('is-done', status === 'complete' || status === 'reduced');
      }
      if (heroWin) {
        heroWin.setAttribute('data-motion-status', status);
        heroWin.classList.toggle('is-playing', status === 'playing');
        heroWin.classList.toggle('is-paused', status !== 'playing');
      }

      // Toggle button semantics
      if (elToggle) {
        if (isReduced()) elToggle.textContent = 'Next record';
        else if (status === 'playing') elToggle.textContent = 'Pause';
        else if (status === 'complete') elToggle.textContent = 'Replay trace';
        else elToggle.textContent = 'Resume';
        elToggle.setAttribute('aria-pressed', status === 'playing' ? 'true' : 'false');
      }
      if (elProgress) {
        var txt;
        var c = CLASSIFIED[curId];
        if (status === 'reduced') txt = 'Reduced motion · full evidence · ' + curId;
        else if (status === 'manual') txt = 'Selected ' + curId + ' · full evidence';
        else if (status === 'complete') txt = 'Batch complete · 6/6 rows emitted · ' + curId;
        else if (status === 'paused') txt = 'Paused · row ' + (ROW_ORDER.indexOf(curId) + 1) + ' of 6 · stage ' + curStage + '/5';
        else txt = 'Tracing row ' + (ROW_ORDER.indexOf(curId) + 1) + ' of 6 · stage ' + curStage + '/5';
        if (elProgress.textContent !== txt) elProgress.textContent = txt;
      }

      // Legacy hidden hook sync for compatibility probes
      if (elPacket) { elPacket.textContent = curId; elPacket.style.left = (8 + curS * 86).toFixed(2) + '%'; }
      if (elTrackFill) elTrackFill.style.width = (curS * 100).toFixed(2) + '%';
      var views = buildStageViews(CLASSIFIED[curId]);
      var vals = [c.expected_status, c.observed_status, c.isDuplicate ? 'duplicate' : 'no dup', c.notifNorm, c.finding];
      elHlStages.forEach(function (li, i) {
        var n = i + 1;
        li.classList.remove('is-pass', 'is-flag', 'is-pend', 'is-neutral', 'is-cur');
        li.classList.add(n <= curStage ? stateCls(views[i].state) : 'is-neutral');
        if (n === curStage) li.classList.add('is-cur');
        if (elHlVals[i]) elHlVals[i].textContent = n <= curStage ? vals[i] : '···';
      });

      // Batch cells & KPI contribution ticks (only committed rows light full; current row shows progress softly)
      var cells = elBatchCells ? elBatchCells.children : [];
      ROW_ORDER.forEach(function (id, i) {
        var tr = ROW_BY_ID[id];
        if (!tr) return;
        var isCur = id === curId;
        var isSelected = id === curId;
        var isTraced = !!tracedSet[id];
        tr.classList.toggle('is-traced', isTraced);
        tr.classList.toggle('is-live-cur', isCur && status !== 'manual' && status !== 'complete');
        tr.classList.toggle('is-selected', isSelected);
        if (isSelected) tr.setAttribute('aria-current', 'true'); else tr.removeAttribute('aria-current');
        tr.style.setProperty('--row-progress', isCur && !isTraced ? String(clamp(curStage / 5, 0, 1)) : (isTraced ? '1' : '0'));
        tr.setAttribute('data-row-progress', isTraced ? '1' : (isCur ? (curStage / 5).toFixed(2) : '0'));
        var btn = tr.querySelector('.pw-row-btn');
        if (btn) btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        if (cells[i]) {
          cells[i].classList.toggle('is-done', isTraced);
          cells[i].classList.toggle('is-cur', isCur);
        }
      });

      var liveAgg = computeAgg();
      var isTableMode = heroWin && heroWin.getAttribute('data-live-subview') === 'table';
      var displayAgg = (!isTableMode && (status === 'playing' || status === 'paused')) ? liveAgg : fullAgg;
      kpiCards.forEach(function (card, ci) {
        var k = KPI_KEYS[ci];
        var numEl = card.querySelector('.pw-kpi-num');
        var nextNum = String(displayAgg[k] || 0);
        if (numEl && numEl.textContent !== nextNum) numEl.textContent = nextNum;
        var key = CLASSIFIED[curId].summary[k] > 0;
        card.classList.toggle('is-contributing', !!tracedSet[curId] && key);
        var ticks = card.querySelectorAll('.pw-kpi-bar i');
        ticks.forEach(function (tk, ti) {
          var tid = ROW_ORDER[ti];
          var lights = tracedSet[tid] && CLASSIFIED[tid].summary[k] > 0;
          tk.classList.toggle('u-on', lights);
          tk.classList.toggle('is-cell-now', lights && tid === curId);
        });
      });

      // Evidence bar text (exact existing wording when full evidence shown)
      var item = HERO_ROWS[curId];
      if (evBar) evBar.setAttribute('data-finding-kind', findingKind(item.finding));
      if (status === 'manual' || status === 'complete' || status === 'reduced' || curEmitted) {
        if (evTag) evTag.textContent = 'EVIDENCE · ' + curId + ' · ' + item.finding;
        setEvParts(evText, item.parts);
      } else {
        var stShort = ['CSV ingest', 'CRM match', 'Dedup check', 'Owner notice', 'Evidence emit'][curStage - 1];
        if (evTag) evTag.textContent = (status === 'paused' ? 'PAUSED TRACE · ' : 'TRACE · ') + curId + ' · stage ' + curStage + '/5';
        setEvParts(evText, [{ t: stShort + ': ' + views[curStage - 1].verdict + '. ' }, { code: 'finding' }, { t: ' emits only after the 5th check completes.' }]);
      }
      if (evTrace) {
        evTrace.setAttribute('data-scenario-target', item.scenario);
        evTrace.href = '#audit-pipeline';
      }

      var modeText = status === 'playing' ? 'LIVE TRACE' : status === 'paused' ? 'PAUSED' : status === 'manual' ? 'SELECTED' : status === 'complete' ? 'BATCH COMPLETE' : 'STATIC VIEW';
      renderInspector(curId, curEmitted ? 5 : curStage, curEmitted, modeText);

      if (elReadout) {
        var msg = curId + ' · 0' + curStage + '/05 · ' + (curEmitted ? 'emit ' + CLASSIFIED[curId].finding : 'check ' + curStage) + (status === 'playing' ? ' · ' + (simT / 1000).toFixed(1) + 's' : '');
        if (elReadout.textContent !== msg) elReadout.textContent = msg;
      }
      // Per-row phase info exposed to visual layers
      snap.agg = computeAgg();
      snap.curStage = curStage;
      snap.s = curS;
      snap.emitted = !!tracedSet[curId] || mapChannel(curS, curId).emitted;
    }

    // Compute row phase data for ALL 6 rows given current status & simT
    function computeRowPhases() {
      var out = {};
      ROW_ORDER.forEach(function (id, i) {
        var u = clamp((simT - i * TOKENS.stepMs) / TOKENS.travelMs, 0, 1);
        out[id] = {
          index: i,
          u: u,
          travelU: u,
          s: u >= 1 ? 1 : softCruiseGentle(u), // eased continuous channel position (reaches 1 at u=1)
          rawU: u,
          active: simT >= i * TOKENS.stepMs && simT < (i + 1) * TOKENS.stepMs,
          started: simT >= i * TOKENS.stepMs,
          dwellU: u >= 1 ? clamp((simT - (i * TOKENS.stepMs + TOKENS.travelMs)) / TOKENS.holdMs, 0, 1) : 0
        };
      });
      return out;
    }

    function stepSimulation(dtMs) {
      var dt = Math.min(dtMs, 80) / 1000;
      if (status === 'playing') {
        simT += dtMs;
        if (simT >= TOKENS.batchMs + 2800) {
          // Continuous living loop: smoothly restart next audit pass unless user paused/selected
          simT = 0;
          tracedSet = {};
          curId = ROW_ORDER[0];
          curStage = 1;
          curS = 0;
          curEmitted = false;
        } else if (simT >= TOKENS.batchMs + 600) {
          curId = 'evt_2058';
          curStage = 5;
          curS = 1; curEmitted = true;
          ROW_ORDER.forEach(function (id) { tracedSet[id] = true; });
        } else {
          var idx = Math.min(ROW_ORDER.length - 1, Math.floor(simT / TOKENS.stepMs));
          var localT = simT - idx * TOKENS.stepMs;
          curId = ROW_ORDER[idx];
          var u = clamp(localT / TOKENS.travelMs, 0, 1);
          // Path progress: reach s=1 (bay slot) by end of travel; emit at EMIT_S
          curS = u >= 1 ? 1 : softCruiseGentle(u);
          var cm = mapChannel(curS, curId);
          curStage = cm.stage;
          curEmitted = cm.emitted;
          // Once a row passes its physical emission threshold its summary contribution commits
          ROW_ORDER.forEach(function (id, ri) {
            var rowU = clamp((simT - ri * TOKENS.stepMs) / TOKENS.travelMs, 0, 1);
            if (rowU > 0) {
              var rs = rowU >= 1 ? 1 : softCruiseGentle(rowU);
              if (mapChannel(rs, id).emitted) tracedSet[id] = true;
            }
          });
          // When tracing a specific hero-selected lead, pause cleanly on its emitted verdict
          if (holdTargetId && curId === holdTargetId && u >= 1) {
            tracedSet[holdTargetId] = true;
            curS = 1;
            curStage = 5;
            curEmitted = true;
            status = 'manual';
            holdTargetId = null;
          }
        }
      }
      // Springs always step with real dt (UI retargeting must feel responsive even when trace is paused)
      ROW_ORDER.forEach(function (id) {
        var sp = springs[id];
        var targetFocus = (id === curId) ? 1 : 0;
        sp.focus.target = targetFocus;
        sp.focus.step(dt);
        sp.lift.target = targetFocus;
        sp.lift.step(dt);
        var isEm = !!tracedSet[id];
        passProgress[id].target = isEm ? 1 : 0;
        passProgress[id].step(dt);
      });
      return snapshot();
    }

    var lastSnapshot = snapshot();
    function tick(wallNow) {
      rafId = null;
      if (manualDrive) return;
      var activelyVisible = inView && !document.hidden;
      if (!activelyVisible) {
        lastWall = 0;
        return;
      }
      var dtMs = lastWall ? Math.min(64, wallNow - lastWall) : 16.67;
      lastWall = wallNow;
      var shouldAdvanceSim = status === 'playing' && activelyVisible;
      var anySpringActive = ROW_ORDER.some(function (id) {
        return !springs[id].focus.settled() || !passProgress[id].settled();
      });
      if (shouldAdvanceSim || anySpringActive) {
        if (!shouldAdvanceSim) {
          var savedStatus = status;
          status = 'paused';
          // step springs only
          stepSimulation(dtMs);
          status = savedStatus;
        } else {
          stepSimulation(dtMs);
        }
        var snap = snapshot();
        snap.rowPhases = computeRowPhases();
        lastSnapshot = snap;
        renderLedgerUI(snap);
        if (opts.render) opts.render(snap);
      }
      if (shouldAdvanceSim || anySpringActive) {
        rafId = requestAnimationFrame(tick);
      } else {
        lastWall = 0;
      }
    }
    function allSettled() {
      return ROW_ORDER.every(function (id) { return springs[id].focus.settled() && passProgress[id].settled(); });
    }
    function ensureRaf() {
      if (manualDrive || rafId !== null) return;
      if (!inView || document.hidden) return;
      lastWall = 0;
      rafId = requestAnimationFrame(tick);
    }

    function syncStaticCompleteState(selectedId) {
      simT = TOKENS.batchMs + 600;
      ROW_ORDER.forEach(function (id) { tracedSet[id] = true; });
      curId = selectedId || 'evt_2058';
      curS = 1; curStage = 5; curEmitted = true;
    }

    function selectManual(id) {
      if (!CLASSIFIED[id]) return;
      userTouched = true;
      holdTargetId = null;
      window.__totameSelectedId = id;
      status = isReduced() ? 'reduced' : 'manual';
      curId = id;
      curS = 1; curStage = 5; curEmitted = true;
      tracedSet[id] = true; // row's own rule contribution is known; keep others as previously tallied
      if (status === 'reduced') tracedSet = (function () { var t = {}; ROW_ORDER.forEach(function (x) { t[x] = true; }); return t; })();
      var snap = snapshot();
      snap.rowPhases = computeRowPhases();
      lastSnapshot = snap;
      renderLedgerUI(snap);
      if (opts.render) opts.render(snap);
      if (!isReduced()) ensureRaf();
    }

    // Controls
    if (elToggle) {
      elToggle.disabled = false;
      elToggle.addEventListener('click', function () {
        userTouched = true;
        if (isReduced()) {
          var vis = visibleOrder();
          var nextId = vis[(vis.indexOf(curId) + 1) % vis.length];
          selectManual(nextId);
          return;
        }
        if (status === 'playing') {
          status = 'paused';
        } else if (status === 'complete') {
          restartTrace();
          return;
        } else {
          status = 'playing';
          if (status === 'playing' && curS >= 1) {
            // resume from next row if we were manually on a completed row
            var vi = visibleOrder().indexOf(curId);
            var nextIdx = ROW_ORDER.indexOf(visibleOrder()[(vi + 1) % visibleOrder().length]);
            if (nextIdx >= 0) simT = nextIdx * TOKENS.stepMs;
          }
        }
        var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
        renderLedgerUI(snap);
        ensureRaf();
      });
    }
    function restartTrace() {
      userTouched = true;
      if (isReduced()) {
        status = 'reduced';
        syncStaticCompleteState('evt_2058');
      } else {
        simT = 0; status = 'playing'; curId = ROW_ORDER[0]; curS = 0; curStage = 1; curEmitted = false; tracedSet = {};
        ROW_ORDER.forEach(function (id) {
          springs[id].s.x = 0; springs[id].s.target = 0; springs[id].s.v = 0;
        });
      }
      var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
      renderLedgerUI(snap);
      if (opts.render) opts.render(snap);
      ensureRaf();
    }
    if (elReplay) {
      elReplay.disabled = false;
      elReplay.addEventListener('click', restartTrace);
    }

    rowBtns.forEach(function (btn) {
      btn.disabled = false;
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        selectManual(btn.getAttribute('data-pw-select'));
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        var visBtns = rowBtns.filter(function (b) { return b.checkVisibility(); });
        var vi = visBtns.indexOf(btn);
        var nxt = visBtns[(vi + (e.key === 'ArrowDown' ? 1 : -1) + visBtns.length) % visBtns.length];
        if (nxt) { nxt.focus(); selectManual(nxt.getAttribute('data-pw-select')); }
      });
    });
    rowEls.forEach(function (tr) {
      tr.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.pw-row-btn')) return;
        selectManual(tr.getAttribute('data-pw-row'));
      });
    });
    filterBtns.forEach(function (fb) {
      fb.addEventListener('click', function () {
        filterMode = fb.getAttribute('data-pw-filter') || 'all';
        filterBtns.forEach(function (b) {
          var on = b === fb;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        rowEls.forEach(function (tr) {
          var id = tr.getAttribute('data-pw-row');
          var f = CLASSIFIED[id].finding;
          tr.hidden = !(filterMode === 'all' || (filterMode === 'issue' && f !== 'received') || (filterMode === 'clean' && (f === 'received')));
        });
        if (ROW_BY_ID[curId] && ROW_BY_ID[curId].hidden) {
          selectManual(visibleOrder()[0]);
        }
        ensureRaf();
      });
    });
    if (evTrace) {
      evTrace.addEventListener('click', function () {
        if (opts.onTraceLink) opts.onTraceLink(curId, HERO_ROWS[curId].row);
      });
    }

    function stageRow(id) {
      if (!CLASSIFIED[id]) return;
      userTouched = true;
      window.__totameSelectedId = id;
      if (isReduced()) {
        selectManual(id);
        return;
      }
      var idx = ROW_ORDER.indexOf(id);
      if (idx < 0) {
        selectManual(id);
        return;
      }
      holdTargetId = null;
      status = 'paused';
      simT = idx * TOKENS.stepMs;
      curId = id;
      curS = 0;
      curStage = 1;
      curEmitted = false;
      tracedSet = {};
      for (var i = 0; i < idx; i++) tracedSet[ROW_ORDER[i]] = true;
      ROW_ORDER.forEach(function (rid, ri) {
        var initS = ri < idx ? 1 : 0;
        springs[rid].s.x = initS;
        springs[rid].s.target = initS;
        springs[rid].s.v = 0;
      });
      var snap = snapshot();
      snap.rowPhases = computeRowPhases();
      lastSnapshot = snap;
      renderLedgerUI(snap);
      if (opts.render) opts.render(snap, { instant: true });
    }

    function traceRow(id, traceOpts) {
      if (!CLASSIFIED[id]) return;
      userTouched = true;
      window.__totameSelectedId = id;
      if (isReduced()) {
        selectManual(id);
        return;
      }
      var idx = ROW_ORDER.indexOf(id);
      if (idx < 0) {
        selectManual(id);
        return;
      }
      holdTargetId = (traceOpts && traceOpts.holdAtEnd) ? id : null;
      status = 'playing';
      simT = idx * TOKENS.stepMs;
      curId = id;
      curS = 0;
      curStage = 1;
      curEmitted = false;
      tracedSet = {};
      for (var i = 0; i < idx; i++) tracedSet[ROW_ORDER[i]] = true;
      ROW_ORDER.forEach(function (rid, ri) {
        var initS = ri < idx ? 1 : 0;
        springs[rid].s.x = initS;
        springs[rid].s.target = initS;
        springs[rid].s.v = 0;
      });
      var snap = snapshot();
      snap.rowPhases = computeRowPhases();
      lastSnapshot = snap;
      renderLedgerUI(snap);
      if (opts.render) opts.render(snap);
      inView = true;
      ensureRaf();
    }

    // Pause sim clock offscreen or when tab hidden (zero offscreen DOM mutations)
    if ('IntersectionObserver' in window && stageRoot) {
      try {
        var io = new IntersectionObserver(function (entries) {
          inView = entries[0] ? entries[0].isIntersecting : true;
          if (inView) {
            ensureRaf();
          } else if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
            lastWall = 0;
          }
        }, { threshold: 0.02 });
        io.observe(stageRoot);
      } catch (_) {}
    }
    document.addEventListener('visibilitychange', function () {
      lastWall = 0;
      if (!document.hidden) ensureRaf();
    });
    if (mqRM.addEventListener) {
      mqRM.addEventListener('change', function () {
        if (isReduced()) {
          status = 'reduced';
          syncStaticCompleteState(curId);
          if (opts.resetVisual) opts.resetVisual();
        } else {
          status = 'paused';
          curS = 1; curStage = 5;
          ROW_ORDER.forEach(function (id) { tracedSet[id] = true; });
        }
        var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
        renderLedgerUI(snap);
        if (opts.render) opts.render(snap);
        ensureRaf();
      });
    }

    window.__heroMotion = {
      tokens: TOKENS,
      getState: function () {
        var s = snapshot(); s.rowPhases = computeRowPhases(); return s;
      },
      setManualDrive: function (on) {
        manualDrive = !!on;
        if (manualDrive && rafId) { cancelAnimationFrame(rafId); rafId = null; }
        if (!manualDrive) ensureRaf();
      },
      advance: function (ms) {
        var remaining = ms, step = 1000 / 60;
        while (remaining > 0.001) {
          var d = Math.min(step, remaining);
          remaining -= d;
          stepSimulation(d);
        }
        var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
        renderLedgerUI(snap);
        if (opts.render) opts.render(snap, { instant: true });
        return snap;
      },
      pause: function () {
        if (isReduced()) return;
        status = 'paused';
        var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
        renderLedgerUI(snap); if (opts.render) opts.render(snap);
      },
      resume: function () { if (!isReduced()) { holdTargetId = null; status = 'playing'; ensureRaf(); } },
      restart: restartTrace,
      select: selectManual,
      stageRow: stageRow,
      traceRow: traceRow,
      snapshotRender: function () {
        var snap = snapshot(); snap.rowPhases = computeRowPhases(); lastSnapshot = snap;
        renderLedgerUI(snap); if (opts.render) opts.render(snap, { instant: true });
      }
    };

    // Initial state
    if (isReduced()) {
      status = 'reduced';
      syncStaticCompleteState('evt_2058');
    } else {
      simT = 0; curId = ROW_ORDER[0]; curS = 0; curStage = 1; curEmitted = false; tracedSet = {};
    }
    var initSnap = snapshot(); initSnap.rowPhases = computeRowPhases(); lastSnapshot = initSnap;
    renderLedgerUI(initSnap);
    if (opts.init) opts.init();
    if (opts.render) opts.render(initSnap);
    if (!isReduced()) ensureRaf();
  }

  window.MotionCore = {
    tokens: TOKENS,
    isReduced: isReduced,
    clamp: clamp,
    lerp: lerp,
    smoothstep: smoothstep,
    softCruise: softCruiseGentle,
    easeOutCubic: easeOutCubic,
    CubicPath: CubicPath,
    SplinePath: SplinePath,
    GATE_S: GATE_S,
    EMIT_S: EMIT_S,
    stageFromS: stageFromS,
    findingKind: findingKind,
    setMonoLabel: setMonoLabel,
    renderKvStable: renderKvStable,
    createController: createController
  };
})();


  /* Pipeline v3 — continuous physical gate passage, no auto-cycle loop, honest pending states.
     Preserves scenario CSV contract, rule priority, handoff detail:{row} and all DOM IDs. */
  var pipeSection = document.getElementById('audit-pipeline');
  if (pipeSection) (function initPipelineTraceV3() {
    'use strict';
    var MC = window.MotionCore;
    var stageEls = Array.prototype.slice.call(pipeSection.querySelectorAll('.pipe-stage'));
    var railSteps = Array.prototype.slice.call(pipeSection.querySelectorAll('.rail-step'));
    var railEl = document.getElementById('pipe-rail');
    var tokenEl = document.getElementById('pipe-token');
    var scenBtns = Array.prototype.slice.call(pipeSection.querySelectorAll('.pipe-scenario'));
    var replayBtn = document.getElementById('pipe-replay');
    var pauseBtn = document.getElementById('pipe-pause');
    var nextBtn = document.getElementById('pipe-next');
    var cycleBtn = document.getElementById('pipe-cycle');
    var modeTag = document.getElementById('pipe-mode-tag');
    var progressLabel = document.getElementById('pipe-progress-label');
    var liveEl = document.getElementById('pipe-live');
    var csvCode = document.getElementById('pipe-csv-code');
    var readMapEl = document.getElementById('pipe-read-map');
    var trailEl = document.getElementById('pipe-evidence-trail');
    var boardEl = pipeSection.querySelector('.pipe-board');
    var outPanel = document.getElementById('pipe-output-panel');
    var outPill = document.getElementById('pipe-out-pill');
    var outFinding = document.getElementById('pipe-out-finding');
    var outObserved = document.getElementById('pipe-out-observed');
    var outSummary = document.getElementById('pipe-out-summary');
    var meaningEl = document.getElementById('pipe-meaning');
    var boundaryTextEl = document.getElementById('pipe-boundary-text');
    var payloadEls = [1, 2, 3, 4].map(function (n) { return document.getElementById('rail-payload-' + n); });
    var gateEls = [1, 2, 3, 4, 5].map(function (n) { return pipeSection.querySelector('.rgp-gate[data-gate-stage="' + n + '"]'); });

    var PRESET_ORDER = ['normal', 'missing', 'duplicate', 'failed', 'unconfirmed'];
    var CSV_COLS = ['event_id', 'expected_status', 'observed_status', 'duplicate_of', 'notification_status', 'event_time'];
    var STAGE_NOW_COLS = { 1: ['event_id', 'expected_status'], 2: ['observed_status'], 3: ['duplicate_of'], 4: ['notification_status'], 5: [] };
    var STAGE_MAP_TEXT = {
      0: 'Approaching stage 1/5 · moving CSV row to CSV input gate',
      1: 'Stage 1/5 · reading event_id and expected_status from CSV row',
      2: 'Stage 2/5 · comparing expected_status with observed_status',
      3: 'Stage 3/5 · checking duplicate_of and duplicate status',
      4: 'Stage 4/5 · classifying notification_status into ok / failed / unconfirmed',
      5: 'Stage 5/5 · priority resolved · emitting finding and row counters'
    };
    // Knot positions p -> rail horizontal fraction: entry p=-1 -> 2%, gates 0..4 -> 12%..88%, exit p=5 -> 98%
    var POS_KNOTS = [
      { p: -1, x: 0.02 }, { p: 0, x: 0.12 }, { p: 1, x: 0.31 }, { p: 2, x: 0.50 },
      { p: 3, x: 0.69 }, { p: 4, x: 0.88 }, { p: 5, x: 0.98 }
    ];
    var ENTRY_POS = -1, OUT_POS = 5;
    var SEG_MS = 680;          // time per gate-to-gate leg
    var MOVE_FRAC = 0.70;      // first 70% moves to gate, last 30% dwells & reads
    var TOTAL_MS = SEG_MS * 5; // 3400ms to complete 5 gates
    var HOLD_DONE_MS = 1450;   // pause at emitted evidence before next scenario (only when autoCycle on)

    var currentKey = 'missing';
    var evaluatedStages = 5;
    var simMs = TOTAL_MS;
    var playing = false;
    var autoCycle = false;
    var userPinned = false;
    var pipeInView = true;
    var autoStartedOnce = false;
    var rafId = null;
    var lastWall = 0;
    var beamEl = null;
    var entryDot = null, exitDot = null;
    var railWCache = 0, railHCache = 0, lineYCache = 56;
    var lastTokenPosKey = '';

    if (railEl) {
      beamEl = document.createElement('div');
      beamEl.className = 'pipe-rail-beam';
      beamEl.setAttribute('aria-hidden', 'true');
      railEl.insertBefore(beamEl, railEl.firstChild);
      entryDot = document.createElement('span');
      entryDot.className = 'rail-end-port rail-port-in mono';
      entryDot.textContent = 'IN';
      exitDot = document.createElement('span');
      exitDot.className = 'rail-end-port rail-port-out mono';
      exitDot.textContent = 'OUT';
      railEl.appendChild(entryDot);
      railEl.appendChild(exitDot);
    }

    function xFracAtPos(p) {
      if (p <= POS_KNOTS[0].p) return POS_KNOTS[0].x;
      for (var i = 1; i < POS_KNOTS.length; i++) {
        var a = POS_KNOTS[i - 1], b = POS_KNOTS[i];
        if (p <= b.p) {
          var u = (p - a.p) / (b.p - a.p);
          return a.x + (b.x - a.x) * u;
        }
      }
      return POS_KNOTS[POS_KNOTS.length - 1].x;
    }

    function measureRail() {
      if (!railEl) return;
      railWCache = railEl.clientWidth || 1000;
      railHCache = railEl.clientHeight || 100;
      if (window.innerWidth < 1024) lineYCache = 30;
      else lineYCache = 54;
    }

    function positionTokenAtPos(p, instant) {
      if (!railEl || !tokenEl) return;
      measureRail();
      var xf = xFracAtPos(p);
      var x = xf * railWCache;
      var y = lineYCache;
      var tw = tokenEl.offsetWidth || 76, th = tokenEl.offsetHeight || 26;
      tokenEl.classList.toggle('is-raf-driven', instant === 'raf');
      var tx = (x - tw / 2).toFixed(2) + 'px', ty = (y - th / 2).toFixed(2) + 'px';
      var key = tx + '|' + ty + '|' + (instant === 'raf' ? 'r' : 's');
      if (key === lastTokenPosKey) return;
      lastTokenPosKey = key;
      tokenEl.hidden = false;
      tokenEl.style.left = '0px';
      tokenEl.style.top = '0px';
      tokenEl.style.transform = 'translate3d(' + tx + ',' + ty + ',0)';
      var lineP = MC.clamp((xf - POS_KNOTS[0].x) / (POS_KNOTS[POS_KNOTS.length - 1].x - POS_KNOTS[0].x), 0, 1);
      if (beamEl) beamEl.style.transform = 'scaleX(' + lineP.toFixed(4) + ')';
      payloadEls.forEach(function (pel, pi) {
        if (!pel || window.innerWidth < 1024) return;
        var mx = ((POS_KNOTS[pi + 1].x + POS_KNOTS[pi + 2].x) / 2) * 100;
        pel.style.left = mx.toFixed(3) + '%';
      });
      if (boardEl) boardEl.style.setProperty('--pipe-spine-pct', ((evaluatedStages / 5) * 100).toFixed(1) + '%');
    }

    function setCodeLabel(el, text) {
      if (!el) return;
      while (el.firstChild) el.removeChild(el.firstChild);
      var parts = String(text).split('_');
      parts.forEach(function (part, i) {
        el.appendChild(document.createTextNode(i < parts.length - 1 ? part + '_' : part));
        if (i < parts.length - 1) el.appendChild(document.createElement('wbr'));
      });
    }

    function paintGate(n, stateCls, badge, val, isWinner, monoVal) {
      var el = gateEls[n - 1];
      if (el) {
        el.classList.remove('is-pass', 'is-flag', 'is-pend', 'is-wait', 'is-winner');
        if (stateCls) el.classList.add(stateCls);
        if (isWinner) el.classList.add('is-winner');
      }
      var b = document.getElementById('pg-badge-' + n);
      var v = document.getElementById('pg-val-' + n);
      if (b && b.textContent !== badge) b.textContent = badge;
      if (v) {
        if (monoVal) setCodeLabel(v, val);
        else if (v.textContent !== val) v.textContent = val;
      }
    }

    function renderRuleGates(res, stageCount) {
      var FIELD_CTX = ['event_id + expected', 'observed_status', 'duplicate_of', 'notification_status'];
      paintGate(1, stageCount >= 1 ? 'is-pass' : 'is-wait', stageCount >= 1 ? 'LOADED' : (stageCount === 0 ? 'EN ROUTE' : 'QUEUED'), stageCount >= 1 ? res.event_id : 'input: ' + FIELD_CTX[0], false, false);
      if (stageCount < 2) {
        paintGate(2, 'is-wait', stageCount + 1 === 2 ? 'EN ROUTE' : 'QUEUED', 'input: observed_status', false, false);
      } else if (res.expected_status === 'delivered' && res.observedRaw === 'delivered') {
        paintGate(2, 'is-pass', 'MATCH', 'delivered = delivered', false, false);
      } else if (res.expected_status === 'delivered') {
        paintGate(2, 'is-flag', 'GAP', 'delivered -> ' + res.observed_status, false, false);
      } else if (res.observedRaw === 'delivered') {
        paintGate(2, 'is-pass', 'NOT EXP.', 'not_expected · delivered', false, false);
      } else {
        paintGate(2, '', 'NOT EXP.', 'expected not_expected', false, false);
      }

      if (stageCount < 3) {
        paintGate(3, 'is-wait', stageCount + 1 === 3 ? 'EN ROUTE' : 'QUEUED', 'input: duplicate_of', false, false);
      } else if (res.isDuplicate) {
        paintGate(3, 'is-flag', 'YES', res.dupRef ? 'duplicate_of: ' + res.dupRef : 'observed: duplicate', false, false);
      } else {
        paintGate(3, 'is-pass', 'NO', 'no ref · not duplicate', false, false);
      }

      if (stageCount < 4) {
        paintGate(4, 'is-wait', stageCount + 1 === 4 ? 'EN ROUTE' : 'QUEUED', 'input: notification_status', false, false);
      } else if (res.notifNorm === 'failed') {
        paintGate(4, 'is-flag', 'FAILED', res.notifRaw + ' -> failed', false, false);
      } else if (res.notifNorm === 'unconfirmed') {
        paintGate(4, 'is-pend', 'UNCONFIRMED', res.notifRaw + ' -> unconfirmed', false, false);
      } else if (res.notifNorm === 'ok') {
        paintGate(4, 'is-pass', 'OK', res.notifRaw + ' -> ok', false, false);
      } else {
        paintGate(4, '', 'NONE', (res.notifRaw || '(blank)') + ' -> none', false, false);
      }

      if (stageCount < 5) {
        paintGate(5, 'is-wait', stageCount + 1 === 5 ? 'GATED' : 'QUEUED', 'emits after G1–G4', false, false);
      } else {
        var wCls = (res.finding === 'received' || res.finding === 'none') ? 'is-pass' : (res.finding === 'notification_unconfirmed' ? 'is-pend' : 'is-flag');
        paintGate(5, wCls, 'FINDING', res.finding, true, true);
      }
    }

    function renderCsvCode(row, stageCount) {
      if (!csvCode) return;
      while (csvCode.firstChild) csvCode.removeChild(csvCode.firstChild);
      var nowCols = STAGE_NOW_COLS[stageCount] || [];
      CSV_COLS.forEach(function (col, i) {
        var hs = document.createElement('span');
        hs.className = 'csv-tok csv-head';
        hs.setAttribute('data-csv-col', col);
        hs.textContent = col;
        if (nowCols.indexOf(col) !== -1) hs.classList.add('is-col-now');
        else if (isColReadAt(col, stageCount)) hs.classList.add('is-col-read');
        csvCode.appendChild(hs);
        if (i < CSV_COLS.length - 1) {
          csvCode.appendChild(document.createTextNode(','));
          csvCode.appendChild(document.createElement('wbr'));
        }
      });
      csvCode.appendChild(document.createTextNode('\n'));
      CSV_COLS.forEach(function (col, i) {
        var vs = document.createElement('span');
        vs.className = 'csv-tok csv-val';
        vs.setAttribute('data-csv-col', col);
        vs.textContent = String(row[col] == null ? '' : row[col]);
        if (nowCols.indexOf(col) !== -1) vs.classList.add('is-col-now');
        else if (isColReadAt(col, stageCount)) vs.classList.add('is-col-read');
        csvCode.appendChild(vs);
        if (i < CSV_COLS.length - 1) {
          csvCode.appendChild(document.createTextNode(','));
          csvCode.appendChild(document.createElement('wbr'));
        }
      });
      CSV_COLS.forEach(function (col) {
        var cellEl = document.getElementById('csvf-' + col);
        if (!cellEl) return;
        var rawVal = String(row[col] == null ? '' : row[col]);
        if (cellEl.textContent !== (rawVal === '' ? '(empty)' : rawVal)) cellEl.textContent = rawVal === '' ? '(empty)' : rawVal;
        var cellWrap = cellEl.parentElement;
        if (cellWrap) {
          cellWrap.classList.toggle('is-col-now', nowCols.indexOf(col) !== -1);
          cellWrap.classList.toggle('is-col-read', isColReadAt(col, stageCount) && nowCols.indexOf(col) === -1);
        }
      });
    }

    function isColReadAt(col, stageCount) {
      if (stageCount < 1) return false;
      if (col === 'event_id' || col === 'expected_status') return stageCount >= 1;
      if (col === 'observed_status') return stageCount >= 2;
      if (col === 'duplicate_of') return stageCount >= 3;
      if (col === 'notification_status') return stageCount >= 4;
      return false;
    }

    function shortCrmToken(res) {
      if (res.observedRaw === 'duplicate') return 'obs_duplicate';
      if (res.expected_status === 'delivered' && res.observedRaw === 'delivered') return 'delivered';
      if (res.expected_status === 'delivered') return 'gap_' + res.observed_status;
      return res.observedRaw === 'delivered' ? 'observed_not_exp' : 'not_expected';
    }

    var PENDING_KVS = [
      [['field', 'event_id + expected'], ['status', 'approaching gate 1']],
      [['field', 'observed_status'], ['status', 'awaiting gate 2 arrival']],
      [['field', 'duplicate_of'], ['status', 'awaiting gate 3 arrival']],
      [['field', 'notification_status'], ['status', 'awaiting gate 4 arrival']],
      [['depends on', 'gates G1–G4'], ['status', 'finding not emitted']]
    ];
    var STAGE_TITLES = ['CSV input', 'CRM record receipt', 'Duplicate check', 'Owner notification', 'Audit evidence output'];

    function renderTrace(stageCount, announce, moveMode) {
      var sc = SCENARIOS[currentKey] || SCENARIOS.unconfirmed;
      var res = classifyRow(sc.row);
      var views = buildStageViews(res);
      evaluatedStages = stageCount;

      scenBtns.forEach(function (b) {
        var active = b.getAttribute('data-scenario') === currentKey;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      stageEls.forEach(function (el, idx) {
        var n = idx + 1;
        var view = views[idx];
        var isEvaluated = n <= stageCount;
        el.setAttribute('data-state', isEvaluated ? view.state : 'waiting');
        el.classList.toggle('is-current-stage', n === stageCount || (n === stageCount + 1 && stageCount < 5 && (playing || stageCount < 5 && moveMode === 'raf')));
        var verdictEl = document.getElementById('ps-verdict-' + n);
        var kvEl = document.getElementById('ps-kv-' + n);
        var noteEl = document.getElementById('ps-note-' + n);
        if (isEvaluated) {
          setCodeLabel(verdictEl, view.verdict);
          MC.renderKvStable(kvEl, view.kvs);
          if (noteEl && noteEl.textContent !== view.note) noteEl.textContent = view.note;
        } else {
          setCodeLabel(verdictEl, 'Pending check');
          MC.renderKvStable(kvEl, PENDING_KVS[idx]);
          var pendNote = n === stageCount + 1
            ? 'Evidence capsule is approaching ' + STAGE_TITLES[idx] + '; result appears on physical arrival at gate ' + n + '.'
            : 'Input field ' + PENDING_KVS[idx][0][1] + ' queued behind upstream gate ' + (n - 1) + '.';
          if (noteEl && noteEl.textContent !== pendNote) noteEl.textContent = pendNote;
        }
        var stepEl = railSteps[idx];
        if (stepEl) {
          stepEl.classList.toggle('rail-active', isEvaluated);
          stepEl.classList.toggle('rail-cur', n === (stageCount < 5 ? stageCount + 1 : 5));
          stepEl.classList.remove('rail-flag', 'rail-pending', 'rail-flag-line', 'rail-pending-line', 'rail-ink-line');
          if (isEvaluated) {
            var scCls = stateClass(view.state);
            if (scCls) stepEl.classList.add(scCls);
            stepEl.classList.add(railLineClass(view.state));
          }
        }
      });

      var activeView = views[Math.min(Math.max(stageCount, 1), 5) - 1];
      if (tokenEl) {
        tokenEl.classList.remove('tok-red', 'tok-ink', 'tok-amber');
        if (stageCount === 0) tokenEl.classList.add('tok-ink');
        else if (activeView.state === 'flag') tokenEl.classList.add('tok-red');
        else if (activeView.state === 'pending') tokenEl.classList.add('tok-amber');
        else tokenEl.classList.add('tok-ink');
        if (tokenEl.textContent !== res.event_id) tokenEl.textContent = res.event_id;
      }

      if (boardEl) boardEl.setAttribute('data-tracing', stageCount < 5 ? 'true' : 'false');

      var payloadVals = [
        'expected=' + res.expected_status,
        'obs=' + res.observed_status,
        'dedup=' + (res.isDuplicate ? 'duplicate' : 'clear'),
        'notice=' + res.notifNorm
      ];
      payloadEls.forEach(function (el, i) {
        if (!el) return;
        var ready = stageCount >= (i + 1);
        var txt = ready ? payloadVals[i] : ('reads after G' + (i + 1));
        if (el.textContent !== txt) el.textContent = txt;
        el.classList.toggle('is-ready', ready);
        el.classList.toggle('is-wait', !ready);
      });

      renderRuleGates(res, stageCount);
      renderCsvCode(sc.row, stageCount);

      var rmText = STAGE_MAP_TEXT[stageCount] || STAGE_MAP_TEXT[5];
      if (readMapEl && readMapEl.textContent !== rmText) readMapEl.textContent = rmText;
      if (trailEl) {
        var chainParts = ['row_loaded', shortCrmToken(res), res.isDuplicate ? 'duplicate' : 'dedup_clear', res.notifNorm];
        var trailTxt = stageCount < 5
          ? 'Chain so far (' + stageCount + '/5): ' + (stageCount ? chainParts.slice(0, stageCount).join(' → ') + ' → ' : '') + 'finding not yet emitted'
          : 'Evidence chain: ' + chainParts.join(' → ') + ' → ' + res.finding;
        if (trailEl.textContent !== trailTxt) trailEl.textContent = trailTxt;
      }

      var finalKind = res.finding === 'received' || res.finding === 'none' ? 'received' : (res.finding === 'notification_unconfirmed' ? 'pending' : 'exception');
      if (outPanel) outPanel.setAttribute('data-finding-kind', stageCount === 5 ? finalKind : 'partial');
      if (outPill) {
        var pillTxt = stageCount === 5 ? res.finding : 'pending trace…';
        setCodeLabel(outPill, pillTxt);
        outPill.className = 'finding-pill ' + (stageCount === 5 ? (finalKind === 'received' ? 'fp-received' : (finalKind === 'pending' ? 'fp-pending' : 'fp-exception')) : 'fp-neutral');
      }
      if (outFinding) setCodeLabel(outFinding, stageCount === 5 ? res.finding : 'not yet emitted (' + stageCount + '/5 stages)');
      if (outObserved) {
        var obsTxt = stageCount >= 2 ? res.observed_status : '(pending CRM check)';
        if (outObserved.textContent !== obsTxt) outObserved.textContent = obsTxt;
      }
      if (outSummary) {
        if (stageCount === 5) {
          var sig = [res.summary.received, res.summary.missing, res.summary.duplicates, res.summary.notification_issues].join(',');
          if (outSummary.getAttribute('data-sig') !== sig || !outSummary.querySelector('.sum-pair')) {
            outSummary.setAttribute('data-sig', sig);
            while (outSummary.firstChild) outSummary.removeChild(outSummary.firstChild);
            [['received', res.summary.received], ['missing', res.summary.missing], ['duplicates', res.summary.duplicates], ['notification_issues', res.summary.notification_issues]].forEach(function (item, idx) {
              if (idx > 0) outSummary.appendChild(document.createTextNode(' · '));
              var sp = document.createElement('span');
              sp.className = 'sum-pair';
              sp.textContent = item[0] + ' ' + item[1];
              outSummary.appendChild(sp);
            });
          }
        } else if (outSummary.getAttribute('data-sig') !== 'partial') {
          outSummary.setAttribute('data-sig', 'partial');
          outSummary.textContent = 'not yet emitted (awaiting step 5 of 5)';
        }
      }
      var meanTxt = stageCount === 5 ? sc.meaning : ('Tracing record ' + sc.row.event_id + ' through step ' + stageCount + ' of 5. Final finding and counters are emitted only after step 5 (Audit evidence output).');
      if (meaningEl && meaningEl.textContent !== meanTxt) meaningEl.textContent = meanTxt;
      var bTxt = stageCount === 5 ? sc.boundary : 'Intermediate cards show checks completed so far — not a final audit finding. Unconfirmed notification is never treated as failure.';
      if (boundaryTextEl && boundaryTextEl.textContent !== bTxt) boundaryTextEl.textContent = bTxt;

      var progTxt = stageCount === 5
        ? 'Scenario: ' + sc.label + ' · All 5 stages evaluated'
        : 'Scenario: ' + sc.label + ' · Stage ' + stageCount + ' of 5' + (stageCount < 5 && playing ? ' → moving to ' + (stageCount + 1) : '');
      if (progressLabel && progressLabel.textContent !== progTxt) progressLabel.textContent = progTxt;

      if (pauseBtn) {
        pauseBtn.hidden = (evaluatedStages >= 5 && !playing);
        pauseBtn.textContent = playing ? 'Pause' : 'Resume';
      }
      if (nextBtn) nextBtn.disabled = (stageCount >= 5 && !playing);
      if (replayBtn) replayBtn.textContent = playing || stageCount < 5 ? 'Restart trace' : 'Replay trace';
      var isLiveNow = playing && !reducedMotion();
      if (modeTag) {
        var rm = reducedMotion();
        modeTag.textContent = rm ? 'Reduced motion · manual trace' : (isLiveNow && autoCycle ? 'LIVE CYCLE · all 5 scenarios in sequence' : (isLiveNow ? 'LIVE TRACE · stage ' + Math.max(1, stageCount) + '/5' : (stageCount < 5 ? 'PAUSED · stage ' + stageCount + '/5' : 'Full trace · manual inspect')));
        modeTag.classList.toggle('is-live', isLiveNow);
      }
      if (cycleBtn) {
        cycleBtn.setAttribute('aria-pressed', isLiveNow && autoCycle ? 'true' : 'false');
        cycleBtn.textContent = (isLiveNow && autoCycle) ? 'Auto cycle: On' : 'Auto cycle: Off';
      }
      if (liveEl && announce) {
        liveEl.textContent = stageCount === 5
          ? 'Trace complete for ' + sc.label + '. Final finding: ' + res.finding + '.'
          : 'Stage ' + stageCount + ' of 5: ' + activeView.verdict + '.';
      }

      if (moveMode !== 'raf') {
        var pos = stageCount >= 5 ? 4 : (stageCount === 0 ? ENTRY_POS : stageCount - 1);
        positionTokenAtPos(pos, 'static');
      }
    }

    function stopPlayback() {
      playing = false;
      if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
      lastWall = 0;
      if (tokenEl) tokenEl.classList.remove('is-raf-driven');
    }

    function pipeCurrentlyVisible() {
      var target = boardEl || pipeSection;
      var r = target.getBoundingClientRect();
      return r.bottom > 0 && r.top < (window.innerHeight || document.documentElement.clientHeight || 800);
    }

    function tickPipe(wallNow) {
      rafId = null;
      if (!playing || reducedMotion()) return;
      var dtMs = lastWall ? Math.min(64, wallNow - lastWall) : 16.67;
      lastWall = wallNow;
      if (document.hidden) {
        lastWall = 0;
        // Freeze only when browser tab is hidden (independence from scroll position); visibilitychange resumes.
        return;
      }
      simMs += dtMs;

      var totalSpan = TOTAL_MS + (autoCycle ? HOLD_DONE_MS : 0);
      if (simMs >= totalSpan) {
        if (autoCycle) {
          var posKey = PRESET_ORDER.indexOf(currentKey);
          currentKey = PRESET_ORDER[(posKey + 1 + PRESET_ORDER.length) % PRESET_ORDER.length];
          simMs = 0;
          renderTrace(0, false, 'raf');
        } else {
          simMs = TOTAL_MS;
          stopPlayback();
          renderTrace(5, true, 'static');
          positionTokenAtPos(4, 'static');
          return;
        }
      } else if (simMs >= TOTAL_MS) {
        // Post-stage-5 hold: glide emitted evidence capsule toward OUT port on the rail (desktop).
        var holdU = MC.clamp((simMs - TOTAL_MS) / Math.min(HOLD_DONE_MS, 900), 0, 1);
        var pPos = MC.lerp(4, OUT_POS, MC.smoothstep(holdU));
        positionTokenAtPos(pPos, 'raf');
      } else {
        var k = Math.min(4, Math.floor(simMs / SEG_MS));
        var localT = simMs - k * SEG_MS;
        var moveU = MC.clamp(localT / (SEG_MS * MOVE_FRAC), 0, 1);
        var fromP = (k === 0 ? ENTRY_POS : k - 1), toP = k;
        var pPos2 = MC.lerp(fromP, toP, easeInOutSoftLocal(moveU));
        var newStageCount = 0;
        for (var gi = 0; gi < 5; gi++) {
          if (simMs >= gi * SEG_MS + SEG_MS * MOVE_FRAC) newStageCount = gi + 1;
        }
        positionTokenAtPos(pPos2, 'raf');
        if (newStageCount !== evaluatedStages) {
          renderTrace(newStageCount, newStageCount === 5, 'raf');
          positionTokenAtPos(pPos2, 'raf');
        }
      }

      if (playing && pipeInView && !document.hidden) {
        rafId = requestAnimationFrame(tickPipe);
      } else {
        lastWall = 0;
      }
    }

    function tokenPosAtSimMs(ms) {
      if (ms >= TOTAL_MS) {
        var holdU = MC.clamp((ms - TOTAL_MS) / Math.min(HOLD_DONE_MS, 900), 0, 1);
        return MC.lerp(4, OUT_POS, MC.smoothstep(holdU));
      }
      var k = Math.min(4, Math.floor(ms / SEG_MS));
      var localT = ms - k * SEG_MS;
      var moveU = MC.clamp(localT / (SEG_MS * MOVE_FRAC), 0, 1);
      return MC.lerp(k === 0 ? ENTRY_POS : k - 1, k, easeInOutSoftLocal(moveU));
    }

    function easeInOutSoftLocal(t) {
      t = MC.clamp(t, 0, 1);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    function ensurePipeRaf() {
      if (!playing || !pipeInView || reducedMotion() || rafId !== null || document.hidden) return;
      lastWall = 0;
      rafId = requestAnimationFrame(tickPipe);
    }

    function playTrace(forceSingle, cycleOverride) {
      stopPlayback();
      if (reducedMotion()) {
        autoCycle = false;
        simMs = TOTAL_MS;
        renderTrace(5, true, 'static');
        positionTokenAtPos(4, 'static');
        return;
      }
      if (cycleOverride === true) autoCycle = true;
      else if (forceSingle || cycleOverride === false) autoCycle = false;
      simMs = SEG_MS * 0.72;
      playing = true;
      pipeInView = true;
      renderTrace(1, true, 'raf');
      ensurePipeRaf();
    }

    scenBtns.forEach(function (btn) {
      btn.disabled = false;
      btn.addEventListener('click', function () {
        userPinned = true;
        stopPlayback();
        autoCycle = false;
        currentKey = btn.getAttribute('data-scenario') || 'unconfirmed';
        if (SCENARIOS[currentKey] && SCENARIOS[currentKey].row) {
          window.__totameSelectedId = SCENARIOS[currentKey].row.event_id;
        }
        simMs = TOTAL_MS;
        renderTrace(5, true, 'static');
      });
    });
    if (replayBtn) {
      replayBtn.disabled = false;
      replayBtn.addEventListener('click', function () {
        userPinned = true;
        playTrace(true);
      });
    }
    if (pauseBtn) {
      pauseBtn.addEventListener('click', function () {
        userPinned = true;
        if (playing) {
          stopPlayback();
          renderTrace(evaluatedStages, false, 'static');
          positionTokenAtPos(tokenPosAtSimMs(simMs), 'static');
        } else {
          autoCycle = false;
          if (evaluatedStages >= 5) { playTrace(true); return; }
          // Resume current leg smoothly from exact segment position
          playing = true;
          pipeInView = true;
          renderTrace(evaluatedStages, false, 'raf');
          ensurePipeRaf();
        }
      });
    }
    if (nextBtn) {
      nextBtn.disabled = (evaluatedStages >= 5 && !playing);
      nextBtn.addEventListener('click', function () {
        userPinned = true;
        stopPlayback();
        autoCycle = false;
        if (evaluatedStages >= 5) { renderTrace(5, true, 'static'); return; }
        evaluatedStages = evaluatedStages + 1;
        simMs = evaluatedStages === 5 ? TOTAL_MS : (evaluatedStages - 1) * SEG_MS + SEG_MS * MOVE_FRAC;
        renderTrace(evaluatedStages, true, 'static');
      });
    }
    if (cycleBtn) {
      autoCycle = false;
      if (reducedMotion()) {
        cycleBtn.disabled = true;
        cycleBtn.textContent = 'Auto cycle: Off';
        cycleBtn.title = 'Continuous motion is disabled under prefers-reduced-motion.';
      } else {
        cycleBtn.disabled = false;
        cycleBtn.addEventListener('click', function () {
          userPinned = true;
          if (playing && autoCycle) {
            stopPlayback();
            autoCycle = false;
            renderTrace(evaluatedStages, false, 'static');
          } else {
            playTrace(false, true);
          }
        });
      }
      cycleBtn.setAttribute('aria-pressed', 'false');
      if (reducedMotion()) cycleBtn.textContent = 'Auto cycle: Off';
    }

    // A finding can belong to several leads. Resolve all six CSV fields before using a preset.
    function selectTraceRecord(src) {
      var rowCopy = {
        event_id: String(src.event_id == null ? '' : src.event_id),
        expected_status: String(src.expected_status == null ? '' : src.expected_status),
        observed_status: String(src.observed_status == null ? '' : src.observed_status),
        duplicate_of: String(src.duplicate_of == null ? '' : src.duplicate_of),
        notification_status: String(src.notification_status == null ? '' : src.notification_status),
        event_time: String(src.event_time == null || src.event_time === '' ? '2026-12-28T09:55:00Z' : src.event_time)
      };
      var matchedKey = null;
      PRESET_ORDER.forEach(function (k) {
        if (matchedKey) return;
        var pr = SCENARIOS[k].row;
        var same = CSV_COLS.every(function (c) { return pr[c] === rowCopy[c]; });
        if (same) matchedKey = k;
      });
      if (matchedKey) {
        currentKey = matchedKey;
      } else {
        var res = classifyRow(rowCopy);
        var bText = 'Reports delivery and notice status in supplied data only — says nothing about lead quality, buyer intent or revenue.';
        if (res.finding === 'missing') bText = 'Reports a delivery gap in the supplied CSV record — never why the lead did not arrive.';
        else if (res.finding === 'duplicate') bText = 'Flags duplication with highest priority — does not merge or delete any record in your CRM.';
        else if (res.finding === 'notification_unconfirmed') bText = "Pending/unknown notice is 'unconfirmed', never merged with notification_failed — delivery proof is not yet present.";
        else if (res.finding === 'notification_failed') bText = 'Reports notification_status failed/error — counted in notification_issues and kept distinct from unconfirmed.';
        SCENARIOS.selected = {
          label: 'Selected record ' + rowCopy.event_id + ' — ' + res.finding,
          row: rowCopy,
          meaning: 'Selected synthetic record ' + rowCopy.event_id + ': expected=' + res.expected_status + ', observed=' + res.observedRaw +
            ', duplicate_of=' + (res.dupRef || '(empty)') + ', notification_status=' + (res.notifRaw || '(blank)') +
            ' → finding ' + res.finding + ' (notification_issues contribution ' + res.summary.notification_issues + ').',
          boundary: bText
        };
        currentKey = 'selected';
      }
    }

    pipeSection.addEventListener('totame:trace-row', function (ev) {
      var src = ev && ev.detail && ev.detail.row;
      if (!src) return;
      selectTraceRecord(src);
      if (HERO_ROWS[src.event_id]) window.__totameSelectedId = src.event_id;
      stopPlayback();
      autoCycle = false;
      userPinned = true;
      simMs = TOTAL_MS;
      renderTrace(5, true, 'static');
    });

    window.__pipeSyncRow = function (eventId, syncOpts) {
      var hr = HERO_ROWS[eventId];
      if (!hr || !hr.row) return;
      userPinned = true;
      autoCycle = false;
      selectTraceRecord(hr.row);
      stopPlayback();
      if (syncOpts && syncOpts.play && !reducedMotion()) {
        playTrace(true);
      } else {
        simMs = TOTAL_MS;
        renderTrace(5, true, 'static');
      }
    };

    if ('IntersectionObserver' in window) {
      try {
        var pio = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            pipeInView = en.isIntersecting;
            if (pipeInView) {
              ensurePipeRaf();
              if (!userPinned && !playing && !autoStartedOnce && !reducedMotion()) {
                autoStartedOnce = true;
                // Single demonstration pass only — never enters auto-cycle loop uninvited.
                playTrace(true);
              }
            } else if (rafId !== null) {
              cancelAnimationFrame(rafId);
              rafId = null;
              lastWall = 0;
            }
          });
        }, { threshold: 0.2 });
        pio.observe(boardEl || pipeSection);
      } catch (_) {}
    }
    document.addEventListener('visibilitychange', function () {
      lastWall = 0;
      if (!document.hidden) ensurePipeRaf();
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        lastTokenPosKey = '';
        measureRail();
        positionTokenAtPos(playing ? computeCurrentPos() : (evaluatedStages >= 5 ? 4 : Math.max(ENTRY_POS, evaluatedStages - 1)), playing ? 'raf' : 'static');
      }, 90);
    });
    function computeCurrentPos() {
      var k = Math.min(4, Math.floor(simMs / SEG_MS));
      var localT = simMs - k * SEG_MS;
      var moveU = MC.clamp(localT / (SEG_MS * MOVE_FRAC), 0, 1);
      return MC.lerp(k === 0 ? ENTRY_POS : k - 1, k, easeInOutSoftLocal(moveU));
    }

    // Initial: full truthful trace visible immediately (never flashes empty or resets on scroll).
    renderTrace(5, false, 'static');
    positionTokenAtPos(4, 'static');
  })();


  /* Hero Confluence Field engine (Direction A) */
/* Direction A visual engine — Confluence Field */
(function () {
  'use strict';
  var MC = window.MotionCore;
  var stageEl = document.getElementById('motion-stage');
  if (!stageEl) return;
  stageEl.innerHTML =
    '<canvas class="mfa-canvas" aria-hidden="true"></canvas>' +
    '<div class="mfa-gates" aria-hidden="true"></div>' +
    '<div class="mfa-lanes" aria-hidden="true"></div>' +
    '<div class="mfa-capsules"></div>' +
    '<div class="mfa-whisper mono" aria-hidden="true"><span class="mfa-whisper-dot"></span><span class="mfa-whisper-text"></span></div>';

  var canvas = stageEl.querySelector('.mfa-canvas');
  var ctx = canvas.getContext('2d');
  var gatesWrap = stageEl.querySelector('.mfa-gates');
  var lanesWrap = stageEl.querySelector('.mfa-lanes');
  var capsWrap = stageEl.querySelector('.mfa-capsules');
  var whisperEl = stageEl.querySelector('.mfa-whisper');
  var whisperTextEl = stageEl.querySelector('.mfa-whisper-text');
  var WHISPER_COPY = {
    evt_2041: 'evt_2041 → received (delivered to CRM · owner alert confirmed)',
    evt_2058: 'evt_2058 → missing (expected delivered · not found in CRM)',
    evt_2063: 'evt_2063 → duplicate (repeated CRM record · highest rule priority)',
    evt_2072: 'evt_2072 → notification_unconfirmed (in CRM · owner alert pending)',
    evt_2080: 'evt_2080 → notification_failed (in CRM · owner alert failed)',
    evt_2091: 'evt_2091 → received (delivered to CRM · owner alert sent)'
  };

  var ROW_IDS = ['evt_2041', 'evt_2058', 'evt_2063', 'evt_2072', 'evt_2080', 'evt_2091'];
  var GATE_LABELS = ['CSV ingest', 'CRM match', 'Dedup', 'Notice', 'Evidence'];
  var LANE_META = [
    { title: 'RECEIVED · CLEAN', sub: 'Finding = received', cls: 'lane-0' },
    { title: 'NOTICE REVIEW', sub: 'Failed vs unconfirmed', cls: 'lane-1' },
    { title: 'CRM GAP / REPEAT', sub: 'Missing or duplicate', cls: 'lane-2' }
  ];

  var gateEls = GATE_LABELS.map(function (lbl, i) {
    var d = document.createElement('div');
    d.className = 'mfa-gate';
    d.innerHTML = '<span class="mfa-gate-pin">' + ('0' + (i + 1)) + '</span><span class="mfa-gate-label">' + lbl + '</span>';
    gatesWrap.appendChild(d);
    return d;
  });

  var bayEls = LANE_META.map(function (m) {
    var d = document.createElement('div');
    d.className = 'mfa-bay ' + m.cls;
    d.innerHTML = '<div class="mfa-bay-head"><span class="mfa-bay-title">' + m.title + '</span><span class="mfa-bay-cnt">0/2</span></div><div class="mfa-bay-sub">' + m.sub + '</div>';
    lanesWrap.appendChild(d);
    return d;
  });

  var capEls = {};
  ROW_IDS.forEach(function (id) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'mfa-cap';
    b.setAttribute('aria-label', 'Inspect synthetic record ' + id);
    b.innerHTML = '<span class="mfa-cap-id">' + id + '</span><span class="mfa-cap-ticks"><i></i><i></i><i></i></span>';
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      var rb = document.querySelector('.pw-row-btn[data-pw-select="' + id + '"]');
      if (rb) rb.click();
    });
    capsWrap.appendChild(b);
    capEls[id] = b;
  });

  var layoutData = null;
  var layoutCapW = 112, layoutCapH = 32;
  var pointer = { tx: 0, ty: 0, x: 0, y: 0, active: false };
  var parRaf = null;

  function laneOfFinding(f) {
    if (f === 'received' || f === 'none') return 0;
    if (f === 'notification_failed' || f === 'notification_unconfirmed') return 1;
    return 2;
  }
  function parkedKind(id) {
    var f = classifyRow(window.HERO_ROWS_DATA[id].row).finding;
    if (f === 'received') return 'pk-pass';
    if (f === 'notification_unconfirmed') return 'pk-pend';
    return 'pk-flag';
  }

  function buildLayout() {
    var W = stageEl.clientWidth || 1200, H = stageEl.clientHeight || 468;
    var mobile = window.matchMedia ? window.matchMedia('(max-width: 767px)').matches : W < 700;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var gatePts = [], intakePts = [], bays = [];
    var laneSlots = [[], [], []];

    ROW_IDS.forEach(function (id) {
      var f = classifyRow(window.HERO_ROWS_DATA[id].row).finding;
      laneSlots[laneOfFinding(f)].push(id);
    });

    var refCap = capEls[ROW_IDS[0]];
    if (refCap) { layoutCapW = refCap.offsetWidth || layoutCapW; layoutCapH = refCap.offsetHeight || layoutCapH; }

    var compactBay = false;
    var gateR = 14;
    var slotW = 108, slotH = 26, baySlotW = 102, baySlotH = 24, parkedCapH = 26;
    if (!mobile) {
      var isWide = W >= 1640;
      var isUltra = W >= 2040;
      var yMid = H * 0.5;
      gateR = Math.round(MC.clamp(Math.min(W * 0.0115, H * 0.032), 13, 24));
      for (var k = 0; k < 5; k++) {
        gatePts.push({ x: W * (0.218 + k * 0.104), y: yMid });
      }
      var bayW = Math.round(MC.clamp(W * 0.178, 170, 390));
      var bayGap = Math.round(MC.clamp(H * 0.03, 8, 24));
      var bayPadY = Math.round(MC.clamp(H * 0.035, 11, 28));
      var bayH = Math.round(MC.clamp(Math.floor((H - bayPadY * 2 - 2 * bayGap) / 3), 84, 268));
      var bayX = W - bayW - Math.round(MC.clamp(W * 0.018, 14, 38));
      var totalBayH = 3 * bayH + 2 * bayGap;
      compactBay = bayH < 118;
      var headerH = compactBay ? 24 : (isUltra ? 58 : (isWide ? 48 : 38));
      var availH = Math.max(48, bayH - headerH - 8);
      var slot1Off = Math.round(headerH + availH * 0.28);
      var slot2Off = Math.round(headerH + availH * 0.74);
      for (var j = 0; j < 3; j++) {
        var top = (H - totalBayH) / 2 + j * (bayH + bayGap);
        bays.push({
          x: bayX, y: top, w: bayW, h: bayH,
          slots: [
            { x: bayX + bayW / 2, y: top + slot1Off },
            { x: bayX + bayW / 2, y: top + slot2Off }
          ]
        });
      }
      var intakeTopMin = Math.round(MC.clamp(H * 0.12, 42, 110));
      var intakeSpan = Math.max(150, H - intakeTopMin * 2);
      var intakeStep = Math.round(MC.clamp(intakeSpan / 5, 30, 126));
      var intakeX = Math.round(MC.clamp(W * 0.075, 72, 168));
      ROW_IDS.forEach(function (id, i) {
        intakePts.push({ x: intakeX, y: H * 0.5 + (i - 2.5) * intakeStep });
      });
      parkedCapH = isUltra ? 34 : (isWide ? 30 : 26);
      slotW = Math.round(Math.max(108, layoutCapW * 0.96));
      slotH = Math.round(Math.max(26, layoutCapH * 0.84));
      baySlotW = Math.round(Math.max(102, Math.min(bayW - 36, layoutCapW * 0.92)));
      baySlotH = parkedCapH;
    } else {
      // Portrait: bottom-row exits first straight down into open corridor so flying capsules NEVER cross queued cards
      var insetX = 12;
      for (var m = 0; m < 6; m++) {
        var col = 2 - (m % 3), row = 1 - Math.floor(m / 3);
        intakePts.push({
          x: insetX + (W - insetX * 2) * ((col + 0.5) / 3),
          y: 22 + row * 34
        });
      }
      var chX = W - 38;
      for (var g = 0; g < 5; g++) {
        gatePts.push({ x: chX, y: 112 + g * 44 });
      }
      var mbBayH = 96, mbGap = 6, mbPad = 10;
      var mbBayW = (W - mbPad * 2 - mbGap * 2) / 3;
      for (var b = 0; b < 3; b++) {
        var bx = mbPad + b * (mbBayW + mbGap), by = H - mbBayH - 10;
        bays.push({
          x: bx, y: by, w: mbBayW, h: mbBayH,
          slots: [
            { x: bx + mbBayW / 2, y: by + 72 },
            { x: bx + mbBayW / 2, y: by + 40 }
          ]
        });
      }
      slotW = 76; slotH = 24; baySlotW = 64; baySlotH = 20; parkedCapH = layoutCapH;
    }

    // Build smooth spline paths per row through intake -> pre-gate -> 5 gates -> exit -> bay slot
    var slotCounter = [0, 0, 0];
    var paths = {};
    ROW_IDS.forEach(function (id, i) {
      var f = classifyRow(window.HERO_ROWS_DATA[id].row).finding;
      var lane = laneOfFinding(f), si = slotCounter[lane]++;
      var slot = bays[lane].slots[si];
      var src = intakePts[i];
      var pts, gateStartIdx;
      if (!mobile) {
        var g0 = gatePts[0];
        var preGateGap = Math.round(MC.clamp(W * 0.044, 48, 104));
        var prism = { x: gatePts[4].x + (bays[0].x - gatePts[4].x) * 0.42, y: (gatePts[0].y + gatePts[4].y) / 2 };
        pts = [
          src,
          { x: g0.x - preGateGap, y: g0.y },
          gatePts[0], gatePts[1], gatePts[2], gatePts[3], gatePts[4],
          prism,
          { x: slot.x - (bays[lane].w * 0.62), y: slot.y },
          slot
        ];
        gateStartIdx = 2; // indices 2..6 are gates 1..5
      } else {
        var firstGate = gatePts[0], lastGate = gatePts[4];
        var corridorY = 86;
        var exitLaneY = H - 96 - 10 - 24;
        pts = [
          src,
          { x: src.x, y: corridorY },
          { x: firstGate.x, y: corridorY },
          gatePts[0], gatePts[1], gatePts[2], gatePts[3], gatePts[4],
          { x: lastGate.x, y: exitLaneY },
          { x: slot.x, y: exitLaneY },
          slot
        ];
        gateStartIdx = 3; // indices 3..7 are gates 1..5
      }
      var spline = new MC.SplinePath(pts);
      var fg = [0, 1, 2, 3, 4].map(function (k) { return spline.fracAtIndex(gateStartIdx + k); });
      paths[id] = {
        spline: spline,
        lane: lane,
        slotIdx: si,
        f: {
          g1: fg[0], g2: fg[1], g3: fg[2], g4: fg[3], g5: fg[4],
          b12: (fg[0] + fg[1]) / 2,
          b23: (fg[1] + fg[2]) / 2,
          b34: (fg[2] + fg[3]) / 2,
          b45: (fg[3] + fg[4]) / 2
        },
        baySlot: slot
      };
    });

    // Position gate labels & bays once per layout
    var gateLabelLift = gateR + (W >= 2040 ? 52 : (W >= 1640 ? 46 : 40));
    gateEls.forEach(function (el, i) {
      if (!mobile) {
        el.style.left = gatePts[i].x.toFixed(1) + 'px';
        el.style.top = (gatePts[i].y - gateLabelLift).toFixed(1) + 'px';
      } else {
        el.style.left = (gatePts[i].x - 28).toFixed(1) + 'px';
        el.style.top = gatePts[i].y.toFixed(1) + 'px';
      }
    });
    bayEls.forEach(function (el, i) {
      var titleEl = el.querySelector('.mfa-bay-title');
      if (titleEl) titleEl.textContent = mobile ? ['CLEAN', 'NOTICE', 'GAPS'][i] : LANE_META[i].title;
      el.classList.toggle('is-compact', compactBay);
      el.style.left = bays[i].x.toFixed(1) + 'px';
      el.style.top = bays[i].y.toFixed(1) + 'px';
      el.style.width = bays[i].w.toFixed(1) + 'px';
      el.style.height = bays[i].h.toFixed(1) + 'px';
    });

    layoutData = {
      W: W, H: H, mobile: mobile, compactBay: compactBay,
      gateR: gateR, slotW: slotW, slotH: slotH,
      baySlotW: baySlotW, baySlotH: baySlotH, parkedCapH: parkedCapH,
      gatePts: gatePts, intakePts: intakePts, bays: bays, paths: paths
    };
  }

  function mapChannel(s, id) {
    if (!layoutData || !layoutData.paths[id]) return { stage: 1, emitted: false };
    var f = layoutData.paths[id].f;
    var stage = s < f.b12 ? 1 : s < f.b23 ? 2 : s < f.b34 ? 3 : s < f.b45 ? 4 : 5;
    return { stage: stage, emitted: s >= f.g5 };
  }

  function tracePathPoints(pathObj, sFrom, sTo, steps) {
    var out = [], N = steps || 36;
    for (var i = 0; i <= N; i++) {
      var s = sFrom + (sTo - sFrom) * (i / N);
      out.push(pathObj.spline.at(MC.clamp(s, 0, 1)));
    }
    return out;
  }
  function strokePoly(pts, color, width) {
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function drawCanvas(snap) {
    var L = layoutData;
    if (!L) return;
    var W = L.W, H = L.H;
    ctx.clearRect(0, 0, W, H);

    // Subtle depth field (static radial shading, no expensive filters)
    var grad = ctx.createRadialGradient(W * 0.42, H * 0.48, 20, W * 0.42, H * 0.48, W * 0.62);
    grad.addColorStop(0, 'rgba(255,255,255,0.026)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    var pxOff = pointer.x * 5, pyOff = pointer.y * 3;
    ctx.save();
    ctx.translate(pxOff, pyOff);

    // Perspective reference lines (faint, architectural)
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    if (!L.mobile) {
      for (var gy = 0.18; gy < 0.92; gy += 0.16) {
        ctx.beginPath();
        ctx.moveTo(20, H * gy);
        ctx.lineTo(L.bays[0].x - 24, H * (0.5 + (gy - 0.5) * 0.85));
        ctx.stroke();
      }
    } else {
      // Right-hand vertical guide rail + portal rings with short solid leaders to adjacent labels
      ctx.strokeStyle = 'rgba(255,255,255,0.11)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(L.gatePts[0].x, L.gatePts[0].y - 22);
      ctx.lineTo(L.gatePts[4].x, L.gatePts[4].y + 22);
      ctx.stroke();
      for (var g = 0; g < 5; g++) {
        var gp = L.gatePts[g];
        var gel = gateEls[g];
        var colStroke = 'rgba(255,255,255,0.26)';
        if (gel.classList.contains('is-flag')) colStroke = 'rgba(224,86,73,0.88)';
        else if (gel.classList.contains('is-pend')) colStroke = 'rgba(230,180,92,0.88)';
        else if (gel.classList.contains('is-pass')) colStroke = 'rgba(154,212,182,0.78)';
        if (gel.classList.contains('is-cur')) {
          ctx.beginPath(); ctx.arc(gp.x, gp.y, 17, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(242,241,236,0.18)'; ctx.lineWidth = 1.2; ctx.stroke();
        }
        ctx.beginPath(); ctx.moveTo(gp.x - 12, gp.y); ctx.lineTo(gp.x - 28, gp.y);
        ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.arc(gp.x, gp.y, 12, 0, Math.PI * 2);
        ctx.strokeStyle = colStroke; ctx.lineWidth = 1.6; ctx.stroke();
      }
    }

    // Persistent routes (soft architecture + subtle living ambient micro-pulses)
    var ambientPhase = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.00022) % 1;
    ROW_IDS.forEach(function (id, ri) {
      var p = L.paths[id];
      var pts = tracePathPoints(p, 0, 1, 64);
      var isTr = !!snap.tracedSet[id];
      strokePoly(pts, isTr ? 'rgba(242,241,236,0.22)' : 'rgba(242,241,236,0.12)', isTr ? 1.5 : 1.15);
      // Ambient micro-pulse gliding along route for continuous living kinetic feel
      if (!MC.isReduced()) {
        var ap = (ambientPhase + ri * 0.165) % 1;
        var aPt = p.spline.at(ap);
        if (aPt) {
          var ag = ctx.createRadialGradient(aPt.x, aPt.y, 0.5, aPt.x, aPt.y, 8);
          ag.addColorStop(0, isTr ? 'rgba(154,212,182,0.55)' : 'rgba(242,241,236,0.34)');
          ag.addColorStop(1, 'rgba(242,241,236,0)');
          ctx.fillStyle = ag;
          ctx.beginPath(); ctx.arc(aPt.x, aPt.y, 8, 0, Math.PI * 2); ctx.fill();
        }
      }
    });
    if (!L.mobile) {
      // Volumetric radial stage glow centered along the 5-gate corridor
      var midGate = L.gatePts[2];
      if (midGate) {
        var ambCol = '200,53,41';
        if (snap.curId && window.HERO_ROWS_DATA && window.HERO_ROWS_DATA[snap.curId]) {
          var cf = classifyRow(window.HERO_ROWS_DATA[snap.curId].row).finding;
          if (cf === 'received' || cf === 'none') ambCol = '52,211,153';
          else if (cf === 'notification_unconfirmed') ambCol = '245,158,11';
        }
        var bgGlow = ctx.createRadialGradient(midGate.x, midGate.y, 12, midGate.x, midGate.y, W * 0.36);
        bgGlow.addColorStop(0, 'rgba(' + ambCol + ', 0.13)');
        bgGlow.addColorStop(0.55, 'rgba(' + ambCol + ', 0.04)');
        bgGlow.addColorStop(1, 'rgba(' + ambCol + ', 0)');
        ctx.fillStyle = bgGlow;
        ctx.fillRect(0, 0, W, H);
      }

      // Gate portal rings on the corridor itself + animated ripple wave on active gate
      var gR = L.gateR || 14;
      var pulseWave = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) % 1300) / 1300;
      for (var g = 0; g < 5; g++) {
        var gp = L.gatePts[g], gel = gateEls[g];
        var colS = 'rgba(255,255,255,0.28)';
        var glowRgb = '242,241,236';
        if (gel.classList.contains('is-flag')) { colS = 'rgba(239,95,82,0.95)'; glowRgb = '239,95,82'; }
        else if (gel.classList.contains('is-pend')) { colS = 'rgba(245,178,74,0.95)'; glowRgb = '245,178,74'; }
        else if (gel.classList.contains('is-pass')) { colS = 'rgba(110,231,183,0.88)'; glowRgb = '110,231,183'; }
        if (gel.classList.contains('is-cur')) {
          var ripR = (gR + 2) + pulseWave * (gR * 1.6);
          ctx.beginPath(); ctx.arc(gp.x, gp.y, ripR, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(' + glowRgb + ',' + ((1 - pulseWave) * 0.55).toFixed(3) + ')';
          ctx.lineWidth = gR >= 18 ? 2.1 : 1.6; ctx.stroke();
          var gg = ctx.createRadialGradient(gp.x, gp.y, 2, gp.x, gp.y, gR * 1.9);
          gg.addColorStop(0, 'rgba(' + glowRgb + ', 0.28)');
          gg.addColorStop(1, 'rgba(' + glowRgb + ', 0)');
          ctx.fillStyle = gg;
          ctx.beginPath(); ctx.arc(gp.x, gp.y, gR * 1.9, 0, Math.PI * 2); ctx.fill();
        }
        ctx.beginPath(); ctx.arc(gp.x, gp.y, gR, 0, Math.PI * 2);
        ctx.strokeStyle = colS; ctx.lineWidth = gR >= 18 ? 2.3 : 1.9; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(gp.x, gp.y - gR - 14); ctx.lineTo(gp.x, gp.y - gR);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.1; ctx.stroke();
      }
      var qFontSz = W >= 2040 ? 12.5 : (W >= 1640 ? 11.5 : 10);
      ctx.font = qFontSz + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(242,241,236,0.56)';
      var queueLabelY = Math.max(20, L.intakePts[0].y - (L.slotH || 26) / 2 - 14);
      var queueLabelX = Math.max(16, L.intakePts[0].x - (L.slotW || 108) / 2);
      ctx.fillText('CSV QUEUE · 6', queueLabelX, queueLabelY);
    }

    // Sleek recessed intake slots with opaque dark mask so wires emerge cleanly from right edge (never strike through text)
    function drawRoundedSlot(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }
    var movingNow = (snap.status === 'playing' || snap.status === 'paused');
    for (var qi = 0; qi < L.intakePts.length; qi++) {
      var qp = L.intakePts[qi];
      var qid = ROW_IDS[qi];
      var qrp = (snap.rowPhases && snap.rowPhases[qid]) || { u: 1 };
      var dispatched = !movingNow || qrp.u > 0.04;
      var qw = L.slotW || (L.mobile ? 76 : 108), qh = L.slotH || (L.mobile ? 24 : 26);
      var qx = qp.x - qw / 2, qy = qp.y - qh / 2;
      ctx.save();
      drawRoundedSlot(qx, qy, qw, qh, 6);
      ctx.fillStyle = '#0E1011';
      ctx.fill();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      if (dispatched) {
        var qf = classifyRow(window.HERO_ROWS_DATA[qid].row).finding;
        var dotCol = qf === 'received' ? '#6EE7B7' : (qf === 'notification_unconfirmed' ? '#F5B24A' : '#EF5F52');
        ctx.beginPath();
        ctx.arc(qx + 12, qp.y, W >= 2040 ? 3.5 : 2.8, 0, Math.PI * 2);
        ctx.fillStyle = dotCol;
        ctx.fill();
        if (!L.mobile) {
          var idFontSz = W >= 2040 ? 12 : (W >= 1640 ? 11 : 9.5);
          ctx.font = idFontSz + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = 'rgba(242,241,236,0.34)';
          ctx.fillText(qid, qx + 22, qp.y + idFontSz * 0.34);
        }
      }
      ctx.restore();
    }
    L.bays.forEach(function (b) {
      b.slots.forEach(function (sl) {
        var sw = L.baySlotW || (L.mobile ? 64 : 102), sh = L.baySlotH || (L.mobile ? 20 : 24);
        ctx.save();
        drawRoundedSlot(sl.x - sw / 2, sl.y - sh / 2, sw, sh, 6);
        ctx.fillStyle = 'rgba(255,255,255,0.025)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      });
    });

    // Active / selected trace illumination
    var selId = snap.curId;
    var pathObj = L.paths[selId];
    if (pathObj) {
      var c = classifyRow(window.HERO_ROWS_DATA[selId].row);
      var col = c.finding === 'notification_unconfirmed' ? '230,180,92' : (snap.emitted ? (MC.findingKind(c.finding) === 'received' ? '154,212,182' : '224,86,73') : '242,241,236');
      if (!snap.emitted) {
        var views = buildStageViews(c);
        var st = views[Math.min(4, Math.max(0, snap.stage - 1))].state;
        if (st === 'flag') col = '224,86,73';
        else if (st === 'pending') col = '230,180,92';
        else col = '242,241,236';
      }
      var sFrom = 0, sTo = 1;
      if (snap.status === 'playing' || snap.status === 'paused') {
        sFrom = Math.max(0, snap.s - 0.26);
        sTo = Math.max(0.002, snap.s);
      }
      var beam = tracePathPoints(pathObj, sFrom, sTo, 44);
      var endPt = beam[beam.length - 1];
      var startPt = beam[0];
      if (endPt && startPt && beam.length > 1) {
        var lg = ctx.createLinearGradient(startPt.x, startPt.y, endPt.x, endPt.y);
        lg.addColorStop(0, 'rgba(' + col + ', 0)');
        lg.addColorStop(0.65, 'rgba(' + col + ', 0.65)');
        lg.addColorStop(1, 'rgba(' + col + ', 1)');
        strokePoly(beam, 'rgba(' + col + ', 0.16)', W >= 2040 ? 22 : 18);
        strokePoly(beam, lg, W >= 2040 ? 4.2 : 3.4);

        // Luminous volumetric radial bloom at leading capsule point
        var bloomR = W >= 2040 ? 74 : 58;
        var hg = ctx.createRadialGradient(endPt.x, endPt.y, 2, endPt.x, endPt.y, bloomR);
        hg.addColorStop(0, 'rgba(' + col + ', 0.36)');
        hg.addColorStop(0.5, 'rgba(' + col + ', 0.12)');
        hg.addColorStop(1, 'rgba(' + col + ', 0)');
        ctx.fillStyle = hg;
        ctx.beginPath(); ctx.arc(endPt.x, endPt.y, bloomR, 0, Math.PI * 2); ctx.fill();
      }
      if (snap.status !== 'playing' && snap.status !== 'paused') {
        // Full path for selected record in manual/static mode, starting clear of intake slot text
        var fullPts = tracePathPoints(pathObj, L.mobile ? 0 : 0.045, 1, 64);
        strokePoly(fullPts, 'rgba(' + col + ', 0.28)', W >= 2040 ? 2.2 : 1.8);
      }
    }
    ctx.restore();
  }

  // Event stream: append monotonically numbered evidence emissions (#0004+), newest on top
  var streamSeq = 3;
  var tracedPrev = {};
  var streamListEl = document.getElementById('hl-stream-list');
  function pushStreamEvent(id, seq) {
    if (!streamListEl) return;
    var item = window.HERO_ROWS_DATA[id];
    if (!item) return;
    var f = item.finding;
    var kind = (f === 'received' || f === 'none') ? 'pass' : (f === 'notification_unconfirmed' ? 'pend' : 'flag');
    var li = document.createElement('li');
    li.setAttribute('data-kind', kind);
    var dot = document.createElement('span'); dot.className = 'hl-ev-dot';
    var tm = document.createElement('span'); tm.className = 'hl-ev-time'; tm.textContent = '#' + ('000' + seq).slice(-4);
    var msgEl = document.createElement('span'); msgEl.className = 'hl-ev-msg'; msgEl.textContent = id + ' · emit ' + f;
    li.appendChild(dot); li.appendChild(tm); li.appendChild(msgEl);
    streamListEl.insertBefore(li, streamListEl.firstChild);
    while (streamListEl.children.length > 8) streamListEl.removeChild(streamListEl.lastChild);
  }

  var lastGateKey = '';
  function renderStage(snap, flags) {
    if (snap && snap.tracedSet) {
      ROW_IDS.forEach(function (id) {
        if (snap.tracedSet[id] && !tracedPrev[id]) pushStreamEvent(id, ++streamSeq);
        tracedPrev[id] = !!snap.tracedSet[id];
      });
    }
    if (!layoutData) buildLayout();
    var L = layoutData;

    // Gates state for curId from real rules up to curStage
    var c = classifyRow(window.HERO_ROWS_DATA[snap.curId].row);
    var views = buildStageViews(c);
    var gKey = [snap.curId, snap.stage, snap.emitted ? 1 : 0].join('|');
    if (gKey !== lastGateKey) {
      lastGateKey = gKey;
      gateEls.forEach(function (el, i) {
        el.classList.remove('is-cur', 'is-pass', 'is-flag', 'is-pend');
        var n = i + 1;
        if (n === snap.stage) el.classList.add('is-cur');
        var sCls = views[i].state; // pass | flag | pending | neutral
        // Reveal gate evaluation only if this row has physically passed that gate zone
        var passedZone = i === 0 ? true : (i === 1 ? snap.stage >= 2 : i === 2 ? snap.stage >= 3 : i === 3 ? snap.stage >= 4 : snap.emitted);
        if (n === snap.stage && !snap.emitted) {
          // current active gate: show neutral accent ring + its live evaluation color border softly
        }
        if (passedZone || (n === snap.stage && snap.emitted)) {
          if (sCls === 'flag') el.classList.add('is-flag');
          else if (sCls === 'pending') el.classList.add('is-pend');
          else if (sCls === 'pass') el.classList.add('is-pass');
        }
      });
    }

    // Match the capsules and KPIs. A settled selection shows the full six-row sample.
    var moving = (snap.status === 'playing' || snap.status === 'paused');
    var laneCounts = [0, 0, 0];
    ROW_IDS.forEach(function (id) {
      if (moving && !snap.tracedSet[id]) return;
      laneCounts[L.paths[id].lane] += 1;
    });
    bayEls.forEach(function (el, i) {
      var cnt = el.querySelector('.mfa-bay-cnt');
      var txt = laneCounts[i] + '/2';
      if (cnt.textContent !== txt) cnt.textContent = txt;
      el.classList.toggle('is-active', L.paths[snap.curId].lane === i && (snap.emitted || snap.status === 'complete' || snap.status === 'manual' || snap.status === 'reduced'));
    });

    // Capsules: continuous origin -> channel -> bay slot position with zero DOM rebuild
    ROW_IDS.forEach(function (id) {
      var cap = capEls[id];
      var p = L.paths[id];
      var rp = (snap.rowPhases && snap.rowPhases[id]) || { u: 1 };
      var sPos = moving ? (rp.u >= 1 ? 1 : MC.softCruise(rp.u)) : 1;
      var pt = p.spline.at(sPos);
      var isStacked = moving && sPos < 0.018;
      var isParked = sPos >= 0.992 || !moving;
      var isCur = id === snap.curId;

      var parkScale = L.mobile ? (L.W < 320 ? 0.78 : 0.82) : (L.compactBay ? 0.84 : 0.88);
      var startScale = L.mobile ? 0.94 : 0.92;
      var u = moving ? rp.u : 1;
      var scale;
      if (!moving) {
        scale = isCur ? parkScale * 1.04 : parkScale;
      } else if (u >= 1) {
        scale = parkScale;
      } else if (u < 0.12) {
        scale = MC.lerp(startScale, 1, MC.smoothstep(u / 0.12));
      } else if (u > 0.84) {
        scale = MC.lerp(1, parkScale, MC.smoothstep((u - 0.84) / 0.16));
      } else {
        scale = 1;
      }
      var cw = layoutCapW, ch = isParked && !L.mobile ? (L.parkedCapH || 26) : layoutCapH;
      cap.style.transform = 'translate3d(' + (pt.x - cw / 2).toFixed(2) + 'px,' + (pt.y - ch / 2).toFixed(2) + 'px,0) scale(' + scale.toFixed(4) + ')';
      cap.style.zIndex = isCur ? '12' : (isParked ? '4' : '6');

      cap.classList.toggle('is-stacked', isStacked);
      cap.classList.toggle('is-focused', isCur && !isStacked && !isParked);
      cap.classList.toggle('is-parked', isParked);
      cap.classList.remove('pk-pass', 'pk-flag', 'pk-pend', 'emit-flag', 'emit-pend', 'emit-pass');
      if (isParked) cap.classList.add(parkedKind(id));
      else if (!isStacked) {
        var em = p.s > 0 ? mapChannel(sPos, id).emitted : false;
        var fId = classifyRow(window.HERO_ROWS_DATA[id].row).finding;
        if (em) cap.classList.add(fId === 'notification_unconfirmed' ? 'emit-pend' : (MC.findingKind(fId) === 'received' ? 'emit-pass' : 'emit-flag'));
      }

      // Three live check ticks on moving capsule: CRM(2), Dedup(3), Notice(4)
      var ticks = cap.querySelectorAll('.mfa-cap-ticks i');
      var st = snap.stage;
      for (var t = 0; t < 3; t++) {
        var gateNum = t + 2;
        ticks[t].className = '';
        if (!isStacked && !isParked && (isCur || sPos > 0.05) && st >= gateNum) {
          var vs = views[gateNum - 1].state;
          ticks[t].className = vs === 'flag' ? 't-flag' : vs === 'pending' ? 't-pend' : 't-pass';
        } else if (isParked || (sPos >= 0.99)) {
          // Keep ticks clean on parked state (hidden by CSS anyway)
        }
      }
    });

    if (whisperEl && whisperTextEl) {
      var wKind = parkedKind(snap.curId);
      whisperEl.setAttribute('data-kind', wKind);
      var wText = WHISPER_COPY[snap.curId] || (snap.curId + ' · checking 5 audit gates');
      if (whisperTextEl.textContent !== wText) whisperTextEl.textContent = wText;
    }

    drawCanvas(snap);
  }

  // Pointer parallax: critically damped lerp, decays to rest and stops RAF (touch & reduced-motion excluded)
  function runParallax() {
    parRaf = null;
    if (MC.isReduced()) { pointer.x = 0; pointer.y = 0; return; }
    pointer.x += (pointer.tx - pointer.x) * 0.14;
    pointer.y += (pointer.ty - pointer.y) * 0.14;
    if (Math.abs(pointer.tx - pointer.x) > 0.002 || Math.abs(pointer.ty - pointer.y) > 0.002) {
      parRaf = requestAnimationFrame(runParallax);
    }
  }
  if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
    stageEl.addEventListener('pointermove', function (e) {
      if (MC.isReduced()) return;
      var r = stageEl.getBoundingClientRect();
      pointer.tx = MC.clamp(((e.clientX - r.left) / r.width - 0.5) * 2, -1, 1);
      pointer.ty = MC.clamp(((e.clientY - r.top) / r.height - 0.5) * 2, -1, 1);
      if (!parRaf) parRaf = requestAnimationFrame(runParallax);
    });
    stageEl.addEventListener('pointerleave', function () {
      pointer.tx = 0; pointer.ty = 0;
      if (!parRaf) parRaf = requestAnimationFrame(runParallax);
    });
  }

  buildLayout();
  window.MotionCore.createController({
    direction: 'A',
    mapChannel: mapChannel,
    render: renderStage,
    resetVisual: function () { buildLayout(); }
  });
  stageEl.classList.add('is-ready');

  var resizeT = null;
  function scheduleRelayout() {
    if (resizeT) clearTimeout(resizeT);
    resizeT = setTimeout(function () {
      if (stageEl.clientWidth > 0 && stageEl.clientHeight > 0) {
        buildLayout();
        if (window.__heroMotion) window.__heroMotion.snapshotRender();
      }
    }, 60);
  }
  window.addEventListener('resize', scheduleRelayout);
  if (typeof ResizeObserver === 'function') {
    try {
      var stageRo = new ResizeObserver(scheduleRelayout);
      stageRo.observe(stageEl);
    } catch (_) {}
  }
  window.__totameRelayoutHero = function () {
    if (stageEl.clientWidth > 0 && stageEl.clientHeight > 0) {
      buildLayout();
      if (window.__heroMotion) window.__heroMotion.snapshotRender();
    }
  };
  document.fonts && document.fonts.ready && document.fonts.ready.then(function () {
    if (window.__heroMotion) window.__heroMotion.snapshotRender();
  });
})();


  /* Hero -> Pipeline exact row handoff: keep anchor navigation, send current 6-column row once */
  (function bindHeroToPipelineTrace() {
    var traceLink = document.getElementById('pw-trace-link');
    if (!traceLink) return;
    traceLink.addEventListener('click', function () {
      var st = window.__heroMotion ? window.__heroMotion.getState() : null;
      var eidEl = document.getElementById('pwi-event-id');
      var curId = (st && st.curId) || (eidEl ? eidEl.textContent.trim() : 'evt_2058');
      var data = (window.HERO_ROWS_DATA || {})[curId];
      var targetPipe = document.getElementById('audit-pipeline');
      if (data && data.row && targetPipe && typeof CustomEvent === 'function') {
        targetPipe.dispatchEvent(new CustomEvent('totame:trace-row', { detail: { row: data.row }, bubbles: false }));
      }
    });
  })();


  /* Anatomy v3 — persistent 8-branch contribution network, truthful initial 6/6 state,
     user-triggered single tally replay, exact partial counters & amber/red split.
     Never rebuilds SVG paths on paint; never lights unprocessed rows in tally/counter modes. */
  (function initAnatomyV3() {
    'use strict';
    var anatomySec = document.getElementById('outcome-anatomy');
    if (!anatomySec) return;
    var MC = window.MotionCore;
    var units = Array.prototype.slice.call(anatomySec.querySelectorAll('.anat-unit'));
    var segs = Array.prototype.slice.call(anatomySec.querySelectorAll('.anat-seg'));
    var stackBar = anatomySec.querySelector('.anat-stack-bar');
    var flowStage = document.getElementById('anat-flow-stage');
    var flowSvg = document.getElementById('anat-flow-svg');
    var playBtn = document.getElementById('anat-play');
    var tallyStatus = document.getElementById('anat-tally-status');
    var rBox = document.getElementById('anat-readout');
    var rId = document.getElementById('anat-readout-id');
    var rPill = document.getElementById('anat-readout-pill');
    var rText = document.getElementById('anat-readout-text');
    var acr = {
      received: document.getElementById('acr-received'),
      missing: document.getElementById('acr-missing'),
      duplicates: document.getElementById('acr-duplicates'),
      notification_issues: document.getElementById('acr-notification_issues')
    };
    var counterBtns = {};
    Array.prototype.slice.call(anatomySec.querySelectorAll('.anat-counter-btn')).forEach(function (b) {
      counterBtns[b.getAttribute('data-anat-counter')] = b;
    });
    var liveLabels = {};
    Array.prototype.slice.call(anatomySec.querySelectorAll('[data-tally-live]')).forEach(function (el) {
      liveLabels[el.getAttribute('data-tally-live')] = el;
    });

    var COUNTER_KEYS = ['received', 'missing', 'duplicates', 'notification_issues'];
    var HERO_ORDER = units.map(function (u) { return u.getAttribute('data-anat-row'); });
    var totalRows = HERO_ORDER.length || 6;
    var HERO_ROWS = window.HERO_ROWS_DATA || {};
    var CLASSIFIED = {};
    HERO_ORDER.forEach(function (id) {
      if (HERO_ROWS[id]) CLASSIFIED[id] = classifyRow(HERO_ROWS[id].row);
    });
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var pickedId = CLASSIFIED.evt_2058 ? 'evt_2058' : HERO_ORDER[0];
    var activeCounter = null;
    // Authoritative processed row count: starts at full truth (6/6), never auto-resets on scroll.
    var tallyCount = totalRows;
    var tallySimMs = totalRows * 420;
    var ROW_MS = 420;
    var tallying = false;
    var tallyRafId = null;
    var lastTallyWall = 0;
    var anatInView = true;
    var links = [];
    var linksBuilt = false;

    function computeTallyMap(count) {
      var m = { received: 0, missing: 0, duplicates: 0, notification_issues: 0, unconfirmed: 0, failed: 0 };
      for (var i = 0; i < count && i < HERO_ORDER.length; i++) {
        var c = CLASSIFIED[HERO_ORDER[i]];
        if (!c) continue;
        COUNTER_KEYS.forEach(function (k) { m[k] += c.summary[k]; });
        if (c.notifNorm === 'unconfirmed') m.unconfirmed += 1;
        else if (c.notifNorm === 'failed') m.failed += 1;
      }
      return m;
    }
    var fullAgg = computeTallyMap(totalRows);

    var byFinding = {};
    HERO_ORDER.forEach(function (id) {
      var c = CLASSIFIED[id];
      if (!c) return;
      if (!byFinding[c.finding]) byFinding[c.finding] = [];
      byFinding[c.finding].push(id);
    });

    function setStrongAndFill(countMap) {
      var uncSub = typeof countMap.unconfirmed === 'number' ? countMap.unconfirmed : 0;
      var failSub = typeof countMap.failed === 'number' ? countMap.failed : 0;
      COUNTER_KEYS.forEach(function (k) {
        var btn = counterBtns[k];
        if (!btn) return;
        btn.setAttribute('data-processed-count', String(tallyCount));
        var strongEl = btn.querySelector('.anat-bar-label strong');
        var newStrong = countMap[k] + ' / ' + totalRows;
        if (strongEl && strongEl.textContent !== newStrong) {
          strongEl.textContent = newStrong;
          if (strongEl.animate && !reducedMotion()) {
            strongEl.animate([{ opacity: 0.38 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
          }
        }
        var fills = btn.querySelectorAll('.anat-bar-fill');
        if (k === 'notification_issues') {
          if (fills[0]) {
            fills[0].style.width = ((uncSub / totalRows) * 100).toFixed(4) + '%';
            fills[0].title = uncSub + ' unconfirmed counted (' + tallyCount + '/' + totalRows + ' rows processed)';
          }
          if (fills[1]) {
            fills[1].style.width = ((failSub / totalRows) * 100).toFixed(4) + '%';
            fills[1].title = failSub + ' failed counted (' + tallyCount + '/' + totalRows + ' rows processed)';
          }
          var descEl = btn.querySelector('.anat-cnt-desc');
          if (descEl) descEl.textContent = uncSub + ' unconfirmed + ' + failSub + ' failed';
        } else if (fills[0]) {
          fills[0].style.width = ((countMap[k] / totalRows) * 100).toFixed(4) + '%';
        }
        if (liveLabels[k]) liveLabels[k].textContent = 'counted ' + countMap[k];
      });
    }

    function setCounterPills(kind, text) {
      if (!rPill) return;
      rPill.className = 'finding-pill ' + (kind === 'received' ? 'fp-received' : (kind === 'pending' ? 'fp-pending' : 'fp-exception'));
      MC.setMonoLabel(rPill, text);
    }

    function renderContribRow(map, multiplier) {
      COUNTER_KEYS.forEach(function (k) {
        if (!acr[k]) return;
        var val = map[k] * (multiplier || 1);
        acr[k].textContent = k + ' ' + (val > 0 ? '+' + val : '0');
        acr[k].classList.toggle('is-pos', val > 0);
      });
    }

    function paintLinks(mode, arg) {
      links.forEach(function (lnk) {
        lnk.el.classList.remove('is-hot', 'is-dim', 'is-flowing', 'is-done-flow', 'is-soft', 'is-overview');
        lnk.dotS.classList.remove('is-hot');
        lnk.dotT.classList.remove('is-hot');
        if (mode === 'row') {
          if (lnk.id === arg) { lnk.el.classList.add('is-hot'); lnk.dotS.classList.add('is-hot'); lnk.dotT.classList.add('is-hot'); }
          else lnk.el.classList.add('is-dim');
        } else if (mode === 'counter') {
          var cIdx = HERO_ORDER.indexOf(lnk.id);
          if (lnk.counter === arg && cIdx >= 0 && cIdx < tallyCount) {
            lnk.el.classList.add('is-hot'); lnk.dotS.classList.add('is-hot'); lnk.dotT.classList.add('is-hot');
          } else lnk.el.classList.add('is-dim');
        } else if (mode === 'tally') {
          var rIdx = HERO_ORDER.indexOf(lnk.id);
          if (rIdx >= 0 && rIdx < arg) {
            lnk.el.classList.add(rIdx === arg - 1 ? 'is-hot' : 'is-done-flow');
            if (rIdx === arg - 1 && tallying) lnk.el.classList.add('is-flowing');
            if (rIdx === arg - 1) { lnk.dotS.classList.add('is-hot'); lnk.dotT.classList.add('is-hot'); }
          } else {
            // Unprocessed rows stay dim and never show contribution early
            lnk.el.classList.add('is-dim');
          }
        } else {
          // Complete network: every true contribution line remains softly visible, picked row emphasized
          lnk.el.classList.add(lnk.id === pickedId ? 'is-hot' : 'is-overview');
          if (lnk.id === pickedId) { lnk.dotS.classList.add('is-hot'); lnk.dotT.classList.add('is-hot'); }
        }
      });
    }

    function buildLinksOnce() {
      if (linksBuilt || !flowSvg) return;
      flowSvg.innerHTML = '';
      COUNTER_KEYS.forEach(function (k) {
        HERO_ORDER.forEach(function (id) {
          var c = CLASSIFIED[id];
          if (!c || c.summary[k] <= 0) return;
          var colorCls = k === 'received' ? 'lk-ink' : (k === 'duplicates' ? 'lk-dup' : (k === 'missing' ? 'lk-red' : (c.notifNorm === 'unconfirmed' ? 'lk-amber' : 'lk-red')));
          var p = document.createElementNS(SVG_NS, 'path');
          p.setAttribute('class', 'anat-link ' + colorCls);
          p.setAttribute('fill', 'none');
          p.setAttribute('d', 'M 0 0 C 0 0, 0 0, 0 0');
          flowSvg.appendChild(p);
          var ds = document.createElementNS(SVG_NS, 'circle');
          ds.setAttribute('r', '2.8');
          ds.setAttribute('class', 'anat-port-dot ' + colorCls);
          flowSvg.appendChild(ds);
          var dt = document.createElementNS(SVG_NS, 'circle');
          dt.setAttribute('r', '2.8');
          dt.setAttribute('class', 'anat-port-dot ' + colorCls);
          flowSvg.appendChild(dt);
          links.push({ el: p, dotS: ds, dotT: dt, id: id, counter: k, lastD: '' });
        });
      });
      linksBuilt = true;
    }

    function drawAnatomyFlow() {
      if (!flowSvg || !flowStage) return;
      if (window.innerWidth < 1000 || !flowSvg.checkVisibility()) return;
      buildLinksOnce();
      var stageRect = flowStage.getBoundingClientRect();
      var W = Math.round(stageRect.width), H = Math.round(stageRect.height);
      if (W < 200 || H < 100) return;
      flowSvg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

      var portOffsets = {};
      COUNTER_KEYS.forEach(function (k) {
        var contributors = HERO_ORDER.filter(function (id) { return CLASSIFIED[id] && CLASSIFIED[id].summary[k] > 0; });
        portOffsets[k] = {};
        contributors.forEach(function (id, idx) {
          var spread = contributors.length > 2 ? 12 : 14;
          portOffsets[k][id] = (idx - (contributors.length - 1) / 2) * spread;
        });
      });

      links.forEach(function (lnk) {
        var unitEl = anatomySec.querySelector('.anat-unit[data-anat-row="' + lnk.id + '"]');
        var targetEl = counterBtns[lnk.counter];
        if (!unitEl || !targetEl) return;
        var ur = unitEl.getBoundingClientRect();
        var tr = targetEl.getBoundingClientRect();
        var x0 = ur.right - stageRect.left + 2;
        var y0 = ur.top - stageRect.top + ur.height / 2;
        var x1 = tr.left - stageRect.left - 3;
        var y1 = tr.top - stageRect.top + tr.height / 2 + (portOffsets[lnk.counter][lnk.id] || 0);
        var dx = Math.max(40, x1 - x0);
        var d = 'M ' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' C ' + (x0 + dx * 0.48).toFixed(1) + ' ' + y0.toFixed(1) + ', ' + (x1 - dx * 0.48).toFixed(1) + ' ' + y1.toFixed(1) + ', ' + x1.toFixed(1) + ' ' + y1.toFixed(1);
        if (d !== lnk.lastD) {
          lnk.lastD = d;
          lnk.el.setAttribute('d', d);
          lnk.dotS.setAttribute('cx', x0.toFixed(1)); lnk.dotS.setAttribute('cy', y0.toFixed(1));
          lnk.dotT.setAttribute('cx', x1.toFixed(1)); lnk.dotT.setAttribute('cy', y1.toFixed(1));
        }
      });
    }

    function paintCounterHighlight() {
      COUNTER_KEYS.forEach(function (k) {
        var b = counterBtns[k];
        if (!b) return;
        var cPicked = CLASSIFIED[pickedId];
        var on = activeCounter === k || (activeCounter === null && cPicked && cPicked.summary[k] > 0);
        b.classList.toggle('is-picked', on);
        var pickedProcessed = tallyCount >= totalRows || HERO_ORDER.indexOf(pickedId) < tallyCount;
        b.classList.toggle('is-linked-active', activeCounter === null && pickedProcessed && cPicked && cPicked.summary[k] > 0);
        b.setAttribute('aria-pressed', activeCounter === k ? 'true' : 'false');
      });
    }

    function paintAnatomyRow(id, userTriggered, mode) {
      var c = CLASSIFIED[id];
      if (!c) return;
      pickedId = id;
      if (userTriggered) activeCounter = null;
      units.forEach(function (b) {
        var on = b.getAttribute('data-anat-row') === id;
        b.classList.toggle('is-picked', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      segs.forEach(function (seg) {
        seg.classList.toggle('is-seg-picked', seg.getAttribute('data-anat-seg') === c.finding);
      });
      if (stackBar && userTriggered) stackBar.classList.add('has-user-pick');

      var kind = (c.finding === 'received' || c.finding === 'none') ? 'received' : (c.finding === 'notification_unconfirmed' ? 'pending' : 'exception');
      if (rBox) rBox.setAttribute('data-finding-kind', kind);
      if (rId) rId.textContent = id;
      setCounterPills(kind, c.finding);
      if (rText) {
        var contrib = [];
        if (c.summary.received) contrib.push('received +1');
        if (c.summary.missing) contrib.push('missing +1');
        if (c.summary.duplicates) contrib.push('duplicates +1');
        if (c.summary.notification_issues) contrib.push('notification_issues +1');
        rText.textContent = 'Expected ' + c.expected_status + ', observed ' + c.observedRaw + ', notification_status ' +
          (c.notifRaw || '(blank)') + ' → finding ' + c.finding + '. Counter contribution: ' +
          (contrib.length ? contrib.join(' · ') : 'none of the four counters increases') + '.';
      }
      renderContribRow(c.summary, 1);
      paintCounterHighlight();
      paintLinks(mode === 'tally' ? 'tally' : mode === 'overview' ? 'overview' : 'row', mode === 'tally' ? tallyCount : id);
    }

    function paintCounterDetail(key) {
      var partial = computeTallyMap(tallyCount);
      var countedIds = HERO_ORDER.slice(0, tallyCount).filter(function (id) { return CLASSIFIED[id] && CLASSIFIED[id].summary[key] > 0; });
      var allIds = HERO_ORDER.filter(function (id) { return CLASSIFIED[id] && CLASSIFIED[id].summary[key] > 0; });
      if (rBox) rBox.setAttribute('data-finding-kind', key === 'missing' ? 'exception' : (key === 'notification_issues' ? 'pending' : 'received'));
      if (rId) rId.textContent = key;
      setCounterPills(key === 'missing' ? 'exception' : (key === 'notification_issues' ? 'pending' : 'received'), partial[key] + ' counted · ' + tallyCount + '/' + totalRows + ' processed');
      if (rText) {
        rText.textContent = 'Counted so far (' + tallyCount + '/' + totalRows + ' rows processed): ' + partial[key] + ' — ' +
          (countedIds.length ? countedIds.join(', ') : 'none of the processed rows contribute to this counter yet') +
          '. Unprocessed rows are excluded; full-file total after all ' + totalRows + ' rows would be ' + fullAgg[key] + ' (' + allIds.join(', ') + ').';
      }
      var onlyKey = { received: 0, missing: 0, duplicates: 0, notification_issues: 0 };
      onlyKey[key] = partial[key];
      renderContribRow(onlyKey, 1);
    }

    function markUnprocessedNote(id) {
      var idx = HERO_ORDER.indexOf(id);
      if (tallyCount < totalRows && idx >= tallyCount && rText) {
        rText.textContent += ' Note: this record is row ' + (idx + 1) + ' and has not been tallied yet — its contribution is previewed here but excluded from the counters above.';
      }
    }

    function refreshPlayBtn() {
      if (!playBtn) return;
      if (reducedMotion()) {
        playBtn.setAttribute('aria-pressed', 'false');
        playBtn.textContent = 'Step next row in tally';
        return;
      }
      playBtn.setAttribute('aria-pressed', tallying ? 'true' : 'false');
      if (tallying) playBtn.textContent = 'Pause tally trace';
      else playBtn.textContent = (tallyCount > 0 && tallyCount < totalRows) ? 'Resume tally trace' : 'Replay tally trace';
    }

    function stopTallyClock() {
      tallying = false;
      if (tallyRafId !== null) { cancelAnimationFrame(tallyRafId); tallyRafId = null; }
      lastTallyWall = 0;
      refreshPlayBtn();
    }

    function syncTallyCounters(count) {
      tallyCount = Math.max(0, Math.min(totalRows, count));
      var partial = computeTallyMap(tallyCount);
      setStrongAndFill(partial);
      units.forEach(function (u, i) {
        var uid = u.getAttribute('data-anat-row');
        var isProcessed = i < tallyCount;
        u.classList.toggle('is-tallied', isProcessed);
        u.classList.toggle('is-contrib-match', Boolean(activeCounter && isProcessed && CLASSIFIED[uid] && CLASSIFIED[uid].summary[activeCounter] > 0));
      });
      paintLinks(activeCounter ? 'counter' : 'tally', activeCounter || tallyCount);
      var incSum = partial.received + partial.missing + partial.duplicates + partial.notification_issues;
      if (tallyStatus) {
        tallyStatus.textContent = tallyCount === totalRows
          ? 'All ' + totalRows + '/' + totalRows + ' rows tallied · ' + incSum + ' counter increments'
          : 'Tally progress: ' + tallyCount + ' of ' + totalRows + ' rows processed · ' + incSum + ' counter increments so far (unprocessed rows excluded)';
      }
    }

    function drawOnNewRowLinks(rowId) {
      if (reducedMotion()) return;
      links.forEach(function (lnk) {
        if (lnk.id !== rowId || !lnk.el.animate) return;
        try {
          var len = lnk.el.getTotalLength();
          if (!len) return;
          lnk.el.classList.add('is-drawing');
          var clearDrawing = function () { lnk.el.classList.remove('is-drawing'); };
          var anim = lnk.el.animate(
            [{ strokeDasharray: len + 'px', strokeDashoffset: len + 'px' }, { strokeDasharray: len + 'px', strokeDashoffset: '0px' }],
            { duration: 420, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }
          );
          anim.onfinish = clearDrawing;
          anim.oncancel = clearDrawing;
          setTimeout(clearDrawing, 460);
        } catch (_) {}
      });
    }

    function stepTallyVisual(count) {
      var prevCount = tallyCount;
      syncTallyCounters(count);
      if (activeCounter) {
        paintCounterHighlight();
        paintLinks('counter', activeCounter);
        paintCounterDetail(activeCounter);
      } else if (count > 0 && HERO_ORDER[count - 1]) {
        var lastId = HERO_ORDER[count - 1];
        paintAnatomyRow(lastId, false, 'tally');
        paintLinks('tally', count);
        if (count > prevCount && count <= totalRows) drawOnNewRowLinks(lastId);
      } else {
        paintLinks('tally', 0);
        COUNTER_KEYS.forEach(function (k) { if (counterBtns[k]) counterBtns[k].classList.remove('is-picked'); });
        units.forEach(function (b) { b.classList.remove('is-picked'); b.setAttribute('aria-pressed', 'false'); });
        segs.forEach(function (seg) { seg.classList.remove('is-seg-picked'); });
        if (rBox) rBox.setAttribute('data-finding-kind', 'pending');
        if (rId) rId.textContent = '0 / ' + totalRows + ' records tallied';
        setCounterPills('pending', '0 / ' + totalRows + ' processed');
        if (rText) rText.textContent = 'Counters and red/amber bars count only records already processed in the tally. Unprocessed records contribute nothing until their turn.';
        renderContribRow({ received: 0, missing: 0, duplicates: 0, notification_issues: 0 }, 1);
      }
    }

    function finishTally() {
      stopTallyClock();
      tallySimMs = totalRows * ROW_MS;
      syncTallyCounters(totalRows);
      paintAnatomyRow(pickedId, false, 'overview');
      paintLinks('overview', null);
      if (tallyStatus) tallyStatus.textContent = 'All ' + totalRows + '/' + totalRows + ' rows tallied · ' + (fullAgg.received + fullAgg.missing + fullAgg.duplicates + fullAgg.notification_issues) + ' counter increments';
      refreshPlayBtn();
    }

    function tickTally(wallNow) {
      tallyRafId = null;
      if (!tallying || reducedMotion()) return;
      var dtMs = lastTallyWall ? Math.min(64, wallNow - lastTallyWall) : 16.67;
      lastTallyWall = wallNow;
      if (document.hidden || !anatInView) {
        lastTallyWall = 0;
        return;
      }
      tallySimMs += dtMs;
      var nextCount = Math.min(totalRows, Math.floor(tallySimMs / ROW_MS));
      if (tallySimMs >= totalRows * ROW_MS + 80) {
        finishTally();
        return;
      }
      if (nextCount !== tallyCount) stepTallyVisual(nextCount);
      tallyRafId = requestAnimationFrame(tickTally);
    }

    function ensureTallyRaf() {
      if (!tallying || reducedMotion() || tallyRafId !== null || document.hidden || !anatInView) return;
      lastTallyWall = 0;
      tallyRafId = requestAnimationFrame(tickTally);
    }

    function startTallyReplay() {
      anatUserTouched = true;
      if (reducedMotion()) {
        var next = tallyCount >= totalRows ? 1 : tallyCount + 1;
        stepTallyVisual(next);
        if (next === totalRows && tallyStatus) tallyStatus.textContent = 'Tally complete (manual reduced-motion step) · ' + totalRows + '/' + totalRows + ' rows';
        return;
      }
      if (tallyCount >= totalRows) {
        tallyCount = 0;
        tallySimMs = 0;
        activeCounter = null;
        stepTallyVisual(0);
      } else {
        // Resuming from partial: continue clock just before next row commits
        tallySimMs = Math.max(tallyCount * ROW_MS, (tallyCount - 1) * ROW_MS + 1);
      }
      tallying = true;
      refreshPlayBtn();
      ensureTallyRaf();
    }
    var anatUserTouched = false;

    segs.forEach(function (seg) {
      var f = seg.getAttribute('data-anat-seg');
      var list = byFinding[f] || [];
      seg.style.width = ((list.length / totalRows) * 100).toFixed(4) + '%';
      seg.hidden = list.length === 0;
      var numEl = seg.querySelector('.anat-seg-num');
      if (numEl) numEl.textContent = String(list.length);
      seg.disabled = false;
      seg.addEventListener('click', function () {
        stopTallyClock();
        anatUserTouched = true;
        activeCounter = null;
        syncTallyCounters(tallyCount);
        var pool = byFinding[f] || [];
        if (!pool.length) return;
        var curIdx = pool.indexOf(pickedId);
        var nextId = pool[(curIdx + 1) % pool.length];
        paintAnatomyRow(nextId, true, 'row');
        markUnprocessedNote(nextId);
      });
    });

    units.forEach(function (btn) {
      btn.disabled = false;
      var id = btn.getAttribute('data-anat-row');
      var fEl = btn.querySelector('.anat-unit-finding');
      if (fEl && CLASSIFIED[id]) MC.setMonoLabel(fEl, CLASSIFIED[id].finding);
      btn.addEventListener('click', function () {
        stopTallyClock();
        anatUserTouched = true;
        activeCounter = null;
        window.__totameSelectedId = id;
        units.forEach(function (u) { u.classList.remove('is-contrib-match'); });
        syncTallyCounters(tallyCount);
        paintAnatomyRow(id, true, 'row');
        markUnprocessedNote(id);
      });
    });

    window.__anatomySyncRow = function (eventId) {
      if (!CLASSIFIED[eventId]) return;
      stopTallyClock();
      anatUserTouched = true;
      activeCounter = null;
      tallyCount = totalRows;
      units.forEach(function (u) { u.classList.remove('is-contrib-match'); });
      syncTallyCounters(tallyCount);
      paintAnatomyRow(eventId, true, 'row');
      markUnprocessedNote(eventId);
    };

    Object.keys(counterBtns).forEach(function (k) {
      var btn = counterBtns[k];
      btn.disabled = false;
      btn.addEventListener('click', function () {
        stopTallyClock();
        anatUserTouched = true;
        activeCounter = activeCounter === k ? null : k;
        syncTallyCounters(tallyCount);
        if (activeCounter) {
          units.forEach(function (u) { u.classList.remove('is-picked'); u.setAttribute('aria-pressed', 'false'); });
          segs.forEach(function (seg) { seg.classList.remove('is-seg-picked'); });
          paintCounterHighlight();
          paintLinks('counter', activeCounter);
          paintCounterDetail(activeCounter);
        } else {
          paintAnatomyRow(pickedId, true, 'row');
          markUnprocessedNote(pickedId);
        }
      });
    });

    if (playBtn) {
      playBtn.disabled = false;
      refreshPlayBtn();
      playBtn.addEventListener('click', function () {
        if (tallying) {
          stopTallyClock();
          syncTallyCounters(tallyCount);
          if (tallyStatus) tallyStatus.textContent = 'Tally paused at ' + tallyCount + '/' + totalRows + ' processed rows · counters show processed rows only';
          return;
        }
        startTallyReplay();
      });
    }

    // Initial state: truthful full tally (6/6 = 4/1/1/2), no reset-to-zero jump.
    drawAnatomyFlow();
    syncTallyCounters(totalRows);
    paintAnatomyRow(pickedId, false, 'overview');
    refreshPlayBtn();

    var resizeT = null;
    window.addEventListener('resize', function () {
      if (resizeT) clearTimeout(resizeT);
      resizeT = setTimeout(function () {
        drawAnatomyFlow();
        if (window.innerWidth >= 1000) {
          if (activeCounter) paintLinks('counter', activeCounter);
          else if (tallyCount < totalRows || tallying) paintLinks('tally', tallyCount);
          else paintLinks('overview', null);
        }
      }, 90);
    });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { drawAnatomyFlow(); });

    if ('IntersectionObserver' in window) {
      try {
        var sweptOnce = false;
        var aio = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            anatInView = en.isIntersecting;
            if (en.isIntersecting) {
              drawAnatomyFlow();
              ensureTallyRaf();
              if (!sweptOnce && !reducedMotion() && flowSvg && flowSvg.animate && window.innerWidth >= 1000) {
                sweptOnce = true;
                flowSvg.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 520, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' });
              }
            } else if (tallyRafId !== null) {
              cancelAnimationFrame(tallyRafId); tallyRafId = null; lastTallyWall = 0;
            }
          });
        }, { threshold: 0.12 });
        aio.observe(anatomySec);
      } catch (_) {}
    }
    document.addEventListener('visibilitychange', function () {
      lastTallyWall = 0;
      if (!document.hidden) ensureTallyRaf();
    });
    if (window.matchMedia) {
      var rmMq = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onRm = function () { stopTallyClock(); if (reducedMotion()) refreshPlayBtn(); };
      if (rmMq.addEventListener) rmMq.addEventListener('change', onRm);
    }
  })();


  /* Business Loop v3 — curved collaboration topology + artifact handoff handshake.
     Replaces tiny-dot rectangle chase with named artifact capsule Offer → Transfer → Receive/Human review → Echo.
     Preserves pin persistence, hover/focus preview & restore, walk/step semantics, bus & detail DOM contracts. */
  var loopDataEl = document.getElementById('loop-node-data');
  var loopCircuitEl = document.getElementById('loop-circuit');
  if (loopDataEl && loopCircuitEl) (function initLoopV3() {
    'use strict';
    var MC = window.MotionCore;
    var loopItems;
    try { loopItems = JSON.parse(loopDataEl.textContent); } catch (_) { loopItems = null; }
    if (!Array.isArray(loopItems) || !loopItems.length) return;

    var circuit = loopCircuitEl;
    var svg = circuit.querySelector('.loop-circuit-svg');
    var NS = 'http://www.w3.org/2000/svg';
    loopItems.forEach(function (item, i) { item._idx = i; });
    var bySlug = {};
    loopItems.forEach(function (item) { bySlug[item.slug] = item; });
    var DEFAULT_SLUG = 'validate';
    var activeSlug = DEFAULT_SLUG;
    var pinnedSlug = null;

    var cardBtns = Array.prototype.slice.call(circuit.querySelectorAll('.loop-card-btn'));
    var cardItems = Array.prototype.slice.call(circuit.querySelectorAll('.loop-card-item'));
    var mloopCards = Array.prototype.slice.call(document.querySelectorAll('.mloop-card[data-mloop-node]'));
    var mloopItems = Array.prototype.slice.call(document.querySelectorAll('.mloop-item'));
    var segPaths = Array.prototype.slice.call(circuit.querySelectorAll('.circuit-seg'));
    var segLabels = Array.prototype.slice.call(circuit.querySelectorAll('.seg-art-label'));

    var dNum = document.getElementById('loop-detail-num');
    var dTitle = document.getElementById('loop-detail-title');
    var dBadge = document.getElementById('loop-detail-badge');
    var dSummary = document.getElementById('loop-detail-summary');
    var dBody = document.getElementById('loop-detail-body');
    var dHuman = document.getElementById('loop-detail-human');
    var dHandoff = document.getElementById('loop-detail-handoff');
    var dFrom = document.getElementById('loop-detail-from');
    var dPanel = document.getElementById('loop-detail-panel');
    var loopLive = document.getElementById('loop-live');
    var mNum = document.getElementById('mloop-detail-num');
    var mTitle = document.getElementById('mloop-detail-title');
    var mBadge = document.getElementById('mloop-detail-badge');
    var mBody = document.getElementById('mloop-detail-body');
    var mHuman = document.getElementById('mloop-detail-human');
    var mHandoff = document.getElementById('mloop-detail-handoff');
    var mPanel = document.getElementById('mloop-detail-panel');

    var busTransfer = document.getElementById('loop-bus-transfer');
    var busArtifact = document.getElementById('loop-bus-artifact');
    var busBar = document.getElementById('loop-bus-bar');
    var cyclePos = document.getElementById('loop-cycle-pos');
    var humanChip = circuit.querySelector('.lb-human-chip');
    var activeWire = document.getElementById('loop-active-wire');
    var legacyToken = document.getElementById('loop-handoff-token');

    var mapNodes = Array.prototype.slice.call(document.querySelectorAll('.mloop-map-node'));
    var mTokenG = document.getElementById('mloop-map-token-g');
    var mlmapWire = document.querySelector('.mlmap-wire');
    var mlmapFeedback = document.querySelector('.mlmap-feedback');
    var mMapWrap = document.querySelector('.mloop-map-wrap');
    var mMapSvg = mMapWrap ? mMapWrap.querySelector('.mloop-map-svg') : null;

    var walkBtn = document.getElementById('loop-walk-btn');
    var stepBtn = document.getElementById('loop-step-btn');
    var mStepBtn = document.getElementById('mloop-step-btn');
    var walkNote = document.getElementById('loop-walk-note');
    var DEFAULT_NOTE = 'Each handoff capsule carries one stage output to the next stage; human approval gates every transfer. 08 Improve returns reviewed findings to 01 Discover.';
    var MAP_POS = {
      discover: [43, 25], validate: [137, 25], build: [231, 25], reach: [325, 25],
      deliver: [325, 101], revenue: [231, 101], analyse: [137, 101], improve: [43, 101]
    };

    // Geometry constants for desktop 2x4 curved stadium loop (>=1024px visible)
    var COL_LEFT_PCT = [15.5, 38.3333, 61.6667, 84.5];
    var TOP_ROW_PCT = 21.5, BOT_ROW_PCT = 78.5;
    var CIRCUIT_H = 540;

    // Build SVG echo layer & directional chevrons once (persistent nodes, only attributes updated)
    var echoWire = null;
    if (svg) {
      if (activeWire) {
        activeWire.setAttribute('pathLength', '1000');
        activeWire.setAttribute('fill', 'none');
        activeWire.classList.add('hc-beam-wire');
        svg.appendChild(activeWire); // lift above bridge bases
      }
      echoWire = document.createElementNS(NS, 'path');
      echoWire.setAttribute('id', 'loop-echo-wire');
      echoWire.setAttribute('class', 'loop-echo-wire');
      echoWire.setAttribute('fill', 'none');
      echoWire.setAttribute('pathLength', '1000');
      svg.appendChild(echoWire);
      if (activeWire) svg.appendChild(activeWire);
      if (echoWire) svg.appendChild(echoWire);
    }

    var bridgeMap = {}; // key "from-to" -> { path, label, d, samples, len, chevEl, vertical, labelText }
    var chevGroup = null;
    if (svg) {
      chevGroup = document.createElementNS(NS, 'g');
      chevGroup.setAttribute('class', 'hc-bridge-chevs');
      chevGroup.setAttribute('aria-hidden', 'true');

      segPaths.forEach(function (p) {
        var from = p.getAttribute('data-from'), to = p.getAttribute('data-to');
        var key = from + '-' + to;
        var labelEl = segLabels.filter(function (l) { return l.getAttribute('data-art-for') === key; })[0] || null;
        var chev = document.createElementNS(NS, 'path');
        chev.setAttribute('class', 'hc-bridge-chev');
        chev.setAttribute('d', 'M -3.5 -3.5 L 0 0 L -3.5 3.5');
        chev.setAttribute('fill', 'none');
        chevGroup.appendChild(chev);
        bridgeMap[key] = { key: key, from: from, to: to, path: p, label: labelEl, d: '', samples: [], len: 0, chevEl: chev, vertical: (from === 'reach' && to === 'deliver') || (from === 'improve' && to === 'discover') };
      });

      // Explicit paint order inside SVG: bridge bases (already in DOM) -> chevrons -> beam -> echo -> text labels on top
      var labelLayer0 = svg.querySelector('.seg-art-labels');
      if (chevGroup) svg.appendChild(chevGroup);
      if (activeWire) svg.appendChild(activeWire);
      if (echoWire) svg.appendChild(echoWire);
      if (labelLayer0) svg.appendChild(labelLayer0);
    }

    // HTML artifact packet on desktop circuit (the single primary moving body)
    var packetEl = document.createElement('div');
    packetEl.className = 'hc-artifact-packet';
    packetEl.setAttribute('aria-hidden', 'true');
    packetEl.innerHTML = '<span class="hap-orb"></span><span class="hap-label"></span>';
    circuit.appendChild(packetEl);
    var packetLabel = packetEl.querySelector('.hap-label');
    var packetW = 140, packetH = 32;

    // Mobile artifact pill on map
    var mPacketEl = null;
    if (mMapWrap) {
      mPacketEl = document.createElement('div');
      mPacketEl.className = 'mloop-artifact-pill';
      mPacketEl.setAttribute('aria-hidden', 'true');
      mMapWrap.appendChild(mPacketEl);
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function prevItem(it) { return loopItems[(it._idx - 1 + loopItems.length) % loopItems.length]; }
    function isCurrent(slug) { return bySlug[slug] && bySlug[slug].status === 'validating'; }
    function artifactOf(it) { return String(it.handoff || '').split(' → ')[0]; }

    function applyDesktopPositions() {
      cardItems.forEach(function (li, i) {
        var col = i < 4 ? i : (7 - i), row = i < 4 ? 0 : 1;
        li.style.left = COL_LEFT_PCT[col] + '%';
        li.style.top = (row === 0 ? TOP_ROW_PCT : BOT_ROW_PCT) + '%';
      });
      var coreBand = circuit.querySelector('.loop-core-band');
      if (coreBand) { coreBand.style.left = '23%'; coreBand.style.right = '23%'; }
    }

    function cubicControls(fromSlug, toSlug, boxes) {
      var s = boxes[fromSlug], d = boxes[toSlug];
      if (!s || !d) return null;
      if (toSlug === 'discover' && fromSlug === 'improve') {
        return [{ x: s.l, y: s.cy }, { x: s.l - 38, y: s.cy }, { x: d.l - 38, y: d.cy }, { x: d.l, y: d.cy }];
      }
      if (fromSlug === 'reach' && toSlug === 'deliver') {
        return [{ x: s.r, y: s.cy }, { x: s.r + 38, y: s.cy }, { x: d.r + 38, y: d.cy }, { x: d.r, y: d.cy }];
      }
      if (s.row === 0 && d.row === 0) {
        return [{ x: s.cx, y: s.t }, { x: s.cx + (d.cx - s.cx) * 0.25, y: s.t - 30 }, { x: d.cx - (d.cx - s.cx) * 0.25, y: d.t - 30 }, { x: d.cx, y: d.t }];
      }
      return [{ x: s.cx, y: s.b }, { x: s.cx + (d.cx - s.cx) * 0.25, y: s.b + 30 }, { x: d.cx - (d.cx - s.cx) * 0.25, y: d.b + 30 }, { x: d.cx, y: d.b }];
    }

    function layoutBridges() {
      applyDesktopPositions();
      if (!svg || window.innerWidth < 1024 || !circuit.checkVisibility()) return;
      var cr = circuit.getBoundingClientRect();
      var W = Math.round(cr.width), H = Math.round(cr.height || CIRCUIT_H);
      if (W < 400 || H < 200) return;
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('width', String(W));
      svg.setAttribute('height', String(H));

      var boxes = {};
      cardBtns.forEach(function (b) {
        var slug = b.getAttribute('data-loop-node');
        var it = bySlug[slug];
        var r = b.getBoundingClientRect();
        boxes[slug] = {
          cx: r.left - cr.left + r.width / 2,
          cy: r.top - cr.top + r.height / 2,
          l: r.left - cr.left, r: r.right - cr.left,
          t: r.top - cr.top, b: r.bottom - cr.top,
          row: it && it._idx >= 4 ? 1 : 0
        };
      });

      Object.keys(bridgeMap).forEach(function (key) {
        var bm = bridgeMap[key];
        var pts = cubicControls(bm.from, bm.to, boxes);
        if (!pts) return;
        var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1) + ' C ' + pts[1].x.toFixed(1) + ' ' + pts[1].y.toFixed(1) + ', ' + pts[2].x.toFixed(1) + ' ' + pts[2].y.toFixed(1) + ', ' + pts[3].x.toFixed(1) + ' ' + pts[3].y.toFixed(1);
        bm.d = d;
        bm.path.setAttribute('d', d);
        bm.path.setAttribute('fill', 'none');
        bm.path.removeAttribute('marker-end');
        var len = 0;
        try { len = bm.path.getTotalLength(); } catch (_) { len = 0; }
        bm.len = len || 1;
        var N = 121, samples = [];
        for (var i = 0; i < N; i++) {
          var pt = bm.path.getPointAtLength(bm.len * (i / (N - 1)));
          samples.push({ x: pt.x, y: pt.y });
        }
        bm.samples = samples;
        // Directional chevron at 0.22 along curve (well clear of midpoint label & parked chip)
        if (bm.chevEl && len) {
          var cp = bm.path.getPointAtLength(len * 0.14), cp2 = bm.path.getPointAtLength(len * 0.17);
          var ang = Math.atan2(cp2.y - cp.y, cp2.x - cp.x) * 180 / Math.PI;
          bm.chevEl.setAttribute('transform', 'translate(' + cp.x.toFixed(1) + ' ' + cp.y.toFixed(1) + ') rotate(' + ang.toFixed(1) + ')');
        }
        if (bm.label) {
          var mid = sampleOnBridge(bm, 0.5);
          bm.label.removeAttribute('transform');
          bm.label.setAttribute('text-anchor', 'middle');
          if (bm.vertical) {
            var vx = bm.from === 'improve' ? Math.max(24, mid.x) : Math.min(W - 24, mid.x);
            bm.label.setAttribute('x', vx.toFixed(1));
            bm.label.setAttribute('y', mid.y.toFixed(1));
            bm.label.setAttribute('transform', 'rotate(-90 ' + vx.toFixed(1) + ' ' + mid.y.toFixed(1) + ')');
          } else {
            var isTop = bySlug[bm.from] && bySlug[bm.from]._idx < 3;
            bm.label.setAttribute('x', mid.x.toFixed(1));
            bm.label.setAttribute('y', (mid.y + (isTop ? -13 : 21)).toFixed(1));
          }
        }
      });
      measurePacket();
      if (!activeHandoff) parkArtifactAtNode(activeSlug, true);
    }

    function sampleOnBridge(bm, s) {
      if (!bm || !bm.samples.length) return { x: 0, y: 0 };
      var N = bm.samples.length;
      var f = MC.clamp(s, 0, 1) * (N - 1);
      var i = Math.min(N - 2, Math.floor(f)), u = f - i;
      var a = bm.samples[i], b = bm.samples[i + 1];
      return { x: MC.lerp(a.x, b.x, u), y: MC.lerp(a.y, b.y, u) };
    }

    function measurePacket() {
      packetW = packetEl.offsetWidth || 140;
      packetH = packetEl.offsetHeight || 32;
    }

    function parkArtifactAtNode(slug, instant) {
      var it = bySlug[slug];
      if (!it) return;
      var pv = prevItem(it);
      var key = pv.slug + '-' + it.slug;
      var bm = bridgeMap[key];
      if (!bm) return;
      if (packetLabel.textContent !== artifactOf(pv)) packetLabel.textContent = artifactOf(pv);
      var pt = sampleOnBridge(bm, 0.5);
      if (instant) packetEl.classList.add('no-trans');
      packetEl.classList.remove('is-flying');
      packetEl.classList.add('is-parked');
      packetEl.style.transform = 'translate3d(' + (pt.x - packetW / 2).toFixed(1) + 'px,' + (pt.y - packetH / 2).toFixed(1) + 'px,0)';
      packetEl.style.opacity = '1';
      segLabels.forEach(function (l) {
        l.classList.toggle('is-chip-docked', l.getAttribute('data-art-for') === key);
      });
      if (instant) { void packetEl.offsetWidth; packetEl.classList.remove('no-trans'); }
    }

    // Mobile map helpers
    function mapHandoffD(fromSlug, toSlug) {
      var a = MAP_POS[fromSlug], b = MAP_POS[toSlug];
      if (!a || !b) return '';
      if (Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1])) {
        var sx = a[0] + (b[0] > a[0] ? 30 : -30), ex = b[0] - (b[0] > a[0] ? 30 : -30);
        var mx = (sx + ex) / 2;
        return 'M ' + sx + ' ' + a[1] + ' C ' + mx + ' ' + a[1] + ', ' + mx + ' ' + b[1] + ', ' + ex + ' ' + b[1];
      }
      var sy = a[1] + 19, ey = b[1] - 19;
      return 'M ' + a[0] + ' ' + sy + ' L ' + b[0] + ' ' + ey;
    }
    // Note: improve center is [43,101], discover is [43,25] — clean left vertical channel route:
    function mapFeedbackD() { return 'M 13 101 C 3 101, 3 25, 13 25'; }
    function mapPathFor(fromSlug, toSlug) {
      if (fromSlug === 'improve' && toSlug === 'discover') return mapFeedbackD();
      return mapHandoffD(fromSlug, toSlug);
    }
    function sampleSvgD(dStr, N) {
      var out = [];
      if (!dStr) return out;
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', dStr);
      var len = 0;
      try { len = p.getTotalLength(); } catch (_) { len = 0; }
      for (var i = 0; i <= (N || 40); i++) {
        var pt = p.getPointAtLength(len * (i / (N || 40)));
        out.push({ x: pt.x, y: pt.y });
      }
      return out;
    }
    function sampleArr(arr, s) {
      if (!arr || !arr.length) return { x: 0, y: 0 };
      var N = arr.length, f = MC.clamp(s, 0, 1) * (N - 1), i = Math.min(N - 2, Math.floor(f)), u = f - i;
      return { x: MC.lerp(arr[i].x, arr[i + 1].x, u), y: MC.lerp(arr[i].y, arr[i + 1].y, u) };
    }
    function setMToken(x, y) {
      if (mTokenG) mTokenG.style.transform = 'translate(' + x.toFixed(2) + 'px, ' + y.toFixed(2) + 'px)';
    }
    function positionMobileHandoff(h, s) {
      var mp = sampleArr(h.mobileSamples, s);
      if (mTokenG) {
        mTokenG.style.transition = 'none';
        setMToken(mp.x, mp.y);
      }
      if (mPacketEl && mMapSvg && mMapWrap) {
        var mr = mMapSvg.getBoundingClientRect();
        var scale = mr.width / 360 || 1;
        var offLeft = mMapSvg.offsetLeft || 0, offTop = mMapSvg.offsetTop || 0;
        var pw = mPacketEl.offsetWidth || 110, ph = mPacketEl.offsetHeight || 24;
        mPacketEl.style.transform = 'translate3d(' + (offLeft + mp.x * scale - pw / 2).toFixed(1) + 'px,' + (offTop + mp.y * scale - ph / 2).toFixed(1) + 'px,0)';
      }
    }

    // Render detail & selection states (all original text contracts preserved)
    function renderLoopDetail(slug, announce) {
      var it = bySlug[slug];
      if (!it) return;
      activeSlug = slug;
      var pv = prevItem(it);
      var pvArt = artifactOf(pv);

      if (dNum) dNum.textContent = pad2(it.n);
      if (dTitle) dTitle.textContent = it.name;
      if (dBadge) { dBadge.textContent = it.badge; dBadge.className = 'loop-detail-badge badge-' + it.status; }
      if (dSummary) dSummary.textContent = it.summary;
      if (dBody) dBody.textContent = it.body;
      if (dHuman) dHuman.textContent = it.human;
      if (dHandoff) dHandoff.textContent = it.handoff;
      if (dFrom) dFrom.textContent = '← From ' + pad2(pv.n) + ' ' + pv.name + ' · incoming: ' + pvArt;
      if (dPanel) {
        dPanel.setAttribute('data-current-status', it.status);
        if (announce && dPanel.animate && !reducedMotion()) dPanel.animate([{ opacity: 0.78 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      }

      if (mNum) mNum.textContent = pad2(it.n);
      if (mTitle) mTitle.textContent = it.name;
      if (mBadge) { mBadge.textContent = it.badge; mBadge.className = 'loop-detail-badge badge-' + it.status; }
      if (mBody) mBody.textContent = it.body;
      if (mHuman) mHuman.textContent = 'Human role today: ' + it.human;
      if (mHandoff) mHandoff.textContent = 'From ' + pad2(pv.n) + ' ' + pv.name + ' → Handoff: ' + it.handoff;
      if (mPanel) mPanel.setAttribute('data-current-status', it.status);

      cardBtns.forEach(function (b) {
        var s = b.getAttribute('data-loop-node');
        b.classList.toggle('is-active', s === slug);
        b.classList.toggle('is-pinned', s === pinnedSlug);
        b.setAttribute('data-pinned', s === pinnedSlug ? 'true' : 'false');
        b.setAttribute('aria-pressed', s === pinnedSlug ? 'true' : 'false');
      });
      cardItems.forEach(function (li, idx) {
        var s = cardBtns[idx] ? cardBtns[idx].getAttribute('data-loop-node') : '';
        li.classList.toggle('is-node-active', s === slug);
        li.classList.toggle('is-node-pinned', s === pinnedSlug);
      });
      mloopCards.forEach(function (b) {
        var ms = b.getAttribute('data-mloop-node');
        var on = ms === slug;
        b.classList.toggle('is-active', on);
        b.classList.toggle('is-pinned', ms === pinnedSlug);
        b.setAttribute('data-pinned', ms === pinnedSlug ? 'true' : 'false');
        b.setAttribute('aria-pressed', (pinnedSlug ? ms === pinnedSlug : on) ? 'true' : 'false');
      });

      if (busTransfer) busTransfer.textContent = pv.name + ' → ' + it.name;
      if (busArtifact) { busArtifact.textContent = pvArt; busArtifact.title = pv.handoff; }
      if (busBar) busBar.style.width = (((it._idx + 1) / loopItems.length) * 100).toFixed(2) + '%';
      if (cyclePos) cyclePos.textContent = 'Step ' + pad2(it.n) + '/08 · ' + (it.status === 'validating' ? 'validating' : (it.status === 'implemented' ? 'in place' : 'building'));

      mloopItems.forEach(function (li, idx) {
        li.classList.toggle('is-upstream', idx < it._idx);
        li.classList.toggle('is-active-node', idx === it._idx);
      });
      mapNodes.forEach(function (g) {
        var s = g.getAttribute('data-mloop-map');
        var itemForNode = bySlug[s];
        var idx = itemForNode ? itemForNode._idx : -1;
        g.classList.toggle('is-active-map', s === slug);
        g.classList.toggle('is-upstream-map', idx < it._idx);
        g.classList.toggle('is-loop-focus', s === DEFAULT_SLUG);
      });

      segPaths.forEach(function (seg) {
        var from = seg.getAttribute('data-from');
        var to = seg.getAttribute('data-to');
        var isOut = from === slug;
        var isIn = to === slug;
        var connected = isOut || isIn;
        seg.classList.toggle('is-lit', connected);
        seg.classList.toggle('is-lit-out', isOut);
        seg.classList.toggle('is-lit-in', isIn);
        seg.classList.toggle('is-lit-red', connected && (isCurrent(slug) || isCurrent(from) || isCurrent(to)));
      });
      segLabels.forEach(function (lab) {
        var pair = (lab.getAttribute('data-art-for') || '').split('-');
        var connected = pair.length === 2 && (pair[0] === slug || pair[1] === slug);
        lab.classList.toggle('is-connected-label', connected);
      });

      if (!activeHandoff) {
        parkArtifactAtNode(slug, false);
        if (MAP_POS[slug] && mTokenG) {
          var pm = mapPathFor(pv.slug, it.slug);
          var pts = sampleSvgD(pm, 20);
          var midPt = pts[Math.floor(pts.length / 2)];
          if (midPt) { mTokenG.style.transition = reducedMotion() ? 'none' : 'transform 320ms cubic-bezier(0.25,1,0.5,1)'; setMToken(midPt.x, midPt.y); }
        }
      }
      if (loopLive && announce) loopLive.textContent = pad2(it.n) + ' ' + it.name + ' (' + it.badge + '). Handoff: ' + it.handoff;
    }

    // Handoff visual runtime (single RAF for both Walk chain and manual Step)
    var OFFER_MS = 260, TRANSFER_END_MS = 1520, RECEIVE_END_MS = 1920, ECHO_END_MS = 2280;
    var activeHandoff = null;
    var handoffPaused = false;
    var loopRafId = null;
    var lastLoopWall = 0;
    var loopInView = true;

    function clearBridgeEffects() {
      if (activeWire) {
        activeWire.style.strokeDasharray = '';
        activeWire.style.strokeDashoffset = '';
        activeWire.style.opacity = '0';
        activeWire.removeAttribute('d');
        activeWire.classList.remove('is-on');
      }
      if (echoWire) {
        echoWire.style.strokeDasharray = '';
        echoWire.style.strokeDashoffset = '';
        echoWire.style.opacity = '0';
        echoWire.removeAttribute('d');
      }
      cardBtns.forEach(function (b) { b.classList.remove('is-offering', 'is-receiving'); });
      mloopCards.forEach(function (b) { b.classList.remove('is-offering', 'is-receiving'); });
      if (humanChip) humanChip.classList.remove('is-reviewing');
      if (mlmapWire) mlmapWire.classList.remove('is-moving-wire');
      if (mlmapFeedback) mlmapFeedback.classList.remove('is-moving-wire');
      segPaths.forEach(function (p) { p.classList.remove('is-handoff-wire'); });
      segLabels.forEach(function (l) { l.classList.remove('is-handoff-label'); });
      if (mPacketEl) mPacketEl.classList.remove('is-live');
    }

    function setBeamProgress(s, opacity) {
      if (!activeWire) return;
      activeWire.style.strokeDasharray = '1000';
      activeWire.style.strokeDashoffset = ((1 - MC.clamp(s, 0, 1)) * 1000).toFixed(2);
      activeWire.style.opacity = String(opacity);
      activeWire.classList.add('is-on');
    }

    function easeInOutSoft(t) {
      t = MC.clamp(t, 0, 1);
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    function handoffNoteText(fromIt, toIt) {
      return (fromIt.slug === 'improve' && toIt.slug === 'discover' ? 'Loop-back 08→01 (feedback): ' : '') +
        'Handoff ' + pad2(fromIt.n) + ' → ' + pad2(toIt.n) + ' · ' + fromIt.name + ' sends "' + artifactOf(fromIt) + '" to ' + toIt.name;
    }

    function beginHandoff(fromSlug, toSlug, opts) {
      opts = opts || {};
      var fromIt = bySlug[fromSlug], toIt = bySlug[toSlug];
      if (!fromIt || !toIt) return;
      if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
      clearBridgeEffects();
      handoffPaused = false;

      var bm = bridgeMap[fromSlug + '-' + toSlug];
      // Immediate detail & bus update keeps reading and DOM assertions synchronous with state
      renderLoopDetail(toSlug, Boolean(opts.announce));
      // Re-apply handoff-specific highlights after renderLoopDetail
      if (bm) {
        bm.path.classList.add('is-handoff-wire');
        if (bm.label) bm.label.classList.add('is-handoff-label');
        if (activeWire) { activeWire.setAttribute('d', bm.d); activeWire.style.strokeDashoffset = '1000'; activeWire.style.opacity = '0'; }
      }
      // label layer stays above all bridge/effect wires (ordered once at init)
      if (echoWire && bm) { echoWire.setAttribute('d', bm.d); echoWire.style.opacity = '0'; }
      cardBtns.forEach(function (b) {
        var s = b.getAttribute('data-loop-node');
        b.classList.toggle('is-offering', s === fromSlug);
        b.classList.toggle('is-receiving', s === toSlug);
      });
      mloopCards.forEach(function (b) {
        var ms = b.getAttribute('data-mloop-node');
        b.classList.toggle('is-offering', ms === fromSlug);
      });
      if (mlmapWire) mlmapWire.classList.toggle('is-moving-wire', fromSlug !== 'improve');
      if (mlmapFeedback) mlmapFeedback.classList.toggle('is-moving-wire', fromSlug === 'improve');

      if (walkNote && !opts.keepNote) walkNote.textContent = handoffNoteText(fromIt, toIt);
      if (packetLabel.textContent !== artifactOf(fromIt)) packetLabel.textContent = artifactOf(fromIt);
      measurePacket();

      if (reducedMotion() || opts.instant || !bm) {
        activeHandoff = null;
        clearBridgeEffects();
        renderLoopDetail(toSlug, false);
        parkArtifactAtNode(toSlug, true);
        return;
      }

      activeHandoff = {
        fromSlug: fromSlug, toSlug: toSlug, fromIt: fromIt, toIt: toIt, bm: bm,
        elapsed: 0,
        mobileSamples: sampleSvgD(mapPathFor(fromSlug, toSlug), 48)
      };
      packetEl.classList.remove('is-parked', 'no-trans');
      packetEl.classList.add('is-flying');
      packetEl.style.opacity = '1';
      if (mPacketEl) {
        mPacketEl.textContent = artifactOf(fromIt);
        mPacketEl.classList.add('is-live');
      }
      if (walkState === 'walking' && walkNote && typeof walkStepsDone === 'number') {
        walkNote.textContent = 'Walking closed loop · handoff ' + Math.min(loopItems.length, walkStepsDone + 1) + ' of ' + loopItems.length + ' · ' + handoffNoteText(fromIt, toIt);
      }
      positionHandoffVisual(0);
      ensureLoopRaf();
    }

    function positionHandoffVisual(t) {
      var h = activeHandoff;
      if (!h) return;
      var s;
      if (t < OFFER_MS) s = MC.lerp(0, 0.04, t / OFFER_MS);
      else if (t < TRANSFER_END_MS) s = MC.lerp(0.04, 0.93, easeInOutSoft((t - OFFER_MS) / (TRANSFER_END_MS - OFFER_MS)));
      else if (t < RECEIVE_END_MS) s = MC.lerp(0.93, 1, 1 - Math.pow(1 - MC.clamp((t - TRANSFER_END_MS) / (RECEIVE_END_MS - TRANSFER_END_MS), 0, 1), 3));
      else s = 1;

      var pt = sampleOnBridge(h.bm, s);
      packetEl.style.transform = 'translate3d(' + (pt.x - packetW / 2).toFixed(2) + 'px,' + (pt.y - packetH / 2).toFixed(2) + 'px,0)';
      positionMobileHandoff(h, s);

      // Source offering class clears once capsule is on the bridge
      if (t >= OFFER_MS) {
        cardBtns.forEach(function (b) { b.classList.remove('is-offering'); });
        mloopCards.forEach(function (b) { b.classList.remove('is-offering'); });
      }
      // Forward beam tracks leading edge of artifact; settles and fades during receive
      if (t < TRANSFER_END_MS) setBeamProgress(s, 0.95);
      else if (t < RECEIVE_END_MS) setBeamProgress(1, 0.95 * (1 - (t - TRANSFER_END_MS) / (RECEIVE_END_MS - TRANSFER_END_MS)));

      // Receive phase: target glow (already .is-receiving) + human approval indicator
      var inReceive = t >= TRANSFER_END_MS && t < ECHO_END_MS;
      if (humanChip) humanChip.classList.toggle('is-reviewing', inReceive);
      if (t >= RECEIVE_END_MS) {
        cardBtns.forEach(function (b) { b.classList.remove('is-receiving'); });
        mloopCards.forEach(function (b) { b.classList.remove('is-receiving'); });
      }

      // Echo phase: faint short reverse acknowledgment segment returning toward source (no competing body)
      if (echoWire) {
        if (t >= TRANSFER_END_MS + 80 && t <= ECHO_END_MS) {
          var eu = MC.clamp((t - (TRANSFER_END_MS + 80)) / (ECHO_END_MS - (TRANSFER_END_MS + 80)), 0, 1);
          echoWire.style.strokeDasharray = '170 830';
          echoWire.style.strokeDashoffset = (-eu * 830).toFixed(2);
          echoWire.style.opacity = (0.5 * (1 - eu)).toFixed(3);
        } else {
          echoWire.style.opacity = '0';
        }
      }
    }

    var walkState = 'idle';
    var walkStepsDone = 0;

    function tickLoop(wallNow) {
      loopRafId = null;
      if (!activeHandoff) return;
      var dt = lastLoopWall ? Math.min(50, wallNow - lastLoopWall) : 16.67;
      lastLoopWall = wallNow;
      if (document.hidden || !loopInView || handoffPaused) {
        lastLoopWall = 0;
        return;
      }
      activeHandoff.elapsed += dt;
      if (activeHandoff.elapsed >= ECHO_END_MS) {
        completeCurrentHandoff();
        return;
      }
      positionHandoffVisual(activeHandoff.elapsed);
      ensureLoopRaf();
    }

    function ensureLoopRaf() {
      if (!activeHandoff || loopRafId !== null || handoffPaused || document.hidden || !loopInView) return;
      lastLoopWall = 0;
      loopRafId = requestAnimationFrame(tickLoop);
    }

    function completeCurrentHandoff() {
      if (!activeHandoff) return;
      var h = activeHandoff;
      activeHandoff = null;
      if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
      clearBridgeEffects();
      renderLoopDetail(h.toSlug, false);
      parkArtifactAtNode(h.toSlug, false);

      if (walkState === 'walking') {
        walkStepsDone += 1;
        if (walkStepsDone >= loopItems.length) {
          walkState = 'idle';
          syncWalkButton('Completed one full 01 → 08 closed-loop walk · 08 Improve returned reviewed findings to 01 Discover. Click to walk again or Step handoff.');
          return;
        }
        var nextFrom = h.toIt;
        var nextTo = loopItems[(nextFrom._idx + 1) % loopItems.length];
        beginHandoff(nextFrom.slug, nextTo.slug, { announce: false });
      }
    }

    function syncWalkButton(noteText) {
      if (walkBtn) {
        if (walkState === 'walking') { walkBtn.textContent = 'Pause walk'; walkBtn.setAttribute('aria-pressed', 'true'); }
        else if (walkState === 'paused') { walkBtn.textContent = 'Resume walk'; walkBtn.setAttribute('aria-pressed', 'false'); }
        else { walkBtn.textContent = 'Walk handoffs 01 → 08'; walkBtn.setAttribute('aria-pressed', 'false'); }
      }
      if (walkNote && noteText) walkNote.textContent = noteText;
      else if (walkNote && !noteText) walkNote.textContent = DEFAULT_NOTE;
    }

    function stopWalk(customNote, resetToken) {
      if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
      activeHandoff = null;
      handoffPaused = false;
      walkState = 'idle';
      clearBridgeEffects();
      if (resetToken !== false) renderLoopDetail(pinnedSlug || DEFAULT_SLUG, false);
      syncWalkButton(customNote || DEFAULT_NOTE);
    }

    function pauseWalk(noteText) {
      if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
      handoffPaused = true;
      walkState = 'paused';
      syncWalkButton(noteText || ('Paused mid-handoff · click Resume walk to continue smoothly from this position.'));
    }

    function startWalkFrom(slug) {
      var startIt = bySlug[slug] || loopItems[0];
      walkStepsDone = 0;
      walkState = 'walking';
      handoffPaused = false;
      var nextIt = loopItems[(startIt._idx + 1) % loopItems.length];
      // Position detail at source first, then immediately begin first handoff toward next
      renderLoopDetail(startIt.slug, false);
      beginHandoff(startIt.slug, nextIt.slug, { announce: false, keepNote: true });
      syncWalkButton('Walking closed loop · handoff 1 of 8 · ' + startIt.name + ' → ' + nextIt.name);
      // Keep handoff progress note updated without clobbering step counter on subsequent steps:
    }

    if (walkBtn) {
      walkBtn.addEventListener('click', function () {
        if (walkState === 'walking') { pauseWalk(); return; }
        if (reducedMotion()) {
          var cur = bySlug[activeSlug] || bySlug[DEFAULT_SLUG];
          var nextItem = loopItems[(cur._idx + 1) % loopItems.length];
          pinnedSlug = nextItem.slug;
          stopWalk('Reduced motion: advanced one handoff on click (no timed movement).', false);
          renderLoopDetail(nextItem.slug, true);
          return;
        }
        if (walkState === 'paused') {
          if (activeHandoff) {
            handoffPaused = false;
            walkState = 'walking';
            syncWalkButton('Resumed walk · continuing handoff from exact mid-bridge position.');
            ensureLoopRaf();
          } else {
            startWalkFrom(bySlug[activeSlug] ? activeSlug : loopItems[0].slug);
          }
          return;
        }
        startWalkFrom(loopItems[0].slug);
      });
    }

    function manualStepOneHandoff() {
      var cur = bySlug[activeSlug] || bySlug[DEFAULT_SLUG];
      var nextItem = loopItems[(cur._idx + 1) % loopItems.length];
      pinnedSlug = nextItem.slug;
      if (walkState === 'walking') {
        if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
        activeHandoff = null;
        handoffPaused = false;
        walkState = 'idle';
        clearBridgeEffects();
      } else if (activeHandoff) {
        if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
        activeHandoff = null;
        clearBridgeEffects();
      }
      walkState = 'idle';
      performHandoffForStep(cur.slug, nextItem.slug);
      if (reducedMotion() && walkNote) {
        walkNote.textContent = 'Reduced motion · manual handoff ' + pad2(cur.n) + ' → ' + pad2(nextItem.n) + ': ' + artifactOf(cur);
      } else if (walkNote) {
        walkNote.textContent = 'Stepped one handoff · ' + pad2(cur.n) + ' ' + cur.name + ' → ' + pad2(nextItem.n) + ' ' + nextItem.name + ' (next click advances further).';
      }
      if (walkBtn) {
        walkBtn.textContent = 'Walk handoffs 01 → 08';
        walkBtn.setAttribute('aria-pressed', 'false');
      }
    }
    function performHandoffForStep(fromSlug, toSlug) {
      beginHandoff(fromSlug, toSlug, { announce: true });
      // beginHandoff sets handoff note; step handler overrides walkNote with explicit step message right after
    }
    if (stepBtn) { stepBtn.disabled = false; stepBtn.addEventListener('click', function () { manualStepOneHandoff(); }); }
    if (mStepBtn) { mStepBtn.disabled = false; mStepBtn.addEventListener('click', function () { manualStepOneHandoff(); }); }

    function restorePinnedSelection() {
      if (walkState === 'walking') return;
      if (activeHandoff) { renderLoopDetail(activeHandoff.toSlug, false); return; }
      var target = pinnedSlug || DEFAULT_SLUG;
      if (activeSlug !== target) renderLoopDetail(target, false);
    }

    cardBtns.forEach(function (btn, idx) {
      btn.disabled = false;
      var slug = btn.getAttribute('data-loop-node');
      btn.addEventListener('mouseenter', function () {
        if (walkState === 'walking') pauseWalk();
        if (activeHandoff && !handoffPaused) {
          // Finish or cancel manual handoff visual cleanly before hover preview
          if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
          activeHandoff = null;
          handoffPaused = false;
          clearBridgeEffects();
        }
        renderLoopDetail(slug, false);
      });
      btn.addEventListener('mouseleave', restorePinnedSelection);
      btn.addEventListener('focus', function () {
        if (walkState !== 'walking' && !activeHandoff) renderLoopDetail(slug, false);
      });
      btn.addEventListener('blur', restorePinnedSelection);
      btn.addEventListener('click', function () {
        if (walkState === 'walking') pauseWalk();
        if (activeHandoff) {
          if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
          activeHandoff = null;
          handoffPaused = false;
          clearBridgeEffects();
        }
        // Clicking pins this node persistently; repeat clicks on the same node keep it pinned.
        pinnedSlug = slug;
        renderLoopDetail(slug, true);
      });
      btn.addEventListener('keydown', function (e) {
        var next = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % cardBtns.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + cardBtns.length) % cardBtns.length;
        else if (e.key === 'Escape') {
          e.preventDefault();
          pinnedSlug = null;
          if (walkState === 'walking') pauseWalk();
          if (activeHandoff) {
            if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
            activeHandoff = null; handoffPaused = false; clearBridgeEffects();
          }
          renderLoopDetail(DEFAULT_SLUG, true);
          if (loopLive) loopLive.textContent = 'Selection unpinned; showing Validate.';
          return;
        } else return;
        e.preventDefault();
        if (walkState === 'walking') pauseWalk();
        cardBtns[next].focus();
      });
    });

    mloopCards.forEach(function (btn, idx) {
      btn.disabled = false;
      var slug = btn.getAttribute('data-mloop-node');
      btn.addEventListener('click', function () {
        if (walkState === 'walking') pauseWalk();
        if (activeHandoff) {
          if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; }
          activeHandoff = null; handoffPaused = false; clearBridgeEffects();
        }
        pinnedSlug = slug;
        renderLoopDetail(slug, true);
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        var delta = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
        var next = mloopCards[(idx + delta + mloopCards.length) % mloopCards.length];
        if (next) next.focus();
      });
    });

    var board = document.querySelector('.loop-v2-board');
    if (board) {
      board.addEventListener('mouseleave', function () {
        restorePinnedSelection();
      });
      board.addEventListener('focusout', function (e) {
        if (walkState === 'walking') return;
        var rt = e.relatedTarget;
        if (!rt || !rt.closest || !rt.closest('.loop-card-btn')) {
          renderLoopDetail(activeHandoff ? activeHandoff.toSlug : (pinnedSlug || DEFAULT_SLUG), false);
        }
      });
    }

    // Pause walk clock offscreen / when tab hidden (freeze exact mid-bridge frame; resume on return)
    document.addEventListener('visibilitychange', function () {
      lastLoopWall = 0;
      if (!document.hidden) ensureLoopRaf();
    });
    if ('IntersectionObserver' in window) {
      try {
        var loopSec = document.getElementById('operating-loop');
        var lio = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            loopInView = en.isIntersecting;
            if (loopInView) { lastLoopWall = 0; ensureLoopRaf(); }
            else if (loopRafId !== null) { cancelAnimationFrame(loopRafId); loopRafId = null; lastLoopWall = 0; }
          });
        }, { threshold: 0.08 });
        if (loopSec) lio.observe(loopSec);
      } catch (_) {}
    }

    var loopResizeT = null;
    window.addEventListener('resize', function () {
      if (loopResizeT) clearTimeout(loopResizeT);
      loopResizeT = setTimeout(function () { layoutBridges(); }, 90);
    });

    if (legacyToken) legacyToken.style.visibility = 'hidden';
    layoutBridges();
    renderLoopDetail(DEFAULT_SLUG, false);
    if (mTokenG) {
      mTokenG.style.transition = 'none';
      setMToken(90, 25);
      void mTokenG.getBoundingClientRect();
      mTokenG.style.transition = '';
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layoutBridges(); });

    // Reduced-motion preference toggled at runtime
    if (window.matchMedia) {
      var rmMqL = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onRmL = function () {
        if (reducedMotion()) {
          if (activeHandoff) { var target = activeHandoff.toSlug; activeHandoff = null; stopWalk('Reduced motion enabled · showing settled state.', false); renderLoopDetail(target, false); }
        }
      };
      if (rmMqL.addEventListener) rmMqL.addEventListener('change', onRmL);
    }
  })();

  /* ==========================================================================
     Workbench Deck v4: 4-view switchable showcase + live subview + dev tabs
     ========================================================================== */
  (function initWorkbenchDeckAndDevTabs() {
    var deck = document.getElementById('workbench-deck');
    if (deck) {
      var tabs = Array.prototype.slice.call(deck.querySelectorAll('[data-wb-tab]'));
      var panels = Array.prototype.slice.call(deck.querySelectorAll('[data-wb-panel]'));
      var hashToView = {
        '#view=live': 'live',
        '#view=pipeline': 'pipeline',
        '#audit-pipeline': 'pipeline',
        '#view=anatomy': 'anatomy',
        '#outcome-anatomy': 'anatomy'
      };
      var activeView = 'live';
      var liveSubview = 'flow';
      var livePlayCtrls = deck.querySelector('.pw-live-controls');
      function syncDeckMode() {
        var mode = activeView === 'live' ? liveSubview : activeView;
        deck.setAttribute('data-wb-mode', mode);
        if (livePlayCtrls) livePlayCtrls.hidden = (activeView !== 'live' || liveSubview !== 'flow');
      }

      function triggerPanelRelayout(view, autoPlay) {
        requestAnimationFrame(function () {
          if (view === 'live' && typeof window.__totameRelayoutHero === 'function') {
            window.__totameRelayoutHero();
          }
          try { window.dispatchEvent(new Event('resize')); } catch (_) {}
          setTimeout(function () {
            if (view === 'live' && typeof window.__totameRelayoutHero === 'function') {
              window.__totameRelayoutHero();
            }
            try { window.dispatchEvent(new Event('resize')); } catch (_) {}
            if (autoPlay && !reducedMotion()) {
              if (view === 'pipeline') {
                var pBtn = document.getElementById('pipe-replay');
                if (pBtn && !pBtn.disabled) pBtn.click();
              } else if (view === 'anatomy') {
                var aBtn = document.getElementById('anat-play');
                if (aBtn && !aBtn.disabled && aBtn.getAttribute('aria-pressed') !== 'true') aBtn.click();
              } else if (view === 'loop') {
                var lBtn = document.getElementById('loop-walk-btn');
                if (lBtn && !lBtn.disabled && lBtn.getAttribute('aria-pressed') !== 'true') lBtn.click();
              }
            }
          }, 140);
        });
      }

      var tabIndicator = document.getElementById('wb-tab-indicator');
      var tabListEl = deck.querySelector('.wb-tabs');
      function positionTabIndicator(activeBtn) {
        if (!tabIndicator || !tabListEl || !activeBtn) return;
        tabIndicator.style.width = activeBtn.offsetWidth + 'px';
        tabIndicator.style.transform = 'translateX(' + activeBtn.offsetLeft + 'px)';
      }

      var liveOnlyCtrls = deck.querySelector('.wb-live-only-ctrls');
      function activateView(view, opts) {
        opts = opts || {};
        if (!panels.some(function (p) { return p.getAttribute('data-wb-panel') === view; })) {
          view = 'live';
        }
        var changed = view !== activeView || opts.forceAutoPlay;
        activeView = view;
        var activeBtn = null;
        tabs.forEach(function (btn) {
          var isOn = btn.getAttribute('data-wb-tab') === view;
          btn.setAttribute('aria-selected', isOn ? 'true' : 'false');
          btn.setAttribute('tabindex', isOn ? '0' : '-1');
          btn.classList.toggle('is-active', isOn);
          if (isOn) activeBtn = btn;
        });
        if (liveOnlyCtrls) liveOnlyCtrls.hidden = (view !== 'live');
        syncDeckMode();
        panels.forEach(function (panel) {
          var isOn = panel.getAttribute('data-wb-panel') === view;
          panel.hidden = !isOn;
          panel.classList.toggle('is-active', isOn);
        });
        positionTabIndicator(activeBtn);
        if (opts.updateHash && window.history && window.history.replaceState) {
          try {
            window.history.replaceState(null, '', view === 'live' ? window.location.pathname + window.location.search : '#view=' + view);
          } catch (_) {}
        }
        if (opts.scrollIntoView) {
          var frame = document.getElementById('workbench-frame');
          if (frame && frame.scrollIntoView) {
            frame.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
          }
        }
        // Keep the user's selected lead synchronized seamlessly across all 3 tabs
        var syncedId = window.__totameSelectedId || (window.__heroMotion ? window.__heroMotion.getState().curId : 'evt_2058');
        if (view === 'pipeline' && typeof window.__pipeSyncRow === 'function') {
          window.__pipeSyncRow(syncedId, { play: changed && !reducedMotion() });
        } else if (view === 'anatomy' && typeof window.__anatomySyncRow === 'function') {
          window.__anatomySyncRow(syncedId);
        } else if (view === 'live' && changed && window.__heroMotion && syncedId) {
          var curLive = window.__heroMotion.getState();
          if (curLive && curLive.curId !== syncedId) {
            window.__heroMotion.select(syncedId);
          }
        }
        triggerPanelRelayout(view, false);
      }
      window.addEventListener('resize', function () {
        var curBtn = tabs.find(function (b) { return b.classList.contains('is-active'); });
        positionTabIndicator(curBtn);
      });

      tabs.forEach(function (btn, idx) {
        btn.addEventListener('click', function () {
          activateView(btn.getAttribute('data-wb-tab'), { updateHash: true });
        });
        btn.addEventListener('keydown', function (e) {
          var nextIdx = -1;
          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
          else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
          else if (e.key === 'Home') nextIdx = 0;
          else if (e.key === 'End') nextIdx = tabs.length - 1;
          if (nextIdx >= 0) {
            e.preventDefault();
            tabs[nextIdx].focus();
            activateView(tabs[nextIdx].getAttribute('data-wb-tab'), { updateHash: true });
          }
        });
      });

      // Intercept in-page jumps to #audit-pipeline / #outcome-anatomy / #operating-loop (including #pw-trace-link)
      document.addEventListener('click', function (e) {
        var link = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
        if (!link) return;
        var href = link.getAttribute('href');
        if (hashToView[href]) {
          e.preventDefault();
          activateView(hashToView[href], { updateHash: true, scrollIntoView: true });
        }
      });

      window.addEventListener('hashchange', function () {
        var target = hashToView[window.location.hash];
        if (target && target !== activeView) activateView(target);
      });

      // Inner Live Audit sub-view switcher (Flow & KPIs vs 6-Row Table & Inspector)
      var liveWin = deck.querySelector('.product-window');
      var subBtns = Array.prototype.slice.call(deck.querySelectorAll('[data-pw-subview]'));
      function setLiveSubview(mode) {
        if (!liveWin) return;
        liveSubview = mode || 'flow';
        liveWin.setAttribute('data-live-subview', liveSubview);
        syncDeckMode();
        subBtns.forEach(function (b) {
          var on = b.getAttribute('data-pw-subview') === liveSubview;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        if (window.__heroMotion) window.__heroMotion.snapshotRender();
        if (liveSubview === 'flow') triggerPanelRelayout('live');
      }
      subBtns.forEach(function (b) {
        b.addEventListener('click', function () {
          setLiveSubview(b.getAttribute('data-pw-subview'));
        });
      });

      // Keep compact footer evidence summary synced with live inspector
      var footId = document.getElementById('wb-live-foot-id');
      var footSummary = document.getElementById('wb-live-foot-summary');
      var pwiIdEl = document.getElementById('pwi-event-id');
      var evTagEl = document.getElementById('pw-ev-tag');
      var evTextEl = document.getElementById('pw-ev-text');
      function syncLiveFooter() {
        if (footId && pwiIdEl) footId.textContent = pwiIdEl.textContent.trim();
        if (footSummary && evTextEl) {
          var tag = evTagEl ? evTagEl.textContent.trim() : '';
          footSummary.textContent = (tag ? tag + ' — ' : '') + evTextEl.textContent.trim();
        }
      }
      if (typeof MutationObserver === 'function' && evTextEl) {
        var mo = new MutationObserver(syncLiveFooter);
        mo.observe(evTextEl, { childList: true, subtree: true, characterData: true });
        if (pwiIdEl) mo.observe(pwiIdEl, { childList: true, characterData: true });
        syncLiveFooter();
      }

      // Initialize from URL hash if present
      var initial = hashToView[window.location.hash] || 'live';
      activateView(initial);
    }

    // Below-the-fold Developer Quickstart tabs (API / CLI / MCP) + Copy button
    var devBox = document.getElementById('home-dev-tabs');
    if (devBox) {
      var dTabs = Array.prototype.slice.call(devBox.querySelectorAll('[data-dev-tab]'));
      var dPanels = Array.prototype.slice.call(devBox.querySelectorAll('[data-dev-panel]'));
      var copyBtn = document.getElementById('home-dev-copy');
      function selectDevTab(key) {
        if (copyBtn) copyBtn.textContent = defaultCopyLabel;
        dTabs.forEach(function (t) {
          var on = t.getAttribute('data-dev-tab') === key;
          t.setAttribute('aria-selected', on ? 'true' : 'false');
          t.classList.toggle('is-active', on);
        });
        dPanels.forEach(function (p) {
          p.hidden = p.getAttribute('data-dev-panel') !== key;
        });
      }
      dTabs.forEach(function (t) {
        t.addEventListener('click', function () { selectDevTab(t.getAttribute('data-dev-tab')); });
      });
      if (copyBtn) {
        var defaultCopyLabel = copyBtn.textContent.trim() || 'Copy';
        var copyResetTimer = null;
        copyBtn.addEventListener('click', function () {
          var activePanel = dPanels.find(function (p) { return !p.hidden; });
          var codeEl = activePanel ? activePanel.querySelector('code') : null;
          if (!codeEl) return;
          var lines = Array.prototype.slice.call(codeEl.querySelectorAll('.cl')).map(function (row) {
            var clone = row.cloneNode(true);
            var ln = clone.querySelector('.ln');
            if (ln) ln.remove();
            return clone.textContent;
          });
          var text = lines.length ? lines.join('\n').trim() : codeEl.textContent.trim();
          function feedback(copied) {
            if (activePanel.hidden) return;
            if (!copied) window.getSelection().selectAllChildren(codeEl);
            if (copyResetTimer) clearTimeout(copyResetTimer);
            copyBtn.textContent = copied ? 'Copied ✓' : 'Copy selection';
            copyResetTimer = setTimeout(function () {
              copyBtn.textContent = defaultCopyLabel;
              copyResetTimer = null;
            }, 1600);
          }
          if (!navigator.clipboard) return feedback(false);
          navigator.clipboard.writeText(text).then(function () { feedback(true); }, function () { feedback(false); });
        });
      }
    }

    /* 1. Inline Live CSV Drop inside Hero Workbench (real POST to api.totame.com/api/v1/audits) */
    (function initHeroCsvDrop() {
      var frame = document.getElementById('workbench-frame');
      var dropZone = document.getElementById('wb-drop-zone');
      var fileInput = document.getElementById('wb-csv-input');
      var chooseBtn = document.getElementById('wb-drop-choose');
      var sampleBtn = document.getElementById('wb-drop-sample');
      var statusEl = document.getElementById('wb-drop-status');
      var badgeEl = document.getElementById('wb-dr-badge');
      var msgEl = document.getElementById('wb-dr-msg');
      if (!dropZone || !fileInput) return;

      var API_URL = 'https://api.totame.com/api/v1/audits';
      var inFlight = false;
      var runBtn = document.getElementById('wb-drop-run');
      var clearBtn = document.getElementById('wb-drop-clear');
      var selection = null;
      var selectionVersion = 0;
      var initialMessage = msgEl.textContent;
      var initialStatus = statusEl.textContent;

      function resetResults() {
        ['rec', 'mis', 'dup', 'ntf', 'aid', 'ver', 'isha', 'rsha'].forEach(function (key) {
          document.getElementById('wb-dr-' + key).textContent = '—';
        });
        msgEl.textContent = initialMessage;
      }

      function showSelection(file) {
        selection = file;
        runBtn.hidden = clearBtn.hidden = !file;
        chooseBtn.hidden = sampleBtn.hidden = !!file;
      }

      function setBadge(text, state) {
        if (!badgeEl) return;
        badgeEl.textContent = text;
        badgeEl.setAttribute('data-state', state || 'idle');
      }

      function renderResult(data, ms, filename) {
        var sum = (data && data.summary) || {};
        var set = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = String(val); };
        set('wb-dr-rec', sum.received != null ? sum.received : '—');
        set('wb-dr-mis', sum.missing != null ? sum.missing : '—');
        set('wb-dr-dup', sum.duplicates != null ? sum.duplicates : '—');
        set('wb-dr-ntf', sum.notification_issues != null ? sum.notification_issues : '—');
        set('wb-dr-aid', data.audit_id || '—');
        set('wb-dr-ver', (data.engine_version || 'Version unavailable') + ' · ' + ms + 'ms');
        var trunc = function (h) { return h && h.length > 26 ? h.slice(0, 16) + '…' + h.slice(-10) : (h || '—'); };
        set('wb-dr-isha', trunc(data.input_sha256));
        set('wb-dr-rsha', trunc(data.result_sha256));
        if (msgEl) {
          var n = Array.isArray(data.findings) ? data.findings.length : 0;
          var detail = sum.missing_confirmed != null && sum.missing_unknown != null
            ? sum.missing_confirmed + ' declared missing, ' + sum.missing_unknown + ' unknown. ' : '';
          msgEl.textContent = n + ' rows audited. ' + detail + 'Notification issues can overlap other counts.';
        }
        setBadge('200 OK · ' + ms + 'ms', 'ok');
        if (statusEl) statusEl.textContent = 'Done · ' + filename + ' audited in ' + ms + 'ms';
      }

      // A new selection, removal or sample invalidates slower reads. Only the
      // currently checked file can become eligible for an explicit upload.
      async function selectFile(file) {
        if (inFlight) return;
        var request = ++selectionVersion;
        resetResults();
        showSelection(null);
        sampleBtn.disabled = false;
        setBadge('IDLE', 'idle');
        statusEl.textContent = initialStatus;
        if (!file) return;
        clearBtn.hidden = false;
        setBadge('CHECKING', 'busy');
        statusEl.textContent = 'Checking CSV locally…';
        var check;
        try {
          check = await TotameCsv.checkFile(file);
        } catch (_) {
          check = { ok: false, message: 'File checks failed. Reload and try again.' };
        }
        if (request !== selectionVersion) return;
        if (!check.ok) {
          showSelection(null);
          setBadge('INVALID CSV', 'err');
          statusEl.textContent = 'File stayed on this device.';
          msgEl.textContent = check.message;
          return;
        }
        showSelection(file);
        setBadge('READY', 'idle');
        statusEl.textContent = file.name + ' · selected locally · ' + check.data.length + ' rows. Confirm data is anonymised before upload.';
        runBtn.focus({ preventScroll: true });
      }

      async function submitFile(file) {
        if (inFlight || !file) return;
        inFlight = true;
        chooseBtn.disabled = sampleBtn.disabled = runBtn.disabled = clearBtn.disabled = true;
        setBadge('AUDITING…', 'busy');
        if (statusEl) statusEl.textContent = 'Posting ' + file.name + ' to api.totame.com…';
        var t0 = performance.now();
        var ac = typeof AbortController === 'function' ? new AbortController() : null;
        var timer = ac ? setTimeout(function () { ac.abort(); }, 22000) : null;
        try {
          var fd = new FormData();
          fd.append('file', file, 'upload.csv');
          var resp = await fetch(API_URL, {
            method: 'POST', body: fd, headers: { Accept: 'application/json' },
            signal: ac ? ac.signal : undefined, credentials: 'omit',
            cache: 'no-store', referrerPolicy: 'no-referrer'
          });
          var ms = Math.round(performance.now() - t0);
          var payload = null;
          try { payload = await resp.json(); } catch (_) {}
          if (!resp.ok) {
            var code = (payload && payload.code) || ('HTTP_' + resp.status);
            setBadge(String(resp.status) + ' ' + code, 'err');
            msgEl.textContent = (payload && payload.message) || ('API returned HTTP ' + resp.status);
            statusEl.textContent = 'Audit failed · ' + code;
            return;
          }
          var sum = payload && payload.summary;
          if (!sum || typeof payload.audit_id !== 'string' || !payload.audit_id ||
              !Array.isArray(payload.findings) ||
              ![sum.received, sum.missing, sum.duplicates, sum.notification_issues].every(Number.isFinite)) {
            setBadge('INCOMPLETE', 'err');
            statusEl.textContent = 'Incomplete response. Please retry.';
            msgEl.textContent = 'The API response did not include a complete audit.';
            return;
          }
          renderResult(payload, ms, file.name);
        } catch (err) {
          if (err.name === 'AbortError') {
            setBadge('TIMEOUT', 'err');
            msgEl.textContent = 'No response within 22 seconds. The audit outcome is unknown.';
            statusEl.textContent = 'Request timed out.';
            return;
          }
          var isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
          setBadge(isLocal ? 'CORS (LOCAL)' : 'NETWORK ERR', 'err');
          if (msgEl) {
            msgEl.textContent = isLocal
              ? 'The API only accepts browser requests from https://totame.com. Open https://totame.com/app/ or use the curl example below.'
              : 'Could not reach api.totame.com (timeout or network error). Try again or open /app/.';
          }
          if (statusEl) statusEl.textContent = isLocal ? 'Blocked by strict production CORS on localhost.' : 'Request failed.';
        } finally {
          if (timer) clearTimeout(timer);
          inFlight = false;
          showSelection(null);
          chooseBtn.disabled = sampleBtn.disabled = runBtn.disabled = clearBtn.disabled = false;
        }
      }

      runBtn.addEventListener('click', function () { submitFile(selection); });
      clearBtn.addEventListener('click', function () {
        selectFile(null);
        chooseBtn.focus({ preventScroll: true });
      });
      if (chooseBtn) chooseBtn.addEventListener('click', function () { fileInput.click(); });
      fileInput.addEventListener('change', function () {
        if (fileInput.files && fileInput.files[0]) selectFile(fileInput.files[0]);
        fileInput.value = '';
      });

      if (sampleBtn) {
        sampleBtn.addEventListener('click', async function () {
          if (inFlight) return;
          var request = ++selectionVersion;
          showSelection(null);
          resetResults();
          sampleBtn.disabled = true;
          statusEl.textContent = 'Loading the synthetic sample…';
          setBadge('LOADING CSV…', 'busy');
          try {
            var r = await fetch('/app/sample-audit.csv');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            var blob = await r.blob();
            if (request !== selectionVersion) return;
            var f = new File([blob], 'sample-audit.csv', { type: 'text/csv' });
            submitFile(f);
          } catch (_) {
            if (request !== selectionVersion) return;
            sampleBtn.disabled = false;
            setBadge('LOAD ERROR', 'err');
            if (statusEl) statusEl.textContent = 'Could not load /app/sample-audit.csv.';
          }
        });
      }

      // Allow dragging a CSV anywhere over the Workbench Frame to auto-open Drop CSV mode
      if (frame) {
        var dragDepth = 0;
        frame.addEventListener('dragenter', function (e) {
          if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) {
            e.preventDefault();
            dragDepth++;
            frame.classList.add('is-dragover');
            var dropBtn = frame.querySelector('[data-pw-subview="drop"]');
            var liveTab = document.getElementById('wb-tab-live');
            if (liveTab && !liveTab.classList.contains('is-active')) liveTab.click();
            if (dropBtn && !dropBtn.classList.contains('is-active')) dropBtn.click();
          }
        });
        frame.addEventListener('dragover', function (e) {
          if (frame.classList.contains('is-dragover')) e.preventDefault();
        });
        frame.addEventListener('dragleave', function () {
          dragDepth = Math.max(0, dragDepth - 1);
          if (dragDepth === 0) frame.classList.remove('is-dragover');
        });
        frame.addEventListener('drop', function (e) {
          dragDepth = 0;
          frame.classList.remove('is-dragover');
          if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
            e.preventDefault();
            selectFile(e.dataTransfer.files[0]);
          }
        });
      }
    })();

    /* 2. Tab 3 (Counter Flow) Luminous SVG Pulse Particles along all 8 Bezier Curves */
    (function initAnatomyLuminousPulses() {
      var flowSvg = document.getElementById('anat-flow-svg');
      var panel = document.getElementById('wb-panel-anatomy');
      if (!flowSvg || !panel || reducedMotion()) return;
      var SVG_NS = 'http://www.w3.org/2000/svg';
      var pulses = [];
      var raf = null;

      function syncPulses() {
        var paths = Array.prototype.slice.call(flowSvg.querySelectorAll('path.anat-link'));
        if (!paths.length) return;
        if (pulses.length !== paths.length) {
          pulses.forEach(function (o) { if (o.dot && o.dot.parentNode) o.dot.parentNode.removeChild(o.dot); });
          pulses = paths.map(function (p, i) {
            var c = document.createElementNS(SVG_NS, 'circle');
            c.setAttribute('r', '3.2');
            var cls = p.classList.contains('lk-ink') ? 'lk-ink' : (p.classList.contains('lk-amber') ? 'lk-amber' : 'lk-red');
            c.setAttribute('class', 'anat-flow-pulse ' + cls);
            flowSvg.appendChild(c);
            return { path: p, dot: c, offset: (i * 0.145) % 1, speed: 0.22 + (i % 3) * 0.045 };
          });
        }
      }

      var pulsesInView = !('IntersectionObserver' in window);
      function startPulses() {
        if (!panel.hidden && pulsesInView && !document.hidden && !raf) {
          raf = requestAnimationFrame(step);
        }
      }
      function step(now) {
        raf = null;
        if (panel.hidden || !pulsesInView || document.hidden) return;
        syncPulses();
        var tSec = now * 0.001;
        pulses.forEach(function (o) {
          if (!o.path || o.path.classList.contains('is-dim') || o.path.classList.contains('is-drawing')) {
            o.dot.style.opacity = '0';
            return;
          }
          var len = 0;
          try { len = o.path.getTotalLength(); } catch (_) {}
          if (len < 20) { o.dot.style.opacity = '0'; return; }
          var u = (tSec * o.speed + o.offset) % 1;
          var pt = o.path.getPointAtLength(u * len);
          o.dot.setAttribute('cx', pt.x.toFixed(1));
          o.dot.setAttribute('cy', pt.y.toFixed(1));
          var edgeFade = Math.min(1, u * 6, (1 - u) * 6);
          o.dot.style.opacity = (edgeFade * (o.path.classList.contains('is-hot') ? 1 : 0.72)).toFixed(2);
        });
        raf = requestAnimationFrame(step);
      }

      if ('IntersectionObserver' in window) {
        try {
          new IntersectionObserver(function (entries) {
            pulsesInView = !!(entries[0] && entries[0].isIntersecting);
            if (pulsesInView) startPulses();
            else if (raf) { cancelAnimationFrame(raf); raf = null; }
          }, { threshold: 0.02 }).observe(panel);
        } catch (_) { pulsesInView = true; }
      }
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) startPulses();
        else if (raf) { cancelAnimationFrame(raf); raf = null; }
      });

      var mo = new MutationObserver(function () {
        startPulses();
      });
      mo.observe(panel, { attributes: true, attributeFilter: ['hidden', 'class'] });
      startPulses();
    })();

    /* 3. Real In-Browser WebCrypto SHA-256 Verifier & Tamper Simulator */
    (function initBrowserShaVerifier() {
      var verifyBtn = document.getElementById('wb-verify-sha');
      var tamperBtn = document.getElementById('wb-tamper-sha');
      var statusEl = document.getElementById('wb-sha-status');
      if (!verifyBtn || !statusEl) return;
      var EXPECTED_SHA = 'd9255b280a91351e06917077ccaa845607f399ce04c2870605718d7af467f15d';

      async function sha256Hex(buf) {
        var digest = await window.crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      }

      async function runCheck(simulateTamper) {
        if (!window.crypto || !window.crypto.subtle) {
          statusEl.setAttribute('data-state', 'err');
          statusEl.textContent = 'WebCrypto SHA-256 requires HTTPS or localhost.';
          return;
        }
        statusEl.setAttribute('data-state', 'busy');
        statusEl.textContent = 'Fetching /app/sample-audit.csv and hashing bytes locally…';
        var t0 = performance.now();
        try {
          var r = await fetch('/app/sample-audit.csv');
          if (!r.ok) throw new Error('HTTP ' + r.status);
          var buf = await r.arrayBuffer();
          if (simulateTamper) {
            var copy = new Uint8Array(buf.slice(0));
            // Flip 1 byte in memory to prove tamper detection
            if (copy.length > 80) copy[80] = copy[80] ^ 0x01;
            buf = copy.buffer;
          }
          var hex = await sha256Hex(buf);
          var ms = (performance.now() - t0).toFixed(1);
          if (hex === EXPECTED_SHA) {
            statusEl.setAttribute('data-state', 'ok');
            statusEl.textContent = '✓ CSV HASH MATCH (' + ms + 'ms) · 64/64 HEX MATCH · ' + hex.slice(0, 16) + '…' + hex.slice(-10);
          } else {
            statusEl.setAttribute('data-state', 'tamper');
            statusEl.textContent = '✕ TAMPER DETECTED (' + ms + 'ms) · computed ' + hex.slice(0, 16) + '… ≠ expected d9255b280a91351e…';
          }
        } catch (err) {
          statusEl.setAttribute('data-state', 'err');
          statusEl.textContent = 'Could not fetch /app/sample-audit.csv (' + err.message + ').';
        }
      }

      verifyBtn.addEventListener('click', function () { runCheck(false); });
      if (tamperBtn) tamperBtn.addEventListener('click', function () { runCheck(true); });

      // Bento Card 3 live interactive WebCrypto SHA-256 quick check
      var bentoBtn = document.getElementById('wb-bento-verify');
      var bentoBadge = document.getElementById('wb-bento-sha-badge');
      var bentoOut = document.getElementById('wb-bento-sha-out');
      if (bentoBtn && bentoOut) {
        bentoBtn.addEventListener('click', async function () {
          if (!window.crypto || !window.crypto.subtle) {
            if (bentoBadge) bentoBadge.textContent = 'HTTPS REQ';
            return;
          }
          if (bentoBadge) { bentoBadge.textContent = 'HASHING…'; bentoBadge.setAttribute('data-state', 'busy'); }
          var t0 = performance.now();
          try {
            var r = await fetch('/app/sample-audit.csv');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            var buf = await r.arrayBuffer();
            var hex = await sha256Hex(buf);
            var ms = (performance.now() - t0).toFixed(1);
            if (hex === EXPECTED_SHA) {
              if (bentoBadge) { bentoBadge.textContent = '✓ MATCH'; bentoBadge.setAttribute('data-state', 'ok'); }
              bentoOut.textContent = '✓ 64/64 SHA-256 match (' + ms + 'ms) · 0 B stored';
              bentoOut.setAttribute('data-state', 'ok');
            } else {
              if (bentoBadge) { bentoBadge.textContent = 'MISMATCH'; bentoBadge.setAttribute('data-state', 'err'); }
              bentoOut.textContent = '✕ Hash mismatch · ' + hex.slice(0, 16) + '…';
            }
          } catch (err) {
            if (bentoBadge) { bentoBadge.textContent = 'ERROR'; bentoBadge.setAttribute('data-state', 'err'); }
            bentoOut.textContent = 'Fetch error: ' + err.message;
          }
        });
      }
    })();

    /* 4. Linear / Aceternity Cursor-Tracking Radial Spotlight across all glass surfaces */
    (function initCursorGlow() {
      if (reducedMotion()) return;
      var targets = document.querySelectorAll('.workbench-frame, .wb-card, .wb-bento-card, .wb-pilot-box');
      targets.forEach(function (el) {
        el.addEventListener('pointermove', function (e) {
          var r = el.getBoundingClientRect();
          el.style.setProperty('--mx', (e.clientX - r.left).toFixed(0) + 'px');
          el.style.setProperty('--my', (e.clientY - r.top).toFixed(0) + 'px');
        }, { passive: true });
      });
    })();

  })();


})();
