/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · APP — orchestration (cpapdex-app.js)
   Loaded LAST (after edf/dsp/render/fusion). Shares page scope.
   ────────────────────────────────────────────────────────────────────────
   • groupEdfFiles  — cluster a dropped AirSense file-set into sessions by the
                      filename timestamp prefix (YYYYMMDD_HHMMSS), assigning each
                      file to BRP/PLD/SA2/EVE/CSL by its suffix.
   • keepFiles      — decode each dropped EDF one time and keep it, across drops.
   • buildNights    — every kept file → sessions → nights (noon to noon) → sidecars.
   • renderInto     — paint KPIs/cards + hydrate charts + wire export.
   • export         — CpapFusion.cpapBuildExport(night) → ganglior.node-export.json
   100% local: drag-drop reads ArrayBuffers in-browser; the demo button fetches
   the bundled uploads/ set (dev/preview only). Nothing leaves the device.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION: real import edges to the DSP + render modules (the primary DSP↔app coupling P5
// targets). Importing cpapdex-dsp.js also runs its factory first, so window.CpapDsp is set before this
// module's body. cpapdex-edf/-cross/-fusion/-coimport/-registry stay classic co-loaded (read off global).
import { CpapDsp } from './cpapdex-dsp.js';
import { CpapRender } from './cpapdex-render.js';
(function (global) {
  'use strict';

  /* §∅ AN ABSENT STAMP IS NOT 1970. Every sort below keyed on an or-zero stamp, so a night or session
     with no parsed stamp took the FIRST place and read as the oldest one the user owns. A record with no
     finite stamp now sorts AFTER every dated one and keeps its insertion order; a measured stamp of 0 is
     still a stamp. `desc` flips the order of the DATED records only — absence stays last either way,
     because a list that reads newest-first still does not know when an unstamped night happened.
     The helper stays LOCAL and pure: tests/dex-tests.js slices it out of this source and runs it, and a
     shared spine module would move `manifestHash` on all nine app bundles for a ten-line comparator.
     Twin of `_byStamp` in ecgdex-app.js and the five sibling sites of #5574. */
  /* §∅ board #8298. `(last.t0Ms || 0) - (first.t0Ms || 0)` read the span off the ENDS of the list. The
     list now sorts absence last, so one undated night made the span about −20,417 days. The span reads
     between the first and the last FINITE stamp, and it is `null` when fewer than two nights carry one:
     a span over one dated night is not a shorter span, it is an unmeasurable one. */
  function _cpSpanDays(list) {
    return DexExport.seriesDays(
      (list || []).map(function (n) {
        return n ? n.t0Ms : null;
      })
    );
  }
  function _cpByStamp(key, desc) {
    return function (a, b) {
      const x = a ? a[key] : undefined,
        y = b ? b[key] : undefined;
      const fx = typeof x === 'number' && isFinite(x),
        fy = typeof y === 'number' && isFinite(y);
      if (fx && fy) return desc ? y - x : x - y;
      if (fx) return -1;
      if (fy) return 1;
      return 0;
    };
  }

  var FILE_TYPES = ['BRP', 'PLD', 'SA2', 'EVE', 'CSL'];
  /* THE SCRUB DEFAULT IS ON since 2026-11-09 — see the same block in `oxydex-app.js`. It sits at module
     scope, not inside `wireScrub`, because a page with no export bar still reaches `cpapBuildExport` and
     would otherwise ship the AirSense filename. `wireScrub` reads it back for the checkbox. */
  if (typeof window !== 'undefined' && window._cpapScrub === undefined) window._cpapScrub = true;

  function $(id) {
    return document.getElementById(id);
  }
  function setStatus(msg, kind) {
    var el = $('status');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
    document.body.classList.toggle('is-loading', kind === 'busy' || loadRuns() || !!$('ldYes')); // the page shell shows that the app works or asks
  }
  /* ── THE LOAD ─────────────────────────────────────────────────────────────────────────────────────
     Thirty nights took more than three seconds in one piece, and the page gave no answer in that time. Each load
     is now a generator that runs in short turns, one load after the other. The nights reach the page at the end of
     a load and not before, so the page and its exports always hold one complete state. A page with no
     `dex-load-render.js` runs each load at once.
     A load of `FIRST_NIGHTS` or more on an empty page has two parts. The newest night comes first, because the page
     shows it at the end too. `WAITS` counts the nights that still load. Until it is 0, no figure over all nights
     shows, the page names the night it holds, and an export waits. */
  var LOAD_TURN_MS = 80,
    LOAD_STEPS = 4,
    ASK_MB = 200,
    MB_PER_SEC = 15; // measured with thirty and with sixty made-up nights of eight hours
  var FIRST_NIGHTS = 7;
  var LOAD = { open: [], jobs: [], bad: [], before: null, turn: 0, mb: 0, t0: 0, first: 0, files: [] }; // first: 1 the newest night loads, 2 the others load
  var WAITS = 0;
  function ui(name) {
    var L = global.DexLoad;
    if (L && typeof L[name] === 'function') L[name].apply(L, Array.prototype.slice.call(arguments, 1));
  }
  function loadRuns() {
    return LOAD.open.length > 0 || LOAD.jobs.length > 0;
  }
  function drain(gen) {
    var r;
    do r = gen.next();
    while (!r.done);
    return r.value;
  }
  /* The step on the ring. Each call is a sign of life, and the silence of a minute and more ends the load. */
  function loadStep(at, what, sec) {
    if (!global.DexLoad) return;
    var limit = Math.round(60 + 3 * LOAD.mb),
      turn = LOAD.turn;
    // the newest night is one step more, and it is the first one
    if (LOAD.first === 1) {
      at = 1;
      what = 'show the newest night';
      sec = null;
    } else if (LOAD.first === 2) at++;
    ui('quick', at, what, { title: 'Reading the therapy files', steps: LOAD_STEPS + (LOAD.first ? 1 : 0), stop: stopLoad, key: 'cpap', size: LOAD.mb }, sec);
    ui('watch', limit, function () {
      if (turn !== LOAD.turn) return;
      LOAD.open.slice().forEach(function (o) {
        o.lost(o.name + ' (no answer in ' + limit + ' s)');
      });
    });
  }
  /* A file that the browser reads. `lost(name)` runs when it gives no answer. The function that comes back ends it,
     and it answers false for a file that ended before. */
  function openFile(f, lost) {
    var o = { name: f.name, lost: lost };
    if (!loadRuns()) {
      LOAD.mb = 0;
      LOAD.t0 = Date.now();
      LOAD.first = 0;
      LOAD.files = [];
    }
    LOAD.files.push(f);
    LOAD.mb += (f.size || 0) / 1e6; // absence-ok: a demo file states no size, and the size serves the ring alone
    LOAD.open.push(o);
    return function () {
      var i = LOAD.open.indexOf(o);
      if (i >= 0) LOAD.open.splice(i, 1);
      return i >= 0;
    };
  }
  /* `job` is a generator function. It calculates between two `yield`s and it writes the status line at its end.
     `job.took` names the files that the page holds when the job is done. */
  function runLoad(job) {
    if (!global.DexLoad) return drain(job());
    LOAD.jobs.push(job);
    if (LOAD.jobs.length === 1) nextLoad();
  }
  function nextLoad() {
    var gen = LOAD.jobs[0](),
      turn = LOAD.turn;
    LOAD.before = loadState();
    var go = function () {
      if (turn !== LOAD.turn) return;
      var until = performance.now() + (document.hidden ? 1000 : LOAD_TURN_MS), // a hidden page gets few turns
        r;
      try {
        do r = gen.next();
        while (!r.done && !r.value && performance.now() < until);
      } catch (err) {
        loadState(LOAD.before);
        setStatus((err && err.message) || String(err), 'error');
        console.error(err);
        r = { done: true };
      }
      if (r.done) loadEnds();
      else if (r.value) global.DexLoad.soon(go);
      else setTimeout(go, 0);
    };
    global.DexLoad.soon(go);
  }
  /* The last load ends the ring, and its line does not hide the reason of a load before it. */
  function loadEnds() {
    var el = $('status');
    var took = (LOAD.jobs.shift().took || Array)();
    LOAD.files = LOAD.files.filter(function (f) {
      return took.indexOf(f) < 0;
    });
    LOAD.before = null;
    var bad = /\berror\b/.test(el.className);
    if (bad) LOAD.bad.push(el.textContent);
    if (LOAD.jobs.length) return nextLoad();
    if (LOAD.open.length) return;
    waitsEnd();
    var all = LOAD.bad.splice(0);
    if (all.length > (bad ? 1 : 0)) setStatus(all.join(' ') + (bad || !el.textContent ? '' : ' ' + el.textContent), 'error');
    ui('over', !all.length);
    document.body.classList.toggle('is-loading', !!$('ldYes')); // a question can still wait
  }
  /* The stores that a load writes. With an argument, they get that state back. */
  function loadState(s) {
    if (s) {
      EDF_FILES = s.files;
      ACQ_EVIDENCE = s.evidence;
      CLOCK_COMPANIONS = s.clocks;
      SESSION_CACHE = s.cache;
      return s;
    }
    return { files: Object.assign({}, EDF_FILES), evidence: Object.assign({}, ACQ_EVIDENCE), clocks: CLOCK_COMPANIONS.slice(), cache: SESSION_CACHE };
  }
  function dropLoads() {
    if (LOAD.before) loadState(LOAD.before);
    LOAD.turn++;
    LOAD.before = null;
    LOAD.open = [];
    LOAD.jobs = [];
    // the other files of this load gave nothing to the page, so no export names them
    if (global.GangliorProvenance) global.GangliorProvenance.takeBack(LOAD.files.splice(0));
    var bad = LOAD.bad.splice(0);
    ui('stop');
    return bad;
  }
  function stopLoad() {
    var bad = dropLoads(),
      held = WAITS > 0;
    waitsEnd();
    setStatus(
      [held ? 'Stopped. ' + holdsText() + '. The other nights of that load are not on the page.' : 'Stopped. Nothing of the load that ran is on the page.'].concat(bad).join(' '),
      bad.length ? 'error' : ''
    );
  }
  function nightName() {
    return (CURRENT && CpapDsp.fmtDate(CURRENT.t0Ms)) || 'no date';
  }
  /* What the page holds now. A second drop can add nights during the load, and an own export can cover them. */
  function holdsText() {
    if (window._cpapReview) return 'The page shows the loaded export';
    var n = LOADED_NIGHTS.length;
    return n > 1 ? 'The page holds ' + n + ' nights, and the latest is ' + nightName() : 'The page holds the night of ' + nightName();
  }
  function waitsText() {
    return holdsText() + '. ' + WAITS + ' other night' + (WAITS === 1 ? '' : 's') + ' still load' + (WAITS === 1 ? 's' : '') + '.';
  }
  /* The load ended and not each night came in, so the page stops saying that they still load. */
  function waitsEnd() {
    if (!WAITS) return;
    WAITS = 0;
    if (!window._cpapReview) renderResults();
  }
  function mayExport() {
    if (!WAITS) return true;
    setStatus('The load is not complete. Export the nights when it ends. ' + waitsText(), 'busy');
    return false;
  }
  /* end of THE LOAD */
  /* The pages of the new look. They draw from the same night object as the older cards, and a fault in
     them leaves the older cards on the page and names itself. */
  function drawPages(nowMs) {
    var N = window.CpapNight;
    if (!N) return;
    try {
      N.render(CURRENT, shownNights(), nowMs, WAITS);
    } catch (e) {
      document.body.classList.add('has-data');
      setStatus('The charts of this night could not be drawn: ' + ((e && e.message) || e), 'error');
    }
    /* The menu and the paper name made-up data. One made-up file is enough, and the mark goes when the last one goes. */
    document.body.dataset.source = Object.keys(EDF_FILES).some(function (k) {
      return EDF_FILES[k].madeUp;
    })
      ? 'synthetic'
      : '';
  }
  /* A chart in a closed part has no width, so it is drawn when the part opens. */
  function drawOlderCharts(host) {
    if (!CURRENT || window._cpapReview) return;
    CpapRender.hydrate(host, CURRENT);
    if (shownNights().length >= 2 && CpapRender.hydrateHistory) CpapRender.hydrateHistory(host, LOADED_NIGHTS, wallNow());
  }
  /* The nights that the page can show together. While some of them still load, this is the one night in view. */
  function shownNights() {
    return WAITS ? [CURRENT] : LOADED_NIGHTS;
  }
  // The computer time as floating wall-clock ms (Clock Contract §1): a night dated after it leaves the 30-day tiles.
  function wallNow() {
    return Date.now() - new Date().getTimezoneOffset() * 60000;
  }

  /* filename → { prefixMs, type } (type from the _XXX suffix before .edf).
     The pattern stays the ACCEPT TEST, so this reader claims exactly the names it claimed, and only
     the INSTANT changes. A bare `Date.UTC` rolls an out-of-range component onto a real instant
     (Clock Contract §2.7): `20261332_999999` reached 2027-02-05 and `20260230` reached 2026-03-02.
     `prefixMs` orders the files handed to `CpapEdf.groupSessionSets`, which re-sorts them by its own
     ANCHORED reader, so no cluster boundary depends on this value today — it is a contract repair, not
     a measured reordering. CPAPDex carries no `clock.js` (CLAUDE.md §👥.3), so the validator comes
     from `cpapdex-edf.js`, which this bundle inlines ahead of this module.

     BOUND THE DIGIT RUN (Clock Contract §2 step 4). Unbounded, the pattern took a 14-digit WINDOW out
     of a longer run, and §2.7 cannot see that: every component of the window is legal.
     `9920260612_222830_BRP.edf` and `20260612_2228301` both read 2026-06-12 22:28:30. `(?:^|\D)`
     captures nothing, so the group indices and the ACCEPT class of every real name are unchanged. */
  function parseEdfName(name) {
    var base = name.replace(/^.*[\\/]/, '');
    var m = base.match(/(?:^|\D)(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?!\d)/);
    var prefixMs = null;
    if (m) prefixMs = CpapEdf.stampMk(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], 0); // floating wall-clock
    var type = null;
    for (var i = 0; i < FILE_TYPES.length; i++)
      if (new RegExp('_' + FILE_TYPES[i] + '\\.edf$', 'i').test(base)) {
        type = FILE_TYPES[i];
        break;
      }
    return { name: base, prefixMs: prefixMs, type: type };
  }

  /* group {name → ArrayBuffer} into ordered session clusters */
  function groupEdfFiles(entries) {
    // entries: [{ name, buf }]
    var parsed = entries
      .map(function (e) {
        var p = parseEdfName(e.name);
        return { name: e.name, buf: e.buf, edf: e.edf, prefixMs: p.prefixMs, type: p.type };
      })
      .filter(function (e) {
        return e.type;
      })
      .sort(function (a, b) {
        /* ∅ — an absent stamp is not epoch 0. `(a.prefixMs || 0)` manufactured one and sorted every
           unstamped file ahead of every real one; bounding the pattern above only grows that set.
           Absent sorts LAST and keeps its input order (Array#sort is stable). */
        if (a.prefixMs == null && b.prefixMs == null) return 0;
        if (a.prefixMs == null) return 1;
        if (b.prefixMs == null) return -1;
        return a.prefixMs - b.prefixMs;
      });
    /* EXPORT-PATH-UNREACHABLE-FOLLOWUPS-III — the local rule below was SILENT DATA LOSS and is gone.
       It clustered on a >15 MINUTE gap and then did `c.files[e.type] = e` — "last-wins on duplicate
       type" — so a second therapy session started within 15 minutes of the first overwrote it and its
       scored apneas vanished with no error. Measured over the real SD card (199 night folders, 1008
       EDF files): 76 files silently discarded across 16 nights (8.0 %). Worst night 2026-04-23 — this
       rule saw 2 sessions where the correct one sees 6.

       The correct rule (CPAP-REAL-CORPUS §F4) is ±60 s of the anchor AND a repeated type opens a NEW
       set, and it is now single-sourced on `CpapEdf.groupSessionSets` — the same function
       `adapters/resmed-edf.js` calls, so the app, the Data Unifier and OverDex cannot drift again. */
    var byName = {};
    parsed.forEach(function (e) {
      byName[e.name] = e;
    });
    var sets = CpapEdf.groupSessionSets(
      parsed.map(function (e) {
        return e.name;
      })
    );
    var clusters = sets.map(function (set) {
      var files = {};
      Object.keys(set.byType).forEach(function (ty) {
        var ent = byName[set.byType[ty].file];
        if (ent) files[ty] = ent;
      });
      return { anchorMs: set.sec * 1000, files: files };
    });
    return clusters;
  }

  /* decode every file in the clusters → sessions → night(s) */
  var LOADED_NIGHTS = [];
  /* CPAP-CLOCK-CONSUMER §4 — the box's measured AS11 clock, one `Tepna_CPAPCLOCK.json` per card night.
     Each session takes the companion whose window covers ITS start (CpapDsp.clockAlignment), so a
     multi-night drop never lends one night's offset to another. Kept across drops like the nights. */
  var CLOCK_COMPANIONS = [];
  function addClockCompanion(c) {
    var dup = CLOCK_COMPANIONS.some(function (x) {
      return x.night === c.night && x.offsetSec === c.offsetSec && x.windowDeviceEpochS[0] === c.windowDeviceEpochS[0];
    });
    if (dup) return;
    CLOCK_COMPANIONS.push(c);
    // the order of the drops decides nothing: the companions stand in the order of their windows
    CLOCK_COMPANIONS.sort(function (a, b) {
      return a.windowDeviceEpochS[0] - b.windowDeviceEpochS[0] || a.windowDeviceEpochS[1] - b.windowDeviceEpochS[1];
    });
  }
  /* The analysis keys each cause. The page prints words. A key with no row prints without its hyphens. */
  var CLOCK_WHY = {
    'no-companion': 'no clock file was loaded',
    'no-companion-covers-session': 'no clock file covers this night',
    'no-device-start': 'the night has no start time',
    'offset-absent': 'the clock file states no offset',
    'companions-overlap': 'two clock files cover this night',
    'host-zone-absent': 'the clock file states no time zone'
  };
  /* The night header's clock line. It names the rung on every night, aligned or not (§3: the page
     always names its source). The badge is on the offset, the number it qualifies. */
  function clockLine(ca, hostStart) {
    if (!ca) return '';
    var MR = global.MetricRegistry;
    if (ca.shiftMs == null) return 'device clock \u2014 not aligned' + (ca.reason ? ' (' + (CLOCK_WHY[ca.reason] || String(ca.reason).replace(/-/g, ' ')) + ')' : '');
    /* BD-1 (Shrike 309 F1 and F2) — TWO FAULTS ON ONE LINE.
       F1: the tier was a literal here, `measured` on rung 1 and `emerging` on rung 2, which no
       registry row declared and which graded a measured number below what the DSP measured. The
       grade now comes from `clockOffsetNight` in `cpapdex-registry.js`, one source, visible to
       `cohesion-badges`. The anchor count stays in the TITLE of the disc, beside the registry cite.
       F2: the guard answered `''` with no engine, so the offset printed as a bare number with no
       disc and no marker — an unbadged number, which §🎫 calls a bug of wrong-unit severity. It now
       prints the words in the disc's place, as `integrator-longitudinal.js:539` does. */
    var anchorNote = ca.anchors != null ? ca.anchors + ' anchors on this night' : 'anchor count unstated';
    var reg = global.CpapRegistry;
    var disc = reg && typeof reg.evBadge === 'function' ? reg.evBadge('clockOffsetNight') : '';
    if (!disc && MR && MR.badge) disc = MR.badge('measured', 'AS11 clock read against the capture box, ' + anchorNote);
    var b = disc ? disc + ' ' : '<span class="ev-none" title="The evidence engine did not load, so this number carries no tier. ' + anchorNote + '">tier not stated</span> ';
    var min = ca.offsetSec / 60;
    return (
      b +
      'AS11 clock ' +
      Math.abs(min).toFixed(1) +
      ' min ' +
      (ca.offsetSec > 0 ? 'fast' : 'slow') +
      (ca.zoneShiftMin ? ' \u00b7 zone ' + (ca.zoneShiftMin > 0 ? '+' : '') + ca.zoneShiftMin + ' min' : '') +
      (hostStart ? ' \u00b7 host start ' + hostStart : '') +
      ' \u00b7 ' +
      (ca.rungLevel === 1 ? 'measured on the disciplined box clock' : 'host-relative, not real time') +
      (ca.mixed ? ' \u00b7 sessions differ' : '')
    );
  }
  var CURRENT = null; // the night shown in the single-night detail (latest)

  /* paint results: a Longitudinal card (when ≥2 nights) + the latest night's full detail.
   Hydrates charts + trend sparklines, re-applies depth tier, reveals export. */
  function renderResults() {
    var host = $('results');
    if (!host) return;
    // SELF-INGEST: a normal (EDF) render is NOT review mode — clear any review context + body flag.
    window._cpapReview = null;
    try {
      document.body.classList.remove('cpap-review');
    } catch (_r) {}
    var R = CpapRender,
      D = CpapDsp;
    LOADED_NIGHTS.sort(_cpByStamp('t0Ms'));
    /* §∅ board decision #8297. The list now sorts absence LAST, so `[length - 1]` would hand the detail
       focus of the whole view to a night with no parsed stamp. The focus reads the last night that
       carries a finite `t0Ms`, and falls back to the last element only when NO night carries one, which
       is what a single undated drop shows today. */
    CURRENT = null;
    for (var _ci = LOADED_NIGHTS.length - 1; _ci >= 0; _ci--) {
      if (typeof LOADED_NIGHTS[_ci].t0Ms === 'number' && isFinite(LOADED_NIGHTS[_ci].t0Ms)) {
        CURRENT = LOADED_NIGHTS[_ci];
        break;
      }
    }
    if (!CURRENT) CURRENT = LOADED_NIGHTS[LOADED_NIGHTS.length - 1] || null; // no night is dated
    if (!CURRENT) return;
    var nowMs = wallNow();
    var shown = shownNights();
    var history = shown.length >= 2 && R.renderHistory ? R.renderHistory(shown, nowMs) : '';
    // Phase C: the acquisition envelope for THIS night, when one was paired. Empty string when absent,
    // so a drop with no sidecar renders byte-identically to before (contract §19).
    var acq = R.acqEvidencePanel ? R.acqEvidencePanel(CURRENT.acquisitionEvidence) : '';
    host.innerHTML = R.pagePart('nights', history) + R.pagePart('quality', acq, true) + R.renderNight(CURRENT);
    R.hydrate(host, CURRENT);
    if (history && R.hydrateHistory) R.hydrateHistory(host, shown, nowMs);
    if (global.MetricRegistry)
      try {
        global.MetricRegistry.applyTier(global.MetricRegistry.getTier());
      } catch {}
    var hdr = $('nightHeader');
    if (hdr) {
      var multi = shown.length > 1,
        side = WAITS ? 'the other nights still load' : multi ? 'latest of ' + LOADED_NIGHTS.length + ' nights' : '';
      hdr.innerHTML =
        '<div class="nh-date">' +
        (D ? D.fmtDate(CURRENT.t0Ms) : '') +
        (side ? ' <span style="color:var(--text3);font-size:.6em;font-weight:600">' + side + '</span>' : '') +
        '</div>' +
        '<div class="nh-meta">' +
        (D ? D.fmtClock(CURRENT.t0Ms) : '') +
        ' start · ' +
        nightHoursLine(CURRENT, {
          badge: global.CpapRegistry && global.CpapRegistry.evBadge ? global.CpapRegistry.evBadge('usageHours') : '',
          reasonText: global.CpapRender && global.CpapRender.words ? global.CpapRender.words.reason : null
        }) +
        ' · ' +
        CURRENT.nSessions +
        ' session' +
        (CURRENT.nSessions === 1 ? '' : 's') +
        '</div>' +
        (CURRENT.clockAlignment
          ? '<div class="nh-meta nh-clock">' +
            clockLine(CURRENT.clockAlignment, D && CURRENT.clockAlignment.shiftMs != null && CURRENT.t0Ms != null ? D.fmtClock(CURRENT.t0Ms + CURRENT.clockAlignment.shiftMs) : null) +
            '</div>'
          : '');
      hdr.style.display = 'block';
    }
    var ex = $('exportBtn');
    if (ex) {
      ex.style.display = 'inline-flex';
      ex.textContent = LOADED_NIGHTS.length >= 2 ? '⤓ Export multi-night JSON' : '⤓ Export node JSON';
    }
    var _bj = $('btnJSON');
    if (_bj) _bj.title = LOADED_NIGHTS.length >= 2 ? 'All ' + LOADED_NIGHTS.length + ' nights' : 'One night';
    var _bc = $('btnCSV');
    if (_bc) _bc.style.display = '';
    var rv = $('resultsView');
    if (rv) rv.style.display = 'block';
    var eb = $('exportBar');
    if (eb) eb.classList.add('show');
    var addBtn = $('addNightsBtn');
    if (addBtn) addBtn.style.display = 'inline-flex';
    drawPages(nowMs);
  }

  /* The first and the last date of a loaded export, or one date when they are the same.
     `null` when no night has a date. */
  function reviewDates(els, fmtDate) {
    var t = (els || [])
      .map(function (el) {
        return el && el.recording ? el.recording.startEpochMs : null;
      })
      .filter(_cpFin);
    if (!t.length || !fmtDate) return null;
    var a = fmtDate(Math.min.apply(null, t)),
      b = fmtDate(Math.max.apply(null, t));
    return a === b ? a : a + ' to ' + b;
  }

  /* SELF-INGEST: paint the review-mode clinical view from a reloaded CPAPDex export (window._cpapReview).
   Renders the export's STORED values verbatim (no recompute); the export bar re-exports as DERIVED. */
  function renderReview() {
    var host = $('results');
    if (!host) return;
    var review = window._cpapReview;
    if (!review) return;
    var R = CpapRender,
      D = CpapDsp;
    try {
      document.body.classList.add('cpap-review');
    } catch (_r) {}
    host.innerHTML = R && R.renderReviewView ? R.pagePart('home', '<div data-dx-result>' + R.renderReviewView(review) + '</div>', true) : '';
    if (window.CpapNight) window.CpapNight.clear(); // a stored export has no curve to draw
    if ($('cxSideName')) $('cxSideName').textContent = 'Export open';
    document.body.classList.add('has-data');
    if (global.MetricRegistry)
      try {
        global.MetricRegistry.applyTier(global.MetricRegistry.getTier());
      } catch {}
    var els = review.elements || [];
    var hdr = $('nightHeader');
    if (hdr) {
      hdr.innerHTML =
        '<div class="nh-date">' +
        (reviewDates(els, D && D.fmtDate) || 'Export') +
        ' <span style="color:var(--text3);font-size:.6em;font-weight:600">review mode \u00b7 ' +
        els.length +
        ' night' +
        (els.length === 1 ? '' : 's') +
        '</span></div>' +
        '<div class="nh-meta">Loaded from a CPAPDex node-export \u00b7 not recomputed</div>';
      hdr.style.display = 'block';
    }
    var rv = $('resultsView');
    if (rv) rv.style.display = 'block';
    var eb = $('exportBar');
    if (eb) eb.classList.add('show');
    var addBtn = $('addNightsBtn');
    if (addBtn) addBtn.style.display = 'none'; // no "add nights" in review
    var ex = $('exportBtn');
    if (ex) {
      ex.style.display = 'inline-flex';
      ex.textContent = '\u2913 Re-export (derived)';
    }
    // The CSV holds the nights of the EDF files, and none of them is on the page in review mode.
    var _bc = $('btnCSV');
    if (_bc) _bc.style.display = 'none';
  }

  /* ── ONE STORE OF DECODED FILES, ONE BUILD ─────────────────────────────────────────────────────
     Each drop used to make its own nights, and a merge added them to the list. So the second session
     of a night made a second night, a file set that came in two drops lost its second part, and a
     sidecar reached only the nights of its own drop. The page now keeps the decoded files, and each
     drop builds every night again from all of them. The same files thus give the same nights, in one
     drop or in several, and in each order. */
  var EDF_FILES = {}; // base name → { name, edf, records, modifiedMs }
  var ACQ_EVIDENCE = {}; // session_id → acquisition-evidence envelope
  var SESSION_CACHE = []; // [{ files: [decoded, …], session }] of the last build
  function clearLoaded() {
    dropLoads();
    if (global.GangliorProvenance) global.GangliorProvenance.takeBackAll();
    EDF_FILES = {};
    ACQ_EVIDENCE = {};
    CLOCK_COMPANIONS = [];
    SESSION_CACHE = [];
    LOADED_NIGHTS = [];
    CURRENT = null;
    WAITS = 0;
  }
  /* Two files with one name are two copies of one recording. The copy with more data records is the
     more complete one. Two copies of one length differ only in when they were written, so the newer
     one stays. Returns 'added' | 'replaced' | 'kept' (the page has an equal or a better copy). */
  function keepFile(store, f) {
    var old = store[f.name];
    if (old) {
      var more = (f.records || 0) - (old.records || 0); // absence-ok: a file that states no record count holds none
      var newer = _cpFin(f.modifiedMs) && _cpFin(old.modifiedMs) ? f.modifiedMs - old.modifiedMs : 0;
      if (more < 0 || (more === 0 && newer <= 0)) return 'kept';
    }
    store[f.name] = f;
    return old ? 'replaced' : 'added';
  }
  /* Decode the EDF files of one drop into the store. The result names each file with its fate. A file
     that does not decode is not kept, so an earlier good copy of it stays. */
  function* keepFiles(entries) {
    var out = { added: [], replaced: [], kept: [], failed: [], unknown: [] };
    for (var e of entries) {
      yield;
      var base = e.name.replace(/^.*[\\/]/, '');
      if (!parseEdfName(base).type && !/^STR\.edf$/i.test(base)) {
        out.unknown.push(base);
        continue;
      }
      var edf;
      try {
        edf = global.CpapEdf.readEDF(e.buf);
      } catch (err) {
        out.failed.push(base + ' (' + (err && err.message ? err.message : String(err)) + ')');
        continue;
      }
      out[keepFile(EDF_FILES, { name: base, edf: edf, records: edf.recordsRead, modifiedMs: e.modifiedMs, madeUp: e.madeUp === true })].push(base);
    }
    return out;
  }
  /* What the page did with the files that it did not simply add, or ''. */
  function keepNote(k) {
    var parts = [],
      list = function (a) {
        return a.slice(0, 5).join(', ') + (a.length > 5 ? ' and ' + (a.length - 5) + ' more' : '');
      };
    if (k.replaced.length) parts.push('replaced by a more complete or newer copy: ' + list(k.replaced));
    if (k.kept.length) parts.push(k.kept.length + ' file' + (k.kept.length === 1 ? '' : 's') + ' already loaded');
    if (k.failed.length) parts.push('could not decode ' + list(k.failed));
    if (k.unknown.length) parts.push('not an AirSense session file: ' + list(k.unknown));
    return parts.join(' \u00b7 ');
  }

  /* The files of the newest night of a drop, when the drop brings `FIRST_NIGHTS` or more to an empty page, or null.
     A night here is the noon-to-noon key of the file names. It needs a therapy file. `STR.edf` goes with it, because
     it states the daily summary of that night too. */
  function newestNight(files) {
    if (!global.DexLoad || LOADED_NIGHTS.length || Object.keys(EDF_FILES).length || window._cpapReview || loadRuns()) return null;
    var keys = {},
      best = null,
      keyOf = function (f) {
        var p = parseEdfName(f.name.replace(/^.*[\\/]/, ''));
        return p.type ? { k: CpapDsp.nightKey(p.prefixMs), type: p.type } : null;
      };
    files.forEach(function (f) {
      var q = keyOf(f);
      if (!q || q.k == null || (q.type !== 'PLD' && q.type !== 'BRP')) return;
      keys[q.k] = true;
      if (best == null || q.k > best) best = q.k;
    });
    var n = Object.keys(keys).length;
    if (n < FIRST_NIGHTS) return null;
    return {
      others: n - 1,
      files: files.filter(function (f) {
        var q = keyOf(f);
        return q ? q.k === best : /(^|[\\/])STR\.edf$/i.test(f.name);
      })
    };
  }
  /* Shows the newest night alone. It answers what became of its files, or null when they do not make exactly one
     night. The store is then as before, and the load of all files gives the reason. */
  function* showNewest(entries, others) {
    var before = loadState(),
      kept = yield* keepFiles(entries),
      nights = [];
    try {
      nights = (yield* buildNights()).nights;
    } catch (err) {
      console.warn('CPAPDex: the newest night did not load first', err);
    }
    if (nights.length !== 1) {
      loadState(before);
      return null;
    }
    LOADED_NIGHTS = nights;
    WAITS = others;
    renderResults();
    return kept;
  }
  function* handleEntries(entries, first) {
    var many = entries.length + ' file' + (entries.length === 1 ? '' : 's');
    setStatus(first ? waitsText() : 'Decoding ' + many + '\u2026', 'busy');
    loadStep(2, 'decode ' + many);
    yield true;
    try {
      var kept = yield* keepFiles(entries);
      // one answer for the two parts of one drop
      if (first)
        Object.keys(kept).forEach(function (k) {
          kept[k] = first[k].concat(kept[k]);
        });
      var note = keepNote(kept);
      var res;
      try {
        res = yield* buildNights();
      } catch (err) {
        throw new Error((err.message || String(err)) + (note ? ' \u00b7 ' + note : ''));
      }
      loadStep(4, 'draw the charts');
      yield true;
      LOADED_NIGHTS = res.nights;
      if (first) WAITS = 0;
      renderResults();
      var lead = WAITS ? waitsText() : res.nights.length > 1 ? 'Loaded ' + res.nights.length + ' nights' : '';
      if (res.strError) note += (note ? ' \u00b7 ' : '') + 'could not read the daily summary in STR.edf (' + res.strError + ')';
      var lost = res.eventOnlyUnplaced;
      if (lost && lost.sets > 0) note += (note ? ' \u00b7 ' : '') + lost.events + ' scored event' + (lost.events === 1 ? '' : 's') + ' in no night: an event file with no therapy file for its night';
      setStatus(lead + (lead && note ? ' \u00b7 ' : '') + note, kept.failed.length || res.strError ? 'error' : '');
    } catch (err) {
      setStatus(err.message || String(err), 'error');
      console.error(err);
    }
  }
  /* A drop with only sidecars changes what the nights carry, so it builds them again too. */
  function* rebuildLoaded() {
    if (Object.keys(EDF_FILES).length) LOADED_NIGHTS = (yield* buildNights()).nights;
  }

  /* one cluster of decoded files → its session, or null */
  function buildSession(set, fname) {
    var sess = CpapDsp.buildSessionFromEdf(set, { fname: fname });
    if (!sess) return null;
    // Retain the raw 25 Hz BRP flow for the live-vs-SD comparator — APP-LAYER ONLY (not exported,
    // no fixture/gate impact). One flow array per session on the loaded nights; used only when the
    // user opts in to a live comparison. `recording` is the EDF recording_id (device identity).
    var _bf = set.BRP && set.BRP.signals && set.BRP.signals['Flow.40ms'];
    if (_bf && _bf.data && _bf.data.length && set.BRP.clock) {
      sess._brpRaw = { values: _bf.data, fs: _bf.fs, t0Ms: set.BRP.clock.t0Ms, recording: set.BRP.recording };
      // v1.1 — the DELIVERED-PRESSURE channel, retained beside flow. A real BRP.edf carries both
      // (`_BRP_SPECS` = Flow.40ms + Press.40ms, verbatim from the AirSense 11 format), on the SD
      // side AND on the EdfSink live side, so this needs no capture-host work: the channel was
      // always there and the comparator was simply only ever handed flow.
      var _bp = set.BRP.signals['Press.40ms'];
      if (_bp && _bp.data && _bp.data.length) sess._brpRawPress = { values: _bp.data, fs: _bp.fs, t0Ms: set.BRP.clock.t0Ms, recording: set.BRP.recording };
    }
    /* The oxygen and the pulse of the machine, for the chart around each dip. Page only, as the flow above. The span
       is the one that the analysis rates its dips over, so a dip and its samples have one time axis. */
    var _so = CpapDsp.chan(set.SA2, 'SpO2'),
      _sp = CpapDsp.chan(set.SA2, 'Pulse'),
      _ss = set.SA2 && set.SA2.recDurSec * set.SA2.recordsRead;
    if (_so && _so.data && _so.data.length && _ss > 0) sess._sa2Raw = { spo2: _so.data, pulse: (_sp && _sp.data) || null, sec: _ss };
    return sess;
  }

  /* every kept file → sessions → nights, with each sidecar attached. This is the one place that builds
     a night, so no drop can leave a night without its clock companion or its evidence. */
  function* buildNights() {
    if (!global.CpapEdf || !CpapDsp) throw new Error('modules not loaded');
    var files = Object.keys(EDF_FILES)
      .sort()
      .map(function (n) {
        return EDF_FILES[n];
      });
    var clusters = groupEdfFiles(files);
    if (!clusters.length) throw new Error('no recognizable AirSense EDF files (expected *_BRP/PLD/SA2/EVE/CSL.edf)');
    var sessions = [],
      allSets = [],
      badClock = [],
      cache = [],
      from = Date.now(),
      known = []; // the sessions that are ready, as lines under the ring
    for (var c of clusters) {
      var at = cache.length,
        gone = Date.now();
      // the time comes from the sessions of this load, so it stands from the second one
      loadStep(3, 'build session ' + (at + 1) + ' of ' + clusters.length, at ? (gone - LOAD.t0 + ((gone - from) / at) * (clusters.length - at)) / 1000 : null);
      ui('facts', known.slice(-4));
      yield;
      buildOne(c);
    }
    function buildOne(c) {
      var set = {},
        used = [];
      FILE_TYPES.forEach(function (t) {
        if (!c.files[t]) return;
        set[t] = c.files[t].edf;
        used.push(set[t]);
        /* A header stamp that is no calendar moment is the reason to state. The message named a
           missing pressure channel for a set that held both. */
        if (!set[t].clock) badClock.push(c.files[t].name + ' ("' + set[t].startDate + ' ' + set[t].startTime + '")');
      });
      allSets.push(set);
      // the same decoded files give the same session, so a drop that adds one night decodes no other again
      var hit = SESSION_CACHE.filter(function (h) {
        return (
          h.files.length === used.length &&
          h.files.every(function (f, i) {
            return f === used[i];
          })
        );
      })[0];
      if (!hit) hit = { files: used, session: buildSession(set, (c.files.PLD || c.files.BRP || {}).name || null) };
      cache.push(hit);
      var sess = hit.session;
      if (!sess) return;
      /* CPAP-CLOCK-CONSUMER §4 — DECLARE, never shift (board #9704). The session keeps the device axis
         (INV3/INV4); the alignment rides beside it. The therapy record is the one buildSessionFromEdf
         reads its clock from, so its start is the session's device start. */
      var _ther = set.PLD || set.BRP || set.SA2;
      sess.clockAlignment = CpapDsp.clockAlignment(CLOCK_COMPANIONS, _ther && _ther.clock ? _ther.clock.t0Ms : null);
      sessions.push(sess);
      if (_cpFin(sess.t0Ms) && global.DexLoad) known.push(CpapDsp.fmtDateTime(sess.t0Ms) + (_cpFin(sess.durMin) ? ' \u00b7 ' + (sess.durMin / 60).toFixed(1) + ' h' : ''));
    }
    yield;
    SESSION_CACHE = cache;
    if (!sessions.length)
      throw new Error(
        badClock.length
          ? 'no therapy session could be built: the header start date or time is not a valid one in ' + badClock.join(', ')
          : 'no therapy session could be built (missing PLD/BRP pressure channel?)'
      );
    sessions.sort(_cpByStamp('t0Ms'));
    var nights = CpapDsp.groupByNight(sessions).map(function (g) {
      var nn = CpapDsp.buildNight(g);
      nn.clockAlignment = CpapDsp.nightClockAlignment(nn.sessions); // before the STR rule reads it
      return nn;
    });
    // a set with events and no therapy file builds no session; `lost` counts the sets that no night can take
    var lost = CpapDsp.attachEventOnlySets(nights, allSets);
    // STR.edf daily summary (CPAPDEX-STR-SUMMARY-INGEST): the device's own declared mode + RERA + CSR +
    // prescription. It carries no timestamp prefix and no FILE_TYPES suffix, so it never clustered into
    // a session above — parse it separately here and attach to matching nights (inferred mode untouched).
    var strFile = files.filter(function (f) {
      return /^STR\.edf$/i.test(f.name);
    })[0];
    var strError = null;
    if (strFile)
      try {
        CpapDsp.attachStrSummary(nights, CpapDsp.parseStrSummary(strFile.edf));
      } catch (errStr) {
        strError = errStr && errStr.message ? errStr.message : String(errStr); // the nights stand without it
      }
    // Phase C: pair any acquisition-evidence sidecars to the nights they describe (by the night key).
    CpapDsp.attachAcqEvidence(nights, ACQ_EVIDENCE);
    // Link 4: apply the envelope's MEASURED clock offset to the session boundaries — ADDITIVELY. Runs
    // AFTER attachAcqEvidence, which is what supplies the offset.
    CpapDsp.applyStrClockOffset(nights);
    nights.sort(_cpByStamp('t0Ms'));
    return { nights: nights, clusters: clusters, sessions: sessions, strError: strError, eventOnlyUnplaced: lost };
  }

  /* The session that shares the most time with the live record, or the first one when none shares any
     (the comparator then refuses the pair by its own overlap test). */
  function longestOverlap(sessions, fromMs, toMs) {
    var best = null,
      bestMs = 0;
    sessions.forEach(function (x) {
      var r = x._brpRaw,
        ms = Math.min(toMs, r.t0Ms + (r.values.length / r.fs) * 1000) - Math.max(fromMs, r.t0Ms);
      if (ms > bestMs) {
        bestMs = ms;
        best = x;
      }
    });
    return best || sessions[0];
  }

  /* read a FileList → route .edf (AirSense set) and .json (peer node-exports) */
  /* LIVE-vs-SD COMPARATOR trigger (CPAPDEX-LIVE-SD-COMPARATOR brief). The primary loaded night is the
     device SD recording; the user opts in by adding a single live BLE-captured BRP.edf here. Roles are
     assigned by POSITION (the live BRP is byte-compatible with the SD format, so they cannot be sniffed);
     the panel prints that assumption. A recording_id (device) mismatch is refused; a date mismatch falls
     out of the overlap test in compareChannel. */
  function compareLiveCapture(fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) {
      return /\.edf$/i.test(f.name);
    });
    var chost = $('comparatorHost');
    if (!chost) return;
    if (!files.length) {
      chost.innerHTML =
        '<div class="card"><div class="card-h">Live vs SD comparator</div><div class="qc-note">Add one BLE-captured BRP <code>.edf</code> to compare against the loaded SD night.</div></div>';
      return;
    }
    var withFlow = ((CURRENT && CURRENT.sessions) || []).filter(function (x) {
      return x && x._brpRaw;
    });
    if (!withFlow.length) {
      chost.innerHTML =
        '<div class="card"><div class="card-h">Live vs SD comparator</div><div class="qc-note">Load a device SD night (with a BRP flow channel) first — that is the reference the live capture is compared against.</div></div>';
      return;
    }
    var rd = new FileReader();
    /* ∅ MSX-27 (Shrike 2585 A1) — a live file the browser will not read says so. Without this arm the
       panel kept its last content and the user saw no reason. */
    rd.onerror = function () {
      chost.innerHTML =
        '<div class="card"><div class="card-h">Live vs SD comparator</div><div class="qc-note" style="color:var(--red)">could not read the live file — the browser refused the read.</div></div>';
    };
    rd.onload = function () {
      var live;
      try {
        live = global.CpapEdf.readEDF(rd.result);
      } catch (err) {
        chost.innerHTML =
          '<div class="card"><div class="card-h">Live vs SD comparator</div><div class="qc-note" style="color:var(--red)">could not read the live file as EDF: ' +
          (err && err.message ? err.message : err) +
          '</div></div>';
        return;
      }
      var lf = live && live.signals && live.signals['Flow.40ms'];
      if (!lf || !lf.data || !lf.data.length) {
        chost.innerHTML =
          '<div class="card"><div class="card-h">Live vs SD comparator</div><div class="qc-note" style="color:var(--red)">the live file has no Flow.40ms channel — is it a BRP.edf?</div></div>';
        return;
      }
      var liveT0 = live.clock ? live.clock.t0Ms : null;
      var sd = liveT0 == null ? withFlow[0] : longestOverlap(withFlow, liveT0, liveT0 + (lf.data.length / lf.fs) * 1000);
      // v1.1 MULTI-CHANNEL. The set-building lives in CPAPCross.buildCompareSets (pure + gate-backed)
      // rather than here, so the WIRING is testable: an app closure that silently stopped handing over
      // the pressure channel would otherwise be invisible — every comparator test would stay green
      // while the panel quietly lost a card.
      var sets = global.CPAPCross.buildCompareSets(live, {
        'Flow.40ms': sd._brpRaw,
        'Press.40ms': sd._brpRawPress
      });
      var cmp = global.CPAPCross.cpapCompare(sets.liveSet, sets.sdSet, {
        liveRecId: live.recording,
        sdRecId: sd._brpRaw.recording
      });
      chost.innerHTML = CpapRender.comparatorPanel(cmp, { liveLabel: 'BLE live', sdLabel: 'device SD' });
      // draw the scaleOverTime sparkline(s) on the injected canvases
      if (cmp && cmp.ok && cmp.channels && CpapRender.drawScaleSpark) {
        var cvs = chost.querySelectorAll('.cmp-scale-spark');
        Array.prototype.forEach.call(cvs, function (cv) {
          var ch = cmp.channels[cv.getAttribute('data-cmp-chan')];
          if (ch && ch.ok) CpapRender.drawScaleSpark(cv, ch.scaleOverTime);
        });
      }
      chost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    rd.readAsArrayBuffer(files[0]);
  }

  function handleFileList(fileList) {
    var all = Array.prototype.slice.call(fileList);
    var edfs = all.filter(function (f) {
      return /\.edf$/i.test(f.name);
    });
    var jsons = all.filter(function (f) {
      return /\.json$/i.test(f.name);
    });
    if (!edfs.length && !jsons.length) {
      setStatus('Drop your AirSense .edf set — and optionally an OxyDex/ECGDex .json export to upgrade the read.', 'error');
      return;
    }

    var pending = edfs.length + jsons.length,
      entries = [],
      peerMsgs = [],
      reviewPending = null,
      texts = [],
      unread = [],
      early = null, // the newest night, when it comes first
      firstFiles = [], // its files, which `early` no longer holds when the first load ends
      first = null; // what became of its files
    /* A FILE THAT COULD NOT BE READ IS NAMED (Shrike report 2312 A1, A2). Both readers' error
       handlers called `done()` and nothing else, and `done()` had no arm for a drop that loaded
       nothing, so the status stayed on "Reading N files…". */
    function done() {
      if (--pending === 0) runLoad(early ? landFirst : land);
    }
    landFirst.took = function () {
      return first ? firstFiles.concat(jsons) : jsons;
    };
    land.took = function () {
      return all;
    };
    function* landFirst() {
      yield true;
      var mine = entries;
      takeTexts();
      firstFiles = early.files;
      first = yield* showNewest(mine, early.others);
      entries = first ? [] : mine;
      if (first) setStatus(waitsText(), 'busy');
      // the page shows this night before it reads the other files
      yield true;
      LOAD.first = 2;
      read(
        edfs.filter(function (f) {
          return early.files.indexOf(f) < 0;
        }),
        []
      );
      early = null;
    }
    function takeTexts() {
      texts.splice(0).forEach(function (x) {
        takeJson(x.f, x.text);
      });
    }
    function* land() {
      takeTexts();
      yield* finish();
      if (unread.length && $('status')) {
        var _any = !!first || entries.length > 0 || !!reviewPending || peerMsgs.length > 0;
        var _was = _any ? $('status').textContent : '';
        var _lead = !_any ? 'Nothing loaded \u00b7 ' : _was ? _was + ' \u00b7 ' : '';
        setStatus(_lead + 'could not read ' + unread.join(', ') + '.', 'error');
      }
    }
    function* finish() {
      if (entries.length || first) {
        yield* handleEntries(entries, first); // EDF wins → normal (non-review) dashboard
        /* The other files of the drop have their own answer. A clock file that the page refused was
           not named when the same drop carried an EDF file. */
        var _st = $('status');
        if (peerMsgs.length && _st) setStatus((_st.textContent ? _st.textContent + ' \u00b7 ' : '') + 'also read: ' + peerMsgs.join(' + '), /\berror\b/.test(_st.className || '') ? 'error' : '');
      } else if (reviewPending) {
        // SELF-INGEST: CPAPDex own export → review-mode clinical view
        window._cpapReview = reviewPending;
        renderReview();
        setStatus('Loaded CPAPDex export \u00b7 review mode \u2014 ' + reviewPending.elements.length + ' night' + (reviewPending.elements.length === 1 ? '' : 's') + '. Not recomputed.');
      } else if (peerMsgs.length) {
        // JSON-only drop: re-render with new corroboration
        if (!LOADED_NIGHTS.length) {
          setStatus('Loaded ' + peerMsgs.join(' + ') + '. Now drop the AirSense .edf set to pair it.'); // no 'busy': this load has ended
          return;
        }
        yield* rebuildLoaded();
        renderResults();
        setStatus('Paired ' + peerMsgs.join(' + ') + ' to ' + LOADED_NIGHTS.length + ' night' + (LOADED_NIGHTS.length === 1 ? '' : 's') + '.');
      } else if (!unread.length) setStatus('Nothing in this drop could be loaded.', 'error');
    }
    if (pending === 0) {
      setStatus('No readable files.', 'error');
      return;
    }
    var mb =
      all.reduce(function (sum, f) {
        return sum + (f.size || 0); // absence-ok: the size serves the question alone
      }, 0) / 1e6;
    if (!global.DexLoad) return readAll();
    global.DexLoad.large({
      mb: mb,
      limit: ASK_MB,
      sec: mb / MB_PER_SEC,
      more: 'You can stop it at any time.',
      go: readAll,
      stop: function () {
        setStatus('The files were not read: you answered no.', loadRuns() ? 'busy' : 'error');
      }
    });

    /* Each file ends one time: an answer that comes after the limit of silence changes nothing. */
    function reader(f, take) {
      var rd = new FileReader(),
        lost = function (name) {
          if (!ends()) return;
          unread.push(name);
          done();
        },
        ends = openFile(f, lost);
      rd.onload = function () {
        if (!ends()) return;
        take(rd.result);
        done();
      };
      rd.onerror = function () {
        lost(f.name);
      };
      return rd;
    }
    function readAll() {
      early = newestNight(edfs);
      read(early ? early.files : edfs, jsons);
      if (early) {
        LOAD.first = 1;
        loadStep(1);
      }
    }
    function read(edfs, jsons) {
      pending = edfs.length + jsons.length;
      var what = pending + ' file' + (pending === 1 ? '' : 's');
      if (!first) setStatus('Reading ' + what + '\u2026', 'busy');
      var edfReaders = edfs.map(function (f) {
          return reader(f, function (buf) {
            entries.push({ name: f.name, buf: buf, modifiedMs: f.lastModified });
          });
        }),
        jsonReaders = jsons.map(function (f) {
          return reader(f, function (text) {
            texts.push({ f: f, text: text });
          });
        });
      if (LOAD.jobs.length === 0 || LOAD.first === 2) loadStep(1, 'read ' + what);
      edfReaders.forEach(function (rd, i) {
        rd.readAsArrayBuffer(edfs[i]);
      });
      jsonReaders.forEach(function (rd, i) {
        rd.readAsText(jsons[i]);
      });
    }

    function takeJson(f, text) {
      var parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        peerMsgs.push(f.name + ' (invalid JSON)');
        return;
      }
      // CPAP-CLOCK-CONSUMER §4 — the measured CPAP clock companion, read BEFORE the peer path (which
      // would report it as an unrecognized export). A malformed one is ignored with a word, never guessed.
      if ((parsed && parsed.schema === CpapDsp.CPAP_CLOCK_SCHEMA) || /(^|[\\/])Tepna_CPAPCLOCK\.json$/i.test(f.name)) {
        var _cc = CpapDsp.parseClockCompanion(parsed, f.name);
        if (_cc) {
          addClockCompanion(_cc);
          peerMsgs.push('CPAP clock' + (_cc.night ? ' ' + _cc.night : ''));
        } else peerMsgs.push(f.name + ' (malformed CPAP clock file, ignored)');
        return;
      }
      // SELF-INGEST: CPAPDex's OWN node-export → review-mode clinical view (NOT co-import). A foreign
      // OxyDex/ECGDex export falls through to CpapCoimport below (borrowed corroboration).
      if (
        parsed &&
        parsed.schema &&
        parsed.schema.name === 'ganglior.node-export' &&
        parsed.schema.node === 'CPAPDex' &&
        global.CpapFusion &&
        typeof global.CpapFusion.cpapLoadOwnExport === 'function'
      ) {
        var r = global.CpapFusion.cpapLoadOwnExport(parsed);
        if (r && r.ok) {
          reviewPending = {
            provenance: r.provenance,
            generated: r.generated,
            derivedFrom: r.derivedFrom,
            kernel: r.kernel,
            events: r.events,
            elements: r.elements,
            crossNight: r.crossNight,
            node: r.node,
            scrubbed: r.scrubbed,
            multiNight: r.multiNight,
            raw: r.raw
          };
        } else {
          peerMsgs.push(f.name + ' (' + ((r && r.message) || 'not loadable') + ')');
        }
        return;
      }
      // ACQUISITION EVIDENCE sidecar (ACQ-EVIDENCE-CONTRACT Phase C, CPAP half). Stash by
      // session_id; the pairing with each night runs after every file resolves, so drop order does
      // not matter. READ-ONLY — it never gates or modifies any science (contract §4), and a drop
      // with no sidecar behaves exactly as before (§19). Checked BEFORE the co-import fallthrough,
      // which would otherwise report a perfectly good sidecar as "unrecognized".
      if (parsed && parsed.acquisition_evidence && parsed.acquisition_evidence.session_id) {
        var _ev = parsed.acquisition_evidence;
        ACQ_EVIDENCE[_ev.session_id] = _ev;
        peerMsgs.push('acquisition evidence');
        return;
      }
      try {
        var res = global.CpapCoimport ? global.CpapCoimport.ingest(parsed, f.name) : null;
        if (res && res.count) peerMsgs.push(res.node + (res.count > 1 ? ' ×' + res.count : ''));
        else peerMsgs.push(f.name + ' (unrecognized — need an OxyDex/ECGDex node-export)');
      } catch {
        peerMsgs.push(f.name + ' (invalid JSON)');
      }
    }
  }

  /* ── demo loader ───────────────────────────────────────────────────────────────────────────
   The demo fetches a COMMITTED, SYNTHETIC EDF set (tools/make-synthetic-edf.mjs): closed-form
   waveforms calibrated to a real corpus's distributions, carrying no recording of any person and
   no device identifier (the EDF+ header identity fields are blank).

   It used to point at TEN REAL AirSense .edf files — which are gitignored personal recordings.
   They exist only on the maintainer's machine, so on ANY fresh clone all ten fetches 404'd and
   the demo died with "Demo data unavailable in this build". **The shipped demo had never worked
   for anyone but the maintainer**, and the browser render-coverage gate that would have caught it
   was silently not running its assertions (fixed by GATE-INTEGRITY-AND-DEVLOOP, which is what
   exposed this).

   That is the same disease as CPAP-REAL-CORPUS §M5 — a surface that only works where the personal
   data happens to be — except here it is a USER-FACING feature, not a test. The cure is the same
   one §P2 already built and committed: a synthetic input carries no personal data, so it can ship.
   Keep it that way: a demo MUST NOT depend on anything gitignored.                              */
  var DEMO_FILES = ['20260613_231433_BRP.edf', '20260613_231433_PLD.edf', '20260613_231433_SA2.edf', '20260613_231433_EVE.edf', '20260613_231433_CSL.edf'];
  function loadDemo() {
    setStatus('Loading demo night…', 'busy');
    var entries = [],
      failed = [],
      pending = DEMO_FILES.length;
    DEMO_FILES.forEach(function (name) {
      fetch('uploads/' + name)
        .then(function (r) {
          if (!r.ok) throw new Error(r.status);
          return r.arrayBuffer();
        })
        .then(function (buf) {
          entries.push({ name: name, buf: buf, madeUp: true });
        })
        .catch(function (err) {
          // ∅ MSX-24 (Shrike 2466 A4) — a demo file that did not load is named, never dropped in silence
          failed.push(name + ' (' + (err && err.message ? err.message : String(err)) + ')');
        })
        .then(function () {
          if (--pending === 0) {
            if (!entries.length) {
              setStatus('Demo data unavailable in this build — drop your own AirSense .edf files.', 'error');
              return;
            }
            // The captured AirSense demo nights were recorded with NO oximeter on the
            // SA2 channel (all sentinel). To exercise the SA2 oximetry lane in the demo,
            // synthesize a plausible SpO₂/Pulse trace IN MEMORY over the real SA2 record
            // geometry — the captured .edf on disk is never modified (capture provenance
            // stays intact). Gated to the demo path only; user-dropped files are untouched.
            // Desaturations are placed at the night's OWN scored apnea/hypopnea events
            // (parsed from the EVE/CSL annotations) so ODI tracks the device AHI rather
            // than reading high against a well-controlled airflow night.
            var eventTimesMs = [];
            if (global.CpapEdf)
              entries.forEach(function (e) {
                if (/_(EVE|CSL)\.edf$/i.test(e.name)) {
                  try {
                    (global.CpapEdf.readEDF(e.buf).annotations || []).forEach(function (a) {
                      if (a.tMs != null && /Apnea|Hypopnea|Cheyne|Periodic/i.test(a.class)) eventTimesMs.push(a.tMs);
                    });
                  } catch (_) {}
                }
              });
            var simulated = 0,
              aligned = 0;
            entries.forEach(function (e) {
              if (/_SA2\.edf$/i.test(e.name)) {
                try {
                  var info = {};
                  e.buf = simulateOximetrySA2(e.buf, eventTimesMs, info);
                  // a buffer with no SpO2 channel comes back untouched, and the status must not claim it
                  if (info.dips) simulated++;
                  if (info.dips === 'scored-events') aligned++;
                } catch (_) {}
              }
            });
            runLoad(function* () {
              yield* handleEntries(entries);
              // a decode failure keeps its own message; the demo note never paints over it
              var st = $('status');
              if (st && /\berror\b/.test(st.className || '')) return;
              var note = demoStatus(simulated, aligned, failed, DEMO_FILES.length);
              if (note) setStatus(note);
            });
          }
        });
    });
  }

  /* ∅ MSX-24 (Shrike 2466 A2, A4) — the demo status says what the demo did. The desats follow the
   night's scored events only when the simulator found such events in the session. Otherwise it
   places one dip each 20 minutes, and the status names that fallback. A demo file that did not
   load is named with its reason. Returns null when there is nothing to add to the decode status. */
  function demoStatus(simulated, aligned, failed, total) {
    var parts = [];
    if (simulated) {
      var how;
      if (aligned === simulated) how = 'desats aligned to scored events';
      else if (!aligned) how = 'no scored event in the session, so one desat each 20 min';
      else how = 'desats aligned to scored events in ' + aligned + ' of ' + simulated + ' sessions, one each 20 min in the rest';
      parts.push('SpO₂ oximeter simulated on the SA2 lane (' + how + ')');
    }
    if (failed && failed.length) parts.push(failed.length + ' of ' + total + ' demo files did not load: ' + failed.join(', '));
    return parts.length ? 'Loaded demo night · ' + parts.join(' · ') : null;
  }

  /* Demo-only oximeter simulation. Rewrites ONLY the SpO2 + Pulse sample bytes of a
   real SA2 EDF buffer with a synthetic overnight trace (baseline ~96% with gentle,
   physiologic desaturation dips + an in-band pulse), so the SA2 oximetry lane has a
   signal to score. Header/timing/other signals/annotations are left byte-identical,
   guaranteeing the synthetic SA2 still pairs to its session. Returns a NEW ArrayBuffer. */
  // `info` (optional, last): the simulator writes `info.dips` = 'scored-events' | 'fixed-20min'.
  // It stays null when the buffer comes back untouched (no signal count, or no SpO2 channel).
  function simulateOximetrySA2(srcBuf, eventTimesMs, info) {
    if (info) info.dips = null;
    var out = srcBuf.slice(0);
    var u8 = new Uint8Array(out),
      dv = new DataView(out);
    function trim(s, l) {
      var o = '';
      for (var i = 0; i < l; i++) o += String.fromCharCode(u8[s + i]);
      return o.replace(/\u0000+$/, '').trim();
    }
    var ns = parseInt(trim(252, 4), 10);
    if (!ns || ns < 1) return out;
    var headerBytes = parseInt(trim(184, 8), 10) || 256 + ns * 256;
    var recDur = parseFloat(trim(244, 8)) || 1;
    // session start (floating tMs) — to align desats to absolute event times
    var t0Ms = null;
    if (global.CpapEdf && global.CpapEdf.parseEdfClock) {
      var clk = global.CpapEdf.parseEdfClock(trim(168, 8), trim(176, 8));
      if (clk) t0Ms = clk.t0Ms;
    }
    var o = 256;
    function block(w) {
      var a = [];
      for (var s = 0; s < ns; s++) a.push(trim(o + s * w, w));
      o += ns * w;
      return a;
    }
    var labels = block(16);
    o += ns * 80; // transducer
    block(8); // dims (advance o)
    var physMin = block(8).map(Number),
      physMax = block(8).map(Number);
    var digMin = block(8).map(Number),
      digMax = block(8).map(Number);
    o += ns * 80; // prefilter
    var sampPerRec = block(8).map(function (v) {
      return parseInt(v, 10) || 0;
    });
    // record geometry + per-signal byte offset within a record
    var total = sampPerRec.reduce(function (a, b) {
      return a + b;
    }, 0);
    var bytesPerRec = total * 2,
      byteOff = [],
      acc = 0;
    for (var s = 0; s < ns; s++) {
      byteOff.push(acc);
      acc += sampPerRec[s] * 2;
    }
    var spo2 = labels.findIndex(function (l) {
      return /^SpO2/i.test(l);
    });
    var pulse = labels.findIndex(function (l) {
      return /^Pulse/i.test(l);
    });
    if (spo2 < 0) return out;
    var maxWhole = Math.floor((out.byteLength - headerBytes) / bytesPerRec);
    var nRec = parseInt(trim(236, 8), 10);
    if (nRec == null || nRec < 0 || nRec > maxWhole) nRec = maxWhole;
    var fsSp = (sampPerRec[spo2] || 1) / recDur;
    var spanSec = nRec * recDur;
    function toDig(idx, phys) {
      var pMin = physMin[idx],
        pMax = physMax[idx],
        dMin = digMin[idx],
        dMax = digMax[idx];
      var sc = (pMax - pMin) / (dMax - dMin || 1);
      var dig = Math.round((phys - pMin) / (sc || 1) + dMin);
      return Math.max(dMin, Math.min(dMax, dig));
    }
    // desat onset-seconds within THIS session: the scored apnea/hypopnea events that
    // fall in this session's span. The desaturation lags the event onset by ~12 s
    // (blood + lung kinetics). With one ~4.5% dip per event, ODI ≈ the device AHI.
    var onsets = [];
    if (t0Ms != null && eventTimesMs && eventTimesMs.length) {
      eventTimesMs.forEach(function (ms) {
        var sec = (ms - t0Ms) / 1000;
        if (sec >= 0 && sec <= spanSec) onsets.push(sec);
      });
    }
    // fallback (no annotations available): a sparse, mostly-controlled pattern (~3/hr)
    if (info) info.dips = onsets.length ? 'scored-events' : 'fixed-20min';
    if (!onsets.length) {
      for (var k = 900; k < spanSec; k += 1200) onsets.push(k);
    }
    onsets.sort(function (a, b) {
      return a - b;
    });
    // gentle gaussian dip (σ≈9 s ⇒ steepest fall ≈0.3 %/s, well under the self-gate's 1.5 %/s)
    function spo2At(t) {
      var base = 96 + 0.4 * Math.sin(t / 640) + 0.3 * Math.sin(t / 3.0);
      var dip = 0;
      for (var e = 0; e < onsets.length; e++) {
        var dt = t - (onsets[e] + 12);
        if (dt > -22 && dt < 22) {
          var d = 4.6 * Math.exp(-(dt * dt) / (2 * 81));
          if (d > dip) dip = d;
        }
      }
      return Math.max(86, Math.min(99, base - dip));
    }
    function pulseAt(t) {
      var base = 56 + 3 * Math.sin(t / 300) + 2 * Math.sin(t / 2.4);
      var surge = 0;
      for (var e = 0; e < onsets.length; e++) {
        var dt = t - (onsets[e] + 22);
        if (dt > -12 && dt < 14) {
          var sgv = 9 * Math.exp(-(dt * dt) / (2 * 64));
          if (sgv > surge) surge = sgv;
        }
      }
      return Math.max(46, Math.min(94, base + surge));
    }
    for (var r = 0; r < nRec; r++) {
      var recBase = headerBytes + r * bytesPerRec;
      var spr = sampPerRec[spo2];
      for (var i = 0; i < spr; i++) {
        var t = (r * spr + i) / fsSp;
        dv.setInt16(recBase + byteOff[spo2] + i * 2, toDig(spo2, spo2At(t)), true);
        if (pulse >= 0 && sampPerRec[pulse] === spr) dv.setInt16(recBase + byteOff[pulse] + i * 2, toDig(pulse, pulseAt(t)), true);
      }
    }
    return out;
  }

  /* export: a single-night ganglior.node-export, OR (two or more nights) every loaded night in
   one file. The ganglior.crossnight aggregate needs three nights, so with two it is null. */
  /* A user who asked for the scrub gets a scrubbed file or no file, never the full one. */
  function scrubReady() {
    if (!window._cpapScrub || typeof global.dexScrubExport === 'function') return true;
    setStatus('Export refused: the scrub for sharing did not load.', 'error');
    return false;
  }

  function exportNight() {
    // SELF-INGEST review-mode RE-EXPORT: re-emit the LOADED export stamped schema.derivedFrom (the
    // original build's identity) — NEVER GangliorProvenance.stamp() over it — with optional scrub.
    if (window._cpapReview) {
      var rv = window._cpapReview;
      var env = JSON.parse(JSON.stringify(rv.raw || {}));
      env.schema = env.schema || {};
      env.schema.derivedFrom = {
        buildHash: (rv.provenance && rv.provenance.buildHash) || (rv.derivedFrom && rv.derivedFrom.buildHash) || null,
        generated: (rv.provenance && rv.provenance.generated) || rv.generated || null,
        via: 'CPAPDex review-mode re-export'
      };
      if (!scrubReady()) return;
      var outEnv = window._cpapScrub ? global.dexScrubExport(env) : env;
      var t0R =
        outEnv.recording && outEnv.recording.startEpochMs != null
          ? outEnv.recording.startEpochMs
          : rv.elements && rv.elements[0] && rv.elements[0].recording
            ? rv.elements[0].recording.startEpochMs
            : null;
      var fnameR = exportName({ node: 'CPAPDex', t0Ms: t0R, kind: rv.multiNight ? 'series' : 'ganglior', ext: 'json' });
      var blobR = new Blob([JSON.stringify(outEnv, null, 2)], { type: 'application/json;charset=utf-8' });
      var urlR = URL.createObjectURL(blobR);
      var aR = document.createElement('a');
      aR.href = urlR;
      aR.download = fnameR;
      document.body.appendChild(aR);
      aR.click();
      document.body.removeChild(aR);
      setTimeout(function () {
        URL.revokeObjectURL(urlR);
      }, 1000);
      return;
    }
    if (!LOADED_NIGHTS.length || !global.CpapFusion || !mayExport()) return;
    var payload, fname;
    if (LOADED_NIGHTS.length >= 2) {
      var chrono = LOADED_NIGHTS.slice().sort(_cpByStamp('t0Ms'));
      // CPAPDEX-PHASE9-FOLLOWUPS-IV §2: the multi-night envelope is now the shared
      // CpapFusion.cpapBuildMultiNightExport (lifted beside cpapBuildExport) so the gate
      // exercises the SAME builder the app runs (the -III in-test reconstruction + 4-assert
      // source-pin is retired). With two nights it writes `crossNight: null`: a trend needs three.
      payload = global.CpapFusion.cpapBuildMultiNightExport(chrono, Date.now() - new Date().getTimezoneOffset() * 60000);
      // EXPORT-HYGIENE §2: name through the shared exportName() (the cpapdex- D.fmtDate stamp was already
      // recording-anchored/Clock-Contract-clean — this is vocab + single-source adoption). series + span.
      fname = exportName({
        node: 'CPAPDex',
        t0Ms: chrono[0] && chrono[0].t0Ms,
        kind: 'series',
        ext: 'json',
        spanDays: _cpSpanDays(chrono)
      });
    } else {
      payload = global.CpapFusion.cpapBuildExport(CURRENT);
      // single-night cpapBuildExport IS the ganglior node-export (the fusion currency) → kind 'ganglior'.
      fname = exportName({ node: 'CPAPDex', t0Ms: CURRENT ? CURRENT.t0Ms : null, kind: 'ganglior', ext: 'json' });
    }
    // SELF-INGEST §5 — optional "scrub for sharing" (default ON): strip device serial / filename / input
    // sha256 while keeping the clinical summary + a coarse build stamp. OFF → byte-identical to before.
    if (!scrubReady()) return;
    var outPayload = window._cpapScrub ? global.dexScrubExport(payload) : payload;
    var blob = new Blob([JSON.stringify(outPayload, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  /* ── CSV toolkit ── missing(null/undefined/NaN/±Inf)→blank · real 0 preserved · RFC-4180 + Excel-safe. */
  function csvCell(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    v = String(v);
    if (v && '=+-@\t\r'.indexOf(v[0]) !== -1) v = '\t' + v;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function csvDoc(rows) {
    return (
      '\uFEFF' +
      rows
        .map(function (r) {
          return r.map(csvCell).join(',');
        })
        .join('\r\n') +
      '\r\n'
    );
  }

  /* CSV export: one flat row per loaded night (longitudinal summary, chrono order).
   Dates via CpapDsp.fmt* (Clock Contract); every cell via csvCell so an un-computed
   metric is blank, never a fabricated 0. Oximetry columns hold the night value that the page shows:
   the session's own with one oximeter session, and the pooled one of CpapFusion with more. A cell
   with no value stays blank, and the last column names the reason. */
  /* ∅ CTH-1 (Tern batch 248 F1) — `night.therapyHours` SUMS the sessions' wall spans, so the
     mask-off time inside a session is in it. The header printed it as "h therapy" and the CSV
     wrote it under "Therapy h": a night that recorded 2.0 h with the mask on for 1.0 h read as
     2.0 h of therapy. The span keeps its figure under a RECORDED label, and the mask-on figure is
     `metrics.usageHours`, the pooled figure the usage tile already draws. An unmeasured mask-on
     figure prints no number: the header names the reason, and the CSV leaves the cell empty beside
     a reason cell. */
  function _cpFin(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function nightMaskOn(n) {
    var m = n && n.metrics;
    if (m && _cpFin(m.usageHours)) return { hours: m.usageHours, reason: null };
    return { hours: null, reason: !m ? 'no-night-metrics' : m.usageReason ? String(m.usageReason) : 'unstated' };
  }
  /* The hours clause of the night header. `opts.badge` is the evidence disc of the mask-on figure
     and `opts.reasonText` turns a reason token into words; both are optional, so the clause is a
     pure function of the night. The result is HTML: every non-literal part is a number or escaped. */
  function nightHoursLine(n, opts) {
    var o = opts || {},
      on = nightMaskOn(n),
      rec = n && _cpFin(n.therapyHours) ? n.therapyHours + ' h recorded' : 'recorded span unknown',
      why = on.hours == null ? (typeof o.reasonText === 'function' ? o.reasonText(on.reason) : on.reason) : null;
    return rec + ' · ' + (on.hours != null ? (o.badge || '') + +on.hours.toFixed(2) + ' h mask on' : 'mask-on hours not measured (' + _cpEsc(why) + ')');
  }
  function _cpEsc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  /* The four oximetry cells of one night, with the digits of the page. `lanes` is not empty. */
  function nightOxiCells(n, lanes, F, R) {
    var one = lanes.length === 1 ? lanes[0] : null,
      cross = one ? null : F.cpapCrossMetrics(n),
      pool = one ? null : F.poolSpo2(n.sessions);
    function shown(id, v, dec) {
      return _cpFin(v) ? +R.fmtBand(id, v, dec) : null;
    }
    return [one ? one.odi : cross.odi, one ? one.t90Pct : cross.t90, shown('spo2Nadir', one ? one.spo2Nadir : pool.nadir.v, 0), shown('spo2Mean', one ? one.spo2Mean : pool.mean.v, 1)];
  }
  /* The rows of the summary CSV, header row first. Pure, so the test reads the rows the file gets.
     `F` is CpapFusion and `R` is CpapRegistry; only a night with oximetry needs them. */
  function summaryCsvRows(nights, fmtDate, F, R) {
    var head = [
      'Date',
      'Recorded h',
      'Mask-on h',
      'Mask-on h absent reason',
      'Sessions',
      'Residual AHI (/hr)',
      'AHI events off the mask',
      'RERA off the mask',
      'Obstructive (/hr)',
      'Central (/hr)',
      'Median Pressure (cmH2O)',
      'P95 Pressure (cmH2O)',
      'Large Leak (%)',
      'Median Leak (L/min)',
      'ODI (/hr)',
      'T90 (%)',
      'SpO2 Nadir (%)',
      'SpO2 Mean (%)',
      'SpO2 absent reason'
    ];
    var rows = [head];
    (nights || []).forEach(function (n) {
      var nm = n.metrics || {};
      var lanes = (n.sessions || [])
        .filter(function (s) {
          return s.oximetry && s.oximetry.available;
        })
        .map(function (s) {
          return s.oximetry;
        });
      var oxi = lanes.length ? nightOxiCells(n, lanes, F, R) : [null, null, null, null];
      var oWhy = [];
      if (lanes.length) {
        /* The same count as the pool of `cpapCrossMetrics`: a session with a count and a span. */
        var noOdi = lanes.filter(function (o) {
          return !(o.desatCount != null && o.analyzedHours > 0);
        });
        noOdi.forEach(function (o) {
          if (o.odiReason && oWhy.indexOf(o.odiReason) < 0) oWhy.push(o.odiReason);
        });
        if (oxi[0] != null && lanes.length > 1 && noOdi.length) oWhy = ['ODI from ' + (lanes.length - noOdi.length) + ' of ' + lanes.length + ' sessions: ' + (oWhy.join(', ') || 'unstated')];
      } else
        (n.sessions || []).forEach(function (s) {
          var w = (s.oximetry && s.oximetry.reason) || 'no-oximetry-lane';
          if (oWhy.indexOf(w) < 0) oWhy.push(w);
        });
      var on = nightMaskOn(n);
      rows.push([
        fmtDate ? fmtDate(n.t0Ms) : '',
        n.therapyHours,
        on.hours,
        on.reason,
        n.nSessions,
        nm.residualAHI,
        nm.nAhiOffMaskOn,
        nm.nReraOffMaskOn,
        nm.obstructiveIndex,
        nm.centralIndex,
        nm.medianPressure,
        nm.p95Pressure,
        nm.largeLeakPct,
        nm.medianLeak,
        oxi[0],
        oxi[1],
        oxi[2],
        oxi[3],
        oWhy.join('; ') || null
      ]);
    });
    return rows;
  }
  /* CTH-1 END */
  function exportCSV() {
    if (window._cpapReview) return; // the loaded export is on the page, not these nights
    if (!mayExport()) return;
    var nights = (LOADED_NIGHTS || []).slice().sort(_cpByStamp('t0Ms'));
    if (!nights.length) return;
    var D = CpapDsp;
    var rows = summaryCsvRows(
      nights,
      D
        ? function (t) {
            return D.fmtDate(t);
          }
        : null,
      global.CpapFusion,
      global.CpapRegistry
    );
    var blob = new Blob([csvDoc(rows)], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = exportName({
      node: 'CPAPDex',
      t0Ms: nights[0] && nights[0].t0Ms,
      kind: 'summary',
      ext: 'csv',
      spanDays: _cpSpanDays(nights)
    });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  /* wire DOM once */
  function init() {
    var zone = $('dropZone'),
      input = $('fileInput');
    if (zone) {
      zone.addEventListener('click', function (e) {
        if (e.target.closest('button, a, label')) return;
        if (input) input.click();
      });
      ['dragover', 'dragenter'].forEach(function (ev) {
        zone.addEventListener(ev, function (e) {
          e.preventDefault();
          zone.classList.add('drag');
        });
      });
      ['dragleave', 'dragend'].forEach(function (ev) {
        zone.addEventListener(ev, function (e) {
          e.preventDefault();
          if (e.target === zone) zone.classList.remove('drag');
        });
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        zone.classList.remove('drag');
        if (e.dataTransfer && e.dataTransfer.files) handleFileList(e.dataTransfer.files);
      });
    }
    if (input)
      input.addEventListener('change', function () {
        if (input.files) handleFileList(input.files);
      });
    var demo = $('demoBtn');
    if (demo)
      demo.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        loadDemo();
      });
    var cmpBtn = $('compareBtn'),
      cmpInput = $('compareInput');
    if (cmpBtn && cmpInput) {
      cmpBtn.addEventListener('click', function (e) {
        e.preventDefault();
        cmpInput.click();
      });
      cmpInput.addEventListener('change', function () {
        if (cmpInput.files) compareLiveCapture(cmpInput.files);
        cmpInput.value = ''; // allow re-selecting the same file
      });
    }
    var ex = $('exportBtn');
    if (ex) ex.addEventListener('click', exportNight);
    var bj = $('btnJSON');
    if (bj) bj.addEventListener('click', exportNight);
    var bc = $('btnCSV');
    if (bc) bc.addEventListener('click', exportCSV); // per-night summary table
    // "+ Add nights" — append more file-sets WITHOUT clearing the loaded history
    var addBtn = $('addNightsBtn');
    if (addBtn)
      addBtn.addEventListener('click', function () {
        if (input) {
          input.value = '';
          input.click();
        }
      });
    // "New" — clear all loaded nights and return to the drop zone
    var again = $('newSetBtn');
    if (again)
      again.addEventListener('click', function () {
        clearLoaded();
        if (global.CpapCoimport) global.CpapCoimport.reset();
        window._cpapReview = null;
        try {
          document.body.classList.remove('cpap-review');
        } catch (_r) {} // SELF-INGEST: exit review
        if (window.CpapNight) window.CpapNight.clear();
        ['results', 'nightHeader', 'comparatorHost'].forEach(function (id) {
          var host = $(id);
          if (host) host.textContent = '';
        });
        var rv = $('resultsView');
        if (rv) rv.style.display = 'none';
        var eb = $('exportBar');
        if (eb) eb.classList.remove('show');
        if (input) input.value = '';
        setStatus(); // the last message described nights that are no longer loaded
      });
    // SELF-INGEST §5 — inject the "scrub for sharing" toggle into the export bar (default ON). JS-injected
    // so the .src.html shell (and thus buildHash) stays put; read at export time via window._cpapScrub.
    (function wireScrub() {
      if (CpapRender && CpapRender.injectSelfIngestCSS)
        try {
          CpapRender.injectSelfIngestCSS();
        } catch (_c) {}
      var bar = $('exportBar');
      if (!bar || bar.querySelector('.eb-scrub')) return;
      var lbl = document.createElement('label');
      lbl.className = 'eb-scrub';
      lbl.title = 'Removes the device serial, the file names and the input hash. A CPAPDex export holds no age, sex or weight.';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!window._cpapScrub; // the box states the live default, it does not set one
      cb.addEventListener('change', function () {
        window._cpapScrub = !!cb.checked;
      });
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(' scrub for sharing'));
      bar.appendChild(lbl);
    })();
    // shared depth selector
    if (global.MetricRegistry)
      try {
        global.MetricRegistry.mountDepthSelector($('modeBar'));
      } catch {}
    /* The older cards sit in closed parts. `toggle` does not bubble, so the listener captures it. */
    var res = $('results');
    if (res)
      res.addEventListener(
        'toggle',
        function (e) {
          if (e.target.open) drawOlderCharts(e.target);
        },
        true
      );
    var tb = $('themeBtn');
    if (tb)
      tb.addEventListener('click', function () {
        tb.textContent = document.body.classList.toggle('light') ? 'Dark' : 'Light';
        if (res) drawOlderCharts(res);
      });
    // The print opens each closed part in the light colors, and a closed part held no drawn chart.
    // The shell sends `dx-ink` when the colors of the paper, or of the screen after it, stand. A lent card stands outside `res` then.
    window.addEventListener('dx-ink', function () {
      drawOlderCharts(document.body);
    });
    if (location.hash === '#demo') setTimeout(loadDemo, 200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  global.CpapApp = {
    nightHoursLine: nightHoursLine,
    summaryCsvRows: summaryCsvRows,
    groupEdfFiles: groupEdfFiles,
    keepFile: keepFile,
    keepFiles: keepFiles,
    buildNights: buildNights,
    longestOverlap: longestOverlap,
    clearLoaded: clearLoaded,
    renderResults: renderResults,
    renderReview: renderReview,
    handleFileList: handleFileList,
    loadDemo: loadDemo,
    exportNight: exportNight,
    nights: function () {
      return LOADED_NIGHTS;
    },
    current: function () {
      return CURRENT;
    },
    review: function () {
      return window._cpapReview || null;
    }
  };
})(window);

/* ── PDF/print: render a clean, light, chrome-free page. Leverages the shipped
   light theme (a user-facing feature) + a print-only stylesheet. JS-injected so
   the .src.html skeleton — and thus buildHash + provenance fixtures — stays put.
   Mirrored verbatim across nodes (like the Clock Contract). ── */
(function () {
  if (window.__dexPrintWired) return;
  window.__dexPrintWired = true;
  var st = document.createElement('style');
  st.textContent =
    '@media print{' +
    '@page{margin:12mm}' +
    'html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact;background:#fff!important;color:#0a0e12!important}' +
    '.sidebar,#exportBar,#exportBar.show,#backToTop,#themeToggle,#themeToggleBtn,.theme-toggle,#themeBtn,.mob-bar,#mobBar,.mobile-nav,.mobile-sticky-header,.mode-bar{display:none!important}' +
    '.app-shell{grid-template-columns:1fr!important}' +
    '.main-wrap,.content,.main,main,.app-main,.main-content{margin-left:0!important;max-width:100%!important}' +
    '.kpi,.metric,.chart-wrap,.chart-card,canvas,svg,figure,tr,td,th{break-inside:avoid}' +
    'table{break-inside:auto}thead{display:table-header-group}tfoot{display:table-footer-group}' +
    '}';
  (document.head || document.documentElement).appendChild(st);
  var _added = false;
  function pre() {
    _added = !document.body.classList.contains('light');
    if (_added) document.body.classList.add('light');
  }
  function post() {
    if (_added) {
      document.body.classList.remove('light');
      _added = false;
    }
  }
  window.addEventListener('beforeprint', pre);
  window.addEventListener('afterprint', post);
  if (window.matchMedia) {
    try {
      window.matchMedia('print').addEventListener('change', function (e) {
        e.matches ? pre() : post();
      });
    } catch (_) {}
  }
})();
