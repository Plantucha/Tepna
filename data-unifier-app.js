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

  function processOne(file, text, wins, entries) {
    var REG = window.SignalAdapters,
      SF = window.SignalFrame,
      ORCH = window.SignalOrchestrate;
    var r = REG.route({ name: file.name }, head(text));
    if (r.unknown || !r.best) {
      return { file: file, route: r, frame: null, valid: null, note: 'no adapter recognized this file — set aside, never guessed' };
    }
    var ctx = { files: [file.name] };
    wins = wins || {};
    if (r.best.signalType === 'rr' && wins.rr) ctx.parseRRInput = wins.rr.parseRRInput;
    if (r.best.signalType === 'spo2' && wins.spo2) ctx.parseCSV = wins.spo2.parseCSV;
    if (r.best.signalType === 'hrv' && wins.hrv && wins.hrv.HRVDex) ctx.parseRows = wins.hrv.HRVDex.parseRows;
    // companion-bundle ingest (ECG/PPG are multi-file): pair the matched device sidecars by filename
    // stamp across the whole drop, so the adapter attaches deviceRR/HR/ACC (ECG) or acc/gyro/magn/PPI
    // (PPG) to the frame → compute() gains posture + device cross-checks (HANDOFF §2(b)).
    /* THE LANE LIST IS THE BUG SURFACE, so it is read from the ONE table rather than repeated: a
       type present in `_COMPANION_KINDS` and absent from this condition pairs nothing, silently, in
       this host only — and the two hosts would then disagree about the same drop. `spo2` joining
       (the O2Ring waveform's 1 Hz calibration partner) is what made that concrete. */
    if (ORCH && typeof ORCH.pairCompanions === 'function' && typeof ORCH.companionKinds === 'function' && ORCH.companionKinds(r.best.signalType).length) {
      var comps = ORCH.pairCompanions(r.best.signalType, file.name, entries || []);
      if (comps) ctx.companions = comps;
    }
    var frame = REG.runAdapter(r.best.adapter, text, ctx);
    var valid = SF.validateFrame(frame);
    return { file: file, route: r, frame: frame, valid: valid, wins: wins };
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
    if (exp && exp.refused !== true) return { exp: exp, note: _emitNote(exp) + ' · drop into Integrator' };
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
    if (!res.frame) return 'unknown';
    if (res.frame.usable && res.valid.ok) return 'ok';
    return res.valid.ok ? 'warn' : 'bad';
  }

  /* Delegates to THE canonical suite escaper (dex-escape.js, loaded before this file in
     Data Unifier.src.html and inlined before it in the bundle). The local body escaped `& < >`
     and left `"` and `'` alone. All 14 call sites in this file write element bodies, so the
     escape was LATENT; the delegation removes the class and keeps one escaper in the suite. */
  function esc(s) {
    return escapeHTML(s);
  }
  // Node-agnostic emit note — delegates to the ONE shared summarizer in
  // signal-orchestrate.js (SIGNAL-ADAPTER-FOLLOWUPS-II §5 / -III §3), so the per-node
  // one-liner is no longer copy-branched here AND in OverDex.
  function _emitNote(exp) {
    return window.SignalOrchestrate && window.SignalOrchestrate.nodeExportSummary ? window.SignalOrchestrate.nodeExportSummary(exp) : 'computed';
  }
  function fmtClock(ms) {
    if (ms == null) return '—';
    var d = new Date(ms),
      p = function (n) {
        return (n < 10 ? '0' : '') + n;
      };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  function renderResult(res, idx) {
    var f = res.frame,
      r = res.route;
    var card = document.createElement('div');
    card.className = 'rescard ' + pillClass(res);

    var best = r.best;
    var routeLine = best
      ? '<span class="vendor">' +
        esc(best.vendor) +
        '</span> <span class="muted">·</span> ' +
        '<span class="sig">' +
        esc(best.signalType) +
        '</span> ' +
        '<span class="conf">detect ' +
        best.confidence.toFixed(2) +
        '</span>' +
        (r.ambiguous ? ' <span class="amb">⚠ ambiguous vs ' + esc(r.runnerUp.vendor) + ' (' + r.runnerUp.confidence.toFixed(2) + ') — confirm</span>' : '')
      : '<span class="amb">unrecognized</span>';

    var body = '';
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
      body += '<div class="kv"><span>signal</span><b>' + esc(f.signalType) + ' / ' + esc(f.kind) + '</b></div>';
      body +=
        '<div class="kv"><span>' + (f.kind === 'intervals' ? 'intervals' : 'samples') + '</span><b>' + (n == null ? '<i class="muted">— no payload</i>' : n + ' ' + esc(unit || '')) + '</b></div>';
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
      if (!f.usable && f.reason) body += '<div class="reason">' + esc(f.reason) + '</div>';
      body += '<div class="kv"><span>validateFrame</span><b class="' + (res.valid.ok ? 'good' : 'bad') + '">' + (res.valid.ok ? 'ok' : res.valid.errors.join('; ')) + '</b></div>';
      if (f.provenance.warnings && f.provenance.warnings.length) body += '<div class="reason">' + esc(f.provenance.warnings.join(' · ')) + '</div>';
      body += '<div class="prov">adapter <code>' + esc(f.provenance.adapter) + '</code> · kernel <code>' + esc(f.provenance.kernelHash || '—') + '</code></div>';
    } else {
      body += '<div class="reason">' + esc(res.note || 'unrecognized file') + '</div>';
    }

    var canEmit = f && f.usable && res.valid.ok && !!(window.SignalOrchestrate && window.SignalOrchestrate.canEmit(f.signalType));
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
      '<div class="reshead"><span class="dot"></span><span class="fname">' +
      esc(res.file.name) +
      '</span>' +
      '<span class="route">' +
      routeLine +
      '</span></div>' +
      '<div class="resbody">' +
      body +
      '</div>' +
      (canEmit
        ? '<div class="resfoot"><button class="emit" data-idx="' + idx + '">emit ganglior.node-export →</button><span class="emitnote"></span></div>'
        : noComputePath
          ? '<div class="resfoot"><span class="emitnote">' +
            (hostWhy ? 'the ' + esc(f.signalType) + ' parser host did not boot: ' + esc(String(hostWhy)) : 'no compute path for signalType ' + esc(f.signalType)) +
            '</span></div>'
          : '');
    return card;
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

  async function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList).filter(function (f) {
      return f && f.size != null;
    });
    if (!files.length) return;
    setStatus('routing ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…', 'run');
    // DEEP-AUDIT-II §10.1 — this booted a hardcoded pulse/oxy/hrv trio, so a dropped ECG / PPG / CGM
    // / CPAP file reached emitNodeExport() with no host and threw a message blaming a co-load that IS
    // present in the src.html. Boot every host the orchestrator says it can emit; each is idempotent
    // and lazy, and bootHosts() never rejects, so one unavailable node cannot sink the whole drop.
    var wins = {},
      hostFail = {};
    var booted = await ORCH.bootHosts(ORCH.emittableTypes());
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
    var ok = results.filter(function (r) {
      return r.frame && r.frame.usable && r.valid.ok;
    }).length;
    /* The count is over FRAMES. A host that never booted removes a route from the drop, so it
       belongs beside the count rather than behind it. */
    setStatus(
      ok + '/' + results.length + ' → valid SignalFrame' + (failedHosts.length ? ' · host(s) that did not boot: ' + failedHosts.join(', ') : ''),
      failedHosts.length ? 'bad' : ok ? 'done' : 'bad'
    );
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
      if (out.exp) download((res.frame.provenance.adapter || 'frame') + '_unified_ganglior.json', out.exp);
      if (note) note.textContent = out.note;
    });

    // adapter inventory line
    var inv = document.getElementById('adapters');
    if (inv && window.SignalAdapters) {
      inv.innerHTML = window.SignalAdapters.list()
        .map(function (a) {
          return '<span class="adp"><b>' + esc(a.id) + '</b> <span class="muted">' + esc(a.signalType) + '</span> ' + esc(a.vendor) + '</span>';
        })
        .join('');
    }

    // expose for the verifier / programmatic checks
    window.DataUnifier = { handleFiles: handleFiles, processOne: processOne, emitNodeExport: emitNodeExport, pulseHost: pulseHost };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
