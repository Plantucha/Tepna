/*
 * adapters/oxydex-spo2.js — Tepna vendor adapter: O2Ring SpO₂ CSV → SignalFrame(spo2)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Wellue / Viatom O2Ring (and O2Ring S, Checkme O2) overnight pulse-oximetry
 * CSV — 1 Hz [time, SpO₂, pulse, motion]. The spo2 sibling of polar-rr.js: it
 * wraps OxyDex's PURE parseCSV (the same parser the app uses) and emits a
 * SignalFrame(spo2). parseCSV is a BARE GLOBAL with DOM side-effects at module
 * load, so OxyDex's DSP is co-loaded in an ISOLATED iframe host (the unifier /
 * OverDex pass its parseCSV in via ctx.parseCSV — exactly like ctx.parseRRInput
 * for the RR adapters). SIGNAL-ADAPTER-FOLLOWUPS §4.
 *
 * frame.samples carries the parsed ROW objects {tMs, spo2, hr, motion} (a
 * multi-channel sample — OxyDex needs SpO₂ + HR + motion together), fs = 1 Hz.
 * OxyDex.compute(frame) then runs the real processNight pipeline on them.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return;

  var VENDOR = 'Wellue / Viatom';
  var DEVICE = 'O2Ring / O2Ring S / Checkme O2';

  /* THE NAME OF THE FILE IS THE ONLY EVIDENCE OF THE MAKER. `detect` and `parse` ask this one question,
     so a general oximetry CSV that the header alone routes here carries no vendor and no device. */
  var RING_NAME = /o2ring|oxydex|wellue|viatom|checkme/i;
  function namesRing(name) {
    return RING_NAME.test((name || '') + '');
  }

  /* A header row whose cells `parseCSV` reads, in spellings that the whole-word test in `detect` cannot
     see (`Timestamp`, `DateTime`, `spo2_pct`, `pulse_bpm`). One row must name all three columns, and each
     cell must BE the name: `hrv` is not a pulse and `pressure` is not one either. */
  function headerNamesOximetry(head) {
    return head
      .split(/\r?\n/)
      .slice(0, 8)
      .some(function (line) {
        var cells = line
          .toLowerCase()
          .split(/[,;]/)
          .map(function (c) {
            return c.replace(/[^a-z0-9]/g, '');
          });
        var has = function (re) {
          return cells.some(function (c) {
            return re.test(c);
          });
        };
        return has(/^(date|time|datetime|timestamp)$/) && has(/^(spo2|sao2|o2|oxygen)(level|saturation|sat)?(pct|percent)?$/) && has(/^(pulse|pr|hr)(rate)?(bpm)?$|^bpm$/);
      });
  }

  REG.registerAdapter({
    id: 'oxydex-spo2',
    signalType: 'spo2',
    vendor: VENDOR,
    device: DEVICE,
    // The maker that THIS file shows, for the route a page prints before any parse. Null: not stated.
    vendorOf: function (file) {
      return namesRing(file && file.name) ? VENDOR : null;
    },
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var head = (headText || '') + '';
      /* ENGINE-VERIFICATION-FINDINGS §1.4 (i) — THE VENDOR MARK ALONE WAS OVER-BROAD.
         The O2Ring emits two unrelated streams: the 1 Hz `SpO2/Pulse/Motion` CSV this adapter
         parses, and a ~125.7 Hz raw optical waveform in `*_PPG.txt`. Matching only the device
         token claimed BOTH at 0.95, tying with polar-sense-ppg's 0.85 `_PPG` claim (gap 0.10 <
         the 0.15 threshold) — so the finger pleth routed `ambiguous` and was never analyzed as
         PPG in either host. Decline the waveform stream: it belongs to `adapters/o2ring-ppg.js`,
         which hands it to PpgDex's finger-site lane. This is a ROUTING change only — the parse
         path is untouched, and a `_PPG` waveform never produced usable SpO2 rows here anyway
         (it failed loud with "no usable SpO₂ rows parsed"). */
      /* ⚠️ THE DECLINE WAS ONE BOUNDARY SHORT, and the gap was the shape of the tie above.
         `_PPG\b` / `_PPG\.` cannot see `…_PPG2W.txt` — the ring's RAW DUAL-WAVELENGTH stream —
         because a word character follows `PPG`, so that waveform fell through to the vendor-token
         line below and this adapter claimed it at 0.95. Worse than the §1.4 tie it descends from:
         every `ppg` adapter scores 0 on `_PPG2W` too, so there was no runner-up and the router did
         not even report `ambiguous`. Measured 2026-09-25 (residue `2026-09-25-ppg2w-routes-to-spo2`);
         `oxydex-spo2.parse` then refused honestly on the waveform, so the cost was a LOST SIGNAL
         rather than a wrong number — which is exactly what makes it easy to leave unfixed.
         The decline now covers the whole `_PPG<suffix>` family by construction rather than by
         listing today's two streams, so the ring's next raw channel is declined the day it exists.
         A sidecar (`…_PPGRUNS.txt`) matches too, and should: it is not a 1 Hz oximetry CSV either. */
      if (/_PPG[0-9A-Z]*(\b|\.)/i.test(name)) return 0; // any raw optical waveform, not the 1 Hz oximetry CSV
      if (namesRing(name)) return 0.95; // explicit device/app mark
      var hasOx = /\b(spo2|sao2|oxygen|o2)\b|oxygen\s*level/i.test(head);
      var hasPulse = /\b(pulse|pr|hr|bpm|heart\s*rate)\b/i.test(head);
      var hasTime = /\b(time|date)\b/i.test(head);
      if (hasOx && hasPulse && hasTime) return 0.8; // O2Ring CSV header shape
      if (headerNamesOximetry(head)) return 0.8;
      if (hasOx && hasTime) return 0.5; // weaker: oximetry-ish
      return 0;
    },
    parse: function (text, ctx) {
      ctx = ctx || {};
      var ring = namesRing(ctx.files && ctx.files[0]);
      var vendor = ring ? VENDOR : null;
      var device = ring ? DEVICE : null;
      var parseFn = ctx.parseCSV || (typeof root.parseCSV === 'function' ? root.parseCSV : null);
      if (!parseFn)
        return root.SignalFrame.toSignalFrame(
          'spo2',
          { usable: false, reason: 'oxydex-spo2: no parseCSV in scope (load OxyDex DSP in isolation)' },
          { adapter: 'oxydex-spo2', vendor: vendor, device: device, files: ctx.files || null }
        );
      var rows = parseFn(text, { fname: (ctx.files && ctx.files[0]) || null, file: null });
      if (!rows || !rows.length)
        return root.SignalFrame.toSignalFrame(
          'spo2',
          { usable: false, reason: 'oxydex-spo2: no usable SpO₂ rows parsed (need time + SpO₂ + pulse columns)' },
          { adapter: 'oxydex-spo2', vendor: vendor, device: device, files: ctx.files || null }
        );
      /* SO-1 F1 (Tern batch 100) — `usable` counts READINGS, not rows. 300 rows with a blank SpO₂ cell
         were usable before. A row with a null cell stays in `samples`, so the DSP can still report the
         coverage loss; only the count decides. */
      var nSpo2 = rows.filter(function (r) {
        return r && typeof r.spo2 === 'number' && isFinite(r.spo2);
      }).length;
      var t0 = rows[0] && rows[0].tMs != null ? rows[0].tMs : null;
      var tsMs = rows.map(function (r) {
        return r.tMs;
      });
      return root.SignalFrame.toSignalFrame(
        'spo2',
        {
          samples: rows,
          fs: 1,
          t0Ms: t0,
          offsetMin: rows.offsetMin != null ? rows.offsetMin : null,
          tsMs: tsMs,
          usable: nSpo2 >= 10,
          reason: nSpo2 >= 10 ? null : 'only ' + nSpo2 + ' of ' + rows.length + ' row' + (rows.length === 1 ? '' : 's') + ' carry a SpO₂ reading (need ≥10)'
        },
        { adapter: 'oxydex-spo2', vendor: vendor, device: device, files: ctx.files || null, warnings: [] }
      );
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
