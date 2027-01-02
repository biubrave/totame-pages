/* ==========================================================================
   TOTAME v12.0 — Signature Audit Aperture Canvas
   Pure vanilla JS, strict CSP compliant, zero dependencies, 60fps Canvas2D.
   Auto-pauses offscreen via IntersectionObserver and respects reduced motion.
   ========================================================================== */
(function () {
  'use strict';

  var canvas = document.getElementById('hero-aperture-canvas');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  function byId(id) { return document.getElementById(id); }

  var CASES = {
    missing: {
      id: 'evt_2058',
      name: 'Missing',
      rgb: [255, 68, 34]
    },
    duplicate: {
      id: 'evt_2063',
      name: 'Duplicate',
      rgb: [255, 95, 126]
    },
    notice: {
      id: 'evt_2072',
      name: 'Alert pending',
      rgb: [255, 162, 41]
    }
  };

  var reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var tau = 2 * Math.PI;
  var sin = Math.sin;
  var cos = Math.cos;
  var exp = Math.exp;
  var pow = Math.pow;

  var selected = 'missing';
  var paused = !!reduced.matches;
  var visible = false;
  var frame = null;
  var prev = 0;
  var elapsed = paused ? 3 : 0;
  var t = 0;
  var tilt = 0;
  var aim = 0;
  var W = 0;
  var H = 0;
  var unit = 1;
  var scale = 1;

  var controls = Array.prototype.slice.call(document.querySelectorAll('[data-choose]'));
  var toggleBtn = byId('hero-motion-toggle');
  var toggleLabel = byId('hero-motion-label');
  var replayBtn = byId('hero-aperture-replay');
  var jumpBtn = byId('wb-hrc-jump');
  var tagEl = byId('hero-aperture-tag');
  var tagIdEl = byId('hero-ap-id');
  var tagStatusEl = byId('hero-ap-status');
  var heroSection = document.getElementById('home-hero') || document.querySelector('.v12-hero-section');

  var seed = 601;
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  var dust = [];
  for (var di = 0; di < 1100; di++) dust.push([rand(), rand(), rand(), rand()]);
  var filament = [];
  for (var fi = 0; fi < 92; fi++) filament.push([rand() - 0.5, rand(), rand(), rand()]);

  function ramp(x) { return Math.min(1, Math.max(0, x)); }

  function dot(x, y, r, c) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, tau);
    ctx.fill();
  }

  function glow(x, y, r, c, a) {
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(' + c + ',' + a + ')');
    g.addColorStop(0.28, 'rgba(' + c + ',' + (a * 0.46) + ')');
    g.addColorStop(1, 'rgba(' + c + ',0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }

  function paint() {
    if (!W || !H) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(W * 0.53, H * 0.478 + tilt * 9);
    ctx.scale(unit, unit);

    var rgb = CASES[selected].rgb;
    var ink = function (a) { return 'rgba(' + rgb + ',' + a + ')'; };
    var left = -0.53 * W / unit;
    var right = 0.47 * W / unit;

    var progress = ramp(elapsed / 1.48);
    var head = left * (1 - progress);
    var flash = exp(-Math.max(0, elapsed - 1.48) * 3.9) * ramp((elapsed - 1.37) * 9);
    var after = ramp((elapsed - 1.4) / 0.9);

    ctx.globalCompositeOperation = 'lighter';
    glow(-20, -10, 330, rgb, 0.11 + 0.09 * flash);
    glow(-120, 18, 215, rgb, 0.065);

    for (var i = 0; i < dust.length; i++) {
      var dItem = dust[i];
      var dx0 = (dItem[0] - 0.53) * (right - left);
      var dy0 = (dItem[1] - 0.5) * 545;
      if (dItem[2] < 0.43) dot(dx0, dy0, dItem[2] * 1.5 + 0.12, ink(0.16 + 0.18 * dItem[3]));
    }

    function ring(front) {
      ctx.save();
      ctx.rotate(0.32 + sin(t * 0.46) * 0.038 + tilt * 0.055);
      var begin = front ? -Math.PI / 2 : Math.PI / 2;
      for (var ri = 0; ri < 58; ri++) {
        var v = ri / 57;
        var u = v - 0.5;
        var r = 85 + u * 58 + sin(t * 0.7) * 4;
        ctx.beginPath();
        ctx.ellipse(0, 0, r, 224 + u * 12, 0.02 * u, begin, begin + Math.PI);
        ctx.strokeStyle = ink((front ? 0.085 : 0.045) * (0.22 + 0.74 * pow(cos(6 * v + t * 0.35), 4)) + 0.16 * exp(-Math.abs(u) * 35));
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      for (var ti = 0; ti < 225; ti++) {
        var a = begin + Math.PI * ti / 225;
        var major = ti % 15 === 0;
        var len = major ? 11 : 3;
        ctx.beginPath();
        ctx.moveTo(cos(a) * 117, sin(a) * 236);
        ctx.lineTo(cos(a) * (117 + len), sin(a) * (236 + len));
        ctx.strokeStyle = ink(major ? 0.66 : 0.24);
        ctx.lineWidth = major ? 1.1 : 0.7;
        ctx.stroke();
      }
      for (var pi = 0; pi < 150; pi++) {
        var pa = begin + Math.PI * ((pi / 150 + t * 0.07) % 1);
        var spark = pow(sin(pa * 2 + t), 12);
        dot(cos(pa) * 85, sin(pa) * 224, 0.7 + 1.25 * spark, ink(0.26 + 0.6 * pow(sin(pa * 2 + t), 10)));
      }
      ctx.restore();
    }

    ring(false);

    function course(x, v, d, k) {
      var m = Math.abs(x);
      var amp = 1 - exp(-m / 159);
      var rot = x * 0.011 - t * 0.48 + d * 1.7;
      var wave = sin(rot) * 78 + v * 120 * cos(x * 0.007 + t * 0.25) + v * 56;
      if (x > 0) wave = sin(x * 0.013 - t * 0.44 + d) * 74 + v * 180 + (k - 0.5) * 42;
      return wave * amp + sin(d * 18 + t * 0.6) * 2 + tilt * amp * 26;
    }

    var sides = [-1, 1];
    for (var si = 0; si < sides.length; si++) {
      var side = sides[si];
      var end = side < 0 ? left : right;
      var fade = ctx.createLinearGradient(0, 0, end, 0);
      fade.addColorStop(0, ink(0.5));
      fade.addColorStop(0.22, ink(side < 0 ? 0.31 : 0.088));
      fade.addColorStop(0.67, side < 0 ? 'rgba(255,87,46,.20)' : 'rgba(209,221,255,.165)');
      fade.addColorStop(1, ink(0.005));
      ctx.strokeStyle = fade;
      for (var fl = 0; fl < filament.length; fl++) {
        var fItem = filament[fl];
        var fv = fItem[0];
        var fd = fItem[1];
        var fk = fItem[2];
        var foff = fItem[3];
        var lane = (fl % 6) / 5;
        ctx.globalAlpha = (side > 0 ? 0.8 : 1) * (0.19 + fk * 0.69);
        ctx.lineWidth = 0.48 + foff * 0.64;
        ctx.beginPath();
        for (var j = 0; j <= 78; j++) {
          var fx = j / 78 * end;
          var fy = course(fx, fv * 0.43 + lane - 0.5, lane + (fd - 0.5) * 0.28, fk);
          if (j === 0) ctx.moveTo(fx, fy);
          else ctx.lineTo(fx, fy);
        }
        ctx.stroke();
        var q = (t * (0.09 + 0.06 * fk) + foff) % 1;
        var px = end * (side === 1 ? q : 1 - q);
        dot(px, course(px, fv * 0.43 + lane - 0.5, lane + (fd - 0.5) * 0.28, fk), fk * 1.25 + 0.22, side < 0 ? ink(0.92) : 'rgba(255,242,234,.48)');
      }
    }

    ctx.globalAlpha = 1;
    function trajectory(x) { return -sin(x * 0.011) * 40 * (1 - exp(-Math.abs(x) / 113)); }

    function thread(start, endX, fn, bright, dash) {
      ctx.beginPath();
      for (var j = 0; j <= 90; j++) {
        var tx = start + (endX - start) * j / 90;
        var ty = fn(tx);
        if (j) ctx.lineTo(tx, ty);
        else ctx.moveTo(tx, ty);
      }
      if (dash) {
        ctx.setLineDash([4, 8]);
        ctx.lineDashOffset = -t * 22;
      }
      var layers = [[17, 0.04], [7, 0.1], [3, 0.44], [1.4, 0.95]];
      for (var li = 0; li < layers.length; li++) {
        ctx.lineWidth = layers[li][0];
        ctx.strokeStyle = ink(layers[li][1] * bright);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    thread(left, 0, trajectory, 0.32, false);
    thread(left, head, trajectory, 1, false);
    if (progress < 1) {
      glow(head, trajectory(head), 42, rgb, 0.85);
      dot(head, trajectory(head), 3, 'white');
    }

    if (selected === 'missing') {
      for (var mi = 0; mi < dust.length; mi++) {
        var md = dust[mi];
        var mu = (md[0] + t * 0.22) % 1;
        if (mu > after) continue;
        var mx = mu * mu * (76 + 161 * md[2]);
        var my = (md[1] - 0.5) * mu * (25 + 135 * md[3]) - mu * mu * 39;
        dot(mx, my, (1.25 * md[2] + 0.28) * (1.14 - mu * 0.8), ink((1 - mu) * (0.65 + 0.3 * md[3])));
      }
    } else if (selected === 'duplicate') {
      var splits = [-1, 1];
      for (var bi = 0; bi < splits.length; bi++) {
        (function (s) {
          var fn = function (x) { return trajectory(x) + s * (1 - exp(-x / 92)) * 69; };
          thread(0, right * after, fn, 0.92, false);
          var dx = right * ((t * 0.25) % 1);
          if (dx < right * after) {
            glow(dx, fn(dx), 29, rgb, 0.7);
            dot(dx, fn(dx), 2, 'white');
          }
        })(splits[bi]);
      }
    } else {
      thread(0, right * after, trajectory, 0.85, true);
      var nx = 165 * after;
      glow(nx, trajectory(nx), 36, rgb, 0.55);
      ctx.beginPath();
      ctx.arc(nx, trajectory(nx), 9 + 4 * sin(t * 4), 0, tau);
      ctx.strokeStyle = ink(0.94);
      ctx.stroke();
      dot(nx, trajectory(nx), 3.5, 'white');
    }

    ring(true);
    glow(0, 0, 107 + flash * 66, rgb, 0.39 + flash * 0.4);
    glow(0, 0, 30 + flash * 32, rgb, 0.65);
    glow(0, 0, 10, rgb, 0.72);
    dot(0, 0, 3.2 + flash * 3, '#fff');
    if (flash > 0.005) {
      ctx.beginPath();
      ctx.arc(0, 0, 14 + 130 * (1 - flash), 0, tau);
      ctx.lineWidth = 1;
      ctx.strokeStyle = ink(0.65 * flash);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function fit() {
    var box = canvas.getBoundingClientRect();
    W = box.width;
    H = box.height;
    scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    unit = Math.min(W / 759, H / 555);
    paint();
  }

  function loop(now) {
    frame = null;
    if (paused || !visible || document.hidden) return;
    var step = prev ? Math.min(0.06, (now - prev) / 1000) : 0;
    prev = now;
    t += step;
    elapsed += step;
    tilt += (aim - tilt) * (1 - exp(-step * 5));
    paint();
    frame = requestAnimationFrame(loop);
  }

  function sync() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    prev = 0;
    if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(paused));
    if (toggleLabel) toggleLabel.textContent = paused ? 'Play motion' : 'Pause motion';
    if (visible && !paused && !document.hidden) frame = requestAnimationFrame(loop);
    else paint();
  }

  function syncSelectedAcrossSite(evtId) {
    window.__totameSelectedId = evtId;
    if (typeof window.__pipeSyncRow === 'function') {
      window.__pipeSyncRow(evtId, { play: false });
    }
    if (typeof window.__anatomySyncRow === 'function') {
      window.__anatomySyncRow(evtId);
    }
  }

  function waitForScrollSettle(cb) {
    if (reduced.matches) {
      cb();
      return;
    }
    var done = false;
    var idleTimer = null;
    var maxTimer = null;
    function finish() {
      if (done) return;
      done = true;
      window.removeEventListener('scroll', onScroll);
      if ('onscrollend' in window) window.removeEventListener('scrollend', finish);
      if (idleTimer) clearTimeout(idleTimer);
      if (maxTimer) clearTimeout(maxTimer);
      cb();
    }
    function onScroll() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, 120);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    if ('onscrollend' in window) window.addEventListener('scrollend', finish, { once: true });
    idleTimer = setTimeout(finish, 180);
    maxTimer = setTimeout(finish, 620);
  }

  function choose(key) {
    if (!CASES[key]) return;
    selected = key;
    document.body.setAttribute('data-case', key);
    var data = CASES[key];
    syncSelectedAcrossSite(data.id);
    if (tagIdEl) tagIdEl.textContent = data.id;
    if (tagStatusEl) tagStatusEl.textContent = data.name;
    controls.forEach(function (el) {
      el.setAttribute('aria-pressed', String(el.getAttribute('data-choose') === key));
    });
    if (!paused && tagEl && tagEl.animate) {
      tagEl.animate(
        [{ opacity: 0.15, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 350, easing: 'cubic-bezier(.22,1,.36,1)' }
      );
    }
    elapsed = paused ? 3 : 0;
    paint();
  }

  controls.forEach(function (el) {
    el.addEventListener('click', function () {
      choose(el.getAttribute('data-choose'));
    });
  });

  if (replayBtn) {
    replayBtn.addEventListener('click', function () {
      paused = false;
      elapsed = 0;
      sync();
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () {
      paused = !paused;
      sync();
    });
  }

  if (jumpBtn) {
    jumpBtn.addEventListener('click', function (e) {
      var target = document.getElementById('workbench-frame') || document.getElementById('workbench-deck');
      if (!target) return;
      e.preventDefault();
      var evtId = CASES[selected].id;
      syncSelectedAcrossSite(evtId);
      // 1. Always switch to Live Audit tab AND reset subview back to Flow (never stuck on Test CSV or Table)
      var liveTab = document.getElementById('wb-tab-live');
      if (liveTab && !liveTab.classList.contains('is-active')) liveTab.click();
      var flowBtn = document.querySelector('.pw-sv-btn[data-pw-subview="flow"]');
      if (flowBtn) flowBtn.click();
      // 2. Stage selected lead cleanly at queue entry before scrolling
      if (window.__heroMotion && typeof window.__heroMotion.stageRow === 'function') {
        window.__heroMotion.stageRow(evtId);
      }
      // 3. Scroll directly to the top of #workbench-frame so the full canvas is framed beneath the header
      target.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'start' });
      // 4. Wait for scroll to settle, then play the full 5-gate traversal and hold on its verdict
      waitForScrollSettle(function () {
        if (!window.__heroMotion) return;
        if (typeof window.__heroMotion.traceRow === 'function') {
          window.__heroMotion.traceRow(evtId, { holdAtEnd: true });
        } else if (typeof window.__heroMotion.select === 'function') {
          window.__heroMotion.select(evtId);
        }
      });
    });
  }

  document.addEventListener('visibilitychange', sync);
  if (reduced.addEventListener) {
    reduced.addEventListener('change', function (e) {
      paused = !!e.matches;
      if (paused) elapsed = 3;
      sync();
    });
  }

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = !!(entries[0] && entries[0].isIntersecting);
      sync();
    }, { threshold: 0.02 }).observe(canvas);
  } else {
    visible = true;
  }

  if ('ResizeObserver' in window) {
    new ResizeObserver(fit).observe(canvas);
  } else {
    window.addEventListener('resize', fit);
  }

  if (heroSection) {
    heroSection.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'mouse' && !paused) {
        aim = (e.clientY - window.innerHeight * 0.5) / window.innerHeight;
      }
    }, { passive: true });
  }

  window.__heroAperture = {
    choose: choose,
    replay: function () { paused = false; elapsed = 0; sync(); },
    getSelected: function () { return CASES[selected]; }
  };

  document.body.setAttribute('data-case', selected);
  window.__totameSelectedId = CASES[selected].id;
  fit();
  sync();
})();
