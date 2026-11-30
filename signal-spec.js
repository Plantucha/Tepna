/*
 * signal-spec.js — Tepna signal-type registry (CORE, the fourth layer)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * SignalSpec keys a canonical fact-set by SIGNAL TYPE (not device): the
 * `kind` (intervals|samples), the canonical SI/clinical-metric `unit`, the
 * SignalFrame field set a frame of that type must populate, and a lazy `dsp`
 * resolver to the node's compute entry point. Adapters emit frames conforming
 * to the spec; nodes + the unifier read field names + units FROM the spec, not
 * from memory. Plain global, DOM-free, loadable in node:vm.
 *
 * The `dsp` resolvers are LAZY (only invoked when a consumer actually computes)
 * and they resolve through the NODE'S OWN NAMESPACE: a node with a namespace
 * object returns it, and a node whose entry point is a single function returns
 * that function off the namespace (`PulseDex.parseRRInput`) or off the `_bare`
 * helper object each migrated node also exposes. A page-scope global is the last
 * resort, and it serves a classic single-node realm only — `nsFn` below says why
 * a name two nodes share never falls back to one.
 * Per CLAUDE.md §Units, every unit here is metric/SI-canonical.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';
  function g(name) {
    try {
      return root[name];
    } catch {
      return undefined;
    }
  }

  /* nsFn — resolve one function THROUGH the node that owns it.

     Measured 2026-10-12 (SIGNAL-ADAPTER-FOLLOWUPS-II §8): a bare `root[name]` lookup returned
     `undefined` for `rr` (both members), for `spo2`, and for the `parse` member of `hrv` in every
     realm a consumer computes in. Each shipped host page and the Node suite set
     `__DEX_NAMESPACED__` before co-loading PulseDex, OxyDex and HRVDex, which is exactly the flag
     that stops those three from putting their helpers on the page, so the bare name they were
     looked up by no longer exists. The node surface is what the orchestrator's own host shims read
     (`root.PulseDex.parseRRInput`), so resolving there puts the spec and the shims on one function.

     The bare step is OPT-IN (`allowBare`) rather than a default, because most of these names are
     not unique to one node. `parseCSV` is OxyDex's SpO2 parser and also HRVDex's summary parser,
     and five node DSPs each define a `compute`, so on a classic page carrying two of them a bare
     lookup returns whichever loaded last. That is not a fallback but a coin toss, and handing a
     consumer the wrong parser is worse than handing it a visible `undefined`. `allowBare` is set
     only where the name belongs to exactly one node across every DSP in the repo: `parseRRInput`
     and `_pdSeriesStats` are PulseDex's alone. */
  function nsFn(nsName, fnName, allowBare) {
    var o = g(nsName);
    if (o) {
      if (typeof o[fnName] === 'function') return o[fnName];
      if (o._bare && typeof o._bare[fnName] === 'function') return o._bare[fnName];
    }
    if (!allowBare) return undefined;
    var bare = g(fnName);
    return typeof bare === 'function' ? bare : undefined;
  }

  var SignalSpec = {
    // ── intervals (RR / PPI) ────────────────────────────────────────────────
    rr: {
      kind: 'intervals',
      unit: 'ms',
      frameFields: ['intervals', 'tsMs', 't0Ms', 'offsetMin'],
      dsp: function () {
        return { parse: nsFn('PulseDex', 'parseRRInput', true), stats: nsFn('PulseDex', '_pdSeriesStats', true) };
      }
    }, // PulseDex: parseRRInput is public, _pdSeriesStats rides `_bare`
    // ── sampled waveforms / traces ──────────────────────────────────────────
    ecg: {
      kind: 'samples',
      unit: 'uV',
      frameFields: ['samples', 'fs', 't0Ms', 'offsetMin'],
      dsp: function () {
        return g('ECGDex') || g('ECGDSP');
      }
    }, // ECGDex namespace (ECGDSP legacy)
    // raw optical PPG waveform (Polar Verity Sense ~176 Hz). `au` = arbitrary units
    // (uncalibrated ADC counts — no SI unit at the raw-waveform level, like ECG µV but
    // PPG carries no calibrated quantity). samples PACKS the multi-channel waveform
    // (ch[3]+amb+relSec, typed arrays — 100+ Hz, so NOT per-sample objects); fs carries
    // the rate. PpgDex.compute reconstructs the rec → beat detection → self-PPI → HRV.
    ppg: {
      kind: 'samples',
      unit: 'au',
      frameFields: ['samples', 'fs', 't0Ms', 'offsetMin'],
      dsp: function () {
        return g('PpgDex') || g('PPGDSP');
      }
    }, // PpgDex namespace (PPGDSP legacy)
    cgm: {
      kind: 'samples',
      /* §2.3 — mg/dL is what every cgm producer actually emits: `libre-cgm.js` builds samples from
         `parsed.vMgdl` because `glucodex-dsp.js` normalises mmol/L → mg/dL at parse. Declaring
         mmol/L made the Data Unifier's routing card label mg/dL data with an 18.018x-wrong unit.
         CLAUDE.md §📏 permits mg/dL as this signal's clinical metric unit, and the mmol/L display
         switch already lives in GluDisp at the presentation boundary. */
      unit: 'mg/dL',
      frameFields: ['samples', 'tsMs', 't0Ms'],
      dsp: function () {
        return g('GLUDSP');
      }
    }, // GlucoDex namespace = GLUDSP
    spo2: {
      kind: 'samples',
      unit: '%',
      frameFields: ['samples', 't0Ms'],
      dsp: function () {
        return { parse: nsFn('OxyDex', 'parseCSV') };
      }
    }, // OxyDex: `parseCSV` is a name two nodes answer to — namespace only, never the bare global
    // ── pre-computed HRV SUMMARY (Welltory-style spot reads) — NOT a raw signal:
    //    each "sample" is an already-computed HRV measurement at an irregular time,
    //    so there is no fs; per-sample tsMs carries the timing (cgm-like). ──
    hrv: {
      kind: 'samples',
      unit: 'ms',
      frameFields: ['samples', 'tsMs', 't0Ms'],
      dsp: function () {
        return {
          parse: nsFn('HRVDex', 'parseCSV'),
          rows: nsFn('HRVDex', 'parseRows'),
          compute: nsFn('HRVDex', 'compute')
        };
      }
    }, // HRVDex: parseRows/compute are public, parseCSV rides `_bare` under the shared name
    // ── NEW signal types: EEGDex / SpiroDex still need real new DSP; the
    //    adapter layer standardizes their INGEST, not the per-signal math. ──
    eeg: {
      kind: 'samples',
      unit: 'uV',
      frameFields: ['samples', 'fs', 't0Ms', 'offsetMin'],
      dsp: function () {
        return g('EEGDSP');
      }
    },
    flow: {
      kind: 'samples',
      unit: 'L/s',
      frameFields: ['samples', 'fs', 't0Ms'],
      dsp: function () {
        return g('SPIRODSP');
      }
    },
    // ── CPAP / PAP therapy (ResMed AirSense EDF set) — SIGNAL-ADAPTER-PHASE9 node 4/4.
    //    The canonical sample payload is the 25 Hz BRP FLOW waveform (`au`/L/s); the
    //    device-scored EVE/CSL events (the node's headline `measured` value) + the rest
    //    of the decoded multi-signal set ride as a `edfSets` SIDECAR on the frame (no
    //    event carrier exists on a SignalFrame — GENERIC-EMIT-GATE-FOLLOWUPS-I §1).
    //    CPAPDex.compute reconstructs the night → CpapFusion.cpapBuildExport. EDF is
    //    BINARY + multi-file, so there is no TEXT-stream adapter — but cpap is no longer
    //    adapter-less: `adapters/resmed-edf.js` (CPAP-REAL-CORPUS §P3) registers for it and
    //    takes its bytes off the ctx escape hatch (`ctx.buffers` / `ctx.edfSets`), ignoring
    //    the `text` arg — the same hatch oxydex-spo2 uses for ctx.parseCSV. It carries the
    //    SD-card session-grouping rule (§F4). The CPAPDex app still owns its own binary
    //    ingest; cpap remains emittable via SignalOrchestrate.canEmit + the generic-gate
    //    provider, and is now ALSO reachable through the DRIVER-1 adapter registry. ──
    cpap: {
      kind: 'samples',
      unit: 'L/s',
      frameFields: ['samples', 'fs', 't0Ms'],
      dsp: function () {
        return g('CPAPDex');
      }
    }, // CPAPDex namespace (CpapDsp legacy)
    // ── auxiliary channels ──────────────────────────────────────────────────
    hr: {
      kind: 'samples',
      unit: 'bpm',
      frameFields: ['samples', 'tsMs', 't0Ms'],
      dsp: function () {
        return undefined;
      }
    },
    // acc (2026-10-18): adapters/polar-acc.js routes the Polar ACC to MotionDex, so the resolver names it.
    acc: {
      kind: 'samples',
      unit: 'g',
      frameFields: ['samples', 'fs', 't0Ms'],
      dsp: function () {
        return g('MotionDex');
      }
    },
    /* ── VENDOR-SCORED SLEEP STAGES (2026-11-29, WITHINGS-ADAPTERS) ──────────────────────────────
       A stage series is CATEGORICAL, so it carries no unit: `unit` is null and `unitOf` already
       answers null for a type it does not know, so a surface that prints the unit prints nothing
       rather than a wrong one. Writing a placeholder unit here would put a quantity word on a
       class label.

       Each sample is `{ tMs, stage, vendorCode, durSec }` at an IRREGULAR time (the per-sample
       stamps live in `tsMs`, cgm-style, and there is no fs): a vendor writes one block per
       scored run, and a night the device did not score has no sample rather than a filled one.

       TWO STAGE SETS, because two devices do not resolve the same thing, and a frame must say
       which it carries. `wake-light-deep-rem` is the four-class vocabulary the node stagers also
       speak; `wake-sleep` is the honest reading of a device whose finer classes did not hold
       against a reference (see `withings-blocks.js` CODE_WAKE_SLEEP for the measurement). A
       consumer reads `frame.stageSet` and never assumes the richer one.

       NO `dsp` RESOLVER: a vendor stage series is an INGEST, not a signal a node computes over.
       Nothing in the repo stages it, and the suite's resolver tripwire pins that fact, so wiring
       a node here later is a deliberate act with a red to clear first. */
    sleepstage: {
      kind: 'samples',
      unit: null,
      frameFields: ['samples', 'tsMs', 't0Ms'],
      stageSets: {
        'wake-sleep': ['wake', 'sleep'],
        'wake-light-deep-rem': ['wake', 'light', 'deep', 'rem']
      },
      dsp: function () {
        return undefined;
      }
    }
  };

  // Convenience: the set of known signal types + a unit lookup the unifier reads.
  SignalSpec.types = function () {
    return Object.keys(SignalSpec).filter(function (k) {
      return typeof SignalSpec[k] === 'object';
    });
  };
  SignalSpec.unitOf = function (type) {
    var s = SignalSpec[type];
    return s && typeof s === 'object' ? s.unit : null;
  };
  SignalSpec.kindOf = function (type) {
    var s = SignalSpec[type];
    return s && typeof s === 'object' ? s.kind : null;
  };

  root.SignalSpec = SignalSpec;
  if (typeof module !== 'undefined' && module.exports) module.exports = SignalSpec;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : /** @type {any} */ (this));
