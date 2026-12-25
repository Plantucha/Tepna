/*
 * sensor-trio-power-analysis.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * SAMPLE-SIZE / POWER apparatus for the paper
 *   "Pinning a sensor's error without a reference: how many co-recorded
 *    windows, and how long each (O2Ring · Polar H10 · Verity Sense)."
 *
 * Companion to sigma-no-reference (the σ METHOD) and nights-icc (the "how many
 * nights" TEMPLATE). sigma-no-reference can recover each device's HR-error σ
 * with NO calibrated reference via the three-cornered hat (TCH) over a
 * simultaneous O2Ring + H10 + Verity window — but a single window gives no CI.
 * This tool answers the practitioner's real question: HOW MANY co-recorded
 * windows do you need to pin each device's σ to a usable precision?
 *
 * TWO ARMS (same philosophy as the rest of the suite — simulation ground truth,
 * then real-data validation):
 *   PART 1 — simulation power. A synthetic trio generator with a controllable
 *     variance REGIME (resting vs dynamic) and KNOWN per-device σ planted at the
 *     paper's best real estimate — the raw-ECG 10-night broad hat (σ_O2≈2.72,
 *     σ_H10≈1.86, σ_Verity≈1.94 bpm; supersedes the interim device-HR 1.7/2.2/3.0). The SAME
 *     per-window TCH kernel sigma-no-reference uses is run over N_windows =
 *     1,2,3,5,8,12,20 across ~MC Monte-Carlo trials → σ̂ bias, CI half-width and
 *     RMSE vs the planted σ as a function of N. Gives a defensible "how many
 *     windows" answer NOW, before all real captures exist.
 *   PART 2 — real validation. The one real trio window (06-16/17, ~7,057 s,
 *     raw PPG→PPGDSP / raw ECG→Pan-Tompkins / O2Ring native, Clock-Contract
 *     aligned) is solved by the same kernel and overlaid on the sim's predicted
 *     CI band as N accumulates. Today N_windows = 1 → "validation accumulating".
 *
 * THE REGIME STORY (why the answer is not one number): a trio difference cancels
 * the common true HR, so PURE additive Gaussian device noise is recovered with a
 * regime-independent 1/√N law. Reality is not pure: at REST the beat-to-beat HRV
 * is large and each device renders it differently (O2Ring internally smoothed,
 * H10/Verity instantaneous), injecting a SHARED, signal-dependent error that
 * inflates σ̂, varies window-to-window, and can drive a TCH variance negative
 * (the uncorrelated-error assumption is the thing that breaks). During EXERCISE
 * the HRV collapses, that shared component nearly vanishes, and TCH recovers the
 * clean independent floors with a tight 1/√N CI. So resting windows are
 * inefficient for σ metrology and the answer is "how many windows OF WHAT KIND."
 * The generator therefore plants both an independent floor σ0 per device AND a
 * shared resting-HRV component, sized so the RESTING total σ matches the real
 * estimates (2.72/1.86/1.94, raw-ECG broad hat). An explicit ρ knob injects extra correlated error
 * between the H10·Verity pair to calibrate the assumption-testability finding.
 *
 * 100% local. Clock-Contract parser mirrored (regex → floating ms; never
 * new Date(str)). This is an ANALYSIS tool, not a bundled detector — no
 * re-bundle / provenance. It only READS ppgdex/ecgdex-derived real series.
 */
