/*
 * signal-orchestrate.js — Tepna shared node orchestration (RR · SpO₂ · HRV · …), UI-free, reusable
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * The ROUTER is SignalAdapters.route(); the FUSER is IntegratorDSP. This module
 * is the missing middle the Data Unifier (Phase 1) and OverDex (Phase 10) BOTH
 * need and must NOT each re-implement (SIGNAL-ADAPTER-FOLLOWUPS §1): take a
 * normalized SignalFrame and produce a schema-valid `ganglior.node-export` by
 * running the owning node's REAL public headless compute() — PulseDex.compute
 * (RR), OxyDex.compute (SpO₂), HRVDex.compute (HRV summary).
 *
 * ✅ §3 DONE — NAMESPACED-BUILD CO-LOAD (the iframe-removal pass, 2026-06-25):
 * the migrated DSPs (pulsedex/oxydex/hrvdex-dsp.js) now ship a NAMESPACED build —
 * each hangs its public surface off ONE global (PulseDex / OxyDex / HRVDex) and,
 * when root.__DEX_NAMESPACED__ is set, leaks NO bare names. So the host page (the
 * Data Unifier / OverDex / the test suite) sets that flag and co-loads all three
 * DSPs as ordinary <script> tags in ONE realm — there is NO per-node isolation
 * iframe any more. Only integrator-dsp.js still declares bare parseTimestamp/mean,
 * and it is the LONE bare-global module on the page, so nothing collides. This
 * removed the linear iframe-per-node growth flagged in -II §2, unblocks bundling a
 * single-file Data Unifier (parent §3) and the Node-side compute() CI floor (-II §3).
 *
 * pulseHost()/oxyHost()/hrvHost() are KEPT (same call sites) but now just resolve
 * once the namespace is present on the host, handing back a tiny host shim shaped
 * like the old isolation contentWindow (pw.parseRRInput · pw.PulseDex.compute ·
 * pw.DexKernel) so the Unifier/OverDex call sites are unchanged.
 *
 * ✅ PHASE-9 (§1/§2/§9a, 2026-06-24): the per-signal emit*NodeExport call PulseDex/
 * OxyDex/HRVDex .compute() — NO reach-in into private underscore globals; the emitted
 * event set is byte-identical to each app's own exportGanglior. -II §4: those three are
 * now thin wrappers under ONE signalType-dispatched emitNodeExport(frame) so consumers
 * stop branching a switch at every call site.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // ── co-load readiness: poll for the namespaced DSP on the host realm ──────
  // Scripts load synchronously before app code, so root.<NS>.compute is normally
  // present immediately; the poll only covers an out-of-order load and fails LOUD
  // (never silently) if the host forgot to co-load the namespaced DSP.
  function _await(ns) {
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      (function poll() {
        if (root[ns] && typeof root[ns].compute === 'function') return resolve(undefined);
        if (Date.now() - t0 > 8000)
          return reject(
            new Error(
              'signal-orchestrate: ' +
                ns +
                ' namespaced DSP not found on host — set window.__DEX_NAMESPACED__=true and load ' +
                ns.toLowerCase() +
                '-dsp.js (with kernel-constants.js) before using this module'
            )
          );
        setTimeout(poll, 25);
      })();
    });
  }

  // ── host shims (replace the old isolation iframe windows) ─────────────────
  // Each shim exposes exactly what the call sites read; nothing bare lands on the
  // page (the parsers come off the node namespace — PulseDex.parseRRInput / OxyDex.parseCSV).
  var _win = null,
    _oxyWin = null,
    _hrvWin = null,
    _glucoWin = null,
    _ppgWin = null,
    _ecgWin = null,
    _cpapWin = null,
    _motionWin = null;
  var _pulseReady = null,
    _oxyReady = null,
    _hrvReady = null,
    _glucoReady = null,
    _ppgReady = null,
    _ecgReady = null,
    _cpapReady = null,
    _motionReady = null;

  function pulseHost() {
    if (_pulseReady) return _pulseReady;
    _pulseReady = _await('PulseDex').then(function () {
      _win = { PulseDex: root.PulseDex, parseRRInput: root.PulseDex.parseRRInput, DexKernel: root.DexKernel };
      return _win;
    });
    return _pulseReady;
  }
  function pulseWin() {
    return _win;
  }

  // oxyHost(): the SpO₂ host shim (name kept — source-mirror gate + call sites).
  function oxyHost() {
    if (_oxyReady) return _oxyReady;
    _oxyReady = _await('OxyDex').then(function () {
      _oxyWin = { OxyDex: root.OxyDex, parseCSV: root.OxyDex.parseCSV, DexKernel: root.DexKernel };
      return _oxyWin;
    });
    return _oxyReady;
  }
  function oxyWin() {
    return _oxyWin;
  }

  // hrvHost(): the HRV-summary host shim (name kept — source-mirror gate + call sites).
  function hrvHost() {
    if (_hrvReady) return _hrvReady;
    _hrvReady = _await('HRVDex').then(function () {
      _hrvWin = { HRVDex: root.HRVDex, DexKernel: root.DexKernel };
      return _hrvWin;
    });
    return _hrvReady;
  }
  function hrvWin() {
    return _hrvWin;
  }

  /* ── THE HOST'S BUILD STAMP, OR A NAMED REASON ──────────────────────────────
     ∅ Every emit below hands the computing node a `provenance` option, so the export names the
     code that produced it. Before this helper the shared dispatcher passed none, and the DSP's
     own default (`opts.provenance !== undefined ? opts.provenance : null`) wrote `null`. So a
     number computed in this realm reached the fused export with no record of its own build,
     while the SAME intervals exported from the node's own page carried one. Tern batch 133 F1.
     `GangliorProvenance` lives on the page, never on a host shim, so the shim is read first only
     for a test realm that stubs it. Where no module loads, the block is not a bare `null`: it
     carries a NAMED reason, so a reader can tell "this page ships no provenance module" from
     "the stamp was dropped". The keys stay present and null beside the reason, because a
     consumer that reads `provenance.buildHash` must not see a dropped key (the
     `pdBuildNodeExport` contract: "absent provenance is an explicit null, never a dropped key").
     The scrub's allow-list does not carry `reason` yet, so a scrubbed export names it in
     `schema.scrubDropped` rather than keeping it — the allow-list sits in a spine module. */
  function hostProvenance(shim) {
    /* The shim WINS when it declares the key, even as a null: the shim IS the realm the caller
       handed us, so a host that states "no provenance module here" is believed. A shim that is
       silent about it falls through to the page. */
    var GP = shim && Object.prototype.hasOwnProperty.call(shim, 'GangliorProvenance') ? shim.GangliorProvenance : root.GangliorProvenance;
    if (!GP || typeof GP.stamp !== 'function') return { buildHash: null, generated: null, inputs: null, reason: 'provenance-module-unloaded' };
    return GP.stamp();
  }

  /* THE CODE THAT RUNS HERE. PpgDex and ECGDex hold no `document`, so a page has to hand them its two hashes, and
     neither emit below did. Each measurement block of a file from Data Unifier or OverDex then said "headless
     source-module run", which was false (Tern #29119, E8). The hashes are those of the page that computes, as in
     `oxyBundleCodeIdentity`. A page with no stamp gives null, and the node writes its reason. A shim that declares
     `document` wins, as for the build stamp. */
  function hostCode(shim) {
    var doc = shim && Object.prototype.hasOwnProperty.call(shim, 'document') ? shim.document : root.document;
    var ds = doc && doc.documentElement && doc.documentElement.dataset;
    var hex = /^[0-9a-f]{12}$/;
    return ds && hex.test(String(ds.manifestHash)) && hex.test(String(ds.computeHash)) ? { manifestHash: ds.manifestHash, computeHash: ds.computeHash } : null;
  }

  /* SO-1 F2 (Tern batch 100) — a frame the adapter refused reaches no DSP. Both hosts check
     `usable` before they emit (data-unifier-app.js, overdex-app.js), but this module is the one
     shared middle, and its emitters are public: a refused frame handed to one still computed
     (`adapters/coospo-rr.js` records the shipped case). Each emitter now answers such a frame with
     `{ refused: true, reason }` and calls nothing. The reason is the adapter's own (§∅). */
  function _refusal(frame) {
    if (frame && frame.usable === true) return null;
    return { refused: true, reason: (frame && frame.reason) || (frame ? 'frame-not-usable' : 'no-frame') };
  }

  // ── RR SignalFrame → ganglior.node-export via PulseDex's PUBLIC headless compute ──
  // Hand the normalized frame to PulseDex.compute() on the co-loaded host, which runs
  // PulseDex's real artifact-clean + windowed HRV + the full event windowing (hrv_drop
  // + short branch) — the SAME path PulseDex.html's exportGanglior uses.
  function emitRRNodeExport(frame, pw) {
    var refused = _refusal(frame);
    if (refused) return refused;
    pw = pw || _win;
    if (!(pw && pw.PulseDex && typeof pw.PulseDex.compute === 'function')) throw new Error('signal-orchestrate: PulseDex.compute unavailable (co-load the namespaced pulsedex-dsp.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    return pw.PulseDex.compute(
      /* `seamsSidecar` crosses the frame boundary HERE: this object IS the compute input, rebuilt from
         the frame, so a sidecar the adapter parsed and hung on the frame reaches `_pdNormalizeRRInput`
         only because this line carries it (§4, the #4441 gap). */
      {
        intervals: (frame && frame.intervals) || [],
        tsMs: frame.tsMs,
        t0Ms: frame.t0Ms != null ? frame.t0Ms : null,
        offsetMin: frame.offsetMin != null ? frame.offsetMin : null,
        nBlocked: frame && frame.counts && frame.counts.nBlocked != null ? frame.counts.nBlocked : null,
        /* RA-1 — the zero count and the places of the removed beats. A frame with neither sends null, and
           PulseDex then publishes an unknown count, never a 0 that nobody measured (∅). */
        nZeroIn: frame && frame.counts && frame.counts.nZeroIn != null ? frame.counts.nZeroIn : null,
        removedBefore: (frame && frame.removedBefore) || null,
        /* RA-4 — with no blocker column, `nBlocked` 0 is not a measured zero. This flag says so. */
        nCellUnread: frame && frame.counts && frame.counts.nCellUnread != null ? frame.counts.nCellUnread : null,
        blockerColumnAbsent: frame && frame.counts && typeof frame.counts.blockerColumnAbsent === 'boolean' ? frame.counts.blockerColumnAbsent : null,
        seamsSidecar: (frame && frame.seamsSidecar) || null
      },
      { kernel: pw.DexKernel || root.DexKernel || null, ingest: ingest, provenance: hostProvenance(pw) }
    );
  }

  // ── SpO₂ SignalFrame → ganglior.node-export via OxyDex's PUBLIC headless compute ──
  // OxyDex.compute() runs the real parseCSV→processNight pipeline and emits a single-
  // night summary node-export (same shape OxyDex.html exportJSON emits; the Integrator's
  // adaptOxyDex synthesizes spo2_desaturation + autonomic_arousal from desatProfile/hr_spikes).
  function emitSpO2NodeExport(frame, ow) {
    var refused = _refusal(frame);
    if (refused) return refused;
    /* WS-1 — spot reads are good data, so the frame stays usable. The night metrics need a continuous
       trace, so this road refuses them by the flag of the adapter and not by the shape of a row. */
    if (frame.spotReads === true) return { refused: true, reason: 'spot reads — the OxyDex night metrics need a continuous SpO₂ trace' };
    ow = ow || _oxyWin;
    if (!(ow && ow.OxyDex && typeof ow.OxyDex.compute === 'function')) throw new Error('signal-orchestrate: OxyDex.compute unavailable (co-load the namespaced oxydex-dsp.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    return ow.OxyDex.compute(frame, {
      kernel: ow.DexKernel || root.DexKernel || null,
      ingest: ingest,
      provenance: hostProvenance(ow),
      fname: (frame.provenance.files && frame.provenance.files[0]) || null,
      offsetMin: frame.offsetMin != null ? frame.offsetMin : null
    });
  }

  // ── HRV-summary SignalFrame → ganglior.node-export via HRVDex's PUBLIC headless compute ──
  // HRVDex.compute() builds the SAME ganglior.node-export HRVDex.html exportGanglior emits
  // (hrv_low measured + stress_high heuristic/derived). The welltory-summary adapter already
  // applied the Baevsky unit guard + stamped provenance.derived at ingest; that flag rides in.
  function emitSummaryNodeExport(frame, hw) {
    var refused = _refusal(frame);
    if (refused) return refused;
    hw = hw || _hrvWin;
    if (!(hw && hw.HRVDex && typeof hw.HRVDex.compute === 'function')) throw new Error('signal-orchestrate: HRVDex.compute unavailable (co-load the namespaced hrvdex-dsp.js)');
    var ingest = {
      adapter: frame.provenance.adapter,
      vendor: frame.provenance.vendor,
      device: frame.provenance.device,
      via: frame.provenance.via || 'signal-orchestrate',
      derived: frame.provenance.derived || false
    };
    return hw.HRVDex.compute(frame, {
      kernel: hw.DexKernel || root.DexKernel || null,
      ingest: ingest,
      provenance: hostProvenance(hw)
    });
  }

  // glucoHost(): GlucoDex CGM host shim. GlucoDex is a co-load global (same realm,
  // not an iframe), so this resolves immediately once window.GlucoDex is present —
  // no _await iframe boot needed. Mirror shape of oxyHost for call-site uniformity.
  function glucoHost() {
    if (_glucoReady) return _glucoReady;
    _glucoReady = _await('GlucoDex').then(function () {
      _glucoWin = { GlucoDex: root.GlucoDex, DexKernel: root.DexKernel };
      return _glucoWin;
    });
    return _glucoReady;
  }
  function glucoWin() {
    return _glucoWin;
  }

  // ppgHost(): PpgDex raw-PPG host shim. PpgDex is a co-load global (same realm, not an
  // iframe), so this resolves immediately once window.PpgDex is present. Mirrors glucoHost.
  function ppgHost() {
    if (_ppgReady) return _ppgReady;
    _ppgReady = _await('PpgDex').then(function () {
      _ppgWin = { PpgDex: root.PpgDex, DexKernel: root.DexKernel };
      return _ppgWin;
    });
    return _ppgReady;
  }
  function ppgWin() {
    return _ppgWin;
  }

  // ── PPG SignalFrame → ganglior.node-export via PpgDex's PUBLIC headless compute ──
  // PpgDex.compute() runs the real optical beat-detection → self-PPI → HRV pipeline and emits the
  // node-export via the shared ppgBuildNodeExport builder (brief §1B parity). The app's exportGanglior
  // emits the LIGHT export (recording + ganglior_events); the orchestrate path opts into the RICH superset
  // (rich:true below — adds hrv/quality/timeseries) without changing the app's byte-identical light stream. The
  // frame's `samples` PACKS the multi-channel waveform (ch[3]+amb+relSec); compute() reads it
  // straight (the §1 compute()-shape contract — accept the canonical frame, not only {text}).
  function emitPpgNodeExport(frame, pw) {
    var refused = _refusal(frame);
    if (refused) return refused;
    pw = pw || _ppgWin;
    if (!(pw && pw.PpgDex && typeof pw.PpgDex.compute === 'function')) throw new Error('signal-orchestrate: PpgDex.compute unavailable (co-load the namespaced ppgdex-dsp.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    return pw.PpgDex.compute(frame, {
      kernel: pw.DexKernel || root.DexKernel || null,
      ingest: ingest,
      provenance: hostProvenance(pw),
      code: hostCode(pw),
      source: frame.provenance.adapter || 'signal-orchestrate',
      fname: (frame.provenance.files && frame.provenance.files[0]) || null,
      // rich: carry hrv.time/frequency + quality + timeseries.epochs[].position so a Unifier/OverDex-routed
      // PPG file feeds HRV consensus + (companions §1b) posture (ECG-PPG-FOLLOWUPS-HANDOFF §1 / PPGDEX-FOLLOWUPS §1).
      // The app's exportGanglior() does NOT pass this → its light stream stays byte-identical.
      rich: true,
      offsetMin: frame.offsetMin != null ? frame.offsetMin : null
    });
  }

  // ecgHost(): ECGDex raw-ECG host shim. ECGDex is a co-load global (same realm, not an
  // iframe), so this resolves immediately once window.ECGDex is present. Mirrors ppgHost.
  function ecgHost() {
    if (_ecgReady) return _ecgReady;
    _ecgReady = _await('ECGDex').then(function () {
      _ecgWin = { ECGDex: root.ECGDex, DexKernel: root.DexKernel };
      return _ecgWin;
    });
    return _ecgReady;
  }
  function ecgWin() {
    return _ecgWin;
  }

  // ── ECG SignalFrame → ganglior.node-export via ECGDex's PUBLIC headless compute ──
  // ECGDex.compute() runs the real band-pass → Pan-Tompkins R-peak (NO Worker — the pure
  // detector inside analyze()) → per-beat SQI → HRV → CVHR/apnea pipeline and emits the node-export
  // via the shared ecgBuildNodeExport builder (brief §1B parity). The app's exportGanglior emits the
  // LIGHT export (recording + ganglior_events); the orchestrate path opts into the RICH superset
  // (rich:true below — adds hrv/quality/timeseries/sleep) without changing the byte-identical light stream. ECG is SINGLE-channel,
  // so the frame's `samples` is a plain Int16Array + fs/t0Ms on the frame (NOT PpgDex's packed
  // multi-channel object — PPGDEX-FOLLOWUPS §8); compute() reads it straight (the §1 compute()-
  // shape contract — accept the canonical frame, not only {text}).
  function emitEcgNodeExport(frame, ew) {
    var refused = _refusal(frame);
    if (refused) return refused;
    ew = ew || _ecgWin;
    if (!(ew && ew.ECGDex && typeof ew.ECGDex.compute === 'function')) throw new Error('signal-orchestrate: ECGDex.compute unavailable (co-load the namespaced ecgdex-dsp.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    return ew.ECGDex.compute(frame, {
      kernel: ew.DexKernel || root.DexKernel || null,
      ingest: ingest,
      provenance: hostProvenance(ew),
      code: hostCode(ew),
      source: frame.provenance.adapter || 'signal-orchestrate',
      fname: (frame.provenance.files && frame.provenance.files[0]) || null,
      // rich: carry the whole-record HRV axis + quality + timeseries.epochs[].position + sleep so a
      // Unifier/OverDex-routed ECG file feeds HRV consensus + (companions §2b) posture (ECG-PPG-FOLLOWUPS-HANDOFF
      // §1 / ECGDEX-FOLLOWUPS-II §2). The app's exportGanglior() does NOT pass this → light stream byte-identical.
      rich: true,
      offsetMin: frame.offsetMin != null ? frame.offsetMin : null
    });
  }

  // ── CGM SignalFrame → ganglior.node-export via GlucoDex's PUBLIC headless compute ──
  // GlucoDex.compute() runs the real parseCSV→analyze pipeline and emits the light
  // node-export (recording + ganglior_events) — the SAME shape glucodex-app.js
  // exportGanglior emits, via the shared glucoBuildNodeExport builder (brief §1B parity).
  function emitCgmNodeExport(frame, gw) {
    var refused = _refusal(frame);
    if (refused) return refused;
    gw = gw || _glucoWin;
    if (!(gw && gw.GlucoDex && typeof gw.GlucoDex.compute === 'function')) throw new Error('signal-orchestrate: GlucoDex.compute unavailable (co-load the namespaced glucodex-dsp.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    return gw.GlucoDex.compute(frame, {
      kernel: gw.DexKernel || root.DexKernel || null,
      ingest: ingest,
      source: frame.provenance.adapter || 'signal-orchestrate',
      provenance: hostProvenance(gw)
    });
  }

  // cpapHost(): CPAPDex PAP-therapy host shim. CPAPDex is a co-load global (same realm,
  // not an iframe), so this resolves once window.CPAPDex is present. Mirrors ecgHost.
  function cpapHost() {
    if (_cpapReady) return _cpapReady;
    _cpapReady = _await('CPAPDex').then(function () {
      _cpapWin = { CPAPDex: root.CPAPDex, DexKernel: root.DexKernel };
      return _cpapWin;
    });
    return _cpapReady;
  }
  function cpapWin() {
    return _cpapWin;
  }

  // ── CPAP SignalFrame → ganglior.node-export via CPAPDex's PUBLIC headless compute ──
  // GENERIC-EMIT-GATE-FOLLOWUPS-I §1 frame-shape decision: a SignalFrame has NO event carrier,
  // but CPAPDex's headline value is the device-scored EVE/CSL events from the EDF annotations.
  // So the canonical `cpap` frame carries the 25 Hz BRP FLOW waveform in `samples` (so it
  // validates) PLUS the decoded multi-signal set(s) as a `frame.edfSets` SIDECAR (the
  // ECG-companion pattern). CPAPDex.compute reads the sidecar straight — buildSessionFromEdf
  // → buildNight → CpapFusion.cpapBuildExport (the SAME shared builder the app's exportNight
  // uses, so the Unifier/OverDex export is byte-identical). EDF binary ingest itself stays the
  // CPAPDex APP's job (the readAsText host boundary can't carry binary), so there is no
  // text-stream adapter; canEmit('cpap') + this emitter are the gated emit path (DRIVER 2).
  function emitCpapNodeExport(frame, cw) {
    var refused = _refusal(frame);
    if (refused) return refused;
    cw = cw || _cpapWin;
    if (!(cw && cw.CPAPDex && typeof cw.CPAPDex.compute === 'function')) throw new Error('signal-orchestrate: CPAPDex.compute unavailable (co-load the namespaced cpapdex-dsp.js + cpapdex-fusion.js)');
    var ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate' };
    /* ∅ The CPAP emit passes NO `provenance` option, and that is deliberate. The shared builder
       `CpapFusion.cpapBuildExport` reads `GangliorProvenance` out of its own realm, so the stamp
       arrives once the page loads the module. An option here would be a key the builder drops. */
    return cw.CPAPDex.compute(frame, {
      kernel: cw.DexKernel || root.DexKernel || null,
      ingest: ingest,
      fname: (frame.provenance.files && frame.provenance.files[0]) || null,
      offsetMin: frame.offsetMin != null ? frame.offsetMin : null
    });
  }

  // motionHost(): MotionDex IMU host shim. MotionDex is a co-load global (same realm), resolved like ecgHost.
  function motionHost() {
    if (_motionReady) return _motionReady;
    _motionReady = _await('MotionDex').then(function () {
      _motionWin = { MotionDex: root.MotionDex, DexKernel: root.DexKernel };
      return _motionWin;
    });
    return _motionReady;
  }
  function motionWin() {
    return _motionWin;
  }

  /* ── ACC SignalFrame → ganglior.node-export via MotionDex's PUBLIC headless compute ──
     The ACC is MotionDex's own signal. Before 2026-10-18 no adapter routed it, so OverDex set every
     `_ACC.txt` aside and MotionDex reached the Integrator only from a hand-exported JSON. MotionDex
     reads TWO sites in ONE run (motiondex-app.js does the same): the chest ACC carries posture and
     respiratory effort, the arm ACC carries actigraphy. So a chest frame and an arm frame of the same
     night are ONE MotionDex recording, and `frame.partner` (set by pairMotionFrames) is the other
     site. Two separate runs would publish two MotionDex records with one stamp, and the Integrator's
     ±30 s dedupe would drop the second as a duplicate. */
  function emitAccNodeExport(frame, mw) {
    // SO-1 F2 — the pair computes when either frame is usable; with none usable, it refuses.
    // Before, each refused frame was skipped and MotionDex.compute({}) ran on nothing.
    if (_refusal(frame) && _refusal(frame && frame.partner)) return _refusal(frame);
    mw = mw || _motionWin;
    if (!(mw && mw.MotionDex && typeof mw.MotionDex.compute === 'function' && typeof mw.MotionDex.buildNodeExport === 'function'))
      throw new Error('signal-orchestrate: MotionDex.compute unavailable (co-load motiondex-dsp.js)');
    var input = {},
      files = [],
      streams = [];
    [frame, frame.partner].forEach(function (f) {
      if (!f || !f.usable) return;
      var slot = f.site === 'chest' ? 'chestAcc' : 'acc';
      if (input[slot]) return; // one stream per slot; a second same-site frame is not merged
      input[slot] = f.samples;
      /* 🔴 THE FRAME BOUNDARY. This rebuilds MotionDex's compute input from the frame, so a sidecar
         the adapter parsed and this rebuild omitted would be read and then discarded — the shape
         #4441 fixed one node over. `polar-acc` hangs the parsed sidecar on the row array AND on the
         frame; the slot carries it explicitly, so the input does not depend on array properties
         surviving the hand-off. */
      if (f.seamsSidecar) input[slot + 'Seams'] = f.seamsSidecar;
      if (f.site !== 'chest') {
        if (f.gyro) input.gyro = f.gyro;
        if (f.mag) input.mag = f.mag;
      }
      ((f.provenance && f.provenance.files) || []).forEach(function (n) {
        files.push(n);
      });
      /* SO-1 (Tern batch 157 S3) — one entry per merged file, with its own device and clock. */
      var fp = f.provenance || {};
      streams.push({
        site: f.site === 'chest' ? 'chest' : 'arm',
        slot: slot,
        adapter: fp.adapter != null ? fp.adapter : null,
        vendor: fp.vendor != null ? fp.vendor : null,
        device: fp.device != null ? fp.device : null,
        t0Ms: f.t0Ms != null ? f.t0Ms : null,
        spanSec: f.spanSec != null ? f.spanSec : null,
        files: (fp.files || []).slice()
      });
    });
    var summary = mw.MotionDex.compute(input);
    var exp = mw.MotionDex.buildNodeExport(summary, { kernel: mw.DexKernel || root.DexKernel || null, provenance: hostProvenance(mw) });
    if (exp && exp.schema && !exp.schema.ingest)
      exp.schema.ingest = { adapter: frame.provenance.adapter, vendor: frame.provenance.vendor, device: frame.provenance.device, via: frame.provenance.via || 'signal-orchestrate', files: files };
    /* SO-1 (Tern batch 157 S3) — the top-level `device` names the primary frame only, so a merged
       recording named one file's device beside the other file's axis. `streams` names one device
       and one clock for each file. `offsetMs` is arm t0 minus chest t0, and null unless both files
       carry a t0. The top-level keys stay, for the readers that already read them. */
    if (exp && exp.schema && exp.schema.ingest) {
      exp.schema.ingest.streams = streams;
      var chestS = streams.filter(function (x) {
        return x.site === 'chest';
      })[0];
      var armS = streams.filter(function (x) {
        return x.site === 'arm';
      })[0];
      exp.schema.ingest.offsetMs = chestS && armS && chestS.t0Ms != null && armS.t0Ms != null ? armS.t0Ms - chestS.t0Ms : null;
    }
    return exp;
  }

  /* pairMotionFrames(frames) → [frame], each chest frame carrying `.partner` = the arm frame nearest
     to it in t0Ms, within MAX_COMPANION_GAP_MS (a different night is never a partner). An arm frame
     no chest frame claimed runs on its own. A frame without a t0Ms is never paired: no clock, no match.
     Pure: it sets `.partner` and returns the frames to emit, in input order. */
  function pairMotionFrames(frames) {
    var chest = [],
      arm = [];
    (frames || []).forEach(function (f) {
      if (f) (f.site === 'chest' ? chest : arm).push(f);
    });
    var taken = [];
    chest.forEach(function (c) {
      var best = null,
        bestGap = Infinity;
      arm.forEach(function (a) {
        if (taken.indexOf(a) >= 0 || c.t0Ms == null || a.t0Ms == null) return;
        var gap = Math.abs(a.t0Ms - c.t0Ms);
        if (gap <= MAX_COMPANION_GAP_MS && gap < bestGap) {
          best = a;
          bestGap = gap;
        }
      });
      c.partner = best;
      if (best) taken.push(best);
    });
    return (frames || []).filter(function (f) {
      return f && taken.indexOf(f) < 0;
    });
  }

  // ── node-export one-line summary (SIGNAL-ADAPTER-FOLLOWUPS-II §5 / -III §3) ──
  // ONE node-agnostic summarizer keyed on exp.schema.node, shared by BOTH surfaces
  // (OverDex _computedDetail · the Unifier _emitNote) so the per-node one-liner lives
  // in ONE place instead of being copy-branched in two files (and drifting). Each new
  // migrated node adds ONE case here, nowhere else. Falls back to payload-shape sniffing
  // for a pre-schema export, then to 'computed'.
  function nodeExportSummary(exp) {
    if (!exp) return 'computed';
    var node = exp.schema && exp.schema.node;
    var nEv = Array.isArray(exp.ganglior_events) ? exp.ganglior_events.length : 0;
    if (node === 'PulseDex' || (exp.hrv && exp.hrv.time)) {
      var rm = exp.hrv && exp.hrv.time && exp.hrv.time.rmssd != null ? exp.hrv.time.rmssd : '—';
      return nEv + ' events · rmssd ' + rm;
    }
    // Before the case below, which reads each list of nights as OxyDex and would show an ODI here.
    if (node === 'CPAPDex' && Array.isArray(exp.nights) && exp.nights[0]) return 'night 1 of ' + exp.nights.length + ' · ' + nodeExportSummary(exp.nights[0]);
    if (node === 'OxyDex' || (Array.isArray(exp.nights) && exp.nights[0])) {
      var nn = (exp.nights && exp.nights[0]) || {};
      var odi = nn.odi4 && nn.odi4.rate != null ? nn.odi4.rate : '—';
      var mn = nn.stats && nn.stats.minSpo2 != null ? nn.stats.minSpo2 + '%' : '—';
      // The line reads the first night only, so an export of more nights says which one it shows.
      var nN = Array.isArray(exp.nights) ? exp.nights.length : 0;
      return (nN > 1 ? 'night 1 of ' + nN + ' · ' : '') + 'ODI ' + odi + ' · minSpO₂ ' + mn;
    }
    if (node === 'HRVDex' || (exp.recording && exp.recording.source === 'welltory')) {
      var nMeas = exp.recording && exp.recording.measurements;
      return nEv + ' events' + (Number.isFinite(nMeas) ? ' · ' + nMeas + ' measurements' : '');
    }
    if (node === 'GlucoDex') {
      /* `recording.events` is the event count, so this line once showed one number under two names. The
         reading count is `glucose.nMeasured`. An export that lacks it gets no count (§∅). */
      var nRead = exp.glucose && exp.glucose.nMeasured;
      return nEv + ' glycemic events' + (Number.isFinite(nRead) ? ' · ' + nRead + ' readings' : '');
    }
    if (node === 'PpgDex') {
      return nEv + ' events · raw wrist-PPG';
    }
    if (node === 'ECGDex') {
      /* KL-4d-2 — the pages that use this line score ECG without the stage network, so the one-line
         summary names a missing stage answer and its reason. */
      var _sr = exp.sleep && !exp.sleep.suppressed && exp.sleep.stagesReason ? ' · sleep stages not scored: ' + exp.sleep.stagesReason : '';
      return nEv + ' events · raw ECG' + _sr;
    }
    if (node === 'MotionDex') {
      return nEv + ' posture changes · accelerometer';
    }
    if (node === 'CPAPDex') {
      var nS = exp.recording && exp.recording.sessionCount != null ? exp.recording.sessionCount : exp.recording && Array.isArray(exp.recording.sessions) ? exp.recording.sessions.length : '?';
      var ahi = exp.metrics && exp.metrics.residualAHI != null ? exp.metrics.residualAHI : '—';
      return nEv + ' events · AHI ' + ahi + ' · ' + nS + ' session' + (nS === 1 ? '' : 's');
    }
    return 'computed';
  }

  // ── unified dispatch (SIGNAL-ADAPTER-FOLLOWUPS-II §4) ─────────────────────
  // ONE entry routing on frame.signalType, so OverDex / the Unifier stop branching a
  // per-signal switch at every call site. The three emit*NodeExport above stay as named
  // wrappers (call sites + the source-mirror gate reference them by name). Resolves the
  // cached host shim itself; the caller still boots the relevant host first.
  function emitNodeExport(frame, host) {
    var st = frame && frame.signalType;
    if (st === 'rr') return emitRRNodeExport(frame, host || _win);
    if (st === 'spo2') return emitSpO2NodeExport(frame, host || _oxyWin);
    if (st === 'hrv') return emitSummaryNodeExport(frame, host || _hrvWin);
    if (st === 'cgm') return emitCgmNodeExport(frame, host || _glucoWin);
    if (st === 'ppg') return emitPpgNodeExport(frame, host || _ppgWin);
    if (st === 'ecg') return emitEcgNodeExport(frame, host || _ecgWin);
    if (st === 'cpap') return emitCpapNodeExport(frame, host || _cpapWin);
    if (st === 'acc') return emitAccNodeExport(frame, host || _motionWin);
    throw new Error('signal-orchestrate: no compute path for signalType "' + st + '"');
  }

  /* Why `emitNodeExport` gave no export, for the reader: `{ reason, detail }`, or null when the node does not
     say. The emitters keep their null, because OverDex reads it. Only OxyDex names its refusal today
     (`OxyDex.computeRefusal`); a node that adds one gets its line here. */
  function exportRefusal(frame, host) {
    var refused = _refusal(frame);
    if (refused) return { reason: refused.reason, detail: null };
    if (frame.signalType !== 'spo2') return null;
    var node = (host || _oxyWin || {}).OxyDex;
    return node && typeof node.computeRefusal === 'function' ? node.computeRefusal(frame) : null;
  }

  // ── COMPANION PAIRING (ECG-PPG-FOLLOWUPS-HANDOFF §2(b)) ──────────────────────
  // A multi-stream node (ECGDex `*_ECG.txt`, PpgDex `*_PPG.txt`) is captured by Polar Sensor
  // Logger as a PRIMARY waveform + device sidecars (ECG: _RR/_HR/_ACC; PPG: _ACC/_GYRO/_MAGN/_PPI),
  // all sharing ONE `YYYYMMDD_HHMMSS` filename stamp. The single-text adapter boundary drops them;
  // this lifts the apps' loadFiles nearest-by-stamp pairing into ONE shared place both hosts (Data
  // Unifier · OverDex) call, so the matched companion TEXT rides to the adapter via ctx.companions →
  // the frame → compute(). Pairs by FILENAME stamp (known before parsing; PSL stamps every stream of
  // one recording identically), so no chicken-and-egg with the not-yet-parsed frame's t0Ms.
  // 'runs' is the validity sidecar — `…_PPGRUNS.txt` for PPG, `…_ECGRUNS.txt` for ECG (one writer emits both) — SAMPLE-VALIDITY-ENVELOPE §3.2; its TEXT rides
  // to each node's adapter as ctx.companions.runs and from there into parsePPG / parseECGText(text, { runsText }).
  // 'seams' is the clock-seam sidecar — `…_ECGSEAMS.txt` for ECG and `…_PPGSEAMS.txt` for PPG — and it rides the same road as
  // ctx.companions.seams into parseECGText / parsePPG, so an orchestrated night refuses over a recorded seam (SEAM-SIDECAR-CONSUMPTION §4).
  // 'accseams' is the ACC stream's own clock-seam sidecar (`…_ACCSEAMS.txt`), which rides to polar-acc as
  // ctx.companions.accseams and into parseSensorXYZ(text, { seamsText }). It keeps a kind of its own for the
  // reason 'accruns' does: an ECG primary carries 'seams' too, and one slot shared by two of a device's sidecars
  // lets nearest-stamp hand the ECG the ACC's seams.
  /* `spo2` joined 2026-09-25: the O2Ring's raw dual-wavelength waveform is SELF-CALIBRATED against the
     ring's own 1 Hz series, so without that companion `spo2WaveformTrend` refuses by design — the
     Unifier could route the waveform correctly (#3075) and still never produce a trend.
     ⚠️ Its sidecar lane is `ppg2wruns`, NOT `runs`, and that is #3077's ruling applied rather than
     re-derived: *"a kind IS the slot name here (`out[kind]`), so returning 'runs' would put `_ACCRUNS`
     in the same slot as `_ECGRUNS` on the SAME device"*. This branch first wrote `runs`, and the
     rebase over #3077 is what surfaced it — the same shape, one stream later. No live collision today
     (the only other `runs` candidates are Polar files, which the vendor-family filter already
     excludes for an O2Ring primary), but a slot shared by two of one device's sidecars is a pairing
     that fails by looking like it worked, and the fix costs one word. */
  var _COMPANION_KINDS = {
    ecg: ['rr', 'hr', 'acc', 'runs', 'accruns', 'seams'],
    ppg: ['acc', 'gyro', 'magn', 'ppi', 'runs', 'accruns', 'seams'],
    spo2: ['spo2', 'ppg2wruns'],
    acc: ['accruns', 'gyro', 'magn', 'accseams'],
    /* AN INTERVAL PRIMARY HAS ONE COMPANION CHANNEL AND TWO SPELLINGS FOR IT (§4). A Verity PPI
       stream is paired with `_PPISEAMS`, an H10 RR stream with `_HRSEAMS` — the HR writer owns the
       `_RR.txt` sibling, so its sidecar carries the HR spelling — and a device writes one of the two,
       never both. Separate kinds because a kind IS the slot name (`out[kind]`), the discipline
       `streamKind` states: one shared slot would let nearest-stamp pick between a Verity's PPI seams
       and its PPG seams on the same device at the same stamp. */
    rr: ['ppiseams', 'hrseams']
  };
  // DEEP-AUDIT-II §10.2 — a sidecar is written in the SAME recording session (its filename stamp is
  // minutes from the primary's). A candidate whose nearest stamp is more than a day away is a
  // DIFFERENT recording, never a companion (a 5-day-old ACC must not attach and rewrite which beats
  // reach the HRV numbers). Deliberately generous — real same-session stamps differ by seconds.
  var MAX_COMPANION_GAP_MS = 24 * 3600000;
  function companionKinds(signalType) {
    return (_COMPANION_KINDS[signalType] || []).slice();
  }
  function streamKind(name) {
    var u = String(name == null ? '' : name).toUpperCase();
    if (/_PPGRUNS\b|_PPGRUNS\./.test(u)) return 'runs'; // the validity sidecar — before `_PPG`, which does not match it anyway (no boundary before RUNS)
    if (/_ECGRUNS\b|_ECGRUNS\./.test(u)) return 'runs'; // the ECG validity sidecar — MUST precede `_ECG`, which does not match it either, for the same reason
    /* The ACC companion's sidecar gets its OWN kind, never 'runs'. Measured 2026-09-25: a kind IS the
       slot name here (`out[kind]`), so returning 'runs' would put `_ACCRUNS` in the same slot as
       `_ECGRUNS` on the SAME device, where nearest-stamp decides between two identical stamps — the
       ECG's own sidecar could be silently replaced by the ACC's, and the failure would look like a
       working pairing. A distinct kind cannot collide. */
    if (/_ACCRUNS\b|_ACCRUNS\./.test(u)) return 'accruns';
    /* THE BOX'S CLOCK-SEAM SIDECAR for the ECG stream (SEAM-SIDECAR-CONSUMPTION §4; owner ruling
       2026-11-05). Its OWN kind for the reason the block above states — the box writes one sidecar
       per stream, so `_ACCSEAMS`, `_HRSEAMS` and `_PPISEAMS` exist beside this one, and a shared
       slot would let nearest-stamp replace the ECG's own seams with the ACC's. Tested before `_ECG`,
       which cannot match it anyway (no boundary before SEAMS), exactly as `_ECGRUNS` is. Only a
       spelling some node can PLACE returns a kind here: a sidecar no node can place must not arrive
       as one that can. `_PPGSEAMS` joined on 2026-11-06, when PpgDex gained `parsePpgSeams` and
       placed the rows on its own sample axis; `_PPISEAMS` and `_HRSEAMS` still name streams no node
       places, and they keep their absence of a kind. `_PPISEAMS` and `_HRSEAMS` joined on 2026-11-06
       under kinds of their own, when PulseDex gained `parsePdSeams` and placed their rows on its beat
       axis — the fourth and last node leg. */
    if (/_ECGSEAMS\b|_ECGSEAMS\./.test(u)) return 'seams';
    if (/_PPGSEAMS\b|_PPGSEAMS\./.test(u)) return 'seams';
    /* The interval streams' seam sidecars, one kind each. Tested before `_PPI` and `_HR`, which cannot
       match them anyway (no boundary before SEAMS), exactly as `_ECGRUNS` is tested before `_ECG`. */
    if (/_PPISEAMS\b|_PPISEAMS\./.test(u)) return 'ppiseams';
    if (/_HRSEAMS\b|_HRSEAMS\./.test(u)) return 'hrseams';
    /* THE ACC STREAM'S SEAM SIDECAR, under a kind of its OWN — `accseams`, never the primaries'
       `seams`. MotionDex gained `parseAccSeams` on 2026-11-06 and places these rows on its own
       sample axis, so the file now has a node; and the slot discipline two blocks up decides the
       spelling. An ECG primary's companion list already carries `seams`, and a kind IS the slot name
       here, so returning `seams` would make `_ACCSEAMS` a candidate for the ECG's own seam slot on
       the same device, where nearest-stamp picks between two identical stamps. */
    if (/_ACCSEAMS\b|_ACCSEAMS\./.test(u)) return 'accseams';
    /* The O2Ring's raw dual-wavelength lane, and its sidecar takes its OWN kind for the reason the
       block above states — one device, two sidecars, and a shared slot is a silent replacement.
       `_PPG2WRUNS` is tested FIRST because the sidecar name is built by APPENDING to the stream
       suffix, so it contains the whole of `_PPG2W`; that ordering trap has now cost this repo four
       separate finds, and an order-independent reading is not worth the risk here. */
    if (/_PPG2WRUNS\b|_PPG2WRUNS\./.test(u)) return 'ppg2wruns';
    if (/_PPG2W\b|_PPG2W\./.test(u)) return 'ppg2w'; // MUST precede `_PPG`, which cannot see it (a word char follows PPG)
    if (/_SPO2\b|_SPO2\./.test(u)) return 'spo2'; // the ring's 1 Hz oximetry CSV — the waveform's calibration partner
    if (/_ECG\b|_ECG\./.test(u)) return 'ecg';
    if (/_PPG\b|_PPG\./.test(u)) return 'ppg';
    if (/_GYRO\b|_GYRO\./.test(u)) return 'gyro';
    if (/_MAGN?\b|_MAGN?\./.test(u)) return 'magn'; // §6.4 — capture-host writes _MAG.txt, PSL writes _MAGN.txt; motiondex-dsp.js knew both, these did not
    if (/_ACC\b|_ACC\./.test(u)) return 'acc';
    if (/_PPI\b|_PPI\./.test(u)) return 'ppi';
    if (/_HR\b|_HR\./.test(u)) return 'hr';
    if (/_RR\b|_RR\./.test(u)) return 'rr';
    return null;
  }
  // Floating wall-clock ms (Clock Contract) from a filename stamp. Resolution order matters:
  //
  //   (1) ANCHORED after a Polar device id — the same shape dex-ingest.js:stampMs uses. The old
  //       single unanchored pattern below ate a NUMERIC device id as the date: on the real corpus
  //       `Polar_H10_02849638_20260617_010616_ACC.txt` parsed as year 0284 (it consumed `0284|96|38`
  //       then took `20|26|06` — i.e. only the MONTH digits of the true date), so every H10 file in a
  //       given month collapsed to ONE stamp. pairCompanions' nearest-stamp tiebreak then degraded to
  //       "first candidate of that kind": measured 147/153 wrong-night pairings across 51 ECG primaries
  //       (ENGINE-VERIFICATION-FINDINGS-2026-07-18-BRIEF §1.1). A LETTERED id (`0C301E3F`, or the
  //       `AAAA`/`X` ids the older tests used) can't be misread as digits, which is why it hid so long.
  //   (2) Year-restricted general fallback — keeps NON-Polar vendors stamping exactly as before, but
  //       requires a plausible `20xx` year so a numeric id can no longer masquerade as one.
  //
  // Do NOT collapse these back into one loose pattern.
  function fnameStampMs(name) {
    var s = String(name == null ? '' : name);
    // Both patterns stay as the ACCEPT TEST, so the two-pattern rule above still binds and this
    // function still claims exactly the names it claimed. The INSTANT comes from clock.js, which
    // range-validates the components (Clock Contract §2.7); the bare `Date.UTC` that stood here
    // rolled an impossible stamp onto a real instant and fed it to pairCompanions' nearest-stamp
    // tiebreak. clock.js reads MAXIMAL digit runs from the RIGHT, so it also refuses the id-eating
    // case (1) describes by construction rather than by an anchor.
    var m = /^POLAR_[A-Z0-9]+_[A-Z0-9]+_\d{4}\d{2}\d{2}[_-]?\d{2}\d{2}\d{2}/i.test(s) || /(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.test(s);
    if (!m) return null;
    var p = DexClock.fileStamp(s);
    return p ? p.tMs : null; // floating wall-clock (Clock Contract)
  }
  // §1 (ECG-INGEST-FOLLOWUPS-II) — device identity + foreign-vendor classification are NO LONGER
  // declared here. pairCompanions now consults the ONE shared registry (dex-ingest.js / DexIngest) —
  // the SAME surface ecgdex-app.js + ppgdex-app.js use — so deviceKey/foreignVendor cannot drift
  // across the app and host ingest paths (the classic two-copy trap this fold closes; the deferred
  // AND-FRONTIER (b)). dex-ingest.js is pure + headless like this module and is co-loaded BEFORE
  // signal-orchestrate.js in all four hosts (Data Unifier · OverDex · Dex-Test-Suite ·
  // tests/run-tests.mjs). Resolve it at call-time and fail LOUD if a host forgot to co-load it
  // (never silently mis-pair). streamKind/fnameStampMs stay LOCAL — no DexIngest equivalent (generic
  // name→kind + a loose any-name stamp parse, vs DexIngest's node-specific Polar-anchored classifiers).
  function _ingest() {
    var DI = root.DexIngest;
    if (!(DI && typeof DI.deviceKey === 'function' && typeof DI.foreignVendor === 'function'))
      throw new Error('signal-orchestrate: DexIngest not found on host — load dex-ingest.js BEFORE signal-orchestrate.js (Data Unifier / OverDex / both test runners)');
    return DI;
  }
  // entries: [{ name, text }] (the whole drop). Returns { kind: text } for the signalType's companion
  // kinds, each = the same-DEVICE same-kind sidecar with the nearest filename stamp to the primary
  // (the primary itself is excluded). A kind with no match is omitted; no companions at all → null.
  // §1 (ECG-INGEST-FOLLOWUPS): the device-id filter is the cross-host analogue of the app fix — a
  // folder-walk that contains BOTH a Verity-Sense and an H10 session no longer cross-pairs a
  // Sense `_ACC` onto an H10 `_ECG` by nearest stamp; only a same-device (or bare) sidecar attaches.
  function pairCompanions(signalType, primaryName, entries) {
    var kinds = _COMPANION_KINDS[signalType];
    if (!kinds || !Array.isArray(entries) || !entries.length) return null;
    var DI = _ingest(); // §1-II: the shared dex-ingest.js registry (deviceKey / foreignVendor)
    var ref = fnameStampMs(primaryName);
    var primDev = DI.deviceKey(primaryName);
    var out = {},
      any = false;
    for (var ki = 0; ki < kinds.length; ki++) {
      var kind = kinds[ki],
        best = null,
        bd = Infinity;
      for (var ei = 0; ei < entries.length; ei++) {
        var e = entries[ei];
        if (!e || e.name === primaryName || streamKind(e.name) !== kind) continue;
        /* 🔴 THIS EARLY EXIT IS SHARED BY LANES THAT NEED OPPOSITE ANSWERS, so it is scoped to the
           PRIMARY rather than stated absolutely. Its original wording — "an O2Ring SpO₂ / Libre CGM
           file is never a sidecar" — is exactly right for a Polar `ecg`/`ppg` primary, and exactly
           wrong for the `spo2` lane, where the ring's own 1 Hz CSV is THE companion the waveform is
           calibrated against. An absolute filter made the new lane unreachable while reading as
           correct: measured 2026-09-25, `foreignVendor('…_SPO2.csv')` → `'spo2'`, so every candidate
           was skipped and `pairCompanions('spo2', …)` returned null with nothing logged.
           The rule that serves both: a companion from a DIFFERENT vendor family than the primary is
           never a sidecar. A Polar primary (`foreignVendor` null) rejects every foreign file exactly
           as before — that is the control — while an O2Ring primary accepts an O2Ring companion and
           still rejects a Libre one. */
        var pForeign = DI.foreignVendor(primaryName),
          cForeign = DI.foreignVendor(e.name);
        if (cForeign !== pForeign) continue;
        // device-id filter: when BOTH names carry a Polar device id they must MATCH (a Verity-Sense
        // `_ACC` never attaches to an H10 `_ECG`, even when its stamp is the nearer one); a bare /
        // non-Polar candidate (cdev null) falls back to nearest-stamp, as before.
        var cdev = DI.deviceKey(e.name);
        if (primDev && cdev && primDev !== cdev) continue;
        // DEEP-AUDIT-II §10.3 — a null/unparseable stamp is UNKNOWN, not epoch 0. The old `|| 0`
        // scored a stampless candidate ~58 years from the night (ranked worst, silently dropped) and,
        // when the PRIMARY was stampless (ref → 0), collapsed every candidate's distance to its own
        // stamp so the OLDEST file won — a wrong-night pair. Unscoreable on either side ⇒ skip.
        var es = fnameStampMs(e.name);
        if (es == null || ref == null) continue;
        var d = Math.abs(es - ref);
        if (d > MAX_COMPANION_GAP_MS) continue; // §10.2 — too far apart to be the same session's sidecar
        if (d < bd) {
          bd = d;
          best = e;
        }
      }
      /* ∅ A ZERO-BYTE COMPANION IS PRESENT, NOT ABSENT. The old test read `best.text` for truth, so
         an empty text gave the same `null` as no file at all, and the "companion present, and it gave
         no usable data" warning three adapters carry could never speak for it. A truncated capture
         leaves exactly that file. The text now rides on its own presence, and each adapter reports the
         zero rows. Nothing published moves: the four sidecar parsers (`parsePinnedRuns`,
         `parsePpgSeams`, `parsePdSeams`, `parseEcgSeams`) each read an empty text as `null`, and the
         primary call sites keep their own condition, so a validity or seam companion annotates
         exactly as before. */
      if (best && typeof best.text === 'string') {
        out[kind] = best.text;
        if (kind === 'acc') out.accName = best.name; // the name is the one place that says which device
        any = true;
      }
    }
    return any ? out : null;
  }

  // signalTypes that HAVE a compute()/emit path (the migrated nodes). Auxiliary channels
  // (acc/hr companions) are NOT emitters. The Data Unifier + OverDex gate their emit UI on this
  // so a newly-migrated node lights up in ONE place, not per-host (HOST-EMIT-ALLOWLIST-2026-06-27).
  // DEEP-AUDIT-II §10.1 — _EMITTABLE used to be a hand-written literal listing all seven types while
  // only THREE hosts were ever booted by the apps. The allowlist said "yes, I can compute ECG", the
  // dispatch in emitNodeExport() agreed, and the never-populated _ecgWin then threw a message blaming
  // a co-load that WAS present — so the file silently dropped out of exports[] and the run carried on.
  // The list and the hosts are now ONE table: a type is emittable IFF a host function exists to boot
  // it, so the two cannot drift apart again. Adding a node means adding one row here.
  var _HOSTS = { rr: pulseHost, spo2: oxyHost, hrv: hrvHost, cgm: glucoHost, ppg: ppgHost, ecg: ecgHost, cpap: cpapHost, acc: motionHost };
  var _EMITTABLE = {};
  Object.keys(_HOSTS).forEach(function (k) {
    _EMITTABLE[k] = 1;
  });
  function canEmit(signalType) {
    return !!_HOSTS[signalType];
  }
  // hostFor(signalType) → the boot function for that signal, or null. bootHosts(types) boots exactly
  // the hosts a given drop needs, de-duplicated, and never rejects: a host that fails to load yields
  // { type, ok:false, error } so ONE unavailable node cannot abort a mixed drop — the caller reports
  // per-file instead. Each host is already idempotent (it caches its own promise).
  function hostFor(signalType) {
    return _HOSTS[signalType] || null;
  }
  // plannedHosts(types) — the PURE decision bootHosts runs on: keep the signals that actually have a
  // host, de-duplicated, in drop order. Extracted so it is gateable synchronously (the test harness
  // runs group bodies synchronously and discards a returned promise, so an async assertion here would
  // silently never run).
  function plannedHosts(signalTypes) {
    var want = [];
    (signalTypes || []).forEach(function (t) {
      if (_HOSTS[t] && want.indexOf(t) < 0) want.push(t);
    });
    return want;
  }
  function bootHosts(signalTypes) {
    var want = plannedHosts(signalTypes);
    return Promise.all(
      want.map(function (t) {
        return Promise.resolve()
          .then(function () {
            return _HOSTS[t]();
          })
          .then(
            function (win) {
              return { type: t, ok: true, win: win };
            },
            function (err) {
              return { type: t, ok: false, error: err && err.message ? err.message : String(err) };
            }
          );
      })
    );
  }
  // emittableTypes(): the LIVE emit-allowlist keys — the durable accessor the generic-emit gate
  // prefers over parsing THIS file's source (GENERIC-EMIT-GATE-FOLLOWUPS-II §3). Reading the runtime
  // object is immune to source-format drift (a nested `}` in a future structured _EMITTABLE value, a
  // reformat, a stray comment-brace) that could silently truncate a regex parse of the literal. Inert
  // at runtime — the apps gate emit on canEmit(), nothing reads this — so adding it needs NO app
  // re-bundle (same inert-shared-module-addition rule as MetricRegistry.BADGE_CSS; see CLAUDE.md).
  function emittableTypes() {
    return Object.keys(_EMITTABLE);
  }

  root.SignalOrchestrate = {
    pulseHost: pulseHost,
    pulseWin: pulseWin,
    emitRRNodeExport: emitRRNodeExport,
    oxyHost: oxyHost,
    oxyWin: oxyWin,
    emitSpO2NodeExport: emitSpO2NodeExport,
    hrvHost: hrvHost,
    hrvWin: hrvWin,
    emitSummaryNodeExport: emitSummaryNodeExport,
    glucoHost: glucoHost,
    glucoWin: glucoWin,
    emitCgmNodeExport: emitCgmNodeExport,
    ppgHost: ppgHost,
    ppgWin: ppgWin,
    emitPpgNodeExport: emitPpgNodeExport,
    ecgHost: ecgHost,
    ecgWin: ecgWin,
    emitEcgNodeExport: emitEcgNodeExport,
    cpapHost: cpapHost,
    cpapWin: cpapWin,
    emitCpapNodeExport: emitCpapNodeExport,
    motionHost: motionHost,
    motionWin: motionWin,
    emitAccNodeExport: emitAccNodeExport,
    pairMotionFrames: pairMotionFrames,
    emitNodeExport: emitNodeExport,
    exportRefusal: exportRefusal,
    nodeExportSummary: nodeExportSummary,
    companionKinds: companionKinds,
    streamKind: streamKind,
    fnameStampMs: fnameStampMs,
    pairCompanions: pairCompanions,
    canEmit: canEmit,
    hostFor: hostFor,
    plannedHosts: plannedHosts,
    bootHosts: bootHosts,
    emittableTypes: emittableTypes
  };
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
