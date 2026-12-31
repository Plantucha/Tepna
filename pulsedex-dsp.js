/* ════ PulseDex · DSP (pulsedex-dsp.js) ────────────────────────────────────────────────
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   RR signal math: time/frequency-domain HRV, Poincaré, Welltory-calibrated
   estimates, VO₂/BP proxies, advanced metrics (Lomb–Scargle, DFA α1, SampEn,
   fragmentation, PRSA), RR parsing, artifact correction, recording classifier,
   windowed analysis & the SVG line-chart helper. Function declarations only.
   Plain global script (matches pulsedex-overview.js convention). Globals: math/metric fns + `lastResult` state.
   No external libraries. ════════════════════════════════════════════════════ */

/* ════ NAMESPACED BUILD (SIGNAL-ADAPTER-FOLLOWUPS §3) ═══════════════════════════
   The whole DSP body is wrapped in ONE IIFE so its math/clock helpers (mean, std,
   rmssd, parseTimestamp, the interval parser …) stay closure-LOCAL and never leak
   as bare globals. This lets the Data Unifier / OverDex co-load this DSP in the
   SAME realm as oxydex/hrvdex/integrator-dsp.js (which declare colliding bare
   names) WITHOUT the per-node isolation iframe. The public surface hangs off
   root.PulseDex. App back-compat: the sibling files (render/overview/cross/app)
   call the bare helpers, so UNLESS root.__DEX_NAMESPACED__ is set (the co-load
   realm sets it) every helper is re-exported onto the global at the end — identical
   to the pre-wrap behavior. Mutable cross-file state (lastResult, written by the
   app) is proxied via an accessor so the app's bare `lastResult = …` keeps
   targeting the in-closure binding. ════════════════════════════════════════════ */
