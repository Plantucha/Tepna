/*
 * adapters/libre-cgm.js — Tepna vendor adapter: CGM CSV → SignalFrame(cgm)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Abbott FreeStyle Libre / LibreLinkUp and Dexcom CGM CSV exports.
 * Wraps GlucoDex's PURE parseCSV (the same parser the app uses) and emits a
 * SignalFrame(cgm). GlucoDex is co-loaded as a namespaced global (window.GlucoDex)
 * in the Unifier/OverDex/Dex-Test-Suite realm; the adapter references parseCSV
 * by reference — never copies or reimplements it.
 *
 * Clock Contract: parseCSV takes the text and no options. It scans the timestamp column
 * once and locks the day order for the file: a stamp with a first field above 12 proves
 * day/month, and one with a second field above 12 proves month/day. If no field is
 * above 12, two neighbour readings that cross midnight prove it. With no proof it reads
 * month/day (the Libre/Dexcom default), and `dayOrderAssumed` says so when that changes a date. A file that proves both orders refuses its slash
 * stamps, and `rowsDropped.dayOrder` counts them. No caller can pass a `preferDMY` option.
 * DO NOT alter parseTimestamp; apply vendor quirks at the ingest boundary in parse() only.
 *
 * frame.samples: array of { tMs, v } row objects (tMs = floating wall-clock ms,
 *   v = mg/dL normalised by parseCSV). frame.tsMs = parallel timestamp array.
 * GlucoDex.compute(frame) or GlucoDex.analyze(parsed) runs the real pipeline.
 *
 * How to collect (FreeStyle Libre):
 *   LibreLinkUp app → Menu → Export Data → "Glucose Readings" CSV (or use the
 *   reader's USB export). The file has a Date/Time column + a glucose column in
 *   either mg/dL or mmol/L — parseCSV auto-detects the unit.
 * How to collect (Dexcom):
 *   Dexcom Clarity → Export → CSV. The file has a "Timestamp (YYYY-MM-DDThh:mm:ss)"
 *   column and a "Glucose Value (mg/dL)" column.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  /* The fields of the `parseCSV` result that `toSignalFrame` does not carry. The frame branch of
     `GlucoDex.compute` reads each one. A new field of `parseCSV` goes into this list and into that
     branch; the test "each field of parseCSV reaches the frame" fails until it does. */
  var BESIDE = ['censored', 'rowsDropped', 'unit', 'clockSeams', 'duplicateStamps', 'declaredChanges', 'dayOrderReason', 'dayOrderAssumed', 'nStatedOffsets'];
  var VENDOR = 'Abbott / Dexcom';
  var DEVICE = 'FreeStyle Libre / LibreLinkUp / Dexcom';

  REG.registerAdapter({
    id: 'libre-cgm',
    signalType: 'cgm',
    vendor: VENDOR,
    device: DEVICE,

    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var head = (headText || '') + '';

      // Filename: explicit device/app marks
      if (/libre|librelink|freeStyle|dexcom|cgm/i.test(name)) return 0.95;
      // GlucoDex own exports carry the node name
      if (/glucodex/i.test(name)) return 0.9;

      // Header content: glucose + timestamp is a strong CGM signal
      var hasGlucose = /\b(glucose|cgm|sugar|mmol|mg.?dl)\b/i.test(head);
      var hasTime = /\b(time|date|timestamp)\b/i.test(head);
      var hasPulse = /\b(pulse|spo2|oxygen|ecg)\b/i.test(head); // rule out other bio-CSVs

      if (hasGlucose && hasTime && !hasPulse) return 0.8;
      if (hasGlucose && !hasPulse) return 0.45;
      return 0;
    },

    parse: function (text, ctx) {
      ctx = ctx || {};
      // Prefer the namespaced surface; fall back to the GLUDSP legacy name.
      var gluco = root.GlucoDex || root.GLUDSP;
      var parseFn = gluco && typeof gluco.parseCSV === 'function' ? gluco.parseCSV : typeof root.GLUDSP !== 'undefined' && typeof root.GLUDSP.parseCSV === 'function' ? root.GLUDSP.parseCSV : null;

      if (!parseFn) {
        return root.SignalFrame.toSignalFrame(
          'cgm',
          { usable: false, reason: 'libre-cgm: GlucoDex/GLUDSP not in scope (load glucodex-dsp.js before this adapter)' },
          { adapter: 'libre-cgm', vendor: VENDOR, device: DEVICE, files: ctx.files || null }
        );
      }

      var parsed;
      try {
        parsed = parseFn(text); // { tMs:[], vMgdl:[], unit, t0Ms }
      } catch (e) {
        return root.SignalFrame.toSignalFrame(
          'cgm',
          { usable: false, reason: 'libre-cgm: parse error — ' + e.message },
          { adapter: 'libre-cgm', vendor: VENDOR, device: DEVICE, files: ctx.files || null }
        );
      }

      if (!parsed || !parsed.tMs || !parsed.tMs.length) {
        return root.SignalFrame.toSignalFrame(
          'cgm',
          { usable: false, reason: 'libre-cgm: no usable glucose readings parsed (need timestamp + glucose columns)' },
          { adapter: 'libre-cgm', vendor: VENDOR, device: DEVICE, files: ctx.files || null }
        );
      }

      // Build row objects from parallel arrays (frameFields needs samples[])
      var samples = parsed.tMs.map(function (t, i) {
        return { tMs: t, v: parsed.vMgdl[i] };
      });

      var frame = root.SignalFrame.toSignalFrame(
        'cgm',
        {
          samples: samples,
          tsMs: parsed.tMs, // frameFields: tsMs required
          t0Ms: parsed.t0Ms,
          /* `parseCSV` refuses a record of fewer than 10 readings, and that refusal returned above. */
          usable: true,
          reason: null
        },
        {
          adapter: 'libre-cgm',
          vendor: VENDOR,
          device: DEVICE,
          files: ctx.files || null,
          warnings: []
        }
      );
      /* `toSignalFrame` copies only the canonical fields, so each other field of the `parseCSV` result
         rides on the frame it returns. `unit` is the SOURCE unit: `compute` picks its cut table by it.
         A Low/High reading has a stamp and no value, so it can never be a member of samples[].
         A field that `parseCSV` did not give stays absent here: "not examined" is not "none found". */
      for (var k = 0; k < BESIDE.length; k++) if (parsed[BESIDE[k]] !== undefined) frame[BESIDE[k]] = parsed[BESIDE[k]];
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
