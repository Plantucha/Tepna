/*
 * overdex-app.js — Tepna OverDex: one-drop folder → route → run → fuse
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ════════════════════════════════════════════════════════════════════════
 * The capstone consumer (brief Phase 10). Point it at a FOLDER of mixed raw
 * exports from any device; it walks the tree, identifies each file, runs the
 * right node(s), and hands every result to the Integrator — one drop, one fused
 * result out. OverDex is a CONSUMER that sits ON TOP, exactly like the
 * Integrator — never a coupler.
 *
 * 🔒 THE INDEPENDENCE INVARIANT (non-negotiable): OverDex makes NO Dex depend on
 * any other Dex. It reuses the SAME public seams everything else does —
 *   · router      = SignalAdapters.route()        (shared, brief §2.4)
 *   · node compute= SignalOrchestrate.emitNodeExport()  (shared, co-loaded namespaced DSPs)
 *   · fusion      = IntegratorDSP (normalizeFile → dedupeRecs → runFusion)
 *   · the bus     = ganglior.node-export JSON  (the only cross-node contract)
 * No node imports OverDex; OverDex imports no node's internals. Delete OverDex
 * and every node + the Integrator work byte-identically.
 *
 * Two ways a file becomes a node-export to fuse:
 *   (a) RAW vendor file an adapter recognizes (Polar/Coospo RR …) → SignalFrame
 *       → run the node's real DSP → ganglior.node-export.
 *   (b) an ALREADY-EXPORTED ganglior.node-export JSON (any node) → pass straight
 *       through to the Integrator (this is how nodes WITHOUT an adapter yet —
 *       OxyDex/GlucoDex — still fuse: drop their *_ganglior.json).
 * Unknown files are SET ASIDE (never guessed); ambiguous routes are surfaced for
 * the user to confirm.
 * ════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var WALK = window.OverDexWalk,
    REG = window.SignalAdapters,
    SF = window.SignalFrame,
    ORCH = window.SignalOrchestrate,
    D = window.IntegratorDSP;

  // ── file IO ────────────────────────────────────────────────────────────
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
  /* EXPORT-PATH-UNREACHABLE-FOLLOWUPS-II §1 — OverDex read EVERY file as text, so the one adapter it advertises
     that is BINARY could never be fed. `adapters/resmed-edf.js` documents its own escape hatch —
     "ctx.buffers (raw) or ctx.edfSets (pre-decoded); the text argument is not used" — and OverDex
     supplied neither, so a dropped ResMed night routed correctly and then died as "unusable frame".
     Text is still read for every file (classify's head sniff + the adapter registry need it); the
     bytes are read ALONGSIDE it, only for the files that could plausibly want them. */
  function readBuffer(file) {
    return new Promise(function (resolve) {
      var r = new FileReader();
      r.onload = function () {
        resolve(r.result || null);
      };
      r.onerror = function () {
        resolve(null); // a byte read that fails must not fail the text classify
      };
      r.readAsArrayBuffer(file);
    });
  }
  function wantsBytes(file) {
    return /\.edf$/i.test((file && file.name) || '');
  }

  /* Delegates to the ONE shared escaper in dex-escape.js (OverDex.html carries it — verified
     `data-inline-src="dex-escape.js"`), mirroring OxyDex's escHTML. It used to replace /[&<>]/ only,
     which is enough for an element body but NOT for an attribute: `:608` builds title="…" from a
     folder name, so a bare " closed the attribute with no angle bracket involved. The canonical
     escaper covers & < > " ' — keeping this a one-line alias means every call site in this file is
     covered at once, and a future second escaper cannot drift from the first. */
  /* ── WHAT THE RUN KNEW, THE PAGE SAYS (board #20954 OV-3 to OV-6, ruling #20964) ──────────────
     Four pure helpers. Each one answers a place where the page hid a fact that the run held.

     `clearRunState` — a note of the LAST run stayed on its row. A file that failed on the first
     press and ran on the second showed "fused 3 recordings" above and the old failure on its row.
     Each press now starts with no note, no computed export, no frame and no validity. The routing
     of a file (its class, its confirmed vendor, its skip) is the reader's own work and stays. */
  function clearRunState(items) {
    (items || []).forEach(function (it) {
      if (!it) return;
      it.runNote = null;
      it.outcome = null;
      it.computed = null;
      it.frame = null;
      it.valid = null;
    });
  }
  /* `hostNote` — the frame test came first, so a file whose host did not boot was blamed on its
     parser ("no parseRRInput in scope"). The host is the cause; it is named before an adapter runs. */
  function hostNote(sigType, hostFail) {
    return hostFail && hostFail[sigType] ? sigType + ' compute host unavailable: ' + hostFail[sigType] : '';
  }
  /* `hostFailLine` — when EVERY needed host failed, the run returned, and two node-exports that
     needed no host went unfused. The run now goes on, and each end status carries this line. */
  function hostFailLine(hostFail) {
    var failed = Object.keys(hostFail || {});
    if (!failed.length) return '';
    return (
      'compute host failed: ' +
      failed
        .map(function (t) {
          return t + ' (' + hostFail[t] + ')';
        })
        .join('; ')
    );
  }
  /* `fileTallyLine` — the end status names the files that gave the fusion nothing (Shrike OV-2). It
     replaced the classification line, so "fused 1 recording" stood over a file that failed, a file
     that waits for its vendor and a file the browser could not read, and only the rows told it.
     A file folded into the run of another file did not fail (`outcome` "folded"). A file whose node
     measured nothing (`outcome` "empty") has its own count beside this line. A good file that no node
     here computes (`outcome` "no-path") did not fail: nothing ran on it. */
  function fileTallyLine(items) {
    var failed = 0,
      noPath = 0,
      waiting = 0,
      unread = 0;
    (items || []).forEach(function (it) {
      if (!it) return;
      if (it.klass === 'error') unread++;
      else if (it.outcome === 'no-path') noPath++;
      else if (it.klass === 'ambiguous' && !it.resolvedTo) waiting += it.skipped ? 0 : 1;
      else if ((it.klass === 'raw' || it.klass === 'ambiguous') && !it.computed && !it.outcome) failed++;
    });
    return (
      (failed ? ' · ' + failed + ' file(s) failed' : '') +
      (noPath ? ' · ' + noPath + ' file(s) with no compute path' : '') +
      (waiting ? ' · ' + waiting + ' file(s) wait for confirmation' : '') +
      (unread ? ' · ' + unread + ' unreadable' : '')
    );
  }
  /* `runDetail` — the raw row printed its run note and the ambiguous row did not, so a confirmed
     vendor whose file then failed showed only the two candidates. One helper serves both rows. */
  function runDetail(it, escFn, summaryFn) {
    if (it && it.runNote) return ' <span class="warn">· ' + escFn(it.runNote) + '</span>';
    if (it && it.computed) return ' <span class="ok">· ' + escFn(summaryFn(it.computed)) + '</span>';
    return '';
  }
  /* `apneaTileText` — ∅ the tile printed a bare dash for a refused index, and "0.0" for a rate
     that the null model calls below chance, where the Integrator prints a dash with the reason. A
     dash never stands alone. The reasons are those of `_ahiText` in integrator-render.js, which
     this page does not carry. A non-reportable index that the null model does NOT call below
     chance keeps its number and gets no borrowed caveat (mutation legs A2 and A3). */
  function apneaTileText(ap) {
    if (!ap) return { value: '—', sub: 'no apnea fusion on this run', cls: 'muted' };
    if (ap.confirmedAHI == null || !isFinite(ap.confirmedAHI)) {
      var r = ap.confirmedAHIReason;
      return { value: '—', sub: r === 'no-overlap' ? 'no recorded overlap to score' : r === 'no-surge-population' ? 'no autonomic surge in the overlap' : 'not scored', cls: 'muted' };
    }
    if (ap.confirmedAHIReportable) return { value: Number(ap.confirmedAHI).toFixed(1), sub: '', cls: 'amber' };
    /* ONE RULE WITH THE INTEGRATOR (board #21000 §2): a rate that is not reportable prints a dash.
       The desaturation count is read BEFORE the null model, because the fusion sets `belowChance`
       for every count of 0 and the more exact reason was then never reached (board #20982, J1).
       The last reason names no cause: the fusion gives none, and this page invents none. */
    if (ap.total && ap.total.desat === 0) return { value: '—', sub: 'no desaturation in the overlap', cls: 'muted' };
    var nm = ap.nullModel;
    if (nm && nm.belowChance)
      return {
        value: '—',
        sub: 'below chance · ' + (nm.expectedConfirmed != null ? 'expected ' + nm.expectedConfirmed + ' per night' : 'expected count not published') + ' · not asserted',
        cls: 'muted'
      };
    return { value: '—', sub: 'the fusion does not report this rate', cls: 'muted' };
  }

  /* ── A CORRECTION APPLIED WITHOUT A FINDING (2026-12-01; CROSS-DEVICE-CLOCK-SKEW §3.1) ─────────
     The banner fires on `cs.findings`, which only the PAIRWISE detector writes. The POOLED path in
     `runFusion` can still shift an undisciplined node (`cs.applied`, source 'pooled') when the
     pairwise pass names nobody: on the 2026-11-22 night the CPAP moved −82.4 min because its ECG
     pair peak (3.34) missed the pairwise floor (4), and no line on the page said so. A shift the
     reader cannot see is what §3.1 forbids, so EACH applied node gets one line, also a node
     that a finding names, because this page draws no finding banner (board #20954, OV-2). The line has: the offset, the estimator that produced it and its spread. Negative `offsetSec` moves
     the events EARLIER, so that device's clock runs AHEAD of the others. */
  function skewAppliedLines(cs) {
    var out = [];
    if (!cs || !cs.applied || !cs.applied.length) return out;
    var named = {};
    /* `cs.findings` also holds `source: 'rtc-readback'` entries, which the device clock gave and
       no pair did. Only a pairwise finding makes a node NAMED (Avocet, board #21046). */
    var _pairFindings = (cs.findings || []).filter(function (f) {
      return f && f.node && f.source !== 'rtc-readback';
    });
    _pairFindings.forEach(function (f) {
      named[f.node] = f;
    });
    var _pairSpoke = _pairFindings.length || (cs.unattributed && cs.unattributed.length);
    cs.applied.forEach(function (a) {
      if (!a || !a.node || a.offsetSec == null || !isFinite(a.offsetSec)) return;
      var abs = Math.abs(a.offsetSec);
      /* A readback is MEASURED on the device, so its line names no fit, no spread and no channel. */
      var readback = a.source === 'rtc-readback';
      var fit = cs.fits && cs.fits[a.node];
      var how = readback
        ? ['the clock readback of the device gave this shift: it is measured, not fitted']
        : [(a.source || 'unstated') + ' fit', a.spreadSec != null && isFinite(a.spreadSec) ? 'spread ' + a.spreadSec + ' s' : 'spread unstated'];
      if (!readback && fit && fit.nChannels != null && fit.nNodes != null) how.push(fit.nChannels + ' channels on ' + fit.nNodes + ' nodes');
      var f = named[a.node];
      var pairSaid = !f
        ? _pairSpoke
          ? 'The pairwise check did not name this node.'
          : 'The pairwise check named no node, so this line is the only notice of the correction.'
        : 'The pairwise check named this node' +
          (f.againstNodes && f.againstNodes.length ? ' against ' + f.againstNodes.join(' + ') : '') +
          (f.peakOverFloor != null && isFinite(f.peakOverFloor) ? ' (evidence: ' + f.peakOverFloor + '× over chance)' : '') +
          '.';
      out.push(
        '⏱ ' +
          a.node +
          "'s internal clock runs " +
          (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') +
          ' ' +
          (a.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
          /* A readback compares the device with the capture host. No other node takes part. */
          (readback ? ' the capture host' : ' the other nodes') +
          '. The fusion moved its events by that amount before it compared anything (' +
          how.join(', ') +
          '). ' +
          pairSaid +
          (readback ? ' Fix the device clock.' : ' Fix the device clock — this correction is fitted from the data, not authoritative.')
      );
    });
    return out;
  }

  /* ── TWO CLOCKS DISAGREE AND ONE PAIR CANNOT SAY WHICH IS WRONG (board #20964, OV-1) ────────────
     `cs.unattributed` holds each skewed pair that names no node. Its line states the pair and says
     whether other evidence moved one of the two; it never picks a side itself. A pair that no
     confident fit confirms (`fitAgrees` is not true) gets a line with no size and no direction. */
  function skewPairLines(cs, al, tolSec) {
    var moved = {};
    ((al && al.applied) || []).forEach(function (m) {
      if (m && m.node) moved[m.node] = 'measured';
    });
    ((cs && cs.applied) || []).forEach(function (m) {
      if (m && m.node) moved[m.node] = m.source || 'unstated';
    });
    /* T1 (Tern #21000) — two records of one node give two entries for the same two clocks. The reader
       gets ONE line for each pair of nodes: one lag when the entries agree inside the match tolerance
       (the entry with the best evidence speaks), and every lag when they do not. */
    /* 120 s is the `toleranceSec` that this page gives to `runFusion`. */
    var tol = tolSec != null ? tolSec : 120;
    var pairs = [],
      byKey = {};
    ((cs && cs.unattributed) || []).forEach(function (p) {
      var turned = p.a > p.b;
      var key = JSON.stringify(turned ? [p.b, p.a] : [p.a, p.b]);
      if (!byKey[key]) pairs.push((byKey[key] = { a: p.a, b: p.b, lags: [] }));
      var g = byKey[key];
      /* P1 (Tern #21065) — only an entry that a confident fit confirms has a size to print. */
      if (p.fitAgrees === true) g.lags.push({ sec: g.a === p.a ? p.lagSec : -p.lagSec, peak: p.peakOverFloor });
    });
    return pairs.map(function (g) {
      var by = [g.a, g.b]
        .filter(function (n) {
          return Object.prototype.hasOwnProperty.call(moved, n);
        })
        .map(function (n) {
          return ' Other evidence moved ' + n + ' (' + moved[n] + ').';
        })
        .join('');
      if (!g.lags.length) return '⏱ The events of ' + g.a + ' and ' + g.b + ' are too few or too weak to compare the two clocks. This check states no difference and moved no events.' + by;
      var secs = g.lags.map(function (l) {
        return l.sec;
      });
      var agree = Math.max.apply(null, secs) - Math.min.apply(null, secs) <= tol;
      var best = g.lags.reduce(function (x, y) {
        return y.peak > x.peak ? y : x;
      });
      var said = (agree ? [best] : g.lags)
        .map(function (l) {
          var abs = Math.abs(l.sec);
          return (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') + ' ' + (l.sec > 0 ? 'BEHIND' : 'AHEAD OF') + ' ' + g.b + ' (evidence: ' + l.peak + '× over chance)';
        })
        .join(' in one record pair, and ');
      return (
        '⏱ The clocks of ' +
        g.a +
        ' and ' +
        g.b +
        ' disagree: ' +
        g.a +
        ' runs ' +
        said +
        (agree ? '' : ' in another') +
        '. One pair cannot show which clock is wrong, so this check moved no events.' +
        by
      );
    });
  }

  /* ── A FINDING THAT MOVED NOTHING (board #20964, OV-1 rule 4) ───────────────────────────────────
     `cs.notApplied` holds each pairwise finding that the fusion held back because the pooled fit
     moved another node. This page draws no finding banner, so the held finding gets its own line:
     the node, the size, the direction and the reason. Positive `offsetSec` reads BEHIND. */
  function skewHeldLines(cs) {
    /* A different source can still move the node of a held finding (a readback beside a pooled
       fit), so "did not move" is true only when `cs.applied` has no shift for that node. */
    var movedBy = {};
    ((cs && cs.applied) || []).forEach(function (a) {
      if (a && a.node && a.offsetSec != null && isFinite(a.offsetSec)) movedBy[a.node] = a.source || 'unstated';
    });
    return ((cs && cs.notApplied) || [])
      .filter(function (n) {
        return n && n.node && n.offsetSec != null && isFinite(n.offsetSec);
      })
      .map(function (n) {
        var abs = Math.abs(n.offsetSec);
        return (
          '⏱ The pairwise check reads the clock of ' +
          n.node +
          ' as ' +
          (abs >= 60 ? (abs / 60).toFixed(1) + ' min' : Math.round(abs) + ' s') +
          ' ' +
          (n.offsetSec > 0 ? 'BEHIND' : 'AHEAD OF') +
          ' the other nodes. This finding was NOT applied' +
          (n.movedNode ? ', because the pooled fit moved ' + n.movedNode : n.reason ? ' (' + n.reason + ')' : '') +
          (movedBy[n.node] ? '. The events of ' + n.node + ' moved by a different shift (' + movedBy[n.node] + '), which has its own line.' : ', so the events of ' + n.node + ' did not move.')
        );
      });
  }

  /* ── A MEASURED CLOCK AND ITS CHECK (CPAP-CLOCK-CONSUMER §5) ────────────────────────────────────
     `fusion.clockAlignment` names each node that a MEASURED rung moved (the box's companion file),
     the pooled-fit residual beside it, and each measured rung the fusion refused. A residual over
     `flagSec` gets its own line, so a disagreement between the measurement and the fit is never quiet. */
  function clockAlignmentLines(al) {
    var out = [];
    if (!al) return out;
    var dur = function (sec) {
      var a = Math.abs(sec);
      return a >= 60 ? (a / 60).toFixed(1) + ' min' : Math.round(a * 10) / 10 + ' s';
    };
    (al.applied || []).forEach(function (a) {
      if (!a || !a.node || a.shiftMs == null || !isFinite(a.shiftMs)) return;
      var line =
        '⏱ ' +
        a.node +
        ': the box measured this clock (rung ' +
        a.rungLevel +
        ', ' +
        (a.rung || 'unnamed') +
        '). The fusion moved its events ' +
        dur(a.shiftMs / 1000) +
        ' ' +
        (a.shiftMs >= 0 ? 'later' : 'earlier') +
        ' before it compared anything, and fitted no skew on top. ';
      if (a.residualSec == null) line += 'No confident pooled fit, so nothing checked the measurement (' + (a.residualReason || 'no-fit') + ').';
      else line += 'Pooled-fit residual: ' + (a.residualSec >= 0 ? '+' : '−') + dur(a.residualSec) + '; the fit alone would have moved it ' + dur(a.rung3EquivalentSec) + '.';
      out.push(line);
      if (a.disagreementFlag === true)
        out.push(
          '⚠ ' +
            a.node +
            ': the pooled fit disagrees with the measured clock by ' +
            dur(a.residualSec) +
            ', more than ' +
            al.flagSec +
            ' s. Check the companion file and the device clock before you trust an event match.'
        );
    });
    (al.refused || []).forEach(function (r) {
      if (!r || !r.node) return;
      out.push('⏱ ' + r.node + ' declared a measured clock (' + (r.rung || 'unnamed') + ') that the fusion did not apply: ' + r.reason + '. The fitted path ran instead.');
    });
    return out;
  }

  function esc(s) {
    return escapeHTML(s);
  }
  // Node-agnostic one-line summary of a computed node-export — delegates to the ONE
  // shared summarizer in signal-orchestrate.js (SIGNAL-ADAPTER-FOLLOWUPS-II §5 / -III §3),
  // so the per-node one-liner is no longer copy-branched here AND in the Data Unifier.
  function _computedDetail(c) {
    return window.SignalOrchestrate && window.SignalOrchestrate.nodeExportSummary ? window.SignalOrchestrate.nodeExportSummary(c) : 'computed';
  }
  function fmtClock(ms) {
    if (ms == null) return '—';
    var d = new Date(ms),
      p = function (n) {
        return (n < 10 ? '0' : '') + n;
      };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  // ── classify one walked file (cheap: route by name + head, then JSON sniff) ──
  // Returns { file, relPath, klass, route?, node?, json?, signalType?, note? }
  // klass ∈ 'raw' (adapter-routed) | 'export' (ready node-export) | 'ambiguous' | 'unknown' | 'error'
  /* EXPORT-PATH-UNREACHABLE §5 — which node OWNS each signal type. This was an inline ternary
     (`spo2 ? OxyDex : hrv ? HRVDex : PulseDex`), so ecg / ppg / cgm / cpap ALL displayed
     "→ PulseDex" in the routing manifest. Display-only — runAndFuse() dispatches on signalType, so
     the 208 MB H10 ECG did run through ECGDex and emit 62 correct events while the manifest said
     PulseDex — but a manifest whose whole job is "tell the user what will run" must not lie. */
  var NODE_FOR_SIGNAL = { spo2: 'OxyDex', hrv: 'HRVDex', rr: 'PulseDex', ecg: 'ECGDex', ppg: 'PpgDex', cgm: 'GlucoDex', cpap: 'CPAPDex', acc: 'MotionDex' };
  /* ∅ AN UNMAPPED SIGNAL HAS NO NODE. The old default named PulseDex, so a bed heart-rate file and a
     sleep-stage file both read "→ PulseDex" while no node took either one. null says so instead. */
  function nodeForSignal(signalType) {
    return Object.prototype.hasOwnProperty.call(NODE_FOR_SIGNAL, signalType) ? NODE_FOR_SIGNAL[signalType] : null;
  }
  function nodeLabel(node) {
    return node ? '→ <b>' + esc(node) + '</b>' : '<span class="muted">no node computes this signal</span>';
  }

  function classify(file, text) {
    var relPath = WALK.relOf(file);
    var head = (text || '').slice(0, 2048);
    /* A ganglior.node-export DECLARES what it is in `schema.name`; a vendor adapter only ever GUESSES
       from a filename and a 2 KB head. The self-describing artifact must therefore be asked FIRST —
       it used to be asked only after every adapter had declined, and `adapters/oxydex-spo2.js` claims
       /oxydex/i on the NAME at 0.95. So `OxyDex_<night>_summary.json` matched the raw-SpO₂ adapter,
       died in the CSV row parser ("no usable SpO₂ rows parsed"), and was never retried as an export:
       OxyDex vanished from every OverDex fusion while the Integrator fused the same file with 57
       events. `adapters/libre-cgm.js` carries the identical /glucodex/i rule.
       Gated on a cheap head sniff so a 208 MB ECG text is never handed to JSON.parse. */
    var sawJSON = false;
    if (/^\s*\{/.test(head)) {
      var early = null;
      try {
        early = JSON.parse(text);
      } catch {
        early = null;
      }
      if (early && typeof early === 'object') {
        sawJSON = true;
        var eres = D.normalizeFile(early, file.name);
        if (eres.recs && eres.recs.length) {
          return { file: file, relPath: relPath, klass: 'export', json: early, node: eres.recs[0].node, nRecs: eres.recs.length, warnings: eres.warnings || [] };
        }
      }
    }
    var r = REG.route({ name: file.name }, head);
    if (r.best) {
      if (r.ambiguous) {
        return {
          file: file,
          relPath: relPath,
          klass: 'ambiguous',
          route: r,
          note: 'best ' + r.best.vendor + ' (' + r.best.confidence.toFixed(2) + ') vs ' + r.runnerUp.vendor + ' (' + r.runnerUp.confidence.toFixed(2) + ')'
        };
      }
      return {
        file: file,
        relPath: relPath,
        klass: 'raw',
        route: r,
        signalType: r.best.signalType,
        node: nodeForSignal(r.best.signalType),
        adapter: r.best.adapter,
        vendor: r.best.vendor
      };
    }
    // Neither a node-export nor adapter-routable. Keep the two reasons distinct — "JSON we could not
    // fuse" and "nothing recognised it" are different problems for whoever reads the manifest.
    if (sawJSON) return { file: file, relPath: relPath, klass: 'unknown', note: 'JSON, but not a recognized node-export (no fusible records)' };
    return { file: file, relPath: relPath, klass: 'unknown', note: 'no adapter matched and not a node-export JSON — set aside, never guessed' };
  }

  // ════════════════════════════════════════════════════════════════════════
  // STATE
  // ════════════════════════════════════════════════════════════════════════
  var ITEMS = []; // classified files
  var FUSION = null,
    FUSED_EXPORT = null;

  // ── walk + classify a dropped/picked pile ───────────────────────────────
  /* ── SEALED NIGHTS (CAPTURE-NIGHT-SEAL phase C, brief §5) ──────────────────────────────────────
     A `.tepna` in the drop is one self-protecting night. It is opened HERE, before classification:
     read the clear header → recall (or ask for) the card key and pinned fingerprint for its
     (boxId, keyId) → NightSeal.unseal → every `data/` stream becomes a File tagged
     `<boxId>-<night>/<name>` and goes down the SAME path a folder's files take. The outcome is a
     PROVENANCE BADGE on each stream, never a gate: a tampered stream reds by name and the rest of the
     night still opens; a refused seal (wrong card, unknown key, forged header, …) lists the file under
     `error` with the refusal kind — nothing refuses silently and nothing fabricates "verified". Files
     that did not come out of a seal carry `unsealed folder — provenance unknown`. One tepna.verdict/1
     per seal is kept on `SEALS` for the verifier / a machine reader. */
  var SEALS = [];
  var CARD_PROMPT = null; // set by the page: function(header) → Promise<{cardKeyHex, fingerprint}|null>
  function isSeal(f) {
    return /\.tepna$/i.test(WALK.relOf(f) || f.name || '');
  }
  function openSeal(file) {
    var NS = window.NightSeal;
    var rel = WALK.relOf(file);
    var seals = SEALS; // the list of the drop that opened this seal; a later drop starts its own
    var outcome = { file: rel, status: 'NOT_RUN', streams: { opened: 0, verified: 0, tampered: [] } };
    if (!NS) {
      outcome.detail = 'night-seal.js not loaded';
      return Promise.resolve({ files: [], outcome: outcome });
    }
    return readBuffer(file)
      .then(function (buf) {
        /* ∅ `readBuffer` answers null when the browser refuses the read. `new Uint8Array(null)` is an
           EMPTY array and not a throw, so the header check then called an unread file "not a tepna seal". */
        if (!buf) {
          outcome.kind = 'seal:unread';
          outcome.detail = 'the browser could not read the bytes of this file';
          return { files: [], outcome: outcome };
        }
        var blob = new Uint8Array(buf);
        var header = NS.readHeader(blob); // throws SealRefused on framing — caught below
        outcome.header = header;
        return NS.cards
          .get(header.boxId, header.keyId)
          .catch(function () {
            return null;
          })
          .then(function (card) {
            if (card) return card;
            if (typeof CARD_PROMPT !== 'function') return null;
            return CARD_PROMPT(header).then(function (entered) {
              if (!entered) return null;
              var rec = { cardKeyHex: entered.cardKeyHex, fingerprint: entered.fingerprint, knownRevision: null };
              return NS.cards.put(header.boxId, header.keyId, rec).catch(function () {
                return rec; // no IndexedDB (private window) — use it for this session only
              });
            });
          })
          .then(function (card) {
            if (!card) {
              outcome.status = 'NOT_RUN';
              outcome.detail = 'no card key for box ' + header.boxId + ' (keyId ' + header.keyId + ') — not opened';
              return { files: [], outcome: outcome };
            }
            return NS.unseal(blob, { cardKey: NS.fromHex(card.cardKeyHex), pinnedFingerprint: card.fingerprint, knownRevision: card.knownRevision == null ? null : card.knownRevision }).then(
              function (r) {
                outcome.consent = r.consent;
                var names = Object.keys(r.files);
                outcome.streams.opened = names.length;
                // verify per stream — only what is opened; here every stream in the night is opened
                return Promise.all(
                  names.map(function (name) {
                    return r
                      .verify(name)
                      .then(function () {
                        outcome.streams.verified++;
                        return { name: name, ok: true };
                      })
                      .catch(function (e) {
                        outcome.streams.tampered.push(name);
                        return { name: name, ok: false, kind: e && e.kind, detail: e && e.detail };
                      });
                  })
                ).then(function (checks) {
                  outcome.status = 'PASS';
                  /* ∅ A SEAL THAT OPENED NO STREAM VERIFIED NOTHING, so it is NOT_RUN, never PASS.
                     `names` can be empty, every check list is then empty, and the page still read
                     PASS over 0 of 0 streams. A reader saw a verified night that holds no data. It is
                     not FAIL, because no stream failed a check. */
                  if (!outcome.streams.opened) {
                    outcome.status = 'NOT_RUN';
                    outcome.kind = 'seal:no-stream';
                    outcome.detail = 'the seal holds no stream, so nothing was verified';
                  }
                  if (outcome.streams.tampered.length) {
                    outcome.status = 'FAIL';
                    outcome.kind = 'manifest:data/' + outcome.streams.tampered[0];
                    outcome.detail = outcome.streams.tampered.length + ' stream(s) do not match manifest-sha256.txt';
                  }
                  // a newer revision seen ⇒ remember it, so a stale re-issue is refused next time
                  if (card.knownRevision == null || r.header.revision > card.knownRevision) {
                    card.knownRevision = r.header.revision;
                    NS.cards.put(header.boxId, header.keyId, card).catch(function () {});
                  }
                  var prefix = header.boxId + '-' + header.night + '/';
                  var files = checks.map(function (c) {
                    var f = new File([r.files[c.name]], c.name);
                    WALK.tag(f, prefix + c.name);
                    /* ∅ THE BADGE MAY NOT INVENT THE COUNTS IT GRADES (BD-1, board finding 312).
                       The per-file record held no stream counts, so `sealBadge` passed a literal
                       `opened: 1, verified: 1, tampered: []` to the grader and every opened file
                       drew a clean night. The night's own tally rides the record now, so the badge
                       reports what the reader measured, and a night with a tampered sibling says so. */
                    f.__seal = {
                      boxId: header.boxId,
                      night: header.night,
                      closedAt: header.closedAt,
                      revision: header.revision,
                      consent: r.consent,
                      verified: c.ok,
                      tampered: !c.ok,
                      kind: c.kind || null,
                      nightStatus: outcome.status,
                      nightKind: outcome.kind || null,
                      nightDetail: outcome.detail || null,
                      streams: { opened: outcome.streams.opened, verified: outcome.streams.verified, tampered: outcome.streams.tampered.slice() }
                    };
                    return f;
                  });
                  return { files: files, outcome: outcome };
                });
              }
            );
          });
      })
      .catch(function (e) {
        outcome.status = e && e.refused ? 'FAIL' : 'NOT_RUN';
        outcome.kind = e && e.refused ? e.kind : undefined;
        outcome.detail = e && e.refused ? e.detail : String((e && e.message) || e);
        return { files: [], outcome: outcome };
      })
      .then(function (res) {
        res.outcome.verdict = NS ? NS.verdict(res.outcome) : null;
        res.outcome.badge = NS ? NS.badge(res.outcome) : null;
        seals.push(res.outcome);
        return res;
      });
  }
  /* ∅ A SEAL THIS PAGE COULD NOT OPEN IS NOT AN UNSEALED FOLDER. `NightSeal.badge()` prints
     "unsealed folder — provenance unknown" for every NOT_RUN outcome. That text is right for a
     legacy folder, and other pages read it, so it stays. A header proves the seal exists, so this
     page names the refusal rather than deny the seal. */
  function sealText(outcome, badge) {
    var o = outcome || {};
    if (o.kind === 'seal:unread') return { cls: 'seal-unknown', text: 'sealed file · not read: ' + o.detail };
    if (o.status === 'NOT_RUN' && o.header) {
      return { cls: 'seal-unknown', text: 'sealed · not opened: ' + (o.detail || 'reason unstated') };
    }
    return badge || null;
  }

  function expandSeals(files) {
    var seals = files.filter(isSeal),
      plain = files.filter(function (f) {
        return !isSeal(f);
      });
    if (!seals.length) return Promise.resolve({ files: plain, refused: [] });
    return Promise.all(seals.map(openSeal)).then(function (results) {
      var out = plain.slice(),
        refused = [];
      results.forEach(function (r, i) {
        out = out.concat(r.files);
        if (!r.files.length) refused.push({ file: seals[i], outcome: r.outcome });
      });
      return { files: out, refused: refused };
    });
  }

  /* Run & fuse stays DISABLED until the files are read and classified. Pressed earlier, runAndFuse
     sees an empty ITEMS and returns without a word. The box's Nights page hands a night's files to
     #files and then presses this button once it is enabled, the same contract the batch tools keep. */
  function setRunReady(ok) {
    var b = document.getElementById('runBtn');
    if (b) b.disabled = !ok;
  }
  /* THE NEWEST DROP WINS (Shrike OV-1). Two drops read their files at the same time, and the one that
     finished last took the page: a slow night 1 replaced the night 2 that the reader dropped after it.
     Each drop takes a number, and a result that is not from the newest drop is not shown. */
  var DROP_SEQ = 0;
  function ingest(files, unreadable) {
    var seq = ++DROP_SEQ;
    files = files || [];
    unreadable = unreadable || [];
    /* ∅ AN EMPTY PICK CLEARS THE BOARD, and it states what happened. This returned ahead of the
       four lines below, so a pick the walker filtered to zero readable files left the previous
       night's fused board, its export and its ready pill on screen. A reader then read a stale
       night as the answer to a new pick. */
    if (!files.length && !unreadable.length) {
      FUSION = null;
      FUSED_EXPORT = null;
      SEALS = [];
      ITEMS = [];
      renderManifest();
      renderFusion(null);
      setRunReady(false);
      setStatus('the selection held no file this page reads', 'bad');
      return;
    }
    /* A drop of refusals alone still has something to say, so the reading line never claims a
       count it does not have. The classification status then names the unreadable tally. */
    if (files.length) setStatus('reading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…', 'run');
    else setStatus('the walk read no file, and ' + unreadable.length + ' path' + (unreadable.length === 1 ? '' : 's') + ' refused', 'bad');
    setRunReady(false);
    FUSION = null;
    FUSED_EXPORT = null;
    SEALS = [];
    // the cards of the last run go too: under a new drop they read as its result (Tern #25918)
    renderFusion(null);
    expandSeals(files).then(
      function (ex) {
        if (seq === DROP_SEQ) ingestFiles(ex.files, ex.refused, unreadable, seq);
      },
      function (e) {
        if (seq !== DROP_SEQ) return;
        setRunReady(ITEMS.length > 0);
        setStatus('could not read the files: ' + ((e && e.message) || e), 'bad'); // 'err' had no .pill rule, so a failure drew the neutral pill
      }
    );
  }
  function ingestFiles(files, refused, unreadable, seq) {
    refused = refused || [];
    unreadable = unreadable || [];
    if (!files.length && !refused.length && !unreadable.length) {
      setRunReady(ITEMS.length > 0);
      return;
    }
    Promise.all(
      files.map(function (f) {
        return readText(f).then(
          function (t) {
            f.__text = t;
            if (!wantsBytes(f)) return classify(f, t);
            return readBuffer(f).then(function (buf) {
              f.__buffer = buf;
              return classify(f, t);
            });
          },
          function (e) {
            return { file: f, relPath: WALK.relOf(f), klass: 'error', note: 'read error: ' + e.message };
          }
        );
      })
    ).then(function (items) {
      if (seq !== DROP_SEQ) return;
      // a refused seal is an item too: listed under `error` with its refusal kind, never dropped silently
      refused.forEach(function (rf) {
        var b = sealText(rf.outcome, rf.outcome.badge) || {};
        items.push({
          file: rf.file,
          relPath: WALK.relOf(rf.file),
          klass: 'error',
          note: b.text || (rf.outcome.kind ? rf.outcome.kind + ': ' + rf.outcome.detail : rf.outcome.detail || 'seal not opened'),
          seal: rf.outcome
        });
      });
      /* ∅ A PATH THE WALK COULD NOT READ IS AN ITEM TOO, listed under `error` with the reason the
         browser gave. It carries no File, and the row renderer reads `it.file || {}`. */
      unreadable.forEach(function (u) {
        items.push({ file: null, relPath: u.path, klass: 'error', note: 'the browser refused this path: ' + u.reason });
      });
      ITEMS = items;
      renderManifest();
      setRunReady(ITEMS.length > 0);
      var counts = tally();
      setStatus(classifyStatus(counts), counts.error ? 'bad' : 'idle');
    });
  }

  // The status line after classification names EVERY klass tally() counts. It used to print four of the
  // five and omit `error`, so a drop where a file failed to read or a seal was refused read as a clean
  // count in a neutral pill. The manifest listed the item; the summary hid it.
  function classifyStatus(counts) {
    var t = counts.raw + ' raw · ' + counts.export + ' node-export · ' + counts.ambiguous + ' ambiguous · ' + counts.unknown + ' set aside';
    if (counts.error) t += ' · ' + counts.error + ' unreadable';
    return t;
  }

  function tally() {
    var c = { raw: 0, export: 0, ambiguous: 0, unknown: 0, error: 0 };
    ITEMS.forEach(function (it) {
      c[it.klass] = (c[it.klass] || 0) + 1;
    });
    return c;
  }

  // ── RUN & FUSE ──────────────────────────────────────────────────────────
  async function runAndFuse() {
    if (!ITEMS.length) return;
    // DEEP-AUDIT-II §10.1 — this used to be three hand-written needPulse/needOxy/needHrv blocks, so
    // ECG / PPG / CGM / CPAP files reached emitNodeExport() with NO host booted. Their shims existed
    // and were never called; the resulting throw was caught into a per-file 'run error' that blamed a
    // co-load which is demonstrably present in the src.html, and the run continued while the file
    // vanished from exports[]. The needed hosts are now derived from what was actually dropped, so a
    // signal the orchestrator advertises via canEmit() is a signal it has really booted.
    clearRunState(ITEMS);
    var seq = DROP_SEQ;
    var needTypes = [];
    ITEMS.forEach(function (it) {
      var st = it.klass === 'raw' ? it.signalType : it.klass === 'ambiguous' && it.resolvedTo ? it.resolvedTo.signalType : null;
      if (st && ORCH.canEmit(st) && needTypes.indexOf(st) < 0) needTypes.push(st);
    });
    var hostFail = {},
      wins = {};
    if (needTypes.length) {
      setStatus('loading compute for ' + needTypes.join(', ') + '…', 'run');
      var booted = await ORCH.bootHosts(needTypes);
      // a drop made during the boot owns the page: this run would fuse that drop with the hosts of this one
      if (seq !== DROP_SEQ) return;
      booted.forEach(function (b) {
        if (b.ok) wins[b.type] = b.win;
        else hostFail[b.type] = b.error;
      });
      /* A failed host is reported against the files that needed it (below), NOT as a whole-run abort:
         one unavailable node must not discard the other signals in a mixed drop. That held for one
         failed host of two and not for ALL of them: the run returned here, and node-exports that
         need no host went unfused (OV-3). The run goes on; each end status names the failed hosts. */
      var failed = Object.keys(hostFail);
      if (failed.length) setStatus(failed.length + ' host(s) unavailable — continuing with the rest', 'run');
    }
    setStatus('routing → running nodes → fusing…', 'run');

    var exports = []; // { json, label, from }
    /* ∅ Row OC-1 F1: `emitNodeExport()` answers NULL for a frame whose node compute measured
       nothing (`HRVDex.compute` does so when no row carries a usable stamp). The two pushes below
       used to take that null, the array guard tested LENGTH, and the Integrator answered each null
       with an empty record list and one warning. Two raw files that both measured nothing then
       printed `fused 0 recordings` in the DONE pill: a success sentence over a cohort that produced
       no document. The push now takes an export that carries one, a refused file keeps its own run
       note, and the status counts the refusals beside the recordings. */
    var noExport = []; // relPaths whose node compute answered no export
    var _cpapRan = false; // one night = one EDF set, run once (see the cpap branch below)
    var _accRan = false; // every ACC of the drop is routed in ONE pass (see the acc branch below)
    for (var i = 0; i < ITEMS.length; i++) {
      var it = ITEMS[i];
      try {
        if (it.klass === 'export') {
          exports.push({ json: it.json, label: it.relPath, from: 'node-export ' + it.node });
        } else if (it.klass === 'raw' || (it.klass === 'ambiguous' && it.resolvedTo)) {
          var adapter = it.klass === 'raw' ? it.adapter : it.resolvedTo.adapter;
          var sigType = it.klass === 'raw' ? it.signalType : it.resolvedTo.signalType;
          var _hn = hostNote(sigType, hostFail);
          if (_hn) {
            it.runNote = _hn;
            continue;
          }
          var ctx = { files: [it.relPath] };
          // parse helpers the adapters need, taken from the host actually booted for this signal
          if (sigType === 'rr' && wins.rr) ctx.parseRRInput = wins.rr.parseRRInput;
          if (sigType === 'spo2' && wins.spo2) ctx.parseCSV = wins.spo2.parseCSV;
          if (sigType === 'hrv' && wins.hrv && wins.hrv.HRVDex) ctx.parseRows = wins.hrv.HRVDex.parseRows;
          /* CPAP is BINARY and MULTI-FILE: one night is a set of EDFs (BRP/PLD/SA2 + EVE/CSL) that the
             adapter groups by its own §F4 session rule. So hand it EVERY dropped EDF's bytes at once and
             run it ONCE — running per-file would re-decode the same night N times and emit N duplicate
             exports for the Integrator to dedupe. The remaining EDF items are marked as folded rather
             than left blank: a file that was consumed must say so, never vanish from the manifest. */
          if (sigType === 'cpap') {
            if (_cpapRan) {
              it.outcome = 'folded';
              it.runNote = 'folded into the CPAP session run above (one night = one EDF set)';
              continue;
            }
            var _bufs = [];
            for (var bi = 0; bi < ITEMS.length; bi++) {
              var bit = ITEMS[bi];
              var bsig = bit && (bit.klass === 'raw' ? bit.signalType : bit.resolvedTo && bit.resolvedTo.signalType);
              if (bsig === 'cpap' && bit.file && bit.file.__buffer) _bufs.push({ name: bit.file.name, buffer: bit.file.__buffer });
            }
            if (!_bufs.length) {
              it.runNote = 'EDF bytes unavailable (file could not be read as an ArrayBuffer)';
              continue;
            }
            ctx.buffers = _bufs;
            ctx.files = _bufs.map(function (b) {
              return b.name;
            });
            _cpapRan = true;
          }
          /* ACC → MotionDex (2026-10-18). MotionDex reads a chest ACC and an arm ACC as ONE recording, so
             every ACC item is parsed in one pass and ORCH.pairMotionFrames joins each chest frame to the
             arm frame whose time span overlaps it longest. The arm item a chest run consumed is marked as folded,
             never left blank. Each ACC also stays an ECG/PPG companion: pairCompanions reads the whole drop. */
          if (sigType === 'acc') {
            if (_accRan) continue; // already parsed in the pass below; its runNote/computed are set there
            _accRan = true;
            var _aEnts = [],
              _aItems = [];
            for (var ai = 0; ai < ITEMS.length; ai++) {
              var ait = ITEMS[ai];
              if (ait && ait.file) _aEnts.push({ name: ait.file.name, text: ait.file.__text });
              var asig = ait && (ait.klass === 'raw' ? ait.signalType : ait.resolvedTo && ait.resolvedTo.signalType);
              if (asig === 'acc') _aItems.push(ait);
            }
            if (!wins.acc) {
              _aItems.forEach(function (x) {
                x.runNote = 'acc compute host unavailable: ' + (hostFail.acc || 'MotionDex not loaded');
              });
              continue;
            }
            var _aFrames = [];
            _aItems.forEach(function (x) {
              var actx = { files: [x.relPath], parseSensorXYZ: wins.acc.MotionDex.parseSensorXYZ };
              var ac = ORCH.pairCompanions('acc', x.file.name, _aEnts);
              if (ac) actx.companions = ac;
              var afr = REG.runAdapter(x.klass === 'raw' ? x.adapter : x.resolvedTo.adapter, x.file.__text, actx);
              var av = SF.validateFrame(afr);
              x.frame = afr;
              x.valid = av;
              if (afr && afr.usable && av.ok) {
                afr.__item = x;
                _aFrames.push(afr);
              } else x.runNote = afr && !afr.usable ? 'unusable frame: ' + (afr.reason || '?') : av.errors.join('; ');
            });
            ORCH.pairMotionFrames(_aFrames).forEach(function (afr) {
              try {
                var aexp = ORCH.emitNodeExport(afr);
                if (aexp && aexp.schema && aexp.schema.ingest) aexp.schema.ingest.via = 'OverDex';
                afr.__item.computed = aexp;
                if (aexp) {
                  exports.push({ json: aexp, label: afr.__item.relPath, from: 'computed ' + afr.provenance.adapter });
                } else {
                  afr.__item.runNote = 'the MotionDex compute answered no export — this file reached the fusion with no document';
                  afr.__item.outcome = 'empty';
                  noExport.push(afr.__item.relPath);
                }
                if (afr.partner) {
                  afr.partner.__item.outcome = 'folded';
                  afr.partner.__item.runNote = 'folded into the MotionDex run of ' + afr.__item.relPath + ' (the two ACC streams of one night are one recording)';
                }
              } catch (ae) {
                afr.__item.runNote = 'run error: ' + ae.message;
              }
            });
            continue;
          }
          // companion-bundle ingest (ECG/PPG multi-file): pair matched device sidecars by filename
          // stamp across the walked drop so the adapter attaches them to the frame (HANDOFF §2(b)).
          /* THE LANE LIST IS THE BUG SURFACE, so it is read from the ONE table rather than repeated: a
             type present in `_COMPANION_KINDS` and absent from this condition pairs nothing, silently, in
             this host only — and the two hosts would then disagree about the same drop. `spo2` joining
             (the O2Ring waveform's 1 Hz calibration partner) is what made that concrete. */
          if (ORCH && typeof ORCH.pairCompanions === 'function' && typeof ORCH.companionKinds === 'function' && ORCH.companionKinds(sigType).length) {
            var _ents = [];
            for (var ci = 0; ci < ITEMS.length; ci++) {
              var cit = ITEMS[ci];
              if (cit && cit.file) _ents.push({ name: cit.file.name, text: cit.file.__text });
            }
            var comps = ORCH.pairCompanions(sigType, it.file.name, _ents);
            if (comps) ctx.companions = comps;
          }
          var frame = REG.runAdapter(adapter, it.file.__text, ctx);
          var valid = SF.validateFrame(frame);
          it.frame = frame;
          it.valid = valid;
          if (frame && frame.usable && valid.ok && ORCH.canEmit(sigType)) {
            var exp = ORCH.emitNodeExport(frame); // signalType-dispatched (rr/spo2/hrv) — §-II 4
            if (exp && exp.schema && exp.schema.ingest) exp.schema.ingest.via = 'OverDex';
            it.computed = exp;
            if (exp) {
              exports.push({ json: exp, label: it.relPath, from: 'computed ' + frame.provenance.adapter });
            } else {
              it.runNote = 'the ' + sigType + ' compute answered no export — this file reached the fusion with no document';
              it.outcome = 'empty';
              noExport.push(it.relPath);
            }
          } else {
            it.runNote = frame && !frame.usable ? 'unusable frame: ' + (frame.reason || '?') : valid && !valid.ok ? valid.errors.join('; ') : 'no compute path for ' + sigType;
            if (frame && frame.usable && valid.ok) it.outcome = 'no-path'; // nothing ran on this file, so it did not fail
          }
        }
      } catch (e) {
        it.runNote = 'run error: ' + e.message;
      }
    }

    if (!exports.length) {
      var _hfNone = hostFailLine(hostFail);
      setStatus(
        (_hfNone ? _hfNone + ' · ' : '') +
          (noExport.length
            ? noExport.length + ' file(s) ran and their node compute answered no export — nothing fusible: ' + noExport.slice(0, 3).join(', ') + (noExport.length > 3 ? ', …' : '')
            : _hfNone
              ? 'nothing fusible'
              : 'nothing fusible — drop raw RR / O2Ring files or node-export JSON') +
          fileTallyLine(ITEMS),
        'bad'
      );
      renderManifest();
      renderFusion(null, []);
      return;
    }

    // ── feed the Integrator (the exact public seam integrator-app.js uses) ──
    var RECS = [],
      WARN = [];
    exports.forEach(function (e) {
      var res = D.normalizeFile(e.json, e.label);
      (res.warnings || []).forEach(function (w) {
        WARN.push(w);
      });
      if (res.recs && res.recs.length) {
        var dd = D.dedupeRecs(RECS, res.recs);
        (dd.warns || []).forEach(function (w) {
          WARN.push(w);
        });
        dd.kept.forEach(function (r) {
          RECS.push(r);
        });
      }
    });
    FUSION = D.runFusion(RECS, { toleranceSec: 120 });
    FUSED_EXPORT = D.buildFusionExport(RECS, FUSION);

    renderManifest();
    renderFusion(FUSION, exports, WARN, RECS);
    setStatus(
      'fused ' +
        RECS.length +
        ' recording' +
        (RECS.length === 1 ? '' : 's') +
        ' · ' +
        FUSION.findings.length +
        ' finding' +
        (FUSION.findings.length === 1 ? '' : 's') +
        (noExport.length ? ' · ' + noExport.length + ' file(s) measured nothing' : '') +
        fileTallyLine(ITEMS) +
        (hostFailLine(hostFail) ? ' · ' + hostFailLine(hostFail) : ''),
      'done'
    );
  }

  // ════════════════════════════════════════════════════════════════════════
  // RENDER
  // ════════════════════════════════════════════════════════════════════════
  var manifestEl, fusionEl, statusEl;
  function setStatus(t, cls) {
    if (statusEl) {
      statusEl.textContent = t;
      statusEl.className = 'pill ' + (cls || 'idle');
    }
  }

  var KLASS_META = {
    raw: { dot: 'teal', tag: 'raw → run', desc: 'adapter recognized — node DSP will run live' },
    export: { dot: 'green', tag: 'node-export', desc: 'ready ganglior.node-export — passes straight to fusion' },
    ambiguous: { dot: 'amber', tag: 'ambiguous', desc: 'two adapters tie — confirm which vendor' },
    unknown: { dot: 'red', tag: 'set aside', desc: 'unrecognized — never guessed' },
    error: { dot: 'red', tag: 'read error', desc: '' }
  };

  function renderManifest() {
    if (!ITEMS.length) {
      manifestEl.innerHTML = '';
      return;
    }
    var order = ['raw', 'export', 'ambiguous', 'unknown', 'error'];
    var groups = {};
    ITEMS.forEach(function (it, i) {
      it._idx = i;
      (groups[it.klass] = groups[it.klass] || []).push(it);
    });
    var html = '';
    order.forEach(function (k) {
      var g = groups[k];
      if (!g || !g.length) return;
      var meta = KLASS_META[k];
      html += '<div class="grp">';
      html +=
        '<div class="grphead"><span class="dot ' +
        meta.dot +
        '"></span>' +
        '<span class="grptag">' +
        meta.tag +
        '</span><span class="grpn">' +
        g.length +
        '</span>' +
        '<span class="grpdesc">' +
        esc(meta.desc) +
        '</span></div>';
      g.forEach(function (it) {
        var right = '';
        if (k === 'raw')
          right =
            '<span class="vendor">' +
            esc(it.vendor) +
            '</span> <span class="sig">' +
            esc(it.signalType) +
            '</span> ' +
            nodeLabel(it.node) +
            runDetail(it, esc, _computedDetail) +
            (it.frame && it.frame.provenance && it.frame.provenance.warnings && it.frame.provenance.warnings.length
              ? ' <span class="warn">· ' + esc(it.frame.provenance.warnings.join(' · ')) + '</span>'
              : '');
        else if (k === 'export') right = '<b>' + esc(it.node) + '</b> <span class="muted">' + (it.nRecs > 1 ? it.nRecs + ' recs' : '1 rec') + '</span>';
        else if (k === 'ambiguous') right = ambiguousControl(it) + runDetail(it, esc, _computedDetail);
        else right = '<span class="muted">' + esc(it.note || '') + '</span>';
        html += '<div class="row">' + sealBadge(it) + '<span class="path">' + esc(it.relPath) + '</span><span class="rt">' + right + '</span></div>';
      });
      html += '</div>';
    });
    manifestEl.innerHTML = html;
  }

  /* The provenance badge — inline, immediately BEFORE the label, the evidence-badge placement
     (CLAUDE.md §🎫 placement 2). Three texts, none fabricated: a verified sealed stream, a tampered
     stream by name, and the honest default for everything that did not come out of a seal. */
  function sealBadge(it) {
    var NS = window.NightSeal;
    var f = it.file || {};
    var s = f.__seal;
    var b;
    if (it.seal) b = sealText(it.seal, it.seal.badge || (NS ? NS.badge(it.seal) : null));
    else if (s)
      b = s.tampered
        ? { cls: 'seal-bad', text: 'TAMPERED: ' + f.name }
        : NS
          ? s.streams
            ? NS.badge({ status: s.nightStatus || 'PASS', kind: s.nightKind || undefined, detail: s.nightDetail || undefined, header: { boxId: s.boxId, closedAt: s.closedAt }, streams: s.streams })
            : { cls: 'seal-unknown', text: 'sealed stream — the record carries no stream count, so none is claimed' }
          : null;
    else b = { cls: 'seal-unknown', text: 'unsealed folder — provenance unknown' };
    if (!b) return '';
    return '<span class="seal ' + esc(b.cls) + '" title="' + esc(b.text) + '">' + esc(b.text) + '</span> ';
  }

  function ambiguousControl(it) {
    var cands = it.route.candidates.slice(0, 4);
    var opts =
      '<option value="">— confirm vendor —</option>' +
      cands
        .map(function (c, ci) {
          return (
            '<option value="' +
            ci +
            '"' +
            (it.resolvedTo && it.resolvedTo.adapter === c.adapter ? ' selected' : '') +
            '>' +
            esc(c.vendor) +
            ' / ' +
            esc(c.signalType) +
            ' (' +
            c.confidence.toFixed(2) +
            ')</option>'
          );
        })
        .join('') +
      '<option value="skip"' +
      (it.skipped ? ' selected' : '') +
      '>skip — set aside</option>';
    return '<select class="ambsel" data-idx="' + it._idx + '">' + opts + '</select> <span class="muted">' + esc(it.note) + '</span>';
  }

  /* ∅ A CAPPED LIST NAMES WHAT IT CUT. A slice drew the first N rows, so a longer list read as a
     list of exactly N. One helper writes the remainder for every capped list on this page. */
  function moreLine(total, cap, noun) {
    var rest = total - cap;
    if (rest <= 0) return '';
    return '<div class="small muted">· ' + rest + ' more ' + noun + (rest === 1 ? '' : 's') + ' not drawn — this list shows the first ' + cap + ' of ' + total + '.</div>';
  }

  function renderFusion(fusion, exports, warns, recs) {
    if (!fusion) {
      fusionEl.innerHTML = '';
      fusionEl.style.display = 'none';
      return;
    }
    fusionEl.style.display = 'block';
    var ap = fusion.apnea,
      hrv = fusion.hrv,
      w = fusion.window;
    var nodes = fusion.nodes || [];

    // DEEP-AUDIT §21 — OverDex rendered a fused CLINICAL KPI grid while loading no badge engine at
    // all. These are cross-node fusion outputs that belong to no single node's registry, so they are
    // graded the way integrator-render.js grades its own: the fusion layer's epistemic tier on the
    // shared 5-level ladder, rendered through the SAME MetricRegistry.badge so the disc is
    // byte-identical to every node. Counted quantities are `measured`; the corroborated apnea index
    // is `emerging` — the exact tier the Integrator gives the same number.
    var STAT_EV = {
      'recordings fused': { ev: 'measured', cite: 'Count of recordings that routed to a node and produced an export — a counted quantity, not a model.' },
      'overlap, ≥2 nodes': { ev: 'measured', cite: 'Minutes where at least two recordings run at once on the shared clock, merged so no minute counts twice — counted, not modelled.' },
      'cross-signal findings': { ev: 'measured', cite: 'Count of coincidences the Integrator confirmed inside the overlap window.' },
      /* Inherited VERBATIM from `integrator-render.js` `FINDING_EVIDENCE.hrv_consensus` — the same
         number, the same tier, the same cite. §🎫: a tier is a node fact, so OverDex copies the
         owner's grade and never forms its own. The per-metric divergence block below rendered
         `RMSSD 12% · SDNN 9%` with no disc while every `stat()` beside it carried one. */
      'HRV consensus': {
        ev: 'emerging',
        cite: 'Cross-device consensus of time-domain HRV (rMSSD / SDNN; Task Force 1996). Divergence flags a QC conflict, not a disease state.'
      },
      'confirmed apnea idx': {
        ev: 'emerging',
        cite: 'Cross-signal corroboration — O₂ desaturation ⟷ autonomic surge in a directional window (AASM ODI framing; Azarbarzin 2019). A corroboration signal, not a scored AHI.'
      }
    };
    /* Each finding row prints a confidence, and the Integrator grades that number BY FINDING TYPE
       (`integrator-render.js` TYPE_EV → FINDING_EVIDENCE). OverDex does not carry
       `integrator-render.js`, so the five entries are inherited VERBATIM here, as
       `STAT_EV['HRV consensus']` already is. §🎫: a tier is the owner's fact, never OverDex's own. */
    var FINDING_EV = {
      confirmed_apnea_event: {
        ev: 'emerging',
        cite: 'Cross-signal corroboration — O₂ desaturation ⟷ autonomic surge in a directional window (AASM ODI framing; Azarbarzin 2019). A corroboration signal, not a scored AHI.'
      },
      glucose_autonomic_correlation: { ev: 'heuristic', cite: 'Directional night-to-night association between glucose variability and autonomic load. Hypothesis-generating, not causal.' },
      periodic_breathing: {
        ev: 'experimental',
        cite: 'Cross-signal corroboration of periodic breathing / Cheyne–Stokes — SpO₂ oscillation (OxyDex), device flow (CPAPDex), and/or cardiac CVHR (ECGDex). Tier-weighted, down-weighted; a corroboration signal, not a scored CSR index.'
      },
      staging_disagreement: {
        ev: 'heuristic',
        cite: 'Disagreement between per-node sleep-stage ESTIMATES (from the heart beat or from oximetry, not EEG). Inherits the weaker tier of the two it compares: the REM minutes of the ECGDex stage network (experimental) and the OxyDex REM proxy (heuristic). A flag that two estimates disagree — never evidence that either is right, and not a staging claim.'
      },
      sleep_wake_unreconciled: {
        ev: 'heuristic',
        cite: 'Two sleep/wake numbers for one night on different clocks — OxyDex counts the motion-quiet share of the RECORDING, ECGDex counts wake minutes inside the STAGED span. Both are reported with their basis; no gap is computed, because converting one onto the other misses ECGDex total sleep time by a median 58 min over 76 nights. A reconciliation flag, never a wake measurement.'
      }
    };
    /* ∅ A FAIL-OPEN BADGE DRAWS AN UNGRADED NUMBER (BD-1, board finding 312). Both arms returned
       '' — an absent engine and an undeclared label — so the figure beside it read as if no tier
       applied to it, and a NEW finding type would ship bare with nothing to read. Each arm names
       itself now, in the shape `integrator-render.js:1511` uses for a slot that carries no disc. */
    function _evWords(why) {
      return '<span class="ev-none" title="' + esc(why) + '">tier not stated</span> ';
    }
    function statBadge(label) {
      var R = window.MetricRegistry,
        e = STAT_EV[label];
      if (e && R && R.badge) return R.badge(e.ev, e.cite);
      return _evWords(e ? 'The evidence engine did not load, so this figure carries no tier.' : 'This page declares no evidence entry for ' + label + ', so the figure carries no tier.');
    }
    function findingBadge(f) {
      var R = window.MetricRegistry,
        t = String((f && f.type) || ''),
        e = FINDING_EV[t];
      if (e && R && R.badge) return R.badge(e.ev, e.cite);
      return _evWords(
        e
          ? 'The evidence engine did not load, so this confidence carries no tier.'
          : 'The fusion layer grades a finding by its type, and this page holds no tier for "' + t + '", so the confidence carries no tier.'
      );
    }
    function stat(label, val, cls, sub) {
      return (
        '<div class="stat">' +
        '<div class="sv ' +
        (cls || '') +
        '">' +
        val +
        '</div><div class="sl">' +
        statBadge(label) +
        esc(label) +
        '</div>' +
        (sub ? '<div class="ssub">' + esc(sub) + '</div>' : '') +
        '</div>'
      );
    }
    /* 2026-11-11 review: a finding the null model puts at or below chance is NOT asserted (the Integrator's own
       KPI says so), yet this page titled it "Confirmed Apnea Event" and showed the index with no reason. */
    function findingType(f) {
      var t = String(f.type || '').replace(/_/g, ' ');
      return f.belowChance ? t.replace(/^confirmed\s+/i, 'candidate ') + ' · not asserted' : t;
    }
    var nBelow = fusion.findings.filter(function (f) {
      return f.belowChance;
    }).length;

    var html =
      '<div class="fhead"><span class="eyebrow">fused result · Ganglior</span>' +
      '<h2>One folder in, one fused picture out</h2>' +
      '<div class="fsub">Every routed file ran through its node and converged on the Integrator via the <code>ganglior.node-export</code> contract — the same seam the Integrator always uses. No node knew OverDex was here.</div></div>';

    html += '<div class="statgrid">';
    html += stat('recordings fused', recs ? recs.length : nodes.length);
    html += stat('overlap, ≥2 nodes', w.overlapUnionMin != null ? w.overlapUnionMin + ' min' : '—');
    html += stat('cross-signal findings', fusion.findings.length, fusion.findings.length > nBelow ? 'teal' : 'muted', nBelow ? nBelow + ' at or below chance, not asserted' : '');
    var apTile = apneaTileText(ap);
    html += stat('confirmed apnea idx', apTile.value, apTile.cls, apTile.sub);
    html += '</div>';

    /* CROSS-DEVICE-CLOCK-SKEW §3.1 on the Nights-page path: OverDex read no `clockSkew` at all, so a
       fitted correction moved a node with no word on this page. The lines come from the same helper
       as the Integrator banner. This page has no finding banner, so each applied node has its line here,
       and so has each held finding and each pair of clocks that names no node (board #20954, OV-2). */
    var _cs = fusion.clockSkew || null;
    var _al = fusion.clockAlignment || null;
    var _skewLines = skewAppliedLines(_cs).concat(skewHeldLines(_cs), skewPairLines(_cs, _al), clockAlignmentLines(_al));
    if (_skewLines.length) {
      html += '<div class="block"><div class="bt">Clock correction</div>';
      _skewLines.forEach(function (l) {
        html += '<div class="fnote warn">' + esc(l) + '</div>';
      });
      html += '</div>';
    }
    /* The card date of a SHIFTED node comes from its corrected window, so a CPAP whose clock ran
       82 min ahead no longer reads as the next calendar day. Display only: the DSP's `date` stays the
       device's own, and `computeHash` does not move. */
    var _shifted = {};
    ((_cs && _cs.applied) || []).concat((fusion.clockAlignment && fusion.clockAlignment.applied) || []).forEach(function (a) {
      if (a && a.node) _shifted[a.node] = true;
    });
    function cardDate(n) {
      if (_shifted[n.node] && n.window && n.window.startMs != null && isFinite(n.window.startMs) && D && D.fmtDate) return D.fmtDate(n.window.startMs) + ' · clock-corrected';
      return n.date || (n.dateUnknown ? 'date unknown' : '');
    }

    // nodes fused
    html += '<div class="block"><div class="bt">Nodes on the bus</div><div class="chips">';
    nodes.forEach(function (n) {
      var col = D.nodeColor(n.node);
      html +=
        '<span class="chip" style="--c:' +
        col +
        '"><span class="cdot"></span>' +
        esc(n.node) +
        '<span class="cmeta">' +
        esc(cardDate(n)) +
        ' · ' +
        (n.nEvents == null ? 'no event channel' : n.nEvents + ' ev') +
        '</span></span>';
    });
    html += '</div></div>';

    /* ∅ THE EXCLUDED NODES ARE A FACT ABOUT EVERY NIGHT, not an empty one alone. This line printed
       in the no-findings branch only, so a night WITH findings hid the nodes that overlapped
       nothing. A reader read the findings as the whole bus. */
    var exclLine = w && w.nodesExcluded && w.nodesExcluded.length ? 'Excluded (overlap nothing): ' + esc(w.nodesExcluded.join(', ')) + '.' : '';
    /* KL-4d-2 — this page runs `ecgdex-dsp.js` without the stage network (a 2.9 MB model file that
       only the ECGDex page inlines), so a long ECG night scored here has no stage answer. The line
       names the record, the reason and the remedy on every night, with findings or without. */
    (w && w.nodesStagingAbsent ? w.nodesStagingAbsent : []).forEach(function (u) {
      exclLine += (exclLine ? ' ' : '') + 'Sleep stages not scored: ' + esc(u.node) + ' — ' + esc(u.reason) + (u.hint ? ' (' + esc(u.hint) + ')' : '') + '.';
    });

    // findings
    if (fusion.findings.length) {
      html += '<div class="block"><div class="bt">Findings</div><div class="findings">';
      fusion.findings.slice(0, 12).forEach(function (f) {
        var conf = f.conf == null ? '—' : f.conf.toFixed(2);
        html +=
          '<div class="finding"><div class="fr1"><span class="ftype">' +
          findingBadge(f) +
          esc(findingType(f)) +
          '</span>' +
          '<span class="ftime">' +
          (f.tMs != null ? fmtClock(f.tMs) : '') +
          '</span>' +
          '<span class="fconf">conf ' +
          conf +
          (f.belowChance ? ' <span class="warn">· below chance</span>' : '') +
          '</span></div>' +
          (f.note ? '<div class="fnote">' + esc(f.note) + '</div>' : '') +
          (f.belowChance ? '<div class="fnote warn">The null model expects at least this many coincidences by chance on this night, so the page does not assert this event.</div>' : '') +
          '</div>';
      });
      html += '</div>' + moreLine(fusion.findings.length, 12, 'finding') + (exclLine ? '<div class="small muted">' + exclLine + '</div>' : '') + '</div>';
    } else {
      html +=
        '<div class="block"><div class="bt">Findings</div><div class="muted small">No cross-signal coincidences in the overlap window — the nodes did not co-witness a fusible event (honest null, not an error). ' +
        exclLine +
        '</div></div>';
    }

    // HRV consensus
    if (hrv && hrv.blocks && hrv.blocks.length) {
      html += '<div class="block"><div class="bt">' + statBadge('HRV consensus') + 'HRV consensus</div>';
      hrv.blocks.forEach(function (b) {
        // 2026-11-11 review: the note quotes the WORSE of RMSSD and SDNN as one figure. Each metric's own
        // spread goes beside it, so a reader can see which metric disagrees.
        var per = [
          ['RMSSD', b.rmssd],
          ['SDNN', b.sdnn]
        ]
          .filter(function (x) {
            return x[1] && x[1].divergencePct != null;
          })
          .map(function (x) {
            return x[0] + ' ' + x[1].divergencePct + '%';
          });
        html +=
          '<div class="small ' +
          (b.qc === 'divergent' ? 'warn' : 'ok') +
          '">' +
          esc(b.window) +
          ' · ' +
          esc(b.nodes.join(' / ')) +
          ' — ' +
          esc(b.note) +
          (per.length ? ' <span class="muted">(per metric: ' + esc(per.join(' · ')) + ')</span>' : '') +
          '</div>';
      });
      html += '</div>';
    }

    // kernel audit + warnings
    if (fusion.kernelAudit && !fusion.kernelAudit.ok) {
      html +=
        '<div class="block warnbox"><b>Kernel drift:</b> ' +
        esc(
          fusion.kernelAudit.mismatches
            .map(function (m) {
              return m.node + ' (' + m.status + ')';
            })
            .join(', ')
        ) +
        ' — built against a different physiology rulebook.</div>';
    }
    if (warns && warns.length) {
      html +=
        '<div class="block"><div class="bt">Ingest notes</div>' +
        warns
          .slice(0, 8)
          .map(function (x) {
            return '<div class="small muted">· ' + esc(x) + '</div>';
          })
          .join('') +
        moreLine(warns.length, 8, 'note') +
        '</div>';
    }

    html +=
      '<div class="ffoot"><button id="dlFused">download fused ganglior.fusion-export →</button>' +
      '<span class="muted small">100% local · the per-node apps are untouched and still open standalone</span></div>';

    fusionEl.innerHTML = html;
    var dl = document.getElementById('dlFused');
    if (dl)
      dl.addEventListener('click', function () {
        // Name through the shared exportName() — recording-anchored to the fusion window start (getUTC*),
        // span-aware. The old now() fallback stamped an UNDATED export with the date of the click: a
        // Clock-Contract fabrication that integrator-app.js already dropped for exactly this reason.
        // No window start → 'undated' (honest). DEEP-AUDIT §17.
        var ws = FUSION && FUSION.window.startMs != null ? FUSION.window.startMs : null;
        var we = FUSION && FUSION.window.endMs != null ? FUSION.window.endMs : null;
        var span = ws != null && we != null ? Math.round((we - ws) / 864e5) : null;
        download(exportName({ node: 'OverDex', t0Ms: ws, kind: 'summary', ext: 'json', spanDays: span }), FUSED_EXPORT);
      });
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

  // ════════════════════════════════════════════════════════════════════════
  // WIRE
  // ════════════════════════════════════════════════════════════════════════
  function wire() {
    manifestEl = document.getElementById('manifest');
    fusionEl = document.getElementById('fusion');
    statusEl = document.getElementById('status');
    var dropEl = document.getElementById('drop');
    var dirInput = document.getElementById('dir');
    var fileInput = document.getElementById('files');
    var runBtn = document.getElementById('runBtn');

    dropEl.addEventListener('click', function () {
      dirInput.click();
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
      if (!e.dataTransfer) return;
      WALK.fromDataTransfer(e.dataTransfer).then(
        function (walked) {
          ingest(walked.files, walked.refused);
        },
        /* The walk files a refused file or folder instead of rejecting, so this arm catches what
           is left: a throw from the entry API itself. A rejection with no handler printed NOTHING,
           so the page kept the previous night on screen. It names the error and draws the bad
           pill, like the seal arm in ingest(). */
        function (err) {
          setStatus('could not read the drop: ' + ((err && err.message) || err), 'bad');
        }
      );
    });
    dirInput.addEventListener('change', function () {
      ingest(WALK.fromInput(dirInput.files));
      dirInput.value = '';
    });
    if (fileInput) {
      // a sealed night is one file — the loose-file picker accepts it beside anything else
      var acc = fileInput.getAttribute('accept');
      if (!acc || acc.indexOf('.tepna') < 0) fileInput.setAttribute('accept', (acc ? acc + ',' : '') + '.tepna,*/*');
      fileInput.addEventListener('change', function () {
        ingest(WALK.fromInput(fileInput.files));
        fileInput.value = '';
      });
    }
    // The card prompt: an inline form (never window.prompt), shown on the FIRST sight of a
    // (boxId, keyId) and remembered in IndexedDB. The verifier bypasses it through OverDex.seals.setCard.
    var cardEl = document.getElementById('cardPrompt');
    CARD_PROMPT = function (header) {
      if (!cardEl) return Promise.resolve(null);
      return new Promise(function (resolve) {
        cardEl.style.display = 'block';
        cardEl.querySelector('.cp-box').textContent = header.boxId + ' · key ' + header.keyId + ' · night ' + header.night;
        var code = cardEl.querySelector('.cp-code'),
          fp = cardEl.querySelector('.cp-fp'),
          err = cardEl.querySelector('.cp-err');
        var done = function (val) {
          cardEl.style.display = 'none';
          ok.onclick = cancel.onclick = null;
          resolve(val);
        };
        var ok = cardEl.querySelector('.cp-ok'),
          cancel = cardEl.querySelector('.cp-cancel');
        ok.onclick = function () {
          try {
            var key = window.NightSeal.decodeCardCode(code.value);
            var f = String(fp.value || '').trim();
            if (!/^sha256\/[0-9a-f]{64}$/.test(f)) throw new Error('the fingerprint is the sha256/… line printed on the card');
            done({ cardKeyHex: window.NightSeal.hex(key), fingerprint: f });
          } catch (e) {
            err.textContent = String((e && e.message) || e);
          }
        };
        cancel.onclick = function () {
          done(null);
        };
      });
    };
    runBtn.addEventListener('click', runAndFuse);

    // ambiguous-route confirmation
    manifestEl.addEventListener('change', function (e) {
      var sel = e.target.closest && e.target.closest('select.ambsel');
      if (!sel) return;
      var it = ITEMS[+sel.getAttribute('data-idx')];
      var v = sel.value;
      if (v === '') {
        it.resolvedTo = null;
        it.skipped = false;
      } else if (v === 'skip') {
        it.resolvedTo = null;
        it.skipped = true;
      } else {
        var c = it.route.candidates[+v];
        it.resolvedTo = { adapter: c.adapter, signalType: c.signalType, vendor: c.vendor };
        it.skipped = false;
      }
    });

    // adapter inventory
    var inv = document.getElementById('adapters');
    if (inv && REG) {
      inv.innerHTML = REG.list()
        .map(function (a) {
          return '<span class="adp"><b>' + esc(a.id) + '</b> <span class="muted">' + esc(a.signalType) + '</span> ' + esc(a.vendor) + '</span>';
        })
        .join('');
    }

    // expose for the verifier / programmatic checks
    window.OverDex = {
      ingest: ingest,
      runAndFuse: runAndFuse,
      classify: classify,
      items: function () {
        return ITEMS;
      },
      fusion: function () {
        return FUSION;
      },
      fusedExport: function () {
        return FUSED_EXPORT;
      },
      // CAPTURE-NIGHT-SEAL phase C — what the browser-gates leg reads and drives
      seals: {
        list: function () {
          return SEALS;
        },
        setCard: function (boxId, keyId, card) {
          return window.NightSeal.cards.put(boxId, keyId, card);
        },
        ingestFiles: function (files, unreadable) {
          return ingest(files, unreadable);
        }
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