(function (root) {
  // ─── MATH ─────────────────────────────────────────────────────────────────────

  /* ════ CANONICAL CLOCK · CLOCK-UNIFY (duplicated locally per app) ═══════════
   tMs = floating wall-clock ms: the recording's LOCAL civil time encoded as if
   it were UTC. ALWAYS read back via getUTC* getters. Viewer-timezone-independent.
   parseTimestamp(raw,opts) → { tMs, offsetMin } | null. See CLOCK-UNIFY-BRIEF.md §1. */
  /* ── §1 CLOCK CONTRACT — single-sourced in clock.js (A5, owner-ratified 2026-07-03;
   OWN-THE-BUILD-FOLLOWUPS §3). The former verbatim mirror block lived here; clock.js now
   carries THE canonical tzOffset + _ckP2/_ckNumEpoch/_ckZoneMin/_ckDMY + parseTimestamp and
   loads BEFORE this file in every
   host + bundle (dex-coload.js / *.src.html). Local aliases keep every internal call site
   and the back-compat re-export tail byte-compatible. ── */
  var tzOffset = DexClock.tzOffset,
    _ckP2 = DexClock._ckP2,
    _ckNumEpoch = DexClock._ckNumEpoch,
    _ckZoneMin = DexClock._ckZoneMin,
    _ckDMY = DexClock._ckDMY,
    parseTimestamp = DexClock.parseTimestamp;
  /* CLOCK-SEAM TRIPWIRE (clock-seam.js; Clock Contract §7, DEVICE-TIME-HANDLING-2026-10-29 §U3).
     A beat series has no cadence, so the helper judges only BACKWARD stamps here and says in
     `forwardDecidable:false` that a forward jump cannot be told from a gap by phase. */
  /* ⚠️ ABSENCE-TOLERANT ON PURPOSE, AND NOT SILENTLY. Every bundle carrying this DSP inlines
     `clock-seam.js`; a tool's `vm` realm may not. About twenty tools build a realm from their own
     module literal, and a hard alias made each one a ReferenceError at load — measured 2026-10-29,
     `cpap-oxy-couple.mjs` exited 1 over an empty root where it had exited 2. §👥.3 warns that a bare
     guard turns that crash into silent disablement, so this fallback REFUSES instead: the scan carries
     `reason:'seam-module-absent'` and the published summary reads `scanned:false` with null counts,
     never a clean zero (§∅). The shape is the one `seamSummary` returns for any refused scan, and a
     suite leg holds the two DSPs' fallbacks identical. */
  var _DexSeamMod = typeof DexSeam !== 'undefined' ? DexSeam : null;
  var _seamAbsentScan = function () {
    return { ok: false, reason: 'seam-module-absent', n: 0, seams: [], dropouts: [], reorders: [], unsettled: [] };
  };
  var _seamAbsentSummary = function (s) {
    return { scanned: false, reason: (s && s.reason) || 'seam-module-absent', seams: null, dropouts: null, barMs: null, forwardDecidable: null };
  };
  var _seamAbsentVerdict = function () {
    return { decided: false, continuous: null, reason: 'seam-module-absent', seams: [] };
  };
  var seamScan = _DexSeamMod ? _DexSeamMod.seamScan : _seamAbsentScan,
    seamSummary = _DexSeamMod ? _DexSeamMod.seamSummary : _seamAbsentSummary,
    seamWindowVerdict = _DexSeamMod ? _DexSeamMod.windowVerdict : _seamAbsentVerdict;
  function fmtClock(ms) {
    var d = new Date(ms);
    return _ckP2(d.getUTCHours()) + ':' + _ckP2(d.getUTCMinutes());
  }
  function fmtDate(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + _ckP2(d.getUTCMonth() + 1) + '-' + _ckP2(d.getUTCDate());
  }
  function fmtDateTime(ms) {
    return fmtDate(ms) + ' ' + fmtClock(ms);
  }

  /* §B1 · interval-likeness ceiling. An interval series must CONSERVE TIME — the gaps between beats
   sum to the time they span. Measured on the real corpus: 19/19 genuine RR/PPI recordings land at
   1.00–1.01. The H10 accelerometer read as RR claims 24.6×, the Verity 15.6×. 2.0 sits ~8× above the
   worst genuine file and ~8× below the nearest offender, and it can only fire on the IMPOSSIBLE side
   (dropped beats shrink the sum, never grow it). Not a variability floor: a genuinely flat recording
   still conserves time. */
  const PD_MAX_TIME_RATIO = 2.0;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  /* ∅ ABSENCE IS NULL — the PulseDex half of RESIDUE 2026-10-06-zero-on-empty-dsp-helpers, whose
     ECGDex half landed in #3567. A flat series has a sample SD of exactly 0, so `0` on an input of
     fewer than two values told the next caller "measured, and flat" about nothing measured. All 20
     call sites of the three helpers guard a short input today — `pdComputeResult` refuses under 10
     beats, `windowAnalysis` needs 20 per window, `_pdSeriesStats` 3, `compareIntervalSeries` 5 matched
     beats, the window medians 3 windows — so no number moves here; what changes is what the helper
     tells a caller that forgets to. */
  const std = (a) => {
    if (a.length < 2) return null;
    const m = mean(a);
    let s = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - m;
      s += d * d;
    }
    return Math.sqrt(s / (a.length - 1));
  }; // sample SD (÷N−1) — HRV Task Force / Kubios convention, unified fleet-wide 2026-06-24
  /* PZ-1 (Tern batch 220 F1, I1) — A PAIR THAT STRADDLES A REMOVED MEMBER IS NO SUCCESSIVE PAIR.
     The parser and `_pdDropAbsent` drop a blocked, a 0 ms and an unread member, so the two beats
     beside the hole sit next to each other in the survivor array. They never followed each other,
     so their difference is a seam and it leaves the successive-difference metrics. `brk` is a
     mask over the array: `brk[i]` set means the pair (i-1, i) straddles a removal. It is optional
     and LAST, so a caller that holds no positions gets the old pairing. With no pair left, each
     metric reads null, as `std` does, never NaN or -0 (§∅). */
  const rmssd = (a, brk) => {
    let s = 0,
      n = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) continue;
      s += (a[i] - a[i - 1]) ** 2;
      n++;
    }
    return n ? Math.sqrt(s / n) : null;
  };
  const pnn50 = (a, brk) => {
    let n = 0,
      p = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) continue;
      p++;
      if (Math.abs(a[i] - a[i - 1]) > 50) n++;
    }
    return p ? (n / p) * 100 : null;
  };
  /* MET-8a — pNN20 (Mietus et al. 2002, Heart, doi:10.1136/heart.88.4.378): the `pnn50` pair
     population with a 20 ms threshold. A pair across a removed member leaves the numerator AND the
     denominator; no measured pair is null, never 0. */
  /* MET-8c — heart-rate asymmetry over the `pnn50` pair population. A pair is one Poincaré point
     (RR_n, RR_n+1). A point ON the line of identity has no direction, so it leaves both indices.
     Guzik index: the share of the squared distance to the line held by the points above it, where
     RR grows (Guzik et al. 2006, Biomed Tech, doi:10.1515/BMT.2006.054). Porta index: the share of
     the off-line points below it, where RR shrinks (Porta et al. 2008, Am J Physiol Regul Integr Comp
     Physiol, doi:10.1152/ajpregu.00129.2008). Both are 50 % on a symmetric record. A pair across a
     removed member is skipped, as in `pnn50`. With no off-line point both are null, never 50. */
  const HRA_NO_OFFLINE_REASON = 'no successive pair differs, so no point lies off the line of identity';
  const hraIndices = (a, brk) => {
    let up = 0,
      down = 0,
      dAbove = 0,
      dAll = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) continue;
      const d = a[i] - a[i - 1];
      if (d === 0) continue;
      const d2 = (d * d) / 2; // squared distance of the point to the line of identity
      dAll += d2;
      if (d > 0) {
        up++;
        dAbove += d2;
      } else down++;
    }
    const m = up + down;
    if (!m) return { guzik: null, porta: null, offLine: 0 };
    return { guzik: +((dAbove / dAll) * 100).toFixed(1), porta: +((down / m) * 100).toFixed(1), offLine: m };
  };
  /* MET-8c — symbolic dynamics (Porta et al. 2001, IEEE Trans Biomed Eng, doi:10.1109/10.959324).
     The window is quantised into SYMDYN_LEVELS equal bins over its own min to max. Each word of three
     successive symbols falls into one family: 0V (no change), 1V (one change), 2LV (two changes in
     the same direction) or 2UV (two changes in opposite directions). Each figure is the family's share
     of all words. A word across a removed member is skipped, so `brk[i]` drops the word that ends at i
     or at i + 1. A window with no range, or with no whole word, is null with its reason, never 0. */
  const SYMDYN_LEVELS = 6;
  const SYMDYN_SHORT_REASON = 'fewer than 3 intervals in the analysed window, so no 3-beat word exists';
  const SYMDYN_FLAT_REASON = 'every interval in the analysed window is equal, so the 6-level quantisation has no range';
  const SYMDYN_SPLIT_REASON = 'no 3-beat word lies inside one unbroken stretch between dropouts';
  const symbolicDynamics = (a, brk) => {
    const none = (reason) => ({ p0V: null, p1V: null, p2LV: null, p2UV: null, words: 0, reason });
    const n = a.length;
    if (n < 3) return none(SYMDYN_SHORT_REASON);
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < n; i++) {
      if (a[i] < lo) lo = a[i];
      if (a[i] > hi) hi = a[i];
    }
    if (!(hi > lo)) return none(SYMDYN_FLAT_REASON);
    const w = (hi - lo) / SYMDYN_LEVELS;
    const sym = (/** @type {number} */ v) => Math.min(SYMDYN_LEVELS - 1, Math.floor((v - lo) / w));
    let c0 = 0,
      c1 = 0,
      cL = 0,
      cU = 0;
    for (let i = 2; i < n; i++) {
      if (brk && (brk[i - 1] || brk[i])) continue;
      const s1 = sym(a[i - 1]),
        d1 = s1 - sym(a[i - 2]),
        d2 = sym(a[i]) - s1;
      if (!d1 && !d2) c0++;
      else if (!d1 || !d2) c1++;
      else if (d1 > 0 === d2 > 0) cL++;
      else cU++;
    }
    const words = c0 + c1 + cL + cU;
    if (!words) return none(SYMDYN_SPLIT_REASON);
    const pct = (/** @type {number} */ c) => +((c / words) * 100).toFixed(1);
    return { p0V: pct(c0), p1V: pct(c1), p2LV: pct(cL), p2UV: pct(cU), words, reason: null };
  };
  /* MET-8d — multiscale entropy (Costa et al. 2002, Phys Rev Lett, doi:10.1103/PhysRevLett.89.068102).
     The series is coarse-grained at scales 1 to MSE_SCALES by the mean of non-overlapping runs of
     tau intervals, and each scale gets a sample entropy with m = 2 and r = 0.15 × the SD of the
     analysed stretch, fixed across scales. The complexity index is the sum over the scales, the
     short-scale area of Costa et al. 2005 (Phys Rev E, doi:10.1103/PhysRevE.71.021906).
     A coarse-grained mean across a removed member mixes beats that never followed each other, so
     the figure reads ONE unbroken stretch: the longest one, cut to its central MSE_MAX_N intervals
     to bound the O(N²) cost. Each scale must keep MSE_MIN_POINTS points. A stretch too short for
     that, a flat stretch, or a scale with no matched template is null with its reason, never 0. */
  /* MET-8f — ULF power, the band at or below 0.003 Hz. It needs a record of at least 24 h (Shaffer
     2017, Front Public Health, doi:10.3389/fpubh.2017.00258, after the Task Force 1996). A shorter
     record holds no ULF figure, so the value is null and names the span.
     METHOD. The node averages the intervals in 60 s bins and runs a Lomb–Scargle periodogram over
     the bin means, on the grid k / span up to 0.003 Hz. The scale is absolute: by Parseval, the
     powers over a full grid add to variance × span / (2 × bin), so each grid point adds
     P × 2 × bin / span. A scale from the sum of the grid itself is not correct. A cycle at the
     bins' own Nyquist, 1/120 Hz, can sit just past the last grid point. The sum then holds
     leakage only, and that scale gave the whole variance to the leakage. A 60 s mean
     keeps about 95 % of the amplitude at 0.003 Hz, and more below it. An empty bin is absent,
     never a zero, and the Lomb–Scargle periodogram needs no even spacing. So a dropout reduces the
     bin count, which travels beside the value, and refuses nothing. */
  const ULF_HI_HZ = 0.003;
  const ULF_MIN_SPAN_S = 86400;
  const ULF_BIN_S = 60;
  /** @param {ArrayLike<number>} rr @param {ArrayLike<number>} tSec @returns {{ulf: number|null, spanH: number|null, bins: number|null, reason: string|null}} */
  const ulfPower = (rr, tSec) => {
    const n = Math.min(rr ? rr.length : 0, tSec ? tSec.length : 0);
    if (n < 2) return { ulf: null, spanH: null, bins: null, reason: 'fewer than 2 timed intervals, so the record spans no time' };
    const t0 = tSec[0],
      span = tSec[n - 1] - t0,
      spanH = +(span / 3600).toFixed(1);
    if (!(span >= ULF_MIN_SPAN_S)) return { ulf: null, spanH, bins: null, reason: 'the record spans ' + spanH + ' h, and the ULF band needs at least 24 h' };
    const nb = Math.floor(span / ULF_BIN_S) + 1,
      sum = new Float64Array(nb),
      tSum = new Float64Array(nb),
      cnt = new Uint32Array(nb);
    for (let i = 0; i < n; i++) {
      if (!isFinite(rr[i]) || !isFinite(tSec[i])) continue;
      const k = Math.floor((tSec[i] - t0) / ULF_BIN_S);
      sum[k] += rr[i];
      tSum[k] += tSec[i] - t0;
      cnt[k]++;
    }
    const x = [],
      tb = [];
    for (let k = 0; k < nb; k++)
      if (cnt[k]) {
        x.push(sum[k] / cnt[k]);
        tb.push(tSum[k] / cnt[k]);
      }
    const m = x.length;
    if (m < 2) return { ulf: null, spanH, bins: m, reason: 'fewer than 2 bins of 60 s hold a finite interval' };
    let mu = 0;
    for (let i = 0; i < m; i++) mu += x[i];
    mu /= m;
    for (let i = 0; i < m; i++) x[i] -= mu; // every bin mean equal gives a measured zero, like a flat band
    let low = 0;
    // a division, so the 0.003 Hz edge lands on the grid exactly
    for (let k = 1; k / span <= ULF_HI_HZ; k++) {
      const w = (2 * Math.PI * k) / span;
      let s2 = 0,
        c2 = 0;
      for (let i = 0; i < m; i++) {
        s2 += Math.sin(2 * w * tb[i]);
        c2 += Math.cos(2 * w * tb[i]);
      }
      const tau = Math.atan2(s2, c2) / (2 * w);
      let xc = 0,
        xs = 0,
        cc = 0,
        ss = 0;
      for (let i = 0; i < m; i++) {
        const c = Math.cos(w * (tb[i] - tau)),
          s = Math.sin(w * (tb[i] - tau));
        xc += x[i] * c;
        xs += x[i] * s;
        cc += c * c;
        ss += s * s;
      }
      low += 0.5 * ((xc * xc) / (cc || 1) + (xs * xs) / (ss || 1));
    }
    return { ulf: Math.round((low * 2 * ULF_BIN_S) / span), spanH, bins: m, reason: null };
  };

  const MSE_SCALES = 5;
  const MSE_MIN_POINTS = 200;
  const MSE_MAX_N = 6000;
  const MSE_R = 0.15;
  /** @param {ArrayLike<number>} x @param {number} r @returns {number|null} */
  const _mseSampEn = (x, r) => {
    const n = x.length;
    let B = 0,
      A = 0;
    for (let i = 0; i < n - 2; i++) {
      for (let j = i + 1; j < n - 2; j++) {
        if (Math.abs(x[i] - x[j]) > r || Math.abs(x[i + 1] - x[j + 1]) > r) continue;
        B++;
        if (Math.abs(x[i + 2] - x[j + 2]) <= r) A++;
      }
    }
    return B && A ? -Math.log(A / B) : null;
  };
  /** @param {ArrayLike<number>} a @param {ArrayLike<number>|null} [mask] */
  const multiscaleEntropy = (a, mask) => {
    let bs = 0,
      bl = 0,
      s = 0;
    for (let i = 1; i <= a.length; i++) {
      if (i < a.length && !(mask && mask[i])) continue;
      if (i - s > bl) {
        bl = i - s;
        bs = s;
      }
      s = i;
    }
    const need = MSE_SCALES * MSE_MIN_POINTS;
    if (bl < need)
      return { curve: null, ci: null, n: bl, reason: 'the longest unbroken stretch holds ' + bl + ' intervals, and scale ' + MSE_SCALES + ' needs ' + need + ' to keep ' + MSE_MIN_POINTS + ' points' };
    const n = Math.min(bl, MSE_MAX_N),
      off = bs + ((bl - n) >> 1);
    const x = Array.prototype.slice.call(a, off, off + n);
    let mu = 0;
    for (const v of x) mu += v;
    mu /= n;
    let ss = 0;
    for (const v of x) ss += (v - mu) * (v - mu);
    const sd = Math.sqrt(ss / (n - 1));
    if (!(sd > 0)) return { curve: null, ci: null, n, reason: 'every interval in the analysed stretch is equal, so the tolerance r is 0' };
    const r = MSE_R * sd;
    /** @type {(number|null)[]} */
    const curve = [];
    for (let tau = 1; tau <= MSE_SCALES; tau++) {
      const y = [];
      for (let j = 0; j + tau <= n; j += tau) {
        let m = 0;
        for (let k = 0; k < tau; k++) m += x[j + k];
        y.push(m / tau);
      }
      const se = _mseSampEn(y, r);
      curve.push(se == null ? null : +se.toFixed(3));
    }
    const miss = curve.indexOf(null);
    if (miss >= 0) return { curve, ci: null, n, reason: 'no template pair matched at scale ' + (miss + 1) + ', so its sample entropy is undefined' };
    let ci = 0;
    for (const v of curve) ci += /** @type {number} */ (v);
    return { curve, ci: +ci.toFixed(3), n, reason: null };
  };
  const pnn20 = (a, brk) => {
    let n = 0,
      p = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) continue;
      p++;
      if (Math.abs(a[i] - a[i - 1]) > 20) n++;
    }
    return p ? (n / p) * 100 : null;
  };
  /* ∅ API sweep F037 — a count over no pair is no count. `rmssd`, `pnn50` and `pnn20` read null when
     no successive pair entered the population, and this count reads null with them, never 0. */
  const nn50c = (a, brk) => {
    let n = 0,
      p = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) continue;
      p++;
      if (Math.abs(a[i] - a[i - 1]) > 50) n++;
    }
    return p ? n : null;
  };
  /** PZ-1 · the pairs the metrics above read, and the pairs they skipped.
   *  PLB-1 (Tern batch 253, O1) · …AND HOW MANY OF THE READ PAIRS CARRY A VALUE THE CLEANER WROTE.
   *  `straddling` counts the PARSER's removals only, so a pair across a value the CLEANER
   *  manufactured read as ordinary: `pairs 21599` counted two pairs over a number no device
   *  measured. `corrected` is a census and nothing else — it OVERLAPS `pairs` by construction, it
   *  changes no metric, and `pairs + straddling === a.length - 1` stays the arithmetic a consumer
   *  checks. A pair counts when EITHER member's value moved, because `rmssd` and `pnn50` read the
   *  difference of the two. `null` when no mask arrived: then no step measured which values moved
   *  (§∅), which is not the same as a record the cleaner left alone.
   *  @param {number[]} a @param {Uint8Array|null} brk @param {Uint8Array|null} [made]
   *  @returns {{pairs:number, straddling:number, corrected:number|null}} */
  const _pdPairs = (a, brk, made) => {
    let pairs = 0,
      straddling = 0,
      corrected = 0;
    for (let i = 1; i < a.length; i++) {
      if (brk && brk[i]) {
        straddling++;
        continue;
      }
      pairs++;
      /* API sweep F038 — the census counts READ pairs only, so `corrected` never exceeds `pairs`. */
      if (made && (made[i] || made[i - 1])) corrected++;
    }
    return { pairs, straddling, corrected: made ? corrected : null };
  };
  /* MSX-32 — THE BEATS OF A REFUSED RUN LEAVE THE WHOLE-RECORD METRICS, AND THE SHARE DECIDES. The owner
     ruling of 2026-09-17 refuses a discontinuity and annotates reduced coverage. One run of 11 beats in
     100 000 is reduced coverage, and it refused the whole record. So the runs go out, the pair across
     each cut is a break, and the share travels beside the metrics. Above the bound the record still
     refuses as `ectopic-run`, because the beats that stay are then contaminated too. Measured
     2026-12-19 on the 18 records of nsrdb against the normal-beat pairs of its annotations: 8 refused
     records lose at most 0.6 % and read rMSSD at -21 % to +28 %. 3 lose 11.4 % to 40.9 % and still
     read +30 % to +45 %, with 9 % to 22 % of the beats that stay also flagged. The bound sits in that
     gap. 3 % is near its geometric middle (2.6 %), and every bound from 0.6 % to 11.4 % gives the same result
     on these records. No other data set has tested it. */
  const PD_RUN_EXCLUDE_MAX_SHARE = 0.03;
  /* The rows that read the cut series. On a long record the composites read window medians, which never
     held a run window, so they carry no share. */
  const PD_CUT_ROWS = 'SDNN|rMSSD|pNN50|NN50|CV|SD1|SD2|SD1/SD2|Ellipse Area|Tri Index|TINN|Decel Cap|Accel Cap|PIP|IALS|PSS|PAS'.split('|');
  const PD_WHOLE_ON_SHORT = 'ln(rMSSD)|Baevsky SI|Coherence|ANS SNS|ANS PSNS|SNS bal|PSNS bal|ABS|PNS Effic|SNS/PSNS over pNN50|VO₂ adj|VO₂max Est|SDNN Z|rMSSD vs baseline'.split('|');
  /** The excluded share, for the note beside one published value. Empty when the value read every beat. */
  const pdCutNote = (r, label) =>
    r && !r.hrvReason && r.beatsExcluded > 0 && r.ectopicRuns && (PD_CUT_ROWS.includes(label) || (!r.longRec && PD_WHOLE_ON_SHORT.includes(label)))
      ? ' · ' + r.ectopicRuns.runSharePct + ' % of beats left out'
      : '';
  /** @param {number[]} a @param {Uint8Array|boolean[]|null} brk @param {{i0:number,i1:number}[]|null|undefined} runs
   *  @returns {{vals:number[], brk:any, keep:number[]|null, excludedBeats:number, excludedShare:number, refuses:boolean}}
   *  `keep` lists the kept positions of `a`, and is null when nothing left the series. */
  const pdExcludeRuns = (a, brk, runs) => {
    const n = a.length,
      drop = new Uint8Array(n);
    let nx = 0;
    for (const r of runs || [])
      for (let i = r.i0; i <= r.i1; i++)
        if (!drop[i]) {
          drop[i] = 1;
          nx++;
        }
    const share = n ? nx / n : 0;
    const refuses = share > PD_RUN_EXCLUDE_MAX_SHARE || (nx > 0 && n - nx < 10);
    if (!nx || refuses) return { vals: a, brk, keep: null, excludedBeats: 0, excludedShare: share, refuses };
    const vals = [],
      keep = [],
      cut = new Uint8Array(n - nx);
    let pend = false;
    for (let i = 0; i < n; i++) {
      pend = pend || !!(brk && brk[i]);
      if (drop[i]) {
        pend = true;
        continue;
      }
      if (pend && vals.length) cut[vals.length] = 1;
      vals.push(a[i]);
      keep.push(i);
      pend = false;
    }
    return { vals, brk: cut, keep, excludedBeats: nx, excludedShare: share, refuses };
  };
  /** The exclusion as both roads publish it beside the longest run. */
  const pdEctopicRuns = (cleanR, ex, refuses) =>
    cleanR.runMax > 0
      ? {
          maxBeats: cleanR.runMax,
          medianWindowBeats: cleanR.medWinBeats,
          refuses,
          runs: cleanR.refusedRuns.length,
          excludedBeats: ex.excludedBeats,
          runSharePct: +(ex.excludedShare * 100).toFixed(2),
          limitPct: PD_RUN_EXCLUDE_MAX_SHARE * 100
        }
      : null;
  /** PLB-1 · the mask of the intervals whose value the CLEANER wrote. Read from the pre-clean
   *  `vals` against the cleaner's own output, so a FLAG that moved no value is not counted — the
   *  same distinction `nReplaced` draws one layer down. null when either side is absent: then no
   *  step measured which values moved (§∅).
   *  @param {number[]|null|undefined} vals
   *  @param {{clean:number[], flags:Uint8Array}|null|undefined} cleanR @returns {Uint8Array|null} */
  const _pdMadeMask = (vals, cleanR) => {
    if (!Array.isArray(vals) || !cleanR || !Array.isArray(cleanR.clean) || !cleanR.flags) return null;
    const n = cleanR.clean.length;
    if (n !== vals.length) return null;
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (cleanR.flags[i] && cleanR.clean[i] !== vals[i]) m[i] = 1;
    return m;
  };
  /** PZ-1 · the mask from a list of kept indices, each one with a removal just before it. null when
   *  no list arrived: then no step measured the positions (§∅).
   *  @param {number} n @param {number[]|null|undefined} removedBefore @returns {Uint8Array|null} */
  const _pdBreakMask = (n, removedBefore) => {
    if (!Array.isArray(removedBefore)) return null;
    const m = new Uint8Array(n);
    for (const k of removedBefore) if (Number.isInteger(k) && k >= 1 && k < n) m[k] = 1;
    return m;
  };
  /* A DIFFERENCE BESIDE A PREMATURE BEAT IS NO DIFFERENCE (residue row
     2026-12-20-pulsedex-sdsd-high-with-many-premature-beats). `artifactClean` replaces an interval
     with the median of its neighbours. When premature beats are frequent, they set that median
     themselves, so they stay in the series and each one adds two large differences. The SDSD then
     read 2 to 3 times the true value on records with many premature beats.
     A premature beat makes a short interval that starts with a sudden fall and ends with a sudden rise.
     The reference is the median of the means of neighbour pairs, because a short-long pair keeps that
     mean near the normal interval even in bigeminy. Up to PD_PREM_RUN short intervals may stand in a
     row. Each difference that touches one of these intervals leaves the successive-difference metrics,
     through a second break mask. The intervals stay in the series for the rate, the clock and every
     other reader.
     Measured on the open development records with labelled beats (mitdb with no AF and no pacing,
     the open 9 of nsrdb), against the SDSD of the labelled normal beats. The median absolute error
     went from 123 % to 14 % at 5 % or more premature beats, and from 37 % to 11 % at 1 to 5 %. Under
     1 % it stayed near 3 %. The same records chose the setting, so this is no blind result.
     These errors come from the code before 2026-12-26, which took the upper of the two middle values
     for an even count. Nobody measured them again with the mean of the two. */
  const PD_PREM_STEP = 0.1,
    PD_PREM_W = 5,
    PD_PREM_RUN = 3;
  /** The break mask with each difference beside a premature beat added. Returns `brk` itself when
   *  no premature beat is found. @param {Uint8Array|null} brk @param {number[]} vals the raw intervals */
  const pdPrematureBreak = (brk, vals) => {
    const n = vals ? vals.length : 0;
    if (n < 3) return brk;
    const inR = (x) => typeof x === 'number' && x >= RR_MIN && x <= RR_MAX,
      pm = new Float64Array(n).fill(NaN);
    for (let j = 0; j + 1 < n; j++) if (inR(vals[j]) && inR(vals[j + 1])) pm[j] = (vals[j] + vals[j + 1]) / 2;
    let f = null;
    for (let i = 1; i + 1 < n; i++) {
      const seg = [];
      for (let j = Math.max(0, i - PD_PREM_W); j <= Math.min(n - 2, i + PD_PREM_W); j++) if (j !== i && j !== i - 1 && Number.isFinite(pm[j])) seg.push(pm[j]);
      if (!seg.length) continue;
      const ref = medianOf(seg),
        lim = (1 - PD_PREM_STEP) * ref,
        jump = PD_PREM_STEP * ref;
      if (!(vals[i] < lim && vals[i - 1] - vals[i] > jump)) continue;
      for (let j = i; j < Math.min(n - 1, i + PD_PREM_RUN); j++) {
        if (!(vals[j] < lim)) break;
        if (vals[j + 1] - vals[j] > jump) {
          f = f || new Uint8Array(n);
          for (let q = i; q <= j + 1; q++) f[q] = 1;
          break;
        }
      }
    }
    if (!f) return brk;
    const out = brk ? Uint8Array.from(brk) : new Uint8Array(n);
    for (let k = 0; k < n; k++)
      if (f[k]) {
        out[k] = 1;
        if (k + 1 < n) out[k + 1] = 1;
      }
    return out;
  };
  const minmax = (a) => {
    let mn = Infinity,
      mx = -Infinity;
    for (const v of a) {
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    return { mn, mx };
  };
  const mxdmn = (a) => {
    const { mn, mx } = minmax(a);
    return mx - mn;
  };
  const quant = (a, q) => {
    const s = [...a].sort((x, y) => x - y),
      i = (s.length - 1) * q,
      l = Math.floor(i),
      h = Math.ceil(i);
    return +(s[l] + (s[h] - s[l]) * (i - l)).toFixed(1);
  };
  const modeV = (a) => {
    const f = {};
    a.forEach((v) => {
      const k = Math.round(v / 10) * 10;
      f[k] = (f[k] || 0) + 1;
    });
    return +Object.entries(f).sort((x, y) => y[1] - x[1])[0][0];
  };
  const amo50 = (a, mo) => (a.filter((v) => Math.abs(v - mo) <= 25).length / a.length) * 100;
  const sd1 = (r) => r / Math.sqrt(2);
  const sd2 = (s, r) => Math.sqrt(Math.max(0, 2 * s * s - (r * r) / 2));
  // §8 (DEEP-AUDIT-2026-07-14): the Poincaré SD1 spread is SDSD — the SAMPLE SD (÷N−1) of the successive-
  // difference series — NOT rMSSD (the RMS of those differences, ÷N, no mean-centering). They differ only by
  // mean(Δ)² ≈ 0, so this is numerically negligible, but it unifies the SD1 definition with ECGDex/PpgDex
  // (both SDSD/√2) so the three nodes can never drift definitionally. sd1/sd2 keep the geometric identity —
  // pass SDSD in place of rMSSD: SD1²=SDSD²/2, SD2=√(2·SDNN²−SD1²) hold exactly as before.
  /* ∅ a measured number rounds; an absent one stays absent — ECGDex's `_rmOrNull` in the same role.
     Every rounding site below that can now receive a `null` carries it through instead of crashing on
     `.toFixed`. Those branches are unreachable on today's call graph, which is why no exported number
     moves; they are what a caller gets if a guard is ever loosened. */
  const _pdOrNull = (v, d) => (v == null ? null : +v.toFixed(d));
  /** The count of successive differences in a series of `n` values that a break mask keeps. */
  const _pdDiffsKept = (n, brk) => {
    let k = 0;
    for (let i = 1; i < n; i++) if (!(brk && brk[i])) k++;
    return k;
  };
  /* AN IRREGULAR RHYTHM REFUSES THE SUCCESSIVE-DIFFERENCE METRICS (Kestrel #29286, on Tern #29280).
     `pdPrematureBreak` leaves out each difference beside an early beat. In atrial fibrillation most beats
     look early, so rMSSD then reads the few pairs that happened to agree. Above this share the metrics
     refuse, and at or below it the page states the count. The limit of one half is our own choice:
     no source gives it and no data set has tested it. */
  const PD_DIFF_MAX_PREMATURE_SHARE = 0.5;
  const PD_DIFF_REASONS = ['premature-beats', 'irregular-rhythm'];
  /** One census for both roads. @param {number} n @param {any} brk @param {any} brkD the same mask with the early beats
   *  @returns {{kept:number, premature:number, reason:string|null}} */
  const pdDiffCensus = (n, brk, brkD) => {
    const all = _pdDiffsKept(n, brk),
      kept = _pdDiffsKept(n, brkD),
      premature = all - kept;
    return { kept, premature, reason: !(premature > 0) ? null : kept === 0 ? PD_DIFF_REASONS[0] : premature > PD_DIFF_MAX_PREMATURE_SHARE * all ? PD_DIFF_REASONS[1] : null };
  };
  // ∅ fewer than three values yield fewer than two successive differences, so there is no SD to take.
  // PZ-1: the same straddle rule as `rmssd` — a pair across a removed member is no difference.
  const sdsd = (a, brk) => {
    if (a.length < 3) return null;
    const d = [];
    for (let i = 1; i < a.length; i++) if (!(brk && brk[i])) d.push(a[i] - a[i - 1]);
    return d.length < 2 ? null : std(d);
  };
  /* ∅ N1-35, AT THE ONE SINK THAT STILL CROSSED THE LINE. `Math.log(0)` is −Infinity, `Math.log(null)`
     is −Infinity too, and `JSON.stringify` renders −Infinity as `null` — so an unguarded sink ships a
     JSON export that LOOKS like clean absence while the live object hands the renderer −Infinity. A
     perfectly regular RR series is a REAL 0 rMSSD, so `!= 0` is never the fix (CLAUDE.md §∅); `> 0`
     covers absence and a measured 0 alike. `lnR` is a published surface (`PulseDex._bare`), so the
     guard sits here at the producer, beside `lfHf` and `nu`. HRVDex (`r._rmssd > 0 ? … : NaN`) and
     ECGDex (`_lnSrc <= 0 ? null`) already guard their own, and PulseDex was the 1-of-3 outlier.
     Measured 2026-11-21 through `pdComputeResult` over 600 constant 1000 ms intervals: `rmssd` read 0,
     `lnrmssd` read −Infinity, and `JSON.stringify` printed `null` over it.
     A measured `rmssd` of 0 beside the null explains it, and so does `hrvReason`. On a long record
     neither has to be there: `lnR` reads the MEDIAN of the windows and `rmssd` is the value of the whole
     record. When most windows are constant the median is 0 and the whole-record value is not.
     `lnRReason` names that case. */
  const lnR = (r) => (typeof r === 'number' && isFinite(r) && r > 0 ? Math.log(r) : null);
  /* Why `lnrmssd` is null when no other field says it. `src` is the rMSSD that `lnR` read, and
     `whole` is the published rMSSD. */
  const lnRReason = (src, whole) => (!(whole > 0) ? null : src === 0 ? 'median-rmssd-zero' : src == null ? 'no-window-rmssd' : null);
  /* ∅ N1-35: a quotient with no denominator is not 0, it is no quotient — the line `lfhf` and
     `ansBalance` already draw. `nu` reports a band in normalized units, and `hf + lf === 0` says NO
     power was measured in either band, never 0 nu of it. Both are a published surface
     (`PulseDex._bare`), so the guard sits here at the producer. */
  const lfHf = (lf, hf) => (hf > 0 ? lf / hf : null);
  const nu = (v, tp) => (tp > 0 ? (v / tp) * 100 : null);

  // spectral() (crude rmssd²-proxy PSD: hf≈rmssd², arbitrary 0.35/0.1 LF split) REMOVED 2026-06-30
  // (DEEP-AUDIT-FIXES §1). It was the pre–Lomb–Scargle estimator; its only surfaced use — the
  // "VLF (night)"/"Total Pwr (night)" display rows — mis-stated VLF (4–11× the real LS VLF) and
  // borrowed a `validated` grade. lombScargle() is the single spectral source. Closes SIGNAL-ADAPTER §622.
  /* SNS/PSNS from LF/HF. DEEP-AUDIT-III-FOLLOWUPS §1.3, decided 2026-07-28: at HF = 0 this returns
     NULL, it does not invent a denominator.
     This used to read `lf / (hf || 1)` — the same fabrication §5.2 removed from the surfaced `lfhf`
     field, left in place here because it feeds a logistic-squashed score and removing it makes the
     KPI disappear. That is exactly what it should do. A 1 ms² HF is not a measurement, it is a number
     chosen so the arithmetic keeps working, and the suite's rule for an unmeasurable quantity is
     already settled: a missing value is null, never a plausible substitute (Clock Contract §2.6 draws
     the same line for a missing timestamp). A floor would keep the score alive at the cost of making
     it a heuristic wearing a number's clothes — and it would then owe a re-tier down the evidence
     ladder for a value nobody could tell was substituted.
     HF = 0 is also a signal-quality fact worth surfacing rather than smoothing over.
     The RETURN SHAPE is unchanged (four keys, always) so every consumer keeps working; the values go
     null. Callers read `ans.sns` directly, so returning a bare null here would throw. */
  function ansBalance(hf, lf) {
    const hfOk = typeof hf === 'number' && isFinite(hf) && hf > 0;
    const lfOk = typeof lf === 'number' && isFinite(lf) && lf >= 0;
    if (!hfOk || !lfOk) return { sns: null, psns: null, snsBal: null, psnsBal: null };
    const ratio = lf / hf; // LF/HF (sympathovagal) — a real quotient now, or nothing
    if (ratio === 0) {
      // LF = 0 with HF > 0 is a genuine reading, not a degeneracy: the logistic's limit is 0, i.e.
      // fully parasympathetic. Only the RECIPROCAL is unreportable (1/0), so that one field is null
      // rather than Infinity — which is what it used to serialise as.
      return { sns: 0, psns: 100, snsBal: 0, psnsBal: null };
    }
    const x = Math.log(ratio);
    const sns = Math.round(100 / (1 + Math.exp(-x * 1.3))); // 0–100, rises with LF/HF (≈50 at balance)
    const psns = 100 - sns; // parasympathetic complement (non-saturating)
    return {
      sns,
      psns,
      snsBal: +ratio.toFixed(3),
      psnsBal: +(1 / ratio).toFixed(3)
    };
  }
  /* ∅ N1-35 — THE GUARD BELONGS AT THE PRODUCER. `cohEst` used to reach a number from nulls: NaN, or
     100 over a zero SD, where `rm / 0` is Infinity. It is a published surface (`PulseDex._bare`), and a
     caller outside this file cannot tell a fabricated 100 from a measured one. The estimates of stress
     and of the HRV Score left on 2026-12-22 (#19919), and those of energy and focus left on 2026-12-24
     (#19931, D3): each one was a line on SDNN and rMSSD with no source. Do not bring them back. The two
     in-tree call sites keep their own `_hrvRefused` arm: it names the refusal in `hrvReason`, and the
     suite pins its shape. */
  const _estOk = (v) => typeof v === 'number' && isFinite(v);
  function cohEst(rm, sd) {
    if (!_estOk(rm) || !_estOk(sd) || sd <= 0) return null; // `rm / 0` is Infinity, which used to clamp to a perfect 100
    return Math.round(Math.min(100, (rm / sd) * 100 * 0.7));
  } // PulseDex-native — Welltory Coherence index is not derivable from summary HRV (R²≈0)
  // VO2 / BP / cognitive
  function vo2Base(hrRest, hrmax) {
    return (15.3 * hrmax) / hrRest;
  } // Uth-Sørensen (2004): VO₂max ≈ 15.3 × HRmax/HRrest
  function vo2Adj(base, lnrm) {
    const d = lnrm - 3.4;
    return base * (1 + Math.max(-0.08, Math.min(0.08, d * 0.1)));
  }
  // Altitude VO₂max correction: aerobic capacity falls ~1% per 300 m above ~1500 m (Buskirk; Wehrlin & Hallén 2006)
  function altVO2Factor(elevM) {
    /* ∅ AN ABSENT ELEVATION IS NOT A MEASURED SEA LEVEL. `null <= 1500` is TRUE, so the bare
       form answered a flat 1 — the same value a coast night measures — for a profile where
       nobody entered an elevation. The 2026-08-25 test bank saw this and refused to pin it:
       "null is not an elevation ... something there needs investigating, not pinning". This is
       that investigation. `ecgdex-profile.js:195` and `ppgdex-profile.js:170` already refuse,
       so PulseDex was the one road left. The CALLERS apply a neutral 1 to the VO₂ math and
       publish this null, which keeps "no correction applied" apart from "corrected by 1.000". */
    if (elevM == null || !Number.isFinite(elevM)) return null;
    return elevM <= 1500 ? 1 : Math.max(0.55, 1 - ((elevM - 1500) / 300) * 0.01);
  }
  /* ONE ROAD for the altitude-corrected VO₂ base. Two roads published two numbers for one profile:
     `pulsedex-app.js` multiplied by the FULL factor and then rounded `vo2base`, while the re-render
     in `pulsedex-render.js` rounded the factor to three decimals first and then multiplied. Over a
     grid of elevation 1501–5000 m in 1 m steps × 6 resting HR × 4 maximum HR (84,000 points), 9,826
     points disagreed, largest difference 0.1 ml/kg/min — one example 1606 m with 45 and 190 bpm,
     where the two roads read 64.4 and 64.3 (measured by Kestrel, board #8569). The grid is not a
     population, so that share says nothing about users; a profile edit alone could move the
     published value with no new input.
     THE ROUNDED FACTOR IS THE ONE THAT MULTIPLIES. The surface publishes `×0.996`, so a reader who
     multiplies the factor on screen by the HR ratio must land on the VO₂ base on screen. The full
     factor is not published anywhere and cannot be reconstructed from the page. Both roads call
     this function, so neither can decide the order again. */
  function altitudeVO2(elevM, hrRest, hrmax) {
    const elev = elevM == null || !Number.isFinite(+elevM) ? null : +elevM;
    const raw = altVO2Factor(elev);
    const altFactor = raw == null ? null : +raw.toFixed(3); // ∅ the PUBLISHED factor, and the applied one
    const applied = altFactor == null ? 1 : altFactor; // no elevation entered ⇒ no correction, not a 1.000 correction
    /* §∅ — `(15.3 * null) / 60` is 0, not NaN, so an absent HRmax would publish VO₂ base
       0.0 ml/kg/min: an in-band figure on a research surface. The estimate refuses instead. */
    const okMax = Number.isFinite(hrmax) && hrmax > 0;
    const okRest = Number.isFinite(hrRest) && hrRest > 0;
    const reason = !okMax ? 'no-hrmax' : !okRest ? 'no-resting-hr' : null;
    return {
      elev,
      altFactor,
      vo2base: reason == null ? +(vo2Base(hrRest, hrmax) * applied).toFixed(1) : null,
      reason
    };
  }
  // Periodic-breathing index from the RR tachogram: power concentration in the
  // 0.01–0.05 Hz band (30–100 s cycle) relative to total LF/VLF — the cyclic-HR
  // signature of high-altitude periodic breathing / Cheyne-Stokes.
  /* PDJ-2 (Rook #18940) — THE INDEX IS READ IN 5-MINUTE WINDOWS. One spectrum of the full night, read at
     48 frequencies, missed a cycle with a fixed period: its narrow line fell between two of them, and the
     index fell from 1 at 1 h to 0.2 at 8 h. In a window of 300 s, a grid of 1/(2·span) misses no line. The
     three bands share that grid, so the band power is always a part of the total. */
  const PB_WIN_SEC = 300;
  /** The band powers of one window: detrended, with a Hann taper. @param {number[]} v */
  function _pbWindow(v) {
    const n = v.length,
      t = new Float64Array(n),
      x = new Float64Array(n);
    let span = 0;
    for (let i = 0; i < n; i++) {
      t[i] = span;
      span += v[i] / 1000;
    }
    const dt = linfit(Array.from(t), v);
    for (let i = 0; i < n; i++) x[i] = (v[i] - (dt.slope * t[i] + dt.intercept)) * (0.5 - 0.5 * Math.cos((2 * Math.PI * t[i]) / span));
    const df = 1 / (2 * span);
    let pb = 0,
      lf = 0,
      tot = 0;
    for (let k = Math.ceil(0.003 / df); k * df <= 0.4; k++) {
      const f = k * df,
        w = 2 * Math.PI * f;
      let cs = 0,
        ss = 0;
      for (let i = 0; i < n; i++) {
        cs += x[i] * Math.cos(w * t[i]);
        ss += x[i] * Math.sin(w * t[i]);
      }
      const p = cs * cs + ss * ss;
      tot += p;
      if (f >= 0.01 && f <= 0.05) pb += p;
      if (f >= 0.04 && f <= 0.15) lf += p;
    }
    return { pb, lf, tot };
  }
  /** `frac` is the median band share of the windows, `strongShare` the share of windows that the band
   *  dominates. `strong` needs half of them. @param {number[]} a clean intervals, ms */
  function periodicBreathingIndex(a) {
    if (a.length < 120) return null;
    const segs = [];
    let seg = [],
      sec = 0;
    for (let i = 0; i < a.length; i++) {
      seg.push(a[i]);
      sec += a[i] / 1000;
      if (sec >= PB_WIN_SEC) {
        segs.push(seg);
        seg = [];
        sec = 0;
      }
    }
    if (!segs.length) segs.push(seg); // a record below 5 min is one window
    const fr = [];
    let nStrong = 0;
    for (const s of segs) {
      const w = _pbWindow(s);
      /* ∅ API sweep F039 — a window with no power in any band has no band fraction. A series with no
         such window has no index, as it has none below 120 intervals. */
      if (!(w.tot > 1e-9)) continue;
      const f = w.pb / w.tot;
      fr.push(f);
      if (f > 0.4 && w.pb > w.lf) nStrong++;
    }
    if (!fr.length) return null;
    fr.sort((x, y) => x - y);
    const h = fr.length >> 1,
      frac = fr.length % 2 ? fr[h] : (fr[h - 1] + fr[h]) / 2,
      strongShare = nStrong / fr.length;
    return { frac: +frac.toFixed(3), strong: strongShare >= 0.5, strongShare: +strongShare.toFixed(3), windows: fr.length };
  }
  /* AN UNCOMPUTABLE INDEX IS `null`, NEVER 0 (DEEP-AUDIT-V §2.6 F16 — bug class 3).
     These two share one shape: a divide-by-zero / absent-input guard whose fallback was `0`, and
     for each of them 0 is a MEANINGFUL point on the scale the renderer grades against. So
     "cannot be computed" arrived at the user as a confident reading, at the wrong end:
         siCalc  0  -> "Baevsky SI 0"  graded ok   (<150 is ok)
         absIdx  0  -> "ABS 0.000"     graded ok   — the EXACT CENTRE of its -1..+1 scale,
                                        i.e. "perfectly balanced", from no measurement at all
     `absIdx` is the sharpest: `ansBalance` DELIBERATELY returns {sns:null, psns:null} when the
     HF/LF estimate is unusable, and `null + null === 0` is falsy, so the honest null upstream was
     converted straight back into a fabricated reading one line later. */
  function siCalc(amo, mo, mx) {
    return mo && mx ? amo / (2 * (mo / 1000) * (mx / 1000)) : null;
  } // Baevsky SI — Mo & MxDMn in SECONDS (Welltory units)
  // BP-from-HRV (bpEst) and HTN-pattern (htnScore) REMOVED 2026-06-22 — "blood pressure from HRV"
  // has no validity (DEX-SUITE-EXTERNAL-REVIEW-v2 §🔴; same standing rule that retired ANS Age and
  // the OxyDex/HRVDex BP projection: a metric that needs a "NOT a cuff" disclaimer does not earn a
  // surfaced card). Do not reintroduce — the render rows, CSV columns and result fields are gone too.
  function absIdx(ps, sn) {
    // Present-gate on the INPUTS, not on their sum: `null + null === 0` is falsy, which is exactly
    // how ansBalance's honest null became a fabricated "perfectly balanced" (DA-V §2.6 F16).
    const ok = (v) => typeof v === 'number' && isFinite(v);
    if (!ok(ps) || !ok(sn) || ps + sn === 0) return null;
    return (ps - sn) / (ps + sn);
  }

  // ─── ADVANCED / RESEARCH METRICS ───────────────────────────────────────────────
  // Simple OLS line fit → {slope, intercept}
  function linfit(x, y) {
    const n = x.length,
      mx = mean(x),
      my = mean(y);
    let num = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      num += (x[i] - mx) * (y[i] - my);
      den += (x[i] - mx) ** 2;
    }
    const slope = den ? num / den : 0;
    return { slope, intercept: my - slope * mx };
  }

  // DFA short-term scaling exponent alpha1 (Peng et al., classic linear-detrend; box 4..16)
  /* 142 F3 — A SCALE NEEDS FOUR BOXES, OR IT FITS ITS OWN LENGTH.
     The loop below walks box widths 4 to 16 beats and reads `nB = floor(N / n)` boxes at each one.
     With the old guard `nB < 1` a 16-beat series took n = 16 as a scale, which is ONE box holding
     the whole series: `linfit` then detrends the only data it has, so `F` at that scale measures
     the fit residual of the series against itself rather than a fluctuation. The same arithmetic
     gave 2 boxes at n = 8 on a 17-beat series. DFA needs several non-overlapping boxes per scale
     for `F(n)` to be an average over anything, so a scale with fewer than four boxes now gives no
     point. The `N < 16` floor stays, and this rule is what refuses the degenerate scales above it:
     n = 16 needs 64 beats, and the three-point minimum below needs 24. */
  const DFA_MIN_BOXES = 4;

  /** @param {number[]} a @param {{beats?:number,scales?:number,minBoxes?:number,reason?:string|null}|undefined} basis
      @param {number} nLo @param {number} nHi @param {number} nMin — the box-width range and the beat floor.
      `basis` is an OPTIONAL out-object (new param last, so every existing caller is unchanged). It
      carries what the fit was drawn from, and a reason when the answer is null — an absent alpha
      names its cause rather than reading as a flat scaling exponent. */
  function _dfaScaling(a, basis, nLo, nHi, nMin) {
    const N = a.length;
    const _b = basis || null;
    if (_b) {
      _b.beats = N;
      _b.scales = 0;
      _b.minBoxes = DFA_MIN_BOXES;
      _b.reason = null;
    }
    if (N < nMin) {
      if (_b) _b.reason = 'short-series';
      return null;
    }
    const m = mean(a);
    let acc = 0;
    const y = [];
    for (let i = 0; i < N; i++) {
      acc += a[i] - m;
      y.push(acc);
    } // integrated profile
    const logn = [],
      logF = [];
    for (let n = nLo; n <= nHi; n++) {
      const nB = Math.floor(N / n);
      if (nB < DFA_MIN_BOXES) continue;
      let sumSq = 0,
        cnt = 0;
      const xs = [];
      for (let i = 0; i < n; i++) xs.push(i);
      for (let b = 0; b < nB; b++) {
        const seg = y.slice(b * n, (b + 1) * n);
        const { slope, intercept } = linfit(xs, seg);
        for (let i = 0; i < n; i++) {
          const r = seg[i] - (slope * i + intercept);
          sumSq += r * r;
          cnt++;
        }
      }
      const F = Math.sqrt(sumSq / cnt);
      // ∅ a residue below the floor is no fluctuation, so the scale gives no point (RR_VAR_MIN_MS2)
      if (F * F >= RR_VAR_MIN_MS2) {
        logn.push(Math.log10(n));
        logF.push(Math.log10(F));
      }
    }
    if (_b) _b.scales = logn.length;
    if (logn.length < 3) {
      if (_b) _b.reason = 'too-few-scales';
      return null;
    }
    return +linfit(logn, logF).slope.toFixed(3);
  }
  /* DFA α1, box widths 4 to 16 beats, with the old 16-beat floor. The old body, unchanged. */
  /** @param {number[]} a @param {{beats?:number,scales?:number,minBoxes?:number,reason?:string|null}} [basis] */
  function dfaAlpha1(a, basis) {
    return _dfaScaling(a, basis, 4, 16, 16);
  }
  /* MET-8b — DFA α2, the long-term exponent over box widths 16 to 64 beats (Peng et al. 1995, Chaos,
     doi:10.1063/1.166141). The four-box rule above holds at every scale, so n = 16 needs 64 beats and
     the three-point minimum needs 72. Fewer than 64 beats give the reason 'short-series'. */
  /** @param {number[]} a @param {{beats?:number,scales?:number,minBoxes?:number,reason?:string|null}} [basis] */
  function dfaAlpha2(a, basis) {
    return _dfaScaling(a, basis, 16, 64, 64);
  }

  // Sample Entropy (m=2, r=0.2*SDNN) — canonical, excludes self-matches.
  // O(N²) pair-counting. Defensive length guard (SYNTH-TEXTURE-FOLLOWUPS §2, verify-not-fix):
  // the sole in-app caller (pulsedex-app.js) passes a BOUNDED series — a single 5-min
  // representative window for long/overnight recordings, or a <90-min short recording otherwise —
  // so this never triggers today. It only caps a future caller that hands SampEn a full multi-hour
  // night (~25k+ beats), where N² would jank the main thread. Deterministic uniform decimation to
  // MAXN preserves the interval distribution; r (tolerance) stays the caller's, scaled to the original SD.
  function sampEn(a, m, r) {
    let N = a.length;
    if (N < m + 2) return null;
    const MAXN = 20000;
    if (N > MAXN) {
      const stride = Math.ceil(N / MAXN),
        dec = [];
      for (let i = 0; i < N; i += stride) dec.push(a[i]);
      a = dec;
      N = a.length;
    }
    let B = 0,
      A = 0;
    for (let i = 0; i < N - m; i++) {
      for (let j = i + 1; j < N - m; j++) {
        let k = 0;
        while (k < m && Math.abs(a[i + k] - a[j + k]) <= r) k++;
        if (k === m) {
          B++;
          if (Math.abs(a[i + m] - a[j + m]) <= r) A++;
        }
      }
    }
    if (B === 0 || A === 0) return null;
    return +(-Math.log(A / B)).toFixed(3);
  }

  /* Heart Rate Fragmentation: PIP, IALS, PSS, PAS (Costa, Davis & Goldberger 2017, Front Physiol 8:255,
     doi:10.3389/fphys.2017.00255). Every index follows the paper's own definition:
       · an inflection point is a beat where the increment changes its sign, or changes TO or FROM ZERO.
         A level step therefore breaks a run. It does not inherit the sign of the step before it;
       · a segment is a run of increments that are all above zero or all below zero, so a level step
         belongs to no segment;
       · IALS is 1 / the mean segment length;
       · PSS is the complement of the share of intervals in segments of three or more.
     Two level steps in a row hold no change, so the beat between them is no inflection point.
     `tools/oracle-beat-statistics.mjs` holds these figures against a separate reading of the paper. */
  function fragmentation(a, brk) {
    const N = a.length;
    if (N < 4) return null;
    const s = [],
      cuts = new Set(); // MSX-32 — the increments that open a new stretch after a cut
    for (let i = 1; i < N; i++) {
      if (brk && brk[i]) cuts.add(s.length);
      else s.push(Math.sign(a[i] - a[i - 1]));
    }
    if (!s.length) return null;
    // Runs of one sign. A run of level steps is kept, with g = 0, because it ends an alternation.
    const runs = [];
    let ip = 0;
    s.forEach((g, i) => {
      const cut = cuts.has(i);
      if (i > 0 && !cut && g === s[i - 1]) runs[runs.length - 1].len++;
      else {
        if (i > 0 && !cut) ip++;
        runs.push({ g, len: 1 });
      }
    });
    let segs = 0,
      segNN = 0,
      longNN = 0,
      pasNN = 0,
      altRun = 0;
    runs.forEach((r) => {
      if (r.g !== 0) {
        segs++;
        segNN += r.len;
        if (r.len >= 3) longNN += r.len;
      }
      if (r.g !== 0 && r.len === 1) altRun++;
      else {
        if (altRun >= 4) pasNN += altRun;
        altRun = 0;
      }
    });
    if (altRun >= 4) pasNN += altRun;
    // ∅ a series that never rises and never falls has no segment, so its segment indices are unknown.
    return {
      pip: +((ip / N) * 100).toFixed(1),
      ials: segs ? +(segs / segNN).toFixed(3) : null,
      pss: segs ? +((1 - longNN / s.length) * 100).toFixed(1) : null,
      pas: segs ? +((pasNN / s.length) * 100).toFixed(1) : null
    };
  }

  // Deceleration / Acceleration Capacity via Phase-Rectified Signal Averaging (Bauer 2006)
  // sign=+1 → deceleration (RR lengthening anchors), sign=-1 → acceleration
  function prsaCapacity(a, sign, brk) {
    const N = a.length,
      L = 2;
    const win = [];
    for (let i = L; i < N - L; i++) {
      const isAnchor = sign > 0 ? a[i] > a[i - 1] : a[i] < a[i - 1];
      if (!isAnchor) continue;
      if (Math.abs(a[i] - a[i - 1]) / a[i - 1] > 0.05) continue; // artifact guard (>5% jump)
      if (brk && (brk[i - 1] || brk[i] || brk[i + 1] || brk[i + 2])) continue; // MSX-32 — the window [i-2, i+2] holds a cut
      win.push(a.slice(i - L, i + L + 1)); // [-2,-1,0,+1,+2]
    }
    if (win.length < 3) return null;
    const X = [];
    for (let k = 0; k < 2 * L + 1; k++) {
      let s = 0;
      win.forEach((w) => (s += w[k]));
      X.push(s / win.length);
    }
    // Haar-wavelet quantification: (X[0]+X[+1] - X[-1] - X[-2]) / 4
    return +((X[2] + X[3] - X[1] - X[0]) / 4).toFixed(2);
  }

  // HRV Triangular Index (geometric): total NN / modal-bin count, bin = 1/128 s
  function triangularIndex(a) {
    const binW = 1000 / 128; // ≈7.8125 ms
    const f = {};
    let maxC = 0;
    a.forEach((v) => {
      const k = Math.round(v / binW);
      f[k] = (f[k] || 0) + 1;
      if (f[k] > maxC) maxC = f[k];
    });
    return +(a.length / maxC).toFixed(2);
  }

  /* MET-8b — TINN, the base width of the triangle fitted by least squares to the RR interval histogram
     (Task Force of the ESC and NASPE 1996, Circulation, doi:10.1161/01.CIR.93.5.1043). The bins are the 1/128 s bins
     `triangularIndex` uses, and it reads the same intervals. The apex sits on the first fullest bin.
     The fit has two halves that do not share a term: the left base point N only moves the error over
     the bins below the apex, and the right base point M only moves the error above it. So each half
     is searched on its own, and the first best point wins a tie. TINN = (M − N) · bin width, in ms.
     An empty base has no histogram, so the value is null. One occupied bin gives N and M one bin each
     side of the apex: the two-bin floor of this resolution, 15.6 ms. */
  function tinn(a) {
    if (!a.length) return null;
    const binW = 1000 / 128;
    const f = new Map();
    let kMin = Infinity,
      kMax = -Infinity;
    for (const v of a) {
      const k = Math.round(v / binW);
      f.set(k, (f.get(k) || 0) + 1); // absence-ok: an empty bin counts zero intervals
      if (k < kMin) kMin = k;
      if (k > kMax) kMax = k;
    }
    let X = kMin,
      Y = 0;
    for (let k = kMin; k <= kMax; k++) {
      const c = f.get(k) || 0; // absence-ok: an empty bin counts zero intervals
      if (c > Y) {
        X = k;
        Y = c;
      }
    }
    let bestN = X - 1,
      errN = Infinity;
    for (let N = kMin - 1; N < X; N++) {
      let e = 0;
      for (let k = kMin; k < X; k++) {
        const q = k <= N ? 0 : (Y * (k - N)) / (X - N);
        const d = (f.get(k) || 0) - q; // absence-ok: an empty bin counts zero intervals
        e += d * d;
      }
      if (e < errN) {
        errN = e;
        bestN = N;
      }
    }
    let bestM = X + 1,
      errM = Infinity;
    for (let M = X + 1; M <= kMax + 1; M++) {
      let e = 0;
      for (let k = X + 1; k <= kMax; k++) {
        const q = k >= M ? 0 : (Y * (M - k)) / (M - X);
        const d = (f.get(k) || 0) - q; // absence-ok: an empty bin counts zero intervals
        e += d * d;
      }
      if (e < errM) {
        errM = e;
        bestM = M;
      }
    }
    return +((bestM - bestN) * binW).toFixed(1);
  }

  // Task Force 1996 states geometric methods need "a reasonable number of RR intervals" — at least
  // 20 min, preferably a nominal 24 h recording — and the ≥15 cutoff PulseDex grades against is the
  // 24 h Holter norm. The value is asymptotically 1/p(modal bin), so it does NOT scale with N; but
  // below the floor, small-sample bias plus excluded circadian range drag it down and its scatter
  // swamps the grade bands. Measured on the real corpus (4 overnight H10 records): 5-min windows of
  // a single night read 6.46–25.44 — spanning bad AND warn AND ok on every record — while the same
  // nights read 13.99–21.30 whole. So below the floor the value is still reported and the NORM
  // COMPARISON is withheld, rather than fabricating a duration-corrected threshold we cannot cite.
  const TRI_MIN_SPAN_MIN = 20;
  function triIdxNormApplies(spanMin) {
    return spanMin != null && isFinite(spanMin) && spanMin >= TRI_MIN_SPAN_MIN;
  }
  // The single grading decision. The ≥15/≥9 cut-points were replicated at three render sites, so the
  // norm could be applied on one surface and withheld on another; one owner makes that impossible.
  // An unknown span is 'neutral' too — we cannot assert a norm holds for a length we cannot measure.
  function triIdxGrade(v, spanMin) {
    if (!triIdxNormApplies(spanMin) || v == null || !isFinite(v)) return 'neutral';
    return v >= 15 ? 'ok' : v >= 9 ? 'warn' : 'bad';
  }

  // Lomb–Scargle periodogram for unevenly-sampled RR → true VLF/LF/HF + resp-rate proxy
  // Power normalized so the band integral equals signal variance (Parseval).
  /* ∅ A series with no variation has no spectrum. The detrend leaves a floating-point residue of about
     1e-24 ms² when every interval is equal and not a short binary fraction, and `hf > 0` read that
     residue as power: 300 intervals of 807.6923 ms published LF/HF 3.82 and a breath rate of 9 beside
     LF 0 and HF 0. The floor is 1 µs of SD, about a thousandth of the 1/1024 s interval step. */
  const RR_VAR_MIN_MS2 = 1e-6;
  /* 179 S2 — A POSITIVE BAND STAYS DISTINGUISHABLE FROM ZERO. `Math.round` turned a 0.4 ms2 HF
     median into 0, and a 0 band beside a finite LF/HF ratio reads as a ratio over no denominator.
     A band below 100 ms2 keeps three significant figures, and a larger one rounds to a whole ms2.
     The limit was 1 ms2 once. A whole number then moved a band of 1.5 ms2 by a third, and HF n.u.,
     LF n.u. and RSA read the moved band (row 2026-12-25-a-small-band-power-of-pulsedex-shows-as-a-whole-number). */
  /* MET-8e — THE BAND PEAKS AND THE VHF BAND. The LF and HF peak is the frequency of the largest
     power bin inside that band, the centre frequency the Task Force names beside each component
     (Task Force 1996, Circulation). A band with no power holds no peak, so the peak is null and
     names that. VHF is the power from 0.4 to 0.5 Hz. It stays OUTSIDE `tp`, so the Task-Force
     identity tp = vlf + lf + hf holds unchanged. The band edges are a node convention and carry no
     citation. A series whose Nyquist, 1/(2·mean RR), sits below 0.5 Hz cannot represent the whole
     band, so VHF is null there and names the Nyquist. */
  const VHF_HI_HZ = 0.5;
  const LF_PEAK_NONE = 'no spectral power in the 0.04–0.15 Hz band, so it holds no peak';
  const HF_PEAK_NONE = 'no spectral power in the 0.15–0.4 Hz band, so it holds no peak';
  /* MSX-20 §∅ — THE LARGEST BIN OF A BAND IS NOT YET A PEAK. A rhythm outside the band leaves power
     inside it, and the search then published that leakage as the centre of a rhythm: a pure 0.45 Hz
     series gave an HF peak and a breath rate. Two tests decide, over the grid already computed.
     SLOPE: the neighbour bin just outside the band is higher, so the band only holds a shoulder.
     LEAKAGE: a record of T seconds leaks at most 1/(π·Δf·T)² of a tone's power to a bin Δf away. The
     bin must pass LEAK_MARGIN times that share of the strongest bin outside the band. The margin is
     a node convention (twice the amplitude) and carries no citation. Second-order beat products are
     not leakage, and this test does not claim them. */
  const LEAK_MARGIN = 4;
  /** @param {number[]} P power per bin @param {number} fLo first bin, Hz @param {number} df bin step, Hz
      @param {number} lo band start @param {number} hi band end @param {number} spanS record span, s
      @returns {string|null} why the band holds no peak, or null when it holds one */
  function _bandPeakRefusal(P, fLo, df, lo, hi, spanS) {
    let j = -1,
      o = -1;
    for (let k = 0; k < P.length; k++) {
      const f = fLo + k * df;
      if (f >= lo && f < hi) {
        if (j < 0 || P[k] > P[j]) j = k;
      } else if (o < 0 || P[k] > P[o]) o = k;
    }
    if (j < 0 || o < 0) return null;
    const name = 'the ' + lo + '–' + hi + ' Hz band';
    const below = j > 0 && fLo + (j - 1) * df < lo && P[j - 1] > P[j];
    const above = j + 1 < P.length && fLo + (j + 1) * df >= hi && P[j + 1] > P[j];
    if (below || above) return 'the power in ' + name + ' only rises toward a rhythm outside it, so the band holds no peak';
    const cycles = Math.abs(j - o) * df * spanS;
    if (cycles >= 1 && P[j] <= (LEAK_MARGIN * P[o]) / Math.pow(Math.PI * cycles, 2)) return 'the power in ' + name + ' is no more than a stronger rhythm outside it leaks, so the band holds no peak';
    return null;
  }
  const _vhfNyqReason = (fNyq) => 'the series Nyquist (' + fNyq.toFixed(3) + ' Hz) sits below the 0.5 Hz VHF edge, so the band is not whole';
  function _pdBandMs2(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    return v > 0 && v < 100 ? +v.toPrecision(3) : Math.round(v);
  }
  function lombScargle(a, nf) {
    const N = a.length;
    const t = [];
    let acc = 0;
    for (let i = 0; i < N; i++) {
      t.push(acc / 1000);
      acc += a[i];
    } // beat times in seconds
    const dt = linfit(t, a);
    const x = a.map((v, i) => v - (dt.slope * t[i] + dt.intercept)); // linear detrend (Task Force) — stops slow drift leaking into VLF/LF
    const fLo = 0.003,
      fHi = 0.4;
    nf = nf || 512;
    const df = (fHi - fLo) / (nf - 1);
    /* DEEP-AUDIT-II §3.1 — Parseval calibrates against the FULL spectral support, not the band.
       `variance / tp` with `tp` band-limited asserts the in-band integral equals the WHOLE signal
       variance, so any out-of-band power is folded into VLF/LF/HF one-directionally. The calibration
       grid now runs to the beat series' mean-Nyquist, 1/(2·meanRR), while the REPORTED bands stay
       bounded by the Task-Force definitions. `df` is held constant and `nf` grows, so spectral
       resolution is unchanged and a clean record's numbers do not move. Identical treatment in
       ecgdex-dsp.js and ppgdex-dsp.js — the three carried the same defect from the same audit doc. */
    const _meanRRs = (function () {
      let s2 = 0;
      for (let i2 = 0; i2 < N; i2++) s2 += a[i2];
      return N ? s2 / N / 1000 : 0;
    })();
    const fNyq = _meanRRs > 0 ? 1 / (2 * _meanRRs) : fHi;
    const fCal = Math.max(fHi, Math.min(fNyq, 2));
    const nfFull = Math.max(nf, Math.round((fCal - fLo) / df) + 1);
    let tpFull = 0; // full-support total — the Parseval denominator
    // peakF/peakP = peak within the HF band (RSA) → respRate (back-compat contract).
    // gPeakF/gPeakP = GLOBAL peak across the WHOLE analysed band. The old code tracked the
    // peak ONLY inside the HF branch, so a dominant oscillation BELOW 0.15 Hz (Cheyne-Stokes /
    // periodic breathing — the corpus plants CSR at ~0.017 Hz) was invisible: respRate reported
    // the tiny residual HF peak and the sub-HF rhythm vanished. Track it globally and expose where
    // the dominant component actually sits (SYNTH-TEXTURE-FOLLOWUPS §1).
    let vlf = 0,
      lf = 0,
      hf = 0,
      peakF = 0,
      peakP = 0,
      gPeakF = 0,
      gPeakP = 0,
      lfPeakF = 0,
      lfPeakP = 0,
      vhf = 0;
    /** @type {number[]} */
    const _pw = []; // MSX-20 — the power of every bin, for the peak tests
    for (let kf = 0; kf < nfFull; kf++) {
      const f = fLo + kf * df,
        w = 2 * Math.PI * f;
      /* ONE PASS PER BIN. `sin(2wt)` and `cos(2wt)` come from the double-angle identities on the
         same `sin(wt)`/`cos(wt)` this loop already needs, and the tau-shifted sums come back from the
         angle-difference identities after the loop. So the bin costs two trig calls per sample
         instead of four, over one pass instead of two. The algebra is exact, so only the last bits of
         the sums move. Residue 2026-11-08-lomb-scargle-makes-two-trig-passes-per-bin-and-sample. */
      let s2 = 0,
        c2 = 0,
        xC = 0,
        xS = 0,
        ccSum = 0,
        ssSum = 0,
        scSum = 0;
      for (let i = 0; i < N; i++) {
        const wt0 = w * t[i],
          cw0 = Math.cos(wt0),
          sw0 = Math.sin(wt0);
        s2 += 2 * sw0 * cw0; // sin(2wt)
        c2 += cw0 * cw0 - sw0 * sw0; // cos(2wt)
        xC += x[i] * cw0;
        xS += x[i] * sw0;
        ccSum += cw0 * cw0;
        ssSum += sw0 * sw0;
        scSum += sw0 * cw0;
      }
      const tau = Math.atan2(s2, c2) / (2 * w);
      /* cos(w(t - tau)) = cos(wt)*ct + sin(wt)*st and sin(w(t - tau)) = sin(wt)*ct - cos(wt)*st,
         which turns the four shifted sums into products of the unshifted ones. */
      const ct = Math.cos(w * tau),
        st = Math.sin(w * tau);
      const nC = ct * xC + st * xS,
        nS = ct * xS - st * xC,
        dC = ct * ct * ccSum + 2 * ct * st * scSum + st * st * ssSum,
        dS = ct * ct * ssSum - 2 * ct * st * scSum + st * st * ccSum;
      const P = 0.5 * ((nC * nC) / (dC || 1) + (nS * nS) / (dS || 1));
      const e = P * df;
      _pw.push(P);
      tpFull += e; // every evaluated bin — the Parseval denominator
      if (f >= fHi && f < VHF_HI_HZ) vhf += e; // MET-8e — VHF sits above the reported bands
      /* Everything below stays bounded by the ANALYSED band. Two things would break without the
         `f < fHi` guard: the HF arm is an unbounded `else` and would swallow the out-of-band tail,
         and gPeakF — the GLOBAL peak that surfaces sub-HF CSR/PB — would be free to land above
         0.4 Hz, where no respiratory or Cheyne-Stokes rhythm can live. */
      if (f < fHi) {
        if (P > gPeakP) {
          gPeakP = P;
          gPeakF = f;
        } // GLOBAL peak (whole analysed band) — surfaces sub-HF CSR/PB
        if (f < 0.04) vlf += e;
        else if (f < 0.15) {
          lf += e;
          if (P > lfPeakP) {
            lfPeakP = P;
            lfPeakF = f;
          }
        } else {
          hf += e;
          if (P > peakP) {
            peakP = P;
            peakF = f;
          }
        } // HF-only peak → respRate (RSA frequency)
      }
    }
    const variance = x.reduce((s, v) => s + v * v, 0) / N;
    /* 179 S2 — THE FLOOR'S 0 IS A MEASUREMENT, AND IT STAYS ONE. A constant train holds no
       fluctuation power, and the fleet pins that as `0,0,0` on all three spectral nodes (the group
       "a constant RR train has no spectrum and no scaling exponent"). The floor nulls only what it
       cannot measure: the ratio, the two shares and the breath rate. What 179 S2 moves is the NIGHT
       median below, which mixed these measured zeros into a band median while the ratio median
       excluded them. The reason travels on `specReason`, so a reader of a 0 band knows which 0 it
       is holding. */
    const _belowFloor = variance < RR_VAR_MIN_MS2;
    if (_belowFloor) vlf = lf = hf = peakP = peakF = gPeakP = gPeakF = lfPeakP = lfPeakF = vhf = 0; // residue is not power
    const _lfNo = lfPeakP > 0 ? _bandPeakRefusal(_pw, fLo, df, 0.04, 0.15, t[N - 1] - t[0]) : LF_PEAK_NONE,
      _hfNo = peakP > 0 ? _bandPeakRefusal(_pw, fLo, df, 0.15, fHi, t[N - 1] - t[0]) : HF_PEAK_NONE;
    const sc = tpFull > 0 ? variance / tpFull : 1; // calibrate ∫PSD = variance over the FULL support (§3.1)
    // DEEP-AUDIT-2026-07-14 §3: tp is the band SUM, so vlf+lf+hf==totalPower holds EXACTLY rather than to
    // within rounding — mirrors ECGDex:601 / PpgDex. (Immaterial here vs the ±1–2 ms² rounding, but keeps
    // the definition identical on both PulseDex spectral paths so the identity can never drift back.)
    const _v = _pdBandMs2(vlf * sc),
      _l = _pdBandMs2(lf * sc),
      _h = _pdBandMs2(hf * sc);
    /* 198 S3 — THE SPAN TRAVELS WITH THE SPECTRUM, AND IT TAKES NO FLOOR.
       The grid starts at 0.003 Hz, whose one cycle is 333 s, and every bin below 0.04 Hz sums into
       VLF. So a 300 s series published a VLF band that no cycle in it could resolve, and a reader
       held no number that told it apart from a resolved one. The span is the series' OWN elapsed
       time, which is the sum of its intervals, because an RR interval IS the gap between two beats.
       Batch 57 B3 chose annotation over a floor for the window case, and the owner ruling of
       2026-09-17 says reduced coverage annotates, so this adds a number and refuses nothing. */
    const _spanSec = +(function () {
      let t = 0;
      for (let i = 0; i < a.length; i++) if (isFinite(a[i])) t += a[i];
      return t / 1000;
    })().toFixed(1);
    /* The three bands are null together: `_pdBandMs2` refuses exactly a non-finite input, and the
       three share one scale factor. So the sum is published when all three are. */
    return {
      tp: _v != null && _l != null && _h != null ? _v + _l + _h : null,
      vlf: _v,
      lf: _l,
      hf: _h,
      lfPeakHz: _lfNo == null ? +lfPeakF.toFixed(4) : null,
      lfPeakReason: _lfNo,
      hfPeakHz: _hfNo == null ? +peakF.toFixed(4) : null,
      hfPeakReason: _hfNo,
      vhf: fNyq >= VHF_HI_HZ ? _pdBandMs2(vhf * sc) : null,
      vhfReason: fNyq >= VHF_HI_HZ ? null : _vhfNyqReason(fNyq),
      /* Why the bands are absent, beside them. `null` on a published spectrum means it ran. */
      specReason: _belowFloor ? 'below-variance-floor' : null,
      /* The elapsed time the bands were drawn over, in seconds. A consumer divides it into a band's
         lowest frequency to learn how many cycles it holds: below one, the band is unresolved. */
      spanSec: _spanSec,
      /* §5.2 — `hf || 1` FABRICATES a ratio when HF is zero: it silently substitutes 1 ms² and reports
         lf/1 as if it were a measurement. PpgDex already does the honest thing (`hf > 0 ? lf/hf : null`).
         A ratio with no denominator is not a small ratio, it is no ratio. */
      lfhf: hf > 0 ? +(lf / hf).toFixed(3) : null,
      /* ∅ N1-35's sibling, one branch along: `gPeakP` starts at 0, so a series with NO power
         anywhere left `gPeakF` at 0 and this published 0.0000 Hz in band 'VLF' — a peak nobody
         measured, named as the slowest band. The two booleans below already read `gPeakF > 0`, which
         is the same judgment stated once. ECGDex draws the same line (`ecgdex-dsp.js:1575`). */
      peakHz: gPeakP > 0 ? +gPeakF.toFixed(4) : null, // frequency (Hz) of the GLOBAL spectral peak
      peakBand: gPeakP > 0 ? (gPeakF < 0.04 ? 'VLF' : gPeakF < 0.15 ? 'LF' : 'HF') : null,
      peakBelowHF: gPeakF > 0 && gPeakF < 0.15, // dominant oscillation sits BELOW the HF/RSA band — combine with periodicBreathingIndex (band-fraction) for a PB/CSR judgment; on its own it can also be slow VLF drift
      respBelowHF: gPeakF > 0 && gPeakF < 0.15 && gPeakP > peakP * 2, // STRICT: the sub-HF peak clearly dominates the HF peak → the HF-derived respRate is unreliable
      /* ∅ N1-34: `peakF` holds 0 until a bin beats `peakP`, which starts at 0, so a flat or
         near-flat RR record published `respRate: 0.0` br/min — a breath rate of zero. The `lfhf`
         arm above already refuses the sibling case. The reason travels beside the null, and the peak
         frequency itself can never be 0 inside this band, because the HF search starts at 0.15 Hz.
         Identical to `ecgdex-dsp.js:1574`, so the two nodes refuse the same case the same way. */
      respRate: _hfNo == null ? +(peakF * 60).toFixed(1) : null, // breaths/min from HF peak
      respRateReason: _hfNo == null ? null : peakP > 0 ? _hfNo : 'no spectral peak in the 0.15–0.4 Hz band — respiration not recoverable from this RR series'
    };
  }

  // ─── MAIN CALCULATE ───────────────────────────────────────────────────────────
  let lastResult = null;

  // Parse RR input. Supports two shapes:
  //   1) Delimited timestamp exports — "Phone timestamp;RR-interval [ms]" rows
  //      (Polar Flow / Welltory / Elite HRV style), one record per line, where
  //      the RR value is the last ';' / tab / comma-separated field.
  //   2) Free-form — space / newline / comma-separated RR values in ms.
  // `_pdTable` decides between the two, and refuses a file whose columns it cannot name.
  // CLOCK-UNIFY: every stamp goes through parseTimestamp → floating wall-clock ms.
  // Returns { vals:[ms…], tsMs:[ms…]|null, t0Ms:Number|null, offsetMin:Number|null }.
  // A row with no parseable stamp yields NaN (never now()).
  // ── interval-column locators (so PPI exports parse the PP-interval, not HR) ──
  // PpgDex self-PPI and Polar *_PPI.txt put PP-interval in an INNER column and HR
  // in the LAST column. Header label wins; else pick the column whose values sit
  // in the physiological interval band.
  function _pdIntervalColFromHeader(parts) {
    const pats = [
      /pp[\s_\-]*interval/i,
      /rr[\s_\-]*interval/i,
      /nn[\s_\-]*interval/i,
      /\bppi\b/i,
      /\brri\b/i,
      /\bnni\b/i,
      /interval\s*\[?\s*ms/i,
      /^\s*rr\s*$/i,
      /^\s*pp\s*$/i,
      /\br-r\b/i,
      /^\s*(?:rr|pp|nn)[\s_]*[([]?\s*ms\s*[)\]]?\s*$/i
    ];
    for (const pat of pats) {
      for (let i = 0; i < parts.length; i++) {
        if (pat.test(parts[i] || '')) return i;
      }
    }
    return -1;
  }
  /* A column whose header DECLARES a foreign unit is not an interval column, whatever its values do.
   DEEP-AUDIT-FOLLOWUPS §B1. The H10 accelerometer's Z axis rails at ~973 mg — squarely inside the
   300–2000 "looks like an RR interval" window — and was read as 973 ms beats. Polar Sensor Logger
   always declares the unit in the header (`X [mg]`, `Gyro [dps]`, `[uV]`, `[nT]`), so this is a
   deterministic veto with no threshold and no judgement call. Milliseconds are the only unit an
   interval may carry. */
  const _PD_FOREIGN_UNIT = /\[\s*(mg|g|dps|deg\/s|uv|mv|nt|ut|hpa|lux|celsius|°c)\s*\]/i;
  function _pdForeignUnitCol(headerLine, c) {
    if (!headerLine || c < 0 || c >= headerLine.length) return false;
    return _PD_FOREIGN_UNIT.test(String(headerLine[c] || ''));
  }
  /* ── THE DEVICE'S OWN "THIS INTERVAL IS NOT VALID" FLAG ────────────────────────────────────────
     A Polar PPI export carries `blocker` — set by the FIRMWARE, per beat, when its own peak-to-peak
     detector does not trust the interval. It is the vendor's answer to the thing PPI is weakest at:
     motion. Reading the interval column and ignoring this one takes intervals Polar has explicitly
     marked invalid and averages them into HRV.

     MEASURED on a real 5.21 h night (Verity `0C301E3F`, 2026-08-09, 36 465 beats) against the
     simultaneous H10 chest strap, over 62 five-minute epochs:

         blocker IGNORED    rMSSD +15 % vs chest   SD-of-diff 12.4 ms   82 % of epochs within 5 ms
         blocker HONOURED   rMSSD  +8 %            SD-of-diff  8.7 ms   89 %

     and the flag is unambiguously motion-linked — peak dynamic acceleration at blocked beats runs
     median 8.0 mg / p90 25.3 against 5.5 / 7.2 at clean ones. 2.76 % of beats were blocked on a night
     spent asleep; awake it is far higher, which is why the vendor warns about PPI under movement.

     ⚠️ ONLY A PPI EXPORT HAS THIS COLUMN. A plain `_RR.txt` does not, so RR parsing is untouched —
     the veto is keyed on the header, in the same deterministic, no-threshold style as the foreign-unit
     veto above.

     ⚠️ DROPPING A BEAT LEAVES A HOLE, and the hole is not self-announcing. Successive-difference
     metrics (rMSSD/pNN50) then treat the intervals either side of a dropped one as adjacent when they
     are not. Keeping the bad interval is measurably worse — see the table — but the complete fix is
     for a consumer to check `tsMs` adjacency, which is why the stamps stay aligned per value and the
     drop count is REPORTED rather than silent. */
  function _pdBlockerColFromHeader(parts) {
    if (!parts) return -1;
    for (let i = 0; i < parts.length; i++) {
      if (/^\s*blocker\s*$/i.test(String(parts[i] || ''))) return i;
    }
    return -1;
  }
  /* Does the row name a column that this parser knows: an interval, a blocker or a foreign unit? The second
     cell must hold a letter, because a blank cell there is what a data row with a lost interval looks like. */
  function _pdNamesColumn(parts) {
    if (!/[a-z]/i.test(parts[1] || '')) return false;
    return _pdIntervalColFromHeader(parts) >= 0 || _pdBlockerColFromHeader(parts) >= 0 || parts.some((c) => _PD_FOREIGN_UNIT.test(c));
  }
  const PD_RR_MIN_MS = 250,
    PD_RR_MAX_MS = 3000;
  function _pdIntervalColByRange(rows, headerLine) {
    if (!rows.length) return -1;
    let ncol = 0;
    for (const r of rows) ncol = Math.max(ncol, r.length);
    let best = -1,
      bestScore = -1;
    for (let c = 0; c < ncol; c++) {
      if (_pdForeignUnitCol(headerLine, c)) continue; // §B1: a declared [mg]/[dps]/[uV] column is never RR
      const nums = [];
      for (const r of rows) {
        /* A CELL IS A NUMBER ONLY WHEN THE WHOLE CELL IS ONE. `parseFloat` reads the year off a stamp
           (`2026-11-01 22:00:10` → 2026), and 2026 sits inside the band, so the stamp column would
           qualify as the interval column. The old 2000 ms median cap hid that by accident. */
        const cell = String(r[c] || '').trim();
        if (!/^-?\d+(?:[.,]\d+)?$/.test(cell)) continue;
        nums.push(parseFloat(cell.replace(',', '.')));
      }
      if (nums.length < rows.length * 0.5) continue;
      const med = medianOf(nums);
      /* F2 — THE PICK SCORES ON THE BAND THE PARSER ACCEPTS (250–3000 ms). The median gate was
         300–2000 ms and the fraction 250–2500 ms, so a slow record (median 2100 ms) qualified no
         column, and the caller then read the last column unasked. One band now serves both. */
      if (med >= PD_RR_MIN_MS && med <= PD_RR_MAX_MS) {
        const inRange = nums.filter((v) => v >= PD_RR_MIN_MS && v <= PD_RR_MAX_MS).length / nums.length; // interval-like fraction
        if (inRange > bestScore) {
          bestScore = inRange;
          best = c;
        }
      }
    }
    return best;
  }
  // ── multi-part split files (Polar Sensor Logger) ───────────────────────────
  // `…_RR_part01of03.txt` / `…_PPI_part…`. Each part repeats the header. Group by
  // part-stripped base, concatenate in numeric part order (header from part 1
  // only) so a split RR/PPI capture becomes ONE recording, not N fragments.
  // Mirror of the PpgDex/ECGDex fix (parseTimestamp-style local duplication).
  function partKey(name) {
    var m = String(name || '').match(/^(.*)_part(\d+)of(\d+)(\.[^.]*)?$/i);
    return m ? { base: m[1] + (m[4] || ''), part: +m[2], total: +m[3] } : null;
  }
  /* A LATER PART LOSES ITS FIRST LINE ONLY WHEN THAT LINE IS A HEADER. Each data row of these streams
     starts with a number (a stamp, an epoch or an interval), so a first line that does not is a
     header. The merge took the line out without a look, and a part with no header lost one row. */
  function _isPartHeader(line) {
    return !/^[\s"\uFEFF]*[-+.]?\d/.test(line);
  }
  /* THE PARTS THAT THE NAMES PROMISE AND THE DROP DOES NOT HOLD. `_part02of05` states the total, so
     an absent part is a fact of the file names. The merged text shows only a hole, or nothing at all
     when the last part is the absent one. One entry for each incomplete recording. The limit of
     9999 is there because the total is text from a file name, and a huge one would stop the page. */
  function partsAbsent(names) {
    var groups = new Map();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      var g = groups.get(pk.base) || { base: pk.base, total: 0, have: new Set() };
      g.total = Math.max(g.total, pk.total);
      g.have.add(pk.part);
      groups.set(pk.base, g);
    });
    var out = [];
    groups.forEach(function (g) {
      var absent = [];
      for (var i = 1; i <= Math.min(g.total, 9999); i++) if (!g.have.has(i)) absent.push(i);
      if (absent.length) out.push({ base: g.base, total: g.total, absent: absent });
    });
    return out;
  }
  /* The sentence for the page, or '' when each recording is complete. */
  function partsAbsentText(names) {
    return partsAbsent(names)
      .map(function (g) {
        var n = g.absent.length;
        var list = g.absent.slice(0, 10).join(', ') + (n > 10 ? ' and ' + (n - 10) + ' more' : '');
        return g.base + ' is not complete: ' + (n > 1 ? 'parts ' : 'part ') + list + ' of ' + g.total + (n > 1 ? ' are' : ' is') + ' not in this drop. The results leave out that time.';
      })
      .join(' ');
  }
  /* THE PART NUMBERS THAT ONE RECORDING HOLDS MORE THAN ONCE, as `{ base, part }`. */
  function partsDoubled(names) {
    var seen = new Map();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      var k = JSON.stringify([pk.base, pk.part]);
      var g = seen.get(k) || { base: pk.base, part: pk.part, n: 0 };
      g.n++;
      seen.set(k, g);
    });
    return Array.from(seen.values())
      .filter(function (g) {
        return g.n > 1;
      })
      .map(function (g) {
        return { base: g.base, part: g.part };
      });
  }
  /* WHAT ONE SPLIT RECORDING HOLDS, for the page and the export: the parts that the text holds, the
     total that the names state, the parts that the drop does not hold, and the parts that it holds
     in two copies that differ. `names` are the names of ONE recording. `refused` are part numbers.
     A file that is not a part gives null: it states no total, so nothing is known about a part. */
  function filePartsOf(names, refused) {
    var total = 0,
      have = new Set();
    (names || []).forEach(function (n) {
      var pk = partKey(n);
      if (!pk) return;
      total = Math.max(total, pk.total);
      have.add(pk.part);
    });
    if (!have.size) return null;
    var no = refused || [];
    return {
      got: have.size - no.length,
      total: total,
      absent: (partsAbsent(names)[0] || { absent: [] }).absent,
      refused: no.map(function (part) {
        return { part: part, reason: 'part-conflict' };
      })
    };
  }
  /* The export field. A recording that is not split has no such field, so its export does not change. */
  function filePartsKeys(r) {
    return r && r.fileParts ? { fileParts: r.fileParts } : {};
  }
  /* The sentence for the parts that `mergeMultipart` refused, or '' when it refused none. */
  function partsRefusedText(items) {
    return (items || [])
      .filter(function (it) {
        return it && it.fileParts && it.fileParts.refused.length;
      })
      .map(function (it) {
        var no = it.fileParts.refused.map(function (x) {
          return x.part;
        });
        var n = no.length;
        var list = no.slice(0, 10).join(', ') + (n > 10 ? ' and ' + (n - 10) + ' more' : '');
        return it.name + ' holds ' + (n > 1 ? 'parts ' : 'part ') + list + ' more than once, and the copies differ. The results use no copy and leave out that time.';
      })
      .join(' ');
  }
  function mergeMultipart(parsed) {
    // parsed = [{name,text}]
    var groups = new Map(),
      singles = [];
    parsed.forEach(function (f) {
      var pk = partKey(f.name);
      if (!pk) {
        singles.push(f);
        return;
      }
      if (!groups.has(pk.base)) groups.set(pk.base, []);
      groups.get(pk.base).push(Object.assign({}, f, { _part: pk.part }));
    });
    var merged = [];
    groups.forEach(function (arr, base) {
      arr.sort(function (a, b) {
        return a._part - b._part;
      }); // numeric → part2 before part10
      /* ONE COPY OF EACH PART. Two copies with the same text are one part. Two copies that differ do
         not say which one is correct, so the text takes neither and the number goes in `refused`. */
      var byPart = new Map();
      arr.forEach(function (f) {
        var same = byPart.get(f._part);
        if (!same) byPart.set(f._part, { f: f, differ: false });
        else if (same.f.text !== f.text) same.differ = true;
      });
      var refused = [],
        text = null;
      byPart.forEach(function (one, part) {
        if (one.differ) {
          refused.push(part);
          return;
        }
        if (text === null) {
          text = one.f.text;
          return;
        }
        var lines = one.f.text.split(/\r?\n/);
        if (_isPartHeader(lines[0])) lines.shift(); // drop repeated header
        text += (text.endsWith('\n') ? '' : '\n') + lines.join('\n');
      });
      var held = /** @type {{got:number,total:number,absent:number[],refused:object[]}} */ (
        filePartsOf(
          arr.map(function (f) {
            return f.name;
          }),
          refused
        )
      ); // never null here: each file of a group has a part name
      merged.push({
        name: base,
        text: text === null ? '' : text, // each part refused: a file with no rows, and `fileParts` says why
        parts: held.got,
        partsAbsent: held.absent,
        fileParts: held
      });
    });
    return singles.concat(merged);
  }

  /* ── THE CAPTURE-HOST CLOCK-SEAM SIDECAR, ON THIS NODE'S BEAT AXIS ───────────────────────────────
     SEAM-SIDECAR-CONSUMPTION §4, the fourth and last node leg (ECGDex #4406, PpgDex #4441,
     MotionDex #4453). The box writes `<base>_PPISEAMS.txt` beside a Verity PPI stream and
     `<base>_HRSEAMS.txt` beside an H10 HR stream, one row per transition where the device clock and
     the host clock disagreed by more than `bound_ms`. A seam the box saw at ARRIVAL is invisible to
     anything this node computes afterwards, and the owner ruled on 2026-11-05 that a night with no
     sidecar reads seams UNKNOWN, never zero.

     ⚠️ MEASURED BEFORE WRITING THIS READER, and it changed what the reader is allowed to conclude.
     Across the corpus (23 `_PPISEAMS`, 19 `_HRSEAMS`, 2026-11-06): every `_HRSEAMS` file carries ZERO
     data rows over tens of thousands of examined intervals, and all three `_PPISEAMS` rows in 23 files
     carry `device_step_ms = -0.001` beside `phone_delta_ms` of 77 s, 122 s and 128 s — a host gap
     across a reconnect, on a device axis that never moved. That is the signature of NO SECOND CLOCK,
     not of a clock step: `write_ppi` does not emit a device stamp (every row the box has written
     carries `sensor_ns == 0`) and `write_hr` now feeds `None`, so the sidecar's own basis,
     `device-minus-host`, degenerates to `0 − host` on both streams.

     So this reader takes the Clock Contract §7 question first — is there a second clock at all? — and
     splits the rows on it:
       · |device_step_ms| > PD_SEAM_FLAT_DEV_MS → a real disagreement between two clocks. DECIDABLE:
         it is placed on the beat axis and it refuses, exactly as a detected seam does.
       · otherwise → a FLAT device axis, i.e. a dropout the sidecar's rule could only describe as a
         seam. It is counted and named, and it refuses NOTHING: the owner's 2026-09-17 ruling says a
         discontinuity refuses while reduced coverage annotates, and letting these three rows refuse
         would have nulled whole-record variability on 3 of 23 nights over reconnects.
     The row-level test OVERRIDES the per-stream prior deliberately: if a future firmware does emit a
     device clock on PPI, its rows become decidable the day they appear, with no code change here.
     `PD_SEAM_FLAT_DEV_MS` is the floor a measured step must clear, pre-stated at 1 ms against those
     three rows (|−0.001| ms) and three orders of magnitude under the 60 s bound the box judged by.

     The reader is NODE-LOCAL, beside `parseEcgSeams` / `parsePpgSeams` / `parseAccSeams`: the four
     place on four different axes — a beat axis here — and the format is the cheap half. `idx` and
     `at_rel_ms` are DIAGNOSTICS and must never become the placement: `at_rel_ms` is measured on the
     device axis the seam just broke, and `idx` is a per-writer-session counter that restarts at every
     reconnect while the file appends. */
  const PD_SEAM_FLAT_DEV_MS = 1;
  /* The streams whose sidecars may reach this node — an RR/PPI/HR interval series is what PulseDex
     reads, and a `_PPGSEAMS.txt` or `_ECGSEAMS.txt` from the same device belongs to another node's
     axis. Pre-stated as an allowlist, so a spelling nobody has seen is refused rather than placed. */
  const PD_SEAM_STREAMS = /^(ppi|hr|rr)\b/;
  /* …and the two of them the box cannot give a device clock for (`capture-host/writers.py`
     `write_ppi`, `write_hr`). A sidecar on one of these streams with no data row has not measured a
     seam-free night; it has examined a dead axis, so its count stays UNKNOWN. */
  const PD_SEAM_NO_DEVICE_CLOCK = /^(ppi|hr)\b/;

  function parsePdSeams(text) {
    /* ∅ An absent text is `null`; a PRESENT, EMPTY one is a named refusal, never zero rows — the
       writer stamps its header on open, so 0 bytes is a capture that stopped before the first flush
       (ruling 2026-11-26; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    const out = /** @type {any} */ ({
      params: null,
      rule: null,
      stream: null,
      boundMs: null,
      basis: null,
      // the header's own `device_axis=` token, or null when it carried none — see the lift below
      deviceAxis: null,
      sessions: [],
      seamsReported: null,
      examined: null,
      rows: [],
      decidableRows: 0,
      flatRows: 0,
      dataRows: 0,
      malformed: 0,
      // of `malformed`, the data rows; the others are cut final lines
      malformedRows: 0,
      rejected: 0,
      rejectedReasons: [],
      sawHeader: false,
      comparable: false,
      basisKnown: false,
      placedNone: false
    });
    const lines = String(text).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The parameter line is the one carrying BOTH `stream=` and `bound_ms=`. Keyed on the PAIR
           because the writer's `# pmd stream=…` and `# final stream=…` lines also carry a stream, and
           a first-comment-wins rule would read the negotiated PMD rate as the seam threshold. */
        if (!out.params && /\bstream=/.test(line) && /\bbound_ms=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          const st = /\bstream=(\S+)/.exec(line);
          if (st) out.stream = st[1].trim().toLowerCase();
          const bm = /\bbound_ms=(\d+(?:\.\d+)?)/.exec(line);
          if (bm) out.boundMs = +bm[1];
          const rl = /\brule=(\S+)/.exec(line);
          if (rl) out.rule = rl[1].trim();
          const bs = /\bbasis=(\S+)/.exec(line);
          if (bs) out.basis = bs[1].trim();
          /* `device_axis=` NAMES WHAT THE DEVICE COLUMN IS, and the writer has emitted it on every
             parameter line since #4468 (`capture-host/writers.py` `DEVICE_AXES`). Four declared
             values: `device-clock`, `host-drawn`, `no-device-column` and `unknown`. A sidecar
             written before that commit carries NO such token, and that absence is `null` rather
             than the writer's own `unknown` — a declared `unknown` is the writer saying it looked,
             and collapsing the two is absence-as-value (§∅). The token travels VERBATIM: a value
             outside the declared set is the writer's programming error, and a reader that folded it
             into a default would hide it. */
          const da = /\bdevice_axis=(\S+)/.exec(line);
          if (da) out.deviceAxis = da[1].trim();
          continue;
        }
        /* `# final stream=<s> seams=<n> examined=<m>` — ONE per writer session, so a night that
           reconnected carries many. SUMMED, never replaced: the last line alone describes the last
           session only. A real `_HRSEAMS.txt` carries two identical finals from one night. */
        const fseams = /\bseams=(\d+)/.exec(line);
        const fexam = /\bexamined=(\d+)/.exec(line);
        if (fseams && fexam) {
          out.sessions.push({ seams: +fseams[1], examined: +fexam[1] });
          out.seamsReported = (out.seamsReported || 0) + +fseams[1];
          out.examined = (out.examined || 0) + +fexam[1];
        } else if (/^#\s*final\b/.test(line)) out.malformed++;
        continue;
      }
      if (/^phone_ts\s*;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      const c = line.split(';');
      if (c.length < 7) {
        out.malformed++;
        out.malformedRows++;
        continue;
      }
      out.dataRows++;
      /* THE WRONG COMPANION IS REFUSED BY WHAT THE FILE SAYS IT IS, never by the name it arrived
         under: the pairing that hands this text in reads a filename, and a stamp-nearest pick can
         hand over another stream's sidecar from the same device — a Verity writes `_PPGSEAMS.txt` and
         `_PPISEAMS.txt` in one session, from one clock, minutes apart. Each declares its own stream in
         its own header. A sidecar that names no stream is taken at the caller's word; discarding a
         real observation over a missing header is the worse error. */
      if (out.stream != null && !PD_SEAM_STREAMS.test(out.stream)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('stream=' + out.stream) < 0) out.rejectedReasons.push('stream=' + out.stream);
        continue;
      }
      /* The host stamp goes through the ONE parser (§🔒.2) — the writer formats it as zone-free local
         civil time, which IS `tMs`, and `new Date(str)` would read it as an instant in the viewer's
         zone. */
      const ts = parseTimestamp((c[0] || '').trim());
      if (!ts || ts.tMs == null || !isFinite(ts.tMs)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('unparsed host stamp') < 0) out.rejectedReasons.push('unparsed host stamp');
        continue;
      }
      /* ∅ API sweep F035 — a blank cell is an absent value. Unary `+` read '' as 0, so a row with an
         empty device column published a measured step of 0 ms. */
      const cell = (v) => (v == null || String(v).trim() === '' ? NaN : +v);
      const dev = cell(c[2]),
        pd = cell(c[3]),
        resid = cell(c[4]),
        hoff = cell(c[5]),
        arel = cell(c[6]),
        idx = cell(c[1]);
      const devMs = isFinite(dev) ? dev : null;
      /* A row with NO device step at all is not decidable either — the column is the second clock,
         and its absence is the same finding as a flat one, never a step of zero (§∅). */
      const decidable = devMs != null && Math.abs(devMs) > PD_SEAM_FLAT_DEV_MS;
      out.rows.push({
        tMs: ts.tMs,
        offsetMin: ts.offsetMin != null ? ts.offsetMin : null,
        idx: isFinite(idx) ? idx : null,
        deviceStepMs: devMs,
        phoneDeltaMs: isFinite(pd) ? pd : null,
        residualMs: isFinite(resid) ? resid : null,
        hostOffsetMs: isFinite(hoff) ? hoff : null,
        atRelMs: isFinite(arel) ? arel : null,
        decidable: decidable
      });
      if (decidable) out.decidableRows++;
      else out.flatRows++;
    }
    /* ∅ — ROWS PRESENT AND NONE KEPT IS NOT A SEAM-FREE STREAM: an empty row list and an unusable
       one read identically downstream unless this flag carries the difference. */
    out.placedNone = out.dataRows + out.malformedRows > 0 && out.rows.length === 0;
    /* A sidecar that states the bound its rows came from can be compared with anything; one that does
       not is a row list at an unknown threshold. */
    out.comparable = out.boundMs != null;
    /* WHETHER A ZERO HERE COULD MEAN ANYTHING — the one gate between a measured seam-free stream and
       an unknown one. It takes THREE facts to be known: the sidecar named its stream, the stream is
       one this node reads, and that stream can carry a device clock. An unnamed stream reaching
       PulseDex is one of its own two, so it inherits their degenerate basis; a named foreign stream
       is not this node's to report a zero about either. Only `stream=rr` passes today, and no firmware
       writes it yet — the state exists so the reader does not answer UNKNOWN to everything by
       construction, which would make the honest answer unfalsifiable. */
    out.basisKnown = out.stream != null && PD_SEAM_STREAMS.test(out.stream) && !PD_SEAM_NO_DEVICE_CLOCK.test(out.stream);
    return out;
  }

  /* Attaches a parsed seam sidecar to a PARSE RESULT and hands the same object back. One body, so the
     browser drop road, `pdComputeResult`'s text road and the orchestrated frame road reach the same
     validity — the lesson #4413 paid for, where a sidecar wired into the parser missed the app's
     worker road entirely. Hung on the object, so no consumer signature changes and a stream with no
     sidecar keeps today's bytes exactly.

     `seams` is the `…_PPISEAMS.txt` / `…_HRSEAMS.txt` BYTES, or an already-parsed sidecar — the frame
     road hands the object across, because `emitRRNodeExport` rebuilds the compute input from the
     frame and a key it did not carry would be a sidecar read and then discarded (#4441). */
  function attachPdSeams(obj, seams) {
    if (!obj) return obj;
    const sc = typeof seams === 'string' ? parsePdSeams(seams) : seams && typeof seams === 'object' && (Array.isArray(seams.rows) || seams.err) ? seams : null;
    if (!sc) return obj;
    /* ∅ A PRESENT, EMPTY sidecar: the validity is absent, and the reason says so rather than
       letting the refusal read as a sidecar that examined intervals and kept nothing. */
    if (sc.err) {
      obj._seamsErr = sc.err; // read by `_pdSeamState`, so the page and the export name it too
      obj._recordedSeams = null;
      obj._recordedSeamsReason =
        'seam sidecar present and empty (' + sc.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero seams';
      return obj;
    }
    obj._seamsSidecar = sc;
    /* §∅ — `[]` is the honest answer for a sidecar that examined intervals and recorded nothing
       placeable, and the WRONG answer for one whose rows this reader could not keep. `null` is the
       absence, and the reason names what went unplaced. Only DECIDABLE rows travel: a flat-axis row
       is a dropout the box's rule could only call a seam, and it refuses nothing (see the header). */
    obj._recordedSeams =
      sc.placedNone || _pdSeamZeroDisagrees(sc)
        ? null
        : sc.rows.filter(function (r) {
            return r.decidable;
          });
    if (sc.placedNone) obj._recordedSeamsReason = 'seam sidecar rows unplaced: ' + (sc.rejectedReasons.join(', ') || 'malformed rows only');
    else if (_pdSeamZeroDisagrees(sc)) obj._recordedSeamsReason = 'seam sidecar states ' + sc.seamsReported + ' seam(s) in its final line and holds no row';
    else if (sc.decidableRows === 0 && sc.flatRows > 0)
      obj._recordedSeamsReason = 'seam sidecar carries ' + sc.flatRows + ' row(s) on a flat device axis (|device_step_ms| ≤ ' + PD_SEAM_FLAT_DEV_MS + ' ms) — a host gap, not a clock step';
    return obj;
  }

  /* A BACKWARD STEP OF THE HOST CLOCK IS SEARCHED FOR FIRST. After such a step the stamps repeat, so
     "the first beat at or after" is a beat from before the step, and a good window is lost. The row
     says it: `phone_delta_ms` is the signed host gap between the two arrivals. The step is the pair
     of beats that holds both arrivals: the beat before it is not later than the earlier arrival, and
     the beat on it is not earlier than the seam. 1 ms covers the rounding of the printed stamps. The
     nearest such beat wins. Rows after it are searched from that beat on. A row with no match keeps
     the rule of the first beat at or after. */
  function _pdBackStep(row, tsMs, from) {
    const d = row.phoneDeltaMs;
    if (!(typeof d === 'number' && d < 0)) return -1;
    let best = -1;
    for (let b = Math.max(1, from); b < tsMs.length; b++) {
      if (!(tsMs[b] < tsMs[b - 1]) || tsMs[b - 1] > row.tMs - d + 1 || tsMs[b] < row.tMs - 1) continue;
      if (best < 0 || tsMs[b] < tsMs[best]) best = b;
    }
    return best;
  }
  /* PLACES THE SEAMS THE BOX RECORDED ON THIS NODE'S OWN BEAT AXIS. Pure and exported, so the
     placement is testable without a synthetic overnight recording. A seam lands on the FIRST BEAT AT
     OR AFTER its host stamp — the rule `placeRecordedSeams` (ECGDex), `placeRecordedPpgSeams`
     (PpgDex) and `placeRecordedAccSeams` (MotionDex) already use — and the axis is `tsMs`, the host
     stamp column this node already sorts, aligns and windows on, so a seam index and a beat index
     describe the same instant.

     Five states are counted, never guessed:
       · no axis (no stamps)          → every seam unplaced
       · a non-finite stamp           → that seam unplaced
       · a stamp after the last beat   → unplaced, NOT clamped to `N - 1`
       · a stamp before the first beat → unplaced, and counted in `beforeStart` as well
       · a stamp ON the first beat     → placed, with NO index: no beat stands before it, so there is
                                         no join between two beats that it can break
     The two outer ones are the trap: clamping would refuse the whole record over a seam that lies
     outside it, and an over-refusal reads exactly like a correct one. The sidecar covers the whole
     stream, so a seam hours before this record starts is an ordinary row of it (D18).

     ONE MERGED PASS over the beats rather than a scan per seam — the sidecar's rows are already in
     arrival order and the beats rise between two backward steps, so a shared cursor is linear in the
     longer of the two. A backward step starts a new group (`_pdBackStep`). */
  function placeRecordedPdSeams(recordedSeams, tsMs) {
    const out = { seamIdx: /** @type {number[]} */ ([]), placed: 0, unplaced: 0, beforeStart: 0 };
    if (!Array.isArray(recordedSeams) || !recordedSeams.length) return out;
    const N = Array.isArray(tsMs) ? tsMs.length : 0;
    const first = N > 0 ? tsMs.find((t) => isFinite(t)) : undefined;
    let stamps = [];
    let k = 0;
    // `end` is the beat that closes the group: a row recorded before a step cannot land after it.
    const flush = function (end) {
      stamps.sort(function (x, y) {
        return x - y;
      });
      for (let j = 0; j < stamps.length; j++) {
        while (k < end && !(isFinite(tsMs[k]) && tsMs[k] >= stamps[j])) k++;
        if (k >= N) {
          out.unplaced += stamps.length - j;
          break;
        }
        out.seamIdx.push(k);
        out.placed++;
      }
      stamps = [];
    };
    let from = 0;
    for (let i = 0; i < recordedSeams.length; i++) {
      const tMs = recordedSeams[i] && recordedSeams[i].tMs;
      if (!(N > 0) || tMs == null || !isFinite(tMs)) {
        out.unplaced++;
        continue;
      }
      const back = _pdBackStep(recordedSeams[i], tsMs, from);
      if (back > 0) {
        flush(back);
        out.seamIdx.push(back);
        out.placed++;
        k = back;
        from = back + 1;
        continue;
      }
      if (from > 0) {
        stamps.push(tMs);
        continue;
      }
      if (tMs < first) {
        out.unplaced++;
        out.beforeStart++;
        continue;
      }
      if (tMs === first) {
        out.placed++;
        continue;
      }
      stamps.push(tMs);
    }
    flush(N);
    return out;
  }

  /* A ZERO NEEDS A FILE THAT AGREES WITH IT. A final line that counts seams beside a file with no row
     is a file that lost its rows, so the count is unknown. */
  function _pdSeamZeroDisagrees(sc) {
    return !!sc.basisKnown && sc.decidableRows === 0 && sc.flatRows === 0 && !sc.placedNone && sc.seamsReported > 0;
  }
  // Rows of the file that the reader did not keep. Null when the parse did not count them.
  function _pdSeamRejected(sc) {
    return sc.rejected == null || sc.malformedRows == null ? null : sc.rejected + sc.malformedRows;
  }
  /* The seam channel's state for this node, in the vocabulary the owner's ruling fixes — the same key
     names and the same states ECGDex, PpgDex and MotionDex publish, so a reader of the folded corpus
     compares four nodes without a translation table:
       · no sidecar at all          → { seams: null, reason: 'no-seam-sidecar' }   — UNKNOWN, never 0
       · read, rows unusable        → { seams: null, placed: 0, reason: 'seam-rows-unplaced' }
       · read, no row, but the file states a seam → { seams: null, reason: 'seam-count-disagrees' }
       · read, no decidable row     → { seams: null, reason: 'seam-basis-no-device-clock' }
       · read, no row, basis known  → { seams: 0, examined: m, reason: null }      — a MEASURED zero
       · read, rows placed          → { seams: n, examined: m, placed: p, reason: null }
       · read, rows off the axis    → { seams: n, placed: p, reason: 'seams-unplaced-on-axis' }
       · no mark of a sidecar       → { seams: null, reason: 'seam-sidecar-unreadable' } — see below
     `seams` counts the DECIDABLE rows, placed or not, because the file recorded them either way;
     `placed` is what reached the refusal, and the two differing is itself the finding.

     `seamsFlatRows` is this node's own key, and it is the one number that keeps the block honest: on
     PPI and HR it is where every row the box wrote actually lands, so a reader seeing
     `seams: null, seamsFlatRows: 3` learns that the sidecar fired three times and that none of the
     three was a clock seam — which no other key in the set can say. `seam-basis-no-device-clock` is
     the fourth reason beside the ruling's three, and it is the one that does NOT license a refusal. */
  /* `deviceAxis` carries the sidecar header's own `device_axis=` token through every state above,
     so a consumer of a seam never has to assume the device column was a clock. 36 of 58 recorded
     seams corpus-wide sit on a stream whose device stamp is a HOST-DRAWN grid, so the dominant case
     is the one a `basis=device-minus-host` line cannot name (residue row
     2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock). It is published
     UNCONDITIONALLY, `null` included: a key present only when the header declared an axis cannot
     tell "the sidecar said nothing" from "this reader does not report the axis", which is the very
     confusion the row logs. A drawn axis still carries real discontinuities of the axis this node
     places samples on, so no refusal here changes — the provenance travels BESIDE the count. */
  /* SM-1 (Tern #26544) — A SIDECAR THAT NOBODY COULD READ IS NOT A MEASURED ZERO. The text `junk`,
     an HTML page and a cut first line all parse to an object with no row, and the last arm of the
     state function then published `seams: 0` about a file that said nothing. The rule has FOUR
     marks, and all four must be absent: no parameter line, no column header, no final line and no
     data row. `sawHeader` alone is not the rule, because an old file can have rows and no header.
     The stream, the bound and the examined count are read too: the parser fills them only from one
     of the four marks, but the frame road can hand over an object that an older build made, with
     those keys and without `params`. Such an object keeps the reading it has today.
     A sidecar with a header and no row keeps its measured 0. */
  function _pdSeamSidecarUnreadable(sc) {
    return (
      !sc.params &&
      !sc.stream &&
      !sc.sawHeader &&
      !(sc.sessions && sc.sessions.length) &&
      sc.seamsReported == null &&
      sc.examined == null &&
      sc.boundMs == null &&
      !sc.dataRows &&
      !(sc.rows && sc.rows.length)
    );
  }
  function _pdSeamState(src, placed, unplaced, beforeStart) {
    const sc = src && src._seamsSidecar;
    if (!sc)
      return {
        deviceAxis: null,
        seams: null,
        examined: null,
        placed: null,
        unplaced: null,
        rejectedRows: null,
        unplacedBeforeStart: null,
        flatRows: null,
        boundMs: null,
        stream: null,
        reason: (src && src._seamsErr) || 'no-seam-sidecar'
      };
    /* Before the basis arm: that arm would name `seam-basis-no-device-clock`, which is a statement
       about a stream this file never named. A borrowed reason is the same fault as a borrowed zero. */
    if (_pdSeamSidecarUnreadable(sc)) {
      /* `placed` and `unplaced` are null, as in the arm with no sidecar: nobody read a row in this
         file, so a 0 would be a count of rows that were never looked at (Tern #26615). */
      return {
        deviceAxis: null,
        seams: null,
        examined: null,
        placed: null,
        unplaced: null,
        rejectedRows: null,
        unplacedBeforeStart: null,
        flatRows: null,
        boundMs: null,
        stream: null,
        reason: 'seam-sidecar-unreadable'
      };
    }
    if (sc.placedNone) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: sc.malformedRows == null ? null : sc.dataRows + sc.malformedRows,
        rejectedRows: _pdSeamRejected(sc),
        unplacedBeforeStart: null,
        flatRows: null,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        stream: sc.stream || null,
        reason: 'seam-rows-unplaced'
      };
    }
    /* A STREAM WITH NO SECOND CLOCK CANNOT REPORT A SEAM-FREE NIGHT. Both arms land here: rows that
       are all flat, and no row at all on a stream whose basis is degenerate. The only measured zero
       is a sidecar that named a stream carrying a device clock and still wrote nothing. */
    const disagrees = _pdSeamZeroDisagrees(sc);
    if (disagrees || (sc.decidableRows === 0 && !(sc.flatRows === 0 && sc.basisKnown))) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: 0,
        rejectedRows: _pdSeamRejected(sc),
        unplacedBeforeStart: 0,
        flatRows: sc.flatRows,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        stream: sc.stream || null,
        reason: disagrees ? 'seam-count-disagrees' : 'seam-basis-no-device-clock'
      };
    }
    return {
      seams: sc.decidableRows,
      deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
      examined: sc.examined != null ? sc.examined : null,
      placed: placed,
      unplaced: unplaced,
      rejectedRows: _pdSeamRejected(sc),
      /* Of the unplaced rows, those whose stamp is before the first beat of the record (D18). They are
         seams of an earlier stretch of the stream. Null when the caller did not count them. */
      unplacedBeforeStart: beforeStart != null ? beforeStart : null,
      flatRows: sc.flatRows,
      boundMs: sc.boundMs != null ? sc.boundMs : null,
      stream: sc.stream || null,
      /* A ROW THAT REACHED NO BEAT IS NOT A SEAM THAT REFUSED ANYTHING, and `reason: null` beside a
         non-zero `seams` would read as "the refusal ran". Named rather than left to `placed`, because
         a consumer that reads the count and not the pair is the whole failure mode here. */
      reason: unplaced > 0 ? 'seams-unplaced-on-axis' : null
    };
  }

  /* ONE BODY for every road: reads the sidecar hung by `attachPdSeams`, places it on `tsMs`, and
     returns both the export annotation and the refusal the placement earns. `refuses` reads the
     INDICES, never the row count — a row the reader could not place refuses nothing, and neither does
     a row on the first beat, which is placed and breaks no join. */
  function pdSeamVerdict(src, tsMs) {
    const rec = placeRecordedPdSeams(src && src._recordedSeams, tsMs);
    return { ann: _pdSeamState(src, rec.placed, rec.unplaced, rec.beforeStart), seamIdx: rec.seamIdx, placed: rec.placed, unplaced: rec.unplaced, refuses: rec.seamIdx.length > 0 };
  }

  /* Merges placed recorded seams into a `seamScan`-shaped object for `windowVerdict`, so a 5-min
     window spanning a BOX-RECORDED seam refuses exactly what one spanning a DETECTED seam refuses
     (owner ruling 2026-09-17: the ruling keys on the discontinuity, not on which instrument found it).
     The real scan is left untouched — `clockSeamScan` on the export must keep reporting what the
     mid-file tripwire itself saw, so the merged object goes only to `windowAnalysis`.

     `deltaMs` is the host gap between the beat before the seam and the beat it landed on, which makes
     the membership interval the TRANSITION rather than the stamp — the trap `windowVerdict` documents,
     where a back-step leaves the later sample carrying the earlier stamp. With no earlier beat the
     interval is zero-width, as a seam at the first beat precedes the record. */
  function _pdSeamScanWith(scan, seamIdx, tsMs) {
    if (!Array.isArray(seamIdx) || !seamIdx.length) return scan;
    const add = [];
    for (let i = 0; i < seamIdx.length; i++) {
      const k = seamIdx[i];
      const at = Array.isArray(tsMs) && isFinite(tsMs[k]) ? tsMs[k] : null;
      if (at == null) continue;
      const prev = k > 0 && isFinite(tsMs[k - 1]) ? tsMs[k - 1] : null;
      add.push({ idx: k, atMs: at, deltaMs: prev != null ? at - prev : 0, kind: 'recorded-seam', residualMs: null, runBefore: null, runAfter: null });
    }
    if (!add.length) return scan;
    /* A refused scan still has to carry a KNOWN seam. The synthetic base states only what this
       instrument measured: no distribution, so `cadenceMs` is null and `windowVerdict` subtracts
       nothing from a dropout, and `forwardDecidable: false` travels beside it. */
    const base =
      scan && scan.ok === true
        ? scan
        : {
            ok: true,
            label: 'pulsedex-recorded',
            n: 0,
            stamps: Array.isArray(tsMs) ? tsMs.length : 0,
            medianMs: null,
            madMs: null,
            barMs: null,
            cadenceMs: null,
            forwardDecidable: false,
            seams: [],
            dropouts: [],
            reorders: [],
            unsettled: [],
            duplicates: []
          };
    const merged = Object.assign({}, base);
    merged.seams = (base.seams || []).concat(add);
    merged.dropouts = base.dropouts || [];
    return merged;
  }

  /* ONE BODY for the TWO-CLOCK cross-check, because a detector that one road runs and the other
     does not is TWO verdicts on one recording (Tern batch 69 A1). This loop sat inline in
     `pdComputeResult`, so the drop road in `pulsedex-app.js` ran no detector at all: it read the
     recorded sidecar alone and published whole-record variability over a step or a hole that the
     export road had already refused. Pure, and it names what it could not examine: with no stamp
     column there is no second clock, so `examined` is false and the counts stay 0 — absence, never
     a measured zero (∅).
*/
  function pdClockCross(a, tsMs) {
    const N = Array.isArray(a) ? a.length : 0;
    const examined = !!(Array.isArray(tsMs) && tsMs.length >= N && N > 0 && isFinite(tsMs[0]) && isFinite(tsMs[N - 1]));
    /* ∅ CLOCK SEAM — the TWO-CLOCK discriminator, and the same one ECGDex states in its own words:
     "through a real BLE dropout both clocks keep ticking, so the device delta ≈ the phone delta;
     only a clock step makes them disagree". PulseDex has both clocks and never compared them: the
     RR INTERVAL is the device's measure of elapsed time between two beats, and the `tsMs` delta is
     the host's. A capture-side resync moves one and not the other.

     This matters because `rmssd`/`sdnn`/`pnn50` read the RR VALUES ONLY and never touch `tsMs`, so
     a clock step is INVISIBLE to them by construction — measured on a planted 7-year seam with
     physiological RR throughout, every one came back byte-identical to the continuous record while
     `coverage` collapsed 100 → 0 beside them. A number computable from broken input, reporting no
     problem (§∅). They are correct about the RR series and wrong about the RECORDING: the window
     no longer describes one continuous stretch of signal, so per the 2026-09-17 ruling a
     DISCONTINUITY refuses while reduced coverage annotates.

     The bound is NOT a new constant. 60000 ms is `ECG_RESYNC_BOUND_MS` = `PPG_RESYNC_BOUND_MS` =
     `MOTION_RESYNC_BOUND_MS`, shared because all these nodes read the same step in the same
     device's several files; the `ppgdex-clock-seam` parity group asserts this one equal to them. */
    const PD_RESYNC_BOUND_MS = 60000;
    /* ⚠️ AND THE DIRECTION OF THE DISAGREEMENT IS WHAT IT PROVES — residue
     `2026-11-06-the-pulsedex-seam-detector-reads-the-cleaned-rr-axis-as-a-device-clock` is about
     this loop, and the premise in that row's own text is corrected here: `tsMs` is the host arrival
     column, never a cumulated interval sum (`parseRRInput` stamps every row through
     `parseTimestamp`). What the loop got wrong is the OTHER clock. An RR interval measures the time
     between two DELIVERED beats, so it does not tick while nothing is delivered: through a BLE
     dropout the host advances and the interval does not, and an absolute disagreement read every
     dropout as a clock step.

     MEASURED on the real corpus (889 Polar `_RR.txt`/`_PPI.txt` files under `uploads/`,
     5 198 132 intervals, 2026-11-06): 45 files carry a forward disagreement over the bound, the
     largest hole 104.6 min inside an 11.9 h night, and the box recorded no decidable clock step on
     either stream (`SEAM-SIDECAR-NODE-COVERAGE-2026-11-06-BRIEF`). All 45 refused whole-record
     sdnn/rmssd/pnn50, against the 2026-09-17 ruling that reduced COVERAGE annotates.

       · host BEHIND the beats (negative, beyond the bound) → a STEP, and it refuses. Non-delivery
         only ever ADDS host time, so nothing physical makes the host clock retreat relative to the
         beats. Delivery re-ordering does, 1.2 s to 2.1 s of it on the real corpus, which is three
         orders under this bound.
       · host AHEAD of the beats (positive, beyond the bound) → a HOLE whose cause this road cannot
         decide. One clock, and `clock-seam.js`'s header states it: a forward step and a dropout of
         the same length are the same column of stamps. It is counted and published, the metrics
         keep their values with `coverage` beside them, and no `clock-seam` is attributed to a cause
         nobody measured (§∅).

     THE ONE HOLE THAT STILL REFUSES is one no single recording can contain. `PD_MAX_HOLE_MS` is the
     top of this node's OWN duration vocabulary — `classifyRecording` calls 20 h and over
     'continuous' — so a hole longer than the longest recording the classifier recognises makes the
     file two recordings rather than one with a gap. It is a shape decision, not a tuned knob, and it
     is the only criterion here with margin on both sides: the corpus's largest real hole sits 11x
     under it, and the suite's planted 7-year jump 3000x over. A coverage floor or a hole-share floor
     would have no margin at all — real nights measure 42.6 % coverage and a 0.498 hole share. */
    const PD_MAX_HOLE_MS = 20 * 3600 * 1000;
    let _seamN = 0,
      _seamMaxMs = 0,
      _gapN = 0,
      _gapMaxMs = 0,
      _gapTotalMs = 0;
    if (examined) {
      for (let i = 0; i + 1 < N; i++) {
        const hostDelta = tsMs[i + 1] - tsMs[i],
          devDelta = a[i];
        if (!isFinite(hostDelta) || !isFinite(devDelta)) continue;
        const disagree = hostDelta - devDelta;
        if (disagree < -PD_RESYNC_BOUND_MS) {
          _seamN++;
          if (-disagree > _seamMaxMs) _seamMaxMs = -disagree;
        } else if (disagree > PD_RESYNC_BOUND_MS) {
          _gapN++;
          _gapTotalMs += disagree;
          if (disagree > _gapMaxMs) _gapMaxMs = disagree;
        }
      }
    }
    /* A hole this long is not reduced coverage, so it refuses — under its OWN name, because the
     instrument cannot say which cause made it. */

    return {
      examined,
      seamN: _seamN,
      seamMaxMs: _seamMaxMs,
      gapN: _gapN,
      gapMaxMs: _gapMaxMs,
      gapTotalMs: _gapTotalMs,
      recordSplit: _gapMaxMs > PD_MAX_HOLE_MS,
      boundMs: PD_RESYNC_BOUND_MS,
      limitMs: PD_MAX_HOLE_MS
    };
  }

  /* ONE VERDICT for both roads. The two instruments are the distribution scan over the stamp column
     and the cross-check above; the sidecar the box hung is the third, and `pdSeamVerdict` reads it.
     `reason` carries the SAME three tokens in the SAME order both roads published before, so a
     consumer that reads one road reads the other. `windowScan` is what `windowAnalysis` consumes,
     and the real scan travels untouched beside it for the export. */
  function pdDropVerdict(a, tsMs, src, opts) {
    opts = opts || {};
    const scan = seamScan(Array.isArray(tsMs) ? tsMs : [], { label: 'pulsedex' });
    const seam = pdSeamVerdict(src, tsMs);
    const cross = pdClockCross(a, tsMs);
    const clockSeam = cross.seamN > 0 || seam.refuses;
    const ectopicRun = !!opts.runRefuses;
    /* 142 F1 — THE FOURTH REFUSAL, LAST IN THE ORDER. The three above describe the record's SHAPE,
       and this one describes its CONTENT: every interval identical, so the variability family is 0
       by construction. It ranks last because a record that is both discontinuous and flat is
       better explained by the discontinuity. The caller measures it, because the caller holds the
       cleaned series. */
    const zeroVariance = !!opts.zeroVariance;
    return {
      scan,
      seam,
      cross,
      clockSeam,
      recordSplit: cross.recordSplit,
      ectopicRun,
      zeroVariance,
      refuses: clockSeam || cross.recordSplit || ectopicRun || zeroVariance,
      /* 179 S3 — WHICH REFUSALS SAY THE RECORD IS NOT ONE CONTINUOUS STRETCH. The owner's ruling
         of 2026-09-17 refuses a DISCONTINUITY and annotates reduced COVERAGE, and the two sides
         fall differently on the window medians: a seam or a split refuses them, while an
         `ectopic-run` drops the windows it touches and PU-4 keeps the median over the rest. The
         judgment is published here, so neither road names a reason of its own. */
      discontinuous: clockSeam || cross.recordSplit,
      reason: clockSeam ? 'clock-seam' : cross.recordSplit ? 'record-discontinuous' : ectopicRun ? 'ectopic-run' : zeroVariance ? 'zero-variance' : null,
      windowScan: _pdSeamScanWith(scan, seam.seamIdx, tsMs),
      /* The export's own view of the distribution scan, from the same body, so the drop road
         publishes what it scanned instead of a scan it never ran. */
      summary: seamSummary(scan)
    };
  }

  /* The line that a generator writes above its rows. The parser reads the mark from this line only,
     never from a file name, so a renamed file keeps it and a real file with that name gets none. */
  const PD_SYNTH_HEADER = '# source: synthetic';
  /* ── IS THE FILE A TABLE, AND WHICH CHARACTER SEPARATES ITS COLUMNS ─────────────────────────────
     Only `;` and tab made a row delimited, so `2026-01-10 22:00:00,800` went to the bare-number road
     and gave the "intervals" 2026, 22 and 800. A file is a table when two or more rows hold a stamp
     beside a separator, or when a label row and the rows below it have the same number of cells.
     `;` and tab come first, so a comma inside a `;` cell stays a decimal comma.
     `split` is null for a file with no table. `why` then names columns that nobody can identify. */
  // A slash date counts too: beside a clock column it was not seen, and the night lost its start time.
  const _PD_STAMP = /(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}\/\d{1,2}\/\d{1,2}|\d{1,2}:\d{2}|^\s*"?\d{12,14}\b)/;
  /* A cell of a data row: digits, or a stamp, and nothing else. A label can hold digits beside its words
     (`Time 2026-01-10`, `10 s mean HR`), so the whole cell must be data. */
  // Only one part of the pattern can take each space, so a long run of spaces costs no time.
  const _PD_DATA_CELL = /^\s*(?:"\s*)?[-+]?\d[\d\s.,:/+-]*(?:T\d[\d.,:+-]*\s*)?(?:(?:Z|[AP]\.?M\.?)\s*)?(?:"\s*)?$/i;
  function _pdSplitSemi(l) {
    return l.split(/[;\t]/);
  }
  function _pdSplitComma(l) {
    /* A comma divides two cells when an even number of quotes stands after it. One walk counts them: a
       search to the end of the line at each comma took seconds on one long line. */
    let after = l.split('"').length - 1,
      from = 0;
    const cells = [];
    for (const m of l.matchAll(/[",]/g)) {
      if (m[0] === '"') after--;
      else if (after % 2 === 0) {
        cells.push(l.slice(from, m.index));
        from = m.index + 1;
      }
    }
    cells.push(l.slice(from));
    for (const [i, c] of cells.entries()) cells[i] = c.trim().replace(/^"(.*)"$/, '$1');
    while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop(); // a comma at the end opens no column
    return cells;
  }
  function _pdTable(nonEmpty) {
    const body = nonEmpty.filter((l) => !/^\uFEFF?\s*#/.test(l));
    const isLabel = (cells) => cells.length >= 2 && cells.every((c) => /[a-z]/i.test(c) && !/^\s*[-+]?\d/.test(c));
    for (const [has, split] of /** @type {[RegExp, (l: string) => string[]][]} */ ([
      [/[;\t]/, _pdSplitSemi],
      [/,/, _pdSplitComma]
    ])) {
      const rows = body.filter((l) => has.test(l));
      const cells = rows.map(split);
      const at = cells.findIndex(isLabel);
      const label = at >= 0 ? cells[at] : null;
      const data = label ? cells.slice(at + 1) : cells;
      const same = label ? data.filter((c) => c.length === label.length).length : 0;
      const stamped = rows.filter((l) => _PD_STAMP.test(l)).length;
      if (split === _pdSplitComma && label && stamped >= 2 && data.filter((c) => c.length > label.length).length * 2 > data.length)
        return { split: null, why: 'the rows hold more cells than the header names, so a comma can be a separator or a decimal comma' };
      if (stamped >= 2 || (same >= 2 && same * 2 > data.length)) return { split: split, why: null };
    }
    if (body.filter((l) => _PD_STAMP.test(l)).length >= 2) return { split: null, why: 'the rows hold a time stamp, and no separator divides the stamp from the interval' };
    /* A plain list has intervals in each place. A column that holds something else (a heart rate, a
       running time, the decimals of a decimal comma) makes the rows records, and no name says of what. */
    const pairs = body.filter((l) => /,/.test(l)).map((l) => _pdSplitComma(l).map(Number));
    /* `800,045` — no interval starts with a 0 and has more digits, so this cell is the decimals of
       the one before it. A file of three-decimal values with no such cell cannot be told apart. */
    if (
      body.some(
        (l) =>
          /,/.test(l) &&
          _pdSplitComma(l)
            .slice(1)
            .some((c) => /^0\d+$/.test(c))
      )
    )
      return { split: null, why: 'a cell such as 045 holds decimals, so the comma is a decimal comma' };
    const k = pairs.length ? pairs[0].length : 0;
    if (pairs.length >= 2 && k >= 2 && pairs.every((c) => c.length === k && c.every(isFinite))) {
      for (let c = 0; c < k; c++) {
        const col = pairs.map((q) => q[c]).filter((v) => v > 0);
        const off = col.filter((v) => v < PD_RR_MIN_MS || v > PD_RR_MAX_MS).length;
        if (off * 2 > col.length) return { split: null, why: 'the rows hold ' + k + ' comma-separated numbers, and column ' + (c + 1) + ' holds no intervals (a comma can also be a decimal comma)' };
      }
    }
    return { split: null, why: null };
  }
  function parseRRInput(raw, opts) {
    opts = opts || {}; // back-compat: callers that pass nothing keep the historical default (DMY)
    const preferDMY = opts.preferDMY !== false; // vendor adapters pass preferDMY:false for MDY firmware (Coospo/Wahoo)
    const lines = raw.split(/\r?\n/);
    const nonEmpty = [];
    const lineNo = []; // the file line of each kept line, so a refusal can name the row
    for (const [i, l] of lines.entries()) {
      if (!l.trim()) continue;
      nonEmpty.push(l);
      lineNo.push(i + 1);
    }
    const synthetic =
      nonEmpty.length > 0 &&
      nonEmpty[0]
        .replace(/^\uFEFF/, '')
        .trim()
        .toLowerCase() === PD_SYNTH_HEADER;
    const table = _pdTable(nonEmpty);
    const split = table.split;
    const vals = [];
    /** @type {number[]} PZ-1 — see `dropPending` below. */
    const removedBefore = [];
    const tsMs = [];
    let t0Ms = null,
      offsetMin = null,
      nStampAbsent = 0,
      stampAbsentLine = null;
    let prevTMs = null,
      dateAnchorMs = null;
    let sourceFormat = 'rr',
      intervalCol = -1,
      blockerCol = -1,
      nBlocked = 0,
      nZeroIn = 0,
      nCellUnread = 0,
      /* PZ-1 — WHERE A REMOVAL SITS. Each entry is the index in `vals` of a kept interval that has
         a dropped member just before it. A drop before the first kept interval opens no pair, so
         it is not listed. */
      dropPending = false,
      colRefused = false,
      nColsSeen = 0,
      nRowsSeen = 0,
      headerLine = null;

    if (split) {
      const rows = nonEmpty.map(split);
      // header = first row whose 2nd field isn't numeric (a label row)
      for (const p of rows) {
        /* A row with one cell of data is no label row, so a blank cell in it does not make it one. The
           exception is a row that names a column (`2026-01-10;HR;RR(ms)`): its words decide. */
        if (p.length >= 2 && (!p.some((c) => _PD_DATA_CELL.test(c)) || _pdNamesColumn(p)) && !isFinite(parseFloat((p[1] || '').replace(',', '.')))) {
          headerLine = p;
          break;
        }
      }
      if (headerLine) {
        intervalCol = _pdIntervalColFromHeader(headerLine);
        if (/pp[\s_\-]*interval|\bppi\b/i.test(headerLine.join(';'))) sourceFormat = 'ppi';
        blockerCol = _pdBlockerColFromHeader(headerLine);
      }
      if (intervalCol < 0) {
        // no usable header → pick by physiological range
        const dataRows = rows.filter((p) => p !== headerLine && p.length >= 2 && isFinite(parseFloat((p[p.length - 1] || '').replace(',', '.'))));
        intervalCol = _pdIntervalColByRange(dataRows, headerLine); // §B1: never pick a [mg]/[dps]/[uV] column
        /* F2 — NO COLUMN QUALIFIED, SO NO COLUMN IS READ. The loop below used to fall back to the
           LAST column here, and published whatever that column held as the beat series. */
        if (intervalCol < 0 && dataRows.length) {
          colRefused = true;
          nRowsSeen = dataRows.length;
          for (const r of dataRows) nColsSeen = Math.max(nColsSeen, r.length);
        }
      }

      /* WHICH COLUMN HOLDS THE STAMP — the first, unless another one does. The first was read always, so
         a file with the interval before the stamp lost its start time with no word. A date and a clock
         in two columns side by side are one stamp. */
      const _data = rows.filter((p) => p !== headerLine && p.length >= 2);
      let stampCol = 0;
      for (let c = 0; c < (_data.length ? _data[0].length : 0); c++) {
        if (c !== intervalCol && _data.filter((p) => _PD_STAMP.test(p[c] || '')).length * 2 > _data.length) {
          stampCol = c;
          break;
        }
      }
      const stampOf = (/** @type {string[]} */ p) => {
        const a = (p[stampCol] || '').trim(),
          b = (p[stampCol + 1] || '').trim();
        return stampCol + 1 !== intervalCol && !/:/.test(a) && /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(a) && /^\d{1,2}:\d{2}/.test(b) ? a + ' ' + b : a;
      };

      // CLOCK CONTRACT §3 — resolve the file's date order ONCE, before parsing any row (mirror of
      // oxydex-dsp.js). A row whose day-component > 12 PROVES the order and locks it for the whole file;
      // otherwise honor the caller's preferDMY. Deciding per-row would let an ambiguous MDY file be read
      // DMY (06/05 → May 6 instead of Jun 5), and could flip order mid-file — running the clock backward.
      const _stamps = [];
      for (const parts of rows) {
        if (parts === headerLine) continue;
        if (parts.length < 2) continue;
        _stamps.push(stampOf(parts));
      }
      const _order = DexClock.resolveDMY(_stamps, preferDMY);
      // §1.1 — pass the contradiction through so the ambiguous slash shapes refuse instead of guessing
      const _tsOpts = { preferDMY: _order.dmy, dmyLocked: _order.locked, dmyContradictory: _order.contradictory === true };

      const labelAt = headerLine ? rows.indexOf(headerLine) : -1;
      for (const [ri, parts] of rows.entries()) {
        if (parts === headerLine) continue;
        if (parts.length < 2) {
          if (ri < labelAt) continue; // a title line above the label row, such as `Start 22:00:00`
          /* A BLANK LAST CELL LEAVES ONE CELL. `2026-01-10 22:00:03,` lost its beat here with no count,
             and RMSSD joined the beats on each side. A comment, or a line with no separator and no
             stamp, is not a row of the table. */
          const l = nonEmpty[ri];
          if (!/^\uFEFF?\s*#/.test(l) && (/[;,\t]/.test(l) || _PD_STAMP.test(l))) {
            nCellUnread++;
            if (vals.length) dropPending = true;
          }
          continue;
        }
        /* A row too short to hold the interval column has no interval cell. It counts as unread;
           its last field (often the stamp) is never read in its place. After a refused column pick
           `intervalCol` is -1, so no row gives a value. */
        const v = intervalCol >= 0 && intervalCol < parts.length ? parseFloat((parts[intervalCol] || '').replace(',', '.').trim()) : NaN;
        if (!isFinite(v)) {
          nCellUnread++; // leftover header / label rows fall out here, and so does a blank interval cell
          if (vals.length) dropPending = true;
          continue;
        }
        /* 169 F2 — A 0 ms INTERVAL IS ABSENCE, NOT A BEAT, and the parser is the first place that
           can say so. The cell held a number, so the guard above passed it, and a strap loss writes
           long runs of them. The count leaves with the parse result, so a consumer reads the beats
           the device DELIVERED and still sees how many rows said nothing. A negative interval takes
           the same road: it conserves no time, so it is no gap between two beats. */
        if (v <= 0) {
          nZeroIn++;
          if (vals.length) dropPending = true;
          continue;
        }
        // The device says this interval is not valid — see _pdBlockerColFromHeader. Counted, not
        // silently discarded: a night where a third of the beats were blocked is a different night
        // from one where none were, and a caller that cannot see the difference cannot say so.
        if (blockerCol >= 0 && blockerCol < parts.length && parseFloat((parts[blockerCol] || '').replace(',', '.').trim()) > 0) {
          nBlocked++;
          if (vals.length) dropPending = true;
          continue;
        }
        if (dropPending) {
          removedBefore.push(vals.length);
          dropPending = false;
        }
        vals.push(v);
        const ts = stampOf(parts);
        const p = parseTimestamp(ts, { dateAnchorMs, prevTMs, preferDMY: _tsOpts.preferDMY, dmyLocked: _tsOpts.dmyLocked, dmyContradictory: _tsOpts.dmyContradictory }); // floating wall-clock
        if (p) {
          tsMs.push(p.tMs);
          prevTMs = p.tMs;
          if (dateAnchorMs == null) {
            const d = new Date(p.tMs);
            dateAnchorMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
          }
          if (t0Ms === null) {
            t0Ms = p.tMs;
            offsetMin = p.offsetMin;
          } // anchor + capture zone (Polar RR is zoned ISO)
        } else {
          /* A1 — ONE UNREADABLE STAMP IS ONE UNTIMED BEAT, NOT A FILE WITH NO CLOCK. The row keeps
             its interval and holds NaN on the axis; the count and the first file line say where. */
          tsMs.push(NaN); // missing stamp → NaN, NEVER fabricate now()
          nStampAbsent++;
          if (stampAbsentLine === null) stampAbsentLine = lineNo[ri];
        }
      }
    }

    /* ∅ — THE BARE-NUMBER ROAD IS FOR A FILE THAT HOLDS NUMBERS AND NOTHING ELSE. It ran whenever the
       delimited block gave no value, so a delimited file whose interval column was blank on every
       row was read a second time as free text: each stamp `2026-11-01 22:00:10` became the six
       "intervals" 2026, -11, -1, 22, 0, 10. The year sits inside the 250–3000 ms band, so the usable
       count equalled the ROW count and ten rows passed as a beat series. A delimited file now never
       takes this road. It keeps its empty series, and the reason below says why. */
    if (!split && !table.why) {
      // fallback: scrape bare RR numbers (no timestamps)
      const m = raw.match(/-?\d+(\.\d+)?/g);
      if (m)
        m.forEach((s) => {
          // 169 F2 — the same rule on this road: the all-zero onboard `_HR.txt` shape places no beat.
          const _v = Number(s);
          if (_v <= 0) {
            nZeroIn++;
            if (vals.length) dropPending = true;
          } else {
            if (dropPending) {
              removedBefore.push(vals.length);
              dropPending = false;
            }
            vals.push(_v);
          }
        });
    }
    /* The axis stands when at least one stamp parsed. `pdComputeResult` already reads a NaN stamp
       as an untimed beat (PU-2), so the parser no longer throws the whole axis away for one. */
    const tsValid = !!(tsMs.length === vals.length && tsMs.length > nStampAbsent);
    // §3 ingest honesty: a device onboard stream that logged no usable beats
    // (header-only PPI, all-zero HR/PPI) must surface explicitly — never a
    // silently-empty or fabricated analysis. Count physiological RR/PPI intervals.
    let nUsable = 0;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (isFinite(v) && v >= 250 && v <= 3000) nUsable++;
    }

    /* ── §B1 · INTERVAL-LIKENESS: intervals must CONSERVE TIME ────────────────────────────────────
     The range check above asks "is each value the size of a beat?" — which an accelerometer's
     gravity rail (~973 mg) passes trivially. It never asks the question that DEFINES an interval
     series: RR intervals are the gaps BETWEEN beats, so they must sum to the elapsed recording
     time. That is a conservation law, not a heuristic — and unlike a variability floor it cannot
     reject a genuinely flat recording (a sick heart's RR still sums to the elapsed time, which is
     exactly why the "SDNN 9.5 ms is impossible" framing would have been the wrong test: the Verity
     ACC's SDNN is 69.5 ms, sitting comfortably inside the real-RR range).

     Measured on the real corpus: every one of 19 real RR/PPI recordings conserves time to within
     1 % (ratio 1.00–1.01). The H10 accelerometer read as RR claims 24.6× the elapsed time; the
     Verity accelerometer 15.6×. We reject above 2.0 — a 15× margin below the nearest offender, and
     it can only ever fire on the IMPOSSIBLE side: dropped beats and paused recordings make the sum
     SMALLER than the span, never larger, so a gappy-but-genuine file cannot trip it. */
    let timeRatio = null;
    if (tsValid && tsMs.length - nStampAbsent >= 10) {
      // the span runs between the first and the last stamp that parsed, and so does the sum
      let iA = 0,
        iB = tsMs.length - 1;
      for (; iA < iB; iA++) if (isFinite(tsMs[iA])) break;
      for (; iB > iA; iB--) if (isFinite(tsMs[iB])) break;
      const spanMs = tsMs[iB] - tsMs[iA];
      if (isFinite(spanMs) && spanMs > 0) {
        let sumMs = 0;
        for (let i = iA; i <= iB; i++) {
          const v = vals[i];
          if (isFinite(v) && v >= 250 && v <= 3000) sumMs += v;
        }
        timeRatio = sumMs / spanMs;
      }
    }
    const timeImplausible = timeRatio != null && timeRatio > PD_MAX_TIME_RATIO;
    if (timeImplausible) nUsable = 0; // not an interval series at all — nothing here is a beat

    const usable = nUsable >= 10;
    let reason = null;
    if (timeImplausible)
      reason =
        'the selected column does not behave like an interval series: its values sum to ' +
        /** @type {number} */ (timeRatio).toFixed(1) +
        "× the recording's elapsed time (intervals must SUM to the time they span). " +
        'This is what a non-beat sensor channel (e.g. an accelerometer axis in mg) looks like when read as RR — set aside, never guessed';
    else if (colRefused)
      reason =
        'rr-column-unidentified — no header names the interval column, and none of the ' +
        nColsSeen +
        ' columns qualifies as one (each declares a foreign unit, or holds no median inside ' +
        PD_RR_MIN_MS +
        '–' +
        PD_RR_MAX_MS +
        ' ms) over the ' +
        nRowsSeen +
        ' rows; the last column is not read in its place, and no beat series is built';
    else if (table.why) reason = 'rr-columns-unidentified — ' + table.why + '; no number is read as an interval, and no beat series is built';
    else if (!vals.length && nZeroIn > 0)
      /* 169 F2 — the all-zero device stream, which used to read as "outside the physiological
         range" while its zeros sat in `vals` as members. The zeros are gone, so the count has to
         carry the explanation the series no longer can. */
      reason = 'all ' + nZeroIn + ' intervals are 0 ms or less — a 0 ms interval is absence, not a beat (e.g. an all-zero HR/PPI stream); no beat series is built';
    else if (!vals.length && headerLine && intervalCol >= 0 && nBlocked === 0)
      /* Two delimited rows at least reached the loop, and each one either gave a value, was blocked
         by the device, or had an unreadable cell. No value and no blocked row leaves the third. */
      reason = 'rr-column-empty — the header names the interval column, and none of the ' + nCellUnread + ' rows holds a readable value in it; no beat series is built';
    else if (!vals.length) reason = headerLine || split ? 'columns present but no interval rows — the device logged no usable beats' : 'no numeric intervals found in the file';
    else if (nUsable === 0) reason = 'all ' + vals.length + ' values are outside the physiological range (e.g. an all-zero HR/PPI stream) — the device logged no usable beats';
    else if (!usable) reason = 'only ' + nUsable + ' usable interval' + (nUsable === 1 ? '' : 's') + ' found (need ≥10)';
    const _pdParsed = {
      vals,
      t0Ms: tsValid ? t0Ms : null,
      offsetMin: tsValid ? offsetMin : null,
      tsMs: tsValid ? tsMs : null,
      sourceFormat,
      /* Present only when the first line states it, so a real file keeps its result object. */
      ...(synthetic ? { synthetic: true } : {}),
      intervalCol,
      nRaw: vals.length,
      nUsable: nUsable,
      usable: usable,
      reason: reason,
      timeRatio: timeRatio,
      // Intervals the DEVICE flagged invalid and this parser dropped (PPI only; always 0 for an RR
      // file, which has no such column). Additive — nothing existing reads it. Surfaced because the
      // count IS the quality signal: 2.76 % on a real sleeping night, far higher awake, and a
      // consumer that cannot see it cannot tell a still night from one spent tossing.
      nBlocked: nBlocked,
      /* F1 — `nBlocked 0` IS A MEASURED ZERO ONLY WHEN A BLOCKER COLUMN WAS READ. A headerless PPI
         file names no column, so the veto never runs; this flag says so beside the count. */
      blockerColumnAbsent: blockerCol < 0,
      /* A2 — the rows whose interval cell held no number, counted beside `nRaw`. null when no
         delimited row was read (the bare-number road, a refused column pick): nothing counted. */
      nCellUnread: split && !colRefused ? nCellUnread : null,
      /* A1 — kept rows whose stamp did not parse, and the file line of the first one. null on the
         bare-number road, which has no stamp column to be absent. */
      nStampAbsent: split ? nStampAbsent : null,
      stampAbsentLine: stampAbsentLine,
      /* 169 F2 — intervals the writer wrote as 0 ms or less, which this parser dropped. Additive,
         and it reads 0 on a clean file, because the loop ran over every row. */
      nZeroIn: nZeroIn,
      /* PZ-1 — the kept indices with a removed member just before each. A pair across one is a
         seam, so `rmssd`, `pnn50` and `sdsd` skip it. Empty on a file with no removal. */
      removedBefore: removedBefore
    };
    /* `opts.seamsText` is the clock-seam sidecar's BYTES, or an already-parsed sidecar. LAST and
       OPTIONAL, so every existing caller keeps its object exactly; a stream with no sidecar leaves
       `_seamsSidecar` absent and `_pdSeamState` reads that as UNKNOWN, never zero (§∅). */
    return attachPdSeams(_pdParsed, opts.seamsText);
  }

  // ─── ARRAY HELPERS (stack-safe on huge 24/7 files; spread overflows ~125k) ───
  function arrMin(a) {
    let m = Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i];
    return m;
  }
  function arrMax(a) {
    let m = -Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
    return m;
  }
  // ∅ an empty input has no median — `null`, never a 0 that the next caller reads as a measured one.
  function medianOf(a) {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  // ─── ARTIFACT CORRECTION ─────────────────────────────────────────────────────
  // Flag beats outside physiology (300–2200ms) or deviating >20% from a local
  // 11-beat median; replace with that median so timing stays aligned for windowing.
  /* Physiologic RR bounds. Named once because the window filter and the artifact test below MUST
     agree: if the median could be drawn from values the test rejects, the correction hands back a
     beat the function itself considers an artifact. */
  const RR_MIN = 300,
    RR_MAX = 2200;
  /* The half-width of the local median pool, and the pool's own width in beats. Named because the
     REFUSAL below is a statement about this pool: a beat's pool is the 2*ART_W neighbours around it,
     so a flag run of ART_MED_WIN beats leaves the centre beat no clean neighbour at all. The cleaner
     then replaces each beat of the run with the run's OWN median, and the replacement carries the
     ectopy it was meant to remove. The number and the rule it governs stay in one place. */
  const ART_W = 5,
    ART_MED_WIN = 2 * ART_W + 1;
  /* PLB-1 · the stated multiple of the record median above which an interval is counted as holding
     a beat the device did not write. 1.5 is below two median beats and well above the 20 % local
     deviation the cleaner tests, so a bridge of two beats is counted and an ordinary fast-slow
     swing is not. Named once: the census is the only reader. */
  const PD_LONG_MULT = 1.5;
  /* THE JUMP LIMIT of the 20 % test, chosen on nsrdb, mitdb and made-up records, then held once
     against slpdb by a stamped read (PASS). The limit is PD_JUMP_SCALE times the quartile deviation
     of the quiet beat-to-beat differences, over PD_JUMP_QUIET of them, and never above PD_JUMP_CAP
     of the local median. A difference is quiet when neither of its two intervals fails the old rule.
     A strong swing in a short record leaves too few quiet differences. The scale then comes from all
     differences between two intervals in range, and from PD_JUMP_MIN of them at least (PDJ-1). */
  const PD_JUMP_SCALE = 7,
    PD_JUMP_QUIET = 91,
    PD_JUMP_MIN = 30,
    PD_JUMP_CAP = 0.4;
  /** Linear percentile of a sorted array, as numpy's default. @param {Float64Array} w @param {number} p */
  const _pdPct = (w, p) => {
    const x = p * (w.length - 1),
      lo = Math.floor(x),
      hi = Math.ceil(x);
    return w[lo] + (w[hi] - w[lo]) * (x - lo);
  };
  /** The per-beat jump limit. `d[i]` is vals[i] − vals[i−1], with d[0] = d[n] = 0. Null with fewer than
   *  PD_JUMP_MIN differences in range: the caller then keeps the old rule.
   *  @param {number[]} v @param {Uint8Array} f old flags @param {Float64Array} m local medians
   *  @param {Uint8Array} hard 1 where the interval is out of range
   *  @returns {{d:Float64Array, th:Float64Array}|null} */
  function _pdJumpLimit(v, f, m, hard) {
    const n = v.length,
      d = new Float64Array(n + 1);
    let g = [];
    for (let i = 1; i < n; i++) d[i] = v[i] - v[i - 1];
    for (let i = 0; i < n; i++) if (!f[i] && !(i > 0 && f[i - 1]) && isFinite(d[i])) g.push(i);
    if (g.length < PD_JUMP_QUIET) {
      g = [];
      for (let i = 1; i < n; i++) if (!hard[i] && !hard[i - 1] && isFinite(d[i])) g.push(i);
      if (g.length < PD_JUMP_MIN) return null;
    }
    const L = g.length;
    const H = Math.min(PD_JUMP_QUIET >> 1, L - 1), // the reflection below needs H < L
      w = new Float64Array(2 * H + 1),
      q = new Float64Array(L);
    for (let j = 0; j < L; j++) {
      for (let k = -H; k <= H; k++) {
        let p = j + k;
        if (p < 0) p = -p;
        else if (p >= L) p = 2 * (L - 1) - p;
        w[k + H] = d[g[p]];
      }
      w.sort();
      q[j] = (_pdPct(w, 0.75) - _pdPct(w, 0.25)) / 2;
    }
    const th = new Float64Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) {
      let s;
      if (i <= g[0]) s = q[0];
      else if (i >= g[L - 1]) s = q[L - 1];
      else {
        while (g[j + 1] <= i) j++;
        s = q[j] + ((q[j + 1] - q[j]) * (i - g[j])) / (g[j + 1] - g[j]);
      }
      th[i] = Math.min(PD_JUMP_SCALE * s, PD_JUMP_CAP * m[i]);
    }
    return { d, th };
  }
  /** PLB-1 · the long-interval census. Reads the PRE-clean intervals and the record's own median.
   *  Every field is `null` when the record carried no positive interval to take a median of (§∅);
   *  `n: 0` over a measured median is a measurement, because the loop ran over every interval.
   *  @param {number[]} vals
   *  @returns {{mult:number, medianMs:number|null, n:number|null, excessSec:number|null, maxSec:number|null, pct:number|null}} */
  function _pdLongBeats(vals) {
    const src = [];
    const arr = Array.isArray(vals) ? vals : [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v === 'number' && isFinite(v) && v > 0) src.push(v);
    }
    if (!src.length) return { mult: PD_LONG_MULT, medianMs: null, n: null, excessSec: null, maxSec: null, pct: null };
    const med = medianOf(src);
    const bound = med * PD_LONG_MULT;
    let n = 0,
      excessMs = 0,
      maxMs = 0;
    for (let i = 0; i < src.length; i++) {
      if (src[i] < bound) continue;
      n++;
      excessMs += src[i] - med;
      if (src[i] > maxMs) maxMs = src[i];
    }
    return {
      mult: PD_LONG_MULT,
      medianMs: Math.round(med),
      n,
      excessSec: +(excessMs / 1000).toFixed(1),
      /* the LONGEST single interval, which is the hole length a reader asks for. 0 when none was
         counted, and that 0 is measured. */
      maxSec: +(maxMs / 1000).toFixed(1),
      pct: +((n / src.length) * 100).toFixed(2)
    };
  }
  function artifactClean(vals) {
    const n = vals.length,
      out = vals.slice(),
      flags = new Uint8Array(n),
      oldFlags = new Uint8Array(n),
      hard = new Uint8Array(n),
      meds = new Float64Array(n),
      W = ART_W;
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - W),
        hi = Math.min(n, i + W + 1),
        seg = [];
      /* DEEP-AUDIT-II §3.3 — the local median must not be drawn from the artifacts it is correcting.
         This pushed the RAW `vals[j]`, so a cluster of artifacts (ectopy runs, a dropout burst — the
         normal way artifacts arrive, not the exceptional way) contaminated the very median used to
         replace them. Measured at rMSSD +58 %, and in the direction that reads HEALTHIER, which is
         why it never looked wrong. It also let the replacement land OUTSIDE [RR_MIN, RR_MAX]: a beat
         "corrected" to a value the next line would itself flag as an artifact.
         Restricting the window to physiologically plausible neighbours fixes both — the median is
         clean, and being drawn only from in-range values it is in range by construction. */
      for (let j = lo; j < hi; j++) if (j !== i && vals[j] >= RR_MIN && vals[j] <= RR_MAX) seg.push(vals[j]);
      seg.sort((x, y) => x - y);
      const med = seg[seg.length >> 1] || vals[i];
      const dev = med ? Math.abs(vals[i] - med) / med : 0;
      meds[i] = med;
      hard[i] = vals[i] < RR_MIN || vals[i] > RR_MAX ? 1 : 0;
      oldFlags[i] = hard[i] || dev > 0.2 ? 1 : 0;
    }
    /* THE 20 % TEST REPLACES A BEAT ONLY BESIDE A SUDDEN JUMP (the stamped one read of slpdb, PASS;
       Kestrel #18023, #18025). A person with strong rhythm changes moves 20 % from the local median in
       a smooth swing, and the old rule replaced those real beats. `_pdJumpLimit` takes the jump limit
       from the record's own quiet differences. An interval out of range is replaced as before. With
       fewer than PD_JUMP_MIN differences in range the old rule applies. The RUN census below still reads `oldFlags`, so
       a refusal of the old rule stays a refusal. */
    const _jl = _pdJumpLimit(vals, oldFlags, meds, hard);
    for (let i = 0; i < n; i++) {
      if (!oldFlags[i]) continue;
      if (!hard[i] && _jl && Math.max(Math.abs(_jl.d[i]), Math.abs(_jl.d[i + 1])) <= _jl.th[i]) continue;
      flags[i] = 1;
      out[i] = meds[i];
    }
    let nArt = 0;
    for (let i = 0; i < n; i++) nArt += flags[i];
    /* PZ-1 (Tern batch 207, 257 I1 and F1) — A FLAG IS NOT ALWAYS A CHANGE. With no in-range
       neighbour the median falls back to the beat itself, so the cleaner flags the beat and leaves
       its value. `nArt` keeps the flagged count; `nReplaced` counts the beats whose value moved.
       `correctedMs` sums the values the cleaner wrote, which is the share of the beat sum, and so
       of `coverage`, that the cleaner made and the device did not measure. */
    let nReplaced = 0,
      correctedMs = 0;
    for (let i = 0; i < n; i++) {
      if (!flags[i]) continue;
      if (out[i] !== vals[i]) nReplaced++;
      correctedMs += out[i];
    }
    /* 142 F2 — HOW MUCH TIME THE CORRECTION TOOK OUT, read from the PRE-CLEAN intervals. A 36 s
       strap hole arrives as ONE interval of 36 000 ms. It fails the [RR_MIN, RR_MAX] test, so the
       line above replaces it with the ~800 ms local median, and `nArt` then reports it as 1 beat of
       several hundred — 0.3 % corrected, with 36 s of the record gone. The count cannot say that,
       because a hole is one member however long it is. `repairedSec` sums the raw span of every
       flagged beat, and `repairedMaxSec` names the longest single one, which IS the hole length a
       reader asks for. Both read `vals`, never `out`, so the replacement cannot hide the hole. */
    let repairedMs = 0,
      repairedMaxMs = 0;
    for (let i = 0; i < n; i++) {
      if (!flags[i]) continue;
      const _raw = typeof vals[i] === 'number' && isFinite(vals[i]) && vals[i] > 0 ? vals[i] : 0;
      repairedMs += _raw;
      if (_raw > repairedMaxMs) repairedMaxMs = _raw;
    }
    /* THE LONGEST RUN, measured here because this is where the flags are made (Tern batch 57 B1).
       A run of in-range ectopic beats passes the [RR_MIN, RR_MAX] filter, so it enters the pool of
       the very beats it contaminates. Both roads read `runRefuses` rather than deriving a second
       threshold from `runMax`: one rule, one place. */
    let runMax = 0,
      run = 0;
    /* …AND WHERE EACH REFUSING RUN SITS (Tern #11556, PU-4). `runRefuses` says the record holds one;
       `windowAnalysis` needs to know WHICH beats, to drop the windows over them. A run enters the
       list on the same test as `runRefuses` — `ART_MED_WIN`, no second constant — so a shorter run,
       which the cleaner corrects from clean neighbours, is never listed. `i0`..`i1` are inclusive
       beat indices into `clean`. */
    const refusedRuns = [];
    for (let i = 0; i < n; i++) {
      run = oldFlags[i] ? run + 1 : 0;
      if (run > runMax) runMax = run;
      if (run >= ART_MED_WIN && (i + 1 === n || !oldFlags[i + 1])) refusedRuns.push({ i0: i - run + 1, i1: i, beats: run });
    }
    /* PLB-1 (Tern batch 253, F1) — THE INTERVALS A DROPPED BEAT MADE LONG, COUNTED AGAINST THE
       RECORD'S OWN MEDIAN. The local pool above is 11 beats wide, so a run of `ART_MED_WIN` or more
       bridged intervals SETS its own median: the deviation test then passes and only the two edges
       of a strap loss are flagged. Measured on 40 bridged intervals: `coverage 100`, rMSSD +32.9 %,
       SDNN +134.5 % and `hrvReason null` — nothing in the record said a beat was missing.
       The census is a TRIPWIRE and refuses nothing (the 2026-09-17 ruling: a dropout inside one
       continuous recording is reduced coverage, which annotates). It reads the RECORD median, which
       a local run cannot move, and it reads `vals`, never `out`, so the replacement cannot hide the
       interval. `mult` travels so a reader sees which bound judged each interval. */
    const _long = _pdLongBeats(vals);
    return {
      clean: out,
      flags,
      nArt,
      longBeats: _long,
      pct: +((nArt / n) * 100).toFixed(2),
      nReplaced,
      replacedPct: +((nReplaced / n) * 100).toFixed(2),
      correctedSec: +(correctedMs / 1000).toFixed(1),
      /* 142 F2 · seconds, measured over every flagged beat. A clean record reads 0, and that 0 is
         measured: the loop ran over every beat. */
      repairedSec: +(repairedMs / 1000).toFixed(1),
      repairedMaxSec: +(repairedMaxMs / 1000).toFixed(1),
      runMax,
      medWinBeats: ART_MED_WIN,
      runRefuses: runMax >= ART_MED_WIN,
      refusedRuns
    };
  }

  /* 142 F1 — IDENTICAL NEIGHBOURS, COUNTED BY RUN LENGTH. A run of identical intervals passes
     `artifactClean` untouched: each beat IS the local median, so the deviation is 0 and the flag
     never sets. An 8 h night of one repeated value then published rMSSD 0, SDNN 0 and no reason at
     all — three numbers that describe a writer, not a heart.
     The detector is a RUN-LENGTH test against the stream's own members, never a value-keyed one
     (§∅): a single repeated pair is ordinary at millisecond resolution, so only a run of
     `PD_FLAT_MIN_RUN` or more is counted, and the count travels as a tripwire with no floor. The
     refusal it feeds is the separate, stronger statement below — a sample variance of exactly 0
     over the whole record. */
  const PD_FLAT_MIN_RUN = 4;
  /** @param {number[]} vals @returns {{minRun:number,maxRun:number,nRuns:number,beats:number,pct:number|null}} */
  function _pdFlatRunStats(vals) {
    const n = Array.isArray(vals) ? vals.length : 0;
    if (!n) return { minRun: PD_FLAT_MIN_RUN, maxRun: 0, nRuns: 0, beats: 0, pct: null };
    let maxRun = 1,
      nRuns = 0,
      beats = 0,
      run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && vals[i] === vals[i - 1]) {
        run++;
        continue;
      }
      if (run > maxRun) maxRun = run;
      if (run >= PD_FLAT_MIN_RUN) {
        nRuns++;
        beats += run;
      }
      run = 1;
    }
    return { minRun: PD_FLAT_MIN_RUN, maxRun, nRuns, beats, pct: +((beats / n) * 100).toFixed(2) };
  }

  /* 142 F1 — THE REFUSAL ITSELF: a sample variance of exactly 0. Every interval is the same number,
     so rMSSD, SDNN and pNN50 are 0 by construction and none of them measured a heart. A record of
     one beat has no sample variance to read, so it is not this refusal either. */
  function _pdZeroVariance(vals) {
    const n = Array.isArray(vals) ? vals.length : 0;
    if (n < 2) return false;
    for (let i = 1; i < n; i++) if (vals[i] !== vals[0]) return false;
    return true;
  }

  /* THE STRETCH THAT DFA, SAMPLE ENTROPY AND THE BAEVSKY SI READ, AND WHETHER IT ANSWERS (PR-3).
     `isWindow` says that `seg` is one published 5-min window. Such a window survives the refusal of its
     record. A CONSTANT stretch does not survive: SampEn is 0, AMo50 100 and MxDMn 0 by construction,
     and SampEn 0 took a "Concern" grade. The test reads the stretch and not the reason token, because
     a constant record with a seam says `clock-seam` first.
     `drop` is the record's verdict, and `cut` says that the record lost its ectopic runs. */
  function pdRepVerdict(seg, isWindow, drop, cut) {
    const flat = _pdZeroVariance(seg);
    const refused = flat || ((drop.refuses || !!cut) && !isWindow);
    return {
      survives: !!isWindow && !flat,
      refused,
      geoRefused: flat || (drop.refuses && !isWindow),
      reason: refused ? (flat ? 'zero-variance' : drop.reason || 'ectopic-run') : null
    };
  }

  // Beat times (seconds): real wall-clock if present, else cumulative RR.
  // A stamp span under this share of the beat sum measures no envelope (see `spanReason`).
  const PD_SPAN_MIN_SHARE = 0.5;

  function beatTimes(a, tsEpoch) {
    const t = new Array(a.length);
    if (tsEpoch && tsEpoch.length === a.length && isFinite(tsEpoch[0])) {
      const t0 = tsEpoch[0];
      for (let i = 0; i < a.length; i++) t[i] = (tsEpoch[i] - t0) / 1000;
    } else {
      let acc = 0;
      for (let i = 0; i < a.length; i++) {
        t[i] = acc / 1000;
        acc += a[i];
      }
    }
    return t;
  }

  // ─── RECORDING-TYPE CLASSIFIER (feature-based, overridable) ──────────────────
  const MODE_LABEL = { morning: '🌅 Morning spot', exercise: '🏃 Exercise', overnight: '🌙 Overnight', continuous: '🕓 24/7 Continuous', spot: '⏱ Spot reading' };
  function classifyRecording(a, t0Ms, durSec) {
    const n = a.length,
      hr = 60000 / mean(a),
      durMin = durSec / 60;
    const hour = t0Ms != null && isFinite(t0Ms) ? new Date(t0Ms).getUTCHours() : null;
    // The reason names the hour AND the minute of the first beat. The hour alone sets the class.
    const clock = hour == null ? null : String(hour).padStart(2, '0') + ':' + String(new Date(t0Ms).getUTCMinutes()).padStart(2, '0');
    const k = Math.max(1, Math.floor(n * 0.2));
    const rising = 60000 / mean(a.slice(-k)) - 60000 / mean(a.slice(0, k)); // HR drift last-fifth vs first-fifth
    let mode, why;
    if (durMin >= 20 * 60) {
      mode = 'continuous';
      why = (durMin / 60).toFixed(1) + ' h continuous record';
    } else if (durMin >= 90) {
      mode = 'overnight';
      why = (durMin / 60).toFixed(1) + ' h' + (clock != null ? ' from ' + clock : '');
    } else if (hr >= 100 || rising > 15) {
      mode = 'exercise';
      why = 'mean HR ' + hr.toFixed(0) + ' bpm' + (rising > 15 ? ', HR rising ' + rising.toFixed(0) : '');
    } else if (durMin <= 8 && hour != null && hour < 11) {
      /* ∅ — `morning` NAMES A TIME OF DAY, so it needs one. A record with no stamp has a null hour,
         and the old `hour == null ||` arm read that absence as a licence: 400 bare intervals
         published `🌅 Morning spot` beside a null start. An absent hour now falls to `spot`. */
      mode = 'morning';
      why = durMin.toFixed(1) + ' min' + (clock != null ? ' at ' + clock : '') + ' spot';
    } else {
      mode = 'spot';
      why = durMin.toFixed(1) + ' min reading';
    }
    return { mode, why, durMin: +durMin.toFixed(1), hour, rising: +rising.toFixed(1) };
  }

  // ─── WINDOWED ANALYSIS (overnight / long recordings) ─────────────────────────
  // 5-min time windows → per-window short-term metrics. Aggregate with median+IQR.
  /* `opts.scan` + `opts.t0Ms` arm the clock-seam tripwire (§U3). They are LAST and OPTIONAL, so every
     existing caller keeps its numbers: without a scan the loop below is the one it always was. */
  function windowAnalysis(a, t, winSec, opts) {
    const N = a.length;
    let i = 0;
    /* §∅ PU-2 — A BEAT WITH NO CLOCK MUST NOT END THE GRID. `t[i]` is non-finite for a beat whose
       stamp was absent (`beatTimes` carries the NaN through, and `:1800` documents the shape), and
       `NaN < w1` is FALSE. The old test therefore left `i` on that beat for every remaining window:
       the grid ran on to `tEnd` with empty segments, and the epoch median below described only the
       part of the night before the absent stamp. Measured by Tern on an 8 h night of 28 800 stamps
       with ONE absent member at beat 14 400: 44 windows instead of 87, and `lnRMSSD` 2.067 → -0.357,
       beside a whole-record `rmssd` that never moved. Both numbers then shipped in one export.
       The remedy keeps the beat in the RECORD and drops it from the AXIS only, which is the owner's
       2026-09-17 ruling: the stream is continuous, so reduced coverage annotates. The beat STAYS in
       the window the loop is filling, and `nUntimed` counts it. Dropping its interval instead would
       pair its two neighbours in `rmssd`, which is a successive difference between beats that were
       never successive — the absent member is a hole in the CLOCK column, not in the RR stream, and
       every interval around it was measured. The cost is that the beat's window is decided by the
       loop position rather than by a stamp, which is a one-beat ambiguity at a grid edge and never a
       statistic drawn from beats that did not follow each other. */
    let tEnd = null;
    for (let k = N - 1; k >= 0; k--) {
      if (isFinite(t[k])) {
        tEnd = t[k];
        break;
      }
    }
    const wins = [],
      segs = [],
      segBrks = [], // MET-8c — the removal mask of each window in `segs`, index for index
      seamWins = [],
      shortWins = [],
      runWins = [];
    const _runs = opts && Array.isArray(opts.runs) && opts.runs.length ? opts.runs : null;
    /* 169 F1 — THE CLEANER'S FLAG COLUMN, so each row can say what share of its own beats the
       cleaner replaced. `a` is the CLEAN series, so `flags` indexes it one for one. It is optional
       and LAST in `opts`, so a caller that hands none gets `null` on the rows rather than a 0 that
       would read as a clean window (§∅). */
    const _flags = opts && opts.flags && opts.flags.length === N ? opts.flags : null;
    // PZ-1 — the removal mask over `a`, so a window skips the pairs that straddle a removed member.
    const _brk = opts && opts.brk && opts.brk.length === N ? opts.brk : null;
    /* Residue row 2026-12-20-pulsedex-sdsd-high-with-many-premature-beats — the RMSSD and pNN50 of a
       window also skip each difference beside a premature beat, as the whole record does. `segBrks`
       keeps `_brk`, so the symbolic dynamics of a window read the same pairs as before. */
    const _brkD = opts && opts.brkD && opts.brkD.length === N ? opts.brkD : _brk;
    let nUntimed = 0;
    /* NO FINITE STAMP AT ALL is not a grid with zero windows — it is a grid the node could not place.
       It reports every beat as untimed rather than an empty `wins` a reader would read as "measured". */
    if (tEnd == null) return { wins, segs, segBrks, seamWins, shortWins, runWins, nUntimed: N };
    const _scan = opts && opts.scan && opts.scan.ok && opts.scan.seams && opts.scan.seams.length ? opts.scan : null;
    const _t0 = opts && opts.t0Ms != null && isFinite(opts.t0Ms) ? +opts.t0Ms : null;
    for (let w0 = 0; w0 <= tEnd; w0 += winSec) {
      const w1 = w0 + winSec,
        seg = [],
        _i0 = i;
      while (i < N && (!isFinite(t[i]) || t[i] < w1)) {
        if (!isFinite(t[i])) nUntimed++;
        seg.push(a[i]);
        i++;
      }
      /* A WINDOW SPLIT BY A SEAM DESCRIBES TWO STRETCHES OF SIGNAL, so it publishes no metrics and is
         listed with its reason instead (owner ruling 2026-09-17). It is also kept out of `segs`,
         because every aggregate below is a median over those segments. */
      if (_scan && _t0 != null) {
        const _wv = seamWindowVerdict(_scan, _t0 + w0 * 1000, _t0 + w1 * 1000);
        if (_wv.continuous === false) {
          seamWins.push({ tMin: +(w0 / 60).toFixed(1), reason: 'clock-seam', seams: _wv.seams.length, beats: seg.length });
          continue;
        }
      }
      /* A WINDOW THAT HOLDS ANY BEAT OF A REFUSED RUN PUBLISHES NO METRICS (Tern #11556). Inside a
         run of `ART_MED_WIN` flagged beats the cleaner replaced each beat with the run's own median,
         so those intervals are ours and not the heart's (§∅). The window refuses for the reason the
         whole record refuses, under the same token. One beat of the run is enough, so a run that
         crosses a window edge drops both windows. The test sits AFTER the seam test: a window that
         holds a seam and a run reads `clock-seam`, the order `hrvReason` uses. The row carries its
         beat count and the longest run it touches, as a seam row carries its seams. */
      if (_runs && seg.length) {
        let _rb = 0;
        for (const r of _runs) if (r.i0 < i && r.i1 >= _i0 && r.beats > _rb) _rb = r.beats;
        if (_rb > 0) {
          runWins.push({ tMin: +(w0 / 60).toFixed(1), reason: 'ectopic-run', beats: seg.length, runBeats: _rb });
          continue;
        }
      }
      if (seg.length >= 20) {
        // need enough beats for a valid window
        const m = mean(seg);
        /* `measuredSec` IS THE SIGNAL THE WINDOW HOLDS (Tern batch 55, B3): the sum of its intervals.
           A window passes on a beat COUNT, so 20 beats at 900 ms publish a row over 18 s of a 300 s
           window. The row now states that span beside its metrics; no floor is set here. */
        let _ms = 0;
        for (const v of seg) _ms += v;
        /* 169 F1 — THE REPLACED SHARE, PER WINDOW. A night with 60 % of its intervals replaced in
           runs of 3 publishes 87 window rows, `rmssd 12.23` against the pre-clean 9.22, and no row
           that says the beats are ours. The run refusal above catches a run of `ART_MED_WIN`; a run
           of 3 is corrected from clean neighbours and is right to publish. What was absent is the
           ANNOTATION, which is the owner's 2026-09-17 ruling: reduced coverage annotates. No floor
           is set here, and no row is dropped on this count. */
        let _nRep = 0;
        if (_flags) for (let k = _i0; k < i; k++) _nRep += _flags[k] ? 1 : 0;
        const _sb = _brk ? _brk.subarray(_i0, i) : null,
          _sbD = _brkD ? _brkD.subarray(_i0, i) : null,
          _dc = pdDiffCensus(seg.length, _sb, _sbD); // the limit of the whole record holds for a window too
        wins.push({
          tMin: +(w0 / 60).toFixed(1),
          hr: +(60000 / m).toFixed(1),
          rmssd: _dc.reason ? null : _pdOrNull(rmssd(seg, _sbD), 1),
          sdnn: _pdOrNull(std(seg), 1),
          pnn: _dc.reason ? null : _pdOrNull(pnn50(seg, _sbD), 1),
          // The differences that RMSSD and pNN50 read, and the reason when early beats took too many of them.
          diffsKept: _dc.kept,
          diffReason: _dc.reason,
          meanRR: +m.toFixed(1),
          measuredSec: +(_ms / 1000).toFixed(1),
          beats: seg.length, // A3: a refused window states its beat count, and a published one does too
          nReplaced: _flags ? _nRep : null,
          replacedPct: _flags ? +((_nRep / seg.length) * 100).toFixed(1) : null
        });
        segs.push(seg);
        segBrks.push(_sb);
      } else {
        /* A WINDOW UNDER THE BEAT GATE IS LISTED WITH ITS REASON (B4), in the shape `seamWins` uses.
           19 measured beats and no beat at all are different facts: the first is `short-window`, the
           second is `no-beats`, and `beats` carries the count. */
        shortWins.push({ tMin: +(w0 / 60).toFixed(1), reason: seg.length ? 'short-window' : 'no-beats', beats: seg.length });
      }
    }
    return { wins, segs, segBrks, seamWins, shortWins, runWins, nUntimed };
  }

  // ─── SIMPLE SVG LINE CHART (no external libs, x in minutes) ──────────────────
  function lineChartSVG(pts, color, medVal) {
    const W = 680,
      H = 150,
      P = { l: 46, r: 14, t: 14, b: 26 },
      n = pts.length;
    if (!n) return '';
    let ymn = Infinity,
      ymx = -Infinity,
      xmn = Infinity,
      xmx = -Infinity;
    /* A POINT WITH `y: null` IS A REFUSED WINDOW (Tern batch 69, A4). It keeps its place on the x
       axis, so the gap has the width of the window, and it takes no part in the y scale. */
    for (const p of pts) {
      if (p.x < xmn) xmn = p.x;
      if (p.x > xmx) xmx = p.x;
      if (p.y == null) continue;
      if (p.y < ymn) ymn = p.y;
      if (p.y > ymx) ymx = p.y;
    }
    if (ymx === ymn) ymx = ymn + 1;
    if (xmx === xmn) xmx = xmn + 1;
    const sx = (x) => P.l + ((x - xmn) / (xmx - xmn)) * (W - P.l - P.r);
    const sy = (y) => H - P.b - ((y - ymn) / (ymx - ymn)) * (H - P.t - P.b);
    /* THE LINE BREAKS AT A REFUSED WINDOW. A join across it would draw a value for a stretch the
       DSP refused to describe (§∅). Each run of published windows is its own subpath, and a run of
       one window is drawn as a dot, because a subpath of one point has no stroke. */
    const segs = [];
    let dots = '',
      pen = false,
      runLen = 0,
      last = null;
    const flush = () => {
      if (runLen === 1 && last) dots += `<circle cx="${sx(last.x).toFixed(1)}" cy="${sy(last.y).toFixed(1)}" r="1.8" fill="${color}"/>`;
      runLen = 0;
    };
    for (const p of pts) {
      if (p.y == null) {
        flush();
        pen = false;
        continue;
      }
      segs.push((pen ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1));
      pen = true;
      runLen++;
      last = p;
    }
    flush();
    const line = segs.join(' ');
    const my = sy(medVal).toFixed(1);
    const xt = [];
    for (let h = Math.ceil(xmn / 60) * 60; h <= xmx; h += 60) xt.push(h);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
    <line x1="${P.l}" y1="${P.t}" x2="${P.l}" y2="${H - P.b}" stroke="rgba(255,255,255,.12)"/>
    <line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="rgba(255,255,255,.12)"/>
    <line x1="${P.l}" y1="${my}" x2="${W - P.r}" y2="${my}" stroke="${color}" stroke-dasharray="4 4" opacity=".55"/>
    <text x="${P.l - 6}" y="${(sy(ymx) + 4).toFixed(1)}" fill="#6F8096" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${ymx.toFixed(0)}</text>
    <text x="${P.l - 6}" y="${(sy(ymn) + 4).toFixed(1)}" fill="#6F8096" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">${ymn.toFixed(0)}</text>
    ${xt.map((h) => `<text x="${sx(h).toFixed(1)}" y="${H - 8}" fill="#6F8096" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">${(h / 60).toFixed(0)}h</text>`).join('')}
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>${dots}
  </svg>`;
  }

  /* THE SPECTRUM OF ONE WINDOW, for a graph across the night. `w` is the answer of `lombScargle` that
     the night medians read, so no number here is new. A window outside those medians shows no band and
     no ratio, and names its reason. The breathing rate has its own reason, because a window can hold
     bands and no peak. */
  function pdWindowSpectrum(tMin, w) {
    const ok = w.lfhf != null && isFinite(w.lfhf),
      rate = ok && w.respRate != null && w.respRate > 0;
    return {
      tMin,
      lf: ok ? w.lf : null,
      hf: ok ? w.hf : null,
      lfhf: ok ? w.lfhf : null,
      respRate: rate ? w.respRate : null,
      reason: ok ? null : w.specReason || 'no-hf-power',
      respReason: rate ? null : (ok && w.hfPeakReason) || w.specReason || 'no-hf-power'
    };
  }

  /* D5 — THE NIGHT MEDIANS READ THE WINDOWS THAT HOLD AN rMSSD, AND NO OTHER. A window where a
     premature beat stands beside every difference has `rmssd: null` and keeps its SDNN. Both roads
     gave the whole column to `medianOf`, whose sort ranks null as 0. Measured on a made-up night with
     21 such windows of 36: coherence 61 became 0, and ln rMSSD became null under the reason of a
     median that is 0. rMSSD, SDNN and pNN50 share one population, because the coherence and the
     other ratios divide one by another. `pick` is the window nearest to the median rMSSD, and 0 when
     no window holds one. `read` of `of` is the share, and it travels with the medians. */
  function pdWindowMedians(wins) {
    const held = [];
    for (let i = 0; i < wins.length; i++) if (_estOk(wins[i].rmssd) && _estOk(wins[i].sdnn)) held.push(i);
    const med = (key, dp) => _pdOrNull(medianOf(held.map((i) => wins[i][key]).filter(_estOk)), dp);
    const rmssd = med('rmssd', 2);
    const far = (i) => Math.abs(wins[i].rmssd - /** @type {number} */ (rmssd));
    let pick = held.length ? held[0] : 0;
    for (const i of held) if (far(i) < far(pick)) pick = i;
    return { rmssd, sdnn: med('sdnn', 2), pnn: med('pnn', 1), pick, read: held.length, of: wins.length };
  }
  /* The share in words, for each reader of a night median. A full population needs no words. */
  function pdMedianShare(r) {
    const n = r && r.rmssdWindows;
    return n && n.read < n.of ? ' · median of the ' + n.read + ' of ' + n.of + ' windows that hold an rMSSD' : '';
  }

  /* THE NIGHT TREND, WITH ITS REFUSED WINDOWS IN PLACE (Tern batch 69, A4). The window pass lists a
     refused window on one of three lists — `clockSeamWindows`, `shortWindows`, `ectopicRunWindows` —
     and `windows` holds the published rows only. A chart drawn from `windows` alone joins the two
     neighbours of a refused window, and its caption counts the published rows as the whole night.
     This merges the four lists on `tMin`. A refused window is a row with `reason` set and null
     metrics; a published one has `reason: null`. `byReason` counts the refused rows per token, in
     the order `hrvReason` uses. No list at all is `null` — an absent trend, not an empty one. */
  function pdTrendSeries(r) {
    if (!r || !Array.isArray(r.windows)) return null;
    const rows = [];
    const none = { lf: null, hf: null, lfhf: null, respRate: null };
    const spec = new Map((r.windowSpectra || []).map((s) => [s.tMin, s]));
    for (const w of r.windows) {
      const s = spec.get(w.tMin) || none;
      rows.push({ tMin: w.tMin, reason: null, rmssd: w.rmssd, hr: w.hr, lf: s.lf, hf: s.hf, lfhf: s.lfhf, respRate: s.respRate });
    }
    const byReason = {};
    let refused = 0;
    for (const k of ['clockSeamWindows', 'ectopicRunWindows', 'shortWindows']) {
      const list = Array.isArray(r[k]) ? r[k] : [];
      for (const w of list) {
        if (!w || w.tMin == null || !isFinite(w.tMin) || !w.reason) continue;
        rows.push({ tMin: w.tMin, reason: String(w.reason), rmssd: null, hr: null, ...none });
        byReason[w.reason] = (byReason[w.reason] || 0) + 1; // absence-ok: a tally starts at zero
        refused++;
      }
    }
    rows.sort((a, b) => a.tMin - b.tMin);
    return {
      rows,
      published: r.windows.length,
      refused,
      total: r.windows.length + refused,
      byReason,
      noRmssd: r.windows.filter((w) => w.rmssd == null).length,
      tooIrregular: r.windows.filter((w) => w.diffReason).length
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  CROSS-SIGNAL COMPARISON  (PPI ↔ RR · PRV ↔ HRV)
  //  Two interval series for the SAME recording (e.g. ECG-RR + PPG-PPI). Beat-match
  //  on floating wall-clock tMs (Clock Contract — both nodes emit the same tMs for
  //  the same wall minute), fall back to index alignment when stamps are absent.
  //  Returns: per-series HRV, beat-level agreement (Bland–Altman), Pearson r, and
  //  the PRV↔HRV discrepancy → pulse-transit-time-variability surrogate.
  // ═══════════════════════════════════════════════════════════════════════════
  function _pdPearson(x, y) {
    const n = Math.min(x.length, y.length);
    if (n < 3) return null;
    let sx = 0,
      sy = 0;
    for (let i = 0; i < n; i++) {
      sx += x[i];
      sy += y[i];
    }
    const mx = sx / n,
      my = sy / n;
    let sxy = 0,
      sxx = 0,
      syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = x[i] - mx,
        dy = y[i] - my;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    const d = Math.sqrt(sxx * syy);
    return d > 0 ? +(sxy / d).toFixed(3) : null;
  }
  function _pdSeriesStats(a) {
    if (!a || a.length < 3) return null;
    const m = mean(a);
    return { n: a.length, meanRR: +m.toFixed(1), hr: +(60000 / m).toFixed(1), sdnn: _pdOrNull(std(a), 1), rmssd: _pdOrNull(rmssd(a), 1), pnn50: _pdOrNull(pnn50(a), 1) };
  }
  // each side: { vals, tsMs|null, t0Ms|null, label, kind('ppi'|'rr'|'auto') }
  function compareIntervalSeries(primary, reference) {
    if (!primary || !reference || !primary.vals || !reference.vals) return null;
    const A = artifactClean(primary.vals).clean;
    const B = artifactClean(reference.vals).clean;
    if (A.length < 5 || B.length < 5) return { error: 'Need ≥5 intervals in each signal to compare.' };

    /* CS-3 — the beats that hold a stamp, by index. The parser writes NaN for an unreadable stamp, and
       the two-pointer walk below stopped at the first one: one such beat at 51 of 600 left 50 matches,
       and the grade stayed `ok`. A beat with no stamp has no place on the clock, so it takes no part
       in the match. A stamp column that is not one-for-one with the beats is no axis. */
    const stampedAt = (vals, tsMs) => {
      const at = [];
      if (tsMs && tsMs.length === vals.length) for (let i = 0; i < vals.length; i++) if (Number.isFinite(tsMs[i])) at.push(i);
      return at;
    };
    const ia = stampedAt(A, primary.tsMs),
      ib = stampedAt(B, reference.tsMs);
    const haveAbs = ia.length > 0 && ib.length > 0;

    const matchA = [],
      matchB = [],
      diffs = [];
    if (haveAbs) {
      // nearest-beat match on the shared wall-clock (two-pointer), tolerance ≈ ⅓ beat
      const ta = primary.tsMs,
        tb = reference.tsMs;
      let k = 0;
      for (const i of ib) {
        while (k + 1 < ia.length && Math.abs(ta[ia[k + 1]] - tb[i]) <= Math.abs(ta[ia[k]] - tb[i])) k++;
        const j = ia[k];
        const dt = Math.abs(ta[j] - tb[i]);
        const tol = Math.max(120, 0.3 * Math.min(A[j], B[i]));
        if (dt <= tol) {
          matchA.push(A[j]);
          matchB.push(B[i]);
          diffs.push(B[i] - A[j]);
        }
      }
    } else {
      // no shared clock → assume 1:1 beat correspondence (both are the same recording)
      const m = Math.min(A.length, B.length);
      for (let i = 0; i < m; i++) {
        matchA.push(A[i]);
        matchB.push(B[i]);
        diffs.push(B[i] - A[i]);
      }
    }
    const nM = diffs.length;
    const statsA = _pdSeriesStats(A),
      statsB = _pdSeriesStats(B);
    const mAll = Math.min(A.length, B.length);
    if (nM < 5) {
      return {
        matched: nM,
        beatsCompared: mAll,
        matchRatePct: +((nM / mAll) * 100).toFixed(0),
        statsA,
        statsB,
        haveAbs,
        weak: true,
        note: 'Too few beats line up — different recordings, no shared clock, or a constant delay of the pulse behind the ECG.'
      };
    }

    // ── beat-level agreement (Bland–Altman) ──
    const bias = mean(diffs),
      sdDiff = std(diffs);
    const mad = mean(diffs.map((d) => Math.abs(d)));
    const within25 = (diffs.filter((d) => Math.abs(d) <= 25).length / nM) * 100;
    const r = _pdPearson(matchA, matchB);
    const mp = mean(matchA);
    // ── PRV↔HRV discrepancy (computed on the matched, paired series so it's fair) ──
    // `nM >= 5` above leaves at least four pairs on each side, so neither reads null here.
    const rmA = /** @type {number} */ (rmssd(matchA)),
      rmB = /** @type {number} */ (rmssd(matchB)),
      sdA = std(matchA),
      sdB = std(matchB);
    /* CS-2 — THE KINDS OF THE TWO FILES GIVE THE SIGN, NOT THE ORDER IN WHICH THEY WERE LOADED. The
       card says "PRV − HRV", and it read reference − primary, so a loaded pulse file reversed every
       figure below. With one pulse and one ECG the difference is pulse − ECG. With two files of one
       kind, or a kind that no caller stated, it is reference − primary and there is no transit time. */
    const kA = primary.kind || 'auto',
      kB = reference.kind || 'auto';
    const pulseSide = kA === 'rr' && kB === 'ppi' ? 'reference' : kA === 'ppi' && kB === 'rr' ? 'primary' : null;
    const sign = pulseSide === 'primary' ? -1 : 1;
    const dRMSSD = +(sign * (rmB - rmA)).toFixed(1),
      dSDNN = sdA == null || sdB == null ? null : +(sign * (sdB - sdA)).toFixed(1);
    const rmssdRatio = rmA > 0 ? +(rmB / rmA).toFixed(2) : null;
    // pulse-transit-time variability surrogate: variance PRV adds over HRV.
    // PRV² ≈ HRV² + PTTV²  →  PTTV ≈ √(rmssd_PRV² − rmssd_HRV²).  (vascular/BP jitter)
    /* §∅ — THE SURROGATE HAS NO VALUE WHERE ITS OWN IDENTITY HAS NO POSITIVE ROOT. √(PRV²−HRV²)
       resolves only when the pulse series carries the EXCESS variance the model assumes. A pulse
       that carries LESS than the ECG is that premise failing, not a measurement — and the old
       `: 0` published 0 ms, the healthiest number this tile can show (the app paints ≤15 ms green),
       byte-identical to a genuinely rock-steady transit time. Equal series keep their exact 0: that
       root is real and `Math.max(0, …)` already answers it. This is the same shape `rmssdRatio`
       beside it uses (`rmA > 0 ? … : null`). */
    const rmPulse = pulseSide === 'primary' ? rmA : rmB,
      rmEcg = pulseSide === 'primary' ? rmB : rmA;
    const pttvReason = pulseSide == null ? (kA === 'auto' || kB === 'auto' ? 'kind-not-stated' : 'same-kind') : rmPulse >= rmEcg ? null : 'no-excess-variance';
    const pttv = pttvReason == null ? +Math.sqrt(Math.max(0, rmPulse * rmPulse - rmEcg * rmEcg)).toFixed(1) : null;
    const agreeGrade = mad <= 10 && Math.abs(bias) <= 15 ? 'ok' : mad <= 20 ? 'warn' : 'bad';

    // thin the diffs for a Bland–Altman scatter (renderer draws it)
    const step = Math.max(1, Math.floor(nM / 400));
    const ba = [];
    for (let i = 0; i < nM; i++) {
      if (i % step === 0) ba.push([+((matchA[i] + matchB[i]) / 2).toFixed(0), +diffs[i].toFixed(1)]);
    }

    return {
      matched: nM,
      matchRatePct: +((nM / mAll) * 100).toFixed(0),
      haveAbs,
      beatsCompared: mAll,
      primaryLabel: primary.label || 'Signal A',
      referenceLabel: reference.label || 'Signal B',
      pulseSide,
      statsA,
      statsB,
      agreement: {
        biasMs: +bias.toFixed(1),
        sdDiffMs: _pdOrNull(sdDiff, 1),
        loaLoMs: sdDiff == null ? null : +(bias - 1.96 * sdDiff).toFixed(1),
        loaHiMs: sdDiff == null ? null : +(bias + 1.96 * sdDiff).toFixed(1),
        madMs: +mad.toFixed(1),
        within25Pct: +within25.toFixed(0),
        pearsonR: r,
        grade: agreeGrade
      },
      discrepancy: {
        dRMSSD,
        /* PZ-1 (220 F2) — `dRMSSD` reads the MATCHED beats, while the whole-series table beside it
           reads `statsB.rmssd - statsA.rmssd`. The two differ, so each names its basis and its count. */
        dRMSSDBasis: 'matched-beats',
        dRMSSDBeats: nM,
        dRMSSDSign: pulseSide == null ? 'reference-minus-primary' : 'pulse-minus-ecg',
        dSDNN,
        rmssdRatio,
        pttvMs: pttv,
        pttvReason,
        meanPairMs: +mp.toFixed(0),
        note:
          pulseSide != null
            ? 'One signal is a pulse signal (PRV) and the other an ECG (HRV). PRV usually carries a touch more variance than ECG-HRV; the excess ≈ pulse-transit-time variability — a vascular / blood-pressure-variability surrogate.'
            : 'The two signals are not one pulse and one ECG, so the differences read reference − loaded and no transit-time variability follows from them.'
      },
      blandAltman: ba
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  HEADLESS PUBLIC COMPUTE SURFACE  ·  PulseDex.compute (Phase 9)
  //  ────────────────────────────────────────────────────────────────────────
  //  The migration the parent brief (SIGNAL-ADAPTER-AND-FRONTIER Phase 9) and the
  //  follow-ups (§1/§2/§9a) call for: split READING from COMPUTING and expose a
  //  public, DOM-FREE entry — PulseDex.compute(SignalFrame(rr) | vals[]) →
  //  ganglior.node-export. The Data Unifier and OverDex call THIS through the
  //  shared signal-orchestrate.js chokepoint instead of reaching into private
  //  underscore globals (_pdSeriesStats …), and the app's own exportGanglior uses
  //  the SAME builder so there is ONE windowing/export implementation, not three.
  //
  //  PURITY (Phase 4b positive control): this block references NO document /
  //  window / localStorage. Provenance, kernel and ingest are passed in via opts
  //  by the caller (the app passes window.GangliorProvenance/DexKernel; the
  //  orchestrator passes the isolated host's DexKernel + the adapter ingest).
  // ═══════════════════════════════════════════════════════════════════════════
  function _pdClockS(ms) {
    const d = new Date(ms),
      p = (n) => (n < 10 ? '0' : '') + n;
    return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  }

  // SignalFrame(rr) | {vals,…} | vals[] → { vals, tsMs, t0Ms, offsetMin }
  /* ∅ ABSENCE IS NOT A BEAT — the one place the DSP boundary states the policy the TEXT road already
     has. `parseRRInput` drops a non-finite interval on both its roads (`if (!isFinite(v)) continue`
     on the delimited road; the bare-number scrape matches digits only), so absence reaches the
     computer as a SHORTER series and never as a member. `pdComputeResult` is a published surface
     (`PulseDex.computeResult`), and its own road accepted `input.intervals` verbatim — where
     `artifactClean` reads a null as out-of-range and REPLACES it with the local median, turning an
     unmeasured beat into a manufactured one and counting it in `N`. Measured 2026-11-17 by
     `tools/null-fuzz.mjs --target pulsedex`: 82 failing assertions over 20 nights, `N` 900 against
     the clean twin's 610 and `sdnn` 417.86 against 33.08.
     Dropping the member with its stamp makes the two roads agree, and the count travels out of band
     as `nAbsentIn` so the output reports the absence (§∅). A NaN STAMP beside a finite interval does
     NOT drop the beat: the beat was measured and its clock was not, which is what `tsMs.push(NaN)`
     on the text road records. */
  function _pdDropAbsent(vals, tsMs, upBefore) {
    /** @type {number[]} */
    const keptV = [];
    /* PZ-1 — the removal positions, re-indexed onto the kept array. `upBefore` lists the upstream
       parser's positions in `vals`; this boundary adds its own drops to the same list. */
    /** @type {number[]} */
    const removedBefore = [];
    const up = Array.isArray(upBefore) ? new Set(upBefore) : null;
    let pending = false;
    /** @type {number[] | null} */
    const keptT = tsMs ? [] : null;
    let nAbsent = 0,
      nZero = 0;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (up && up.has(i) && keptV.length) pending = true;
      if (typeof v !== 'number' || !isFinite(v)) {
        nAbsent++;
        if (keptV.length) pending = true;
        continue;
      }
      /* 169 F2 — A 0 ms INTERVAL IS NOT A BEAT. It is finite, so the guard above passed it through
         as a member, and `artifactClean` then read it as out of range and REPLACED it with the local
         median. A 30 min strap loss on a real night added 1 800 such members, moved `hr` by 4.4 bpm
         and left `rmssd` null. A negative interval is the same impossibility with a sign. Both leave
         here, and `nZero` carries the count out of band, so `beats`, `meanRR` and `hr` describe the
         beats the device DELIVERED. The count is apart from `nAbsent`, because the two name
         different events: a member the writer never wrote against one the writer wrote as zero. */
      if (v <= 0) {
        nZero++;
        if (keptV.length) pending = true;
        continue;
      }
      if (pending) {
        removedBefore.push(keptV.length);
        pending = false;
      }
      keptV.push(v);
      if (keptT) keptT.push(tsMs[i]);
    }
    return { vals: keptV, tsMs: keptT, nAbsent: nAbsent, nZero: nZero, removedBefore: removedBefore };
  }

  /** PZ-1 · the members removed before the cleaner: the absent, the 0 ms and the device-blocked
   *  ones. An unread cell is left out, because a label row also lands there. null when no step
   *  measured any of the three (§∅).
   *  @param {...(number|null|undefined)} counts @returns {number|null} */
  function _pdRemovedCount(...counts) {
    let n = null;
    for (const c of counts) if (typeof c === 'number' && isFinite(c)) n = n == null ? c : n + c;
    return n;
  }

  /** A count that was measured, or null. @param {*} v @returns {number|null} */
  function _pdCount(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 ? v : null;
  }

  /* 169 F2 · §∅ — THE TWO ROADS DROP ZEROS AT DIFFERENT BOUNDARIES, so the published tally is the
     sum. `|| 0` collapsed two different absences onto one number, and `absence-regression` named it:
     a caller that carries NO `nZeroIn` key passed no parser, so no upstream stage dropped a zero and
     this boundary's own count is the whole tally. A key that IS there and holds no count is an
     upstream tally nobody measured, so the sum is unknown and the node publishes null. */
  /** @param {*} up @param {number} here @returns {number|null} */
  function _pdZeroTally(up, here) {
    if (up === undefined) return here;
    const n = _pdCount(up);
    return n === null ? null : n + here;
  }

  function _pdNormalizeRRInput(input) {
    if (Array.isArray(input)) {
      const d = _pdDropAbsent(input, null, null);
      return { vals: d.vals, tsMs: null, t0Ms: null, offsetMin: null, nAbsentIn: d.nAbsent, nZeroIn: d.nZero, nBlocked: null, removedBefore: d.removedBefore, straddleKnown: true };
    }
    if (input && typeof input === 'object') {
      const vals = input.intervals || input.vals || null;
      /* PZ-1 — a parse result lists its own removal positions. An object without the list may have
         passed a parser that dropped members we cannot place, so the straddle count is unknown. */
      const _up = Array.isArray(input.removedBefore) ? input.removedBefore : null;
      const _d = vals ? _pdDropAbsent(vals, input.tsMs && input.tsMs.length ? input.tsMs : null, _up) : null;
      if (_d)
        /* THE SIDECAR CROSSES THE FRAME BOUNDARY HERE. `compute()` rebuilds its input from the
           SignalFrame, so a key the rebuild does not carry is a sidecar parsed and then discarded —
           the gap #4441 shipped on two nodes. Both spellings are accepted: `_seamsSidecar` from a
           parse result, `seamsSidecar` from `emitRRNodeExport`'s rebuilt object. */
        return attachPdSeams(
          {
            vals: _d.vals,
            tsMs: _d.tsMs,
            nAbsentIn: _d.nAbsent,
            /* 169 F2 — the zeros this boundary dropped, PLUS the zeros the parser already dropped
               on the way in. The two roads see different members, so one count alone understates
               the loss: a parse result arrives with its zeros gone and its tally on `nZeroIn`.
               `_pdZeroTally` keeps an absent key apart from an unmeasured one. */
            nZeroIn: _pdZeroTally(input.nZeroIn, _d.nZero),
            /* The parser's device-blocked count (B5). null when the caller carried none: a bare
               interval list never passed the parser, so nothing measured a count for it (§∅). */
            nBlocked: _pdCount(input.nBlocked),
            blockerColumnAbsent: typeof input.blockerColumnAbsent === 'boolean' ? input.blockerColumnAbsent : null,
            nCellUnread: _pdCount(input.nCellUnread),
            removedBefore: _d.removedBefore,
            straddleKnown: _up != null,
            ...(input.synthetic === true ? { synthetic: true } : {}),
            t0Ms: input.t0Ms != null ? input.t0Ms : null,
            offsetMin: input.offsetMin != null ? input.offsetMin : null
          },
          input._seamsSidecar || input.seamsSidecar || null
        );
    }
    return { vals: null, tsMs: null, t0Ms: null, offsetMin: null, nAbsentIn: null, nZeroIn: null, nBlocked: null, removedBefore: null, straddleKnown: false };
  }

  // Pure reproduction of the EXPORT-relevant subset of calculate(): artifact-clean
  // → timing/coverage → classify → whole-record + windowed HRV → spectrum →
  // composites. Returns a lastResult-shaped object (the fields pdBuildNodeExport
  // reads), or null if there aren't ≥10 usable beats. No DOM, no profile/VO₂.
  /* COH-L1 (Lark #19298) — THE WHOLE-RECORD VARIABILITY RULE, in one body. It cleans the beats, takes
     out the refused runs, skips each difference beside a removed or premature beat, and reads the
     refusal verdict. `pdComputeResult` calls it, and so does the cohort worker, which wants
     rMSSD and SDNN and not the windows or the spectra (about 20 times the cost). Each lane held a
     shorter copy, clean then rMSSD, so one planted night read 139.3 ms there and 49.2 on the page.
     It takes a normalised frame. Null below 10 beats. */
  function _pdBeatFamily(f) {
    if (!f.vals || f.vals.length < 10) return null;
    const cleanR = artifactClean(f.vals);
    const a = cleanR.clean,
      N = a.length;
    if (N < 10) return null;
    // PZ-1 — `artifactClean` keeps the length, so the boundary's positions index `a` one for one.
    const _brk = _pdBreakMask(N, f.removedBefore);
    /* PLB-1 (253 O1) — the mask of the values the CLEANER wrote. `artifactClean` keeps the length,
       so it indexes `a` one for one, exactly as the boundary's mask does. */
    const _made = _pdMadeMask(f.vals, cleanR);
    /* MSX-32 — `a` keeps every beat for the rate and the clock. The variability metrics read `_hv`,
       which is `a` itself on a record with no refused run. */
    const _runEx = pdExcludeRuns(a, _brk, cleanR.refusedRuns);
    const _hv = _runEx.vals,
      _hb = _runEx.brk;
    const _pairs = _pdPairs(_hv, _hb, _made && _runEx.keep ? Uint8Array.from(_runEx.keep, (i) => _made[i]) : _made);
    /* The whole-record successive-difference metrics (RMSSD, SDSD, pNN50, pNN20, HRA) also skip each
       difference beside a premature beat. `_hbD` indexes `_hv`, as `_hb` does. The other readers keep
       `_hb`, so a premature beat cuts no stretch, no window and no pair census. */
    const _brkP = pdPrematureBreak(_brk, f.vals),
      _hbD = pdExcludeRuns(a, _brkP, cleanR.refusedRuns).brk;
    /* ∅ CLOCK SEAM, THE RECORDED SEAMS AND THE CLEANER'S CONTAMINATION — ONE verdict, built by
       the one body both roads call (`pdDropVerdict`, beside the detectors it composes). The
       two-clock loop and its two bounds used to sit here, where the drop road could not reach them
       (Tern batch 69 A1). */
    /* 142 F1 — the tripwire and the refusal, both read from the CLEANED series the metrics use. */
    const _pdFlat = _pdFlatRunStats(a);
    const _drop = pdDropVerdict(a, f.tsMs, f, { runRefuses: _runEx.refuses, zeroVariance: _pdZeroVariance(_hv) });
    const _refuses = _drop.refuses;
    const _diff = pdDiffCensus(_hv.length, _hb, _hbD);
    return {
      diff: _diff,
      cleanR,
      a,
      N,
      brk: _brk,
      made: _made,
      runEx: _runEx,
      hv: _hv,
      hb: _hb,
      pairs: _pairs,
      brkP: _brkP,
      hbD: _hbD,
      flat: _pdFlat,
      drop: _drop,
      meanRR: mean(a),
      sdnn: _refuses ? null : std(_hv),
      rmssd: _refuses || _diff.reason ? null : rmssd(_hv, _hbD)
    };
  }
  /* The same rule over any input `computeResult` takes, with the reason beside the values. */
  function pdBeatMetrics(input) {
    const f = _pdNormalizeRRInput(input);
    const m = _pdBeatFamily(f);
    if (!m) return null;
    return {
      nBeats: m.N,
      artifactPct: m.cleanR.pct,
      beatsExcluded: m.runEx.excludedBeats,
      meanRR: m.meanRR,
      sdnn: m.sdnn,
      rmssd: m.rmssd,
      hrvReason: m.drop.reason,
      rmssdReason: m.drop.refuses ? null : m.diff.reason
    };
  }

  function pdComputeResult(input) {
    const f = _pdNormalizeRRInput(input);
    const _fam = _pdBeatFamily(f);
    if (!_fam) return null;
    const { cleanR, a, N, brk: _brk, made: _made, runEx: _runEx, hv: _hv, hb: _hb, pairs: _pairs, brkP: _brkP, hbD: _hbD, flat: _pdFlat, drop: _drop, diff: _diff } = _fam;
    /* ── ENVELOPE vs DATA (NODE-EXPORT-DURATION-SEMANTICS-FOLLOWUPS-II §1) ──────────────────────
       `beatTimes` has two branches: with timestamps it returns a wall SPAN, without them it cumulates
       RR. So `durSec` silently changed meaning between branches, and `coverage` was initialised to
       100 and only ever overwritten on the timestamped path — a completeness claim made from the
       ABSENCE of evidence, which is what the Clock Contract §2.6 and this brief family exist to stop.

       The fix follows HRVDex's sparse block (the in-tree template): the ENVELOPE and the DATA get
       DIFFERENT NAMES so nothing can read one as the other, and the one that cannot be known is
       `null` rather than estimated. An untimed RR stream has no gap information at all, so it has no
       envelope and no coverage — both are null, and `recordedSec` carries what the beats do account
       for.

       `durSec` KEEPS its previous value on purpose. It is not a publication choice: `classifyRecording`
       consumes it immediately and does arithmetic on it, and `adaptEnvelopeNode` reads the exported
       `durationMin` to build this node's fusion window. Nulling it would collapse that window to a
       POINT — the exact DEEP-AUDIT-III §6.2 regression HRVDex already paid for once. So the ambiguity
       is resolved by LABELLING rather than by deletion: `durationBasis` states which of the two a given
       `durationMin` is, and `spanMin`/`recordedMin` publish them separately and unambiguously. */
    const times = beatTimes(a, f.tsMs);
    let durSec = times[N - 1] || (N * mean(a)) / 1000;
    /* §∅ PU-2 — TWO DIFFERENT QUESTIONS, WHICH ONE TEST USED TO ANSWER FOR BOTH.
       `timedAxis` CLAIMS that the beats sit on a clock, and it tested the first stamp and the last.
       An absent stamp anywhere between them passed, so the claim outran the evidence.
         · `_axisEnds` — can the node measure the ENVELOPE? Two finite ends are enough, and they stay
           enough: one absent stamp in 28 800 reduces coverage, and the owner's 2026-09-17 ruling
           annotates a reduction rather than refusing it. So the envelope, the coverage, the seam scan
           and `durationBasis` all keep reading this one. The scan is already safe here, because it
           skips a pair whose delta is non-finite, so an absent stamp places no seam.
         · `timedAxis` — is EVERY beat timed? This is the claim the name makes, and `untimedBeats`
           below carries the count that answers it. */
    let _nUntimedStamps = 0;
    const _hasStampArray = !!(f.tsMs && f.tsMs.length >= N);
    if (_hasStampArray) {
      for (let i = 0; i < N; i++) if (!isFinite(f.tsMs[i])) _nUntimedStamps++;
    }
    const _axisEnds = !!(_hasStampArray && isFinite(f.tsMs[0]) && isFinite(f.tsMs[N - 1]));
    const timedAxis = _axisEnds && _nUntimedStamps === 0;
    let rrSumSec = 0;
    for (let i = 0; i < N; i++) rrSumSec += a[i] / 1000;
    // ENVELOPE — wall span. Unknowable without timestamps, so null, never estimated from the beats.
    /* A stamp axis holds each beat, so its span is at least the sum of the beats, less a drift of
       parts per million. A gap makes the span longer, never shorter. A span under half of the beat
       sum thus measures no envelope: a column that holds one time and moves its last stamp by 1 ms
       gave `durMin` 0 with a coverage of 100 % and no reason. That record now reads as the column
       with one constant time does: the length is the beat sum, the envelope and the coverage are
       null, and `spanReason` names the cause (residue
       2026-12-23-a-stamp-column-that-moves-1-ms-gives-a-pulsedex-record-of-0-min). */
    const _stampSpan = _axisEnds ? (f.tsMs[N - 1] - f.tsMs[0]) / 1000 : null;
    const spanReason = _stampSpan != null && !(_stampSpan >= PD_SPAN_MIN_SHARE * rrSumSec) ? 'stamp-span-under-beat-sum' : null;
    const spanSec = spanReason ? null : _stampSpan;
    if (spanReason) durSec = rrSumSec;
    // COVERAGE — data over envelope. Needs BOTH, so it is null exactly when the envelope is.
    const coverage = spanSec != null && spanSec > 0 ? +Math.min(100, (rrSumSec / spanSec) * 100).toFixed(1) : null;

    const cls = classifyRecording(a, f.t0Ms, durSec);
    const mode = cls.mode;
    const longRec = mode === 'overnight' || mode === 'continuous';

    const _pdZeroVar = _drop.zeroVariance === true;
    const _recordSplit = _drop.recordSplit;
    /* …AND THE SEAMS THE BOX RECORDED AT ARRIVAL, which the interval-vs-stamp cross-check above
       cannot see: it compares two clocks that both kept ticking, while the sidecar was written at the
       moment they disagreed (see `parsePdSeams`). Both instruments feed ONE verdict, so a recorded
       seam refuses exactly what a detected one refuses. A row the reader could not place, or one on a
       flat device axis, refuses nothing — an over-refusal reads exactly like a correct one, and
       `_pdSeamState` names those rows instead. */
    const _pdSeam = _drop.seam;
    /* …AND THE CLEANER'S OWN CONTAMINATION (Tern batch 57 B1, decision accepted at #11487). A flag
       run as long as the median pool leaves its centre beat no clean neighbour, so every beat of the
       run is replaced by the run's own median. The whole-record variability metrics then describe a
       series this file manufactured, not one the heart beat (§∅). No second pass over `flags` can
       repair it, because no clean neighbour exists to draw from. So the beats of the run leave the
       family (`pdExcludeRuns`), and above its share bound the family refuses under its own name. */
    const _ectopicRun = _drop.ectopicRun;
    /* ONE refusal, THREE reasons. A proven step keeps `clock-seam`; an undecidable hole and a
       contaminated correction each get their own name, so a reader never reads an attribution out of
       an absence. */
    const _pdRefuses = _drop.refuses;
    // The successive-difference family refuses with the record, and alone when the rhythm is too irregular.
    const _pdNoDiff = _pdRefuses || !!_diff.reason;
    /* `meanRR`/`hr` are PER-BEAT averages, not window statistics over the axis, and they are kept
       deliberately: `classifyRecording` and `adaptEnvelopeNode` consume the duration immediately, and
       collapsing them is the DEEP-AUDIT-III §6.2 regression the envelope comment above already
       records paying for once. The VARIABILITY metrics are what span the seam, and those refuse —
       the same split PpgDex makes, where `_clockSeam` nulls the CVHR index with `reason:'clock-seam'`
       and leaves the rest of the record alone. */
    const meanRR = _fam.meanRR,
      sdnn = _fam.sdnn,
      rm = _fam.rmssd,
      pn = _pdNoDiff ? null : pnn50(_hv, _hbD),
      pn20 = _pdNoDiff ? null : pnn20(_hv, _hbD),
      hra = _pdNoDiff ? null : hraIndices(_hv, _hbD);
    const hr = +(60000 / meanRR).toFixed(1);

    let win = null,
      dispRm = rm,
      dispSd = sdnn,
      repSeg = _hv,
      repBrk = _hb,
      repTMin = null,
      rmssdWindows = null,
      winSpec = null;
    const winSpectra = [];
    /* THE TRIPWIRE RUNS ON THE STAMPS THE FRAME CARRIES, every input path included. A bare interval
       array has no stamps at all, and the scan then refuses rather than reporting a clean file. */
    const _seamScan = _drop.scan;
    if (longRec) {
      win = windowAnalysis(a, times, 300, { scan: _drop.windowScan, t0Ms: f.t0Ms, runs: cleanR.refusedRuns, flags: cleanR.flags, brk: _brk, brkD: _brkP });
      if (win.wins.length >= 3) {
        const _wm = pdWindowMedians(win.wins);
        /* 142 F1 — THE WINDOW MEDIANS CANNOT REPAIR THIS ONE. The other three refusals drop the
           windows they describe, so a median over the windows that remain is a real measurement
           and §2e below is right to let it stand. A flat record has no such window: every window
           is the same repeated value, so a median over them is 0 and would put a number back where
           the whole-record statistic refused. */
        /* 179 S3 — A DISCONTINUOUS RECORD REFUSES THE WINDOW MEDIANS TOO. The composite road below
           says a seam carries into `dispRm` and `dispSd`, because `windowAnalysis` drops the windows the
           seam falls in. It does not. A 3 h record with one backward 180 s step drops ONE window of 36
           and leaves 35, so the median came back a number and the record published `lnRMSSD 1.723`,
           `stress 94`, `hrv 0` and `focus 39` beside an `rmssd` refused as `clock-seam` (measured
           2026-12-04). The owner's ruling of 2026-09-17 is that a DISCONTINUITY refuses and that reduced
           COVERAGE annotates, and a record in two stretches is the first case. An `ectopic-run` is the
           second: PU-4 keeps the median over the windows the run did not touch, so the test names the two
           discontinuity reasons and nothing else. The cross-night trend reads `dispRm`, `dispSd` and
           `lnrmssd` directly, so the refusal reaches the baseline through these three nulls. */
        /* The representative window is a PICK over the window population, never a published
           figure, so it reads the median even where the record refuses to publish one. A null here
           made the distance to `dispRm` pick the window nearest 0 ms instead. */
        const _pdDiscont = _drop.discontinuous === true;
        const _pdNoMedian = _pdZeroVar || _pdDiscont;
        const _rmMedian = _wm.rmssd;
        rmssdWindows = _pdNoMedian ? null : { read: _wm.read, of: _wm.of };
        dispRm = _pdNoMedian ? null : _rmMedian;
        dispSd = _pdNoMedian ? null : _wm.sdnn;
        const bi = _wm.pick;
        repSeg = win.segs[bi];
        repBrk = win.segBrks[bi];
        repTMin = win.wins[bi].tMin;
        const sh = [],
          sl = [],
          sv = [],
          srr = [],
          ss = [],
          slh = [],
          slp = [], // MET-8e — the per-window LF peak, HF peak and VHF
          shp = [],
          svh = [];
        /* 179 S2 — ONE POPULATION FOR THE BANDS AND FOR THE RATIO. This loop used to push every
           window's bands and only the windows that produced a ratio. So 12 flat windows of 20 held
           the band medians at 0 while `lfhf` summarised the other 8, and the night published
           `tp 0`, `hf 0` beside `lfhf 75.556`. A window whose spectrum refused now carries `null`
           bands and no ratio, so one test governs both, and `specWindows` publishes how many
           windows the medians summarise. */
        for (const [i, seg] of win.segs.entries()) {
          const w = lombScargle(seg, 256);
          winSpectra.push(pdWindowSpectrum(win.wins[i].tMin, w));
          if (!(w.lfhf != null && isFinite(w.lfhf))) continue; // the admission test for BOTH the bands and the ratio
          sh.push(w.hf);
          sl.push(w.lf);
          sv.push(w.vlf);
          slh.push(w.lfhf); // §5.2 — per-segment RATIO
          if (w.lfPeakHz != null) slp.push(w.lfPeakHz);
          if (w.hfPeakHz != null) shp.push(w.hfPeakHz);
          if (w.vhf != null) svh.push(w.vhf);
          if (w.spanSec != null) ss.push(w.spanSec); // 198 S3 — the span this window's own bands were drawn over
          if (w.respRate != null && w.respRate > 0) srr.push(w.respRate); // ∅ N1-34: a window with no HF peak carries null, and null is not a rate
        }
        // DEEP-AUDIT-2026-07-14 §3: define tp as the band SUM, not a 4th independent median — the
        // Task-Force identity vlf+lf+hf==totalPower must hold EXACTLY (median(tp_i) ≠ Σ median(band_i)),
        // mirroring ECGDex:601 / PpgDex. Otherwise Total Power + the HF/LF fraction bars (hf/(tp||1))
        // surface numbers that don't reconcile with the bands beside them (~5–20 % on overnight). The
        // per-segment tp (w.tp) is therefore no longer collected — it never survived the median anyway.
        const _wh = sh.length ? _pdBandMs2(medianOf(sh)) : null,
          _wl = sh.length ? _pdBandMs2(medianOf(sl)) : null,
          _wv = sh.length ? _pdBandMs2(medianOf(sv)) : null;
        /* §5.2 — LF/HF IS A PER-SEGMENT QUANTITY, so a night is the MEDIAN OF THE RATIOS, never the
         ratio of the band medians. The Task Force defines LF/HF within one stationary ~5-min spectrum;
         aggregating a night therefore means summarising per-segment ratios, and by Jensen a
         ratio-of-medians differs from a median-of-ratios whenever the per-epoch distribution is skewed
         — which it is on every overnight (measured 4.7 %–18.7 % apart across 13 real nights). It is
         also right-skewed, so the median of the ratios is the appropriate summary.
         ECGDex (`median(epochs.map(e => e.lfhf))`) and PpgDex (`median(lhA)`) already do this; PulseDex
         was the 1-of-3 outlier, and the Integrator read all three into ONE `hrvConsensus.lfhf` spread —
         publishing a purely DEFINITIONAL gap as sensor disagreement on identical beat truth. */
        winSpec = {
          hf: _wh,
          lf: _wl,
          vlf: _wv,
          tp: sh.length && _wv != null && _wl != null && _wh != null ? _wv + _wl + _wh : null,
          lfhf: slh.length ? +medianOf(slh).toFixed(3) : null,
          lfPeakHz: slp.length ? +medianOf(slp).toFixed(4) : null,
          lfPeakReason: slp.length ? null : 'no admitted 5-min window held a peak in the 0.04–0.15 Hz band',
          hfPeakHz: shp.length ? +medianOf(shp).toFixed(4) : null,
          hfPeakReason: shp.length ? null : 'no admitted 5-min window held a peak in the 0.15–0.4 Hz band',
          vhf: svh.length ? _pdBandMs2(medianOf(svh)) : null,
          vhfReason: svh.length ? null : 'no admitted 5-min window reached a 0.5 Hz Nyquist, so none holds the whole VHF band',
          respRate: srr.length ? +medianOf(srr).toFixed(1) : null,
          windows: sh.length,
          spanSec: ss.length ? +medianOf(ss).toFixed(1) : null,
          segs: win.segs.length
        }; // ∅ N1-34: no window produced a rate, which is not a rate of 0
      }
    }

    const ls = lombScargle(longRec ? repSeg : _hv);
    /* 198 S2 — THE SPECTRUM REFUSES WITH THE TIME-DOMAIN FAMILY. `_pdRefuses` nulled `rmssd`,
       `sdnn` and `pnn50` and left `tp`, `vlf`, `lf`, `hf` and `lfhf` published with no reason beside
       them, so a record refused for a clock seam or an ectopic run still shipped a frequency block a
       reader would read as measured. The spectrum is drawn from the same intervals the time-domain
       family refused, so one refusal governs both, and the export carries `hrvReason` on the block
       (`frequency.reason`). This is the half of B1 that PR #6719 left published. */
    /* MSX-32 — A CUT SERIES HAS NO WHOLE-RECORD SPECTRUM. `lombScargle` builds its time axis from the
       sum of the intervals, so a removed run would move every later beat. The window road drops the
       windows that a run touches and keeps its spectrum. With no window road the bands refuse. */
    const _specRefuses = _pdRefuses || (!!_runEx.keep && !winSpec);
    const _specReason = _pdRefuses ? _drop.reason : _specRefuses ? 'ectopic-run' : null;
    const sp = _specRefuses
      ? { tp: null, hf: null, lf: null, vlf: null, windows: null, basis: null, spanSec: null }
      : winSpec
        ? { tp: winSpec.tp, hf: winSpec.hf, lf: winSpec.lf, vlf: winSpec.vlf, windows: winSpec.windows, basis: 'window-median', spanSec: winSpec.spanSec }
        : { tp: ls.tp, hf: ls.hf, lf: ls.lf, vlf: ls.vlf, windows: ls.tp == null ? 0 : 1, basis: 'whole-record', spanSec: ls.spanSec };
    const ans = ansBalance(sp.hf, sp.lf);
    const _pk = winSpec || ls; // MET-8e — the spectrum the bands came off

    /* ∅ CONVENTION — THIS NODE PUBLISHES THE WHOLE-RECORD RATE, AND THE EXPORT SAYS SO.
       Three window-median statistics sat here with no reader: `_dispHr`, `dispMeanRR`, and the
       `_cMeanRR` the composite road built from `dispMeanRR`. The node computed the night median HR
       and the night median mean RR, then dropped both. The `disp*` family that survives feeds the
       composite estimators alone (`cRm`/`cSd`/`cPn`), and no estimator takes a rate or an interval.
       The record and the export publish `hr = 60000 / mean(RR)` and `meanRR = mean(RR)` over the
       whole record, and `hrv.time.windowNote` names that convention in words.
       ECGDex and PpgDex publish the epoch median in the same export slot, so the three nodes differ.
       PulseDex declares its choice, and the per-window `hr` and `meanRR` still travel in `windows[]`
       and in `timeseries.epochs[]`. A consumer who wants the night median computes it from published
       data. I removed the dead statistics rather than wiring them: wiring `hr` moves a published
       number against its own note, and wiring `meanRR` disagrees with both siblings. A test group
       pins the convention, so a later session reads this note first. */
    const cSd = longRec ? dispSd : sdnn,
      cRm = longRec ? dispRm : rm;
    /* §2e: the composites refuse on the SAME refusal, and `cRm == null` is the test because the
       window medians above can put a number back where the whole-record statistic refused. Two of the
       three refusal reasons carry into those medians and the third drops its own windows:
         · `clock-seam` and `record-discontinuous` — `windowAnalysis` runs under the seam scan, which
           drops the windows the seam falls in, so `dispRm`/`dispSd` follow the whole-record null (when
           every window drops, fewer than 3 remain and the initialiser `dispRm = rm` stands).
         · `ectopic-run` — `windowAnalysis` drops each window that holds a beat of a refused run
           (Tern #11556, PU-4) and lists it on `ectopicRunWindows`, so on a long record the
           composites compute from the median over the windows the run did not touch. The earlier
           form kept those windows, and a median over them held intervals this file manufactured.
       Feeding null into them fabricates: cohEst → NaN, lnR → −Infinity. The composite is null; the named hrvReason (exported
       below) explains it. */
    const _hrvRefused = cRm == null || cSd == null;
    const coh = _hrvRefused ? null : cohEst(cRm, cSd);
    const sdsdv = _pdNoDiff ? null : sdsd(_hv, _hbD); // §8: SD1/SD2 spread is SDSD (÷N−1), not rMSSD — unified with ECGDex/PpgDex
    /* MET-8c — symbolic dynamics reads the representative window and its own removal mask. A refused
       record refuses it only where that window IS the whole record, the rule DFA and SampEn follow on
       the app road. The refusal then carries the record's own reason. */
    const symDyn = _pdRefuses && repSeg === _hv ? { p0V: null, p1V: null, p2LV: null, p2UV: null, words: null, reason: _drop.reason } : symbolicDynamics(repSeg, repBrk);
    /* MET-8d — multiscale entropy reads the whole record, split at each removed member. A refused
       record refuses it, and the refusal carries the record's own reason. */
    const mse = _pdRefuses ? { curve: null, ci: null, n: null, reason: _drop.reason } : multiscaleEntropy(_hv, _hb);
    const ulfR = _pdRefuses ? { ulf: null, spanH: null, bins: null, reason: _drop.reason } : ulfPower(_hv, _runEx.keep ? _runEx.keep.map((i) => times[i]) : times); // MET-8f
    /* ∅ The Poincare pair refuses with the trio above. `sd2(null, r)` reads
       `Math.sqrt(Math.max(0, 2*s*s - r*r/2))`, and `null * null === 0`, so an unguarded refusal
       publishes SD2 = 0 beside a real SD1 — a pair no ellipse can hold, because SD2 never sits under
       SD1. SD1 is SDSD/sqrt(2), the beat-to-beat twin of the rMSSD that just refused, so it cannot
       stand over the seam either. */
    /* ∅ API sweep F036 — the pair also refuses on its own input. `sdsd` reads null below two read
       differences, and then `sd1(null)` is 0 and `sd2` treats the absent SDSD as 0. */
    const _sdPairOk = !_pdRefuses && sdsdv != null && sdnn != null;
    const sd1v = _sdPairOk ? +sd1(sdsdv).toFixed(2) : null,
      sd2v = _sdPairOk ? +sd2(sdnn, sdsdv).toFixed(2) : null;
    /* `lnR` refuses a non-positive or absent rMSSD, so the rounding must read the refusal first:
       `null.toFixed` throws. The app road carries the same two lines. */
    const _lnRm = lnR(cRm);
    const lnrm = _lnRm == null ? null : +_lnRm.toFixed(3);
    const lnrmReason = lnRReason(cRm, rm) ?? (cRm == null && !_pdRefuses ? _diff.reason : null);
    // 198 S2 — the ratio is drawn from the same spectrum, so it refuses with the bands above.
    const lfhfv = _specRefuses ? null : winSpec ? winSpec.lfhf : ls.lfhf;

    // EXPORT-IDENTITY §2.1 / -FOLLOWUPS §1: deterministic, identity-free recording handle.
    // If the input was already a SignalFrame the adapter stamped its contentId (toSignalFrame);
    // otherwise (app/headless {intervals,…} path) compute it from the SAME normalized RAW
    // intervals + t0Ms the frame carries, via the CORE SignalFrame.computeContentId
    // (signal-frame.js is bundled into PulseDex for this) — both paths yield the SAME id.
    const _cid =
      input && typeof input === 'object' && typeof input.contentId === 'string'
        ? input.contentId
        : typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId
          ? SignalFrame.computeContentId({ signalType: 'rr', kind: 'intervals', intervals: f.vals, t0Ms: f.t0Ms, usable: true })
          : null;

    return {
      t0Ms: f.t0Ms,
      offsetMin: f.offsetMin,
      /* §U3: the MID-FILE scan, always. ⚠️ `clockSeams` below is a DIFFERENT instrument and keeps its
         name — it is the two-clock discriminator against the shared 60 s resync bound, and a second
         key of that name here would silently shadow it (one object, one winner). This one reports the
         distribution scan and the windows it refused. */
      clockSeamScan: _drop.summary,
      clockSeamWindows: win && win.seamWins && win.seamWins.length ? win.seamWins : null,
      shortWindows: win && win.shortWins && win.shortWins.length ? win.shortWins : null,
      ectopicRunWindows: win && win.runWins && win.runWins.length ? win.runWins : null,
      contentId: _cid,
      mode,
      modeLabel: MODE_LABEL[mode] || mode,
      longRec,
      durMin: +(durSec / 60).toFixed(1),
      // The two, named apart (FOLLOWUPS-II §1). `durationBasis` says which one `durMin` equals.
      spanMin: spanSec != null ? +(spanSec / 60).toFixed(1) : null,
      recordedMin: +(rrSumSec / 60).toFixed(1),
      durationBasis: _axisEnds && !spanReason ? 'envelope' : 'beat-sum',
      spanReason,
      coverage,
      /* PZ-1 (257 F1) — `coverage` and `recordedMin` sum the CLEAN intervals, so a corrected beat
         counts as measured time. The value stays; the basis and the corrected seconds travel beside
         it. null beside a null coverage: no coverage was taken, so it has no basis. */
      coverageBasis: coverage == null ? null : 'beat-sum-with-corrected',
      correctedSec: cleanR.correctedSec,
      /* ∅ PU-2 — THE AXIS STATES ITS OWN COMPLETENESS, and both keys are measured whenever a stamp
         array arrived: a fully timed record reads `false` and 0, and that 0 is a measurement. With no
         stamp array at all there is no axis to be incomplete, so both answer null rather than 0. */
      timedAxis: _hasStampArray ? timedAxis : null,
      untimedBeats: _hasStampArray ? _nUntimedStamps : null,
      /* The window pass counts the beats it could not PLACE. It is the same absence seen from the
         grid, and it stays separate because a caller can reach `windowAnalysis` on its own. */
      untimedWindowBeats: win ? win.nUntimed : null,
      N,
      /* ∅ N1-33 — THE CLEANER'S OWN COUNT, PUBLISHED, UNDER THE APP ROAD'S OWN TWO NAMES.
         `artifactClean` returns `{ clean, flags, nArt, pct }` and this road used to read `.clean`
         alone, so a record with a fifth of its intervals replaced read exactly like a clean one.
         `pulsedex-app.js:936` already publishes both keys, so the two roads differed on a measured
         fact; one shape now travels from both. The keys are ALWAYS present, because the cleaner
         always ran over every parsed interval — a clean record reads 0, and 0 here is measured. */
      artifactPct: cleanR.pct,
      nArtifact: cleanR.nArt,
      /* PLB-1 (253 F1) — the long-interval census, beside the flagged count that cannot see it. */
      longBeats: cleanR.longBeats,
      // PZ-1 (257 I1) — the flagged beats whose value the cleaner actually moved.
      nReplaced: cleanR.nReplaced,
      replacedPct: cleanR.replacedPct,
      /* 142 F2 — the span the correction replaced, beside the count of what it replaced. */
      repairedSec: cleanR.repairedSec,
      repairedMaxSec: cleanR.repairedMaxSec,
      /* ∅ THE ABSENCE REPORTS ITSELF. `_pdDropAbsent` removed this many non-finite members before the
         cleaner ran, so a consumer can tell 610 beats out of 610 from 610 out of 900. It is null, not
         0, when the input carried no array to count (§∅: a number that was not measured is not 0). */
      nAbsentIn: f.nAbsentIn != null ? f.nAbsentIn : null,
      /* 169 F2 — the 0 ms members the boundary and the parser refused, counted apart from the
         non-finite ones above. null means that no step measured the count (§∅). */
      nZeroIn: f.nZeroIn != null ? f.nZeroIn : null,
      ...(f.synthetic === true ? { synthetic: true } : {}),
      nBlocked: f.nBlocked != null ? f.nBlocked : null,
      blockerColumnAbsent: f.blockerColumnAbsent != null ? f.blockerColumnAbsent : null,
      nCellUnread: f.nCellUnread != null ? f.nCellUnread : null,
      windows: win ? win.wins : null,
      windowSpectra: winSpectra.length && !_specRefuses ? winSpectra : null,
      meanRR: +meanRR.toFixed(1),
      hr,
      /* ∅ null, with the reason NAMED beside them — an absent HRV figure a reader cannot explain is
         only half of the refusal. `hrvReason` is additive and every consumer already guards
         `!= null` on these three (they were nullable via the < 10 beat path before this). */
      sdnn: sdnn == null ? null : +sdnn.toFixed(2),
      rmssd: rm == null ? null : +rm.toFixed(2),
      /* Residue row 2026-12-20-pulsedex-sdsd-high-with-many-premature-beats — the successive
         differences that RMSSD, SDSD, pNN50, pNN20 and HRA read, and the count that a premature beat
         took out. A record whose every difference stood beside a premature beat names that reason. */
      diffsKept: _pdRefuses ? null : _diff.kept,
      diffsPremature: _pdRefuses ? null : _diff.premature,
      diffReason: _pdRefuses ? null : _diff.reason,
      pnn50: pn == null ? null : +pn.toFixed(1),
      pnn20: pn20 == null ? null : +pn20.toFixed(1),
      /* PZ-1 (220 F1, F3) — the pairs `rmssd` and `pnn50` read, and the pairs they skipped because
         each straddles a removed member. `pairsStraddling` is null when an upstream step dropped
         members it did not place (§∅). `nRemoved` sums the removals measured before the cleaner. */
      pairs: _pairs.pairs,
      pairsStraddling: f.straddleKnown ? _pairs.straddling : null,
      /* PLB-1 (253 O1) — of the pairs the metrics READ, the ones carrying a value the cleaner
         wrote. It overlaps `pairs` and changes nothing the metrics do. */
      pairsCorrected: _pairs.corrected,
      nRemoved: _pdRemovedCount(f.nAbsentIn, f.nZeroIn, f.nBlocked),
      hrvReason: _drop.reason,
      /* THE RUN, AND WHETHER IT REFUSED — the shape `clockGaps` already uses. A run under the pool
         width is the ordinary night: the metrics are published and `artifactPct` carries the cost.
         `medianWindowBeats` travels so a reader sees which bound judged the run. */
      ectopicRuns: pdEctopicRuns(cleanR, _runEx, _ectopicRun),
      /* MSX-32 — the count of beats the variability family did not read. 0 is measured. */
      beatsExcluded: _runEx.excludedBeats,
      freqReason: _specReason,
      /* THIS BLOCK IS THE CROSS-CHECK'S OWN, keyed on its own count — a recorded seam publishes in
         `seamState` below, and `n: 0` here beside `hrvReason: 'clock-seam'` would read as a
         disagreement nobody measured. One verdict, two instruments, two blocks of evidence. */
      clockSeams: _drop.cross.seamN > 0 ? { n: _drop.cross.seamN, maxDisagreeMs: Math.round(_drop.cross.seamMaxMs), boundMs: _drop.cross.boundMs } : null,
      /* THE HOLES, AND WHETHER ONE OF THEM REFUSED. `refuses: false` beside a non-zero `n` is the
         ordinary night the ruling describes: the metrics are published and `coverage` carries the
         cost. `limitMs` travels so a reader sees which bound judged the hole. */
      clockGaps:
        _drop.cross.gapN > 0
          ? {
              n: _drop.cross.gapN,
              maxMs: Math.round(_drop.cross.gapMaxMs),
              totalMs: Math.round(_drop.cross.gapTotalMs),
              boundMs: _drop.cross.boundMs,
              limitMs: _drop.cross.limitMs,
              refuses: _drop.recordSplit
            }
          : null,
      seamState: _pdSeam.ann,
      /* 142 F1 — THE TRIPWIRE TRAVELS WHETHER OR NOT IT REFUSED. `maxRun` is the longest run of
         identical neighbouring intervals, `nRuns` counts the runs of at least `minRun`, and `pct` is
         the share of the record those runs hold. A clean night reads `maxRun` 1 or 2 and `nRuns` 0,
         which is a measurement; `null` would say nobody looked. `zeroVariance` is the stronger
         statement that refused the family above. */
      flatRuns: { minRun: _pdFlat.minRun, maxRun: _pdFlat.maxRun, nRuns: _pdFlat.nRuns, beats: _pdFlat.beats, pct: _pdFlat.pct },
      zeroVariance: _pdZeroVar,
      tp: sp.tp,
      hf: sp.hf,
      lf: sp.lf,
      vlf: sp.vlf,
      /* 179 S2 — THE POPULATION TRAVELS WITH THE MEDIANS. `specWindows` counts the windows whose
         spectrum produced both bands and a ratio, and `specBasis` names which road drew them.
         A reader of `lfhf` beside `hf` now holds the count the two summarise. */
      specWindows: sp.windows,
      specBasis: sp.basis,
      /* 198 S3 — THE SPAN REACHES THE READER, NOT ONLY THE WINDOW. `lombScargle` returns the
         elapsed time its own bands were drawn over, and the record-level spectrum dropped it. So a
         300 s whole-record road published a VLF band whose slowest grid bin needs 333 s, and the
         number that says so stayed inside the function. The window road publishes the MEDIAN window
         span, which is the span each admitted band median was drawn over. */
      specSpanSec: sp.spanSec,
      coherence: coh,
      sns: ans.sns,
      psns: ans.psns,
      snsBal: ans.snsBal,
      psnsBal: ans.psnsBal,
      sd1: sd1v,
      sd2: sd2v,
      /* MET-8a — SDSD is the spread SD1 and SD2 are built from, so it refuses on the same refusal.
         `sd2Base` names the series SD2's SDNN reads: the WHOLE cleaned record, where `artifactClean`
         wrote a replacement value over each flagged beat and kept the length. A tool that removes
         those beats in place of replacing them reads a different SD2 on the same record. */
      sdsd: _pdRefuses || sdsdv == null ? null : +sdsdv.toFixed(2),
      guzikIndex: hra ? hra.guzik : null,
      portaIndex: hra ? hra.porta : null,
      hraOffLine: hra ? hra.offLine : null,
      hraReason: hra && !hra.offLine ? HRA_NO_OFFLINE_REASON : null,
      sd2Base: sd2v == null ? null : _runEx.keep ? 'whole-record-runs-excluded' : 'whole-record-artifacts-replaced',
      symDyn0V: symDyn.p0V,
      symDyn1V: symDyn.p1V,
      symDyn2LV: symDyn.p2LV,
      symDyn2UV: symDyn.p2UV,
      symDynWords: symDyn.words,
      symDynReason: symDyn.reason,
      symDynWindow: repSeg === _hv ? 'whole-record' : 'representative-5min',
      symDynWindowTMin: repTMin,
      mseCI: mse.ci,
      mseCurve: mse.curve,
      mseN: mse.n,
      mseReason: mse.reason,
      /* MET-8f — ULF over the whole record, behind its 24 h span gate. */
      ulf: ulfR.ulf,
      ulfSpanH: ulfR.spanH,
      ulfBins: ulfR.bins,
      ulfReason: ulfR.reason,
      /* MET-8e — the band peaks and VHF come off the spectrum the bands came off, and a refused
         record carries its own reason. */
      lfPeakHz: _specRefuses ? null : (_pk.lfPeakHz ?? null),
      lfPeakReason: _specRefuses ? _specReason : _pk.lfPeakHz != null ? null : _pk.lfPeakReason || null,
      hfPeakHz: _specRefuses ? null : (_pk.hfPeakHz ?? null),
      hfPeakReason: _specRefuses ? _specReason : _pk.hfPeakHz != null ? null : _pk.hfPeakReason || null,
      vhf: _specRefuses ? null : (_pk.vhf ?? null),
      vhfReason: _specRefuses ? _specReason : _pk.vhf != null ? null : _pk.vhfReason || null,
      lnrmssd: lnrm,
      lnrmssdReason: lnrmReason,
      rmssdWindows, // D5 — the windows the night medians read, of all published ones
      lfhf: lfhfv
    };
  }

  // Windowed vagal-withdrawal events from a result object.
  // Lifted verbatim from pulsedex-app.js exportGanglior so the app, the unifier and
  // OverDex emit a byte-identical event set (relative+absolute hrv_drop floor,
  // and the short-reading single-event branch — §2 parity).
  // `stress_peak` left with the Stress score (owner 2026-12-23, #19919): its test and its confidence
  // read that score alone. An old export that holds the event still loads.
  /* EVC-1 (Shrike 288 F3) · AN EVENT NOBODY COULD PLACE IS COUNTED, NEVER DROPPED IN SILENCE.
     The whole body sat under `if (t0 != null)`, so a recording with `t0Source: 'none'` returned `[]`
     before it read the window list, and the export published that empty array with no count. An
     empty list reads as a quiet night. The impulse tests now run on their own, and a test that
     fires with no stamp raises a WITHHELD count under its own named reason instead of a push.
     `census` is an OPTIONAL out-parameter, last in the signature, so the published
     `PulseDex.eventsFromResult(r)` keeps its array return and its one-argument shape. */
  function pdEventsFromResult(r, census) {
    const t0 = r.t0Ms,
      ev = [];
    const _wh = { 'no-date-anchor': 0, 'no-window-stamp': 0 };
    {
      /* A window with a measured rMSSD and no `tMin` is a measurement this road cannot place.
         A window with no rMSSD measured nothing, so it is absent and not withheld.
         ⚠️ `Number.isFinite`, NEVER the global `isFinite`: `isFinite(null)` is TRUE, because the
         global coerces and `+null` is 0. `pdWindows` writes `{ rmssd: null, hr: null, reason }` for
         every REFUSED window, so the global guard admitted those windows to `wins`. Two things
         followed: the `rms` median ran over a list holding nulls, which the `(a, b) => a - b`
         comparator sorts as zeros; and `w.rmssd < 0.7 * med` read `null` as 0, so a refused window
         pushed an `hrv_drop` of its own at conf 0.92, with `meta.rmssd: null` beside it. That is
         board #6802's defect on the window road — the comment below states the median's discipline
         and the guard above it could not keep it. */
      const measured = (r.windows || []).filter((w) => Number.isFinite(w.rmssd));
      const wins = measured.filter((w) => Number.isFinite(w.tMin));
      _wh['no-window-stamp'] = measured.length - wins.length;
      if (wins.length) {
        const rms = wins.map((w) => w.rmssd),
          /* ∅ A ZERO WINDOW-MEDIAN IS NO LEVEL TO DROP FROM (board #6802). The old `|| 1` put a
             1 ms divisor here, so every window of a flat record cleared `0 < 0.7`. The bus then took
             one maximum-confidence `hrv_drop` per window, each carrying `medianRMSSD: 1`. Nobody
             measured that 1. The median stays measured now. The `med > 0` arm below refuses the drop
             instead, and it guards the divisor the way `_estOk` guards its arguments above. The
             in-tree producer writes `rmssd` from an RMS, so it cannot reach a zero median. A caller
             of the published `eventsFromResult` can, and `(0.7 * med - w.rmssd) / (0.7 * med)` is
             then Infinity. */
          med = medianOf(rms);
        wins.forEach((w) => {
          const tMs = t0 == null ? null : t0 + w.tMin * 60000;
          if (med > 0 && w.rmssd < 0.7 * med && w.rmssd < 25) {
            if (tMs == null) _wh['no-date-anchor']++;
            else
              ev.push({
                tMs,
                t: _pdClockS(tMs),
                impulse: 'hrv_drop',
                node: 'PulseDex',
                conf: +Math.max(0.4, Math.min(0.92, (0.7 * med - w.rmssd) / (0.7 * med))).toFixed(2),
                meta: { rmssd: w.rmssd, medianRMSSD: +med.toFixed(1), hr: w.hr, position: null }
              });
          }
        });
      } else if (r.rmssd != null) {
        if (r.rmssd < 20) {
          if (t0 == null) _wh['no-date-anchor']++;
          else ev.push({ tMs: t0, t: _pdClockS(t0), impulse: 'hrv_drop', node: 'PulseDex', conf: 0.55, meta: { rmssd: r.rmssd, sdnn: r.sdnn, position: null } });
        }
      }
    }
    if (census && typeof census === 'object') {
      census.n = _wh['no-date-anchor'] + _wh['no-window-stamp'];
      census.byReason = _wh;
    }
    ev.sort((a, b) => a.tMs - b.tMs);
    return ev;
  }

  // Result object → schema-valid ganglior.node-export. Field ORDER matches the
  // app's historical exportGanglior byte-for-byte (so export-completeness tests +
  // regenerated fixtures stay stable); opts carries the side-effect-free context.
  //   opts.provenance — GangliorProvenance.stamp() | null   (key always present)
  //   opts.kernel     — { VERSION, HASH } | null
  //   opts.ingest     — { adapter, vendor, device, via }    (added only when given)
  //   opts.generated  — ISO string (defaults to now at call time)
  function pdBuildNodeExport(r, opts) {
    opts = opts || {};
    /* EVC-1 · the export states how many impulses the writer withheld, and why. The two fields are
       UNCONDITIONAL: a block that appears only when something was lost lets a reader count an
       absent block as a night that lost nothing. */
    const _evWh = {};
    const ev = pdEventsFromResult(r, _evWh);
    const schema = {
      name: 'ganglior.node-export',
      version: '2.0',
      node: 'PulseDex',
      nodeVersion: '1.0',
      bus: 'ganglior',
      generated: opts.generated || new Date().toISOString(),
      provenance: opts.provenance !== undefined ? opts.provenance : null,
      doc: 'PulseDex windowed HRV → Ganglior events. tMs = floating wall-clock ms (UTC getters). null = unknown, never fabricated.'
    };
    if (opts.ingest) schema.ingest = opts.ingest; // adapter provenance (unifier/OverDex path)
    /* A result built before this channel existed, or by a road that read no sidecar, reads as the
       no-sidecar state rather than as zero seams — `_pdSeamState(null, …)` IS that state, so the
       default is the function's own answer and not a literal that could drift from it. */
    const _vSeam = r.seamState || _pdSeamState(null, 0, 0);
    /* ── THE PER-EPOCH SERIES, SO THE FUSION LAYER CAN SEE THIS NODE ────────────────────────────
       Row `2026-11-08-the-pulsedex-export-carries-no-epoch-series`: this export published
       `recording.windows` as a COUNT and carried no `timeseries`, so `integrator-dsp.js:735` lifted
       0 epochs for the RR node, its three-cornered-hat fit reported 0 channels, and nothing named
       the loss. INTEGRATOR-THREE-CORNERED-HAT §2 states the contract: a node publishes
       `timeseries.epochs[]`, the Integrator lifts it into `rec.series.hrvEpochs`, and a node with no
       epoch grid carries none.

       THE INTEGRATOR'S MAP IS A WHITELIST (`tMin`, `rmssd`, `hr`, `hrStat`, `motionIndex` —
       `integrator-dsp.js:747`), so a label has to travel HERE or it never leaves the node. ECGDex
       shipped `hrStat` inert exactly that way, and every committed golden read `undefined`
       (`ecgdex-dsp.js:7364`). `rate-of-mean` is this node's honest statistic, because
       `windowAnalysis` computes `hr = 60000 / mean(RR)` (:1452) — the same statistic ECGDex and
       PpgDex (`ppgdex-dsp.js:5696`) declare. Without the label the HR-hat differences three legs
       that do not agree on the question.

       NO `motionIndex`: an RR stream carries no accelerometer, so the key stays ABSENT rather than
       zero (§∅), and the Integrator's co-motion rho simply has no leg from this node.

       A window the seam scan refused never entered `r.windows`, because it describes two stretches
       of signal (owner ruling 2026-09-17). `recording.clockSeamWindows` lists it with its reason, so
       the hole in this series is reported THERE and is never interpolated here. */
    const _pdEpNz = (v) => (v != null && isFinite(v) ? v : null);
    const _pdEpochs = (r.windows || [])
      .filter((w) => w && w.tMin != null && isFinite(w.tMin))
      .map((w) => ({
        tMin: w.tMin,
        hr: _pdEpNz(w.hr),
        hrStat: 'rate-of-mean',
        rmssd: _pdEpNz(w.rmssd),
        sdnn: _pdEpNz(w.sdnn),
        pnn50: _pdEpNz(w.pnn),
        meanRR: _pdEpNz(w.meanRR),
        measuredSec: _pdEpNz(w.measuredSec),
        beats: _pdCount(w.beats),
        /* 169 F1 — the share of this epoch's beats the cleaner replaced, carried from the window
           row. A consumer that fuses an epoch can then weight it by how much of it is ours. */
        nReplaced: _pdEpNz(w.nReplaced),
        replacedPct: _pdEpNz(w.replacedPct)
      }));
    return {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema,
      recording: {
        source: 'rr',
        ...(r.synthetic === true ? { synthetic: true } : {}),
        contentId: r.contentId ?? null,
        startEpochMs: r.t0Ms ?? null,
        offsetMin: r.offsetMin ?? null,
        /* 169 F3 — WHERE THE START CAME FROM, BESIDE THE START ITSELF.
           `content` means a stamp in the rows, `filename` means a 14-digit stamp in the file name
           (Clock Contract §4 anchor 2), and `none` means the app looked in both and found neither.
           `null` is a FOURTH answer and not a synonym for `none`: it says no step measured the
           source, which is what `pdComputeResult` reports, because the pure road never sees a file
           name. A reader that cannot tell a filename anchor from a content stamp cannot judge the
           fusion weight of the night. */
        t0Source: r.t0Source ?? null,
        durationMin: r.durMin,
        clockSeamScan: r.clockSeamScan ?? null,
        ...filePartsKeys(r),
        ...(r.clockSeams ? { clockSeams: r.clockSeams } : {}),
        ...(r.clockGaps ? { clockGaps: r.clockGaps } : {}),
        ...(r.ectopicRuns ? { ectopicRuns: r.ectopicRuns } : {}),
        /* N1-33: the share the cleaner replaced travels WITH the metrics it shaped. Both roads set
           these, so a `null` here names a result object from neither — never a clean record. */
        artifactPct: r.artifactPct ?? null,
        nArtifact: r.nArtifact ?? null,
        /* PLB-1 (253 F1) — the intervals a dropped beat made long, which the flagged count above
           cannot see: a bridged run sets its own local median and passes the deviation test. */
        longBeats: r.longBeats ?? null,
        // PZ-1 (257 I1) — of the flagged beats, the ones whose value moved.
        nReplaced: r.nReplaced ?? null,
        replacedPct: r.replacedPct ?? null,
        /* 142 F1 — identical-neighbour runs, counted by run length. A reader can then tell a flat
           night from a measured one without re-deriving it from the intervals. */
        flatRuns: r.flatRuns ?? null,
        /* 142 F2 — a count of corrected beats hides a hole's LENGTH, so the span travels beside it.
           null means that no step measured it, never a record the cleaner left alone. */
        repairedSec: r.repairedSec ?? null,
        repairedMaxSec: r.repairedMaxSec ?? null,
        /* B5: the two removals BEFORE the cleaner, named by where each happened. `nBlocked` is the
           device's own invalid flag, counted by the parser; `nAbsent` is the non-finite members the
           boundary dropped. null means that no step measured the count, never a clean record. */
        nBlocked: r.nBlocked ?? null,
        /* RW-1: `blockerColumnAbsent` true means that no blocker column was read, so `nBlocked 0`
           is no measured zero. `nCellUnread` counts the rows whose interval cell held no number. */
        blockerColumnAbsent: r.blockerColumnAbsent ?? null,
        nCellUnread: r.nCellUnread ?? null,
        nAbsent: r.nAbsentIn ?? null,
        /* 169 F2 — a third removal, named by what it was: an interval the writer wrote as 0 ms or
           less. It is not a beat, so it never reaches `beats`, `meanRR` or `hr`. */
        nZero: r.nZeroIn ?? null,
        ...(r.clockSeamWindows ? { clockSeamWindows: r.clockSeamWindows } : {}),
        ...(r.shortWindows ? { shortWindows: r.shortWindows } : {}),
        ...(r.ectopicRunWindows ? { ectopicRunWindows: r.ectopicRunWindows } : {}),
        /* FOLLOWUPS-II §1 — `durationMin` is kept for the envelope consumers that already read it
           (`adaptEnvelopeNode`), and these three say what it actually IS. `spanMin` null ⇒ the stream
           carries no wall clock, so it has no envelope and `coveragePct` is null too: absent, not 100. */
        spanMin: r.spanMin ?? null,
        recordedMin: r.recordedMin ?? null,
        durationBasis: r.durationBasis ?? null,
        spanReason: r.spanReason ?? null,
        mode: r.mode,
        modeLabel: r.modeLabel,
        longRecording: r.longRec,
        /* ∅ API sweep F040 — no window pass ran, so no window count: null, as `hrv.time.epochs` reads. */
        windows: Array.isArray(r.windows) ? r.windows.length : null,
        beats: r.N,
        /* ∅ A7 (Tern batch 69) — THE REASON TRAVELS WITH THE ABSENCE. `hrv.time` below carries six
           nulls on a refused record, and this block carried the seam COUNT alone, so a consumer had
           to infer the refusal from `validity.seams` and the review card inferred nothing. The key
           is UNCONDITIONAL, under the same ruling the seam channel takes: a key that appears only on
           a refused record lets a reader count an absent key as a clean record. A published record
           reads `null`, which is the honest shape of "nothing refused". */
        hrvReason: r.hrvReason ?? null,
        coveragePct: r.coverage,
        // PZ-1 (257 F1) — `coveragePct` counts corrected beats as time, and these two say so.
        coverageBasis: r.coverageBasis ?? null,
        correctedSec: r.correctedSec ?? null,
        /* ∅ `coveragePct` says how much of the envelope the beats filled. It cannot say that the
           envelope itself was measured over a stamp column with holes in it, so the count travels
           beside it: `untimedBeats` 0 is a whole axis, a number is the beats no clock placed, and
           `null` is a stream that carried no stamp column at all. */
        untimedBeats: r.untimedBeats ?? null,
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). An RR stream is a list of intervals with one device clock behind
           it and no host stamp column, so there is no second clock to discipline the rate against.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        /* The U3 tripwire IS this node's seam instrument (`clockSeamScan`, distinct from the
           `clockSeams` cross-check), so its count travels here instead of being borrowed from a
           resync detector an RR stream has no way to run. A refused scan passes its reason. */
        timing:
          typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock
            ? DexExport.timingBlock({
                seams: r.clockSeamScan ? r.clockSeamScan.seams : null,
                seamsReason: r.clockSeamScan ? r.clockSeamScan.reason : null
              })
            : null,
        /* ── THE BOX-RECORDED SEAM CHANNEL, UNCONDITIONAL (owner ruling 2026-11-05) ──────────────
           Present on EVERY export, including a night with no sidecar: a block that appears only when
           a sidecar was read lets a reader count absent blocks as clean nights, which is the zero this
           ruling exists to forbid. `seams: null` with `seamsReason: 'no-seam-sidecar'` is the honest
           shape of a night nobody recorded seams for. The vocabulary is pre-stated and closed —
           `no-seam-sidecar`, `sidecar-empty` (the file is there and holds nothing), `seam-rows-unplaced`, `seams-unplaced-on-axis`,
           `seam-basis-no-device-clock`, `seam-sidecar-unreadable`, `seam-count-disagrees` (the final line states a seam and no row holds one), or `null` beside a measured count — and the same keys ECGDex,
           PpgDex and MotionDex publish, plus this node's `seamsFlatRows` (see `_pdSeamState`). */
        validity: {
          seams: _vSeam.seams,
          seamsExamined: _vSeam.examined,
          seamsPlaced: _vSeam.placed,
          seamsUnplaced: _vSeam.unplaced,
          // rows of the file that this reader did not keep, also beside a good row
          seamsRejectedRows: _vSeam.rejectedRows ?? null,
          seamsFlatRows: _vSeam.flatRows,
          seamsBoundMs: _vSeam.boundMs,
          seamsStream: _vSeam.stream,
          seamsDeviceAxis: _vSeam.deviceAxis,
          seamsReason: _vSeam.reason
        }
      },
      hrv: {
        time: {
          rmssd: r.rmssd,
          sdnn: r.sdnn,
          pnn50: r.pnn50,
          pnn20: r.pnn20 ?? null,
          // Present only when the successive-difference metrics refused alone: too few pairs stand clear of an early beat.
          ...(r.diffReason ? { rmssdReason: r.diffReason, diffsKept: r.diffsKept ?? null, diffsPremature: r.diffsPremature ?? null } : {}),
          hr: r.hr,
          meanRR: r.meanRR,
          lnRMSSD: r.lnrmssd,
          // Null when the value is there, or when `rmssd: 0` or the reason of the block explains it.
          lnRMSSDReason: r.lnrmssdReason ?? null,
          /* PZ-1 (220 F3) — THE COUNTS TRAVEL INSIDE THE BLOCK. The Integrator and HRVDex read this
             block alone, so a count that sat only in `recording` never reached them. `pairs` is
             what `rmssd` and `pnn50` read; `pairsStraddling` is what they skipped (null when an
             upstream drop was not placed). `epochs` is the 5-min window rows, null with no window pass. */
          beats: r.N ?? null,
          pairs: r.pairs ?? null,
          pairsStraddling: r.pairsStraddling ?? null,
          nRemoved: r.nRemoved ?? null,
          // MSX-32 — the beats of refused runs that `rmssd`, `sdnn` and the pair counts left out.
          beatsExcluded: r.beatsExcluded ?? null,
          epochs: Array.isArray(r.windows) ? r.windows.length : null,
          units: 'ms',
          windowNote:
            'rmssd/sdnn/pnn50/pnn20/hr/meanRR are WHOLE-RECORD. lnRMSSD is the representative 5-min epoch median on overnight recordings (short recs: whole-record) — the value HRV interpretation uses, so it is deliberately NOT ln(rmssd) above. DEEP-AUDIT-II §3.5. (ECGDex mirrors the opposite convention — its rmssd/sdnn/pnn50 are the epoch medians and it exports wholeRecordRMSSD alongside.)' +
            pdMedianShare(r)
        },
        /* 198 S2 — the block carries the SAME reason the time-domain family carries, so an absent
           band is explained where it sits. `null` on a published record means the spectrum ran. */
        frequency: {
          lf: r.lf,
          hf: r.hf,
          vlf: r.vlf,
          lfhf: r.lfhf,
          windows: r.specWindows ?? null,
          basis: r.specBasis ?? null,
          spanSec: r.specSpanSec ?? null,
          reason: r.freqReason ?? r.hrvReason ?? null,
          lfPeakHz: r.lfPeakHz ?? null,
          hfPeakHz: r.hfPeakHz ?? null,
          vhf: r.vhf ?? null,
          ...(r.lfPeakHz == null && r.lfPeakReason ? { lfPeakReason: r.lfPeakReason } : {}),
          ...(r.hfPeakHz == null && r.hfPeakReason ? { hfPeakReason: r.hfPeakReason } : {}),
          ...(r.vhf == null && r.vhfReason ? { vhfReason: r.vhfReason } : {}),
          ulf: r.ulf ?? null,
          ulfSpanH: r.ulfSpanH ?? null,
          ulfBins: r.ulfBins ?? null,
          ...(r.ulf == null && r.ulfReason ? { ulfReason: r.ulfReason } : {})
        },
        poincare: {
          sd1: r.sd1,
          sd2: r.sd2,
          sdsd: r.sdsd ?? null,
          sd2Base: r.sd2Base ?? null,
          guzikIndex: r.guzikIndex ?? null,
          portaIndex: r.portaIndex ?? null,
          ...(r.guzikIndex == null && r.hraReason ? { hraReason: r.hraReason } : {})
        },
        symbolicDynamics: {
          symDyn0V: r.symDyn0V ?? null,
          symDyn1V: r.symDyn1V ?? null,
          symDyn2LV: r.symDyn2LV ?? null,
          symDyn2UV: r.symDyn2UV ?? null,
          words: r.symDynWords ?? null,
          window: r.symDynWindow ?? null,
          windowTMin: r.symDynWindowTMin ?? null,
          ...(r.symDyn0V == null && r.symDynReason ? { reason: r.symDynReason } : {})
        },
        mse: {
          mseCI: r.mseCI ?? null,
          curve: r.mseCurve ?? null,
          n: r.mseN ?? null,
          ...(r.mseCI == null && r.mseReason ? { reason: r.mseReason } : {})
        }
      },
      /* ATTACHED ONLY WHEN NON-EMPTY, so a record with no analysable window carries no field,
         rather than an empty array a consumer would read as "measured, and flat". */
      ...(_pdEpochs.length ? { timeseries: { epochs: _pdEpochs } } : {}),
      // PZ-1 (257 F3) — the corrected-beat share travels with the scores it shaped.
      summary: {
        snsBal: r.snsBal,
        psnsBal: r.psnsBal,
        artifactPct: r.artifactPct ?? null
      },
      ganglior_events: ev,
      nEventsWithheld: _evWh.n,
      eventsWithheldByReason: _evWh.byReason,
      reserved: { doc: 'Awaiting other fleet nodes; null until available.', glucoseCorrelation: null, glucoseSource: 'GlucoDex' }
    };
  }

  // ═════════════════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST — reload PulseDex's OWN ganglior.node-export as a review-mode
  //  clinical VIEW (SELF-INGEST-FOLLOWUPS-2026-07-03 · PulseDex pass). PURE +
  //  DOM-FREE: detect → guard-own-kind → unwrap → mark reviewMode → return the
  //  provenance / kernel / events VERBATIM. NEVER recomputes and NEVER calls
  //  GangliorProvenance.stamp() — a reload is a VIEW of a past computation, stamped
  //  with the build that MADE it, not a fresh one (SELF-INGEST §3). The PulseDex
  //  export is single-record and RICH (recording + hrv.{time,frequency,poincare} +
  //  summary), so the review view reads the STORED derived layer directly — no
  //  re-derive; an optional recordings[] wrapper is honored for a multi carrier.
  // ═════════════════════════════════════════════════════════════════════════════════════
  function pulseLoadOwnExport(json) {
    // 1 · detect
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a raw RR/IBI file, or PulseDex\u2019s own .json export.' };
    // 2 · guard own kind — a foreign export is REJECTED with a redirect message, never coerced.
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'PulseDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-PulseDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    // 3 · unwrap — a single-record export IS the element; an optional recordings[] wraps many.
    var carrier = Array.isArray(json.recordings) ? json.recordings : [json];
    var elements = carrier.map(function (el) {
      var e = JSON.parse(JSON.stringify(el)); // deep clone — never mutate the caller
      e._fromExport = true;
      e._reviewMode = true; // 4 · review-mode flags (renderer greys raw panels)
      return e;
    });
    /* gather events: top-level (single-record) else each element's. ∅ §6 — the former
       `((a && a.tMs) || 0)` key read a `t`-only event as 1970-01-01, so an event this path cannot
       place LED the reloaded timeline. The shared key rebuilds the stamp from the element's own
       `recording.startEpochMs`, rolling past midnight, and keeps an unplaceable event last. Each
       element sorts under ITS OWN anchor, so no anchor stands in for another. */
    var _evAnchor = function (el) {
      return el && el.recording ? el.recording.startEpochMs : null;
    };
    var evAll = Array.isArray(json.ganglior_events) ? DexClock.sortEventsByClock(json.ganglior_events, _evAnchor(json)) : [];
    if (!evAll.length)
      carrier.forEach(function (el) {
        if (Array.isArray(el.ganglior_events)) evAll = evAll.concat(DexClock.sortEventsByClock(el.ganglior_events, _evAnchor(el)));
      });
    // 5 · preserve provenance / kernel / derived layer VERBATIM — the view's provenance IS the export's.
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: elements,
      events: evAll,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      recording: json.recording || null,
      hrv: json.hrv || null,
      summary: json.summary || null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: elements.length > 1,
      raw: json
    };
  }

  /* ── THE SUMMARY / SERIES EXPORT PAYLOAD, HEADLESS ──────────────────────────────────────────
     `exportJSON()` in pulsedex-app.js built this payload INLINE, so no committed fixture reached
     it and GATE B could not see a value in it move. #5680 repaired a fabricated altitude factor
     that reached a reader through exactly this road, and the only evidence available was a pin on
     the source text. This builder is the sibling of `pdBuildNodeExport`: ONE implementation that
     the app, a committed fixture and any later road all call.
       list — the recordings, already sorted (the app sorts ascending by t0Ms)
       opts.crossNight — the `ganglior.crossnight` block, computed by the caller from the SAME
                         sorted list (`PulseCross.crossNightBlock`). Absent ⇒ null, never a
                         fabricated aggregate (§∅).
       opts.kernel     — the DexKernel namespace | null
       opts.provenance — GangliorProvenance.stamp() | null   (key always present)
       opts.generated  — ISO string (defaults to now at call time)
     ONE recording returns that recording's own object, less `windowSpectra`: those rows serve the graphs of the page only;
     an empty list returns null, because there is no recording to describe. Field ORDER matches
     the app's historical payload byte-for-byte. */
  function pdBuildSummaryExport(list, opts) {
    opts = opts || {};
    const recs = (Array.isArray(list) ? list : []).map((r) => {
      if (!r || !('windowSpectra' in r)) return r;
      const { windowSpectra, ...rest } = r;
      return rest;
    });
    if (recs.length === 0) return null;
    if (recs.length === 1) return recs[0];
    const generated = opts.generated || new Date().toISOString();
    return {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'PulseDex',
        nodeVersion: '1.0',
        multiRecording: true,
        generated,
        provenance: opts.provenance !== undefined ? opts.provenance : null,
        doc: 'Array of per-recording PulseDex summaries + a ganglior.crossnight v1.0 aggregate header. Each element is the unmodified single-recording object.'
      },
      generated,
      recordingCount: recs.length,
      crossNight: opts.crossNight !== undefined ? opts.crossNight : null,
      recordings: recs
    };
  }

  // Public namespace — the headless surface the orchestrator + app both call.
  // biome-ignore lint/correctness/noInvalidUseBeforeDeclaration: a hoisted `var` reads as `undefined` here, never a dead zone — the idiom adopts the namespace the bundle may already have defined
  var PulseDex = typeof PulseDex !== 'undefined' && PulseDex ? PulseDex : {};
  PulseDex.compute = function (input, opts) {
    const r = pdComputeResult(input);
    if (!r) return null;
    opts = opts || {};
    return pdBuildNodeExport(r, { provenance: opts.provenance !== undefined ? opts.provenance : null, kernel: opts.kernel || null, ingest: opts.ingest || undefined, generated: opts.generated });
  };
  PulseDex.computeResult = pdComputeResult;
  PulseDex.beatMetrics = pdBeatMetrics; // COH-L1 — the whole-record rule alone, for the cohort lanes
  PulseDex.buildNodeExport = pdBuildNodeExport;
  PulseDex.buildSummaryExport = pdBuildSummaryExport;
  PulseDex.eventsFromResult = pdEventsFromResult;
  PulseDex.loadOwnExport = pulseLoadOwnExport; // SELF-INGEST reload (review-mode clinical view)
  // scrub-for-sharing → the SHARED dexScrubExport (D1); lazy delegate so co-load order is irrelevant.
  PulseDex.scrubExport = function (env) {
    if (typeof DexExport !== 'undefined' && DexExport && typeof DexExport.scrubExport === 'function') return DexExport.scrubExport(env);
    if (typeof dexScrubExport === 'function') return dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('PulseDex export refused: the shared scrub did not load.');
  };
  // Pure RR parser exposed on the namespace so the co-load host (signal-orchestrate §3)
  // can hand it to the polar/coospo/wahoo RR adapters via ctx.parseRRInput WITHOUT a
  // bare global — in the namespaced realm `parseRRInput` no longer sprays onto window.
  PulseDex.parseRRInput = parseRRInput;

  // ── public namespace (always) ──
  root.PulseDex = PulseDex;

  // ── app back-compat: re-export the bare DSP globals UNLESS co-loaded namespaced ──
  // ESM-MIGRATION Phase 4: the bare-helper surface, exposed ON the namespace so the ESM UI
  // modules destructure it explicitly (const { … } = window.PulseDex._bare) instead of depending
  // on the bare-global spray below — which now serves ONLY the non-namespaced classic realms
  // (the test suite + the six workers, a deliberate test-access surface, not debt).
  var BARE = {
    tzOffset,
    _ckP2,
    _ckNumEpoch,
    _ckZoneMin,
    _ckDMY,
    parseTimestamp,
    fmtClock,
    fmtDate,
    fmtDateTime,
    mean,
    std,
    rmssd,
    pnn50,
    pnn20,
    hraIndices,
    symbolicDynamics,
    multiscaleEntropy,
    ulfPower,
    nn50c,
    sdsd,
    pdWindowMedians,
    pdWindowSpectrum,
    _pdSplitComma,
    pdMedianShare,
    _pdPairs,
    _pdBreakMask,
    pdPrematureBreak,
    pdDiffCensus,
    PD_DIFF_MAX_PREMATURE_SHARE,
    _pdMadeMask,
    _pdLongBeats,
    _pdRemovedCount,
    minmax,
    mxdmn,
    quant,
    modeV,
    amo50,
    sd1,
    sd2,
    lnR,
    lnRReason,
    lfHf,
    nu,
    ansBalance,
    cohEst,
    vo2Base,
    vo2Adj,
    altVO2Factor,
    altitudeVO2,
    periodicBreathingIndex,
    siCalc,
    absIdx,
    linfit,
    dfaAlpha1,
    dfaAlpha2,
    sampEn,
    fragmentation,
    prsaCapacity,
    triangularIndex,
    tinn,
    triIdxNormApplies,
    triIdxGrade,
    TRI_MIN_SPAN_MIN,
    lombScargle,
    _pdIntervalColFromHeader,
    _pdIntervalColByRange,
    partKey,
    partsAbsent,
    partsAbsentText,
    partsDoubled,
    partsRefusedText,
    filePartsOf,
    mergeMultipart,
    parseRRInput,
    PD_SYNTH_HEADER,
    parsePdSeams, // SEAM-SIDECAR-CONSUMPTION §4 — the capture-host clock-seam sidecar, PPI/HR legs
    attachPdSeams,
    placeRecordedPdSeams,
    pdSeamVerdict,
    pdClockCross,
    pdDropVerdict,
    pdExcludeRuns,
    pdEctopicRuns,
    PD_RUN_EXCLUDE_MAX_SHARE,
    pdCutNote,
    _pdFlatRunStats, // 142 F1 — identical-neighbour runs, counted by run length
    _pdZeroVariance,
    pdRepVerdict,
    _pdBandMs2, // 179 S2 — one band rounder, so the app and the DSP publish the same ms2

    _pdSeamState,
    _pdSeamScanWith,
    arrMin,
    arrMax,
    medianOf,
    artifactClean,
    beatTimes,
    MODE_LABEL,
    classifyRecording,
    windowAnalysis,
    lineChartSVG,
    pdTrendSeries,
    _pdPearson,
    _pdSeriesStats,
    compareIntervalSeries,
    _pdClockS,
    _pdNormalizeRRInput,
    pdComputeResult,
    pdEventsFromResult,
    pdBuildNodeExport,
    pdBuildSummaryExport,
    pulseLoadOwnExport
  };
  PulseDex._bare = BARE;
  // mutable cross-file state, namespace-proxied — the DSP closure owns `lastResult`; the app
  // module bridges window.lastResult to this on its own page (the guarded window proxy below
  // keeps serving the non-namespaced classic realms).
  Object.defineProperty(PulseDex, 'lastResult', {
    configurable: true,
    get: function () {
      return lastResult;
    },
    set: function (v) {
      lastResult = v;
    }
  });
  // ESM-MIGRATION-FOLLOWUPS-II items 1-2: the bare-global back-compat spray was REMOVED. Every realm is
  // now namespaced — the app pages set __DEX_NAMESPACED__ and destructure `PulseDex._bare`, the test
  // runner co-loads namespaced, and the workers (cohort/qrs) set __DEX_NAMESPACED__ and pull helpers
  // from `PulseDex._bare` explicitly. Nothing consumes a bare `PulseDex` helper or bare `lastResult` any
  // more, so neither the `Object.assign(root, BARE)` spray nor its mutable-state proxy is emitted.
})(/** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this));

// ESM-MIGRATION (deep-3 fan-out): dsp is now a DUAL-MODE module. The IIFE above still attaches
// window.PulseDex (the external node API + every classic co-load consumer — the orchestrators and
// both test runners, which classic-load this file via tools/build-core.js `classicify`) and, when
// not namespaced, the bare-global back-compat spray for the classic UI. This re-export lets the
// owned ESM bundle's pulsedex-app.js `import { PulseDex }` instead of reading window.
export const PulseDex = window.PulseDex;
