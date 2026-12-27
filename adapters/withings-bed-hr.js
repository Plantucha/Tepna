/*
 * adapters/withings-bed-hr.js — Tepna vendor adapter: Health Mate mat heart rate → SignalFrame(hr)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * `raw_bed_hr.csv` from a Withings Health Mate account export: the under-mattress
 * mat's heart rate, one value a minute, in the shared `start,duration,value` block
 * grammar (`withings-blocks.js`, which also holds the de-duplication and the stamp
 * rule this adapter does not repeat).
 *
 * The frame is an IRREGULARLY-sampled `hr` frame — per-sample stamps in `tsMs`, no
 * `fs` — for the reason `welltory-summary.js` gives: the sample spacing is a
 * property of when the device chose to write, not of a sampling clock. The mat
 * writes a run per sleep session and nothing between sessions, and a run's own
 * blocks are a minute apart, so a single `fs` over the file would claim a sample
 * every minute across every waking day the mat recorded nothing.
 *
 * `hr` is an AUXILIARY channel: `SignalSpec.hr.dsp()` is undefined, no node computes
 * over it, and `SignalOrchestrate.canEmit('hr')` is false. So this adapter normalises
 * an ingest; it does not route a night to a node. That is the same standing
 * `adapters/polar-acc.js` had before MotionDex claimed the ACC.
 *
 * NOT A CHEST-STRAP HR, AND NOT COMPARABLE TO ONE. The mat reads a pressure
 * (ballistocardiographic) signal and the number is the vendor's own estimate off it,
 * so it is a `heuristic`-tier vendor derivation on the repo's evidence ladder, not a
 * measured beat count: the frame carries `provenance.derived = true` and says so.
 * CLAUDE.md §🎙️ forbids fusing or comparing two devices' onboard summaries, and this
 * is one.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  var VENDOR = 'Withings';
  var DEVICE = 'Sleep mat (Health Mate export, raw_bed_hr.csv)';
  /* A PLAUSIBILITY TRIPWIRE, NOT A FILTER. It counts and never rewrites: a value outside
     the range stays in `samples` with its own stamp, because a captured byte is immutable
     (CLAUDE.md §∅) and because a filter here would silently delete the evidence of a vendor
     bug. Measured on the owner's export 2026-11-29: 815,059 de-duplicated samples, 0 outside
     [20, 300] bpm and 0 equal to zero — so the counter answers 0 today, and a future export
     that trips it will say so instead of passing quietly. */
  var HR_MIN = 20,
    HR_MAX = 300;

  REG.registerAdapter({
    id: 'withings-bed-hr',
    signalType: 'hr',
    vendor: VENDOR,
    device: DEVICE,
    /* DETECTION IS BY FILENAME, AND IT HAS TO BE. Every raw channel in this export shares the
       one header `start,duration,value` — 27 `raw_bed_*` files, 14 `raw_tracker_*` files and
       the SpO2 pair all carry it — so the header alone cannot tell heart rate from snoring
       intensity. The header is still read, as the guard that this is the block grammar at all;
       a name match over a foreign header scores 0. */
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var W = root.WithingsBlocks;
      if (!W || !W.looksLikeBlocks(headText || '')) return 0;
      if (/raw_bed_hr\.csv$/i.test(name)) return 0.95;
      if (/^raw_bed_hr\b/i.test(name)) return 0.9;
      return 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'withings-bed-hr', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      var W = root.WithingsBlocks;
      if (!W || typeof W.parseBlocks !== 'function') {
        return root.SignalFrame.toSignalFrame('hr', { usable: false, reason: 'withings-bed-hr: WithingsBlocks is not in this realm (load withings-blocks.js before the adapters)' }, prov);
      }
      var b = W.parseBlocks(text, { clock: ctx.clock });
      if (!b.ok) {
        return root.SignalFrame.toSignalFrame('hr', { usable: false, reason: 'withings-bed-hr: ' + b.reason }, prov);
      }
      var outOfRange = 0;
      var samples = b.tsMs.map(function (t, i) {
        var v = b.vals[i];
        if (v !== null && (v < HR_MIN || v > HR_MAX)) outOfRange++;
        return { tMs: t, v: v, durSec: b.durSec[i], offsetMin: b.offsetMin[i] };
      });
      if (b.duplicates) prov.warnings.push('dropped ' + b.duplicates + ' exact duplicate row' + (b.duplicates === 1 ? '' : 's') + ' (the vendor writes every raw_bed_* row twice)');
      if (b.noStamp) prov.warnings.push(b.noStamp + ' row' + (b.noStamp === 1 ? '' : 's') + ' carried no readable stamp and were dropped, never anchored to a neighbour');
      if (b.samplesAbsent) prov.warnings.push(b.samplesAbsent + ' sample' + (b.samplesAbsent === 1 ? '' : 's') + ' carried no value and read null, never 0');
      if (outOfRange) prov.warnings.push(outOfRange + ' sample' + (outOfRange === 1 ? '' : 's') + ' outside ' + HR_MIN + '–' + HR_MAX + ' bpm, counted and kept as the vendor wrote them');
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
        'hr',
        {
          samples: samples,
          fs: null, // irregular by nature — see the header
          tsMs: b.tsMs,
          t0Ms: b.t0Ms,
          offsetMin: b.offsetMin.length ? b.offsetMin[0] : null,
          usable: hasValue,
          reason: hasValue ? null : samples.length ? 'no heart-rate sample holds a value (' + samples.length + ' stamped, all absent)' : 'no stamped heart-rate sample'
        },
        prov
      );
      /* `toSignalFrame` copies only the canonical fields, so the ingest census rides beside them
         (the shape `libre-cgm.js` established with `censored` / `rowsDropped`). Every member is a
         count this parse actually took, so a 0 here means "looked, found none". */
      frame.rowsDropped = { duplicates: b.duplicates, overlapped: b.overlapRows, conflicting: b.conflictRows, noStamp: b.noStamp, malformed: b.malformed, uncounted: b.rowsUncounted };
      frame.rowsRead = b.rowsRead;
      frame.samplesAbsent = b.samplesAbsent;
      frame.samplesLost = b.samplesLost;
      frame.outOfRange = outOfRange;
      frame.offsetsSeen = b.offsetsSeen;
      frame.provenance.derived = true;
      frame.provenance.derivedNote =
        'the mat estimates heart rate from a pressure signal, so this is a VENDOR DERIVATION at the heuristic tier of the evidence ladder, not a measured beat count. Never fuse or compare it with a strap/ECG heart rate (CLAUDE.md §🎙️).';
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
