/*
 * adapters/withings-watch-spo2.js — Tepna vendor adapter: Health Mate watch SpO2 spot reads → SignalFrame(spo2)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * `raw_spo2_auto_spo2.csv` from a Withings Health Mate account export: the watch's
 * automatic blood-oxygen SPOT READS, in the shared `start,duration,value` block
 * grammar (`withings-blocks.js`).
 *
 * A SPOT READ IS NOT AN OVERNIGHT OXIMETRY TRACE, and the frame must not pretend to
 * be one. Measured on the owner's export 2026-11-29: 39,022 samples, no duplicate
 * rows, and a block of one sample carrying a 15 s duration is the common shape — the
 * watch takes a reading when it decides to, minutes or hours apart. OxyDex's night
 * metrics (ODI, desaturation runs, time under a threshold) are defined over a
 * CONTINUOUS trace at a known rate; run them over spot reads and every one of them
 * is a number computed over a signal that was not recorded. So this is an
 * irregularly-sampled `spo2` frame — per-sample stamps in `tsMs`, `fs` null — exactly
 * as `welltory-summary.js` carries an HRV spot read, and a consumer that needs a rate
 * finds none rather than a convenient one.
 *
 * The frame's `signalType` is `spo2`, which OxyDex DOES own, so a host CAN route it to
 * a node. `fs: null` is NOT a guard, because OxyDex does not read it. The guard is
 * `spotReads: true`: `emitSpO2NodeExport` (`signal-orchestrate.js`) refuses a frame that
 * carries it and names the reason. The adapter also says so in `provenance.derivedNote`
 * and in the warning it always pushes.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  var VENDOR = 'Withings';
  var DEVICE = 'Watch (Health Mate export, raw_spo2_auto_spo2.csv — automatic spot reads)';
  /* A plausibility tripwire that counts and never rewrites (see `withings-bed-hr.js`).
     Measured 2026-11-29 on 39,022 samples of the owner's export: 0 outside [50, 100] %
     and 0 equal to zero. A reading of 0 % is not treated as absence — §∅ forbids keying
     absence off a value, and absence here is a sample that is simply not there. */
  var SPO2_MIN = 50,
    SPO2_MAX = 100;

  REG.registerAdapter({
    id: 'withings-watch-spo2',
    signalType: 'spo2',
    vendor: VENDOR,
    device: DEVICE,
    /* By FILENAME over a block-grammar header (see `withings-bed-hr.js` for why the header
       cannot discriminate). `oxydex-spo2.js` scores 0.95 on an O2Ring night CSV, which has a
       different header entirely, so there is no tie to break: the two adapters never both
       score above 0 on one file. */
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var W = root.WithingsBlocks;
      if (!W || !W.looksLikeBlocks(headText || '')) return 0;
      if (/raw_spo2_auto_spo2\.csv$/i.test(name)) return 0.95;
      if (/^raw_spo2_auto_spo2\b/i.test(name)) return 0.9;
      return 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'withings-watch-spo2', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      var W = root.WithingsBlocks;
      if (!W || typeof W.parseBlocks !== 'function') {
        return root.SignalFrame.toSignalFrame('spo2', { usable: false, reason: 'withings-watch-spo2: WithingsBlocks is not in this realm (load withings-blocks.js before the adapters)' }, prov);
      }
      var b = W.parseBlocks(text, { clock: ctx.clock });
      if (!b.ok) {
        return root.SignalFrame.toSignalFrame('spo2', { usable: false, reason: 'withings-watch-spo2: ' + b.reason }, prov);
      }
      var outOfRange = 0;
      var samples = b.tsMs.map(function (t, i) {
        var v = b.vals[i];
        if (v !== null && (v < SPO2_MIN || v > SPO2_MAX)) outOfRange++;
        return { tMs: t, v: v, durSec: b.durSec[i], offsetMin: b.offsetMin[i] };
      });
      // ALWAYS pushed, not conditionally: the fact is a property of the format, not of this file.
      prov.warnings.push('automatic SPOT READS, not a continuous trace — `fs` is null and no night oximetry metric (ODI, desaturation runs, time under a threshold) is defined over this frame');
      if (b.duplicates) prov.warnings.push('dropped ' + b.duplicates + ' exact duplicate row' + (b.duplicates === 1 ? '' : 's'));
      if (b.noStamp) prov.warnings.push(b.noStamp + ' row' + (b.noStamp === 1 ? '' : 's') + ' carried no readable stamp and were dropped, never anchored to a neighbour');
      if (b.samplesAbsent) prov.warnings.push(b.samplesAbsent + ' sample' + (b.samplesAbsent === 1 ? '' : 's') + ' carried no value and read null, never 0');
      if (outOfRange) prov.warnings.push(outOfRange + ' sample' + (outOfRange === 1 ? '' : 's') + ' outside ' + SPO2_MIN + '–' + SPO2_MAX + ' %, counted and kept as the vendor wrote them');
      if (b.offsetsSeen.length > 1) prov.warnings.push('the file carries ' + b.offsetsSeen.length + ' distinct UTC offsets; each sample keeps its own in `offsetMin`');
      var twice = W.overlapNote(b);
      if (twice) prov.warnings.push(twice);
      var lost = W.lossNote(b);
      if (lost) prov.warnings.push(lost);
      // ∅ stamps with no value are not a recording: one sample must hold something to read
      var hasValue = b.vals.some(function (v) {
        return v !== null;
      });
      var frame = root.SignalFrame.toSignalFrame(
        'spo2',
        {
          samples: samples,
          fs: null,
          tsMs: b.tsMs,
          t0Ms: b.t0Ms,
          offsetMin: b.offsetMin.length ? b.offsetMin[0] : null,
          usable: hasValue,
          reason: hasValue ? null : samples.length ? 'no SpO2 spot read holds a value (' + samples.length + ' stamped, all absent)' : 'no stamped SpO2 spot read'
        },
        prov
      );
      frame.rowsDropped = { duplicates: b.duplicates, overlapped: b.overlapRows, conflicting: b.conflictRows, noStamp: b.noStamp, malformed: b.malformed, uncounted: b.rowsUncounted };
      frame.rowsRead = b.rowsRead;
      frame.samplesAbsent = b.samplesAbsent;
      frame.samplesLost = b.samplesLost;
      frame.outOfRange = outOfRange;
      frame.offsetsSeen = b.offsetsSeen;
      frame.spotReads = true;
      frame.provenance.derived = true;
      frame.provenance.derivedNote =
        "wrist reflective-PPG SpO2 spot reads at the vendor's own cadence. Emerging tier at best on the evidence ladder and not validated here against a reference oximeter; `spotReads` and a null `fs` say the night metrics do not apply.";
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
