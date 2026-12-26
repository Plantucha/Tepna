/*
 * pat-align.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ANCHOR-BASED INTER-DEVICE ALIGNMENT — extracted from pat-feasibility-worker.js
 * (PAT-FEASIBILITY-2026-07-08 `estimateDriftACC`) so it can be tested, and reused.
 *
 * WHY ANCHORS. Two devices worn on one body see the same movements at the same true instant —
 * mechanically, with no pulse delay. But correlating their whole signals does NOT recover the
 * offset: as the original put it, "fixed windows drown a shared whole-body turn in decorrelated
 * background". Most of a night is each sensor's own local noise, so a whole-series correlation is
 * broad and flat. Measured while trying exactly that on the reference corpus, a respiration pairing
 * produced a best-lag margin of 0.02 over the runner-up and scattered across ±105 min.
 *
 * The fix is to spend the correlation only where there is information: detect STRONG ISOLATED
 * movements on one device, and cross-correlate a tight window around each against the other. Each
 * such anchor is an independent estimate of the offset AT THAT MOMENT, so a handful of them both
 * pins the offset and traces its drift — with no user taps and no reference clock.
 *
 * Everything here is pure: arrays in, numbers out. No DOM, no workers, no I/O.
 *
 * Exposes: window.PATAlign = { envelope, findAnchors, lagAtAnchor, alignByAnchors,
 *           coupleRtoFoot, patDipEvents, hatWindows, pairWindowValues, seamRefusals,
 *           applySeamRefusals, FOREHEAD, decodeMuseOptics, HAT, DEFAULTS }
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    dtMs: 50, // envelope bin — 20 Hz is ample for body movement
    emaAlpha: 0.02, // baseline tracker; the envelope is |g - baseline|
    anchorSigma: 4, // a movement must exceed mean + 4σ to be an anchor
    anchorLocalBins: 12, // …and be the local maximum within ±this many bins
    anchorMinGapMs: 3000, // …and be ≥3 s from the previous anchor
    windowHalfMs: 1600, // half-width of the correlation window around an anchor
    maxLagMs: 1600, // ± search range around the anchor
    minCorr: 0.6, // an anchor is only used if its best correlation clears this
    minOverlapFrac: 0.85, // a lag is only scored if this much of the window is in range
    minAnchors: 2
  };

  /* ∅ A HELD RUN IS NOT STILLNESS, AND `0` CANNOT SAY SO. The box's `_ACCRUNS.txt` names every
     stretch it recorded as one repeated value, and `parseDeviceACC` / `parseSensorXYZ` hang those
     stretches on the row array as `_blankSpans` ({ t0Ms, t1Ms } absolute, one row per CHANNEL, so
     x/y/z spans of one event arrive overlapping — hence the merge). Through such a stretch |acc|
     never changes, so its deviation from the EMA is ~0: the quietest bin in the night, from samples
     nobody measured. A bin of genuine stillness is a LEGAL zero, so the absence travels as NaN
     instead — a value every reader below distinguishes. Spans are half-open `[t0Ms, t1Ms)`, the
     convention PpgDex's `analyzeMotion` already reads them under. */
  /* The pairing needs beat times that are finite. `ordered` also asks for time order, for a walk with one
     shared cursor. Returns the reason, or null. An equal pair of times is in order. */
  function _timeFault(t, what, ordered) {
    var bad = 0,
      inv = 0,
      firstBad = -1,
      firstInv = -1;
    for (var i = 0; i < t.length; i++) {
      if (!Number.isFinite(t[i])) {
        if (!bad++) firstBad = i;
      } else if (i && t[i] < t[i - 1]) {
        if (!inv++) firstInv = i;
      }
    }
    if (bad) return what + ' times are not finite: ' + bad + ' of ' + t.length + ', the first at index ' + firstBad;
    if (ordered && inv) return what + ' times are not in time order: ' + inv + ' inversion(s), the first at index ' + firstInv;
    return null;
  }
  function _mergeSpans(raw) {
    if (!raw || !raw.length) return [];
    var sp = [];
    for (var i = 0; i < raw.length; i++) {
      var b = raw[i];
      if (!b || !isFinite(b.t0Ms) || !isFinite(b.t1Ms) || b.t1Ms < b.t0Ms) continue;
      sp.push({ t0Ms: b.t0Ms, t1Ms: b.t1Ms });
    }
    sp.sort(function (a, b) {
      return a.t0Ms - b.t0Ms;
    });
    var out = [];
    for (var j = 0; j < sp.length; j++) {
      var last = out.length ? out[out.length - 1] : null;
      if (last && sp[j].t0Ms <= last.t1Ms) last.t1Ms = Math.max(last.t1Ms, sp[j].t1Ms);
      else out.push(sp[j]);
    }
    return out;
  }

  /* Bisection, not the linear scan the single-stream consumers use: a night carries dozens of runs
     against hundreds of thousands of samples, and this function is called once per sample. */
  function _inSpans(spans, tMs) {
    var lo = 0,
      hi = spans.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (tMs < spans[mid].t0Ms) hi = mid - 1;
      else if (tMs >= spans[mid].t1Ms) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /* Motion envelope on a fixed grid: per bin, the largest deviation of |acc| from its slow EMA
     baseline. Deviation, not raw magnitude, because gravity dominates |acc| and is posture-dependent
     — two devices on different body segments never agree on it, but they do agree on the DISTURBANCE.
     `samples` is [{tMs, x, y, z}] or [{tMs, v}] (v = an already-scalar activity measure). */
  function envelope(samples, t0, t1, opts) {
    opts = opts || {};
    var dt = opts.dtMs != null ? opts.dtMs : DEFAULTS.dtMs;
    var alpha = opts.emaAlpha != null ? opts.emaAlpha : DEFAULTS.emaAlpha;
    if (!samples || samples.length < 20 || !(t1 > t0)) return null;
    var ng = Math.max(1, Math.floor((t1 - t0) / dt) + 1);
    /* ∅ TWO ABSENCES, ONE REPRESENTATION. A bin that received NO SAMPLE AT ALL — a BLE dropout, a
       sensor gap, the non-finite rows skipped below — kept the zero-fill of a fresh Float32Array,
       which is the open `aggregate-over-absence` finding at `audits/ABSENCE-SURVEY-2026-09-22.json`
       (key 5edad595bddc, this line). Fixing only the recorded runs would leave `0` meaning both "a
       still bin" and "a bin nobody sampled", so the grid starts UNMEASURED and a sample is what
       makes a bin a measurement. `mark` carries the difference the grid cannot: a blanked bin is
       STICKY, because a run the box recorded is not re-opened by a sample that lands in the same
       bin — the fail-closed direction MotionDex takes when it clears both grid points around a
       blanked sample. The EMA still tracks the held samples, exactly as PpgDex keeps its gravity
       baseline over them and drops only the cells. */
    var grid = new Float32Array(ng).fill(Number.NaN);
    var mark = new Uint8Array(ng);
    var blank = _mergeSpans(samples._blankSpans);
    var ema = null;
    for (var i = 0; i < samples.length; i++) {
      var s = samples[i];
      if (!s || s.tMs == null || !isFinite(s.tMs)) continue;
      var g = s.v != null ? s.v : Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z);
      if (!isFinite(g)) continue;
      ema = ema == null ? g : ema + alpha * (g - ema);
      var b = Math.floor((s.tMs - t0) / dt);
      if (b < 0 || b >= ng) continue;
      if (blank.length && _inSpans(blank, s.tMs)) {
        grid[b] = Number.NaN;
        mark[b] = 1;
        continue;
      }
      if (mark[b]) continue;
      var d = Math.abs(g - ema);
      if (!isFinite(grid[b]) || d > grid[b]) grid[b] = d;
    }
    return grid;
  }

  /* Bins carrying a STRONG, ISOLATED movement: above mean + kσ, a local maximum, and separated from
     the previous anchor. All three matter — the threshold alone fires repeatedly across one long
     turn, and every extra hit on the same event is a correlated vote, not an independent one. */
  function findAnchors(env, opts) {
    opts = opts || {};
    var dt = opts.dtMs != null ? opts.dtMs : DEFAULTS.dtMs;
    var kSigma = opts.anchorSigma != null ? opts.anchorSigma : DEFAULTS.anchorSigma;
    var localBins = opts.anchorLocalBins != null ? opts.anchorLocalBins : DEFAULTS.anchorLocalBins;
    var minGapMs = opts.anchorMinGapMs != null ? opts.anchorMinGapMs : DEFAULTS.anchorMinGapMs;
    var half = Math.round((opts.windowHalfMs != null ? opts.windowHalfMs : DEFAULTS.windowHalfMs) / dt);
    var out = [];
    if (!env || !env.length) return out;
    /* ∅ The threshold comes from the stream's own distribution, so an unmeasured bin must not enter
       it: a NaN propagates into the mean and takes every candidate with it, and a zero substituted
       for one would pull the mean DOWN and manufacture anchors. Both counts run over the measured
       bins alone, which leaves a span-free grid's numbers unchanged. */
    var ng = env.length,
      m = 0,
      nMeas = 0;
    for (var i = 0; i < ng; i++) {
      if (!isFinite(env[i])) continue;
      m += env[i];
      nMeas++;
    }
    if (!nMeas) return out;
    m /= nMeas;
    var v = 0;
    for (var i2 = 0; i2 < ng; i2++) {
      if (!isFinite(env[i2])) continue;
      var d = env[i2] - m;
      v += d * d;
    }
    var sd = Math.sqrt(v / nMeas) || 1;
    var thr = m + kSigma * sd,
      last = -1e9;
    for (var c = half; c + half < ng; c++) {
      if (!isFinite(env[c]) || env[c] < thr) continue;
      /* An unmeasured neighbour REJECTS the candidate rather than losing the comparison. `env[k] >
         env[c]` is false against a NaN, so a hole beside a peak would otherwise read as a clean
         local maximum — and a maximum cannot be certified against bins nobody measured. */
      var isMax = true;
      for (var k = c - localBins; k <= c + localBins; k++) {
        if (k < 0 || k >= ng) continue;
        if (!isFinite(env[k]) || env[k] > env[c]) {
          isMax = false;
          break;
        }
      }
      if (!isMax) continue;
      if ((c - last) * dt < minGapMs) continue;
      out.push(c);
      last = c;
    }
    return out;
  }

  /* Normalized cross-correlation of B against A over one window, with PARABOLIC sub-bin refinement:
     the true offset rarely lands on a bin centre, and fitting the three points around the peak
     recovers the fraction — which is what turns a 50 ms grid into a sub-10 ms estimate. Returns null
     when the best correlation does not clear `minCorr`, so a window without a genuinely shared event
     contributes nothing rather than a confident wrong number. */
  function lagAtAnchor(A, B, centre, opts) {
    opts = opts || {};
    var dt = opts.dtMs != null ? opts.dtMs : DEFAULTS.dtMs;
    var half = Math.round((opts.windowHalfMs != null ? opts.windowHalfMs : DEFAULTS.windowHalfMs) / dt);
    var maxLag = Math.round((opts.maxLagMs != null ? opts.maxLagMs : DEFAULTS.maxLagMs) / dt);
    var lagBias = Math.round((opts.lagBiasMs != null ? opts.lagBiasMs : 0) / dt); // centre of the search
    var minCorr = opts.minCorr != null ? opts.minCorr : DEFAULTS.minCorr;
    var minOv = opts.minOverlapFrac != null ? opts.minOverlapFrac : DEFAULTS.minOverlapFrac;
    if (!A || !B) return null;
    var ng = B.length,
      s = centre - half,
      e = centre + half;
    if (s < 0 || e > A.length) return null;
    /* ∅ A's window REFUSES on an unmeasured bin: it is the anchor's own evidence, and a correlation
       over a hole is not a weaker measurement but a different one. B's unmeasured bins fall out of
       the overlap count below instead, so the existing `minOverlapFrac` gate decides — the same
       treatment B's out-of-range bins already get. */
    var aMean = 0;
    for (var i = s; i < e; i++) {
      if (!isFinite(A[i])) return null;
      aMean += A[i];
    }
    aMean /= e - s;
    var corrs = new Float64Array(2 * maxLag + 1);
    var best = -2,
      bestK = 0;
    for (var lag = -maxLag; lag <= maxLag; lag++) {
      var shift = lag + lagBias;
      var bMean = 0,
        cnt = 0;
      for (var i2 = s; i2 < e; i2++) {
        var j = i2 + shift;
        if (j < 0 || j >= ng || !isFinite(B[j])) continue;
        bMean += B[j];
        cnt++;
      }
      if (cnt < (e - s) * minOv) {
        corrs[lag + maxLag] = -2;
        continue;
      }
      bMean /= cnt;
      var sa = 0,
        sb = 0,
        sab = 0;
      for (var i3 = s; i3 < e; i3++) {
        var j2 = i3 + shift;
        if (j2 < 0 || j2 >= ng || !isFinite(B[j2])) continue;
        var da = A[i3] - aMean,
          db = B[j2] - bMean;
        sa += da * da;
        sb += db * db;
        sab += da * db;
      }
      var corr = sab / (Math.sqrt(sa * sb) || 1e-9);
      corrs[lag + maxLag] = corr;
      if (corr > best) {
        best = corr;
        bestK = lag + maxLag;
      }
    }
    if (!(best > minCorr)) return null;
    var lagRef = bestK - maxLag;
    if (bestK > 0 && bestK < 2 * maxLag) {
      var y1 = corrs[bestK - 1],
        y2 = corrs[bestK],
        y3 = corrs[bestK + 1],
        den = y1 - 2 * y2 + y3;
      if (den < 0 && y1 > -2 && y3 > -2) {
        var frac = (0.5 * (y1 - y3)) / den;
        if (frac > -1 && frac < 1) lagRef += frac;
      }
    }
    return { offsetMs: (lagRef + lagBias) * dt, corr: best };
  }

  /* Full pass: envelope A's anchors → a per-anchor offset against B. The anchors ARE the result —
     their spread is the drift, their median the standing offset. */
  function alignByAnchors(envA, envB, t0, opts) {
    opts = opts || {};
    var dt = opts.dtMs != null ? opts.dtMs : DEFAULTS.dtMs;
    var minAnchors = opts.minAnchors != null ? opts.minAnchors : DEFAULTS.minAnchors;
    var minGapMs = opts.anchorMinGapMs != null ? opts.anchorMinGapMs : DEFAULTS.anchorMinGapMs;
    if (!envA || !envB) return { ok: false, reason: 'missing envelope', anchors: [] };
    /* Candidate scan and correlation run in ONE pass, and the spacing counter advances only when an
       anchor is ACCEPTED — matching the original inline implementation exactly. A candidate whose
       correlation fails therefore does not block the next one 3 s later, which is the behaviour the
       PAT feasibility numbers were validated against. (Separating the two loops looks cleaner and is
       a different algorithm: it changed the anchor count on a real 7.1 h night. An extraction has to
       preserve behaviour; improving it is a separate, deliberate change.) */
    var cand = findAnchors(envA, Object.assign({}, opts, { anchorMinGapMs: 0 })),
      anchors = [],
      lastAccepted = -1e9;
    for (var i = 0; i < cand.length; i++) {
      var c = cand[i];
      if ((c - lastAccepted) * dt < minGapMs) continue;
      var r = lagAtAnchor(envA, envB, c, opts);
      if (!r) continue;
      anchors.push({ tMs: t0 + c * dt, offsetMs: r.offsetMs, corr: r.corr });
      lastAccepted = c;
    }
    if (anchors.length < minAnchors) return { ok: false, reason: 'too few clean shared movements (' + anchors.length + ')', anchors: anchors, candidates: cand.length };
    var offs = anchors
      .map(function (a) {
        return a.offsetMs;
      })
      .sort(function (a, b) {
        return a - b;
      });
    var med = offs.length % 2 ? offs[offs.length >> 1] : (offs[(offs.length >> 1) - 1] + offs[offs.length >> 1]) / 2;
    return {
      ok: true,
      anchors: anchors,
      candidates: cand.length,
      medianOffsetMs: med,
      offsetRangeMs: offs[offs.length - 1] - offs[0],
      minOffsetMs: offs[0],
      maxOffsetMs: offs[offs.length - 1]
    };
  }

  /* R-peak -> peripheral foot pairing, with the PHYSIOLOGICAL WINDOW ENFORCED.
     Extracted from pat-feasibility-worker.js `coupledPAT` so it can be gated, and carrying the fix
     that measurement forced.

     THE DEFECT. The original accepted the first foot with `lag >= 0` inside a 2000 ms search span,
     while declaring a physiological window (200-650 ms) that only ever fed a display diagnostic. But
     2000 ms is WIDER THAN ONE RR INTERVAL (~1200 ms at 50 bpm), so any missed foot — a detection
     dropout, a motion-rejected beat — let the NEXT beat's foot be accepted as this beat's PAT, and the
     reported value jumped a whole cardiac cycle.

     Measured over 24 pairings on two corpora: `driftRange` read 900-1250 ms while `residIQR` stayed
     at 8-45 ms, drift/RR clustered at 0.85-0.98, and the per-bin medians were BIMODAL exactly one RR
     apart. A night cannot have 8 ms of beat-to-beat scatter and 1058 ms of genuine clock wander. The
     "inter-device drift" the PAT go/no-go gate was rejecting on was beat-slip.

     Enforcing the window makes slip STRUCTURALLY impossible (PHYS_HI < 1 RR): a beat whose foot is
     genuinely absent now contributes NOTHING rather than a wrong value. `matchRate` consequently
     reports real coupling instead of a trivially-high number.

     ⚠️ `driftRange` is still NOT a clock-drift estimator — post-fix it tracks the window width under
     low coupling (~420 ms vs a 450 ms window). It is returned for continuity, never as drift.

     ── SECOND DEFECT, fixed 2026-08-04: the DENOMINATOR counted uncoverable beats ──────────────────
     `matchRate` was `pairs.length / R.length` — every R-peak in the ECG recording, including those
     the PPG recording does not span at all. A beat with no optical coverage cannot be paired, so it
     was counted as a coupling failure. The statistic therefore measured RECORDING OVERLAP as much as
     coupling, and the two devices routinely disagree on length (different batteries, different BLE
     reconnect patterns; a night in this corpus is dozens of fragments per device).

     The consequence is not cosmetic — it flips the gate. `pat-gate.js` bars on `COUPLING_MIN 0.55`,
     so pairing a perfectly-coupled 2 h ECG with the 1 h PPG that overlaps it scored 0.50, FAILED the
     `goodMatch` leg and was downgraded from `go`/FEASIBLE to `maybe`/PROMISING — with every other leg
     (tightBeat, physical, driftOK) identical, so the only thing separating the two verdicts was how
     long the ECG ran. And `overlap()` already reports the shared span as its OWN gate leg (`ov.min`),
     so the overlap fact was being counted twice while the coupling fact was not measured at all.

     The denominator is now the R-peaks inside the SHARED span, which both trains already determine —
     no new parameter, no caller change. The pre-fix value is kept as `matchRateRaw` for continuity.
     Where the trains have equal extent (the common case, and every pre-existing test) the two are
     identical, which is why nothing caught this. */
  var PHYS = { LO_MS: 200, HI_MS: 650 };
  /* A beat whose WHOLE pairing window lies in a hole of the foot file could not pair, because no foot could
     be recorded there. It leaves the denominator, as a beat outside the file does. A window that is only
     partly in the hole stays counted. `holes` is `[{ fromMs, toMs }]` in time order.
     ⚠️ The returned predicate is a cursor: ascending beat times, single use. */
  function windowInHole(holes, lo, hi) {
    var h = holes || [],
      k = 0;
    return function (r) {
      while (k < h.length && h[k].toMs <= r + hi) k++;
      return k < h.length && h[k].fromMs < r + lo;
    };
  }
  /* The denominator of `matchRate`, once for `coupleRtoFoot` and for `coupledPAT` in the worker. */
  function coverableBeats(R, F, lo, hi, holes) {
    var n = 0,
      nInHole = 0;
    if (F.length) {
      var inHole = windowInHole(holes, lo, hi),
        wLo = F[0] - hi,
        wHi = F[F.length - 1] - lo;
      for (var w = 0; w < R.length; w++) {
        if (!(R[w] >= wLo && R[w] <= wHi)) continue;
        if (inHole(R[w])) nInHole++;
        else n++;
      }
    }
    return { n: n, nInHole: nInHole };
  }
  function coupleRtoFoot(rTimes, fTimes, opts) {
    opts = opts || {};
    var lo = opts.physLoMs != null ? opts.physLoMs : PHYS.LO_MS;
    var hi = opts.physHiMs != null ? opts.physHiMs : PHYS.HI_MS;
    var minPairs = opts.minPairs != null ? opts.minPairs : 20;
    var R = rTimes || [],
      F = fTimes || [],
      nf = F.length;
    /* The walk below has one cursor, and the denominator reads the first and the last foot. One old foot at
       the end gave a match rate above 1. A sort would hide the fault of the axis that made the times. */
    var fault = _timeFault(R, 'R-peak', true) || _timeFault(F, 'pulse-foot', true);
    if (fault) return { ok: false, reason: fault, pairs: null, nR: R.length };
    var pairs = [],
      j = 0;
    for (var i = 0; i < R.length; i++) {
      var r = R[i];
      while (j < nf && F[j] < r) j++;
      for (var k = j; k < nf; k++) {
        var lag = F[k] - r;
        if (lag > hi) break; // past the window — this beat's foot is missing, contribute nothing
        if (lag >= lo) {
          pairs.push({ tMs: r, patMs: lag });
          break;
        }
      }
    }
    if (pairs.length < minPairs) return { ok: false, reason: 'too few R->foot pairs in the physiological window (' + pairs.length + ')', pairs: pairs.length, nR: R.length };
    var lags = pairs.map(function (p) {
      return p.patMs;
    });
    var srt = lags.slice().sort(function (a, b) {
      return a - b;
    });
    var q = function (t) {
      var x = (srt.length - 1) * t,
        l = Math.floor(x),
        h = Math.ceil(x);
      return l === h ? srt[l] : srt[l] + (srt[h] - srt[l]) * (x - l);
    };
    /* Beats the PPG could physically have covered. A foot for beat r can only exist at r+[lo,hi], so
       the last coverable R is F[last]-lo, not F[last]. Using the raw span would still count the final
       few beats as failures. `opts.holes` (OPTIONAL) names the holes of the foot file. */
    var cov = coverableBeats(R, F, lo, hi, opts.holes),
      nCoverable = cov.n;
    return {
      ok: true,
      pairs: pairs,
      matchRate: pairs.length / Math.max(nCoverable, 1),
      matchRateRaw: pairs.length / Math.max(R.length, 1), // pre-2026-08-04 value, kept for continuity
      nCoverable: nCoverable,
      nInHole: cov.nInHole, // beats not counted: their whole window lies in a hole of the foot file
      medianPatMs: srt[srt.length >> 1],
      patIQRms: q(0.75) - q(0.25),
      minPatMs: srt[0],
      maxPatMs: srt[srt.length - 1]
    };
  }

  /* ── ΔPAT DIP DETECTION — the RELATIVE estimand (PAT-RELATIVE-REFRAME-2026-08-17) ────────────────
     Everything above serves ABSOLUTE PAT, whose own literature caps it at R²≈0.39 / ±17 mmHg against
     an intra-arterial line (Payne 2006). What sleep medicine validated is the DIP: a transient PAT
     fall of ~10-30 ms marking an autonomic arousal — 15.1±1.4 ms at provoked arousals and 9.9 ms even
     without visible EEG change (Pitson 1994); catching 80-91 % of respiratory events against EEG's
     43-55 % (Katz 2003); indexing OSA severity and CPAP response (Schwartz 2005). DOIs and the full
     argument live in the brief; per the citation policy, moving them into this file's prose is what
     requires CITATION-VERIFICATION entries — the brief carries them.

     WHY THIS ESTIMAND SURVIVES THE BLOCKERS THAT STOP ABSOLUTE PAT HERE:
       · the ~2.2 s per-connection BLE offset is NOT constant within a connection, and the sentence
         that stood here — "a within-connection difference cancels it exactly" — was measured FALSE on
         2026-08-27 (`tools/pat-connection-stability.mjs`, 14 nights, 31 connections, capture-host
         corpus): first-half vs second-half offset differs by a median of 43.8 ms, p90 142.9 ms, max
         815.6 ms, and 8 of 31 connections (26 %) exceed the ±90 ms PAT tolerance. `segments` still
         gate runs — a reconnect IS a genuine discontinuity — but they are not what makes the dip safe.
         WHAT ACTUALLY PROTECTS THE DIP is the centered rolling-median baseline below: the dip is read
         against a LOCAL baseline over `baselineWinMs`, not against the connection start, and over one
         60 s window that same drift is a median of 1.18 ms (p90 9.37, max 47.16) against Θ = 10 ms.
         ⚠ QUOTED WITH ITS WINDOW, because a drift without one is as underdetermined as a ppm without
         its span (§🔒.7): 43.8 ms is per CONNECTION, 1.18 ms is per BASELINE WINDOW, and only the
         second is the quantity the detector is exposed to.
         ⚠ THE TAIL IS NOT CLEARED, and this is deliberately left as a bound rather than a rate: the
         p90 (9.37 ms) is 94 % of Θ and the max (47.16 ms) is 4.7×Θ, both under `maxExcursionMs` so
         neither is rejected as an artifact. The measurement is a first/second-half FIT DIFFERENCE, so
         it cannot distinguish a slow RAMP — which a centered median largely tracks out — from a STEP,
         which it does not. So these figures bound the drift; they do NOT establish a fabrication rate.
         ⚠ SETTLED 2026-08-27, AND THE ANSWER IS THAT IT CANNOT BE SETTLED — "bound, not rate" is now
         the PERMANENT honest answer, not a placeholder. The residual shape was measured
         (`pat-connection-stability --json`, `baselineExposure`) under a pre-registered criterion:
         persistence threshold P ∈ {2.5,5,10,20,40} ms × horizon H ∈ {60,300} s, with a COUNT-MATCHED
         NULL CONTROL at random non-run positions. Both pre-stated bars failed:
           · the step fraction swings 33.5 pp across P ∈ [5,20] (bar: ≤10 pp), so it is a property of
             the threshold, not of the data;
           · real runs persist at 0.96-1.08× the null in EVERY one of the ten cells (bar: ≥2×), so the
             classification carries NO information about runs — random positions persist identically.
         THE REASON IS IDENTIFIABILITY, not sample size: the observable is lag = BLE offset + true PAT,
         and within one connection there is no independent handle on either term. A step and a dip
         differ in shape, but ambient drift makes every position look like a step at the same rate, so
         shape cannot recover the split. More nights will not fix this; a second, offset-only observable
         would. Until one exists, the p90/max figures above are a BOUND and any "fabrication rate"
         derived from this data is an artifact of its own threshold;
       · the anatomical sign of the LEVEL is irrelevant — only the excursion is read;
       · PEP is an amplifier, not a confound, at arousal (sympathetic activation shortens both PEP
         and vascular transit) — which is also why the output is an AUTONOMIC index and must never
         be surfaced as BP or "vascular";
       · no absolute plausibility window is needed, so PHYS cannot censor (§6.2's w/√12 family).

     DESIGN NOTES, each earned by a prior defect in this file's history:
       · pairing is NEAREST-fiducial, both directions — but a |lag − baseline| beyond
         `maxExcursionMs` is an ARTIFACT (a beat-slip is ~1 RR ≈ 1000 ms; a real dip is <60 ms), so
         slip cannot fabricate a dip NOR poison the baseline (it is excluded from the median input).
         This is how the beat-slip lesson of `coupleRtoFoot` is honoured without importing PHYS.
       · the baseline is a CENTERED rolling median over `baselineWinMs`: a 5-15 s dip inside a 60 s
         window is ≤25 % contamination, well under a median's breakdown point, so the dip does not
         drag its own reference down (the mean would).
       · a pairing gap > `maxGapMs`, a segment boundary, or an artifact beat BREAKS a run — a dip
         must be contiguous evidence, not a pattern stitched across a dropout.
       · dips are FALLS only. A symmetric rise is not an arousal signature (a PAT rise = BP fall);
         counting both would double the false-positive surface for nothing. */
  var DIP_DEFAULTS = {
    baselineWinMs: 60000, // centered rolling-median window
    minDipMs: 10, // Θ: fall below baseline that counts (Pitson: 15.1 cortical, 9.9 subcortical)
    minBeats: 4, // consecutive beats below Θ before an event is declared
    maxExcursionMs: 120, // |lag − baseline| beyond this = artifact/slip, never a dip
    maxGapMs: 5000, // a pairing gap longer than this breaks any run
    minPairs: 240 // ~4 min of beats — below this, refuse rather than index noise
  };

  /* Nearest-foot lag per R-peak. Sign-agnostic on the LEVEL (the per-connection offset may put the
     nominal lag anywhere, including negative); the dip logic reads only deviations from baseline.
     BOTH trains are sorted defensively: the two-pointer walk assumes monotone times, and a foot train
     is NOT guaranteed monotone in the wild — a detector glitch or a post-reconnect re-emission can
     interleave, and an unsorted train silently makes "nearest" wrong (found by the slip twin, whose
     +1 RR feet legitimately leapfrog their successors). */
  function _nearestLags(R, F) {
    var Rs = (R || []).slice().sort(function (a, b) {
      return a - b;
    });
    var Fs = (F || []).slice().sort(function (a, b) {
      return a - b;
    });
    var out = [],
      j = 0,
      nf = Fs.length;
    for (var i = 0; i < Rs.length; i++) {
      var r = Rs[i];
      while (j + 1 < nf && Math.abs(Fs[j + 1] - r) <= Math.abs(Fs[j] - r)) j++;
      if (nf) out.push({ tMs: r, lagMs: Fs[j] - r });
    }
    return out;
  }

  function patDipEvents(rTimes, fTimes, opts) {
    opts = opts || {};
    var W = opts.baselineWinMs != null ? opts.baselineWinMs : DIP_DEFAULTS.baselineWinMs;
    var THETA = opts.minDipMs != null ? opts.minDipMs : DIP_DEFAULTS.minDipMs;
    var NBEATS = opts.minBeats != null ? opts.minBeats : DIP_DEFAULTS.minBeats;
    var MAXEX = opts.maxExcursionMs != null ? opts.maxExcursionMs : DIP_DEFAULTS.maxExcursionMs;
    var MAXGAP = opts.maxGapMs != null ? opts.maxGapMs : DIP_DEFAULTS.maxGapMs;
    var MINP = opts.minPairs != null ? opts.minPairs : DIP_DEFAULTS.minPairs;
    var segs = opts.segments || null; // [[t0,t1],…] BLE-connection spans; runs never cross them
    // PAT-1 (321 F1) — `opts.seamsMs` is the host clock seams, in the same axis as the beat times.

    /* SURROGATE MODE — `shiftFeetMs` circularly rotates the foot train within its own span before
       anything else runs. This is the estimand's honest null (the event-coupling.js philosophy):
       both trains keep their marginal statistics — every foot interval, every R interval — and only
       the ALIGNMENT is destroyed, so whatever survives is the alignment. It lives INSIDE the
       detector, not in a harness, so the null takes the identical code path: same pairing, same
       shadowing, same baseline, same hysteresis. A null that runs a different pipeline measures the
       difference between pipelines. */
    var F0 = fTimes || [];
    /* A time that is not finite breaks the sort of `_nearestLags`, and every beat after it then pairs with a
       wrong foot. It read as a noisy night. Feet out of order do NOT refuse here: the sort puts them right,
       and a slipped foot can pass the next one (see `_nearestLags`). */
    var fault = _timeFault(rTimes || [], 'R-peak', false) || _timeFault(F0, 'pulse-foot', false);
    if (fault) return { ok: false, reason: fault, nPairs: null };
    if (opts.shiftFeetMs) {
      var srtF = F0.slice().sort(function (a, b) {
        return a - b;
      });
      if (srtF.length > 1) {
        var span = srtF[srtF.length - 1] - srtF[0],
          f0 = srtF[0];
        var sh = ((opts.shiftFeetMs % span) + span) % span;
        F0 = srtF.map(function (f) {
          return f0 + ((f - f0 + sh) % span);
        });
      }
    }

    var L = _nearestLags(rTimes || [], F0);
    if (L.length < MINP) return { ok: false, reason: 'too few R↔foot pairs (' + L.length + ' < ' + MINP + ')', nPairs: L.length };

    /* FOOT-GAP SHADOW — the slip twin's fabrication mode, closed at the source. A missed foot does
       not only lose one beat: the PREVIOUS beat's late (or next beat's early) foot then pairs with
       the wrong R at ≈ RR − (1 RR slip) — a pseudo-excursion of ±(RR − 1000) ≈ ±50 ms that sits
       INSIDE any sane artifact bound and reads as a perfect dip (measured by the twin: two 46 ms
       "events", 4-5 beats each, exactly at the planted slip stretches). The tell is not the lag —
       it is the FOOT TRAIN: a dropout leaves an inter-foot interval far from the running median
       (2× at the gap, and interleaved sub-0.5× where re-emitted feet land). So: any foot adjacent
       to an inter-foot interval outside [0.5×, 1.5×] the median is SUSPECT, and a beat that leans
       on a suspect foot is an artifact — a dip needs continuous optical evidence. */
    var Fs = F0.slice().sort(function (a, b) {
      return a - b;
    });
    var ffs = [];
    for (var fi = 1; fi < Fs.length; fi++) ffs.push(Fs[fi] - Fs[fi - 1]);
    var ffSorted = ffs.slice().sort(function (a, b) {
      return a - b;
    });
    var ffMed = ffSorted.length ? ffSorted[ffSorted.length >> 1] : 0;
    var suspect = {}; // foot TIME → true (times are unique enough at ms resolution for this purpose)
    for (var gi = 0; gi < ffs.length; gi++) {
      if (ffMed > 0 && (ffs[gi] > 1.5 * ffMed || ffs[gi] < 0.5 * ffMed)) {
        suspect[Fs[gi]] = true;
        suspect[Fs[gi + 1]] = true;
      }
    }
    var isSuspect = function (rT, lagMs) {
      return suspect[rT + lagMs] === true; // the paired foot's absolute time
    };

    /* ∅ An ABSENT segment list is not a night with one connection. `segOf` gives every beat the same
       index then, so no run breaks on a reconnect. `applied: false` says that nobody looked, the same
       contract as the seam census below. */
    var segCensus = { applied: !!segs, n: segs ? segs.length : null };
    var segOf = function (t) {
      if (!segs) return 0;
      for (var s = 0; s < segs.length; s++) if (t >= segs[s][0] && t <= segs[s][1]) return s;
      return -1; // outside every declared connection → excluded
    };

    /* PAT-1 (Shrike 321 F1) — THE DIP INDEX SPANNED A HOST CLOCK SEAM. A run broke on a gap, on a
       segment edge, on an artifact and on a suspect foot, and the covered-time denominator excluded
       a gap and a cross-segment span. Neither read a CLOCK SEAM. This module owns the seam doctrine
       itself (`seamRefusals` below): a seam makes a window undefined, because the window no longer
       describes one continuous stretch of signal (owner ruling 2026-09-17). The one caller wired
       seams to the hat windows alone, so a night with a resync published a dip index over beats
       whose spacing the seam had moved.
       A seam is a DISCONTINUITY, so the span that holds it refuses: it breaks the run, and it leaves
       the denominator. The night keeps its index over the stretches that stay continuous, and the
       census below names what the seams cost. The reason is `clock-seam`, the module's own name for
       it, never a borrowed one.
       ∅ An ABSENT seam list is not an empty one. `seamsApplied` reads false when the caller passed
       none, so a reader can tell a seam-free night from a seam-blind denominator. */
    var seams = (opts.seamsMs || [])
      .filter(function (t) {
        return typeof t === 'number' && Number.isFinite(t);
      })
      .sort(function (x, y) {
        return x - y;
      });
    var seamsApplied = opts.seamsMs != null;
    var seamIn = function (t0, t1) {
      if (!seams.length || !(t1 > t0)) return false;
      for (var q = 0; q < seams.length; q++) if (seams[q] > t0 && seams[q] <= t1) return true;
      return false;
    };
    var seamCensus = { applied: seamsApplied, n: seams.length, runBreaks: 0, spansExcluded: 0, excludedMs: 0, reason: seams.length ? 'clock-seam' : null };

    /* Pass 1 — centered rolling median per beat, LEAVE-SELF-OUT. The beat's own lag is excluded
       from its baseline window, and the exclusion is load-bearing: over any locally MONOTONE stretch
       (a slow clock drift between the two axes is enough) the median of a centered window IS the
       centre element, so a self-inclusive baseline makes dev ≡ 0 exactly — measured on the first
       ankle-leg run as a 0.0 ms "noise floor" that was first misdiagnosed as fiducial quantization
       (the feet were 100 % fractional; the zeros were self-agreement). A statistic that contains the
       value it judges cannot deviate — the same self-reference family as §8's "a statistic whose
       reference comes from the data it tests cannot fail". */
    var half = W / 2,
      lo = 0,
      hi = 0,
      n = L.length;
    var base = new Array(n),
      dev = new Array(n),
      nNoBaseline = 0;
    for (var i = 0; i < n; i++) {
      var t = L[i].tMs;
      while (lo < n && L[lo].tMs < t - half) lo++;
      while (hi < n && L[hi].tMs <= t + half) hi++;
      var win = [];
      for (var k = lo; k < hi; k++) if (k !== i) win.push(L[k].lagMs);
      /* ∅ A beat alone in its window has no reference. It was its own baseline before, so it read a
         deviation of exactly 0: a perfect beat in the noise floor, from no comparison at all. */
      if (!win.length) {
        base[i] = null;
        dev[i] = null;
        nNoBaseline++;
        continue;
      }
      win.sort(function (a, b) {
        return a - b;
      });
      base[i] = win[win.length >> 1];
      dev[i] = L[i].lagMs - base[i];
    }

    /* Pass 2 — dip runs with HYSTERESIS (Schmitt-style): a run is a contiguous stretch of
       dev ≤ −Θ/2, and it becomes an EVENT when ≥ NBEATS of it are CORE beats (dev ≤ −Θ). Without
       the two thresholds, one beat whose noise draw lands at −0.9 Θ splits a genuine arousal into
       fragments below NBEATS — measured by the straddle twin, where a real 8-beat, 15 ms dip
       vanished on a single −9.1 ms beat. The event bar stays on CORE beats, so the exit threshold
       adds no sensitivity to noise (a chance run needs NBEATS independent ≤ −Θ draws regardless).
       Runs are still broken by gaps, segment edges, artifacts, and suspect-foot beats. */
    var events = [],
      run = [],
      lastT = null,
      lastSeg = null;
    var flush = function () {
      var core = run.filter(function (b) {
        return b.d <= -THETA;
      });
      if (core.length >= NBEATS) {
        var depths = core.map(function (b) {
          return -b.d;
        });
        events.push({
          tMs: run[0].t,
          durMs: run[run.length - 1].t - run[0].t,
          nBeats: run.length,
          nCore: core.length,
          depthMs: Math.max.apply(null, depths),
          medianDepthMs: depths.slice().sort(function (a, b) {
            return a - b;
          })[depths.length >> 1]
        });
      }
      run = [];
    };
    var artifacts = 0;
    for (var m = 0; m < n; m++) {
      var b = { t: L[m].tMs, d: dev[m] };
      var sg = segOf(b.t);
      var seamBroke = lastT != null && seamIn(lastT, b.t);
      if (seamBroke) seamCensus.runBreaks++;
      var broke = (lastT != null && b.t - lastT > MAXGAP) || (lastSeg != null && sg !== lastSeg) || sg === -1 || seamBroke;
      if (broke) flush();
      lastT = b.t;
      lastSeg = sg;
      if (sg === -1) continue;
      if (b.d === null) {
        flush(); // no baseline, so no deviation: the beat cannot extend a run
        continue;
      }
      if (Math.abs(b.d) > MAXEX || isSuspect(b.t, L[m].lagMs)) {
        artifacts++;
        flush(); // an artifact breaks a run; it never extends or seeds one
        continue;
      }
      if (b.d <= -THETA / 2) run.push(b);
      else flush();
    }
    flush();

    /* Covered time = beat-to-beat spans that could have hosted a run (gaps excluded), so the index
       has an honest denominator — an index over the wall span would dilute on fragmented nights. */
    var coveredMs = 0;
    for (var c = 1; c < n; c++) {
      var dt = L[c].tMs - L[c - 1].tMs;
      if (!(dt <= MAXGAP && segOf(L[c].tMs) !== -1 && segOf(L[c].tMs) === segOf(L[c - 1].tMs))) continue;
      // PAT-1 (321 F1) — a span holding a seam never hosted a run that this index may read.
      if (seamIn(L[c - 1].tMs, L[c].tMs)) {
        seamCensus.spansExcluded++;
        seamCensus.excludedMs += dt;
        continue;
      }
      coveredMs += dt;
    }
    if (!(coveredMs > 0)) return { ok: false, reason: 'no covered span after gap/segment/seam exclusion', nPairs: n, nNoBaseline: nNoBaseline, seams: seamCensus, segments: segCensus };

    var known = dev.filter(function (d) {
      return d !== null;
    });
    if (!known.length) return { ok: false, reason: 'no beat has another beat in its baseline window', nPairs: n, nNoBaseline: nNoBaseline, seams: seamCensus, segments: segCensus };
    var absDev = known
      .map(function (d) {
        return Math.abs(d);
      })
      .sort(function (a, b) {
        return a - b;
      });
    var floor = absDev[absDev.length >> 1];

    /* READABILITY REFUSAL — defined is not informative. When the per-beat noise floor exceeds the
       dip threshold itself, every "event" is four unlucky draws in a row and the index measures the
       noise, not arousals — measured on the first five real nights this ran: floors of 80-122 ms
       against Θ = 10 produced 54-78 "dips"/h with 56-62 ms "depths", i.e. ~Pitson × 4 at ~2× the
       plausible arousal rate, from a signal whose display-waveform feet carry 91.8 ms of foot-to-foot
       sd (PAT-COMPENDIUM §5.2). An index computed there is a well-formed number carrying no
       information, and the tool must say WHY rather than print it. The stats are still returned on
       the refusal so the caller can see how far from readable the night was. */
    if (floor > 2 * THETA) {
      return {
        ok: false,
        reason: 'noise floor ' + floor.toFixed(1) + ' ms > 2×Θ (' + 2 * THETA + ' ms) — per-beat scatter drowns dip-scale excursions',
        nPairs: n,
        coveredHr: coveredMs / 3600000,
        artifactShare: artifacts / n,
        medianAbsDevMs: floor,
        thetaMs: THETA,
        nNoBaseline: nNoBaseline,
        seams: seamCensus,
        segments: segCensus
      };
    }
    /* …and the OPPOSITE degeneracy: a floor of ~0 with a dominant exactly-zero share means the
       deviations are DEGENERATE — either genuinely quantized fiducials (integer-sample feet on a
       coarse grid), or a baseline that contains the value it judges (the self-inclusion defect now
       fixed above — kept as a guard because a regression re-introducing it would resurface exactly
       here). Either way the floor statistic has no dynamic range and the index must not be read.
       The compendium's N-corner-hat trap (§8: "returns 0.00 ms … print the exactly-zero share"). */
    var zeroShare =
      absDev.filter(function (v) {
        return v === 0;
      }).length / absDev.length;
    if (floor === 0 && zeroShare > 0.25) {
      return {
        ok: false,
        reason: 'deviations are QUANTIZED (' + (100 * zeroShare).toFixed(0) + ' % exactly zero) — integer-sample fiducials; sub-sample the foot before indexing dips',
        nPairs: n,
        coveredHr: coveredMs / 3600000,
        artifactShare: artifacts / n,
        medianAbsDevMs: floor,
        zeroShare: zeroShare,
        thetaMs: THETA,
        nNoBaseline: nNoBaseline,
        seams: seamCensus,
        segments: segCensus
      };
    }
    /* CHANCE LINE — an index without a null beside it is a number wearing a costume. Under a
       (deliberately optimistic) independence assumption, the expected rate of ≥NBEATS-core runs from
       noise alone is pairs/h × p^N × (1−p), with p MEASURED as the share of devs at or below −Θ —
       not a Gaussian guess. Optimistic because real devs are autocorrelated, so the true chance rate
       is HIGHER than this line; an observed index near or below it is therefore certainly noise,
       while an index well above it is only *candidate* signal (the shuffle null in the brief remains
       owed for any published claim). Measured on the first readable real night: floor 17 ms against
       Θ = 10 gave 76.8 dips/h — chance-dominated, and this line is what says so. */
    var pBelow =
      known.filter(function (d) {
        return d <= -THETA;
      }).length / known.length;
    var pairsPerHr = known.length / (coveredMs / 3600000);
    var chancePerHr = pairsPerHr * Math.pow(pBelow, NBEATS) * (1 - pBelow);
    var idx = events.length / (coveredMs / 3600000);
    return {
      ok: true,
      events: events,
      dipIndexPerHr: idx,
      chanceIndexPerHr: chancePerHr,
      liftVsChance: chancePerHr > 0 ? idx / chancePerHr : idx > 0 ? Infinity : null,
      pBelowTheta: pBelow,
      nEvents: events.length,
      nPairs: n,
      coveredHr: coveredMs / 3600000,
      artifactShare: artifacts / n,
      medianAbsDevMs: floor, // the noise floor the Θ threshold competes with
      thetaMs: THETA,
      // PAT-1 (321 F1) — what the clock seams cost this index, and whether a seam list reached it.
      seams: seamCensus,
      segments: segCensus,
      nNoBaseline: nNoBaseline // beats with no other beat in the baseline window; outside every share below n
    };
  }

  /* ══ THE FOREHEAD CORNER — the Muse S Athena optics, as PpgDex already measured them ═══════════
     TWO NUMBERS, ONE SOURCE. PpgDex measured both on its own corpus and `ppgdex-app.js` states the
     measurements beside them: the headband reports RECEIVED light, which falls at systole, so its
     pulse is inverted on every unit of the model (`sign: -1`), and its foot in the 0.5-8 Hz band
     rides noise, so the voted beats keep that band and the foot is re-timed in 0.5-3 Hz
     (`footHiHz: 3`). The suite asserts these two values against `ppgdex-app.js`'s own constants, so
     neither side can move alone. A drifted sign does not fail loudly — it doubles a published rMSSD.
     Here rather than in `muse-frame.js`: no app bundle carries this file, so a constant placed here
     moves no `manifestHash` and owes no fixture re-verification (CLAUDE.md §🔏, §👥.3). */
  var FOREHEAD = { role: 'forehead', sign: -1, footHiHz: 3 };

  /* ══ THE FOREHEAD STREAM ARRIVES AS DEVICE FRAMES, NEVER AS SAMPLES ═══════════════════════════
     The Muse S Athena recorder writes one `_RAW.txt` of frames, and the optical samples exist only
     inside them. `MuseFrame.OpticsPpg` decodes them into the per-sample layout `PPGDSP.parsePPG`
     already takes, so this leg needs no second parser. The file is STREAMED: a full night of frames
     passes the longest string a browser can hold, which is why PpgDex streams it too.
     The `finish()` record names its own refusal (`no-row`, `no-optical-record`) and counts what it
     lost, so a night with no optical record reads null with a reason rather than an empty leg (§∅).
     A realm without `TextDecoderStream` falls back to one read — the suite's shim is one such realm.

     ONE COPY, HERE. Two realms decode this stream: `pat-feasibility-worker.js` and
     `sensor-trio-worker.js`. A device-frame decoder that exists twice drifts, which is the same
     argument that put `FOREHEAD` above in this file, so both callers read this one (board #8984,
     #8987). Here rather than in `muse-frame.js` because `EEGDex.html` and `PpgDex.html` both carry
     that file, so an edit there moves two `manifestHash` values and the compute closure with them.

     `hostMs` is OPTIONAL and LAST (§🧪). Absent, the host stamp is read through `DexClock`, which
     the Clock Contract makes the one parser. A realm that carries no `clock.js` and passes no
     `hostMs` gets a NAMED throw rather than a bare `ReferenceError` (§👥.3). */
  function decodeMuseOptics(f, hostMs) {
    var stamp = hostMs;
    if (typeof stamp !== 'function') {
      if (typeof DexClock === 'undefined' || !DexClock || typeof DexClock.parseTimestamp !== 'function')
        throw new Error('PATAlign.decodeMuseOptics: no hostMs given and this realm carries no clock.js — the host stamp has no parser');
      stamp = function (str) {
        var ts = DexClock.parseTimestamp(str);
        return ts ? ts.tMs : null;
      };
    }
    var ppg = new MuseFrame.OpticsPpg({ hostMs: stamp });
    if (typeof f.stream !== 'function' || typeof TextDecoderStream === 'undefined') {
      return f.text().then(function (txt) {
        ppg.push(txt);
        return ppg.finish();
      });
    }
    var reader = f.stream().pipeThrough(new TextDecoderStream()).getReader();
    function step() {
      return reader.read().then(function (r) {
        if (r.done) return ppg.finish();
        ppg.push(r.value);
        return step();
      });
    }
    return step();
  }

  /* ══ A DISCONTINUITY REFUSES, REDUCED COVERAGE ANNOTATES (owner ruling 2026-09-17) ═════════════
     The capture-host writes two sidecars beside every optical stream, and they answer DIFFERENT
     questions. `<base>RUNS.txt` marks held or dropped samples — reduced coverage, and `parsePPG`
     already carries it through `runsText`, so a window keeps its value with `n` beside it.
     `<base>SEAMS.txt` marks a CLOCK SEAM, where the host axis stepped: the window no longer
     describes one continuous stretch of signal, so its value is not reduced, it is undefined.

     `seamRefusals` names each window that a seam falls inside. The refusal travels as a reason, never
     as a 0 and never as a shorter list with no note (CLAUDE.md §∅): a caller that drops the windows
     keeps the count and the reason beside the number it publishes. `padMs` widens the interval when a
     seam's own placement is uncertain; it defaults to 0, so no published window moves.

     THE LINE IS WHETHER ONE WINDOW STILL DESCRIBES ONE STRETCH. A 120 s dropout inside a 5-min window
     keeps the metric; a 0.6 s seam does not. That is the ruling, not a preference for caution. */
  function seamRefusals(windows, seamsMs, opts) {
    var o = opts || {},
      win = o.winMs == null ? 300000 : o.winMs,
      pad = o.padMs == null ? 0 : o.padMs,
      out = [],
      i,
      j;
    var S = (seamsMs || []).filter(function (s) {
      return s != null && isFinite(s);
    });
    for (i = 0; i < (windows || []).length; i++) {
      /* A hat window carries `t0` (its start) and `t` (its centre), so read `t0` when it exists. A
         caller with start-only windows keeps today's behaviour. */
      var w = windows[i],
        t = w ? (w.t0 != null ? w.t0 : w.t) : null,
        hit = null;
      if (t == null || !isFinite(t)) {
        out.push({ tMs: null, reason: 'window-start-absent' });
        continue;
      }
      for (j = 0; j < S.length && hit === null; j++) if (S[j] >= t - pad && S[j] < t + win + pad) hit = S[j];
      out.push(hit === null ? null : { tMs: hit, reason: 'clock-seam' });
    }
    return out;
  }
  /* The windows a seam leaves usable, with the refusal counted rather than silently dropped. Every
     window refused reads `ok: false` with the reason, so a leg over a seam-filled night is null and
     named, never an average over two unconnected stretches. */
  function applySeamRefusals(windows, refusals) {
    var kept = [],
      refused = [],
      i;
    for (i = 0; i < (windows || []).length; i++) {
      if (refusals && refusals[i]) refused.push({ index: i, tMs: windows[i] && windows[i].t, reason: refusals[i].reason, seamMs: refusals[i].tMs });
      else kept.push(windows[i]);
    }
    return {
      ok: kept.length > 0,
      kept: kept,
      refused: refused,
      nRefused: refused.length,
      reason: kept.length > 0 ? null : refused.length ? refused[0].reason : 'no-windows'
    };
  }

  /* ══ THE WINDOW RULE, FOR ANY NUMBER OF CORNERS ════════════════════════════════════════════════
     The three-site hat buckets each leg's coupled beats into 5-min bins and keeps a bin only when
     EVERY pair coupled `minBeats` beats inside it (`pat-feasibility-worker.js` `threeHat`). Four
     corners need the same rule over 6 pairs, so the rule lives here once and the suite pins it to the
     worker's own windows on a planted night. `_med` repeats the worker's median definition exactly —
     a lower-middle average on an even count, never an interpolated quantile — because a different
     median would move every window value and every number downstream of it.

     THE BIN IS ABSOLUTE, so two pairs that never overlap share no window and the night refuses. Each
     window carries `t0` (its start) and `t` (its centre, the field `threeHat` publishes), so a caller
     can hand the same window to `seamRefusals` without re-deriving either.

     WEIGHTS ARE INJECTED, never imported: a weighted median belongs to `analysis-stats.js`, and this
     file holds the PAT geometry. `opts.weightedMedian` takes (values, weights); absent, every window
     median is the plain median and the output matches the unweighted column. */
  var HAT = { winMs: 300000, minBeats: 50, minWindows: 12 };
  function _med(a) {
    if (!a.length) return NaN;
    var b = a.slice().sort(function (x, y) {
      return x - y;
    });
    var m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  function _hatKey(names, i, j) {
    return names[i] + '|' + names[j];
  }
  function _hatPick(obj, names, i, j) {
    var a = _hatKey(names, i, j),
      b = _hatKey(names, j, i);
    if (obj && obj[a] != null) return obj[a];
    if (obj && obj[b] != null) return obj[b];
    return null;
  }
  function hatWindows(pairs, names, opts) {
    var o = opts || {},
      win = o.winMs == null ? HAT.winMs : o.winMs,
      minBeats = o.minBeats == null ? HAT.minBeats : o.minBeats,
      minWin = o.minWindows == null ? HAT.minWindows : o.minWindows,
      wmed = typeof o.weightedMedian === 'function' ? o.weightedMedian : null,
      N = names ? names.length : 0,
      keys = [],
      buckets = {},
      refused = [],
      i,
      j;
    if (N < 3) return { ok: false, n: N, windows: [], reason: 'fewer-than-three-corners', refusedPairs: [] };
    for (i = 0; i < N; i++) {
      for (j = i + 1; j < N; j++) {
        var key = _hatKey(names, i, j),
          c = _hatPick(pairs, names, i, j);
        keys.push(key);
        if (!c || !c.ok || !c.patAtR) {
          refused.push({ pair: key, reason: (c && c.reason) || 'not coupled' });
          continue;
        }
        var bk = {},
          ws = c.w || null;
        for (var k = 0; k < c.patAtR.length; k++) {
          var b = Math.floor(c.patAtR[k].t / win);
          (bk[b] || (bk[b] = [])).push(ws ? { lag: c.patAtR[k].lag, w: ws[k] } : c.patAtR[k].lag);
        }
        buckets[key] = bk;
      }
    }
    if (refused.length) {
      return {
        ok: false,
        n: N,
        windows: [],
        refusedPairs: refused,
        reason:
          'a pair did not couple — ' +
          refused
            .map(function (r) {
              return r.pair + ': ' + r.reason;
            })
            .join(' · ')
      };
    }
    var bins = {};
    keys.forEach(function (key) {
      Object.keys(buckets[key]).forEach(function (b) {
        bins[b] = true;
      });
    });
    var windows = Object.keys(bins)
      .map(Number)
      .sort(function (a, b) {
        return a - b;
      })
      .filter(function (b) {
        return keys.every(function (key) {
          return buckets[key][b] && buckets[key][b].length >= minBeats;
        });
      })
      .map(function (b) {
        var w = { bin: b, t0: b * win, t: (b + 0.5) * win, med: {}, n: {} };
        keys.forEach(function (key) {
          var v = buckets[key][b];
          w.n[key] = v.length;
          w.med[key] =
            typeof v[0] === 'number' || !wmed
              ? _med(
                  v.map(function (x) {
                    return typeof x === 'number' ? x : x.lag;
                  })
                )
              : wmed(
                  v.map(function (x) {
                    return x.lag;
                  }),
                  v.map(function (x) {
                    return x.w;
                  })
                );
        });
        return w;
      });
    if (windows.length < minWin) {
      return {
        ok: false,
        n: N,
        windows: windows,
        refusedPairs: [],
        reason: windows.length + ' windows with all ' + keys.length + ' pairs coupled (< ' + minWin + ')'
      };
    }
    return { ok: true, n: N, pairs: keys, windows: windows, refusedPairs: [], reason: null, winMs: win, minBeats: minBeats };
  }
  /* The per-pair series `AnalysisStats.nCornerPairVar` takes, read off the kept windows. A pair with no
     window reads an EMPTY array rather than a 0, so the dispersion refuses by name downstream. */
  function pairWindowValues(windows, names) {
    var out = {},
      i,
      j;
    for (i = 0; i < (names || []).length; i++) {
      for (j = i + 1; j < names.length; j++) {
        var key = _hatKey(names, i, j);
        out[key] = (windows || []).map(function (w) {
          return w.med[key];
        });
      }
    }
    return out;
  }

  var api = {
    envelope: envelope,
    findAnchors: findAnchors,
    lagAtAnchor: lagAtAnchor,
    alignByAnchors: alignByAnchors,
    coupleRtoFoot: coupleRtoFoot,
    windowInHole: windowInHole,
    coverableBeats: coverableBeats,
    patDipEvents: patDipEvents,
    hatWindows: hatWindows,
    pairWindowValues: pairWindowValues,
    HAT: HAT,
    seamRefusals: seamRefusals,
    applySeamRefusals: applySeamRefusals,
    FOREHEAD: FOREHEAD,
    decodeMuseOptics: decodeMuseOptics,
    PHYS: PHYS,
    DEFAULTS: DEFAULTS,
    DIP_DEFAULTS: DIP_DEFAULTS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.PATAlign = api;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : null);