(function () {
  'use strict';

  // ── colours (match sigma-no-reference) ───────────────────────────────────
  const O2COL = '#FFB84D',
    H10COL = '#3DE0D0',
    VERCOL = '#B98AFF',
    GRID = 'rgba(255,255,255,.06)',
    AXIS = 'rgba(255,255,255,.16)',
    MUT = '#6f8096',
    MUT2 = '#aab8cc';

  // ── device truth (planted) ───────────────────────────────────────────────
  // RESTING total σ matches the real reference-free estimates. Each total σ is
  // decomposed into an independent floor σ0 (recovered cleanly in the dynamic
  // regime) + a response r to the SHARED resting beat-to-beat HRV term h:
  //     σ_total² = r²·Var(h_rest) + σ0² .
  // O2Ring is internally smoothed → low HRV response; H10/Verity instantaneous.
  const SD_H_REST = 1.35; // bpm SD of the shared beat-to-beat HRV at rest
  const SD_H_DYN = 0.3; // HRV collapses during exercise
  const DEV = {
    o2: { name: 'O2Ring (pulse)', col: O2COL, resp: 0.45, sigmaRest: 2.72 },
    h10: { name: 'H10 (ECG)', col: H10COL, resp: 1.0, sigmaRest: 1.86 },
    verity: { name: 'Verity (PPG)', col: VERCOL, resp: 1.0, sigmaRest: 1.94 } // planted at the raw-ECG 10-night broad hat (O2Ring 2.72 / H10 1.86 / Verity 1.94 bpm, 122,903 s) — the suite's best reference-free estimate; supersedes the interim device-HR re-fit (1.7/2.2/3.0)DSP is cleaner than the earlier estimate) — docs/INTEGRATOR-TCH-REALDATA-VALIDATION-2026-07-06.md
  };
  // solve independent floor σ0 so the resting total matches the real estimate
  for (const k in DEV) {
    const d = DEV[k],
      shared = d.resp * SD_H_REST;
    d.sigma0 = Math.sqrt(Math.max(0.04, d.sigmaRest * d.sigmaRest - shared * shared));
    // dynamic-regime total σ (the clean recovery target): small HRV residual
    const sd = d.resp * SD_H_DYN;
    d.sigmaDyn = Math.sqrt(sd * sd + d.sigma0 * d.sigma0);
  }
  const DKEYS = ['o2', 'h10', 'verity'];
  const N_GRID = [1, 2, 3, 5, 8, 12, 20];
  // window-DURATION sweep (seconds = 1,2,5,10,20,30,60 min) at N=1: "how many
  // MINUTES per window?" — finer than the whole-hour window the N-sweep fixes.
  const DUR_GRID = [60, 120, 300, 600, 1200, 1800, 3600];
  const RHO_GRID = [0, 0.15, 0.3, 0.5, 0.7]; // injected H10·Verity error correlation
  const TARGETS = [0.5, 0.25, 0.15]; // CI ±precision targets (bpm)
  const REGIME_N = 8; // aggregate N used for the regime-bias panel

  // ── config (UI-overridable) ───────────────────────────────────────────────
  // ar1: second-to-second autocorrelation of the device-error series. Real 1-Hz
  // HR error is strongly autocorrelated (a beat-detector's bias persists for
  // seconds), so the effective independent sample count per window is FAR below
  // the raw second count — this is what sets the realistic per-window σ̂ CI width
  // and reproduces the real block-bootstrap ordering (Verity widest).
  const CFG = { trials: 500, winSec: 3600, ar1: 0.9, rhoInject: 0 };

  // ── RNG (seeded, deterministic) ──────────────────────────────────────────
  let _s = 0x9e3779b9 >>> 0;
  function seed(v) {
    _s = v >>> 0 || 1;
  }
  function rnd() {
    _s ^= _s << 13;
    _s >>>= 0;
    _s ^= _s >>> 17; // the same shift as the worker and the shader
    _s ^= _s << 5;
    _s >>>= 0;
    return _s / 4294967296;
  }
  function gauss() {
    let u = 0,
      v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  // per-trial seed mix (shared verbatim with sensor-trio-worker.js): a trial's
  // randomness depends only on (stream, N, t) → the sweep is bit-reproducible and
  // independent of how trials are sharded across the worker pool.
  // stream: 1=dynamic, 2=resting, 3+ri=ρ-sweep leg ri.
  function trialSeed(stream, N, t) {
    let h = (Math.imul(stream + 1, 0x9e3779b1) ^ Math.imul(N + 1, 0x85ebca77) ^ Math.imul(t + 1, 0xc2b2ae3d)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 13;
    h = Math.imul(h, 0x297a2d39);
    h ^= h >>> 15;
    return h >>> 0;
  }

  // ── stats ────────────────────────────────────────────────────────────────
  const median = (a) => {
    const s = [...a].sort((p, q) => p - q),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };

  // ── streaming per-cell reduction (fixed histogram + exact running moments) ────────────────
  // Replaces the unbounded per-trial median arrays, so trials/cell can reach the GPU's millions
  // without the main thread holding — or sorting — O(trials) memory. Percentiles (σ median, CI)
  // come from a fixed-range histogram (HIST_BW resolution); RMSE/bias are computed EXACTLY from
  // running Σv / Σv² / n, so only the order statistics carry any binning quantization. σ here is
  // an HR-error std in bpm; [0,100] with 0.002-bpm bins covers every plausible value with room to
  // spare (out-of-range folds clamp to the edge bin). The accumulator is a constant ~600 KB/cell
  // regardless of trials — and IndexedDB structured-clone checkpoints the Uint32Array as-is.
  const HIST_LO = 0,
    HIST_HI = 100,
    HIST_BINS = 50000,
    HIST_BW = (HIST_HI - HIST_LO) / HIST_BINS;
  function newAccCell() {
    const z = () => ({ o2: 0, h10: 0, verity: 0 });
    return {
      hist: { o2: new Uint32Array(HIST_BINS), h10: new Uint32Array(HIST_BINS), verity: new Uint32Array(HIST_BINS) },
      sumV: z(),
      sumV2: z(),
      cnt: z(),
      negCount: z(),
      negTot: z(),
      /* §∅ — the population behind the folded medians: windows summed, medians folded, medians over
         fewer than N windows, and trials that produced none (`sensor-trio-gpu.js runCell`). */
      medFrom: z(),
      medN: z(),
      medThin: z(),
      medNone: z()
    };
  }
  function foldMedian(a, k, v) {
    let bi = ((v - HIST_LO) / HIST_BW) | 0;
    if (bi < 0) bi = 0;
    else if (bi >= HIST_BINS) bi = HIST_BINS - 1;
    a.hist[k][bi]++;
    a.sumV[k] += v;
    a.sumV2[k] += v * v;
    a.cnt[k]++;
  }
  /* The six counts of one answer of `runCell`, for the two lanes. `sensor-trio-gpu.js` and
     `sensor-trio-worker.js` answer with the same fields, so one function adds them. */
  function foldCounts(a, r) {
    for (const k of DKEYS) {
      a.negCount[k] += r.negCount[k];
      a.negTot[k] += r.negTot[k];
      a.medFrom[k] += r.medFrom[k];
      a.medN[k] += r.medN[k];
      a.medThin[k] += r.medThin[k];
      a.medNone[k] += r.medNone[k];
    }
  }
  // one block of a worker: its medians (BLK-bounded, so this stays small), then its counts
  function foldWorkerBlock(a, r) {
    for (const k of DKEYS) {
      const src = r.med[k];
      for (let i = 0; i < src.length; i++) foldMedian(a, k, src[i]);
    }
    foldCounts(a, r);
  }
  // p-quantile from the histogram, linearly interpolated inside the containing bin.
  function pctHist(hist, cnt, p) {
    if (!cnt) return null;
    const target = p * cnt;
    let cum = 0;
    for (let b = 0; b < HIST_BINS; b++) {
      const c = hist[b];
      if (!c) continue;
      if (cum + c >= target) return HIST_LO + (b + (target - cum) / c) * HIST_BW;
      cum += c;
    }
    return HIST_HI;
  }
  /* Pearson r — DELEGATED to analysis-stats.js (2026-11-10). This file carried a private copy that
     returned NaN on a degenerate series while sensor-trio-worker.js's copy returned null, so the two
     real-night lanes its own comment calls byte-identical disagreed on exactly the input the H10 gate
     reads as absence. The shared leg refuses (∅): see AnalysisStats.pearsonOrNull. */
  const pearson = AnalysisStats.pearsonOrNull;

  // ── the SHARED TCH kernel — DELEGATED to analysis-stats.js (TCH-FUSED-ROBUST-HAT, closed 2026-09-26) ──
  // This file carried its own byte-equivalent copy of the classic hat (measured 2026-08-04:
  // max |local − shared| = 0 over 300 random triplets) with NO parity gate, so a fix to the shared
  // kernel would silently not have reached the figures this tool publishes. The sigma page already
  // delegated; now both do, and the delegation-parity leg in tests/dex-tests.js scans for it.
  //   tchSigmas       — classic hat: σ²_A = ½(V_AB + V_AC − V_BC), cyclically; a negative variance is
  //                     surfaced (null σ + neg flag), never hidden.
  //   tchSigmasFused  — the same hat over CONFIDENCE-WEIGHTED variances (per-second DSP c per corner).
  const tchSigmas = AnalysisStats.tchSigmas;
  const tchSigmasFused = AnalysisStats.tchSigmasFused;

  // H10 (ECG) corner gate — DELEGATED to analysis-stats.js (2026-11-10). Both real-night lanes aliased
  // a private copy of this classifier and no gate executed either, so a threshold typo shipped silently.
  // The rationale and the measured 2026-06-12 fingerprint now sit beside AnalysisStats.h10FailureClass,
  // which tests/dex-tests.js binds numerically.
  const h10FailureClass = AnalysisStats.h10FailureClass;

  // ── synthetic trio window generator ──────────────────────────────────────
  // Returns per-device 1-Hz observation arrays = true HR trend + device-rendered
  // shared HRV + independent AR(1) floor noise (+ optional ρ-correlated pair
  // error). The recovery TARGET is σ measured against the smooth trueTrend.
  function genWindow(regime, rho) {
    const n = CFG.winSec,
      ar = CFG.ar1,
      dyn = regime === 'dynamic';
    // resting beat-to-beat HRV amplitude varies window-to-window (night-to-night
    // physiology) → injects across-window σ̂ spread → resting needs more windows.
    const sdH = dyn ? SD_H_DYN : SD_H_REST * (0.45 + 1.15 * rnd());
    // true smooth HR trend
    const trend = new Float64Array(n);
    let base = 52 + rnd() * 14;
    if (dyn) {
      // exercise/recovery ramp: rise to +35..+55 then decay (large variance)
      const peak = 35 + rnd() * 25,
        tPk = n * (0.3 + rnd() * 0.25),
        up = tPk,
        dn = n - tPk;
      for (let i = 0; i < n; i++) trend[i] = base + (i < tPk ? peak * (i / up) : peak * Math.exp(-(i - tPk) / (dn * 0.55)));
    } else {
      // resting slow drift (small variance), OU-ish
      let d = 0;
      const k = 0.0008;
      for (let i = 0; i < n; i++) {
        d += -k * d + 0.22 * gauss();
        trend[i] = base + d;
      }
    }
    // shared beat-to-beat HRV term h (AR(1)), rendered differently by each device
    const h = new Float64Array(n);
    let hp = 0;
    for (let i = 0; i < n; i++) {
      hp = ar * hp + Math.sqrt(1 - ar * ar) * gauss();
      h[i] = sdH * hp;
    }
    // optional correlated error shared by H10·Verity only (assumption-break knob)
    const c = new Float64Array(n);
    if (rho > 0) {
      let cp = 0;
      for (let i = 0; i < n; i++) {
        cp = ar * cp + Math.sqrt(1 - ar * ar) * gauss();
        c[i] = cp;
      }
    }
    const out = {};
    for (const k of DKEYS) {
      const d = DEV[k],
        a = new Float64Array(n);
      let np = 0;
      // a fraction rho of this device's floor variance becomes the SHARED c term
      const corr = k === 'h10' || k === 'verity' ? rho : 0;
      const sInd = d.sigma0 * Math.sqrt(1 - corr),
        sCor = d.sigma0 * Math.sqrt(corr);
      for (let i = 0; i < n; i++) {
        np = ar * np + Math.sqrt(1 - ar * ar) * gauss();
        a[i] = trend[i] + d.resp * h[i] + sInd * np + sCor * c[i];
      }
      out[k] = a;
      out['true'] = trend;
    }
    return out;
  }

  // per-window σ̂ from the generator (TCH on the three device arrays)
  function windowSigma(w) {
    const s = tchSigmas(Array.from(w.h10), Array.from(w.verity), Array.from(w.o2));
    return s;
  }

  // ── Monte-Carlo sweep over N_windows for one regime ──────────────────────
  // For each N in N_GRID, MC trials: draw N windows, aggregate σ̂ per device as
  // the across-window median, accumulate. Returns per-device {N: {sigma, bias,
  // ciLo, ciHi, half, rmse, negRate}} against the regime's true target σ.
  function regimeTargets(regime) {
    return {
      o2: regime === 'dynamic' ? DEV.o2.sigmaDyn : DEV.o2.sigmaRest,
      h10: regime === 'dynamic' ? DEV.h10.sigmaDyn : DEV.h10.sigmaRest,
      verity: regime === 'dynamic' ? DEV.verity.sigmaDyn : DEV.verity.sigmaRest
    };
  }

  const SERIAL_YIELD = 8; // trials between two pauses of the serial lane
  async function sweepRegime(regime, rho, onProg) {
    const tgt = regimeTargets(regime);
    const stream = regime === 'dynamic' ? 1 : 2;
    const res = {};
    for (const k of DKEYS) res[k] = {};
    for (let gi = 0; gi < N_GRID.length; gi++) {
      const N = N_GRID[gi];
      // Streaming reduction here too, so the serial last-resort path never holds O(trials)
      // memory. finalizeCell is the single source of the σ/CI/RMSE math (shared with both lanes).
      const a = newAccCell();
      for (let t = 0; t < CFG.trials; t++) {
        // each trial has its own seed, so a pause here changes no draw; Cancel needs the pause
        if (onProg && t % SERIAL_YIELD === 0) {
          await onProg((gi + t / CFG.trials) / N_GRID.length);
          if (CANCEL) return null;
        }
        seed(trialSeed(stream, N, t));
        const per = { o2: [], h10: [], verity: [] };
        for (let w = 0; w < N; w++) {
          const win = genWindow(regime, rho);
          const s = windowSigma(win);
          for (const k of DKEYS) {
            a.negTot[k]++;
            if (s[k] != null) per[k].push(s[k]);
            else a.negCount[k]++;
          }
        }
        for (const k of DKEYS) {
          const got = per[k].length;
          if (!got) {
            a.medNone[k]++;
            continue;
          }
          a.medN[k]++;
          a.medFrom[k] += got;
          if (got < N) a.medThin[k]++;
          foldMedian(a, k, median(per[k]));
        }
      }
      const fc = finalizeCell(a, tgt);
      for (const k of DKEYS) res[k][N] = fc[k];
      if (onProg) await onProg((gi + 1) / N_GRID.length);
    }
    return { regime, rho, target: tgt, dev: res };
  }

  // minimum-N table: smallest N in grid whose CI half-width ≤ target precision
  function minN(devRes, target) {
    for (const N of N_GRID) {
      const r = devRes[N];
      if (r && r.half != null && r.half <= target) return N;
    }
    return null; // not reached within grid
  }

  /* The same table with the bias: the smallest N whose whole interval lies within the target of the
     PLANTED sigma. `minN` reads the width only, so a narrow interval around a wrong value passes it.
     In the resting regime H10 and Verity share a signal that the method removes, and the interval
     then closes on the wrong value (Figure 2). */
  function minNTrue(devRes, target, truth) {
    for (const N of N_GRID) {
      const r = devRes[N];
      if (r && r.ciLo != null && r.ciHi != null && Math.max(Math.abs(r.ciLo - truth), Math.abs(r.ciHi - truth)) <= target) return N;
    }
    return null; // not reached within grid
  }

  // correlated-error sweep: negative-variance rate vs ρ and N (resting regime).
  // Light: only the per-window negative flag is needed, so generate each window
  // once, record its neg flag, and compose the "≥1 negative in N draws" rate
  // analytically (1 − (1−p)^N) from the per-window rate p — no nested re-draw.
  async function sweepRho(onProg) {
    const grid = {};
    let done = 0;
    for (let ri = 0; ri < RHO_GRID.length; ri++) {
      const rho = RHO_GRID[ri];
      // per-window negative rate p at this ρ (resting), then compose over N
      let neg = 0;
      const M = Math.max(800, CFG.trials);
      for (let t = 0; t < M; t++) {
        if (onProg && t % SERIAL_YIELD === 0) {
          await onProg((ri + t / M) / RHO_GRID.length);
          if (CANCEL) return null;
        }
        seed(trialSeed(3 + ri, 0, t));
        if (windowSigma(genWindow('resting', rho)).neg) neg++;
      }
      const p = neg / M;
      grid[rho] = {};
      for (const N of N_GRID) grid[rho][N] = 1 - Math.pow(1 - p, N);
      done++;
      if (onProg) await onProg(done / RHO_GRID.length);
    }
    return grid;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  REAL ARM — load the committed trio window(s), TCH per window
  // ════════════════════════════════════════════════════════════════════════
  // No committed real window ships in the PUBLIC tool. The uploads/ derived series are gitignored
  // personal data, so a public checkout has no files to fetch — and the no-network CSP
  // (connect-src 'none') blocks fetch under file:// regardless. Leaving this empty removes the
  // "Failed to fetch" row: the "Real trio window(s)" table + Figure 3 stay a drag-drop affordance
  // (a user's own capture folder populates them live via the dropzone above). To use a committed
  // window locally, add its { label, h10, o2, verity } entry here with the files in uploads/.
  const TRIOS = [];
  const HR_MIN = 30,
    HR_MAX = 220,
    MIN_WIN_S = 1000;
  /* §2.7 — `(\d{2})` matches `45` as happily as `05`, so no capture may reach `Date.UTC` raw:
     `2026-13-45T25:99:99` satisfied the ISO pattern and rolled onto 2027-02-15, and `25:99:99
     30/02/2026` did the same in the ring branch. Every component now goes through `_mkTMs` (this
     file's own validator, further down) — the date round-trip, the ISO `24:00:00` escape and the
     explicit time bounds — which answers `null` instead of a wrong instant. The file already owned
     that validator and routed its 14-digit filename stamp through it; this entry was the one that
     bypassed it, the same split `RESIDUE.md:770` closed for the filename path.

     §3 — the ring writes `HH:MM:SS DD/MM/YYYY` and the same vendor also ships `MM/DD/YYYY`, so the
     day/month order is NOT a property of a row: an unambiguous `10/13/2026` (day 13, which must
     LOCK MDY) was read with 13 in the month slot and rolled to 2027-01-10. The caller locks the
     order from the file and passes it in; `preferDMY` defaults to the Contract's default, true. */
  function parseTimestamp(raw, opts) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s) return null;
    const dmy = !opts || opts.preferDMY !== false;
    let m;
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
    if (m) return _mkTMs(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0);
    m = s.match(/^(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})$/); // HH:MM:SS DD/MM/YYYY or MM/DD/YYYY
    if (m) return _mkTMs(+m[6], dmy ? +m[5] : +m[4], dmy ? +m[4] : +m[5], +m[1], +m[2], +m[3], 0);
    return null;
  }
  const sFloor = (t) => Math.floor(t / 1000) * 1000;
  async function fetchText(p) {
    const r = await fetch(encodeURI(p));
    if (!r.ok) throw new Error('fetch ' + p + ' → ' + r.status);
    return r.text();
  }
  function bpmMap(text, sep, col) {
    const o = new Map(),
      L = text.split(/\r?\n/);
    /* §3's order lock, decided ONCE for the whole file before any row is read — `_dmyLock` is the
       same scanner `_rowTMs` uses, so the two ring parsers in this file can no longer disagree
       about one vendor format. This map holds every line already, so it locks on all of them
       rather than on a head. */
    const opts = { preferDMY: _dmyLock(L) };
    for (let i = 1; i < L.length; i++) {
      if (!L[i]) continue;
      const cc = L[i].split(sep);
      const t = parseTimestamp(cc[0], opts);
      if (t == null) continue;
      const hr = +cc[col];
      if (!(hr >= HR_MIN && hr <= HR_MAX)) continue;
      o.set(sFloor(t), hr);
    }
    return o;
  }
  // derived 1-Hz file ("tMs;hr;…[;c]") → per-second HR map, plus the per-second fused-hat confidence
  // when the file carries a `c` column. Parsing is single-sourced in analysis-stats.js (header-named
  // columns; a pre-2026-09-26 file yields hasConf:false, which since D7 option A means no fused
  // DIAGNOSTIC for that window — the point is the unweighted hat either way).
  function derivedMap(text) {
    const d = AnalysisStats.parseDerivedHr(text, { hrMin: HR_MIN, hrMax: HR_MAX });
    const o = d.hr;
    o._c = d.c;
    o._hasConf = d.hasConf;
    return o;
  }
  /* within-window block bootstrap CI of one window's σ̂ (30-s blocks). Delegated to the shared kernel
     so the CI's ESTIMATOR FOLLOWS THE POINT (DEEP-AUDIT-VI F16): with the per-corner confidence series
     supplied every replicate runs the fused hat, resampling the confidences in lockstep with the same
     block indices; without them every replicate runs the classic hat. Deterministic `rnd`.
     Since D7 option A the caller passes `null` — the point is the unweighted hat, so the replicates are
     unweighted too. The `conf` parameter stays because the kernel's contract is what F16 pins, and the
     day a window wants a fused CI it must arrive through here rather than through a second copy. */
  function blockCI(hh, vv, oo, B, conf) {
    return AnalysisStats.tchBlockBootstrapCI(hh, vv, oo, {
      cH: conf ? conf.cH : null,
      cV: conf ? conf.cV : null,
      cO: conf ? conf.cO : null,
      B,
      blockS: 30,
      rand: rnd
    });
  }
  async function loadReal() {
    const windows = [];
    for (const e of TRIOS) {
      let H, O, V;
      try {
        H = derivedMap(await fetchText(e.h10));
        O = bpmMap(await fetchText(e.o2), ',', 2);
        V = derivedMap(await fetchText(e.verity));
      } catch (err) {
        windows.push({ skip: true, label: e.label, reason: err.message });
        continue;
      }
      const ks = [...H.keys()].filter((k) => O.has(k) && V.has(k)).sort((a, b) => a - b);
      if (ks.length < MIN_WIN_S) {
        windows.push({ skip: true, label: e.label, reason: ks.length + ' s < ' + MIN_WIN_S });
        continue;
      }
      const hh = [],
        vv = [],
        oo = [];
      for (const k of ks) {
        hh.push(H.get(k));
        vv.push(V.get(k));
        oo.push(O.get(k));
      }
      /* D7 option A — owner's pick 2026-10-12 (TCH-FUSED-DEGENERACY-MECHANISM §5): the point is the
         UNWEIGHTED hat on every window, whatever the file carries, and the fused-weight hat is retired to
         a DIAGNOSTIC beside it. The estimator no longer follows the data, because a per-window choice of
         estimator is exactly what made two windows' σ incomparable.
         A derived file that carries the DSP's per-second confidence (`c`, written by
         tools/derive-sigma-window.mjs since 2026-09-26) still gets the diagnostic computed; a file
         without it gets `null` for it, never c=1 by default (§∅). The O2Ring's 1-Hz CSV carries no
         confidence, so its corner is weight 1 in the diagnostic. */
      const hasConf = !!(H._hasConf || V._hasConf);
      const conf = hasConf ? { cH: AnalysisStats.confidenceSeries(H._c, ks), cV: AnalysisStats.confidenceSeries(V._c, ks), cO: ks.map(() => 1) } : null;
      const s = tchSigmas(hh, vv, oo);
      const sFused = conf ? tchSigmasFused(hh, vv, oo, conf.cH, conf.cV, conf.cO) : null;
      // F16: the CI's estimator follows the point's, so the bootstrap gets no confidences either.
      const ci = blockCI(hh, vv, oo, 500, null);
      const rHV = pearson(hh, vv),
        rHO = pearson(hh, oo),
        rVO = pearson(vv, oo);
      // H10 corner gate (see h10FailureClass): null ONLY a lead-faulted H10 σ, keep O2/Verity + the night.
      const h10Cls = h10FailureClass(s.h10, rHO, rHV, rVO);
      if (h10Cls !== 'ok') s.h10 = null;
      // keep each corner's CI consistent with its (possibly nulled) point estimate — neg or gated
      if (ci) for (const k of DKEYS) if (s[k] == null) ci[k] = null;
      windows.push({
        label: e.label,
        n: ks.length,
        sigma: { o2: s.o2, h10: s.h10, verity: s.verity },
        ci,
        estimator: 'classic', // the unweighted hat, in the kernel's own vocabulary
        // the retired fused-weight hat, carried so the degeneracy stays readable beside the point
        fusedDiag: sFused ? { o2: sFused.o2, h10: sFused.h10, verity: sFused.verity, neg: sFused.neg } : null,
        neg: s.neg,
        h10Unreliable: h10Cls !== 'ok',
        h10Fault: h10Cls !== 'ok' ? h10Cls : null,
        rHV,
        rHO,
        rVO
      });
    }
    return windows;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ORCHESTRATION
  // ════════════════════════════════════════════════════════════════════════
  const RESULT = {};
  window.TRIO_POWER = RESULT;
  const $ = (id) => document.getElementById(id);
  const setStatus = (c, t) => {
    const p = $('status');
    if (p) {
      p.className = 'pill ' + c;
      p.textContent = t;
    }
  };

  // ════════════════════════════════════════════════════════════════════════
  //  WORKER POOL + DURABILITY (house pattern: cohort-worker / hrv-confound)
  // ════════════════════════════════════════════════════════════════════════

  // ── single-instance lock (localStorage heartbeat) ────────────────────────
  //   Several page instances can coexist (agent preview + user tab + a reload).
  //   A heartbeat lock lets exactly ONE run; others defer until it goes stale.
  const RUN_ID = Math.random().toString(36).slice(2);
  function lockFresh() {
    try {
      const l = JSON.parse(localStorage.getItem('striopwr_lock') || 'null');
      return l && Date.now() - l.ts < 6000 ? l : null;
    } catch {
      return null;
    }
  }
  function lockHeldByOther() {
    const l = lockFresh();
    return !!(l && l.id !== RUN_ID);
  }
  function lockBeat() {
    try {
      localStorage.setItem('striopwr_lock', JSON.stringify({ id: RUN_ID, ts: Date.now() }));
    } catch {}
  }
  function lockRelease() {
    try {
      const l = lockFresh();
      if (l && l.id === RUN_ID) localStorage.removeItem('striopwr_lock');
    } catch {}
  }

  // ── durable checkpoint (IndexedDB) — survive a preview/tab reload mid-run ─
  function idbOpen() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('striopwr_ckpt', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('s');
      r.onsuccess = () => {
        // An erase waits for each open connection, so this one closes when an erase asks.
        r.result.onversionchange = () => r.result.close();
        res(r.result);
      };
      r.onerror = () => rej(r.error);
    });
  }
  // true when the store took the checkpoint, so the status never names one that is not there
  async function ckptSave(o) {
    try {
      const db = await idbOpen();
      return await new Promise((res) => {
        const tx = db.transaction('s', 'readwrite');
        tx.objectStore('s').put(o, 'run');
        tx.oncomplete = () => res(true);
        tx.onerror = () => res(false);
        tx.onabort = () => res(false);
      });
    } catch {
      return false;
    }
  }
  async function ckptLoad() {
    try {
      const db = await idbOpen();
      return await new Promise((res) => {
        const tx = db.transaction('s', 'readonly');
        const rq = tx.objectStore('s').get('run');
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => res(null);
      });
    } catch {
      return null;
    }
  }
  async function ckptClear() {
    try {
      const db = await idbOpen();
      await new Promise((res) => {
        const tx = db.transaction('s', 'readwrite');
        tx.objectStore('s').delete('run');
        tx.oncomplete = res;
        tx.onerror = res;
      });
    } catch {}
  }

  const CKPT_MAX_AGE_MS = 20 * 60000;
  const CPU_TRIAL_MAX = 50000;
  const clampTrials = (v, max) => Math.max(50, Math.min(max, +v || 500));
  const clampWinSec = (v) => Math.max(1200, Math.min(7200, +v || 3600));
  /* The key of a checkpoint: each input that changes a cell. A resume adds new blocks to old cells,
     so a key that omits an input mixes two sweeps. `h2` is the version of the format. The hash reads
     the generator and the kernel of THIS file. The worker has its own copy of the generator, so a
     change of the worker alone owes a new version here. */
  function sigOf(trials, winSec) {
    const model = DKEYS.map((k) => [k, DEV[k].sigmaRest, DEV[k].resp]);
    const code = [trialSeed, rnd, gauss, genWindow, tchSigmas].map((f) => String(f)).join('');
    return ['h2', trials, winSec, CFG.ar1, N_GRID.join(','), DUR_GRID.join(','), RHO_GRID.join(','), JSON.stringify(model), SD_H_REST, SD_H_DYN, HIST_BINS, HIST_HI, hashStr(code)].join('|');
  }
  /* A checkpoint that the present code and these settings can continue, or null. */
  function usableCk(ck, trials, winSec, now) {
    if (!ck || !ck.acc || !ck.done || !Object.keys(ck.done).length) return null;
    if (!(now - ck.savedAt <= CKPT_MAX_AGE_MS)) return null; // a missing time is not a recent one
    return ck.sig === sigOf(trials, winSec) ? ck : null;
  }
  /* The Run button: it continues a stopped run of the same settings, or it starts a new one. */
  async function runOrResume() {
    $('runBtn').disabled = true; // the read of the store takes time, and a second click must not start a second run
    const ck = await ckptLoad();
    return run(usableCk(ck, clampTrials($('trials').value, CPU_TRIAL_MAX), clampWinSec($('winSec').value), Date.now()));
  }

  // ── worker pool ──────────────────────────────────────────────────────────
  //   K real Web Workers run the Monte-Carlo OFF the main thread → true
  //   multicore, no UI freeze. Jobs route by reqId through the shared pend map;
  //   per-trial deterministic seeding makes the result pool-size-independent.
  let pool = [];
  const pend = new Map();
  let seq = 1;
  let CANCEL = false;
  let _progHook = null;
  /* A block gets two tries. After that it is LOST: the run counts it and does not say "done". */
  const JOB_TRIES = 2;
  let _hb = null;
  function workerErr(e) {
    return 'worker error: ' + ((e && e.message) || 'unknown');
  }
  /* Stops each worker of the pool and answers each job that waits. Cancel and a new boot use it. */
  function stopPool() {
    pool.forEach((r) => {
      r.ready = false;
      try {
        r.w.terminate();
      } catch {}
    });
    pool = [];
    const waits = Array.from(pend.values());
    pend.clear();
    waits.forEach((p) => p({ error: 'cancelled' }));
  }
  /* Gives the jobs to the ready workers. A worker takes a job only when one exists, so a job that
     comes back is always read again: the index moves only when a job leaves the list. The stage
     ends when no job is in a worker and none can start. `exec(rec, job, cb)` answers one time.
     When `onDone` throws, the block can be half in the cells. No more jobs start then, and `onEnd`
     gets the error, so the run ends with it and does not wait for an answer that never comes. */
  function runLanes(recs, jobs, exec, onDone, cancelled, onEnd) {
    let qi = 0,
      flying = 0,
      ended = false,
      failed = null;
    const lost = [];
    function pump() {
      for (const rec of recs) {
        if (cancelled() || failed) break;
        if (rec.busy || !rec.ready || qi >= jobs.length) continue;
        const j = jobs[qi++];
        rec.busy = true;
        flying++;
        exec(rec, j, (r) => {
          rec.busy = false;
          flying--;
          if (!cancelled() && !failed) {
            if (!r || r.error) {
              j.tries = (j.tries || 0) + 1; // absence-ok: a count of tries starts at a legal zero
              if (j.tries < JOB_TRIES) jobs.push(j);
              else lost.push({ key: j.key, error: String((r && r.error) || 'no result') });
            } else {
              try {
                onDone(j, r);
              } catch (e) {
                failed = e || new Error('the page could not add a block');
              }
            }
          }
          pump();
        });
      }
      if (!flying && !ended) {
        ended = true;
        onEnd(lost, failed);
      }
    }
    pump();
  }
  /* The blocks of this run that did not finish, or null for a full run. `trialsNotRun` gives the
     short count for each cell, so a reader sees which numbers stand on fewer trials. */
  function shortRun(jobs, done, lost, recs) {
    const seen = {},
      cells = {};
    let total = 0,
      missing = 0;
    for (const j of jobs) {
      if (seen[j.key]) continue;
      seen[j.key] = 1;
      total++;
      if (done[j.key]) continue;
      missing++;
      const cell = j.kind === 'rho' ? 'rho ' + j.rho : j.kind + ' ' + j.regime + ' ' + (j.kind === 'dur' ? j.winSec + ' s' : 'N=' + j.N);
      cells[cell] = (cells[cell] || 0) + j.count; // absence-ok: a tally of trials starts at a legal zero
    }
    if (!missing) return null;
    const dead = recs.find((r) => r.err);
    const first = lost.length ? lost[0].error : dead ? dead.err : 'no worker took the job';
    return { blocksLost: missing, blocksTotal: total, triedOut: lost.length, first: first, trialsNotRun: cells };
  }
  /* A run that threw must not keep the lock, the disabled Run button or the Cancel button. */
  function abortRun() {
    clearInterval(_hb);
    lockRelease();
    if ($('runBtn')) $('runBtn').disabled = false;
    if ($('cancel')) $('cancel').style.display = 'none';
  }
  function bootPool(K) {
    stopPool();
    const readies = [];
    for (let i = 0; i < K; i++) {
      (function () {
        let w;
        try {
          w = new Worker('sensor-trio-worker.js');
        } catch {
          return;
        }
        const rec = { w: w, ready: false, busy: false, err: null, cur: null, _res: null };
        pool.push(rec);
        readies.push(
          new Promise((res) => {
            rec._res = res;
          })
        );
        w.onmessage = (ev) => {
          const m = ev.data || {};
          if (m.type === 'ready') {
            rec.ready = true;
            if (rec._res) {
              rec._res();
              rec._res = null;
            }
            return;
          }
          if (m.type === 'progress') {
            if (_progHook) _progHook(m);
            return;
          }
          if (m.type === 'done') {
            const p = pend.get(m.reqId);
            if (p) {
              pend.delete(m.reqId);
              p(m);
            }
          }
        };
        // a worker that fails takes no more jobs, and the job it held ends at once with the cause
        w.onerror = (e) => {
          rec.ready = false;
          rec.err = workerErr(e);
          if (rec._res) {
            rec._res();
            rec._res = null;
          }
          const p = rec.cur != null ? pend.get(rec.cur) : null;
          if (p) {
            pend.delete(rec.cur);
            p({ error: rec.err });
          }
        };
        w.postMessage({ type: 'init' });
      })();
    }
    return Promise.race([Promise.all(readies), new Promise((r) => setTimeout(r, 8000))]);
  }
  function runJob(rec, job) {
    return new Promise((resolve) => {
      const id = seq++;
      pend.set(id, resolve);
      rec.cur = id;
      rec.w.postMessage(Object.assign({ type: 'job', reqId: id, ar1: CFG.ar1, winSec: CFG.winSec }, job));
      setTimeout(() => {
        if (pend.has(id)) {
          pend.delete(id);
          resolve({ error: 'timeout' });
        }
      }, job.timeoutMs || 300000);
    });
  }

  function fmtETA(sec) {
    if (!isFinite(sec) || sec < 0) return '—';
    const m = Math.floor(sec / 60),
      s = Math.round(sec % 60);
    return m ? m + 'm' + (s < 10 ? '0' : '') + s + 's' : s + 's';
  }
  // collapse one cell's streaming histogram + running moments → {sigma,ci,half,bias,rmse,negRate}
  function finalizeCell(a, tgt) {
    const res = {};
    for (const k of DKEYS) {
      const n = a.cnt[k];
      const m = pctHist(a.hist[k], n, 0.5),
        lo = pctHist(a.hist[k], n, 0.025),
        hi = pctHist(a.hist[k], n, 0.975);
      let rmse = null;
      if (n) {
        // Σ(v−t)² = Σv² − 2t·Σv + n·t²  — exact from the running moments (no per-trial storage).
        const t = tgt[k];
        rmse = Math.sqrt(Math.max(0, a.sumV2[k] - 2 * t * a.sumV[k] + n * t * t) / n);
      }
      res[k] = {
        sigma: m,
        ciLo: lo,
        ciHi: hi,
        half: lo != null && hi != null ? (hi - lo) / 2 : null,
        bias: m != null ? m - tgt[k] : null,
        rmse: rmse,
        negRate: a.negTot[k] ? a.negCount[k] / a.negTot[k] : null, // ∅ no window, no rate
        /* §∅ — the sigma above is a median OF MEDIANS, so the reader owes the second population:
           how many trials produced one, how many windows stood behind them, and how many trials
           produced none. A null `windowsPerMedian` states that no trial produced a median. */
        medianTrials: a.medN[k],
        windowsPerMedian: a.medN[k] ? a.medFrom[k] / a.medN[k] : null,
        thinMedianTrials: a.medThin[k],
        absentMedianTrials: a.medNone[k]
      };
    }
    return res;
  }
  /* THE GENERATOR IS FINITE. The shader, and `rnd()` of this page and of the worker, step through one cycle
     of 2^32 - 1 states. A cell that draws more
     numbers than that must use some of them two times. A limit on the trials is not the remedy: at N=20 it
     would stop the WebGPU lane near 7,400 trials, and the ±0.15 column needs 20,000.
     The largest cell is the resting one at the largest N. Per second it draws 8 numbers (four Gaussian
     values), and 2 more in the worker for the trend that the shader leaves out. */
  const RNG_STATES = 4294967295;
  function drawUse(trials, winSec, gpu) {
    const N = N_GRID[N_GRID.length - 1];
    const drawn = trials * N * (gpu ? 8 * winSec + 1 : 10 * winSec + 2);
    return { N: N, trials: trials, drawn: drawn, states: RNG_STATES, times: drawn / RNG_STATES };
  }
  /* '' when each number of the largest cell can be a different one. */
  function drawUseText(u) {
    if (!u || !(u.times > 1)) return '';
    return (
      'The largest cell (resting, N=' +
      u.N +
      ', ' +
      u.trials +
      ' trials) drew ' +
      u.times.toFixed(1) +
      ' times as many random numbers as the generator holds. Some windows thus share numbers, and more trials add less information than their count says.'
    );
  }
  let ranLane = null; // the lane that made the figures on the page
  /* `gpu` is true only for the WebGPU lane; the worker, serial and sync lanes use the page's generator. */
  function assembleResult(dyn, rest, rhoS, real, gpu) {
    ranLane = 'cpu-pool'; // `run` names the GPU lane after this call
    Object.assign(RESULT, {
      cfg: { ...CFG },
      nGrid: N_GRID,
      rhoGrid: RHO_GRID,
      targets: TARGETS,
      planted: Object.fromEntries(DKEYS.map((k) => [k, { sigmaRest: DEV[k].sigmaRest, sigmaDyn: +DEV[k].sigmaDyn.toFixed(3), sigma0: +DEV[k].sigma0.toFixed(3), resp: DEV[k].resp }])),
      sdHrest: SD_H_REST,
      sdHdyn: SD_H_DYN,
      dynamic: dyn,
      resting: rest,
      rhoSweep: rhoS,
      real: real,
      minN: { dynamic: minNTable(dyn), resting: minNTable(rest) },
      minNTrue: { dynamic: minNTrueTable(dyn), resting: minNTrueTable(rest) },
      drawUse: drawUse(CFG.trials, CFG.winSec, gpu === true),
      // the parallel lanes write these four after this call; no other lane may show an older run's
      duration: null,
      minMinutes: null,
      shortRun: null,
      rhoReason: null
    });
  }
  function persistRate(secs) {
    try {
      localStorage.setItem('striopwr_secPer500', String((secs * 500) / Math.max(1, CFG.trials)));
    } catch {}
  }
  function updEta() {
    const e = $('eta');
    if (!e) return;
    const tmax = typeof TrioGPU !== 'undefined' && TrioGPU.ready ? 10000000 : 50000;
    const trials = Math.max(50, Math.min(tmax, +($('trials') ? $('trials').value : 500) || 500));
    const r = parseFloat(localStorage.getItem('striopwr_secPer500'));
    e.textContent = r && isFinite(r) && r > 0 ? '≈ ' + fmtETA((r * trials) / 500) + ' (' + (navigator.hardwareConcurrency || '?') + ' cores)' : '↑ first run calibrates a per-machine estimate';
  }

  async function run(resumeCk) {
    if (lockHeldByOther()) {
      setStatus('idle', 'another tab/instance is running this sweep — not duplicating');
      $('runBtn').disabled = false;
      return;
    }
    lockBeat();
    _hb = setInterval(lockBeat, 2000);
    $('runBtn').disabled = true;
    CANCEL = false;
    if ($('cancel')) {
      $('cancel').style.display = '';
      $('cancel').disabled = false;
    }
    CFG.winSec = clampWinSec($('winSec').value);
    const t0 = performance.now();
    // ── GPU FAST LANE ────────────────────────────────────────────────────────
    // Try WebGPU first; the Web-Worker CPU pool is the AUTOMATIC fallback. No WebGPU,
    // no adapter, or a shader that won't compile → TrioGPU.init() resolves false and
    // this page behaves exactly as it did before. A RESUMED checkpoint always continues
    // on the CPU pool that produced it: the two lanes seed differently (per-trial vs
    // per-window), so their trials must never be mixed inside one sweep.
    const GPU_OK = !resumeCk && typeof TrioGPU !== 'undefined' && (await TrioGPU.init());
    // Lane-aware trial ceiling (clamp AFTER the lane is known). The GPU chunks every
    // dispatch (MAX_WIN_PER_DISPATCH), so it absorbs a far larger Monte-Carlo count with a
    // bounded buffer; the CPU pool streams trials but would freeze the tab for hours at that
    // scale, so it keeps the original 50k guard. updEta() mirrors this via TrioGPU.ready.
    const TRIAL_MAX = GPU_OK ? 10000000 : CPU_TRIAL_MAX;
    CFG.trials = clampTrials($('trials').value, TRIAL_MAX);
    const K = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    let rdy = [];
    if (GPU_OK) {
      setStatus('run', 'WebGPU ' + TrioGPU.why + ' — CPU pool not needed');
    } else {
      const whyCpu = typeof TrioGPU !== 'undefined' ? ' (CPU fallback — ' + TrioGPU.why + ')' : '';
      setStatus('run', 'booting ' + K + '× worker realms…' + whyCpu);
      if (!pool.some((r) => r.ready)) await bootPool(K);
      rdy = pool.filter((r) => r.ready);
    }
    // A checkpoint with another key is not used: the run starts from zero (see `sigOf`).
    const sig = sigOf(CFG.trials, CFG.winSec);
    const M = Math.max(800, CFG.trials),
      BLK = 256;

    // accumulators (resume from a compatible checkpoint if one was passed)
    let acc, rhoAcc, durAcc, done;
    if (resumeCk && resumeCk.sig === sig && resumeCk.acc) {
      acc = resumeCk.acc;
      rhoAcc = resumeCk.rhoAcc;
      durAcc = resumeCk.durAcc;
      done = resumeCk.done || {};
    } else {
      acc = { dynamic: {}, resting: {} };
      for (const reg of ['dynamic', 'resting']) for (const N of N_GRID) acc[reg][N] = newAccCell();
      rhoAcc = {};
      for (const rho of RHO_GRID) rhoAcc[rho] = { neg: 0, M: 0 };
      done = {};
    }
    if (!durAcc) {
      durAcc = { dynamic: {}, resting: {} };
      for (const reg of ['dynamic', 'resting']) for (let di = 0; di < DUR_GRID.length; di++) durAcc[reg][di] = newAccCell();
    }

    // build the remaining job queue (cell trials sharded in blocks; ρ legs too)
    const jobs = [];
    for (const regime of ['dynamic', 'resting'])
      for (const N of N_GRID)
        for (let s = 0; s < CFG.trials; s += BLK) {
          const key = 'c|' + regime + '|' + N + '|' + s;
          if (!done[key]) {
            const cnt = Math.min(BLK, CFG.trials - s);
            jobs.push({ kind: 'cell', regime: regime, N: N, rho: 0, t0: s, count: cnt, key: key, work: cnt * N });
          }
        }
    RHO_GRID.forEach((rho, ri) => {
      for (let s = 0; s < M; s += BLK) {
        const key = 'r|' + ri + '|' + s;
        if (!done[key]) {
          const cnt = Math.min(BLK, M - s);
          jobs.push({ kind: 'rho', rho: rho, ri: ri, t0: s, count: cnt, key: key, work: cnt });
        }
      }
    });
    for (const regime of ['dynamic', 'resting'])
      for (let di = 0; di < DUR_GRID.length; di++)
        for (let s = 0; s < CFG.trials; s += BLK) {
          const key = 'd|' + regime + '|' + di + '|' + s;
          if (!done[key]) {
            const cnt = Math.min(BLK, CFG.trials - s);
            jobs.push({ kind: 'dur', regime: regime, N: 1, rho: 0, durIdx: di, winSec: DUR_GRID[di], seedStream: (regime === 'dynamic' ? 100 : 200) + di, t0: s, count: cnt, key: key, work: cnt });
          }
        }
    const totalWork = 2 * N_GRID.reduce((a, b) => a + b, 0) * CFG.trials + RHO_GRID.length * M + 2 * DUR_GRID.length * CFG.trials;
    let doneWork = totalWork - jobs.reduce((a, j) => a + j.work, 0);
    const work0 = doneWork; // the work of an earlier run: this run's clock did not see it

    // ── GPU lane: one dispatch per cell, filling the SAME accumulators the pool fills,
    //    so finalize/render/CSV below are shared verbatim between the two lanes.
    let lost = [];
    if (GPU_OK) {
      let dw = 0;
      const bump = (w) => {
        dw += w;
        const el = (performance.now() - t0) / 1000,
          rate = dw / (el || 1);
        setStatus('run', Math.round((100 * dw) / totalWork) + '% · WebGPU · ' + (rate / 1000).toFixed(0) + 'k win/s · ETA ' + fmtETA((totalWork - dw) / (rate || 1)));
      };
      const yieldUI = () => new Promise((r) => setTimeout(r, 0));
      // runCell now STREAMS each dispatch's per-trial medians to onBlock and returns only the
      // neg totals — fold the medians straight into the cell's histogram (never materialising the
      // full O(trials) array), then add the neg counts.
      const foldBlock = (a) => (block) => {
        for (const k of DKEYS) {
          const arr = block[k];
          for (let i = 0; i < arr.length; i++) foldMedian(a, k, arr[i]);
        }
      };
      const drain = (r, a) => foldCounts(a, r);
      for (const regime of ['dynamic', 'resting']) {
        // N-windows sweep
        const stream = regime === 'dynamic' ? 1 : 2;
        for (const N of N_GRID) {
          if (CANCEL) break;
          const a = acc[regime][N];
          drain(await TrioGPU.runCell(regime, 0, N, 0, CFG.trials, CFG.ar1, CFG.winSec, stream, foldBlock(a)), a);
          bump(CFG.trials * N);
          await yieldUI();
        }
      }
      for (let ri = 0; ri < RHO_GRID.length && !CANCEL; ri++) {
        // ρ-injection sweep
        const rho = RHO_GRID[ri];
        const r = await TrioGPU.runRho(rho, ri, 0, M, CFG.ar1, CFG.winSec);
        rhoAcc[rho].neg += r.neg;
        rhoAcc[rho].M += r.count;
        bump(M);
        await yieldUI();
      }
      for (const regime of ['dynamic', 'resting']) {
        // window-duration sweep (N=1)
        for (let di = 0; di < DUR_GRID.length && !CANCEL; di++) {
          const stream = (regime === 'dynamic' ? 100 : 200) + di;
          const a = durAcc[regime][di];
          drain(await TrioGPU.runCell(regime, 0, 1, 0, CFG.trials, CFG.ar1, DUR_GRID[di], stream, foldBlock(a)), a);
          bump(CFG.trials);
          await yieldUI();
        }
      }
    } else {
      // serial fallback if no worker realm came up (e.g. Worker blocked)
      if (!rdy.length) {
        setStatus('run', 'no workers available — running serial…');
        const prog = (name) => (f) => {
          setStatus('run', 'serial · ' + name + ' ' + Math.round(f * 100) + '%');
          return new Promise((r) => setTimeout(r, 0));
        };
        const dyn = await sweepRegime('dynamic', 0, prog('dynamic'));
        const rest = CANCEL ? null : await sweepRegime('resting', 0, prog('resting'));
        const rhoS = CANCEL ? null : await sweepRho(prog('correlation'));
        if (CANCEL || !dyn || !rest || !rhoS) {
          abortRun();
          setStatus('idle', 'cancelled — the serial lane keeps no checkpoint');
          return;
        }
        let real = [];
        try {
          real = await loadReal();
        } catch {}
        assembleResult(dyn, rest, rhoS, real);
        render();
        clearInterval(_hb);
        lockRelease();
        const secs = (performance.now() - t0) / 1000;
        persistRate(secs);
        setStatus('done', 'done (serial) · ' + CFG.trials + ' trials/cell · win ' + CFG.winSec + 's · ' + secs.toFixed(0) + 's');
        ['dlFig1', 'dlFig2', 'dlFig3', 'dlStats', 'dlCsv'].forEach((id) => {
          const e = $(id);
          if (e) e.disabled = false;
        });
        $('runBtn').disabled = false;
        if ($('cancel')) $('cancel').style.display = 'none';
        updEta();
        return;
      }

      let lastCk = doneWork;
      const fold = (j, r) => {
        if (j.kind === 'cell' || j.kind === 'dur') {
          foldWorkerBlock(j.kind === 'dur' ? durAcc[j.regime][j.durIdx] : acc[j.regime][j.N], r);
        } else {
          rhoAcc[j.rho].neg += r.neg;
          rhoAcc[j.rho].M += r.count;
        }
        done[j.key] = 1;
        doneWork += j.work;
        const el = (performance.now() - t0) / 1000,
          rate = (doneWork - work0) / (el || 1);
        setStatus('run', Math.round((100 * doneWork) / totalWork) + '% · ' + rdy.length + '× workers · ' + (rate / 1000).toFixed(0) + 'k win/s · ETA ' + fmtETA((totalWork - doneWork) / (rate || 1)));
        if (doneWork - lastCk > totalWork / 30) {
          lastCk = doneWork;
          ckptSave({ sig: sig, trials: CFG.trials, winSec: CFG.winSec, acc: acc, rhoAcc: rhoAcc, durAcc: durAcc, done: done, savedAt: Date.now() });
        }
      };
      lost = await new Promise((res, rej) =>
        runLanes(
          rdy,
          jobs,
          (rec, j, cb) => {
            runJob(rec, j).then(cb);
          },
          fold,
          () => CANCEL,
          (l, err) => (err ? rej(err) : res(l))
        )
      );
    } // ── end CPU-pool lane (the GPU lane above filled the same accumulators)

    clearInterval(_hb);
    lockRelease();
    if (CANCEL) {
      /* The GPU lane saves nothing. It marks no block as done and it seeds in another way, so a
         worker run on top of its cells counts each trial two times. */
      let note = 'cancelled — the WebGPU lane keeps no checkpoint';
      if (!GPU_OK) {
        note = 'cancelled — no block was complete, so there is no checkpoint';
        if (Object.keys(done).length) {
          const kept = await ckptSave({ sig: sig, trials: CFG.trials, winSec: CFG.winSec, acc: acc, rhoAcc: rhoAcc, durAcc: durAcc, done: done, savedAt: Date.now() });
          note = kept ? 'cancelled — checkpoint saved (Run with the same settings resumes it for 20 min)' : 'cancelled — the browser did not save the checkpoint';
        }
      }
      setStatus('idle', note);
      $('runBtn').disabled = false;
      if ($('cancel')) $('cancel').style.display = 'none';
      return;
    }
    /* A run with a block that did not finish is not "done": the checkpoint stays, so a later run
       can bring the rest, and the status and the export give the count. */
    /* The GPU lane has no blocks: it runs each cell or it throws, so it is never short. */
    const short = GPU_OK ? null : shortRun(jobs, done, lost, rdy);
    if (short) await ckptSave({ sig: sig, trials: CFG.trials, winSec: CFG.winSec, acc: acc, rhoAcc: rhoAcc, durAcc: durAcc, done: done, savedAt: Date.now() });
    else await ckptClear();

    // finalize cells → the {regime,rho,target,dev:{k:{N:{…}}}} shape render() expects
    const tgtD = regimeTargets('dynamic'),
      tgtR = regimeTargets('resting');
    const dyn = { regime: 'dynamic', rho: 0, target: tgtD, dev: {} },
      rest = { regime: 'resting', rho: 0, target: tgtR, dev: {} };
    for (const k of DKEYS) {
      dyn.dev[k] = {};
      rest.dev[k] = {};
    }
    for (const N of N_GRID) {
      const fD = finalizeCell(acc.dynamic[N], tgtD),
        fR = finalizeCell(acc.resting[N], tgtR);
      for (const k of DKEYS) {
        dyn.dev[k][N] = fD[k];
        rest.dev[k][N] = fR[k];
      }
    }
    const rhoS = {},
      rhoReason = {};
    for (const rho of RHO_GRID) {
      const a = rhoAcc[rho];
      /* ∅ A row with no trial has no probability: null and a reason, never a 0 that reads as
         "no negative variance in M trials". */
      const p = a.M ? a.neg / a.M : null;
      if (p == null) rhoReason[rho] = 'no-trial-ran';
      rhoS[rho] = {};
      for (const N of N_GRID) rhoS[rho][N] = p == null ? null : 1 - Math.pow(1 - p, N);
    }
    // window-DURATION sweep → CI half-width vs window minutes (N=1) + min-minutes
    const durSweep = { gridSec: DUR_GRID, dynamic: { dev: {} }, resting: { dev: {} } };
    for (const reg of ['dynamic', 'resting']) {
      const tg = reg === 'dynamic' ? tgtD : tgtR;
      for (const k of DKEYS) durSweep[reg].dev[k] = {};
      for (let di = 0; di < DUR_GRID.length; di++) {
        const f = finalizeCell(durAcc[reg][di], tg);
        for (const k of DKEYS) durSweep[reg].dev[k][di] = f[k];
      }
    }
    const minMin = { dynamic: {}, resting: {} };
    for (const reg of ['dynamic', 'resting'])
      for (const k of DKEYS) {
        minMin[reg][k] = {};
        for (const tg of TARGETS) {
          let mm = null;
          for (let di = 0; di < DUR_GRID.length; di++) {
            const r = durSweep[reg].dev[k][di];
            if (r && r.half != null && r.half <= tg) {
              mm = DUR_GRID[di] / 60;
              break;
            }
          }
          minMin[reg][k][tg] = mm;
        }
      }
    let real = [];
    try {
      real = await loadReal();
    } catch (e) {
      console.warn('real arm:', e.message);
    }
    assembleResult(dyn, rest, rhoS, real, GPU_OK);
    if (GPU_OK) ranLane = 'webgpu';
    RESULT.duration = durSweep;
    RESULT.shortRun = short;
    RESULT.rhoReason = rhoReason;
    RESULT.minMinutes = minMin;
    render();
    const secs = (performance.now() - t0) / 1000;
    // a resumed or short run did not do all the work, so its time says nothing about a full run
    if (!work0 && !short) persistRate(secs);
    const lane = GPU_OK ? 'WebGPU' : rdy.length + '× workers';
    if (short) {
      const shortBy = Math.max.apply(null, Object.values(short.trialsNotRun));
      const nShort = Object.keys(short.trialsNotRun).length;
      setStatus(
        'idle',
        'stopped early · ' +
          short.blocksLost +
          ' of ' +
          short.blocksTotal +
          ' block(s) did not finish — first: ' +
          short.first +
          ' · ' +
          nShort +
          ' cell(s) short, by at most ' +
          shortBy +
          ' of ' +
          CFG.trials +
          ' trials · checkpoint kept (Run with the same settings in 20 min brings the rest)'
      );
    } else setStatus('done', 'done · ' + CFG.trials + ' trials/cell · win ' + CFG.winSec + 's · ' + lane + ' · ' + secs.toFixed(0) + 's · real N_windows=' + real.filter((w) => !w.skip).length);
    ['dlFig1', 'dlFig2', 'dlFig3', 'dlStats', 'dlCsv'].forEach((id) => {
      const e = $(id);
      if (e) e.disabled = false;
    });
    $('runBtn').disabled = false;
    if ($('cancel')) $('cancel').style.display = 'none';
    updEta();
  }

  // auto-resume a recent (<20 min) compatible checkpoint after an accidental reload
  window.__trioTryResume = async function () {
    try {
      const ck0 = await ckptLoad();
      const ck = ck0 && usableCk(ck0, ck0.trials, ck0.winSec, Date.now());
      if (!ck) return;
      if (lockHeldByOther()) {
        setStatus('run', 'another instance running… (watching)');
        setTimeout(window.__trioTryResume, 5000 + Math.random() * 2000);
        return;
      }
      if ($('trials')) $('trials').value = ck.trials;
      if ($('winSec')) $('winSec').value = ck.winSec;
      setStatus('run', 'resuming previous run…');
      run(ck).catch((e) => {
        console.error(e);
        abortRun();
        setStatus('idle', 'error: ' + e.message);
      });
    } catch {}
  };
  function minNTrueTable(sweep) {
    const o = {};
    for (const k of DKEYS) {
      o[k] = {};
      for (const tg of TARGETS) o[k][tg] = minNTrue(sweep.dev[k], tg, sweep.target[k]);
    }
    return o;
  }
  function minNTable(sweep) {
    const o = {};
    for (const k of DKEYS) {
      o[k] = {};
      for (const tg of TARGETS) o[k][tg] = minN(sweep.dev[k], tg);
    }
    return o;
  }

  // Synchronous run path (no setTimeout yields) — used for headless figure
  // generation where a hidden iframe pauses timers. Identical math to run().
  // headless read-back of the finished sweep — lets an automated run verify EITHER lane
  // (WebGPU or the CPU worker pool) without scraping the DOM. Sibling of __trioRunSync.
  window.__trioResult = function () {
    return RESULT && RESULT.dynamic ? RESULT : null;
  };
  // The lane of the finished run. The device can go away after it, so `ready` answers only before a run.
  window.__trioLane = function () {
    if (ranLane) return ranLane;
    return typeof TrioGPU !== 'undefined' && TrioGPU.ready ? 'webgpu' : 'cpu-pool';
  };

  window.__trioRunSync = function (trials, winSec, ar) {
    CFG.trials = trials || 500;
    CFG.winSec = winSec || 3600;
    if (ar) CFG.ar1 = ar;
    seed(0xc0ffee);
    const dynP = sweepRegime('dynamic', 0, null);
    seed(0xbeef01);
    const restP = sweepRegime('resting', 0, null);
    seed(0x5eed02);
    const rhoP = sweepRho(null);
    return Promise.all([dynP, restP, rhoP]).then(async ([dyn, rest, rho]) => {
      let real = [];
      try {
        real = await loadReal();
      } catch (e) {
        console.warn('real:', e.message);
      }
      assembleResult(dyn, rest, rho, real);
      render();
      setStatus('done', `done (sync) · ${CFG.trials} trials/cell · win ${CFG.winSec}s · real N=${real.filter((w) => !w.skip).length}`);
      ['dlFig1', 'dlFig2', 'dlFig3', 'dlStats', 'dlCsv'].forEach((id) => {
        const e = $(id);
        if (e) e.disabled = false;
      });
      return 'done';
    });
  };

  // ════════════════════════════════════════════════════════════════════════
  //  RENDER
  // ════════════════════════════════════════════════════════════════════════
  const f2 = (x) => (x == null ? '—' : x.toFixed(2));

  function render() {
    drawCurves($('curveCanvas'), RESULT.dynamic, 'half');
    drawRegime($('regimeCanvas'), RESULT.dynamic, RESULT.resting);
    drawReal($('realCanvas'), RESULT.dynamic, RESULT.real);
    drawNeg($('negCanvas'), RESULT.rhoSweep);
    fillMinTbl();
    fillMinNote();
    fillRealTbl();
    if ($('durCanvas')) {
      if (RESULT.duration) drawDuration($('durCanvas'), RESULT.duration.dynamic);
      else drawPlaceholder('durCanvas', 'The serial lane does not run the window-length sweep');
    }
    fillDurTbl();
    // headline stats
    $('hPin05').textContent = worstMinN(0.5) ?? '>20';
    $('hPin025').textContent = worstMinN(0.25) ?? '>20';
    $('hRestBias').textContent = restUnderRecovery();
    $('hRealN').textContent = RESULT.real.filter((w) => !w.skip).length;
  }

  // largest min-N across devices to hit a target in the dynamic regime
  function worstMinN(tg) {
    let w = 0;
    for (const k of DKEYS) {
      const v = RESULT.minN.dynamic[k][tg];
      if (v == null) return null;
      w = Math.max(w, v);
    }
    return w;
  }
  // resting floor-stripping: H10's resting under-recovery vs its true total σ, in %
  function restUnderRecovery() {
    const r = RESULT.resting.dev.h10[REGIME_N];
    if (!r || r.sigma == null) return '—';
    const pctv = (100 * (RESULT.resting.target.h10 - r.sigma)) / RESULT.resting.target.h10;
    return '−' + pctv.toFixed(0) + '%';
  }

  // axis helpers
  function axes(c, P, xLabels, y0, y1, xLog) {
    const x = c.getContext('2d'),
      w = c.width,
      h = c.height;
    x.clearRect(0, 0, w, h);
    x.fillStyle = '#0f141b';
    x.fillRect(0, 0, w, h);
    x.strokeStyle = AXIS;
    x.lineWidth = 1;
    x.beginPath();
    x.moveTo(P.l, P.t);
    x.lineTo(P.l, h - P.b);
    x.lineTo(w - P.r, h - P.b);
    x.stroke();
    x.font = '11px ui-monospace,monospace';
    return { x, w, h };
  }
  const sxLog = (N, P, w) => P.l + (Math.log(N) / Math.log(20)) * (w - P.l - P.r);
  const sy = (v, y0, y1, P, h) => h - P.b - ((v - y0) / (y1 - y0)) * (h - P.t - P.b);

  // FIGURE 1 — σ-CI half-width vs N_windows per device (dynamic/clean regime)
  function drawCurves(c, sweep, metric) {
    const P = { l: 56, r: 16, t: 24, b: 40 },
      { x, w, h } = axes(c, P);
    let top = 0;
    for (const k of DKEYS)
      for (const N of N_GRID) {
        const r = sweep.dev[k][N];
        if (r && r[metric] != null) top = Math.max(top, r[metric]);
      }
    const y1 = Math.max(0.5, Math.ceil(top * 1.05 * 2) / 2),
      y0 = 0;
    // grid + y labels
    for (let i = 0; i <= 5; i++) {
      const v = y0 + ((y1 - y0) * i) / 5,
        yy = sy(v, y0, y1, P, h);
      x.strokeStyle = GRID;
      x.beginPath();
      x.moveTo(P.l, yy);
      x.lineTo(w - P.r, yy);
      x.stroke();
      x.fillStyle = MUT;
      x.fillText(v.toFixed(1), 14, yy + 4);
    }
    // x labels (log)
    for (const N of N_GRID) {
      const px = sxLog(N, P, w);
      x.fillStyle = MUT;
      x.textAlign = 'center';
      x.fillText(N, px, h - P.b + 16);
      x.textAlign = 'left';
    }
    // target lines
    for (const tg of TARGETS) {
      const yy = sy(tg, y0, y1, P, h);
      if (yy > P.t && yy < h - P.b) {
        x.strokeStyle = 'rgba(255,107,122,.35)';
        x.setLineDash([4, 4]);
        x.beginPath();
        x.moveTo(P.l, yy);
        x.lineTo(w - P.r, yy);
        x.stroke();
        x.setLineDash([]);
        x.fillStyle = '#FF9aa6';
        x.fillText('\u00b1' + tg, w - P.r - 34, yy - 4);
      }
    }
    // curves
    for (const k of DKEYS) {
      const d = DEV[k];
      x.strokeStyle = d.col;
      x.lineWidth = 2;
      x.beginPath();
      let started = false;
      for (const N of N_GRID) {
        const r = sweep.dev[k][N];
        if (!r || r[metric] == null) continue;
        const px = sxLog(N, P, w),
          py = sy(r[metric], y0, y1, P, h);
        started ? x.lineTo(px, py) : x.moveTo(px, py);
        started = true;
      }
      x.stroke();
      for (const N of N_GRID) {
        const r = sweep.dev[k][N];
        if (!r || r[metric] == null) continue;
        x.fillStyle = d.col;
        x.beginPath();
        x.arc(sxLog(N, P, w), sy(r[metric], y0, y1, P, h), 3, 0, 7);
        x.fill();
      }
    }
    // legend + title
    x.fillStyle = MUT2;
    x.fillText('95% CI half-width of σ̂ (bpm)  vs  N windows — dynamic regime', P.l, P.t - 8);
    // stacked legend (top-right)
    let ly = P.t + 6;
    for (const k of DKEYS) {
      x.fillStyle = DEV[k].col;
      x.fillRect(w - P.r - 92, ly - 7, 12, 4);
      x.fillStyle = MUT2;
      x.fillText(DEV[k].name, w - P.r - 76, ly - 3);
      ly += 16;
    }
    x.fillStyle = MUT;
    x.save();
    x.translate(16, h / 2);
    x.rotate(-Math.PI / 2);
    x.textAlign = 'center';
    x.restore();
    x.fillStyle = MUT;
    x.textAlign = 'center';
    x.fillText('N co-recorded windows (log)', (P.l + w - P.r) / 2, h - 6);
    x.textAlign = 'left';
  }

  // FIGURE 2 — regime RECOVERY BIAS: per device, σ̂ − true σ (each regime vs its
  // OWN true total σ). Dynamic sits on zero (unbiased); resting is biased LOW for
  // the instantaneous devices (H10/Verity) because TCH strips the shared
  // beat-to-beat HRV common to ECG and PPG → it recovers the independent floor,
  // not the full σ. The smoothed O2Ring goes slightly the other way.
  function drawRegime(c, dyn, rest) {
    const P = { l: 56, r: 16, t: 26, b: 52 },
      { x, w, h } = axes(c, P);
    const N = REGIME_N;
    let lo = 0,
      hi = 0;
    for (const k of DKEYS)
      for (const sw of [dyn, rest]) {
        const r = sw.dev[k][N];
        if (!r) continue;
        lo = Math.min(lo, r.ciLo - sw.target[k]);
        hi = Math.max(hi, r.ciHi - sw.target[k]);
      }
    const y0 = Math.floor((lo - 0.08) * 10) / 10,
      y1 = Math.ceil((hi + 0.08) * 10) / 10;
    for (let i = 0; i <= 6; i++) {
      const v = y0 + ((y1 - y0) * i) / 6,
        yy = sy(v, y0, y1, P, h);
      x.strokeStyle = v === 0 ? AXIS : GRID;
      x.beginPath();
      x.moveTo(P.l, yy);
      x.lineTo(w - P.r, yy);
      x.stroke();
      x.fillStyle = MUT;
      x.fillText(v.toFixed(1), 14, yy + 4);
    }
    const yZero = sy(0, y0, y1, P, h);
    x.strokeStyle = 'rgba(57,217,138,.6)';
    x.lineWidth = 1.4;
    x.beginPath();
    x.moveTo(P.l, yZero);
    x.lineTo(w - P.r, yZero);
    x.stroke();
    const groups = DKEYS.length,
      gw = (w - P.l - P.r) / groups;
    DKEYS.forEach((k, gi) => {
      const cx = P.l + gw * gi + gw / 2;
      const items = [
        [dyn.dev[k][N], cx - gw * 0.2, true],
        [rest.dev[k][N], cx + gw * 0.2, false]
      ];
      for (const [r, bx, fill] of items) {
        if (r.bias == null) continue;
        const yb = sy(r.bias, y0, y1, P, h),
          bw = gw * 0.28;
        x.fillStyle = DEV[k].col;
        x.strokeStyle = DEV[k].col;
        x.lineWidth = 1.6;
        if (fill) x.fillRect(bx - bw / 2, Math.min(yZero, yb), bw, Math.abs(yb - yZero));
        else {
          x.globalAlpha = 0.2;
          x.fillRect(bx - bw / 2, Math.min(yZero, yb), bw, Math.abs(yb - yZero));
          x.globalAlpha = 1;
          x.strokeRect(bx - bw / 2, Math.min(yZero, yb), bw, Math.abs(yb - yZero));
        }
        const ehi = sy(r.bias + r.half, y0, y1, P, h),
          elo = sy(r.bias - r.half, y0, y1, P, h);
        x.strokeStyle = '#e6edf6';
        x.lineWidth = 1.2;
        x.beginPath();
        x.moveTo(bx, ehi);
        x.lineTo(bx, elo);
        x.moveTo(bx - 4, ehi);
        x.lineTo(bx + 4, ehi);
        x.moveTo(bx - 4, elo);
        x.lineTo(bx + 4, elo);
        x.stroke();
        x.fillStyle = '#e6edf6';
        x.font = '10px ui-monospace,monospace';
        x.textAlign = 'center';
        x.fillText((r.bias >= 0 ? '+' : '') + r.bias.toFixed(2), bx, r.bias >= 0 ? ehi - 5 : elo + 12);
        x.textAlign = 'left';
        x.font = '11px ui-monospace,monospace';
      }
      x.fillStyle = MUT2;
      x.textAlign = 'center';
      x.fillText(DEV[k].name.split(' ')[0], cx, h - P.b + 18);
      x.fillStyle = MUT;
      x.fillText('dyn  ·  rest', cx, h - P.b + 32);
      x.textAlign = 'left';
    });
    x.fillStyle = MUT2;
    x.fillText(`Recovery bias  σ̂ − true σ  by regime (N=${N}) — bpm · 0 = exact recovery`, P.l, P.t - 10);
    let lx = w - P.r - 96,
      ly = P.t + 4;
    x.fillStyle = MUT2;
    x.fillRect(lx, ly - 7, 11, 9);
    x.fillText('dynamic', lx + 15, ly);
    x.strokeStyle = MUT2;
    x.strokeRect(lx, ly + 8, 11, 9);
    x.fillText('resting', lx + 15, ly + 15);
  }

  // FIGURE 3 — real running-σ point(s) ± CI overlaid on the sim predicted band
  function drawReal(c, sweep, real) {
    const P = { l: 56, r: 16, t: 24, b: 40 },
      { x, w, h } = axes(c, P);
    const valid = (real || []).filter((r) => !r.skip);
    let top = 9;
    for (const k of DKEYS) {
      const r = sweep.dev[k][1];
      if (r && r.ciHi) top = Math.max(top, r.ciHi);
    }
    for (const wn of valid) for (const k of DKEYS) if (wn.ci && wn.ci[k]) top = Math.max(top, wn.ci[k].hi);
    const y1 = Math.ceil(top + 1),
      y0 = 0;
    for (let i = 0; i <= 5; i++) {
      const v = y0 + ((y1 - y0) * i) / 5,
        yy = sy(v, y0, y1, P, h);
      x.strokeStyle = GRID;
      x.beginPath();
      x.moveTo(P.l, yy);
      x.lineTo(w - P.r, yy);
      x.stroke();
      x.fillStyle = MUT;
      x.fillText(v.toFixed(0), 18, yy + 4);
    }
    for (const N of N_GRID) {
      const px = sxLog(N, P, w);
      x.fillStyle = MUT;
      x.textAlign = 'center';
      x.fillText(N, px, h - P.b + 16);
      x.textAlign = 'left';
    }
    // sim predicted band per device (sigma ± CI half from the dynamic sweep)
    for (const k of DKEYS) {
      const d = DEV[k];
      x.fillStyle = d.col;
      x.globalAlpha = 0.12;
      x.beginPath();
      let started = false;
      const ptsHi = [],
        ptsLo = [];
      for (const N of N_GRID) {
        const r = sweep.dev[k][N];
        if (!r || r.sigma == null) continue;
        ptsHi.push([sxLog(N, P, w), sy(r.ciHi, y0, y1, P, h)]);
        ptsLo.push([sxLog(N, P, w), sy(r.ciLo, y0, y1, P, h)]);
      }
      ptsHi.forEach((p, i) => (i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1])));
      for (let i = ptsLo.length - 1; i >= 0; i--) x.lineTo(ptsLo[i][0], ptsLo[i][1]);
      x.closePath();
      x.fill();
      x.globalAlpha = 1;
      // central sim σ line
      x.strokeStyle = d.col;
      x.globalAlpha = 0.55;
      x.lineWidth = 1.4;
      x.beginPath();
      started = false;
      for (const N of N_GRID) {
        const r = sweep.dev[k][N];
        if (!r || r.sigma == null) continue;
        const px = sxLog(N, P, w),
          py = sy(r.sigma, y0, y1, P, h);
        started ? x.lineTo(px, py) : x.moveTo(px, py);
        started = true;
      }
      x.stroke();
      x.globalAlpha = 1;
    }
    // real points at N=1,2,… with whiskers
    valid.forEach((wn, idx) => {
      const N = idx + 1,
        px = sxLog(N, P, w);
      for (const k of DKEYS) {
        if (wn.sigma[k] == null) continue;
        const py = sy(wn.sigma[k], y0, y1, P, h);
        const ci = wn.ci && wn.ci[k];
        if (ci) {
          x.strokeStyle = '#e6edf6';
          x.lineWidth = 1.4;
          const yhi = sy(ci.hi, y0, y1, P, h),
            ylo = sy(ci.lo, y0, y1, P, h);
          x.beginPath();
          x.moveTo(px, yhi);
          x.lineTo(px, ylo);
          x.moveTo(px - 5, yhi);
          x.lineTo(px + 5, yhi);
          x.moveTo(px - 5, ylo);
          x.lineTo(px + 5, ylo);
          x.stroke();
        }
        x.fillStyle = DEV[k].col;
        x.beginPath();
        x.arc(px, py, 4.5, 0, 7);
        x.fill();
        x.strokeStyle = '#0f141b';
        x.lineWidth = 1.5;
        x.stroke();
      }
    });
    x.fillStyle = MUT2;
    x.fillText('Real trio σ̂ ± CI (points) vs sim predicted band (shaded) — vs cumulative N', P.l, P.t - 8);
    let ly = P.t + 6;
    for (const k of DKEYS) {
      x.fillStyle = DEV[k].col;
      x.fillRect(w - P.r - 92, ly - 7, 12, 4);
      x.fillStyle = MUT2;
      x.fillText(DEV[k].name, w - P.r - 76, ly - 3);
      ly += 16;
    }
    if (!valid.length) {
      x.fillStyle = MUT;
      x.fillText('no real trio window committed', P.l + 12, h / 2);
    }
    x.fillStyle = MUT;
    x.textAlign = 'center';
    x.fillText('cumulative N real windows (log)', (P.l + w - P.r) / 2, h - 6);
    x.textAlign = 'left';
  }

  // assumption panel — negative-variance rate vs N at several injected ρ
  function drawNeg(c, grid) {
    const P = { l: 50, r: 16, t: 24, b: 40 },
      { x, w, h } = axes(c, P);
    const y0 = 0,
      y1 = 1;
    for (let i = 0; i <= 5; i++) {
      const v = i / 5,
        yy = sy(v, y0, y1, P, h);
      x.strokeStyle = GRID;
      x.beginPath();
      x.moveTo(P.l, yy);
      x.lineTo(w - P.r, yy);
      x.stroke();
      x.fillStyle = MUT;
      x.fillText((v * 100).toFixed(0) + '%', 14, yy + 4);
    }
    for (const N of N_GRID) {
      const px = sxLog(N, P, w);
      x.fillStyle = MUT;
      x.textAlign = 'center';
      x.fillText(N, px, h - P.b + 16);
      x.textAlign = 'left';
    }
    const cols = ['#39D98A', '#3DE0D0', '#58A6FF', '#FFB84D', '#FF6B7A'];
    RHO_GRID.forEach((rho, ri) => {
      const col = cols[ri % cols.length];
      x.strokeStyle = col;
      x.lineWidth = 2;
      x.beginPath();
      let st = false;
      for (const N of N_GRID) {
        const v = grid[rho][N];
        if (v == null) continue; // ∅ a row with no trial has no point
        const px = sxLog(N, P, w),
          py = sy(v, y0, y1, P, h);
        st ? x.lineTo(px, py) : x.moveTo(px, py);
        st = true;
      }
      x.stroke();
      for (const N of N_GRID) {
        const v = grid[rho][N];
        if (v == null) continue; // ∅ a row with no trial has no point
        x.fillStyle = col;
        x.beginPath();
        x.arc(sxLog(N, P, w), sy(v, y0, y1, P, h), 2.5, 0, 7);
        x.fill();
      }
    });
    x.fillStyle = MUT2;
    x.fillText('P(≥1 negative TCH variance) vs N — by injected H10·Verity error ρ (resting)', P.l, P.t - 8);
    let ly = P.t + 6;
    RHO_GRID.forEach((rho, ri) => {
      x.fillStyle = cols[ri % cols.length];
      x.fillRect(w - P.r - 70, ly - 7, 12, 4);
      x.fillStyle = MUT2;
      x.fillText('ρ=' + rho, w - P.r - 54, ly - 3);
      ly += 15;
    });
    x.fillStyle = MUT;
    x.textAlign = 'center';
    x.fillText('N co-recorded windows (log)', (P.l + w - P.r) / 2, h - 6);
    x.textAlign = 'left';
  }

  // FIGURE 4 — σ-CI half-width vs WINDOW LENGTH (minutes) at N=1, dynamic regime.
  // Answers "how many minutes per window?" — AR(1) error means effective samples
  // grow ~sub-linearly with duration, so the curve flattens.
  function drawDuration(c, sweep) {
    const P = { l: 56, r: 16, t: 24, b: 40 },
      { x, w, h } = axes(c, P);
    const mins = DUR_GRID.map((s) => s / 60);
    const lmax = Math.log(mins[mins.length - 1]);
    const sxL = (mn) => P.l + (Math.log(mn) / lmax) * (w - P.l - P.r);
    let top = 0;
    for (const k of DKEYS)
      for (let di = 0; di < DUR_GRID.length; di++) {
        const r = sweep.dev[k][di];
        if (r && r.half != null) top = Math.max(top, r.half);
      }
    const y1 = Math.max(0.5, Math.ceil(top * 1.05 * 2) / 2),
      y0 = 0;
    for (let i = 0; i <= 5; i++) {
      const v = y0 + ((y1 - y0) * i) / 5,
        yy = sy(v, y0, y1, P, h);
      x.strokeStyle = GRID;
      x.beginPath();
      x.moveTo(P.l, yy);
      x.lineTo(w - P.r, yy);
      x.stroke();
      x.fillStyle = MUT;
      x.fillText(v.toFixed(1), 14, yy + 4);
    }
    for (let di = 0; di < DUR_GRID.length; di++) {
      const px = sxL(mins[di]);
      x.fillStyle = MUT;
      x.textAlign = 'center';
      x.fillText(mins[di] + 'm', px, h - P.b + 16);
      x.textAlign = 'left';
    }
    for (const tg of TARGETS) {
      const yy = sy(tg, y0, y1, P, h);
      if (yy > P.t && yy < h - P.b) {
        x.strokeStyle = 'rgba(255,107,122,.35)';
        x.setLineDash([4, 4]);
        x.beginPath();
        x.moveTo(P.l, yy);
        x.lineTo(w - P.r, yy);
        x.stroke();
        x.setLineDash([]);
        x.fillStyle = '#FF9aa6';
        x.fillText('\u00b1' + tg, w - P.r - 34, yy - 4);
      }
    }
    for (const k of DKEYS) {
      const d = DEV[k];
      x.strokeStyle = d.col;
      x.lineWidth = 2;
      x.beginPath();
      let started = false;
      for (let di = 0; di < DUR_GRID.length; di++) {
        const r = sweep.dev[k][di];
        if (!r || r.half == null) continue;
        const px = sxL(mins[di]),
          py = sy(r.half, y0, y1, P, h);
        started ? x.lineTo(px, py) : x.moveTo(px, py);
        started = true;
      }
      x.stroke();
      for (let di = 0; di < DUR_GRID.length; di++) {
        const r = sweep.dev[k][di];
        if (!r || r.half == null) continue;
        x.fillStyle = d.col;
        x.beginPath();
        x.arc(sxL(mins[di]), sy(r.half, y0, y1, P, h), 3, 0, 7);
        x.fill();
      }
    }
    x.fillStyle = MUT2;
    x.fillText('95% CI half-width of \u03c3\u0302 (bpm)  vs  window length (min) \u2014 dynamic, N=1', P.l, P.t - 8);
    let ly = P.t + 6;
    for (const k of DKEYS) {
      x.fillStyle = DEV[k].col;
      x.fillRect(w - P.r - 92, ly - 7, 12, 4);
      x.fillStyle = MUT2;
      x.fillText(DEV[k].name, w - P.r - 76, ly - 3);
      ly += 16;
    }
    x.fillStyle = MUT;
    x.textAlign = 'center';
    x.fillText('window length (minutes, log)', (P.l + w - P.r) / 2, h - 6);
    x.textAlign = 'left';
  }

  function drawPlaceholder(id, msg) {
    const c = $(id);
    if (!c) return;
    const x = c.getContext('2d');
    x.fillStyle = '#0f141b';
    x.fillRect(0, 0, c.width, c.height);
    x.fillStyle = '#6f8096';
    x.font = '13px ui-monospace,monospace';
    x.textAlign = 'center';
    x.fillText(msg, c.width / 2, c.height / 2);
    x.textAlign = 'left';
  }
  function fillDurTbl() {
    const tb = $('durTbl') && $('durTbl').querySelector('tbody');
    if (!tb) return;
    tb.innerHTML = '';
    if (!RESULT.minMinutes) return; // the rows of an earlier run are not this run's result
    const mm = RESULT.minMinutes.dynamic;
    const cell = (v) => (v == null ? '<span style="color:#FF6B7A">&gt;60</span>' : v + ' min');
    for (const k of DKEYS) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${DEV[k].name}</td><td class="num">${cell(mm[k][0.5])}</td><td class="num">${cell(mm[k][0.25])}</td><td class="num">${cell(mm[k][0.15])}</td>`;
      tb.appendChild(tr);
    }
  }

  function fillMinTbl() {
    const tb = $('minTbl').querySelector('tbody');
    tb.innerHTML = '';
    for (const k of DKEYS) {
      const d = DEV[k],
        dyn = RESULT.minN.dynamic[k];
      const tr = document.createElement('tr');
      const cell = (v) => (v == null ? '<span style="color:#FF6B7A">&gt;20</span>' : v);
      tr.innerHTML =
        `<td><span style="color:${d.col}">●</span> ${d.name}</td>` +
        `<td class="num">${d.sigmaDyn.toFixed(2)}</td>` +
        `<td class="num">${cell(dyn[0.5])}</td><td class="num">${cell(dyn[0.25])}</td><td class="num">${cell(dyn[0.15])}</td>`;
      tb.appendChild(tr);
    }
  }
  /* The table reads the width of the interval only. This line says so, and it names the devices whose
     resting interval stays off the planted sigma at each N of the grid. */
  function minNoteText(table) {
    const off = DKEYS.filter((k) => TARGETS.every((tg) => table.resting[k][tg] == null)).map((k) => DEV[k].name);
    const base = 'These counts use the width of the interval only, not the bias.';
    return off.length ? base + ' In the resting regime, no N of the grid brings the interval within a target of the planted σ for ' + off.join(' and ') + '.' : base;
  }
  function fillMinNote() {
    const tbl = $('minTbl');
    if (!tbl || !tbl.parentNode) return;
    let p = $('minNote');
    if (!p) {
      p = document.createElement('p');
      p.id = 'minNote';
      p.style.cssText = 'color:#aab8cc;font-size:12px;margin:8px 0 0';
      tbl.parentNode.insertBefore(p, tbl.nextSibling);
    }
    p.textContent = [minNoteText(RESULT.minNTrue), drawUseText(RESULT.drawUse)].filter(Boolean).join(' ');
  }
  function fillRealTbl() {
    const tb = $('realTbl').querySelector('tbody');
    tb.innerHTML = '';
    for (const wn of RESULT.real) {
      const tr = document.createElement('tr');
      if (wn.skip) {
        tr.innerHTML = `<td>${wn.label}</td><td class="num" colspan="5" style="color:#FF6B7A">skipped — ${wn.reason}</td>`;
        tb.appendChild(tr);
        continue;
      }
      /* the retired fused-weight hat rides in the label's tooltip: visible to a reader who asks, never
         beside the published σ as if it were an alternative answer (D7 option A, 2026-10-12) */
      const fd = wn.fusedDiag;
      const fdTxt = fd
        ? `retired fused diagnostic — O2 ${f2(fd.o2)} · H10 ${f2(fd.h10)} · Verity ${f2(fd.verity)}`
        : fd === null
          ? 'no DSP confidence in this window — no fused diagnostic'
          : 'this row carries no fused diagnostic';
      tr.innerHTML =
        `<td title="${fdTxt}">${wn.label}<br><span style="color:${wn.clockText && wn.clockText.tone === 'good' ? '#8A94A6' : '#FFB84D'}" title="${wn.clockText ? wn.clockText.sub : ''}">clock step: ${wn.clockText ? wn.clockText.val : 'this row carries no check'}</span></td><td class="num">${wn.n.toLocaleString()}</td>` +
        `<td class="num" style="color:#FFB84D">${f2(wn.sigma.o2)}</td>` +
        `<td class="num" style="color:#3DE0D0">${f2(wn.sigma.h10)}</td>` +
        `<td class="num" style="color:#B98AFF">${f2(wn.sigma.verity)}</td>` +
        `<td class="num">${f2(wn.rHV)} / ${f2(wn.rHO)} / ${f2(wn.rVO)}</td>`;
      tb.appendChild(tr);
    }
    $('realTag').textContent = RESULT.real.filter((w) => !w.skip).length + ' window(s)';
  }

  // ── exports ────────────────────────────────────────────────────────────
  function dl(name, blob) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }
  function exportFig(srcId, fname) {
    // redraw at 2× into an offscreen canvas for crisp text
    const src = $(srcId);
    const scale = 2;
    const cc = document.createElement('canvas');
    cc.width = src.width * scale;
    cc.height = src.height * scale;
    const octx = cc.getContext('2d');
    octx.scale(scale, scale);
    const proxy = { width: src.width, height: src.height, getContext: () => octx };
    if (srcId === 'curveCanvas') drawCurves(proxy, RESULT.dynamic, 'half');
    else if (srcId === 'regimeCanvas') drawRegime(proxy, RESULT.dynamic, RESULT.resting);
    else if (srcId === 'realCanvas') drawReal(proxy, RESULT.dynamic, RESULT.real);
    else if (srcId === 'durCanvas') drawDuration(proxy, RESULT.duration.dynamic);
    cc.toBlob((b) => dl(fname, b));
  }
  /* SGA-1 (Shrike 335) · the page keeps what the worker computed about its selection. `corners` names the
     corners that solved, so `n` reads as the shared overlap of THOSE corners. `coverage` states each
     corner's own seconds; `absent` and `dropped` say why a corner is not there. `fusedDiag` keeps the
     tooltip true: null means the worker had no confidence, a missing key means the row never carried
     one. Pure, so the suite evaluates it. */
  function realRowOf(r) {
    if (r.skip) return { skip: true, label: r.label, reason: r.reason };
    return {
      label: r.label,
      n: r.n,
      sigma: r.sigma,
      ci: r.ci,
      neg: r.neg,
      h10Unreliable: !!r.h10Unreliable,
      h10Fault: r.h10Fault || null,
      rHV: r.rHV,
      rHO: r.rHO,
      rVO: r.rVO,
      source: r.source,
      corners: r.corners || null,
      coverage: r.coverage || null,
      absent: r.absent || null,
      dropped: r.dropped || null,
      clockText: r.clockText || null,
      fusedDiag: r.fusedDiag || null
    };
  } // end realRowOf
  function exportStats() {
    const out = JSON.parse(JSON.stringify(RESULT, (k, v) => (k === 'true' ? undefined : v)));
    dl('sensor-trio-power-stats.json', new Blob([JSON.stringify(out, null, 2)], { type: 'application/json;charset=utf-8;' }));
  }

  // headless figure capture: render one figure to a fullscreen fixed canvas at
  // a chosen pixel size (for a clean, edge-to-edge screenshot). __figClear removes it.
  window.__figShow = function (which, W, H) {
    window.__figClear();
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    cv.id = '__figOverlay';
    cv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:99999;background:#0f141b;object-fit:contain;';
    const proxy = { width: W, height: H, getContext: () => cv.getContext('2d') };
    if (which === 'curves') drawCurves(proxy, RESULT.dynamic, 'half');
    else if (which === 'regime') drawRegime(proxy, RESULT.dynamic, RESULT.resting);
    else if (which === 'real') drawReal(proxy, RESULT.dynamic, RESULT.real);
    else if (which === 'duration') drawDuration(proxy, RESULT.duration.dynamic);
    document.body.appendChild(cv);
    return which;
  };
  window.__figClear = function () {
    const e = document.getElementById('__figOverlay');
    if (e) e.remove();
    return true;
  };
  window.__figDataURL = function (which, W, H) {
    window.__figShow(which, W, H);
    const e = document.getElementById('__figOverlay');
    const u = e.toDataURL('image/png');
    e.remove();
    return u;
  };
  /* One column for each target in TARGETS, so the header cannot name a target the table never computed.
     §∅ — a target that no N on the grid reached is written as `not-reached`: `Array.join` writes a
     null as an empty cell, and an empty cell also is what a key that does not exist looks like. */
  function minNRows(targets, keys, dev, table) {
    const cell = (v) => (v == null ? 'not-reached' : v);
    const rows = [['device', 'sigma_rest', 'sigma_dyn', ...targets.map((t) => 'dyn_to_' + t), ...targets.map((t) => 'rest_to_' + t)]];
    for (const k of keys) rows.push([k, dev[k].sigmaRest, dev[k].sigmaDyn.toFixed(2), ...targets.map((t) => cell(table.dynamic[k][t])), ...targets.map((t) => cell(table.resting[k][t]))]);
    return rows;
  }
  function exportCsv() {
    /* §∅ — the export carries the median population beside each sigma, so a reader can tell a cell
       fitted over N-window medians from one fitted over single-window draws. */
    const rows = [
      [
        'regime',
        'device',
        'N_windows',
        'sigma_hat',
        'bias',
        'ci_lo',
        'ci_hi',
        'ci_half',
        'rmse',
        'neg_var_rate',
        'median_trials',
        'windows_per_median',
        'thin_median_trials',
        'absent_median_trials',
        'target_sigma'
      ]
    ];
    for (const reg of ['dynamic', 'resting']) {
      const sw = RESULT[reg];
      for (const k of DKEYS)
        for (const N of N_GRID) {
          const r = sw.dev[k][N];
          rows.push([reg, k, N, r.sigma, r.bias, r.ciLo, r.ciHi, r.half, r.rmse, r.negRate, r.medianTrials, r.windowsPerMedian, r.thinMedianTrials, r.absentMedianTrials, sw.target[k]]);
        }
    }
    rows.push([]);
    rows.push(['min_N table (smallest N with CI half ≤ target)']);
    rows.push(...minNRows(TARGETS, DKEYS, DEV, RESULT.minN));
    rows.push([]);
    rows.push(['min_N table with the bias (smallest N whose whole CI lies within the target of the planted sigma)']);
    rows.push(...minNRows(TARGETS, DKEYS, DEV, RESULT.minNTrue));
    rows.push([]);
    rows.push(['real_window', 'n_s', 'sigma_o2', 'sigma_h10', 'sigma_verity', 'r_HV', 'r_HO', 'r_VO', 'corners', 'corner_coverage_s']);
    RESULT.real.forEach((wn) => {
      if (!wn.skip)
        rows.push([
          wn.label,
          wn.n,
          wn.sigma.o2,
          wn.sigma.h10,
          wn.sigma.verity,
          wn.rHV,
          wn.rHO,
          wn.rVO,
          wn.corners ? wn.corners.join('+') : '',
          wn.coverage
            ? Object.keys(wn.coverage)
                .map((k) => k + ':' + wn.coverage[k])
                .join(';')
            : ''
        ]);
    });
    dl('sensor-trio-power-results.csv', new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }));
  }

  // ════════════════════════════════════════════════════════════════════════
  //  FOLDER INGESTION — drop a capture folder → auto-detect eligible trio
  //  nights → solve the real TCH per night IN PARALLEL across the worker pool.
  //  Nothing is read on the main thread; each night's files (incl. the multi-GB
  //  raw PPG) are handed to a worker lane that parses + beat-detects + solves.
  // ════════════════════════════════════════════════════════════════════════
  const NIGHTS = {};
  /* ── §∅ · THE VALIDITY COMPANION IS PAIRED BY NAME, NOT NIGHT-KEYED ──────────────────────────────
     Residue `2026-10-17-sample-parsers-called-without-their-sidecar`. The box writes
     `<base>RUNS.txt` beside a stream it blanked, and the parsers take those bytes as `opts.runsText`.
     A companion carries no sample rows, so the first-data-row night key cannot read one; its night is
     the night of the file it sits beside, which is what pairing by name says and nothing else can.
     The map is keyed by the companion's OWN filename and read once a corner's file is chosen, so a
     companion can never be paired with a stream the night did not select. */
  const COMPANIONS = new Map();
  const RUNS_NAME = /RUNS\.txt$/i;
  const companionOf = (file) => (file ? COMPANIONS.get(file.name.replace(/\.txt$/i, 'RUNS.txt')) || null : null);
  /* The seam file of a stream, by the same rule: `…_ECG.txt` has `…_ECGSEAMS.txt` beside it. */
  const SEAMS_NAME = /SEAMS\.txt$/i;
  const seamsOf = (file) => (file ? COMPANIONS.get(file.name.replace(/\.txt$/i, 'SEAMS.txt')) || null : null);

  /* TWO CAPTURE LAYOUTS, ONE RULE EACH. The phone app (Polar Sensor Logger / the O2Ring app) writes
     `Polar_H10_<id>_YYYYMMDD_HHMMSS_<KIND>.txt`, `Polar_Sense_…`, `O2Ring…_<14 digits>.csv`; the capture
     host writes the SAME bytes as `Polar_H10_<id>_YYYYMMDDHHMMSS_<KIND>.txt` (one 14-digit run, no
     separator), `Polar_VeritySense_…`, and `Wellue_O2Ring-S_<serial>_YYYYMMDDHHMMSS_SPO2.csv`. Until
     2026-09-20 only the first set matched, so a box night — every input on disk — indexed as "0 nights
     from 26 files" (RESIDUE 2026-09-20-tool-classifiers-phone-names). The stamp is `(\d{8})_?(\d{6})` so
     each role has ONE pattern rather than a phone copy and a box copy that drift; the O2Ring's box
     `_SPO2.csv` IS the 'o2' role. Gated by capture-host `test_the_tool_classifiers_accept_box_filenames`,
     which reads these literals and runs the box's real filenames through them. */
  function classify(file) {
    const n = file.name;
    let mo;
    if ((mo = n.match(/^(?:O2Ring.*|Wellue_O2Ring-S_[0-9A-Za-z]+)_(\d{14})(?:_SPO2)?\.csv$/i))) return { role: 'o2', stamp: mo[1] };
    if ((mo = n.match(/^Polar_H10_[0-9A-Za-zx]+_(\d{8})_?(\d{6})_([A-Z]+)\.txt$/i))) return mo[3].toUpperCase() === 'HR' ? { role: 'h10', stamp: mo[1] + mo[2] } : null;
    if ((mo = n.match(/^Polar_(?:Sense|VeritySense)_[0-9A-Za-zx]+_(\d{8})_?(\d{6})_([A-Z]+)\.txt$/i))) {
      const k = mo[3].toUpperCase(),
        role = k === 'PPG' ? 'verityPPG' : k === 'PPI' ? 'verityPPI' : k === 'HR' ? 'verityHR' : null;
      return role ? { role, stamp: mo[1] + mo[2] } : null;
    }
    return null;
  }
  // sessions starting before noon fold into the PREVIOUS evening's night (floating civil time)
  function nightKeyOf(stamp) {
    /* §2.7 — one refusal for the WHOLE stamp, before any field is read. `stampMs` range-checks all
       six components, so a key this function returns and the instant `stampMs` returns can never
       disagree about whether the stamp was real. §∅: an impossible stamp is null, never a date. */
    if (stampMs(stamp) == null) return null;
    const Y = +stamp.slice(0, 4),
      M = +stamp.slice(4, 6),
      D = +stamp.slice(6, 8),
      h = +stamp.slice(8, 10);
    let ms = Date.UTC(Y, M - 1, D);
    if (h < 12) ms -= 86400000;
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  /* THE NIGHT A FILE BELONGS TO COMES FROM ITS FIRST DATA ROW, NOT ITS NAME.
     The 14-digit stamp in the name is written when the capture host OPENS the session, before the
     connect; the first data row is written when the recording actually started.
     Population for every figure below: the canonical corpus `/srv/data/tepna-corpus`, read
     2026-10-20. Its 62,706 entries carry 28,958 DISTINCT recordings — 63 % of the tree is a
     symlink to the NAS cold tier, and each file is also staged into several view directories, so
     a walk that neither follows links nor dedupes by recording reads a different corpus.
     This classifier accepts 6,698 of them; 5,900 carry a parseable
     row stamp and 798 do not. Median name-to-row error 5.0 s, 51 files over 5 min, worst 18.71 h,
     and 8 cross the noon fold below, so the name alone indexed them one night early.
     The night COUNT is identical either way — 155 nights, 123 eligible — and 11 of the 155 still
     change at least one chosen corner file, because `resolveTriple` picks the file nearest the
     anchor. A population delta would have called this a no-op; count what the tool CHOOSES.
     The reader below is the one `sensor-trio-night.js` carries (#3746), ported verbatim so the three
     trio pages bucket one corpus the same way; `tests/dex-tests.js` slices it out of each page source
     and executes all three copies against the same table.
     A file whose rows carry no stamp keeps the filename key and the ingest note says how many did,
     because a fallback nobody can see is the defect this replaces (§∅). */
  const ROW_SCAN_BYTES = 65536,
    ROW_SCAN_LINES = 400;
  // §2.7: Date.UTC rolls bad components onto a wrong instant, so every field is range-checked first
  /* §2.7 in `_ckMk`'s own order: the DATE round-trip, then the ISO end-of-day escape, then the TIME
     range. The order is load-bearing twice over. A bare `h > 23` guard rejects ISO-8601 `24:00:00`,
     which the Clock Contract names as the one legitimate overflow — so the escape must sit above the
     range check. And the round-trip cannot stand in for the range check: minute 99 rolls the HOUR and
     leaves the date alone, so `getUTCDate()` still matches and only the explicit bound refuses it. */
  function _mkTMs(Y, M, D, h, mi, se, ms) {
    se = se || 0;
    ms = ms || 0;
    const day0 = Date.UTC(Y, M - 1, D),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== Y || dd.getUTCMonth() !== M - 1 || dd.getUTCDate() !== D) return null;
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(Y, M - 1, D, h, mi, se, ms);
  }
  const _ISO_ROW = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/,
    _RING_ROW = /(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/;
  /* The ring's CSV writes `HH:MM:SS DD/MM/YYYY` and the same vendor also ships MM/DD/YYYY, so §3
     applies: a scanned row whose first date field exceeds 12 locks the order, and an all-ambiguous
     scan takes the contract's DMY default. Never `new Date(str)`.

     Lifted out of `_rowTMs` into its own scan so that `bpmMap`, up at the O2Ring CSV, reaches the
     SAME decision from the same rule — the two ring parsers in this file used to disagree about
     one vendor format, one scanning for the lock and the other hard-coding DMY. `_rowTMs` hands it
     a 400-line head; `bpmMap` already holds every line, so it hands it all of them. */
  function _dmyLock(lines) {
    for (let i = 0; i < lines.length; i++) {
      const m = _RING_ROW.exec(lines[i]);
      if (!m) continue;
      if (+m[4] > 12) return true;
      if (+m[5] > 12) return false;
    }
    return true;
  }
  function _rowTMs(text) {
    const lines = text.split(/\r?\n/, ROW_SCAN_LINES);
    const dmy = _dmyLock(lines);
    let ringFirst = null;
    for (let i = 0; i < lines.length; i++) {
      const m = _RING_ROW.exec(lines[i]);
      if (m) {
        ringFirst = m;
        break;
      }
    }
    for (let i = 0; i < lines.length; i++) {
      const iso = _ISO_ROW.exec(lines[i]);
      if (iso) {
        const t = _mkTMs(+iso[1], +iso[2], +iso[3], +iso[4], +iso[5], +iso[6], +(iso[7] || 0));
        if (t != null) return t;
      }
    }
    if (ringFirst) {
      const D = dmy ? +ringFirst[4] : +ringFirst[5],
        M = dmy ? +ringFirst[5] : +ringFirst[4];
      return _mkTMs(+ringFirst[6], M, D, +ringFirst[1], +ringFirst[2], +ringFirst[3], 0);
    }
    return null;
  }
  async function firstRowTMs(file) {
    try {
      const blob = file.slice(0, ROW_SCAN_BYTES);
      const text = typeof blob.text === 'function' ? await blob.text() : null;
      return text == null ? null : _rowTMs(text);
    } catch (_e) {
      return null;
    }
  }
  // the same noon fold as nightKeyOf, over an instant instead of a 14-digit filename stamp
  function nightKeyOfMs(tMs) {
    const d = new Date(tMs);
    let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (d.getUTCHours() < 12) ms -= 86400000;
    const b = new Date(ms);
    return b.getUTCFullYear() + '-' + String(b.getUTCMonth() + 1).padStart(2, '0') + '-' + String(b.getUTCDate()).padStart(2, '0');
  }
  function hashStr(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  /* §2.7 — THE FILENAME STAMP GOES THROUGH THE SAME `_mkTMs` THE ROW PARSER ALREADY USES. The bare
     `Date.UTC` that stood here rolled an impossible stamp onto a real instant: measured on this
     shape, `20261332999999` reached 2027-02-05, `20260230000000` reached 2026-03-02 and
     `99999999999999` reached year 10007. This value is the key `resolveTriple` picks a companion by,
     so a fabricated instant mis-picks a file rather than declining to pick one. The validator sat in
     this file already and the parser beside it never called it, which is the whole defect.
     The length test is the §∅ leg: a short stamp would read its missing fields as zero. */
  function stampMs(s) {
    const t = String(s == null ? '' : s);
    if (!/^\d{14}$/.test(t)) return null;
    return _mkTMs(+t.slice(0, 4), +t.slice(4, 6), +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12), +t.slice(12, 14), 0);
  }
  // pick the trio sessions that are CONTEMPORANEOUS (same sleep session), anchored on the
  // O2Ring start — max-size-per-role independently could pair an evening H10 with a 3am
  // Verity fragment on the same night → near-zero overlap → false skip.
  function resolveTriple(nt) {
    const C = nt.cand || {},
      largest = (a) => (a && a.length ? a.reduce((b, x) => (x.size > b.size ? x : b)) : null);
    const o2 = largest(C.o2);
    nt.o2 = o2 ? o2.file : null;
    nt.startMs = o2 ? o2.ms : null;
    const nearest = (a) => {
      if (!a || !a.length) return null;
      if (nt.startMs == null) return largest(a);
      return a.reduce((b, x) => (Math.abs(x.ms - nt.startMs) < Math.abs(b.ms - nt.startMs) ? x : b));
    };
    const h = nearest(C.h10),
      vppg = nearest(C.verityPPG),
      vppi = nearest(C.verityPPI),
      vhr = nearest(C.verityHR);
    nt.h10 = h ? h.file : null;
    nt.verityPPG = vppg ? vppg.file : null;
    nt.verityPPI = vppi ? vppi.file : null;
    nt.verityHR = vhr ? vhr.file : null;
    nt.o2ppgRuns = companionOf(nt.o2ppg);
    nt.o2ppgSeams = seamsOf(nt.o2ppg);
    nt.h10ecgRuns = companionOf(nt.h10ecg);
    nt.h10ecgSeams = seamsOf(nt.h10ecg);
    nt.verityPPGRuns = companionOf(nt.verityPPG);
    nt.verityPPGSeams = seamsOf(nt.verityPPG);
  }
  async function ingestFiles(list) {
    let keyedByName = 0,
      impossibleStamp = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      /* The validity companion comes first: `classify` gives it no role, so a role test above this
         line drops each one and the corner reads as fully valid (∅). */
      if (RUNS_NAME.test(f.name) || SEAMS_NAME.test(f.name)) {
        COMPANIONS.set(f.name, f);
        continue;
      }
      const c = classify(f);
      if (!c) continue;
      const rowMs = await firstRowTMs(f);
      if (rowMs == null) keyedByName++;
      /* §∅ — a file whose NAME carries an impossible stamp and whose ROWS carry none is not indexed,
         and the note below says how many were dropped. Bucketing it under a rolled date would file a
         real capture on a night it never happened, which is worse than leaving it out loudly. */
      const nk = rowMs == null ? nightKeyOf(c.stamp) : nightKeyOfMs(rowMs);
      if (nk == null) {
        impossibleStamp++;
        continue;
      }
      const nt = NIGHTS[nk] || (NIGHTS[nk] = { key: nk, cand: {} });
      (nt.cand[c.role] || (nt.cand[c.role] = [])).push({
        file: f,
        ms: rowMs == null ? stampMs(c.stamp) : rowMs,
        stampSource: rowMs == null ? 'filename' : 'first-row',
        size: f.size
      });
    }
    Object.keys(NIGHTS).forEach((k) => resolveTriple(NIGHTS[k]));
    renderNightTable();
    setRealStatus(
      Object.keys(NIGHTS).length +
        ' nights indexed from ' +
        list.length +
        ' files' +
        (keyedByName ? ' · ' + keyedByName + ' keyed by filename (no row stamp)' : '') +
        (impossibleStamp ? ' · ' + impossibleStamp + ' not indexed (impossible filename stamp)' : '')
    );
  }
  const eligible = (nt) => !!(nt.o2 && nt.h10 && (nt.verityPPG || nt.verityPPI || nt.verityHR));
  const verSrc = (nt) => (nt.verityPPG ? 'PPG' : nt.verityPPI ? 'PPI' : nt.verityHR ? 'HR' : '—');
  function renderNightTable() {
    const tb = $('nightTbl') && $('nightTbl').querySelector('tbody');
    if (!tb) return;
    tb.innerHTML = '';
    const keys = Object.keys(NIGHTS).sort();
    let elig = 0;
    keys.forEach((k) => {
      const nt = NIGHTS[k],
        ok = eligible(nt);
      if (ok) elig++;
      const tr = document.createElement('tr');
      tr.innerHTML =
        `<td><input type="checkbox" class="nchk" data-k="${k}"${ok ? ' checked' : ' disabled'}></td>` +
        `<td class="mono">${k}</td>` +
        `<td class="num">${nt.o2 ? '●' : '<span style="color:#FF6B7A">·</span>'}</td>` +
        `<td class="num">${nt.h10 ? '●' : '<span style="color:#FF6B7A">·</span>'}</td>` +
        `<td class="num">${verSrc(nt)}</td>` +
        `<td class="mono" id="nres-${k}" style="color:#6f8096">${ok ? 'ready' : 'ineligible'}</td>`;
      tb.appendChild(tr);
    });
    const tag = $('nightTag');
    if (tag) tag.textContent = keys.length + ' nights · ' + elig + ' eligible';
    const pb = $('procBtn');
    if (pb) pb.disabled = elig === 0;
  }
  const setRealStatus = (t) => {
    const e = $('realStatus');
    if (e) e.textContent = t;
  };
  async function processSelected() {
    const boxes = [].slice.call(document.querySelectorAll('.nchk:checked'));
    const sel = boxes.map((b) => NIGHTS[b.getAttribute('data-k')]).filter((nt) => nt && eligible(nt));
    if (!sel.length) {
      setRealStatus('no eligible night selected');
      return;
    }
    $('procBtn').disabled = true;
    setRealStatus('booting workers…');
    const bar = $('realBar');
    if (bar) bar.style.display = 'block';
    const setBar = (frac, txt) => {
      const fl = $('realFill');
      if (fl) fl.style.width = Math.round(frac * 100) + '%';
      const et = $('realEta');
      if (et) et.textContent = txt;
    };
    setBar(0, 'estimating…');
    _progHook = (mm) => {
      const rc = $('nres-' + mm.label);
      if (rc) {
        rc.textContent = mm.phase + '…';
        rc.style.color = '#58A6FF';
      }
      const ph = $('realPhase');
      if (ph) ph.textContent = mm.label + ' · ' + mm.phase;
    };
    const K = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
    if (!pool.length) await bootPool(K);
    const rdy = pool.filter((r) => r.ready);
    if (!rdy.length) {
      setRealStatus('no worker realms available');
      $('procBtn').disabled = false;
      return;
    }
    const results = [];
    let qi = 0,
      doneN = 0;
    const total = sel.length;
    const t0 = performance.now();
    const weight = (nt) => (nt.verityPPG && nt.verityPPG.size) || (nt.verityPPI && nt.verityPPI.size) || (nt.verityHR && nt.verityHR.size) || 5e6;
    const bytesTotal = sel.reduce((s, nt) => s + weight(nt), 0);
    let bytesDone = 0;
    async function lane(rec) {
      while (true) {
        const nt = sel[qi++];
        if (!nt) return;
        const rc = $('nres-' + nt.key);
        if (rc) {
          rc.textContent = 'processing…';
          rc.style.color = '#58A6FF';
        }
        const r = await runJob(rec, {
          kind: 'realNight',
          timeoutMs: 1200000,
          label: nt.key,
          seed: hashStr(nt.key),
          files: {
            o2: nt.o2,
            h10: nt.h10,
            verityPPG: nt.verityPPG || null,
            verityPPI: nt.verityPPI || null,
            verityHR: nt.verityHR || null,
            o2ppgRuns: nt.o2ppgRuns || null,
            o2ppgSeams: nt.o2ppgSeams || null,
            h10ecgRuns: nt.h10ecgRuns || null,
            h10ecgSeams: nt.h10ecgSeams || null,
            verityPPGRuns: nt.verityPPGRuns || null,
            verityPPGSeams: nt.verityPPGSeams || null
          }
        });
        doneN++;
        bytesDone += weight(nt);
        {
          const el = (performance.now() - t0) / 1000;
          const frac = bytesTotal > 0 ? bytesDone / bytesTotal : doneN / total;
          const eta = fmtETA(bytesDone > 0 ? (el * (bytesTotal - bytesDone)) / bytesDone : NaN);
          setBar(frac, doneN < total ? '~' + eta + ' left · ' + doneN + '/' + total + ' nights' : 'finishing…');
        }
        const res = (r && r.real) || { skip: true, reason: (r && r.error) || 'no result' };
        res.label = nt.key;
        results.push(res);
        if (rc) {
          if (res.skip) {
            rc.textContent = 'skip: ' + res.reason;
            rc.style.color = '#FF6B7A';
          } else {
            rc.textContent =
              'σ ' + f2(res.sigma.o2) + ' / ' + f2(res.sigma.h10) + ' / ' + f2(res.sigma.verity) + (res.neg ? ' ⚠neg' : '') + (res.h10Unreliable ? ' ⚠H10-lead' : '') + ' · ' + res.source;
            rc.style.color = '#39D98A';
          }
        }
        setRealStatus('processed ' + doneN + '/' + total + ' nights · ' + ((performance.now() - t0) / 1000).toFixed(0) + 's');
      }
    }
    await Promise.all(rdy.map(lane));
    results.sort((a, b) => (a.label < b.label ? -1 : 1));
    RESULT.real = results.map(realRowOf);
    const band = RESULT.dynamic || { dev: { o2: {}, h10: {}, verity: {} } };
    try {
      drawReal($('realCanvas'), band, RESULT.real);
    } catch {}
    try {
      fillRealTbl();
    } catch {}
    const solved = RESULT.real.filter((w) => !w.skip).length;
    const hn = $('hRealN');
    if (hn) hn.textContent = solved;
    setRealStatus('done · ' + solved + '/' + total + ' nights solved · ' + ((performance.now() - t0) / 1000).toFixed(0) + 's · ' + rdy.length + '× workers');
    setBar(1, 'done');
    const _ph = $('realPhase');
    if (_ph) _ph.textContent = 'done';
    _progHook = null;
    $('procBtn').disabled = false;
    ['dlStats', 'dlCsv', 'dlFig3'].forEach((id) => {
      const e = $(id);
      if (e) e.disabled = false;
    });
  }
  // recursive folder drag-drop (webkitGetAsEntry) → flat File[]
  function collectEntries(items) {
    const files = [],
      top = [];
    function walk(entry) {
      return new Promise((res) => {
        if (!entry) return res();
        if (entry.isFile) {
          entry.file(
            (f) => {
              files.push(f);
              res();
            },
            () => res()
          );
        } else if (entry.isDirectory) {
          const rd = entry.createReader();
          let all = [];
          (function batch() {
            rd.readEntries(
              (ents) => {
                if (!ents.length) {
                  Promise.all(all.map(walk)).then(() => res());
                  return;
                }
                all = all.concat(ents);
                batch();
              },
              () => res()
            );
          })();
        } else res();
      });
    }
    for (let i = 0; i < items.length; i++) {
      const en = items[i].webkitGetAsEntry && items[i].webkitGetAsEntry();
      if (en) top.push(walk(en));
    }
    return Promise.all(top).then(() => files);
  }

  window.addEventListener('DOMContentLoaded', () => {
    $('runBtn').addEventListener('click', () =>
      runOrResume().catch((e) => {
        console.error(e);
        abortRun();
        setStatus('idle', 'error: ' + e.message);
      })
    );
    if ($('cancel'))
      $('cancel').addEventListener('click', () => {
        CANCEL = true;
        stopPool();
        setStatus('idle', 'cancelling…');
      });
    if ($('trials')) $('trials').addEventListener('input', updEta);
    if ($('winSec')) $('winSec').addEventListener('input', updEta);
    $('dlFig1').addEventListener('click', () => exportFig('curveCanvas', 'sensor-trio-power-curves.png'));
    $('dlFig2').addEventListener('click', () => exportFig('regimeCanvas', 'sensor-trio-power-regime.png'));
    $('dlFig3').addEventListener('click', () => exportFig('realCanvas', 'sensor-trio-power-real.png'));
    $('dlStats').addEventListener('click', exportStats);
    $('dlCsv').addEventListener('click', exportCsv);
    try {
      updEta();
    } catch {}
    try {
      window.__trioTryResume();
    } catch {}
    // folder-ingestion wiring (real-data arm)
    const fi = $('folderInput'),
      xi = $('fileInput'),
      dz = $('dropzone');
    if (fi) fi.addEventListener('change', (e) => void ingestFiles(e.target.files));
    if (xi) xi.addEventListener('change', (e) => void ingestFiles(e.target.files));
    if (dz) {
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.style.borderColor = 'rgba(88,166,255,.6)';
      });
      dz.addEventListener('dragleave', () => {
        dz.style.borderColor = 'rgba(255,255,255,.18)';
      });
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.style.borderColor = 'rgba(255,255,255,.18)';
        const dt = e.dataTransfer;
        if (dt && dt.items && dt.items.length && dt.items[0].webkitGetAsEntry) {
          setRealStatus('reading folder…');
          void collectEntries(dt.items).then(ingestFiles);
        } else if (dt && dt.files) void ingestFiles(dt.files);
      });
    }
    if ($('procBtn'))
      $('procBtn').addEventListener('click', () =>
        processSelected().catch((err) => {
          console.error(err);
          setRealStatus('error: ' + err.message);
          $('procBtn').disabled = false;
        })
      );
    ['curveCanvas', 'regimeCanvas', 'negCanvas', 'durCanvas'].forEach((id) => drawPlaceholder(id, 'Run the power simulation (button above) to populate'));
    drawPlaceholder('realCanvas', 'Process a folder below — or run the sim — to populate Figure 3');
  });
})();
