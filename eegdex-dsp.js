/*
 * eegdex-dsp.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * EEGDex — the staging engine. `window.EEGDSP`.
 *
 * ── SCOPE, AND WHY IT IS NARROWER THAN `EEGDEX-BUILD-BRIEF.md` ────────────────────────────────
 * That brief is PARKED by owner decision (2026-08-04, re-verified 2026-09-02) on one stated
 * precondition: "No EEG corpus exists to build against." That precondition is now PARTLY false and
 * the split decides what may be built:
 *
 *   · the ANALYSIS ENGINE — band powers, a 30 s hypnogram, sleep architecture — has a corpus now.
 *     SHHS1 carries EEG on 100 % of 5136 records WITH expert 30 s staging. EEG is EEG; a band-power
 *     stager does not care which amplifier produced the volts.
 *   · the MUSE FRONT END — `parseMindMonitor`, the TP9/AF7/AF8/TP10 montage, the HSI contact metric —
 *     still has zero files. The park stands for those and nothing here implements them.
 *
 * So this file is the engine only, and it takes SAMPLES rather than a vendor file. A parser is a
 * per-device concern; the staging is not, and conflating them is what would have made this
 * unbuildable for want of a headband.
 *
 * ── WHAT STAGING FROM ONE EEG CHANNEL CAN AND CANNOT DO ──────────────────────────────────────
 * THE STAGER IS ONE FITTED NET, a file of schema `tepna.stage-net/1`, and it is the only stager
 * this node has (owner order 2026-12-10, `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md` unit KL-4b).
 * Two stagers stood here before it, and both are GONE. Neither is parked and neither is behind a
 * switch.
 *   - The band-power rule set left on 2026-11-25 (board #8966). On the owner's own night it read a
 *     sleep efficiency of 100 %, which is a stager reporting a night nobody slept.
 *   - The fitted polynomial of `tepna.stage-formula/1` left on 2026-12-10. `stageSeries` refuses a
 *     file of that schema by name.
 *
 * The code holds the arithmetic; every number lives in a model FILE. A better model later is a new
 * file and no new code. The page carries one built-in model, and a net file in the drop replaces
 * it for that night. `stageSeries` reads the `schema` field INSIDE the file the caller handed in.
 *
 * THE NET NEEDS A WHOLE NIGHT. It reads the night in both directions, so it refuses an import
 * under 160 epochs by name. The one-pass formula had no such floor, so a recording under 80
 * minutes is no longer staged, and each of its epochs names the refusal.
 *
 * ⚠️ FOUR CLASSES, and they are the fit's own: `wake`, `light`, `deep` and `REM`. `light` is NOT N1
 * and NOT N2. The fit named one light-sleep class, so a consumer that reads `light` as either AASM
 * stage claims a split nobody fitted.
 *
 * THE HUMAN CEILING IS THE POINT, and it is measurable rather than rhetorical. Arnal et al. (2020),
 * "The Dreem Headband compared to polysomnography…", SLEEP 43(11) zsaa097,
 * doi:10.1093/sleep/zsaa097 — 25 subjects scored simultaneously by a headband and by PSG: the device
 * reached 83.5 ± 6.4 % accuracy (F1 83.8 ± 6.3) while FIVE HUMAN EXPERTS scoring the same records
 * averaged 86.4 ± 8.0 % (F1 86.3 ± 7.4). Experts agree with each other to about 86 %; that is the
 * band any stager is competing inside.
 * ⚠️ Arnal reports ACCURACY and F1, NOT kappa. A kappa figure from elsewhere does not share that
 * scale, and quoting one for the other is the unit error this file refuses.
 * The programme that makes "expert agreement" a defined quantity rather than an impression is the
 * AASM Inter-scorer Reliability programme — Rosenberg & Van Hout (2013), "The American Academy of
 * Sleep Medicine Inter-scorer Reliability Program: Sleep Stage Scoring", J Clin Sleep Med 9(1),
 * doi:10.5664/jcsm.2350. Cited for the benchmark's IDENTITY only: its agreement figures are not
 * quoted here because they were not verifiable at author time.
 *
 * ⚠️ THIS NODE PUBLISHES NO AGREEMENT FIGURE OF ITS OWN. The model file's blind read lives on the
 * board, and every number the staged series produces is graded `experimental` until a blind read
 * says more. A frontal derivation recognises deep sleep less well than a central one, the fit used
 * sleep-lab derivations and a small number of forehead recordings, and the stager scores AFTER the
 * night rather than during it.
 *
 * ⚠️ And it is scored at 30 s, matching the AASM grid the experts scored on. `ECGDex`'s stager emits
 * FIVE-MINUTE epochs, and comparing those to a 30 s reference cost a real measurement earlier: each
 * detector window spanned ten expert epochs and the join had to take a modal label. Here the grids
 * are identical by construction, so no aggregation stands between the detector and the truth.
 *
 * §∅ THROUGHOUT: an epoch whose signal is absent, flat or saturated yields `stage: null` and a
 * named reason, never a default of `wake`. Wake is the majority class in a clipped or disconnected
 * stretch, so defaulting to it would score WELL while measuring nothing — the exact failure that
 * makes a blind instrument read as a working one. The fit refuses on its own account too: an epoch
 * missing half its inputs reads `null` with `under-half-measured`.
 */

/* ── NSRR DATA ACKNOWLEDGEMENT (data access and use agreement §11, §16) ───────────────────────
   Where this file names an SHHS-measured number: the Sleep Heart Health Study data were obtained
   through the National Sleep Research Resource (NSRR) under its data access and use agreement.
   Publications and presentations of those numbers carry the line
   "NSRR R24 HL114473: NHLBI National Sleep Research Resource" and cite the SHHS references listed
   on its NSRR page. Results of the analysis may be published; no part or excerpt of the Data
   appears here.
     · Quan SF, Howard BV, Iber C, et al. The Sleep Heart Health Study: design, rationale, and
       methods. Sleep. 1997;20(12):1077–85. doi:10.1093/sleep/20.12.1077
     · Zhang GQ, Cui L, Mueller R, et al. The National Sleep Research Resource: towards a sleep
       data commons. J Am Med Inform Assoc. 2018;25(10):1351–1358. doi:10.1093/jamia/ocy064
   Clause source: the signed agreement, §11 and §16. Cohort page: `docs/SHHS-COHORT-REFERENCE.md`. */
