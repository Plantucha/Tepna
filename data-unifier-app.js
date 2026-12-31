/*
 * data-unifier-app.js — Tepna universal ingest front-door (UNBUNDLED tool)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * The adapter registry given a drop-zone UI (brief §2.5). Drop any vendor's
 * file → run every registered detect() → route to the best adapter → show the
 * normalized SignalFrame summary + usable/reason → optionally emit a schema-
 * valid ganglior.node-export the Integrator ingests.
 *
 * ✅ §3 CO-LOAD (SIGNAL-ADAPTER-FOLLOWUPS): the migrated DSPs ship a NAMESPACED
 * build, so this page sets window.__DEX_NAMESPACED__=true and co-loads pulsedex/
 * oxydex/hrvdex-dsp.js in ONE realm (no isolation iframe) — each exposes only
 * PulseDex/OxyDex/HRVDex, no bare-global collision. The host shim + the RR/SpO₂/HRV
 * → ganglior.node-export emit live in the SHARED signal-orchestrate.js, so OverDex
 * (Phase 10) reuses the same engine — NOT a second copy (§1). This file is the UI.
 *
 * ROUTER NOTE: the routing core (detect → best/ambiguous/unknown) lives in
 * SignalAdapters.route(); the per-signal compute orchestration lives in
 * SignalOrchestrate (emitNodeExport dispatch). Both are UI-free and reused by OverDex.
 * ──────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  var ORCH = window.SignalOrchestrate;
  function pulseHost() {
    return ORCH.pulseHost();
  }
  // Emit through the shared signalType-dispatched entry (SIGNAL-ADAPTER-FOLLOWUPS-II §4),
  // then stamp this surface's `via`. ONE call site for every signal — no per-signal switch.
  function emitNodeExport(frame) {
    var e = ORCH.emitNodeExport(frame);
    if (e && e.schema && e.schema.ingest) e.schema.ingest.via = 'Data Unifier';
    return e;
  }

  // ── file reading ───────────────────────────────────────────────────────────
  function readText(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        resolve(String(r.result || ''));
      };
      r.onerror = function () {
        reject(r.error || new Error('read error'));
      };
      r.readAsText(file);
    });
  }

  // ── ganglior.node-export emit lives in the shared SignalOrchestrate module
  //    (emitNodeExport, signalType-dispatched) — runs each node's public compute(),
  //    not just its parser. Reused verbatim by OverDex, not a second copy.

  // ── routing one file ────────────────────────────────────────────────────────
  function head(text) {
    return (text || '').slice(0, 2048);
  }

  function processOne(file, text, wins, entries, pick) {
    var REG = window.SignalAdapters,
      SF = window.SignalFrame,
      ORCH = window.SignalOrchestrate;
    var r = REG.route({ name: file.name }, head(text));
    if (r.reason === 'json-text')
      return { file: file, route: r, frame: null, valid: null, note: 'this is JSON text, and this page reads the files of sensors — open a node-export in the Integrator or in OverDex' };
    if (r.reason === 'tepna-summary-table') return { file: file, route: r, frame: null, valid: null, note: 'this is a summary table that a Tepna node wrote — it holds results, not sensor samples' };
    if (r.unknown || !r.best) {
      return { file: file, route: r, frame: null, valid: null, note: 'no file type fits this file — set aside, never guessed' };
    }
    wins = wins || {};
    /* AN AMBIGUOUS FILE IS READ BY THE ADAPTER THE READER PICKS, OR BY NONE. The router names a
       best candidate for each file, and this function ran it while the card said "confirm" beside
       a live export button: the export of a guess, under the first vendor name. The file now
       waits. `pick` is one entry of `route.candidates`, given by the control on the card, and the
       text stays on the result so that the pick can run without a second drop. */
    var held = r.ambiguous ? { text: text, entries: entries } : null;
    if (held && !pick)
      return {
        file: file,
        route: r,
        frame: null,
        valid: null,
        wins: wins,
        src: held,
        picked: null,
        note: 'this file is not read yet — pick the file type below'
      };
    var use = held ? pick : r.best;
    var ctx = { files: [file.name] };
    if (use.signalType === 'rr' && wins.rr) ctx.parseRRInput = wins.rr.parseRRInput;
    if (use.signalType === 'spo2' && wins.spo2) ctx.parseCSV = wins.spo2.parseCSV;
    if (use.signalType === 'hrv' && wins.hrv && wins.hrv.HRVDex) ctx.parseRows = wins.hrv.HRVDex.parseRows;
    // companion-bundle ingest (ECG/PPG are multi-file): pair the matched device sidecars by filename
    // stamp across the whole drop, so the adapter attaches deviceRR/HR/ACC (ECG) or acc/gyro/magn/PPI
    // (PPG) to the frame → compute() gains posture + device cross-checks (HANDOFF §2(b)).
    /* THE LANE LIST IS THE BUG SURFACE, so it is read from the ONE table rather than repeated: a
       type present in `_COMPANION_KINDS` and absent from this condition pairs nothing, silently, in
       this host only — and the two hosts would then disagree about the same drop. `spo2` joining
       (the O2Ring waveform's 1 Hz calibration partner) is what made that concrete. */
    if (ORCH && typeof ORCH.pairCompanions === 'function' && typeof ORCH.companionKinds === 'function' && ORCH.companionKinds(use.signalType).length) {
      var comps = ORCH.pairCompanions(use.signalType, file.name, entries || []);
      if (comps) ctx.companions = comps;
    }
    var frame = REG.runAdapter(use.adapter, text, ctx);
    var valid = SF.validateFrame(frame);
    var out = { file: file, route: r, frame: frame, valid: valid, wins: wins };
    if (held) {
      out.src = held;
      out.picked = pick;
    }
    return out;
  }

  /* One click, one sentence. A click with no export has three causes, and the page said "no emitter" for each:
       · the node read the file and refused it — its own reason goes on the card;
       · the node gave nothing and no reason — the card says that, and does not guess;
       · the analysis stopped with an error — its message goes on the card (the click was silent).
     A refusal object is never `exp`, so it never reaches a download. */
  function emitOutcome(frame) {
    var st = frame.signalType,
      exp;
    try {
      exp = emitNodeExport(frame);
    } catch (e) {
      return { exp: null, note: 'no export: ' + (_hostFail[st] ? 'the ' + st + ' parser host did not boot: ' + _hostFail[st] : 'the ' + st + ' analysis stopped: ' + ((e && e.message) || e)) };
    }
    if (exp && exp.refused !== true) return { exp: exp, note: 'Saved. Open the file in the Integrator.' };
    var why = exp || window.SignalOrchestrate.exportRefusal(frame);
    return {
      exp: null,
      note: why ? 'no export: the ' + st + ' analysis refused this file: ' + (why.detail || why.reason) : 'no export: the ' + st + ' analysis read this file and gave no result and no reason'
    };
  }

  // ── rendering ───────────────────────────────────────────────────────────────
  var resultsEl, dropEl, emptyEl;
  var _lastExports = [];
  /* §∅ · THE REASON A HOST DID NOT BOOT IS THE ONLY REASON THE READER CAN BE GIVEN. `bootHosts`
     answers one entry per emittable type, and the drop loop used to read the rr entry alone: a
     failed `spo2`, `hrv`, `ecg`, `ppg`, `cgm` or `cpap` host left its error in a local map that
     nothing opened, and the card for that drop showed either a dead button or a foot naming the
     signal type as the cause — which the page itself contradicts, since it holds a compute path
     for the type. The map now lives beside the cards that must name it. */
  var _hostFail = {};

  function pillClass(res) {
    if (res.skipped) return 'aside'; // the choice of the reader is not a failure
    if (isWaiting(res)) return 'warn'; // it waits for the reader; it did not fail
    if (!res.frame) return 'unknown';
    if (res.frame.usable && res.valid.ok) return res.frame.t0Ms == null ? 'warn' : 'ok';
    return res.valid.ok ? 'warn' : 'bad';
  }

  /* Delegates to THE canonical suite escaper (dex-escape.js, loaded before this file in
     Data Unifier.src.html and inlined before it in the bundle). The local body escaped `& < >`
     and left `"` and `'` alone. All 14 call sites in this file write element bodies, so the
     escape was LATENT; the delegation removes the class and keeps one escaper in the suite. */
  function esc(s) {
    return escapeHTML(s);
  }
  /* The results of a saved export, for the details of its card. They are the numbers of the shared
     `nodeExportSummary`, which gives one line of text and has no place for an evidence mark. This page
     does not carry the registries, so `key` names the entry that gives each grade and a test compares
     the two. A count of events with no entry of its own is a rule of thumb: a rule of the node finds
     each event. */
  function savedRows(exp, fileName) {
    var node = exp.schema && exp.schema.node,
      rec = exp.recording || {},
      nights = Array.isArray(exp.nights) ? exp.nights : [],
      rows = [],
      add = function (label, value, grade, key, note) {
        rows.push({ label: label, value: value == null ? null : value, grade: grade, key: key || null, note: note || '' });
      },
      events = function (label, grade, key) {
        add(label, Array.isArray(exp.ganglior_events) ? exp.ganglior_events.length : null, grade || 'heuristic', key);
      };
    if (nights.length > 1) add('night shown', '1 of ' + nights.length, null);
    if (node === 'CPAPDex' && nights[0])
      return rows.concat(savedRows({ schema: exp.schema, ganglior_events: nights[0].ganglior_events, recording: nights[0].recording, metrics: nights[0].metrics }, fileName));
    var time = exp.hrv && exp.hrv.time;
    /* PulseDex, ECGDex and PpgDex. The registries of the three give the rMSSD one grade each. */
    var beats = function () {
      /* A PPI file holds the intervals of a pulse sensor. PPI must be a word of its own in the name:
         "Mississippi_RR.txt" is no pulse file. The warning has the words of PpgDex. */
      var pulse = node === 'PpgDex' || /(^|[^a-z])PPI([^a-z]|$)/i.test(fileName || '');
      add(
        'rMSSD, ms',
        time && time.rmssd,
        'validated',
        node + '.rmssd',
        pulse ? 'A pulse sensor can read rMSSD too high, most of all when the true value is low. For a reliable value, use a chest strap.' : ''
      );
    };
    if (node === 'PulseDex') {
      events('events');
      beats();
    } else if (node === 'OxyDex') {
      var n = nights[0] || {};
      add('ODI 4 %, per hour', n.odi4 && n.odi4.rate, 'validated', 'OxyDex.odi4');
      add('lowest SpO₂, %', n.stats && n.stats.minSpo2, 'measured', 'OxyDex.minSpo2');
    } else if (node === 'HRVDex') {
      events('events');
      add('measurements', rec.measurements, 'measured');
    } else if (node === 'GlucoDex') {
      events('glucose events');
      add('readings', exp.glucose && exp.glucose.nMeasured, 'measured');
    } else if (node === 'MotionDex') {
      events('posture changes', 'experimental', 'MotionDex.events');
    } else if (node === 'CPAPDex') {
      events('events');
      add('residual AHI, per hour', exp.metrics && exp.metrics.residualAHI, 'measured', 'CPAPDex.residualAHI');
      add('sessions', rec.sessionCount != null ? rec.sessionCount : Array.isArray(rec.sessions) ? rec.sessions.length : null, 'measured');
    } else {
      events('events');
      if (time) beats();
      if (exp.sleep && !exp.sleep.suppressed && exp.sleep.stagesReason) add('sleep stages', 'not scored: ' + exp.sleep.stagesReason, null);
    }
    return rows;
  }
  function savedHTML(rows) {
    return (
      '<div class="prov du-saved">Results in the saved file</div>' +
      rows
        .map(function (r) {
          return (
            '<div class="kv"><span>' +
            r.label +
            (r.grade ? ' <span class="ev ev-' + r.grade + '"></span>' : '') +
            '</span><b>' +
            (r.value == null ? '<i class="muted">— not in the export</i>' : esc(String(r.value))) +
            '</b></div>' +
            (r.note ? '<div class="prov">' + r.note + '</div>' : '')
          );
        })
        .join('')
    );
  }
  function fmtClock(ms) {
    if (ms == null) return '—';
    var d = new Date(ms),
      p = function (n) {
        return (n < 10 ? '0' : '') + n;
      };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  /* The plain name of a signal. A type with no name here shows its own code. */
  var SIGNAL_NAME = {
    rr: 'beat intervals',
    hr: 'heart rate',
    hrv: 'heart rate variability',
    ecg: 'ECG',
    ppg: 'pulse wave',
    spo2: 'blood oxygen',
    cgm: 'glucose',
    cpap: 'CPAP',
    acc: 'movement',
    sleepstage: 'sleep stages'
  };
  function signalName(type) {
    return SIGNAL_NAME[type] || type;
  }

  /* The word at the top of a card. It says the same as the color of the card. */
  function verdictWord(res, canEmit) {
    if (isWaiting(res)) return 'Pick the file type';
    if (res.skipped) return 'Set aside';
    if (!res.frame) return 'Not read';
    if (!res.frame.usable) return 'Read, but not usable';
    if (!res.valid.ok) return 'Read, but a check failed';
    if (!canEmit) return 'Read, with no export here';
    /* The export of such a file has no start, and the Integrator cannot place it on a clock. */
    return res.frame.t0Ms == null ? 'Ready, but with no start time' : 'Ready for the Integrator';
  }

  /* The claims on one file, best first, with one mark for the match values. The pick list shows the same four. */
  function claimLine(all) {
    var shown = all.slice(0, 4).map(function (c) {
      return esc(c.vendor || 'maker not stated') + ' (' + c.confidence.toFixed(2) + ')';
    });
    var last = shown.pop();
    return (
      (all.length > 4 ? 'More than four file types fit. The best four: ' : ['One file type fits: ', 'Two file types fit: ', 'Three file types fit: ', 'Four file types fit: '][shown.length]) +
      (shown.length ? shown.join(', ') + ' or ' : '') +
      last +
      ' <span class="ev ev-heuristic"></span>.'
    );
  }

  /* One number of a card, with its evidence mark. An absent value is a dash and its
     reason. The mark stays, because it grades the metric and not the value (#11508). */
  function numTile(name, grade, value, sub) {
    return (
      '<div class="ov-tile"><div class="ov-tb"><div class="ov-tl">' +
      name +
      ' <span class="ev ev-' +
      grade +
      '"></span>' +
      '</div><div class="ov-tv">' +
      (value == null ? '—' : value) +
      '</div><div class="ov-ts">' +
      sub +
      '</div></div></div>'
    );
  }

  function renderResult(res, idx) {
    var f = res.frame,
      r = res.route;
    var card = document.createElement('div');
    card.className = 'rescard ' + pillClass(res);

    /* The route line names the adapter that READ the file. For an ambiguous file that is the pick
       of the reader, and before the pick it is no adapter: the line then lists each claim. */
    var best = r.ambiguous ? res.picked : r.best;
    var routeLine = best
      ? '<span class="vendor">' +
        esc(best.vendor || 'maker not stated') +
        '</span> <span class="muted">·</span> ' +
        '<span class="sig">' +
        esc(signalName(best.signalType)) +
        '</span>' +
        (r.ambiguous ? ' <span class="amb">picked by the reader</span>' : '')
      : r.ambiguous
        ? '<span class="amb">⚠ ' + (res.skipped ? 'Set aside. ' : '') + claimLine(r.candidates) + (res.skipped ? '' : ' Pick one.') + '</span>'
        : '<span class="amb">unrecognized</span>';

    var body = '',
      nums = '',
      reasons = '';
    if (f) {
      /* ∅ Tern batch 157 S4 — AN ABSENT PAYLOAD IS NOT A COUNT OF ZERO. `toSignalFrame` stores
         `null` whenever the adapter sent no array at all (SF-1 F1 stores null for any other shape
         too), and this row printed that null as `0`, in the same row a parsed file with no data
         row earns. The two are different facts: one file was never read into a payload, the other
         was read and held nothing. The row now prints a dash, the way the `t0Ms` row below does,
         and the reason the card already shows names the cause. A parsed-but-empty payload keeps
         its measured 0. */
      var payload = f.kind === 'intervals' ? f.intervals : f.samples;
      var n = payload ? payload.length : null;
      var unit = window.SignalSpec.unitOf(f.signalType);
      var kept = f.counts ? f.counts.nUsable : null,
        count = function (v) {
          return v == null ? 'an unknown number of' : v.toLocaleString('en-US');
        };
      nums =
        '<div class="du-nums">' +
        numTile(f.kind === 'intervals' ? 'Intervals' : 'Samples', 'measured', n == null ? null : n.toLocaleString('en-US'), n == null ? 'the file gave no list of values' : 'in this file') +
        numTile('Usable', 'measured', kept == null ? null : count(kept), kept == null ? 'this file type gives no count' : 'of ' + count(f.counts.nRaw) + ' values in the file') +
        numTile('Starts', 'measured', f.t0Ms == null ? null : fmtClock(f.t0Ms), f.t0Ms == null ? 'no readable time stamp in the file' : 'clock of the recording') +
        numTile('Match', 'heuristic', best ? best.confidence.toFixed(2) : null, 'how well the name and the first lines fit this file type, 0 to 1') +
        '</div>';
      body += '<div class="kv"><span>signal</span><b>' + esc(f.signalType) + ' / ' + esc(f.kind) + '</b></div>';
      body += '<div class="kv"><span>' + (f.kind === 'intervals' ? 'intervals' : 'samples') + '</span><b>' + (n == null ? '<i class="muted">— no payload</i>' : n) + '</b></div>';
      /* THE UNIT IS THE UNIT OF ONE VALUE, NOT OF THE COUNT. The row above printed `300 ms` for 300
         intervals and `600 %` for 600 samples, which reads as a duration and a share. The count now
         stands alone and the unit has its own row. A type that declares no unit prints `null`. */
      body += '<div class="kv"><span>unit of each value</span><b>' + (unit ? esc(unit) : '<i class="muted">null — none declared</i>') + '</b></div>';
      /* Tern batch 88 L1 — THE SURVIVORS ALONE DO NOT SAY WHAT THE PARSER REMOVED. The row above
         is `nUsable`, so 300 clean intervals and 300 kept out of 3000 read the same. The counts
         the parser reported travel on the frame, so the card states all three beside the payload.
         A count the parser did not report prints `null`, never 0 (§∅), and a blocked count above
         zero marks the row. */
      if (f.counts) {
        var cTerm = function (key, label) {
          return label + ' ' + (f.counts[key] == null ? '<i class="muted">null</i>' : f.counts[key]);
        };
        body +=
          '<div class="kv"><span>parser counts</span><b class="' +
          (f.counts.nBlocked ? 'bad' : '') +
          '">' +
          [cTerm('nRaw', 'raw'), cTerm('nUsable', 'usable'), cTerm('nBlocked', 'blocked')].join(' <span class="muted">·</span> ') +
          '</b></div>';
      }
      body += '<div class="kv"><span>t0Ms (floating)</span><b>' + (f.t0Ms == null ? '<i class="muted">null — no stamp</i>' : fmtClock(f.t0Ms)) + '</b></div>';
      body += '<div class="kv"><span>offsetMin</span><b>' + (f.offsetMin == null ? 'null' : f.offsetMin) + '</b></div>';
      body += '<div class="kv"><span>usable</span><b class="' + (f.usable ? 'good' : 'bad') + '">' + f.usable + '</b></div>';
      if (!f.usable && f.reason) reasons += '<div class="reason">' + esc(f.reason) + '</div>';
      body += '<div class="kv"><span>validateFrame</span><b class="' + (res.valid.ok ? 'good' : 'bad') + '">' + (res.valid.ok ? 'ok' : res.valid.errors.join('; ')) + '</b></div>';
      if (f.provenance.warnings && f.provenance.warnings.length) reasons += '<div class="reason">' + esc(f.provenance.warnings.join(' · ')) + '</div>';
      body += '<div class="prov">adapter <code>' + esc(f.provenance.adapter) + '</code> · kernel <code>' + esc(f.provenance.kernelHash || '—') + '</code></div>';
    } else {
      reasons += '<div class="reason">' + esc(res.note || 'unrecognized file') + '</div>';
    }

    var canEmit = f && f.usable && res.valid.ok && !!(window.SignalOrchestrate && window.SignalOrchestrate.canEmit(f.signalType));
    if (canEmit && f.t0Ms == null) reasons += '<div class="reason">The Integrator reads it, but cannot place it beside other recordings.</div>';
    /* Tern batch 88 L3 — A CARD WITH NO FOOT EXPLAINS NOTHING. Three adapters route a file the
       orchestrator cannot emit, so the frame reads usable and valid and the export button simply
       never appears. The reader cannot tell that card from a page that failed to draw its button.
       The foot now names the one thing that is missing, and the type it is missing for. */
    var noComputePath = !!(f && f.usable && res.valid && res.valid.ok && !canEmit);
    /* The foot used to read "no compute path for signalType X" for a host that failed to LOAD.
       The page has a compute path for that type, and `_hostFail` holds the reason it has no host
       for it, so the two causes now read apart. */
    var hostWhy = f && noComputePath ? _hostFail[f.signalType] : null;
    card.innerHTML =
      '<div class="reshead"><span class="fname">' +
      esc(res.file.name) +
      '</span><span class="verdict">' +
      verdictWord(res, canEmit) +
      '</span><span class="route">' +
      routeLine +
      '</span></div>' +
      '<div class="resbody">' +
      nums +
      reasons +
      (body ? '<details class="acc-details du-more"><summary>All details of the file</summary><div class="du-rows">' + body + (res.saved ? savedHTML(res.saved) : '') + '</div></details>' : '') +
      '</div>' +
      (r.ambiguous ? '<div class="resfoot">' + ambiguousControl(res, idx) + '</div>' : '') +
      (canEmit
        ? '<div class="resfoot"><button class="emit" data-idx="' +
          idx +
          '">Save for the Integrator</button><span class="emitnote">' +
          (res.saved ? 'Saved. Open the file in the Integrator.' : '') +
          '</span></div>'
        : noComputePath
          ? '<div class="resfoot"><span class="emitnote">' +
            (hostWhy ? 'the ' + esc(f.signalType) + ' parser host did not boot: ' + esc(String(hostWhy)) : 'no compute path for signalType ' + esc(f.signalType)) +
            '</span></div>'
          : '');
    return card;
  }

  /* The same control as the OverDex manifest: each claim with its confidence, and a way out. */
  function ambiguousControl(res, idx) {
    var opts =
      '<option value="">— pick the file type —</option>' +
      res.route.candidates
        .slice(0, 4)
        .map(function (c, ci) {
          return (
            '<option value="' +
            ci +
            '"' +
            (res.picked && res.picked.id === c.id ? ' selected' : '') +
            '>' +
            esc(c.vendor || 'maker not stated') +
            ' / ' +
            esc(c.signalType) +
            ' (' +
            c.confidence.toFixed(2) +
            ')</option>'
          );
        })
        .join('') +
      '<option value="skip"' +
      (res.skipped ? ' selected' : '') +
      '>skip — set aside</option>';
    return '<select class="ambsel" data-idx="' + idx + '">' + opts + '</select>';
  }

  /* A file waits while it is ambiguous, has no pick and is not set aside. */
  function isWaiting(res) {
    return !!(res && res.route && res.route.ambiguous && !res.picked && !res.skipped);
  }

  /* THE COUNT IS OVER FRAMES THAT ARE USABLE AND VALID, AND THE LINE SAYS BOTH WORDS. It read
     "0/1 → valid SignalFrame" above a card whose validator row said ok, because the frame was
     valid and not usable. A host that never booted removes a route from the drop, so it stands
     beside the count; so does each file that waits for a pick. */
  function statusLine(results, failedHosts) {
    var ok = results.filter(function (r) {
      return r.frame && r.frame.usable && r.valid.ok;
    }).length;
    var waiting = results.filter(isWaiting).length;
    /* A file that the reader set aside did not fail (Rook #21263 N5): the line counts it, and a
       drop that holds such files alone is not red. */
    var aside = results.filter(function (r) {
      return !!(r && r.skipped);
    }).length;
    return {
      text:
        'Usable and valid: ' +
        ok +
        ' of ' +
        results.length +
        (results.length === 1 ? ' file' : ' files') +
        (waiting ? ' · ' + waiting + (waiting === 1 ? ' waits' : ' wait') + ': pick the file type' : '') +
        (aside ? ' · ' + aside + ' set aside by the reader' : '') +
        (failedHosts.length ? ' · host(s) that did not boot: ' + failedHosts.join(', ') : ''),
      cls: failedHosts.length ? 'bad' : waiting ? 'warn' : ok ? 'done' : aside === results.length ? 'idle' : 'bad'
    };
  }

  /* TWO FILES OF ONE VENDOR ARE TWO DOWNLOADS. The name held the adapter alone, so a second export
     took the name of the first. It now starts with the name of the source file, without a
     character a file system refuses. The extension stays (Rook #21263 N1): `night1.csv` and
     `night1.txt` are two sources, and a tail such as `22.30` is not an extension. The stem stops
     at 120 characters (N2), because most file systems refuse a name above 255. */
  function exportName(res) {
    var adapter = (res.frame && res.frame.provenance && res.frame.provenance.adapter) || 'frame';
    var stem = String((res.file && res.file.name) || '')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[_.]+/, '')
      .slice(0, 120)
      .replace(/_+$/, '');
    return (stem ? stem + '_' : '') + adapter + '_unified_ganglior.json';
  }

  function rerender(results) {
    resultsEl.innerHTML = '';
    if (!results.length) {
      emptyEl.style.display = '';
      return;
    }
    emptyEl.style.display = 'none';
    results.forEach(function (res, i) {
      resultsEl.appendChild(renderResult(res, i));
    });
    _lastExports = results;
  }

  // ── orchestration ───────────────────────────────────────────────────────────
  function setStatus(txt, cls) {
    var p = document.getElementById('status');
    if (p) {
      p.textContent = txt;
      p.className = 'pill ' + (cls || 'idle');
    }
  }

  /* THE NEWEST DROP OWNS THE RESULT LIST, whichever read ends last (the `SEQ` pattern of
     `eegdex-app.js`). A slow older drop used to put its own list in place of the newer one. Each drop
     takes the next count, and a drop that is no longer the newest writes nothing after a wait. */
  var SEQ = 0;

  async function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList).filter(function (f) {
      return f && f.size != null;
    });
    if (!files.length) return;
    var seq = ++SEQ;
    setStatus('routing ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…', 'run');
    // DEEP-AUDIT-II §10.1 — this booted a hardcoded pulse/oxy/hrv trio, so a dropped ECG / PPG / CGM
    // / CPAP file reached emitNodeExport() with no host and threw a message blaming a co-load that IS
    // present in the src.html. Boot every host the orchestrator says it can emit; each is idempotent
    // and lazy, and bootHosts() never rejects, so one unavailable node cannot sink the whole drop.
    var wins = {},
      hostFail = {};
    var booted = await ORCH.bootHosts(ORCH.emittableTypes());
    if (seq !== SEQ) return;
    booted.forEach(function (b) {
      if (b.ok) wins[b.type] = b.win;
      else hostFail[b.type] = b.error;
    });
    _hostFail = hostFail;
    var failedHosts = Object.keys(hostFail);
    if (failedHosts.length)
      setStatus(
        failedHosts.length +
          ' parser host(s) failed to boot: ' +
          failedHosts
            .map(function (t) {
              return t + ' (' + (hostFail[t] || 'unavailable') + ')';
            })
            .join(' · '),
        'bad'
      );
    // read EVERY file's text up front so ECG/PPG companion sidecars can be paired by stamp (§2(b))
    var entries = [];
    for (var ri = 0; ri < files.length; ri++) {
      try {
        entries.push({ name: files[ri].name, text: await readText(files[ri]) });
      } catch (e) {
        entries.push({ name: files[ri].name, text: '', __err: e.message });
      }
      if (seq !== SEQ) return;
    }
    /* Tern batch 88 L2 — AN UNREADABLE FILE IS NOT AN EMPTY COMPANION. A read failure stores an
       entry with `__err` and `text: ''`, and the whole list went on to `pairCompanions`. The
       sidecar then paired, carrying no rows, so the join reported a companion that was present and
       empty rather than one nobody could read. The pairing list holds the entries that READ; the
       failed file keeps its own card below, with its own read-error note. */
    var readable = entries.filter(function (e) {
      return e.__err == null;
    });
    var results = [];
    for (var i = 0; i < files.length; i++) {
      var ent = entries[i];
      if (ent.__err != null) {
        results.push({ file: files[i], route: { unknown: true, best: null }, frame: null, valid: null, note: 'read error: ' + ent.__err });
        continue;
      }
      try {
        results.push(processOne(files[i], ent.text, wins, readable));
      } catch (e) {
        results.push({ file: files[i], route: { unknown: true, best: null }, frame: null, valid: null, note: 'process error: ' + e.message });
      }
    }
    rerender(results);
    var line = statusLine(results, failedHosts);
    setStatus(line.text, line.cls);
  }

  function download(name, obj) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  }

  function wire() {
    resultsEl = document.getElementById('results');
    dropEl = document.getElementById('drop');
    emptyEl = document.getElementById('empty');
    var input = document.getElementById('file');

    dropEl.addEventListener('click', function () {
      input.click();
    });
    input.addEventListener('change', function () {
      handleFiles(input.files);
      input.value = '';
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) {
        e.preventDefault();
        dropEl.classList.add('over');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) {
        e.preventDefault();
        dropEl.classList.remove('over');
      });
    });
    dropEl.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files);
    });

    resultsEl.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('button.emit');
      if (!btn) return;
      var res = _lastExports[+btn.getAttribute('data-idx')];
      if (!res || !res.frame) return;
      var out = emitOutcome(res.frame);
      var note = btn.parentElement.querySelector('.emitnote');
      if (out.exp) {
        download(exportName(res), out.exp);
        var first = !res.saved,
          cardEl = btn.parentElement.parentElement,
          rowsEl = cardEl && cardEl.querySelector('.du-rows');
        res.saved = savedRows(out.exp, res.file.name);
        if (first && rowsEl) rowsEl.insertAdjacentHTML('beforeend', savedHTML(res.saved));
      }
      if (note) note.textContent = out.note;
    });

    /* The pick of the reader for an ambiguous file. The file is read again by the picked adapter
       from the text the result kept; an empty pick or a skip reads nothing. */
    resultsEl.addEventListener('change', function (e) {
      var sel = e.target.closest && e.target.closest('select.ambsel');
      if (!sel) return;
      var i = +sel.getAttribute('data-idx');
      var old = _lastExports[i];
      if (!old || !old.src) return;
      var v = sel.value;
      var pick = v === '' || v === 'skip' ? null : old.route.candidates[+v] || null;
      var next;
      try {
        next = processOne(old.file, old.src.text, old.wins, old.src.entries, pick);
      } catch (err) {
        next = { file: old.file, route: old.route, frame: null, valid: null, wins: old.wins, src: old.src, picked: pick, note: 'process error: ' + err.message };
      }
      if (v === 'skip') {
        next.skipped = true;
        next.note = 'set aside by the reader — this file is not read';
      }
      _lastExports[i] = next;
      rerender(_lastExports);
      var line = statusLine(_lastExports, Object.keys(_hostFail));
      setStatus(line.text, line.cls);
    });

    // adapter inventory line
    var inv = document.getElementById('adapters');
    if (inv && window.SignalAdapters) {
      inv.innerHTML = window.SignalAdapters.list()
        .map(function (a) {
          return '<span class="adp"><b>' + esc(a.vendor) + '</b> ' + esc(signalName(a.signalType)) + ' <span class="muted">' + esc(a.id) + '</span></span>';
        })
        .join('');
    }

    var theme = document.getElementById('themeToggle');
    if (theme)
      theme.addEventListener('click', function () {
        document.body.classList.toggle('light');
      });

    // expose for the verifier / programmatic checks
    window.DataUnifier = { handleFiles: handleFiles, processOne: processOne, emitNodeExport: emitNodeExport, pulseHost: pulseHost };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
