/*
 * adapters/withings-watch-sleep.js — Tepna vendor adapter: Health Mate watch sleep/wake → SignalFrame(sleepstage)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * `raw_tracker_sleep-state.csv` from a Withings Health Mate account export: the
 * WATCH's sleep staging, in the shared `start,duration,value` block grammar
 * (`withings-blocks.js`). Unlike the mat's one-minute grid this file's durations are
 * whatever run the vendor scored — 12 min, 2 min, 3 min, 9 min are the four commonest
 * on the owner's export — which is a second reason the frame carries per-sample `tsMs`
 * and no `fs`.
 *
 * 🔴 THIS ADAPTER READS THE WATCH AS SLEEP OR WAKE, AND THE FINER CODES ARE REFUSED.
 * Over the 1,508 nights on which the watch and the mat both recorded, the watch
 * reported NO REM at all and a mean of 264 min of its own `deep` per night, against
 * the mat's 61 min; minute-by-minute agreement between the two devices was 0.39 and
 * kappa 0.12 (fleet measurement, 2026-11-29). A class that one device finds four times
 * as often as the other, while the two agree on barely a third of the minutes, is not
 * the same class under the same name. So `stageSet` is `wake-sleep`, every non-wake
 * code reads `sleep`, and the string `deep` never appears on a sample this adapter
 * builds. Owner-level rule for this unit: never show the watch `deep` as deep sleep.
 *
 * The vendor's own code survives on each sample as `vendorCode`, a NUMBER and not a
 * stage name, because a captured byte is immutable (§∅) and discarding it would make
 * the refusal unauditable. A consumer that maps a `vendorCode` back onto `deep` is
 * writing a new defect rather than reading one of ours.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  var VENDOR = 'Withings';
  var DEVICE = 'Watch (Health Mate export, raw_tracker_sleep-state.csv — read as sleep/wake only)';
  var STAGE_SET = 'wake-sleep';

  REG.registerAdapter({
    id: 'withings-watch-sleep',
    signalType: 'sleepstage',
    vendor: VENDOR,
    device: DEVICE,
    /* By FILENAME over a block-grammar header. `withings-bed-sleep.js` scores on
       `raw_bed_sleep-state`, this one on `raw_tracker_sleep-state`: the two patterns are
       disjoint, so the two never tie and the DEVICE is decided by the adapter id rather than
       by a branch inside one parse. That split is deliberate — the four-class reading and the
       sleep/wake reading must not be two paths through one function. */
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var W = root.WithingsBlocks;
      if (!W || !W.looksLikeBlocks(headText || '')) return 0;
      if (/raw_tracker_sleep-state\.csv$/i.test(name)) return 0.95;
      if (/^raw_tracker_sleep-state\b/i.test(name)) return 0.9;
      return 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'withings-watch-sleep', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      var W = root.WithingsBlocks;
      if (!W || typeof W.parseBlocks !== 'function') {
        return root.SignalFrame.toSignalFrame('sleepstage', { usable: false, reason: 'withings-watch-sleep: WithingsBlocks is not in this realm (load withings-blocks.js before the adapters)' }, prov);
      }
      var b = W.parseBlocks(text, { clock: ctx.clock });
      if (!b.ok) {
        return root.SignalFrame.toSignalFrame('sleepstage', { usable: false, reason: 'withings-watch-sleep: ' + b.reason }, prov);
      }
      var unknownCodes = 0,
        collapsed = 0;
      var samples = b.tsMs.map(function (t, i) {
        var code = b.vals[i];
        var stage = W.stageOf(code, STAGE_SET);
        if (stage === null) unknownCodes++;
        else if (code !== 0 && code !== 1) collapsed++; // a finer vendor class read as plain `sleep`
        return { tMs: t, stage: stage, vendorCode: code, durSec: b.durSec[i], offsetMin: b.offsetMin[i] };
      });
      // ALWAYS pushed: the refusal is a property of this device, not of this file.
      prov.warnings.push(
        "the watch is read as SLEEP or WAKE only; its finer codes do not name the mat's classes (0.39 minute agreement, kappa 0.12 over 1,508 shared nights) and this frame carries no `deep`"
      );
      if (collapsed) prov.warnings.push(collapsed + ' sample' + (collapsed === 1 ? '' : 's') + ' carried a finer vendor code and read `sleep`; the code itself is kept as `vendorCode`');
      if (b.duplicates) prov.warnings.push('dropped ' + b.duplicates + ' exact duplicate row' + (b.duplicates === 1 ? '' : 's'));
      if (b.noStamp) prov.warnings.push(b.noStamp + ' row' + (b.noStamp === 1 ? '' : 's') + ' carried no readable stamp and were dropped, never anchored to a neighbour');
      if (unknownCodes) prov.warnings.push(unknownCodes + ' sample' + (unknownCodes === 1 ? '' : 's') + ' carried no stage this code table names and read null, never a neighbour');
      if (b.offsetsSeen.length > 1) prov.warnings.push('the file carries ' + b.offsetsSeen.length + ' distinct UTC offsets; each sample keeps its own in `offsetMin`');
      var twice = W.overlapNote(b);
      if (twice) prov.warnings.push(twice);
      var lost = W.lossNote(b);
      if (lost) prov.warnings.push(lost);
      // ∅ stamps with no value are not a recording: one sample must hold something to read
      var hasValue = samples.some(function (s) {
        return s.stage !== null;
      });
      var frame = root.SignalFrame.toSignalFrame(
        'sleepstage',
        {
          samples: samples,
          fs: null,
          tsMs: b.tsMs,
          t0Ms: b.t0Ms,
          offsetMin: b.offsetMin.length ? b.offsetMin[0] : null,
          usable: hasValue,
          reason: hasValue ? null : samples.length ? 'no sample holds a stage (' + samples.length + ' stamped, all absent)' : 'no stamped stage sample'
        },
        prov
      );
      frame.stageSet = STAGE_SET;
      frame.rowsDropped = { duplicates: b.duplicates, overlapped: b.overlapRows, conflicting: b.conflictRows, noStamp: b.noStamp, malformed: b.malformed, uncounted: b.rowsUncounted };
      frame.rowsRead = b.rowsRead;
      frame.samplesAbsent = b.samplesAbsent;
      frame.samplesLost = b.samplesLost;
      frame.unknownCodes = unknownCodes;
      frame.collapsedToSleep = collapsed;
      frame.offsetsSeen = b.offsetsSeen;
      frame.provenance.derived = true;
      frame.provenance.derivedNote =
        "wrist actigraphy staged by a closed vendor method whose finer classes did not hold against the mat (no REM reported at all; 264 min of vendor `deep` a night against the mat's 61). Read as sleep/wake, heuristic tier on the evidence ladder (§🎫).";
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