(function (global) {
  'use strict';

  var VERSION = 'eegdex-dsp/0.1';

  /* AASM-conventional bands. `sigma` is the spindle band and is kept separate from beta because it
     is the one that discriminates N2 — folding it into beta is what makes a stager unable to find
     N2 at all. */
  var BANDS = {
    delta: [0.5, 4],
    theta: [4, 8],
    alpha: [8, 12],
    sigma: [12, 16],
    beta: [16, 30]
  };
  var EPOCH_SEC = 30;

  /* ── FFT (iterative radix-2) ───────────────────────────────────────────────
     A 30 s epoch at 125 Hz is 3750 samples; padded to 4096 the bin width is fs/4096 ≈ 0.031 Hz,
     ample for band edges at 0.5 Hz. Written out rather than pulled in because the suite ships no
     runtime dependencies and must not start. */
  function fft(re, im) {
    var n = re.length,
      i,
      j = 0,
      k,
      m,
      t;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (m = 2; m <= n; m <<= 1) {
      var ang = (-2 * Math.PI) / m,
        wr = Math.cos(ang),
        wi = Math.sin(ang);
      for (i = 0; i < n; i += m) {
        var cr = 1,
          ci = 0;
        for (k = 0; k < m / 2; k++) {
          var ur = re[i + k],
            ui = im[i + k];
          var vr = re[i + k + m / 2] * cr - im[i + k + m / 2] * ci;
          var vi = re[i + k + m / 2] * ci + im[i + k + m / 2] * cr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + m / 2] = ur - vr;
          im[i + k + m / 2] = ui - vi;
          var ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = ncr;
        }
      }
    }
  }

  function nextPow2(n) {
    var p = 1;
    while (p < n) p <<= 1;
    return p;
  }

  /* Band powers of one epoch. Hann-windowed periodogram; returns null when the epoch cannot carry a
     spectrum rather than a spectrum of zeros. */
  /* The analysis ceiling, in Hz. Every power this engine sums stops here, so every share and every
     spectral edge is a share of the band 0 to this number and nothing wider. */
  var SEF_CEIL_HZ = 45;
  /* THE BAND-COVER FLOOR (Tern batch 52 C2). The five bands stop at 30 Hz and `tot` runs to
     `SEF_CEIL_HZ`, so power between 30 and 45 Hz enters `tot` and no band. An epoch of pure 40 Hz
     pickup then gave five shares near 1e-15, published as five measured 0.0 % with `reason: null`.
     The floor is the published precision: a band cover under 0.05 % rounds every share to 0.0 %, so
     such an epoch holds no band power to share out and it gives no shares. It is a rounding bound,
     not a tuned constant. */
  var BAND_COVER_FLOOR = 0.0005;

  /* ── ONE RUN DEFINITION FOR THE EPOCH AND THE CENSUS (Tern batch 52 C1 + C3, EG-2) ──────────
     The two limits are stated and argued beside `eegQualityCensus` below. They live here because
     `epochBands` and `epochAbsence` read them too. Before EG-2 an epoch refused only when all of
     its samples were bit-identical, while the census counted a run of half a second. Fifteen
     seconds of a disconnected electrode inside one epoch therefore read as a flat run in the table
     and as a scored stage in the walk, and its step edge lifted the sigma share from 0.1 % to 32 %.
     `runCensus` is now the one counter. A counted flat or rail run inside an epoch puts a step edge
     into its spectrum. That is a discontinuity, so the epoch refuses under the owner ruling of
     2026-09-17. A constant stretch shorter than the limit is not a run: it stays signal, and the
     epoch row carries `flatShare` so a reader sees the share the counted runs held. */
  var EEG_FLAT_RUN_SEC = 0.5;
  var EEG_RAIL_RUN_SEC = 0.1;
  /* The EDF reader keeps samples as float32, and a header bound is a double. The two can differ in the
     seventh digit, so a comparison with a bound allows this relative rounding. */
  var RAIL_ROUND = 1e-6;
  /* ONE COUNT (Tern batch 138 F1, EG-5). An electrode that keeps its least significant bit writes
     samples that differ by one count, so an exact-equality test counted no run and a dead epoch
     staged `wake`. The count is the record's own smallest non-zero step between two finite
     neighbours: an EDF road stores integers times one scale, and the Muse road stores raw counts,
     so that step is the quantum on both roads with nothing declared. A run is a stretch whose
     spread stays within one count either side of a centre (max − min ≤ 2 counts). The limit in the
     code is `FLAT_SPAN_COUNTS`, 2.5 counts: float32 rounding makes the smallest step a little less
     than one true count, so three true levels spread over a little more than twice that step. The
     limit is between two counts and three, so it admits three levels and never four. A spread, not a
     chain of neighbours: a chain admits a 1-count-per-sample ramp, which is signal. A rail run is
     a sample within one count of the declared bound. A constant record has no step, so its count
     is 0 and the test is exact equality.

     AT THE BOUND, NEVER PAST IT (residue 2026-12-18-eegdex-msl-nights-mostly-unscored). A clipped
     sample stops at the bound. A sample past the bound shows that the bound did not limit it, so it is
     signal. `railRangeOf` below decides which bound is the rail of the channel. */
  var FLAT_SPAN_COUNTS = 2.5;
  var _countCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function countOf(sig) {
    if (!sig || typeof sig !== 'object') return 0;
    if (_countCache && _countCache.has(sig)) return _countCache.get(sig);
    var q = Infinity,
      i;
    for (i = 1; i < sig.length; i++) {
      var a = sig[i - 1],
        b = sig[i];
      if (!isFinite(a) || !isFinite(b)) continue;
      var d = Math.abs(b - a);
      if (d > 0 && d < q) q = d;
    }
    if (!isFinite(q)) q = 0;
    if (_countCache) _countCache.set(sig, q);
    return q;
  }
  /* `ranges`, when given, collects every COUNTED FLAT run as `{ from, to, kind }` clamped to the
     window, so a caller that must know WHERE a run sits reads it from the one counter rather than
     deriving a second definition of a run (EG-6). The parameter is last and optional: a caller that
     only needs the tallies is unchanged, and a run counted at its full length across the window edge
     contributes only the samples inside the window, exactly as the tallies do. A RAIL RUN IS NOT
     COLLECTED, because the one caller is not given the declared bounds a rail run is read against,
     and a branch no caller reaches is a branch no test can kill. */
  function runCensus(sig, from, to, fs, lo, hi, ranges) {
    var flatLimit = Math.max(2, Math.round(EEG_FLAT_RUN_SEC * fs)),
      railLimit = Math.max(1, Math.round(EEG_RAIL_RUN_SEC * fs)),
      railable = lo != null && hi != null && hi > lo;
    var finite = 0,
      flatSamples = 0,
      flatRuns = 0,
      railSamples = 0,
      railRuns = 0,
      run = 1,
      railRun = 0,
      q = countOf(sig),
      railTol = railable ? railTolOf(q, lo, hi) : 0,
      span = FLAT_SPAN_COUNTS * q,
      rMin = NaN,
      rMax = NaN,
      i;
    /* ONE RULE FOR A RUN THAT CROSSES A WINDOW EDGE, flat and rail alike (A2 of Tern batch 112, and
       Tern #26250). The FULL run must reach the limit. Then the window counts its own samples of the
       run when that inside part reaches the limit, and also when the outside part does not. So a 0.6 s
       run that an epoch edge divides into 0.3 s and 0.3 s refuses the two epochs, and one last sample
       of a flat epoch does not refuse the epoch behind it. The look-behind and the look-ahead stop at
       the limit, so a long run costs no more than one limit's worth of samples. */
    function crosses(inside, outside, limit) {
      return inside < limit && outside < limit && inside + outside >= limit;
    }
    function countFlat(a, b) {
      flatSamples += b - a;
      flatRuns++;
      if (ranges) ranges.push({ from: a, to: b, kind: 'flat' });
    }
    function atRail(v) {
      return railable && (Math.abs(v - lo) <= railTol || Math.abs(v - hi) <= railTol);
    }
    function countRail(n) {
      railSamples += n;
      railRuns++;
    }
    /* The samples from `i` on, in direction `d`, that keep the spread of the run in `rMin`..`rMax`. */
    function extend(i, d, stop, most) {
      var n = 0;
      for (; i !== stop && n < most && isFinite(sig[i]) && Math.max(rMax, sig[i]) - Math.min(rMin, sig[i]) <= span; i += d) {
        rMin = Math.min(rMin, sig[i]);
        rMax = Math.max(rMax, sig[i]);
        n++;
      }
      return n;
    }
    function railReach(i, d, stop) {
      var n = 0;
      for (; i !== stop && n < railLimit && atRail(sig[i]); i += d) n++;
      return n;
    }
    /* The run on the FIRST edge is measured alone, before the walk. The outside samples narrow the
       spread that the inside may use, so a walk that starts with them can split a run that reaches the
       limit inside the window. `head` is the inside part of the run that crosses the edge. */
    var lead = 0,
      head = 0;
    if (from < to && isFinite(sig[from])) {
      rMin = rMax = sig[from];
      lead = extend(from - 1, -1, -1, flatLimit);
      if (lead) head = 1 + extend(from + 1, 1, to, flatLimit);
    }
    for (i = from; i < to; i++) {
      var v = sig[i],
        ok = isFinite(v);
      if (ok) finite++;
      if (i > from && ok && isFinite(sig[i - 1]) && Math.max(rMax, v) - Math.min(rMin, v) <= span) {
        run++;
        rMin = Math.min(rMin, v);
        rMax = Math.max(rMax, v);
      } else {
        if (run >= flatLimit) countFlat(i - run, i);
        else if (i > from && i - run === from && crosses(head, lead, flatLimit)) countFlat(from, from + head);
        run = 1;
        rMin = rMax = ok ? v : NaN; // at `from` too: the walk does not keep the outside samples
      }
      if (atRail(v)) railRun++;
      else {
        if (railRun >= railLimit || (railRun && i - railRun === from && crosses(railRun, railReach(from - 1, -1, -1), railLimit))) countRail(railRun);
        railRun = 0;
      }
    }
    if (from < to) {
      if (run >= flatLimit) countFlat(to - run, to);
      else if (isFinite(sig[to - 1]) && crosses(run, extend(to, 1, sig.length, flatLimit), flatLimit)) countFlat(to - run, to);
      if (railRun >= railLimit || (railRun && crosses(railRun, railReach(to, 1, sig.length), railLimit))) countRail(railRun);
    }
    return { n: to - from, finite: finite, flatSamples: flatSamples, flatRuns: flatRuns, railable: railable, railSamples: railSamples, railRuns: railRuns };
  }
  /* The declared range as `runCensus` reads it, or null when the road declared none. */
  function _rangeOf(lo, hi) {
    return typeof lo === 'number' && isFinite(lo) && typeof hi === 'number' && isFinite(hi) && hi > lo ? { lo: lo, hi: hi } : null;
  }
  /* WHICH BOUND IS THE RAIL OF THIS CHANNEL. A header declares a physical range, and two kinds of
     writer use that field. One gives the limit of the converter, and no sample goes past it. The other
     gives a scale only: one public set declares -50 to 50 µV over samples that reach 1758 µV. The
     samples answer the question. One sample more than a count past the bound proves that the bound is
     not a limit. The rail is then the end of the stored int16 sample (`storedMin`, `storedMax`), which
     no sample can pass, so a true clip there still counts. A road that gives no stored range keeps
     `lo` and `hi` null: no rail is known, and the census says so. The limit of 1.5 counts stands
     between one count and two, so float rounding cannot move a sample across it. */
  function railRangeOf(sig, frame) {
    var d = _rangeOf(frame.physMin, frame.physMax);
    if (!d || !sig) return null;
    var q = countOf(sig),
      slack = railTolOf(1.5 * q, d.lo, d.hi),
      past = 0;
    for (var i = 0; i < sig.length; i++) if (sig[i] < d.lo - slack || sig[i] > d.hi + slack) past++;
    if (!past) return { lo: d.lo, hi: d.hi, tol: railTolOf(q, d.lo, d.hi), basis: 'declared', declared: d, pastDeclared: 0 };
    var s = _rangeOf(frame.storedMin, frame.storedMax);
    return { lo: s ? s.lo : null, hi: s ? s.hi : null, tol: s ? railTolOf(q, s.lo, s.hi) : null, basis: s ? 'stored-full-scale' : 'declared-range-is-not-a-limit', declared: d, pastDeclared: past };
  }
  /* How far from its bound a rail sample can sit: one count, and the rounding of a float32. */
  function railTolOf(q, lo, hi) {
    return q + RAIL_ROUND * Math.max(Math.abs(lo), Math.abs(hi));
  }
  /* The two shares one epoch row carries. `railShare` is null when no rail is known, never 0. */
  function epochRunShares(sig, from, to, fs, range) {
    if (!sig || !(fs > 0) || !(to > from)) return { flatShare: null, railShare: null };
    var rc = runCensus(sig, from, to, fs, range ? range.lo : null, range ? range.hi : null);
    // EN-1 · over the finite samples the census examined, null when it examined none
    if (!(rc.finite > 0)) return { flatShare: null, railShare: null };
    return { flatShare: +(rc.flatSamples / rc.finite).toFixed(4), railShare: rc.railable ? +(rc.railSamples / rc.finite).toFixed(4) : null };
  }

  /* ∅ · WHICH SAMPLES A COUNTED RUN HOLDS, so a statistic can be taken over the signal and not over
     the run (EG-6, residue `2026-12-02-eegdex-a-zero-spindle-baseline-drops-the-epoch-uncounted`).
     A counted run is not signal: it is a flat or railed stretch at or over the limits stated with
     `EEG_FLAT_RUN_SEC` above. A rank statistic that averages one in is pulled toward the run's own
     value, and the run does not have to cover the window to move it — a 15 s flat span in a 30 s
     epoch lifted one unchanged burst's `peakRatio` 72.58 → 100.78, and a 20 s span removed the
     baseline altogether and lost the burst. The mask is indexed from `from`, and `null` means the
     window holds no counted run at all, so a clean window costs its caller one allocation and no
     scan. The run definition is `runCensus`'s and never a second one, and this reads FLAT runs only
     for the reason stated there. */
  function countedRunMask(sig, from, to, fs) {
    if (!sig || !(fs > 0) || !(to > from)) return null;
    var ranges = [];
    runCensus(sig, from, to, fs, null, null, ranges);
    if (!ranges.length) return null;
    var m = new Uint8Array(to - from),
      i,
      j;
    for (i = 0; i < ranges.length; i++) for (j = ranges[i].from; j < ranges[i].to; j++) m[j - from] = 1;
    return m;
  }

  /* MAINS TONE SHARE (residue row 2026-12-04-eegdex-an-open-input-with-line-noise-stages-as-sleep).
     An open lead neither rails nor holds a constant run, so the run census passes it, and the fit
     staged it. This reads the share of the epoch's variance that one sinusoid at a mains line
     holds. A Hann-windowed Goertzel sweep covers each line ±0.3 Hz in 0.1 Hz steps, because mains
     drifts. For one tone of amplitude A the peak gives A = 2|X|/Σw, and the share is (A²/2) over
     the windowed variance, so a pure tone reads 1 and broadband noise reads near 0. It is null when
     the rate cannot hold the line, never 0, and null when a sample is not finite. */
  var MAINS_LINES_HZ = [50, 60];
  var MAINS_REFUSE_SHARE = 0.5;
  function epochMainsShare(sig, from, to, fs) {
    var n = to - from;
    if (!sig || !(fs > 0) || n < fs * 5) return null;
    var lines = MAINS_LINES_HZ.filter(function (f0) {
      return fs > 2 * (f0 + 0.3);
    });
    if (!lines.length) return null;
    var mean = 0,
      i;
    for (i = from; i < to; i++) {
      if (!isFinite(sig[i])) return null;
      mean += sig[i];
    }
    mean /= n;
    var sw = 0,
      sw2 = 0,
      e = 0,
      xs = new Float64Array(n);
    for (i = 0; i < n; i++) {
      var w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
      xs[i] = (sig[from + i] - mean) * w;
      sw += w;
      sw2 += w * w;
      e += xs[i] * xs[i];
    }
    var variance = e / sw2;
    if (!(variance > 0)) return null;
    var best = 0;
    lines.forEach(function (f0) {
      for (var k = -3; k <= 3; k++) {
        var om = (2 * Math.PI * (f0 + k * 0.1)) / fs,
          c = 2 * Math.cos(om),
          s1 = 0,
          s2 = 0;
        for (var j = 0; j < n; j++) {
          var s0 = xs[j] + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        var pw = s1 * s1 + s2 * s2 - c * s1 * s2;
        var share = (2 * pw) / (sw * sw * variance);
        if (share > best) best = share;
      }
    });
    return +Math.min(1, best).toFixed(4);
  }

  function epochBands(sig, from, to, fs, opts) {
    var n = to - from;
    if (!(fs > 0) || n < fs * 5) return null; // under 5 s is not an epoch
    var N = nextPow2(n),
      re = new Float64Array(N),
      im = new Float64Array(N);
    var mean = 0,
      cnt = 0,
      i;
    for (i = from; i < to; i++) {
      var v = sig[i];
      if (!isFinite(v)) return null; // §∅: a hole is not a zero
      mean += v;
      cnt++;
    }
    if (!cnt) return null;
    mean /= cnt;
    var rng = opts && opts.range ? opts.range : null,
      rc = runCensus(sig, from, to, fs, rng ? rng.lo : null, rng ? rng.hi : null);
    if (rc.flatRuns || rc.railRuns) return null; // a counted run is a step edge, not a stage
    var sw2 = 0;
    for (i = 0; i < n; i++) {
      var w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1))); // Hann
      sw2 += w * w;
      re[i] = (sig[from + i] - mean) * w;
    }
    fft(re, im);
    /* THE POWER OF A BIN IS A VARIANCE (board #18989 F12): 2 for the side of the spectrum that is not summed,
       over the padded length and the power of the window. A 20 uV sine reads 200 uV2 at each sample rate.
       The divisor was N * N, which read 14 % to 18 % of that and changed with the padding. */
    var pScale = 2 / (N * sw2);
    var out = { delta: 0, theta: 0, alpha: 0, sigma: 0, beta: 0 },
      tot = 0;
    var half = N >> 1;
    /* ── THE OPT-IN 1 Hz BIN VECTOR (2026-11-15) ───────────────────────────────────────────────
       The SEF comment below states that this function holds no array per epoch, and that stays the
       default. A caller drawing a spectrogram needs one, so `opts.bins` turns it on and nothing
       else does. The cost is 45 numbers an epoch, so 43 200 over an 8 h night at 30 s epochs, and
       the renderer holds them for as long as the night stays open. Bin `i` carries the power in
       [i, i+1) Hz, so the vector stops at the same `SEF_CEIL_HZ` as `tot` and as every share. */
    var bins = opts && opts.bins ? new Array(SEF_CEIL_HZ) : null,
      bi = 0;
    if (bins) {
      for (bi = 0; bi < SEF_CEIL_HZ; bi++) bins[bi] = 0;
    }
    for (i = 1; i < half; i++) {
      var f = (i * fs) / N;
      if (f > SEF_CEIL_HZ) break;
      var p = (re[i] * re[i] + im[i] * im[i]) * pScale;
      tot += p;
      for (var b in BANDS) if (f >= BANDS[b][0] && f < BANDS[b][1]) out[b] += p;
      if (bins) {
        bi = Math.floor(f);
        if (bi < SEF_CEIL_HZ) bins[bi] += p;
      }
    }
    if (!(tot > 0)) return null;
    var rel = {},
      inBands = 0;
    for (var b2 in out) {
      rel[b2] = out[b2] / tot;
      inBands += out[b2];
    }
    /* The share of `tot` the five bands cover. Below 1 when power sits above 30 Hz or below the
       delta edge, so a reader can tell a boundary artefact from a band that measured little. */
    var bandCover = inBands / tot;
    /* ── SPECTRAL EDGE FREQUENCY, 95 % (SEF95) ──────────────────────────────────────────────────
       The frequency below which 95 % of the epoch's power sits. It is a DEFINITION over the same
       spectrum the five bands come from, not a model of anything, so it is `measured`: no tuned
       constant, no literature threshold, no stage assumption. One number says where the mass of
       the spectrum lies, which five band shares can only imply.

       The quantum is the bin width `fs / N`, and the answer is the centre frequency of the bin
       where the running sum first reaches 95 % of the SAME `tot` the shares divide by. The second
       pass recomputes each bin's power rather than storing the first pass's, because an array per
       epoch over a whole night is memory this engine does not need to hold.

       It runs over the SAME 45 Hz ceiling as `tot`, so it answers "95 % of the power this engine
       examined" and never "95 % of the power in the channel". A reader needs that bound stated,
       and `SEF_CEIL_HZ` is where it is stated. */
    var want = 0.95 * tot,
      run = 0,
      sef = null;
    for (i = 1; i < half; i++) {
      var fe = (i * fs) / N;
      if (fe > SEF_CEIL_HZ) break;
      run += (re[i] * re[i] + im[i] * im[i]) * pScale;
      if (run >= want) {
        sef = +fe.toFixed(2);
        break;
      }
    }
    return { abs: out, rel: rel, total: tot, bandCover: bandCover, sef95: sef, bins: bins };
  }

  /* ── WHY AN EPOCH HAS NO SPECTRUM (∅) ─────────────────────────────────────────────────────────
     `epochBands` returns `null`, the feature block then has no row to hand the fit, and the epoch
     reaches the hypnogram as `null`, so the series already refuses an unusable epoch rather than
     defaulting it to a stage. What it did NOT carry is the
     REASON, and ∅ asks an output over absent input to name one.

     This function mirrors `epochBands`'s own arms in `epochBands`'s own order, and it invents no
     arm that function does not have: a non-finite sample first (“a hole is not a zero”), then a
     constant stretch (a disconnected electrode), then the two shape guards. It runs NO FFT, so the
     last arm is a deduction rather than a measurement: when every cheap arm passes and the bands
     are still null, the only arm left in `epochBands` is its `tot > 0` guard. */
  function epochAbsence(sig, from, to, fs, range) {
    if (!sig) return 'no-samples';
    if (!(fs > 0)) return 'no-sample-rate';
    var n = to - from;
    if (n < fs * 5) return 'epoch-too-short';
    var holes = 0,
      i;
    for (i = from; i < to; i++) if (!isFinite(sig[i])) holes++;
    if (holes) return holes === n ? 'signal-absent' : 'partial-hole';
    var rc = runCensus(sig, from, to, fs, range ? range.lo : null, range ? range.hi : null);
    if (rc.flatSamples === n) return 'flat-signal';
    // A clip sits at one value, so it is also a flat run. The rail is the narrower fact, so it names it.
    if (rc.railRuns) return 'rail-run';
    if (rc.flatRuns) return 'flat-run';
    return 'no-spectrum';
  }

  /* THE NAMES `epochAbsence` GIVES THAT MEAN THE SIGNAL ITSELF IS NOT THERE. `epochAbsence`
     always answers with a string, and its last answer `no-spectrum` is the one it gives when it
     found nothing wrong with the samples at all, so it cannot be read as a yes-or-no question. This
     helper asks the narrower one the stage series needs: is this epoch one continuous stretch of
     real signal? A hole, a whole absent epoch, a frozen line, an absent rate and a stub of an epoch
     all answer no; `no-spectrum` is not in the set, because a healthy epoch answers it. */
  var SIG_ABSENT = { 'no-samples': 1, 'no-sample-rate': 1, 'epoch-too-short': 1, 'signal-absent': 1, 'partial-hole': 1, 'flat-signal': 1, 'flat-run': 1, 'rail-run': 1 };
  function epochDiscontinuity(sig, from, to, fs, range) {
    var r = epochAbsence(sig, from, to, fs, range);
    return SIG_ABSENT[r] ? r : null;
  }

  /* ∅ · A SEAM THE SAMPLES THEMSELVES CANNOT SHOW. `epochDiscontinuity` above asks the signal, and a
     backward host step leaves every sample finite: the two sides are real signal, and only the axis
     between them broke. `ingestMuseRaw` marks the offset, so this reads the mark rather than the
     samples. The EDF road carries no `frames` block and answers `null` here, which is right — its own
     declared gaps reach the signal as NaN. The offsets are offsets into `samples`, which is the one
     array `compute` hands to `analyze`, so no rescaling sits between the mark and the epoch. */
  function epochClockSeam(rec, from, to) {
    var seams = rec ? rec.clockSeams : null;
    if (!seams || !seams.length) return null;
    for (var i = 0; i < seams.length; i++) {
      var at = seams[i] ? seams[i].firstSample : null;
      if (at != null && at >= from && at < to) return seams[i].reason || 'clock-seam';
    }
    return null;
  }

  /* THE CLOCK BEHIND A HOLE THAT IS NOT FILLED (Tern #24090, finding G of #24078). The samples join across a
     `hole-over-12h` seam, so an epoch time read from the sample index alone puts each later epoch early by
     the whole hole: 13 h on a night with a 13 h hole. The part behind the seam keeps its own start, which
     is the hole added to the epochs that start at the seam or behind it. A backward step moves NO
     epoch, because two epochs would then hold one minute: it is named and measured, and the axis stays.
     Give `Infinity` for the sum over the whole record. */
  function holeMsBefore(seams, at) {
    var ms = 0,
      i;
    for (i = 0; seams && i < seams.length; i++) if (seams[i] && seams[i].cause === 'hole-over-12h' && seams[i].firstSample <= at) ms += seams[i].stepMs;
    return ms;
  }

  /* RMS of a window, used for EMG tone and EOG activity. Null on an unusable window. */
  function rms(sig, from, to) {
    if (!sig) return null;
    var s = 0,
      n = 0;
    for (var i = from; i < to && i < sig.length; i++) {
      var v = sig[i];
      if (!isFinite(v)) continue;
      s += v * v;
      n++;
    }
    return n ? Math.sqrt(s / n) : null;
  }

  function median(a) {
    var v = a
      .filter(function (x) {
        return x != null && isFinite(x);
      })
      .sort(function (x, y) {
        return x - y;
      });
    if (!v.length) return null;
    /* Residue 2026-11-08-eegdex-median-takes-the-upper-middle: an even count used to return the UPPER
       middle, so median([1, 2, 3, 4]) read 3 where every other copy in the suite reads 2.5. */
    var m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  /* ── THE STAGER LIVES IN THREE FILES AND A MODEL FILE ──────────────────────────────────────────
     `eegdex-stage-features.js` computes the 35 inputs per 30 s epoch, `eegdex-stage-net.js`
     evaluates the nets, `eegdex-stage-model.js` prepares the inputs and holds the refusal rule, and
     the weights arrive as data. This
     file holds no threshold of its own any more: `stageEpoch`, its fitted `TUNED` block and
     `smoothHypnogram` went with the band-power rule set (owner order 2026-11-25, board #8966).

     NO SECOND SMOOTHER IS OURS TO ADD. The net reads the whole night in both directions, so each
     stage already rests on the epochs around it. A despiker would add a rule that nobody fitted, and the ECGDex
     warning about an unconditional despiker deleting every minority-stage singleton applies to any
     such pass. `stageSeries` below is the one stage path, and `analyze` calls it. */

  /* ── analyze ───────────────────────────────────────────────────────────────
     `rec` = { eeg:Float|Array, fs, t0Ms?, devMs0?, hostCorr? }. Samples, not a vendor file: see the
     scope note at the top. The last two place the epoch times on a host axis (§🔒.7) and are both
     optional: without them the epoch times stay on the device index and say so. An `emg` or `eog` lead on the frame is IGNORED here. The band-power stager read both, and
     the fit reads one EEG derivation, so this node now measures the EEG channel alone. The
     generators below still emit the two leads, because a frame carrying them is what the
     reproducibility legs hold. */
  /* ── REM PERIODS, AND THE NREM STRETCHES BETWEEN THEM ──────────────────────────────────────────
     One function, so the count `sleepArchitecture` publishes and the stretches `swaTrend` measures
     over can never disagree. A REM period is a maximal run of REM epochs merged across a non-REM
     gap of up to `REM_GAP_EP`; a non-REM epoch and an unscored epoch both widen that gap, because
     an epoch nobody staged is not evidence of REM. */
  function remPeriodSpans(stages) {
    var spans = [],
      gap = REM_GAP_EP + 1,
      i;
    for (i = 0; i < stages.length; i++) {
      if (stages[i] === 'REM') {
        if (gap > REM_GAP_EP) spans.push([i, i + 1]);
        else spans[spans.length - 1][1] = i + 1;
        gap = 0;
      } else gap++;
    }
    return spans;
  }

  /* ── SLOW-WAVE ACTIVITY ACROSS THE NIGHT ───────────────────────────────────────────────────────
     Delta power falls from one NREM period to the next in a healthy night, and the SHAPE of that
     fall is the oldest quantitative claim in sleep EEG. This function measures the fall and NOTHING
     about the claim: it reports the median absolute delta power of each NREM stretch and the
     least-squares slope across them, as a percentage of the FIRST stretch per period.

     ⚠️ THE INTERPRETATION IS UNCITED HERE, so the metric is `heuristic`. A homeostatic reading of
     this slope needs a citation this repo has not verified, and §📚 is explicit that a number
     without one keeps the suite's own tier. What is measured is the slope; what is claimed is
     nothing.

     ABSOLUTE power, never the relative share: a relative delta share is bounded by 1 and saturates
     in N3, so a share cannot fall while the power does. The unit is therefore the EDF channel's own
     physical dimension squared, which `compute` carries as `unit`, and a synthetic frame declares
     none.

     An NREM stretch is the span from sleep onset or the end of the previous REM period to the start
     of the next REM period, and only its N2 and N3 epochs with a spectrum count. A stretch with no
     such epoch is EXCLUDED and counted, never entered as a zero.

     A STRETCH KEEPS ITS NUMBER IN THE NIGHT (Tern #23680, D1). The fit once read the index of the measured
     list, so a night at 1000, 800, 600 and 400 with its second stretch absent read -30 % per period and
     not -20. `period` is now the number of the stretch in the night, and the fit reads that number. An
     edge between two REM periods takes no number when each of its epochs has a stage and none is NREM: it
     is wake, and no NREM period is there. An edge that holds an unscored epoch can hide NREM, so it keeps
     its number and counts as excluded. The percentage stays against the first MEASURED stretch: when an
     earlier stretch is excluded, the line at number 0 is an extrapolation and nobody measured it. */
  var SWA_MIN_EPOCHS = 4; // 2 min of staged NREM, under which a stretch's median is not a stretch

  function swaTrend(bands, stages) {
    var out = { periods: [], decayPctPerPeriod: null, fit: null, reason: null, population: { stretches: null, measured: 0, excluded: 0 } };
    /* A count of stretches needs stages. With no stage at all the count is absent, and a night of wake or of
       REM alone holds 0 stretches, which is a count. */
    if (!bands || !bands.length || !stages || stages.length !== bands.length) {
      out.reason = 'no-epoch-bands';
      return out;
    }
    var spans = remPeriodSpans(stages),
      onset = -1,
      i,
      j;
    for (i = 0; i < stages.length; i++) {
      if (isSleepStage(stages[i])) {
        onset = i;
        break;
      }
    }
    if (onset < 0) {
      /* With no stage at all, nobody knows if sleep began. That is another absence than a night of wake. */
      out.reason = stages.some(function (st) {
        return st != null;
      })
        ? 'no-sleep-onset'
        : 'no-staged-epoch';
      if (out.reason === 'no-sleep-onset') out.population.stretches = 0;
      return out;
    }
    /* The stretch boundaries: onset, then every REM period's end, closing at the next REM start or
       at the end of the recording. */
    var edges = [],
      at = onset;
    for (i = 0; i < spans.length; i++) {
      if (spans[i][0] > at) edges.push([at, spans[i][0]]);
      at = spans[i][1];
    }
    if (at < stages.length) edges.push([at, stages.length]);
    edges = edges.filter(function (edge) {
      for (var k = edge[0]; k < edge[1]; k++) if (stages[k] == null || stages[k] === 'light' || stages[k] === 'deep') return true;
      return false;
    });
    out.population.stretches = edges.length;
    var power = []; // the medians before rounding: the fit reads these
    for (i = 0; i < edges.length; i++) {
      var vals = [];
      for (j = edges[i][0]; j < edges[i][1]; j++) {
        if ((stages[j] === 'light' || stages[j] === 'deep') && bands[j]) vals.push(bands[j].abs.delta);
      }
      if (vals.length < SWA_MIN_EPOCHS) {
        out.population.excluded++;
        continue;
      }
      out.population.measured++;
      var med = median(vals);
      power.push(med);
      out.periods.push({ period: i, fromEpoch: edges[i][0], toEpoch: edges[i][1], epochs: vals.length, deltaPower: roundPower(med) });
    }
    if (out.periods.length < 2) {
      out.reason = 'under-two-nrem-stretches';
      return out;
    }
    /* Least squares over the stretch number, reported against the FIRST stretch so the number is a
       percentage and not an amplitude. */
    var n = out.periods.length,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    for (i = 0; i < n; i++) {
      var num = out.periods[i].period;
      sx += num;
      sy += power[i];
      sxx += num * num;
      sxy += num * power[i];
    }
    var den = n * sxx - sx * sx;
    if (!(den > 0) || !(power[0] > 0)) {
      out.reason = 'no-first-stretch-power';
      return out;
    }
    var slope = (n * sxy - sx * sy) / den;
    out.decayPctPerPeriod = +((100 * slope) / power[0]).toFixed(2);
    /* THE FITTED LINE TRAVELS WITH THE PERCENTAGE. A surface that drew its own least squares over
       `periods` would publish a second calculation of this same line, and the two would disagree the
       moment either side changed — the band shares carry the same rule, where `alphaRel` and
       `thetaRel` are the two published medians rather than a second pass. `intercept` is the fitted
       delta power at stretch 0, in the units of `deltaPower`, so a renderer draws THIS line. */
    out.fit = { slope: roundPower(slope), intercept: roundPower(sy / n - (slope * sx) / n) };
    return out;
  }

  /* ── SLEEP ARCHITECTURE OVER THE STAGE SERIES ──────────────────────────────────────────────────
     Twelve numbers, every one of them arithmetic over ONE array of stages. The arithmetic is exact
     and the stages are not, so each key here inherits the single-channel stager's tier and none of
     them earns a reference-standard grade. The module header above holds the ceiling that bounds
     all twelve: Arnal et al. (2020) measured five human experts agreeing to about 86 % on the same
     records, so an exact number over an inexact hypnogram is still an inexact number.

     ∅ · EVERY NULL CARRIES ITS OWN REASON, and the reasons are not interchangeable. A night with no
     scored epoch measured no latency at all, while a night that never reached REM measured one and
     found no REM. `absence` holds an entry for exactly the keys that are null, so a consumer never
     reads a reason beside a value.

     `remPeriods` is named for what it counts. A REM period here is a maximal run of REM epochs,
     merged across a non-REM gap of up to `REM_GAP_EP` epochs. That is NOT the Feinberg-Floyd sleep
     cycle, which requires an NREM period of its own minimum length ahead of each REM period, so
     this key is not called `cycles` and no consumer may read it as one. */
  /* THE FOUR CLASSES OF THE FIT, and `lightPct` is not an N1 or an N2 share (board #8966 rule 4).
     `n1Pct`, `n2Pct` and `n3Pct` went with the band-power stager: a three-way NREM split is a claim
     about a model that never fitted one, and publishing it under a four-class stager would read as
     a split this node measured. */
  var ARCH_KEYS = ['TST', 'SE', 'lightPct', 'deepPct', 'remPct', 'wakePct', 'latencySleepMin', 'latencyRemMin', 'wasoMin', 'awakenings', 'stageShifts', 'remPeriods'];
  var REM_GAP_EP = 10; // 5 min at a 30 s epoch

  function isSleepStage(st) {
    return st === 'light' || st === 'deep' || st === 'REM';
  }

  var TRANSITION_KEYS = ['wake', 'light', 'deep', 'REM'];

  /* ∅ · NO PAIR IS NOT A ZERO MATRIX. Two scored epochs that never sit side by side give a table of
     zeros over a population of none, so the counts read null with `no-adjacent-scored-pair`. */
  function stageTransitions(stages, scored) {
    if (scored < 2) return { counts: null, pairs: null, reason: 'under-two-scored-epochs' };
    var counts = {},
      pairs = 0,
      a,
      b,
      i,
      j;
    for (i = 0; i < TRANSITION_KEYS.length; i++) {
      counts[TRANSITION_KEYS[i]] = {};
      for (j = 0; j < TRANSITION_KEYS.length; j++) counts[TRANSITION_KEYS[i]][TRANSITION_KEYS[j]] = 0;
    }
    for (i = 1; i < stages.length; i++) {
      a = stages[i - 1];
      b = stages[i];
      if (a == null || b == null) continue;
      counts[a][b]++;
      pairs++;
    }
    if (!pairs) return { counts: null, pairs: 0, reason: 'no-adjacent-scored-pair' };
    return { counts: counts, pairs: pairs, reason: null };
  }

  /* MET-9b · THE BAND SHARES OF EACH STAGE, over that stage's own scored epochs. Each share is the
     percent median (the unit `nightBands` publishes `rel` in), across the epochs the stage series scored as that stage, of the epoch's relative power
     in one of the five `BANDS`. The epoch shares come from `epochBands`, so a holed epoch is already
     null there and drops out here; it never reads as a zero share.

     ∅ · A STAGE WITH NO EPOCH IS NOT A ROW OF ZEROS. It reads `rel: null` with `epochs: 0` and the
     reason `no-epoch-of-stage`. A stage that has epochs, none of them with a spectrum, is a different fact and
     reads `no-spectrum-in-stage`. `stageEpochs` counts the epochs of the stage, and `epochs` counts those behind
     the shares. A night where no scored epoch carries bands reads `byStage: null`.
     Fewer epochs annotate rather than refuse (owner ruling 2026-09-17): `epochs` travels beside each
     row, so a reader sees a share over three epochs as a share over three epochs.

     ∅ · A STAGE THAT HAS EPOCHS AND NO SHARE SAYS WHY (Tern #26250). An epoch under
     `BAND_COVER_FLOOR` has a spectrum and no band power to share out, so its five shares are rounding
     noise. `nightBands` leaves it out, and so does this row, which counts it in `noBandPowerEpochs`.
     The row reads `no-band-power` when at least one of its epochs has a spectrum, and
     `no-spectrum-in-stage` when none has. `no-epoch-of-stage` is only for a stage that the night did not hold. */
  function stageBands(bands, stages) {
    if (!bands || !stages || bands.length !== stages.length) return { byStage: null, reason: 'no-epoch-bands' };
    var byStage = {},
      any = 0,
      i,
      j,
      k,
      bk = Object.keys(BANDS);
    for (i = 0; i < TRANSITION_KEYS.length; i++) {
      var key = TRANSITION_KEYS[i],
        rows = [],
        inStage = 0,
        noBand = 0;
      for (j = 0; j < stages.length; j++) {
        if (stages[j] !== key) continue;
        inStage++;
        if (!bands[j] || !bands[j].rel) continue;
        if (bands[j].bandCover >= BAND_COVER_FLOOR) rows.push(bands[j].rel);
        else noBand++;
      }
      if (!rows.length) {
        byStage[key] = { epochs: 0, stageEpochs: inStage, noBandPowerEpochs: noBand, rel: null, reason: !inStage ? 'no-epoch-of-stage' : noBand ? 'no-band-power' : 'no-spectrum-in-stage' };
        continue;
      }
      any += rows.length;
      var rel = {};
      for (k = 0; k < bk.length; k++) {
        rel[bk[k]] = pct1(
          median(
            rows.map(function (r) {
              return r[bk[k]];
            })
          )
        );
      }
      byStage[key] = { epochs: rows.length, stageEpochs: inStage, noBandPowerEpochs: noBand, rel: rel, reason: null };
    }
    if (!any) return { byStage: null, reason: 'no-scored-epoch-with-bands' };
    return { byStage: byStage, reason: null };
  }

  function spanHoles(s) {
    return !!s && (s.beforeOnset.unscored > 0 || s.sleepPeriod.unscored > 0);
  }

  function unscoredSpans(stages, first, last) {
    var before = 0,
      within = 0;
    for (var i = 0; i <= last; i++) {
      if (stages[i] != null) continue;
      if (i < first) before++;
      else within++;
    }
    return { beforeOnset: { unscored: before, epochs: first }, sleepPeriod: { unscored: within, epochs: last - first + 1 } };
  }

  function sleepArchitecture(stages) {
    stages = stages || [];
    var recordEpochs = stages.length;
    var arch = {},
      absence = {},
      i,
      st;
    for (i = 0; i < ARCH_KEYS.length; i++) arch[ARCH_KEYS[i]] = null;
    var tally = { wake: 0, light: 0, deep: 0, REM: 0 },
      scored = 0,
      unkeyed = 0,
      nullBeforeOnset = false,
      scoredBeforeOnset = false,
      first = -1,
      last = -1,
      firstRem = -1;
    for (i = 0; i < stages.length; i++) {
      st = stages[i];
      if (st == null) {
        if (first < 0) nullBeforeOnset = true;
        continue;
      }
      scored++;
      if (tally[st] != null) tally[st]++;
      else unkeyed++;
      if (first < 0 && !isSleepStage(st)) scoredBeforeOnset = true;
      if (isSleepStage(st)) {
        if (first < 0) first = i;
        last = i;
        if (st === 'REM' && firstRem < 0) firstRem = i;
      }
    }
    var asleep = tally.light + tally.deep + tally.REM;
    var out = {
      arch: arch,
      absence: absence,
      tally: tally,
      scored: scored,
      /* THE FLOOR'S OWN POPULATION. `scored` alone cannot say whether it is most of the record. */
      recordEpochs: recordEpochs,
      sleepEpochs: asleep,
      onsetEpoch: first < 0 ? null : first,
      /* JAY-EEG-1 · THE UNSCORED EPOCHS INSIDE THE BOUNDS OF A ROW. SOL reads the record start to the
         first sleep epoch. WASO, Awak and Shifts read the first to the last sleep epoch. An unscored epoch
         there can hide wake or a transition, so each row states its own count. The count of the whole
         record is not the count of either span. Null with no sleep epoch: neither span exists. */
      unscoredSpans: first < 0 ? null : unscoredSpans(stages, first, last),
      unkeyedEpochs: unkeyed,
      /* MET-9a · THE STAGE TRANSITION COUNTS: `counts[from][to]` over each pair of ADJACENT scored
         epochs, self-transitions included, so a row sums to the epochs of that stage that a scored
         epoch followed. `pairs` is the population. A pair that touches an unscored epoch is not a
         transition anybody saw, so it is in no cell and not in `pairs`. */
      transitions: { counts: null, pairs: null, reason: null }
    };
    /* EG-7 · a scored epoch whose name is none of the four keys is in `scored` and in no tally, so TST, SE and
       every share would read over a population that lost it, and nothing would say so. Refuse the numbers and
       name the cause, the same refusal the stager applies to a model file that names a class it does not know. */
    if (unkeyed) {
      for (i = 0; i < ARCH_KEYS.length; i++) absence[ARCH_KEYS[i]] = 'unknown-stage-name';
      out.transitions.reason = 'unknown-stage-name';
      return out;
    }
    if (!scored) {
      for (i = 0; i < ARCH_KEYS.length; i++) absence[ARCH_KEYS[i]] = 'no-scored-epoch';
      out.transitions.reason = 'no-scored-epoch';
      return out;
    }
    var minPerEp = EPOCH_SEC / 60;
    arch.TST = +((asleep * EPOCH_SEC) / 3600).toFixed(3);
    /* ESF-1 (residue 2026-12-06-eegdex-sleep-architecture-has-no-scored-count-floor) · THE RATIO KEYS
       NEED A POPULATION THAT DESCRIBES THE RECORD. `SE` and `wakePct` divide by `scored`, so one
       scored epoch of 960 published `SE 100.0` over a population of one and the surface said the
       night was perfect. The floor is STRUCTURAL rather than fitted: it fires exactly when the
       unscored epochs OUTNUMBER the scored ones, the point past which a share over the scored
       epochs describes the minority of the record and not the night. No magnitude is minted here,
       and `SECOND_PASS_REACH` stays where it was measured — a reach of posterior columns answers a
       different question than a ratio's population (brief §8, a borrowed number is a borrowed
       reason).

       TST KEEPS ITS VALUE, because it is a SUM over the epochs the stager named and not a ratio:
       the 2026-09-17 ruling annotates reduced coverage and refuses a discontinuity. `quality`
       already publishes `scoredEpochs`, `nUnscorable` and `analyzablePct` beside it.

       · REJECTED: an absolute epoch count, which would be a policy number this node never
         measured, and every reader would then have to be told where it came from. */
    if (scored * 2 < recordEpochs) {
      absence.SE = 'scored-minority-of-record';
      absence.wakePct = 'scored-minority-of-record';
    } else {
      arch.SE = +((100 * asleep) / scored).toFixed(1);
      arch.wakePct = +((100 * tally.wake) / scored).toFixed(1);
    }
    if (asleep) {
      arch.lightPct = +((100 * tally.light) / asleep).toFixed(1);
      arch.deepPct = +((100 * tally.deep) / asleep).toFixed(1);
      arch.remPct = +((100 * tally.REM) / asleep).toFixed(1);
    } else {
      absence.lightPct = 'no-sleep-epoch';
      absence.deepPct = 'no-sleep-epoch';
      absence.remPct = 'no-sleep-epoch';
    }
    if (first < 0) {
      absence.latencySleepMin = 'no-sleep-onset';
      absence.latencyRemMin = 'no-sleep-onset';
      absence.wasoMin = 'no-sleep-onset';
      absence.awakenings = 'no-sleep-onset';
    } else {
      /* ELAPSED epochs to the first sleep epoch, so an unscorable epoch before onset still costs
         the time it occupied. A latency is a clock fact rather than a scoring fact. */
      /* EG-8 (residue 2026-12-04-eegdex-rem-latency-zero-over-an-unobserved-onset) · at `first === 0` the record began
         asleep, so no epoch witnessed the onset and both latencies would measure from an instant nobody saw. Both read
         null with the reason. A REM epoch after a witnessed onset keeps its distance, and so does REM at onset.
         D2 (Tern #23680) · epochs with no stage saw nothing more than a record that began asleep. So with no SCORED
         epoch before the onset both latencies read null too. One scored wake epoch before it keeps the elapsed time,
         and `unscoredSpans` gives the count beside the number. */
      if (first === 0) {
        absence.latencySleepMin = 'record-began-asleep';
        absence.latencyRemMin = firstRem < 0 ? 'no-rem-epoch' : 'record-began-asleep';
      } else if (!scoredBeforeOnset) {
        absence.latencySleepMin = 'onset-unobserved';
        absence.latencyRemMin = firstRem < 0 ? 'no-rem-epoch' : 'onset-unobserved';
      } else {
        arch.latencySleepMin = +(first * minPerEp).toFixed(1);
        if (firstRem < 0) absence.latencyRemMin = 'no-rem-epoch';
        /* EG-7 (report 199 S3) · onset and first REM are one epoch, and an unscored epoch lies before it. The 0 is
           the distance to an onset that no scored epoch witnessed, so it is not a measured REM-at-onset. */ else if (firstRem === first && nullBeforeOnset) absence.latencyRemMin = 'onset-unobserved';
        else arch.latencyRemMin = +((firstRem - first) * minPerEp).toFixed(1);
      }
      var waso = 0;
      for (i = first + 1; i < last; i++) if (stages[i] === 'wake') waso++;
      arch.wasoMin = +(waso * minPerEp).toFixed(1);
      /* MET-9a · AWAKENINGS COUNT THE WAKE RUNS THAT WASO SUMS, over the same strict bounds. A run is a
         maximal stretch of wake epochs, so one wake epoch is one awakening and a long wake is one too.
         An unscored epoch BREAKS a run, exactly as it breaks the run that `stageShifts` counts: the
         wake after a span nobody staged is a fresh run, never a continuation of the one before it. */
      var awak = 0,
        inWake = false;
      for (i = first + 1; i < last; i++) {
        if (stages[i] === 'wake') {
          if (!inWake) awak++;
          inWake = true;
        } else inWake = false;
      }
      arch.awakenings = awak;
    }
    out.transitions = stageTransitions(stages, scored);
    if (scored < 2) absence.stageShifts = 'under-two-scored-epochs';
    else {
      var shifts = 0,
        prev = null;
      for (i = 0; i < stages.length; i++) {
        st = stages[i];
        /* A refused epoch BREAKS the run, exactly as `buildNodeExport` breaks its impulse run: the
           next scored epoch is a fresh stage, never a continuation across a span nobody staged. */
        if (st == null) {
          prev = null;
          continue;
        }
        if (prev != null && st !== prev) shifts++;
        prev = st;
      }
      arch.stageShifts = shifts;
    }
    if (firstRem < 0) absence.remPeriods = 'no-rem-epoch';
    else arch.remPeriods = remPeriodSpans(stages).length;
    return out;
  }

  function analyze(rec, opts) {
    opts = opts || {};
    if (!rec || !rec.eeg || !(rec.fs > 0)) return { err: 'no EEG signal' };
    var fs = rec.fs,
      sig = rec.eeg;
    var spe = Math.round(EPOCH_SEC * fs);
    var nEp = Math.floor(sig.length / spe);
    if (nEp < 2) return { err: 'under two epochs of EEG' };

    /* THE BANDS ARE NOT THE STAGER any more. They are the published band shares, the spindle
       detector's background and the slow-wave trend's input, and the stage series comes from the
       fitted model below. The EMG and the EOG legs went with the rule set that read them: the
       feature block of `tepna.stage-formula/1` reads ONE EEG derivation and no other channel, so a
       tone or an eye-movement ratio would be computed and read by nobody. */
    var bands = [],
      i;
    var rng = rec.range || null;
    for (i = 0; i < nEp; i++) bands.push(epochBands(sig, i * spe, (i + 1) * spe, fs, rng ? { range: rng } : null));

    /* ── THE STAGE SERIES ─────────────────────────────────────────────────────────────────────
       Two seams, and a caller gives at most one. `opts.model` is a parsed model file of the ONE
       schema this node evaluates, `tepna.stage-net/1`, and
       `stageSeries` reads the file's own `schema` field before it evaluates. The page gives one
       built-in model on every night. `opts.stages` is a
       series the caller already holds — the simulator's own plan in the spindle and the slow-wave
       groups — and it never comes from a reader.

       §∅ · NEITHER SEAM MEANS NO STAGE, NEVER A DEFAULT. A night with no model reports every epoch
       as absent with the reason `no-stage-model`, so a reader sees that nothing scored the night
       rather than a hypnogram of wake. */
    var stages = [],
      confs = [],
      deeps = [],
      reasons = [],
      stageErr = null,
      fs2 = null;
    /* ── DXS-1a · THE POSTERIOR FLOOR, AND IT SHIPS OFF ──────────────────────────────────────
       `opts.minPosterior` is the smallest posterior this node will publish a stage over. Its
       default is `null`, which is OFF: no night this page scores today moves, because the floor
       no caller sets refuses nothing. Kestrel's routing (#14347) holds it there until a stamped
       pre-statement and a judge set the owner names exist, for the reason the sizing gave — the
       refusal moves SE, Wake % and the total sleep time, and an unjudged value would move them
       on every reader's night. The test sets the floor; this file never does.

       WHAT THE FLOOR IS FOR. The fit answers a posterior over its own classes for every epoch it
       scores, including an epoch outside the domain it was fit on. An out-of-bed epoch is still
       signal, so no quality gate here refuses it, and the argmax of a flat posterior then reads
       as a measured stage. A floor converts that into `stage: null` with a named reason.

       WHAT IT IS NOT. It is not an out-of-bed detector, and it may not be read as one. A low
       posterior says this model named no class, never that the subject left the bed. The detector
       is DXS-1b, and it stays blocked on the same judge set.

       WHY THE POSTERIOR SURVIVES THE REFUSAL. The absence is the STAGE. `conf` and `deepScore`
       are the posterior the fit really answered, so nulling them would hide the measurement that
       explains the refusal. A reader sees `stage: null`, `absentReason: 'ambiguous-posterior'`
       and the posterior that fell short, together.

       AN INVALID FLOOR REFUSES THE NIGHT rather than disabling itself. A silent fallback to OFF
       would make a caller that asked for a floor read as a night nothing refused, which is the
       §∅ defect this unit exists to remove. The floor must be a finite number in (0, 1]. */
    var postFloor = opts.minPosterior == null ? null : opts.minPosterior;
    var floorBad = postFloor != null && !(typeof postFloor === 'number' && isFinite(postFloor) && postFloor > 0 && postFloor <= 1);
    if (floorBad) {
      for (i = 0; i < nEp; i++) {
        stages.push(null);
        confs.push(null);
        deeps.push(null);
        reasons.push('bad-posterior-floor');
      }
    } else if (opts.stages) {
      for (i = 0; i < nEp; i++) {
        var gv = opts.stages[i];
        var gs = gv && typeof gv === 'object' ? gv.stage : gv;
        stages.push(gs == null ? null : gs);
        confs.push(gv && typeof gv === 'object' && typeof gv.conf === 'number' ? gv.conf : null);
        /* ∅ · A GIVEN SERIES CARRIES NO POSTERIOR, so it carries no deep score either. The
           simulator's plan names a class and never a probability, and a 0 here would read as "this
           epoch was measured and deep sleep was ruled out". */
        deeps.push(null);
        reasons.push(gs == null ? 'not-in-given-series' : null);
      }
    } else if (opts.model) {
      fs2 = stageSeries({ samples: sig, fs: fs, t0Ms: rec.t0Ms }, opts.model);
      if (fs2.err) {
        stageErr = fs2.err;
        /* THE REFUSAL NAMES THE ENGINE THAT REFUSED. `stage-model-refused` was the reason of
           the formula evaluator, which left on 2026-12-10. The net never borrowed it (brief §8): a
           reader who reads another engine's name over a refusal looks in the wrong module. */
        /* A preflight refusal that names its own cause keeps it: a rate the block cannot window is
           not a refusal by the model, so it may not borrow the engine's reason. */
        var rWhy = fs2.reason || (opts.model.schema === 'tepna.stage-net/1' ? 'stage-net-refused' : 'stage-model-refused');
        for (i = 0; i < nEp; i++) {
          stages.push(null);
          confs.push(null);
          deeps.push(null);
          reasons.push(rWhy);
        }
      } else {
        /* WHERE THE DEEP CLASS SITS IN THIS MODEL'S POSTERIOR, from the file's OWN class list and
           never from a constant. Both schemas publish `classes`, the two files this page carries
           both order them wake, light, deep, REM, and a file that orders them otherwise still reads
           correctly here. A model that names no deep class gives -1, and every deep score of the
           night is then `null` with the series' own stage beside it. */
        var kDeep = (fs2.classes || []).indexOf('deep');
        for (i = 0; i < nEp; i++) {
          var ep = fs2.epochs[i] || null;
          stages.push(ep ? ep.stage : null);
          /* THE POSTERIOR OF THE STAGE THE EPOCH NAMES, and null when it names none. The band-power
             rule set had no posterior and reported `conf: null` on every epoch; this one does, so
             `confidenceSvg`'s "darker = surer" finally draws a measured quantity. */
          confs.push(ep && ep.stage != null && ep.posterior ? +Math.max.apply(null, ep.posterior).toFixed(4) : null);
          /* ∅ · THE DEEP SCORE IS THE DEEP CLASS'S OWN POSTERIOR, and it is absent exactly where
             the posterior is. An epoch the evaluator refused has no posterior at all, so its deep
             score is `null` and not a 0: a 0 is a legal probability and it would read as a measured
             "no deep sleep here". */
          deeps.push(ep && kDeep >= 0 && ep.posterior && typeof ep.posterior[kDeep] === 'number' ? +ep.posterior[kDeep].toFixed(4) : null);
          reasons.push(ep && ep.stage == null ? ep.reason : null);
        }
        /* THE FLOOR RUNS AFTER THE POSTERIOR, over the fit's answer alone. `opts.stages` is the
           simulator's plan rather than a measurement, and it carries no posterior of its own, so
           a floor may not refuse it: a plan that names a class never claimed a probability.
           An epoch the evaluator already refused keeps the reason it already has. */
        if (postFloor != null) {
          for (i = 0; i < nEp; i++) {
            if (stages[i] == null || confs[i] == null) continue;
            if (confs[i] < postFloor) {
              stages[i] = null;
              reasons[i] = 'ambiguous-posterior';
            }
          }
        }
      }
    } else {
      for (i = 0; i < nEp; i++) {
        stages.push(null);
        confs.push(null);
        deeps.push(null);
        reasons.push('no-stage-model');
      }
    }

    /* ── §🔒.7 · THE EPOCH TIMES ARE PLACED ON THE HOST AXIS WHEN ONE DISCIPLINES THIS RECORDING ──
       `i * spe / fs` is a DEVICE duration, not a host one: `spe` is `round(EPOCH_SEC * fs)`
       samples and `fs` counts samples per device-second, so the offset carries the device's whole
       rate error with it. At the measured -49.9 ppm an 8 h night places its last stage transition
       about 1.4 s off the host timeline, and `buildNodeExport` copies these times into
       `ganglior_events[].t` and `.tMs`, where a fusion consumer pairs them against another device.

       The correction is DIFFERENTIAL. `t0Ms` is already the HOST stamp of the first row, so adding
       `correctionAt` whole would count that row's own offset a second time. §🔒.7 permits a drawn
       axis to be PLACED and never SPENT as a second clock, and this is the placing half.

       ∅ · ONE BASIS FOR THE WHOLE HYPNOGRAM, NEVER A MIXED ONE. Every correction is taken before
       the first epoch is built, and ONE non-finite value drops the whole series back to the device
       index with a named reason, rather than leaving a reader to find which epochs rode which
       axis. `tMsBasis` publishes which arithmetic ran, so the degradation is NAMED. */
    var hostCorr = rec.hostCorr && typeof rec.hostCorr.correctionAt === 'function' ? rec.hostCorr : null,
      devMs0 = typeof rec.devMs0 === 'number' && isFinite(rec.devMs0) ? rec.devMs0 : null,
      corrMs = null,
      corrWhy = null,
      devMs = [], // the device time of each epoch start, counted from the first sample
      qc;
    /* An epoch holds `spe` whole samples. When 30 s is not a whole number of samples, the epoch is not 30 s
       long, so its start comes from its first sample and the rate. At 99.95 Hz the count of 30 s steps is
       4.8 s early after 8 h. At a whole number the step stays 30,000 ms exactly, with no rounding error. */
    var epMs = Math.abs(spe - EPOCH_SEC * fs) < 1e-6 ? EPOCH_SEC * 1000 : (spe / fs) * 1000;
    for (qc = 0; qc < nEp; qc++) devMs.push(Math.round(qc * epMs) + holeMsBefore(rec.clockSeams, qc * spe));
    if (!hostCorr) corrWhy = 'no-host-disciplined-axis';
    else if (devMs0 === null) corrWhy = 'no-device-anchor';
    else {
      var corr0 = hostCorr.correctionAt(devMs0),
        cs = [];
      for (qc = 0; qc < nEp; qc++) {
        var cq = hostCorr.correctionAt(devMs0 + devMs[qc]);
        if (!isFinite(cq) || !isFinite(corr0)) {
          cs = null;
          break;
        }
        cs.push(Math.round(cq - corr0));
      }
      corrMs = cs;
      if (cs === null) corrWhy = 'host-axis-correction-not-finite';
    }
    var tMsBasis = rec.t0Ms == null ? null : corrMs ? 'host-disciplined' : 'device-index',
      tMsBasisReason = rec.t0Ms == null ? 'no-start-stamp' : corrMs ? null : corrWhy;

    var hypnogram = [],
      counts = { wake: 0, light: 0, deep: 0, REM: 0 },
      nNull = 0;
    for (i = 0; i < nEp; i++) {
      /* ∅ · THE SIGNAL'S OWN ABSENCE IS ASKED FIRST, AND IT OVERRULES A CLASS (owner ruling
         2026-09-17: a DISCONTINUITY refuses, reduced coverage annotates). An epoch holding a seam
         or a hole is not one continuous stretch of signal, and the fit does not know that: its own
         floor is the SHARE of the feature inputs it could measure, so a 23 ms dropout leaves well
         over half the epoch measured and the fit answers a class over a discontinuity. This engine
         refused such an epoch before the fit arrived, through `epochBands`, and it still refuses
         it. The band shares, the spindle detector and the slow-wave trend already drop a holed
         epoch, so a stage kept here would be the ONE number on the page standing over a hole.
         A null stage then CARRIES ITS REASON: the signal's when the signal is absent, the
         evaluator's when the signal is whole and the fit still could not read it. */
      var sigAbs = epochDiscontinuity(sig, i * spe, (i + 1) * spe, fs, rng),
        /* The seam is a SECOND discontinuity, and the samples never show it. It refuses the stage for
           the reason above, and it leaves the measured shares alone: both sides are real signal, so
           `mainsShare` still reads what it read. */
        seamAbs = epochClockSeam(rec, i * spe, (i + 1) * spe),
        absAny = sigAbs || seamAbs,
        shares = epochRunShares(sig, i * spe, (i + 1) * spe, fs, rng),
        mainsShare = sigAbs ? null : epochMainsShare(sig, i * spe, (i + 1) * spe, fs),
        mainsOpen = mainsShare != null && mainsShare >= MAINS_REFUSE_SHARE,
        st2 = absAny || mainsOpen ? null : stages[i];
      hypnogram.push({
        epoch: i,
        tMs: rec.t0Ms == null ? null : rec.t0Ms + devMs[i] + (corrMs ? corrMs[i] : 0),
        stage: st2,
        conf: absAny || mainsOpen ? null : confs[i],
        /* THE DEEP SCORE BESIDE THE STAGE (brief §7 item 6). It is the deep class's posterior for
           THIS epoch, from the same model that named the stage, so a reader sees how near a light
           epoch came to deep rather than only the class that won. It is not a heart-signal figure
           and no cardiac input reaches it. */
        deepScore: absAny || mainsOpen ? null : deeps[i],
        absentReason: st2 == null ? absAny || (mainsOpen ? 'mains-dominated' : null) || reasons[i] || 'unscorable' : null,
        flatShare: shares.flatShare,
        railShare: shares.railShare,
        mainsShare: mainsShare
      });
      if (st2 == null) nNull++;
      else if (counts[st2] != null) counts[st2]++;
    }

    var scored = nEp - nNull;
    var noStager = opts.stages || opts.model ? null : 'no-stage-model';
    /* The TALLY beside the count, so a reader sees WHICH refusal ran rather than only how often. */
    var absentReasons = {};
    for (i = 0; i < hypnogram.length; i++) {
      var ar = hypnogram[i].absentReason;
      if (ar) absentReasons[ar] = (absentReasons[ar] || 0) + 1;
    }
    /* The twelve architecture numbers come from ONE function over the stage series, so the four
       this engine published before unit B and the eight it adds now cannot drift apart. */
    /* A1 (Tern batch 112) — the architecture reads the series AFTER the hypnogram nulls it. `stages`
       is the fit's raw answer, so an epoch the table refused over a hole still counted as a scored
       stage in TST, SE, the shares and the latencies. */
    var staged = hypnogram.map(function (h) {
      return h.stage;
    });
    var archPair = sleepArchitecture(staged),
      arch = archPair.arch;

    return {
      version: VERSION,
      fs: fs,
      nEpochs: nEp,
      absentReasons: absentReasons,
      epochSec: EPOCH_SEC,
      /* WHICH TIMEBASE EVERY `hypnogram[].tMs` STANDS ON, and the reason when it is the device
         index. A consumer reading a stage transition off the bus can then tell a time disciplined
         by the capture host from one carrying the device's rate error, without inferring it. */
      tMsBasis: tMsBasis,
      tMsBasisReason: tMsBasisReason,
      hypnogram: hypnogram,
      /* ∅ · A COUNT THAT NOBODY TOOK IS AN ABSENCE (reviewer item 921). The tally starts at four
         zeros. On a night with no scored epoch it never moves, and four zeros read as a measured
         night with no wake and no sleep. The counts are then null, and the reason is the one the
         architecture keys carry. */
      stageCounts: scored ? counts : null,
      stageCountsReason: scored ? null : 'no-scored-epoch',
      /* THE CENSUS OF THE FEATURE BLOCK, beside the series its rows fed (reviewer item 921). It is
         null when no model read the rows: a given series, no model, or a refused import. */
      stageFeatureCoverage: (fs2 && !fs2.err && fs2.featureCoverage) || null,
      /* The channel's sign is not known; this says how many stages hang on it (`stageSignCount`). */
      stageSign: stageSignCount(
        hypnogram,
        fs2 && !fs2.err ? fs2.inverted : null,
        postFloor,
        floorBad ? 'bad-posterior-floor' : opts.stages ? 'given-stage-series' : opts.model ? 'no-stage-answer' : 'no-stage-model'
      ),
      architecture: arch,
      /* ∅ · one entry per architecture key that is null, each naming its own reason. */
      architectureAbsence: archPair.absence,
      /* The epochs the architecture did NOT count, so TST and SE read against a stated denominator. */
      architectureUnscoredEpochs: nNull,
      architectureUnscoredSpans: archPair.unscoredSpans,
      /* MET-9a · the transition counts over the same nulled series, with their population and reason. */
      stageTransitions: archPair.transitions,
      /* MET-9b · the five band shares of each stage over the same nulled series, with their epoch counts. */
      stageBands: stageBands(bands, staged),
      /* The SWA fall across NREM stretches, measured over the per-epoch bands this function
         already computed, so the night is spectrally analysed exactly once. */
      /* API sweep F232 — over the nulled series too, so a refused epoch adds no SWA. */
      swa: swaTrend(bands, staged),
      /* The spindle answer over the epochs THIS function staged, so the density and the hypnogram
         it is a density over can never come from two different stagings. */
      spindles: detectSpindles(sig, fs, hypnogram),
      /* WHO STAGED THE NIGHT, on every result. A number from the staged series means nothing
         without the model that produced it, so the id and the 16-character hash of the file travel
         with the series rather than beside it on one screen. `given` is the simulator's own plan,
         which a test feeds through `opts.stages` and a reader never can. */
      stageSource: opts.stages
        ? { kind: 'given', engine: null, id: null, sha16: null, err: null }
        : opts.model
          ? {
              kind: 'model',
              /* WHICH OF THE TWO ENGINES READ THE FILE. It comes from the engine that answered, and
                 from the file's own schema when the engine refused before it could answer — never
                 from the page's switch, which is a request and not a record of what ran. */
              engine: (fs2 && fs2.engine) || (opts.model.schema === 'tepna.stage-net/1' ? 'net' : null),
              id: (fs2 && fs2.id) || opts.model.id || null,
              sha16: (opts.model.source && opts.model.source.sha256_16) || null,
              err: stageErr
            }
          : { kind: 'none', engine: null, id: null, sha16: null, err: 'no model file reached this node' },
      quality: {
        /* ∅ F5 (Tern ruling #19566) · with no stager, no epoch was examined, so the share is absent. A 0
           here means that a model ran and scored nothing, which is a true result. */
        analyzablePct: noStager ? null : +((100 * scored) / nEp).toFixed(1),
        ...(noStager ? { analyzablePctReason: noStager } : {}),
        nUnscorable: nNull,
        /* THE EPOCHS THE STAGER NAMED, as a count beside `nEpochs` (Tern batch 52 C8). */
        scoredEpochs: scored,
        /* THE DROPPED TAIL (Tern batch 52 C7). `nEp` is the whole 30 s epochs, so the samples after
           the last whole epoch reach no epoch, no band and no stage. The export states their span,
           so a reader can tell a 29 s tail from a recording that ends on an epoch edge. */
        tailSec: +((sig.length - nEp * spe) / fs).toFixed(3)
      }
    };
  }

  /* ── §∅ WHAT THIS ENGINE CANNOT MEASURE, AND WHY EACH ONE IS ABSENT ────────────────────────────
     The node registry declares two metrics that ONE EEG channel over an EDF ingest cannot produce.
     Each refusal carries its OWN reason, never a borrowed one: a null with no reason reads downstream
     as "the recording was absent", which is a different fact from "this instrument cannot see it".

     Both are absent BY DESIGN rather than pending a fix. `contactPct` is the headband contact
     metric and `frontalAsym` needs the two frontal electrodes of that montage; the module header
     above records the owner's park on that front end, so no ingest here will ever supply them.

     The calm score LEFT this block, the registry and the guide (ruling #25122, card 18). It was a
     composite with no weights defined, so it named a number that nothing could ever compute.

     `spindleDensity` LEFT THIS BLOCK when `detectSpindles` landed. Its refusal read
     `no-spindle-detector`, and that reason is now false, so the row had to go rather than stand as a
     stale claim. The metric is computed, its tier is `heuristic`, and its own `reason` field carries
     every night the detector cannot answer for. */
  var REFUSALS = {
    contactPct: 'no-contact-sidecar',
    frontalAsym: 'single-channel-ingest'
  };

  function refusalBlock() {
    var out = {},
      keys = Object.keys(REFUSALS);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = { value: null, reason: REFUSALS[keys[i]] };
    return out;
  }

  function pct1(x) {
    return x == null || !isFinite(x) ? null : +(100 * x).toFixed(1);
  }
  /* A power is in the square of the unit of the FILE, so a night in mV has powers near 1e-3 and one in V
     near 1e-9. Three fixed decimals wrote those as 0, and a 0 reads as "no power" (Swift F16). Below 1
     this keeps four significant digits. From 1 up it is `round3`, so a night in µV keeps its digits. */
  function roundPower(x) {
    if (x == null || !isFinite(x)) return null;
    return Math.abs(x) >= 1 ? round3(x) : +x.toPrecision(4);
  }
  function round3(x) {
    return x == null || !isFinite(x) ? null : +x.toFixed(3);
  }
  function p2(n) {
    return (n < 10 ? '0' : '') + n;
  }
  /* §🔒.5 — display and the export's date-less `t` read `getUTC*` off the floating `tMs`. A
     formatter is not a parser, and this node now has TWO readers with two stamp sources: the EDF
     ingest parses its header through `CpapEdf.parseEdfClock`, while `ingestMuseRaw` parses each raw
     row's host stamp through `DexClock.parseTimestamp` and builds the host axis from it. So the
     bundle carries `clock.js`, which it did not before, and the earlier note here saying nothing in
     this node needs `DexClock` is no longer true. */
  function fmtClockUTC(tMs) {
    if (tMs == null || !isFinite(tMs)) return null;
    var d = new Date(tMs);
    return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds());
  }

  /* ── THE NIGHT-LEVEL BAND SUMMARY ──────────────────────────────────────────────────────────────
     The registry declares `totalPower`, `alphaRel`, `thetaRel` and `alphaTheta` as night metrics;
     `epochBands` measures them per 30 s epoch. The aggregate is a MEDIAN over the epochs that
     produced bands, never a mean: one disconnected or artefact epoch moves a mean of absolute power
     by orders of magnitude, and the per-epoch refusals (a hole, a flat stretch, zero total power)
     already remove the worst of them by returning null.

     `alphaTheta` is the MEDIAN OF THE PER-EPOCH RATIOS, not the ratio of the two medians. The two
     are different numbers, and only the first answers "what does a typical epoch's alpha/theta look
     like". An epoch whose theta power is zero is EXCLUDED from that one metric and counted in
     `ratioEpochs`, because a division by zero is not an infinity anybody measured.

     Every value carries its own population, so a reader can never mistake a one-epoch median for a
     night. */
  function nightBands(sig, fs, opts) {
    /* `opts.series` is an OUT-PARAMETER object rather than a return key, because `buildNodeExport`
       copies `summary.bands` WHOLE onto the bus. A per-epoch 45-bin vector has no place in a node
       export, so the series never touches this function's return value. The caller that wants it
       passes an object and reads `series`, `binHz`, `ceilHz` and `epochSec` back out of it. */
    var sink = opts && opts.series && typeof opts.series === 'object' ? opts.series : null;
    if (sink) {
      sink.series = null;
      sink.reason = null;
      sink.binHz = 1;
      sink.ceilHz = SEF_CEIL_HZ;
      sink.epochSec = EPOCH_SEC;
    }
    var out = {
      totalPower: null,
      alphaRel: null,
      thetaRel: null,
      alphaTheta: null,
      rel: null,
      relSum: null,
      bandCover: null,
      reason: null,
      relReason: null,
      ratioReason: null,
      sef95: null,
      sefReason: null,
      population: { epochs: 0, withBands: 0, shareEpochs: 0, noBandPowerEpochs: 0, ratioEpochs: 0, sefEpochs: 0 }
    };
    if (!sig || !sig.length) {
      out.reason = 'no-samples';
      return out;
    }
    if (!(fs > 0)) {
      out.reason = 'no-sample-rate';
      return out;
    }
    var step = Math.round(EPOCH_SEC * fs);
    if (!(step > 0)) {
      out.reason = 'no-sample-rate';
      return out;
    }
    var nEp = Math.floor(sig.length / step);
    out.population.epochs = nEp;
    var tot = [],
      per = { delta: [], theta: [], alpha: [], sigma: [], beta: [] },
      ratio = [],
      sefs = [],
      covers = [],
      noBand = 0,
      k;
    var rows = sink ? [] : null;
    for (var i = 0; i < nEp; i++) {
      var bRange = opts && opts.range ? opts.range : null,
        sh = rows ? epochRunShares(sig, i * step, (i + 1) * step, fs, bRange) : null,
        b = epochBands(sig, i * step, (i + 1) * step, fs, { bins: !!sink, range: bRange });
      if (!b) {
        /* ∅ · an epoch with no spectrum enters the series as an absence that NAMES ITSELF, out of
           the same vocabulary `epochAbsence` gives the hypnogram. A chart then draws a gap with a
           reason beside it, never a zero column. */
        if (rows)
          rows.push({ epoch: i, reason: epochAbsence(sig, i * step, (i + 1) * step, fs, bRange), rel: null, total: null, sef95: null, bins: null, flatShare: sh.flatShare, railShare: sh.railShare });
        continue;
      }
      tot.push(b.total);
      covers.push(b.bandCover);
      if (b.sef95 != null) sefs.push(b.sef95);
      /* ∅ · an epoch whose power sits outside the five bands gives NO shares, and its row names why.
         Its total and its edge are still measured, so both stay in. */
      if (!(b.bandCover >= BAND_COVER_FLOOR)) {
        noBand++;
        if (rows) rows.push({ epoch: i, reason: 'no-band-power', rel: null, total: b.total, sef95: b.sef95, bins: b.bins, flatShare: sh.flatShare, railShare: sh.railShare });
        continue;
      }
      if (rows) rows.push({ epoch: i, reason: null, rel: b.rel, total: b.total, sef95: b.sef95, bins: b.bins, flatShare: sh.flatShare, railShare: sh.railShare });
      for (k in per) per[k].push(b.rel[k]);
      /* ∅ · A THETA SHARE THAT PRINTS AS 0.0 % IS NO DIVISOR. The θ row publishes the share at
         `pct1` precision, so a share under 0.05 % reads 0.0 % there, and α over it published a ratio
         of tens of thousands beside that row (Tern batch 167 F2). The epoch leaves the ratio's
         population, and a night with no such epoch keeps `no-epoch-with-theta-power`. */
      if (pct1(b.rel.theta) > 0) ratio.push(b.rel.alpha / b.rel.theta);
    }
    if (sink) sink.series = rows;
    out.population.withBands = tot.length;
    out.population.shareEpochs = per.delta.length;
    out.population.noBandPowerEpochs = noBand;
    out.population.ratioEpochs = ratio.length;
    out.population.sefEpochs = sefs.length;
    if (!tot.length) {
      out.reason = 'no-analyzable-epoch';
      return out;
    }
    out.totalPower = roundPower(median(tot));
    out.bandCover = pct1(median(covers));
    /* ∅ · the edge is measured over every epoch with a spectrum, the shares over those with band
       power. Computed first, so a night that refuses its shares still publishes its edge. */
    if (sefs.length) out.sef95 = +median(sefs).toFixed(2);
    else out.sefReason = 'no-epoch-with-a-spectral-edge';
    if (!per.delta.length) {
      out.relReason = 'no-band-power';
      out.ratioReason = 'no-band-power';
      return out;
    }
    /* ONE MEDIAN PER BAND, each over the same epochs but taken independently, so the five shares do
       NOT sum to 100 %. A consumer drawing them as one stacked whole has to scale them by their own
       sum and say so, which is why `relSum` is PUBLISHED here rather than left to be re-derived from
       five rounded numbers. `alphaRel` and `thetaRel` stay as their own keys: they are registry
       metrics with their own grades, and `rel` is a projection beside them, never their source. */
    out.rel = { delta: null, theta: null, alpha: null, sigma: null, beta: null };
    out.relSum = 0;
    for (k in per) {
      out.rel[k] = pct1(median(per[k]));
      out.relSum += out.rel[k];
    }
    out.relSum = +out.relSum.toFixed(1);
    out.alphaRel = out.rel.alpha;
    out.thetaRel = out.rel.theta;
    if (ratio.length) out.alphaTheta = round3(median(ratio));
    else out.ratioReason = 'no-epoch-with-theta-power';
    /* (The edge above: an epoch whose cumulative power never reaches 95 % inside the ceiling yields
       NO edge, so it is left out and counted rather than entered at the ceiling.) */
    return out;
  }

  /* ── THE SPINDLE DETECTOR ──────────────────────────────────────────────────────────────────────
     The registry declared `spindleDensity` from the start and this engine REFUSED it, for the
     reason `no-spindle-detector`: a sigma-band share is not a spindle count. This is the detector,
     and it is a RELATIVE-ENVELOPE rule rather than a published algorithm.

     WHY A RELATIVE THRESHOLD, AND WHY PER EPOCH. A spindle is a 0.5 s to 3 s burst in the 11-16 Hz
     band, and its amplitude against the background is what an expert sees. An absolute microvolt
     threshold cannot travel between an EDF whose channel is in µV and a synthetic frame whose unit
     is undeclared, so every threshold here is a MULTIPLE of the enclosing epoch's own median
     envelope. The epoch is the baseline unit because the background itself moves with the stage:
     N2 carries a standing sigma rhythm and N3 carries almost none, so one night-wide threshold
     would fire continuously in N2 and never in N3.

     THE RULE CAN RETURN ZERO, and that is the point of a multiple rather than a percentile. A
     percentile threshold puts a fixed share of every night above the line, so it manufactures a
     density over a signal with no spindle in it. A multiple of the median finds nothing in a
     uniform envelope.

     ∅ · A HOLE ENTERS THE FILTER AS ZERO AND ENTERS THE MASK. An IIR filter needs a finite input,
     and one non-finite sample would otherwise poison every later output. So a non-finite sample is
     filtered as 0 and recorded in `mask`, and every detection that touches a masked sample, or sits
     within `SPINDLE.holeGuardSec` of one, is DROPPED. No substituted zero reaches a reported
     number; `population.excludedByHole` counts what the guard removed.

     WHAT HAS JUDGED THIS DETECTOR. Its multiples are tuned against the overnight simulator's planted
     spindles, which ride a constant 13.5 Hz carrier in N2. One read against an expert exists, of
     2026-12-24 (pre-statements/2026-12-23-prist-spindle-count.md), and the rule FAILED it: precision
     0.304, recall 0.894, a median of 2.59 detections for each mark, over 8 excerpts and 322 marks. It
     counts too many spindles. That read used the rule before the epoch-edge repair below. The metric is
     `heuristic` and never `emerging`, whatever its agreement with our own generator. The stamped text
     forbids a tune of these multiples on that set. Marks: DREAMS Sleep Spindles Database, credit and
     licence in THIRD-PARTY.md. */
  var SPINDLE = {
    loHz: 11,
    hiHz: 16,
    envSec: 0.25,
    hiMult: 2.0,
    loMult: 1.4,
    minSec: 0.4,
    maxSec: 3.0,
    mergeSec: 0.2,
    holeGuardSec: 1.0,
    /* THE STAGES A SPINDLE IS COUNTED IN, in the stager's own vocabulary. A spindle is an NREM
       graphoelement, and this stager names two NREM classes rather than three. */
    stages: { light: 1, deep: 1 }
  };

  /* An RBJ bandpass biquad, constant 0 dB peak gain, centred on the spindle band. ONE section: at
     Q = f0/(hi-lo) its skirts already put the N2 delta carrier under 4 % of its passband gain, and a
     cascade would narrow the -3 dB band away from the 11-16 Hz the metric names. */
  function spindleBiquad(fs) {
    var f0 = (SPINDLE.loHz + SPINDLE.hiHz) / 2,
      q = f0 / (SPINDLE.hiHz - SPINDLE.loHz),
      w0 = (2 * Math.PI * f0) / fs,
      alpha = Math.sin(w0) / (2 * q),
      a0 = 1 + alpha;
    return { b0: alpha / a0, b2: -alpha / a0, a1: (-2 * Math.cos(w0)) / a0, a2: (1 - alpha) / a0 };
  }

  /* The 11-16 Hz envelope: one biquad pass, then a centred moving RMS. `mask[i]` is 1 where the
     input sample was not finite. */
  function spindleEnvelope(sig, fs) {
    var n = sig.length,
      c = spindleBiquad(fs),
      band = new Float64Array(n),
      mask = new Uint8Array(n),
      x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0,
      i,
      x,
      y;
    for (i = 0; i < n; i++) {
      x = sig[i];
      if (!isFinite(x)) {
        mask[i] = 1;
        x = 0;
      }
      y = c.b0 * x + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      band[i] = y;
    }
    var w = Math.max(1, Math.round(SPINDLE.envSec * fs)),
      half = w >> 1,
      env = new Float64Array(n),
      acc = 0;
    for (i = 0; i < n; i++) {
      acc += band[i] * band[i];
      if (i >= w) acc -= band[i - w] * band[i - w];
      if (i >= w - 1) env[i - half] = Math.sqrt(acc / w);
    }
    for (i = 0; i < half; i++) env[i] = env[half];
    for (i = n - half; i < n; i++) env[i] = env[n - half - 1];
    return { env: env, mask: mask, width: w };
  }

  function detectSpindles(sig, fs, hypnogram) {
    var out = {
      spindles: [],
      density: null,
      byStage: { light: null, deep: null },
      reason: null,
      /* ∅ · EVERY STAGED EPOCH LEAVES A COUNT BEHIND (EG-6). `stagedEpochs` is the population the
         other three partition with `eligibleEpochs`: a staged epoch is eligible, too short to
         hold the shortest spindle, or without a baseline. Before this the zero-baseline skip was
         silent and a night of flat NREM epochs answered `no-staged-nrem-epoch`, a reason about a
         staging that had happened. `runBaselineEpochs` is not a partition member — it counts the
         eligible epochs whose baseline left a counted run out, which is reduced coverage and not
         a refusal. */
      population: {
        eligibleEpochs: 0,
        eligibleMin: 0,
        /* ∅ · THE PART OF THE ELIGIBLE SPAN THE BASELINE READ (residue
           2026-12-07-eegdex-eligiblemin-counts-whole-epochs-over-a-dropped-baseline). `eligibleMin`
           is the SPAN of the eligible epochs, and an epoch holding a 20 s counted flat run occupies
           its whole 30 s while 10 s of it was read. A rate over the span therefore reads low by the
           share the runs took. `coveredMin` sums the samples no counted run holds, and the two
           travel together so a reader sees the share rather than inferring it. The rates below
           divide by the COVERED minutes, because a density is a count over the signal that could
           hold it. */
        coveredMin: 0,
        stageCoveredMin: { light: 0, deep: 0 },
        stageEpochs: { light: 0, deep: 0 },
        excludedByHole: 0,
        /* Null until an epoch is searched: a 0 says that the search ran and found none. */
        detections: null,
        stagedEpochs: 0,
        shortEpochs: 0,
        noBaselineEpochs: 0,
        runBaselineEpochs: 0
      }
    };
    if (!sig || !sig.length) {
      out.reason = 'no-samples';
      return out;
    }
    if (!(fs > 0)) {
      out.reason = 'no-sample-rate';
      return out;
    }
    if (!hypnogram || !hypnogram.length) {
      out.reason = 'no-hypnogram';
      return out;
    }
    var spe = Math.round(EPOCH_SEC * fs),
      e = spindleEnvelope(sig, fs),
      env = e.env,
      mask = e.mask,
      guard = Math.round(SPINDLE.holeGuardSec * fs),
      minN = Math.round(SPINDLE.minSec * fs),
      maxN = Math.round(SPINDLE.maxSec * fs),
      mergeN = Math.round(SPINDLE.mergeSec * fs),
      /* THE COVERED SAMPLES, in samples rather than minutes: the sum stays exact and the two
         published fields round once at the end. */
      coveredN = 0,
      stageCoveredN = { light: 0, deep: 0 },
      ep,
      i,
      j;
    var anyStage = false,
      runs = [],
      baseOf = {};
    /* ONE SPINDLE IS ONE DETECTION, AND IT BELONGS TO THE EPOCH OF ITS ONSET (Swift F11). The search
       was bounded by the epoch before, so a spindle across a boundary was judged as two halves: both
       counted, or a half under the floor was lost. The runs are now collected over a stretch of
       adjacent eligible epochs, and judged when the stretch ends. A short dip merges, also across a
       boundary. A run is kept only when one sample passes the HIGH threshold of the epoch that
       sample lies in, and the width lands in the duration window. A run that starts or ends at the
       edge of the stretch keeps only the part inside it, because no baseline exists beyond. */
    function flushRuns() {
      var merged = [],
        q;
      for (q = 0; q < runs.length; q++) {
        if (merged.length && runs[q][0] - merged[merged.length - 1][1] <= mergeN) merged[merged.length - 1][1] = runs[q][1];
        else merged.push(runs[q]);
      }
      runs = [];
      for (q = 0; q < merged.length; q++) {
        var a = merged[q][0],
          b = merged[q][1],
          w2 = b - a;
        if (w2 < minN || w2 > maxN) continue;
        var ratio = 0,
          holed = false;
        for (j = a; j < b; j++) ratio = Math.max(ratio, env[j] / baseOf[Math.floor(j / spe)]);
        for (j = Math.max(0, a - guard); j < Math.min(sig.length, b + guard); j++) {
          if (mask[j]) {
            holed = true;
            break;
          }
        }
        if (ratio <= SPINDLE.hiMult) continue;
        if (holed) {
          out.population.excludedByHole++;
          continue;
        }
        var on = Math.floor(a / spe);
        out.spindles.push({
          atSec: +(a / fs).toFixed(3),
          durSec: +(w2 / fs).toFixed(3),
          peakRatio: +ratio.toFixed(2),
          epoch: on,
          stage: hypnogram[on].stage
        });
      }
    }
    for (ep = 0; ep < hypnogram.length; ep++) {
      var st = hypnogram[ep] ? hypnogram[ep].stage : null;
      if (st) anyStage = true;
      if (!st || !SPINDLE.stages[st]) continue;
      out.population.stagedEpochs++;
      var from = ep * spe,
        to = Math.min(sig.length, from + spe);
      if (to - from < minN) {
        out.population.shortEpochs++;
        continue;
      }
      /* The epoch's OWN median envelope is the baseline, over a 4-sample decimation: a median is a
         rank statistic, so a regular quarter of the epoch moves it by less than its own rounding.
         ∅ · THE BASELINE IS TAKEN OVER THE SIGNAL AND NOT OVER A COUNTED RUN (EG-6). The decimated
         samples a flat run holds are left out, because a run is a dead electrode and not a quiet
         background: averaging one in pulls the baseline toward the run's own value and inflates
         every `peakRatio` the epoch publishes. A rail run needs the road's declared bounds, which
         this detector is not given, so only flat runs are read here. An epoch with nothing left is
         an epoch with NO BASELINE — it is counted and skipped, never scored against a run. */
      var rm = countedRunMask(sig, from, to, fs),
        dropped = 0;
      var samp = [];
      for (i = from; i < to; i += 4) {
        if (rm && rm[i - from]) {
          dropped++;
          continue;
        }
        /* A sample of a hole entered the filter as 0. It is no background, so it leaves the baseline. */
        if (!mask[i]) samp.push(env[i]);
      }
      var base = median(samp);
      if (!(base > 0)) {
        out.population.noBaselineEpochs++;
        continue;
      }
      out.population.eligibleEpochs++;
      if (dropped) out.population.runBaselineEpochs++;
      out.population.stageEpochs[st]++;
      /* THE COVERED SAMPLES OF THIS EPOCH, at the full rate. `dropped` above counts the DECIMATED
         samples the baseline left out, which is a quarter of them, so it cannot state a span. */
      var maskedN = 0;
      for (i = from; i < to; i++) if (mask[i] || (rm && rm[i - from])) maskedN++;
      coveredN += to - from - maskedN;
      stageCoveredN[st] += to - from - maskedN;
      /* Runs above the LOW threshold of the epoch each sample lies in. An eligible epoch beside this
         one continues the search, so a run can cross the boundary between them. */
      baseOf[ep] = base;
      var lo = SPINDLE.loMult * base;
      if (!(baseOf[ep - 1] > 0)) flushRuns();
      for (i = from; i < to; i++) {
        if (!(env[i] > lo)) continue;
        var last = runs.length ? runs[runs.length - 1] : null;
        if (last && last[1] === i) last[1] = i + 1;
        else runs.push([i, i + 1]);
      }
    }
    flushRuns();
    if (out.population.eligibleEpochs) out.population.detections = out.spindles.length;
    out.population.eligibleMin = +((out.population.eligibleEpochs * EPOCH_SEC) / 60).toFixed(2);
    out.population.coveredMin = +(coveredN / fs / 60).toFixed(2);
    out.population.stageCoveredMin.light = +(stageCoveredN.light / fs / 60).toFixed(2);
    out.population.stageCoveredMin.deep = +(stageCoveredN.deep / fs / 60).toFixed(2);
    if (!out.population.eligibleEpochs) {
      /* ∅ · THE REASON NAMES THE FACT THAT HELD, and never a neighbouring one (EG-6). A night with
         staged NREM epochs did not fail to stage them, so `no-staged-nrem-epoch` is true of one
         case only. A single cause is named when it accounts for EVERY staged epoch; a mixture
         names neither of them, and `population` carries the split in both cases. */
      var pop = out.population;
      /* A NIGHT WITH NO STAGED EPOCH AT ALL IS ITS OWN FACT (reviewer item 921). A model that refuses
         the whole import leaves each stage null. `no-staged-nrem-epoch` then sent a reader to a
         staging that never ran. */
      if (!pop.stagedEpochs) out.reason = anyStage ? 'no-staged-nrem-epoch' : 'no-staged-epoch';
      else if (pop.noBaselineEpochs === pop.stagedEpochs) out.reason = 'no-baseline-in-any-staged-epoch';
      else if (pop.shortEpochs === pop.stagedEpochs) out.reason = 'every-staged-epoch-too-short';
      else out.reason = 'no-eligible-staged-epoch';
      return out;
    }
    /* THE RATE DIVIDES BY THE COVERED MINUTES, never by the span, and it divides by the UNROUNDED
       minutes: `coveredMin` is published to two decimals, so an epoch that kept a handful of
       samples would publish 0.00 and a rate over the published field would read Infinity. An
       eligible epoch holds at least one unmasked sample, because an all-masked epoch has no
       baseline and left above, so the unrounded divisor is above zero whenever `eligibleEpochs` is. */
    out.density = +(out.spindles.length / (coveredN / fs / 60)).toFixed(3);
    var perStage = { light: 0, deep: 0 };
    for (i = 0; i < out.spindles.length; i++) perStage[out.spindles[i].stage]++;
    for (var k in perStage) {
      var mins = stageCoveredN[k] / fs / 60;
      out.byStage[k] = mins > 0 ? +(perStage[k] / mins).toFixed(3) : null;
    }
    return out;
  }

  /* ── INGEST: EDF, the format the fleet already reads ───────────────────────────────────────────
     Public sleep-EEG ships as EDF/EDF+, and `cpapdex-edf.js` already holds a general EDF reader plus
     the EDF clock rule (the two-digit-year clipping at 85 and a round-trip check that rejects a
     Feb-30). This node reads its EEG channel out of that reader instead of parsing the bytes twice.

     NO SILENT FALLBACK. The reader lives in another module, so a realm that did not load it gets a
     NAMED refusal. A guard that quietly returned null here would turn a load-order bug into "this
     file has no EEG", which is the same class of lie one layer up. */
  /* `EEG` may carry a number (`EEG1`, `EEG_1`), so it needs no word end before a digit or an underscore.
     T3 to T6 are the old names of the temporal electrodes T7, T8, P7 and P8. */
  var EEG_LABEL_RE = /\b(?:EEG(?![a-z])|(?:C3|C4|O1|O2|F3|F4|F7|F8|T3|T4|T5|T6|T7|T8|P7|P8|Fp1|Fp2|Fpz|Cz|Pz|AF7|AF8|TP9|TP10)\b)/i;
  /* WHAT MAY STAND FOR AN EEG CHANNEL (Tern #23910, finding N1 of #23877). A bare electrode name is a
     weak match: `O2` is an occipital site and also the first word of `O2 Sat`, and a header that put the
     oxygen channel first had it staged as a full hypnogram. So a label is a candidate when the pattern
     matches, when it does not name another signal, and when its STATED unit is a voltage.
     ∅ · AN ABSENT UNIT REFUSES NOTHING: many headers leave the field blank, and a blank is no statement
     that the channel is something else. The frame then says `unit-not-stated`. */
  var EEG_WORD_RE = /\bEEG(?![a-z])/i, // the word rule of EEG_LABEL_RE, so `EEG1` and `EEG_1` carry the word too
    OTHER_SIGNAL_RE = /ECG|EKG|EMG|EOG|\bLEG/i,
    /* One optional prefix sign before the `V`. The micro sign arrives as U+00B5, U+03BC, `u`, or the
       replacement character of a reader that could not decode the byte. The reader makes one character
       of each byte, so a UTF-8 micro sign arrives as two: C2 B5, or CE BC for the Greek letter. The
       header field holds 8 characters, so `microvolt` arrives as `microvol`. */
    VOLT_UNIT_RE = /^(?:[munµμ?\uFFFD]|\u00C2\u00B5|\u00CE\u00BC|(?:micro|milli|nano)-?)?V(?:ol(?:ts?)?)?$/i;
  function eegUnitState(dim) {
    var u = dim == null ? '' : String(dim).trim();
    return u === '' ? 'not-stated' : VOLT_UNIT_RE.test(u) ? 'voltage' : 'not-voltage';
  }
  /* The pick over the header, in the header's own order: `{ pick, rule, candidates, unitRefused }`.
     A label with the word `EEG` goes before a bare electrode name, and header order decides inside one
     class. `rule` says which of the two decided. */
  function eegPickChannel(labels, signals) {
    var out = { pick: null, rule: 'first-eeg-label-in-header-order', candidates: [], unitRefused: [] },
      worded = null,
      i;
    for (i = 0; i < labels.length; i++) {
      var word = EEG_WORD_RE.test(labels[i]);
      if (!EEG_LABEL_RE.test(labels[i]) || (!word && OTHER_SIGNAL_RE.test(labels[i]))) continue;
      if (eegUnitState(signals[labels[i]].dim) === 'not-voltage') {
        out.unitRefused.push(labels[i]);
        continue;
      }
      out.candidates.push(labels[i]);
      if (word && worded === null) worded = labels[i];
    }
    if (!out.candidates.length) return out;
    out.pick = worded === null ? out.candidates[0] : worded;
    if (out.pick !== out.candidates[0]) out.rule = 'eeg-word-before-electrode-name';
    return out;
  }

  /* ── EDF+D: EACH RECORD AT ITS OWN ONSET (Tern batch 190 F1, EF-1) ──────────────────────────
     An `EDF+D` file states the onset of every data record, and the reader decodes the records end to
     end. Placed by index, a 637 s gap the file declares became four adjacent epochs and a 120 s night.
     This places each record at its onset and writes NaN over the declared gap, as `ingestMuseRaw`
     does for a lost record. `epochAbsence` then names an epoch over the gap `partial-hole` or
     `signal-absent`, and the band and spectrogram paths refuse it through the rules they carry.
     A discontinuity refuses and reduced coverage annotates (owner ruling 2026-09-17).
     The repair is the NARROW one Kestrel accepted (#12634). An onset list that does not parse,
     overlaps or spans more than `EDF_ONSET_SPAN_MAX_SEC` keeps the records end to end and names the
     reason in `recordTime.reason`. It does not refuse the file. An `EDF+D` file with no gap keeps
     every sample. */
  var EDF_ONSET_SPAN_MAX_SEC = 72 * 3600;
  function edfPlaceRecords(edf, ch) {
    var cont = edf.continuity == null ? null : edf.continuity;
    var out = { samples: ch.data, shiftSec: 0, time: { continuity: cont, placed: 'end-to-end', reason: null, gapCount: 0, gapSec: 0, gaps: [] } };
    if (cont !== 'D') {
      /* A CONTINUOUS FILE STATES THE FRACTION OF ITS START in the onset of its first record, because the
         header stamp holds whole seconds. That onset is from 0 to below 1 s. Another value contradicts the
         header stamp, so it moves nothing and is named. */
      var first = cont === 'C' && edf.startOnsetSec != null ? edf.startOnsetSec : null;
      if (first === null) return out;
      if (first >= 0 && first < 1) out.shiftSec = first;
      else out.time.reason = 'start-onset-out-of-range';
      return out;
    }
    var on = edf.recordOnsets,
      nRec = edf.recordsRead,
      spr = ch._spr,
      dur = edf.recDurSec,
      fs = ch.fs,
      r;
    if (!Array.isArray(on) || !(nRec > 0) || on.length !== nRec || !(spr > 0) || !(dur > 0) || !(fs > 0)) {
      out.time.reason = 'record-onsets-unreadable';
      return out;
    }
    var half = 0.5 / fs;
    for (r = 0; r < nRec; r++) {
      if (on[r] == null || !isFinite(on[r])) {
        out.time.reason = 'record-onset-unreadable';
        return out;
      }
      if (r > 0 && on[r] < on[r - 1] + dur - half) {
        out.time.reason = 'record-onsets-overlap';
        return out;
      }
    }
    var span = on[nRec - 1] - on[0] + dur;
    if (span > EDF_ONSET_SPAN_MAX_SEC) {
      out.time.reason = 'record-onset-span-implausible';
      return out;
    }
    out.time.placed = 'onsets';
    out.shiftSec = on[0];
    var gaps = [],
      gapCount = 0,
      gapSec = 0;
    for (r = 1; r < nRec; r++) {
      var g = on[r] - (on[r - 1] + dur);
      if (g <= half) continue;
      gapCount++;
      gapSec += g;
      if (gaps.length < 64) gaps.push({ afterRecord: r - 1, firstSample: Math.round((on[r - 1] + dur - on[0]) * fs), samples: Math.round(g * fs), sec: +g.toFixed(6) });
    }
    out.time.gapCount = gapCount;
    out.time.gapSec = +gapSec.toFixed(6);
    out.time.gaps = gaps;
    if (!gapCount) return out;
    var placed = new Float32Array(Math.round((on[nRec - 1] - on[0]) * fs) + spr);
    placed.fill(NaN);
    for (r = 0; r < nRec; r++) placed.set(ch.data.subarray(r * spr, (r + 1) * spr), Math.round((on[r] - on[0]) * fs));
    out.samples = placed;
    return out;
  }

  /* WHERE A TRUNCATED FILE LOST ITS RECORDS (Tern batch 190 F1). A payload that ends inside a
     record lost its end, so the position is `end`, the case the power-loss flag exists for. A payload of whole
     records that falls short of the declared count does not say where the absent records sat:
     the position is `null` and the reason says the bytes did not measure it. */
  function edfLossPosition(edf) {
    if (edf.truncated !== true) return { position: null, reason: null };
    if (edf.partialTail === true) return { position: 'end', reason: null };
    return { position: null, reason: 'record-loss-position-unmeasured' };
  }

  function ingestEDF(arrayBuffer, opts) {
    opts = opts || {};
    var lib = opts.edf || (typeof global !== 'undefined' && global ? global.CpapEdf : null);
    if (!lib || typeof lib.readEDF !== 'function') return { ok: false, reason: 'edf-reader-absent' };
    var edf = lib.readEDF(arrayBuffer);
    if (!edf || !edf.signals) return { ok: false, reason: 'edf-unreadable' };
    var labels = Object.keys(edf.signals),
      auto = eegPickChannel(labels, edf.signals),
      pick = auto.pick;
    if (opts.channel) {
      if (labels.indexOf(opts.channel) < 0) return { ok: false, reason: 'named-channel-absent', channels: labels };
      pick = opts.channel;
      if (eegUnitState(edf.signals[pick].dim) === 'not-voltage') return { ok: false, reason: 'named-channel-not-voltage', channel: pick, unit: edf.signals[pick].dim, channels: labels };
    }
    if (!pick) return { ok: false, reason: auto.unitRefused.length ? 'eeg-label-not-voltage' : 'no-eeg-channel', channels: labels };
    /* THE PICK RULE IS STATED, NOT IMPLIED (row `2026-11-30-eegdex-channel-pick-follows-edf-header-order`).
       `eegPickChannel` ranks the word `EEG` over a bare electrode name and ranks no derivation over
       another, so on a file with two EEG labels the header order decides which one stages: 5,081 of 5,136
       SHHS1 headers carry more than one (board #10281). Every successful ingest names its rule and every
       candidate, so a reader sees that another derivation sat in the file. */
    var candidates = auto.candidates;
    var rule = opts.channel ? 'named' : auto.rule;
    var ch = edf.signals[pick];
    /* §∅ — the reader writes `fs: null` when the record duration is zero, which means "no periodic
       sampling", not "zero hertz". A rate we do not have is not recoverable from a sample count. */
    if (!ch || !(ch.fs > 0)) return { ok: false, reason: 'no-sample-rate', channel: pick, channels: labels };
    if (!ch.data || !ch.data.length) return { ok: false, reason: 'channel-empty', channel: pick, channels: labels };
    var clk = typeof lib.parseEdfClock === 'function' ? lib.parseEdfClock(edf.startDate, edf.startTime) : null;
    var place = edfPlaceRecords(edf, ch),
      loss = edfLossPosition(edf);
    return {
      ok: true,
      samples: place.samples,
      fs: ch.fs,
      /* §🔒.6 — an unparseable header stamp is `null`, never now() and never a date invented from the
         file. Each epoch's `tMs` is then null too, and the export says so rather than guessing. */
      t0Ms: clk ? clk.t0Ms + Math.round(place.shiftSec * 1000) : null,
      offsetMin: clk ? clk.offsetMin : null,
      t0Reason: clk ? null : 'edf-header-stamp-unparseable',
      recordTime: place.time,
      lossPosition: loss.position,
      lossReason: loss.reason,
      channel: pick,
      channels: labels,
      channelRule: rule,
      channelCandidates: candidates,
      unit: ch.dim || null,
      unitReason: eegUnitState(ch.dim) === 'not-stated' ? 'unit-not-stated' : null,
      /* THE DECLARED FULL-SCALE RANGE, which only this road has. `cpapdex-edf.js` reads `physMin`
         and `physMax` per signal out of the header, and the rail census below cannot run without
         them: a clip is a sample AT A DECLARED BOUND, never a sample that looks loud. */
      physMin: ch.physMin == null ? null : ch.physMin,
      physMax: ch.physMax == null ? null : ch.physMax,
      /* The ends of the stored sample, for a header whose declared range is a scale (`railRangeOf`). */
      storedMin: ch.storedMin == null ? null : ch.storedMin,
      storedMax: ch.storedMax == null ? null : ch.storedMax,
      truncated: edf.truncated === true,
      /* THE RECORD COUNTS BESIDE THE FLAG (Tern batch 52 C4). `numRecords` is the count the header
         declares (or the count the file size gives when the header says -1), and `recordsRead` is
         the whole records the reader decoded. A file cut from 1800 to 1200 records reads 1200 of
         1800, so its export cannot pass for a complete 1200-record night. */
      recordsRead: edf.recordsRead == null ? null : edf.recordsRead,
      numRecords: edf.numRecords == null ? null : edf.numRecords,
      source: 'edf'
    };
  }

  /* ── THE RAW MUSE FRAME INGEST ─────────────────────────────────────────────────────────────────
     The capture host writes one notification per line of `<base>_RAW.txt` as
     `<host stamp>;<device ns>;<packet counter>;<payload length>;<payload hex>`, and `muse-frame.js`
     tokenises a payload into records. This function turns that file into the SAME frame `compute`
     already consumes from `ingestEDF`, so the analysis path below is reached by two readers and
     written once.

     NO SILENT FALLBACK, for the same reason `ingestEDF` has none: both the frame reader and the
     clock live in other modules, so a realm that did not load one gets a NAMED refusal rather than
     "this file has no EEG".

     §∅ — A LOST RECORD BECOMES NaN, NOT A NUMBER. The samples inside a dropped notification were
     never measured, so this writes `NaN` at each absent sample index and advances the position.
     `epochAbsence` already scans `!isFinite` and answers `partial-hole` or `signal-absent`, so a
     dropout reaches the node's existing refusal vocabulary and needs no new reason key. Dropping the
     gap instead would splice two stretches of signal into one epoch and move every stamp after it.

     THE GAP IS MEASURED FROM THE EEG RECORD'S OWN INDEX, NOT THE NOTIFICATION COUNTER. One
     notification carries records of several tags, so a gap of k notifications is NOT k EEG records.
     The per-tag `index` steps by one from one record of THAT tag to the next, modulo 256, so on its
     own it cannot tell a loss of 924 records from a loss of 156. The device time in the packet header
     gives the whole count. The two must agree modulo 256, and a step the index does not confirm is a
     stale header and not a gap (`museGap`).

     TWO EVENTS ARE NOT A LOSS. The link can deliver one packet twice. Its records step the index AND
     the device time back by the same count, so they are old copies and are dropped: the modulo alone
     turns that step back into 254 lost records. A stream
     that restarts inside a file puts the counter and the index back to 0, so no counter measures the
     silence and the device time alone does, held against the host stamps. */
  var MUSE_GAP_HOST_TOL_NS = 10e9, // a counted loss past one index cycle sits this close to the host gap
    MUSE_RESTART_TOL_NS = 2e9, // past this the device clock itself moved at the restart
    MUSE_HOLE_MAX_NS = 12 * 3600e9, // a longer hole is a seam between two recordings and is not filled
    MUSE_RATIO_MIN_PACKETS = 64, // fewer packets than this state no EEG records per packet
    MUSE_WITNESS_TOL = 0.1, // the packet witness agrees within a tenth of the device count,
    MUSE_WITNESS_MIN = 16; // or within 16 records, which is a few packets at the edges of the loss

  /* THE THIRD WITNESS OF A LOSS: THE PACKET COUNTER (Tern #23927, finding MU1 of #23911). When the host
     clock steps inside a dropout, the index and the device time agree and the host gap does not, and the
     reader then took the host gap: 300 lost records became a hole of an hour. The packet counter decides
     between the two.
     A PACKET IS NOT A RECORD, because one packet carries records of several tags. `eegPerPacket` is the
     ratio this file showed before the loss, and it turns the packet loss into EEG records. The counter
     turns over at 65536, so a device count that needs a whole turn is no count this witness can confirm.
     Across a file seam, an unreadable row or a blank counter the packet loss is a part of the whole, so
     it falls short of the device count and confirms nothing.
     IT NEEDS NO HOST CLOCK. With no host stamp beside the loss, this counter is the only witness past one
     turn of the index, and without it 300 lost records read as 44 (Tern #25393). */
  function musePacketsConfirm(cur, missed) {
    if (!(cur.eegPerPacket > 0)) return false;
    var tol = Math.max(MUSE_WITNESS_MIN, MUSE_WITNESS_TOL * missed);
    if ((missed + tol) / cur.eegPerPacket >= 65536) return false;
    return Math.abs(cur.packetLoss * cur.eegPerPacket - missed) <= tol;
  }

  /* One EEG record against the one before it: `{ missed, spanNs, restart }`. `missed` is the count of
     records between the two. `spanNs` is the device time between them, or `null` when the header does
     not confirm one and the fold of the tick is the only reading left. */
  /* THE RESTART ARM, reached from two places. `spanNs` is the silence this seam carries, measured
     from whichever clock the caller could still read.

     ∅ · A BACKWARD STEP IS A DISCONTINUITY, NEVER A SILENCE OF ZERO (owner ruling 2026-09-17). The
     clamp this replaced read `Math.max(0, ...)`, so a host column that stepped back published
     `missed: 0` and the frame wrote no mark at all. A negative span measures nothing, so the span
     goes back to `null` and `backward` says which seam it was. `ingestMuseRaw` then lists the sample
     offset, and `analyze` refuses the one epoch that holds it with the reason `clock-seam`.
     A SUB-RECORD FORWARD STEP STILL FLOORS AT 0, which is not the same case: the two records are
     adjacent and nothing is between them. */
  function museRestart(lib, out, spanNs) {
    out.restart = true;
    if (spanNs < 0) {
      out.backward = true;
      out.stepMs = Math.round(spanNs / 1e6);
      out.missed = 0;
      out.spanNs = null;
      return;
    }
    out.spanNs = spanNs;
    out.missed = Math.max(0, Math.round(spanNs / lib.EEG_RECORD_NS) - 1);
  }

  function museGap(lib, prev, cur) {
    var m8 = lib.lostBetween(prev ? prev.index : null, cur.index),
      out = { missed: m8, spanNs: null, restart: false, old: false, backward: false };
    if (!prev) return out;
    var hostNs = prev.hostMs == null || cur.hostMs == null ? null : (cur.hostMs - prev.hostMs) * 1e6;
    /* ∅ · A HEADER BASE OF 0 IS NOT A SILENCE OF 0. The arms below need both header bases to read the
       device clock, and the early return here used to skip the restart arm with them. A reconnect
       whose first packet carries device time 0 therefore kept the modulo index count, which reads 0
       across a contiguous reconnect: no hole, `restarts 0`, `gapCount 0`, and every later epoch 30 s
       early on a real two-file night. The host column is a SECOND clock (§🔒.7), and a broken
       sequence with a host stamp on both sides still measures its own silence. */
    if (!(prev.base > 0) || !(cur.base > 0)) {
      if (cur.seqBroken && hostNs !== null) museRestart(lib, out, hostNs);
      return out;
    }
    var dNs = (cur.base - prev.base) * lib.WRAP_NS + (lib.signedTick(cur.tick) - lib.signedTick(prev.tick)) * lib.NS_PER_TICK,
      n = Math.round(dNs / lib.EEG_RECORD_NS);
    var agree = (n - 1 - m8) % 256 === 0;
    if (agree && n < 1 && n > -256) out.old = true;
    else if (agree && n >= 1 && (n <= 256 || (hostNs !== null && Math.abs(hostNs - dNs) <= MUSE_GAP_HOST_TOL_NS) || musePacketsConfirm(cur, n - 1))) {
      out.missed = n - 1;
      out.spanNs = dNs;
    } else if (cur.seqBroken && hostNs !== null) {
      museRestart(lib, out, Math.abs(hostNs - dNs) > MUSE_RESTART_TOL_NS ? hostNs : dNs);
    }
    return out;
  }

  function ingestMuseRaw(text, opts) {
    opts = opts || {};
    var lib = opts.frame || (typeof global !== 'undefined' && global ? global.MuseFrame : null);
    if (!lib || typeof lib.parseRawRows !== 'function') return { ok: false, reason: 'frame-reader-absent' };
    /* §🔒.2 — ONE parser. The row's host stamp is handed out as text by the frame reader precisely so
       that this node parses it through `DexClock` and nothing hand-rolls a second stamp reader. */
    var ckLib = opts.clock || (typeof global !== 'undefined' && global ? global.DexClock : null);
    if (!ckLib || typeof ckLib.parseTimestamp !== 'function') return { ok: false, reason: 'clock-absent' };

    /* ONE NIGHT, SEVERAL FILES. The recorder starts a new `<base>_RAW.txt` at each reconnect, so a
       night arrives as an array of texts in file order. Each seam BREAKS BOTH CHAINS, exactly as an
       unreadable row does: the packet counter restarts with the link, so its step is no loss count, and
       the restart branch below measures the silence from the host stamps instead of joining the files. */
    var texts = Array.isArray(text) ? text : [text],
      parsed = { rows: [], refused: {} },
      seams = {},
      part,
      key,
      f,
      q;
    for (f = 0; f < texts.length; f++) {
      part = lib.parseRawRows(texts[f]);
      if (f > 0 && part.rows.length && parsed.rows.length) seams[parsed.rows.length] = true;
      for (q = 0; q < part.rows.length; q++) parsed.rows.push(part.rows[q]);
      for (key in part.refused) parsed.refused[key] = (parsed.refused[key] || 0) + part.refused[key]; // absence-ok: a refusal tally starts at zero
    }
    if (!parsed.rows.length) return { ok: false, reason: 'no-row', refusedRows: parsed.refused };

    var names = [],
      i;
    for (i = 0; i < lib.EEG_CHANNELS; i++) names.push(lib.EEG_ELECTRODES[i] || 'unidentified-' + i);
    /* The default is the FIRST electrode in the order the device packs them, which is a packing fact
       and not a clinical choice: four of the eight channels are identified and the other four are
       not, so no surface here may imply a montage. `opts.channel` selects by name. */
    var pick = opts.channel == null ? names[0] : opts.channel;
    var ci = names.indexOf(pick);
    if (ci < 0) return { ok: false, reason: 'named-channel-absent', channels: names };

    var clk = new lib.TickClock(),
      out = [],
      steps = [],
      anchors = [],
      gaps = [],
      clockSeams = [],
      unparsable = {},
      eegRecords = 0,
      lostRecords = 0,
      lostFrames = 0,
      gapCount = 0,
      repeats = 0,
      restarts = 0,
      prev = null,
      prevSeq = null,
      prevTick = null,
      seqBroken = false,
      pendingLost = 0,
      packets = 0,
      packetEeg = 0,
      seq,
      base,
      cur,
      gap,
      before,
      row,
      pkt,
      rec,
      smp,
      tsec,
      missed,
      rowTick,
      /** @type {any} */ t0Row = null,
      hostMs,
      ck,
      r,
      s,
      k;

    for (i = 0; i < parsed.rows.length; i++) {
      row = parsed.rows[i];
      if (seams[i]) {
        prevSeq = null;
        seqBroken = true;
      }
      pkt = lib.tokenise(row.bytes);
      if (!pkt.packet) {
        unparsable[pkt.reason] = (unparsable[pkt.reason] || 0) + 1;
        /* §∅ — an unreadable notification breaks BOTH chains. The next row's step is then unexamined
           rather than read across a frame nobody decoded, which is what a null does here. */
        prevSeq = null;
        seqBroken = true;
        continue;
      }
      seq = lib.packetSeq(pkt.packet);
      if (row.counter == null) prevSeq = null;
      else {
        if (prevSeq !== null && seq !== prevSeq && seq !== (prevSeq + 1) % 65536) {
          seqBroken = true;
          pendingLost += (seq - prevSeq - 1 + 65536) % 65536;
        }
        prevSeq = seq;
      }
      base = lib.headerBase(pkt.packet);
      ck = ckLib.parseTimestamp(row.hostRaw, {});
      hostMs = ck && isFinite(ck.tMs) ? ck.tMs : null;
      rowTick = null;
      for (r = 0; r < pkt.packet.records.length; r++) {
        rec = pkt.packet.records[r];
        if (rec.tag !== lib.TAG_EEG) continue;
        smp = lib.eegSamples(rec);
        if (!smp) {
          unparsable['eeg-undecodable'] = (unparsable['eeg-undecodable'] || 0) + 1;
          prev = null;
          prevTick = null;
          continue;
        }
        cur = {
          index: rec.index,
          tick: rec.tick,
          base: base,
          hostMs: hostMs,
          seqBroken: seqBroken,
          packetLoss: pendingLost,
          eegPerPacket: packets >= MUSE_RATIO_MIN_PACKETS ? packetEeg / packets : null
        };
        gap = museGap(lib, prev, cur);
        /* A HOLE OF MORE THAN 12 h IS NOT FILLED. No night holds one: it is a clock that moved, or two
           recordings in one drop. The filled hole took 559 MB at 24 h and threw at 30 days. The seam
           refuses its epoch, as a backward step does, and its `cause` and `stepMs` say why. */
        if (gap.missed * lib.EEG_RECORD_NS > MUSE_HOLE_MAX_NS) {
          clockSeams.push({ firstSample: out.length, reason: 'clock-seam', cause: 'hole-over-12h', stepMs: Math.round((gap.missed * lib.EEG_RECORD_NS) / 1e6) });
          gap.missed = 0;
          gap.spanNs = null;
        }
        if (gap.old) {
          repeats++; // the link delivered one record twice
          continue;
        }
        missed = gap.missed;
        /* A restart puts the packet counter back to 0, so its step across the restart is no loss count. */
        if (gap.restart) restarts++;
        else lostFrames += pendingLost;
        /* ∅ · THE SEAM THE AXIS CANNOT CARRY. A backward host step names no span, so this writes NO
           hole and counts NO loss: nothing was lost, and the axis simply stopped being one axis. The
           sample offset travels to `analyze`, which refuses the one epoch holding it. The list has NO limit
           (Tern #23727, E1): it is what refuses, and with a limit of 64 the epoch of the 65th step got a stage. */
        if (gap.backward) clockSeams.push({ firstSample: out.length, reason: 'clock-seam', cause: 'host-clock-back', stepMs: gap.stepMs });
        pendingLost = 0;
        seqBroken = false;
        if (missed) {
          gapCount++;
          if (gaps.length < 64) gaps.push({ firstSample: out.length, records: missed, samples: missed * lib.EEG_SAMPLES });
          lostRecords += missed;
          for (k = missed * lib.EEG_SAMPLES; k > 0; k--) out.push(NaN);
        }
        before = clk.nsNow;
        clk.feed(rec.tick);
        /* The tick alone folds at 0.268 s. The header time restores the whole folds of a longer step. */
        if (gap.spanNs !== null) clk.nsNow += Math.round((gap.spanNs - (clk.nsNow - before)) / lib.WRAP_NS) * lib.WRAP_NS;
        tsec = clk.nsNow / 1e9;
        /* The rate is MEASURED from the device clock, over consecutive records with no gap between
           them. A step across a gap spans the missing records and is not an inter-record interval. */
        if (prevTick !== null && !missed) steps.push(tsec - prevTick);
        prevTick = tsec;
        prev = cur;
        for (s = 0; s < smp.length; s++) out.push(smp[s][ci]);
        if (rowTick === null) rowTick = tsec;
        if (t0Row === null) t0Row = row;
        eegRecords++;
      }
      packets++;
      for (r = 0; r < pkt.packet.records.length; r++) if (pkt.packet.records[r].tag === lib.TAG_EEG) packetEeg++;
      if (rowTick === null) continue;
      /* §🔒.7 — an anchor is `{ devMs, hostMs }` from the SAME row, and a row with no parseable host
         stamp contributes none rather than a fabricated one. */
      if (hostMs !== null) anchors.push({ devMs: rowTick * 1000, hostMs: hostMs });
    }

    lostFrames += pendingLost;
    if (!eegRecords) return { ok: false, reason: 'no-eeg-record', rows: parsed.rows.length, refusedRows: parsed.refused, unparsable: unparsable };
    /* A rate from one or two intervals is not a rate. The floor is the three `DexClock.hostAxis`
       refuses below, for the same reason: two points cannot disagree. */
    if (steps.length < 3) return { ok: false, reason: 'no-sample-rate', eegRecords: eegRecords, cleanSteps: steps.length };
    var medSec = median(steps);
    if (!(medSec > 0)) return { ok: false, reason: 'no-sample-rate', eegRecords: eegRecords, cleanSteps: steps.length };
    var fs = +(lib.EEG_SAMPLES / medSec).toFixed(4);

    /* §🔒.7 — THE RATE STAYS ON THE DEVICE CLOCK, AND THE EPOCH TIMES RIDE THE HOST AXIS.
       This block used to say that nothing had measured this device's drift. That premise is spent:
       `tools/dual-clock-rate.mjs` reads this file's two clocks since 2026-11-26, and the box session
       measured -49.9 ppm host-ms per device-ms over 4 sessions of 1.6 h to 7.4 h (the device runs
       fast). The remedy that premise guarded was never the one this node needs, which is why the
       sentence survived a correct reading of §∅.

       ⚠️ CORRECTING `fs` HERE WOULD BE A FIX IN NAME ONLY, and the arithmetic says so rather than a
       table: `compute` cuts an epoch at `Math.round(EPOCH_SEC * fs)`, which at this device's 256 Hz
       is `round(7680) = 7680`. At -49.9 ppm the corrected rate gives `round(7680.383) = 7680` — the
       SAME integer, so every epoch holds the same samples and no published number moves. A rate
       correction needs 334 Hz before it changes one sample boundary. ECGDex's `ECG_AXIS_MIN_SPAN_MS`
       is also still a measurement of the H10's crystal and not of this one, so the span gate stays
       out: this node quotes no rate to gate.

       The quantity that DOES carry the drift reaches the bus. `compute` places every epoch at
       `t0Ms + i * spe / fs`, which is device-index arithmetic, and `buildNodeExport` copies
       it into `ganglior_events[].t` and `.tMs`. At -49.9 ppm an 8 h night publishes its last stage
       transition about 1.4 s off the host timeline, so a fusion consumer pairs it against another
       device's beat on the wrong axis. §🔒.7's line is that a drawn axis may be PLACED on the host
       timeline and never SPENT as a second clock, and placing the epochs is exactly the placing half
       — the same remedy `ecgdex-dsp.js` takes for `tMsAt` and `ppgdex-dsp.js` for `relSec`.

       So the axis travels on the frame as `hostCorr`, and `compute` spends it on the epoch times
       under its own named gate. `deviceDrawn` does NOT gate it: `clock.js` publishes that flag
       ADDITIVELY, folding it into a gate reds 11 assertions, and residue
       2026-09-05-drawn-remedy-is-relabel-not-refuse recorded the `!deviceDrawn` gate as the wrong
       hypothesis. Read `independent` before `ppm`: a host column that is the device time rounded is
       not a second clock, and THAT is the gate. */
    var ax = typeof ckLib.hostAxis === 'function' ? ckLib.hostAxis(anchors, {}) : { ok: false, reason: 'host-axis-absent' };
    /* Sample 0 comes from the first EEG record, so the start stamp is the stamp of THAT row. A stream
       can open with notifications that carry no EEG, and their stamp put every epoch early. */
    var ck0 = t0Row ? ckLib.parseTimestamp(t0Row.hostRaw, {}) : null;

    return {
      ok: true,
      samples: out,
      fs: fs,
      /* §🔒.6 — an unparseable stamp on that row is `null` with a named reason, never now() and never
         a stamp borrowed from another row. */
      t0Ms: ck0 ? ck0.tMs : null,
      offsetMin: ck0 ? ck0.offsetMin : null,
      t0Reason: ck0 ? null : 'host-stamp-unparseable',
      channel: pick,
      channels: names,
      /* The candidates are the IDENTIFIED electrodes only: an `unidentified-<i>` channel is not known
         to be EEG, so it is never offered as one. The default is a packing fact (the comment at the
         pick says why), and the rule says so. */
      channelRule: opts.channel == null ? 'first-electrode-in-packing-order' : 'named',
      channelCandidates: names.filter(function (n, k) {
        return !!lib.EEG_ELECTRODES[k];
      }),
      /* NO DECLARED RANGE ON THIS ROAD. A Muse notification carries a payload and no full-scale
         declaration, so the rail cell reads `not-applicable` rather than a zero (board #9467). */
      physMin: null,
      physMax: null,
      /* The device's own reader states the 14-bit EEG field is raw counts and that the scale is not
         measured, so the amplitude unit is UNDECLARED. A renderer then says so instead of printing
         µV² over a number nobody calibrated. */
      unit: null,
      truncated: gapCount > 0 || clockSeams.length > 0 || Object.keys(unparsable).length > 0 || Object.keys(parsed.refused).length > 0,
      source: 'muse-raw',
      frames: {
        rows: parsed.rows.length,
        files: texts.length,
        eegRecords: eegRecords,
        lostRecords: lostRecords,
        lostFrames: lostFrames,
        repeats: repeats,
        restarts: restarts,
        gapCount: gapCount,
        gaps: gaps,
        clockSeams: clockSeams,
        refusedRows: parsed.refused,
        unparsable: unparsable
      },
      fsBasis: { source: 'device-tick-median', cleanSteps: steps.length, medianSec: +medSec.toFixed(9), samplesPerRecord: lib.EEG_SAMPLES },
      /* ── THE TWO FIELDS `compute` NEEDS TO PLACE AN EPOCH ON THE HOST TIMELINE ──────────────────
         `devMs0` is the device-clock time of the FIRST HOST-ANCHORED row, in the same units the
         anchors carry (`rowTick * 1000`), because `correctionAt` is a function of the device axis
         and not of an offset into the recording. It is the first sample's own device time whenever
         row 0 carries both a parseable stamp and an EEG record, which is the road every real file
         takes; a row-0 stamp with no EEG record moves the argument by that one row's span, and at
         this device's rate the correction is DIFFERENTIAL, so a whole second of argument error
         moves a published epoch time by 50 µs. `hostCorr` is the live axis, and it is `null` unless the axis
         resolved over an INDEPENDENT host column — a host stamp that is the device time rounded
         disciplines nothing, and spending it would publish rounding as a correction.
         ⚠️ `hostCorr` carries a FUNCTION, so it crosses no `postMessage`. The analysis worker of
         `eegdex-app.js` keeps the frame on its own side for this reason. A road that serialises this frame
         drops the field and `compute` then publishes `tMsBasis: 'device-index'` with its reason, so
         the degradation is NAMED rather than silent. */
      devMs0: anchors.length ? anchors[0].devMs : null,
      hostCorr: ax.ok === true && ax.independent !== false && typeof ax.correctionAt === 'function' ? ax : null,
      hostAxis: {
        ok: ax.ok === true,
        anchors: anchors.length,
        n: ax.n == null ? null : ax.n,
        ppm: ax.ppm == null ? null : ax.ppm,
        /* The span the rate was measured over: §🔒.7 quotes no rate without it. */
        spanMs: ax.spanMs == null ? null : ax.spanMs,
        independent: ax.independent == null ? null : ax.independent,
        /* ── THE FIVE FIELDS A TRIMMED AXIS DROPS, AND WHAT DROPPING THEM PUBLISHES ──────────────
           Measured 2026-11-15 against `dex-export.js timingBlock`, which is the one consumer of an
           axis on a node-export. It reads `deviceDrawn` to choose `timingSource`, and it treats an
           axis that publishes NO such field as unmeasured: `drawn` goes null, the `drawn !== false`
           branch takes it, and the builder's own comment calls that an UNDER-CLAIM to `host`. So a
           summary carrying `ok` and `independent` alone would publish `timingSource: 'host'` over a
           stream this reader never disciplines — the host axis here is a diagnostic and never moves
           `fs`. These five travel for that reason, so a later consumer states the device-rate
           verdict instead of inferring one from an absence. `deviceDrawn` is a tri-state and takes
           an `undefined` test, because `false` is one of its answers. */
        deviceDrawn: ax.deviceDrawn === undefined ? null : ax.deviceDrawn,
        drawnShare: ax.drawnShare == null ? null : ax.drawnShare,
        spreadMs: ax.spreadMs == null ? null : ax.spreadMs,
        drawnReason: ax.drawnReason == null ? null : ax.drawnReason,
        inertReason: ax.inertReason == null ? null : ax.inertReason,
        reason: ax.reason == null ? null : ax.reason
      }
    };
  }

  /* ── THE ADAPTER ENTRY POINT ───────────────────────────────────────────────────────────────────
     `signal-spec.js` declares the `eeg` route's frame as `['samples','fs','t0Ms','offsetMin']` and
     resolves its dsp to `EEGDSP`, while `analyze` reads `rec.eeg`. Those two shapes never met,
     because the route has resolved to `undefined` in every shipped bundle since it was written, so
     nothing ever exercised the mismatch. `compute` is the function that route needs, and it speaks
     the frame. It also accepts the engine's own `{ eeg, fs }` shape, which the suite already uses. */
  function compute(frame, opts) {
    frame = frame || {};
    opts = opts || {};
    var sig = frame.samples || frame.eeg || null;
    var fs = frame.fs;
    if (!sig || !sig.length) return { err: 'no EEG signal', reason: 'no-samples' };
    if (!(fs > 0)) return { err: 'no EEG signal', reason: 'no-sample-rate' };
    /* §🔒.7 — the two placement fields travel to `analyze`, which owns the epoch arithmetic. A
       frame that carries neither (the EDF road, a synthetic frame, a serialised frame) reaches the
       same `analyze` and publishes `tMsBasis: 'device-index'` with its reason. */
    var range = railRangeOf(sig, frame);
    /* The seam list travels with the two placement fields, because it is the same kind of fact: the
       frame reader measured it, and only `analyze` can spend it. A frame with no `frames` block
       carries none, and `epochClockSeam` then refuses nothing. */
    var seams = frame.frames ? frame.frames.clockSeams : frame.clockSeams;
    var res = analyze({ eeg: sig, fs: fs, t0Ms: frame.t0Ms, devMs0: frame.devMs0, hostCorr: frame.hostCorr, range: range, clockSeams: seams || null }, opts);
    if (!res || res.err) return res || { err: 'no EEG signal', reason: 'analyze-returned-nothing' };
    /* The per-epoch spectrum rides its OWN key. `buildNodeExport` copies `bands` whole, so a
       45-bin vector an epoch would otherwise reach the bus, where no consumer asked for it. */
    var spec = {};
    res.bands = nightBands(sig, fs, { series: spec, range: range });
    if (!spec.series && !spec.reason) spec.reason = res.bands.reason || 'no-epoch-with-a-spectrum';
    res.spectra = spec;
    res.t0Ms = frame.t0Ms == null ? null : frame.t0Ms;
    res.offsetMin = frame.offsetMin == null ? null : frame.offsetMin;
    res.t0Reason = frame.t0Ms == null ? frame.t0Reason || 'no-start-stamp' : null;
    res.channel = frame.channel || null;
    /* The axis's own REPORT (not the live function) rides the summary, because `buildNodeExport`'s
       timing block is its one consumer and an input with no host column leaves it null. */
    res.hostAxis = frame.hostAxis || null;
    /* The EDF header's own physical dimension for this channel, carried through so a surface can
       print the power unit it actually has. A synthetic frame declares none, and a renderer then
       says the amplitude unit is undeclared instead of asserting µV². */
    res.unit = frame.unit || null;
    if (frame.unitReason) res.unitReason = frame.unitReason;
    /* From the first sample to the last one, so start plus duration is the end. A hole that is not
       filled holds no samples, and it is still a part of that span. */
    res.durSec = +(sig.length / fs + holeMsBefore(seams, Infinity) / 1000).toFixed(1);
    /* The seams, by epoch, with the cause and the size of each. Absent when there is none. */
    if (seams && seams.length) {
      res.clockSeams = seams.map(function (s) {
        return { epoch: Math.floor(s.firstSample / Math.round(EPOCH_SEC * fs)), cause: s.cause || null, stepMs: s.stepMs == null ? null : s.stepMs };
      });
    }
    /* ∅ · THE INGEST'S OWN COMPLETENESS FLAG, carried and never derived here (Tern batch 52 C4).
       The EDF road sets it when the last data record is cut, and the raw Muse road sets it when the
       stream lost records. A frame that declares no flag (a synthetic or a serialised frame) reads
       `null`: nothing measured whether it is whole, so it is neither true nor false. The record
       counts exist on the EDF road only. */
    res.truncated = typeof frame.truncated === 'boolean' ? frame.truncated : null;
    res.recordsRead = frame.recordsRead == null ? null : frame.recordsRead;
    res.numRecords = frame.numRecords == null ? null : frame.numRecords;
    /* EF-1: where a truncated file lost its records, and how the reader placed the records in time.
       `null` on a frame that states neither. */
    res.lossPosition = frame.lossPosition == null ? null : frame.lossPosition;
    res.lossReason = frame.lossReason == null ? null : frame.lossReason;
    res.recordTime = frame.recordTime && typeof frame.recordTime === 'object' ? frame.recordTime : null;
    res.source = frame.source || null;
    /* X2: WHAT A TRUNCATED MUSE NIGHT LOST. `truncated` alone says that something is absent. The
       reader counted it, so the counts travel. Present on the frame-file road only. */
    if (res.source === 'muse-raw' && frame.frames) {
      res.streamLoss = {
        gapCount: eegKeep(frame.frames.gapCount),
        lostRecords: eegKeep(frame.frames.lostRecords),
        refusedRows: eegKeep(frame.frames.refusedRows),
        unparsable: eegKeep(frame.frames.unparsable)
      };
    }
    /* EVERY LABEL THE FILE CARRIES, not only the one this node staged. The signal-quality table
       draws a column per channel, and a label this node did not read is a fact about the file that
       the analysed channel cannot state (SIGNAL-QUALITY-TABLE §3, board #9464). */
    res.channels = Array.isArray(frame.channels) ? frame.channels.slice() : null;
    /* HOW THE STAGED CHANNEL WAS CHOSEN, and which other labels the same rule could have taken. A
       frame from a caller that states no rule carries `null`, never a guessed rule. */
    res.channelRule = frame.channelRule || null;
    res.channelCandidates = Array.isArray(frame.channelCandidates) ? frame.channelCandidates.slice() : null;
    /* THE CENSUS RUNS HERE, WHERE THE SAMPLES ARE. `buildNodeExport` never receives the array. */
    res.sqCensus = eegQualityCensus(sig, fs, frame);
    res.refused = refusalBlock();
    return res;
  }

  /* FIVE SPECTRAL BLOCKS, AND NOT FIVE STAGE CLAIMS. Every number here is unchanged from the day
     they were written to drive the five arms of the band-power stager, because a known-answer band
     test pins them ("every band publishes its own median share"): a new amplitude or a new block
     order moves the numbers that leg exists to hold. What changed is the LABEL. The stager that
     read these rows is gone, so a row no longer names a sleep stage — it names the spectral shape
     it draws, and nothing in this file reads the name. The stage series over this frame is whatever
     the model file returns, and the test asserts that and not a label from this table. */
  var BLOCKS = [
    // alpha with beta over it, a quiet spindle band, the highest muscle tone of the five
    {
      spec: 'alpha-beta-high-tone',
      comps: [
        [20, 14],
        [10, 10],
        [1.2, 5]
      ],
      emg: 3.0,
      eog: 1.5
    },
    // theta-dominant, the fast share under the alpha block, tone at the median of the column
    {
      spec: 'theta-dominant',
      comps: [
        [6, 14],
        [1.2, 7],
        [10, 5]
      ],
      emg: 1.0,
      eog: 0.8
    },
    // the spindle band lifted against a moderate slow background
    {
      spec: 'spindle-band-lifted',
      comps: [
        [1.2, 12],
        [14, 10],
        [6, 8]
      ],
      emg: 0.8,
      eog: 0.7
    },
    // slow-wave dominance, the lowest tone but for the mixed block
    {
      spec: 'slow-wave-dominant',
      comps: [
        [1.2, 40],
        [10, 4]
      ],
      emg: 0.5,
      eog: 0.5
    },
    // low slow power, low tone, and eye movement present
    {
      spec: 'mixed-low-voltage',
      comps: [
        [6, 10],
        [10, 10],
        [1.2, 8],
        [20, 6]
      ],
      emg: 0.6,
      eog: 3.0
    }
  ];

  /* ── A DETERMINISTIC SYNTHETIC NIGHT ──────────────────────────────────────────────────────────
     For the demo path and the render-coverage rig. It is authored arithmetic, NOT a corpus night and
     no substitute for one: it proves the wiring, the units and the refusals, and it says nothing
     about any stager's accuracy. THIS NODE PUBLISHES NO ACCURACY FIGURE OF ITS OWN (board #8966
     rule 6).

     The signal walks five spectral blocks, so the frame is not one repeated shape. It does not
     follow that the hypnogram holds five stages, or any: the stage series is the model file's
     output over these five blocks, and an epoch the model refuses reads `null` with its reason. */
  function genSynthetic(opts) {
    opts = opts || {};
    var fs = opts.hz > 0 ? opts.hz : 100;
    var sec = opts.sec > 0 ? opts.sec : 1800;
    var n = Math.round(fs * sec);
    var nb = BLOCKS.length;
    var blockSec = sec / nb;
    var sig = new Float32Array(n),
      emg = new Float32Array(n),
      eog = new Float32Array(n);
    var s = (opts.seed == null ? 7 : opts.seed) >>> 0 || 1;
    var TAU = 2 * Math.PI;
    for (var i = 0; i < n; i++) {
      var t = i / fs;
      var blk = BLOCKS[Math.min(nb - 1, Math.floor(t / blockSec))];
      var v = 0;
      for (var c = 0; c < blk.comps.length; c++) v += blk.comps[c][1] * Math.sin(TAU * blk.comps[c][0] * t);
      s = (s * 1664525 + 1013904223) >>> 0;
      sig[i] = v + 4 * (s / 4294967296 - 0.5);
      s = (s * 1664525 + 1013904223) >>> 0;
      emg[i] = blk.emg * (s / 4294967296 - 0.5);
      s = (s * 1664525 + 1013904223) >>> 0;
      eog[i] = blk.eog * (s / 4294967296 - 0.5);
    }
    return {
      samples: sig,
      fs: fs,
      /* TWO LEADS THIS NODE NO LONGER READS. They were the band-power stager's tone and
         eye-movement inputs. `analyze` ignores them now, and they stay on the frame because the
         reproducibility legs hold them byte for byte, and because a multi-lead reader is the one
         thing a one-channel fit cannot be. */
      emg: emg,
      eog: eog,
      emgFs: fs,
      eogFs: fs,
      /* A FLOATING wall-clock t0 (§🔒.1), fixed so the demo and the rig are reproducible. */
      t0Ms: opts.t0Ms == null ? Date.UTC(2026, 0, 1, 23, 0, 0) : opts.t0Ms,
      offsetMin: null,
      channel: 'SYNTH-C4',
      source: 'synthetic'
    };
  }

  /* ── AN OVERNIGHT SIMULATOR WITH A GROUND-TRUTH HYPNOGRAM ─────────────────────────────────────
     Owner order 2026-11-14 (board #6256): EEGDex ships a labelled simulator, so the surface can be
     exercised before a real overnight recording exists. It is AUTHORED ARITHMETIC, never a
     recording, and every surface that draws it says so. It states nothing about any stager's
     accuracy against people, and THIS NODE PUBLISHES NO SUCH NUMBER (board #8966 rule 6).

     `genSynthetic` above STAYS UNTOUCHED and keeps the render-coverage rig. Its five blocks are
     pinned by a known-answer band test (`every band publishes its own median share`), so a new PRNG
     or a new block order there would move the numbers those legs exist to hold. That one is the
     fixture; this one is the night.

     WHAT IT RETURNS BESIDE THE SIGNAL. `truth` holds the hypnogram the generator USED, one entry per
     30 s epoch, plus the spindles, the K-complexes, the artefacts and the absent spans it wrote.
     ECGDex returns its ground-truth RR the same way, so a test can hold the stager against the thing
     that produced the signal rather than against itself.

     ABSENCE IS NaN, NEVER ZERO (§∅). Zero is a legal EEG sample, so a zero run is a value no
     consumer can tell from signal. `epochBands` already refuses an epoch holding a non-finite sample
     — "a hole is not a zero" — so an absent span reaches the hypnogram as `stage: null`, and
     `epochAbsence` names `signal-absent` beside it.

     NO TIME ANCHOR UNLESS THE CALLER GIVES ONE. A synthetic run has no file, so §🔒.4 offers it no
     date in the data, no 14-digit filename and no `lastModified`. The anchor is therefore `null`,
     and `t0Reason` says so. A caller that wants a clock states its own `t0Ms`, which is what the
     demo does. Stamping `Date.now()` here would fabricate the one value §🔒.2 item 6 forbids. */

  /* xorshift32, the PRNG `ecgdex-dsp.js genSynthetic` uses. One seed gives one night, byte for byte. */
  function xs32(ref) {
    var x = ref.s >>> 0;
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    ref.s = x;
    return x / 4294967296;
  }

  /* FIVE SPECTRAL PALETTES, KEYED BY SHAPE AND NOT BY A STAGE NAME. Each is the EEG picture a
     textbook draws for one part of a night, and each amplitude is unchanged from the day it was
     authored, so the signal this generator writes is byte for byte the signal it wrote before:

       alphaBeta     alpha with beta over it, the highest muscle tone
       thetaOnset    theta-dominant, a low fast share, tone at the middle
       spindleLight  a slow background with the spindle band lifted
       slowWave      high-amplitude delta
       mixedRem      low-voltage mixed, the lowest tone, active eyes

     THE PLAN BELOW NAMES BOTH: the class it is ground truth for (`wake`, `light`, `deep`, `REM` —
     the fit's own four, board #8966 rule 4) and the palette to draw. Two different palettes carry
     the one `light` class, which is what keeps sleep onset spectrally apart from spindle-rich light
     sleep without this file mapping either onto an AASM stage it cannot measure.

     The amplitudes are authored, never fitted, and no measurement compares against them. */
  var EEG_NIGHT_SPECTRA = {
    alphaBeta: {
      comps: [
        [10, 13],
        [20, 9],
        [1.0, 3]
      ],
      emg: 3.0,
      eog: 1.6,
      noise: 4
    },
    thetaOnset: {
      comps: [
        [6, 13],
        [1.2, 6],
        [10, 4]
      ],
      emg: 1.2,
      eog: 0.9,
      noise: 3.5
    },
    spindleLight: {
      comps: [
        [1.2, 13],
        [13.5, 9],
        [6, 6]
      ],
      emg: 0.9,
      eog: 0.5,
      noise: 3
    },
    slowWave: {
      comps: [
        [1.0, 36],
        [2.2, 14],
        [6, 4]
      ],
      emg: 0.8,
      eog: 0.4,
      noise: 3
    },
    mixedRem: {
      comps: [
        [6, 9],
        [18, 5],
        [1.0, 3]
      ],
      emg: 0.45,
      eog: 2.4,
      noise: 3
    }
  };

  /* THE CYCLE PLAN, textbook-shaped rather than fitted: about 90 min per cycle, deep sleep
     shrinking across the night and REM growing, with a short arousal closing each cycle. That decay
     is the one architectural fact a single repeating cycle gets wrong (Carskadon and Dement,
     Principles and Practice of Sleep Medicine, 6th edition, chapter 2 — a textbook description of
     sleep architecture, cited as the shape this plan follows and not as a measurement of this code).

     Each segment names its ground-truth CLASS and its spectral PALETTE. The two light segments draw
     different palettes, and both are the one `light` class, because the fit publishes one light
     class and this file may not invent a second.

     An arousal is 60 s, which is TWO epochs on purpose, and the reason outlived the smoother that
     first demanded it: a 30 s arousal is one epoch, so any pass that reads a 5-epoch mean — and the
     fit reads one — can carry it away, which would leave the plan naming a class the staged series
     cannot hold. */
  function nightPlan(durSec, opts) {
    opts = opts || {};
    var onset = opts.onsetSec >= 0 ? opts.onsetSec : 300;
    var raw = [{ stage: 'wake', spec: 'alphaBeta', sec: Math.min(onset, durSec) }],
      used = raw[0].sec,
      c = 0,
      i;
    while (used < durSec && c < 12) {
      var cyc = [
        { stage: 'light', spec: 'thetaOnset', sec: 90 },
        { stage: 'light', spec: 'spindleLight', sec: 2250 + c * 120 },
        { stage: 'deep', spec: 'slowWave', sec: Math.max(0, 1500 - c * 450) },
        { stage: 'light', spec: 'spindleLight', sec: 900 },
        { stage: 'REM', spec: 'mixedRem', sec: 600 + c * 300 },
        { stage: 'wake', spec: 'alphaBeta', sec: 60 }
      ];
      for (i = 0; i < cyc.length; i++) {
        if (cyc[i].sec <= 0 || used >= durSec) continue;
        var take = Math.min(cyc[i].sec, durSec - used);
        raw.push({ stage: cyc[i].stage, spec: cyc[i].spec, sec: take });
        used += take;
      }
      c++;
    }
    var out = [],
      at = 0;
    for (i = 0; i < raw.length; i++) {
      if (raw[i].sec <= 0) continue;
      out.push({ stage: raw[i].stage, spec: raw[i].spec, fromSec: at, toSec: at + raw[i].sec });
      at += raw[i].sec;
    }
    return out;
  }

  /* The planted SWA decline, as a fraction of the initial sub-delta POWER lost per hour, and the
     floor its multiplier cannot pass. Both are generator facts, never thresholds: no measurement
     compares against them, and a test reads the planted slope from `truth` rather than from here. */
  var EEG_SWA_SLOPE_PER_H = -0.1;
  var EEG_SWA_FLOOR = 0.2;

  function genOvernight(opts) {
    opts = opts || {};
    var fs = opts.fs > 0 ? opts.fs : opts.hz > 0 ? opts.hz : 100;
    var durSec = opts.durSec > 0 ? opts.durSec : opts.sec > 0 ? opts.sec : 8 * 3600;
    var scenario = opts.scenario === 'clean' ? 'clean' : 'artefactual';
    var seed = (opts.seed == null ? 20261115 : opts.seed) >>> 0 || 1;
    var ref = { s: seed };
    var plan = nightPlan(durSec, opts);
    var n = Math.round(fs * durSec);
    var t0 = opts.t0Ms == null ? null : opts.t0Ms;
    var i, j, k;

    /* ── 1 · the events, chosen BEFORE the signal, so each one is also ground truth ── */
    var spindles = [],
      kcx = [],
      artefacts = [],
      absent = [];
    for (i = 0; i < plan.length; i++) {
      var seg = plan[i],
        span = seg.toSec - seg.fromSec;
      /* THE EVENT ARMS KEY ON THE PALETTE, NEVER ON THE CLASS. Spindle-rich light sleep and sleep
         onset are both the `light` class, and only the first carries spindles, so a class-keyed arm
         would plant spindles in the theta-onset segment and move a signal no reader asked to move. */
      if (seg.spec === 'spindleLight' || seg.spec === 'slowWave') {
        /* Spindle density, per minute: the spindle-rich palette carries them, slow-wave fewer. */
        var cnt = Math.floor((span / 60) * (seg.spec === 'spindleLight' ? 3 : 1));
        for (k = 0; k < cnt; k++) {
          var at = seg.fromSec + ((k + 0.5) * span) / (cnt || 1) + (xs32(ref) - 0.5) * 8;
          var fast = xs32(ref) > 0.35;
          spindles.push({
            atSec: +at.toFixed(3),
            durSec: +(0.5 + xs32(ref)).toFixed(3),
            freqHz: fast ? 13.5 : 11.5,
            kind: fast ? 'fast' : 'slow',
            stage: seg.stage
          });
        }
      }
      if (seg.spec === 'spindleLight') {
        var kc = Math.floor(span / 60);
        for (k = 0; k < kc; k++) {
          kcx.push({
            atSec: +(seg.fromSec + ((k + 0.5) * span) / (kc || 1) + (xs32(ref) - 0.5) * 10).toFixed(3),
            durSec: 0.6,
            stage: 'light'
          });
        }
      }
      if (scenario === 'artefactual' && (seg.spec === 'alphaBeta' || seg.spec === 'thetaOnset')) {
        /* Blinks ride the EOG lead and propagate to a frontal EEG lead. They belong to wake. */
        var bl = Math.floor((span / 60) * 12);
        for (k = 0; k < bl; k++) {
          artefacts.push({
            kind: 'blink',
            atSec: +(seg.fromSec + ((k + 0.5) * span) / (bl || 1) + (xs32(ref) - 0.5) * 2).toFixed(3),
            durSec: 0.3,
            stage: seg.stage
          });
        }
      }
    }
    if (scenario === 'artefactual') {
      for (k = 0; k < 3; k++) {
        artefacts.push({ kind: 'movement', atSec: +(durSec * (0.18 + 0.27 * k) + xs32(ref) * 30).toFixed(3), durSec: 4, stage: null });
      }
      for (k = 0; k < 5; k++) {
        artefacts.push({ kind: 'pop', atSec: +(durSec * (0.1 + 0.17 * k) + xs32(ref) * 60).toFixed(3), durSec: 1 / fs, stage: null });
      }
      /* TWO absent spans, and the pair is deliberate: the long one is SNAPPED to an epoch boundary
         and runs 90 s, so it costs whole epochs at any duration, while the short one sits inside an
         epoch. A consumer then sees both refusals — the whole-epoch `signal-absent` and the
         `partial-hole` — and neither depends on where the night happens to end. An unsnapped 45 s
         span landed mid-epoch at one duration and whole-epoch at another, which made the reason a
         function of `durSec` rather than of the hole. */
      var longAt = Math.floor((durSec * 0.33) / EPOCH_SEC) * EPOCH_SEC;
      absent.push({ fromSec: longAt, toSec: longAt + 3 * EPOCH_SEC, reason: 'electrode-off' });
      absent.push({ fromSec: +(durSec * 0.71 + EPOCH_SEC / 2).toFixed(3), toSec: +(durSec * 0.71 + EPOCH_SEC / 2 + 20).toFixed(3), reason: 'electrode-off' });
    }

    /* ── 2 · the base signal, one stage spectrum at a time ── */
    var sig = new Float32Array(n),
      emg = new Float32Array(n),
      eog = new Float32Array(n);
    var TAU = 2 * Math.PI,
      pi = 0;
    /* THE OVERNIGHT SWA DECLINE, PLANTED SO `swaTrend` HAS SOMETHING TO FIND. The stage spectra
       above are constant, so without this the delta power of the last NREM period equals the first
       and the slope reads zero over every night. A metric measured only against a signal that
       cannot vary has examined nothing, so the generator plants the variation and `truth` records
       the slope it planted.

       The plant scales the AMPLITUDE of every sub-delta component inside the two NREM palettes by
       `sqrt(1 + slope * hours)`, so the POWER of those components falls linearly at `|slope|` of
       its initial value per hour. The floor stops a recording longer than 10 h driving the
       multiplier through zero. `swaSlopePerH: 0` disables the plant, which is the CONTROL a test
       needs: a trend detector that reports a decline over a flat night is the failure worth
       catching, and only the flat night can catch it. */
    var swaSlope = opts.swaSlopePerH == null ? EEG_SWA_SLOPE_PER_H : opts.swaSlopePerH;
    for (i = 0; i < n; i++) {
      var t = i / fs;
      while (pi < plan.length - 1 && t >= plan[pi].toSec) pi++;
      var sp = EEG_NIGHT_SPECTRA[plan[pi].spec];
      var swaMul = swaSlope && (plan[pi].spec === 'spindleLight' || plan[pi].spec === 'slowWave') ? Math.sqrt(Math.max(EEG_SWA_FLOOR, 1 + swaSlope * (t / 3600))) : 1;
      var v = 0;
      for (j = 0; j < sp.comps.length; j++) {
        var amp = sp.comps[j][0] < BANDS.delta[1] ? sp.comps[j][1] * swaMul : sp.comps[j][1];
        v += amp * Math.sin(TAU * sp.comps[j][0] * t);
      }
      sig[i] = v + sp.noise * (xs32(ref) - 0.5);
      emg[i] = sp.emg * (xs32(ref) - 0.5);
      eog[i] = sp.eog * (xs32(ref) - 0.5);
    }

    /* ── 3 · the overlays, in the order a reader would draw them ── */
    function hann(rel) {
      return 0.5 * (1 - Math.cos(TAU * rel));
    }
    for (i = 0; i < spindles.length; i++) {
      var s0 = Math.round(spindles[i].atSec * fs),
        sN = Math.round(spindles[i].durSec * fs);
      for (j = 0; j < sN; j++) {
        if (s0 + j < 0 || s0 + j >= n) continue;
        sig[s0 + j] += 16 * hann(j / sN) * Math.sin(TAU * spindles[i].freqHz * ((s0 + j) / fs));
      }
    }
    for (i = 0; i < kcx.length; i++) {
      var k0 = Math.round(kcx[i].atSec * fs),
        kN = Math.round(kcx[i].durSec * fs);
      /* One full cycle over 0.6 s: a sharp negative deflection, then the positive return. */
      for (j = 0; j < kN; j++) {
        if (k0 + j < 0 || k0 + j >= n) continue;
        sig[k0 + j] += -45 * Math.sin(TAU * (j / kN));
      }
    }
    for (i = 0; i < artefacts.length; i++) {
      var a0 = Math.round(artefacts[i].atSec * fs),
        aN = Math.max(1, Math.round(artefacts[i].durSec * fs)),
        kind = artefacts[i].kind;
      for (j = 0; j < aN; j++) {
        var at2 = a0 + j;
        if (at2 < 0 || at2 >= n) continue;
        if (kind === 'blink') {
          eog[at2] += 120 * hann(j / aN) * Math.sin(TAU * 1.5 * (j / fs));
          sig[at2] += 40 * hann(j / aN) * Math.sin(TAU * 1.5 * (j / fs));
        } else if (kind === 'movement') {
          sig[at2] += 80 * (xs32(ref) - 0.5);
          emg[at2] += 6 * (xs32(ref) - 0.5);
        } else {
          sig[at2] += 400;
        }
      }
    }
    /* ── 4 · absence LAST, so no overlay writes a value back over a hole ── */
    for (i = 0; i < absent.length; i++) {
      var f0 = Math.max(0, Math.round(absent[i].fromSec * fs)),
        f1 = Math.min(n, Math.round(absent[i].toSec * fs));
      for (j = f0; j < f1; j++) sig[j] = NaN;
    }

    /* ── 5 · the ground-truth hypnogram, one entry per epoch ── */
    var nEp = Math.floor(durSec / EPOCH_SEC),
      truth = [];
    for (i = 0; i < nEp; i++) {
      var mid = i * EPOCH_SEC + EPOCH_SEC / 2,
        st = null;
      for (j = 0; j < plan.length; j++) {
        if (mid >= plan[j].fromSec && mid < plan[j].toSec) {
          st = plan[j].stage;
          break;
        }
      }
      var ab = false;
      for (j = 0; j < absent.length; j++) {
        if (absent[j].toSec > i * EPOCH_SEC && absent[j].fromSec < (i + 1) * EPOCH_SEC) ab = true;
      }
      /* `absent` marks an epoch whose SIGNAL this generator removed. The stage beside it is still
         the stage the sleeper was in, so an agreement measurement excludes these epochs and says
         how many it excluded, rather than counting a refusal as a disagreement. */
      truth.push({ epoch: i, stage: st, absent: ab, tMs: t0 == null ? null : t0 + i * EPOCH_SEC * 1000 });
    }

    return {
      samples: sig,
      fs: fs,
      emg: emg,
      eog: eog,
      emgFs: fs,
      eogFs: fs,
      t0Ms: t0,
      offsetMin: null,
      t0Reason: t0 == null ? 'synthetic-no-anchor' : null,
      channel: 'SYNTH-C4',
      source: 'synthetic',
      unit: null,
      synthetic: true,
      scenario: scenario,
      seed: seed,
      durSec: durSec,
      truth: {
        epochSec: EPOCH_SEC,
        hypnogram: truth,
        plan: plan,
        /* The planted SWA slope, so a test holds the recovered trend against the generator's own
           number instead of a constant typed twice. */
        swaSlopePerH: swaSlope,
        spindles: spindles,
        kComplexes: kcx,
        artefacts: artefacts,
        absentSpans: absent
      }
    };
  }

  /* ── THE NODE EXPORT ───────────────────────────────────────────────────────────────────────────
     `ganglior.node-export` v2.0, the envelope the other eight nodes emit. `recording.startEpochMs`
     is the floating `t0Ms`; `sleep` and `quality` are declared envelope bags, so their inner keys
     survive the scrub (`export-schema.js` recurses into `schema` and `recording` only).

     ONE STAGE IMPULSE PER TRANSITION, named `stage_<stage>` because ECGDex already emits that
     spelling for its HRV-derived stages. The four names are the fit's own: `stage_wake`,
     `stage_light`, `stage_deep` and `stage_rem` (board #8966 rule 4). `stage_light` is NOT N1 and
     NOT N2, and the meta bag carries the class verbatim so a consumer reads the word the model
     wrote rather than an AASM stage nobody measured.

     `conf` NOW CARRIES A REAL NUMBER, and that is the one thing the band-power stager could never
     give it. The fit returns a posterior over the four classes, `analyze` publishes the largest as
     the epoch's `conf`, and this export forwards it. An epoch with no posterior — a refusal, or a
     series the reader supplied — still rides as `null`, because `conf` is declared 0..1 OR null and
     a fabricated constant would put a confidence on the bus that no instrument produced. */
  /* ── THE SIGNAL-QUALITY CENSUS (SIGNAL-QUALITY-TABLE-2026-11-14 §3, board #9464) ────────────────
     Run WHERE THE SAMPLES ARE. `buildNodeExport` receives a summary and never the signal, so a
     census written there would have to re-ingest the file. These four numbers are counted in one
     pass over the array `compute` already holds, and the builder below turns them into cells.

     TWO RUN-LENGTH LIMITS, BOTH PRE-STATED (§🧾: a threshold read off the data it judges is
     UNKNOWN). Neither is fitted to any recording:
       · `EEG_FLAT_RUN_SEC` — a scalp EEG channel that holds one identical value for half a second
         is a disconnected electrode, not a brain. The shortest physiological EEG rhythm this node
         measures is delta at 0.5 Hz, so one period of the slowest band is the floor below which a
         constant stretch could still be signal.
       · `EEG_RAIL_RUN_SEC` — one sample touching the declared bound is a sample, not a clip. A
         tenth of a second at the rail is an amplifier that ran out of range.
     §∅ A HOLE IS NOT A FLAT RUN. `NaN !== NaN`, so an absent sample breaks a constant run instead
     of extending it: the two absences stay separate facts, one on `coverage` and one on `flatline`. */
  /* `EEG_FLAT_RUN_SEC` and `EEG_RAIL_RUN_SEC` are declared above `runCensus`, the one counter. */
  function eegQualityCensus(sig, fs, frame) {
    frame = frame || {};
    var n = sig ? sig.length : 0;
    if (!n || !(fs > 0)) return null;
    /* THE RAIL NEEDS A RANGE THE FILE DECLARED, and an EDF header is the only road that carries one
       (`cpapdex-edf.js` reads `physMin`/`physMax` per signal). The raw Muse frame road declares
       none, so the rail is `not-applicable` there under the ACC-rail rule of board #9467 item 4 —
       never a zero, which would read as a channel that never clipped. `railRangeOf` gives the bound
       that the epochs are read against, so the census and the walk count one rail. */
    var range = railRangeOf(sig, frame),
      lo = range ? range.lo : null,
      hi = range ? range.hi : null,
      railable = lo != null;
    var rc = runCensus(sig, 0, n, fs, lo, hi),
      finite = rc.finite,
      flatSamples = rc.flatSamples,
      flatRuns = rc.flatRuns,
      railSamples = rc.railSamples,
      railRuns = rc.railRuns;
    return {
      samples: n,
      finite: finite,
      coveragePct: +((100 * finite) / n).toFixed(2),
      /* EN-1 (Tern batch 199 F1) · the runs break at a hole, so the numerator counts finite samples only. The
         denominator is the finite count too. A record with no finite sample has no share: null with its reason. */
      flatPct: finite > 0 ? +((100 * flatSamples) / finite).toFixed(2) : null,
      flatReason: finite > 0 ? null : 'no-finite-sample',
      flatRuns: flatRuns,
      flatRunSec: EEG_FLAT_RUN_SEC,
      railable: railable,
      railPct: railable && finite > 0 ? +((100 * railSamples) / finite).toFixed(2) : null,
      railReason: railable && finite === 0 ? 'no-finite-sample' : null,
      railRuns: railable ? railRuns : null,
      railRunSec: EEG_RAIL_RUN_SEC,
      railBound: railable ? { physMin: lo, physMax: hi, unit: frame.unit || null } : null,
      /* Which bound that is, and the fact that decided it: the count of samples past the declared range. */
      railBasis: range ? range.basis : null,
      railDeclared: range ? { physMin: range.declared.lo, physMax: range.declared.hi, unit: frame.unit || null } : null,
      railPastDeclared: range ? range.pastDeclared : null
    };
  }

  // ═══ SIGNAL QUALITY — the shared table's third adopter (SIGNAL-QUALITY-TABLE §7, board #9464) ══
  /* THE SPINE, RESOLVED AT CALL TIME, exactly as `ecgdex-dsp.js` and `ppgdex-dsp.js` resolve it. A
     module-scope alias would oblige every realm that merely LOADS this file to carry `sq-table.js`,
     and the only caller is the rich branch of `buildNodeExport`. A realm without the file throws
     here, by name, rather than disabling a published fact in silence. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }

  /* THE FACTS THIS NODE DOES NOT COMPUTE, each with its OWN sentence. A borrowed reason tells a
     reader the wrong thing, so these are written once and read by every channel column. Under the
     owner's ruling of board #9467 each one is `not-applicable`: the fact is not defined for this
     channel, or this node does not compute it yet, so no card is drawn and the scope card's census
     carries the count and the cause. */
  var EEG_NA = { state: 'not-applicable' };
  var EEG_NO_SQI =
    'no-score: this node publishes no composite quality score for an EEG channel — it refuses an epoch by name (a hole, a flat stretch, a stub) and scores the rest, so there is no one number to stand here';
  var EEG_NO_DRIFT = 'no-drift-walk: this node builds no drift profile over an EEG stream, so no rate can be held against a named reference';
  var EEG_NO_REF = 'no-reference: no second EEG instrument reaches this node, so nothing can be held against this stream';
  var EEG_NO_SNR = 'not-measured: this node computes a per-epoch band spectrum and no in-band-to-out-of-band ratio, so the ratio is uncomputed rather than absent from the signal';
  var EEG_NO_MAINS =
    'not-measured: this node runs no mains census, so the share of power at the mains line is uncomputed — the rate does see the line, which is why this reads as uncomputed and not as unreachable';
  var EEG_NO_RAIL_RANGE = 'no-declared-range: no full-scale range reaches this node on this road, and a rail census without a declared bound would count a loud sample as a clip';

  var EEG_DECLARED_IS_SCALE =
    'declared-range-is-not-a-limit: samples of this channel go past the declared range, so that range is a scale and not a rail, and this road gives no stored full scale to count a clip against';

  /* ONE COLUMN PER CHANNEL THE INPUT CARRIES, and the facts on the one this node ANALYSED.
     §🎫/§∅ both push the same way here: a column for every label is the honest census of what the
     file holds, and a column for the analysed channel alone would hide that seven other electrodes
     reached this node unread. A label this node did not stage carries `not-applicable` on every
     fact, so `sq-table.js` drops the column and keeps its scope-card census — the ruling's first
     row, applied per channel instead of per node. */
  /* THE ONE CALL OF THE TIMING BLOCK, so the export and the quality table state one timing source. */
  function eegTimingBlock(summary) {
    if (typeof DexExport === 'undefined' || !DexExport || !DexExport.timingBlock) return null;
    return DexExport.timingBlock(summary.hostAxis ? { hostAxis: summary.hostAxis } : {});
  }

  function eegSignalQuality(summary) {
    summary = summary || {};
    var q = summary.sqCensus || null;
    var picked = summary.channel || null;
    var labels = Array.isArray(summary.channels) && summary.channels.length ? summary.channels.slice() : picked ? [picked] : [];
    if (picked && labels.indexOf(picked) < 0) labels.push(picked);
    var ax = summary.hostAxis || null;
    /* THE TIMING CELL READS THE AXIS REPORT, never a live call. An input with no host-stamp column
       carries ONE clock, so the rate has nothing to be measured against: the input is PRESENT and
       the measurement cannot be made, which is `failed` and DRAWS with its reason (board #9467 row
       4), not `not-applicable`. The raw-frame road hands over a real report and the cell is the
       measurement. */
    /* X1: A RATE NEEDS TWO CLOCKS (§🔒.7: read `independent`, never a ~0 ppm). A host column that is
       the device time rounded gives a rate near 0 and measures nothing, and a drawn device column is
       no clock. An axis that gives no verdict is not a measured one, so only a plain `true` and a
       plain `false` admit the rate. */
    var twoClocks = !!ax && ax.ok === true && ax.independent === true && ax.deviceDrawn === false;
    var axPpm = twoClocks && typeof ax.ppm === 'number' && isFinite(ax.ppm) ? ax.ppm : NaN;
    var axBlock = ax ? eegTimingBlock(summary) : null;
    var axWhy = ax
      ? ax.reason || ax.drawnReason || ax.inertReason || (twoClocks ? 'the host axis placed no rate and named no reason' : 'the axis gives no verdict that the two columns are independent clocks')
      : null;
    var timing = _sqCell(
      axPpm,
      'ppm of the device rate against the host axis',
      ax ? axWhy : 'no second clock on this input: an EDF header and a synthetic frame each carry one clock and no host stamp column, so there is nothing to measure the device rate against',
      {
        independent: ax && ax.independent != null ? ax.independent : null,
        anchors: ax && ax.anchors != null ? ax.anchors : null,
        spanMs: ax && ax.spanMs != null ? ax.spanMs : null,
        timingSource: ax ? (axBlock ? axBlock.timingSource : null) : 'device'
      }
    );
    /* X3: THE RECORDER DOES WRITE TWO COMPANIONS beside each frame file. This node opens neither. */
    var roadSidecars =
      summary.source === 'muse-raw'
        ? 'the recorder writes `_RAWRUNS.txt` and `_RAWSEAMS.txt` beside each frame file, and this node reads neither: it measures each gap from the frames themselves'
        : 'an EDF file and a synthetic night carry no companion file, so this node has none to read and none to miss';
    var out = { epochSec: summary.epochSec == null ? EPOCH_SEC : summary.epochSec, channels: {} };
    labels.forEach(function (label) {
      var mine = label === picked;
      if (!mine) {
        out.channels[label] = {
          stream: 'eeg:' + label,
          scopeNote: 'This channel reached the node inside the same file and no fact was taken from it.',
          inputNote:
            'this node stages ONE EEG derivation per run, named beside the analysed column, so every fact of this channel is uncomputed rather than absent from the file — drop the file again naming this channel to measure it',
          nodeSqi: _sqCell(NaN, 'mean epoch score, 0 to 1', EEG_NO_SQI, EEG_NA),
          coverage: _sqCell(NaN, '% of samples that are real', 'not-staged: this node read no sample of this channel, so its covered share is uncomputed', EEG_NA),
          epochs: _sqCell(NaN, 'windows', 'not-staged: this node placed no epoch walk over this channel', EEG_NA),
          timing: _sqCell(NaN, 'ppm of the device rate against the host axis', 'not-staged: the axis is a property of the file and this column carries no measurement of its own', EEG_NA),
          drift: _sqCell(NaN, 'ppm of the night rate against a named reference', EEG_NO_DRIFT, EEG_NA),
          reference: _sqCell(NaN, 'µV against a second instrument', EEG_NO_REF, EEG_NA),
          flatline: _sqCell(NaN, '% of samples inside a constant run', 'not-staged: this node scanned no sample of this channel for a constant run', EEG_NA),
          rail: _sqCell(NaN, '% of samples at the declared rail', 'not-staged: this node scanned no sample of this channel for a clip', EEG_NA),
          snr: _sqCell(NaN, 'ratio of in-band to out-of-band power', EEG_NO_SNR, EEG_NA),
          mains: _sqCell(NaN, 'ratio of mains-band to in-band power', EEG_NO_MAINS, EEG_NA)
        };
        return;
      }
      out.channels[label] = {
        stream: 'eeg:' + label,
        scopeNote: 'Every cell of this column describes the ONE derivation this node staged, named beside it — not the other channels of the file and not an average over them.',
        inputNote: null,
        nodeSqi: _sqCell(NaN, 'mean epoch score, 0 to 1', EEG_NO_SQI, EEG_NA),
        coverage: _sqCell(q ? q.coveragePct : NaN, '% of samples that are real', 'no-census: no sample census ran over this channel, so the real share of its samples is unknown', {
          samples: q ? q.samples : null,
          real: q ? q.finite : null,
          durSec: summary.durSec == null ? null : summary.durSec
        }),
        epochs: _sqCell(summary.nEpochs == null ? NaN : summary.nEpochs, 'windows', 'no-walk: this analysis placed no epoch walk over the record', {
          unscorable: summary.quality && summary.quality.nUnscorable != null ? summary.quality.nUnscorable : null,
          analyzablePct: summary.quality && summary.quality.analyzablePct != null ? summary.quality.analyzablePct : null
        }),
        timing: timing,
        drift: _sqCell(NaN, 'ppm of the night rate against a named reference', EEG_NO_DRIFT, EEG_NA),
        reference: _sqCell(NaN, 'µV against a second instrument', EEG_NO_REF, EEG_NA),
        flatline: _sqCell(
          q ? q.flatPct : NaN,
          '% of samples inside a constant run',
          q && q.flatReason ? q.flatReason : 'no-census: no sample census ran over this channel, so a constant run cannot be counted',
          {
            runs: q ? q.flatRuns : null,
            runLimitSec: q ? q.flatRunSec : EEG_FLAT_RUN_SEC
          }
        ),
        /* THE ONE CELL WHOSE STATE DEPENDS ON THE ROAD. An EDF header declares `physMin`/`physMax`
           per signal, so the census counts the clip and the cell is MEASURED. The raw Muse frame
           road declares no range, so the same cell is `not-applicable` with the sentence above. */
        rail:
          q && q.railable
            ? _sqCell(
                q.railPct,
                q.railBasis === 'declared' ? '% of samples at the declared rail' : '% of samples at the stored full scale',
                q.railReason ? q.railReason : 'no-census: the declared range reached this node and no sample census ran',
                {
                  runs: q.railRuns,
                  runLimitSec: q.railRunSec,
                  bound: q.railBound,
                  basis: q.railBasis,
                  declared: q.railDeclared,
                  pastDeclared: q.railPastDeclared
                }
              )
            : _sqCell(NaN, '% of samples at the declared rail', q && q.railDeclared ? EEG_DECLARED_IS_SCALE : EEG_NO_RAIL_RANGE, EEG_NA),
        snr: _sqCell(NaN, 'ratio of in-band to out-of-band power', EEG_NO_SNR, EEG_NA),
        mains: _sqCell(NaN, 'ratio of mains-band to in-band power', EEG_NO_MAINS, EEG_NA),
        sidecarEffect: {
          changed: [],
          unchanged: ['coverage', 'epochs', 'timing', 'drift', 'reference', 'flatline', 'rail', 'snr', 'mains', 'nodeSqi'],
          how: 'no sidecar reaches this node, so every cell’s before value and after value are one number',
          population: roadSidecars,
          measuredOn: null
        }
      };
    });
    /* §3b — AN EMPTY LEDGER, AND THE REASON IT IS EMPTY. A row is a companion file that this node
       read, and it reads none on any road. The table states the reason of its own road rather than
       drawing a clean ledger. */
    out.sidecars = [];
    out.sidecarsReason = roadSidecars;
    return out;
  }

  function buildNodeExport(summary, opts) {
    summary = summary || {};
    opts = opts || {};
    var dk = typeof global !== 'undefined' && global ? global.DexKernel : null;
    var kern = opts.kernel || dk || null;
    var kfmt = kern ? { version: kern.VERSION, hash: kern.HASH } : null;
    var arch = summary.architecture || {};
    /* ∅ · an ABSENT spindle answer is not an empty one: a summary from an older engine carries no
       `spindles` key at all, and the export then says `no-spindle-answer` rather than publishing a
       null that reads as a night with no spindle in it. */
    var sp = summary.spindles || { density: null, byStage: null, reason: 'no-spindle-answer', population: null };
    var swa = summary.swa || { decayPctPerPeriod: null, reason: 'no-swa-answer', periods: [] };
    var hyp = summary.hypnogram || [];
    var events = [],
      prev = null,
      i;
    for (i = 0; i < hyp.length; i++) {
      var ep = hyp[i];
      if (!ep || ep.stage == null) {
        /* An unscorable epoch BREAKS the run: the next scored epoch is a fresh transition, never a
           continuation across a span nobody staged. */
        prev = null;
        continue;
      }
      if (ep.stage !== prev) {
        events.push({
          t: fmtClockUTC(ep.tMs),
          tMs: ep.tMs == null ? null : ep.tMs,
          impulse: 'stage_' + String(ep.stage).toLowerCase(),
          node: 'EEGDex',
          conf: ep.conf == null ? null : ep.conf,
          meta: { stage: ep.stage, epoch: ep.epoch }
        });
        prev = ep.stage;
      }
    }
    var out = {
      kernel: kfmt,
      schema: { name: 'ganglior.node-export', version: '2.0', node: 'EEGDex', nodeVersion: '1.0', bus: 'ganglior' },
      recording: {
        /* A SEMANTIC TAG, never a path: `export-schema.js` guards `recording.source` with a
           path-shaped predicate and drops a filename. The ingest sets it to 'edf' or 'synthetic'. */
        source: summary.source || null,
        startEpochMs: summary.t0Ms == null ? null : summary.t0Ms,
        offsetMin: summary.offsetMin == null ? null : summary.offsetMin,
        durSec: summary.durSec == null ? null : summary.durSec,
        sampleRateHz: summary.fs == null ? null : summary.fs,
        channel: summary.channel || null,
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). An EDF header and a synthetic frame each
           carry ONE clock — the start stamp plus the record geometry — and no host stamp column, so
           on those roads there is no second clock to discipline the device rate against and the
           call passes `null`. The raw-frame road DOES carry a host stamp column, and it hands the
           axis over, so the block states the timebase this export's epoch times actually ride
           instead of under-claiming every input to `device-only`. This node looks for neither
           device-clock resyncs nor axis seams either, so the call publishes both counts as unknown
           rather than zero.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in
           every bundle that builds an export and co-loaded by every realm that does, so a `null`
           here is a load-order bug and the export-parity group reds on it. */
        timing: eegTimingBlock(summary)
      },
      sleep: {
        epochSec: summary.epochSec == null ? EPOCH_SEC : summary.epochSec,
        /* THE DEEP SCORE TRAVELS WITH THE STAGE. A compatible ADDITION (§📦 minor): a consumer that
           reads `tMs` and `stage` is untouched, and one that wants to know how near an epoch came to
           deep sleep no longer has to re-run a model to find out. It is `null` wherever the model
           named no class and wherever the model names no deep class at all — never a 0, which is a
           legal probability. The `sleep` block passes the shared allow-list whole
           (`export-schema.js` declares no child projection for it), so this field needs no spine
           change. */
        hypnogram: hyp.map(function (e) {
          /* THE EPOCH INDEX AND THE REFUSAL TRAVEL WITH THE ROW (Tern batch 52 C5, C9). A row with
             a null `tMs` (no start stamp) still says which epoch it is, and a null stage says why. */
          return {
            epoch: e.epoch == null ? null : e.epoch,
            tMs: e.tMs,
            stage: e.stage,
            /* The confidence of the model in its stage, so a re-loaded export draws the same lane. */
            conf: e.conf == null ? null : e.conf,
            deepScore: e.deepScore == null ? null : e.deepScore,
            absentReason: e.absentReason || null
          };
        }),
        /* THE REFUSAL TALLY (C5) and THE SCORED COUNT (C8) beside the series they count. */
        absentReasons: summary.absentReasons || {},
        scoredEpochs: summary.quality && summary.quality.scoredEpochs != null ? summary.quality.scoredEpochs : null,
        stageCounts: summary.stageCounts || null,
        stageCountsReason: summary.stageCountsReason || null,
        /* The count only. The stages of the reversed signal are not a result and do not travel. */
        stageSign: summary.stageSign || { changed: null, compared: null, oneSignOnly: null, reason: 'not-computed' },
        tstHours: arch.TST == null ? null : arch.TST,
        sleepEfficiencyPct: arch.SE == null ? null : arch.SE,
        /* THE NREM SHARES ARE TWO, and they carry the fit's own names. `n1Pct`, `n2Pct` and
           `n3Pct` are GONE from this export (board #8966 rule 5): the stager names one light class
           and one deep class, and a consumer that kept reading `n3Pct` would read a slow-wave share
           that this node no longer measures. That is a contract break, and the release is `major`.
           A consumer that reads only `tstHours` still works. */
        lightPct: arch.lightPct == null ? null : arch.lightPct,
        deepPct: arch.deepPct == null ? null : arch.deepPct,
        remPct: arch.remPct == null ? null : arch.remPct,
        /* WHO STAGED IT. The series is a model's output, so the export names the model and the hash
           of the file, and a reader of the export can tell two nights scored by two models apart. */
        stageSource: summary.stageSource || null,
        wakePct: arch.wakePct == null ? null : arch.wakePct,
        latencySleepMin: arch.latencySleepMin == null ? null : arch.latencySleepMin,
        latencyRemMin: arch.latencyRemMin == null ? null : arch.latencyRemMin,
        wasoMin: arch.wasoMin == null ? null : arch.wasoMin,
        awakenings: arch.awakenings == null ? null : arch.awakenings,
        stageShifts: arch.stageShifts == null ? null : arch.stageShifts,
        remPeriods: arch.remPeriods == null ? null : arch.remPeriods,
        /* MET-9a · a compatible ADDITION: the counts, their population and the reason when they are null. */
        stageTransitions: summary.stageTransitions || { counts: null, pairs: null, reason: 'not-computed' },
        /* MET-9b · a compatible ADDITION: each stage's band shares with its epoch count and reason. */
        stageBandPowers: summary.stageBands || { byStage: null, reason: 'not-computed' },
        architectureAbsence: summary.architectureAbsence || {},
        /* JAY-EEG-1 · present only when a span holds an unscored epoch, so a full night keeps its bytes. */
        ...(spanHoles(summary.architectureUnscoredSpans) ? { unscoredSpans: summary.architectureUnscoredSpans } : {}),
        /* A density with its population beside it: the staged NREM minutes it is a rate over, the
           detections it counted, and the reason when it answers nothing. */
        spindleDensity: sp.density,
        spindlesPerMin: { light: sp.byStage ? sp.byStage.light : null, deep: sp.byStage ? sp.byStage.deep : null },
        spindleReason: sp.reason || null,
        spindlePopulation: sp.population || null,
        swaDecayPctPerPeriod: swa.decayPctPerPeriod == null ? null : swa.decayPctPerPeriod,
        swaReason: swa.reason || null,
        swaPeriods: swa.periods || [],
        /* The stretches behind the percentage: how many the night holds, how many gave a median and how
           many were excluded. A compatible ADDITION: an older export has no such key. */
        swaPopulation: swa.population || null,
        bands: summary.bands || null
      },
      quality: {
        analyzablePct: summary.quality ? summary.quality.analyzablePct : null,
        ...(summary.quality && summary.quality.analyzablePctReason ? { analyzablePctReason: summary.quality.analyzablePctReason } : {}),
        nUnscorable: summary.quality ? summary.quality.nUnscorable : null,
        nEpochs: summary.nEpochs == null ? null : summary.nEpochs,
        /* THE DROPPED TAIL, in seconds (C7). */
        tailSec: summary.quality && summary.quality.tailSec != null ? summary.quality.tailSec : null,
        /* THE INGEST'S COMPLETENESS (C4). These ride `quality` and not `recording` for the reason the
           pick rule gives below: `recording` is scrubbed to an allow-list, and `quality` survives. */
        truncated: summary.truncated == null ? null : summary.truncated,
        recordsRead: summary.recordsRead == null ? null : summary.recordsRead,
        numRecords: summary.numRecords == null ? null : summary.numRecords,
        /* The reason the start stamp is absent, beside the absence itself. */
        t0Reason: summary.t0Reason || null,
        /* Present only when the clock broke, so an export with one clean clock keeps its bytes. */
        ...(summary.clockSeams ? { clockSeams: summary.clockSeams } : {}),
        ...(summary.streamLoss ? { streamLoss: summary.streamLoss } : {}),
        /* THE PICK RULE rides `quality` and not `recording`: `export-schema.js` scrubs `recording` to an
           allow-list carried by 11 bundles, and `quality` is a declared envelope bag whose keys survive. */
        channelRule: summary.channelRule || null,
        channelCandidates: summary.channelCandidates || null,
        refused: summary.refused || refusalBlock()
      },
      ganglior_events: events
    };
    /* THE TABLE RIDES THE RICH EXPORT ONLY, exactly as it does on ECGDex and PpgDex. The light
       stream a reader downloads does not move a byte, so the bus contract is untouched and the
       object is built where a surface asks for it (SIGNAL-QUALITY-TABLE §7, board #9464). */
    if (opts.rich) out.signalQuality = eegSignalQuality(summary);
    /* EF-1. A truncated night states where it lost its records, or that the bytes did not say.
       An EDF+D night states how the reader placed its records and the gaps it declared. Each key is
       present only where it applies, so the export of a whole EDF+C night keeps its bytes. */
    if (summary.truncated === true) {
      out.quality.lossPosition = summary.lossPosition == null ? null : summary.lossPosition;
      out.quality.lossReason = summary.lossReason || null;
    }
    if (summary.unitReason) out.quality.unitReason = summary.unitReason;
    if (summary.recordTime && summary.recordTime.continuity === 'D') {
      var rt = summary.recordTime;
      out.quality.recordTime = { placed: rt.placed, reason: rt.reason, gapCount: rt.gapCount, gapSec: rt.gapSec };
    }
    return out;
  }

  /* ── SELF-INGEST — RE-LOAD THIS NODE'S OWN EXPORT AS A REVIEW ────────────────────────────────────
     Row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`. The pattern is the
     CPAPDex pass of SELF-INGEST-FOLLOWUPS-2026-07-03 (`cpapdex-fusion.js cpapLoadOwnExport`): detect
     the envelope, refuse a foreign node by name, hand the stored tree back, and never recompute,
     re-grade or re-stamp. A re-load is a VIEW of a past computation, so this path never calls
     `GangliorProvenance.stamp()`.

     PURE AND DOM-FREE. `eegReviewSummary` is the INVERSE of the field map in `buildNodeExport`
     above: it puts each stored value back under the key the renderer reads, and it computes
     nothing. A key the export does not carry stays `null` (§∅), so the review prints a dash with a
     reason where the live page printed a number over the raw samples. The export carries no
     per-epoch spectrum, no spindle detection and no slow-wave fit, so the figures over those are
     the renderer's to grey.

     THE STORED TREE IS NOT TOUCHED. The review flags sit on the view object this function builds,
     and `raw` is the reader's own JSON, byte for byte as parsed. */
  function eegKeep(v) {
    return v == null ? null : v;
  }

  function eegReviewSummary(el) {
    var rec = (el && el.recording) || {},
      sl = (el && el.sleep) || {},
      q = (el && el.quality) || {},
      spm = sl.spindlesPerMin || null,
      /* Three counts, or nothing: a changed file can hold a number or a text here. */
      swp = sl.swaPopulation && typeof sl.swaPopulation === 'object' && !Array.isArray(sl.swaPopulation) ? sl.swaPopulation : null,
      /* An older export wrote 0 for a search that never ran and for stretches that nobody counted. Such a
         0 is an absent value here. Before `no-staged-epoch` existed, a night with no stage said
         `no-sleep-onset`, so its own stages decide. */
      spp = sl.spindlePopulation,
      staged =
        Array.isArray(sl.hypnogram) &&
        sl.hypnogram.some(function (e) {
          return !!e && e.stage != null;
        }),
      noStretchCount = sl.swaReason === 'no-staged-epoch' || sl.swaReason === 'no-epoch-bands' || (sl.swaReason === 'no-sleep-onset' && !staged);
    return {
      _reviewMode: true,
      _fromExport: true,
      source: eegKeep(rec.source),
      t0Ms: eegKeep(rec.startEpochMs),
      offsetMin: eegKeep(rec.offsetMin),
      durSec: eegKeep(rec.durSec),
      fs: eegKeep(rec.sampleRateHz),
      channel: eegKeep(rec.channel),
      epochSec: eegKeep(sl.epochSec),
      hypnogram: Array.isArray(sl.hypnogram) ? sl.hypnogram : [],
      absentReasons: sl.absentReasons || {},
      stageCounts: eegKeep(sl.stageCounts),
      stageCountsReason: eegKeep(sl.stageCountsReason),
      stageSign: sl.stageSign || null,
      stageSource: eegKeep(sl.stageSource),
      architecture: {
        TST: eegKeep(sl.tstHours),
        SE: eegKeep(sl.sleepEfficiencyPct),
        wakePct: eegKeep(sl.wakePct),
        lightPct: eegKeep(sl.lightPct),
        deepPct: eegKeep(sl.deepPct),
        remPct: eegKeep(sl.remPct),
        latencySleepMin: eegKeep(sl.latencySleepMin),
        latencyRemMin: eegKeep(sl.latencyRemMin),
        wasoMin: eegKeep(sl.wasoMin),
        awakenings: eegKeep(sl.awakenings),
        stageShifts: eegKeep(sl.stageShifts),
        remPeriods: eegKeep(sl.remPeriods)
      },
      architectureAbsence: sl.architectureAbsence || {},
      architectureUnscoredSpans: sl.unscoredSpans || null,
      stageTransitions: sl.stageTransitions || null,
      stageBands: sl.stageBandPowers || null,
      spindles: {
        density: eegKeep(sl.spindleDensity),
        byStage: spm ? { light: eegKeep(spm.light), deep: eegKeep(spm.deep) } : null,
        reason: eegKeep(sl.spindleReason),
        population: spp && spp.eligibleEpochs === 0 ? Object.assign({}, spp, { detections: null }) : eegKeep(spp)
      },
      swa: {
        decayPctPerPeriod: eegKeep(sl.swaDecayPctPerPeriod),
        reason: eegKeep(sl.swaReason),
        periods: Array.isArray(sl.swaPeriods) ? sl.swaPeriods : [],
        /* An older export holds the measured stretches and not their population. The number of measured
           stretches is the length of that list. Nobody wrote how many were excluded, so that stays null. */
        population: swp
          ? { stretches: noStretchCount ? null : eegKeep(swp.stretches), measured: eegKeep(swp.measured), excluded: eegKeep(swp.excluded) }
          : Array.isArray(sl.swaPeriods)
            ? { stretches: null, measured: sl.swaPeriods.length, excluded: null }
            : null
      },
      bands: eegKeep(sl.bands),
      quality: {
        analyzablePct: eegKeep(q.analyzablePct),
        ...(q.analyzablePctReason ? { analyzablePctReason: q.analyzablePctReason } : {}),
        nUnscorable: eegKeep(q.nUnscorable),
        nEpochs: eegKeep(q.nEpochs),
        scoredEpochs: eegKeep(sl.scoredEpochs),
        tailSec: eegKeep(q.tailSec)
      },
      nEpochs: eegKeep(q.nEpochs),
      truncated: eegKeep(q.truncated),
      recordsRead: eegKeep(q.recordsRead),
      numRecords: eegKeep(q.numRecords),
      t0Reason: eegKeep(q.t0Reason),
      /* The gaps that an EDF+D file declared. The export carries this key for such a file only. */
      recordTime: q.recordTime && typeof q.recordTime === 'object' && !Array.isArray(q.recordTime) ? Object.assign({ continuity: 'D' }, q.recordTime) : null,
      clockSeams: Array.isArray(q.clockSeams) ? q.clockSeams : null,
      streamLoss: q.streamLoss && typeof q.streamLoss === 'object' ? q.streamLoss : null,
      channelRule: eegKeep(q.channelRule),
      channelCandidates: eegKeep(q.channelCandidates),
      refused: eegKeep(q.refused)
    };
  }

  function eegLoadOwnExport(json) {
    // 1 · detect — a ganglior.node-export at all?
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export — drop an EDF recording, the Muse files of one night, or EEGDex’s own .json export.' };
    // 2 · guard — a node only re-ingests its OWN kind. A foreign export is refused with a redirect.
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'EEGDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-EEGDex') + ' export — open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    // 3 · unwrap. EEGDex writes ONE night per export, so the carrier is the object itself. An
    //     envelope with neither block holds no night, and that is a named refusal, never an empty view.
    var carrier = json.recording && json.sleep ? [json] : [];
    if (!carrier.length) return { ok: false, reason: 'no-night', node: node, message: 'This EEGDex export carries no recording block and no sleep block, so there is no night to show.' };
    // the events, chronological by tMs on a COPY. An event with no stamp sorts LAST in arrival
    // order, which states the absence instead of reading it as 1970 (the CPAPDex comparator).
    // `eventsAbsent` says that the export holds no list, so a reader never prints a count of 0 for it.
    var eventsAbsent = !Array.isArray(json.ganglior_events);
    var events = eventsAbsent ? [] : json.ganglior_events.slice();
    events.sort(function (a, b) {
      var ka = a && typeof a.tMs === 'number' && isFinite(a.tMs) ? a.tMs : null;
      var kb = b && typeof b.tMs === 'number' && isFinite(b.tMs) ? b.tMs : null;
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    // 4 · provenance, kernel and events are handed back VERBATIM — the view's provenance IS the export's.
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: carrier,
      view: eegReviewSummary(json),
      events: events,
      eventsAbsent: eventsAbsent,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      multiNight: false,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      raw: json
    };
  }

  /* The floor of a whole-night model, in epochs. The fitted formula measured it for its second
     pass, and the formula left this node on 2026-12-10 (KLIMBAT-STAGERS KL-4b). The net keeps the
     floor, because it reads the night in both directions. */
  var SECOND_PASS_REACH = 160;

  /* THE PRECONDITIONS OF A MODEL, in ONE place. Two models shared them until 2026-12-10, and the
     net is the one model now. Both read the SAME 35-column block of
     `eegdex-stage-features.js`, so the signal check, the epoch count, the name check and the row
     build are one step with one wording. A second copy of them would let the net refuse a night
     the formula accepts for a reason neither reader could name.

     `shortNightErr(nEp)` is the one step that is NOT shared: each model states its own reach in its
     own words, and it is asked BEFORE the features are computed, so a refused import never pays
     for a feature block nobody reads. */
  function stagePreflight(rec, model, shortNightErr) {
    var F = global.EEGFEAT;
    /* It takes the SAME shape `compute` takes, and reads the samples under either key, because the
       app holds the frame it ingested rather than the rec that `analyze` saw. */
    var sig = (rec && (rec.samples || rec.eeg)) || null;
    if (!sig || !sig.length || !(rec.fs > 0)) return { err: 'no EEG signal' };
    var fs = rec.fs,
      nEp = Math.floor(sig.length / Math.round(EPOCH_SEC * fs));
    if (nEp < 2) return { err: 'under two epochs of EEG' };
    /* ∅ · THE FEATURE BLOCK READS ONLY A RATE IT CAN WINDOW. `secondBins` needs at least 100 Hz and
       a whole number of samples in its 2 s window, and it throws otherwise. The Muse ingest measures
       its rate to four decimals, so 255.8748 Hz reached that throw, `compute` did not catch it, and
       the page kept the previous night (Tern batch 167 F1). The preflight refuses first, and it
       names the rate, so every epoch reads absent with a reason of its own. */
    if (F && typeof F.secondBinsRateOk === 'function' && !F.secondBinsRateOk(fs)) {
      return {
        err: 'the feature block windows 2 s at a whole number of samples from 100 Hz up, and this EEG runs at ' + fs + ' Hz',
        reason: 'sample-rate-unsupported'
      };
    }
    if (shortNightErr) {
      var se = shortNightErr(nEp);
      if (se) return { err: se };
    }
    /* THE NAMES ARE THE JOINT, so a mismatch refuses instead of reading column 7 as column 7 of a
       different list. The evaluator checks the 12 names it reads directly; this checks all 35, in
       order, because the rows below are positional. */
    var names = (model.inputs && model.inputs.names) || [],
      block = F.EEG_NAMES,
      k;
    if (names.length !== block.length) {
      return { err: 'the model names ' + names.length + ' inputs and the feature block gives ' + block.length };
    }
    for (k = 0; k < block.length; k++) {
      if (names[k] !== block[k]) {
        return { err: 'the model names input ' + k + ' as ' + names[k] + ' and the feature block gives ' + block[k] };
      }
    }
    var got = F.eegBlockExtract({ nEpochs: nEp, signals: { eeg: { fs: fs, data: sig } } }),
      rows = [],
      i,
      j,
      r;
    for (i = 0; i < nEp; i++) {
      r = [];
      for (j = 0; j < got.cols.length; j++) r.push(got.cols[j][i]);
      rows.push(r);
    }
    /* THE CENSUS TRAVELS WITH THE ROWS (Shrike report 338). `eeg.ev.alpha` rides a fixed 30 s
       denominator and `eeg.ev.arousal` writes a 0 for an epoch nobody could test, because a fit
       outside this repository read both numbers. The feature block counts those two populations
       per night, and this road carries the count to whichever model reads the rows, so no reader
       of a stage re-derives it. Neither model changes its answer for it. */
    return { rows: rows, nEp: nEp, coverage: got.coverage, cols: got.cols, fs: fs, sig: sig };
  }

  /* THE STAGES OF THE SAME NIGHT WITH THE SIGN OF THE CHANNEL REVERSED (board #28720). No reader states
     which way the channel points, and two of the 35 inputs depend on it (`EEGFEAT.eegSignColumns`), so
     only those two are computed again. `{ epochs }` is the second answer in the shape of the first, and
     `{ epochs: null, reason }` says why there is none. It feeds a COUNT and never a stage. */
  function invertedStages(F, N, model, pre) {
    if (typeof F.eegSignColumns !== 'function') return { epochs: null, reason: 'sign-pass-not-loaded' };
    var kSw = F.EEG_NAMES.indexOf('eeg.ev.sw'),
      kKc = F.EEG_NAMES.indexOf('eeg.ev.kc');
    if (kSw < 0 || kKc < 0) return { epochs: null, reason: 'sign-columns-not-named' };
    try {
      var c = F.eegSignColumns({ nEpochs: pre.nEp, signals: { eeg: { fs: pre.fs, data: pre.sig } } }, pre.cols);
      if (!c) return { epochs: null, reason: 'no-signal-amplitude' };
      var rows = pre.rows.map(function (row, i) {
        var q = row.slice();
        q[kSw] = c.sw[i];
        q[kKc] = c.kc[i];
        return q;
      });
      return { epochs: N.stages(model, rows).epochs, reason: null };
    } catch (_e) {
      /* The recorded night has its stages already, so a second pass that throws costs the count alone. */
      return { epochs: null, reason: 'sign-pass-refused' };
    }
  }

  /* HOW MANY STAGES CHANGE WHEN THE SIGN DOES. `compared` counts the epochs that hold a stage under both
     signs, `changed` those of them whose stage differs, and `oneSignOnly` the epochs that hold a stage
     under one sign and none under the other. Each is null with a reason when there was no second pass:
     a 0 would say that the night was compared and that nothing moved. The posterior floor of the caller
     applies to both answers. */
  function stageSignCount(hypnogram, inv, floor, why) {
    var out = { changed: null, compared: null, oneSignOnly: null, reason: null };
    if (!inv || !inv.epochs) {
      out.reason = (inv && inv.reason) || why || 'no-stage-model';
      return out;
    }
    var changed = 0,
      compared = 0,
      one = 0;
    for (var i = 0; i < hypnogram.length; i++) {
      var h = hypnogram[i],
        q = inv.epochs[i] || null,
        b = q ? q.stage : null;
      if (b != null && floor != null && q.posterior && Math.max.apply(null, q.posterior) < floor) b = null;
      /* A refusal of the epoch itself (a hole, a flat line, mains) holds for both signs. */
      if (h.stage == null && h.absentReason !== 'ambiguous-posterior') continue;
      if (h.stage == null && b == null) continue;
      if (h.stage == null || b == null) one++;
      else {
        compared++;
        if (b !== h.stage) changed++;
      }
    }
    out.oneSignOnly = one;
    out.compared = compared;
    if (compared) out.changed = changed;
    else out.reason = 'no-compared-epoch';
    return out;
  }

  /* ── THE NET'S PATH, THE ONE STAGE PATH ─────────────────────────────────────────────────────────
     It prepares the 35 columns with `EEGFEAT.eegBlockExtract` and evaluates them with `EEGNET`. The
     evaluator holds the arithmetic and the file holds every weight, so this function adds no
     number of its own.

     §∅ · THE WHOLE-NIGHT FLOOR IS THE FORMULA'S, AND THE REASON IS ITS OWN. The net reads the
     night in BOTH directions, which `EEGNET.readsWholeNight` reads off the net's own reverse gate
     weights rather than off the file's `needs_whole_night` word, so every epoch of a
     short import carries a look-ahead that is cut at an end which is not the end of the night —
     the same discontinuity the formula's second pass refuses. A bidirectional reach is the whole
     series rather than a stated number of epochs, so this port defends the floor this node already
     measured (SECOND_PASS_REACH) rather than minting a second one. The MESSAGE is the net's, never
     the formula's, because a borrowed reason tells a reader the wrong thing (brief §8).

     · REJECTED: no floor at all. The net then stages a 40-minute import with four finite
       probabilities per epoch, from a fit whose population was whole nights, and nothing on the
       surface says the window was cut. */
  function netStages(rec, model) {
    var F = global.EEGFEAT,
      N = global.EEGNET;
    if (!F || !N) return { err: 'the stage-net modules are not loaded' };
    if (!model) return { err: 'no model file — the net scores nothing without one' };
    if (model.schema !== 'tepna.stage-net/1') {
      return { err: 'the model file reads schema ' + model.schema + ', not tepna.stage-net/1' };
    }
    var pre = stagePreflight(rec, model, function (nEp) {
      /* The structure decides, and the field may only ADD to it (`eegdex-stage-net.js`). A file that
         omits `needs_whole_night` no longer drops the floor, and `_check` refuses a file that denies
         it while carrying the weights. */
      if (!(nEp < SECOND_PASS_REACH && (N.readsWholeNight(model) || model.needs_whole_night === true))) return null;
      return (
        'the net ' +
        (model.id || 'unnamed') +
        ' reads the night in both directions, so every epoch of a shorter import is read with a look-ahead cut short; this import holds ' +
        nEp +
        ' epochs and the floor is ' +
        SECOND_PASS_REACH +
        '. Give it the whole night'
      );
    });
    if (pre.err) return { err: pre.err, reason: pre.reason || null };
    var out;
    try {
      out = N.stages(model, pre.rows);
    } catch (e) {
      /* The evaluator's refusals are named, and the message is the reader's. A throw here is a net
         the page cannot evaluate, never a night it cannot score. */
      return { err: 'the evaluator refused the net: ' + ((e && e.message) || String(e)) };
    }
    return {
      engine: 'net',
      id: out.id,
      classes: out.classes,
      epochs: out.epochs,
      scored: out.scored,
      refused: out.refused,
      nEpochs: pre.nEp,
      /* The census of the feature block travels with the answer (reviewer item 921). The evaluator
         takes the rows alone, so the answer is the one road the count has to a reader. */
      featureCoverage: pre.coverage || null,
      inverted: invertedStages(F, N, model, pre),
      modelSha16: (model.source && model.source.sha256_16) || null
    };
  }

  /* ── THE ONE SEAM, AND THE FILE'S OWN `schema` CHOOSES THE ENGINE ───────────────────────
     `compute` takes ONE model seam and never two, so a caller cannot hand this node two models and
     leave it to pick. The dispatch reads the `schema` field INSIDE the file, never the filename and
     never a flag beside it: that is what makes "a reader drops another file of the same schema and
     the node recognises it" true (brief §7 item 5).

     AN UNKNOWN SCHEMA REFUSES BY NAME. No evaluator reads a schema that it does not name: a file of schema
     `tepna.stage-net/2` read by this evaluator would refuse for the wrong reason, and a
     reader would go looking for the wrong defect. */
  function stageSeries(rec, model) {
    if (!model) return { err: 'no model file — nothing stages a night without one' };
    if (model.schema === 'tepna.stage-net/1') return netStages(rec, model);
    /* THE FORMULA SCHEMA REFUSES BY NAME since 2026-12-10 (KLIMBAT-STAGERS KL-4b). It has a sentence
       of its own, because a reader who holds a formula file needs to know that the node read the
       file correctly and no longer evaluates it. */
    return {
      err:
        'the model file reads schema ' +
        (model.schema || 'none') +
        ', and this node evaluates tepna.stage-net/1 only' +
        (model.schema === 'tepna.stage-formula/1' ? '. The fitted formula left this node on 2026-12-10' : '')
    };
  }

  global.EEGDSP = {
    VERSION: VERSION,
    BANDS: BANDS,
    EPOCH_SEC: EPOCH_SEC,
    REFUSALS: REFUSALS,
    epochBands: epochBands,
    rms: rms,
    median: median,
    analyze: analyze,
    /* THE ONE STAGE SOURCE. `stageSeries` is what `compute` calls, with the model the page carries
       or with the net file the reader dropped. `formulaStages` left this table on 2026-12-10 with
       the fitted formula (KLIMBAT-STAGERS KL-4b). `netStages` stays on the table so that a test can
       hold it against a file of another schema. */
    netStages: netStages,
    stageSignCount: stageSignCount,
    stageSeries: stageSeries,
    /* the app-facing surface: the adapter entry point, the EDF ingest, the night band summary,
       the node export and the deterministic demo frame */
    compute: compute,
    ingestEDF: ingestEDF,
    ingestMuseRaw: ingestMuseRaw,
    nightBands: nightBands,
    buildNodeExport: buildNodeExport,
    /* SELF-INGEST: the pure re-load surface, on the namespace so the app and both test runners
       reach the SAME function. */
    loadOwnExport: eegLoadOwnExport,
    reviewSummary: eegReviewSummary,
    genSynthetic: genSynthetic,
    /* the overnight simulator, its plan and the absence-reason helper the hypnogram now carries */
    genOvernight: genOvernight,
    nightPlan: nightPlan,
    epochAbsence: epochAbsence,
    railRangeOf: railRangeOf,
    sleepArchitecture: sleepArchitecture,
    stageBands: stageBands,
    epochRunShares: epochRunShares,
    epochMainsShare: epochMainsShare,
    swaTrend: swaTrend,
    remPeriodSpans: remPeriodSpans,
    detectSpindles: detectSpindles,
    spindleEnvelope: spindleEnvelope,
    SPINDLE: SPINDLE,
    ARCH_KEYS: ARCH_KEYS,
    EEG_NIGHT_SPECTRA: EEG_NIGHT_SPECTRA,
    EEG_SWA_SLOPE_PER_H: EEG_SWA_SLOPE_PER_H,
    SEF_CEIL_HZ: SEF_CEIL_HZ,
    /* THE TWO PRE-STATED RUN-LENGTH LIMITS of the signal-quality census, published so a test and a
       reader can pin them without reading this file's source (§🧾: a criterion is stated ahead of
       the data it judges). */
    EEG_FLAT_RUN_SEC: EEG_FLAT_RUN_SEC,
    EEG_RAIL_RUN_SEC: EEG_RAIL_RUN_SEC,
    fmtClock: fmtClockUTC,
    _fft: fft
  };
})(typeof window !== 'undefined' ? window : this);

// ESM-from-birth dual-mode (mirrors motiondex-render / glucodex-dsp): the IIFE above attaches
// window.EEGDSP for every classic co-load consumer — the two test lanes, which classic-load this file
// through tools/build-core.js `classicify`, and tools/eegdex-selftest.mjs, which does the same. This
// re-export lets the owned ESM graph's eegdex-app.js `import { EEGDSP }` instead of reading window.
export const EEGDSP = window.EEGDSP;
