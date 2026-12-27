/*
 * adapters/polar-sense-ppg.js — Tepna vendor adapter: raw wrist-PPG → SignalFrame(ppg)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Polar Verity Sense / OH1 optical armband, captured with the Polar Sensor
 * Logger Android app (com.j_ware.polarsensorlogger) → per-stream `*_PPG.txt`
 * (Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient,
 * ~176 Hz). Wraps PpgDex's PURE parsePPG (the same parser the app uses) and
 * emits a SignalFrame(ppg). PpgDex is co-loaded as a namespaced global
 * (window.PpgDex) in the Unifier/OverDex/Dex-Test-Suite realm; the adapter
 * references parsePPG BY REFERENCE — never copies or reimplements it.
 *
 * frame.samples PACKS the multi-channel optical waveform — { ch:[F32×3], amb,
 *   relSec, n, durSec, length:n } — because PPG runs at 100+ Hz: per-sample row
 *   objects (the cgm/spo2 shape) would be millions, so the typed-array channels
 *   ride through `samples` while fs/t0Ms/offsetMin sit on the frame (ECG-like).
 *   PpgDex.compute(frame) reconstructs the rec and runs the real beat-detection
 *   → self-PPI → HRV pipeline. The motion gate (ACC/GYRO/MAG) and device-PPI
 *   validation are multi-file companions the single-text adapter boundary cannot
 *   carry; they degrade gracefully to absent (analyzeMotion → hasData:false) —
 *   raw optical → events is the orchestrate payoff (+PPG OverDex coverage).
 *
 * Clock Contract: parsePPG internally calls the node's LOCAL parseTimestamp
 * (ISO / numeric-epoch). DO NOT alter it; apply any vendor quirk at the ingest
 * boundary in parse() only. Device `*_PPI.txt` (pulse-pulse intervals) is an
 * rr-family stream and is intentionally routed to PulseDex via polar-rr.js — this
 * adapter owns the RAW optical waveform, PpgDex's unique self-PPI lane.
 *
 * How to collect: Polar Sensor Logger → enable PPG (+ ACC/GYRO/MAGN for the motion
 *   gate) → record → Share/export. Drop the `*_PPG.txt` (companions optional).
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  var REG = root.SignalAdapters;
  if (!REG || typeof REG.registerAdapter !== 'function') return; // registry must load first

  var VENDOR = 'Polar (Polar Sensor Logger)';
  var DEVICE = 'Verity Sense / OH1';

  REG.registerAdapter({
    id: 'polar-sense-ppg',
    signalType: 'ppg',
    vendor: VENDOR,
    device: DEVICE,

    // cheap, side-effect-free. Filename signature first (must beat polar-rr's 0.6
    // "Phone timestamp" header match, since a *_PPG.txt header also carries that
    // column), then the distinctive 6-column `channel 0/1/2` waveform header.
    detect: function (file, headText) {
      var name = ((file && file.name) || '') + '';
      var head = (headText || '') + '';
      /* ENGINE-VERIFICATION-FINDINGS §1.4 (i) — the bare-`_PPG` fallback is a PSL *default*, so it
         must not claim a file that names a DIFFERENT vendor. `Wellue_O2Ring-S_…_PPG.txt` is an
         O2Ring finger pleth (→ `adapters/o2ring-ppg.js`); claiming it here would route a Wellue
         waveform through an adapter whose provenance reads "Polar Verity Sense / OH1" — a false
         vendor stamp on the export, which is worse than the ambiguity it replaces. Symmetric to the
         suffix decline now in `oxydex-spo2.js`. Unknown-vendor `_PPG` still lands here at 0.85,
         which is what this default is for. */
      /* The vendor test comes BEFORE the 0.97 line (Tern #26544, A1). The name
         `Wellue_O2Ring_sense_PPG.txt` has `_PPG` and the word `sense`, so the 0.97 line took it and
         the router had a draw with `o2ring-ppg`. */
      if (/o2ring|wellue|viatom|checkme/i.test(name)) return 0;
      if (/_PPG\b|_PPG\./i.test(name) && /verity|sense|polar|oh1|psl/i.test(name + ' ' + head)) return 0.97;
      if (/_PPG\b|_PPG\./i.test(name)) return 0.85; // PSL default per-stream PPG naming
      // raw 6-column optical waveform header (channel 0;channel 1;channel 2)
      if (/channel\s*0/i.test(head) && /channel\s*1/i.test(head) && /(sensor\s*timestamp|ambient|Phone\s*timestamp)/i.test(head)) return 0.8;
      return 0;
    },

    // REFERENCE the existing pure parser — never copy it.
    parse: function (text, ctx) {
      ctx = ctx || {};
      var prov = { adapter: 'polar-sense-ppg', vendor: VENDOR, device: DEVICE, files: ctx.files || null, warnings: /** @type {string[]} */ ([]) };
      // Prefer the namespaced surface; fall back to the PPGDSP legacy name.
      var ppg = root.PpgDex || root.PPGDSP;
      var parseFn = ppg && typeof ppg.parsePPG === 'function' ? ppg.parsePPG : typeof root.PPGDSP !== 'undefined' && typeof root.PPGDSP.parsePPG === 'function' ? root.PPGDSP.parsePPG : null;
      if (!parseFn) return root.SignalFrame.toSignalFrame('ppg', { usable: false, reason: 'polar-sense-ppg: PpgDex/PPGDSP not in scope (load ppgdex-dsp.js before this adapter)' }, prov);

      /* ∅ AN UNREADABLE SIDECAR IS PRESENT AND GAVE NOTHING (Tern #26544, A3). The text `junk` parses
         to an object with no parameter line, no column header, no final line and no row. That is not
         a sidecar with a header and no row, which is a real answer of zero. The test reads the parsed
         object of the DSP parser by reference; this adapter parses no sidecar text of its own. */
      var unreadable = function (sc) {
        if (!sc || typeof sc !== 'object') return false;
        /* The DSP parser names these two states itself: text that is no runs file, and a file in which
           every data row is bad. Any other `err` (an empty file) has its own warning. */
        if (sc.err) return sc.err === 'sidecar-unreadable' || sc.err === 'runs-rows-unplaced';
        var rows = sc.rows || sc.spans || [];
        return sc.params == null && sc.minRun == null && !sc.sawHeader && rows.length === 0 && sc.runsDetected == null && sc.seamsReported == null && sc.examined == null;
      };
      var UNREADABLE = ' companion present, and it gave no usable data (unreadable: no parameter line, header, final line or data row that can be read)';
      var rec;
      try {
        // SAMPLE-VALIDITY-ENVELOPE §3.2 — the `…_PPGRUNS.txt` validity sidecar, when the drop paired one
        // (signal-orchestrate pairCompanions → ctx.companions.runs), rides into the parser as runsText so
        // the §∅ P5 cross-check runs. No sidecar → the exact single-argument call as before (byte-identical).
        var runsText = ctx.companions && typeof ctx.companions.runs === 'string' ? ctx.companions.runs : null;
        // SEAM-SIDECAR-CONSUMPTION §4 — and `…_PPGSEAMS.txt` on the same footing, from the same pairing
        // (ctx.companions.seams), exactly as `polar-h10-ecg.js` takes the ECG spelling. The owner ruled
        // on 2026-11-05 that a metric spanning a recorded seam REFUSES and a night with no sidecar reads
        // seams UNKNOWN, so this is the difference between an annotated unknown and a fabricated zero on
        // every orchestrated PPG night.
        var seamsText = ctx.companions && typeof ctx.companions.seams === 'string' ? ctx.companions.seams : null;
        /* ∅ A zero-byte sidecar is present, not absent. The pairing keeps an empty text, so this
           reports it. The parse input is unchanged: `parsePinnedRuns` reads an empty text as null. */
        if (runsText === '') prov.warnings.push('RUNS companion present, and it gave no usable data');
        if (seamsText === '') prov.warnings.push('SEAMS companion present, and it gave no usable data');
        rec = runsText || seamsText ? parseFn(text, { runsText: runsText, seamsText: seamsText }) : parseFn(text);
      } catch (e) {
        return root.SignalFrame.toSignalFrame('ppg', { usable: false, reason: 'polar-sense-ppg: parse error — ' + ((e && e.message) || e) }, prov);
      }

      var sideDsp = root.PPGDSP || ppg;
      if (runsText && sideDsp && typeof sideDsp.parsePinnedRuns === 'function' && unreadable(sideDsp.parsePinnedRuns(runsText))) prov.warnings.push('RUNS' + UNREADABLE);
      if (seamsText && rec && unreadable(rec.seamsSidecar)) prov.warnings.push('SEAMS' + UNREADABLE);

      if (!rec || !rec.ch || !rec.ch.length || !rec.n || rec.n < 10)
        return root.SignalFrame.toSignalFrame(
          'ppg',
          { usable: false, reason: 'polar-sense-ppg: no usable PPG samples parsed (expected Polar Sense `*_PPG.txt`: Phone timestamp;sensor ns;ch0;ch1;ch2;ambient)' },
          prov
        );

      // PACK the parsed waveform — typed-array channels + timing — under samples (with .length so
      // validateFrame's samples-payload check passes); fs/t0Ms/offsetMin are canonical frame fields.
      var samples = { ch: rec.ch, amb: rec.amb, relSec: rec.relSec, n: rec.n, durSec: rec.durSec, length: rec.n };
      var frame = root.SignalFrame.toSignalFrame(
        'ppg',
        {
          samples: samples,
          fs: rec.fs,
          t0Ms: rec.t0Ms,
          offsetMin: rec.offsetMin,
          usable: rec.n >= 200,
          reason: rec.n >= 200 ? null : 'only ' + rec.n + ' PPG sample' + (rec.n === 1 ? '' : 's') + ' (need ≥200 for beat detection)'
        },
        prov
      );

      /* ∅ AN ABSENT START TIME SAYS SO (Tern #26544, A2). `t0Ms` null is correct when no host stamp
         of the file is readable. The frame is still usable, so the warning is the only place that
         tells a reader why the record has no start time. */
      if (rec.t0Ms == null) prov.warnings.push('no readable host stamp: the start time of the record is absent');

      /* …AND THE SEAM SIDECAR'S PARSE CROSSES THE FRAME BOUNDARY, because `PpgDex.compute()` REBUILDS
         the analyze-rec from `samples` and drops anything this adapter does not carry — the §2(b)
         companion idiom below, applied to validity. Without these two keys the sidecar above would be
         parsed and then thrown away, which is the shape #4413 paid for one node over: a sidecar wired
         into one road and absent from the other. Present only when a sidecar parsed, so a drop without
         one builds a byte-identical frame. */
      /* THE PARSED RECORD ITSELF CROSSES THE BOUNDARY (Tern #25259). `PpgDex.compute()` uses it when
         `samples.ch` is still the channel list of this record, so no key of the parse is lost on
         this road. It is not enumerable: the record holds functions, and a structured copy of the
         frame must not fail on it. A copy thus loses the record, and `compute()` then says so. */
      Object.defineProperty(frame, 'parsedRec', { value: rec, enumerable: false, writable: true, configurable: true });
      if (rec.seamsSidecar) {
        frame.seamsSidecar = rec.seamsSidecar;
        frame.recordedSeams = rec.recordedSeams;
        if (rec.recordedSeamsReason) frame.recordedSeamsReason = rec.recordedSeamsReason;
      }

      // COMPANION-BUNDLE INGEST (ECG-PPG-FOLLOWUPS-HANDOFF §2(b)). The host pairs the matched motion +
      // device-PPI sidecars by stamp and hands their TEXT via ctx.companions = { acc, gyro, magn, ppi };
      // parse them with the DSP-resident parsers (PPGDSP.parseSensorXYZ / parseDevicePPI, by reference) and
      // attach to the frame so PpgDex.compute(frame) carries rec.acc/gyro/magn/devicePPI → analyze() runs the
      // motion gate (analyzeMotion → hasData) + limb posture (epochs[].position) + the device-PPI lane. No
      // companions → fields stay absent (single-text path byte-identical). PpgDex (the namespace) exposes only
      // parsePPG/compute — the sensor parsers live on PPGDSP, so resolve them there (no ppgdex-dsp.js change).
      var dsp = ppg && typeof ppg.parseSensorXYZ === 'function' ? ppg : root.PPGDSP || ppg;
      var comp = ctx.companions;
      /* ∅ A companion that is present and gives no row is not an absent companion. `parseDevicePPI`
         refuses an unknown header with a reason, and the reason travels. */
      var noteNoRows = function (kind, reason) {
        prov.warnings.push(kind + ' companion present, and it gave no usable data' + (reason ? ' (' + reason + ')' : ''));
      };
      if (comp && typeof comp === 'object' && dsp) {
        try {
          if (typeof comp.acc === 'string' && typeof dsp.parseSensorXYZ === 'function') {
            // §3.2 — the ACC's own sidecar, as `polar-acc.js` and `polar-h10-ecg.js` pass it.
            /* ∅ An empty ACCRUNS is present, not absent. The call shape stays as the source-mirror
               assertions pin it, because `parsePinnedRuns` reads an empty text as null either way. */
            if (comp.accruns === '') prov.warnings.push('ACCRUNS companion present, and it gave no usable data');
            var a = comp.accruns ? dsp.parseSensorXYZ(comp.acc, { runsText: comp.accruns }) : dsp.parseSensorXYZ(comp.acc);
            if (comp.accruns && a && unreadable(a._runsSidecar)) prov.warnings.push('ACCRUNS' + UNREADABLE);
            if (a && a.length) frame.acc = a;
            else noteNoRows('ACC');
          }
        } catch (e0) {
          prov.warnings.push('ACC companion parse failed: ' + ((e0 && e0.message) || e0));
        }
        try {
          if (typeof comp.gyro === 'string' && typeof dsp.parseSensorXYZ === 'function') {
            var g = dsp.parseSensorXYZ(comp.gyro);
            if (g && g.length) frame.gyro = g;
            else noteNoRows('GYRO');
          }
        } catch (e1) {
          prov.warnings.push('GYRO companion parse failed: ' + ((e1 && e1.message) || e1));
        }
        try {
          if (typeof comp.magn === 'string' && typeof dsp.parseSensorXYZ === 'function') {
            var mg = dsp.parseSensorXYZ(comp.magn);
            if (mg && mg.length) frame.magn = mg;
            else noteNoRows('MAGN');
          }
        } catch (e2) {
          prov.warnings.push('MAGN companion parse failed: ' + ((e2 && e2.message) || e2));
        }
        try {
          if (typeof comp.ppi === 'string' && typeof dsp.parseDevicePPI === 'function') {
            var pp = dsp.parseDevicePPI(comp.ppi);
            if (pp && pp.length) frame.devicePPI = pp;
            else noteNoRows('PPI', pp && pp.reason);
          }
        } catch (e3) {
          prov.warnings.push('PPI companion parse failed: ' + ((e3 && e3.message) || e3));
        }
      }
      return frame;
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
