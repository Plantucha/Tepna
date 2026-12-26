/*
 * adapters/withings-bed-sleep.js — Tepna vendor adapter: Health Mate mat sleep stages → SignalFrame(sleepstage)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * `raw_bed_sleep-state.csv` from a Withings Health Mate account export: the
 * under-mattress mat's own sleep staging, one code a minute, in the shared
 * `start,duration,value` block grammar (`withings-blocks.js`).
 *
 * THE CODE TABLE WAS VERIFIED, NOT ASSUMED. `withings-blocks.js` CODE_STAGE carries
 * the measurement: the export's own `sleep.csv` per-night `light/deep/rem/awake`
 * second columns equal the per-code second totals of this file, code for code, on the
 * nights whose stamps match. So 0 = wake, 1 = light, 2 = deep, 3 = REM. A code outside
 * the table reads `null` with a count beside it, never a nearest neighbour.
 *
 * A VENDOR STAGE IS NOT A VALIDATED STAGE. The mat scores from pressure, and nothing
 * in this repo or in the export holds that scoring against a polysomnogram. The frame
 * therefore carries `provenance.derived = true` and names the `heuristic` tier of the
 * repo's evidence ladder (§🎫): any surface that draws this series takes its badge
 * from that tier, and `validated` is not available to it. The mat is the BETTER of the
 * owner's two devices on this signal — the watch's stages do not resolve four classes
 * at all (`withings-watch-sleep.js`) — which is a comparison between two vendor
 * scorings and still not evidence that either is right.
 *
 * The series is irregular (`tsMs` per sample, no `fs`): the mat writes a block per
 * sleep run and nothing between runs, so an absent night is an absent sample rather
 * than a filled one (§∅).
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  var VENDOR = 'Withings';
  var DEVICE = 'Sleep mat (Health Mate export, raw_bed_sleep-state.csv)';
  var STAGE_SET = 'wake-light-deep-rem';

  REG.registerAdapter({
    id: 'withings-bed-sleep',
    signalType: 'sleepstage',
    vendor: VENDOR,
    device: DEVICE,
    // By FILENAME over a block-grammar header — see `withings-bed-hr.js` for why the header cannot discriminate.
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var W = root.WithingsBlocks;
      if (!W || !W.looksLikeBlocks(headText || '')) return 0;
      if (/raw_bed_sleep-state\.csv$/i.test(name)) return 0.95;
      if (/^raw_bed_sleep-state\b/i.test(name)) return 0.9;
      return 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'withings-bed-sleep', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      var W = root.WithingsBlocks;
      if (!W || typeof W.parseBlocks !== 'function') {
        return root.SignalFrame.toSignalFrame('sleepstage', { usable: false, reason: 'withings-bed-sleep: WithingsBlocks is not in this realm (load withings-blocks.js before the adapters)' }, prov);
      }
      var b = W.parseBlocks(text, { clock: ctx.clock });
      if (!b.ok) {
        return root.SignalFrame.toSignalFrame('sleepstage', { usable: false, reason: 'withings-bed-sleep: ' + b.reason }, prov);
      }
      var unknownCodes = 0;
      var samples = b.tsMs.map(function (t, i) {
        var code = b.vals[i];
        var stage = W.stageOf(code, STAGE_SET);
        /* §∅ — an UNREADABLE code is `null` and counted. `code === null` is the vendor writing
           no value; a number the table does not name is a vocabulary this adapter does not know.
           Both are absence of a STAGE, and neither is `wake`, which is a scored class. */
        if (stage === null) unknownCodes++;
        return { tMs: t, stage: stage, vendorCode: code, durSec: b.durSec[i], offsetMin: b.offsetMin[i] };
      });
      if (b.duplicates) prov.warnings.push('dropped ' + b.duplicates + ' exact duplicate row' + (b.duplicates === 1 ? '' : 's') + ' (the vendor writes every raw_bed_* row twice)');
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
      // The frame SAYS which vocabulary it carries; a consumer never assumes the richer one.
      frame.stageSet = STAGE_SET;
      frame.rowsDropped = { duplicates: b.duplicates, overlapped: b.overlapRows, conflicting: b.conflictRows, noStamp: b.noStamp, malformed: b.malformed, uncounted: b.rowsUncounted };
      frame.rowsRead = b.rowsRead;
      frame.samplesAbsent = b.samplesAbsent;
      frame.samplesLost = b.samplesLost;
      frame.unknownCodes = unknownCodes;
      frame.offsetsSeen = b.offsetsSeen;
      frame.provenance.derived = true;
      frame.provenance.derivedNote =
        'the mat scores these stages from a pressure signal by a closed vendor method that is not held against a polysomnogram anywhere in this repo. Heuristic tier on the evidence ladder (§🎫); a surface draws its badge from that tier and never from `validated`.';
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
