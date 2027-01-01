/*
 * adapters/polar-h10-ecg.js — Tepna vendor adapter: raw chest-strap ECG → SignalFrame(ecg)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Polar H10 chest strap, captured with the Polar Sensor Logger Android app
 * (com.j_ware.polarsensorlogger) → per-stream `*_ECG.txt`
 *   Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]   (~130 Hz)
 * Wraps ECGDex's PURE parseECG (the headless mirror of the app's streaming
 * worker — see ecgdex-dsp.js) and emits a SignalFrame(ecg). ECGDex is co-loaded
 * as a namespaced global (window.ECGDex) in the Unifier/OverDex/Dex-Test-Suite
 * realm; the adapter references parseECG BY REFERENCE — never copies it.
 *
 * ECG is SINGLE-CHANNEL, so the frame uses the STANDARD signal-spec.ecg shape —
 *   { samples:Int16Array (µV), fs, t0Ms, offsetMin } — NOT PpgDex's packed
 *   multi-channel `samples` object (that was for PPG's 3 optical channels @176 Hz;
 *   PPGDEX-FOLLOWUPS §8). ECGDex.compute(frame) reads samples+fs straight off the
 *   frame and runs the real band-pass → Pan-Tompkins R-peak → SQI → HRV → CVHR →
 *   Ganglior-event pipeline. R-peak detection runs WITHOUT the Web Worker (the
 *   co-load realm can't drive a Worker — parent brief §2b): compute() calls the
 *   pure detector inside analyze() directly.
 *
 * Clock Contract: parseECG internally calls the node's LOCAL parseTimestamp
 * (Phone-timestamp ISO; the `timestamp [ms]` column sets fs). DO NOT alter it;
 * apply any vendor quirk at the ingest boundary in parse() only. A stampless file
 * keeps t0Ms:null (never now()). The device's own `*_RR.txt` / `*_PPI.txt` is an
 * rr-family stream routed to PulseDex via polar-rr.js — this adapter owns the RAW
 * ECG waveform, ECGDex's unique beat-detection + apnea/CVHR lane.
 *
 * Detect note: an H10 `*_ECG.txt` header ALSO carries the `Phone timestamp` /
 * `sensor timestamp` columns polar-rr matches at 0.6 — so the distinctive
 * `ecg [uV]` waveform column (and/or the `_ECG` filename) must outrank it, or
 * route() would mis-send the waveform to PulseDex. ppg/rr precedence is locked
 * by the property-metamorphic route-precedence case.
 *
 * How to collect: Polar Sensor Logger → enable ECG (H10) → record → Share/export.
 *   Drop the `*_ECG.txt` (RR/HR/ACC companions optional, loaded as cross-checks).
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return; // registry must load first

  var VENDOR = 'Polar (Polar Sensor Logger)';
  var DEVICE = 'H10';

  REG.registerAdapter({
    id: 'polar-h10-ecg',
    signalType: 'ecg',
    vendor: VENDOR,
    device: DEVICE,

    // cheap, side-effect-free. The raw `…;ecg [uV]` waveform header (and/or `_ECG`
    // filename) must BEAT polar-rr's 0.6 "Phone timestamp" match, since a *_ECG.txt
    // header also carries that column.
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var head = (headText || '') + '';
      var isEcgName = /_ECG([._]|$)/i.test(name);
      // raw waveform header: an `ecg [uV]` / `ecg` column alongside a Polar Sensor Logger
      // timestamp column. The strongest single discriminator for the optical-vs-ECG split.
      var ecgHeader = /\becg\b/i.test(head) && /(sensor\s*timestamp|timestamp\s*\[ms\]|phone\s*timestamp|\[\s*uv\s*\])/i.test(head);
      if (isEcgName && /h10|polar|psl|sensor\s*logger/i.test(name + ' ' + head)) return 0.97;
      if (ecgHeader) return 0.9; // beats polar-rr's 0.6 on the shared Phone-timestamp column
      if (isEcgName) return 0.85; // PSL default per-stream ECG naming
      return 0;
    },

    // REFERENCE the existing pure parser — never copy it.
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'polar-h10-ecg', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      // Prefer the namespaced surface; fall back to the ECGDSP legacy name.
      var ecg = root.ECGDex || root.ECGDSP;
      var parseFn = ecg && typeof ecg.parseECG === 'function' ? ecg.parseECG : typeof root.ECGDSP !== 'undefined' && typeof root.ECGDSP.parseECG === 'function' ? root.ECGDSP.parseECG : null;
      if (!parseFn) return root.SignalFrame.toSignalFrame('ecg', { usable: false, reason: 'polar-h10-ecg: ECGDex/ECGDSP not in scope (load ecgdex-dsp.js before this adapter)' }, prov);

      var rec;
      try {
        // SAMPLE-VALIDITY-ENVELOPE §3.2 — the `…_ECGRUNS.txt` validity sidecar, when the drop paired one
        // (signal-orchestrate pairCompanions → ctx.companions.runs), rides into the parser as runsText so
        // a recorded blanking span can REFUSE the metrics whose window it touches. It must reach the
        // PRIMARY parse, not the companion block below, which runs after the frame is already built.
        // No sidecar → the exact single-argument call as before (byte-identical).
        var runsText = ctx.companions && typeof ctx.companions.runs === 'string' ? ctx.companions.runs : null;
        // SEAM-SIDECAR-CONSUMPTION §4 — and `…_ECGSEAMS.txt` on the same footing, from the same pairing
        // (ctx.companions.seams). The owner ruled on 2026-11-05 that a window spanning a recorded seam
        // REFUSES and a night with no sidecar reads as seams UNKNOWN, so this is the difference between
        // an annotated unknown and a fabricated zero on every orchestrated H10 night.
        var seamsText = ctx.companions && typeof ctx.companions.seams === 'string' ? ctx.companions.seams : null;
        /* ∅ A zero-byte sidecar is present, not absent. The pairing keeps an empty text, so this
           reports it. The parse input is unchanged: `parsePinnedRuns` reads an empty text as null. */
        if (runsText === '') prov.warnings.push('RUNS companion present, and it gave no usable data');
        if (seamsText === '') prov.warnings.push('SEAMS companion present, and it gave no usable data');
        rec = runsText || seamsText ? parseFn(text, { runsText: runsText, seamsText: seamsText }) : parseFn(text);
      } catch (e) {
        return root.SignalFrame.toSignalFrame('ecg', { usable: false, reason: 'polar-h10-ecg: parse error — ' + ((e && e.message) || e) }, prov);
      }

      if (!rec || !rec.int16 || !rec.int16.length)
        return root.SignalFrame.toSignalFrame(
          'ecg',
          { usable: false, reason: 'polar-h10-ecg: no usable ECG samples parsed (expected Polar Sensor Logger `*_ECG.txt`: Phone timestamp;sensor ns;timestamp [ms];ecg [uV])' },
          prov
        );

      // ECGDex's Pan-Tompkins seeds thresholds from the first ~2 s and needs ≥12 R-peaks
      // (analyze throws otherwise), so require ~8 s of signal before declaring usable.
      var minN = (rec.fs || 130) * 8;
      // Single-channel samples ride through `samples` directly (Int16Array, has .length so
      // validateFrame's samples-payload check passes); fs/t0Ms/offsetMin are canonical frame fields.
      var frame = root.SignalFrame.toSignalFrame(
        'ecg',
        {
          samples: rec.int16,
          fs: rec.fs,
          t0Ms: rec.t0Ms,
          offsetMin: rec.offsetMin,
          usable: rec.int16.length >= minN,
          reason: rec.int16.length >= minN ? null : 'only ' + rec.int16.length + ' ECG sample' + (rec.int16.length === 1 ? '' : 's') + ' (need ≥' + minN + ' ≈ 8 s for R-peak detection)'
        },
        prov
      );

      /* THE PARSED RECORD ITSELF CROSSES THE BOUNDARY (HF-1, the rule of the PPG adapters).
         `ECGDex.compute()` uses it while `samples` is still the sample array of this record, so no key
         of the parse is lost on this road. It is not enumerable: the record holds functions, and a
         structured copy of the frame must not fail on it. A copy thus loses the record, and
         `compute()` then says so. */
      Object.defineProperty(frame, 'parsedRec', { value: rec, enumerable: false, writable: true, configurable: true });

      /* …AND THE SEAM SIDECAR'S PARSE CROSSES THE FRAME BOUNDARY, because `ECGDex.compute()` REBUILDS
         the analyze-rec from `samples` and drops anything this adapter does not carry — the §2(b)
         companion idiom below, applied to validity. Without these keys the sidecar read above would be
         parsed and then thrown away, so an orchestrated night would read seams UNKNOWN although its drop
         carried the file. Present only when a sidecar parsed, so a drop without one builds a
         byte-identical frame. */
      /* ∅ THE RATE'S PROVENANCE crosses the boundary too (Tern batch 162 F2). `compute()` labelled every
         frame rate `caller`, so a file whose counters were blank published an ASSUMED 130 Hz as a
         caller's measurement. The parser already said which counter it read; carry that label. */
      if (rec.fsSource != null) frame.fsSource = rec.fsSource;

      if (rec.seamsSidecar) {
        frame.seamsSidecar = rec.seamsSidecar;
        frame.recordedSeams = rec.recordedSeams;
        if (rec.recordedSeamsReason) frame.recordedSeamsReason = rec.recordedSeamsReason;
      }

      /* ∅ THE PRIMARY'S OWN DROP COUNT, on the same footing as the sidecar keys above. `compute()`
         rebuilds the analyze-rec from `samples` and keeps nothing this adapter does not carry, so a
         file that lost rows reached every consumer as a file that lost none. Attached only when a row
         actually dropped, which keeps a clean drop's frame byte-identical. */
      if (rec.rowsDropped && rec.rowsDropped.total) {
        frame.rowsDropped = rec.rowsDropped;
        prov.warnings.push(
          'ECG: ' +
            rec.rowsDropped.total +
            ' of ' +
            (rec.int16.length + rec.rowsDropped.total) +
            ' rows dropped (' +
            rec.rowsDropped.sample +
            ' the sample column refused, ' +
            rec.rowsDropped.short +
            ' too short to hold it)'
        );
      }

      // COMPANION-BUNDLE INGEST (ECG-PPG-FOLLOWUPS-HANDOFF §2(b)). The host pairs the matched device
      // `*_RR/_HR/_ACC` sidecars by stamp and hands their TEXT via ctx.companions = { rr, hr, acc };
      // parse them with the DSP-resident parsers (by reference, never copied) and attach to the frame so
      // ECGDex.compute(frame) carries rec.deviceRR/deviceHR/deviceACC → analyze() stamps epochs[].position
      // (posture) + accExtras + the device cross-checks. No companions → fields stay absent (single-text
      // path byte-identical). A bad companion is a non-fatal warning, never a thrown route.
      /* ∅ A companion that is present and gives no usable row is not an absent companion. The frame
         shape is the same for both, so the warning is what separates them. */
      var noteRows = function (kind, n, dropped) {
        if (!n) prov.warnings.push(kind + ' companion present, and it gave no usable data' + (dropped ? ' (' + dropped + ' rows dropped)' : ''));
        else if (dropped) prov.warnings.push(kind + ' companion: ' + dropped + ' of ' + (n + dropped) + ' rows dropped');
      };
      var comp = ctx.companions;
      if (comp && typeof comp === 'object') {
        try {
          if (typeof comp.rr === 'string' && typeof ecg.parseDeviceRR === 'function') {
            var dr = ecg.parseDeviceRR(comp.rr);
            if (dr && dr.length) frame.deviceRR = dr;
            noteRows('RR', dr && dr.length, dr && dr.rowsDropped);
          }
        } catch (e0) {
          prov.warnings.push('RR companion parse failed: ' + ((e0 && e0.message) || e0));
        }
        try {
          if (typeof comp.hr === 'string' && typeof ecg.parseDeviceHR === 'function') {
            var dh = ecg.parseDeviceHR(comp.hr);
            if (dh && dh.length) frame.deviceHR = dh;
            noteRows('HR', dh && dh.length, dh && dh.rowsDropped);
          }
        } catch (e1) {
          prov.warnings.push('HR companion parse failed: ' + ((e1 && e1.message) || e1));
        }
        try {
          if (typeof comp.acc === 'string' && typeof ecg.parseDeviceACC === 'function') {
            // SAMPLE-VALIDITY-ENVELOPE §3.2 — the ACC companion's OWN sidecar rides in under its own
            // companion kind ('accruns', never 'runs' — that slot is the ECG primary's). Absent it,
            // this is the exact single-argument call as before.
            /* ∅ An empty ACCRUNS is present, not absent. The call shape stays as the source-mirror
               assertions pin it, because `parsePinnedRuns` reads an empty text as null either way. */
            if (comp.accruns === '') prov.warnings.push('ACCRUNS companion present, and it gave no usable data');
            var da = comp.accruns ? ecg.parseDeviceACC(comp.acc, { runsText: comp.accruns }) : ecg.parseDeviceACC(comp.acc);
            /* ∅ THE LITERAL 0 HERE WAS A COUNT NOTHING MEASURED. The ACC parser now counts the rows
               it drops, so the adapter states them the way it already states the RR and HR ones. */
            noteRows('ACC', da && da.acc && da.acc.length, da && da.rowsDropped ? da.rowsDropped.total : null);
            if (da && da.acc && da.acc.length) {
              // a stampless ACC is relative-from-0 → re-base onto the ECG anchor (Clock Contract — never now()).
              if (da.acc._relBase && frame.t0Ms != null) {
                for (var ai = 0; ai < da.acc.length; ai++) da.acc[ai].tsMs += frame.t0Ms;
                da.acc._relBase = false;
              }
              // the mount comes from the file name; without a name the postures that need it stay unknown
              if (typeof ecg.accMount === 'function') da.acc._mount = ecg.accMount(comp.accName);
              frame.deviceACC = da.acc;
              frame.accFs = da.accFs;
            }
          }
        } catch (e2) {
          prov.warnings.push('ACC companion parse failed: ' + ((e2 && e2.message) || e2));
        }
      }
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
