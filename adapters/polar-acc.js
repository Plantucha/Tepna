/*
 * adapters/polar-acc.js — Tepna vendor adapter: Polar ACC → SignalFrame(acc) → MotionDex
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Polar H10 chest strap + Verity Sense armband accelerometer streams, as Polar Sensor Logger
 * (com.j_ware.polarsensorlogger) or the capture host writes them: `…_ACC.txt` with a declared
 * `[mg]` unit, plus the optional `…_ACCRUNS.txt` validity sidecar, the `…_ACCSEAMS.txt` clock-seam
 * sidecar and, for the Verity, `…_GYRO`
 * and `…_MAGN` streams. The ACC is MotionDex's own signal; before this adapter OverDex set it
 * aside and MotionDex was reachable only from a hand-exported node-export JSON.
 *
 * This adapter REFERENCES MotionDex's pure `parseSensorXYZ` (handed in via ctx.parseSensorXYZ,
 * or resolved off the namespaced `MotionDex` global) — it never copies the parser. The ACC stays
 * a companion of the ECG/PPG primaries as well: ECGDex's posture and motion gating read the SAME
 * file through pairCompanions, and routing it here takes nothing away from them.
 *
 * `site` is the body site, read from the device name (H10 = chest, Verity Sense = arm). It picks
 * the MotionDex compute slot (chestAcc vs acc), exactly as motiondex-app.js slotFor() does.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return; // registry must load first

  var VENDOR = 'Polar (Polar Sensor Logger)';

  function siteOf(name) {
    if (/(^|[_\s])H10([_\s]|$)|Polar_H10/i.test(name)) return 'chest';
    if (/Verity|Sense/i.test(name)) return 'arm';
    return null; // unknown device: no slot is guessed (MotionDex reads it as the wrist/arm ACC)
  }

  // Does the file name say Polar? A bare `_ACC` name with an `[mg]` column still routes here, and it names no maker.
  function namesPolar(name) {
    return /polar|verity|h10/i.test(name);
  }

  function parserOf(ctx) {
    if (ctx && typeof ctx.parseSensorXYZ === 'function') return ctx.parseSensorXYZ;
    var M = root.MotionDex;
    return M && typeof M.parseSensorXYZ === 'function' ? M.parseSensorXYZ : null;
  }

  /* One MotionDex epoch (30 s). An ACC stream shorter than this holds no epoch, so the adapter
     refuses it (SO-1, Tern batch 162 F1). */
  var ACC_MIN_SPAN_SEC = 30;

  // rows → seconds on the device counter (relNs) from the first row to the last, or null when an end has no count.
  function deviceSpanSec(rows) {
    var a = rows[0],
      b = rows[rows.length - 1];
    return a && b && isFinite(a.relNs) && isFinite(b.relNs) && b.relNs > a.relNs ? (b.relNs - a.relNs) / 1e9 : null;
  }

  // rows → measured rate over the device span (relNs), else the stamped span; null when neither spans
  // two rows. Never a nominal rate: the delivered ACC rate runs 20.9–202.7 Hz across the corpus.
  function measuredFs(rows) {
    var n = rows.length;
    if (n < 2) return null;
    var a = rows[0],
      b = rows[n - 1],
      dev = deviceSpanSec(rows);
    if (dev != null) return (n - 1) / dev;
    if (a && b && a.tMs != null && b.tMs != null && b.tMs > a.tMs) return (n - 1) / ((b.tMs - a.tMs) / 1000);
    return null;
  }

  REG.registerAdapter({
    id: 'polar-acc',
    signalType: 'acc',
    vendor: VENDOR,
    device: 'H10 / Verity Sense',
    // The maker of THIS file, for the route list: null when the name does not say.
    vendorOf: function (file) {
      return namesPolar(((file && file.name) || '') + '') ? VENDOR : null;
    },
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var head = headText || '';
      // the ACC stream only: the validity sidecar and the other IMU streams are companions, never primaries.
      if (!/_ACC\b|_ACC\./i.test(name) || /_ACCRUNS|_ACCRAW/i.test(name)) return 0;
      var polar = namesPolar(name);
      var mg = /\[\s*mg\s*\]|X\s*\[mg\]/i.test(head);
      if (polar && mg) return 0.97;
      if (polar) return 0.85;
      return mg ? 0.6 : 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var name = (ctx.files && ctx.files[0]) || '';
      var site = siteOf(name),
        known = namesPolar(name);
      var prov = {
        adapter: 'polar-acc',
        vendor: known ? VENDOR : null,
        device: !known ? null : site === 'chest' ? 'H10' : site === 'arm' ? 'Verity Sense' : 'Polar',
        files: ctx.files || null,
        warnings: /** @type {string[]} */ ([])
      };
      if (!known) prov.warnings.push('the file name does not say which device made it, so the vendor and the device are unknown');
      var parse = parserOf(ctx);
      if (!parse) return root.SignalFrame.toSignalFrame('acc', { usable: false, reason: 'polar-acc: no parseSensorXYZ in scope (co-load motiondex-dsp.js)' }, prov);
      var comp = ctx.companions && typeof ctx.companions === 'object' ? ctx.companions : {};
      // SAMPLE-VALIDITY-ENVELOPE §3.2 — the sidecar rides in under its own kind; absent it, the one-argument call.
      // SEAM-SIDECAR-CONSUMPTION §4 — and the clock-seam sidecar beside it, under `accseams` for the
      // slot reason signal-orchestrate's streamKind states. MotionDex places these rows on its own
      // sample axis, so an orchestrated night refuses over a seam the box recorded at arrival.
      var seamsText = typeof comp.accseams === 'string' ? comp.accseams : null;
      var rows = comp.accruns || seamsText ? parse(text, { runsText: comp.accruns || null, seamsText: seamsText }) : parse(text);
      /* ∅ A zero-byte sidecar is present, not absent, and `pairCompanions` now keeps its empty text.
         The parse input does not change, because `parsePinnedRuns` reads an empty text as null. This
         sits BELOW the call because a source-mirror assertion pins a 200-character window between the
         `comp.accseams` read above and the `seamsText` argument. */
      if (comp.accruns === '') prov.warnings.push('ACCRUNS companion present, and it gave no usable data');
      if (seamsText === '') prov.warnings.push('ACCSEAMS companion present, and it gave no usable data');
      rows = Array.isArray(rows) ? rows : [];
      var t0 = null;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i] && rows[i].tMs != null) {
          t0 = rows[i].tMs;
          break;
        }
      }
      var fs = measuredFs(rows);
      /* SO-1 (Tern batch 162 F1) — the frame carries its own span beside `fs`. Eleven stamped rows
         gave a measured rate, so a 0.2 s stub was usable, took the arm slot and anchored the merged
         recording. A stream shorter than one 30 s epoch holds no epoch of MotionDex output, so it
         refuses here and takes no slot.
         PA-1 (Tern #26677) — the span reads the device counter first, as `measuredFs` and the axis of
         MotionDex do, and the host stamps only when the counter gives none. On the stamps alone, a host
         clock that stepped back 1 h refused a 40 min file, and one that stepped forward let a 0.4 s
         stub in. A file with no host stamp has no start time, so it stays refused, under its own name. */
      var tLast = null;
      for (var j = rows.length - 1; j >= 0; j--) {
        if (rows[j] && rows[j].tMs != null) {
          tLast = rows[j].tMs;
          break;
        }
      }
      var devSpan = deviceSpanSec(rows);
      var spanSec = devSpan != null ? devSpan : t0 != null && tLast != null ? (tLast - t0) / 1000 : null;
      var usable = rows.length > 10 && t0 != null && fs != null && spanSec != null && spanSec >= ACC_MIN_SPAN_SEC;
      var frame = root.SignalFrame.toSignalFrame(
        'acc',
        {
          samples: rows, // MotionDex's own row shape; MotionDex.compute() takes the array as parsed
          fs: fs,
          t0Ms: t0,
          usable: usable,
          reason: usable
            ? null
            : rows.length <= 10
              ? 'only ' + rows.length + ' ACC row' + (rows.length === 1 ? '' : 's')
              : t0 == null
                ? 'no ACC row carries a host stamp, so the recording has no start time'
                : spanSec != null && spanSec < 0
                  ? 'the host clock steps back in this file: the last ACC stamp is ' + (-spanSec).toFixed(1) + ' s before the first, and no device counter gives the span'
                  : fs == null || spanSec == null
                    ? 'ACC rows carry no stamped span (rate unmeasurable)'
                    : 'ACC span ' + spanSec.toFixed(1) + ' s is shorter than one ' + ACC_MIN_SPAN_SEC + ' s epoch'
        },
        prov
      );
      frame.site = site;
      frame.spanSec = spanSec;
      /* THE PARSED SIDECAR, CARRIED ACROSS THE FRAME BOUNDARY (§4). `emitAccNodeExport` rebuilds the
         compute input from this frame, so a key hung only on the row array would be a sidecar read
         and then discarded on the orchestrated road. */
      if (rows._seamsSidecar) {
        frame.seamsSidecar = rows._seamsSidecar;
        frame.recordedSeams = rows._recordedSeams;
        if (rows._recordedSeamsReason) frame.recordedSeamsReason = rows._recordedSeamsReason;
      }
      // the Verity's other IMU streams: parsed by the same parser, attached beside the ACC. A bad one warns.
      ['gyro', 'magn'].forEach(function (k) {
        // ∅ presence, never truthiness: a zero-byte companion reaches the parse and warns below.
        if (typeof comp[k] !== 'string') return;
        try {
          var r = parse(comp[k]);
          if (Array.isArray(r) && r.length) frame[k === 'magn' ? 'mag' : 'gyro'] = r;
          // ∅ a companion that is present and gives no row is not an absent companion
          else prov.warnings.push(k.toUpperCase() + ' companion present, and it gave no usable data');
        } catch (e) {
          prov.warnings.push(k.toUpperCase() + ' companion parse failed: ' + ((e && e.message) || e));
        }
      });
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
