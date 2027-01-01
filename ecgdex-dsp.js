/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   ECGDex · DSP ENGINE  (ecgdex-dsp.js)
   ────────────────────────────────────────────────────────────────────────
   One signal in: raw ECG (µV @ 130 Hz). Everything is computed from it.
     · synthetic overnight ECG generator (demo, with ground-truth RR)
     · 5–15 Hz band-pass → Pan-Tompkins R-peak detection
     · sub-sample R-peak refinement (parabolic vertex on band-passed signal)
     · per-beat SQI gate (flatline · kurtosis · two-detector agreement · RR plausibility)
     · NN interpolation, % analyzable night, correction rate
     · full HRV suite (time · Poincaré · Lomb–Scargle freq · DFA · SampEn · fragmentation)
     · 5-min epoch engine + aggregation
     · CVHR (cyclic variation of HR — apnea autonomic signature)
     · EDR (ECG-derived respiration) via R-peak amplitude modulation
     · the stage answer of the built-in stage network (ecgdex-stager.js, read through a global)
     · Ganglior event emission (conf = event strength; the SQI travels beside it)
   No external libraries. Exposes a single global: window.ECGDSP
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  // ─── tiny math ───────────────────────────────────────────────────────────────
  const mean = (a) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  };
  /* ∅ ABSENCE IS NULL. Fewer than two values have no sample SD, and `0` is a LEGAL SD (a perfectly flat
     series), so the old `return 0` told the next caller "measured, and flat" about an input nothing was
     measured on. `null` is the honest answer; every caller either guards the length or rounds through
     `_rmOrNull`. (RESIDUE 2026-10-06-zero-on-empty-dsp-helpers) */
  const std = (a) => {
    if (a.length < 2) return null;
    const m = mean(a);
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / (a.length - 1));
  }; // sample SD (÷N−1) — HRV Task Force / Kubios convention, unified fleet-wide 2026-06-24
  /* `skip` (optional): `skip[i]` truthy ⇒ the pair (i-1, i) is not a successive difference — the two
     beats are separated by a dropout, so real time passed with no signal between them. Absent ⇒ every
     pair, which is the legacy behaviour and every contiguous recording. */
  /* Round-or-null for the absence-bearing helpers: keeps `null` null instead of letting `+null` become
     0 and re-manufacturing the very value §∅ forbids. Same shape as the pg.sd1/sd2 guards below. */
  /* ∅ AND NaN IS NOT `== null`, SO IT WALKED THROUGH. `+NaN.toFixed(3)` stays NaN, and a NaN
     reaching a render surface falls through every comparison to the worst severity, or prints the
     word NaN beside a metric label. Infinity does the same: `.toFixed()` stringifies it and `+`
     turns it back, which is how `validation.dRMSSDPct` once read 65 797.8 (see `_pctDiff` below).
     A non-finite number states no measurement, so this helper answers the absence it exists for.
     Row 2026-11-24-rmornull-passes-nan-into-the-crcplv-surfaces. */
  const _rmOrNull = (v, d) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));
  /* A percent difference against a device reference, refusing instead of manufacturing one. The
     denominator is absent (null) or zero for a 1-beat device record — `rmssd` now returns null there
     and `std` returns 0 — and `x / 0` is Infinity, which `.toFixed()` stringifies to "Infinity" and
     `+` turns back into Infinity. That is how `validation.dRMSSDPct` came to read 65 797.8 (see the
     oracle-ecg-firmware-rr note above). A ratio to an unmeasured or zero reference is not a large
     difference, it is NO difference to report. */
  const _pctDiff = (self, dev, d) => (self == null || dev == null || !(dev > 0) ? null : +((Math.abs(self - dev) / dev) * 100).toFixed(d));
  const rmssd = (a, skip) => {
    let s = 0,
      n = 0;
    for (let i = 1; i < a.length; i++) {
      if (skip && skip[i]) continue;
      const d = a[i] - a[i - 1];
      s += d * d;
      n++;
    }
    /* ∅ ABSENCE IS NULL. `n === 0` means NO successive pair was measured — fewer than two beats, or
       every pair separated by a dropout (`skip`). It does NOT mean "the RMSSD is zero": a 0 is a LEGAL
       RMSSD (perfectly regular RR), so a consumer handed 0 cannot tell a flat-but-measured record from
       one that was never measured — CLAUDE.md §∅, "a consumer cannot null what it cannot distinguish".
       Returning 0 here published `dispRm: 0` and, through Math.log(0), `lnrmssd: -Infinity`. Callers
       guard with the file's `== null ? null : +x.toFixed(n)` idiom (as pg.sd1/sd2 already do). */
    return n ? Math.sqrt(s / n) : null;
  };

  /* ════ CANONICAL CLOCK · CLOCK-UNIFY (duplicated locally per app — Clock Contract §2) ═══════════
   tMs = floating wall-clock ms: the recording's LOCAL civil time encoded as if it were UTC.
   ALWAYS read back via getUTC* getters. Viewer-timezone-independent.
   parseTimestamp(raw,opts) → { tMs, offsetMin } | null. Mirrors the other nodes byte-for-byte so
   ECGDex's stamp handling cannot silently diverge (WP-G truth table). ECGDex's hot ingest path
   (Polar Sensor Logger `timestamp [ms]` epoch column) uses the inline parseTSfloat fast-path, but
   this full mirror is the contract-faithful reference + the public ECGDSP.parseTimestamp export. */
  /* ── §1 CLOCK CONTRACT — single-sourced in clock.js (A5, owner-ratified 2026-07-03;
   OWN-THE-BUILD-FOLLOWUPS §3). The former verbatim mirror block lived here; clock.js now
   carries THE canonical tzOffset + _ckP2/_ckNumEpoch/_ckZoneMin/_ckDMY + parseTimestamp and
   loads BEFORE this file in every
   host + bundle (dex-coload.js / *.src.html). Local aliases keep every internal call site
   and the back-compat re-export tail byte-compatible. ── */
  var _ckP2 = DexClock._ckP2,
    _ckNumEpoch = DexClock._ckNumEpoch,
    _ckZoneMin = DexClock._ckZoneMin,
    _ckDMY = DexClock._ckDMY,
    parseTimestamp = DexClock.parseTimestamp;
  /* ── ONE SEAM BOUND FOR THE WHOLE NODE ───────────────────────────────────────────────────────────
     Hoisted from `ecgTimingResolve` (where it lived as a local) so the ECG stream and its `_ACC`
     COMPANION judge a device-clock seam by the same number. Two constants for one question is how
     they come to disagree — B5's finding, and the ACC parser had no bound at all rather than a
     different one. Its rationale is unchanged and lives at the resync branch that consumes it: the
     device delta and the phone delta track each other across a DROPOUT and disagree only across a
     STEP, and 60 s leaves orders of headroom over the largest real dropout disagreement measured
     (29 s) while the one real step in the corpus disagrees by 2.4e11 ms. */
  var ECG_RESYNC_BOUND_MS = 60000;
  /* `skip` as in `rmssd` — and the DENOMINATOR must shrink with the numerator, or excluding a pair
     silently lowers the percentage instead of leaving it out of the population. */
  const pnn50 = (a, skip) => {
    let n = 0,
      d = 0;
    for (let i = 1; i < a.length; i++) {
      if (skip && skip[i]) continue;
      d++;
      if (Math.abs(a[i] - a[i - 1]) > 50) n++;
    }
    /* ∅ ABSENCE IS NULL. `d === 0` means NO successive pair entered the population — fewer than two
       beats, or every pair separated by a dropout (`skip`). A 0 is a LEGAL pNN50 (no pair differs by
       more than 50 ms), so a consumer handed 0 cannot tell a steady-but-measured record from one
       that was never measured — CLAUDE.md §∅, "a consumer cannot null what it cannot distinguish".
       Siblings `rmssd` and `median` already refuse the same case. Callers round through
       `_rmOrNull`, because `+null.toFixed(1)` throws and `+null` is 0. */
    return d ? (n / d) * 100 : null;
  };
  /* MET-8a — pNN20, the share of successive NN differences over 20 ms (Mietus et al. 2002, Heart,
     doi:10.1136/heart.88.4.378). The same pair population as `pnn50` above: `skip` removes a pair
     from the numerator AND the denominator, and `d === 0` (no pair measured) is null, never 0. */
  /* MET-8c — heart-rate asymmetry over the `pnn50` pair population. A pair is one Poincaré point
     (RR_n, RR_n+1). A point ON the line of identity has no direction, so it leaves both indices.
     Guzik index: the share of the squared distance to the line held by the points above it, where
     RR grows (Guzik et al. 2006, Biomed Tech, doi:10.1515/BMT.2006.054). Porta index: the share of
     the off-line points below it, where RR shrinks (Porta et al. 2008, Am J Physiol Regul Integr Comp
     Physiol, doi:10.1152/ajpregu.00129.2008). Both are 50 % on a symmetric record. A pair across a
     removed member is skipped, as in `pnn50`. With no off-line point both are null, never 50. */
  const HRA_NO_OFFLINE_REASON = 'no successive pair differs, so no point lies off the line of identity';
  const hraIndices = (a, skip) => {
    let up = 0,
      down = 0,
      dAbove = 0,
      dAll = 0;
    for (let i = 1; i < a.length; i++) {
      if (skip && skip[i]) continue;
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
     of all words. A word across a removed member is skipped, so `skip[i]` drops the word that ends at i
     or at i + 1. A window with no range, or with no whole word, is null with its reason, never 0. */
  const SYMDYN_LEVELS = 6;
  const SYMDYN_SHORT_REASON = 'fewer than 3 intervals in the analysed window, so no 3-beat word exists';
  const SYMDYN_FLAT_REASON = 'every interval in the analysed window is equal, so the 6-level quantisation has no range';
  const SYMDYN_SPLIT_REASON = 'no 3-beat word lies inside one unbroken stretch between dropouts';
  const symbolicDynamics = (a, skip) => {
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
      if (skip && (skip[i - 1] || skip[i])) continue;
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
  const pnn20 = (a, skip) => {
    let n = 0,
      d = 0;
    for (let i = 1; i < a.length; i++) {
      if (skip && skip[i]) continue;
      d++;
      if (Math.abs(a[i] - a[i - 1]) > 20) n++;
    }
    return d ? (n / d) * 100 : null;
  };
  /* `skip` as in `rmssd` and `pnn50` — NN50 is the COUNT its sibling percentage is built from, so a
     pair that left the pNN50 population must leave this one too. A gap-spanning interval differs from
     its neighbour by the whole dropout, so every cut pair scored here, and the count read high while
     the percentage beside it did not. */
  const nn50c = (a, skip) => {
    let n = 0,
      d = 0;
    for (let i = 1; i < a.length; i++) {
      if (skip && skip[i]) continue;
      d++;
      if (Math.abs(a[i] - a[i - 1]) > 50) n++;
    }
    /* ∅ ABSENCE IS NULL. `d === 0` means NO pair entered the population. A 0 is a LEGAL NN50 (no pair
       differs by more than 50 ms), so a consumer handed 0 cannot tell a steady-but-measured record
       from one that was never measured — CLAUDE.md §∅. */
    return d ? n : null;
  };
  // ∅ an empty input has no median — `null`, never a 0 that reads as a measured one.
  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  };
  // ∅ same for a quantile of nothing.
  const quant = (a, q) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y),
      i = (s.length - 1) * q,
      l = Math.floor(i),
      h = Math.ceil(i);
    return s[l] + (s[h] - s[l]) * (i - l);
  };
  const arrMin = (a) => {
    let m = Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i];
    return m;
  };
  const arrMax = (a) => {
    let m = -Infinity;
    for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
    return m;
  };
  /* DELETED 2026-08-03 (REGEN-CORPUS-PATH-FOLLOWUPS §4, decided option (a)): local `modeV` (5-ms bins)
     and `amo50` (±25-ms window) used to sit here, dead — no call sites — immediately above the
     `baevskyGeom` (50-ms bins) the exports actually use. FOLLOWUP-FINDINGS P4 left them in place with a
     warning, but a warning does not stop the move it warns about: the obvious thing for a future author
     needing Mode/AMo50 is to reach for the identifiers already named that, and get a DIFFERENT number
     under the same export key — invisible, where P4's original defect was merely null. `baevskyGeom`
     below is THE single source for Mode/AMo50/MxDMn; there is deliberately no second one. The
     `no second Mode/AMo50 implementation` leg in tests/dex-tests.js keeps it that way. */
  // Baevsky geometric inputs (Mode, AMo50, MxDMn) from the NN series — 50-ms bins.
  // THE single source of truth for these three numbers (FOLLOWUP-FINDINGS P4). ECGDex has two
  // node-export builders — `ecgdex-app.js buildV2` (the app's ⬇ Export) and `ecgBuildNodeExport`
  // below (the ORCHESTRATE path, i.e. Data Unifier / OverDex) — and P4's fix originally landed in
  // the app one only. The same recording therefore reached HRVDex with a populated Baevsky-SI
  // through the app and a null one through the Unifier: `hrvdex-dsp.js _envToSeed` reads exactly
  // `tm.amo50 / tm.mode / tm.mxDMn`, so every SI-derived metric (`d_si`, the HTN/BP pieces that
  // read `si`) came out null on that path. Living here means both builders call ONE function, so
  // they cannot drift apart in value the way they drifted apart in presence.
  // Units follow the Welltory convention: mode = modal RR in ms, amo50 = amplitude of the mode
  // in %, mxDMn = variation range in SECONDS. Empty/all-non-finite NN → nulls (honest-null, never 0).
  /* ∅ AN UNMEASURED SURGE HAS NO CONFIDENCE (row
     `2026-12-01-three-ppgdex-and-ecgdex-sites-publish-a-floor-for-an-unmeasured-input`). CVHR surge
     magnitude → likelihood: amplitudes run ~6–22 bpm, mapped monotonically into 0.45–0.95 so a strong
     cyclic surge scores higher than a weak one. SQI no longer leaks into conf — it rides alongside as
     its own field. The line read `Math.min(ampBpm || 0, 24)`, so an ABSENT amplitude published 0.45,
     the floor of this mapping, as a stated confidence, and an absent surge then read within 0.02 of a
     real 6 bpm one. `conf` null is the shape an absent fusion input already has (#6530). The PPGDex
     twin this mapping is calibrated against takes the identical refusal.
     ⚠️ LIVED INSIDE `detectCVHR`'s event loop, where no test could reach it; hoisted here and exported
     for the same reason `_alignDevSeconds` is — its one caller passes an amplitude the detector
     computed, so the refusal is a TRAP, and a trap nothing asserts is removed by the next refactor. */
  function surgeConf(ampBpm) {
    return ampBpm == null || !isFinite(ampBpm) ? null : +Math.max(0.45, Math.min(0.95, 0.45 + Math.min(ampBpm, 24) / 48)).toFixed(2);
  }
  /* ∅ D7 (board #28977) — THE INTERVALS THAT THE GEOMETRY READS. `r.nn` keeps the interval ACROSS a
     hole, and a range takes the longest value, so one hole of 40 s gave a variation range of 40 s and a
     Stress Index near zero. The set is the one `meanRR` and `sdnn` read: no interval across a hole, a
     clock seam or a blanked span. A result that carries only the hole mask uses that mask. A refused
     family holds no interval at all. */
  /** @param {any} r @returns {number[]} */
  function baevskySeries(r) {
    if (!r || r.hrvAbsentReason || !Array.isArray(r.nn)) return [];
    if (Array.isArray(r.nnMeasured)) return r.nnMeasured;
    const gap = r.nnSpansGap;
    return Array.isArray(gap) ? r.nn.filter((_, i) => !gap[i]) : r.nn;
  }
  function baevskyGeom(nn) {
    nn = nn || [];
    if (!nn.length) return { mode: null, amo50: null, mxDMn: null };
    let mn = Infinity,
      mx = -Infinity,
      used = 0;
    const bins = {};
    for (const v of nn) {
      if (!isFinite(v)) continue;
      used++;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      const b = Math.round(v / 50) * 50;
      bins[b] = (bins[b] || 0) + 1;
    }
    // Every value non-finite ⇒ no measurement. Returning 0/NaN here would fabricate one, and
    // `mx - mn` on the untouched ±Infinity seeds would read -Infinity (Clock-Contract §2.6 honesty).
    if (!used) return { mode: null, amo50: null, mxDMn: null };
    let modeBin = 0,
      modeCnt = 0;
    for (const b in bins) {
      if (bins[b] > modeCnt) {
        modeCnt = bins[b];
        modeBin = +b;
      }
    }
    return {
      mode: modeBin, // modal RR, ms
      amo50: +((modeCnt / used) * 100).toFixed(1), // amplitude of mode, %
      mxDMn: +((mx - mn) / 1000).toFixed(3) // variation range, SECONDS (Welltory convention)
    };
  }
  // Geometric Poincaré: SD1/SD2 computed directly from the rotated coordinates of the
  // SAME NN array that gets plotted — guarantees the ellipse matches the scatter cloud.
  // SD1 = SDSD/√2 (short axis, beat-to-beat), SD2 = √(2·SDNN² − SD1²) (long axis).
  /* §∅ — `skip[i]` governs the PAIR (i-1, i), the convention `rmssd`, `pnn50` and `nn50c` take.
     SD1 is a PAIR statistic: it reads adjacency, so a gap-FILTERED array hands it the adjacency the
     cut removed, and the fabricated pair enters the dispersion as a real beat-to-beat step. SD2
     reads `std(base)`, a DISTRIBUTION over the intervals, so it takes the gap-free values; `base`
     defaults to `nn` for a caller whose array already carries no gap interval. */
  function poincareGeo(nn, skip, base) {
    const n = nn.length;
    /* REFUSE (§2.6). sd1/sd2 are `validated` tier, so a fabricated 0 here is a badged claim that
       beat-to-beat variability WAS measured and was zero — the strongest statement this file can
       make, from two beats. Two points cannot define a dispersion at all. */
    if (n < 3) return { sd1: null, sd2: null };
    let ds = 0,
      dc = 0;
    for (let i = 1; i < n; i++) {
      if (skip && skip[i]) continue;
      ds += nn[i] - nn[i - 1];
      dc++;
    }
    /* REFUSE (§∅). The same argument the `n < 3` guard makes, now against the MEASURED pairs: one
       surviving pair cannot define a dispersion either, and the sample SD divides by `dc - 1`. */
    if (dc < 2) return { sd1: null, sd2: null };
    const dmean = ds / dc;
    let dvar = 0;
    for (let i = 1; i < n; i++) {
      if (skip && skip[i]) continue;
      const d = nn[i] - nn[i - 1] - dmean;
      dvar += d * d;
    }
    // §8 (DEEP-AUDIT-2026-07-14): SDSD is the SAMPLE SD of the difference series (÷N−1), unifying the SD1
    // definition fleet-wide (PpgDex √0.5·std(Δ), PulseDex SDSD/√2) — was ÷N (dc), a definitional split with
    // its siblings. Negligible for large N; the fleet now agrees by construction.
    const sdsd = Math.sqrt(dvar / Math.max(1, dc - 1));
    const s1 = sdsd / Math.sqrt(2);
    const _sdBase = base && base.length >= 3 ? base : nn;
    const sdnnv = /** @type {number} */ (std(_sdBase)); // length >= 3 here (refused above), so the SD is measured
    const s2 = Math.sqrt(Math.max(0, 2 * sdnnv * sdnnv - s1 * s1));
    return { sd1: s1, sd2: s2 };
  }

  function linfit(x, y) {
    const n = x.length,
      mx = mean(x),
      my = mean(y);
    let num = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      num += (x[i] - mx) * (y[i] - my);
      den += (x[i] - mx) * (x[i] - mx);
    }
    const slope = den ? num / den : 0;
    return { slope, intercept: my - slope * mx };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SYNTHETIC OVERNIGHT ECG  — builds a ground-truth RR series with realistic
  //  HRV / sleep architecture / CVHR apnea clusters, then renders PQRST morphology
  //  into a µV Int16Array. Returns the ECG plus the ground-truth (device-equivalent)
  //  RR so the self-RR validation has something to compare against.
  // ════════════════════════════════════════════════════════════════════════
  function genSynthetic(opts) {
    opts = opts || {};
    const fs = opts.fs || 130;
    const durSec = opts.durSec || 3 * 3600; // ~3 h compressed overnight by default
    const ambulatory = opts.scenario === 'ambulatory' || opts.ambulatory === true;
    const seedRef = { s: (opts.seed || 20260601) >>> 0 };
    const rnd = () => {
      // xorshift32
      let x = seedRef.s;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      seedRef.s = x >>> 0;
      return (seedRef.s & 0xffffff) / 0x1000000;
    };
    const gauss = () => {
      let u = 0,
        v = 0;
      while (u === 0) u = rnd();
      while (v === 0) v = rnd();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };

    // ── sleep architecture: cycles ~90 min; each cycle dips into deep (N3) then up to REM ──
    const cycleLen = 95 * 60; // sec
    const stageAt = (t) => {
      // returns {mean RR base ms, vagal 0..1, stage}
      if (ambulatory) {
        // sustained daytime exercise: HR climbs ~82 → ~94 bpm across the walk, low vagal,
        // NO sleep architecture. (AMBULATORY-MODE fixture — a walk, not a sleep study.)
        const base = 730 - 90 * Math.min(1, (t / durSec) * 1.2);
        return { base, vagal: 0.3, stage: 'Wake' };
      }
      const ph = (t % cycleLen) / cycleLen; // 0..1 within a cycle
      // descending into deep then ascending to REM near the end of each cycle
      let stage, base, vagal;
      if (t < 7 * 60) {
        stage = 'Wake';
        base = 860;
        vagal = 0.35;
      } // sleep onset
      else if (ph < 0.18) {
        stage = 'N1';
        base = 980;
        vagal = 0.55;
      } else if (ph < 0.4) {
        stage = 'N2';
        base = 1060;
        vagal = 0.72;
      } else if (ph < 0.66) {
        stage = 'N3';
        base = 1135;
        vagal = 0.92;
      } // deep — high vagal, low HR
      else if (ph < 0.82) {
        stage = 'N2';
        base = 1050;
        vagal = 0.7;
      } else {
        stage = 'REM';
        base = 915;
        vagal = 0.42;
      } // REM — sympathetic, irregular
      // slow circadian downward drift in HR across the night
      base += Math.min(60, (t / durSec) * 55);
      return { base, vagal, stage };
    };

    // ── CVHR (apnea) clusters: windows where HR cyclically oscillates ~22–30 s ──
    const apneaWindows = ambulatory
      ? []
      : [
          { t0: 38 * 60, t1: 66 * 60, cyc: 28, depth: 0.15 }, // moderate cluster
          { t0: 120 * 60, t1: 152 * 60, cyc: 24, depth: 0.2 } // stronger cluster
        ].filter((w) => w.t0 < durSec);

    // ── artifact spans (strap shift / electrode pop) to exercise SQI ──
    const artifacts = [
      { t0: 88 * 60, t1: 88 * 60 + 40, kind: 'noise' },
      { t0: 175 * 60, t1: 175 * 60 + 55, kind: 'flat' }
    ].filter((w) => w.t0 < durSec);

    // ── build beat times + ground-truth RR + beat TYPE (N normal · V PVC · S PAC) ──
    const beatT = []; // R-peak time (sec)
    const gtRR = []; // ground-truth RR (ms) — interval ending at this beat
    const gtType = []; // 'N' | 'V' | 'S'
    /* Baseline respiratory carrier. ADDITIVE + OPTIONAL (`opts.respHz`), default UNCHANGED at 0.235 Hz
       (~14 breaths/min), so every existing caller — including the goldens — is byte-identical.
       It exists so a test can generate a SLOW-breathing ECG: DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §EP-rest
       needed one to reach `_autocorrPeriod(edrB, FS, 2.5, 10)`'s UPPER bound, and recorded that
       post-modulating the waveform amplitude cannot get there (the surfaced respiration tracks the
       RR-interval RSA, which amplitude editing does not reach — verified 14.2 → 14.5 at 90 % modulation).
       Patching the carrier is the route the brief itself named. Clamped to the physiologic 4–40 /min the
       rest of the generator assumes; an out-of-range ask falls back to the default rather than producing
       an ECG whose RSA the detector could never resolve. */
    const respHz0 = opts.respHz != null && opts.respHz >= 4 / 60 && opts.respHz <= 40 / 60 ? +opts.respHz : 0.235;
    /* RESPIRATORY IRREGULARITY IS STAGE-DEPENDENT (REM-STAGING-REDESIGN §3, the missing discriminator).
       Respiration phase = 2π·∫f dτ (accumulated), NOT 2π·f(t)·t — the latter chirps the instantaneous
       frequency badly. The carrier wanders ±0.03 Hz with a 600 s period.

       This USED TO BE that carrier alone: one global phase function, identical in every stage. That is
       a generator in which REM and NREM breathe ALIKE — the same defect §4 found in the motion channel,
       one signal over. §3 names respiratory variability as the one feature giving REM a POSITIVE
       signature rather than an LF/HF proxy; against this oracle it measured ~0 in every stage, so it
       could be neither developed nor validated, and a detector fitted to it would have been tuned
       toward a false target.

       The physiology now modelled: NREM breathing is metronomic; REM breathing is IRREGULAR in rate
       and depth. Wake is irregular too (volitional) — which is exactly why respiratory variability is
       a REM/NREM discriminator while motion remains the REM/Wake one.

       The irregularity rides as a SECOND, faster wander whose amplitude is stage-scaled, so the MEAN
       rate is unchanged and only its VARIABILITY moves. Closed-form integral, so the phase stays exact
       and the generator stays a pure function of t (no per-beat accumulator to drift). Period 47 s —
       fast enough that a 60 s analysis sub-window sees a full cycle, which is what makes the
       variability measurable at the resolution the stager works at. */
    const respIrreg = (tt) => {
      const s = stageAt(tt).stage;
      return s === 'REM' ? 0.055 : s === 'Wake' ? 0.045 : s === 'N1' ? 0.022 : 0.008; // Hz, ± swing
    };
    const respPhase = (tt) => 2 * Math.PI * respHz0 * tt - 0.03 * 600 * (Math.cos((2 * Math.PI * tt) / 600) - 1) - respIrreg(tt) * 47 * (Math.cos((2 * Math.PI * tt) / 47) - 1);
    let t = 0.4,
      lfTarget = 0,
      bw = 0; // bw = slow correlated (fractal) drift
    let sinusRR = 900; // running "expected" sinus interval
    let pendingComp = 0; // ms of compensatory pause owed to the next beat
    while (t < durSec - 0.4) {
      const sa = stageAt(t);
      // respiration (RSA) — vagal scales HF amplitude; resp rate wanders slowly
      const rsa = sa.vagal * 38 * Math.sin(respPhase(t));
      /* LF (Mayer wave, ~0.1 Hz) — an OSCILLATION, modelled the same way RSA is.
         This used to be an AR(1) low-pass stepped ONCE PER BEAT: `lfTarget = 0.985·lfTarget + …`,
         `lf = 0.9·lf + 0.1·lfTarget`. At ~55 bpm a beat is ~1.09 s, so a = 0.985 is a time constant of
         ~67 beats ≈ 73 s ≈ 0.014 Hz — squarely VLF. The comment said 0.1 Hz; the arithmetic delivered
         VLF, so the LF BAND WAS STARVED BY CONSTRUCTION and LF/HF came out ~0.1 for every stage,
         ~20× below the physiological 0.5–4 (measured: N3 HF 632 vs LF 57). A classifier gating REM on
         LF/HF could therefore never fire on synthetic data whatever its thresholds
         (REM-STAGING-REDESIGN §4).
         The AR(1) is kept, demoted to what it is good at: a slow wander of the oscillation's AMPLITUDE.
         Note the phase is built from `t` (accumulated beat time), so the wave stays at 0.1 Hz in TIME
         regardless of how the heart rate moves the beat index. */
      lfTarget = 0.985 * lfTarget + 0.17 * gauss();
      const lfAmp = 30 * (1.05 - sa.vagal * 0.42) * (1 + 0.3 * lfTarget);
      const lfMs = lfAmp * Math.sin(2 * Math.PI * 0.1 * t);
      // slow correlated drift → long-range (1/f-like) structure for DFA α1 ≈ 1.
      bw = 0.992 * bw + gauss() * 0.9;
      // CVHR oscillation inside apnea windows
      let cvhr = 0;
      for (const w of apneaWindows) {
        if (t >= w.t0 && t < w.t1) {
          const ramp = Math.min(1, (t - w.t0) / 40) * Math.min(1, (w.t1 - t) / 40);
          cvhr += ramp * w.depth * sa.base * Math.sin((2 * Math.PI * t) / w.cyc);
        }
      }
      sinusRR = sa.base + rsa + lfMs + bw * 3.0 + cvhr + gauss() * 5;
      let rr = sinusRR,
        type = 'N';
      if (pendingComp > 0) {
        rr = sinusRR + pendingComp;
        pendingComp = 0;
      } // pause after an ectopic
      else if (rnd() < 0.0017) {
        // PVC — premature, full compensatory pause
        type = 'V';
        const coupling = sinusRR * (0.5 + 0.12 * rnd());
        rr = coupling;
        pendingComp = 2 * sinusRR - coupling - sinusRR; // so coupling+pause ≈ 2 sinus cycles
      } else if (rnd() < 0.0011) {
        // PAC — premature, partial (non-compensatory) pause
        type = 'S';
        const coupling = sinusRR * (0.58 + 0.12 * rnd());
        rr = coupling;
        pendingComp = sinusRR * 0.35;
      }
      rr = Math.max(360, Math.min(1700, rr));
      gtRR.push(rr);
      gtType.push(type);
      beatT.push(t);
      t += rr / 1000;
    }

    // ── render PQRST morphology into µV samples ──
    const N = Math.round(durSec * fs);
    const ecg = new Float32Array(N);
    // baseline wander (respiration + slow drift), µV
    for (let i = 0; i < N; i++) {
      const ti = i / fs;
      ecg[i] = 45 * Math.sin(2 * Math.PI * 0.22 * ti) + 30 * Math.sin(2 * Math.PI * 0.05 * ti + 1.3);
    }
    // PQRST as a sum of gaussians (µV), placed at each beat
    // [center ms, amp µV, width ms]
    const tmpl = [
      [-185, 95, 20], // P
      [-28, -115, 9], // Q
      [0, 1080, 7], // R
      [28, -240, 11], // S
      [240, 255, 54] // T  (later + wider → physiological QT/QTc)
    ];
    /* API sweep F046 — the PVC and PAC edits name the P and S rows by the template's own centres.
       The literals -200 and 26 matched no row, so a PVC kept its P wave and a PAC kept a full P. */
    const P_MS = tmpl[0][0],
      S_MS = tmpl[3][0];
    for (let k = 0; k < beatT.length; k++) {
      const c = Math.round(beatT[k] * fs);
      const respAmp = 1 + 0.11 * Math.sin(respPhase(beatT[k])); // EDR: R-amplitude modulation, coherent with RSA
      const isPVC = gtType[k] === 'V';
      const isPAC = gtType[k] === 'S';
      for (const [cms, amp, wms] of tmpl) {
        const w = (wms / 1000) * fs;
        const ctr = c + (cms / 1000) * fs;
        let a = amp * respAmp,
          ww = w;
        if (isPVC) {
          // wide, tall, bizarre; no P
          a = cms === 0 ? amp * 1.5 * respAmp : cms > 40 ? amp * 1.9 : amp * 0.35;
          if (cms === 0 || cms === S_MS || cms === -28) ww = w * 1.9; // broaden QRS
        }
        if (isPVC && cms === P_MS) continue; // PVC: drop P wave
        if (isPAC && cms === P_MS) {
          a = amp * 0.7 * respAmp;
        } // PAC: small/early P (normal QRS)
        const lo = Math.max(0, Math.floor(ctr - 4 * ww)),
          hi = Math.min(N - 1, Math.ceil(ctr + 4 * ww));
        for (let i = lo; i <= hi; i++) {
          const d = (i - ctr) / ww;
          ecg[i] += a * Math.exp(-0.5 * d * d);
        }
      }
    }
    // sensor noise
    for (let i = 0; i < N; i++) ecg[i] += gauss() * 8;

    // ── inject artifacts ──
    for (const w of artifacts) {
      const s = Math.round(w.t0 * fs),
        e = Math.min(N, Math.round(w.t1 * fs));
      if (w.kind === 'flat') {
        const v = ecg[s] || 0;
        for (let i = s; i < e; i++) ecg[i] = v;
      } // electrode pop → flat
      else {
        for (let i = s; i < e; i++) ecg[i] = (rnd() - 0.5) * 2600;
      } // burst noise
    }

    // ── quantize to Int16 µV ──
    const int16 = new Int16Array(N);
    for (let i = 0; i < N; i++) {
      let v = Math.round(ecg[i]);
      if (v > 32767) v = 32767;
      if (v < -32768) v = -32768;
      int16[i] = v;
    }

    // ground-truth device RR rows (timestamp ms epoch + RR) — for validation card
    const t0 = ambulatory ? Date.UTC(2026, 5, 1, 12, 14, 0) : Date.UTC(2026, 5, 1, 23, 30, 0); // floating wall-clock (CLOCK-UNIFY)
    const devRR = gtRR.map((r, k) => ({ tsMs: t0 + Math.round(beatT[k] * 1000), rr: Math.round(r) }));

    // ground-truth device HR (1 Hz) — instantaneous HR from the same beats, with light
    // firmware EMA smoothing + noise (so the HR cross-check has something real to agree with).
    const Mhr = Math.max(1, Math.floor(durSec));
    const devHR = new Array(Mhr);
    let _bi = 0;
    for (let s = 0; s < Mhr; s++) {
      while (_bi < beatT.length - 1 && beatT[_bi + 1] <= s) _bi++;
      let hr = 60000 / gtRR[Math.min(_bi, gtRR.length - 1)] + gauss() * 0.7;
      devHR[s] = { tsMs: t0 + s * 1000, hr };
    }
    for (let s = 1; s < Mhr; s++) devHR[s].hr = 0.55 * devHR[s].hr + 0.45 * devHR[s - 1].hr;
    for (let s = 0; s < Mhr; s++) devHR[s].hr = +devHR[s].hr.toFixed(1);

    // ground-truth tri-axial accelerometer — gravity (posture) + respiratory chest
    // movement (ties to EDR breathing) + activity bursts. Overnight: 4 Hz still-sleeper.
    // Ambulatory: 26 Hz with a real walking step oscillation (≥7 Hz fs so the gait band
    // 0.5–3.5 Hz resolves) so the gait detector logs steps/cadence (AMBULATORY-MODE fixture).
    let ACCfs, devACC;
    if (ambulatory) {
      ACCfs = 26;
      const Macc = Math.max(1, Math.floor(durSec * ACCfs));
      devACC = new Array(Macc);
      // upright-ish chest (gravity mostly on z); a step oscillation ON the gravity axis so the
      // vector-magnitude actually swings at the step rate. Cadence alternates light-walk (~90
      // spm) and brisk (~110 spm) with brief standing pauses → ~27% of minutes in the brisk zone.
      for (let i = 0; i < Macc; i++) {
        const ti = i / ACCfs;
        const breath = 30 * Math.sin(respPhase(ti));
        const phase = (ti % 600) / 600; // 10-min macro-cycle
        let stepHz,
          moving = true;
        if (phase < 0.12) {
          moving = false;
          stepHz = 0;
        } // standing pause (~12% → sedentary)
        else if (phase < 0.39) {
          stepHz = 1.83;
        } // brisk walk ~110 spm (~27%)
        else {
          stepHz = 1.5;
        } // light walk ~90 spm
        const step = moving ? 190 * Math.sin(2 * Math.PI * stepHz * ti) : 0;
        const sway = moving ? 80 * Math.sin(2 * Math.PI * stepHz * ti * 0.5) : 0;
        const nz = moving ? 26 : 6;
        devACC[i] = {
          tsMs: t0 + Math.round(ti * 1000),
          x: Math.round(40 + sway + gauss() * nz),
          y: Math.round(120 + sway * 0.6 + breath * 0.4 + gauss() * nz),
          z: Math.round(980 + step + breath * 0.5 + gauss() * nz)
        };
      }
    } else {
      ACCfs = 4;
      const Macc = Math.max(1, Math.floor(durSec * ACCfs));
      devACC = new Array(Macc);
      // realistic sleep postures as gravity vectors (mg). Chest-strap convention: +z anterior.
      // supine z-up, prone z-down, the two sides along ±y. X is the long axis of the body.
      const POSTURES = [
        [25, -18, 990],
        [-40, 970, 90],
        [30, -965, 70],
        [60, 35, -985]
      ]; // supine, one side, the other side, prone
      let posture = POSTURES[0];
      for (let i = 0; i < Macc; i++) {
        const ti = i / ACCfs,
          sa = stageAt(ti);
        const breath = 42 * Math.sin(respPhase(ti)); // chest movement → ACC respiration (same breath)
        /* REM ATONIA (REM-STAGING-REDESIGN §4a, 2026-07-28). This block used to model REM as the
           SECOND-MOST-ACTIVE stage — `act` 0.5 against N2/N3's 0.07, and postural shifts as likely as
           Wake's. Measured over a 6 h run that put planted REM at a night-normalised motion index of
           96/100, indistinguishable from Wake's 100.
           REM is defined by skeletal-muscle ATONIA: gross body movement and postural change are
           SUPPRESSED, below even N2/N3. What REM does have is brief PHASIC twitches — small, sparse,
           and nothing like a turn-over. Modelling REM as mobile made the oracle agree with the
           classifier's REM→Wake confusion instead of exposing it, so a stager tuned against this
           fixture would have been trained toward the wrong target. */
        const shiftP = sa.stage === 'Wake' ? 0.0016 : sa.stage === 'REM' ? 0.0002 : 0.0004;
        if (rnd() < (shiftP / ACCfs) * 4) posture = POSTURES[Math.floor(rnd() * POSTURES.length)];
        let act = sa.stage === 'Wake' ? 1.0 : sa.stage === 'N1' ? 0.32 : sa.stage === 'REM' ? 0.04 : 0.07;
        // Phasic REM twitches: brief and small. They must stay well under the gross-movement scale —
        // a twitch is not a turn-over, and if these restored a Wake-like signature the fix would be
        // cosmetic.
        if (sa.stage === 'REM' && rnd() < 0.25 / ACCfs) act += 0.45;
        for (const w of apneaWindows) {
          if (ti >= w.t0 && ti < w.t1) {
            const ph = (ti - w.t0) % w.cyc;
            if (ph > w.cyc - 3) act += 0.55;
          }
        }
        const mv = act * gauss() * 60;
        devACC[i] = { tsMs: t0 + Math.round(ti * 1000), x: Math.round(posture[0] + breath * 0.75 + mv), y: Math.round(posture[1] + breath * 0.3 + mv * 0.8), z: Math.round(posture[2] + mv * 0.5) };
      }
    }

    if (devACC) /** @type {any} */ (devACC)._mount = 'h10-strap'; // the generator draws the H10 on its strap
    return {
      int16,
      fs,
      gaps: [],
      t0Ms: t0,
      source: 'synthetic',
      durSec,
      deviceRR: devRR,
      deviceHR: devHR,
      deviceACC: devACC,
      accFs: ACCfs,
      nBeatsTrue: gtRR.length,
      /* THE PLANTED TRUTH, PUBLISHED (REM-STAGING-REDESIGN §4b). A fixture whose ground truth can only
         be recovered by re-deriving `stageAt` in the test is a fixture with two sources of truth, and
         the copy in the test drifts the moment this one is tuned — the sibling-divergence class the
         audits keep finding. Emitted as RUNS (~20 for a 6 h night), so it is compact, serialisable and
         reads as data rather than as a function on a data object. */
      stageTruth: (function () {
        var out = [],
          step = 30,
          prev = null,
          tt;
        for (tt = 0; tt < durSec; tt += step) {
          var st = stageAt(tt).stage;
          if (st !== prev) {
            out.push({ t0Sec: tt, stage: st });
            prev = st;
          }
        }
        return out;
      })(),
      scenario: opts.scenario || 'overnight'
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  BAND-PASS 5–15 Hz  (Pan-Tompkins cascade: integer low-pass then high-pass,
  //  here as one-pole biquad approximations tuned to fs). Returns Float32Array.
  // ════════════════════════════════════════════════════════════════════════
  function bandpass(int16, fs) {
    const N = int16.length,
      x = new Float32Array(N);
    // remove DC / slow drift with high-pass (~5 Hz), then low-pass (~15 Hz)
    // high-pass: y = a*(yPrev + x - xPrev)
    const RChp = 1 / (2 * Math.PI * 5),
      aHp = RChp / (RChp + 1 / fs);
    let yh = 0,
      xp = 0;
    for (let i = 0; i < N; i++) {
      const xi = int16[i];
      yh = aHp * (yh + xi - xp);
      xp = xi;
      x[i] = yh;
    }
    // low-pass: simple 2-pass moving exponential (~15 Hz)
    const RClp = 1 / (2 * Math.PI * 15),
      aLp = 1 / fs / (RClp + 1 / fs);
    let yl = 0;
    for (let i = 0; i < N; i++) {
      yl = yl + aLp * (x[i] - yl);
      x[i] = yl;
    }
    return x;
  }

  // derivative → square → moving-window integrate (Pan-Tompkins front end)
  /* The integration window of the Pan–Tompkins feature, and the slack at each end of the R search. */
  const EC_PT_WIN_SEC = 0.1;
  const EC_PT_EDGE_SEC = 0.01;
  function ptFeature(bp, fs) {
    const N = bp.length;
    const d = new Float32Array(N);
    for (let i = 2; i < N - 2; i++) d[i] = 2 * bp[i + 1] + bp[i + 2] - bp[i - 2] - 2 * bp[i - 1];
    const sq = new Float32Array(N);
    for (let i = 0; i < N; i++) sq[i] = d[i] * d[i];
    const win = Math.max(1, Math.round(EC_PT_WIN_SEC * fs));
    const integ = new Float32Array(N);
    let acc = 0;
    for (let i = 0; i < N; i++) {
      acc += sq[i];
      if (i >= win) acc -= sq[i - win];
      integ[i] = acc / win;
    }
    return integ;
  }

  // Robust seed scale for the Pan-Tompkins integrate threshold: a SUBSAMPLED HIGH
  // PERCENTILE of the whole-record integrate feature (≈ a strong-QRS level), instead
  // of the max of the first 2 s. The integrate's elevated regions are wide (~100 ms
  // window), so a strided subsample reliably samples them; the ~99th pct lands at the
  // strong-QRS level on a clean record (so clean-file detection is ~unchanged) while a
  // ≤2 s startup transient is a negligible fraction of a night → it no longer moves the
  // seed. Degenerate (flat) → falls back to the legacy first-2 s max. ECG-RPEAK-SEED-FIX.
  function _seedScale(integ, fs) {
    const N = integ.length;
    if (!N) return 0;
    const stride = Math.max(1, Math.floor(N / 20000)),
      s = [];
    for (let i = 0; i < N; i += stride) {
      const v = integ[i];
      if (isFinite(v) && v > 0) s.push(v);
    }
    if (s.length) {
      s.sort(function (a, b) {
        return a - b;
      });
      const p = s[Math.min(s.length - 1, Math.floor(0.99 * s.length))];
      if (p > 0) return p;
    }
    let mx = 0;
    const initN = Math.min(N, 2 * fs);
    for (let i = 0; i < initN; i++) if (integ[i] > mx) mx = integ[i];
    return mx;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PAN-TOMPKINS R-PEAK DETECTION (adaptive double-threshold)
  //  returns raw integer peak indices on the original signal
  // ════════════════════════════════════════════════════════════════════════
  /* THE T-WAVE RULE (Pan & Tompkins 1985, DOI 10.1109/TBME.1985.325532). A candidate 200 to 360 ms after
     an accepted beat, with a steepest slope below half of the slope of that beat, is the T wave of that
     beat. A tall narrow T wave passed each amplitude test and was counted as a second beat. */
  const EC_T_WIN_SEC = 0.36,
    EC_T_SLOPE = 0.5;
  /** The steepest slope of `bp` from `a` to `b`. @param {ArrayLike<number>} bp @param {number} a @param {number} b */
  function _maxSlope(bp, a, b) {
    let m = 0;
    for (let j = Math.max(1, a); j <= Math.min(bp.length - 1, b); j++) m = Math.max(m, Math.abs(bp[j] - bp[j - 1]));
    return m;
  }
  function detectPeaks(int16, bp, fs) {
    const N = int16.length;
    const integ = ptFeature(bp, fs);
    const refractory = Math.round(0.2 * fs); // 200 ms — physiological min RR
    // Seed thresholds from a ROBUST GLOBAL scale, not max(first 2 s). A first-2 s max
    // poisons the seed when a recording opens mid electrode-settling (a multi-kµV
    // transient ≫ the real QRS): squared in the integrate it sets the seed ~10–20× the
    // true QRS level, and SPKI only decays when a peak FIRES — so once seeded high it
    // never recovers → no beat crosses THRI → <12 peaks → false "signal may be flat"
    // throw on an otherwise-good night (ECG-RPEAK-SEED-FIX-2026-06-27).
    let init = _seedScale(integ, fs);
    let SPKI = 0.5 * init,
      NPKI = 0.1 * init,
      THRI = NPKI + 0.25 * (SPKI - NPKI);
    const peaks = [];
    const tWin = Math.round(EC_T_WIN_SEC * fs);
    let last = -refractory,
      lastSlope = 0,
      before = SPKI; // the signal level before the last peak updated it
    // STALL-RECOVERY (ECGDEX-FOLLOWUPS-II §1). SPKI only updates when a peak FIRES, so a
    // single supra-physiologic IN-BAND transient — a multi-kµV electrode-settling/motion
    // artifact, ~20–30× a real QRS in the SQUARED integrate — can park SPKI (hence THRI)
    // above every subsequent real QRS, and detection then dies SILENTLY for the rest of the
    // recording (the robust seed prevents the <12-peak THROW, NOT this mid-record stall:
    // verified on a real Polar-H10 20260625 night that collapsed to 63 beats / 4 min of a
    // ~7 h record — integ artifact 1.1e7 vs ~5e5 real QRS). Guard: whenever detection stalls
    // past a non-physiologic gap (>2.5 s ⇒ sustained <24 bpm ⇒ the THRESHOLD, not the heart,
    // is stuck), BLEED SPKI toward the noise floor so a real QRS can re-cross THRI. Inert on
    // clean records — a real RR never exceeds 2.5 s, so beat output is BYTE-IDENTICAL there
    // (verified vs the pre-guard path).
    // ECGDEX AUDIT G — the bleed used to be gated `rrAvg>0`, but rrAvg is only established after
    // the SECOND detected beat. A SHARP electrode-settling transient that is the FIRST threshold
    // crossing (before any real QRS) parks SPKI above every subsequent QRS AND keeps rrAvg==0
    // forever, so the bleed never ran and detection was dead for the whole record (compute() then
    // threw "Too few R-peaks" on a clean multi-hour night). Dropping the `rrAvg>0` precondition and
    // relying on the fixed idleLimit alone lets an opening transient bleed down too. This does NOT
    // regress normal records: a normal first beat fires well under 2.5 s, so `last` advances before
    // `i - last` ever reaches idleLimit and the bleed stays dormant (byte-identical); it only ever
    // fires when no beat was detected within a 2.5 s window — precisely the stuck-threshold case,
    // whether that stall is mid-record or an opening-transient lead-in.
    const idleLimit = Math.round(2.5 * fs);
    /* THE R PEAK LIES BEFORE THE INTEGRATE PEAK. `ptFeature` sums the 100 ms that END at its sample, so
       its peak comes up to one window late. The search runs from that window plus 10 ms before the peak to
       10 ms after it. It ran 70 ms to each side, and an R peak further back than that fell outside it. */
    const back = Math.round((EC_PT_WIN_SEC + EC_PT_EDGE_SEC) * fs),
      ahead = Math.round(EC_PT_EDGE_SEC * fs);
    const localR = (c) => {
      let bi = c,
        bv = -Infinity;
      for (let j = Math.max(0, c - back); j <= Math.min(N - 1, c + ahead); j++) {
        if (int16[j] > bv) {
          bv = int16[j];
          bi = j;
        }
      }
      return bi;
    };
    for (let i = 1; i < N - 1; i++) {
      if (integ[i] > integ[i - 1] && integ[i] >= integ[i + 1] && integ[i] > THRI) {
        if (i - last > refractory) {
          const slope = _maxSlope(bp, i - back, i);
          if (peaks.length && i - last <= tWin && slope < EC_T_SLOPE * lastSlope) continue; // the T wave of the last beat
          peaks.push(localR(i));
          last = i;
          lastSlope = slope;
          before = SPKI;
          SPKI = 0.125 * integ[i] + 0.875 * SPKI;
        } else if (integ[i] > integ[last]) {
          /* A LARGER PEAK INSIDE THE REFRACTORY TIME IS THE BEAT, and the one before it was a bump. The
             first crossing used to win, so a small noise bump up to 200 ms before a QRS took its place.
             One beat updates the signal level ONCE: the update of the bump goes out with the bump. */
          peaks[peaks.length - 1] = localR(i);
          last = i;
          lastSlope = _maxSlope(bp, i - back, i);
          SPKI = 0.125 * integ[i] + 0.875 * before;
        } else {
          NPKI = 0.125 * integ[i] + 0.875 * NPKI;
        }
      } else if (integ[i] > integ[i - 1] && integ[i] >= integ[i + 1]) {
        NPKI = 0.125 * integ[i] + 0.875 * NPKI;
      }
      THRI = NPKI + 0.25 * (SPKI - NPKI);
      // un-stick a threshold parked by a supra-physiologic transient (see header note) — runs
      // even before a cadence is established (rrAvg==0) so an OPENING transient recovers too (AUDIT G)
      if (i - last > idleLimit) {
        SPKI = Math.max(NPKI, SPKI * 0.99);
        THRI = NPKI + 0.25 * (SPKI - NPKI);
      }
    }
    return peaks;
  }

  // Secondary detector (different front-end: slope+amplitude on band-passed signal)
  // used only for bSQI two-detector agreement.
  /* AMPLITUDE REFERENCE — the p99 of |bp|, NOT the maximum (TCH-FUSED-ROBUST-HAT-FOLLOWUPS Do 5).
     Both of this detector's thresholds used to be fractions of the GLOBAL MAXIMUM, and the floor
     `Math.max(0.3·env, 0.18·mx)` is the one that bites: a single artifact lifts `mx` and the floor
     rises above every real R peak for the WHOLE record, so the running envelope beside it — the part
     that is supposed to adapt — can never bring the threshold back down. Measured on the corpus
     (bSQI became observable in the commit before this one): on one H10 segment the largest |bp| was
     9.8× the median R amplitude, putting the floor at 436 against a median R peak of 247, and this
     detector found 7 peaks where detector A found 2074 — bSQI 0.0019 while `cleanBeatPct` read 99.8.

     A max is a 1-sample order statistic and one artifact IS that sample. The p99 is the same quantity
     computed where the beats actually are: a QRS complex spans ~7 % of samples at these rates, so the
     99th percentile sits inside the R peaks and tracks them, while a lone spike moves it by nothing.
     Histogram rather than a sort — O(N) with one pass and no allocation proportional to N, and
     deterministic (a strided SAMPLE could alias against the heart rate and systematically miss QRS). */
  /* 3× the typical R peak. An R amplitude genuinely varies within a record — respiration, posture,
     ectopy — but not by 3×; beyond that it is an artifact, not a heartbeat. Deliberately NOT fitted to
     the corpus: it is an upper bound on plausible physiological variation, and the segment it rescues
     sits at 9.8× with the healthy segments at ~1.2×, so nothing in this corpus is near the boundary. */
  const CK_AMPREF_MAX_RATIO = 3;

  function _ampRefB(bp, fs, mx) {
    if (!(mx > 0)) return 0;
    const N = bp.length,
      W = Math.max(1, Math.round(10 * fs)),
      maxima = [];
    for (let s0 = 0; s0 < N; s0 += W) {
      const e = Math.min(N, s0 + W);
      let m = 0;
      for (let i = s0; i < e; i++) {
        const a = Math.abs(bp[i]);
        if (a > m) m = a;
      }
      if (e - s0 >= W / 2) maxima.push(m);
    }
    if (!maxima.length) return mx;
    maxima.sort((a, b) => a - b);
    const h = maxima.length >> 1;
    const typ = maxima.length % 2 ? maxima[h] : (maxima[h - 1] + maxima[h]) / 2;
    /* A CAP, not a replacement. `Math.min` means a record whose largest |bp| is already a plausible
       R peak keeps `mx` EXACTLY — identical thresholds, identical peaks, byte-identical downstream —
       and only a record carrying an outlier is touched at all. Replacing the reference outright was
       tried first and measured WORSE: a p99 reference lowered the threshold on every record, and on
       a noisier night the extra spurious detections consumed the 0.22 s refractory window and BLOCKED
       real beats, costing 0.11 of bSQI across six segments to rescue one. */
    return Math.min(mx, CK_AMPREF_MAX_RATIO * typ);
  }

  function detectPeaksB(bp, fs) {
    const N = bp.length,
      refractory = Math.round(0.22 * fs);
    let mx = 0;
    for (let i = 0; i < N; i++) {
      const a = Math.abs(bp[i]);
      if (a > mx) mx = a;
    }
    /* The reference is capped at `mx` by construction, so it can only ever LOWER a threshold — it
       cannot make this detector stricter than it was, on any input. */
    const ref = _ampRefB(bp, fs, mx);
    const tWin = Math.round(EC_T_WIN_SEC * fs),
      qrs = Math.round(0.05 * fs);
    let thr = 0.35 * ref,
      lastSlope = 0,
      last = -refractory;
    const peaks = [];
    // running amplitude estimate
    let env = thr;
    for (let i = 1; i < N - 1; i++) {
      const a = Math.abs(bp[i]);
      env = 0.999 * env + 0.001 * a;
      const t = Math.max(0.3 * env, 0.18 * ref);
      if (bp[i] > bp[i - 1] && bp[i] >= bp[i + 1] && bp[i] > t && i - last > refractory) {
        const slope = _maxSlope(bp, i - qrs, i + qrs);
        if (peaks.length && i - last <= tWin && slope < EC_T_SLOPE * lastSlope) continue; // the T-wave rule above
        peaks.push(i);
        last = i;
        lastSlope = slope;
      }
    }
    return peaks;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  THE DIRECTION OF THE MAIN WAVE — decided once for the record, before the beats are placed.
  // ════════════════════════════════════════════════════════════════════════
  /* Both detectors accept a positive lobe only. With the electrodes the other way round, each beat then sits on a side
     lobe about 32 ms late. Its beat score falls under the floor for a type, and a PVC loses its name (Tern #28495).
     The shape cannot give the polarity, because an inverted lead of shape X IS an upright lead of shape −X. It gives the
     direction of the main wave only, so nothing here names an electrode.
     The ratio is the reach below the local median over the reach above it, one figure per beat, and the median of all
     beats. A usual upright beat with S/R up to 2.4 reads under 2.6 with noise, so the samples turn over from 3 only.
     Between 1 and 3 the shape does not decide, and nothing moves. A record that points down in some blocks and up in
     others keeps its samples too: one sign cannot serve both parts. */
  const EC_BEAT_AROUND_SEC = 0.2; // each side of the beat, for its local median
  const EC_BEAT_DOWN_SEC = 0.06; // each side of the index, for the reach of the wave
  const EC_WAVE_TURN = 3; // the ratio from which the main wave clearly points down
  /* The ratio below which a block clearly points up. It is not 1: the detectors also find beats in noise, on positive
     lobes, and a block of noise alone reads 0.74 to 1.11. At a limit of 1 such a block outvoted a whole inverted night. */
  const EC_WAVE_UP = 0.7;
  const EC_WAVE_BLOCK_SEC = 600;
  const EC_WAVE_BLOCK_BEATS = 60; // a block with fewer beats has no vote
  /** @param {Int16Array|Float32Array|Float64Array} int16 @param {ArrayLike<number>} idx @param {number} fs */
  function mainWaveDirection(int16, idx, fs) {
    const N = int16.length,
      around = Math.round(EC_BEAT_AROUND_SEC * fs),
      reach = Math.max(2, Math.round(EC_BEAT_DOWN_SEC * fs)),
      mid = (list) => list.sort((a, b) => a - b)[list.length >> 1];
    /** @type {number[]} */
    const all = [];
    /** @type {number[][]} */
    const blocks = [];
    for (let k = 0; k < idx.length; k++) {
      const c = Math.round(idx[k]);
      if (!(c >= 0 && c < N)) continue;
      const m = mid(int16.slice(Math.max(0, c - around), Math.min(N, c + around + 1)));
      let lo = m,
        hi = m;
      for (let i = Math.max(0, c - reach); i <= Math.min(N - 1, c + reach); i++) {
        if (int16[i] < lo) lo = int16[i];
        if (int16[i] > hi) hi = int16[i];
      }
      if (lo === hi) continue; // a flat stretch has no wave, so it has no direction
      const r = (m - lo) / Math.max(1, hi - m); // 1 µV is one count: a wave with nothing above it stays finite
      all.push(r);
      const b = Math.floor(c / (EC_WAVE_BLOCK_SEC * fs));
      (blocks[b] = blocks[b] || []).push(r);
    }
    const votes = blocks.filter((b) => b && b.length >= EC_WAVE_BLOCK_BEATS).map(mid);
    const down = votes.filter((r) => r >= EC_WAVE_TURN).length,
      up = votes.filter((r) => r < EC_WAVE_UP).length;
    const ratio = all.length ? mid(all) : null;
    const reason = ratio == null ? 'no-beat-to-read' : down && up ? 'main-wave-direction-changes' : ratio >= 1 && ratio < EC_WAVE_TURN ? 'main-wave-direction-not-clear' : null;
    return { ratio, turnedOver: reason == null && ratio != null && ratio >= EC_WAVE_TURN, reason, beats: all.length, blocksDown: down, blocksUp: up };
  }
  /** The block that both exports write. @param {any} w `mainWave` of a result */
  function mainWaveExport(w) {
    if (!w) return null;
    return { downOverUp: w.ratio == null ? null : +w.ratio.toFixed(2), turnedOver: w.turnedOver, reason: w.reason, nBeats: w.beats };
  }
  /** The samples with the opposite sign. −32768 has no opposite in 16 bits, so it becomes 32767. */
  function oppositeSamples(int16) {
    const y = int16.slice();
    for (let i = 0; i < y.length; i++) y[i] = y[i] === -32768 ? 32767 : -y[i];
    return y;
  }
  /* THE ONE ROAD TO THE FIRST BEATS, for `analyze` and for each worker that runs the detectors itself. `bp` and `peaks`
     come from the turned copy when `wave.turnedOver` is true. The caller reads PLACES from them, and each HEIGHT from
     the samples as recorded. */
  function detectOriented(int16, fs) {
    const bp = bandpass(int16, fs),
      peaks = detectPeaks(int16, bp, fs),
      wave = mainWaveDirection(int16, peaks, fs);
    if (!wave.turnedOver) return { bp, peaks, wave, samples: int16 };
    const copy = oppositeSamples(int16),
      bpCopy = bandpass(copy, fs);
    return { bp: bpCopy, peaks: detectPeaks(copy, bpCopy, fs), wave, samples: copy };
  }

  /* THE BEATS OF THE OTHER DIRECTION, for Klopytat (its rule `tools/direction.py`, v0.2.0). They are null where the
     direction is clear. They exist where it is not clear or changes, and where the turned signal still does not
     clearly point up. No other figure reads them. */
  /** @param {Int16Array} int16 @param {number} fs @param {any} wave @param {Int16Array} oriented @param {ArrayLike<number>} refIdx */
  function oppositeBeats(int16, fs, wave, oriented, refIdx) {
    if (wave.turnedOver) {
      const after = mainWaveDirection(oriented, refIdx, fs);
      if (after.reason == null && !after.turnedOver) return null;
    } else if (wave.reason !== 'main-wave-direction-not-clear' && wave.reason !== 'main-wave-direction-changes') return null;
    const copy = wave.turnedOver ? int16 : oppositeSamples(int16),
      bp = bandpass(copy, fs),
      peaks = detectPeaks(copy, bp, fs);
    return peaks.length < 12 ? new Float64Array(0) : refinePeaks(bp, peaks, fs, copy).refIdx;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SUB-SAMPLE R-PEAK REFINEMENT — parabolic vertex on the band-passed signal.
  //  delta = 0.5*(a-c)/(a-2b+c);  t = (i+delta)/fs.  Recovers ~Ts/10 (~0.8 ms).
  // ════════════════════════════════════════════════════════════════════════
  /* Row 2026-12-24-ecgdex-places-an-inverted-beat-off-its-peak (Tern #22983, #23085, #23093). Each
     detector accepts a POSITIVE local maximum only, and the first pass below snaps to the largest `bp`
     (not `|bp|`) in ±40 ms. An inverted beat then sits on a side lobe, 50–105 ms off its main lobe.
     The second pass leaves each beat that matches the record's usual beat where the first pass put it:
       1. the usual beat is the per-sample MEDIAN of ±100 ms segments at the first-pass places; a beat
          with Pearson r ≥ EC_RP_MATCH_R to it does not move — so a deep S wave never pulls a usual
          beat from R to S (the rejected `|bp|` rule);
       2. a beat that does not match takes its best lag to the usual beat in ±100 ms when r ≥
          EC_RP_MATCH_R there and the lag exceeds EC_RP_LAG_MS — this repairs the jump between the two
          side lobes of an inverted lead without choosing a polarity, which the shape cannot give: the
          band-pass is linear, so an inverted lead of shape X IS an upright lead of shape −X;
       3. else, a beat takes the negative extremum in ±100 ms of its detection when the samples before the
          band-pass reach further down than up there (`_rpPointsDown`). A call without the samples asks
          instead if the negative lobe of `bp` is more than EC_RP_OPP_MARGIN times the positive one.
     Limits fixed by Tern #23093 before the count; on made-up ECG no noise level placed more beats
     >15 ms off than the first pass alone. Known limit: an upright bigeminy at no noise — the median
     beat is a mix that both shapes match — keeps the first-pass places. */
  const EC_RP_MATCH_R = 0.6,
    EC_RP_LAG_MS = 15,
    EC_RP_OPP_MARGIN = 1.3,
    EC_RP_WIN_SEC = 0.1;
  function _rpVertex(bp, i) {
    const a = bp[i - 1],
      b = bp[i],
      c = bp[i + 1],
      den = a - 2 * b + c;
    let delta = den !== 0 ? (0.5 * (a - c)) / den : 0;
    if (!isFinite(delta) || Math.abs(delta) > 1) delta = 0;
    return i + delta;
  }
  // index of the largest sg·bp in [lo, hi], clamped to [1, N-2]; the first of equal values wins;
  // `init` when the clamped window is empty (the first pass keeps the detection, as it always did)
  function _rpExt(bp, lo, hi, sg, init = lo) {
    let bi = init,
      bv = -Infinity;
    const end = Math.min(bp.length - 2, hi);
    for (let j = Math.max(1, lo); j <= end; j++) {
      const v = sg * bp[j];
      if (v > bv) {
        bv = v;
        bi = j;
      }
    }
    return [bi, bv];
  }
  function _rpSeg(bp, c, h) {
    const o = new Float64Array(2 * h + 1),
      last = bp.length - 1;
    for (let j = -h; j <= h; j++) o[j + h] = bp[Math.min(last, Math.max(0, c + j))];
    return o;
  }
  function _rpCorr(a, b) {
    const n = a.length;
    let ma = 0,
      mb = 0;
    for (let i = 0; i < n; i++) {
      ma += a[i];
      mb += b[i];
    }
    ma /= n;
    mb /= n;
    let x = 0,
      y = 0,
      z = 0;
    for (let i = 0; i < n; i++) {
      const da = a[i] - ma,
        db = b[i] - mb;
      x += da * db;
      y += da * da;
      z += db * db;
    }
    return x / Math.sqrt(y * z || 1);
  }
  /* The band-pass can make a deep and wide second wave larger than the main wave of a PVC, so the lobes of `bp` name
     the wrong wave, up to 110 ms late: the second wave of an upright PVC (Tern #31158) and the side wave of an
     inverted one (Tern #31212). The samples before the filter still show which wave is larger. The
     median comes from twice the window: a wide PVC fills ±100 ms, and the median of that part lies on the wave. */
  function _rpPointsDown(samples, c, h) {
    const part = (w) => Float64Array.from(samples.slice(Math.max(0, c - w), Math.min(samples.length, c + w + 1))).sort(),
      near = part(h),
      m = median(part(2 * h));
    return m - near[0] > near[near.length - 1] - m;
  }
  /** @param {ArrayLike<number>} bp @param {ArrayLike<number>} peaks @param {number} fs
      @param {Int16Array|Float32Array|Float64Array} [samples] the samples that gave `bp`, with the same sign (`detectOriented().samples`);
        without them rule 3 reads the filtered signal alone */
  function refinePeaks(bp, peaks, fs, samples) {
    const n = peaks.length;
    const times = new Float64Array(n);
    const refIdx = new Float64Array(n);
    // first pass: the largest bp in ±40 ms, then the parabolic vertex
    const w = Math.round(0.04 * fs);
    for (let k = 0; k < n; k++) {
      const i = peaks[k];
      refIdx[k] = _rpVertex(bp, _rpExt(bp, i - w, i + w, 1, i)[0]);
    }
    if (n) {
      const h = Math.round(EC_RP_WIN_SEC * fs),
        snap = Math.round((EC_RP_LAG_MS / 1000) * fs),
        segs = new Array(n);
      for (let k = 0; k < n; k++) segs[k] = _rpSeg(bp, Math.round(refIdx[k]), h);
      const T = new Float64Array(2 * h + 1),
        col = new Float64Array(n);
      for (let j = 0; j <= 2 * h; j++) {
        for (let k = 0; k < n; k++) col[k] = segs[k][j];
        col.sort();
        T[j] = col[n >> 1];
      }
      const sgT = T[h] >= 0 ? 1 : -1;
      for (let k = 0; k < n; k++) {
        if (_rpCorr(segs[k], T) >= EC_RP_MATCH_R) continue;
        const c0 = Math.round(refIdx[k]);
        let bl = 0,
          bc = -2;
        for (let L = -h; L <= h; L++) {
          const r = _rpCorr(_rpSeg(bp, c0 + L, h), T);
          if (r > bc) {
            bc = r;
            bl = L;
          }
        }
        if (bc >= EC_RP_MATCH_R && (Math.abs(bl) / fs) * 1000 > EC_RP_LAG_MS) {
          const c = c0 + bl;
          refIdx[k] = _rpVertex(bp, _rpExt(bp, c - snap, c + snap, sgT)[0]);
          continue;
        }
        const c = peaks[k],
          neg = _rpExt(bp, c - h, c + h, -1),
          pos = _rpExt(bp, c - h, c + h, 1);
        if (samples ? _rpPointsDown(samples, c, h) : neg[1] > EC_RP_OPP_MARGIN * pos[1]) refIdx[k] = _rpVertex(bp, neg[0]);
      }
    }
    for (let k = 0; k < n; k++) times[k] = refIdx[k] / fs;
    return { times, refIdx };
  }

  // kurtosis (peakedness) of a window — clean ECG is leptokurtic
  function kurtosis(int16, s, e) {
    let m = 0,
      n = 0;
    for (let i = s; i < e; i++) {
      m += int16[i];
      n++;
    }
    if (!n) return 0;
    m /= n;
    let m2 = 0,
      m4 = 0;
    for (let i = s; i < e; i++) {
      const d = int16[i] - m;
      m2 += d * d;
      m4 += d * d * d * d;
    }
    m2 /= n;
    m4 /= n;
    return m2 > 0 ? m4 / (m2 * m2) : 0;
  }
  /* ── §∅ THE RAIL IS A PER-FILE QUANTITY, NOT A CONSTANT ───────────────────────────────────────
     `computeSQI`'s rail leg keyed on `|int16| > 31000`. Measured over 597 deduplicated ECG files:
     it fires on **0 of 112** real saturation runs, because the H10 saturates at **~18,100-19,500**,
     at a rail that differs PER FILE — 29 distinct values across the 62 files that carry one. A
     global constant is the wrong SHAPE here, not merely the wrong number: any single value repeats
     the defect at a different magnitude. (`ECG-SATURATION-ABSENCE-2026-09-18-BRIEF.md`.)

     THE RULE IS `nightqc.rail_value`'s, PORTED: the rail is the HISTOGRAM SPIKE NEAREST THE EDGE,
     not the edge. Scan the outermost few occupied values, stopping at a value gap so the window
     never reaches across an empty region into the bulk, then take the dominant one — and require it
     to OUT-COUNT its nearest occupied neighbour, because isolation alone is not a pin (a lone
     outlier sample is isolated and is not a rail).

     ⚠️ THE PORT WAS MEASURED BEFORE IT WAS WRITTEN, because these constants were tuned on u8 pleth
     and this is int16 µV. Over the same 62 files: a rail QUALIFIES on 62 of 62, `railHi` equals the
     observed maximum on 58 and differs on 4 — so the spike search is doing real work rather than
     degenerating to min/max — and the median gap between occupied values is 3 against `GAP_MAX = 4`.
     That last figure is the port's margin and it is thin: a lower-amplitude recording with sparser
     occupied values would stop the scan at the edge. Recorded so the next person does not have to
     rediscover that the port holds *here* without holding everywhere.

     🔴 AND AN UNQUALIFIED RAIL IS `null`, NEVER A FALLBACK TO THE EXTREME. A file whose rail cannot
     be qualified is UNMEASURED for saturation — it is not "no saturation". Falling back to min/max
     would manufacture a rail out of an absence, which is §∅ at the classifier: the same shape as
     reporting `disagreed` where the sidecar never looked, and as a run at no rail being filed as
     mid-range. `railAbsent` is the honest third state and `quality.ecgRail` publishes it. */
  function ecgRails(int16) {
    const freq = new Map();
    for (let i = 0; i < int16.length; i++) freq.set(int16[i], (freq.get(int16[i]) || 0) + 1);
    const vals = Array.from(freq.keys()).sort((a, b) => a - b);
    if (vals.length < 2) return { railLo: null, railHi: null, mirrorLo: null, mirrorHi: null, values: [], absent: true };
    const RAIL_SCAN_VALUES = 8, // capture-host `_RAIL_SCAN_VALUES`
      RAIL_GAP_MAX = 4, // capture-host `_RAIL_GAP_MAX`
      RAIL_SPIKE_MIN = 5; // capture-host `_RAIL_SPIKE_MIN`
    const railAt = (end) => {
      const at = (k) => (end === 'lo' ? vals[k] : vals[vals.length - 1 - k]);
      const cnt = (k) => freq.get(at(k)) || 0;
      let take = 1;
      while (take < Math.min(RAIL_SCAN_VALUES, vals.length) && Math.abs(at(take) - at(take - 1)) <= RAIL_GAP_MAX) take++;
      let best = null,
        bestC = -1;
      for (let k = 0; k < take; k++)
        if (cnt(k) > bestC) {
          bestC = cnt(k);
          best = at(k);
        }
      const neighbour = take < vals.length ? cnt(take) : 0;
      return bestC >= RAIL_SPIKE_MIN * Math.max(1, neighbour) ? best : null;
    };
    /* 🔴 A VALUE HOLDING MOST OF THE RECORD IS THE BASELINE, NOT A RAIL. Without this the rule
       convicts a silent baseline: an idealised beat train on an exact-zero floor makes 0 both the
       edge value AND 93.4 % of the record, so it out-counts its neighbour by far more than
       `RAIL_SPIKE_MIN` and qualifies — and then EVERY beat window contains baseline samples, so
       every beat trips `flatBad`. Found by this change reddening the composite-SQI weight group,
       which is a gate on working behaviour and therefore a true positive about the rule.

       ⚠️ THE DISCRIMINATOR IS SHARE, NOT IDENTITY. "The rail must not be the modal value" was tried
       first and is WRONG: on real ECG a heavily-saturated file legitimately has its rail as the mode,
       and that guard loses **19 of 62** real files. The populations separate on SHARE instead, with
       room to spare — global-mode share is **0.78-11.53 %** across the 62 real files carrying
       saturation, against **93.4 %** for the synthetic baseline. The cut sits between them at a half,
       ~4x clear of the real maximum and ~2x below the synthetic: measured, not chosen. */
    const half = int16.length / 2;
    const notBaseline = (v) => v != null && (freq.get(v) || 0) <= half;
    const railLo = notBaseline(railAt('lo')) ? railAt('lo') : null,
      railHi = notBaseline(railAt('hi')) ? railAt('hi') : null;
    /* ── THE RAIL IS MATCHED BY MAGNITUDE (owner ruling 2026-09-21, D9.3) ─────────────────────────
       The H10 saturates POSITIVE at the magnitude of its NEGATIVE rail, minus the int16 asymmetry.
       Measured on every file the residue row named plus the two it did not: -18033 ↔ 18031,
       -18133 ↔ 18131, -18733 ↔ 18731, -18233 ↔ 18231, -18600 ↔ 18597 — the positive pin sits 2-3 µV
       under |railLo| on 5 of 5. On three of those files the edge search above NEVER REACHES IT: a
       handful of stray samples ABOVE the real pin (18 at 18064 on 09-16, 2 at 18597 on 09-12, 8 at
       18731 on 09-15 — the file's opening samples, at what looks like the previous session's rail)
       are the outermost occupied value, the scan stops at the first value gap, and `railHi` comes
       back as that startup spike (09-16) or as null (09-12, 09-15). The real positive rail — 1381,
       1968 and 703 samples — is invisible to an edge-anchored search and to an exact-equality
       matcher alike. Three positive saturation runs of the census fell outside the population
       entirely: not caught, not counted (`2026-09-20-positive-saturation-at-negated-low-rail`).

       So each qualified rail is MIRRORED: the histogram spike within `RAIL_GAP_MAX` of its negated
       value is a rail too, under the SAME qualification (out-count the nearest occupied neighbour
       outside the window by `RAIL_SPIKE_MIN`, and not the baseline). The window is the scan's own
       adjacency width, not a new tolerance — the 2-3 µV asymmetry sits inside it with margin, and a
       lone stray sample at |railLo| does not qualify because it out-counts nothing. Emission stays
       EXACT-VALUE against the qualified set (`values`): "within N of the rail" would admit signal
       under the pin, the one-sided rule the PPG side adopted after measurement. */
    const mirrorOf = (rail) => {
      if (rail == null) return null;
      const c = -rail;
      let best = null,
        bestC = 0;
      for (let v = c - RAIL_GAP_MAX; v <= c + RAIL_GAP_MAX; v++) {
        const k = freq.get(v) || 0;
        if (k > bestC) {
          bestC = k;
          best = v;
        }
      }
      if (best == null || !notBaseline(best)) return null;
      // the nearest occupied value just OUTSIDE the window on either side — the edge search's
      // "neighbour", so the mirror is held to the same bar as the rail it mirrors
      let below = null,
        above = null;
      for (let i = 0; i < vals.length; i++) {
        if (vals[i] < c - RAIL_GAP_MAX) below = vals[i];
        else if (vals[i] > c + RAIL_GAP_MAX) {
          above = vals[i];
          break;
        }
      }
      const nb = Math.max(below == null ? 0 : freq.get(below), above == null ? 0 : freq.get(above));
      return bestC >= RAIL_SPIKE_MIN * Math.max(1, nb) ? best : null;
    };
    const mirrorLo = mirrorOf(railLo),
      mirrorHi = mirrorOf(railHi);
    const values = [];
    for (const v of [railLo, railHi, mirrorLo, mirrorHi]) if (v != null && values.indexOf(v) < 0) values.push(v);
    return {
      railLo: railLo,
      railHi: railHi,
      // the positive spike at |railLo| / the negative spike at -|railHi|; null when none qualifies
      mirrorLo: mirrorLo,
      mirrorHi: mirrorHi,
      // every qualified rail value — the set the matcher keys on
      values: values,
      absent: values.length === 0
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-BEAT SQI  (composite 0..1 → the `sqi` of a Ganglior event, not its conf)
  //  flatline/rail · kurtosis · two-detector agreement (bSQI) · RR plausibility · range
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ F1 (Tern batch 148) — THE PER-BEAT LEG CANNOT REPORT A SPAN THAT HELD NO BEAT. `computeSQI`
     tests for a flat run only inside a ±130 ms window around a detected peak, and the strip's greyed
     spans are keyed to those same beats, so a lead-off carried no beat, no quality entry and no
     shading while the waveform arm painted every one of its samples as ordinary measured trace: a 9 s
     lead-off inside a 60 s record drew one unbroken polyline and 0 shading rects. This scan reads the
     WHOLE record and decides by RUN LENGTH (CLAUDE.md §∅), never by value membership — a run whose
     successive samples differ by less than the 2-LSB step the per-beat leg already uses is a stretch
     in which the amplifier reported no movement at ANY dc offset, so a disconnected lead at 0 µV and
     one parked at a rail both qualify, and a legal 0 sample inside a real QRS does not. The floor is
     2 s: longer than the isoelectric stretch a 30 bpm beat can hold (about 1.2 s) and far shorter than
     the spans this exists to mark. The spans STATE AN ABSENCE and carry no score: a consumer shades
     them, and it never reads a value out of one.
     THE AXIS IS THE SAMPLE AXIS, `i / fs`, which is the axis the strip paints. It is deliberately not
     the beat axis: `analyze` can fold a dropout's dead time into beat times, and a device counter can
     replace them altogether, so a span expressed on that axis would not land where the trace is. */
  const EC_FLAT_MIN_SEC = 2;
  function ecgFlatSpans(int16, fs, minSec) {
    const out = [];
    if (!int16 || !int16.length || !Number.isFinite(fs) || fs <= 0) return out;
    const need = Math.max(2, Math.round((Number.isFinite(minSec) && minSec > 0 ? minSec : EC_FLAT_MIN_SEC) * fs));
    let a = 0;
    for (let i = 1; i <= int16.length; i++) {
      // the run a..i-1 ends at the first step the amplifier did move, and at the end of the record
      if (i < int16.length && Math.abs(int16[i] - int16[i - 1]) < 2) continue;
      if (i - a >= need) out.push({ t0: +(a / fs).toFixed(3), t1: +((i - 1) / fs).toFixed(3) });
      a = i;
    }
    return out;
  }

  function computeSQI(int16, fs, peaks, times, peaksB) {
    /* ONCE per record, not per beat: a rail is a property of the whole signal's histogram, and
       computing it inside the ±130 ms beat window would ask 130 samples what the recording's
       saturation level is. */
    const rails = ecgRails(int16);
    /* COUNTED once over the whole record, not only inside beat windows: a saturation run with no
       detected beat near it is exactly the one the per-beat leg never examines, and the count is
       what makes that population visible (`quality.ecgRail.samples`). */
    let railSamples = 0;
    if (!rails.absent) for (let i = 0; i < int16.length; i++) if (rails.values.indexOf(int16[i]) >= 0) railSamples++;
    const n = peaks.length;
    const sqi = new Float32Array(n);
    /* THE TYPE FLOOR READS NOISE, NOT RHYTHM (row 2026-12-20-ecgdex-types-a-real-pvc-as-a-pac, Tern #22957).
       `rrPlaus` marks a beat down when its interval differs from the mean of the two beside it. A PVC
       makes a short interval and a pause, so its own timing lowered its score and the score of the beat
       after it, and `ECGMorph.classifyBeats` refused the PVC at its floor of 0.55. `sqiType` is the same
       sum with `rrPlaus` set to 1, but only for a beat the second detector also found AND whose interval
       is plausible (300 to 2000 ms). An unmatched detection keeps its `sqi`, so a false peak with a poor
       interval still falls under the floor. `sqi` itself does not change. */
    const sqiType = new Float32Array(n);
    // RR (ms) from refined times
    const rr = new Float64Array(n);
    for (let k = 1; k < n; k++) rr[k] = (times[k] - times[k - 1]) * 1000;
    rr[0] = rr[1] || 1000;
    // bSQI: does detector B have a peak within ±50 ms of each A peak?
    const tolB = 0.05 * fs;
    let bp2 = 0;
    const matchB = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const target = peaks[k];
      while (bp2 < peaksB.length && peaksB[bp2] < target - tolB) bp2++;
      // search nearby (don't consume monotonically too aggressively)
      let found = false;
      for (let j = Math.max(0, bp2 - 2); j < peaksB.length && peaksB[j] <= target + tolB; j++) {
        if (Math.abs(peaksB[j] - target) <= tolB) {
          found = true;
          break;
        }
      }
      matchB[k] = found ? 1 : 0;
    }
    /* TERM ACCUMULATORS — TCH-FUSED-ROBUST-HAT-FOLLOWUPS Do 5, step 1: "make bSQI observable".
       The composite below is 0.30·kSQI + 0.28·matchB + 0.24·rrPlaus + 0.18·ampOK, and until now only
       the COMPOSITE left this function. That made a dead term indistinguishable from a live one — a
       bSQI stuck at 0 would silently run the score on 72 % of its intended inputs and nothing
       downstream could see it. These are means over the record, computed in the loop that already
       computes each term, so the cost is four adds per beat and the arithmetic below is untouched. */
    let sumK = 0,
      sumB = 0,
      sumR = 0,
      sumA = 0,
      nFlat = 0;
    for (let k = 0; k < n; k++) {
      const i = peaks[k];
      const s = Math.max(0, i - Math.round(0.13 * fs)),
        e = Math.min(int16.length, i + Math.round(0.13 * fs));
      // flatline / rail: count identical or near-identical runs
      let flatRun = 0,
        maxFlat = 0,
        railHit = 0,
        prev = int16[s];
      for (let j = s + 1; j < e; j++) {
        if (Math.abs(int16[j] - prev) < 2) {
          flatRun++;
          if (flatRun > maxFlat) maxFlat = flatRun;
        } else flatRun = 0;
        /* AT the file's own rail, not above a constant. `absent` ⇒ this leg contributes nothing
           and says so through `quality.ecgRail`, rather than reading as clean signal. */
        if (!rails.absent && rails.values.indexOf(int16[j]) >= 0) railHit++;
        prev = int16[j];
      }
      const flatBad = maxFlat > 0.2 * fs || railHit > 3; // >200 ms flat
      // kurtosis
      const kurt = kurtosis(int16, s, e);
      const kSQI = Math.max(0, Math.min(1, (kurt - 2.5) / 8)); // clean QRS window: kurt ~5–15
      // RR plausibility
      const rrk = rr[k];
      const rrOK = rrk >= 300 && rrk <= 2000;
      let rrDev = 0;
      if (k > 1 && k < n - 1) {
        const loc = (rr[k - 1] + rr[k + 1]) / 2;
        rrDev = loc ? Math.abs(rrk - loc) / loc : 0;
      }
      const rrPlaus = rrOK ? Math.max(0, 1 - Math.max(0, rrDev - 0.2) / 0.6) : 0;
      // range / amplitude sanity
      let mn = Infinity,
        mx = -Infinity;
      for (let j = s; j < e; j++) {
        if (int16[j] < mn) mn = int16[j];
        if (int16[j] > mx) mx = int16[j];
      }
      const amp = mx - mn;
      const ampOK = amp > 180 && amp < 6000 ? 1 : amp <= 180 ? 0 : 0.4;
      // composite
      let q = 0.3 * kSQI + 0.28 * matchB[k] + 0.24 * rrPlaus + 0.18 * ampOK;
      if (flatBad) q *= 0.15;
      sqi[k] = Math.max(0, Math.min(1, q));
      if (matchB[k] === 1 && rrOK) {
        let qType = 0.3 * kSQI + 0.28 + 0.24 + 0.18 * ampOK;
        if (flatBad) qType *= 0.15;
        sqiType[k] = Math.max(0, Math.min(1, qType));
      } else sqiType[k] = sqi[k];
      sumK += kSQI;
      sumB += matchB[k];
      sumR += rrPlaus;
      sumA += ampOK;
      if (flatBad) nFlat++;
    }
    /* REFUSE, DO NOT FABRICATE (Clock Contract §2.6, applied to the term breakdown): with no beats
       there is no mean, and a 0 would read as "measured, and the term is dead" — the exact confusion
       this breakdown exists to end. Null-VALUED fields rather than a null object, matching the
       lombScargle precedent a few hundred lines up: callers read `terms.bSQI` and a bare null would
       crash them; the absence has to be visible without breaking the shape. */
    const mean = n > 0 ? (x) => +(x / n).toFixed(4) : () => null;
    const terms = {
      n,
      kSQI: mean(sumK),
      bSQI: mean(sumB),
      rrPlaus: mean(sumR),
      ampOK: mean(sumA),
      flatBadPct: n > 0 ? +((100 * nFlat) / n).toFixed(2) : null
    };
    const ecgRail = {
      lo: rails.railLo,
      hi: rails.railHi,
      mirrorLo: rails.mirrorLo,
      mirrorHi: rails.mirrorHi,
      absent: rails.absent,
      // null, not 0, when no rail qualified: an unmeasured record is not an unsaturated one (§∅)
      samples: rails.absent ? null : railSamples
    };
    /* `matchB[k]` is 1 where the second detector found beat k too. `terms` holds only its mean, and
       the heart-rate line needs the mark of each beat (C5, see `detectCVHR`). */
    return { sqi, sqiType, rr, terms, matchB, ecgRail, flatSpans: ecgFlatSpans(int16, fs, EC_FLAT_MIN_SEC) };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  BUILD NN SERIES  — gate by SQI, interpolate excluded/implausible beats so
  //  the tachogram stays time-aligned (Kubios/Malik style). Surfaces correction
  //  rate + % analyzable.
  // ════════════════════════════════════════════════════════════════════════
  /* THE PER-BEAT QUALITY FLOOR, named once. `buildNN` replaces a beat below it with the local median,
     and the epoch engine refuses a window whose mean quality is below it (Tern batch 170 F1, EP-1):
     in such a window the typical beat was replaced, so its rate and variability describe the
     interpolation and not the heart. */
  const EC_SQI_FLOOR = 0.3;

  /* ONE R PEAK IN THE WRONG PLACE SPOILS TWO INTERVALS. Noise near a beat can put the peak 100 ms early
     or late. One interval then reads long and the next reads short by the same amount, and each stays
     inside the 20 % ectopy rule at a slow rate (1280 and 920 ms round a median of 1100). An extra peak
     splits one interval in two: the short part goes out on range, and the long part stays in. RMSSD
     squares each step, so a few such beats in 5 minutes raise it by a third.

     `longShortPairs` marks both intervals of such a pair. It reads the RAW intervals, and it judges them
     against the median and the spread of the five intervals on each side:
       · pair  — opposite signs, each at least `tol` off the median, a sum within half the smaller one,
                 and the interval before and after within half of it (so an alternation is no pair);
       · split — one part already replaced, and both parts together equal one median interval within `tol`,
                 and they lie nearer to it than either part alone (so a good interval beside a short
                 one stays, as after a dropout).
     `tol` is the larger of 5 % of the median and 3 robust spreads, so a strong breathing rhythm raises its
     own bar.

     THE COUNT NAMES THE SHAPE, NOT THE CAUSE. An early beat with a full pause has the shape of a pair, and
     intervals alone cannot tell the two apart. Both leave the normal-to-normal series. On open records with
     beat marks by hand, most pairs that this rule added were early beats, so a count named after the
     misplaced peak would call a true early beat an error of the detector. The peak times stay as they are. */
  const EC_PAIR_FLOOR = 0.05;
  const EC_PAIR_SPREADS = 3;
  const EC_PAIR_MIN_NEIGHBOURS = 6;
  function longShortPairs(rr, corrected, spansGap) {
    const n = rr.length,
      out = new Uint8Array(n);
    const mid = median;
    for (let k = 1; k + 2 < n; k++) {
      if (spansGap[k] || spansGap[k + 1] || (corrected[k] && corrected[k + 1])) continue;
      const seg = [];
      for (let j = Math.max(1, k - 5); j < Math.min(n, k + 7); j++) {
        if (j !== k && j !== k + 1 && !spansGap[j] && !corrected[j]) seg.push(rr[j]);
      }
      if (seg.length < EC_PAIR_MIN_NEIGHBOURS) continue;
      const med = mid(seg),
        spread = 1.4826 * mid(seg.map((x) => Math.abs(x - med))),
        tol = Math.max(EC_PAIR_FLOOR * med, EC_PAIR_SPREADS * spread),
        a = rr[k] - med,
        b = rr[k + 1] - med,
        lo = Math.min(Math.abs(a), Math.abs(b));
      const pair = a * b < 0 && lo >= tol && Math.abs(a + b) <= 0.5 * lo && !spansGap[k - 1] && !spansGap[k + 2] && Math.abs(rr[k - 1] - med) <= 0.5 * lo && Math.abs(rr[k + 2] - med) <= 0.5 * lo;
      const whole = Math.abs(rr[k] + rr[k + 1] - med);
      const split = (corrected[k] || corrected[k + 1]) && whole <= tol && whole < Math.min(Math.abs(a), Math.abs(b));
      if (pair || split) out[k] = out[k + 1] = 1;
    }
    return out;
  }
  /* THE JUMP LIMIT of the 20 % test. The twin of `_pdJumpLimit` in pulsedex-dsp.js, with the same four
     constants; a test holds the two to the same flags. The limit is EC_JUMP_SCALE times the quartile
     deviation of the quiet beat-to-beat differences, over EC_JUMP_QUIET of them, and never above
     EC_JUMP_CAP of the local median. A difference is quiet when neither of its two intervals fails
     the old rule. A strong swing in a short record leaves too few quiet differences. The scale then
     comes from all differences between two intervals in range, and from EC_JUMP_MIN of them at least.
     This short branch is only for a swing. In a slow swing a rise follows a rise, so most pairs of
     differences in a row have the same sign. In noise and in an irregular rhythm most pairs change sign,
     and the scale of all differences would then hide the beats that the 20 % rule replaces: the old rule
     stays. The count takes the sign and not the product, or a few large early beats decide for the whole
     record (Tern #20634). The limit of 0, as many pairs with one sign as with two, is our own choice.
     A known limit: an irregular rhythm in which each interval is close to the one before it can also
     pass as a swing. In made-up records with a correlation of 0.8, about one in four did (Tern #20634).
     The same rhythm in a longer record leaves enough quiet differences, so this test does not run. The
     limit comes from those differences, and none of 200 such records of 200 intervals got the mark.
     The test has an edge at 4 beats for each breath: there the two signs come equally often, so a
     swing that fast keeps the old rule (Lark #21067). */
  const EC_JUMP_SCALE = 7,
    EC_JUMP_QUIET = 91,
    EC_JUMP_MIN = 30,
    EC_JUMP_CAP = 0.4;
  /** Linear percentile of a sorted array, as numpy's default. @param {Float64Array} w @param {number} p */
  const _ecPct = (w, p) => {
    const x = p * (w.length - 1),
      lo = Math.floor(x),
      hi = Math.ceil(x);
    return w[lo] + (w[hi] - w[lo]) * (x - lo);
  };
  /** @param {ArrayLike<number>} v @param {Uint8Array} f old flags @param {Float64Array} m local medians
   *  @param {Uint8Array} hard 1 where the interval is out of range, below the SQI floor or across a gap
   *  @returns {{d:Float64Array, th:Float64Array}|null} null with fewer than EC_JUMP_MIN differences in range,
   *  or when the short branch finds no swing */
  function _ecJumpLimit(v, f, m, hard) {
    const n = v.length,
      d = new Float64Array(n + 1);
    let g = [];
    for (let i = 1; i < n; i++) d[i] = v[i] - v[i - 1];
    for (let i = 0; i < n; i++) if (!f[i] && !(i > 0 && f[i - 1]) && isFinite(d[i])) g.push(i);
    if (g.length < EC_JUMP_QUIET) {
      g = [];
      for (let i = 1; i < n; i++) if (!hard[i] && !hard[i - 1] && isFinite(d[i])) g.push(i);
      if (g.length < EC_JUMP_MIN) return null;
      let runs = 0;
      for (let j = 1; j < g.length; j++) if (g[j] === g[j - 1] + 1) runs += Math.sign(d[g[j]] * d[g[j - 1]]);
      if (!(runs > 0)) return null;
    }
    const L = g.length;
    const H = Math.min(EC_JUMP_QUIET >> 1, L - 1), // the reflection below needs H < L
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
      q[j] = (_ecPct(w, 0.75) - _ecPct(w, 0.25)) / 2;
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
      th[i] = Math.min(EC_JUMP_SCALE * s, EC_JUMP_CAP * m[i]);
    }
    return { d, th };
  }
  /** The physiological range of one interval, in ms. @param {number} v */
  const _rrInRange = (v) => v >= 300 && v <= 2000;
  /** 1 where an interval outside that range agrees with the median of all its usable neighbours. Near an end
   *  or a gap one side holds too few, so the search takes more from the other side, up to 10 slots away. The
   *  nearest judged interval must not answer for it: a real pause can be the last interval of a record.
   *  @param {ArrayLike<number>} rr @param {number} thr the relative limit @param {(k:number)=>boolean} usable */
  function _steadyRhythm(rr, thr, usable) {
    const n = rr.length,
      out = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      if (_rrInRange(rr[k]) || !(rr[k] > 0) || !usable(k)) continue;
      const all = [];
      for (let j = Math.max(0, k - 5); j < Math.min(n, k + 6); j++) if (j !== k && usable(j) && rr[j] > 0) all.push(rr[j]);
      for (let d = 6; d <= 10 && all.length < EC_PAIR_MIN_NEIGHBOURS; d++) for (const j of [k - d, k + d]) if (j >= 0 && j < n && usable(j) && rr[j] > 0) all.push(rr[j]);
      if (all.length < EC_PAIR_MIN_NEIGHBOURS) continue;
      all.sort((a, b) => a - b);
      const h = all.length >> 1,
        m = all.length % 2 ? all[h] : (all[h - 1] + all[h]) / 2; // the middle of an even set: its upper half must not answer alone
      if (Math.abs(rr[k] - m) <= thr * m) out[k] = 1;
    }
    return out;
  }
  function buildNN(times, rr, sqi, sqiThr, ectopyThr) {
    sqiThr = sqiThr == null ? EC_SQI_FLOOR : sqiThr;
    ectopyThr = ectopyThr == null ? 0.2 : ectopyThr; // Malik 20% rule (Task Force 1996 / Kubios)
    const n = rr.length;
    const nn = new Float64Array(n);
    const tt = new Float64Array(n);
    const corrected = new Uint8Array(n);
    let nEctopy = 0;
    for (let k = 0; k < n; k++) {
      nn[k] = rr[k];
      tt[k] = times[k];
    }
    // Replace beats that are (a) low signal-quality, (b) physiologically implausible, OR
    // (c) ectopic — i.e. deviating >ectopyThr from the local clean median. (c) is the key
    // one: a PAC/PVC has a clean QRS (high SQI) and in-range RR, so it passes (a)+(b)
    // untouched yet injects two large beat-to-beat jumps that massively inflate rMSSD/pNN50.
    // Without it, ECGDex disagrees with PulseDex/Kubios on the same recording.
    // NB: start at k=0 — the FIRST beat (sensor-contact startup artifact, e.g. a 474 ms
    // beat ≈127 bpm against a ~1200 ms mean) must be range/relative-gated too, or it
    // survives into minRR/maxHR. The local median uses forward neighbours for k=0.
    /* §∅ — AN INTERVAL THAT STRADDLES A DROPOUT IS NOT A CORRUPTED BEAT, IT IS AN ABSENCE ─────────
       Every rule below repairs a beat that was MIS-MEASURED: low SQI, out of physiological range, or
       ectopic. A beat separated from its predecessor by a 74-second hole is none of those. It is a
       true statement — that much time really did pass with no signal — and it is out of range for
       exactly that reason, so `rangeBad` fires and the local median gets written over it. Measured on
       a real H10 night (2026-08-25, 5 dropouts): **5 of 5 gap-straddling intervals were median-filled**,
       each a multi-second absence replaced by a plausible ~1 s heartbeat that then fed rMSSD and SDNN
       as if it were a measurement. Same class as PpgDex punch list #2, still live here.

       THE FIX IS NEITHER TO FILL IT BETTER NOR TO DROP IT. The raw value is the honest one — leave it.
       What it is NOT is a beat-to-beat measurement, so it is marked (`spansGap`) and excluded from the
       successive-difference statistics, exactly as PpgDex's `cleanMask` does. Nothing is fabricated
       and nothing is discarded: `nn`/`tt` keep their length and their meaning, and a consumer wanting
       whole-record dispersion still has every interval.

       The cut is buildNN's own `GAP_S`, hoisted so the interval this excludes and the interval that
       lands in `gapSec` can never disagree — two constants for one question eventually diverge. */
    // GAP_S is module-scope (declared beside CVHR_MAX_SPAN_S) — ONE cut for the whole file.
    const spansGap = new Uint8Array(n);
    for (let k = 1; k < n; k++) if (times[k] - times[k - 1] > GAP_S) spansGap[k] = 1;
    /* A RHYTHM THAT IS STEADY OUTSIDE 300-2000 ms IS A RHYTHM. The range test replaced each interval over
       2000 ms, so a heart at 31 bpm lost half of its SDNN. An interval outside the range is `steady`, and
       stays, when it agrees with the median of ALL its neighbours, in range or not. One long interval
       between normal beats does not agree, so it is repaired as before and is reported below. */
    const inRange = _rrInRange,
      steady = _steadyRhythm(rr, ectopyThr, (k) => !spansGap[k] && sqi[k] >= sqiThr);
    const _med = new Float64Array(n),
      _rb = new Uint8Array(n),
      _ect = new Uint8Array(n),
      _hard = new Uint8Array(n),
      _old = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const seg = [];
      // …and an absence must not be a NEIGHBOUR either: it would drag the local median it is judged against.
      for (let j = Math.max(0, k - 5); j < Math.min(n, k + 6); j++) {
        if (j !== k && !spansGap[j] && sqi[j] >= sqiThr && (inRange(rr[j]) || steady[j])) seg.push(rr[j]);
      }
      const med = seg.length ? median(seg) : 0;
      const dev = med ? Math.abs(nn[k] - med) / med : 0; // deviation from local median (relative-plausibility gate)
      const rangeBad = sqi[k] < sqiThr || (!steady[k] && (nn[k] < 300 || nn[k] > 2000));
      const ectopic = med && dev > ectopyThr;
      _med[k] = med;
      _rb[k] = rangeBad ? 1 : 0;
      _ect[k] = ectopic ? 1 : 0;
      _hard[k] = spansGap[k] || rangeBad ? 1 : 0;
      _old[k] = _hard[k] || ectopic ? 1 : 0;
    }
    /* THE 20 % TEST CORRECTS A BEAT ONLY BESIDE A SUDDEN JUMP — the PulseDex rule, held once against
       slpdb by a stamped read (PASS; Kestrel #18023, #18025). A smooth swing of a strong rhythm change
       is a real beat. An interval that fails the SQI floor or the 300-2000 ms range is corrected as
       before, and with fewer than EC_JUMP_MIN differences in range the old rule applies. */
    const replaced = new Uint8Array(n); // the slots that got a new value; `corrected` also marks a slot that kept its own
    const _jl = _ecJumpLimit(rr, _old, _med, _hard);
    for (let k = 0; k < n; k++) {
      const med = _med[k],
        rangeBad = _rb[k] === 1;
      const ectopic = _ect[k] === 1 && !(_jl && Math.max(Math.abs(_jl.d[k]), Math.abs(_jl.d[k + 1])) <= _jl.th[k]);
      if (spansGap[k]) continue; // an absence is not a correctable beat — see the block above
      if (rangeBad || ectopic) {
        /* ⚠️ `|| 1000` was the last resort and it is a FABRICATION — a hardcoded 60 bpm written into
           the series precisely when the record is least trustworthy, because it is reachable only
           where the entire ±5-beat neighbourhood failed the gate and there is nothing to interpolate
           from. Keeping the measured value and flagging it (`corrected`) says "do not trust this"
           without inventing a heart rate. */
        /* ∅ 255 F1 (Tern batch 255, unit EZ-1) — A NEIGHBOUR IS A REPLACEMENT ONLY WHEN IT IS A
           HEARTBEAT INTERVAL ITSELF. The bare `nn[k + 1] || nn[k - 1]` took any non-zero neighbour:
           an interval across a removed span, or one outside 300-2000 ms. The slot then held a copy
           of a span that is no interval, in range or not, and read as a repaired beat. Only a
           neighbour that crosses no gap and sits in the physiological range may fill the slot. With
           no such neighbour the slot keeps its measured value and its `corrected` mark. */
        const _usable = (j) => j >= 0 && j < n && !spansGap[j] && inRange(nn[j]);
        const repl = med || (_usable(k + 1) ? nn[k + 1] : _usable(k - 1) ? nn[k - 1] : 0);
        if (repl) {
          nn[k] = repl;
          replaced[k] = 1;
        }
        corrected[k] = 1;
        if (ectopic && !rangeBad) nEctopy++;
      }
    }
    /* The second pass reads the marks of the first one and adds the partners that it left in. A slot takes
       the median of its unmarked neighbours, the repair that the first pass uses. */
    const pairMark = longShortPairs(rr, corrected, spansGap);
    let nLongShort = 0;
    for (let k = 0; k < n; k++) {
      if (!pairMark[k] || corrected[k]) continue;
      const seg = [];
      for (let j = Math.max(0, k - 5); j < Math.min(n, k + 6); j++) {
        if (!pairMark[j] && !corrected[j] && !spansGap[j]) seg.push(rr[j]);
      }
      if (seg.length) {
        nn[k] = median(seg);
        replaced[k] = 1;
      }
      pairMark[k] = 2;
      nLongShort++;
    }
    for (let k = 0; k < n; k++) if (pairMark[k] === 2) corrected[k] = 1;
    let nCorr = 0;
    for (let k = 0; k < n; k++) nCorr += replaced[k]; // the rate counts the intervals that CHANGED
    /* THE LONG INTERVALS, REPORTED WITH NO CAUSE. One interval over 2000 ms between normal beats can be a
       pause, a beat that the detector missed or a short loss of contact, and the interval alone cannot say
       which. The NN series holds a repair in its place. So the measured length goes out under its own name,
       as `maxRRGapSpanning` does. Both beats at its ends must pass the signal-quality floor. */
    let nLongRR = 0,
      longestRR = 0;
    for (let k = 1; k < n; k++) {
      if (spansGap[k] || steady[k] || !(rr[k] > SHORT_GAP_S * 1000) || !(sqi[k] >= sqiThr && sqi[k - 1] >= sqiThr)) continue;
      nLongRR++;
      longestRR = Math.max(longestRR, rr[k]);
    }
    let nGood = 0;
    for (let k = 0; k < n; k++) if (sqi[k] >= sqiThr) nGood++;
    // ── gap-aware coverage ──────────────────────────────────────────────────────
    // A real recording with the strap off (or a sensor dropout) leaves big inter-beat
    // gaps. tt[N-1] then over-states duration and % clean-beats hides the dead time.
    // GAP_S is declared above, where the same cut decides which intervals are absences.
    let activeSec = 0,
      gapSec = 0,
      nGaps = 0,
      shortGapSec = 0,
      nShortGaps = 0;
    for (let k = 1; k < n; k++) {
      const d = tt[k] - tt[k - 1];
      if (d <= 0) continue;
      if (d > GAP_S) {
        gapSec += d;
        nGaps++;
      } else {
        activeSec += d;
        /* ANNOTATION ONLY — the second the line above already counted, named. `activeSec` keeps it,
           `coveragePct` keeps its value and `lowCoverage` keeps its meaning. A reader that sees
           100 % coverage beside 54 s over 6 short gaps can tell the dead time was there. */
        if (d > SHORT_GAP_S) {
          shortGapSec += d;
          nShortGaps++;
        }
      }
    }
    const spanSec = n > 1 ? tt[n - 1] - tt[0] : 0;
    /* §∅ — A COVERAGE OVER A ZERO SPAN IS UNMEASURED, NOT COMPLETE ────────────────────────────────
       `activeSec / spanSec` has no value when the beat series spans no time, and this line published
       **100** for it: a full-coverage claim about a record that measured no span. Two inputs reach it.
       Fewer than two intervals leaves `spanSec` at its 0 initialiser, and a device counter that never
       advances gives `tt[n-1] === tt[0]` over any number of beats — the device axis above is adopted
       on FINITE stamps alone (it never asks whether they advance), so a stuck counter arrives here
       through `analyze` itself.

       THE PRODUCT MUST TRAVEL WITH IT. `analyzablePct` is `cleanBeatPct × coverage/100`, and
       `null / 100` is 0 in JavaScript, so nulling the coverage alone would convert a fabricated
       100 % into a fabricated 0 % — the same bug with a worse number. The two fields are one
       measurement and one product of it, so they refuse together, each naming its own cause.
       `cleanBeatPct` and `correctionRate` divide by `n` and answered NaN over an empty series;
       `analyze` refuses under 12 peaks, so that input arrives only through the exported
       `_kernel.buildNN`, and a NaN there still reads as `null` once exported. */
    const coveragePct = spanSec > 0 ? +((activeSec / spanSec) * 100).toFixed(1) : null;
    const coveragePctReason =
      spanSec > 0 ? null : n > 1 ? 'the beat series spans no time — no span to divide the covered time by' : 'fewer than two beat intervals — no span exists to measure coverage over';
    const cleanBeatPct = n ? +((nGood / n) * 100).toFixed(1) : null;
    const cleanBeatPctReason = n ? null : 'no beat intervals — no population to score';
    // Honest headline: clean-beat fraction discounted by how much of the span is covered.
    const analyzablePct = coveragePct == null || cleanBeatPct == null ? null : +(cleanBeatPct * Math.min(1, coveragePct / 100)).toFixed(1);
    const analyzablePctReason =
      analyzablePct != null ? null : coveragePct == null ? 'beat coverage is unmeasured, so the clean-beat share cannot be discounted by it' : 'no beat intervals — no clean-beat share to discount';
    return {
      nn,
      tt,
      corrected,
      /* nn-aligned: 1 where the quality of beat k or the range of interval k was the reason to refuse
         it, not its distance from the local median. */
      rangeBad: _rb,
      /* nn-aligned: 1 where interval k straddles a >GAP_S dropout, i.e. real time passed with no
         signal between beat k-1 and beat k. Such an interval is a true elapsed time and NOT a
         beat-to-beat measurement, so every successive-difference statistic must skip the pair.
         All-zero on a contiguous recording, which is every committed fixture. */
      spansGap,
      nSpansGap: spansGap.reduce((a, b) => a + b, 0),
      correctionRate: n ? +((nCorr / n) * 100).toFixed(2) : null,
      correctionRateReason: n ? null : 'no beat intervals — no population to correct',
      analyzablePct,
      analyzablePctReason,
      cleanBeatPct,
      cleanBeatPctReason,
      coveragePct,
      coveragePctReason,
      nCorrected: nCorr,
      nLongRR,
      longestRR: nLongRR ? Math.round(longestRR) : null,
      nEctopyCorrected: nEctopy,
      /* Intervals that ONLY the long-short rule took out. A partner that the first pass already
         replaced counts there, so the two counts never hold one interval twice. */
      nLongShortCorrected: nLongShort,
      activeSec,
      spanSec,
      gapSec,
      nGaps,
      /* Dead time INSIDE `activeSec`: the seconds of intervals over `SHORT_GAP_S` that stayed under
         `GAP_S`, and their count. `0` is a MEASURED answer here, not an absence — the loop examined
         every interval, so a contiguous record really did carry no short gap. The population is
         `nGaps + nShortGaps` over `n - 1` intervals. */
      shortGapSec: +shortGapSec.toFixed(1),
      nShortGaps
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-SECOND ARTIFACT CONFIDENCE  (TCH-FUSED-ROBUST-HAT-2026-07-14)
  //  A per-second trust c ∈ [0,1] for the derived HR: c = density_trust × quality_trust.
  //    density_trust — redescends as the LOCAL beat-density (beats in a ±winSec/2 window) becomes
  //      an UPPER outlier vs the RECORD's own median density → spurious over-detection (the 06-12
  //      15-min burst reads z 13–22; clean nights ≤ z 7). This is the signal the per-beat SQI gate
  //      and Malik ectopy gate BOTH miss, because they are local and the burst is sustained.
  //    quality_trust — redescends as the local mean SQI falls BELOW the record's own median SQI.
  //      Keys on SIGNAL QUALITY, never rhythm ⇒ AF-safe: real AF/tachycardia keep clean QRS ⇒ high
  //      SQI ⇒ quality_trust ≈ 1, so nothing is dropped for irregularity alone.
  //  Self-calibrating (record's own medians) + a universal redescending cut C (Tukey-style); NO
  //  corpus-tuned threshold. Consumed by the fused-weight hat as a per-second weight (a corner it
  //  down-weights leaves that corner's difference series but not the others). Unwired here — the
  //  worker's ecgHrMap / the hat call it (see the brief's file-by-file plan).
  //  peaks: sample indices · sqi: per-beat SQI (from computeSQI) · fs · t0Ms: recording start (floating).
  //  Returns Map(absoluteSecond → confidence) aligned to the per-second HR the hat consumes. An
  //  absent t0Ms keys the map in OFFSETS from the first sample and says so in `axis`/`axisReason`.
  // ════════════════════════════════════════════════════════════════════════
  function beatConfidence(peaks, sqi, fs, t0Ms, winSec, beatMs) {
    winSec = winSec || 60;
    const n = peaks.length;
    /* The out-of-band marks the §∅ note below describes are OWN PROPERTIES on the returned Map, so
       the per-second weights and the calibration verdict travel together without a wrapper object
       that every caller would have to unpack. The cast states them; the Map itself is unchanged. */
    const out =
      /** @type {Map<number, any> & { nBeats: number, nSqi: number, nQBelow: number, sqiMedian: number|null, sqiSource: string|null, calibrated: boolean, axis: string|null, axisReason: string|null, reason: string|null }} */ (
        new Map()
      );
    /* ∅ AN ABSENT RECORDING START IS NOT SECOND ZERO. The old spelling read an absent `t0Ms` as
       the epoch, so every key became an OFFSET from the first sample while the contract above calls
       these keys absolute seconds (residue
       2026-11-26-ecgdex-beat-confidence-start-absent-reads-as-zero). The keys keep that base,
       because 0 is the only base available and the node's own join already uses it — CLAUDE.md §∅
       annotates reduced coverage and refuses only a discontinuity. The difference travels OUT OF
       BAND instead: `axis` reads `device-offset`, and `axisReason` names it, so a consumer that
       joins these keys to an absolute per-second series can refuse. A handed-in `beatMs` carries
       absolute times of its own, so it reports `host` whatever the start says. */
    const _t0OK = Number.isFinite(t0Ms);
    const t0 = _t0OK ? t0Ms : 0;
    /* ∅ ONE AXIS, OR A REFUSAL — NEVER A SILENT PER-BEAT FALLBACK. `beatMs` carries the caller's
       absolute wall-clock ms for every beat, so a consumer that keys its own per-second series on
       the host-disciplined axis (CLAUDE.md §🔒.7, `DexClock.hostAxis`) hands that axis in and
       these keys match it. Omit it and the keys ride the device clock, which is what every earlier
       caller already received. A `beatMs` of the wrong length, or one carrying a single non-finite
       entry, REFUSES with an empty map: a per-beat fallback to `peaks[k] / fs` would mix two clocks
       inside one key set, and a consumer cannot tell a mixed key set from a matching one. `axis`
       reports which clock the keys ride, out of band, beside the other marks. */
    let _bmOK = beatMs != null && beatMs.length === n;
    if (_bmOK) {
      for (let k = 0; k < n; k++) {
        if (!Number.isFinite(beatMs[k])) _bmOK = false;
      }
    }
    const _bm = _bmOK ? beatMs : null;
    const _axisName = _bm ? 'host' : _t0OK ? 'device' : 'device-offset';
    const _axisWhy = _axisName === 'device-offset' ? 'the recording start is absent — these keys are offsets from the first sample, not absolute seconds' : null;
    if (beatMs != null && !_bmOK) {
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = 'refused';
      out.axisReason = null;
      out.reason = 'the per-beat time axis is absent or non-finite — these keys would mix two clocks, so the map refuses';
      return out;
    }
    const secAbs = (k) => Math.floor((_bm ? _bm[k] : t0 + (peaks[k] / fs) * 1000) / 1000);
    /* ∅ A TRUST OF 1 IS A MEASUREMENT, AND THESE THREE ARMS NEVER MEASURED IT. The statistic
       calibrates against the RECORD'S OWN medians, so it reports perfect trust in three cases that
       look identical to a clean record from the outside: under 20 beats (no calibration at all), no
       per-beat SQI (the quality cue reads a substituted 1 for every beat), and an SQI with no spread
       (every window sits AT the median, so `sQ` is 0 — a uniformly ZERO SQI reads as uniformly
       fine). The returned values stay as they are, because 1 is the only safe weight for a beat
       nobody examined. Validity travels OUT OF BAND instead — CLAUDE.md §∅, "a consumer cannot null
       what it cannot distinguish" — as own properties on the Map. A consumer that reads
       `calibrated` keeps a per-beat weight it can trust; one that counts artifact seconds refuses.
       Mirrored byte-for-byte in `ppgdex-dsp.js`; the suite compares the two bodies. */
    if (n < 20) {
      for (let k = 0; k < n; k++) out.set(secAbs(k), 1);
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = _axisName;
      out.axisReason = _axisWhy;
      out.reason = 'fewer than 20 beats — the trust statistic was never calibrated, so every second reads 1 by default';
      return out;
    } // too short to calibrate — trust all
    const s0 = secAbs(0),
      s1 = secAbs(n - 1),
      S = s1 - s0 + 1;
    if (S < 1) {
      out.nBeats = n;
      out.nSqi = 0;
      out.sqiMedian = null;
      out.sqiSource = null;
      out.calibrated = false;
      out.axis = _axisName;
      out.axisReason = _axisWhy;
      out.reason = 'the peak series spans under one second — there is no window to calibrate over';
      return out;
    }
    // bin beats into their second: count + SQI sum
    const cnt = new Float64Array(S),
      qsum = new Float64Array(S);
    let nSqi = 0;
    for (let k = 0; k < n; k++) {
      const s = secAbs(k) - s0;
      if (s >= 0 && s < S) {
        cnt[s]++;
        /* The `: 1` substitutes a PERFECT quality for a beat that reported none. It stays, because
           the window mean needs a number, and `nSqi` counts how many of them were real. */
        const _hasQ = !!sqi && Number.isFinite(sqi[k]);
        if (_hasQ) nSqi++;
        qsum[s] += _hasQ ? sqi[k] : 1;
      }
    }
    // sliding ±half window → local beat count + local mean SQI, O(S)
    const half = Math.max(1, Math.round(winSec / 2));
    const winCnt = new Float64Array(S),
      winSqi = new Float64Array(S);
    let cAcc = 0,
      qAcc = 0,
      lo = 0,
      hi = -1;
    for (let i = 0; i < S; i++) {
      const a = Math.max(0, i - half),
        b = Math.min(S - 1, i + half);
      while (hi < b) {
        hi++;
        cAcc += cnt[hi];
        qAcc += qsum[hi];
      }
      while (lo < a) {
        cAcc -= cnt[lo];
        qAcc -= qsum[lo];
        lo++;
      }
      winCnt[i] = cAcc;
      winSqi[i] = cAcc > 0 ? qAcc / cAcc : 0;
    }
    // robust record baselines (median + MAD) over windows that actually carry beats
    const active = [];
    for (let i = 0; i < S; i++) if (winCnt[i] > 0) active.push(i);
    const medOf = (idx) => {
      const a = idx.map((i) => winCnt[i]).sort((x, y) => x - y),
        m = a.length;
      return m ? (m % 2 ? a[(m - 1) / 2] : (a[m / 2 - 1] + a[m / 2]) / 2) : 0;
    };
    const medQ = (idx) => {
      const a = idx.map((i) => winSqi[i]).sort((x, y) => x - y),
        m = a.length;
      return m ? (m % 2 ? a[(m - 1) / 2] : (a[m / 2 - 1] + a[m / 2]) / 2) : 0;
    };
    const cMed = medOf(active),
      qMed = medQ(active);
    const cAbs = active.map((i) => Math.abs(winCnt[i] - cMed)).sort((x, y) => x - y);
    const qAbs = active.map((i) => Math.abs(winSqi[i] - qMed)).sort((x, y) => x - y);
    const madC = 1.4826 * (cAbs.length ? cAbs[cAbs.length >> 1] : 0) || 1;
    const madQ = 1.4826 * (qAbs.length ? qAbs[qAbs.length >> 1] : 0) || 1e-6;
    const C = 6; // universal redescending cut (Tukey-style)
    const trust = (z) => (z <= 0 ? 1 : z >= C ? 0 : (1 - (z / C) * (z / C)) * (1 - (z / C) * (z / C)));
    for (let i = 0; i < S; i++) {
      if (winCnt[i] <= 0) continue;
      const sD = Math.max(0, (winCnt[i] - cMed) / madC); // density UPPER-outlier suspicion (over-detection)
      const sQ = Math.max(0, (qMed - winSqi[i]) / madQ); // SQI-depressed-below-median suspicion
      // AF-safe AND: an artifact needs BOTH cues — a window is suspect only to the extent its WEAKER cue
      // fires (min). High rate with clean QRS (AF / real tachycardia) → sQ≈0 → min≈0 → c=1, never dropped.
      out.set(s0 + i, trust(Math.min(sD, sQ)));
    }
    /* The out-of-band verdict on the quality cue. `sQ` rises only where a window's mean SQI sits
       BELOW the record's own median, so the cue's whole reach is the windows under `qMed`. With none
       of them the AND holds `min(sD, sQ)` at 0 and every second reads 1, whatever the density cue
       saw. Counting them IS that reach — a MAD proxy is not: a 15 min burst in an 8 h night leaves
       the MEDIAN deviation at 0 while the cue fires hard on the burst windows (measured
       2026-11-15 against the differential HRV group's injected-burst night). */
    /* ∅ AND A FLAT SQI MUST NOT READ AS SPREAD. The window mean is a RUNNING add/subtract, so a
       record whose per-beat SQI never varies still lands windows a few ulps apart: a flat 0.7 over
       120 beats measures nQBelow 58 of 120 with qMed 0.7000000000000004 (measured 2026-11-16), and
       `calibrated` then reads TRUE over a cue that has nothing it can suspect. The margin is
       pre-stated: nine orders below any SQI difference a sensor resolves, and far above the residue
       of a few hundred accumulations. It moves no trust value — `sQ` is already ~0 here — only the
       verdict that says whether the cue was calibrated at all. */
    const _Q_EPS = 1e-9;
    let nQBelow = 0;
    for (const _qi of active) if (winSqi[_qi] < qMed - _Q_EPS) nQBelow++;
    out.nBeats = n;
    out.nSqi = nSqi;
    out.nQBelow = nQBelow;
    out.sqiMedian = nSqi ? qMed : null;
    out.sqiSource = nSqi === 0 ? 'absent' : nSqi < n ? 'partial' : 'per-beat';
    out.calibrated = nSqi > 0 && nQBelow > 0;
    out.axis = _axisName;
    out.axisReason = _axisWhy;
    out.reason = out.calibrated
      ? null
      : nSqi === 0
        ? 'no per-beat SQI reached the trust statistic — the quality cue never fired, so every second reads 1'
        : 'no window sits below the median SQI in this record — the quality cue has nothing it can suspect';
    return out;
  }

  /* ── THE BEATS THAT THE CONFIDENCE FILTER GIVES BACK (ledger row 2026-12-24-a-short-noise-burst-
     removes-clean-beats-before-it-too) ──────────────────────────────────────────────────────────────
     `beatConfidence` reads a window of 30 s, so a short noise burst also marks the clean beats beside
     it. A marked beat (c < 0.5) comes back only when all three are true:
       1 · it is in a run of at least `EC_BACK_RUN` beats. The second detector found each of them, and
           `buildNN` corrected none of them. A dropout ends a run.
       2 · the mean interval of the five beats around it, inside the run, is at least `EC_BACK_RATE` of
           the median interval of the record. False beats at an even rate fail here.
       3 · the filter keeps a beat within `EC_BACK_NEAR_S` of it.
     The run of 5 and the 60 s come from made-up records, and no published source gives them. The 80 % is the
     20 % limit that `buildNN` takes from Malik, and its use here is new.
     WHAT IT CANNOT DO: a clean burst much faster than the record stays out, and false beats at an even
     rate near the heart rate can come back. `beatConfidence` itself does not change.
     → one trust value for each beat. A returned beat has 0.5, the lowest value that the filter keeps. */
  const EC_BACK_RUN = 5,
    EC_BACK_RATE = 0.8,
    EC_BACK_NEAR_S = 60;
  function beatTrust(conf, times, matchB, corrected, spansGap) {
    const n = conf.length,
      out = Float64Array.from(conf);
    const iv = [];
    for (let i = 1; i < n; i++) iv.push(times[i] - times[i - 1]);
    if (iv.length < EC_BACK_RUN) return out;
    const floorSec = EC_BACK_RATE * iv.sort((a, b) => a - b)[iv.length >> 1];
    const near = new Uint8Array(n);
    for (let i = 0, last = -Infinity; i < n; i++) {
      if (conf[i] >= 0.5) last = times[i];
      if (times[i] - last <= EC_BACK_NEAR_S) near[i] = 1;
    }
    for (let i = n - 1, next = Infinity; i >= 0; i--) {
      if (conf[i] >= 0.5) next = times[i];
      if (next - times[i] <= EC_BACK_NEAR_S) near[i] = 1;
    }
    const good = (i) => matchB[i] && !corrected[i];
    for (let a = 0, b; a < n; a = b) {
      b = a + 1;
      if (!good(a)) continue;
      while (b < n && good(b) && !(spansGap && spansGap[b])) b++;
      if (b - a < EC_BACK_RUN) continue;
      for (let k = a; k < b; k++) {
        const s = Math.max(a, Math.min(k - 2, b - EC_BACK_RUN));
        const mean = (times[s + EC_BACK_RUN - 1] - times[s]) / (EC_BACK_RUN - 1);
        if (conf[k] < 0.5 && near[k] && mean >= floorSec) out[k] = 0.5;
      }
    }
    return out;
  }

  // Convenience: raw ECG (int16 + its bandpass + the A-peaks) → per-second confidence Map, running
  // detector B + per-beat SQI + beatConfidence internally. The fused-hat consumer (worker ecgHrMap)
  // calls this after detectPeaks. peaks: A-peak sample indices · t0Ms: recording start (floating).
  function hrConfidence(int16, bp, peaks, fs, t0Ms, beatMs) {
    /* ∅ AN EMPTY MAP SAYS WHY IT IS EMPTY. The map stays empty here, because its readers count on that
       shape, and it carries the same own properties as the map of `beatConfidence`. An absent peak list
       has no count, so `nBeats` is null. There are no keys, so no axis is named. */
    if (!peaks || peaks.length < 20) {
      return Object.assign(new Map(), {
        nBeats: peaks ? peaks.length : null,
        nSqi: 0,
        nQBelow: 0,
        sqiMedian: null,
        sqiSource: null,
        calibrated: false,
        axis: null,
        axisReason: null,
        reason: peaks ? 'fewer than 20 beats — no second was graded, so the map is empty' : 'no peak list was given — no second was graded, so the map is empty'
      });
    }
    const B = detectPeaksB(bp, fs);
    const times = new Float64Array(peaks.length);
    for (let k = 0; k < peaks.length; k++) times[k] = peaks[k] / fs; // seconds (computeSQI RR-plausibility)
    const q = computeSQI(int16, fs, peaks, times, B);
    return beatConfidence(peaks, q.sqi, fs, t0Ms, undefined, beatMs);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  FREQUENCY DOMAIN — Lomb–Scargle on unevenly-sampled NN → VLF/LF/HF + resp.
  // ════════════════════════════════════════════════════════════════════════
  /* ∅ A series with no variation has no spectrum. The detrend leaves a floating-point residue of about
     1e-24 ms² when every interval is equal and not a short binary fraction, and `hf > 0` read that
     residue as power: 300 intervals of 807.6923 ms published LF/HF 3.87 and a breath rate of 9 beside
     LF 0 and HF 0. The floor is 1 µs of SD, about a thousandth of the 1/1024 s interval step. */
  const RR_VAR_MIN_MS2 = 1e-6;
  /* ∅ EQ-2 (Kestrel #12623) — A BAND UNDER 1 ms² IS NOT A BAND OF ZERO. `Math.round` published a
     0.498 ms² HF band as 0, and the reader then held a 0 band beside the finite `lfhf` that the same
     power produced. A 0 band also reads as the refusal `lombScargle` publishes under 12 intervals,
     which is a different fact. The rule has the form of PulseDex's `_pdBandMs2` (RX-1). Here it keeps
     three significant figures below 100 ms², and a whole ms² from there. The limit was 1 ms² once, and
     a band of 1.5 ms² then moved by
     a third (row 2026-12-26-ecgdex-and-ppgdex-round-a-small-band-power-to-a-whole-number). Every
     caller keeps `tp` as the plain sum of the three published bands, so the Task-Force identity
     holds under a strict comparison.
     @param {number} v @returns {number} */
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
  function _ecBandMs2(v) {
    return v > 0 && v < 100 ? +v.toPrecision(3) : Math.round(v);
  }
  /* The bands of a long record: the median of each one over its scored 5-min windows, by the band rule.
     The total is DEFINED as the sum of the three reported bands. */
  function nightBands(epochs) {
    const med = (k) => _ecBandMs2(median(epochs.map((e) => e[k])));
    const vlf = med('vlf'),
      lf = med('lf'),
      hf = med('hf');
    return { vlf, lf, hf, tp: vlf + lf + hf };
  }
  /** MET-8e — the night value of the band peaks and VHF over the scored 5-min windows.
      @param {any[]} epochs @returns {any} */
  function _ecEpochPeaks(epochs) {
    /** @param {string} k */
    const pick = (k) => epochs.map((e) => e[k]).filter((v) => v != null && isFinite(v));
    const lp = pick('lfPeakHz'),
      hp = pick('hfPeakHz'),
      vh = pick('vhf');
    return {
      lfPeakHz: lp.length ? +median(lp).toFixed(4) : null,
      lfPeakReason: lp.length ? null : 'no scored 5-min window held a peak in the 0.04–0.15 Hz band',
      hfPeakHz: hp.length ? +median(hp).toFixed(4) : null,
      hfPeakReason: hp.length ? null : 'no scored 5-min window held a peak in the 0.15–0.4 Hz band',
      vhf: vh.length ? _ecBandMs2(median(vh)) : null,
      vhfReason: vh.length ? null : 'no scored 5-min window reached a 0.5 Hz Nyquist, so none holds the whole VHF band'
    };
  }

  function lombScargle(nn, times, nf) {
    const N = nn.length;
    /* REFUSE, DO NOT FABRICATE (Clock Contract §2.6, applied to the spectral path). Returning zeros
       here made "too few beats to transform" indistinguishable from "measured, and the power is
       zero" — and the zeros reach badged metrics: `hfnu`/`lfnu`/`vlf` are `validated` tier, and
       `hfnu` computed 0/(0+0 || 1)*100 = a clean 0.0 %. Null-VALUED FIELDS rather than a null
       object, because callers read `spec.respRate` on the result and a bare null would crash them;
       the absence has to be visible without breaking the shape. Same discipline `sqi` already uses
       a few hundred lines below — "an absent measurement, never a default". */
    /* ∅ S2 (Tern batch 194) — THE BANDS OWE A REASON OF THEIR OWN. The four band fields refused
       here from the first version, and `respRateReason` was the only name on the object, so every
       surface explained a refused BAND with the reason of the respiratory RATE. The count below is
       the ACCEPTED-interval count this function received, which is the population the floor judges
       — the record's beat count stands above it and is a different number. */
    if (N < 12)
      return {
        tp: null,
        vlf: null,
        lf: null,
        hf: null,
        lfhf: null,
        bandsAbsentReason: 'fewer than 12 accepted intervals (' + N + ') — the series cannot be transformed',
        lfPeakHz: null,
        lfPeakReason: 'fewer than 12 accepted intervals (' + N + ') — the series cannot be transformed',
        hfPeakHz: null,
        hfPeakReason: 'fewer than 12 accepted intervals (' + N + ') — the series cannot be transformed',
        vhf: null,
        vhfReason: 'fewer than 12 accepted intervals (' + N + ') — the series cannot be transformed',
        respRate: null,
        respRateReason: 'fewer than 12 beats — the series cannot be transformed'
      };
    const t = times.slice(0, N);
    const dt = linfit(Array.from(t), Array.from(nn));
    const x = [];
    for (let i = 0; i < N; i++) x.push(nn[i] - (dt.slope * t[i] + dt.intercept));
    const fLo = 0.003,
      fHi = 0.4;
    nf = nf || 300;
    const df = (fHi - fLo) / (nf - 1);
    /* DEEP-AUDIT-II §3.1 — Parseval calibrates against the FULL spectral support, not the band.
       `sc = variance / tp` with `tp` accumulated over [fLo, fHi] only asserts that the IN-BAND
       integral equals the WHOLE signal variance — true only when there is no power outside the band.
       When there is, the sub-bands absorb it, one-directionally. Measured: +0.6 % on clean RR, but LF
       overstated 2.3× on an ordinary LF-plus-beat-alternans record, and a pure 0.45 Hz respiration
       (just above the band edge) reported HF = 713 ms² with no in-band content whatsoever.
       The calibration grid now runs to the mean-Nyquist of the beat series, 1/(2·meanRR) — the highest
       frequency an RR series can carry — while the REPORTED bands stay bounded by the Task-Force
       definitions. `df` is held constant and `nf` grows instead, so spectral resolution is identical
       to before: only genuinely out-of-band power is removed, and a clean record's numbers do not
       move for reasons unrelated to the defect. */
    const _meanRRs = (function () {
      let s = 0;
      for (let i = 0; i < N; i++) s += nn[i];
      return N ? s / N / 1000 : 0; // ms → s
    })();
    const fNyq = _meanRRs > 0 ? 1 / (2 * _meanRRs) : fHi;
    const fCal = Math.max(fHi, Math.min(fNyq, 2)); // never below the band; ceiling guards absurd RR
    const nfFull = Math.max(nf, Math.round((fCal - fLo) / df) + 1);
    let tpFull = 0, // full-support total — the Parseval denominator
      vlf = 0,
      lf = 0,
      hf = 0,
      peakF = 0,
      peakP = 0,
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
      /* The REPORTED bands stay bounded by the Task-Force definitions. Note the `f < fHi` guard:
         the HF arm was an unbounded `else`, so extending the grid without this would make HF swallow
         the entire out-of-band tail — turning a fix into a much worse version of the same bug — and
         would let respRate's peak search wander above 0.4 Hz. */
      if (f < fHi) {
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
        }
      }
    }
    const variance = x.reduce((s, v) => s + v * v, 0) / N,
      sc = tpFull > 0 ? variance / tpFull : 1;
    if (variance < RR_VAR_MIN_MS2) vlf = lf = hf = peakP = peakF = lfPeakP = lfPeakF = vhf = 0; // residue is not power
    const _lfNo = lfPeakP > 0 ? _bandPeakRefusal(_pw, fLo, df, 0.04, 0.15, t[N - 1] - t[0]) : LF_PEAK_NONE,
      _hfNo = peakP > 0 ? _bandPeakRefusal(_pw, fLo, df, 0.15, fHi, t[N - 1] - t[0]) : HF_PEAK_NONE;
    // DEEP-AUDIT §10: the sub-bands tile [fLo,fHi) exactly, so tp IS vlf+lf+hf. Round the bands FIRST and
    // define tp as their sum, so the Task-Force identity holds EXACTLY rather than to within rounding.
    const _v = _ecBandMs2(vlf * sc),
      _l = _ecBandMs2(lf * sc),
      _h = _ecBandMs2(hf * sc);
    /* §3.1 companion finding — at slow heart rates the beat series' own Nyquist falls BELOW the
       0.4 Hz HF edge (40 bpm ⇒ mean RR 1.5 s ⇒ fNyq 0.33 Hz), so part of the HF band is defined
       above what the series can represent. That is true of the Task-Force definition itself and
       predates this fix, so the VALUE is deliberately left alone; the condition is merely made
       visible. Common on bradycardic and deep-sleep records — exactly where HF is most read. */
    const _hfPk = _hfNo == null ? peakF : null; // MET-8e — a band with no power holds no peak, so the rounder never sees one
    return {
      tp: _v + _l + _h,
      vlf: _v,
      lf: _l,
      hf: _h,
      /* §5.2 — `hf || 1` FABRICATES a ratio when HF is zero: it silently substitutes 1 ms² and reports
         lf/1 as if it were a measurement. PpgDex already does the honest thing (`hf > 0 ? lf/hf : null`).
         A ratio with no denominator is not a small ratio, it is no ratio. */
      lfhf: hf > 0 ? +(lf / hf).toFixed(3) : null,
      bandsAbsentReason: null,
      lfPeakHz: _lfNo == null ? +lfPeakF.toFixed(4) : null,
      lfPeakReason: _lfNo,
      hfPeakHz: _hfPk != null ? +_hfPk.toFixed(4) : null,
      hfPeakReason: _hfNo,
      vhf: fNyq >= VHF_HI_HZ ? _ecBandMs2(vhf * sc) : null,
      vhfReason: fNyq >= VHF_HI_HZ ? null : _vhfNyqReason(fNyq),
      /* ∅ THE SAME REFUSAL ONE BRANCH ALONG. `peakF` holds 0 until a bin beats `peakP`, which
         starts at 0 — so a series with NO power anywhere in the HF band (a flat or near-flat RR
         record) left it at 0 and published `respRate: 0.0` br/min. A zero breath rate is not a
         measurement, and the arm above already refuses the sibling case with its own reason. The
         peak frequency itself cannot be 0 inside this band: the search starts at 0.15 Hz. */
      respRate: _hfNo == null ? +(peakF * 60).toFixed(1) : null,
      respRateReason: _hfNo == null ? null : peakP > 0 ? _hfNo : 'no spectral peak in the 0.15–0.4 Hz band — respiration not recoverable from this RR series',
      hfAboveNyquist: fNyq < fHi,
      nyquistHz: +fNyq.toFixed(3),
      psd: _bandPsd(_pw, variance < RR_VAR_MIN_MS2 ? 0 : sc, fLo, df, fHi, +fNyq.toFixed(3))
    };
  }
  /* THE CURVE BEHIND THE BANDS. The power density of each bin, in ms² per Hz, over the bins that the
     three bands add up. So the sum of `p` times `stepHz` is VLF + LF + HF of this transform, before
     the bands are rounded. The scale is the one of the bands, and no second transform runs. */
  /** @param {number[]} P power per bin @param {number} k ms²/Hz per unit of power
      @param {number} fLo first bin, Hz @param {number} df bin step, Hz @param {number} fHi end of HF, Hz
      @param {number} nyquistHz the beats carry nothing above it */
  function _bandPsd(P, k, fLo, df, fHi, nyquistHz) {
    /** @type {number[]} */
    const p = [];
    for (let i = 0; i < P.length && fLo + i * df < fHi; i++) p.push(P[i] * k);
    return { fLoHz: fLo, stepHz: df, nyquistHz, p };
  }
  /** The curve of a night: the median and the quartiles of each bin over the scored 5-min windows.
      One window gives its own curve and no quartiles, because it holds no spread.
      The area under a median curve is below the median band power, as a rule, also when all windows
      are alike. The power of one bin varies much from window to window, so its median is below its
      mean. A band adds many bins and does not lose that part. Do not compare the two.
      `nyquistHz` is the median limit of the windows. Above it, a real peak and a false
      peak look the same.
      @param {Array<{fLoHz: number, stepHz: number, nyquistHz: number, p: number[]}>} curves @param {string | null} basis */
  function nightSpectrum(curves, basis) {
    if (!curves.length) return null;
    const { fLoHz, stepHz } = curves[0];
    const sig = (v) => +v.toPrecision(4);
    /** @type {number[]} */
    const mid = [],
      lo = [],
      hi = [];
    for (let i = 0; i < curves[0].p.length; i++) {
      const v = curves.map((c) => c.p[i]);
      mid.push(sig(quant(v, 0.5)));
      lo.push(sig(quant(v, 0.25)));
      hi.push(sig(quant(v, 0.75)));
    }
    const nyquistHz = quant(
      curves.map((c) => c.nyquistHz),
      0.5
    );
    return { fLoHz, stepHz, nyquistHz, psd: mid, q1: curves.length > 1 ? lo : null, q3: curves.length > 1 ? hi : null, curves: curves.length, basis };
  }

  /* §∅ EC-7 — THE CUMULATIVE PROFILE MUST NOT CROSS A SPLICE. `a` reaches this function with the
     dropout intervals already removed, so the two beats on either side of a removed span sit next to
     each other in the array and the integration below reads their difference as one fluctuation the
     heart never produced. `splice[i] === 1` marks element i as the one that lands AFTER such a cut
     (the same per-element mask `poincareGeo` takes), so the series is a list of CONTINUOUS STRETCHES
     and this function integrates inside each one. The boxes at every scale pool across the stretches,
     which is what keeps the fluctuation function a measurement over all the signal there is rather
     than over the longest stretch alone.

     An absent or all-zero mask is ONE stretch, so a contiguous record is byte-identical — the mask
     parameter is last and optional for that reason (the shared assertions are the contract). */
  function _dfaScaling(a, splice, nLo, nHi, minBoxes) {
    const N = a.length;
    /* The stretch boundaries, as [start, end) index pairs. A flag at 0 cuts before the first element,
       which is the same stretch, so the scan starts at 1. */
    const runs = [];
    let _rs = 0;
    for (let i = 1; i < N; i++) {
      if (splice && splice[i]) {
        runs.push([_rs, i]);
        _rs = i;
      }
    }
    runs.push([_rs, N]);
    /* The profile is built per stretch, each one detrended against ITS OWN mean. A single stretch
       therefore reproduces the whole-record mean exactly. */
    const prof = [];
    for (const [r0, r1] of runs) {
      const m = mean(a.slice(r0, r1));
      let acc = 0;
      const y = [];
      for (let i = r0; i < r1; i++) {
        acc += a[i] - m;
        y.push(acc);
      }
      prof.push(y);
    }
    const logn = [],
      logF = [];
    for (let n = nLo; n <= nHi; n++) {
      let sumSq = 0,
        cnt = 0,
        boxes = 0;
      const xs = [];
      for (let i = 0; i < n; i++) xs.push(i);
      for (const y of prof) {
        const nB = Math.floor(y.length / n);
        if (nB < 1) continue; // a stretch shorter than the scale holds no box at it
        boxes += nB;
        for (let b = 0; b < nB; b++) {
          const seg = y.slice(b * n, (b + 1) * n);
          const { slope, intercept } = linfit(xs, seg);
          for (let i = 0; i < n; i++) {
            const r = seg[i] - (slope * i + intercept);
            sumSq += r * r;
            cnt++;
          }
        }
      }
      /* ∅ no stretch reached this scale, so the scale was never measured. With `minBoxes` 1 this is
         the old `cnt === 0` test: each box adds n > 0 residues. */
      if (boxes < minBoxes) continue;
      const F = Math.sqrt(sumSq / cnt);
      // ∅ a residue below the floor is no fluctuation, so the scale gives no point (RR_VAR_MIN_MS2)
      if (F * F >= RR_VAR_MIN_MS2) {
        logn.push(Math.log10(n));
        logF.push(Math.log10(F));
      }
    }
    if (logn.length < 3) return null;
    return +linfit(logn, logF).slope.toFixed(3);
  }
  /* DFA α1, the short-term exponent over box sizes 4 to 16 beats. The old body, unchanged. */
  function dfaAlpha1(a, splice) {
    if (a.length < 16) return null;
    return _dfaScaling(a, splice, 4, 16, 1);
  }
  /* MET-8b — DFA α2, the long-term exponent over box sizes 16 to 64 beats (Peng et al. 1995, Chaos,
     doi:10.1063/1.166141). It reads the same series and the same stretch mask as α1. A scale gives a
     point only when the stretches hold at least `DFA_A2_MIN_BOXES` boxes at it, so a 64-beat box is
     never one sample of one box. Fewer than 64 intervals hold no full box at the largest scale. */
  const DFA_A2_MIN_BOXES = 4;
  function dfaAlpha2(a, splice) {
    if (a.length < 64) return null;
    return _dfaScaling(a, splice, 16, 64, DFA_A2_MIN_BOXES);
  }

  /* §∅ EC-7 — A TEMPLATE VECTOR THAT STRADDLES A SPLICE IS NOT A TEMPLATE. Sample entropy counts
     matches between vectors of m and m+1 CONSECUTIVE intervals, so a vector spanning a removed span
     describes a stretch the heart never beat. Only the vector's own members have to be consecutive:
     two vectors far apart in the record are compared by design, so the mask excludes vectors and
     never pairs of them. `splice[i] === 1` marks element i as the one after a cut, the same mask DFA
     takes. An absent or all-zero mask excludes nothing, so a contiguous record is byte-identical. */
  function sampEn(a, m, r, splice) {
    const N = a.length;
    if (N < m + 2) return null;
    /* `whole[i]` — the m+1 elements from i carry no fabricated adjacency. A cut at any of
       i+1 … i+m breaks the vector; a cut AT i does not, because i is its first member. */
    const whole = new Array(Math.max(0, N - m)).fill(true);
    if (splice) {
      for (let i = 0; i < N - m; i++) {
        for (let k = 1; k <= m; k++) {
          if (splice[i + k]) {
            whole[i] = false;
            break;
          }
        }
      }
    }
    let B = 0,
      A = 0;
    for (let i = 0; i < N - m; i++) {
      if (!whole[i]) continue;
      for (let j = i + 1; j < N - m; j++) {
        if (!whole[j]) continue;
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

  function triangularIndex(a) {
    // ∅ an empty base has no histogram — `null`, never the NaN that `+(0 / 0).toFixed(2)` produces.
    if (!a.length) return null;
    const binW = 1000 / 128;
    const f = {};
    let maxC = 0;
    a.forEach((v) => {
      const k = Math.round(v / binW);
      f[k] = (f[k] || 0) + 1;
      if (f[k] > maxC) maxC = f[k];
    });
    return +(a.length / maxC).toFixed(2);
  }

  /* MET-8b — TINN, the base width of the triangle fitted by least squares to the NN interval histogram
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

  /* §∅ — `spansGap[i]` marks element i as NOT an RR interval (the per-INTERVAL mask, not the
     widened pair one). A PRSA window is five CONSECUTIVE intervals, so one dropout member makes the
     window describe a stretch the heart never beat: it drags the anchor average toward the gap
     length and the capacity with it. The window is dropped whole, and the capacity is the average
     over the windows that were five real intervals. Every surviving window keeps its own adjacency,
     which is why this takes the raw `a` with a mask and never a filtered array. */
  function prsaCapacity(a, sign, spansGap) {
    const N = a.length,
      L = 2;
    const win = [];
    for (let i = L; i < N - L; i++) {
      if (spansGap && (spansGap[i - 2] || spansGap[i - 1] || spansGap[i] || spansGap[i + 1] || spansGap[i + 2])) continue;
      const isAnchor = sign > 0 ? a[i] > a[i - 1] : a[i] < a[i - 1];
      if (!isAnchor) continue;
      if (Math.abs(a[i] - a[i - 1]) / a[i - 1] > 0.05) continue;
      win.push([a[i - 2], a[i - 1], a[i], a[i + 1], a[i + 2]]);
    }
    if (win.length < 3) return null;
    const X = [];
    for (let k = 0; k < 5; k++) {
      let s = 0;
      win.forEach((w) => (s += w[k]));
      X.push(s / win.length);
    }
    return +((X[2] + X[3] - X[1] - X[0]) / 4).toFixed(2);
  }

  /* The raw counts of ONE continuous stretch, by the definitions of Costa, Davis & Goldberger 2017 (Front
     Physiol 8:255, doi:10.3389/fphys.2017.00255). `fragmentation` pools these across stretches; it never
     pools a sign series.
       · `ip` counts the beats where the increment changes its sign, or changes TO or FROM ZERO. A level
         step therefore breaks a run. It does not inherit the sign of the step before it.
       · `segs` holds the lengths of the runs that are all above zero or all below zero. A level step
         belongs to no segment.
     `tools/oracle-beat-statistics.mjs` holds these figures against a separate reading of the paper. */
  function _fragCounts(a) {
    const N = a.length;
    if (N < 4) return null;
    const segs = [];
    let ip = 0,
      prev = null;
    for (let i = 1; i < N; i++) {
      const g = Math.sign(a[i] - a[i - 1]);
      if (g === prev) {
        if (g !== 0) segs[segs.length - 1]++;
      } else {
        if (prev !== null) ip++;
        if (g !== 0) segs.push(1);
      }
      prev = g;
    }
    return { N, ip, segs, steps: N - 1 };
  }

  /* `spansGap[i]` marks INTERVAL i as not an RR interval — the per-interval mask `nnSpansGap`, NOT
     `rmssd`'s per-pair `skip`. The distinction is load-bearing: a bad interval at k spoils the pairs
     (k-1,k) and (k,k+1), and removing interval k breaks both of them at once, which is what a
     segment boundary does. Taking the widened per-pair mask here would drop interval k+1 as well,
     and that one is a real RR interval.

     FRAGMENTATION IS A PAIR STATISTIC, so it cannot read a FILTERED array: dropping the gap-spanning
     intervals makes the two sides of each dropout adjacent, and the acceleration sign the splice
     invents is the same fabrication the cut removed. PIP, IALS and PSS count successive differences
     and run lengths, so the honest treatment is to SEGMENT at each cut, count inside every stretch,
     and pool the counts — numerator and denominator then shrink together (the pNN50 lesson one
     statistic along). A stretch under 4 beats carries no run structure and leaves the population
     with its beats. All-zero mask ⇒ one stretch ⇒ byte-identical to the former whole-array
     arithmetic. */
  function fragmentation(a, spansGap) {
    const segs = [];
    let cur = [];
    for (let i = 0; i < a.length; i++) {
      if (spansGap && spansGap[i]) {
        if (cur.length) segs.push(cur);
        cur = [];
        continue;
      }
      cur.push(a[i]);
    }
    if (cur.length) segs.push(cur);
    let N = 0,
      ip = 0,
      steps = 0,
      nSeg = 0,
      segNN = 0,
      longNN = 0;
    segs.forEach((seg) => {
      const c = _fragCounts(seg);
      if (!c) return;
      N += c.N;
      ip += c.ip;
      steps += c.steps;
      nSeg += c.segs.length;
      c.segs.forEach((L) => {
        segNN += L;
        if (L >= 3) longNN += L;
      });
    });
    // ∅ no stretch long enough to carry run structure — UNKNOWN, never a fabricated 0.
    if (!N) return null;
    // ∅ and a series that never rises and never falls has no segment, so its segment indices are unknown.
    return {
      pip: +((ip / N) * 100).toFixed(1),
      ials: nSeg ? +(nSeg / segNN).toFixed(3) : null,
      pss: nSeg ? +((1 - longNN / steps) * 100).toFixed(1) : null
    };
  }

  /* RESPIRATORY-RATE VARIABILITY over one epoch (REM-STAGING-REDESIGN §3).
     REM breathing is irregular in rate and depth; NREM breathing is metronomic. The epoch's own
     `resp` (the HF spectral peak over all 5 minutes) cannot express that — it is one frequency, and a
     rate that swung wildly and one that never moved produce the same peak. So: split the epoch into
     60 s sub-windows, take each one's HF peak, and report the coefficient of variation across them.

     WHY 60 s. Long enough for the HF band (0.15–0.4 Hz ⇒ ≥9 respiratory cycles) to have a peak worth
     reading, short enough that five of them fit in an epoch. LF would NOT survive this — it needs
     ≥2 min — which is why only the respiratory peak is computed here and LF/HF stays on the 5-min
     scale it is defined at.

     CV, NOT SD. A rate swinging ±2 /min around 12 is more irregular than the same swing around 20,
     and the stager compares epochs whose mean rates differ. Normalising by the mean is what makes the
     number comparable across epochs and across subjects.

     NULL, NOT ZERO, when it cannot be measured. Fewer than three usable sub-windows (a sparse or
     gappy epoch) means the variability is UNKNOWN — and zero would read as "perfectly metronomic",
     the strongest possible NREM evidence, fabricated from absence. Consumers must treat null as no
     contribution rather than as a value.

     MEASURED against planted truth on the 6 h synthetic: REM 0.099 against NREM 0.036–0.039 and Wake
     0.056 — a ~2.6× REM/NREM separation, and the Wake value sitting between them exactly as the
     physiology predicts. */
  function _respCv(seg, segT, w0, w1) {
    const SUB = 60;
    const rates = [];
    for (let s0 = w0; s0 + SUB <= w1 + 1e-6; s0 += SUB) {
      const s1 = s0 + SUB,
        sSeg = [],
        sT = [];
      for (let k = 0; k < segT.length; k++) {
        if (segT[k] >= s0 && segT[k] < s1) {
          sSeg.push(seg[k]);
          sT.push(segT[k]);
        }
      }
      // ~30 bpm floor for a usable 60 s sub-window; below that the HF peak is noise, not respiration.
      if (sSeg.length < 30) continue;
      const r = lombScargle(sSeg, sT, 160).respRate;
      if (r != null && isFinite(r) && r > 0) rates.push(r);
    }
    if (rates.length < 3) return null;
    const m = rates.reduce((a, b) => a + b, 0) / rates.length;
    if (!(m > 0)) return null;
    const v = rates.reduce((a, b) => a + (b - m) * (b - m), 0) / rates.length;
    return +(Math.sqrt(v) / m).toFixed(4);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  5-MIN EPOCH ENGINE — window the NN series; per-epoch short-term suite.
  // ════════════════════════════════════════════════════════════════════════
  /* §∅ — THE EPOCH IS NOT EXEMPT. `spansGap` is the kept-frame mask analyze() builds (1 where interval i
     straddles a dropout or a filtered-out beat); `seamSec` the beat-axis positions of device-clock
     resyncs; `refusedOut` receives the windows this engine declines to score. The whole-record
     statistics honoured that mask since the §∅ block in analyze(); this engine sliced the SAME `nn`
     without it, so an epoch containing a dropout carried the dropout as an RR interval. Measured on the
     owner's 2026-09-21 H10 night — 177 reconnects in 68 epochs: whole-record rMSSD 28.1 ms (masked),
     per-epoch median 10,608.5 ms (unmasked), and it is the median that is DISPLAYED and SCORED. The
     score read it as "Primed · strong autonomic reserve". Same defect two consumers along, and the
     fixture corpus could not see it: its nights carry ≤5 dropouts, so the median epoch was clean.

     Owner ruling 2026-09-17 (CLAUDE.md §∅): a DISCONTINUITY refuses, reduced COVERAGE annotates.
       · dropout inside the window  ⇒ the straddling interval leaves every statistic (rMSSD/pNN50 via
         the pair mask, mean/SDNN/spectrum via the kept set) and the epoch says `gaps: <n>`.
       · clock seam inside the window ⇒ the window does not describe ONE stretch of signal: refused,
         `reason: 'clock-seam'`, the epoch is absent from the series and present in `refusedOut`.
       · no detected beat in the window ⇒ refused, `reason: 'no-beats'`, `n: 0` — the one window the
         old `nAll > 0` push could not record at all (Tern batch 148 F2).
       · fewer than 20 scorable beats  ⇒ refused, `reason: 'too-few-beats'` (was a silent skip).
       · mean beat quality below `sqiFloor` ⇒ refused, `reason: 'low-sqi'`, and the row carries the
         `sqi` that convicted it (Tern batch 170 F1, EP-1). Measured on a 5-min rail span: every beat
         flagged, epoch `sqi` 0.068, and the row still published `hr` 60.1, `rmssd` 90.4 and `sdnn`
         45.8 with an empty refusal list. `buildNN` had replaced those beats with the local median,
         so the three numbers summarised the filler. `sqiFloor` is LAST and optional: a caller that
         passes none keeps the engine it had. A window with no per-beat quality has a null `sqi`,
         which is an absent measurement and convicts nothing.
     A window with no beats at all is a dropout hole, already counted in gapSec, and stays silent. */
  /* ── THE SECONDS A 5-MIN WINDOW ACTUALLY COVERS (Tern batch 121 A3) ─────────────────────────────
     Sum of the within-window intervals that do not straddle an absence. `segSkip[k] === 1` marks the
     first survivor after a removed interval, so the difference it ends spans the gap — the same mask
     `rmssd` and `pnn50` read, for the same reason.
     ∅ A window with one kept beat spans no interval, so the sum refuses rather than publishing 0. */
  function _epCovered(segT, segSkip) {
    let s = 0,
      n = 0;
    for (let k = 1; k < segT.length; k++) {
      if (segSkip[k]) continue;
      s += segT[k] - segT[k - 1];
      n++;
    }
    return n ? +s.toFixed(1) : null;
  }

  /* ── ∅ 255 F3 (Tern batch 255, unit EZ-1) — THE SHORT-GAP SECONDS INSIDE `coveredSec`, NAMED ───────
     `_epCovered` drops an interval that crosses a REMOVED span, which is a hole over `GAP_S`. A hole
     under that cut stays in the sum: the difference across it is longer than any heartbeat interval
     and it still counts as covered time. Reduced coverage ANNOTATES (owner ruling 2026-09-17), so
     `coveredSec` keeps its value and this figure rides beside it: the seconds of the kept
     differences that exceed `EP_SHORT_GAP_S`, the 2000 ms ceiling `buildNN` holds an interval to.
     A reader subtracts it to get the beat-to-beat time. Same refusal as `_epCovered`: a window with
     no kept difference has no figure, and a window with none over the ceiling reads a measured 0. */
  const EP_SHORT_GAP_S = 2;
  function _epShortGap(segT, segSkip) {
    let s = 0,
      n = 0;
    for (let k = 1; k < segT.length; k++) {
      if (segSkip[k]) continue;
      const d = segT[k] - segT[k - 1];
      if (d > EP_SHORT_GAP_S) s += d;
      n++;
    }
    return n ? +s.toFixed(1) : null;
  }

  /* ── THE RATE OF A WINDOW LEAVES OUT THE SECONDS THAT THE SURGE SEARCH COULD NOT READ (#33310) ────
     `hrAbsent` of `detectCVHR` names each second with no heart rate. In an `untrusted-beats` second most
     of the rate came from replaced or removed beats. The mean of all beats of a window kept those beats,
     so a short stretch of noise moved the rate of the window.
     A beat counts here when no such second lies from 2 s before its own second to 2 s after it, also
     across the edge of the window. The rate is 60000 / the mean interval of these beats.
     No rate: unread seconds are 10 % or more of the seconds that have beats (`untrusted-beats`), or fewer
     than 20 beats count (`too-few-beats`). A dropout second has no beat and is in neither number.
     `readSec` counts the seconds behind the rate. It is null for a window that no unread second touches,
     and such a window keeps the mean of all its beats. The limits come from made-up records only. */
  const EP_RATE_EDGE_S = 2,
    EP_RATE_MAX_UNREAD = 0.1,
    EP_RATE_MIN_BEATS = 20;
  function _epRate(seg, segT, w0, w1, M, secs) {
    const all = { m: mean(seg), readSec: null, reason: null };
    if (!secs) return all;
    let withBeats = 0,
      unread = 0,
      readSec = 0,
      touched = false;
    for (let q = Math.ceil(w0); q < w1 && q < M; q++) {
      if (secs.unread[q]) unread++;
      if (secs.near[q]) touched = true;
      if (secs.dropout[q]) continue;
      withBeats++;
      if (!secs.near[q]) readSec++;
    }
    const used = seg.filter((_, k) => !secs.near[Math.floor(segT[k])]);
    if (!touched && used.length === seg.length) return all;
    const reason = unread >= EP_RATE_MAX_UNREAD * withBeats ? 'untrusted-beats' : used.length < EP_RATE_MIN_BEATS ? 'too-few-beats' : null;
    return { m: reason ? null : mean(used), readSec, reason };
  }
  /** The two fields of a partly read window, for both exports. A window that reads all its beats has neither. */
  function epRateNote(e) {
    return { ...(e.hrReadSec == null ? {} : { hrReadSec: e.hrReadSec }), ...(e.hrReason ? { hrReason: e.hrReason } : {}) };
  }
  /** The seconds of `hrAbsent`, one flag each. Null when no second is `untrusted-beats`. */
  function _epUnreadSecs(hrAbsent, M) {
    const spans = Array.isArray(hrAbsent) ? hrAbsent : [];
    if (!spans.some((a) => a.reason === 'untrusted-beats')) return null;
    const len = M + EP_RATE_EDGE_S + 1;
    const unread = new Uint8Array(len),
      near = new Uint8Array(len),
      dropout = new Uint8Array(len);
    for (const a of spans) {
      if (a.reason === 'dropout') dropout.fill(1, a.from, a.to + 1);
      if (a.reason !== 'untrusted-beats') continue;
      unread.fill(1, a.from, a.to + 1);
      near.fill(1, Math.max(0, a.from - EP_RATE_EDGE_S), a.to + EP_RATE_EDGE_S + 1);
    }
    return { unread, near, dropout };
  }

  function epochEngine(nn, tt, winSec, sqiPerBeat, spansGap, seamSec, refusedOut, blankSec, sqiFloor, grid, psdOut, hrAbsent) {
    winSec = winSec || 300;
    /* WHERE THE GRID OPENS (EDGE-SETTLE-FLOOR-2026-10-18 §4.2). LAST and optional: absent, the grid
       opens at second 0. `endSec` is the common end of a fusion window, and no window runs past it. */
    const _g0 = grid && Number.isFinite(grid.startSec) ? grid.startSec : 0;
    const _gEnd = grid && Number.isFinite(grid.endSec) ? grid.endSec : Infinity;
    const N = nn.length,
      tEnd = tt[N - 1];
    const _M = Number.isFinite(tEnd) ? Math.max(0, Math.floor(tEnd)) : 0;
    const _secs = _epUnreadSecs(hrAbsent, _M);
    const epochs = [];
    const _seams = Array.isArray(seamSec) ? seamSec.filter((v) => Number.isFinite(v)) : [];
    /* §∅ — A RECORDED BLANKING RUN IS A DISCONTINUITY, SO THE WINDOW REFUSES. `blankSec` is the
       `_ECGRUNS.txt` sidecar's spans converted to seconds; an epoch whose window intersects one does
       not describe a continuous stretch of signal, and the owner ruling of 2026-09-17 is explicit
       that a discontinuity refuses while reduced coverage annotates. LAST and optional: absent a
       sidecar `_blanks` is empty, every comparison below is false, and the engine is byte-identical. */
    const _blanks = Array.isArray(blankSec) ? blankSec.filter((b) => b && Number.isFinite(b.t0) && Number.isFinite(b.t1) && b.t1 > b.t0) : [];
    let i = 0;
    while (i < N && tt[i] < _g0) i++;
    for (let w0 = _g0; w0 <= tEnd && w0 + winSec <= _gEnd; w0 += winSec) {
      const w1 = w0 + winSec,
        seg = [],
        segT = [],
        segQ = [],
        /* pair mask in the KEPT frame: 1 on the first survivor after a removed interval, so the
           difference (previous survivor, this) — which spans the absence — is not a successive
           difference. Same widening rule as analyze()'s `_gapPair`. */
        segSkip = [];
      let nAll = 0,
        gaps = 0,
        dropped = false;
      while (i < N && tt[i] < w1) {
        nAll++;
        if (spansGap && spansGap[i]) {
          gaps++;
          dropped = true;
          i++;
          continue;
        }
        seg.push(nn[i]);
        segT.push(tt[i]);
        segSkip.push(dropped ? 1 : 0);
        dropped = false;
        if (sqiPerBeat && Number.isFinite(sqiPerBeat[i])) segQ.push(sqiPerBeat[i]);
        i++;
      }
      const seamHere = _seams.some((v) => v >= w0 && v < w1);
      /* Half-open intersection on both sides, so a span ending exactly at w0 does not convict the
         window after it. Precedence is deliberate and NAMES THE REAL STATE (§∅): a seam is the harder
         discontinuity, a blanking run the next, and `too-few-beats` must never be borrowed to report
         either — a borrowed reason that happens to fire is the defect that ruling exists to prevent. */
      const blankHit = _blanks.find((b) => b.t0 < w1 && w0 < b.t1);
      const blankHere = blankHit !== undefined;
      /* Rounded ONCE, to the three decimals the row publishes, and the refusal reads that number:
         a sum of equal 0.3 values divides to 0.29999999999999993, so the raw mean would convict a
         window whose printed quality sits at the floor. */
      const epSqi = segQ.length ? +(segQ.reduce((a, b) => a + b, 0) / segQ.length).toFixed(3) : null;
      const lowSqi = Number.isFinite(sqiFloor) && epSqi != null && epSqi < sqiFloor;
      if (seamHere || blankHere || seg.length < 20 || lowSqi) {
        /* ∅ F2 (Tern batch 148) — A WINDOW THE DETECTOR NEVER ENTERED IS THE ONE THE SERIES MUST
           NAME. The push was gated `nAll > 0`, so a 300 s window holding no detected beat at all
           incremented nothing and left no row: the epoch list jumped from the window before it to the
           window after it, the chart drew one straight segment over the hole, and `dispHr` meaned the
           windows that survived with no field stating how many there were. Measured on a 100 min
           synthetic night with 50-55 min at 0 µV: 19 epochs, `epochsRefused []`, and a 10 min join on
           the HR card. `no-beats` is its own reason and never borrows `too-few-beats`, which reports a
           window the detector DID enter. A seam or a blanking run still wins the name, because each is
           the harder statement about the same window. */
        if (refusedOut) {
          const reason = seamHere ? 'clock-seam' : blankHit ? blankHit.reason || 'blanking-run' : nAll === 0 ? 'no-beats' : seg.length < 20 ? 'too-few-beats' : 'low-sqi';
          const row = { tMin: +(w0 / 60).toFixed(4), n: nAll, reason };
          // present only on the row it convicted, so every other refusal keeps its bytes
          if (reason === 'low-sqi') Object.assign(row, { sqi: epSqi });
          refusedOut.push(row);
        }
        continue;
      }
      {
        const rate = _epRate(seg, segT, w0, w1, _M, _secs);
        const ls = lombScargle(seg, segT, 160);
        if (psdOut && ls.psd) psdOut.push(ls.psd); // the curves stay out of the epochs, which are exported
        epochs.push({
          tMin: +(w0 / 60).toFixed(4),
          startSec: w0,
          // RESPIRATORY-RATE VARIABILITY (REM-STAGING-REDESIGN §3) — `resp` below is one frequency for
          // the whole epoch and by construction says nothing about whether the breathing that produced
          // it was metronomic or ragged. See _respCv. Not yet consumed by the stager: the weighted-score
          // detector this feature exists for is still open (§3), and the measurements are in the
          // follow-up brief rather than in a half-calibrated gate.
          respCv: _respCv(seg, segT, w0, w1),
          n: seg.length,
          /* THE SPAN THOSE BEATS COVER, so a reader can separate a full window from an island
             inside one. The engine admits a window with 20 or more beats and published only the
             count, so a 20 s island read like 5 min: measured on a 300-to-600 s window holding one
             279 s hole — `n` 23, `hr` 62.5, `gaps` 1, and 21 s of rate behind all three. The
             record's own `coveragePct` read 96.9 there, above its cut, so the tier stayed silent. */
          coveredSec: _epCovered(segT, segSkip),
          shortGapSec: _epShortGap(segT, segSkip),
          /* EPOCH-LEVEL SIGNAL QUALITY (TRIO-ARTIFACT-GATE §1). `null` when no per-beat SQI reached
             this epoch — an absent measurement, never a default 1, which would read as "clean" and be
             exactly the fabricated-absence the Clock Contract §2.6 forbids one signal over. */
          sqi: epSqi,
          hr: rate.m == null ? null : +(60000 / rate.m).toFixed(1),
          /* WHICH STATISTIC THIS IS (R5-HR-TRIPLET-FOLLOWUPS). The three hat corners summarise an
             epoch differently — OxyDex publishes median(1 Hz rate), which sits 0.299 bpm below this
             one on real RR, and that gap is the whole of the "OxyDex under-reads by 0.36 bpm"
             finding. A consumer differencing two epochs was measuring the choice. Now it can see it.
             `rate-of-mean` = 60000 / mean(RR); the alternatives are `median-rate` and `mean-rate`. */
          hrStat: 'rate-of-mean',
          meanRR: rate.m == null ? null : +rate.m.toFixed(1),
          rmssd: _rmOrNull(rmssd(seg, segSkip), 1),
          sdnn: +(/** @type {number} */ (std(seg)).toFixed(1)), // >= 20 scorable beats (refused below that)
          // vlf/tp carried too (DEEP-AUDIT §10): the exported spectrum is the 5-min epoch median, and it
          // must report ALL FOUR bands on that one scale — see the spec block in analyze().
          pnn: _rmOrNull(pnn50(seg, segSkip), 1),
          pnn20: _rmOrNull(pnn20(seg, segSkip), 1),
          lf: ls.lf,
          hf: ls.hf,
          vlf: ls.vlf,
          tp: ls.tp,
          lfhf: ls.lfhf,
          lfPeakHz: ls.lfPeakHz,
          hfPeakHz: ls.hfPeakHz,
          vhf: ls.vhf,
          resp: ls.respRate
        });
        // present only when drawn (the `anchorsDroppedPreResync` discipline): a clean epoch keeps its bytes
        if (gaps) Object.assign(epochs[epochs.length - 1], { gaps });
        // the same discipline: only a window that an unread second touches carries the two fields
        if (rate.readSec != null) Object.assign(epochs[epochs.length - 1], { hrReadSec: rate.readSec });
        if (rate.reason) Object.assign(epochs[epochs.length - 1], { hrReason: rate.reason });
      }
    }
    return epochs;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  DYNAMIC HRV STABILITY  (Li & Kiyono 2026, Sensors 26(4):1118 [CC BY 4.0])
  //  The within-night TREND of ln(RMSSD) instability — Cohen's |d| > 1.1 vs
  //  glucose metabolism. We compute, per 30-min window, the SD of ln(RMSSD)
  //  across that window's 5-min epochs → bσ(ln(RMSSD)); then regress those
  //  window SDs against time → nocturnal trend (slope).
  //    slope < 0  → DECREASING overnight = progressive autonomic stabilization
  //                 (favourable; lower-eHbA1c group pattern)
  //    slope > 0  → INCREASING overnight = persistent autonomic instability
  //                 (glycemic-risk signal; higher-eHbA1c group pattern)
  //  We ALSO report the within-window variance trend bs²(ln(RMSSD)) (same finding).
  // ════════════════════════════════════════════════════════════════════════
  function hrvStability(epochs) {
    if (!epochs || epochs.length < 12) return null; // need ≥ ~1 h
    const WIN_MIN = 30;
    // group 5-min epochs into 30-min windows
    const windows = [];
    let cur = [],
      wStart = epochs[0].tMin;
    for (const e of epochs) {
      if (e.tMin - wStart >= WIN_MIN) {
        if (cur.length >= 3) windows.push({ tMin: wStart, epochs: cur });
        cur = [];
        wStart = e.tMin;
      }
      cur.push(e);
    }
    if (cur.length >= 3) windows.push({ tMin: wStart, epochs: cur });
    if (windows.length < 3) return null;

    const pts = []; // { tMin, lnSD, lnVar, lnMean }
    let _wDropped = 0;
    for (const w of windows) {
      /* ∅ A REFUSED EPOCH MUST NOT BECOME A ZERO. `e.rmssd` is null when no successive pair was
         measured in that epoch, and `Math.log(Math.max(1, null))` is `Math.log(1)` — exactly 0. Two
         costs, both measured in source: a window of ALL-null epochs gave every SD 0, every slope 0
         and the night read 'Flat — no clear nocturnal trend'; and ONE null epoch inside a measuring
         window injected a 0 beside values near 3.5 ln-units, which INFLATES that window's SD and
         fabricates instability. So the absent epochs leave the population, and a window that cannot
         field the same 3 epochs the grouping demands leaves the fit. */
      const lnR = w.epochs
        .map((e) => e.rmssd)
        .filter((v) => v != null && isFinite(v))
        .map((v) => Math.log(Math.max(1, v)));
      if (lnR.length < 3) {
        _wDropped++;
        continue;
      }
      const m = mean(lnR),
        sd = /** @type {number} */ (std(lnR)); // a window holds >= 3 epochs
      // n = epochs in this window. A trailing group is admitted with as few as 3
      // (≈15 min, not a full 30-min window) — see the `>= 3` guards above; carry n
      // so an under-sampled window is VISIBLE rather than silently equal-weighted
      // (DEEP-AUDIT-II #39). The slope fit is deliberately left unchanged — the
      // real-corpus effect is immaterial; surfacing n is the honest half.
      /* `n` is the population the SD describes, which is now the MEASURED epoch count. The held
         count only appears when the two differ, so a clean night keeps its bytes (the §1.10 idiom). */
      pts.push({ tMin: w.tMin, lnSD: sd, lnVar: sd * sd, lnMean: m, n: lnR.length, nHeld: w.epochs.length });
    }
    // The fit needs the same 3 windows the grouping above demands — now counted over measured ones.
    if (pts.length < 3) return null;
    const xs = pts.map((p) => p.tMin / 60); // hours
    const sdSlope = linfit(
      xs,
      pts.map((p) => p.lnSD)
    ).slope; // bσ(ln(RMSSD)) trend
    const varSlope = linfit(
      xs,
      pts.map((p) => p.lnVar)
    ).slope; // bs²(ln(RMSSD)) trend
    const meanSlope = linfit(
      xs,
      pts.map((p) => p.lnMean)
    ).slope;

    // classify per Li/Kiyono direction (thresholds in ln-units per hour)
    let cls, sev;
    if (sdSlope < -0.015) {
      cls = 'Stabilizing — progressive autonomic stabilization (favourable)';
      sev = 'good';
    } else if (sdSlope > 0.015) {
      cls = 'Rising instability — persistent autonomic instability (glycemic-risk signal)';
      sev = 'bad';
    } else {
      /* INSIDE THE NULL BAND IS NOT A WATCH STATE (residue 2026-11-11). This band is the
         ±0.015 ln-units/h the two branches above declare as a trend; a slope inside it says
         no trend was resolved, which the table rendered as `Watch` on a severity of 'warn'.
         A measured −0.0133 therefore read as a finding about the night. 'neutral' is the
         only honest grade for the band, and `classification` still names it. */
      cls = 'Flat — no clear nocturnal trend';
      sev = 'neutral';
    }

    return {
      nWindows: windows.length,
      sigma_lnRMSSD_slope: +sdSlope.toFixed(4), // bσ(ln(RMSSD))
      var_lnRMSSD_slope: +varSlope.toFixed(4), // bs²(ln(RMSSD))
      mean_lnRMSSD_slope: +meanSlope.toFixed(4),
      classification: cls,
      severity: sev,
      nWindowsDropped: _wDropped,
      series: pts.map((p) => ({
        tMin: p.tMin,
        lnSD: +p.lnSD.toFixed(3),
        lnMean: +p.lnMean.toFixed(3),
        n: p.n,
        ...(p.nHeld !== p.n ? { nExcluded: p.nHeld - p.n } : {})
      }))
    };
  }

  /* ── Surge-density escalation: does CVHR cluster later in the night?
        (Li/Kiyono note this escalation IS the HRV-instability signature.) ──

     MEASURED AGAINST THE DEVICE LABEL, AND FLAT (ECGDEX-CARDIOPULMONARY-COUPLING-FOLLOWUPS §4,
     2026-07-31). Correlated against the CPAP's own device-scored `residualAHI` over the same 39
     paired nights that validated `cpcHfc`: **r = −0.095, 95 % CI [−0.398, +0.228], p = 0.56**,
     Spearman −0.096. It does not track apnea burden.

     That is NOT a refutation of what this function claims. It measures whether CVHR surges cluster
     toward the end of the night — a TIMING/instability trend, not a burden estimate — and nothing
     here ever asserted a link to AHI. The measurement is recorded because the metric sits in the
     `apnea` export block beside `cvhrIndex` and `cpc`, which is exactly the context that invites a
     reader to assume it is an apnea marker and promote it on that assumption. It is not one, on the
     only independent label this suite has.

     Tier stays `experimental` — unchanged, because the tier was never resting on an AHI claim.
     Re-run: `node tools/ecg-apnea-correlate.mjs --cpap <cpap-corpus.json>` (the harness reproduces
     §9's four published correlations as controls on every run). */
  /* THE THIRDS ARE THIRDS OF THE WALL SPAN (Tern #25222, point 3). The event times hold the holes and
     `durSec` does not, so a hole of 1 h put each late surge into the last third and a flat night read
     +64 %. With `tt` each third is one third of the beat axis, and its rate divides by the hours that
     its beats cover. A third with less than 30 min of beats has no rate. Without `tt` the scored span
     has no hole that this function can see, and the two spans are one. */
  const SURGE_THIRD_MIN_S = 1800;
  function surgeEscalation(cvhrEvents, durSec, startSec, tt, leftOut, fastDips) {
    if (!cvhrEvents || cvhrEvents.length < 4 || durSec < 90 * 60) return null;
    const axis = tt && tt.length > 1 ? tt : null;
    const from = axis ? axis[0] : startSec > 0 ? startSec : 0; // the second the scored span opens on; a settled record opens past 0
    const third = (axis ? axis[axis.length - 1] - from : durSec) / 3;
    const counts = [0, 0, 0];
    for (const e of cvhrEvents) {
      const k = Math.min(2, Math.max(0, Math.floor((e.sec - from) / third)));
      counts[k]++;
    }
    const covered = axis ? [0, 0, 0] : [third, third, third];
    if (axis)
      for (let i = 1; i < axis.length; i++) {
        const a = axis[i - 1],
          b = axis[i];
        if (!(b > a && b - a <= GAP_S)) continue;
        for (let k = 0; k < 3; k++) covered[k] += Math.max(0, Math.min(b, from + (k + 1) * third) - Math.max(a, from + k * third));
      }
    /* The count did not search these seconds, so the hours of each third lose them, as the index does. */
    if (leftOut)
      for (let s = 0; s < leftOut.length; s++) {
        const k = Math.floor((s - from) / third);
        if (leftOut[s] && k >= 0 && k < 3) covered[k] = Math.max(0, covered[k] - 1);
      }
    /* A third where the dips of fast trains outnumber the counted surges has no rate, by the rule of the
       index (Tern #33138). Without this, a train that gets faster in the night read "eases overnight". */
    const fast = [0, 0, 0];
    for (const s of fastDips || []) fast[Math.min(2, Math.max(0, Math.floor((s - from) / third)))]++;
    const tooFast = fast.map((n, k) => n > counts[k]);
    const perHour = counts.map((c, k) => (covered[k] >= SURGE_THIRD_MIN_S && !tooFast[k] ? +(c / (covered[k] / 3600)).toFixed(1) : null));
    const first = perHour[0],
      last = perHour[2];
    if (tooFast.some(Boolean))
      return {
        perHourThirds: perHour,
        escalationPct: null,
        escalationReason: 'surges-less-than-25-s-apart',
        label: 'Surges come less than 25 seconds apart in a third of the night, so no percentage'
      };
    if (first == null || last == null)
      return { perHourThirds: perHour, escalationPct: null, escalationReason: 'under-30-min-of-beats-in-a-third', label: 'A third of the night has under 30 min of beats, so no percentage' };
    /* ∅ With no surge in the first third the ratio has no divisor. The old code wrote 100 or 0 there, so
       one late surge read as an instability signature (Tern #19575). The three rates still show the rise. */
    if (!(first > 0)) return { perHourThirds: perHour, escalationPct: null, escalationReason: 'no-surge-in-first-third', label: 'No surge in the first third, so no percentage' };
    const escal = +(((last - first) / first) * 100).toFixed(0);
    return {
      perHourThirds: perHour,
      escalationPct: escal,
      label: escal > 40 ? 'Surge density escalates overnight — instability signature' : escal < -20 ? 'Surge density eases overnight' : 'Surge density roughly stable'
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CARDIORESPIRATORY COUPLING  (EDR ⟷ RR) — three zero-new-sensor metrics,
  //  all derived from the SAME raw ECG already in hand:
  //    · rsaEfficiencyRatio  — inspiratory:expiratory HR ratio across the
  //      respiratory cycle (Border et al. 2025, arXiv:2507.00597 — RSA minimises
  //      cardiac power; efficient hearts raise HR ~1.5× on inspiration).
  //    · crcPLV              — phase-locking value between the RR oscillation and
  //      the EDR respiration, 1:1, in 60 s windows. [0..1] NOT the formula of
  //      arXiv:2508.00773, which takes n:m phases at each heartbeat in windows of
  //      50 beats and gives no limit. Two series with no link give about 0.2 here.
  //    · crcLink             — 'shown' when crcPLV is above the same value of 19 copies
  //      of the record with the breath moved in time, else 'not shown'.
  //      couplingStrength (65 % PLV, 35 % RSA swing) is retired: no source gave its weights.
  //  EDR = R-peak amplitude modulation (the chest sensor's electrical axis swings
  //  with lung volume). No airflow, no PPG, no extra hardware — just the ECG.
  // ════════════════════════════════════════════════════════════════════════
  function _detrendMov(x, win) {
    const half = win >> 1,
      N = x.length,
      o = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let a = 0,
        c = 0;
      for (let k = -half; k <= half; k++) {
        const u = i + k;
        if (u >= 0 && u < N) {
          a += x[u];
          c++;
        }
      }
      o[i] = x[i] - a / c;
    }
    return o;
  }
  /* Resample onto a uniform grid AND SAY WHICH CELLS WERE MEASURED.
     Returns `{ v, flag }` — `flag[i]` is `GRID_FLAG.OK` when the cell sits inside a real inter-beat
     interval, `GRID_FLAG.GAP_LONG` when it was drawn across an absence and never measured.

     🔴 WHY IT GREW A SECOND RETURN. This used to return a bare `Float64Array`, so an interpolated
     cell was INDISTINGUISHABLE from a measured one — §∅ fabrication at per-sample granularity, and
     the same defect the reference implementation's session writer carries in its short-gap hold. Two ways it bit:
     `tt` is the gap-ACCUMULATED beat-time axis (see `cardiorespCoupling`'s span guard), so a
     multi-minute dropout was interpolated straight through; and `Math.max(0, Math.min(1, f))` CLAMPS
     outside the data range, which is a literal HOLD of the endpoint value. Both fed four series into
     seven published coupling metrics whose return carried `nGrid` — the denominator — and no count
     of what was drawn. GlucoDex already solved this with a per-cell flag; this is that contract,
     applied to the node that lacked it. */
  function _interpGrid(xs, ys, grid) {
    const N = xs.length,
      M = grid.length,
      o = new Float64Array(M),
      fl = new Int8Array(M);
    const lo = xs[0],
      hi = xs[N - 1];
    let j = 0;
    for (let i = 0; i < M; i++) {
      const g = grid[i];
      while (j < N - 2 && xs[j + 1] < g) j++;
      const x0 = xs[j],
        x1 = xs[j + 1],
        y0 = ys[j],
        y1 = ys[j + 1];
      const f = x1 > x0 ? (g - x0) / (x1 - x0) : 0;
      o[i] = y0 + (y1 - y0) * Math.max(0, Math.min(1, f));
      /* OUTSIDE the data range the clamp holds an endpoint — never a measurement. INSIDE, the cell is
         measured only if its bracketing interval is within the coverage cut; `GAP_S` is that cut and
         is the file's single one, shared with `buildNN`. */
      fl[i] = g < lo || g > hi || !(x1 - x0 <= GAP_S) ? GRID_FLAG.GAP_LONG : GRID_FLAG.OK;
    }
    return { v: o, flag: fl };
  }
  /* `out[i]` = how many of the first `i` cells `_interpGrid` drew. Two entries that are equal bound a
     window that holds measured cells only. */
  function _drawnBefore(flag) {
    const out = new Int32Array(flag.length + 1);
    for (let i = 0; i < flag.length; i++) out[i + 1] = out[i] + (flag[i] === GRID_FLAG.GAP_LONG ? 1 : 0);
    return out;
  }
  function _maHalf(x, half) {
    const N = x.length,
      o = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let a = 0,
        c = 0;
      for (let k = -half; k <= half; k++) {
        const u = i + k;
        if (u >= 0 && u < N) {
          a += x[u];
          c++;
        }
      }
      o[i] = a / c;
    }
    return o;
  }
  // resp-band band-pass (~0.1–0.4 Hz) as a difference of moving averages
  function _bandResp(x, fs) {
    const hi = _maHalf(x, Math.max(1, Math.round(0.3 * fs))); // drop > ~0.4 Hz
    const lo = _maHalf(x, Math.max(2, Math.round(2.0 * fs))); // drop < ~0.1 Hz
    const o = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) o[i] = hi[i] - lo[i];
    return o;
  }
  /* THE PHASE OF ONE BAND → { c, s }, the cosine and the sine of the phase at each cell.
     The Fourier transform keeps only the positive frequencies near `f0`, so one inverse transform gives the band and its
     Hilbert partner together, with no delay. The gain is 1 to `half` Hz from the centre and falls to 0 over the next
     half of that. The zeros behind the record keep its end from reaching its start through the filter. The helper that
     stood here took a slope and divided it by the breath rate, so each other rhythm of the signal reached the phase. */
  function _bandPhase(x, fs, f0, half) {
    const N = x.length;
    let L = 1;
    while (L < N + Math.ceil((2 * fs) / half)) L <<= 1;
    const re = new Float64Array(L),
      im = new Float64Array(L);
    re.set(x);
    _fft(re, im);
    for (let k = 0; k < L; k++) {
      const off = k > 0 && k < L / 2 ? Math.abs((k * fs) / L - f0) / half : Infinity;
      const g = off <= 1 ? 1 : off < 1.5 ? 0.5 * (1 + Math.cos(2 * Math.PI * (off - 1))) : 0;
      re[k] *= g;
      im[k] *= -g; // the conjugate, so the forward transform below is the inverse one
    }
    _fft(re, im);
    const c = new Float64Array(N),
      sn = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.hypot(re[i], im[i]);
      // ∅ a signal with no swing in the band has no phase; below the floor the angle is the rounding error of the transform
      c[i] = a > CRC_MIN_SWING ? re[i] / a : NaN;
      sn[i] = a > CRC_MIN_SWING ? -im[i] / a : NaN;
    }
    return { c, s: sn };
  }
  const CRC_MIN_SWING = 1e-6, // in the unit of the signal: far under one ADC count and under each real beat step
    CRC_HALF_HZ = 0.05, // half width of the band around the breath rate: our own choice, no source
    CRC_SHIFTS = 19, // the real value above all 19 copies: a chance of 1 in 20 with no link
    CRC_MIN_SHIFT_S = 120, // the smallest shift, from each end
    CRC_MIN_WINDOWS = 20; // fewer windows than this, in the record or in a copy, give no verdict
  /* THE PHASE LOCK OF TWO SIGNALS, WITH THE BREATH MOVED BY `shift` CELLS → the PLV of each window with a vote.
     The real record is `shift` 0 and goes through this same function, so the chance level scores the value on the page.
     `mute` marks the cells with no vote, and the marks of the breath move with it. A window across the seam, where the
     end of the record meets its start, has no vote. */
  function _plvWindows(br, hr, mute, shift, wN, wStep, from, to) {
    const M = mute.length,
      win = [];
    let leftOut = 0;
    const re = new Float64Array(M + 1),
      im = new Float64Array(M + 1),
      bad = new Int32Array(M + 1);
    for (let i = 0; i < M; i++) {
      const j = i >= shift ? i - shift : i - shift + M;
      const off = mute[i] || mute[j];
      bad[i + 1] = bad[i] + (off ? 1 : 0);
      // a muted cell adds nothing, so one bad value cannot reach the sums of the windows behind it
      re[i + 1] = re[i] + (off ? 0 : hr.c[i] * br.c[j] + hr.s[i] * br.s[j]);
      im[i + 1] = im[i] + (off ? 0 : hr.s[i] * br.c[j] - hr.c[i] * br.s[j]);
    }
    for (let a = from; a + wN <= to; a += wStep) {
      const b = a + wN;
      if (bad[b] !== bad[a] || (shift > 0 && a < shift && b > shift)) leftOut++;
      else win.push({ at: a, plv: Math.hypot(re[b] - re[a], im[b] - im[a]) / wN });
    }
    return { win, leftOut };
  }
  /* THE CHANCE LEVEL OF THIS RECORD. The breath is moved in a circle by 1/20 to 19/20 of the record, so the copies hold
     the same two rhythms and no link in time. No random number: one file gives one answer.
     "Not shown" is never "no link". Two cases make the rule too strict: marked cells take windows from a copy at two
     places, and a very regular breath (paced breathing) locks again after any shift. */
  function _crcChance(br, hr, mute, real, wN, wStep, fs) {
    const M = mute.length,
      none = { crcLink: null, crcPLVChance: null, crcShareAbove: null, crcShifts: null, crcWindowsMinShift: null };
    if (M / fs < CRC_MIN_SHIFT_S * (CRC_SHIFTS + 1)) return { ...none, crcLinkReason: 'record under 40 min: 19 shifts of 2 min do not fit' };
    const few = (n, what) => `too few windows: ${what} keeps ${n} whole windows of 60 s, and the chance level needs ${CRC_MIN_WINDOWS}`;
    if (real.length < CRC_MIN_WINDOWS) return { ...none, crcLinkReason: few(real.length, 'the record') };
    const means = [],
      all = [];
    let least = Infinity;
    for (let k = 1; k <= CRC_SHIFTS; k++) {
      const w = _plvWindows(br, hr, mute, Math.round((k * M) / (CRC_SHIFTS + 1)), wN, wStep, 0, M).win;
      least = Math.min(least, w.length);
      if (w.length) means.push(mean(w.map((o) => o.plv)));
      for (const o of w) all.push(o.plv);
    }
    if (least < CRC_MIN_WINDOWS) return { ...none, crcWindowsMinShift: least, crcLinkReason: few(least, 'a shifted copy') };
    const top = Math.max(...means),
      p95 = quant(all, 0.95),
      m = mean(real.map((o) => o.plv));
    if (!Number.isFinite(top) || !Number.isFinite(m)) return { ...none, crcLinkReason: 'the phase lock is not finite' };
    return {
      crcLink: m > top ? 'shown' : 'not shown',
      crcLinkReason: null,
      crcPLVChance: +top.toFixed(3),
      crcShareAbove: +(real.filter((o) => o.plv > p95).length / real.length).toFixed(3),
      crcShifts: CRC_SHIFTS,
      crcWindowsMinShift: least
    };
  }
  /* THE HEIGHT OF EACH BEAT, READ WITH THE SIGN OF THE LEAD → one number per index, or null outside the samples.
     Breathing moves the height of the R peak. With the electrodes the other way round the R peak points down, and the
     highest sample near the beat is then the baseline, which breathing does not move. The sign comes from all the beats
     together: the lead is inverted when the typical beat reaches farther below its own local median than above it. The
     refined index of an inverted beat sits on a side lobe of the band-pass filter, so the lowest sample needs a wider
     search. An upright lead keeps the highest of five samples. */
  function beatHeights(int16, idx, fs) {
    const N = int16.length,
      down = Math.max(2, Math.round(EC_BEAT_DOWN_SEC * fs));
    const near = (c, w) => int16.slice(Math.max(0, c - w), Math.min(N, c + w + 1));
    const ratio = mainWaveDirection(int16, idx, fs).ratio,
      inverted = ratio != null && ratio > 1;
    return Array.from(idx, (v) => {
      if (!(Number.isFinite(v) && v >= 0 && Math.round(v) < N)) return null;
      const c = Math.round(v);
      return inverted ? -Math.min(...near(c, down)) : Math.max(...near(c, 2));
    });
  }
  /* `corrected` (optional): 1 at each interval that the cleaning changed. Such a beat moves the height and the interval at
     the same moment, which looks like a link, so its cells have no vote. */
  function cardiorespCoupling(nn, tt, int16, refIdx, fs, respHint, epochs, corrected) {
    const n = nn.length;
    if (n < 60 || !refIdx || refIdx.length < n) return null;
    // 1) EDR — the height of each beat, read with the sign of the lead
    const amp = beatHeights(int16, Array.from(refIdx).slice(0, n), fs);
    if (amp.indexOf(null) >= 0) return null; // a beat outside the samples has no height
    const edr = _detrendMov(amp, 40); // remove posture/drift → respiration modulation
    const hrAbs = new Float64Array(n);
    for (let k = 0; k < n; k++) hrAbs[k] = 60000 / nn[k];
    const hrR = _detrendMov(hrAbs, 40); // resp-band HR oscillation (RSA)
    // 2) resample EDR · HRresp · HRabs onto a uniform 4 Hz grid
    const FS = 4,
      t0 = tt[0],
      t1 = tt[n - 1];
    /* REFUSE an implausible SPAN — the SIBLING of detectCVHR's guard (#1800), missed when that fix
       landed because the instance was fixed, not the class. `tt` is the gap-ACCUMULATED beat-time
       axis, so one in-file sensor-clock rebase stretches it arbitrarily: measured 2026-08-23 (H10,
       raw line 1316), the sensor stamp jumps +2792 DAYS ten seconds in, making t1−t0 = 241,259,871 s.
       M would be 965 million and every Float64Array below ~7.7 GB — external memory, invisible to
       V8's heap cap, so the process dies by cgroup/kernel OOM with no stack (>50 GB observed before
       any bound). detectCVHR REFUSED this night correctly while this sibling three calls later
       killed the fold. Same bound, same reason; `null` is this function's established refusal shape
       (the M<16 path below) and every consumer already handles it. The only other span-to-grid
       consumer of `tt` is detectCVHR itself — `beatConfidence` is safe by construction (sample-index
       seconds, bounded by count). */
    if (!isFinite(t1 - t0) || t1 - t0 > CVHR_MAX_SPAN_S) return null;
    const M = Math.max(16, Math.floor((t1 - t0) * FS));
    if (M < 16) return null;
    const grid = new Float64Array(M);
    for (let i = 0; i < M; i++) grid[i] = t0 + i / FS;
    const _edrG = _interpGrid(tt, edr, grid);
    const edrU = _edrG.v;
    /* CPC needs the UNDETRENDED series. `edr`/`hrR` above are `_detrendMov(x, 40)` — a 40-BEAT moving
       high-pass, ~48 s at a 50 bpm sleep rate — and `edrB`/`hrB` below are `_bandResp`, which by its
       own comment drops everything under ~0.1 Hz. Measured retention through those filters:
                          detrendMov(40)   _bandResp
         VLFC 0.006 Hz          14 %           0 %
         LFC  0.012 Hz          48 %           0 %
         LFC  0.020 Hz          98 %           1 %
         HFC  0.250 Hz          98 %         101 %
       So the existing coupling grids destroy LFC — the apnea signature CPC exists to measure — and
       VLFC entirely. Building CPC on them would report LFC ≈ 0 on every night and look like a clean
       negative result. That is the same failure as `lfhf` being structurally blind to the VLF band
       (DEEP-STAGE-DESAT-CONFOUND §8.3), caught before shipping this time rather than after.
       `hrAbsU` is already the raw HR on this grid; the raw R-amplitude needs its own interpolation. */
    const edrRawU = _interpGrid(tt, amp, grid).v;
    const hrU = _interpGrid(tt, hrR, grid).v;
    const hrAbsU = _interpGrid(tt, hrAbs, grid).v;
    const edrB = _bandResp(edrU, FS),
      hrB = _bandResp(hrU, FS);
    // 3) respiration rate measured DIRECTLY from the EDR band (dominant period via
    // autocorrelation), not echoed from the Lomb hint. Center the phase analysis on it.
    const edrPeriod = _autocorrPeriod(edrB, FS, 2.5, 10, _detrendMov(edrU, Math.round(12 * FS)));
    /* 🔴 REFUSE, DO NOT SUBSTITUTE (FOLLOWUPS §1.10, from §1.5's adjudication). This read
         `edrPeriod ? 60/edrPeriod : (respHint in 6..24 ? respHint : 15)`
       — two substitutions stacked behind a surfaced number, neither marked. The second is a bare
       CONSTANT 15, and §1.5 measured what that constant is worth: over 22 co-recorded CPAP nights a
       flat 15.0 br/min scores MAE 0.80 against the device's own RespRate while the estimator scores
       1.90, so the fallback OUTPERFORMS the measurement it stands in for — which is precisely why a
       reader must be able to tell them apart, and could not: §1.5 had to detect fallback nights by
       testing `=== 15.0`, which cannot separate a genuine 15.0 from the constant.
       The FIRST substitution is worse than unmarked, it is self-contradictory: the comment two lines
       up says this rate is "measured DIRECTLY from the EDR band … not echoed from the Lomb hint",
       and the fallback echoes exactly that hint. A method's stated independence cannot hold only on
       the nights it succeeds.
       So: no dominant EDR period ⇒ **null with a reason**, the house rule (#2044 artifact refusal,
       #2052 named refusals). Consumers already null-guard the export; the app surfaces are fixed in
       the same change to print the reason instead of a number. */
    const respFromEDR = edrPeriod ? +(60 / edrPeriod).toFixed(1) : null;
    const respFromEDRReason = edrPeriod ? null : 'no dominant EDR period in the 2.5–10 s search band — respiration not recoverable from R-peak amplitude on this record';
    /* NO BREATH RATE, NO PHASE LOCK. A missing rate gave 0.25 Hz here, so the value belonged to a frequency that
       nobody measured (FOLLOWUPS §1.11). */
    const f0 = respFromEDR != null ? respFromEDR / 60 : null;
    const wN = Math.round(60 * FS),
      wStep = Math.round(30 * FS);
    /* The cells with no vote: a hole and the 20 s beside it, because the filter reaches that far; the two ends of the
       record for the same reason; and the span of each corrected beat. */
    const reach = Math.round(FS / CRC_HALF_HZ),
      mute = new Uint8Array(M);
    const _mute = (a, b) => mute.fill(1, Math.max(0, a), Math.max(0, Math.min(M, b)));
    _mute(0, reach);
    _mute(M - reach, M);
    for (let i = 0; i < M; i++) if (_edrG.flag[i] === GRID_FLAG.GAP_LONG) _mute(i - reach, i + reach + 1);
    // the phase reads the measured beats only: a corrected one is bridged, so the filter does not carry it to its neighbours
    const kept = [];
    for (let k = 0; k < n; k++) {
      if (!corrected || !corrected[k]) kept.push(k);
      else _mute(Math.floor((tt[Math.max(0, k - 1)] - t0) * FS), Math.ceil((tt[Math.min(n - 1, k + 1)] - t0) * FS) + 1);
    }
    let br = null,
      hr = null,
      plvWin = [],
      plvLeftOut = 0;
    if (f0 != null && kept.length >= 60) {
      const at = kept.map((k) => tt[k]);
      const phaseOf = (y) =>
        _bandPhase(
          _interpGrid(
            at,
            _detrendMov(
              kept.map((k) => y[k]),
              40
            ),
            grid
          ).v,
          FS,
          f0,
          CRC_HALF_HZ
        );
      br = phaseOf(amp);
      hr = phaseOf(hrAbs);
      const real = _plvWindows(br, hr, mute, 0, wN, wStep, 0, M);
      plvWin = real.win;
      plvLeftOut = real.leftOut;
    }
    const plvCnt = plvWin.length,
      plvAcc = plvWin.reduce((a, o) => a + o.plv, 0);
    let bestPLV = -1,
      bestS = 0;
    for (const o of plvWin)
      if (o.plv > bestPLV) {
        bestPLV = o.plv;
        bestS = o.at;
      }
    /* ∅ ABSENCE IS NULL. `plvCnt === 0` means the record never filled ONE 60 s window, so the
       phase-locking value was never computed. A 0 is the most meaningful PLV there is — "no phase
       lock at all" — so a consumer handed 0 cannot tell an uncoupled record from an unmeasured one.
       The sibling fields `plvDuringSurges` and `plvBaseline` already refuse this case with
       `sIn.length ? … : null`. The reason names the window, never a borrowed one (§∅). */
    /* ∅ A SECOND ABSENCE AT THE SAME FIELD, and it needs its OWN reason. One beat interval of
       0 ms makes `hrAbs` infinite, the detrended grid NaN, and every phase difference NaN, so the
       windowed mean is NaN while `plvCnt` counts real windows. The null branch below refuses it,
       and the reason names THIS cause rather than borrowing the empty-window one. Measured on a
       400-beat series with one 0 ms interval: `crcPLV` read NaN with `crcPLVReason` null.
       Row 2026-11-24-rmornull-passes-nan-into-the-crcplv-surfaces. */
    const _plvMean = plvCnt ? plvAcc / plvCnt : null;
    const plv = _plvMean != null && Number.isFinite(_plvMean) ? _plvMean : null;
    const plvReason =
      plv != null
        ? null
        : f0 == null
          ? 'no breath rate: ' + respFromEDRReason
          : plvCnt
            ? hrAbs.every(Number.isFinite)
              ? 'the heart rate or the R-peak height has no swing at the breath rate — no phase to compare'
              : 'the windowed phase-locking value is not finite — a non-finite beat interval reached the phase grid'
            : plvLeftOut
              ? 'each 60 s coupling window touches a hole, a corrected beat or an end of the record — phase locking not computable'
              : 'no complete 60 s coupling window in the record — phase locking not computable';
    const chance =
      plv != null && br && hr
        ? _crcChance(br, hr, mute, plvWin, wN, wStep, FS)
        : { crcLink: null, crcLinkReason: plvReason, crcPLVChance: null, crcShareAbove: null, crcShifts: null, crcWindowsMinShift: null };
    // 4) RSA amplitude = robust peak-to-trough of the resp-band HR oscillation (the RSA itself),
    // drift- and polarity-proof. Efficiency ratio = inspiratory:expiratory HR (Border 2025).
    /* The amplitude and the mean rate read MEASURED cells only (Tern #25393). A drawn line has no
       breathing swing, so a hole of 2 h in 4 h moved the amplitude from 3.7 to 3.3 bpm. The share that
       stays out is `gridGapFrac`. */
    const _measured = (/** @type {ArrayLike<number>} */ a) => Array.from(a).filter((_, i) => _edrG.flag[i] !== GRID_FLAG.GAP_LONG);
    const meanHRabs = mean(_measured(hrAbsU));
    const hrBarr = _measured(hrB);
    /* ∅ ABSENCE IS NULL. Two absences reached the reader here as measured numbers.
       First, a non-finite mean absolute HR. One RR of 0 ms makes `hrAbs` infinite, so `mean`
       answers Infinity and the old comparison read false. Second, a non-positive expiratory floor.
       An RSA swing wider than twice the mean HR leaves no ratio at all. Both fell to `: 1`, which
       states "inspiratory HR equals expiratory HR". A 1.00 is a LEGAL measured ratio, so no
       consumer can separate the two cases. Measurement, 2026-11-24: a 90-beat series whose every
       fifth interval is 200 ms and whose rest are 3000 ms makes main publish ratio 1.00 beside
       amplitude 124.3 bpm. The length test holds a third case. `quant` answers null over an empty
       grid, so `null - null` is 0 and `Math.max(0, 0)` would publish a flat amplitude. Each reason
       names its own window, never a borrowed one. */
    const _rsaMeasured = hrBarr.length > 0 && Number.isFinite(meanHRabs);
    const rsaAmp = _rsaMeasured ? Math.max(0, quant(hrBarr, 0.92) - quant(hrBarr, 0.08)) : null;
    const _rsaDen = rsaAmp == null ? null : meanHRabs - rsaAmp / 2;
    const rsaRatio = rsaAmp != null && _rsaDen != null && _rsaDen > 0 ? (meanHRabs + rsaAmp / 2) / _rsaDen : null;
    const rsaRatioReason = !_rsaMeasured
      ? 'no finite mean HR over the resp-band grid — RSA amplitude and efficiency not computable'
      : rsaRatio == null
        ? 'expiratory HR floor not positive — inspiratory:expiratory ratio not computable'
        : null;
    // phase-averaged HR over the BEST-coherence 60 s window (a clean RSA loop for the chart)
    const NB = 16;
    const binSum = new Float64Array(NB),
      binN = new Float64Array(NB);
    for (let i = bestS; i < Math.min(M, bestS + wN); i++) {
      if (!plvCnt || !br) break; // no window had a vote, so there is no best one to draw
      let ph = Math.atan2(br.s[i], br.c[i]);
      if (ph < 0) ph += 2 * Math.PI;
      const b = Math.min(NB - 1, Math.floor((ph / (2 * Math.PI)) * NB));
      binSum[b] += hrAbsU[i];
      binN[b]++;
    }
    const phaseCurve = [];
    for (let b = 0; b < NB; b++) {
      phaseCurve.push(binN[b] >= 2 ? +(binSum[b] / binN[b]).toFixed(1) : null);
    }
    // 5) per-epoch PLV (windowed) — a series to look at; a fall confirms no surge
    const epochCRC = [];
    if (epochs && epochs.length) {
      for (const e of epochs) {
        const w0 = e.tMin * 60,
          w1 = w0 + 300;
        const s0 = Math.max(0, Math.round((w0 - grid[0]) * FS)),
          s1 = Math.min(M, Math.round((w1 - grid[0]) * FS));
        if (s1 - s0 < wN) {
          continue;
        }
        if (!br || !hr) break; // no phase, no series
        const ew = _plvWindows(br, hr, mute, 0, wN, wStep, s0, s1).win;
        const cnt = ew.length,
          acc = ew.reduce((a, o) => a + o.plv, 0);
        /* ∅ The same non-finite window, on the PER-EPOCH series. This push carries no
           `_rmOrNull`, and the surge split averages `ec.plv` with `mean`, so one NaN epoch makes
           `plvDuringSurges` and `plvBaseline` NaN as well. A null would read as 0 through that
           sum, so an unmeasured epoch joins no series and no mean. */
        if (cnt) {
          const _epPlv = acc / cnt;
          if (Number.isFinite(_epPlv)) epochCRC.push({ tMin: e.tMin, plv: +_epPlv.toFixed(3) });
        }
      }
    }
    // CPC on the RAW grids (see the edrRawU note) — never on edrB/hrB, which retain 0-22 % of LFC.
    const cpc = _cpc(hrAbsU, edrRawU, FS, _edrG.flag);
    /* COVERAGE — §∅: "an output computed over absent input reports the absence". Every metric below
       is computed over the uniform grid, and some of that grid was DRAWN rather than measured. All
       four series share one `grid` and one `tt`, so one flag array describes them all. `nGrid` alone
       was the denominator with no numerator, which is exactly what made its silence a defect. */
    let _gapCells = 0;
    for (let i = 0; i < M; i++) if (_edrG.flag[i] === GRID_FLAG.GAP_LONG) _gapCells++;
    const gridGapFrac = M ? +(_gapCells / M).toFixed(4) : null;
    return {
      cpc,
      respFromEDR,
      respFromEDRReason,
      nGridGap: _gapCells,
      gridGapFrac,
      rsaEfficiencyRatio: _rmOrNull(rsaRatio, 2),
      rsaEfficiencyRatioReason: rsaRatioReason,
      rsaAmplitudeBpm: _rmOrNull(rsaAmp, 1),
      crcPLV: _rmOrNull(plv, 3),
      crcPLVReason: plvReason,
      crcWindows: plvCnt,
      crcWindowsLeftOut: plvLeftOut,
      ...chance,
      couplingStrength: null,
      couplingStrengthReason: 'retired: its weights have no source',
      phaseCurve,
      nbins: NB,
      nGrid: M,
      epochCRC,
      plvDuringSurges: null,
      plvBaseline: null
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  CVHR — Cyclic Variation of Heart Rate (apnea autonomic signature).
  //  Detect dips/cycles in the per-second HR envelope with 20–60 s period and
  //  the characteristic bradycardia→tachycardia rebound. Returns events + index.
  // ════════════════════════════════════════════════════════════════════════
  // Upper bound on a beat series' span before a consumer refuses to resample it onto a uniform
  // grid — TWO consumers: `detectCVHR` (the #1800 refusal below) and `cardiorespCoupling` (the
  // sibling guard added after 2026-08-23's +2792-day sensor rebase OOM-killed the fold there).
  // 48 h — over twice any real recording, so a gappy night still fits.
  const GAP_S = 10; // any inter-beat interval longer than this is a coverage gap, not a missed beat
  /* SHORT-GAP ANNOTATION CUT (EC-2). An interval over 2 s is 30 bpm or slower, so `buildNN`'s repair
     gate already calls it out of physiological range (`nn[k] > 2000`) and writes the local median
     over it. Below `GAP_S` it is NOT a coverage gap, so its real seconds still land in `activeSec`
     and the record reads full coverage over dead time: six 9 s lead-offs read 100 %. This cut names
     that time; it does NOT move it. Per the 2026-09-17 ruling, reduced COVERAGE ANNOTATES, and only
     a discontinuity refuses — a 9 s lead-off is one continuous stretch of signal with a hole in it.
     The value tracks the repair gate's own 2000 ms ceiling, so the two cannot disagree about which
     intervals are not heart-beat intervals. A test pins the pair. */
  const SHORT_GAP_S = 2;
  /* HOISTED TO MODULE SCOPE 2026-09-19. It was `buildNN`-local, and `cardiorespCoupling` needed the
     same cut to say which interpolated grid cells were drawn across an absence. Copying the literal
     would have been the second constant for one question that this cut's own comment warns about —
     and `gap-cut-parity` already gates it against PpgDex's `PPG_CVHR_GAP_S`. One declaration, two
     readers. */
  /* GRID FLAGS — a MIRROR of `glucodex-dsp.js`'s `FLAG`, names and numbering identical, deliberately
     not a second vocabulary. GlucoDex already solved "which resampled cells were measured": OK is a
     cell backed by real samples, GAP_LONG is one drawn across an absence and never measured. ECGDex
     needs no middle `GAP` tier because `GAP_S` is already the cut between a missed beat (sound to
     interpolate) and a coverage gap — inventing a third tier here would be coining. The two files
     cannot share a constant (no common spine), so `grid-flag-parity` gates them equal instead. */
  const GRID_FLAG = { OK: 0, GAP_LONG: 4 };
  const CVHR_MAX_SPAN_S = 48 * 3600;
  // `activeSec` (OPTIONAL, added LAST for back-compat per CLAUDE.md §🧪) is the beat-COVERED time
  // the caller measured (nnRes.activeSec — inter-beat deltas ≤ GAP_S summed); when it is > 0 it is
  // the index denominator instead of the wall span. See the "events per hour" comment at the bottom.
  /* §∅ — THE CVHR SCREEN IS NOT EXEMPT EITHER. `spansGap` is the mask analyze() already builds: 1
     where an interval straddles a >GAP_S dropout, i.e. real time passed with no beat. buildNN marks
     it and excludes those intervals from the successive-difference statistics; `epochEngine` takes
     it as a parameter and skips them ("THE EPOCH IS NOT EXEMPT", :1672). This function resampled the
     SAME intervals onto a 1 Hz grid and never asked.
     The resample walks beats, so every second inside a dropout keeps the last pre-gap interval —
     `hr[s] = 60000 / nn[j]` with `j` frozen. A five-minute strap-off therefore produced 300 seconds
     of invented, perfectly constant HR, which `hrSeries` exports and the CVHR card draws as a flat
     measured line. Reduced coverage ANNOTATES (§∅ 2026-09-17): the seconds are marked absent in the
     exported series, events landing on them are not counted, and `coveredSec` is published.
     `spansGap` is OPTIONAL and LAST so every existing caller keeps working (§🧪); without it the
     mask is all-covered and behaviour is exactly as before. */
  /* §∅ C5 — A LINE OF REPLACEMENTS IS NOT A MEASURED RATE (Tern #21773). `buildNN` replaces a bad
     interval with the local median. That is correct for the interval statistics, but in noise the
     heart-rate line then drew a rate that no beat supported. A second of `hrSeries` is `null`, with
     the reason `untrusted-beats`, when BOTH hold over the five seconds that its mean reads:
       A · a corrected interval supplies more than half of those seconds;
       B · at least one beat or interval there has no trust (`noTrust`).
     A alone would delete a real irregular rhythm, whose beats are clean and still corrected. Over
     half is the arithmetic: the mean then holds more replacements than measurements.
     A second that is HELD across beats that the confidence filter removed meets both: no interval
     supplies it, and the filter removed those beats for lack of trust. In strong noise that is the
     usual case, because the filter leaves no beat there and the line repeated the last value.
     `marks` holds arrays aligned with `nn` (the kept beats). `removed[k]` speaks for the stretch
     BEFORE beat k, so it is read at the next beat. `dropouts` holds `[from, to]` spans in seconds. `marks` is OPTIONAL and LAST:
     without it `hrSeries` is as before. The band-pass keeps the held values. The
     count then leaves out each surge beside an absent second: see CVHR_UNREAD_BACK_S. */
  /* ── WHICH STRETCH IS A HOLE FOR THE SURGE SEARCH (board #29918 to #29920) ─────────────────────
     The search walks the KEPT beats, so its mask has one entry for each kept beat. `nnRes.spansGap` has
     one entry for each beat BEFORE the confidence filter, so one removed beat moved every later hole to
     the wrong beat. `nnSpansGap` is in the right frame and is still the wrong mask: it is 1 after each
     single removed beat, and the search then leaves out 110 s for a hole of two seconds.
     A hole is a stretch of more than `GAP_S` with no KEPT beat. That is each dropout, because the kept
     beats around it are at least as far apart. It is also a long run of removed beats: the search holds
     one interval through that run, so it cannot see a surge there, whatever the cause was. Entry 0 is
     the stretch before the first kept beat. */
  /** @param {ArrayLike<number>} tt @returns {Uint8Array} */
  function surgeHoles(tt) {
    const mask = new Uint8Array(tt.length);
    for (let k = 0; k < tt.length; k++) if (tt[k] - (k ? tt[k - 1] : 0) > GAP_S) mask[k] = 1;
    return mask;
  }
  /* The least share of a span that the surge search must read before "no surge" is an answer: for the
     index of the whole record, and for a 5-minute window with no surge in the coupling. */
  const CVHR_MIN_DECIDABLE_FRAC = 0.5;
  /* The mean coupling of the 5-minute windows with a surge, and of the windows with no surge. "No surge"
     and "not searched" are two answers (Tern #33114), so a window with no surge stays when the search
     read at least half of its 300 seconds. A dropout, a second after the last beat and a second beside
     noise are not read. A surge that stays still makes its window one with a surge. A window with a dip
     of a fast train and no counted surge is in neither group: it holds surges that the count cannot
     hold (Tern #33138). A group with no window has no mean: null, and never 0. */
  /** @param {{ tMin: number, plv: number }[]} epochCRC @param {{ sec: number }[]} events @param {ArrayLike<number>} [searched] @param {number[]} [fastDips] */
  function couplingBySurge(epochCRC, events, searched, fastDips) {
    /** @type {number[]} */
    const sIn = [];
    /** @type {number[]} */
    const sOut = [];
    for (const ec of epochCRC) {
      const from = Math.round(ec.tMin * 60);
      if (events.some((e) => e.sec / 60 >= ec.tMin && e.sec / 60 < ec.tMin + 5)) sIn.push(ec.plv);
      else if (!fastDips || !fastDips.some((s) => s >= from && s < from + 300)) {
        let read = 0;
        for (let s = from; searched && s < from + 300; s++) if (searched[s]) read++;
        if (!searched || read >= 300 * CVHR_MIN_DECIDABLE_FRAC) sOut.push(ec.plv);
      }
    }
    return { plvDuringSurges: sIn.length ? +mean(sIn).toFixed(3) : null, plvBaseline: sOut.length ? +mean(sOut).toFixed(3) : null };
  }
  /* `marks.span` holds the first and the last beat BEFORE the filter, in seconds. `activeSec` counts the
     beats between those two, so the index needs them to leave out a run of removed beats at an end. */
  /** @param {any} nn @param {any} tt @param {any} [activeSec] @param {any} [spansGap]
      @param {{ corrected: ArrayLike<number>, noTrust: ArrayLike<number>,
      dropouts?: number[][], removed?: ArrayLike<number>, span?: number[], edgeSec?: number } | null} [marks] */
  function detectCVHR(nn, tt, activeSec, spansGap, marks) {
    const N = nn.length;
    /* REFUSE (§2.6). `index: 0` IS the exported `cvhrIndex`, and 0 reads as "we looked for cyclic
       variation and there was none" — a clinically meaningful negative — when the truth is that
       fewer than 60 beats cannot carry a 20–60 s cycle at all. `events` stays [] because "no events
       found" is honest for a list; the INDEX is the claim that has to refuse. */
    /* ∅ 255 I2 (Tern batch 255, unit EZ-1) — THE BEAT FLOOR REFUSES UNDER A NAME. This arm returned
       `index: null` and no `reason`, so the export left `apnea.cvhrReason` empty and the fusion
       layer could not say why the index was absent. The span guards beside it each state theirs. */
    if (N < 60) return { events: [], index: null, hrSeries: [], reason: `${N} beats < 60` };
    // resample instantaneous HR to 1 Hz
    const tEnd = tt[N - 1];
    const M = Math.floor(tEnd);
    /* REFUSE an implausible SPAN (§2.6 again, the upper bound the N<60 guard above does not cover).
       `M` sizes five Float64Arrays AND two `Array.from` copies, and NOTHING bounded it. Measured
       2026-08-23 on a real night: tt[0]=0.023, tt[1]=0.346 — normal beat spacing — but tt[N-1] =
       241,259,871 s (7.6 YEARS), so M = 241,259,871. The typed allocations all SUCCEEDED (external
       memory), and the failure surfaced only at `Array.from(sm)`, which must materialise a PLAIN
       array and blew V8's cap: `RangeError: Invalid array length`, killing the whole ECGDex export
       for that night. Note the diagnostic shape — the series is SANE early and jumps late, i.e. a
       DISCONTINUITY (a fragment stamped far from its neighbours), not a wrong sample rate, which
       would have scaled tt[1] too. So this refuses rather than repairs: we cannot know which
       fragment is right, and a 1 Hz series spanning years is not a thing to resample.
       The bound is 48 h — over twice any real recording, and a heavily-gapped night still fits,
       so it cannot refuse legitimate sparse data. `index: null` because 0 would read as "we looked
       for cyclic variation and found none", the exact fabricated negative §2.6 forbids. */
    if (!isFinite(tEnd) || tEnd > CVHR_MAX_SPAN_S) return { events: [], index: null, hrSeries: [], reason: 'implausible-span' };
    const hr = new Float64Array(M);
    /* `covered[s]` is 0 where the interval serving second `s` straddles a dropout. `hr` KEEPS the
       held value: the band-pass below is a chain of moving averages and a null there would poison
       every window it touches, which is a worse answer than a flat stretch that produces no event.
       The fabrication is contained instead — excluded from the exported series and from the event
       count — which is the same shape buildNN chose for `spansGap` ("neither fill it better nor
       drop it; the raw value is the honest one — mark it"). */
    const covered = new Uint8Array(M);
    const servedBy = new Int32Array(M); // the interval that `hr[s]` reads
    let j = 0;
    for (let s = 0; s < M; s++) {
      while (j < N - 1 && tt[j + 1] < s) j++;
      const k = Math.min(j, N - 1);
      servedBy[s] = k;
      hr[s] = 60000 / nn[k];
      /* `spansGap` is nn-ALIGNED and marks the interval ENDING at beat k (buildNN:
         `if (times[k] - times[k-1] > GAP_S) spansGap[k] = 1`). Second `s` sits between beats j and
         j+1, so the entry that describes it is `spansGap[j + 1]`, not `spansGap[j]` — indexing the
         pre-gap beat would have marked the dropout COVERED and left the fix inert. */
      covered[s] = spansGap && (spansGap[Math.min(j + 1, N - 1)] || (spansGap[0] && s <= tt[0])) ? 0 : 1;
    }
    /* A second inside a real dropout. Without `marks.dropouts` each hole is one. */
    const lost = new Uint8Array(M);
    for (let s = 0; s < M; s++) lost[s] = (marks && marks.dropouts ? marks.dropouts.some((d) => s > d[0] && s <= d[1]) : !covered[s]) ? 1 : 0;
    let coveredSec = 0;
    for (let s = 0; s < M; s++) coveredSec += covered[s];
    /* ── §∅ · THE EXCLUSION IS THE MIRROR OF THE DECISION WINDOW ─────────────────────────────────
       `briefs/CVHR-HOLE-EDGE-EXCLUSION-2026-10-19-BRIEF.md`. Testing `covered[s]` alone excluded a
       hole's OWN seconds, and the decision at `s` reads far outside `s`:

         `sm[s]`  mean of `hr[s-2 … s+2]`                                 ±2
         `lo`     `ma(sm, 23)` reads `sm[s-23 … s+23]`                     ±25
         `hiCut`  `ma(sm, 4)`                                              ±6
         `env[s]` mean of `|res[s-12 … s+12]|`                             ±37
         rebound  reads `res[u]`, u = s+8 … s+47, and `res[s+47]` reaches  s+72

       So the decision at `s` rests on `hr[s - 37 … s + 72]`, and a hole `[h0, h1]` contaminates
       every `s` with `s >= h0 - 72 && s <= h1 + 37`. ⚠️ THE WIDEN REACHES 72 s BEFORE A HOLE AND
       37 s AFTER IT, which is the MIRROR of the support window. Writing it the other way round is a
       real error: `tools/cvhr-edge-widen.mjs` had it that way first, and its planted battery could
       not catch it, because every planted hole sits mid-record.
       Measured by that tool over 42 phase-matched planted cases and both nodes: the shipped rule
       still let a hole ADD 2 events, the residual's support and the envelope's support each left 1,
       and only the whole decision window read 0. The cost over 350 real streams is 0.008 events per
       hole, against a ceiling of 2 that the detector's structure states in advance. */
    const CVHR_SUPPORT_BACK_S = 37; // the envelope gate's backward reach over the residual
    const CVHR_SUPPORT_FWD_S = 72; // the rebound search, through the residual's own support
    /* Prefix sums over the holes keep the window test O(1) per second instead of O(109). */
    const holeAt = new Int32Array(M + 1);
    for (let s = 0; s < M; s++) holeAt[s + 1] = holeAt[s] + (covered[s] ? 0 : 1);
    const contam = new Uint8Array(M);
    for (let s = 0; s < M; s++) {
      const a = Math.max(0, s - CVHR_SUPPORT_BACK_S);
      const b = Math.min(M, s + CVHR_SUPPORT_FWD_S + 1);
      contam[s] = holeAt[b] - holeAt[a] > 0 ? 1 : 0;
    }
    let contamSec = 0;
    for (let s = 0; s < M; s++) contamSec += contam[s];
    // smooth (5 s) for the display series
    const sm = new Float64Array(M);
    for (let s = 0; s < M; s++) {
      let a = 0,
        c = 0;
      for (let k = -2; k <= 2; k++) {
        const u = s + k;
        if (u >= 0 && u < M) {
          a += hr[u];
          c++;
        }
      }
      sm[s] = a / c;
    }
    // ── apnea-band band-pass (~20–45 s period ≈ 0.022–0.05 Hz) ──
    // wide moving-average (45 s) removes circadian/LF trend; narrow (9 s) removes RSA/HF.
    const ma = (src, half) => {
      const o = new Float64Array(M);
      let acc = 0;
      for (let s = 0; s < M; s++) {
        acc += src[s];
        if (s > 2 * half) acc -= src[s - 2 * half - 1];
        const c = Math.min(s, 2 * half) + 1;
        o[Math.max(0, s - half)] = acc / c;
      }
      // simpler centered pass
      const o2 = new Float64Array(M);
      for (let s = 0; s < M; s++) {
        let a = 0,
          n = 0;
        for (let k = -half; k <= half; k++) {
          const u = s + k;
          if (u >= 0 && u < M) {
            a += src[u];
            n++;
          }
        }
        o2[s] = a / n;
      }
      return o2;
    };
    const lo = ma(sm, 23); // removes < ~0.022 Hz (slow trend)
    const hiCut = ma(sm, 4); // keeps up to ~0.05 Hz, removes RSA
    const res = new Float64Array(M);
    for (let s = 0; s < M; s++) res[s] = hiCut[s] - lo[s]; // apnea-band signal
    // ── envelope (smoothed |res|) → only sustained oscillation trains count as CVHR ──
    const env = new Float64Array(M);
    for (let s = 0; s < M; s++) {
      let a = 0,
        n = 0;
      for (let k = -12; k <= 12; k++) {
        const u = s + k;
        if (u >= 0 && u < M) {
          a += Math.abs(res[u]);
          n++;
        }
      }
      env[s] = a / n;
    }
    const ENV_ON = 2.6; // bpm — sustained-oscillation gate
    // detect dip→rebound cycles ONLY where the envelope says a train is active
    const found = [];
    /* A CYCLE IS MEASURED FROM TROUGH TO TROUGH, SO A FAST RISE IS A CYCLE TOO. The old test asked for
       14 to 46 s from the trough to the peak. The rise at the end of an apnoea takes 4 to 8 s, so 60
       such cycles in an hour gave an index of 0. A slow rise passes as before. A rise under 14 s passes
       only inside a TRAIN: CVHR_TRAIN troughs or more, each 25 to 120 s from the next one (the cycle
       lengths of Hayano 2011), and no cycle more than 1.5 times its neighbour. One arousal also has a fast rise, and it makes no train.
       The 4 troughs and the ratio of 1.5 are our own choice. No source gives them. */
    const CVHR_TRAIN = 4,
      CVHR_CYCLE_MIN_S = 25,
      CVHR_CYCLE_MAX_S = 120,
      CVHR_CYCLE_RATIO = 1.5,
      CVHR_RISE_BPM = 5;
    const dips = [];
    for (let s = 8; s < M - 8; s++) {
      if (contam[s]) continue; // §∅ — the DECISION window touches a dropout, so no surge was measured here
      if (env[s] < ENV_ON) continue; // not a sustained oscillation → skip (rejects sporadic LF)
      if (!(res[s] < res[s - 1] && res[s] <= res[s + 1] && res[s] < -2.4)) continue;
      const rise = (from) => {
        let pkAt = -1;
        /* THE PEAK BELONGS TO THIS DIP (Tern #33061). The search read 48 s, so with surges 31 to 33 s
           apart it could take the peak of the next one. The time to that peak was then too long, and
           the surge left the count. A rise of 5 bpm is a surge, so a fall of the same size after it
           ends the search. */
        for (let u = s + from; u < Math.min(M, s + 48); u++) {
          if (pkAt < 0 || res[u] > res[pkAt]) pkAt = u;
          else if (res[pkAt] - res[u] >= CVHR_RISE_BPM && res[pkAt] - res[s] >= CVHR_RISE_BPM) break;
        }
        const period = pkAt - s;
        return { amp: pkAt < 0 ? -Infinity : res[pkAt] - res[s], period };
      };
      const slow = rise(8);
      if (slow.amp >= CVHR_RISE_BPM && slow.period >= 14 && slow.period <= 46) {
        dips.push({ s, amp: slow.amp, period: slow.period, fast: false });
        continue;
      }
      let lowest = true; // one trough for each cycle: a slow fall has small minima on its way down
      for (let u = Math.max(0, s - 14); u <= Math.min(M - 1, s + 14); u++) if (res[u] < res[s]) lowest = false;
      const quick = rise(1);
      if (lowest && quick.amp >= CVHR_RISE_BPM && quick.period < 14) dips.push({ s, amp: quick.amp, period: quick.period, fast: true });
    }
    /* The slow dips keep their own 14 s spacing, so each event of the old test stays. */
    let lastT = -100;
    const kept = [];
    for (const d of dips) {
      if (d.fast) continue;
      if (d.s - lastT > 14) {
        kept.push(d);
        lastT = d.s;
      }
    }
    for (const d of dips) if (d.fast && !kept.some((k) => Math.abs(k.s - d.s) <= 14)) kept.push(d);
    kept.sort((a, b) => a.s - b.s);
    for (let a = 0; a < kept.length; ) {
      let b = a + 1,
        prev = 0; // the length of the cycle before
      for (; b < kept.length; b++) {
        const len = kept[b].s - kept[b - 1].s;
        if (len < CVHR_CYCLE_MIN_S || len > CVHR_CYCLE_MAX_S) break;
        if (prev && Math.max(len, prev) > CVHR_CYCLE_RATIO * Math.min(len, prev)) break;
        prev = len;
      }
      for (let k = a; k < b; k++) if (!kept[k].fast || b - a >= CVHR_TRAIN) found.push({ sec: kept[k].s, ampBpm: +kept[k].amp.toFixed(1), periodSec: kept[k].period });
      a = b;
    }
    /** @param {ArrayLike<number> | undefined} mask @param {number} s */
    const before = (mask, s) => !!(mask && mask[Math.min(servedBy[s] + 1, N - 1)]);
    /* C6 — THE START HAS NO BEAT BEFORE IT. A second up to the first kept beat reads the interval of
       that beat. Where the filter removed each beat before it, that value is not a measurement. */
    /** @param {number} s */
    const unledStart = (s) => !!(marks && marks.removed && marks.removed[0] && s <= tt[0]);
    /** @param {number} s */
    const untrusted = (s) => {
      if (!marks) return false;
      if (unledStart(s)) return true;
      const a = Math.max(0, s - 2),
        b = Math.min(M - 1, s + 2);
      let replaced = 0;
      for (let u = a; u <= b; u++) if (marks.corrected[servedBy[u]] || before(marks.removed, u) || unledStart(u)) replaced++;
      if (replaced * 2 <= b - a + 1) return false;
      for (let u = a; u <= b; u++) if (before(marks.removed, u) || unledStart(u)) return true;
      for (let i = servedBy[a]; i <= servedBy[b]; i++) if (marks.noTrust[i]) return true;
      return false;
    };
    /* A SURGE BESIDE A SECOND WITH NO READING IS NOT A MEASURED SURGE (Tern #33061). In noise the line
       holds replaced rates, and one wrong rate moves the mean of each second near it. So a surge leaves
       the count when a second from CVHR_UNREAD_BACK_S before its trough to CVHR_UNREAD_FWD_S after it is
       absent from `hrSeries`. The hours below lose the same seconds by the same rule. A dropout is a
       hole already, and its own window is wider. The two limits come from made-up records only. No
       source gives them. A record with no absent second keeps each surge and each hour. */
    const CVHR_UNREAD_BACK_S = 30,
      CVHR_UNREAD_FWD_S = 55;
    const unread = new Uint8Array(M);
    for (let s = 0; s < M; s++) unread[s] = lost[s] || untrusted(s) ? 1 : 0;
    const unreadAt = new Int32Array(M + 1);
    for (let s = 0; s < M; s++) unreadAt[s + 1] = unreadAt[s] + unread[s];
    /* 1 where the count leaves a second out for this rule alone, so no second leaves the hours twice. */
    const nearUnread = new Uint8Array(M);
    let nearUnreadSec = 0;
    for (let s = 0; s < M; s++) {
      if (contam[s] || unreadAt[Math.min(M, s + CVHR_UNREAD_FWD_S + 1)] === unreadAt[Math.max(0, s - CVHR_UNREAD_BACK_S)]) continue;
      nearUnread[s] = 1;
      nearUnreadSec++;
    }
    const events = found.filter((e) => !nearUnread[e.sec]);
    /* SURGES LESS THAN 25 s APART ARE OUTSIDE THE TRAIN, SO THE COUNT DROPS THEM (Tern #33061). The
       search still sees their dips: CVHR_TRAIN or more in sequence, each less than CVHR_CYCLE_MIN_S from
       the next one, with the same ratio. Where such dips outnumber the counted surges, the index would
       state a low rate for a fast one, so it is absent with its own reason. It does not catch each fast
       train: made-up surges 14 to 18 s apart can still give a low index or 0, and the guide says so. */
    /** @type {number[]} */
    const fastDips = [];
    for (let a = 0; a < kept.length; ) {
      let b = a + 1,
        prev = 0;
      for (; b < kept.length; b++) {
        const len = kept[b].s - kept[b - 1].s;
        if (len >= CVHR_CYCLE_MIN_S) break;
        if (prev && Math.max(len, prev) > CVHR_CYCLE_RATIO * Math.min(len, prev)) break;
        prev = len;
      }
      if (b - a >= CVHR_TRAIN) for (let k = a; k < b; k++) if (!nearUnread[kept[k].s]) fastDips.push(kept[k].s);
      a = b;
    }
    const tooFast = fastDips.length > events.length;
    /* Each second with a beat that the count did not search, for the two readers of the same surges:
       the thirds of the night, and the coupling inside and outside the surges. */
    const leftOut = new Uint8Array(M);
    for (let s = 0; s < M; s++) leftOut[s] = nearUnread[s] || (contam[s] && covered[s]) ? 1 : 0;
    /* 1 where the search read the second. A dropout is not read, and `leftOut` does not hold it. */
    const searched = new Uint8Array(M);
    for (let s = 0; s < M; s++) searched[s] = contam[s] || nearUnread[s] ? 0 : 1;
    /* CVHR index = events per hour OF OBSERVED RECORDING (DEEP-AUDIT-VI F3). This divided by the
       wall span `tEnd` — the gap-folded end stamp — so sensor DEAD TIME sat in the denominator: a
       1.5 h strap-off in a 3 h night halved the shipped index (29.7 → 14.0, reproduced on planted
       physiology that did not change), while meanRR/rMSSD/SDNN beside it correctly ignored the gap.
       Events can only arise in covered seconds (the 1 Hz resample holds the last beat's HR flat
       through a gap, so `res` decays to 0 there and the ENV_ON gate stays shut), so covered time is
       the coherent basis — the same "per hour of analyzable recording" convention OxyDex's ODI
       uses. `activeSec` is what analyze() measured (nnRes.activeSec); absent or 0 it falls back to
       the span, which is exact for a gap-free series (activeSec ≡ tEnd − tt[0] there). `denomSec`
       is returned so a consumer can see the basis rather than infer it. */
    /* §∅ — THE DENOMINATOR LOSES THE SAME SECONDS. `index` counts events per hour of OBSERVED
       recording, and a second whose decision the mask excludes is not a second this metric
       observed. Dropping the events while keeping the whole denominator biases the index DOWN, and
       hardest on the records where the exclusion is widest. `activeSec` is beat-covered time, and
       the seconds this widen adds to the holes are beat-covered seconds beside them, so the two are
       one population and the subtraction is sound. */
    /* `activeSec` never held the seconds of a dropout, so they are not subtracted again. It DOES hold a
       long run of removed beats: those beats are in the list that it was summed over. */
    const span = marks && marks.span ? marks.span : null;
    let neverActiveSec = 0;
    for (let s = 0; s < M; s++) if (!covered[s] && (lost[s] || (span && s <= span[0]))) neverActiveSec++;
    /* The grid ends at the last kept beat. A long run of removed beats after it was not searched. */
    let tailSec = 0;
    if (span && span[1] - tEnd > GAP_S) {
      tailSec = span[1] - tEnd;
      for (const d of (marks && marks.dropouts) || []) tailSec -= Math.max(0, Math.min(d[1], span[1]) - Math.max(d[0], tEnd));
    }
    const excludedSec = Math.max(0, contamSec - neverActiveSec) + nearUnreadSec + Math.max(0, tailSec);
    const baseSec = activeSec > 0 ? activeSec : tEnd;
    const denomSec = Math.max(0, baseSec - excludedSec);
    /* A RECORD THE EXCLUSION SWALLOWS OWES A NAMED REFUSAL, NOT A LOW NUMBER. Measured over 350
       real streams: 194 lose nothing and the median loses 0 %, while 35 lose at least half their
       events and 27 lose all of them, each carrying one or two events over spans of 500 s to
       3500 s. A record that short does not survive the widen, so an index over what is left would
       read as a physiological rate. The EVENTS stay: each one was decided on seconds the mask kept,
       and an empty list would state that no CVHR cycle occurred. */
    const swallowed = !(baseSec > 0) || denomSec / baseSec < CVHR_MIN_DECIDABLE_FRAC;
    const hours = denomSec / 3600;
    const index = swallowed || tooFast ? null : hours > 0 ? +(events.length / hours).toFixed(1) : 0;
    /* §∅ — the EXPORTED series carries the absence. A held stretch is indistinguishable from a
       measured steady HR once it is a number in an array, and the CVHR card draws it with
       `UI.lineChart`, so the chart is where the fabrication reached a reader. `null` there, and
       `lineChart` breaks the path rather than ruling a line across the gap.
       ⚠️ LIMIT, STATED: the ±2 s smoothing window means the two seconds either side of a gap still
       mix held and measured samples. Nulling those too would widen every gap by 4 s on the display;
       the boundary contamination is bounded and named instead. */
    const hrOut = new Array(M);
    /* Why each second is absent: spans for a reader of the series, counts for the two cards. A
       dropout keeps its own cause where both apply. */
    /** @type {{ from: number, to: number, reason: string }[]} */
    const hrAbsent = [];
    const hrAbsentSec = { dropout: 0, 'untrusted-beats': 0 };
    for (let s = 0; s < M; s++) {
      const why = lost[s] ? 'dropout' : unread[s] ? 'untrusted-beats' : null;
      hrOut[s] = why ? null : sm[s];
      if (!why) continue;
      hrAbsentSec[why]++;
      const last = hrAbsent[hrAbsent.length - 1];
      if (last && last.reason === why && last.to === s - 1) last.to = s;
      else hrAbsent.push({ from: s, to: s, reason: why });
    }
    /* THE SECONDS THAT THE SEARCH LEFT OUT, as spans, so the surge lane can show them. "No surge" and
       "not searched" look the same without them. Each span holds a hole or a
       second with no reading, and the seconds beside it that left the count. The cause is `dropout` where the span holds one, and `settling-edge` at the start of a cut record. A hole at the
       end of the night has no 72 s before it: the search treats that place as the end of the record. */
    /* The settle floor cut the start of the record, and the clock of the beats keeps running through it.
       So a hole that ends within 10 s of the cut is the floor. A later second of the hole gives the
       cause, because noise or a dropout can follow the cut directly (Tern #30310). */
    const cutSec = (marks && marks.edgeSec) || 0; // absence-ok: a record with no cut start has no edge
    const edgeTo = cutSec > 0 ? cutSec + GAP_S : -1;
    /** @type {{ from: number, to: number, reason: string }[]} */
    const skipped = [];
    for (let s = 0; s < M; s++) {
      if (!contam[s] && !nearUnread[s]) continue;
      const last = skipped[skipped.length - 1];
      if (last && last.to === s - 1) last.to = s;
      else skipped.push({ from: s, to: s, reason: s <= edgeTo ? 'settling-edge' : 'untrusted-beats' });
      const now = skipped[skipped.length - 1];
      if (s > edgeTo && lost[s]) now.reason = 'dropout';
      else if (s > edgeTo && (!covered[s] || unread[s]) && now.reason === 'settling-edge') now.reason = 'untrusted-beats';
    }
    if (span && span[1] - tEnd > GAP_S) skipped.push({ from: M, to: Math.floor(span[1]), reason: tailSec < span[1] - tEnd ? 'dropout' : 'untrusted-beats' });
    /* `reason` is a REQUIRED key, never a conditional spread. Measured 2026-11-19 with the gate's
       own tsc pin: an OPTIONAL property on this return blocks TypeScript's subtype reduction, so
       every refusal return above becomes a live union member and `.denomSec` stops existing. The
       export publishes the key only when it is non-null, so a `null` here moves no fixture. */
    return {
      events,
      index,
      hrSeries: hrOut,
      resSeries: Array.from(res),
      M,
      denomSec,
      coveredSec,
      excludedSec,
      reason: swallowed ? 'cvhr-exclusion-covers-most-of-span' : tooFast ? 'surges-less-than-25-s-apart' : null,
      hrAbsent,
      hrAbsentSec,
      skipped,
      leftOut,
      searched,
      fastDips
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PER-EPOCH GROSS-MOTION INDEX from the chest ACC — night-normalised
  //  (median → 0, p95 → 100), null wherever the ACC did not observe the epoch.
  //
  //  SINGLE-SOURCED here on purpose. This was computed inside accExtras' vote
  //  block, behind `if (epochs && stages && stages.length)` — so a motion
  //  observation could only exist once the HRV stager already had an opinion.
  //  That ordering is backwards: motion does not depend on staging, staging
  //  depends on MOTION. Actigraphy is the best-validated wake discriminator
  //  there is, and gating it behind the stager is what kept the single most
  //  useful feature out of the classifier that needed it most.
  // ════════════════════════════════════════════════════════════════════════
  /* §∅ — AN ALIGNMENT IS MEASURED OR IT IS ABSENT. The chest ACC is placed against the ECG start by
     the difference of the two first stamps. Until 2026-11-16 four sites spelled that as
     `ecgT0Ms && deviceACC[0].tsMs ? (…) / 1000 : 0`, followed by a range test whose else arm was `0`
     again. So an ABSENT ECG start, an ABSENT first motion stamp and a MEASURED non-overlap all
     reached the reader as a perfect 0 s alignment, indistinguishable from a stream that really began
     with the ECG. A stamp of exactly 0 ms is a legal stamp too, and `&&` read it as absent.
     Placement is a DISCONTINUITY question, so a refusal returns `offSec: null` with a named reason
     (owner ruling 2026-09-17: a discontinuity refuses, reduced coverage annotates).
     THE TWO SPANS DECIDE, NOT THE START ALONE (Tern #25222, point 15 and the 2 s question). Until
     2026-12-25 a start more than 2 s before the ECG was called a non-overlap, so a strap that opened
     its motion stream 5 s early lost posture, motion and breathing. The refusal now needs the END of
     the stream: its last stamp, or the row count over the rate when no later stamp stands. */
  function _accPlace(deviceACC, ecgT0Ms, durSec, fs) {
    const t0 = ecgT0Ms != null && isFinite(ecgT0Ms) ? +ecgT0Ms : null;
    const a0 = deviceACC && deviceACC.length && deviceACC[0] && deviceACC[0].tsMs != null && isFinite(deviceACC[0].tsMs) ? +deviceACC[0].tsMs : null;
    if (t0 == null || a0 == null)
      return {
        offSec: null,
        measuredSec: null,
        reason: t0 == null ? 'no-ecg-start-stamp' : 'no-acc-start-stamp'
      };
    if (!(durSec > 0) || !isFinite(durSec)) return { offSec: null, measuredSec: null, reason: 'no-ecg-duration' };
    const measured = (a0 - t0) / 1000;
    let spanSec = fs > 0 ? (deviceACC.length - 1) / fs : 0;
    for (let i = deviceACC.length - 1; i > 0; i--) {
      const t = deviceACC[i] && deviceACC[i].tsMs;
      if (t == null || !isFinite(t)) continue;
      if (+t > a0) spanSec = (+t - a0) / 1000;
      break;
    }
    if (!(measured < durSec && measured + spanSec > 0)) return { offSec: null, measuredSec: measured, reason: 'acc-ecg-disjoint' };
    return { offSec: measured, measuredSec: measured, reason: null };
  }

  /* ∅ — the single reader of the ACC rate's provenance. `null` means no producer stated one, which
     is the back-compatible answer for a synthetic rec, a canonical SignalFrame and every caller that
     predates the field; only the string 'assumed' is a positive statement that nothing measured it. */
  function _accRateSrc(acc) {
    return acc && acc._accFsSource ? acc._accFsSource : null;
  }

  /* ∅ ABSENT ROWS KEEP THEIR PLACE (Heron #20121 finding 5, Tern #20131). Every reader below turns a
     sample INDEX into a time through the rate, so rows that the strap file does not hold moved each
     later sample to an earlier epoch: a file with no rows from 40 to 50 min put motion of 75 min at
     65 min, and the last epochs of the night read no motion. This lays the rows on one grid by their
     stamps. A step of more than 1 s between two rows is a hole, and NaN rows fill it, never 0. A
     shorter step stays as it is: a host stamp carries arrival jitter of up to about 0.2 s, and a
     grid that followed the jitter would add rows that no device lost.
     SHORT LOSSES ADD UP (Tern #20159). 300 losses of 0.72 s each stay below that limit and move the
     end of a night by 216 s, and a true rate of 24.9 Hz read as 25 does the same with no loss. So
     `_accSum` then compares the time between the first and the last stamp with the rows between them.
     A stream with no hole and an agreeing sum comes back as the SAME array, so nothing moves on it.
     Hole rows carry no stamp, so a second call finds no hole and changes nothing. A step past the longest span this node
     accepts is no hole in a night: the rows after it have no place, and they are not laid out. */
  const ACC_HOLE_MS = 1000;
  const _ACC_HOLE_ROW = Object.freeze({ tsMs: null, x: NaN, y: NaN, z: NaN });
  function _accGrid(acc, fs) {
    if (!acc || !(fs > 0)) return acc;
    const minMs = Math.max(ACC_HOLE_MS, 3000 / fs);
    let out = null;
    for (let i = 1; i < acc.length; i++) {
      const a = acc[i - 1].tsMs,
        b = acc[i].tsMs;
      if (Number.isFinite(a) && Number.isFinite(b) && b - a > minMs) {
        if (!out) {
          out = acc.slice(0, i);
          for (const k of ['_blankSpans', '_accFsSource', '_mount']) if (acc[k] !== undefined) out[k] = acc[k];
        }
        if (b - a > CVHR_MAX_SPAN_S * 1000) break;
        for (let n = Math.round(((b - a) * fs) / 1000) - 1; n > 0; n--) out.push(_ACC_HOLE_ROW);
      }
      if (out) out.push(acc[i]);
    }
    return _accSum(out || acc, fs);
  }

  /* The second test of `_accGrid`. Within ACC_SUM_MS (one tenth of an epoch) it does nothing: a usual
     crystal error must not add rows to a clean night. Past it, a row more than 1 s late against its
     stamp gets NaN rows before it, and a row more than 1 s early is left out. Every shift that remains
     is below 1 s, so a second call changes nothing. `_gridSum` carries both counts.
     A stamp that steps BACK by more than 1 s is a clock that was set, not a surplus of rows: the rows
     after it keep their order, and none is left out for it. */
  const ACC_SUM_MS = 30000;
  function _accSum(acc, fs) {
    const step = 1000 / fs;
    let first = -1,
      last = -1;
    for (let i = 0; i < acc.length && first < 0; i++) if (Number.isFinite(acc[i].tsMs)) first = i;
    for (let i = acc.length - 1; i > first && last < 0; i--) if (Number.isFinite(acc[i].tsMs)) last = i;
    if (first < 0 || last < 0) return acc;
    if (Math.abs(acc[last].tsMs - acc[first].tsMs - (last - first) * step) <= ACC_SUM_MS) return acc;
    const out = acc.slice(0, first);
    let zero = acc[first].tsMs - first * step, // the stamp of grid row 0
      prev = null,
      added = 0,
      leftOut = 0;
    for (let i = first; i < acc.length; i++) {
      const t = acc[i].tsMs;
      if (Number.isFinite(t)) {
        if (prev != null && prev - t > ACC_HOLE_MS) zero += t - prev - step;
        prev = t;
        const late = t - (zero + out.length * step);
        if (late < -ACC_HOLE_MS) {
          leftOut++;
          continue;
        }
        if (late > ACC_HOLE_MS)
          for (let n = Math.round(late / step); n > 0; n--) {
            out.push(_ACC_HOLE_ROW);
            added++;
          }
      }
      out.push(acc[i]);
    }
    if (!added && !leftOut) return acc;
    for (const k of ['_blankSpans', '_accFsSource', '_mount']) if (acc[k] !== undefined) out[k] = acc[k];
    /** @type {any} */ (out)._gridSum = { rowsAdded: added, rowsLeftOut: leftOut };
    return out;
  }

  function epochMotion(deviceACC, accFs, ecgT0Ms, durSec, epochs, accFsSource) {
    /* ∅ — every window below is seconds-per-sample arithmetic, so this function spends the RATE as a
       TIMEBASE. A rate the parser assumed is not a timebase: `fs * 30` would read 120 fabricated
       samples as 30 measured seconds, and each epoch's motion score would carry that guess
       (ABSENCE-SURVEY bb7e618a8fd9). `null` is this function's established absence answer, and the
       three refusals below already use it. */
    if (accFsSource === 'assumed') return null;
    const fs = accFs || 4;
    if (!deviceACC || !epochs || !epochs.length || deviceACC.length < fs * 30) return null;
    deviceACC = _accGrid(deviceACC, fs);
    const N = deviceACC.length;
    const vm = new Float64Array(N);
    for (let i = 0; i < N; i++) vm[i] = Math.hypot(deviceACC[i].x, deviceACC[i].y, deviceACC[i].z);
    const _pl = _accPlace(deviceACC, ecgT0Ms, durSec, fs);
    if (_pl.offSec == null) return null; // §∅ — unplaced motion is absent motion, never 0 s
    const off = _pl.offSec;
    // GROSS motion from jerk (|Δ vector-magnitude|): suppresses the always-present respiratory
    // chest movement + gravity baseline, so only real body movement scores.
    const dmv = new Float64Array(N);
    for (let i = 1; i < N; i++) dmv[i] = Math.abs(vm[i] - vm[i - 1]);
    const rawMot = [];
    for (const e of epochs) {
      const s0 = Math.round((e.tMin * 60 - off) * fs),
        s1 = Math.round((e.tMin * 60 + 300 - off) * fs);
      let a = 0,
        c = 0;
      for (let i = Math.max(1, s0); i < Math.min(N, s1); i++) {
        // A NON-FINITE sample is a HOLE, not a reading — it lowers COVERAGE, never enters the mean.
        // See the sibling accumulator in accExtras for why holes exist at all.
        const d = dmv[i];
        if (!Number.isFinite(d)) continue;
        a += d;
        c++;
      }
      // null (not 0) when the ACC covered less than 30 s of the epoch: "no accelerometer observed
      // this window" is not "the body was still".
      rawMot.push({ tMin: e.tMin, act: c > fs * 30 ? a / c : null });
    }
    const actVals = /** @type {number[]} */ (rawMot.filter((m) => m.act != null).map((m) => m.act)).slice().sort((a, b) => a - b);
    if (!actVals.length) return null;
    const qOf = (p) => actVals[Math.min(actVals.length - 1, Math.floor(actVals.length * p))];
    const floor = median(actVals),
      span = Math.max(qOf(0.95) - floor, 1e-6); // typical-sleep median → 0, p95 → 100
    const out = new Map();
    /** @type {any} */ (out)._hasRange = motionHasRange(floor, qOf(0.95));
    for (const m of rawMot) {
      if (m.act == null) continue;
      out.set(m.tMin.toFixed(1), Math.max(0, Math.min(100, ((m.act - floor) / span) * 100))); // the export rounds it
    }
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SLEEP STAGES: THE BUILT-IN STAGE NETWORK IS THIS NODE'S ANSWER (unit KL-4c-2).
  // ════════════════════════════════════════════════════════════════════════
  /* The rule stager `stageSleep` left this node on 2026-12-10
     (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`). `analyze` asks `ecgdex-stager.js` for the night,
     once, and every surface reads that one answer.

     THE NETWORK IS READ THROUGH A GLOBAL AT CALL TIME, as the morphology module is. This file loads
     in many realms, and the network needs its module, the feature block and a 2.9 MB weight file.
     §∅: a realm that does not load them publishes NO stage and names that. No rule runs in its place.

     THE CLASS NAMES OF THE GRID SERIES ARE THE NODE'S OWN (`Wake`, `REM`, `Light`, `Deep`), because the
     stage events and the readers of `sleepStages` hold that vocabulary. `Light` is not N1 or N2. */
  const STAGE_CLASS = { wake: 'Wake', rem: 'REM', light: 'Light', deep: 'Deep' };
  const STAGE_Y = { Wake: 3, REM: 2, Light: 1, Deep: 0 };
  const ECG_STAGE_GRID_S = 300;
  /* THE RULE NAMES THE WIDTH THE ANSWER CARRIES (reviewer item 920, F2). The series reads
     `ans.epochSec`, so the sentence the export prints reads it too. `ECG_STAGE_GRID_RULE` is the
     sentence for the width of the built-in network. */
  const stageGridRule = (epochSec) =>
    'Each 5 min epoch takes the class that most of its ' +
    epochSec +
    ' s network epochs hold. A tie goes to the class that comes first in the epoch. An epoch with fewer than half of its network epochs scored holds no stage.';
  const ECG_STAGE_GRID_RULE = stageGridRule(30);
  const ECG_STAGE_NREM_NOTE = 'Light and Deep hold no value. The deep amount of the stage network is not validated, so the node publishes light and deep sleep as one count, NREM.';

  /** Ask the realm's stage network for the night. `{ answer, reason }`; never throws. */
  function netStageNight(stageBeats, spanSec) {
    const S = global.ECGDexStager;
    if (!S || typeof S.stageNight !== 'function') return { answer: null, reason: 'the stage network (ecgdex-stager.js) is not loaded in this realm' };
    let out = null;
    try {
      out = S.stageNight(stageBeats, spanSec, ECG_STAGE_POLICY, global.ECGFEAT);
    } catch (e) {
      return { answer: null, reason: 'the stage network could not be evaluated: ' + ((e && e.message) || String(e)) };
    }
    if (!out || out.err || !Array.isArray(out.epochs)) return { answer: null, reason: (out && out.err) || 'the stage network gave no answer' };
    return { answer: out, reason: null };
  }

  /* THE MINUTES OF THE NIGHT, FROM THE 30 s ANSWER. Light and deep sleep are ONE count: the deep
     amount of the network is not validated (owner ruling 2026-11-29), so no deep minute count and no
     deep share leaves this node. The keys `Light` and `Deep` stay and hold null, so a reader that
     knows the four old buckets meets an absence and not a missing key (board #14625). A refused
     epoch is unstaged time, never a stage.

     A WINDOW THE NODE REFUSED HOLDS NO STAGE MINUTE (reviewer item 920, S3). The epoch engine refuses
     a 5 min window that holds a clock seam or a blanking run, and the beats the network reads carry
     neither mask. The network therefore scores the 30 s epochs of that window, and the count added
     them to the sleep of a night whose `epochsRefused` lists the same window. `refusedWindows` is
     that list. Each network epoch inside a listed window is unstaged time, as the 5 min series
     already holds no stage there. `refusedWindowMin` is the part of the unstaged time that the
     network had scored. */
  function netStageMinutes(ans, refusedWindows) {
    const m = ans.epochSec / 60;
    const stageMin = { Wake: 0, REM: 0, NREM: 0, Light: null, Deep: null };
    const per = Math.round(ECG_STAGE_GRID_S / ans.epochSec);
    const cut = new Map();
    if (Array.isArray(refusedWindows)) {
      for (const w of refusedWindows) {
        if (!w || !Number.isFinite(w.tMin)) continue;
        const i0 = Math.max(0, Math.round((w.tMin * 60) / ans.epochSec));
        for (let i = i0; i < i0 + per; i++) if (!cut.has(i)) cut.set(i, w.reason || 'unstated');
      }
    }
    let unstagedMin = 0;
    let refusedWindowMin = 0;
    let staged = 0;
    let firstWhy = null;
    for (let i = 0; i < ans.epochs.length; i++) {
      const e = ans.epochs[i];
      if (cut.has(i)) {
        unstagedMin += m;
        if (e.stage != null) refusedWindowMin += m;
        if (firstWhy == null) firstWhy = 'the node refused the 5 min window: ' + cut.get(i);
        continue;
      }
      if (e.stage === 'wake') stageMin.Wake += m;
      else if (e.stage === 'rem') stageMin.REM += m;
      else if (e.stage === 'light' || e.stage === 'deep') stageMin.NREM += m;
      else {
        unstagedMin += m;
        if (firstWhy == null && e.reason) firstWhy = e.reason;
        continue;
      }
      staged++;
    }
    /* NO SCORED EPOCH, NO MINUTES (§∅, board #14651). The network can answer and refuse each epoch
       of the night. Three counts of 0 would then read as a measured night with no wake and no
       sleep. So the minutes are absent, and the reason names the first refusal. */
    if (!staged) {
      return {
        stageMin: null,
        unstagedMin,
        refusedWindowMin,
        totSleep: null,
        reason: 'the stage network scored no epoch of this night' + (firstWhy ? ' (' + firstWhy + ')' : '')
      };
    }
    return { stageMin, unstagedMin, refusedWindowMin, totSleep: stageMin.REM + stageMin.NREM, reason: null };
  }

  /* THE 5 min SERIES, MADE FROM THE 30 s ANSWER (`ECG_STAGE_GRID_RULE`). The stage events, the motion
     consensus and the readers of `sleepStages` join on the 5 min epoch grid, so the node keeps one
     series on that grid. §∅: an epoch with no stage carries `stageReason`. */
  function stagesOnEpochGrid(ans, epochs) {
    const per = Math.round(ECG_STAGE_GRID_S / ans.epochSec);
    return epochs.map((e) => {
      const i0 = Math.max(0, Math.round((e.tMin * 60) / ans.epochSec));
      const count = {};
      const first = {};
      const why = {};
      let scored = 0;
      let seen = 0;
      for (let i = i0; i < i0 + per && i < ans.epochs.length; i++) {
        const x = ans.epochs[i];
        seen++;
        if (x.stage == null || !STAGE_CLASS[x.stage]) {
          const k = x.reason || 'unstated';
          why[k] = (why[k] || 0) + 1; // absence-ok: a tally of refusal reasons, a counter starts at zero
          continue;
        }
        scored++;
        count[x.stage] = (count[x.stage] || 0) + 1; // absence-ok: a tally of epochs per stage, a counter starts at zero
        if (first[x.stage] == null) first[x.stage] = i;
      }
      let best = null;
      if (scored > 0 && scored * 2 >= per) {
        for (const k of Object.keys(count)) {
          if (best == null || count[k] > count[best] || (count[k] === count[best] && first[k] < first[best])) best = k;
        }
      }
      const stage = best == null ? null : STAGE_CLASS[best];
      const o = { tMin: e.tMin, stage, y: stage == null ? null : STAGE_Y[stage] };
      if (stage == null) {
        let top = null;
        for (const k of Object.keys(why)) if (top == null || why[k] > why[top]) top = k;
        o.stageReason = top || (seen ? 'fewer than half of the network epochs are scored' : 'the network holds no epoch here');
      }
      return o;
    });
  }

  /* ── THE CHEST EFFORT SERIES, FROM THE STRAP'S OWN ACCELEROMETER ────────────────────────────────
     The stage formula's `resp.` block wants an effort-like series at 8 samples a second or more. The
     fit read sleep-lab breathing belts; the H10 carries a 3-axis accelerometer against the chest, and
     the same chest movement rides on it. This function is the lab's own projection, reproduced step
     for step, because the formula was fitted on series this projection made and a different
     projection is a different input (`ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` §2).

     THREE STEPS, IN THIS ORDER. The samples go into bins of 1/25 s. Each axis then keeps a breathing
     band: a 0.5 s running mean minus a 10 s running mean. The axis with the most power in that band
     carries the breathing, and it is the series.

     §∅ — A BIN WITH NO SAMPLE IS NaN, AND IT STAYS NaN. Zero is a legal accelerometer reading on a
     resting axis, so a zero-filled bin is a fabricated sample that the band-pass would smear across
     20 s of its neighbours. The running means skip an absent bin and divide by what they actually
     summed; a window with nothing in it answers NaN.

     IT REFUSES RATHER THAN RETURNS AN EMPTY SERIES. No accelerometer, no stated rate, or fewer than
     one band-window of samples is an ABSENT effort series, and the formula scores the night without
     the block. A zero-length series would read as a measured flat chest. */
  const STRAP_EFFORT_FS = 25;
  const STRAP_EFFORT_HI_S = 0.5;
  const STRAP_EFFORT_LO_S = 10;

  /* A centred running mean that SKIPS absent samples. `w` is the full window in samples; the mean
     divides by the count it actually summed, and answers NaN when that count is 0.

     ⚠️ THE WINDOW IS SEEDED, AND THAT IS §∅ AND NOT A STYLE CHOICE. The lab's own accumulator adds
     index `i + h` and drops index `i - h - 1` on every step, and it never seeds `[0, h]` — so it
     DROPS samples it never added. `q` then runs permanently below the window's real count, and once
     a window holds nothing at all `q` is NEGATIVE rather than 0: the guard `q ? s / q : NaN` reads a
     negative count as truthy and answers a finite number over absent input.

     MEASURED, on the synthetic night of this change's own test group: a 40 s hole in a 25 Hz stream
     left the band reading 0.5818 at the middle of the hole, where no bin was observed at all. That
     is a manufactured sample of exactly the kind §∅ forbids, and a band-pass then smears it across
     20 s of its neighbours. This version seeds `[0, h]` and steps `add = i + h + 1`, `drop = i - h`,
     so the window is the true `[i - h, i + h]`, `q` is its real count, and a window with nothing in
     it answers NaN. Reported to @finch and @kestrel on the board: the lab's effort series carries
     the drift, and this node's does not. */
  function _runMeanSkipping(x, w) {
    const out = new Float64Array(x.length);
    const h = Math.floor(w / 2);
    let s = 0,
      q = 0;
    for (let i = 0; i <= h && i < x.length; i++) {
      if (Number.isFinite(x[i])) {
        s += x[i];
        q++;
      }
    }
    for (let i = 0; i < x.length; i++) {
      out[i] = q > 0 ? s / q : NaN;
      const add = i + h + 1,
        drop = i - h;
      if (add < x.length && Number.isFinite(x[add])) {
        s += x[add];
        q++;
      }
      if (drop >= 0 && Number.isFinite(x[drop])) {
        s -= x[drop];
        q--;
      }
    }
    return out;
  }

  function strapEffort(deviceACC, accFs) {
    if (!deviceACC || !deviceACC.length) return null;
    const t0 = deviceACC[0] && deviceACC[0].tsMs != null && isFinite(deviceACC[0].tsMs) ? +deviceACC[0].tsMs : null;
    const tN = deviceACC[deviceACC.length - 1];
    const tEnd = tN && tN.tsMs != null && isFinite(tN.tsMs) ? +tN.tsMs : null;
    /* THE BIN AXIS IS THE STAMP AXIS, NOT THE SAMPLE INDEX. A dropout in the accelerometer stream
       leaves the index axis short and every later bin early; the stamps place each sample where it
       actually sat, and a hole becomes the absent bins it really is. Without stamps there is no axis
       and therefore no series. */
    if (t0 == null || tEnd == null || !(tEnd > t0)) return null;
    const binMs = 1000 / STRAP_EFFORT_FS;
    const L = Math.floor((tEnd - t0) / binMs) + 1;
    if (!(L > 0) || L > 1e7) return null;
    const sum = [new Float64Array(L), new Float64Array(L), new Float64Array(L)];
    const cnt = new Int32Array(L);
    for (let i = 0; i < deviceACC.length; i++) {
      const a = deviceACC[i];
      if (!a || a.tsMs == null || !isFinite(a.tsMs)) continue;
      if (!(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z))) continue;
      const b = Math.floor((+a.tsMs - t0) / binMs);
      if (b < 0 || b >= L) continue;
      sum[0][b] += +a.x;
      sum[1][b] += +a.y;
      sum[2][b] += +a.z;
      cnt[b]++;
    }
    const wLo = Math.round(STRAP_EFFORT_FS * STRAP_EFFORT_LO_S);
    if (L < wLo) return null;
    let nFilled = 0;
    for (let b = 0; b < L; b++) if (cnt[b]) nFilled++;
    if (nFilled < wLo) return null;
    const band = [];
    const power = [];
    for (let k = 0; k < 3; k++) {
      const x = new Float64Array(L);
      for (let b = 0; b < L; b++) x[b] = cnt[b] ? sum[k][b] / cnt[b] : NaN;
      const lo = _runMeanSkipping(x, wLo),
        hi = _runMeanSkipping(x, Math.round(STRAP_EFFORT_FS * STRAP_EFFORT_HI_S));
      const bp = new Float64Array(L);
      let s = 0,
        q = 0;
      for (let b = 0; b < L; b++) {
        bp[b] = hi[b] - lo[b];
        if (Number.isFinite(bp[b])) {
          s += bp[b] * bp[b];
          q++;
        }
      }
      band.push(bp);
      power.push(q ? s / q : 0);
    }
    let kBest = 0;
    for (let k = 1; k < 3; k++) if (power[k] > power[kBest]) kBest = k;
    /* A BAND WITH NO POWER AT ALL IS NOT A BREATHING SERIES. Every axis flat across the night means
       the projection measured nothing, and the honest answer is the absent block. */
    if (!(power[kBest] > 0)) return null;
    return {
      fs: STRAP_EFFORT_FS,
      data: band[kBest],
      axis: ['x', 'y', 'z'][kBest],
      bins: L,
      binsMeasured: nFilled,
      t0Ms: t0
    };
  }

  /* ── THE REFUSAL POLICY OF THE STAGE NETWORK ────────────────────────────────────────────────────
     The built-in stage network (`ecgdex-stager.js`) is this node's stage answer, and this node rules
     when one of its epochs names no stage.

     §∅ — THE REFUSAL POLICY IS THE NODE'S, not the engine's: @kestrel ruled the two thresholds for
     this node (board #10180), and `tests/vectors/ecgdex-stage-model.json` holds the same numbers,
     so the test reads the ruling and not a retyped copy of it.

     The fitted formula that this policy first served left this node on 2026-12-10
     (`briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md`, unit KL-4c-1). No formula path is parked here. */
  const ECG_STAGE_EPOCH_S = 30;
  const ECG_STAGE_POLICY = {
    /* Half or more of the 155 `ecg.` columns unmeasured and the epoch names no stage. */
    epoch: { prefix: 'ecg.', threshold: 0.5, reason: 'ecg-unmeasured' },
    /* A night with no beat block at all names the night. An ABSENT EFFORT BLOCK IS NOT HERE ON
       PURPOSE: that is a device without the signal, and the network reads the beat block alone. */
    night: [{ prefix: 'ecg.', reason: 'no-beat-block' }]
  };

  // ════════════════════════════════════════════════════════════════════════
  //  GANGLIOR EVENTS — emit canonical bus events.
  //  conf = EVENT LIKELIHOOD (scaled to CVHR surge magnitude); sqi = local signal
  //  quality, emitted SEPARATELY so the fusion layer can weight likelihood by
  //  quality instead of conflating the two (R7). Older consumers that read only
  //  `conf` still get a sensible, severity-bearing number.
  // ════════════════════════════════════════════════════════════════════════
  function gangliorEvents(cvhr, stages, t0Ms, sqi, times, epochPos, movementSecs) {
    const events = [];
    // Clock Contract §2.6: a missing anchor must be VISIBLE (null), never fabricated.
    // No t0 → emit t:null / tMs:null (date-unknown) so the export's startEpochMs:null and
    // the events agree; deterministic (two exports of the same stampless file match).
    const hasT0 = t0Ms != null;
    const clock = (sec) => {
      if (!hasT0) return null;
      const d = new Date(t0Ms + sec * 1000);
      const _p = (x) => String(x).padStart(2, '0');
      return _p(d.getUTCHours()) + ':' + _p(d.getUTCMinutes()) + ':' + _p(d.getUTCSeconds());
    };
    // absolute floating wall-clock ms per event (Clock Contract §6 "new emitters SHOULD write tMs"); null when stampless.
    const tmsAt = (sec) => (hasT0 ? t0Ms + Math.round(sec * 1000) : null);
    // body position at a given second: the covering 5-min epoch's posture (companion ACC).
    // null when no ACC was loaded, so consumers can distinguish 'no data' from 'unknown posture'.
    const posEntryAt = (sec) => {
      if (!epochPos || !epochPos.length) return null;
      const m = sec / 60;
      let best = null,
        bd = Infinity;
      for (const p of epochPos) {
        const d = Math.abs(p.tMin + 2.5 - m);
        if (m >= p.tMin && m < p.tMin + 5) {
          return p;
        }
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      return best;
    };
    const posAt = (sec) => {
      const p = posEntryAt(sec);
      return p ? p.position : null;
    };
    // the token the epoch refused under, or null when the posture is a measurement.
    const posReasonAt = (sec) => {
      const p = posEntryAt(sec);
      return p && p.reason ? p.reason : null;
    };
    // local SQI near a time
    const sqiAt = (sec) => {
      // nearest beat
      let best = 0;
      for (let k = 0; k < times.length; k++) {
        if (Math.abs(times[k] - sec) < Math.abs(times[best] - sec)) best = k;
      }
      // average SQI of a 10 s window
      let a = 0,
        c = 0;
      for (let k = 0; k < times.length; k++) {
        if (Math.abs(times[k] - sec) < 5) {
          a += sqi[k];
          c++;
        }
      }
      /* §∅ — NO BEAT IN THE WINDOW MEANS NO QUALITY WAS MEASURED THERE, AND 0.5 IS NOT A
         MEASUREMENT. This line read `sqi[best] || 0.5`, which fires exactly when the nearest beat
         scored ZERO — the all-artifact score — so the worse the nearby measurement, the BETTER the
         score published beside the event. A CVHR event can be stamped where no beat lands within
         ±5 s (the hole edge and the 1 Hz resample both reach past a dropout), and fusion tapers an
         event's evidence by this number (`integrator-dsp.js` `effConf`), so a fabricated mid-scale
         0.5 claimed half-trust on a second nothing was measured in. A measured 0 is reported as 0;
         a record with NO beats at all refuses with null, which is the shape this function already
         publishes on `stage_*` and `movement_onset` and which `effConf` reads as quality-neutral. */
      if (!times.length) return null;
      return c ? a / c : sqi && sqi[best] != null && isFinite(sqi[best]) ? sqi[best] : null;
    };
    // CVHR surge magnitude → likelihood. Amplitudes run ~6–22 bpm; map monotonically
    // into 0.45–0.95 so a strong cyclic surge scores higher than a weak one. SQI no
    // longer leaks into conf — it rides alongside as its own field.
    /* ── WHICH INSTANT THIS STAMPS (POOLED-CLOCK-FIT-FOLLOWUPS §6.2) ────────────────────────────
       `t`/`tMs` are the **bradycardia TROUGH** — the local minimum of the HR residual that OPENS a
       cyclic-variation cycle. The tachycardic rebound this event is named for occurs `periodSec`
       LATER, at the residual maximum; `detectCVHR` finds both (`s` and `pkAt`) and stamps `s`.

       That is the right convention — the bradycardia is the diagnostic feature of CVHR, and moving
       the stamp now would change a published event's `t` for every consumer. But nothing said so,
       and the cost of that silence was measured: `autonomic_surge → movement_onset` came out
       BIMODAL at +10 s / −20 s with a hole at simultaneity (10 of 992 deltas within ±5 s, 1.0 %),
       which POOLED-CLOCK-FIT-FOLLOWUPS §1 could not explain after rejecting three hypotheses.
       Re-measuring against trough+`periodSec` collapses it to ONE mode with 330 of 915 inside ±5 s
       (36.1 %) — a 36× improvement. The structure was the fiducial, not physiology.

       `periodSec` was always exported, so the information was technically present; what was missing
       was any statement of what the stamp meant. `peakTMs` now publishes the rebound instant
       directly, as a NEW meta field so no existing consumer changes: use `tMs` for the cycle's
       start and `peakTMs` for the autonomic surge itself, and say which one a latency is measured
       against. */
    for (const ev of cvhr.events) {
      const _posWhy = posReasonAt(ev.sec);
      /* Read ONCE, so the published number and its absence agree by construction: `+null.toFixed(2)`
         throws, and a second read could not see a different answer. */
      const _evSqi = sqiAt(ev.sec);
      events.push({
        t: clock(ev.sec),
        tMs: tmsAt(ev.sec),
        impulse: 'autonomic_surge',
        node: 'ECGDex',
        _sec: ev.sec, // internal: enables late-ACC position re-stamp (stripped on export)
        conf: surgeConf(ev.ampBpm),
        sqi: _evSqi == null ? null : +_evSqi.toFixed(2),
        meta: {
          ampBpm: ev.ampBpm,
          periodSec: ev.periodSec,
          // The tachycardic rebound — the instant the event's NAME refers to. `tMs` is the trough
          // that opens the cycle; see the block above for why they are not the same and why that
          // silently bimodalised every cross-channel latency measured against this channel.
          peakTMs: ev.periodSec != null ? tmsAt(ev.sec + ev.periodSec) : null,
          position: posAt(ev.sec), // supine posture worsens OSA → fusion can weight osaConf/AHI
          // present only on a refusal, as the node writes bandReason: a fusion weighting posture by
          // 'unknown' can now tell a refused window from one scored and matched to no class.
          ...(_posWhy ? { positionReason: _posWhy } : {}),
          osaLabel: null,
          osaConf: null, // reserved: Almarshad 2026 transformer (Phase 2)
          deltaSBP: null
        }
      }); // reserved: BioZDex fusion
    }
    // sleep stage transitions as lower-priority events (model confidence, quality-neutral)
    let prev = null;
    for (const s of stages) {
      /* A REFUSAL IS NOT A TRANSITION. `'stage_' + null.toLowerCase()` throws, and moving `prev` to
         null would make the next measured epoch emit a transition into the stage it was already in.
         Skipping without moving `prev` means Light · refused · Light emits nothing, and
         Light · refused · Wake emits the one transition that did happen. The per-epoch absence
         travels on the export's `stage: null` + `stageReason`, which is where a consumer reads it —
         an invented `stage_unknown` impulse would add a vocabulary no consumer knows. */
      if (s.stage == null) continue;
      if (s.stage !== prev) {
        /* `_sec` gives a stampless file an order to sort on (API sweep F041); the export strips it. */
        events.push({ t: clock(s.tMin * 60), tMs: tmsAt(s.tMin * 60), impulse: 'stage_' + s.stage.toLowerCase(), node: 'ECGDex', _sec: s.tMin * 60, conf: 0.7, sqi: null, meta: {} });
        prev = s.stage;
      }
    }
    // stable order: by relative seconds when stampless (t is null), else by clock string.
    /* movement_onset — the chest-ACC arousal fiducial (see accExtras). Emitted here so it rides the
       same chronological sort as every other impulse: the export contract is ordered, and appending a
       whole kind after the sort is exactly how a block once landed out of order. */
    if (movementSecs && movementSecs.length) {
      for (const sec of movementSecs)
        events.push({
          t: clock(sec),
          tMs: tmsAt(sec),
          impulse: 'movement_onset',
          node: 'ECGDex',
          _sec: sec,
          conf: 0.6,
          sqi: null,
          meta: { streams: ['acc'], site: 'chest' }
        });
    }
    /* API sweep F041 — a stampless file carries `t: null, tMs: null` on every event, and the old
       comparator answered 1 for every such pair, so it placed nothing. Each event now carries its
       relative second, and the sort reads it when no stamp exists. Equal keys answer 0, so the
       sort keeps emission order between them. */
    const _fin = (v) => typeof v === 'number' && isFinite(v);
    events.sort((a, b) => {
      if (_fin(a.tMs) && _fin(b.tMs)) return a.tMs - b.tMs;
      if (_fin(a._sec) && _fin(b._sec)) return a._sec - b._sec;
      const at = /** @type {any} */ (a.t),
        bt = /** @type {any} */ (b.t);
      return at === bt ? 0 : at == null ? 1 : bt == null ? -1 : at < bt ? -1 : 1;
    });
    return events;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ACTIVITY-GATED MODE CLASSIFIER  (AMBULATORY-MODE-BRIEF §1)
  //  The mode decision must consult the activity/gait/ACC evidence the node ALREADY
  //  computes — a high-motion daytime walk must NOT fall through a duration/time-of-day
  //  heuristic into "overnight" and unlock sleep-only analyses. Activity WINS: when
  //  sustained gait is present, the recording is `ambulatory` and the
  //  duration/time heuristic cannot override it. Low-activity records keep the existing
  //  overnight / nap / short-reading classes. Decision is recorded transparently in modeWhy.
  // ════════════════════════════════════════════════════════════════════════
  function classifyMode(durSec, t0Ms, accEx, longRec, fileSpanSec, edgesCut) {
    const durMin = durSec == null ? null : durSec / 60;
    const _p = (x) => String(x).padStart(2, '0');
    let clockStr = '—';
    // floating wall-clock → read with UTC getters (Clock Contract §5) so time-of-day is
    // viewer-timezone-independent.
    if (t0Ms != null) {
      const d = new Date(t0Ms);
      clockStr = _p(d.getUTCHours()) + ':' + _p(d.getUTCMinutes());
    }

    /* ── THE FILE'S OWN LENGTH IN THE MODE SENTENCE (Tern batch 121 A1) ───────────────────────────
       `durSec` arrives as the beat-covered seconds, so a 3-h record whose first 2 h carry no beat
       reached here as 60 min and the label read "😴 Nap". Measured on two plants of a 3-h control:
       a 2-h head plant published 59 min and a nap, and a 2-h tail plant published 60 min and a nap.
       The sentence names the file now. The mode still grades on the usable signal, because a label
       is not a licence to analyse one hour as three.
       LAST and optional: a caller that passes nothing gets today's bytes. Same cut as `analyze`,
       stated before the data — 1 min AND 5 % of the file. */
    const _fileMin = typeof fileSpanSec === 'number' && fileSpanSec > 0 ? fileSpanSec / 60 : null;
    const _edgeMin = _fileMin != null && durMin != null ? _fileMin - durMin : null;
    const _fileWhy =
      _edgeMin != null && _fileMin != null && _edgeMin >= 1 && _edgeMin / _fileMin >= 0.05 ? ' — inside a ' + Math.round(_fileMin) + '-min file' + (edgesCut ? ' (cut edges left out)' : '') : '';

    // ── activity evidence (all from ACC the node already computes) ──
    /* ∅ ABSENCE IS NULL. `accEx` is null whenever the record carried no usable ACC stream
       (line 3264 — no `deviceACC`, no `accFs`, or under 30 s of it). The four initializers below
       then stood, `Math.max` over them is 0, and the node published `activityScore: 0.00` — "I
       measured no activity" — over a channel it never held. A 0 is a LEGAL score, because a still
       sleeper with a working ACC reads 0 too, so the consumer cannot tell the two apart. The same
       absence also made `ambulatory: false` a conclusion with no evidence behind it. Both refuse
       now, and every gate downstream keeps today's branch, because null is falsy where false was. */
    const accPresent = !!accEx;
    let steps = accPresent ? 0 : null,
      briskPct = accPresent ? 0 : null,
      cadencePresentPct = accPresent ? 0 : null,
      accWakePct = null;
    const gait = accEx && accEx.gait;
    if (gait && gait.walking) {
      steps = gait.totalSteps != null && isFinite(gait.totalSteps) ? gait.totalSteps : null;
      // Both shares divide by the minutes with no hole; with none of those they are unmeasured.
      const cadCov = (gait.cadEpochs || []).filter((c) => c.cadence != null);
      if (gait.cadEpochs && gait.cadEpochs.length && !cadCov.length) briskPct = cadencePresentPct = null;
      else if (gait.zonePct) briskPct = gait.zonePct.filter((z) => z.zone === 'Brisk walk' || z.zone === 'Vigorous').reduce((s, z) => s + z.pct, 0);
      if (cadCov.length) {
        const act = cadCov.filter((c) => c.cadence >= 20).length; // ≥20 steps/min epoch = ambulatory
        cadencePresentPct = Math.round((act / cadCov.length) * 100);
      }
    }
    const cons = accEx && accEx.consensus;
    if (cons && cons.voteRows && cons.voteRows.length) {
      const w = cons.voteRows.filter((v) => v.vote === 'Wake (motion)').length; // sleepStageConsensus ACC vote
      accWakePct = Math.round((w / cons.voteRows.length) * 100);
    }

    // sustained activity → ambulatory. The duration/time-of-day heuristic CANNOT override this.
    const sustainedGait = steps != null && cadencePresentPct != null && steps >= 500 && cadencePresentPct >= 30;
    /* A second leg called the record ambulatory from 75 % wake votes. It is gone (Tern #19855, row R2):
       the vote puts the median epoch at 0, so with a stage in each epoch under half of them can
       read wake. The wake share stays as a channel of the score and as evidence in `modeWhy`. */
    // Enough steps with no whole minute to divide by is an open question, not a `false`.
    const ambulatory = accPresent && !(steps != null && steps >= 500 && cadencePresentPct == null) ? sustainedGait : null;

    // auditable activity scalar 0..1 (any strong channel saturates it)
    const sStep = steps != null ? Math.min(1, steps / 2500) : null;
    const sBrisk = briskPct != null ? Math.min(1, briskPct / 20) : null;
    const sCad = cadencePresentPct != null ? Math.min(1, cadencePresentPct / 50) : null;
    const sWake = accWakePct != null ? Math.min(1, accWakePct / 85) : null;
    /* The score is the strongest channel that REPORTED, so one absent channel costs nothing and a
       record with no channel at all refuses with its own reason. */
    const _sMeasured = [sStep, sBrisk, sCad, sWake].filter((v) => v != null);
    const activityScore = _sMeasured.length ? +Math.max(..._sMeasured).toFixed(2) : null;
    const activityScoreReason = _sMeasured.length ? null : 'no usable accelerometer stream in the record — activity not measured';

    let mode, modeLabel, modeWhy, modeConf;
    /* `ambulatory` is true only when the ACC stream reported, and a reporting stream always leaves
       at least three measured channels in the score, so `activityScore` is never null in this arm.
       The explicit test states that rather than substituting a number for a refusal. */
    if (ambulatory && activityScore != null) {
      mode = 'ambulatory';
      modeLabel = '🚶 Ambulatory';
      const bits = [];
      if (steps) bits.push('gait ' + steps + ' steps' + (briskPct ? ', ' + briskPct + '% brisk' : ''));
      if (accWakePct != null) bits.push('ACC-wake ' + accWakePct + '%');
      modeWhy = 'ambulatory: ' + (bits.join('; ') || 'sustained motion') + ' — overnight veto';
      modeConf = Math.round(Math.max(0.7, activityScore) * 100);
    } else if (longRec && durMin != null) {
      mode = 'overnight';
      modeLabel = '🌙 Overnight';
      modeWhy = (durMin / 60).toFixed(1) + ' h from ' + clockStr + _fileWhy;
      modeConf = 90;
    } else if (durMin != null && durMin >= 20) {
      mode = 'nap';
      modeLabel = '😴 Nap';
      modeWhy = Math.round(durMin) + ' min from ' + clockStr + _fileWhy;
      modeConf = 80;
    } else {
      mode = 'short-reading';
      modeLabel = '⏱ Short reading';
      modeWhy = durMin == null ? 'duration unmeasured — the beat series spans no time' : Math.round(durMin) + ' min reading' + _fileWhy;
      modeConf = 80;
    }
    return {
      mode,
      modeLabel,
      modeWhy,
      modeConf,
      ambulatory,
      accPresent,
      activityScore,
      activityScoreReason,
      suppressReason: 'high-activity / ambulatory',
      activity: { steps, briskPct, cadencePresentPct, accWakePct }
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  FULL PIPELINE — orchestrates everything from an Int16 ECG buffer.
  //  onProgress(pct,msg) optional.
  // ════════════════════════════════════════════════════════════════════════
  /* ── THE UNIT OF EVERY UNIT-BEARING FIELD `analyze()` RETURNS, declared once.
     Residue `2026-09-12-ecgdsp-analyze-mixes-seconds-and-ms`. `analyze` returns SECONDS and
     MILLISECONDS on the same object and none of the five array fields carries its unit in its name,
     while every scalar beside them does (`durSec`, `durMin`, `spanMin`, `gapMin`, `artifactSec`).
     A consumer comparing `times` to a ms timebase is off by 1000x, and the error is invisible to the
     assertion shape people actually write: #2413's own end-to-end selftest shipped that exact bug and
     PASSED, because it asserted only that both beat trains were non-empty.

     ⚠️ A DECLARED UNIT THAT IS WRONG IS WORSE THAN NO UNIT, so this map holds only fields whose unit
     the gate PROVES from the data — `nn` against the difference of consecutive `tt`, `times` against
     `refIdx / fs`. `corrected`, `nnCorrected` and `nnConf` are deliberately ABSENT: the first two are
     per-beat masks and the third is a [0.5, 1] confidence, none of them a physical quantity. Reading
     this map is not a substitute for reading them.

     The names `times`/`tt`/`nn`/`peaks`/`refIdx` are the published return shape and a consumer
     contract, so they are NOT renamed (CLAUDE.md §📦 back-compat). The unit-suffixed aliases below
     are additive and share the same array reference — no copy, no second source of truth. */
  const ANALYZE_UNITS = Object.freeze({
    times: 's',
    tt: 's',
    nn: 'ms',
    peaks: 'sampleIndex',
    refIdx: 'sampleIndexFractional'
  });

  /* SD2 below half the published 0.01 ms step is a zero at the precision this node publishes. */
  const ECG_SD2_MIN_MS = 0.005;
  /* One band as a share of HF + LF, in percent. Null when a band is absent or the two hold no power. */
  function nuOf(band, other) {
    if (band == null || other == null || !(band + other > 0)) return null;
    return +((band / (band + other)) * 100).toFixed(1);
  }

  /* ── THE EDGE-SETTLE FLOOR (EDGE-SETTLE-FLOOR-2026-10-18, items 2 and 3) ─────────────────────────
     The electrode needs time to settle, so a metric reads `t0 + start floor` to `end − end floor`.

     THE SAMPLES ARE CUT AND THE CLOCK IS NOT. `t0Ms` stays the first valid sample and every beat time
     stays seconds from it, because each consumer rebuilds a beat as `startEpochMs + tSec`. The cut
     runs before the band-pass, so an artefact inside the floor cannot reach a filter, a detector
     threshold or a rail histogram.

     AN OPT-IN ROAD. The app and `compute` call `analyzeSettled`. A tool that scores `analyze` against
     a reference annotation, or over another recorder, has no measured floor and keeps the whole record.

     Returns null when the record states no rate or no samples. `applied: false` carries its reason. */
  function settlePlan(rec) {
    const ES = typeof DexKernel !== 'undefined' && DexKernel.EDGE_SETTLE ? DexKernel.EDGE_SETTLE : null;
    if (!ES || !rec || !rec.int16 || !rec.int16.length || !(rec.fs > 0)) return null;
    const n = rec.int16.length,
      fs = rec.fs,
      F = ES.ecg;
    const dev = typeof rec.devMsAt === 'function' && rec.devMsAt(0) != null ? rec.devMsAt : null;
    const gaps = (rec.gaps || []).slice().sort((x, y) => x.idx - y.idx);
    const secAt = (i) => {
      const d = dev ? dev(i) : null;
      if (d != null && isFinite(d)) return d / 1000;
      let dead = 0;
      for (const g of gaps) {
        if (g.idx > i) break;
        dead += Math.max(0, g.ms - 1000 / fs) / 1000;
      }
      return i / fs + dead;
    };
    const endSec = secAt(n - 1) + 1 / fs,
      from = F.startSec,
      to = endSec - F.endSec;
    const base = { sensor: F.sensor, startFloorSec: F.startSec, endFloorSec: F.endSec };
    if (!(to - from >= ES.MIN_SPAN_SEC)) return Object.assign(base, { applied: false, reason: 'recording-shorter-than-floors', startSec: 0, endSec, a: 0, b: n, baseSec: 0 });
    const firstAt = (sec) => {
      let lo = 0,
        hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (secAt(mid) < sec) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const a = firstAt(from),
      b = firstAt(to);
    return Object.assign(base, { applied: true, reason: null, recordedDurSec: rec.durSec, startSec: from, endSec: to, a, b, baseSec: secAt(a) });
  }

  function _settleSlice(rec, p) {
    const a = p.a,
      b = p.b;
    const shifted = (list) => (Array.isArray(list) ? list.filter((g) => g && g.idx > a && g.idx < b).map((g) => Object.assign({}, g, { idx: g.idx - a })) : list);
    const spans = Array.isArray(rec.blankingSpans)
      ? rec.blankingSpans.map((s) => Object.assign({}, s, { first: Math.max(s.first, a) - a, n: Math.min(s.first + s.n, b) - Math.max(s.first, a) })).filter((s) => s.n > 0)
      : rec.blankingSpans;
    return Object.assign({}, rec, {
      int16: rec.int16.subarray ? rec.int16.subarray(a, b) : rec.int16.slice(a, b),
      durSec: (b - a) / rec.fs,
      gaps: shifted(rec.gaps),
      clockResyncs: shifted(rec.clockResyncs),
      blankingSpans: spans,
      devMsAt: typeof rec.devMsAt === 'function' ? (i) => rec.devMsAt(i + a) : rec.devMsAt,
      tMsAt: typeof rec.tMsAt === 'function' ? (i) => rec.tMsAt(i + a) : rec.tMsAt,
      indexBaseSec: p.baseSec,
      settleEdgeMs: typeof rec.tMsAt === 'function' ? { startMs: rec.tMsAt(0), fromMs: rec.tMsAt(a), toMs: rec.tMsAt(b - 1), endMs: rec.tMsAt(rec.int16.length - 1) } : null
    });
  }

  /* THE 5-MIN GRID OPENS WHERE THE COMPUTE OPENS (§4.2). A node on its own opens it at its start floor.
     A fusion run hands over one window for every leg (`{ startMs, endMs }`, floating ms), and the grid
     then opens at that common start, whatever this recorder's own start was. */
  function _settleGrid(rec, p, win) {
    if (win && Number.isFinite(win.startMs) && rec.t0Ms != null)
      return { startSec: (win.startMs - rec.t0Ms) / 1000, endSec: Number.isFinite(win.endMs) ? (win.endMs - rec.t0Ms) / 1000 : null, source: 'common-window' };
    return { startSec: p && p.applied ? p.startSec : 0, endSec: null, source: 'own-start' };
  }

  function analyzeSettled(rec, onProgress, win) {
    const p = settlePlan(rec);
    const epochGrid = _settleGrid(rec, p, win);
    if (!p || !p.applied) {
      const whole = analyze(Object.assign({}, rec, { epochGrid }), onProgress);
      whole.settle = p;
      whole.epochGrid = epochGrid;
      return whole;
    }
    const r = analyze(Object.assign(_settleSlice(rec, p), { epochGrid }), onProgress);
    r.epochGrid = epochGrid;
    /* Back onto the record's own sample index: the scope draws the raw trace, and the trace the floor
       left out stays visible beside the beats that were scored. */
    const up = (list) => list.map((v) => v + p.a);
    r.int16 = rec.int16;
    const bp = new /** @type {any} */ (r.bp).constructor(rec.int16.length);
    bp.set(r.bp, p.a);
    r.bp = bp;
    r.peaks = up(r.peaks);
    r.refIdx = up(r.refIdx);
    /* What the page reads later against the whole trace: the joins and the second beat list for Klopytat, and the start of each episode. */
    if (r.morph && r.morph.joins) r.morph.joins = up(r.morph.joins);
    if (r.morph && r.morph.oppositeIdx) r.morph.oppositeIdx = up(r.morph.oppositeIdx); // null stays null: the direction is clear
    if (r.morph && r.morph.af && r.morph.af.episodes) r.morph.af.episodes = r.morph.af.episodes.map((e) => ({ ...e, startSample: e.startSample + p.a }));
    r.peaksIdx = r.peaks;
    r.refIdxFrac = r.refIdx;
    r.flatSpans = r.flatSpans.map((s) => ({ t0: +(s.t0 + p.a / rec.fs).toFixed(3), t1: +(s.t1 + p.a / rec.fs).toFixed(3) }));
    /* Facts about the FILE, not about the computed span, so they come from the whole record. */
    r.coverage = ecgCoverage(rec);
    if (r.clockResyncs !== undefined) r.clockResyncs = rec.clockResyncs;
    if (r.gaps !== undefined) r.gaps = rec.gaps;
    if (r.blankingSpans !== undefined) r.blankingSpans = rec.blankingSpans;
    r.settle = p;
    return r;
  }

  /* The second, from `t0Ms`, on which the beat axis of a result ends: the last beat. `durSec` is ACTIVE
     seconds, so a hole of 1 h ended the axis 1 h early, and every motion reader stopped there. The active
     seconds stay the answer only for a result that holds no beat time. */
  function _axisEnd(times, durSec, baseSec) {
    const last = times && times.length ? times[times.length - 1] : null;
    if (last != null && isFinite(last) && last > 0) return +last;
    return durSec == null ? null : durSec + baseSec;
  }
  function axisEndSec(r) {
    return _axisEnd(r.times, r.durSec, r.settle && r.settle.applied ? r.settle.baseSec : 0);
  }

  /* The export side of item 3: where the compute started and stopped, and the floor that set it. */
  /** @param {any} r @returns {any} */
  function settleExportKeys(r) {
    const p = r && r.settle;
    if (!p) return {};
    const at = (sec) => (r.t0Ms != null ? Math.round(r.t0Ms + sec * 1000) : null);
    return {
      computeStartMs: at(p.startSec),
      computeEndMs: at(p.endSec),
      edgeSettle: { applied: p.applied, reason: p.reason, sensor: p.sensor, startFloorSec: p.startFloorSec, endFloorSec: p.endFloorSec },
      epochGridStartMs: r.epochGrid ? at(r.epochGrid.startSec) : null,
      epochGridSource: r.epochGrid ? r.epochGrid.source : null
    };
  }

  /* The floating ms at which an epoch opens. EXACT: `tMin` is rounded for display, and a fusion that
     rebuilds the instant from it can put one leg on the other side of a rounding boundary. */
  /** @param {any} r @param {any} e @returns {number|null} */
  function ecgEpochMs(r, e) {
    return r.t0Ms != null && Number.isFinite(e.startSec) ? Math.round(r.t0Ms + e.startSec * 1000) : null;
  }

  function analyze(rec, onProgress) {
    const prog = onProgress || (() => {});
    const { int16, fs } = rec;
    /* The record's second at which `int16[0]` stands. An uncut record opens at its own second 0. */
    const _axisBaseSec = rec.indexBaseSec > 0 ? rec.indexBaseSec : 0;
    prog(8, 'Band-passing 5–15 Hz…');
    const { bp, peaks, wave: mainWave, samples: oriented } = detectOriented(int16, fs);
    prog(20, 'Pan-Tompkins R-peak detection…');
    if (peaks.length < 12) throw new Error('Too few R-peaks detected — signal may be flat or not ECG.');
    const peaksB = detectPeaksB(bp, fs);
    prog(34, 'Sub-sample peak refinement…');
    const { times, refIdx } = refinePeaks(bp, peaks, fs, oriented);
    /* ── THE BEAT CLOCK RIDES THE DEVICE COUNTER WHERE THERE IS ONE ─────────────────────────────────
       `refinePeaks` returns `idx / fs`: one mean rate spent as a position. The file's own ns counter
       records where each sample actually sat, and `parseECG` now exposes it as `devMsAt` (see the
       block at its definition). Measured over the 8 largest H10 nights, the index axis diverges from
       the counter by 0.56-2.62 s (median ~1.05 s), on gapless nights as much as gappy ones — so it is
       crystal drift, not dropout accounting, and it is the input that made `fitClockDrift` certify a
       -137 ppm "inter-device drift" that neither device exhibits.

       ⚠️ AND THE DEAD-TIME FOLD BELOW IS THEN A DOUBLE COUNT. The counter spans a dropout by itself —
       7042-17875 nominal steps across the five holes of 2026-08-25 — so folding `deadSec` on top adds
       the night's 398 s twice. The fold is therefore the ELSE branch, not an unconditional step: it
       exists to make the INDEX axis span a hole, and the counter needs no such help. */
    const _devMsAt = typeof rec.devMsAt === 'function' ? rec.devMsAt : null;
    let beatAxis = 'index';
    if (_devMsAt && _devMsAt(0) != null) {
      let ok = true;
      for (let k = 0; k < times.length; k++) {
        const d = _devMsAt(refIdx[k]);
        if (d == null || !isFinite(d)) {
          ok = false;
          break;
        }
        times[k] = d / 1000;
      }
      // A partial rewrite would leave half the series on each axis — the worst of both. All or none.
      if (ok) beatAxis = 'device-counter';
      else for (let k = 0; k < times.length; k++) times[k] = refIdx[k] / fs;
    }
    // DEEP-AUDIT-II §4.2 (#6): fold raw-sample gaps (dropped ECG samples, carried on rec.gaps from the
    // parse) into the beat clock. Beat time is sample-index/fs, which silently UNDER-counts wall-clock
    // across a dropout — so a gappy record would read ~100 % coverage with every later beat time-shifted
    // early. Adding each gap's excess dead-time (Δ − one nominal step) to every beat after it makes the
    // inter-beat interval span the gap, so the existing gap-aware coverage + NN gate see it. A monotonic
    // single pass (peaks are index-ordered). INERT when rec.gaps is empty — the clean-recording,
    // synthetic, and committed-fixture path is byte-identical.
    /* A record cut at its edges (`_settleSlice`) starts its index at the cut, and its clock does not. */
    if (beatAxis === 'index' && rec.indexBaseSec > 0) for (let k = 0; k < times.length; k++) times[k] += rec.indexBaseSec;
    if (beatAxis === 'index' && rec.gaps && rec.gaps.length) {
      const step = 1000 / fs;
      const g = rec.gaps.slice().sort((a, b) => a.idx - b.idx);
      let gi = 0,
        deadSec = 0;
      for (let k = 0; k < times.length; k++) {
        while (gi < g.length && g[gi].idx <= refIdx[k]) {
          deadSec += Math.max(0, g[gi].ms - step) / 1000;
          gi++;
        }
        times[k] += deadSec;
      }
    }
    prog(46, 'Per-beat signal-quality scoring…');
    const { sqi, sqiType, rr, terms: sqiTerms, matchB, ecgRail, flatSpans } = computeSQI(int16, fs, peaks, times, peaksB);
    prog(56, 'Gating + NN interpolation…');
    const nnRes = buildNN(times, rr, sqi);
    const _hrvConf = hrvConfidence(nnRes.analyzablePct, nnRes.correctionRate);
    // TCH-FUSED-ROBUST-HAT: exclude SUSTAINED-artifact windows the per-beat gate misses (a burst of
    // spurious detections passes SQI≥0.30 individually yet is collectively nonsense). beatConfidence
    // fires only where beat-density is an upper outlier AND SQI is depressed (both vs the record's own
    // median) → AF-safe (real fast rhythm keeps clean QRS ⇒ c≈1). c<0.5 = confirmed artifact ⇒ drop, so
    // it no longer inflates RMSSD/SDNN/epochs. Reported as artifactSec.
    /* ∅ The start travels as it was measured, absent included: `beatConfidence` marks an absent
       start on the map as `axis: 'device-offset'`, and a fabricated 0 here would hide that mark
       (residue 2026-11-26-ecgdex-beat-confidence-start-absent-reads-as-zero). The per-beat join
       below keeps the same base, so the keys still meet. */
    const _conf = beatConfidence(peaks, sqi, fs, rec.t0Ms);
    /* One trust value for each beat of the UNFILTERED series. The drop loop below and the beat types
       both read it, so the two steps can never disagree about one beat.
       ∅ The base MIRRORS the map's: `beatConfidence` falls back to 0 for an absent start too. */
    const _trust = beatTrust(
      Array.from(peaks, (p) => {
        const s = Math.floor(((rec.t0Ms || 0) + (p / fs) * 1000) / 1000);
        return _conf.has(s) ? _conf.get(s) : 1;
      }),
      nnRes.tt,
      matchB,
      nnRes.corrected,
      nnRes.spansGap
    );
    const nn = [],
      tt = [],
      /* Aligned with nn/tt BY CONSTRUCTION. `nnRes.corrected` is the UNFILTERED per-beat flag, and the
         loop below drops low-confidence beats — so exporting nnRes.corrected directly would hand a
         consumer a mask one length and a series another, silently mis-attributing every correction
         after the first drop. Pushed in the same pass instead. */
      nnCorr = [],
      /* Per-beat SQI, aligned with nn/tt the same way and for the same reason. TRIO-ARTIFACT-GATE §1:
         the node computed this and threw it away, so a consumer reading a 118 bpm epoch could not tell
         an artifact burst from a real tachycardia. Pushed in this pass rather than re-derived later —
         `peaks[i]`, `nnRes.nn[i]` and `sqi[i]` share an index only BEFORE the confidence filter below. */
      nnSqi = [],
      /* Per-beat FUSED-HAT CONFIDENCE, aligned with nn/tt the same way and for the same reason.
         `beatConfidence` is already computed here and already drives the c<0.5 drop below — the node
         then discarded the surviving beats' c, which is the one number `analysis-stats.js
         tchSigmasFused(hh, vv, oo, cH, cV, cO)` needs to weight this corner. Without it a consumer
         reading a committed export can only run the UNWEIGHTED hat, so the σ the papers publish
         (fused-weight) was not reproducible from the corpus. Surviving beats span [0.5, 1] by
         construction; a beat below that is not down-weighted, it is gone (and counted in artifactSec). */
      nnConf = [],
      /* §∅, aligned with nn/tt the same way: 1 where this interval straddles a dropout. Carried
         THROUGH the confidence filter rather than re-derived after it — `nnRes.spansGap` indexes the
         unfiltered series, and reading it at the filtered index is the frame error that shipped in
         PpgDex for a fortnight (#2333 → the kept-frame fix). Rebuilt here in the kept frame instead:
         a pair is a non-measurement if it straddled a gap OR if the filter removed a beat between its
         endpoints, since the survivors are then adjacent in the array and not in time. */
      nnSpansGap = [],
      /* sample index of each KEPT beat, same frame — the only way to place a clock seam (a SAMPLE
         index, `rec.clockResyncs[].idx`) on the beat axis after the filter has thinned it. */
      nnPeak = [],
      /* FRACTIONAL refined sample index of each KEPT beat, same frame (API-sweep triage row
         ecgdex-crc-refidx-frame). `refIdx` indexes the UNFILTERED peaks, and
         `cardiorespCoupling` reads its k-th entry as the sample of kept beat k, so it gets this twin. */
      nnRef = [],
      /* R AMPLITUDE of each KEPT beat, same frame: the band-passed trace AT the peak sample. The
         stage formula's `ecg.` block reads it as one of its 31 series, and the unit never matters,
         because every block column is scaled by the night's own median and quartile range
         (`ecgdex-stage-features.js`). Pushed in this pass for the frame reason the five fields above
         give: `bp` and `peaks` index the UNFILTERED series, so reading them at a filtered index is
         the same off-by-a-drop error. */
      nnAmp = [],
      /* ∅ F1 (Tern batch 255) — SLOT 0 HOLDS NO INTERVAL. `computeSQI` writes `rr[0] = rr[1] || 1000`
         because every per-beat term there needs a number at every beat, and the first beat has no
         predecessor: that number is a COPY of the next interval, or a 1000 ms literal when the record
         holds one beat. The copy reached `meanRR`, `sdnn`, `minRR` and `hr` as a second sample of
         `rr[1]`, and it reached rMSSD and pNN50 as a 0 ms successive difference, which is the most
         reassuring value in that range. The per-beat terms keep the number; this mask is how the
         interval statistics refuse it, and it stays OUT of `nnSpansGap` so the dropout census
         (`nSpansGap`) keeps counting dropouts alone. */
      nnNoInt = [],
      /* C5, same frame: 1 where the second detector did not find the beat, or `buildNN` marked its
         interval `rangeBad`. Read with `nnCorr` by the heart-rate line in `detectCVHR`. */
      nnNoTrust = [],
      /* Same frame: 1 where the confidence filter removed a beat between this beat and the one before.
         For the first kept beat: 1 where it removed each beat before it. */
      nnRemoved = [],
      /* Each dropout as `[from, to]` in seconds. It comes from the frame BEFORE the filter, because the
         filter often removes the first beat after a dropout, and the dropout then has no kept beat. */
      dropoutSpans = [];
    let _lastKept = -1;
    let artifactSec = 0,
      _pSec = null;
    for (let i = 0; i < nnRes.nn.length; i++) {
      /* ∅ The base MIRRORS the map's — see the note at `_trust` above. */
      const secAbs = Math.floor(((rec.t0Ms || 0) + (peaks[i] / fs) * 1000) / 1000);
      const c = _trust[i];
      if (i > 0 && nnRes.spansGap && nnRes.spansGap[i]) dropoutSpans.push([nnRes.tt[i - 1], nnRes.tt[i]]);
      // C6 — no beat for more than `GAP_S` at the start. A span leaves out its `from`, so -1 keeps second 0.
      if (i === 0 && nnRes.tt[0] > GAP_S) dropoutSpans.push([-1, nnRes.tt[0]]);
      if (c >= 0.5) {
        nn.push(nnRes.nn[i]);
        tt.push(nnRes.tt[i]);
        nnCorr.push(nnRes.corrected[i] ? 1 : 0);
        nnSqi.push(Number.isFinite(sqi[i]) ? sqi[i] : null);
        nnPeak.push(peaks[i]);
        nnRef.push(refIdx[i]);
        nnAmp.push(bp[peaks[i]]);
        nnConf.push(Number.isFinite(c) ? +c.toFixed(3) : 1);
        // straddled a dropout in the source frame, OR the filter dropped a beat between this one and
        // the previous survivor (first survivor has no predecessor, so its pair is vacuous)
        nnSpansGap.push(nn.length === 1 ? 0 : (nnRes.spansGap && nnRes.spansGap[i]) || i !== _lastKept + 1 ? 1 : 0);
        // ∅ F1 — only raw beat 0 carries the copied slot; a later first survivor carries a real elapsed time
        nnNoInt.push(i === 0 ? 1 : 0);
        nnNoTrust.push(!matchB[i] || nnRes.rangeBad[i] ? 1 : 0);
        nnRemoved.push(i !== _lastKept + 1 ? 1 : 0);
        _lastKept = i;
      } else if (secAbs !== _pSec) {
        artifactSec++;
        _pSec = secAbs;
      }
    }
    const N = nn.length;
    if (N < 12) throw new Error('Too few clean R-peaks after artifact gating — signal may be all-artifact.');

    /* ── THE BEAT SERIES THE STAGE FORMULA READS ────────────────────────────────────────────────────
       Four arrays in the KEPT-BEAT frame, which is the frame every field above publishes. The node
       already computes all four, and the formula's feature block needs them in one object rather than
       as four fields a caller has to re-align (`ECGDEX-STAGE-FORMULA-2026-11-29-BRIEF.md` §2, item 3).

       `ok` IS THE NODE'S OWN GATE, NOT A SECOND ONE. A beat is usable when its composite per-beat SQI
       reaches the same 0.30 that `buildNN` gates on, and when its interval does not straddle a
       dropout. Both numbers are the node's; this object states the pair and invents no threshold.

       §∅ — a gap-straddling interval keeps its honest value in `nn` and reads `ok: 0`. Zeroing it
       here would hand the formula a 0 ms interval, which is a legal number and therefore a silent
       fabrication; the block masks on `ok` instead. */
    const stageBeats = {
      t: tt.slice(),
      nn: nn.slice(),
      ok: nn.map((_, k) => (Number.isFinite(nnSqi[k]) && nnSqi[k] >= 0.3 && !nnSpansGap[k] ? 1 : 0)),
      amp: nnAmp.slice(),
      okRule: 'per-beat SQI ≥ 0.3 and the interval does not straddle a dropout'
    };

    prog(64, 'HRV suite…');
    /* §∅ — A GAP-STRADDLING INTERVAL IS NOT AN RR INTERVAL, so it leaves EVERY HRV statistic ────────
       `buildNN` no longer median-fills it (see its §∅ block), so the honest value — tens of seconds —
       now reaches here. That fix upstream creates the obligation here, and doing one without the
       other is worse than doing neither: measured on the 2026-08-25 H10 night, excluding the fill but
       not the statistic moved rMSSD 45.3 → 1020.2 ms, trading a quiet fabrication for a loud one.

       TWO THINGS THE FIRST ATTEMPT GOT WRONG, both caught by that measurement:

       1 · A bad interval at k poisons TWO successive differences — (k−1,k) AND (k,k+1) — because it
           is an endpoint of both. Masking only the pair it indexes leaves the other one, which is why
           rMSSD stayed at 1020 after the first cut. `_gapPair` widens the mask by one on each side.
       2 · meanRR and SDNN are not exempt. They are whole-record CENTRAL TENDENCY and DISPERSION over
           RR intervals, and a 74-second absence is not an RR interval at all — including it is the
           same category error one statistic along. PpgDex already does this (`timeDomain(nn,
           cleanMask, spansGap)` omits from its dispersion base); ECGDex now matches, which is also
           what keeps the two nodes comparable.

       All-zero mask ⇒ every pair and every interval, so a contiguous recording is byte-identical. */
    /* A clock seam on the beat axis: the first kept beat at or after the resync's sample index. §7
       "ONE DEVICE CLOCK PER AXIS" re-anchors the axis across it, which makes the axis continuous —
       not the same clock; the epoch containing it is refused, not annotated (see epochEngine).
       ∅ F2 (Tern batch 255) — THIS BLOCK MOVED UP, UNCHANGED, for the reason the blanking block below
       gives: the interval family reads it now, and `epochEngine` reads it as before. It depends on
       `rec`, `nnPeak`, `tt` and `N` only, and all four are settled above. */
    const _seamSec = [];
    for (const c of rec.clockResyncs || []) {
      let k = 0;
      while (k < N && nnPeak[k] < c.idx) k++;
      if (k < N) _seamSec.push(tt[k]);
    }
    /* THE NODE'S OWN SEAMS ALONE, snapshotted before the box's sidecar rows join them below
       (SIGNAL-QUALITY-TABLE-2026-11-14 §6). A `clock-seam` refusal has TWO possible authors — this
       node's stepped-counter detector above and the box's `_ECGSEAMS.txt` — so the BEFORE population
       is measured by a second engine pass over this list, never by subtracting a count from the
       population below. */
    const _seamSecNode = _seamSec.slice();
    /* …AND THE SEAMS THE BOX ITSELF RECORDED (`<base>ECGSEAMS.txt`; SEAM-SIDECAR-CONSUMPTION §4,
       owner ruling 2026-11-05). This node detects its own steps above (`clockResyncs`) and the box's
       sidecar is a SECOND, independent observer of the same fact: it judges device-minus-host at
       every sample, where this node reads a stepped counter. Either can see a seam the other misses,
       and the owner's ruling is that a window spanning one REFUSES whoever saw it.

       Placed by the beat's own host-disciplined `tMsAt`, never by the sidecar's `at_rel_ms` or `idx`
       (see `parseEcgSeams` for why both are unusable). `recordedSeams` is absent unless a sidecar was
       ingested, so this loop is a no-op on every existing path and moves no epoch. */
    const _rsPlaced = placeRecordedSeams(rec.recordedSeams, typeof rec.tMsAt === 'function' ? rec.tMsAt : null, nnPeak, tt, N, rec.settleEdgeMs, rec.clockPlaces);
    for (const _rsSec of _rsPlaced.seamSec) _seamSec.push(_rsSec);
    const _recSeamPlaced = _rsPlaced.placed,
      _recSeamUnplaced = _rsPlaced.unplaced;
    /* ∅ F2 — AN INTERVAL THAT CROSSES A SEAM IS NOT AN ELAPSED TIME. The axis is re-anchored across a
       seam, so the interval spanning it measures the counter's step and not a heartbeat. Every 5-min
       epoch already REFUSES the window holding one, while `meanRR`, `sdnn`, `minRR` and the displayed
       HR read the whole record and took the same interval as a measurement — a repaired one, because
       `buildNN`'s relative-plausibility rule median-fills it. A seam sits ON a kept beat's own second,
       so the half-open test below marks exactly one interval per seam: the one ENDING at that beat. */
    const _seamIv = [];
    if (_seamSec.length)
      for (let i = 0; i < nn.length; i++) {
        const _t1 = tt[i],
          _t0 = tt[i] - nn[i] / 1000;
        let _hit = 0;
        for (const _sS of _seamSec) if (_sS > _t0 && _sS <= _t1) _hit = 1;
        _seamIv.push(_hit);
      }
    /* ∅ F1 — the interval-level drop mask: a dropout, a beat the confidence filter removed, or the
       copied slot 0. `nnSpansGap` stays the dropout census on its own. */
    const _dropIv = nnNoInt.some((v) => v) ? nnSpansGap.map((v, i) => (v || nnNoInt[i] ? 1 : 0)) : nnSpansGap;
    const _nNoIntSlots = nnNoInt.reduce((a, b) => a + b, 0);
    // `skip[i]` governs the pair (i-1, i), whose ENDPOINTS are intervals i-1 and i — so a bad interval
    // at k must set skip[k] (pair k-1,k) and skip[k+1] (pair k,k+1). Widening the other way (i, i+1)
    // leaves the second pair live and rMSSD stayed at 1020 ms, which is how this was caught.
    /* ∅ F1/F2 — the three interval-level absences share one widening. Slot 0 takes pair (0,1) out,
       which is the 0 ms difference the copy produced, and a seam takes its own pair and the next. */
    const _pairBad = nnSpansGap.map((v, i) => (v || nnNoInt[i] || (_seamIv.length ? _seamIv[i] : 0) ? 1 : 0));
    const _gapPair = nnSpansGap.length ? _pairBad.map((_, i) => (_pairBad[i] || _pairBad[i - 1] ? 1 : 0)) : nnSpansGap;
    /* ∅ 239 S2 (Tern batch 239, unit EZ-1) — THIS BLOCK MOVED UP, UNCHANGED. The interval family below
       reads it now, and `epochEngine` reads it as before. It depends on `fs`, `beatAxis` and
       `rec.gaps` only, and all three are settled above. */
    /* §∅ SAMPLE-VALIDITY-ENVELOPE §3.2 — the `_ECGRUNS.txt` spans, in SAMPLES as the box wrote them,
       converted to the seconds frame `tt` and the epoch windows use. `rec.blankingSpans` is absent
       unless a sidecar was ingested, so this is [] on every existing path and moves no fixture.
       The box's own sampling rate is used, never the 130 Hz fallback: a fabricated rate would place
       the refusal on the wrong seconds, which is worse than not refusing at all. */
    /* §∅ S1 (Tern batch 194) — THE SPANS BELONG ON THE AXIS THE WINDOWS CUT. The sidecar writes a run
       in SAMPLES, so `b.first / fs` is its second on the RAW sample axis. The epoch windows cut on
       `tt`, which the dead-time fold above moves forward by the excess of every dropped-sample gap
       that precedes a beat. The two frames therefore disagree by the whole dead time before the run:
       a run behind one 40 s dropout sat 40 s early, and the window it had to refuse kept its figures.
       `_foldToBeatSec` carries a span endpoint through that same fold, so both frames agree by
       construction. A record on a stamped axis takes no fold, and the conversion stays the plain
       rate — the fold above is the `beatAxis === 'index'` branch and nothing else. */
    const _blankFoldStepMs = fs > 0 ? 1000 / fs : 0;
    const _blankGaps =
      beatAxis === 'index' && Array.isArray(rec.gaps) && rec.gaps.length ? rec.gaps.filter((g) => g && Number.isFinite(g.idx) && Number.isFinite(g.ms)).sort((a, b) => a.idx - b.idx) : [];
    /** @param {number} sample @param {number} upTo the last sample whose gaps count @returns {number} second on the folded beat axis `tt` */
    function _foldToBeatSec(sample, upTo) {
      let dead = 0;
      for (const g of _blankGaps) {
        if (g.idx > upTo) break;
        dead += Math.max(0, g.ms - _blankFoldStepMs) / 1000;
      }
      return _axisBaseSec + sample / fs + dead;
    }
    /* ∅ THE COUNTER AXIS HAS ITS OWN ROAD. `tt` is then `devMsAt / 1000`, which spans a dropout by
       itself, and `sample / fs` does not: with a 10 min hole before a blanked minute, the window
       10 min EARLIER refused and the blanked one kept its figures. A span ends one step after its
       last sample on both axes, so a hole that opens where the span ends stays out of it. The next
       sample's own stamp is that end where it stands closer, so a span that ends on a window edge
       does not reach the next window by a rounding. */
    /** @param {{first:number, n:number}} b @returns {{t0:number, t1:number}} the span on the axis of `tt` */
    function _spanToBeatSec(b) {
      const end = b.first + b.n;
      if (beatAxis === 'device-counter' && _devMsAt) {
        const d0 = _devMsAt(b.first),
          d1 = _devMsAt(end - 1),
          d2 = end < int16.length ? _devMsAt(end) : null;
        if (d0 != null && d1 != null && isFinite(d0) && isFinite(d1)) {
          const step = d1 + _blankFoldStepMs;
          return { t0: d0 / 1000, t1: (d2 != null && d2 < step ? d2 : step) / 1000 };
        }
      }
      return { t0: _foldToBeatSec(b.first, b.first), t1: _foldToBeatSec(end, end - 1) };
    }
    const _blankSec = [];
    if (rec && fs > 0 && Array.isArray(rec.blankingSpans)) {
      for (const b of rec.blankingSpans) {
        if (!b || !(b.n > 0) || !Number.isFinite(b.first)) continue;
        _blankSec.push(Object.assign(_spanToBeatSec(b), b.reason ? { reason: b.reason } : null));
      }
    }
    /* ∅ THE SEAM INTERVAL LEAVES THIS SET TOO (Tern #25222, point 7). It is a repaired value over a step
       of the counter. `_rrMeasured` dropped it, and MSE, the short-record spectrum, DFA, SampEn and the
       Poincaré plot still read it here as a beat. `_pairBad` is the one mask of all three absences. */
    const _cutAny = _pairBad.some((v) => v);
    const _rrOnly = _cutAny ? nn.filter((_, i) => !_pairBad[i]) : nn;
    // The removed spans, kept so the longest one can be published UNDER ITS OWN NAME rather than
    // inside `maxRR`, where a reader took it for the longest heartbeat interval.
    const _cutRR = nnSpansGap.some((v) => v) ? nn.filter((_, i) => nnSpansGap[i]) : [];
    /* §∅ — the per-PAIR splice mask OF `_rrOnly`. Element j of the filtered array follows element
       j-1 across a removed interval whenever their original indices are not adjacent, so the pair
       (j-1, j) is an adjacency the filter fabricated. `_rrOnly` answers a DISTRIBUTION question on
       its own; a PAIR statistic reading it needs this mask beside it. */
    const _rrSplice = [];
    if (_cutAny) {
      let _prevKept = -2;
      for (let i = 0; i < nn.length; i++) {
        if (_pairBad[i]) continue;
        _rrSplice.push(_prevKept === i - 1 ? 0 : 1);
        _prevKept = i;
      }
    }
    /* §∅ EC-7b — the beat offsets OF `_rrOnly`, filtered by the same predicate so index j of one
       array describes index j of the other. A transform that reads real stamps (`lombScargle`) takes
       this axis, never `tt`, whose extra entries would pair a kept value with a dropped beat's time. */
    const _rrT = _cutAny ? tt.filter((_, i) => !_pairBad[i]) : tt;
    /* ∅ F1 (Tern batch 186) — A FALLBACK THAT KEEPS THE COUNT MUST NOT KEEP THE RATE. `_rrOnly`
       drops every interval that crosses a removed span. When fewer than two survive, the line below
       hands the whole gap-carrying `nn` back, and the DISTRIBUTION rows then read spans that are no
       heartbeat intervals. Measured on a record whose every window holds one or two beats: `hr 0.3`,
       `meanRR 180000` and `sdnn 0`, each one a statistic of the gaps BETWEEN the windows. The
       fallback stays, because the beat counts and the span rows below need a non-empty array. The
       interval family refuses instead, under its own name, beside the `zero-span` refusal below. */
    /* ∅ 239 S2 (Tern batch 239, unit EZ-1) — A BEAT INSIDE A BLANKING SPAN IS NO BEAT. The box wrote
       no sample there, so an R peak found in a span is a peak of the fill, and an interval that
       starts or ends on it is no heartbeat interval. `_rrOnly` drops only the intervals ACROSS a
       removed span. The spans went to `epochEngine` alone, so each epoch refused and the night
       `hr` and `meanRR` still read those intervals. `_rrMeasured` drops them for the DISTRIBUTION
       rows of `_base`. The pair statistics and the spectral axis keep `_rrOnly` with its own masks.
       Interval i runs from `tt[i] - nn[i] / 1000` to `tt[i]`; either end in a span removes it.
       With no span on the record the set IS `_rrOnly`, so no existing figure moves. */
    const _inBlank = (sec) => {
      for (const b of _blankSec) if (sec >= b.t0 && sec < b.t1) return true;
      return false;
    };
    /* ∅ F2 — one pass over the kept intervals, so each omission is counted under its own name. A
       blanking run and a clock seam are both discontinuities, and a reader owes the two populations
       apart: one says the box wrote no sample, and the other says the axis was re-anchored. */
    const _rrMeasured = [];
    let nBlankedIntervals = 0,
      nSeamIntervals = 0;
    let nKeptIntervals = 0;
    for (let i = 0; i < nn.length; i++) {
      if (_dropIv[i]) continue; // not in `_rrOnly` either, and counted by `nSpansGap`
      nKeptIntervals++;
      if (_seamIv.length && _seamIv[i]) {
        nSeamIntervals++;
        continue;
      }
      if (_blankSec.length && (_inBlank(tt[i]) || _inBlank(tt[i] - nn[i] / 1000))) {
        nBlankedIntervals++;
        continue;
      }
      _rrMeasured.push(nn[i]);
    }
    /* Below two intervals the family refuses. The reason names its own cause: `blanking-span` when
       the spans alone emptied the set, `clock-seam` when the seams alone did, the pair when both
       contributed, and `no-interval-series` when the removed dropouts did. */
    const noInterval = _rrMeasured.length < 2;
    const noIntervalReason = !noInterval
      ? null
      : nKeptIntervals < 2
        ? 'no-interval-series'
        : nSeamIntervals === 0
          ? 'blanking-span'
          : nBlankedIntervals === 0
            ? 'clock-seam'
            : 'blanking-span-and-clock-seam';
    const _base = _rrMeasured.length >= 2 ? _rrMeasured : nn; // never let the omission empty the record
    const meanRR = mean(_base),
      sdnn = /** @type {number} */ (std(_base)), // _base holds >= 2 values: N >= 12 above, and the gap-free set only replaces nn when it has >= 2
      rm = rmssd(nn, _gapPair),
      pn = pnn50(nn, _gapPair),
      pn20 = pnn20(nn, _gapPair),
      hra = hraIndices(nn, _gapPair);
    const hr = +(60000 / meanRR).toFixed(1);
    // Duration = ACTIVE (beat-covered) time, not raw span. Stray beats detected in
    // noise hours after the strap comes off must NOT inflate duration or the tier.
    /* §∅ — A SPAN OF ZERO IS UNMEASURED, AND SO IS THE DURATION BUILT FROM IT. Both lines below
       replaced an absent measurement with a DIFFERENT quantity, then with a plain 0:
         · `nnRes.spanSec || tt[N - 1]` swapped a SPAN (end minus start) for the last beat's OFFSET
           from the record start. The two agree only when the series begins at 0 s; across a stuck
           device counter (`beatAxis: 'device-counter'` with one repeated stamp — the input buildNN's
           own comment at :1257 says arrives through `analyze`) the span is 0 and the offset is
           wherever the counter sat, so the node published `spanMin: 0.1` over a series that never
           advanced.
         · `|| 0` answered a duration of ZERO — a legal value for an instant, so indistinguishable
           from "never timed" — and the chain behind it substituted `N * meanRR`, a duration beats
           sharing one stamp cannot establish.
       The measurement and its products refuse together, the same rule `coveragePct` follows at
       :1258: a null here must not become 0 one line later. */
    const spanSec = nnRes.spanSec > 0 ? nnRes.spanSec : null;
    const durSec = nnRes.activeSec > 0 ? nnRes.activeSec : rec.durSec > 0 ? rec.durSec : null;
    /* ∅ 255 F2 (Tern batch 255, unit EZ-1) — THE GRADE READS THE BEAT-COVERED TIME AND NOTHING ELSE.
       `durSec` above falls back to the FILE's length when no interval is usable. That fallback keeps
       the rows that need a length. The record grade must not take it: a 2 h file with no usable
       interval then read `longRec` true and the tier `overnight`. `coveredSec` is the active time
       alone, null when there is none, and `longRec` and the tier below read it. On every record
       with usable beats the two are the same number, so no existing grade moves. */
    const coveredSec = nnRes.activeSec > 0 ? nnRes.activeSec : null;
    const longRec = coveredSec != null && coveredSec >= 90 * 60;
    /* ── THE FILE'S OWN LENGTH, MEASURED BESIDE THE BEAT-COVERED ONE (Tern batch 121 A1, batch
       131 F1) ───────────────────────────────────────────────────────────────────────────────────
       `durSec` above is the ACTIVE time between beats and `spanSec` is the span of the beats. A
       lead-off at the head or the tail of a file produces no interval at all, so `buildNN` keeps no
       counter of it: `nGaps` 0, `nShortGaps` 0, and both lengths start and end on the beats.
       Measured on a 60-min record whose first 40 min carry no beat: `durationMin` 20, `spanMin` 20,
       `coveragePct` 100 — beside `timing.spanMs` 3 599 992 from the host anchors. One export, two
       lengths of one record, and no field named the difference. The parser measured the file span
       and `analyze` dropped it, so the three fields below carry it.
       ∅ `null`, never 0, where the parser published no length of its own. */
    /* THE SPAN COMES FROM THE STAMPS (Tern #25222, point 9). `rec.durSec` counts the rows, and the beat
       span holds the time of the absent rows. A file with 10 min of lead-off and 10 min of absent rows
       then read an uncovered edge of 0 min, because each hid the other. So the file takes the axis of
       the beats: the device counter from the first row to the last, or the rows plus the same dead time
       that the fold above adds. */
    let fileSpanSec = rec.durSec > 0 ? rec.durSec : null;
    if (fileSpanSec != null && fs > 0) {
      if (beatAxis === 'device-counter' && _devMsAt && rec.int16) {
        const _d0 = _devMsAt(0),
          _d1 = _devMsAt(rec.int16.length - 1);
        if (Number.isFinite(_d0) && Number.isFinite(_d1) && _d1 > _d0) fileSpanSec = (_d1 - _d0) / 1000 + 1 / fs;
      } else if (beatAxis === 'index') for (const g of rec.gaps || []) if (g && Number.isFinite(g.ms)) fileSpanSec += Math.max(0, g.ms - 1000 / fs) / 1000;
    }
    /* The second the beat axis ends on, from `t0Ms`. Motion is placed against the axis. */
    const _axisEndSec = _axisEnd(times, durSec, _axisBaseSec);
    /* The minutes the beats never reached. `Math.max` guards the one case that is not a lead-off: a
       stray beat after the parser's last sample would make the subtraction negative, and a negative
       edge is not a measurement. */
    const uncoveredEdgeSec = fileSpanSec != null && spanSec != null ? Math.max(0, +(fileSpanSec - spanSec).toFixed(1)) : null;
    /* The coverage `coverageNote` has always claimed: active time over the RAW span. `coveragePct`
       divides by the beat span instead, which is why it reads 100 on the record above. Both travel
       now, each named by its divisor, so no consumer's existing number changes meaning. */
    const fileCoveragePct = fileSpanSec != null && nnRes.activeSec > 0 ? +((nnRes.activeSec / fileSpanSec) * 100).toFixed(1) : null;
    /* THE CUT IS STATED BEFORE THE DATA: 60 s AND 5 % of the file. Below either one the two lengths
       agree inside a beat interval or a rounding step, and a clause would say nothing. */
    const edgeMaterial = uncoveredEdgeSec != null && fileSpanSec != null && uncoveredEdgeSec >= 60 && uncoveredEdgeSec / fileSpanSec >= 0.05;
    /* Either divisor may be the one that falls short, so the flag reads both. The record above left
       this false while 40 of its 60 min carried no beat. */
    const lowCoverage = (nnRes.coveragePct != null && nnRes.coveragePct < 80) || (fileCoveragePct != null && fileCoveragePct < 80);
    /* ∅ A BEAT SERIES THAT SPANS NO TIME HOLDS NO INTERVAL. When every beat carries one stamp, each
       successive difference is 0 ms. `computeSQI` seeds the first interval at 1000 ms, and the
       interval filter then replaces every other one with that seed. Measured on a 60 s synthetic
       record under a stuck counter: 65 of 66 intervals corrected, `meanRR 1000`, `hr 60`, `sdnn 0`,
       `rmssd 0`, `sd1 0`, `tp 0`, and one 5-min epoch with the same figures. Each of those is a
       statistic of a constant this module supplied. The span refuses above (`spanMin: null`), so the
       statistics refuse with it under their own named reason, and the epoch moves to the refused
       list. A measured 0 on a record that spans time is untouched (Tern batch 68, row A2). */
    const zeroSpan = spanSec == null; // N >= 12 above, so a null span here is never the one-beat case
    /** @type {<T>(v: T) => T | null} */
    const _zs = (v) => (zeroSpan ? null : v);
    const ZERO_SPAN_NONLINEAR_REASON = 'zero-span — the beats of the record span no time';

    /* The surge search runs before the window engine: the rate of a window reads its `hrAbsent`. */
    // Denominator = the same ACTIVE seconds `durSec` is built from (F3): dead time is not observed time.
    /* §∅ — the mask is in the frame of the kept beats, as `nn` and `tt` are. See `surgeHoles`. */
    const cvhrRaw = detectCVHR(nn, tt, nnRes.activeSec, surgeHoles(tt), {
      corrected: nnCorr,
      noTrust: nnNoTrust,
      dropouts: dropoutSpans,
      removed: nnRemoved,
      span: nnRes.tt.length ? [nnRes.tt[0], nnRes.tt[nnRes.tt.length - 1]] : undefined,
      edgeSec: rec.indexBaseSec
    });

    prog(72, '5-min epoch engine…');
    const epochsRefused = [];
    /** @type {any[]} */
    const _epPsd = [];
    const epochs = epochEngine(nn, tt, 300, nnSqi, nnSpansGap, _seamSec, epochsRefused, _blankSec, EC_SQI_FLOOR, rec.epochGrid, _epPsd, cvhrRaw.hrAbsent);
    if (zeroSpan) for (const e of epochs.splice(0)) epochsRefused.push({ tMin: e.tMin, n: e.n, reason: 'zero-span' });
    /* THE SIDECAR EFFECT ON THE EPOCH POPULATION — §6 asks every fact a sidecar changes to show its
       value before and after the sidecar applies. MEASURED FIRST, over one synthetic 20-minute 130 Hz
       stream of 1199 beats (four runs of this module: no sidecar, runs only, seams only, both): of the
       signal-quality table's 97 leaf keys exactly ONE moves, and it is the ledger's own state cell.
       `coveragePct`, `analyzablePct`, `nGaps`, `meanSQI` and the flat-run share are identical across
       all four runs, because each is computed from the stream before any sidecar is read. What the
       sidecars DO change is this population: the runs sidecar alone refused 1 of 4 windows
       (`blanking-run`), the seam sidecar alone 1 of 4 (`clock-seam`), and both together 2 of 4.
       So the before-and-after cell is owed HERE and nowhere else in the table.
       The second pass runs ONLY when a sidecar placed a row, so every sidecar-less path pays nothing
       and no fixture of a sidecar-less recording moves. */
    const _sqByReason = (rows) => {
      const o = {};
      for (const e of rows || []) o[e.reason] = (o[e.reason] || 0) + 1;
      return o;
    };
    const _sqAfter = { analysed: epochs.length, refused: epochsRefused.length, byReason: _sqByReason(epochsRefused) };
    let sidecarEpochEffect;
    if (_blankSec.length > 0 || _recSeamPlaced > 0) {
      const _refusedBefore = [];
      const _epochsBefore = epochEngine(nn, tt, 300, nnSqi, nnSpansGap, _seamSecNode, _refusedBefore, [], EC_SQI_FLOOR, rec.epochGrid);
      /* THE WINDOWS THE SIDECARS TOOK, named by the window's own minute rather than by a difference of
         counts: a count cannot say WHICH window moved, and two refusals of different reasons can
         cancel inside one. */
      const _beforeKept = new Set(_epochsBefore.map((e) => e.tMin));
      const _moved = {};
      for (const e of epochsRefused) if (_beforeKept.has(e.tMin)) _moved[e.reason] = (_moved[e.reason] || 0) + 1;
      sidecarEpochEffect = {
        epochSec: 300,
        applied: true,
        /* ∅ 239 S2 — `blankedIntervals` (a NEW field beside `placed`, whose shape is pinned) counts the
           intervals the night interval family dropped because a beat of theirs sits in a blanking run. */
        placed: { blankingRuns: _blankSec.length, recordedSeams: _recSeamPlaced, unplacedSeams: _recSeamUnplaced },
        blankedIntervals: nBlankedIntervals,
        before: { analysed: _epochsBefore.length, refused: _refusedBefore.length, byReason: _sqByReason(_refusedBefore) },
        after: _sqAfter,
        afterReason: null,
        /* WHAT THIS ANALYSIS PUBLISHED, kept apart from `after`. They are one number whenever a
           sidecar applied, and `population` is still the published figure when `after` is an absence
           below — so the cell never has to read a before-and-after pair as its own value. */
        population: _sqAfter,
        movedByReason: _moved,
        reason: null
      };
    } else {
      /* §∅ — `before` is NOT a copy of `after` here. No sidecar row reached this recording, so no fact
         of it HAS a before value, and the absence carries its own reason instead of a figure that
         would read as a measured agreement between the two. */
      sidecarEpochEffect = {
        epochSec: 300,
        applied: false,
        placed: { blankingRuns: 0, recordedSeams: _recSeamPlaced, unplacedSeams: _recSeamUnplaced },
        before: null,
        /* §∅ AGAIN, ON THE OTHER SIDE OF THE PAIR, and it is what the brief's Polar-Sensor-Logger case
           asks for: with no sidecar applied there is no "after the sidecar applied" state of this
           fact either. The published population rides in `population`, so nothing is lost by refusing
           to call it an after value. */
        after: null,
        afterReason: 'no sidecar applied to this recording, so no fact of it has an after value; the published population rides in `population`',
        population: _sqAfter,
        movedByReason: null,
        /* A SIDECAR THAT ARRIVED AND PLACED NOTHING is a different state from no sidecar at all, and
           both reach this arm — so the reason says which, rather than leaving a reader to read "the
           box wrote nothing" out of a count of zero. */
        reason:
          'no sidecar row placed on this recording, so no fact of it has a before value' +
          (_recSeamUnplaced > 0 ? ' (' + _recSeamUnplaced + ' recorded seam(s) arrived and none could be placed on the beat axis)' : '')
      };
    }

    // representative window for advanced metrics (epoch with rmssd closest to median)
    /* §∅ EC-7b — THE DEFAULT MUST NOT CARRY THE DROPOUT ITSELF. A record under three epochs, or
       one whose epochs all came up unmeasured, adopts no window and falls through to this default.
       The default used to be the gap-CARRYING `nn` on the gap-carrying axis `tt`. Each removed span
       then entered the spectrum, DFA and sample entropy as ONE interval value of its own full length
       — a single "beat" of several seconds, which is not a heartbeat interval and was never measured
       as one. So the default is the gap-free `_rrOnly` on its own axis `_rrT`, with `_rrSplice`
       naming the adjacencies the filter fabricated. A record with no dropout has `_rrOnly === nn`
       and an empty mask, so it reads exactly as before. An adopted window replaces all three. */
    let repSeg = _rrOnly,
      repT = _rrT,
      repSplice = _rrSplice,
      repBase = _base,
      repTMin = null,
      repIdx = null;
    if (epochs.length >= 3) {
      const rmA = epochs.map((e) => e.rmssd),
        rmMed = median(rmA.filter((v) => v != null));
      /* ⚠️ `bi` indexes `epochs`, so rmA must NOT be filtered — a filtered array would re-point the
         representative window at the wrong epoch. The unmeasured epochs are skipped IN the loop
         instead, which keeps every index aligned. An epoch with no measured RMSSD cannot be the
         HRV-representative window, and `found` keeps the existing whole-record default when none is. */
      let bi = 0,
        bd = Infinity,
        found = false;
      for (let i = 0; i < rmA.length; i++) {
        const v = rmA[i]; // bound to a local so the null guard narrows it (indexed access does not)
        if (v == null) continue;
        const d = Math.abs(v - rmMed);
        if (d < bd) {
          bd = d;
          bi = i;
          found = true;
        }
      }
      // rebuild the representative segment beats from tt window
      // `found` false ⇒ no epoch had a measured RMSSD, so there is no representative window to pick
      // and the whole-record default (repSeg = `_rrOnly`) stands. Before, `bd = Infinity` guaranteed
      // first epoch was always adopted, which would now adopt an UNMEASURED one.
      const w0 = (found ? epochs[bi] : epochs[0]).tMin * 60,
        w1 = w0 + 300,
        seg = [],
        segT = [],
        segSplice = [];
      /* §∅ — `seg` drops a non-interval, which splices the two beats that sat on either side of it.
         `segSplice` marks the element that lands after such a drop, so a pair statistic reading
         `seg` can exclude the adjacency this loop fabricated. */
      let _segCut = false;
      for (let i = 0; i < N; i++) {
        if (_pairBad[i]) {
          _segCut = true;
          continue; // §∅ — not an RR interval (see epochEngine); slot 0 and a seam interval are none either
        }
        if (tt[i] >= w0 && tt[i] < w1) {
          seg.push(nn[i]);
          segT.push(tt[i]);
          segSplice.push(_segCut ? 1 : 0);
        }
        _segCut = false;
      }
      if (found && seg.length >= 20) {
        repSeg = seg;
        repT = segT;
        repSplice = segSplice;
        repBase = seg;
        repTMin = epochs[bi].tMin;
        repIdx = bi;
      }
    }

    // aggregate display values (long rec → per-epoch medians)
    let dispRm = _rmOrNull(rm, 1),
      dispSd = +sdnn.toFixed(1),
      dispHr = /** @type {number | null} */ (hr),
      dispPn = _rmOrNull(pn, 1),
      dispPn20 = _rmOrNull(pn20, 1),
      dispHrReason = /** @type {string | null} */ (null),
      sdann = null,
      sdannReason = /** @type {string | null} */ (null),
      sdnnIdx = null;
    /* ∅ S1 (Tern batch 156) — THE LABEL IS PART OF THE NUMBER. The branch below publishes per-epoch
       medians, and the tiles read `longRec` to add "(med)" to the label. The two are not the same
       test: a long record whose epochs nearly all refused keeps the whole-record value and still
       read "(med)", so the tile named a median of 5-min epochs over a number that is not one. The
       value itself is honest either way — the whole-record path masks its gap-straddling pairs — so
       this is a COVERAGE annotation and not a refusal: the basis travels with the number, and the
       count of scored epochs beside it. */
    const dispBasis = longRec && epochs.length >= 3 ? 'epoch-median' : 'whole-record';
    if (dispBasis === 'epoch-median') {
      /* Absence does not VOTE. An epoch whose pairs were all gapped now reports `rmssd: null`, and
         median() over an array holding nulls sorts them as neither high nor low — so the measured
         epochs are selected first and the median is null only when NONE was measured. Before this,
         such an epoch contributed 0 and dragged the night's median toward zero. */
      const _epRm = epochs.map((e) => e.rmssd).filter((v) => v != null);
      dispRm = _epRm.length ? +median(_epRm).toFixed(1) : null;
      dispSd = +median(epochs.map((e) => e.sdnn)).toFixed(1);
      /* A window with too many unread seconds has no rate, and it does not vote. With no rate in any
         window the night has none: the mean of the whole record holds the same noise. */
      const _epHr = epochs.map((e) => e.hr).filter((v) => v != null);
      dispHr = _epHr.length ? +median(_epHr).toFixed(1) : null;
      if (!_epHr.length) dispHrReason = 'untrusted-beats';
      /* The same discipline as `_epRm`: an epoch with no eligible pair reports `pnn: null`, and it
         must not vote. median() over nulls sorts them as neither high nor low, so a filter is the
         only way the night's median stays a median of what was measured. */
      const _epPn = epochs.map((e) => e.pnn).filter((v) => v != null);
      dispPn = _epPn.length ? +median(_epPn).toFixed(1) : null;
      const _epPn20 = epochs.map((e) => e.pnn20).filter((v) => v != null);
      dispPn20 = _epPn20.length ? +median(_epPn20).toFixed(1) : null;
      const _epRR = epochs.map((e) => e.meanRR).filter((v) => v != null);
      if (_epRR.length >= 3) sdann = +(/** @type {number} */ (std(_epRR)).toFixed(1));
      else sdannReason = 'fewer-than-3-windows-with-a-rate';
      sdnnIdx = +mean(epochs.map((e) => e.sdnn)).toFixed(1);
    }
    /* ∅ F1 — THE FAMILY THAT READS `_base` REFUSES UNDER EITHER NAME. `_zs` keeps the rows that
       read `nn` with its own pair mask, and the cut-span row, because each of those measures what
       the record holds. `_dw` governs the two DISPLAY values, which are honest on the
       `epoch-median` road — every epoch refused there on its own floor — and are the whole-record
       figures on the other one. */
    /** @type {<T>(v: T) => T | null} */
    const _iv = (v) => (zeroSpan || noInterval ? null : v);
    /** @type {<T>(v: T) => T | null} */
    const _dw = (v) => (zeroSpan || (noInterval && dispBasis === 'whole-record') ? null : v);

    prog(80, 'Spectral (Lomb–Scargle)…');
    // Robust whole-record respiratory-rate scalar = MEDIAN of per-epoch EDR estimates.
    // The single-window HF peak (peakF·60) can latch onto a transient fast-breathing
    // burst and over-report — e.g. 21.3 bpm when the epoch median is 15.3. Compute it
    // ONCE so the long-record spectrum, the short-record representative spectrum, and
    // cardiorespiratory coupling all report the same value. (Also fixes a latent
    // `||[0]` no-op — an empty array is truthy — that risked median([])→NaN.)
    const _respEpoch = epochs.filter((e) => e.resp != null && e.resp > 0).map((e) => e.resp);
    const _respMedian = _respEpoch.length >= 3 ? +median(_respEpoch).toFixed(1) : null;

    let spec;
    /* ∅ S3 (Tern batch 194) — THE BASIS IS PART OF THE SPECTRUM. Three roads reach `spec`, and one
       name travelled with all three: `specWindow` read `longRec ? 'epochMedian5min' : …`, which is
       the record's shape and never the transform that ran. A long record whose windows all refused
       fell to the whole-record arm below and published a single whole-night periodogram under the
       name of a 5-min epoch median. The §11 note below measures what that transform is worth: one
       bin count swung LF/HF 44 % and it does not converge. So a long record with NO scored window
       refuses the bands, and the name now comes off the arm that ran.
       The admission also drops from three windows to one. A median over one or two scored 5-min
       windows is a median of what the record measured, and each window is a Task-Force spectrum in
       its own right — reduced coverage ANNOTATES (owner ruling 2026-09-17). The population travels
       as `specWindows` and `specRefused`, so a reader never takes two windows for a night. */
    if (longRec && epochs.length >= 1) {
      /* ONE TIME SCALE (DEEP-AUDIT-2026-07-11 §10/§11).
       This block used to build hf/lf from the 5-MIN EPOCH MEDIANS and then OVERWRITE tp and vlf with a
       WHOLE-NIGHT Lomb–Scargle. Four numbers shipped side by side in one `hrv.frequency` block on two
       different time scales: on a real 7.26 h night vlf+lf+hf = 5060 ms² while totalPower = 5674 ms² —
       the Task-Force identity broken by 11 % — and two irreconcilable "HF n.u." fell out of the same
       export (ECGDex-native 32.1 vs the HRVDex ingest's 20.4).

       The whole-night transform was also the §11 GRID LOTTERY. Its band split is ill-conditioned: the
       periodogram of a 7 h record has intrinsic resolution 1/T ≈ 3.8e-5 Hz, ~50× finer than the fixed
       grid, so the Riemann sum samples a spiky spectrum at essentially arbitrary points. Changing ONLY
       the bin count swung LF/HF from 1.747 (nf=219) to 2.265 (nf=220, shipped) to 2.51 (nf=221) — a 44 %
       swing on an arbitrary internal constant — and it does not converge. Parseval pins the TOTAL to the
       variance, which is why nobody noticed: it is the SPLIT that floats.

       Both defects die together. Frequency-domain HRV is DEFINED on 5-minute segments (Task Force 1996);
       for a long recording you report the per-segment spectrum. At 5 min the grid is adequate by
       construction (df = 0.0025 Hz is finer than the epoch's own 1/300 s = 0.0033 Hz resolution), so the
       lottery cannot arise — and every band comes from the same transform on the same window.
       tp is DEFINED as the sum of the reported bands, so vlf+lf+hf == tp exactly, by construction. */
      const { vlf: _vlf, lf: _lf, hf: _hf, tp: _tp } = nightBands(epochs);
      spec = {
        tp: _tp,
        hf: _hf,
        lf: _lf,
        vlf: _vlf,
        /* §5.2 — an epoch with NO HF power now reports lfhf null (it used to fabricate lf/1), so the
           night-level median must DROP those epochs rather than count them. A null epoch leaves the
           denominator; it is not a zero ratio. */
        lfhf: (() => {
          const _lh = epochs.map((e) => e.lfhf).filter((v) => v != null && isFinite(v));
          return _lh.length ? +median(_lh).toFixed(3) : null;
        })(),
        // null, NOT 0 — a respiratory rate of 0 breaths/min is not a measurement, it is a
        // FABRICATED value standing in for "unknown". Same discipline as the Clock Contract's
        // "a missing stamp must be visible (null), never invented" (TCH-REFERENCE-VALIDATION §D2).
        // Downstream is unaffected: cardiorespCoupling's respHint guard (`respHint && 6..24`)
        // already falls back to 15 for BOTH 0 and null.
        respRate: _respMedian,
        /* MET-8e — the peaks and VHF are the median over the scored windows that hold them. A
           window with no value drops out of the median, so it never reads as a zero. */
        ..._ecEpochPeaks(epochs),
        window: 'epochMedian5min',
        basis: 'epoch-median',
        windows: epochs.length,
        curve: nightSpectrum(_epPsd, 'epoch-median'),
        refusedWindows: epochsRefused.length,
        bandsAbsentReason: null
      };
      // (§10/§11: the whole-record `lombScargle(nn, tt, 220)` overwrite of vlf/tp is GONE — it was the
      //  two-scale mix AND the grid lottery. Every band above now comes from the same 5-min transform.)
    } else if (longRec) {
      /* ∅ S3 — NO WINDOW SCORED, SO THE NIGHT HOLDS NO SPECTRUM. The bands refuse under their own
         name, and the window population states what the engine saw. The respiratory rate keeps its
         own road, because it reads the per-epoch EDR estimates and refuses on its own count. */
      spec = {
        tp: null,
        vlf: null,
        lf: null,
        hf: null,
        lfhf: null,
        respRate: _respMedian,
        window: null,
        basis: null,
        windows: 0,
        refusedWindows: epochsRefused.length,
        bandsAbsentReason: 'no 5-min window scored — a long record takes no whole-record transform'
      };
    } else {
      /* A SEAM INSIDE THE TRANSFORMED SPAN REFUSES THE BANDS (Tern #25393, owner ruling 2026-09-17). The
         seam puts a step of unknown size into the phase of each beat after it. The test is on the span
         and not on the record: an adopted 5-min window holds no seam, so its bands stay. */
      const _t0 = repT[0],
        _t1 = repT[repT.length - 1];
      if (_seamSec.some((v) => v > _t0 && v <= _t1))
        spec = {
          tp: null,
          vlf: null,
          lf: null,
          hf: null,
          lfhf: null,
          bandsAbsentReason: 'clock-seam',
          lfPeakHz: null,
          lfPeakReason: 'clock-seam',
          hfPeakHz: null,
          hfPeakReason: 'clock-seam',
          vhf: null,
          vhfReason: 'clock-seam',
          respRate: null,
          respRateReason: 'clock-seam'
        };
      else spec = lombScargle(repSeg, repT, 300);
      // prefer the per-epoch median over the single representative-window HF peak
      if (_respMedian != null) spec.respRate = _respMedian;
      /* ∅ S3 — the short road runs ONE transform, over the adopted window when the loop above
         adopted one (`repIdx`) and over the whole record when it did not. The two are different
         scales, so each carries its own name rather than the record's shape. */
      spec.window = repIdx != null ? 'representative5min' : 'wholeRecord';
      spec.basis = repIdx != null ? 'representative-window' : 'whole-record';
      spec.windows = repIdx != null ? 1 : 0;
      spec.curve = spec.psd ? nightSpectrum([spec.psd], spec.basis) : null;
      spec.refusedWindows = epochsRefused.length;
    }

    prog(86, 'Non-linear (DFA · SampEn · fragmentation)…');
    /* §∅ EC-7 — both statistics read ADJACENCY, so both take `repSplice`: the mask that names which
       elements of `repSeg` follow their predecessor across a removed span. The tolerance `r` is a
       DISTRIBUTION figure, so it comes off `repBase`, which holds the same values with the omission
       never allowed to empty the record. */
    const dfa1 = dfaAlpha1(repSeg, repSplice);
    const dfa2 = dfaAlpha2(repSeg, repSplice);
    const sampen = sampEn(repSeg, 2, 0.2 * /** @type {number} */ (std(repBase)), repSplice);
    // MET-8c — symbolic dynamics reads the same window and the same splice mask as SampEn.
    const symDyn = symbolicDynamics(repSeg, repSplice);
    // MET-8d — multiscale entropy reads the gap-free whole record, split at each splice.
    const mse = multiscaleEntropy(_rrOnly, _rrSplice);
    // MET-8f. §∅ MSX-20 — a clock seam breaks the one continuous stretch this band needs, so it refuses.
    const ulfR = zeroSpan || _seamSec.length ? { ulf: null, spanH: null, bins: null, reason: zeroSpan ? 'zero-span' : 'clock-seam' } : ulfPower(_rrOnly, _rrT);
    /* §∅ EC-7 — THE MASK ADDS A WAY TO BE UNMEASURABLE, SO IT ADDS A REASON TO SAY SO. Splitting at
       each cut can leave every stretch shorter than the statistic needs, and the two functions above
       then answer `null` exactly as they do for a short record. A reader cannot tell those apart from
       the value, so the longest stretch is measured here and the reason names which one applied.
       `repSplice[0]` is 1 by construction in `_rrSplice`, and the stretch before index 0 is empty, so
       the run length is counted from index 0 forward. */
    let _repLongest = repSeg.length ? 1 : 0,
      _repRun = repSeg.length ? 1 : 0;
    for (let i = 1; i < repSeg.length; i++) {
      _repRun = repSplice && repSplice[i] ? 1 : _repRun + 1;
      if (_repRun > _repLongest) _repLongest = _repRun;
    }
    /* Three fitted points need three box scales, and the smallest three are n = 4, 5 and 6 — so a
       stretch under 6 intervals carries no fit, however many stretches there are. */
    const dfa1Reason =
      dfa1 != null
        ? null
        : repSeg.length < 16
          ? 'fewer than 16 intervals in the analysed window — the fluctuation function has no scale to fit'
          : _repLongest < 6
            ? 'the longest unbroken stretch between dropouts is ' + _repLongest + ' interval(s) — fewer than the three box scales a scaling exponent is fitted over'
            : 'no box scale produced a fluctuation above the variance floor, so the exponent has no two points to join';
    /* MET-8b — the α2 refusal names its cause the way the α1 one does. Its smallest three scales are
       n = 16, 17 and 18, so no stretch of 18 intervals means no box at three scales. */
    const dfa2Reason =
      dfa2 != null
        ? null
        : repSeg.length < 64
          ? 'fewer than 64 intervals in the analysed window — no full box at the largest scale of the long-term exponent'
          : _repLongest < 18
            ? 'the longest unbroken stretch between dropouts is ' + _repLongest + ' interval(s) — fewer than the three box scales the long-term exponent is fitted over'
            : 'fewer than three box scales from 16 to 64 beats held ' + DFA_A2_MIN_BOXES + ' boxes above the variance floor';
    /* m = 2, so a whole template vector is 3 CONSECUTIVE intervals. */
    const sampenReason =
      sampen != null
        ? null
        : repSeg.length < 4
          ? 'fewer than 4 intervals in the analysed window — no template vector and its successor exist'
          : _repLongest < 3
            ? 'the longest unbroken stretch between dropouts is ' + _repLongest + ' interval(s) — every template vector of 3 intervals would span a dropout'
            : 'no two template vectors matched inside the tolerance, so the entropy has no ratio to take';
    // ∅ The HRV triangular index is a HISTOGRAM over RR intervals, so a 74 s absence is not one of
    // its bins — the same argument `meanRR`/`sdnn` make from `_base` 300 lines above.
    const triIdx = triangularIndex(_base);
    const tinnMs = tinn(_base);
    /* `_pairBad` marks slot 0 (a copy of the first interval) and the seam intervals beside the dropouts
       (Tern #25222, point 10). Both functions take the mask of INTERVALS, and this is one. */
    const dc = prsaCapacity(nn, 1, _pairBad),
      ac = prsaCapacity(nn, -1, _pairBad);
    const frag = fragmentation(nn, _pairBad) || { pip: null, ials: null, pss: null };
    // Poincaré — geometric SD1/SD2 from the exact array that gets plotted.
    // Overnight: use the representative 5-min window (standard short-term Poincaré, norms apply);
    // shorter records: use the whole NN series. Guarantees ellipse == cloud.
    /* §∅ — the plotted array travels with its own pair mask. The whole-record branch plots the
       gap-free `_rrOnly`, whose splices `_rrSplice` names; the representative branch plots `repSeg`,
       which is a gap-free window when one was adopted and the gap-carrying `nn` when none was. Both
       branches hand the renderer the mask, so no drawn point stands on a dropout and the ellipse
       keeps describing the cloud the reader sees. */
    const _pcRep = longRec && repSeg.length >= 20;
    const poincareNN = _pcRep ? repSeg : _rrOnly;
    const poincareSplice = _pcRep ? repSplice : _rrSplice;
    const pg = poincareGeo(poincareNN, poincareSplice, _pcRep ? repBase : _rrOnly);
    let _pcCut = 0;
    for (let i = 1; i < poincareNN.length; i++) if (poincareSplice[i]) _pcCut++;
    /* `.toFixed` on a refusal would throw, and `+null` would silently become 0 — the fabrication
       re-entering one line after the guard that removed it. Carry the null through. */
    const sd1v = pg.sd1 == null ? null : +pg.sd1.toFixed(2),
      sd2v = pg.sd2 == null ? null : +pg.sd2.toFixed(2),
      /* MET-8a — SDSD from the SD1 above (SD1 = SDSD/√2), so it reads the same pairs and refuses with
         it. The `poincareGeo` return shape stays as the suite pins it. */
      sdsdv = pg.sd1 == null ? null : +(pg.sd1 * Math.SQRT2).toFixed(2);
    /* MET-8a — THE SERIES SD2 IS DRAWN OVER TRAVELS WITH IT. SD2 = √(2·SDNN² − SD1²) reads the SDNN
       of `base`, and here that base holds the NN intervals with every gap-spanning interval REMOVED,
       never interpolated. A tool that interpolates across the same spans keeps their variance, so its
       SD2 reads higher on the same record. The window is the representative 5-min epoch on a long
       record and the whole record otherwise. */
    const sd2Base = _pcRep ? 'representative-5min-gaps-removed' : 'whole-record-gaps-removed';

    /* The four figures below are final here. The page shows them while the rest of the analysis runs. */
    prog(92, 'Heart rate swings (CVHR)…', {
      dispHr: _dw(dispHr),
      ...(dispHrReason ? { dispHrReason } : {}),
      dispRm: _zs(dispRm),
      dispSd: _dw(dispSd),
      dispBasis,
      hr: _iv(hr),
      hrvAbsentReason: zeroSpan ? 'zero-span' : noIntervalReason,
      analyzablePct: nnRes.analyzablePct,
      analyzablePctReason: nnRes.analyzablePctReason
    });
    /* §∅ — the ACC placement is computed ONCE here as well, so the reason behind a refusal reaches the
       reader exactly once beside the four features it withdraws (`_accPlace`). The four producers
       each refuse on their own; this carries the WHY. */
    const _accPl = rec.deviceACC && rec.accFs && _accRateSrc(rec.deviceACC) !== 'assumed' && rec.deviceACC.length >= rec.accFs * 30 ? _accPlace(rec.deviceACC, rec.t0Ms, _axisEndSec, rec.accFs) : null;
    /* THE STAGE ANSWER, ONCE PER NIGHT (unit KL-4c-2). The span the beats cover sets the epoch count,
       never the file's nominal duration. `stages` is the 5 min series; the 30 s answer rides the
       result as `stageNet`. No network in the realm, or a night it refuses whole, leaves `stages`
       empty and the reason in `stagesReason`. */
    if (longRec) prog(93, 'Sleep stages (estimate from heart rate)…');
    const _net = longRec ? netStageNight(stageBeats, tt.length ? tt[tt.length - 1] - tt[0] : null) : { answer: null, reason: null };
    const stages = _net.answer ? stagesOnEpochGrid(_net.answer, epochs) : [];

    // ── activity-gated mode (AMBULATORY-MODE-BRIEF §1) ───────────────────────────
    // Consult the activity/gait/ACC evidence ALREADY computed before letting duration/
    // time-of-day unlock sleep-only analyses. accExtras (gait + sleep-stage consensus) is
    // computed once here and cached on the result so the UI/export reuse it (no 2nd pass).
    const _accEx =
      rec.deviceACC && rec.accFs && _accRateSrc(rec.deviceACC) !== 'assumed' && rec.deviceACC.length >= rec.accFs * 30 && accExtras
        ? accExtras(rec.deviceACC, rec.accFs, rec.t0Ms, _axisEndSec, epochs, stages)
        : null;
    const modeInfo = classifyMode(durSec, rec.t0Ms, _accEx, longRec, fileSpanSec, rec.indexBaseSec > 0);
    const ambulatory = modeInfo.ambulatory;

    // suppress-with-reason (NOT delete): a walk is not a sleep study, but consumers must
    // never hit a missing field — emit a present, explicitly-suppressed shape instead.
    const sleepSuppressed = ambulatory ? { suppressed: true, suppressedReason: modeInfo.suppressReason, stages: null } : null;
    const apneaSuppressed = ambulatory ? { reportable: false, suppressedReason: modeInfo.suppressReason, cvhrIndex: null } : null;

    // CVHR apnea screen is invalid under exercise → withhold the index/events. The HR series
    // is kept (heart rate IS valid for a walk); only the apnea interpretation is suppressed.
    const cvhr = ambulatory ? { index: null, events: [], hrSeries: cvhrRaw.hrSeries, resSeries: cvhrRaw.resSeries, M: cvhrRaw.M, suppressed: true, reason: null } : cvhrRaw;
    const hrvStab = longRec && !ambulatory ? hrvStability(epochs) : null; // Li/Kiyono 2026 (nocturnal-only)
    const surgeEsc = longRec && !ambulatory ? surgeEscalation(cvhrRaw.events, durSec, rec.indexBaseSec, tt, cvhrRaw.leftOut, cvhrRaw.fastDips) : null;

    // Cardiorespiratory coupling (EDR ⟷ RR) — RSA efficiency · CRC PLV · coupling strength.
    // Zero new sensors: EDR comes from the same ECG. Per-epoch PLV cross-references CVHR.
    const crc = cardiorespCoupling(nn, tt, int16, nnRef, fs, spec.respRate, epochs, nnCorr);
    if (crc && crc.epochCRC.length && cvhr.events.length) {
      const split = couplingBySurge(crc.epochCRC, cvhr.events, cvhrRaw.searched, cvhrRaw.fastDips);
      crc.plvDuringSurges = /** @type {any} */ (split.plvDuringSurges);
      crc.plvBaseline = /** @type {any} */ (split.plvBaseline);
    }
    // per-epoch respiratory-rate spread (EDR) — CPAPDex can flag resp-rate instability without airflow
    const respVals = epochs.filter((e) => e.resp != null && e.resp > 0).map((e) => e.resp);
    const respStats =
      respVals.length >= 3
        ? {
            n: respVals.length,
            min: +arrMin(respVals).toFixed(1),
            max: +arrMax(respVals).toFixed(1),
            median: _rmOrNull(median(respVals), 1),
            sd: _rmOrNull(std(respVals), 2)
          }
        : null;

    prog(94, 'Morphology · ectopy · rhythm…');
    let morph = null;
    if (global.ECGMorph) {
      try {
        /* ∅ THE ARTIFACT GATE THAT CLEANS HRV MUST REACH ECTOPY TOO. `beatConfidence` at :2791
           exists for exactly this case — its own comment: "a burst of spurious detections passes
           SQI≥0.30 INDIVIDUALLY yet is collectively nonsense … c<0.5 = confirmed artifact ⇒ drop, so
           it no longer inflates RMSSD/SDNN/epochs". The HRV path consults `_conf`; this call passed
           raw `sqi` and never did, so an empty strap was classified beat by beat.
           Found by Wren on the owner's 2026-09-22 night: 2,766 of 2,767 PVCs sit in the window where
           the H10 was off the body — 42 ventricular runs and bigeminy 396 from a strap on a table.
           `artifactSec` 6148 s = 102.5 min against an independently measured off-body window of
           102.2 min, so `_conf` already identified the right seconds and nothing consumed them here.
           Masking to 0 puts those beats below the classifier's SQI floor: they are not typed as
           ectopic, and (with the 'U' state below) they leave the burden denominator instead of
           diluting it. Both halves are required — the denominator fix ALONE moves this night
           7.93 % → 11.69 %, because it shrinks the denominator while the artifact numerator stands. */
        const _sqiMorph = Array.from(sqi);
        // the type floor reads `sqiType` (see `computeSQI`), under the same confidence mask
        const _sqiTypeMorph = Array.from(sqiType);
        let _maskedBeats = 0;
        for (let k = 0; k < _sqiMorph.length && k < peaks.length; k++) {
          if (_trust[k] < 0.5) {
            _sqiMorph[k] = 0;
            _sqiTypeMorph[k] = 0;
            _maskedBeats++;
          }
        }
        /* §∅ S2 (Tern batch 156) — the AF screen reads the same mask every other window engine
           reads. `nnRes.spansGap` is rr-aligned and was already on hand here, exactly as it was at
           the `detectCVHR` call above. Without it a 32-beat window that straddles a lead-off hole
           scored the absence as an irregular beat, which is the pattern the screen flags. */
        /* ∅ F2 — the blanking runs travel to morphology too. Until now the module took the gap mask
           and nothing else, so a median beat and a QTc window were built over samples the device
           never measured. The runs go in as the box wrote them, in SAMPLES on the raw axis that
           `refIdx` indexes — never the folded beat-axis seconds the epoch engine reads, which sit a
           whole dead time early. The module tests them through `ECGDSP.intersectsRun`. */
        morph = global.ECGMorph.analyze(int16, bp, fs, refIdx, rr, _sqiMorph, nnRes.spansGap, {
          blankSpans: rec.blankingSpans,
          sqiType: _sqiTypeMorph,
          times
        });
        /* Busit 0.3 answers the AF screen where its file is loaded. It reads the signal and finds its own
           beats, so it takes the array, the samples where a dropout was joined, and the runs that the
           device did not measure. The earlier rule on the RR intervals stays beside it as `rrRule`; in a
           realm without the file that rule is the answer, as before, and `engine` says which one spoke. */
        if (morph && global.ECGBusit) {
          const _rrRule = morph.af;
          const _g = Array.isArray(rec.gaps) ? rec.gaps.filter((g) => g && Number.isFinite(g.idx)) : [];
          const _busit = global.ECGBusit.screen(int16, fs, {
            cuts: _g.map((g) => g.idx),
            holes: Array.isArray(rec.blankingSpans) ? rec.blankingSpans.filter((s) => s && Number.isFinite(s.first) && Number.isFinite(s.n)).map((s) => [s.first, s.first + s.n]) : [],
            lostSec: _g.reduce((t, g) => t + (g.ms > 0 ? g.ms / 1000 : 0), 0)
          });
          morph.af = { ..._busit, rrRule: _rrRule };
        }
        /* ∅ A MASKED COUNT OF ZERO MUST MEAN THE GATE LOOKED — the same rule the export block
           below applies to `artifactSec`, at the second site that reads the same map. `_conf`
           answers trust 1 for every second when it could not calibrate (no per-beat SQI reached it,
           or the SQI carries no spread), so the `_trust[k] < 0.5` test above masks nothing and
           `beatsArtifactMasked` published 0 over a record whose artifact burden nobody measured. A
           0 is the legal answer for a worn clean night, which is why the two cannot be told apart:
           CLAUDE.md §∅. The MASK itself is unchanged — trust 1 is the only safe weight for a beat
           nobody examined, and no beat leaves the classifier on a guess. What refuses is the COUNT,
           which is a claim about what the gate found. The reason is `beatConfidence`'s own sentence,
           never a borrowed one, and `ecgBuildMeasurementBlocks` carries it to a reader. */
        if (morph) {
          /* What Klopytat needs beside the beats, for the page that runs it later. */
          morph.oppositeIdx = oppositeBeats(int16, fs, mainWave, oriented, refIdx);
          morph.beatMask = Uint8Array.from(_sqiMorph, (v, k) => (v === 0 && sqi[k] > 0 ? 1 : 0));
          morph.joins = (Array.isArray(rec.gaps) ? rec.gaps : []).filter((g) => g && Number.isFinite(g.idx)).map((g) => g.idx);
          morph.beatsArtifactMasked = _conf.calibrated ? _maskedBeats : null;
          morph.beatsArtifactMaskedReason = _conf.calibrated ? null : _conf.reason;
        }
      } catch {
        morph = null;
      }
    }

    prog(96, 'Ganglior events…');
    // per-epoch body position from companion ACC (mutates epochs → epoch.position; feeds event meta)
    const epochPos = stampEpochPositions(epochs, rec.deviceACC, rec.accFs, rec.t0Ms, _axisEndSec, _accRateSrc(rec.deviceACC));
    // Clock Contract §2.6: thread the real anchor (or null) — NEVER fabricate now(). A stampless
    // recording yields events with t:null/tMs:null, matching the export's startEpochMs:null.
    const events = gangliorEvents(cvhr, ambulatory ? [] : stages, rec.t0Ms != null ? rec.t0Ms : null, sqi, times, epochPos, _accEx ? _accEx.movementOnsets : null);

    // sleep stage summary — from the 30 s answer, and absent when the night holds no answer
    const _sm = _net.answer ? netStageMinutes(_net.answer, epochsRefused) : null;
    const stageMin = _sm ? _sm.stageMin : null;
    const unstagedMin = _sm ? _sm.unstagedMin : null;
    const totSleep = _sm ? _sm.totSleep : null;

    // validity tier
    const durMin = durSec == null ? null : durSec / 60;
    let tier, tierMsg;
    if (coveredSec == null && durMin != null) {
      /* ∅ 255 F2 — the file has a length and the beats cover none of it. The tier names that, with
         both numbers, and grades nothing from the file length. */
      tier = 'insufficient';
      tierMsg = `0 min of beat-covered time in a ${durMin.toFixed(0)}-min file${rec.indexBaseSec > 0 ? ' (cut edges left out)' : ''} — no interval is usable, so no validity tier can be graded`;
    } else if (durMin == null) {
      /* `null < 2` is true in JavaScript, so an unguarded first arm graded an untimed record
         "insufficient" and, worse, `durMin.toFixed(1)` published `0.0` min for it. The tier names
         the absence instead of grading a number nobody measured. */
      tier = 'insufficient';
      tierMsg = 'duration unmeasured — the beat series spans no time, so no validity tier can be graded';
    } else if (durMin < 2) {
      tier = 'insufficient';
      tierMsg = '< 2 min — HRV not reliable';
    } else if (durMin < 5) {
      tier = 'ultra-short';
      /* ∅ 255 I1 (Tern batch 255, unit EZ-1) — the word was "withheld", and the four figures publish.
         The message says what the record does: it annotates them. */
      tierMsg = 'Ultra-short: HR · rMSSD · pNN50 · SD1 · HF valid; SDNN/LF/VLF/LF:HF annotated — not reliable under 5 min';
    } else if (durMin < 90) {
      tier = 'short';
      tierMsg = '5-min standard: full short-term suite valid (Task Force 1996)';
    } else {
      tier = 'overnight';
      tierMsg = 'Overnight: + VLF · DFA α1 · CVHR/apnea · sleep staging';
    }
    /* TWO SHORTFALLS, TWO CLAUSES, EACH UNDER ITS OWN DIVISOR. `lowCoverage` now fires from either
       coverage number (`:3848`), so a single clause keyed on it would have printed "only 100 % beat
       coverage" on a file whose edge carried no beat at all. */
    if (nnRes.coveragePct != null && nnRes.coveragePct < 80 && spanSec != null && durMin != null) {
      tierMsg += ` · ⚠ only ${nnRes.coveragePct}% beat coverage across a ${(spanSec / 60).toFixed(0)}-min span (${nnRes.nGaps} gap${nnRes.nGaps === 1 ? '' : 's'}, ${(nnRes.gapSec / 60).toFixed(0)} min off-body) — metrics reflect the ${durMin.toFixed(0)} min of usable signal only`;
    }
    /* ∅ REDUCED COVERAGE ANNOTATES (owner ruling 2026-09-17). The beats of this record are one
       continuous stretch, so the tier still grades the usable signal — the file is what carries
       less than the grade describes, and the grade says so rather than hiding it. */
    if (edgeMaterial && durMin != null && fileSpanSec != null && uncoveredEdgeSec != null) {
      tierMsg += ` · ⚠ graded over ${durMin.toFixed(0)} min of beats inside a ${(fileSpanSec / 60).toFixed(0)}-min file${rec.indexBaseSec > 0 ? ' (cut edges left out)' : ''} — ${(uncoveredEdgeSec / 60).toFixed(0)} min of it carry no beat, so this tier describes the usable signal and not the recording`;
    }

    prog(100, 'Done');

    /* ONE converted array, referenced by both `times` and `timesSec` — see ANALYZE_UNITS. */
    const timesArr = Array.from(times);
    /* The RMSSD the ln is taken of: the epoch-median for a long record, the whole-record value
       otherwise. Hoisted so the choice is evaluated ONCE and its nullability is narrowed once. */
    const _lnSrc = longRec ? dispRm : rm;
    return {
      source: rec.source,
      fs,
      /* THE RATE BEFORE THE HOST DIVISION, forwarded through the SECOND reshape (residue row
         `2026-10-29-the-timing-block-publishes-every-fact-about-the-rate-except-the-rate`). `fs`
         above is what every consumer spends; a reader that wants to know whether the host axis
         moved it needs the number it moved FROM, and the comment on `hostAxis` at :3425 records
         what this reshape costs a field it does not name. */
      fsRaw: rec.fsRaw != null ? rec.fsRaw : null,
      /* §∅ — AND WHERE THAT RATE CAME FROM. Both producers already label it: the text parser writes
         `fsSource` in `ecgTimingResolve` and the canonical-frame branch of `compute` writes its own
         (`caller` or `assumed`). This reshape then dropped the label, so it reached no consumer and
         no export — an ASSUMED 130 and a measured 130 arrived at every reader as the same number.
         ABSENCE-SURVEY findings ca2996627891 (text) and c2a261aa410f (frame) are exactly that gap.
         Carried like `fsRaw` above, and `null` when a caller hands analyze a hand-built rec: an
         unlabelled rate has no provenance to report, and a default here would invent one. */
      fsSource: rec.fsSource != null ? rec.fsSource : null,
      durSec,
      // Carry the parsed clock end through analyze — like `offsetMin`, it is a property of the
      // RECORDING, not of the analysis, so analyze must pass it rather than re-derive it. Note the
      // `durSec` above is analyze's ACTIVE seconds (nnRes.activeSec), which is data-seconds by an even
      // stricter reading than the parser's n/fs — all the more reason the clock end must travel too.
      endEpochMs: rec.endEpochMs != null ? rec.endEpochMs : null,
      // …and the SEGMENTS inside that span (INTEGRATOR-GAP-AWARE-OVERLAP part 2). Also a property of
      // the recording, not the analysis — null whenever the link never dropped.
      coverage: ecgCoverage(rec),
      /* …and whether the validity sidecar BESIDE that recording went unread. Same rule as
         `endEpochMs` and `coverage` above: it is a property of the recording, so analyze carries it
         rather than leaving each consumer to re-derive it — and `ecgBuildNodeExport` is not the only
         caller that needs it. `null` whenever the sidecar parsed, or the parse ran without one, so
         the export's conditional key stays absent and no clean export moves a byte. */
      blankingSpansReason: rec && typeof rec.blankingSpansReason === 'string' && rec.blankingSpansReason ? rec.blankingSpansReason : null,
      /* …and the SEAM channel's state, carried for the same reason and from the same place. Unlike
         every key above this one is ALWAYS populated, because the owner ruled on 2026-11-05 that a
         night with no seam sidecar reads as seams UNKNOWN rather than as a night with none. */
      seams: _ecgSeamState(rec, _recSeamPlaced, _recSeamUnplaced),
      /* …and the RUN channel's state beside it, carried for the same reason and from the same place,
         and ALWAYS populated for the same one: a night with no run sidecar reads as blanking UNKNOWN
         rather than as a night with none. The signal-quality ledger (§3b) publishes it. */
      runs: _ecgRunsState(rec),
      durMin: durMin == null ? null : +durMin.toFixed(1),
      longRec,
      tier,
      tierMsg,
      mode: modeInfo.mode,
      modeLabel: modeInfo.modeLabel,
      modeWhy: modeInfo.modeWhy,
      modeConf: modeInfo.modeConf,
      ambulatory,
      accPresent: modeInfo.accPresent,
      activityScore: modeInfo.activityScore,
      activityScoreReason: modeInfo.activityScoreReason,
      activity: modeInfo.activity,
      sleepSuppressed,
      apneaSuppressed,
      _accEx,
      accPlacement: _accPl
        ? {
            ok: _accPl.offSec != null,
            offsetSec: _accPl.offSec,
            measuredOffsetSec: _accPl.measuredSec,
            reason: _accPl.reason
          }
        : null,
      // raw refs for canvas + charts
      int16,
      bp,
      peaks,
      refIdx,
      times: timesArr,
      sqi: Array.from(sqi),
      nn,
      tt,
      /* Unit-suffixed ALIASES of the five fields in ANALYZE_UNITS. They share the SAME reference as
         the legacy name — `timesArr` is the one converted array, not a second copy — so the two names
         cannot drift and the gate asserts IDENTITY rather than equality. New code should prefer these.
         `sqi`, `corrected`, `nnCorrected` and `nnConf` get no alias because they carry no unit. */
      units: ANALYZE_UNITS,
      timesSec: timesArr,
      ttSec: tt,
      nnMs: nn,
      nnMeasured: noInterval ? [] : _rrMeasured, // the intervals of `meanRR` and `sdnn`, read by `baevskySeries`
      peaksIdx: peaks,
      refIdxFrac: refIdx,
      corrected: Array.from(nnRes.corrected),
      // Filter-aligned twin of `corrected`, safe to publish beside nn/tt (see the loop above).
      nnCorrected: nnCorr,
      // Filter-aligned per-beat fused-hat confidence — same alignment contract as nnCorrected.
      nnConf,
      /* §∅, filter-aligned like the two above: 1 where interval i straddles a dropout or a beat the
         confidence filter removed. The headline rMSSD/SDNN already exclude these (`_gapPair` /
         `_rrOnly` above); until 2026-09-21 the mask stopped there and `validateRR`/`alignFirmwareRR`
         were handed the raw `nn` — a 20-minute dropout counted as one beat-to-beat interval made the
         export's `validation.dRMSSDPct` read 65 797.8 on 2026-09-03 (oracle-ecg-firmware-rr). Published
         so every consumer can exclude what the node itself calls a non-measurement. */
      nnSpansGap,
      /* Aligned with `nn`: 1 where the interval holds a step of the clock. Empty when there is no step.
         The RR file of the page reads it. No export carries it. */
      nnSpansSeam: _seamIv,
      /* ∅ F1/F2 — the two populations the MEASURED interval set leaves out beside the dropouts, each
         under its own name. `nNoIntervalSlots` counts the kept slots holding no interval at all, and
         it is 1 whenever raw beat 0 survived the confidence filter. `nSeamIntervals` counts the
         intervals that cross a clock seam. Both stand whatever `hrvAbsentReason` reads. */
      nNoIntervalSlots: _nNoIntSlots,
      nSeamIntervals,
      /* The stage formula's input, in the kept-beat frame — see its own block above. Published so the
         formula path is a reader of the analysis and never a second analysis. */
      stageBeats,
      // quality
      analyzablePct: nnRes.analyzablePct,
      /* §∅ — the refusals travel with the two fields they describe, because a surface that draws a
         dash owes the reader the cause of it. `buildNN` names each one. */
      analyzablePctReason: nnRes.analyzablePctReason,
      correctionRate: nnRes.correctionRate,
      hrvLowConfidence: _hrvConf.low,
      hrvLowConfidenceReason: _hrvConf.reason,
      nCorrected: nnRes.nCorrected,
      nEctopyCorrected: nnRes.nEctopyCorrected,
      nLongShortCorrected: nnRes.nLongShortCorrected,
      cleanBeatPct: nnRes.cleanBeatPct,
      coveragePct: nnRes.coveragePct,
      coveragePctReason: nnRes.coveragePctReason,
      /* Per-term means of the composite per-beat SQI (Do 5 step 1). Additive: `cleanBeatPct` above is
         a THRESHOLD count of the composite and cannot say WHICH term moved it, so a term pinned at 0
         and a term doing real work produce the same `cleanBeatPct` story. */
      sqiTerms,
      /* The file's own saturation rails (`ecgRails`), matched by magnitude, and how many samples sit
         at them over the WHOLE record. `absent: true` + `samples: null` is "unmeasured", never clean. */
      ecgRail,
      mainWave,
      /* ∅ F1 — the spans in which the amplifier reported no movement, on the SAMPLE axis the strip
         paints (`ecgFlatSpans`). The strip shades and labels them, and `flatSec` states how much of
         the record they cover, which the rich export publishes beside the other quality headlines. */
      flatSpans,
      flatSec: +flatSpans.reduce((a, b) => a + (b.t1 - b.t0), 0).toFixed(3),
      nGaps: nnRes.nGaps,
      /* ∅ A COUNT OF ZERO MUST MEAN THE GATE LOOKED. `beatConfidence` reports every second at
         trust 1 when it could not calibrate — no per-beat SQI reached it, or the SQI carries no
         spread — so the `c >= 0.5` loop drops nothing and `artifactSec` read 0 over a record whose
         artifact burden nobody measured. A 0 is the LEGAL answer for a clean night, which is why
         the two cannot be told apart: CLAUDE.md §∅. The map now states its own calibration, so the
         count refuses and names the cause. The dropped-beat FILTER is unchanged — trust 1 is the
         only safe weight for a beat nobody examined, and no beat is removed on a guess. */
      artifactSec: _conf.calibrated ? artifactSec : null,
      artifactSecReason: _conf.calibrated ? null : _conf.reason,
      artifactGate: { calibrated: !!_conf.calibrated, sqiSource: _conf.sqiSource || null, nSqi: _conf.nSqi != null ? _conf.nSqi : null },
      spanMin: spanSec == null ? null : +(spanSec / 60).toFixed(1),
      /* THE FILE'S OWN LENGTH, beside the span of its beats — see the measurement block at the top
         of `analyze`. `spanMin` is the beats, `activeMin` is the time between them, and neither is
         the length of the file. */
      fileSpanMin: fileSpanSec == null ? null : +(fileSpanSec / 60).toFixed(1),
      uncoveredEdgeMin: uncoveredEdgeSec == null ? null : +(uncoveredEdgeSec / 60).toFixed(1),
      fileCoveragePct,
      gapMin: +(nnRes.gapSec / 60).toFixed(1),
      activeMin: +(nnRes.activeSec / 60).toFixed(1),
      /* SECONDS, not minutes, beside two minute fields — deliberately. The spans this names are 2 to
         10 s each, and `+(9 / 60).toFixed(1)` reads 0.2 min, which hides exactly what the field
         exists to show. The unit is in the name. */
      shortGapSec: nnRes.shortGapSec,
      nShortGaps: nnRes.nShortGaps,
      nLongRR: nnRes.nLongRR,
      longestRR: nnRes.longestRR,
      lowCoverage,
      nBeats: N,
      meanSQI: +mean(Array.from(sqi)).toFixed(3),
      // time domain
      /* ∅ `hrvAbsentReason` names the one refusal that takes the whole statistic family at once. It is
         null on every record whose beats span time, so a reader tells that state from a measured 0. */
      hrvAbsentReason: zeroSpan ? 'zero-span' : noIntervalReason,
      hr: _iv(hr),
      meanRR: _iv(+meanRR.toFixed(1)),
      sdnn: _iv(+sdnn.toFixed(1)),
      /* The rich `ganglior.node-export` already routed this through `nz()` (null-or-non-finite → null,
         :6561), so the export shape was protected while `analyze`'s OWN return — what the renderer
         reads — was not. This brings the direct consumer up to the standard the export path kept. */
      rmssd: _zs(_rmOrNull(rm, 1)),
      pnn50: _zs(_rmOrNull(pn, 1)),
      pnn20: _zs(_rmOrNull(pn20, 1)),
      nn50: _zs(nn50c(nn, _gapPair)),
      cv: _iv(+((sdnn / meanRR) * 100).toFixed(2)),
      /* ∅ EVERY ORDER STATISTIC HERE READS THE CUT TRAIN. `maxRR` over the raw `nn` published the
         longest DROPOUT as the longest heart-beat interval — 74 000 ms on the 2026-08-25 H10 night —
         and `ecgdex-registry.js` describes the field as "Longest NN (post-clean)", which only the cut
         train makes true. The median and the quartiles carry the same spans in their upper tail. This
         is `meanRR`/`sdnn`'s own argument (`_base`, 300 lines above) applied to the rest of the row. */
      minRR: _iv(+arrMin(_base).toFixed(0)),
      maxRR: _iv(+arrMax(_base).toFixed(0)),
      /* The removed extreme, under its OWN name and never inside `maxRR`. `null` when the record is
         contiguous, so a reader can tell "nothing was cut" from "a span was cut". */
      maxRRGapSpanning: _zs(_cutRR.length ? +arrMax(_cutRR).toFixed(0) : null),
      medianRR: _iv(+median(_base).toFixed(0)),
      q25: _iv(+quant(_base, 0.25).toFixed(0)),
      q75: _iv(+quant(_base, 0.75).toFixed(0)),
      dispRm: _zs(dispRm),
      dispBasis,
      dispEpochsScored: epochs.length,
      dispSd: _dw(dispSd),
      dispHr: _dw(dispHr),
      dispHrReason,
      dispPn: _zs(dispPn),
      dispPn20: _zs(dispPn20),
      sdann,
      sdannReason,
      sdnnIdx,
      // poincaré
      sd1: _zs(sd1v),
      sd2: _zs(sd2v),
      sdsd: _zs(sdsdv),
      sd2Base: _zs(sd2v) == null ? null : sd2Base,
      guzikIndex: _zs(hra.guzik),
      portaIndex: _zs(hra.porta),
      hraOffLine: _zs(hra.offLine),
      hraReason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : hra.offLine ? null : HRA_NO_OFFLINE_REASON,
      /* `sd1v / (sd2v || 1)` is the same fabrication as `hfnu` below: with sd2v null the `|| 1`
         substitutes a denominator that was never measured, and `null / 1` is 0 in JS — so a
         refusal would have surfaced as a ratio of exactly 0.000. Both derived metrics refuse
         when either axis is absent.
         ∅ The ratio also refuses below `ECG_SD2_MIN_MS`. The retained `|| 1` divided by an invented
         1 ms, so a series with no long-axis spread published SD1 itself as the ratio. PulseDex
         refuses at the same floor (`PX_SD2_MIN_MS`). PpgDex refuses at 0.05 ms (`PPG_SD2_MIN_MS`),
         because it publishes one decimal. `ellArea` keeps its 0: a product over a measured zero width
         is a measured zero area. */
      sd1sd2: sd1v == null || sd2v == null || sd2v < ECG_SD2_MIN_MS ? null : +(sd1v / sd2v).toFixed(3),
      ellArea: zeroSpan || sd1v == null || sd2v == null ? null : +(Math.PI * sd1v * sd2v).toFixed(0),
      poincareNN,
      poincareSplice,
      poincarePairsCut: _pcCut,
      poincareRep: _pcRep,
      poincareRepTMin: repTMin,
      poincareRepIdx: repIdx,
      // frequency
      tp: _zs(spec.tp),
      hf: _zs(spec.hf),
      lf: _zs(spec.lf),
      vlf: _zs(spec.vlf),
      lfhf: _zs(spec.lfhf),
      /* MET-8e — the band peaks and VHF ride the spectrum that ran, and refuse with it. */
      lfPeakHz: _zs(spec.lfPeakHz ?? null),
      hfPeakHz: _zs(spec.hfPeakHz ?? null),
      vhf: _zs(spec.vhf ?? null),
      lfPeakReason: zeroSpan ? 'zero-span' : spec.lfPeakHz != null ? null : spec.lfPeakReason || spec.bandsAbsentReason || null,
      hfPeakReason: zeroSpan ? 'zero-span' : spec.hfPeakHz != null ? null : spec.hfPeakReason || spec.bandsAbsentReason || null,
      vhfReason: zeroSpan ? 'zero-span' : spec.vhf != null ? null : spec.vhfReason || spec.bandsAbsentReason || null,
      /* MET-8f — ULF over the whole record, behind its 24 h span gate. */
      ulf: ulfR.ulf,
      ulfSpanH: ulfR.spanH,
      ulfBins: ulfR.bins,
      ulfReason: ulfR.reason,
      respRate: spec.respRate,
      /* The reason travels with the refusal, so a surface prints WHY rather than a blank. The epoch
         path builds its own `spec`, so an absent median carries its own sentence. */
      /* ∅ S2 — the PUBLISHED band is what the reason explains, so the family refusals come first.
         `lfhf` keeps its own refusal, because a ratio over a measured zero HF is a third fact. */
      /* ∅ 239 S2, and F2 (Tern batch 255) — THE SPECTRUM NAMES ITS OWN REFUSAL UNDER A BLANKING RUN.
         The transform reads `_rrOnly` and the epochs, never `_base`, and a blanking run is filtered
         out of `_base` alone. A dropout and a seam interval leave `_rrOnly` also, so an empty set
         takes the reason of the interval family, which names the cause. */
      bandsAbsentReason: zeroSpan ? 'zero-span' : _rrOnly.length < 2 ? noIntervalReason : spec.tp != null ? null : spec.bandsAbsentReason || null,
      respRateReason: spec.respRate != null ? null : spec.respRateReason || 'no 5-min epoch produced a respiratory estimate',
      respStats,
      // §10 names the scale, and ∅ S3 makes the name the transform that RAN (see the three arms above).
      specWindow: /** @type {any} */ (spec).window || null,
      /* The curve for the spectrum chart (`nightSpectrum`). It is null when the bands are null, and
         `bandsAbsentReason` names why. It is a page field: no export reads it. */
      spectrum: _zs((spec.tp != null && /** @type {any} */ (spec).curve) || null),
      specBasis: /** @type {any} */ (spec).basis || null,
      specWindows: /** @type {any} */ (spec).windows != null ? /** @type {any} */ (spec).windows : null,
      specRefusedWindows: /** @type {any} */ (spec).refusedWindows != null ? /** @type {any} */ (spec).refusedWindows : null,
      /* 🔴 THE `|| 1` WAS THE WHOLE DEFECT, and it is worth naming precisely. With hf and lf both
         absent the expression read `null / (null + null || 1) * 100` — `null + null` is 0, `0 || 1`
         is 1, `null / 1` is 0 — producing a clean `0.0 %` on a `validated`-tier metric from an
         input that was never transformed.
         ∅ A MEASURED hf + lf === 0 REFUSES TOO (ruling #8826). The two shares partition one total,
         so they sum to 100. Over no power they published 0.0 and 0.0: a share of nothing is not a
         share. `hf`, `lf` and `tp` stay published as their measured zeros. `lfhf` guards itself
         on the unrounded HF. */
      hfnu: _zs(nuOf(spec.hf, spec.lf)),
      lfnu: _zs(nuOf(spec.lf, spec.hf)),
      // non-linear
      dfa1: _zs(dfa1),
      dfa2: _zs(dfa2),
      sampen: _zs(sampen),
      /* §∅ a null carries a NAMED reason, never a borrowed one — and `repLongestRun` is the figure
         both reasons are decided from, published so a reader can check the decision. A zero-span
         record refuses both above, so it names that refusal and never the dropout reason. */
      dfa1Reason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : dfa1Reason,
      dfa2Reason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : dfa2Reason,
      sampenReason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : sampenReason,
      repLongestRun: repSeg.length ? _repLongest : null,
      symDyn0V: _zs(symDyn.p0V),
      symDyn1V: _zs(symDyn.p1V),
      symDyn2LV: _zs(symDyn.p2LV),
      symDyn2UV: _zs(symDyn.p2UV),
      symDynWords: _zs(symDyn.words),
      symDynReason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : symDyn.reason,
      symDynWindow: repIdx != null ? 'representative-5min' : 'whole-record',
      mseCI: _zs(mse.ci),
      mseCurve: _zs(mse.curve),
      mseN: mse.n,
      mseReason: zeroSpan ? ZERO_SPAN_NONLINEAR_REASON : mse.reason,
      triIdx: _iv(triIdx),
      tinn: _iv(tinnMs),
      dc: _zs(dc),
      ac: _zs(ac),
      pip: _zs(frag.pip),
      ials: _zs(frag.ials),
      pss: _zs(frag.pss),
      /* Guarded exactly as HRVDex guards its own (`hrvdex-dsp.js`: `r._rmssd > 0 ? Math.log(...) : NaN`).
         Math.log(0) is -Infinity and Math.log(null) is -Infinity too, and `JSON.stringify` renders
         -Infinity as `null` — so an unguarded sink shipped a JSON export that LOOKED like clean absence
         while the live object handed the renderer -Infinity. `<= 0` covers both absence and a legal 0. */
      lnrmssd: _lnSrc == null || _lnSrc <= 0 ? null : +Math.log(_lnSrc).toFixed(3),
      /* §∅: a null carries a NAMED reason, never a borrowed one. */
      rmssdAbsentReason: zeroSpan ? 'zero-span' : rm == null ? 'no-successive-pairs' : null,
      // epochs + sleep + cvhr + events
      epochs,
      epochsRefused,
      /* The before-and-after of the epoch population (§6). Always present, so the table never has to
         guess whether the second pass ran; `applied: false` says it did not and why. */
      sidecarEpochEffect,
      stages,
      stageMin,
      unstagedMin,
      totSleep,
      /* The 30 s answer of the network, and the reason when a long recording holds no stage. */
      stageNet: _net.answer,
      stagesReason: longRec ? _net.reason || (_sm ? _sm.reason : null) : null,
      // `denomSec` rides along (F3): this reshape is an ALLOWLIST, so a field detectCVHR returns and
      // the export reads is dead unless it is named here — the analyze-level assertion is what shows it.
      /* `reason` rides along too. A refusal the allowlist drops reaches the reader as a bare `null`,
         and the mirror-window exclusion can refuse the index on a short record. PpgDex has published
         `cvhrReason` since its own parity work; this side had no channel at all. */
      cvhr: {
        index: cvhr.index,
        events: cvhr.events,
        hrSeries: cvhr.hrSeries,
        resSeries: cvhr.resSeries,
        denomSec: cvhr.denomSec,
        // absent on a refusal: that series is empty, so it has no second to give a cause for
        ...(cvhrRaw.hrAbsentSec ? { hrAbsent: cvhrRaw.hrAbsent, hrAbsentSec: cvhrRaw.hrAbsentSec, skipped: cvhrRaw.skipped } : {}),
        ...(cvhr.reason ? { reason: cvhr.reason } : {})
      },
      hrvStab,
      surgeEsc,
      crc,
      events,
      // morphology · ectopy · rhythm · AF screen
      morph,
      // device cross-check inputs (synthetic carries ground truth)
      deviceRR: rec.deviceRR || null,
      deviceHR: rec.deviceHR || null,
      deviceACC: rec.deviceACC || null,
      accFs: rec.accFs || null,
      accFsSource: _accRateSrc(rec.deviceACC),
      /* ∅ A ZERO STAMP IS A STAMP. `|| null` published `startEpochMs: null` for a recording whose
         anchor the caller gave as 0, which is floating 1970-01-01T00:00:00 and a legal `tMs` under
         Clock Contract §1. The sibling stamp in this same reshape already reads
         `endEpochMs: rec.endEpochMs != null ? rec.endEpochMs : null` (`:3627`), and the event
         builder already takes `rec.t0Ms != null ? rec.t0Ms : null` (`:3570`), so this line was the
         straggler of the three. The `|| 0` reads at `:1335`, `:3100`, `:3135` and `:3534` STAY,
         because 0 is the correct base for a relative time and `0 || 0` is 0. */
      t0Ms: rec.t0Ms != null ? rec.t0Ms : null,
      /* TIMING PROVENANCE, carried through the reshape (H10-2019-ORIGIN, 2026-09-01). Like `endEpochMs`
         above these are properties of the RECORDING, not of the analysis — and until this line they
         were DROPPED here, which made `ecgBuildNodeExport`'s `recording.hostAxis` block (HOSTAXIS-
         STABILITY §4.2) dead on every real path: `compute()` and the app both route parse → analyze →
         buildNodeExport, so `r.hostAxis` was always undefined and no shipped export ever carried it
         (verified on the 2026-09-01 refolded corpus — zero `hostAxis`/`timingSource` keys). The same
         reshape-drop class trio-batch's PPG merge already fixed (WEARABLE-HOST-AXIS-FOLLOWUPS §F3),
         one node over. A reshape that renames fields must forward the ones it does not rename. */
      hostAxis: rec.hostAxis || null,
      driftProfile: rec.driftProfile || null,
      /* The ledger below needs to know WHICH WRITER produced the file, and the ECG text of the two is
         identical — so the origin travels on the record and this allowlist must name it. */
      captureOrigin: rec.captureOrigin || null,
      tMsCorrected: rec.tMsCorrected === true,
      deviceEpoch: rec.deviceEpoch || null,
      clockResyncs: rec.clockResyncs || null
    };
  }

  // ─── self-RR vs device-RR validation ─────────────────────────────────────────
  // Malik 20% local-median correction — same rule buildNN now applies to selfNN, so the
  // comparison is corrected-vs-corrected (apples-to-apples). Without this, a device that
  // leaves ectopy/missed-beats in its RR (Polar does) shows a false 40%+ rMSSD "mismatch".
  // The 300–2000ms range gate MUST match buildNN's (ECGDex's documented window, Task Force
  // 30–200 bpm — audits/DEX-DSP-AUDIT-BEATS-ARTIFACT.md) or the comparison is NOT actually
  // apples-to-apples: this used to read 2200 while buildNN corrected selfNN at 2000, so a
  // device beat in the 2000–2200 band survived where its self twin was clamped, biasing
  // dRMSSD/dSDNN. (PulseDex deliberately uses 2200 — a per-signal divergence for athlete
  // RR-file bradycardia, NOT a value ECGDex should adopt.)
  function _malikCorrect(vals) {
    const n = vals.length,
      out = vals.slice(),
      W = 5;
    const steady = _steadyRhythm(vals, 0.2, () => true); // the rule of buildNN, so both series keep the same beats
    let nc = 0;
    const meds = new Float64Array(n),
      hard = new Uint8Array(n),
      old = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const seg = [];
      for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) {
        if (j !== i && (_rrInRange(vals[j]) || steady[j])) seg.push(vals[j]);
      }
      const med = seg.length ? median(seg) : 0;
      meds[i] = med;
      hard[i] = !steady[i] && !_rrInRange(vals[i]) ? 1 : 0;
      old[i] = hard[i] || (med && Math.abs(vals[i] - med) / med > 0.2) ? 1 : 0;
    }
    /* The jump limit of buildNN. Without it the strap lost the beats of a slow swing that the ECG kept,
       and two equal series read as a mismatch. */
    const _jl = _ecJumpLimit(vals, old, meds, hard);
    for (let i = 0; i < n; i++) {
      const med = meds[i];
      if (hard[i] || (old[i] && !(_jl && Math.max(Math.abs(_jl.d[i]), Math.abs(_jl.d[i + 1])) <= _jl.th[i]))) {
        /* ⚠️ `|| 1000` was a FABRICATION — a hardcoded 60 bpm written into the DEVICE series exactly
           where the ±5-beat neighbourhood held nothing to interpolate from, and it then flowed into
           devRMSSD, devSDNN and every self-vs-device delta this function reports. buildNN's twin
           already states the rule for the self series: keep the measured value and FLAG it, which
           says "do not trust this" without inventing a heart rate. Same order of fallbacks as the
           twin — local median, then the neighbour either side — and `nc` still counts the beat, so
           `devEctopyCorrected` reports it. */
        /* API sweep F042 — as in the twin, a neighbour fills the slot only when it is itself an
           interval in 300-2000 ms. Else the slot keeps its measured value, and `nc` counts it. */
        const _inRange = (v) => typeof v === 'number' && v >= 300 && v <= 2000;
        const repl = med || (_inRange(out[i - 1]) ? out[i - 1] : _inRange(vals[i + 1]) ? vals[i + 1] : 0);
        if (repl) out[i] = repl;
        nc++;
      }
    }
    return { out, nc };
  }
  function validateRR(selfNN, deviceRR) {
    if (!deviceRR || !deviceRR.length) return null;
    const devRaw = deviceRR.map((d) => d.rr);
    /* ∅ THE DEVICE POPULATION IS THE FINITE INTERVALS, AND AN ALL-ABSENT SERIES VALIDATES NOTHING.
       A null interval is not a beat interval, and three arithmetic steps turned a series of them
       into a measured panel of zeros. `_malikCorrect` finds `null < 300` true, so it flags every
       beat and replaces none (`med || out[i-1] || vals[i+1]` is falsy on an absent neighbourhood).
       `rmssd` then counts each pair as eligible, because `null - null` is 0 and the squared sum
       stays 0 — so it answered 0 rather than null, which is how the one refusal already in this
       function was bypassed. `std` and `mean` answered 0 the same way, and `60000 / 0` published
       `devHR: Infinity` through `.toFixed(1)`. A comparison against an unmeasured reference is not
       a small difference, it is NO comparison (the `_pctDiff` note above states the same rule). */
    const devFinite = devRaw.filter((v) => Number.isFinite(v));
    const devAbsent = devRaw.length - devFinite.length;
    const devC = _malikCorrect(devFinite); // correct device RR the same way as selfNN
    const devVals = devC.out;
    const devOK = devVals.length > 0;
    const selfRMSSD = rmssd(selfNN),
      devRMSSD = devOK ? rmssd(devVals) : null;
    const selfSDNN = std(selfNN),
      devSDNN = devOK ? std(devVals) : null;
    const selfMean = selfNN.length ? mean(selfNN) : null,
      devMean = devOK ? mean(devVals) : null;
    return {
      nSelf: selfNN.length,
      nDev: devVals.length,
      /* Present only when the device series carried an absence, so a clean night keeps its bytes. */
      ...(devAbsent ? { nDevAbsent: devAbsent } : {}),
      ...(devOK ? {} : { devReason: 'no device interval in the series was finite — there is nothing to validate against' }),
      devEctopyCorrected: devOK ? devC.nc : null,
      devRawRMSSD: devOK ? _rmOrNull(rmssd(devFinite), 1) : null,
      selfRMSSD: _rmOrNull(selfRMSSD, 1),
      devRMSSD: _rmOrNull(devRMSSD, 1),
      dRMSSD: _pctDiff(selfRMSSD, devRMSSD, 1),
      selfSDNN: _rmOrNull(selfSDNN, 1),
      devSDNN: _rmOrNull(devSDNN, 1),
      dSDNN: _pctDiff(selfSDNN, devSDNN, 1),
      selfMean: _rmOrNull(selfMean, 1),
      devMean: _rmOrNull(devMean, 1),
      dMean: _pctDiff(selfMean, devMean, 2),
      /* A rate over an absent or zero mean interval is a division, not a measurement — `60000 / 0`
         is Infinity and `.toFixed(1)` stringifies it as "Infinity". */
      selfHR: selfMean != null && selfMean > 0 ? +(60000 / selfMean).toFixed(1) : null,
      devHR: devMean != null && devMean > 0 ? +(60000 / devMean).toFixed(1) : null
    };
  }

  /* ONE TRAIN FOR EVERY COMPARISON WITH THE STRAP (JAY-ECG-1). An interval that spans a dropout is
     no interval, and `validateRR` cannot see that: it receives numbers alone. The export cut those
     intervals and the validation card and the cohort worker did not, so one dropout graded the
     detector "off" on a night that agreed with the strap. Every caller comes here, and no caller
     gives `validateRR` a node train itself. */
  function validateNight(r, deviceRR) {
    if (!r || !Array.isArray(r.nn)) return null;
    const dev = deviceRR || r.deviceRR;
    const mask = Array.isArray(r.nnSpansGap) && r.nnSpansGap.length === r.nn.length ? r.nnSpansGap : null;
    const nn = mask ? r.nn.filter((_, i) => !mask[i]) : r.nn;
    const v = validateRR(nn, dev);
    return v ? { v, nn, gapCutBeats: r.nn.length - nn.length } : null;
  }

  /* THE RECORD'S OWN DOUBT ABOUT ITS HRV (JAY-ECG-6). A record of random noise read "ANS Readiness
     94 · Primed": the score knew the rMSSD and nothing about the beats under it. The two limits are
     the PpgDex rule (`hrvLowConfidence` there): under 60 % of the night analyzable, or more than
     20 % of the intervals replaced. An absent share is doubt too, and it is named as absent. The
     number stays; the grade and the verdict words do not. */
  const HRV_MIN_ANALYZABLE_PCT = 60,
    HRV_MAX_CORRECTED_PCT = 20;
  function hrvConfidence(analyzablePct, correctionRate) {
    const why = [];
    if (!Number.isFinite(analyzablePct)) why.push('the analyzable share was not measured');
    else if (analyzablePct < HRV_MIN_ANALYZABLE_PCT) why.push('only ' + analyzablePct + '% of the record is analyzable (limit ' + HRV_MIN_ANALYZABLE_PCT + '%)');
    if (!Number.isFinite(correctionRate)) why.push('the correction rate was not measured');
    else if (correctionRate > HRV_MAX_CORRECTED_PCT) why.push(correctionRate + '% of the intervals were replaced (limit ' + HRV_MAX_CORRECTED_PCT + '%)');
    return { low: why.length > 0, reason: why.length ? why.join(' · ') : null };
  }

  /* ── PER-BEAT alignment against the strap's OWN detector (2026-08-13) ───────────────────────────
     `validateRR` above compares WHOLE-RECORD summaries — beats, mean, RMSSD, SDNN. Those agree on a
     night whose beat-to-beat correspondence has quietly fallen apart, because a summary is invariant
     to which beat matched which. This pairs them BEAT BY BEAT, which is a different and stricter
     question, and it is the one that exposes a decaying match.

     WHY INDEX ALIGNMENT AND NOT TIMESTAMPS. The H10 `_RR.txt` header is `Phone timestamp;RR-interval
     [ms]` — the stamps are ARRIVAL times, so differencing against them measures BLE batching, not the
     detector. Measured on 2026-08-10: arrival-gap minus device-reported RR has median −79 ms, SD
     299 ms, p1–p99 spread 1275 ms. If the intervals were arrival-differenced that would be ~0; it is
     Polar's RR batching. So the VALUES are device-measured even though the AXIS is not, and the
     correct move is to ignore the stamps entirely and align the two interval series by INDEX.
     (A first attempt reconstructed the device train by cumulating from one arrival-stamped anchor. It
     drifted 510 ms across a night and paired 63.6 %. Index alignment needs no axis, so the
     arrival-only header stops mattering — which is also why the same exclusion applied to PpgDex's
     `_PPI.txt` is about the AXIS, not about the intervals.)

     ⚠️ A SINGLE GLOBAL OFFSET IS NOT SUFFICIENT, AND ASSUMING ONE FLATTERS THE RESULT. The two trains
     differ by a handful of beats over a night (17 848 self vs 17 881 device on the reference file), and
     that surplus is NOT necessarily at the ends. If any of it is distributed, the pairing decays with
     beat index and every downstream statistic is computed on progressively mismatched pairs. Measured
     on that same file: the best offset re-fits to 35 on the first two thirds and 33 on the last, and
     the median |self − device| interval difference by decile runs

         2.36  2.33  2.22  2.27  2.31  |  16.93  17.26  25.94  27.76  30.79   ms
         (p90: 5.4 ... 5.6 flat)       |  (p90 rising to 91.0)

     — flat for half the night, then climbing monotonically. The whole-night median still reads a
     healthy 4.88 ms and the beat COUNTS still match to 33 in 17 848, so neither `validateRR` nor any
     existing gate can see it. Only the index-vs-index view can.
     Therefore the offset is re-fitted per window and the decay is REPORTED, never averaged over. A
     comparison whose pairing silently degrades produces a number rather than an error, which is the
     failure mode this suite keeps paying for. */
  const RR_ALIGN_MAX_OFFSET = 60; // beats; beyond this the two files are not the same recording
  const RR_ALIGN_MIN_PAIRS = 300; // per window, for a median to mean anything
  const RR_ALIGN_WINDOWS = 10; // deciles — enough to see a trend, few enough to stay populated
  const RR_ALIGN_PLAUSIBLE_MS = 500; // a pair further apart than this is not the same beat
  function _rrBestOffset(selfNN, dev, lo, hi) {
    let bo = null,
      bs = Infinity;
    for (let off = -RR_ALIGN_MAX_OFFSET; off <= RR_ALIGN_MAX_OFFSET; off++) {
      const d = [];
      for (let i = Math.max(lo, -off); i < Math.min(hi, dev.length - off); i++) {
        const v = selfNN[i] - dev[i + off];
        if (Math.abs(v) < RR_ALIGN_PLAUSIBLE_MS) d.push(Math.abs(v));
      }
      if (d.length < RR_ALIGN_MIN_PAIRS) continue;
      const med = median(d);
      if (med < bs) {
        bs = med;
        bo = off;
      }
    }
    return bo == null ? null : { offset: bo, medianAbsMs: +bs.toFixed(2) };
  }
  /* INTEGRATOR-COMPARATORS A3 — THE SAME COMPARISON OVER THE NIGHT, one point for each 5-minute epoch.
     `alignFirmwareRR` fits one offset for the recording, so one lost beat slides every later pair. Here
     each minute gets an offset of its own, among the device rows that the host received near it. A lost
     beat then costs its own minute only.
     The fit takes the offset with the smallest difference, so a printed difference is a LOWER bound.
     An interval that the Malik gate replaced, or that spans a dropout, is not a measurement and gets no
     pair. The device row keeps its raw value for the same reason.
     ∅ An epoch with too few pairs has null differences and a reason, and it keeps both beat counts.
     An epoch that the epoch engine refused keeps its place, with null values and the engine's reason.
     A mask that is absent or has another length cannot say which intervals are measurements, so the
     comparison refuses: `interval-mask-absent`.
     `wrongAbsMs` is THE FLOOR: the same fit against the firmware rows from 5 minutes before and after,
     which hold other beats. It says what the fit gives when no beat matches, so `absMs` shows agreement
     only when it is far below it. A side counts when it pairs 60 % of the measured intervals of the epoch.
     `nWrongPair` is the count behind it. ∅ null when neither side has enough pairs. */
  const RR_EPOCH_WRONG_SEC = 300;
  const RR_EPOCH_PIECE_SEC = 60;
  const RR_EPOCH_PAD_MS = 8000; // the strap delivers a row about 2.5 s late, and the lag steps by seconds
  const RR_EPOCH_CAP_MS = 100; // in the fit only: one wild pair must not choose the offset
  const RR_EPOCH_MIN_SHARE = 0.6; // of the measured intervals of the minute, and of the epoch
  function _rrPieceDiffs(self, dev) {
    const need = Math.max(10, Math.ceil(RR_EPOCH_MIN_SHARE * self.filter((v) => v != null).length));
    let best = null,
      cost = Infinity;
    for (let off = -self.length + 1; off < dev.length; off++) {
      const d = [];
      let c = 0;
      for (let i = Math.max(0, -off); i < self.length && i + off < dev.length; i++) {
        if (self[i] == null) continue;
        const v = self[i] - dev[i + off];
        d.push(v);
        c += Math.min(RR_EPOCH_CAP_MS, Math.abs(v));
      }
      if (d.length < need || c / d.length >= cost) continue;
      cost = c / d.length;
      best = d;
    }
    return best;
  }
  function firmwareRREpochs(r) {
    if (!r || r.t0Ms == null || !Array.isArray(r.epochs) || !r.deviceRR || !r.nn || !r.tt || r.tt.length !== r.nn.length) return null;
    const dev = Array.from(r.deviceRR)
      .filter((d) => d && Number.isFinite(d.tsMs) && Number.isFinite(d.rr))
      .sort((a, b) => a.tsMs - b.tsMs);
    if (!dev.length) return null;
    const epochSec = 300;
    const sampleMs = r.fs > 0 ? +(1000 / r.fs).toFixed(2) : null;
    if ([r.nnCorrected, r.nnSpansGap].some((m) => !m || m.length !== r.nn.length)) return { epochSec, sampleMs, pts: [], reason: 'interval-mask-absent' };
    const inside = (lo, hi) => dev.filter((d) => d.tsMs >= lo && d.tsMs < hi).map((d) => d.rr);
    const mid = (a) => +median(a).toFixed(2);
    const pts = r.epochs.map((e) => {
      const tMs = ecgEpochMs(r, e);
      let nSelf = 0,
        d = [],
        before = [],
        after = [];
      for (let s = e.startSec; s < e.startSec + epochSec; s += RR_EPOCH_PIECE_SEC) {
        const self = [];
        for (let i = 0; i < r.tt.length; i++) {
          if (r.tt[i] < s || r.tt[i] >= s + RR_EPOCH_PIECE_SEC) continue;
          // beat 0 has no interval of its own: the detector copies the next one into it
          self.push(i === 0 || r.nnCorrected[i] || r.nnSpansGap[i] || !Number.isFinite(r.nn[i]) ? null : r.nn[i]);
        }
        nSelf += self.filter((v) => v != null).length;
        const lo = r.t0Ms + s * 1000;
        const near = (shiftSec) => _rrPieceDiffs(self, inside(lo + shiftSec * 1000 - RR_EPOCH_PAD_MS, lo + (shiftSec + RR_EPOCH_PIECE_SEC) * 1000 + RR_EPOCH_PAD_MS)) || [];
        d = d.concat(near(0));
        before = before.concat(near(-RR_EPOCH_WRONG_SEC));
        after = after.concat(near(RR_EPOCH_WRONG_SEC));
      }
      const enough = (s) => (s.length && s.length >= RR_EPOCH_MIN_SHARE * nSelf ? s : []);
      const wrong = enough(before).concat(enough(after));
      const open = r.t0Ms + e.startSec * 1000;
      const nDev = inside(open, open + epochSec * 1000).length;
      const reason = !nDev && !nSelf ? 'no-interval-on-either-side' : !nDev ? 'no-firmware-interval' : !nSelf ? 'no-measured-interval' : d.length < RR_EPOCH_MIN_SHARE * nSelf ? 'too-few-pairs' : null;
      return Object.assign(
        {
          tMs,
          nSelf,
          nDev,
          nPair: d.length,
          diffMs: reason ? null : mid(d),
          absMs: reason ? null : mid(d.map(Math.abs)),
          wrongAbsMs: reason || !wrong.length ? null : mid(wrong.map(Math.abs)),
          nWrongPair: reason ? null : wrong.length
        },
        reason ? { reason } : {}
      );
    });
    for (const e of r.epochsRefused || [])
      pts.push({ tMs: Math.round(r.t0Ms + e.tMin * 60000), nSelf: null, nDev: null, nPair: null, diffMs: null, absMs: null, wrongAbsMs: null, nWrongPair: null, reason: e.reason });
    pts.sort((a, b) => a.tMs - b.tMs);
    return { epochSec, sampleMs, pts };
  }
  function alignFirmwareRR(selfNN, deviceRR, opts) {
    /* THE RELATIVE TEST NEEDS AN ABSOLUTE FLOOR, or it calls sub-sample noise a defect. Two detectors
       reading the same ECG cannot disagree by less than the sampling interval in any meaningful sense —
       an R-peak lands on a sample. Observed: one file rises 2.27 -> 6.96 ms, a 3.07x jump that trips a
       purely relative rule, while 6.96 ms is still INSIDE one sample at 130.04 Hz (7.69 ms). Against
       that, the genuine decays reach 25-50 ms, i.e. 3-7 samples. So a window must exceed BOTH 3x the
       recording's own best AND one sample period to count. `fs` defaults to the H10's nominal rate when
       the caller does not supply it — the floor is then approximate, which is stated rather than
       hidden, and a caller with the real `fs` should pass it. */
    const fs = opts && opts.fs > 0 ? opts.fs : 130;
    const sampleMs = 1000 / fs;
    if (!selfNN || !deviceRR || selfNN.length < RR_ALIGN_MIN_PAIRS || deviceRR.length < RR_ALIGN_MIN_PAIRS) return null;
    const dev = deviceRR.map((d) => d.rr).filter((v) => v > 250 && v < 2500);
    if (dev.length < RR_ALIGN_MIN_PAIRS) return null;
    const N = selfNN.length;
    const whole = _rrBestOffset(selfNN, dev, 0, N);
    if (!whole) return null;
    // Re-fit per third. Agreement is the licence to treat one offset as global.
    const T = Math.floor(N / 3);
    const thirds = [_rrBestOffset(selfNN, dev, 0, T), _rrBestOffset(selfNN, dev, T, 2 * T), _rrBestOffset(selfNN, dev, 2 * T, N)];
    // Built explicitly: `.filter(Boolean)` is not a type predicate, so the nulls a refused third
    // legitimately produces stay in the element type and `.offset` reads as possibly-null.
    const offs = [];
    for (const t of thirds) if (t) offs.push(t.offset);
    const offsetStable = offs.length === 3 && offs[0] === offs[1] && offs[1] === offs[2];
    // Per-decile |difference| at the global offset: the FAN is what a single median hides.
    const g = whole.offset,
      step = Math.floor(N / RR_ALIGN_WINDOWS),
      byWindow = [];
    for (let k = 0; k < RR_ALIGN_WINDOWS; k++) {
      const d = [];
      for (let i = Math.max(k * step, -g); i < Math.min((k + 1) * step, dev.length - g); i++) {
        const v = selfNN[i] - dev[i + g];
        if (Math.abs(v) < RR_ALIGN_PLAUSIBLE_MS) d.push(Math.abs(v));
      }
      if (!d.length) {
        byWindow.push(null);
        continue;
      }
      byWindow.push(+median(d).toFixed(2));
    }
    const seen = byWindow.filter((v) => v != null);
    /* THE BASELINE IS THE BEST WINDOW, NOT THE FIRST. Comparing against the first window assumes the
       degradation is a suffix, and it is not always: on 2026-07-25 the pairing is BAD at the start
       (17.47, 18.71), clean through the middle (~2.5), and bad again at the end (20.24). Using the
       first window as the reference made that file's own worst data the yardstick, so nothing exceeded
       3x it and the verdict read "uniform". The minimum is what the strap achieves when the match
       holds, which is the only per-recording baseline that survives a bad start, a bad end, or both.
       Per-recording rather than a fixed bound because a noisier strap simply starts higher, and that
       is not a decay. 3x separates the two populations actually observed: the flat regions sit at
       2.0-2.8 ms across every file, the degraded ones at 13-31. */
    const best = seen.length ? Math.min.apply(null, seen) : null;
    const worst = seen.length ? Math.max.apply(null, seen) : null;
    /* TOLERANCE IS THE LOOSER OF (3x best) AND ONE SAMPLE. Two reasons, and the second is not academic:
       a difference below the sampling interval is not a detectable disagreement at all, and a very good
       match drives 3x best toward zero — on a synthetic with an exact match it IS zero, so a purely
       relative band would call a perfect recording non-uniform. */
    // Infinity, not null, when there is nothing to compare: it keeps `tol` a NUMBER so every later
    // comparison is total, and an empty window set makes both branches below false anyway.
    const tol = best != null ? Math.max(3 * best, sampleMs) : Infinity;
    const nonUniform = best != null && worst != null && worst > tol;
    /* The LONGEST CONTIGUOUS RUN within tolerance, not a prefix — same reason. A consumer wanting one
       trustworthy stretch needs where it is, not merely how long it is, so both ends are reported. */
    // -1 sentinels rather than nulls: the run length is the comparison, and tracking it as a NUMBER
    // avoids arithmetic on possibly-null bounds (which `checkJs` cannot narrow through a short-circuit).
    let runFrom = -1,
      runTo = -1,
      bestLen = 0,
      curFrom = -1;
    for (let k = 0; k <= byWindow.length; k++) {
      const w = k < byWindow.length ? byWindow[k] : null; // hoisted: element access is not narrowed
      const okk = w != null && w <= tol;
      if (okk && curFrom < 0) curFrom = k;
      if (!okk && curFrom >= 0) {
        const len = k - curFrom;
        if (len > bestLen) {
          bestLen = len;
          runFrom = curFrom;
          runTo = k - 1;
        }
        curFrom = -1;
      }
    }
    const decayed = nonUniform;
    return {
      offset: g,
      medianAbsMs: whole.medianAbsMs,
      nSelf: N,
      nDevice: dev.length,
      beatSurplus: dev.length - N,
      offsetPerThird: thirds.map((t) => (t ? t.offset : null)),
      offsetStable,
      medianAbsByWindow: byWindow,
      /* TRUE ⇒ the beat correspondence degrades through the recording, so any whole-record statistic
         derived from these pairs is computed on progressively mismatched beats. Reported, never
         silently corrected: which SIDE is dropping beats is not determinable from the intervals alone,
         and guessing it would fabricate the more interesting half of the answer. */
      /* THE MEDIAN FAN IS THE VERDICT; the offset disagreement is REPORTED BESIDE IT, not folded in.
         They are different observations and OR-ing them made the weaker one dominate: a one-beat offset
         difference between thirds is common when every window is already sub-sample, and flagging that
         as a decay fires on recordings where nothing is wrong. Where a distributed surplus is real, the
         fan appears too (2026-08-10 shows BOTH: offsets 35/35/33 and medians 2.2 -> 30.8). */
      pairingDecays: decayed,
      /* The prefix over which the pairing IS trustworthy — a consumer wanting one number should use
         this range rather than the whole record. Null when nothing decayed (use everything). */
      /* Window indices (0-based, inclusive) of the longest stretch whose pairing holds. Null when the
         whole record is uniform — use everything. A bad START is why this is a range and not a count. */
      stableWindowRange: nonUniform && bestLen > 0 ? [runFrom, runTo] : null,
      medianAbsBestMs: best,
      medianAbsWorstMs: worst,
      // The resolution floor the verdict used, so a reader can see what "disagreement" was measured against.
      sampleMs: +sampleMs.toFixed(2),
      note: 'per-beat index alignment; the H10 _RR.txt axis is ARRIVAL-stamped so timestamps are deliberately unused — only the interval VALUES are device-measured'
    };
  }

  // ─── self-HR vs device-HR cross-check ────────────────────────────────────────
  function _rollMedian(x, win) {
    const n = x.length,
      half = win >> 1,
      o = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = [];
      for (let k = -half; k <= half; k++) {
        const u = i + k;
        if (u >= 0 && u < n && isFinite(x[u])) s.push(x[u]);
      }
      if (!s.length) {
        o[i] = x[i];
        continue;
      }
      o[i] = median(s);
    }
    return o;
  }
  function _alignDevSeconds(rows, ecgT0Ms, durSec) {
    if (!rows || !rows.length) return [];
    let inWin = 0;
    if (ecgT0Ms)
      for (const r of rows) {
        const s = (r.tsMs - ecgT0Ms) / 1000;
        if (s >= -2 && s <= durSec + 2) inWin++;
      }
    /* §∅ — A NULL STAMP IS NOT AN ORIGIN, AND A NULL ORIGIN IS NOT AN ALIGNMENT. `tsMs: null` is
       this node's own documented absence form (`parseAccRunsTimed` writes it), so `rows[0].tsMs`
       can be null. The fallback then made `base` null, `(r.tsMs - null) / 1000` became epoch
       SECONDS, and every null-stamped row landed on `sec = 0` — the first second of the recording,
       for rows whose time nobody measured. An absent origin refuses; an absent row is dropped
       rather than placed. The caller already treats a short or empty alignment as reduced coverage
       (`new Float64Array(M).fill(NaN)`), so an absence travels instead of a fabricated t0. */
    const base = ecgT0Ms && inWin > rows.length * 0.5 ? ecgT0Ms : rows[0].tsMs;
    if (!Number.isFinite(base)) return [];
    return rows.filter((r) => Number.isFinite(r.tsMs)).map((r) => ({ sec: (r.tsMs - base) / 1000, row: r }));
  }
  function validateHR(ecgHrSeries, deviceHR, ecgT0Ms) {
    if (!ecgHrSeries || !ecgHrSeries.length || !deviceHR || !deviceHR.length) return null;
    const M = ecgHrSeries.length;
    const aligned = _alignDevSeconds(deviceHR, ecgT0Ms, M);
    const dev = new Float64Array(M).fill(NaN);
    for (const a of aligned) {
      const s = Math.round(a.sec);
      if (s >= 0 && s < M) dev[s] = a.row.hr;
    }
    // ── ∅ ABSENCE IS NULL — a HELD device sample must not enter the comparison ────────────
    //  `_alignDevSeconds` leaves NaN wherever the device reported nothing for that second. This
    //  used to hold the last reading forward across those seconds, which made the two series agree
    //  BY CONSTRUCTION: the CVHR grid this is compared against holds forward too, so a stretch
    //  where NEITHER sensor measured anything contributed a delta of ~0 to the mean-absolute
    //  error — biasing a VALIDATION toward agreement, the one direction that hides a fault.
    //  PpgDex's `holdOverGaps` does hold, and says exactly why it is allowed to: a hold may shape
    //  a filter tail, but "no REPORTED measurement rests on it". Every number this function
    //  returns is a reported measurement, so nothing is held — uncovered seconds stay NaN.
    //  `_rollMedian` alone does NOT keep them so: it gives an absent second the median of its
    //  neighbours. `smoothed` below puts the absence back, so a pair is two measured seconds.
    let devMeasuredSec = 0;
    for (let s = 0; s < M; s++) if (isFinite(dev[s])) devMeasuredSec++;
    // Smooth both series with one 9 s median. The ECG side also has a limit around the record's own
    // median, so that false peaks (burst noise → spurious 150–180 bpm) don't pollute the comparison.
    // The DEVICE side has no such limit: false peaks are an ECG fault, and a limit from the ECG
    // median hid each device value that disagreed with the ECG by more than 45 bpm (Tern #21737, C2).
    // It keeps only the range that `rawVals` uses.
    const RAW_LO = 30,
      RAW_HI = 220;
    const rawVals = Array.from(ecgHrSeries).filter((h) => h >= RAW_LO && h <= RAW_HI);
    const hrMed = rawVals.length ? median(rawVals) : 60;
    const lo = Math.max(30, hrMed - 45),
      hi = Math.min(210, hrMed + 45);
    const within = (x, a, b) => Float64Array.from(x, (h) => (h >= a && h <= b ? h : NaN));
    /* The median may READ the neighbours, but a second with no value of its own stays absent (C4). */
    const smoothed = (x) => _rollMedian(x, 9).map((v, s) => (isFinite(x[s]) ? v : NaN));
    const ecgS = smoothed(within(ecgHrSeries, lo, hi)),
      devS = smoothed(within(dev, RAW_LO, RAW_HI));
    // EXCLUDE the electrode-settling lead-in from the CORRELATION (not the overlay): the first
    // ~60 s after strap-on is unreliable on BOTH sensors and, moving in opposite directions
    // (ECG-derived rising as the device dips), drags r toward zero. Only on records long enough
    // that 60 s is a negligible fraction.
    const lead = M > 300 ? 60 : 0;
    const xs = [],
      ys = [];
    // Seconds that HAD a value and lost it to the limit of their side, over the compared span.
    let ecgLostSec = 0,
      devLostSec = 0;
    for (let s = lead; s < M; s++) {
      const e = ecgS[s],
        d = devS[s];
      if (Number.isFinite(ecgHrSeries[s]) && !isFinite(e)) ecgLostSec++;
      if (isFinite(dev[s]) && !isFinite(d)) devLostSec++;
      if (isFinite(e) && isFinite(d)) {
        xs.push(e);
        ys.push(d);
      }
    }
    if (xs.length < 10) return null;
    const me = mean(xs),
      md = mean(ys);
    let num = 0,
      dx = 0,
      dy = 0,
      mae = 0,
      maxe = 0;
    for (let i = 0; i < xs.length; i++) {
      const ce = xs[i] - me,
        cd = ys[i] - md;
      num += ce * cd;
      dx += ce * ce;
      dy += cd * cd;
      const ae = Math.abs(xs[i] - ys[i]);
      mae += ae;
      if (ae > maxe) maxe = ae;
    }
    /* ∅ API sweep F047 — zero variance on either side leaves the correlation undefined: null with
       a reason, as `accExtras` publishes it, never 0. */
    const r = dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : null;
    // Pearson r is MEANINGLESS when HR was near-constant (tiny variance → noise-dominated) or the
    // window is too short — flag it so a flat overnight stretch never reads as "weak beat
    // detection" (the RR-paired validateRR card is the authoritative agreement check). spreadE/D
    // are the smoothed-HR SDs the consumer uses to explain a flat verdict.
    const sdE = Math.sqrt(dx / xs.length),
      sdD = Math.sqrt(dy / ys.length);
    const rMeaningful = xs.length >= 120 && sdE >= 1.5 && sdD >= 1.5;
    const step = Math.max(1, Math.floor(M / 240)),
      overlay = [];
    /* One point is the MEDIAN of its step window, with the seconds that carry it. It was the one
       second at the start of the window, so a burst showed or not by where it fell (C1). A window
       with no value is a gap. */
    const windowMedian = (x, from) => {
      const vals = Array.from(x.subarray(from, from + step)).filter((v) => isFinite(v));
      return { v: vals.length ? +median(vals).toFixed(1) : null, sec: vals.length };
    };
    for (let s = 0; s < M; s += step) {
      const e = windowMedian(ecgS, s),
        d = windowMedian(devS, s);
      overlay.push({ t: s, ecg: e.v, ecgSec: e.sec, dev: d.v, devSec: d.sec });
    }
    // The compared count means nothing without the count it was drawn FROM (MotionDex publishes
    // the same denominator beside its rate coverage): `n` of `comparableSec` seconds carried a
    // real reading on BOTH sides. No threshold is imposed on `coverage` — a bar not derived from
    // data would be a fabricated authority; the reader is given the number instead.
    const comparableSec = Math.max(0, M - lead);
    return {
      n: xs.length,
      comparableSec,
      devMeasuredSec,
      coverage: comparableSec > 0 ? +(xs.length / comparableSec).toFixed(3) : null,
      ecgMean: +me.toFixed(1),
      devMean: +md.toFixed(1),
      dMean: +Math.abs(me - md).toFixed(1),
      mae: +(mae / xs.length).toFixed(1),
      maxErr: +maxe.toFixed(0),
      r: r == null ? null : +r.toFixed(3),
      ...(r == null ? { rReason: 'zero variance on one side, so no correlation is computable' } : {}),
      rMeaningful,
      spreadE: +sdE.toFixed(1),
      spreadD: +sdD.toFixed(1),
      ecgMin: +arrMin(xs).toFixed(0),
      ecgMax: +arrMax(xs).toFixed(0),
      devMin: +arrMin(ys).toFixed(0),
      devMax: +arrMax(ys).toFixed(0),
      ecgLimit: [+lo.toFixed(0), +hi.toFixed(0)],
      devLimit: [RAW_LO, RAW_HI],
      ecgLostSec,
      devLostSec,
      overlayStepSec: step,
      overlay
    };
  }

  // ─── device accelerometer: derived respiration + motion/activity ─────────────
  // resp rate via autocorrelation of the band-passed chest axis (robust to movement
  // noise, unlike zero-crossing counting).
  /* ── CARDIOPULMONARY COUPLING (Thomas et al. 2005; apnea application Hilmisson 2019) ──────────
     Coherence-weighted cross-power between heart rate and ECG-derived respiration, banded by the
     DOMINANT coupling frequency in each window:
        HFC  0.10–0.40 Hz   stable NREM
        LFC  0.01–0.10 Hz   UNSTABLE NREM — the apnea signature
        VLFC 0.004–0.01 Hz  REM / wake
     Both inputs must be UNDETRENDED (see the note at the edrRawU assignment): the existing
     `_detrendMov(40)` and `_bandResp` grids retain 0–22 % of LFC and 0 % of VLFC.

     WINDOW. Frequency resolution is 1/T — set by window DURATION, not by the 4 Hz grid rate (the
     beat series' own Nyquist is ~0.42 Hz at a 50 bpm sleep rate, so 4 Hz is already ~10x oversampled
     and a faster grid would add no information). Thomas uses 1024 samples at 2 Hz = 512 s, giving
     df = 0.00195 Hz — about three bins across VLFC. We keep the 512 s DURATION on the 4 Hz grid
     (2048 samples), so the resolution matches the published method rather than the sample count.
     A shorter window cannot resolve VLFC at all: 128 s gives df = 0.0078 Hz, one bin for the band.

     Returns null rather than a degraded number when the record cannot support the analysis.

     A WINDOW WITH MORE THAN 10 % OF DRAWN CELLS HAS NO VOTE (Tern #25222 point 1, #25393 question 1).
     `flag` marks the cells that `_interpGrid` drew across a hole. A drawn line has its power at the
     lowest bins, so a hole of 2 h in 4 h moved `vlfcPct` from 0 to 50. A short dropout is reduced
     coverage, and it annotates: at 10 % the mean `hfcPct` moved by less than 4 points on made-up beats.
     The limit is a choice from that synthetic data, and no clinical limit. `windowsLeftOut` counts the
     windows above it. `drawnPct` is the mean drawn share of the windows that vote. With no window left
     the shares are null and `reason` names the cause. */
  const EC_CPC_MAX_DRAWN = 0.1;
  function _cpc(hrRaw, edrRaw, fs, flag) {
    const WIN_SEC = 512,
      N = 1 << Math.round(Math.log2(WIN_SEC * fs)); // 2048 @ 4 Hz
    const STEP = N >> 1; // 50 % overlap
    if (!hrRaw || !edrRaw || hrRaw.length < N) return null; // too short to resolve VLFC — say so
    const df = fs / N;
    const bandOf = (fHz) => (fHz >= 0.1 && fHz <= 0.4 ? 'hfc' : fHz >= 0.01 ? 'lfc' : fHz >= 0.004 ? 'vlfc' : null);
    const counts = { hfc: 0, lfc: 0, vlfc: 0 },
      lfcVals = [];
    let windows = 0,
      leftOut = 0,
      drawnSum = 0;
    const drawn = flag ? _drawnBefore(flag) : null;
    const kLo = Math.max(1, Math.floor(0.004 / df)),
      kHi = Math.min(N >> 1, Math.ceil(0.4 / df));
    for (let s0 = 0; s0 + N <= hrRaw.length; s0 += STEP) {
      const share = drawn ? (drawn[s0 + N] - drawn[s0]) / N : 0;
      if (share > EC_CPC_MAX_DRAWN) {
        leftOut++;
        continue;
      }
      // per-window linear detrend + Hann. A LINEAR detrend removes drift without touching 0.004 Hz,
      // which is exactly what the 40-beat moving average could not do.
      const xr = new Float64Array(N),
        xi = new Float64Array(N),
        yr = new Float64Array(N),
        yi = new Float64Array(N);
      let sx = 0,
        sy = 0,
        sxx = 0,
        sxy1 = 0,
        sxy2 = 0;
      for (let i = 0; i < N; i++) {
        sx += i;
        sxx += i * i;
        sy += hrRaw[s0 + i];
        sxy1 += i * hrRaw[s0 + i];
        sxy2 += i * edrRaw[s0 + i];
      }
      const meanI = sx / N,
        den = sxx - N * meanI * meanI;
      let sy2 = 0;
      for (let i = 0; i < N; i++) sy2 += edrRaw[s0 + i];
      const bH = den > 0 ? (sxy1 - meanI * sy) / den : 0,
        aH = sy / N - bH * meanI;
      const bE = den > 0 ? (sxy2 - meanI * sy2) / den : 0,
        aE = sy2 / N - bE * meanI;
      for (let i = 0; i < N; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
        xr[i] = (hrRaw[s0 + i] - (aH + bH * i)) * w;
        yr[i] = (edrRaw[s0 + i] - (aE + bE * i)) * w;
      }
      _fft(xr, xi);
      _fft(yr, yi);
      // Coherence needs SMOOTHED spectra — a single-segment magnitude-squared coherence is
      // identically 1 at every bin and carries no information. Smooth over +/-2 bins (Welch-style
      // frequency averaging), which is what makes Cxy a real quantity here.
      const H = 2;
      const bandPow = { hfc: 0, lfc: 0, vlfc: 0 };
      for (let k = kLo; k <= kHi; k++) {
        let pxx = 0,
          pyy = 0,
          cr = 0,
          ci = 0;
        for (let j = Math.max(1, k - H); j <= Math.min((N >> 1) - 1, k + H); j++) {
          pxx += xr[j] * xr[j] + xi[j] * xi[j];
          pyy += yr[j] * yr[j] + yi[j] * yi[j];
          cr += xr[j] * yr[j] + xi[j] * yi[j]; // Re(X * conj(Y))
          ci += xi[j] * yr[j] - xr[j] * yi[j]; // Im(X * conj(Y))
        }
        const cross2 = cr * cr + ci * ci;
        if (pxx <= 0 || pyy <= 0) continue;
        const coh = cross2 / (pxx * pyy); // magnitude-squared coherence
        const power = coh * Math.sqrt(cross2); // Thomas: coherence x cross-power
        const b = bandOf(k * df);
        if (b) bandPow[b] += power;
      }
      if (bandPow.hfc + bandPow.lfc + bandPow.vlfc <= 0) continue;
      // INTEGRATED band power, not argmax of a single peak. Measured on uncorrelated noise, an
      // argmax estimator lands VLFC 7.5 % / LFC 32.5 % / HFC 60.0 % where the bandwidth-proportional
      // null is 1.5 / 23 / 76 — a 5x low-frequency over-pick, because the +/-2-bin smoothing spans
      // fewer independent bins near DC. Reporting "LFC 54 %" against an implicit null of zero would
      // have been wrong by the width of that bias. Integrating each band and normalising removes the
      // peak-picking step entirely, so a band's share reflects its power, not its luck.
      const tot = bandPow.hfc + bandPow.lfc + bandPow.vlfc;
      counts.hfc += bandPow.hfc / tot;
      counts.lfc += bandPow.lfc / tot;
      counts.vlfc += bandPow.vlfc / tot;
      windows++;
      drawnSum += share;
      lfcVals.push(bandPow.lfc / tot);
    }
    if (!windows && !leftOut) return null;
    const pct = (k) => (windows ? +((100 * counts[k]) / windows).toFixed(1) : null); // counts[] now accumulate FRACTIONS, so this is a mean share
    return {
      windows,
      windowsLeftOut: leftOut,
      drawnPct: windows ? +((100 * drawnSum) / windows).toFixed(1) : null,
      reason: windows ? null : 'each 512 s window is more than ' + 100 * EC_CPC_MAX_DRAWN + ' % drawn across holes in the beat series',
      windowSec: WIN_SEC,
      freqResHz: +df.toFixed(5),
      hfcPct: pct('hfc'),
      lfcPct: pct('lfc'),
      vlfcPct: pct('vlfc'),
      method: 'CPC — coherence x cross-power of HR vs EDR (Thomas 2005), 512 s windows, 50 % overlap'
    };
  }

  /* THE FLOOR OF A BREATHING RHYTHM. The band filter makes its own rhythm from noise, near the centre of
     its pass band. The old floor of 0.1 accepted it, so a record with no breathing in the R height read
     18 to 19 /min. In synthetic beat series of 5 min, 30 min and 2 h, the peak of pure noise reached
     0.28. A rhythm with a peak under 0.3 read a wrong rate, and from 0.4 the rate was correct. */
  const EC_RESP_AC_FLOOR = 0.3;
  function _autocorrPeriod(x, fs, loSec, hiSec, beforeFilter) {
    // classic pitch-detection: autocorrelate, skip to the first negative-going zero
    // crossing (past the central lobe), then take the lag of the largest peak. Avoids
    // locking onto half-period sidelobes that fooled a naive global-max search.
    const n = x.length,
      maxL = Math.min(n - 1, Math.round(hiSec * fs)),
      minL = Math.max(1, Math.round(loSec * fs));
    let denom = 0;
    for (let i = 0; i < n; i++) denom += x[i] * x[i];
    if (denom <= 0) return null;
    const ac = new Float64Array(maxL + 1);
    for (let lag = 0; lag <= maxL; lag++) {
      let s = 0;
      for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
      ac[lag] = s / denom;
    }
    let z = 1;
    while (z <= maxL && ac[z] > 0) z++; // first zero crossing
    const start = Math.max(z, minL);
    let best = -1,
      bestLag = 0;
    for (let lag = start; lag <= maxL; lag++) {
      if (ac[lag] > best) {
        best = ac[lag];
        bestLag = lag;
      }
    }
    if (!(bestLag > 0 && best >= EC_RESP_AC_FLOOR)) return null;

    /* ── HARMONIC CHECK (ECGDEX-EDR-RESP-ACCURACY §4 option 2) ─────────────────────────────────────
       The zero-crossing skip above defeats half-period SIDELOBES, but not a genuinely stronger
       harmonic. `_bandResp` is a DIFFERENCE OF TWO MOVING AVERAGES — a gentle roll-off — so a
       fundamental sitting AT the band edge is already attenuated while its second harmonic is not, and
       the search locks onto the harmonic. Measured before this fix: a 24 breaths/min carrier (0.4 Hz,
       exactly the upper band edge = the 2.5 s lower period bound) reported 12/min — exactly HALF —
       deterministically across three seeds.
       So: if HALF this lag is admissible and carries comparable correlation, the shorter period is the
       fundamental and the one found is its octave.

       ⚠ THE THRESHOLD IS A SIGN TEST, NOT A NEAR-EQUALITY TEST — and getting that wrong left the defect
       in place for the one rate this check exists for. The first version required `ac[half] > 0.8·best`,
       reasoning that an attenuated fundamental "only has to be close". It is not close: at 24/min the
       fundamental measures 0.745·best (0.766 on a second seed), so the check RAN and rejected the true
       answer by 0.035, and 24/min kept reporting 12. Tuning 0.8 down to 0.7 would just fit that one
       measurement.

       What actually separates the two cases is the SIGN, and the physics says why. If the found lag is
       the OCTAVE, the half-lag is a real period of the signal ⇒ ac[half] is positive. If the found lag
       is already the FUNDAMENTAL, the half-lag is ANTI-PHASE ⇒ ac[half] is strongly negative. Measured
       across 6–24/min × 2 seeds, that is exactly what happens and the populations do not overlap:

         half is WRONG (keep the lag found):  ac[half]/best = −1.26 … −2.89   (every rate 6–22)
         half is RIGHT (take the octave):     ac[half]/best = +0.745, +0.766  (24/min, both seeds)

       0.5·best sits in that gap with margin on both sides — 0.245 below the true positives, 1.76 above
       the nearest negative — and states the physical claim: the half-lag must be a genuine positive
       peak, not merely a shallower trough. */
    /* ── ONE HALF IS NOT THE ONLY SHORTER PERIOD (Heron #19105) ──
       From 18 breaths/min, three periods fit in the 10 s window, and at 24/min four do. The highest
       peak can be any of them, so a record at 47 beats/min and 18 breaths/min read 6. One test of one
       half cannot repair a third, or a peak at four periods. So the search tries one half, then one
       third, and repeats until neither holds a peak above half of the FIRST peak. The limit stays on
       the first peak, so a chain of steps cannot lower it. A division of an integer lag rounds, so
       the test reads the neighbours of the rounded lag also. A step counts only when the lag gets
       smaller, so the loop always ends.
       THE STEP TO ONE THIRD IS FOR THE ECG AMPLITUDE ONLY (Heron #20025, Tern #20029, #20120). The
       band filter reduces a breath near 0.1 Hz much more than its third harmonic, so after the filter
       a slow breath with a strong third harmonic looks like a fast breath. Before the filter it does
       not. So the caller gives `beforeFilter`, the same series before that filter, and one third must
       pass two tests. After the filter it is above 0.75 of the first peak: on synthetic beats a true
       third read 0.76 to 1.00. Before the filter it is positive, and above 0.5 of the value at the
       lag of the first peak. Without `beforeFilter` there is no step to one third; the chest
       acceleration gives none.
       A slow amplitude drift lifts both values of the second test, so it can pass wrongly. The caller
       removes a moving mean of 12 s first (Tern #20131). That window holds one breath of 6 a minute,
       and it removes a drift of 45 s and longer. */
    const top = best,
      topLag = bestLag;
    const thirdHolds = (at) => {
      if (!beforeFilter || !(ac[at] > 0.75 * top)) return false;
      const m = beforeFilter.length;
      let one = 0,
        first = 0;
      for (let i = 0; i + at < m; i++) one += beforeFilter[i] * beforeFilter[i + at];
      for (let i = 0; i + topLag < m; i++) first += beforeFilter[i] * beforeFilter[i + topLag];
      return one > 0 && one > 0.5 * first;
    };
    for (let again = true; again; ) {
      again = false;
      for (const k of [2, 3]) {
        const c = Math.round(bestLag / k);
        if (c < start || c > maxL) continue;
        let at = c;
        for (const l of [c - 1, c + 1]) if (l >= start && l <= maxL && ac[l] > ac[at]) at = l;
        if (at >= bestLag || !(k === 3 ? thirdHolds(at) : ac[at] > 0.5 * top)) continue;
        best = ac[at];
        bestLag = at;
        again = true;
        break;
      }
    }

    /* ── PARABOLIC INTERPOLATION (§4 option 1) ─────────────────────────────────────────────────────
       The search is over INTEGER lags on a 4 Hz grid, so the period quantises to 0.25 s — ~1.5 % at a
       3 s period but ~6 % at 4.3 s, which is why a true 14/min read 15.0 (lag 16 = 4.00 s rather than
       lag 17 = 4.25 s). Fitting a parabola through the peak and its two neighbours recovers the
       sub-sample maximum. Standard for autocorrelation/pitch estimation; it adds no assumption beyond
       local smoothness, which an autocorrelation peak has by construction.
       Guarded: needs both neighbours in range AND a real (negative-curvature) maximum — a degenerate or
       flat triple leaves the integer lag untouched rather than dividing by ~0. */
    let refined = bestLag;
    if (bestLag > 0 && bestLag < maxL) {
      const ym = ac[bestLag - 1],
        y0 = ac[bestLag],
        yp = ac[bestLag + 1];
      const curv = ym - 2 * y0 + yp;
      if (curv < 0) {
        const delta = (0.5 * (ym - yp)) / curv;
        if (delta > -1 && delta < 1) refined = bestLag + delta; // never leaves the neighbouring bins
      }
    }
    return refined / fs;
  }
  function _bandRespACC(x, fs) {
    // low-pass ~0.6 Hz then remove the ~<0.12 Hz baseline → isolate the respiratory band
    const lp = _maHalf(x, Math.max(1, Math.round((0.8 * fs) / 2)));
    const base = _maHalf(lp, Math.max(2, Math.round((4 * fs) / 2)));
    const o = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) o[i] = lp[i] - base[i];
    return o;
  }
  /* The version of the posture rule, for `timeseries.postureRule`. An export with no such key holds the labels
     of the first rule, which had upright and side the other way round. MotionDex writes the same number at `motion.postureRule`.
     The key is present only when the rule read an epoch. */
  const POSTURE_RULE = 2;
  function postureRuleKey(r) {
    const read = (r.epochs || []).some((e) => (e.position && e.position !== 'unknown') || e.positionReason === 'mount-unknown');
    // The mount travels beside it: supine and prone alone do not say if the sensor was on the strap.
    return read ? { postureRule: POSTURE_RULE, postureMount: r.epochs._postureMount || null } : {};
  }
  /* THE MOUNT DECIDES WHICH POSTURES HAVE A NAME. Only the Polar H10 on its strap has a source for
     its axes, and the file name is the one place that says H10. Any other name gives null. */
  function accMount(name) {
    return /(^|[_\s])H10([_\s]|$)|Polar_H10/i.test(String(name || '')) ? 'h10-strap' : null;
  }
  function _posture(gx, gy, gz, mount) {
    // classify body position from the gravity (DC) vector. Orientation depends on how the
    // strap sensor is mounted; tilt from horizontal is the robust, mount-independent figure
    // (supine/prone ≈ 0°, upright ≈ 90°). Chest-strap convention: +z = anterior (chest-up).
    // X is the long axis of the body and Y the side axis, the rule of MotionDex `postureOf`, which
    // names the two sources. A strap can sit upside down, so both signs of X are upright, there is no
    // head-down label, and no side is named left or right.
    /* ∅ A gravity vector of size 0 has no direction (Tern #24983 D12, the ECGDex twin). The old
       `|| 1` divided by 1, so it gave a tilt of 90°. An absent median has no position too. */
    const g = Math.hypot(gx, gy, gz);
    if (!(g > 0)) return { label: 'Unknown', tiltDeg: null };
    const ux = gx / g,
      uz = gz / g;
    const tiltDeg = +((Math.acos(Math.min(1, Math.abs(uz))) * 180) / Math.PI).toFixed(0);
    let label;
    if (Math.abs(uz) >= 0.7) label = uz > 0 ? 'Supine' : 'Prone';
    else if (mount !== 'h10-strap') label = 'Unknown';
    else label = Math.abs(ux) >= 0.55 ? 'Upright' : 'Side';
    return { label, tiltDeg };
  }
  // canonical sleep-position vocabulary shared across nodes (epoch.position + event meta.position).
  // Supine posture worsens OSA → consumers (Integrator) can weight osaConf/AHI by position.
  // 'Side' → 'lateral'. 'Unknown' is a direction that a device without a known mount cannot name.
  function _normPosition(label) {
    switch (label) {
      case 'Supine':
        return 'supine';
      case 'Prone':
        return 'prone';
      case 'Side':
        return 'lateral';
      case 'Upright':
        return 'upright';
      default:
        return 'unknown';
    }
  }
  // Per-epoch body position from the companion accelerometer's gravity vector.
  // Mirrors accAnalyze's window math EXACTLY (same off/baseOffset alignment) so the
  // posture timeline shown in the UI and the position stamped on epochs/events agree.
  // Mutates each epoch in place (epoch.position) AND returns a sorted [{tMin,position}]
  // lookup for event-meta propagation. No ACC → every epoch.position = 'unknown'.
  /* Does a 5-minute epoch's window touch a recorded ACC blanking span? Both in absolute floating ms.
     Half-open on both sides, so a span ending exactly at the epoch boundary convicts nothing. */
  /* API sweep F043 — the epoch starts at `ecgT0Ms + tMin·60 s` on the absolute axis. The ACC
     placement offset indexes the ACC SAMPLES only, so subtracting it here shifted the test window by
     the whole placement. */
  function _epochTouchesBlank(e, ecgT0Ms, spans) {
    if (ecgT0Ms == null || !spans.length) return false;
    const a0 = ecgT0Ms + e.tMin * 60 * 1000,
      a1 = a0 + 300000;
    for (let i = 0; i < spans.length; i++) {
      if (a0 < spans[i].t1Ms && spans[i].t0Ms < a1) return true;
    }
    return false;
  }

  function stampEpochPositions(epochs, deviceACC, accFs, ecgT0Ms, durSec, accFsSource) {
    if (!epochs || !epochs.length) return [];
    /** @type {any} */ (epochs)._postureMount = (deviceACC && deviceACC._mount) || null; // for `postureRuleKey`
    const fs = accFs || 4;
    /* ∅ — `acc-rate-assumed` joins the two absences named below, because posture is read off a
       seconds axis built from the rate. No parseable stamp means no rate, so every posture this
       would name rests on a 4 Hz guess (ABSENCE-SURVEY bb7e618a8fd9 / 8e7fbb47bd6f). The reason
       travels with the epoch, exactly as the other two already do. */
    const rateAssumed = accFsSource === 'assumed';
    if (rateAssumed || !deviceACC || deviceACC.length < fs * 30) {
      /* §∅ — TWO ABSENCES, NOT ONE. A night with no companion ACC and a night whose ACC is too
         short to fill one window both stamped 'unknown' and named nothing, so the state a reader
         can act on — load the companion — read exactly like a stream that arrived and fell short.
         `posAt` below promises the distinction in its own comment ("null when no ACC was loaded");
         this return has always handed it a POPULATED list of 'unknown' instead, so the promise was
         never kept for a single epoch. */
      let why = 'acc-too-short';
      if (rateAssumed) why = 'acc-rate-assumed';
      else if (!deviceACC || !deviceACC.length) why = 'no-acc-stream';
      epochs.forEach((e) => {
        e.position = 'unknown';
        e.positionReason = why;
      });
      return epochs.map((e) => ({ tMin: e.tMin, position: 'unknown', reason: why }));
    }
    deviceACC = _accGrid(deviceACC, fs);
    const xs = deviceACC.map((d) => d.x),
      ys = deviceACC.map((d) => d.y),
      zs = deviceACC.map((d) => d.z);
    const _pl = _accPlace(deviceACC, ecgT0Ms, durSec, fs);
    if (_pl.offSec == null) {
      /* §∅ — the same two absences this function already separates, plus the MEASURED
         non-overlap. An unplaced stream cannot say which epoch it observed. */
      epochs.forEach((e) => {
        e.position = 'unknown';
        e.positionReason = _pl.reason;
      });
      return epochs.map((e) => ({ tMin: e.tMin, position: 'unknown', reason: _pl.reason }));
    }
    const off = _pl.offSec;
    const N = deviceACC.length,
      out = [];
    const _blankMs = Array.isArray(deviceACC._blankSpans) ? deviceACC._blankSpans : [];
    for (const e of epochs) {
      const s0 = Math.max(0, Math.round((e.tMin * 60 - off) * fs)),
        s1 = Math.min(N, Math.round((e.tMin * 60 + 300 - off) * fs));
      const ex = [],
        ey = [],
        ez = [];
      for (let i = s0; i < s1; i++) {
        if (!Number.isFinite(xs[i])) continue; // a hole of `_accGrid`
        ex.push(xs[i]);
        ey.push(ys[i]);
        ez.push(zs[i]);
      }
      /* §∅ — A HELD ACC YIELDS A CONFIDENT, WRONG POSTURE, WHICH IS WORSE THAN AN ABSENT ONE.
         Posture is the MEDIAN gravity vector over the window. A recorded blanking run holds one
         constant, so the median is that constant and `_posture` returns a definite label from
         samples nobody measured — not 'unknown', a real posture, stamped on the epoch and
         propagated into every event's meta. The count guard above cannot see it: the samples ARE
         there, they are simply all the same. Same shape as the fabricated stillness in
         motiondex-dsp, one node over.
         'unknown' is the vocabulary this function already uses for "no trustworthy vector", so the
         refusal reuses it rather than minting a second spelling; the REASON is what distinguishes
         an absence the box recorded from one we merely lacked samples for. */
      const _blanked = _blankMs.length > 0 && _epochTouchesBlank(e, ecgT0Ms, _blankMs);
      const _thin = !_blanked && ex.length <= fs * 30;
      const pos = _blanked || _thin ? 'unknown' : _normPosition(_posture(median(ex), median(ey), median(ez), deviceACC._mount).label);
      /* Three states share the 'unknown' spelling and only the reason separates them: a run the box
         recorded, a window this node lacked samples for, and a gravity vector that is neither supine
         nor prone on a device whose mount is not known. The third IS a measurement of not supine,
         and the Integrator counts it as one. The key is DELETED on a measured epoch rather than left in place: a late
         companion re-stamps these same epoch objects (ecgdex-app.js), so a reason from the ACC-less
         first pass would otherwise outlive the state that earned it. */
      const why = _blanked ? 'blanking-run' : _thin ? 'low-acc-coverage' : pos === 'unknown' ? 'mount-unknown' : null;
      e.position = pos;
      if (why) e.positionReason = why;
      else delete e.positionReason;
      out.push({ tMin: e.tMin, position: pos, reason: why });
    }
    return out;
  }
  function accAnalyze(deviceACC, accFs, ecgT0Ms, durSec, epochs, accFsSource) {
    /* ∅ — this function publishes `accFs` in its own return, and the card draws it as
       "N samples @ F Hz". A rate nothing measured would read there as a measured one, and every
       window below spends it as a timebase (ABSENCE-SURVEY bb7e618a8fd9). `null` is the answer the
       card already handles: `renderACCComparison` hides the card on it. */
    if (accFsSource === 'assumed') return null;
    const fs = accFs || 4;
    if (!deviceACC || deviceACC.length < fs * 30) return null;
    const nRows = deviceACC.length;
    deviceACC = _accGrid(deviceACC, fs);
    const xs = deviceACC.map((d) => d.x),
      ys = deviceACC.map((d) => d.y),
      zs = deviceACC.map((d) => d.z);
    // vector-magnitude + timeline alignment
    const vm = new Float64Array(deviceACC.length);
    for (let i = 0; i < deviceACC.length; i++) vm[i] = Math.hypot(xs[i], ys[i], zs[i]);
    const _pl = _accPlace(deviceACC, ecgT0Ms, durSec, fs);
    /* §∅ — an UNPLACED stream does not lose this whole analysis. The fields that need no
       alignment keep their value; every ECG-relative field below withholds and names why. */
    const _placed = _pl.offSec != null;
    const off = _placed ? _pl.offSec : 0;
    // posture — robust gravity vector (per-axis median) → body position + tilt
    const _seen = (a) => a.filter(Number.isFinite);
    const overall = _posture(median(_seen(xs)), median(_seen(ys)), median(_seen(zs)), deviceACC._mount);
    // respiration: breathing is only cleanly visible when STILL, so locate the quietest
    // ~2-min window (lowest motion) and estimate the dominant respiratory period there.
    const winN = Math.min(vm.length, Math.round(Math.min(durSec, 120) * fs));
    let qStart = 0,
      qBest = Infinity;
    if (vm.length > winN) {
      const stepN = Math.max(1, Math.round(10 * fs));
      for (let s = 0; s + winN <= vm.length; s += stepN) {
        let m = 0;
        for (let i = s; i < s + winN; i++) m += vm[i];
        m /= winN;
        let v = 0;
        for (let i = s; i < s + winN; i++) v += (vm[i] - m) ** 2;
        v /= winN;
        if (v < qBest) {
          qBest = v;
          qStart = s;
        }
      }
    }
    const qEnd = Math.min(vm.length, qStart + winN);
    let bestAxis = 'x',
      bestP = -1,
      bestBand = null;
    for (const [name, arr] of [
      ['x', xs],
      ['y', ys],
      ['z', zs]
    ]) {
      const seg = Float64Array.from(arr.slice(qStart, qEnd));
      const b = _bandRespACC(seg, fs);
      let p = 0;
      for (let i = 0; i < b.length; i++) p += b[i] * b[i];
      if (p > bestP) {
        bestP = p;
        bestAxis = name;
        bestBand = b;
      }
    }
    const period = bestBand ? _autocorrPeriod(bestBand, fs, 2.5, 10) : null;
    /* ── ∅ NO PERIOD IS NO RATE, NEVER 0 br/min ───────────────────────────────────────────────
       `_autocorrPeriod` returns null when the band-passed ACC holds no periodicity between 2.5 s and
       10 s, which is what a still chest, a motion-swamped segment or an absent axis looks like. The
       old line published 0 br/min there, and 0 is inside the domain this field reports: a reader
       cannot tell "the autocorrelation found nothing" from "this chest moved 0 times a minute".
       `respConfident` already carried the honesty bit, and `ecgdex-app.js:1232` reads it, so the
       panel was safe; every OTHER reader of the returned object saw the fabricated zero. The sibling
       spectral path at :1459 already answers this shape with null plus a named reason, so this one
       follows it. 60 / period is finite for every period this helper can return, because its search
       window is bounded away from 0. */
    const respRate = period ? +(60 / period).toFixed(1) : null;
    /* `bestP` starts at -1, so the axis race ALWAYS sets `bestBand` — even to an empty array. So the
       reason reads its LENGTH, not its presence: an empty band means the quietest window held no
       samples to examine, and a non-empty one means the autocorrelation looked and found no period. */
    const respRateReason = period ? null : bestBand && bestBand.length ? 'no 2.5-10 s periodicity in the quietest ACC window' : 'no ACC samples in the quietest window';
    // fixed-bin motion trace (always available, even for short spot recordings)
    const binSec = Math.max(4, Math.round(deviceACC.length / fs / 120)),
      motionSeries = [];
    const nb = Math.max(1, Math.floor(deviceACC.length / fs / binSec));
    for (let b = 0; b < nb; b++) {
      const i0 = Math.round(b * binSec * fs),
        i1 = Math.round((b + 1) * binSec * fs);
      let m = 0,
        c = 0;
      for (let i = i0; i < Math.min(vm.length, i1); i++) {
        if (!Number.isFinite(vm[i])) continue; // a hole of `_accGrid`
        m += vm[i];
        c++;
      }
      if (!c) continue;
      const mn = m / c;
      let v = 0;
      for (let i = i0; i < Math.min(vm.length, i1); i++) if (Number.isFinite(vm[i])) v += (vm[i] - mn) ** 2;
      motionSeries.push({ x: +(((b + 0.5) * binSec + off) / 60).toFixed(2), y: +Math.sqrt(v / c).toFixed(1) });
    }
    const mvVals = motionSeries.map((p) => p.y),
      mvMed = median(mvVals); // ∅ null when no bin was measured: a 0 would read as a sensor that did not move
    // per-epoch movement + posture timeline
    const actSeries = [],
      postureSeries = [];
    if (epochs && epochs.length) {
      for (const e of epochs) {
        const s0 = Math.round((e.tMin * 60 - off) * fs),
          s1 = Math.round((e.tMin * 60 + 300 - off) * fs);
        const ex = [],
          ey = [],
          ez = [],
          seg = [];
        for (let i = Math.max(0, s0); i < Math.min(vm.length, s1); i++) {
          if (!Number.isFinite(vm[i])) continue;
          seg.push(vm[i]);
          ex.push(xs[i]);
          ey.push(ys[i]);
          ez.push(zs[i]);
        }
        if (seg.length > fs * 30) {
          actSeries.push({ tMin: e.tMin, act: +(/** @type {number} */ (std(seg)).toFixed(1)), resp: e.resp || null }); // seg.length > fs * 30
          const pp = _posture(median(ex), median(ey), median(ez), deviceACC._mount);
          /* ∅ AN EPOCH WITH NO GRAVITY VECTOR LEAVES THE SERIES (Tern #25187 E1), as an epoch with too few
             samples does: one zero vector between two Supine epochs counted two position changes. */
          if (pp.tiltDeg != null) postureSeries.push({ tMin: e.tMin, label: pp.label, tilt: pp.tiltDeg });
        }
      }
    }
    const acts = actSeries.map((a) => a.act),
      /* ∅ API sweep F048 — no epoch held 30 s of samples, so no median: null, never the still 0. */
      actMed = acts.length ? median(acts) : null;
    const highMotion = actMed == null ? [] : actSeries.filter((a) => a.act > actMed * 2.2).map((a) => a.tMin);
    // time-in-posture + transition count
    const postureTally = {};
    let transitions = 0,
      prev = null;
    for (const ps of postureSeries) {
      postureTally[ps.label] = (postureTally[ps.label] || 0) + 1;
      if (prev && prev !== ps.label) transitions++;
      prev = ps.label;
    }
    const postureBreakdown = Object.entries(postureTally)
      .map(([label, n]) => ({ label, pct: Math.round((n / postureSeries.length) * 100) }))
      .sort((a, b) => b.pct - a.pct);
    return {
      respRate,
      respRateReason,
      respAxis: bestAxis,
      respConfident: !!period,
      accFs: fs,
      posture: overall.label,
      tiltDeg: overall.tiltDeg,
      /* §∅ — THE ALIGNMENT LINE. Every field below is placed against the ECG start, so an unplaced
         stream withholds it and names the cause. The fields above need no alignment and keep their
         value (owner ruling 2026-09-17: a discontinuity refuses, reduced coverage annotates). */
      alignOffsetSec: _placed ? +off.toFixed(3) : null,
      alignReason: _pl.reason,
      postureSeries: _placed ? postureSeries : null,
      postureBreakdown: _placed ? postureBreakdown : null,
      postureTransitions: _placed ? transitions : null,
      motionSeries: _placed ? motionSeries : null,
      motionMedian: mvMed == null ? null : +mvMed.toFixed(1),
      activitySeries: _placed ? actSeries : null,
      activityMedian: _placed && actMed != null ? +actMed.toFixed(1) : null,
      ...(_placed && actMed == null ? { activityMedianReason: 'no epoch held 30 s of motion samples' } : {}),
      highMotionEpochs: _placed ? highMotion : null,
      nSamples: nRows,
      durMin: +(nRows / fs / 60).toFixed(1)
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ACC FULL PIPELINE — RRacc · EDR-agreement · sleep-stage consensus · gait.
  //  Adapts the original 200/52-Hz·30-s-epoch brief to the suite's real data:
  //  4-Hz synthetic ground-truth ACC + the 5-min epoch engine. Respiration is
  //  recovered by FFT on an ~8-Hz working grid (Nyquist far above the 0.45-Hz
  //  resp band); steps run at the NATIVE fs and only when the band is resolvable
  //  (fs ≥ 7 Hz → Nyquist > 3.5 Hz). All timing stays relative-seconds off the
  //  floating t0Ms (Clock Contract) — no Date math here.
  // ════════════════════════════════════════════════════════════════════════

  // radix-2 iterative in-place FFT (Cooley–Tukey). re/im: Float64Array, len = 2^k.
  function _fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len,
        wr0 = Math.cos(ang),
        wi0 = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1,
          ci = 0;
        for (let k = 0; k < len >> 1; k++) {
          const a = i + k,
            b = a + (len >> 1);
          const tr = re[b] * cr - im[b] * ci,
            ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
          const ncr = cr * wr0 - ci * wi0;
          ci = cr * wi0 + ci * wr0;
          cr = ncr;
        }
      }
    }
  }
  // block-mean resample of a magnitude series fsIn → fsOut
  function _resampleMag(vm, fsIn, fsOut) {
    if (Math.abs(fsIn - fsOut) < 0.51) return Float64Array.from(vm);
    const ratio = fsIn / fsOut,
      M = Math.max(1, Math.floor(vm.length / ratio)),
      o = new Float64Array(M);
    for (let i = 0; i < M; i++) {
      const s0 = Math.floor(i * ratio),
        s1 = Math.max(s0 + 1, Math.floor((i + 1) * ratio));
      let a = 0,
        c = 0;
      for (let k = s0; k < Math.min(vm.length, s1); k++) {
        a += vm[k];
        c++;
      }
      o[i] = c ? a / c : 0;
    }
    return o;
  }
  // RBJ constant-0-dB bandpass biquad (causal) — used for the step band
  function _biquadBand(x, fs, f0, bw) {
    const w0 = (2 * Math.PI * f0) / fs,
      Q = f0 / bw,
      sw = Math.sin(w0),
      cw = Math.cos(w0),
      alpha = sw / (2 * Q);
    let b0 = alpha,
      b1 = 0,
      b2 = -alpha,
      a0 = 1 + alpha,
      a1 = -2 * cw,
      a2 = 1 - alpha;
    b0 /= a0;
    b1 /= a0;
    b2 /= a0;
    a1 /= a0;
    a2 /= a0;
    const N = x.length,
      y = new Float64Array(N);
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = 0; i < N; i++) {
      const xi = x[i],
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = xi;
      y2 = y1;
      y1 = yi;
      y[i] = yi;
    }
    return y;
  }
  // Feature 1 — RRacc per 30-s epoch: detrend (5-s moving avg) → Hann → FFT →
  // dominant bin in 0.15–0.45 Hz; SNR = peak / mean(out-of-band), gate at EC_RRACC_SNR_DB.
  // The rate is the peak bin refined by a parabola through the log power of the peak bin and its two
  // neighbours (Gaussian interpolation; Hann-windowed bias under 0.05 bin). The bare bin quantised RRacc
  // to 8 Hz ÷ 256 = 1.875 br/min steps, which drew diagonal lines on the RRacc − EDR Bland–Altman plot.
  // The SNR and the confidence gate still read the unrefined bin powers.
  /* THE LIMIT COMES FROM NOISE (Tern #25222, point 6). The peak is the largest of about ten bins, so it
     stands above the mean on noise also: at the old 3 dB, 73 % of the epochs of white noise read `high`.
     The 95 % point of 12 000 noise epochs is 8.5 dB at 4 and 5 Hz, 8.2 at 8 Hz and 8.1 at 25 Hz. Above
     8.5 Hz the stream runs at 8 Hz, so the rate of the file does not move it. One limit of 8.6 keeps each
     rate at 5 % or less. Its cost on a breath in noise of 5 mg: 11 % of the correct epochs at 1.5 mg, 49 %
     at 1 mg, 1 % at 2 mg and none from 3 mg. True motion noise is not white, so the mark is no proof of a breath. */
  const EC_RRACC_SNR_DB = 8.6;
  /* The verdict on the two breathing rates reads the mean absolute error, which is never smaller than the
     bias: one limit on it holds both. A high r with a bias of 5 br/min is no agreement (Tern #25222,
     point 13), so r stays beside the verdict and has no vote. */
  function edrAgreementVerdict(ag) {
    if (ag.mae <= 1.5) return 'strong';
    return ag.mae <= 3.0 ? 'moderate' : 'poor';
  }
  function _rraccEpochs(vm, fs, off) {
    const WR = 8,
      useRs = fs > WR + 0.5,
      wr = useRs ? _resampleMag(vm, fs, WR) : Float64Array.from(vm),
      wfs = useRs ? WR : fs,
      N = wr.length;
    const half = Math.max(1, Math.round(2.5 * wfs)),
      d = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = Math.max(0, i - half),
        b = Math.min(N, i + half + 1);
      let s = 0,
        c = 0;
      for (let k = a; k < b; k++) {
        if (!Number.isFinite(wr[k])) continue; // a hole of `_accGrid`
        s += wr[k];
        c++;
      }
      d[i] = wr[i] - s / c;
    }
    const epochLen = Math.round(30 * wfs);
    if (epochLen < 8 || N < epochLen) return [];
    let nf = 1;
    while (nf < epochLen) nf <<= 1;
    nf = Math.min(nf, 2048);
    const df = wfs / nf,
      loBin = Math.max(1, Math.round(0.15 / df)),
      hiBin = Math.min((nf >> 1) - 1, Math.round(0.45 / df)),
      out = [];
    for (let e = 0; (e + 1) * epochLen <= N; e++) {
      const s0 = e * epochLen,
        re = new Float64Array(nf),
        im = new Float64Array(nf);
      let mu = 0;
      for (let i = 0; i < epochLen; i++) mu += d[s0 + i];
      mu /= epochLen;
      /* A spectrum needs one continuous stretch, so 30 s that hold a hole give no rate. */
      if (!Number.isFinite(mu)) continue;
      for (let i = 0; i < epochLen; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (epochLen - 1));
        re[i] = (d[s0 + i] - mu) * w;
      }
      _fft(re, im);
      const half2 = nf >> 1,
        pw = new Float64Array(half2);
      for (let b = 1; b < half2; b++) pw[b] = re[b] * re[b] + im[b] * im[b];
      let peak = -1,
        peakBin = loBin,
        obSum = 0,
        obN = 0;
      for (let b = loBin; b <= hiBin; b++) {
        if (pw[b] > peak) {
          peak = pw[b];
          peakBin = b;
        }
      }
      for (let b = 1; b < half2; b++) {
        if (b < loBin || b > hiBin) {
          obSum += pw[b];
          obN++;
        }
      }
      const obMean = obN ? obSum / obN : 1e-9,
        snrDb = 10 * Math.log10((peak || 1e-12) / (obMean || 1e-12));
      let frac = 0;
      if (peakBin - 1 >= 1 && peakBin + 1 < half2 && pw[peakBin - 1] > 0 && pw[peakBin] > 0 && pw[peakBin + 1] > 0) {
        const la = Math.log(pw[peakBin - 1]),
          lb = Math.log(pw[peakBin]),
          lc = Math.log(pw[peakBin + 1]),
          den = la - 2 * lb + lc;
        if (den < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (la - lc)) / den));
      }
      out.push({ tStartMin: +((e * 30 + off) / 60).toFixed(2), rr: +((peakBin + frac) * df * 60).toFixed(1), snrDb: +snrDb.toFixed(1), conf: snrDb >= EC_RRACC_SNR_DB ? 'high' : 'low' });
    }
    return out;
  }
  // Feature 4 — step detection + gait on the NATIVE-fs de-gravitated magnitude
  /* THE FLOOR OF A STEP, in mg of the 0.5-3.5 Hz band. The limit was relative to the peaks of the signal
     itself, so sensor noise of 3 mg on a still chest gave 13 000 steps in 4 h. A walking step is 200 to
     500 mg at the chest, and the noise is 1 to 10 mg. The floor of 25 mg is our own choice between the two. */
  const EC_STEP_FLOOR_MG = 25;
  function _gait(vm, fs, off) {
    const N = vm.length,
      stepBandOK = fs >= 7;
    /* ∅ ABSENCE IS NULL. Below 7 Hz the 0.5-3.5 Hz step band does not fit under Nyquist, so the
       detector cannot run AT ALL: this is a DISCONTINUITY, not reduced coverage, and §∅ asks for
       null plus the named reason. The arm used to answer `totalSteps: 0, walking: false` — a
       measured-looking count of zero and a conclusion with no evidence behind it — and 0 is a legal
       count, because a still sleeper with a 50 Hz ACC reads 0 too. A consumer that sums totalSteps
       across nights then understated the total silently. `reason` travels beside the null.
       Every downstream gate keeps today's branch, because null is falsy where false was. */
    if (!stepBandOK) return { totalSteps: null, walking: null, reason: 'lowfs', accFs: fs, bouts: [], cadEpochs: [], zonePct: [], zoneMinutes: null, zoneMinutesCovered: null };
    // vertical proxy: magnitude − 30-s running-mean gravity baseline (prefix sums)
    const win = Math.max(1, Math.round(30 * fs)),
      half = win >> 1,
      ps = new Float64Array(N + 1),
      pn = new Float64Array(N + 1),
      V = new Float64Array(N);
    /* A hole of `_accGrid` enters neither the baseline nor the filter: one NaN would stay in the
       recursive filter to the end of the night. It reads 0 there, which is "at the baseline", and
       no peak inside a hole counts as a step. */
    for (let i = 0; i < N; i++) {
      const seen = Number.isFinite(vm[i]);
      ps[i + 1] = ps[i] + (seen ? vm[i] : 0);
      pn[i + 1] = pn[i] + (seen ? 1 : 0);
    }
    for (let i = 0; i < N; i++) {
      const a = Math.max(0, i - half),
        b = Math.min(N, i + half + 1);
      V[i] = Number.isFinite(vm[i]) ? vm[i] - (ps[b] - ps[a]) / (pn[b] - pn[a]) : 0;
    }
    const F = _biquadBand(V, fs, Math.sqrt(0.5 * 3.5), 3.0);
    const minGap = Math.round(0.25 * fs),
      maxGap = Math.round(2.0 * fs),
      peaks = [];
    let lastPk = -1e9;
    const recent = [];
    for (let i = 1; i < N - 1; i++) {
      if (Number.isFinite(vm[i]) && F[i] > F[i - 1] && F[i] >= F[i + 1]) {
        const rms = recent.length ? Math.sqrt(recent.reduce((s, v) => s + v * v, 0) / recent.length) : 0,
          thr = Math.max(EC_STEP_FLOOR_MG, 0.6 * rms);
        if (F[i] > thr && i - lastPk >= minGap) {
          peaks.push(i);
          lastPk = i;
          recent.push(F[i]);
          if (recent.length > 10) recent.shift();
        }
      }
    }
    // bouts: runs of peaks with gap ≤ maxGap, ≥10 steps
    const bouts = [];
    let cur = [];
    for (let k = 0; k < peaks.length; k++) {
      if (!cur.length) {
        cur = [peaks[k]];
        continue;
      }
      if (peaks[k] - cur[cur.length - 1] <= maxGap) cur.push(peaks[k]);
      else {
        if (cur.length >= 10) bouts.push(cur);
        cur = [peaks[k]];
      }
    }
    if (cur.length >= 10) bouts.push(cur);
    const boutObjs = bouts.map((b) => {
      const durS = (b[b.length - 1] - b[0]) / fs || 1,
        cad = [];
      for (let k = 1; k < b.length; k++) {
        const dt = (b[k] - b[k - 1]) / fs;
        if (dt > 0) cad.push(60 / dt);
      }
      const mc = cad.length ? mean(cad) : 0,
        sdCad = cad.length > 1 ? std(cad) : null,
        cv = sdCad != null && mc > 0 ? (sdCad / mc) * 100 : 0;
      return { startMin: +((b[0] / fs + off) / 60).toFixed(2), durSec: +durS.toFixed(0), steps: b.length, cadence: +mc.toFixed(0), cadenceCV: +cv.toFixed(0) };
    });
    const totalSteps = boutObjs.reduce((s, b) => s + b.steps, 0);
    /* ∅ A MINUTE WITH A HOLE HAS NO CADENCE AND NO ZONE (Tern #25222, point 8). No step is counted in a
       hole, so its minutes read 0 steps and took the zone `Sedentary`: a walk of 20 min before a hole of
       60 min gave Sedentary 75 %. The percentages divide by the covered minutes, and both counts travel. */
    const epLen = Math.round(60 * fs),
      cadEp = [];
    for (let e = 0; (e + 1) * epLen <= N; e++) {
      const s0 = e * epLen,
        s1 = (e + 1) * epLen;
      let c = 0;
      for (const p of peaks) {
        if (p >= s0 && p < s1) c++;
      }
      let whole = true;
      for (let i = s0; i < s1 && whole; i++) whole = Number.isFinite(vm[i]);
      cadEp.push({ tMin: +((e * 60 + off) / 60).toFixed(2), cadence: whole ? c : null });
    }
    /** @type {[string,number,number,string][]} */
    const zoneDef = [
      ['Sedentary', 0, 20, 'gray'],
      ['Low active', 20, 60, 'blue'],
      ['Light walk', 60, 100, 'green'],
      ['Brisk walk', 100, 120, 'amber'],
      ['Vigorous', 120, 1e9, 'red']
    ];
    const zones = {};
    zoneDef.forEach((z) => (zones[z[0]] = 0));
    cadEp.forEach((c) => {
      if (c.cadence == null) return;
      for (const z of zoneDef) {
        if (c.cadence >= z[1] && c.cadence < z[2]) {
          zones[z[0]]++;
          break;
        }
      }
    });
    const nCov = cadEp.filter((c) => c.cadence != null).length,
      zonePct = zoneDef.map((z) => ({ zone: z[0], col: z[3], pct: nCov ? Math.round((zones[z[0]] / nCov) * 100) : null, epochs: zones[z[0]] }));
    return { totalSteps, walking: totalSteps >= 50, accFs: fs, bouts: boutObjs, cadEpochs: cadEp, zonePct, zoneMinutes: cadEp.length, zoneMinutesCovered: nCov };
  }
  // Orchestrator — returns the four feature payloads (or null if no usable ACC).
  /* Discrete movement onsets from a motion grid.

     DUPLICATED, DELIBERATELY, from `PPGDSP.movementOnsets` — ECGDex.src.html does not bundle
     ppgdex-dsp.js, and adding a shared module would mean touching every co-load list, both
     orchestrators and the worker importScripts sets for twenty lines. The duplication is GATED
     instead: `movement-onset-parity` asserts both implementations return identical onsets for the
     same input, the same way `registry-defs-parity` gates a projection against its source. If they
     ever diverge, the suite reds rather than the two nodes quietly disagreeing about when you moved.

     Three conditions, all necessary — the shape `PATAlign.findAnchors` uses, for the same reason: a
     bare threshold fires repeatedly across one long turn, and every extra hit on the SAME movement is
     a correlated vote, not an independent one. */
  /* The movement-onset threshold (rule and lines posted before the runs, board #20220 and #21476). */
  const ONSET_TRIM_PASSES = 3;
  const ONSET_MEDIAN_FACTOR = 8;
  const ONSET_FLOOR_MG = 8;
  function _movementOnsets(grid, dtSec, opts) {
    opts = opts || {};
    const kSigma = opts.sigma != null ? opts.sigma : 3;
    const localBins = opts.localBins != null ? opts.localBins : Math.max(1, Math.round(5 / dtSec));
    const minGapSec = opts.minGapSec != null ? opts.minGapSec : 30;
    /* An unusable grid returns before the detector looks at anything, so the diagnostics below are
       ABSENT here rather than null: this call reached no population at all. */
    if (!grid || !grid.length || !(dtSec > 0)) return [];
    const n = grid.length;
    /* ∅ A CELL NOTHING MEASURED IS NOT A QUIET CELL, AND THIS DETECTOR READ IT AS ONE. `opts.covered`
       carries one flag per grid cell, and the owner's 2026-09-17 ruling splits the two harms it
       repairs. A gap INSIDE a candidate's local window is a DISCONTINUITY, so the candidate refuses:
       the local-maximum test compared it against cells nobody recorded. A gap elsewhere is reduced
       COVERAGE, so it annotates: the threshold statistics read the covered cells only.
       Measured 2026-11-18 on a 600 s synthetic gyro stream with five planted bursts. A 1.8 s gap over
       one burst's peak moved that onset from 300.50 s to 303.50 s, which is a 3.00 s shift of a
       fiducial whose cross-device agreement is 12 s, and the count stayed 5 with nothing marking the
       move. A 90 s quiet gap over 15 % of the cells depressed the all-cell threshold from 1.20364 to
       1.10771, so it lowers the bar for every onset in the night.
       Coverage stays OPTIONAL and LAST, so the twin in the other node and the parity gate keep their
       contract. An uncovered CANDIDATE needs no test of its own, because a structural 0 never reaches
       a positive threshold. A coverage array of the wrong length reads as UNKNOWN coverage, and the
       null diagnostics below say so.
       A cell that is not a finite number is not known either. One NaN made the threshold NaN, and each
       cell then passed it, one onset for each 30 s. Such a cell stays out of the statistics and refuses
       a candidate beside it. With no coverage array, the refusal count shows only when one occurred. */
    const cov = opts.covered && opts.covered.length === n ? opts.covered : null;
    const known = (i) => (!cov || !!cov[i]) && Number.isFinite(grid[i]);
    const cells = new Float64Array(n);
    let nStat = 0;
    for (let i = 0; i < n; i++) if (known(i)) cells[nStat++] = grid[i];
    const seen = cells.subarray(0, nStat);
    /* mean + k·SD, and never the MAD. A MAD-based threshold was tried and REJECTED: MAD tracks the
       quiet baseline, which on a differenced (jerk) grid is almost zero, so the threshold collapses and
       the detector fired 713 times in one night instead of 29. The tail this distribution carries is
       the SIGNAL, and a threshold that ignores it is not robust, it is blind.
       One strong movement must not own that tail. On made-up nights of 8 h, one get-up 20 times as
       strong as the others lifted a single mean + 3·SD above 80 of 81 planted movements. So the sum runs
       again with each cell cut at the last threshold. One hour of strong movement still hides the rest.
       A still night has no tail, and noise crosses its own mean + 3·SD: 229 to 572 onsets with no
       movement at all. Two floors stop that. One is a multiple of the median cell. The other is
       `opts.floor` in the unit of the grid, for a still sensor whose median cell is 0. */
    let thr = Infinity;
    for (let pass = 0; pass <= ONSET_TRIM_PASSES; pass++) {
      let m = 0;
      for (const x of seen) m += Math.min(x, thr);
      m /= nStat || 1;
      let v = 0;
      for (const x of seen) {
        const d = Math.min(x, thr) - m;
        v += d * d;
      }
      thr = m + kSigma * (Math.sqrt(v / (nStat || 1)) || 1);
    }
    seen.sort();
    if (nStat) thr = Math.max(thr, ONSET_MEDIAN_FACTOR * seen[nStat >> 1]);
    if (opts.floor != null) thr = Math.max(thr, opts.floor);
    const out = [];
    let last = -Infinity;
    let nRefused = 0;
    for (let c = 0; c < n; c++) {
      if (!(grid[c] >= thr) || !Number.isFinite(grid[c])) continue;
      let isMax = true;
      let windowKnown = true;
      for (let k = c - localBins; k <= c + localBins; k++) {
        if (k >= 0 && k < n && known(k) && grid[k] > grid[c]) {
          isMax = false;
          break;
        }
        if (k >= 0 && k < n && !known(k)) windowKnown = false;
      }
      if (!isMax) continue;
      /* A refusal must never SUPPRESS, so it runs before the 30 s gap test and leaves `last` alone.
         A candidate nobody can prove is not an onset, and it must not hide the next real one. */
      if (!windowKnown) {
        nRefused++;
        continue;
      }
      const sec = c * dtSec;
      if (sec - last < minGapSec) continue;
      out.push(sec);
      last = sec;
    }
    /* Unconditional, and `null` when nobody looked — the same rule and the same reason as
       `_nonFiniteDropped` in this file. A reader must tell "no candidate was refused" from "this call
       carried no coverage", and a key that appears only when non-zero cannot. */
    /** @type {any} */ (out)._refusedUncovered = cov || nRefused ? nRefused : null;
    /** @type {any} */ (out)._coveredCells = cov ? nStat : null;
    return out;
  }

  /* The least ratio of the 95th percentile to the median of the epoch jerk at which the motion vote
     speaks. Rule posted before the runs (board #19863): 1 + 2 × (M − 1), rounded up to one decimal,
     where M is the highest ratio of 240 made-up nights with no body movement. M = 1.0555. */
  const MOTION_VOTE_MIN_RANGE = 1.2;
  /* The one test for a night with a range. `accExtras` asks it for the vote beside the stages, and
     `epochMotion` asks it for the vote that leaves with each epoch. */
  function motionHasRange(floor, top) {
    return top > 0 && top >= floor * MOTION_VOTE_MIN_RANGE;
  }
  /* INTEGRATOR-COMPARATORS A4 — THE MOTION VOTE HAS ONE RULE, and the export carries the answer. The
     Integrator compares this vote with the stage sources of the night, so it reads the vote and holds no
     copy of the two limits. `idx` is the motion index of the epoch, 0 to 100 on the scale of the night.
     Between the limits the accelerometer declines to vote, and that is not a vote for sleep.
     The rule reads the index BEFORE rounding in the two places, the consensus of the node and the export.
     A rounded 4.96 is 5.0 and 20.04 is 20.0, and each one then loses its vote.
     The index puts the median of the night at 0 and the 95th percentile at 100. So the vote RANKS the windows
     of one night: from about 5 % to 50 % of them read wake on every night that votes, and no share of it is time awake. */
  const MOTION_VOTE_WAKE = 20;
  const MOTION_VOTE_STILL = 5;
  const MOTION_VOTE_LABEL = { wake: 'Wake (motion)', ambiguous: 'Ambiguous', sleep: 'Sleep (still)' };
  function accMotionVote(idx) {
    if (idx == null || !isFinite(idx)) return null;
    return idx > MOTION_VOTE_WAKE ? 'wake' : idx >= MOTION_VOTE_STILL ? 'ambiguous' : 'sleep';
  }
  /* The vote of one epoch as it leaves the node. A night with no range gives no vote and says why: its
     index stretches the sensor noise over 0 to 100, so a vote from it would be a vote about noise. */
  function epochMotionVote(idx, voteReason) {
    if (idx != null && voteReason) return { motionVote: null, motionVoteReason: voteReason };
    return { motionVote: accMotionVote(idx) };
  }

  function accExtras(deviceACC, accFs, ecgT0Ms, durSec, epochs, stages) {
    // Declared at function scope so the epoch motion series survives the staging block it is built in
    // (that block is conditional; a night with no HRV stages still has ACC observations worth exporting).
    let motionByTMin = null;
    const fs = accFs || 4;
    if (!deviceACC || deviceACC.length < fs * 30) return null;
    const nRows = deviceACC.length;
    deviceACC = _accGrid(deviceACC, fs);
    const N = deviceACC.length,
      xs = deviceACC.map((d) => d.x),
      ys = deviceACC.map((d) => d.y),
      zs = deviceACC.map((d) => d.z);
    const vm = new Float64Array(N);
    for (let i = 0; i < N; i++) vm[i] = Math.hypot(xs[i], ys[i], zs[i]);
    const _pl = _accPlace(deviceACC, ecgT0Ms, durSec, fs);
    /* §∅ — an UNPLACED stream does not lose this whole analysis. The fields that need no
       alignment keep their value; every ECG-relative field below withholds and names why. */
    const _placed = _pl.offSec != null;
    const off = _placed ? _pl.offSec : 0;

    // ── Feature 1: RRacc per 30-s epoch ──
    /* CHEST MOVEMENT ONSETS — the arousal fiducial an apnea leaves on the H10's accelerometer.
       From JERK (|d|vm||), not |vm| itself: the vector magnitude is dominated by gravity plus the
       always-present respiratory chest excursion, so thresholding it marks BREATHING, not movement.
       Differencing suppresses both and leaves gross body motion, which is what an arousal produces.
       Binned to 0.25 s to match the grid PpgDex uses, so the two nodes' onsets are directly comparable
       (gated by the movement-onset parity test).
       Deliberately computed here rather than in the staging block below, which only runs when epochs
       AND stages both exist — a clock fit must not silently lose its best channel because staging was
       unavailable. */
    const _mvDt = 0.25;
    const _mvN = Math.max(1, Math.ceil(durSec / _mvDt));
    const _mvGrid = new Float64Array(_mvN);
    /* ∅ WHICH CELLS A JERK SAMPLE ACTUALLY REACHED. `_mvGrid` is zero-initialised, so a cell the
       chest ACC never covered was indistinguishable from a cell that said "not moving", and the
       detector's local-maximum test read it as quiet. The twin in `ppgdex-dsp.js` tracks the same
       flag beside its own grid, for the same reason and under the parity gate. */
    const _mvCov = new Uint8Array(_mvN);
    /* The difference spans about 20 ms at each sample rate. Between two neighbour samples the same
       movement is four times smaller at 200 Hz than at 50 Hz, and the noise is not, so the threshold
       hid it. Below 75 Hz the span is one sample. */
    const _mvLag = Math.max(1, Math.round(fs / 50));
    for (let i = _mvLag; i < N; i++) {
      const d = Math.abs(vm[i] - vm[i - _mvLag]);
      if (!Number.isFinite(d)) continue;
      const g = Math.floor((i / fs + off) / _mvDt);
      if (g >= 0 && g < _mvN) {
        _mvCov[g] = 1;
        if (d > _mvGrid[g]) _mvGrid[g] = d;
      }
    }
    const movementOnsets = _movementOnsets(_mvGrid, _mvDt, { covered: _mvCov, floor: ONSET_FLOOR_MG });

    const rracc = _rraccEpochs(vm, fs, off);
    const hi = rracc.filter((e) => e.conf === 'high'),
      rrVals = hi.map((e) => e.rr);
    const rraccSummary = rracc.length
      ? {
          mean: rrVals.length ? +mean(rrVals).toFixed(1) : null,
          sd: _rmOrNull(std(rrVals), 1),
          highPct: Math.round((hi.length / rracc.length) * 100),
          nEpochs: rracc.length
        }
      : null;

    // ── Feature 2: RRacc vs EDR agreement (paired at the 5-min EDR cadence) ──
    let agreement = null;
    const edrEp = (epochs || []).filter((e) => e.resp > 0).map((e) => ({ tMin: e.tMin, edr: e.resp }));
    if (rracc.length && edrEp.length) {
      const pairs = [];
      for (const ep of edrEp) {
        const inWin = hi.filter((r) => r.tStartMin >= ep.tMin && r.tStartMin < ep.tMin + 5);
        if (inWin.length) pairs.push({ acc: median(inWin.map((r) => r.rr)), edr: ep.edr, tMin: ep.tMin });
      }
      if (pairs.length >= 3) {
        const deltas = pairs.map((p) => p.acc - p.edr),
          md = mean(deltas),
          sdd = /** @type {number} */ (std(deltas)), // pairs.length >= 3
          mae = mean(deltas.map((d) => Math.abs(d)));
        const ax = pairs.map((p) => p.acc),
          ex = pairs.map((p) => p.edr),
          max = mean(ax),
          mex = mean(ex);
        let num = 0,
          da = 0,
          de = 0;
        for (let i = 0; i < pairs.length; i++) {
          const va = ax[i] - max,
            ve = ex[i] - mex;
          num += va * ve;
          da += va * va;
          de += ve * ve;
        }
        /* ∅ ABSENCE IS NULL. Zero variance on one side leaves no correlation to compute, and 0 is
           a LEGAL r — "the two rates do not track each other". The card prints `ag.r` as a Pearson
           r, so the old 0 published a measured disagreement over a pairing no correlation came out of. */
        const _rOk = da > 0 && de > 0;
        const r = _rOk ? num / Math.sqrt(da * de) : null,
          disagree = deltas.filter((x) => Math.abs(x) > 3).length;
        agreement = {
          n: pairs.length,
          meanDelta: +md.toFixed(2),
          sdDelta: +sdd.toFixed(2),
          mae: +mae.toFixed(2),
          r: _rmOrNull(r, 2),
          rReason: _rOk ? null : 'zero variance on one side of the RRacc and EDR pairing — no correlation computable',
          disagreeRate: Math.round((disagree / pairs.length) * 100),
          loa: [+(md - 1.96 * sdd).toFixed(1), +(md + 1.96 * sdd).toFixed(1)],
          ba: pairs.map((p) => ({ mean: +((p.acc + p.edr) / 2).toFixed(1), diff: +(p.acc - p.edr).toFixed(1) }))
        };
      }
    }

    /* THE MOTION INDEX DOES NOT WAIT FOR A STAGE (unit KL-4c-2). It sat inside the consensus block
       below, which runs only when the night holds stages. The stage answer is now the built-in
       network's, and a realm that does not load the network holds no stage. A motion observation
       does not depend on that, so the index is taken here, for every epoch the ACC observed. */
    if (epochs && epochs.length) motionByTMin = epochMotion(deviceACC, fs, ecgT0Ms, durSec, epochs);
    /* REDUCED COVERAGE ANNOTATES (owner ruling 2026-09-17). Present only when the stream has a hole,
       or when the strap misses more than 30 s of the recording at an edge (Tern #20220), so a file with
       neither keeps its bytes. `refused` names the epochs that too few rows reached, and the reason
       stands only beside such an epoch. An epoch counts up to the end of the recording. */
    let motionCoverage = null;
    const gridSum = /** @type {any} */ (deviceACC)._gridSum || null;
    if (epochs && epochs.length) {
      const refused = [];
      let seen = 0,
        want = 0,
        edge = 0;
      for (const e of epochs) {
        const s0 = Math.round((e.tMin * 60 - off) * fs),
          s1 = Math.round((Math.min(e.tMin * 60 + 300, Number.isFinite(durSec) ? durSec : Infinity) - off) * fs);
        let c = 0;
        for (let i = Math.max(0, s0); i < Math.min(N, s1); i++) if (Number.isFinite(vm[i])) c++;
        seen += c;
        want += Math.max(0, s1 - s0);
        edge += Math.max(0, Math.min(0, s1) - s0) + Math.max(0, s1 - Math.max(N, s0));
        if (!motionByTMin || !motionByTMin.has(e.tMin.toFixed(1))) refused.push(e.tMin);
      }
      if (want > 0 && (N > nRows || gridSum || edge * 1000 > ACC_SUM_MS * fs))
        motionCoverage = { observedPct: +((100 * seen) / want).toFixed(1), refused, reason: refused.length ? 'low-acc-coverage' : null, ...(gridSum || {}) };
    }

    // ── Feature 3: sleep-stage consensus (ACC motion vote vs the stage series) ──
    let consensus = null;
    let consensusReason = /** @type {string | null} */ ('no-stage-series');
    if (epochs && epochs.length && stages && stages.length) {
      const stageBy = {};
      stages.forEach((s) => (stageBy[s.tMin.toFixed(1)] = s.stage));
      // GROSS-motion index from jerk (|Δ vector-magnitude|): suppresses the always-present
      // respiratory chest movement + gravity baseline, so only real body movement scores.
      const dmv = new Float64Array(N);
      for (let i = 1; i < N; i++) dmv[i] = Math.abs(vm[i] - vm[i - 1]);
      const rawMot = [];
      for (const e of epochs) {
        const s0 = Math.round((e.tMin * 60 - off) * fs),
          s1 = Math.round((e.tMin * 60 + 300 - off) * fs);
        let a = 0,
          c = 0;
        for (let i = Math.max(1, s0); i < Math.min(N, s1); i++) {
          // A NON-FINITE sample is a HOLE, not a reading. It must lower COVERAGE (c), never enter the
          // mean: one NaN would otherwise make the whole epoch's activity NaN. Holes appear when a
          // caller lays several ACC sessions onto one uniform grid and pads the silence between them —
          // the only way to keep index↔time alignment across a gap. Inert for a single continuous
          // session, where parseDeviceACC has already dropped every non-finite row.
          const d = dmv[i];
          if (!Number.isFinite(d)) continue;
          a += d;
          c++;
        }
        rawMot.push({ tMin: e.tMin, act: c > fs * 30 ? a / c : null });
      }
      const actVals = /** @type {number[]} */ (rawMot.filter((m) => m.act != null).map((m) => m.act)).slice().sort((a, b) => a - b);
      const qOf = (p) => (actVals.length ? actVals[Math.min(actVals.length - 1, Math.floor(actVals.length * p))] : 0);
      // null when no epoch holds motion: `top` is 0 then, so there is no range, and no epoch reads the floor
      const floor = /** @type {number} */ (median(actVals)),
        top = qOf(0.95),
        /* THE VOTE NEEDS A NIGHT WITH A RANGE (Tern #19855, row R1). The index below scales the night by
           its own median and 95th percentile. When fewer than about 5 % of the epochs move, or most
           of them do, both numbers sit on one level and the index stretches the sensor noise over
           0–100: a night with no motion then voted Wake in a third of its epochs.
           A median of 0 under a positive 95th percentile is a range; two zeros are not. */
        hasRange = motionHasRange(floor, top),
        span = Math.max(top - floor, 1e-6); // typical-sleep median → 0, p95 → 100
      let agreed = 0,
        total = 0,
        abstained = 0;
      const conflicts = [],
        voteRows = [];
      /* The per-epoch motion index, keyed by tMin, for EVERY epoch the ACC actually observed.
         It was already being computed here — but only INSIDE the vote loop, which `continue`s
         whenever the HRV stage for that epoch is missing, and it never left this block. So ECGDex
         exported no motionIndex at all while PpgDex and OxyDex both do, and the correlated-TCH's
         motion-ρ leg had two corners instead of three: measured over the 2026-07-16..26 corpus,
         every one of 11 nights folded with "ECGDex … 0 motion".
         Built here rather than in the loop because a motion observation does not depend on the HRV
         stager having an opinion — gating the two together is what made an available measurement
         look absent. Scale is the night's own median→0, p95→100, same as the vote reads; ρ is a
         correlation, so a per-node scale is what the other two corners use too. */
      for (const m of rawMot) {
        if (m.act == null) continue;
        const hrv = stageBy[m.tMin.toFixed(1)];
        if (!hrv) continue;
        const idx = Math.max(0, Math.min(100, ((m.act - floor) / span) * 100)),
          vote = MOTION_VOTE_LABEL[accMotionVote(idx)],
          hrvWake = hrv === 'Wake';
        total++;
        let status;
        if (vote === 'Ambiguous') {
          /* AN ABSTENTION IS NOT AN AGREEMENT (DEEP-AUDIT-III §6.1). The ACC vote is explicitly
             tri-state — the exported method string says "Wake>20 / Ambiguous 5–20 / Sleep<5" — and
             the middle state is the accelerometer DECLINING TO VOTE. Counting it as `agreed++` put
             it in the numerator while it also sat in the denominator, inflating the surfaced staging
             consensus % and its Strong/Moderate/Weak pill. It now leaves BOTH, which is what class
             3a requires of an epoch that carries no observation. */
          abstained++;
          status = 'ambiguous';
        } else if (hrvWake && vote === 'Wake (motion)') {
          agreed++;
          status = 'confirm-wake';
        } else if (!hrvWake && vote === 'Sleep (still)') {
          agreed++;
          status = 'confirm-sleep';
        } else {
          status = 'conflict';
          conflicts.push({ tMin: m.tMin, hrv, vote, dir: hrvWake ? 'HRV Wake · ACC still' : 'HRV ' + hrv + ' · ACC motion' });
        }
        voteRows.push({ tMin: m.tMin, idx: Math.round(idx), vote, hrv, status });
      }
      // Denominator = epochs where the ACC actually VOTED. `n` stays the epochs examined so the two
      // can never be confused, and `nAbstained` is published so a mostly-ambiguous night is visible
      // as thin evidence rather than as a confident score.
      const nVoted = total - abstained;
      consensusReason = !actVals.length ? 'no-motion-data' : !hasRange ? 'no-motion-range' : nVoted < 3 ? 'too-few-votes' : null;
      if (consensusReason == null)
        consensus = { rate: Math.round((agreed / nVoted) * 100), n: total, nVoted, nAbstained: abstained, nConflict: conflicts.length, conflicts: conflicts.slice(0, 40), voteRows };
    }

    // ── Feature 4: step count & gait ──
    const gait = _gait(vm, fs, off);

    /* §∅ — `off` was a fabricated 0 s on an unplaced stream until 2026-11-16, and every field keyed to
       it read exactly like a stream that began with the ECG. An unplaced stream now reports `off: null`
       with a named reason and withholds the ECG-relative fields. `gait` stays, because its counts need
       no alignment; `gaitAxis` says which axis its bout times sit on (refuse the rate, relabel the axis). */
    return {
      rracc: _placed ? rracc : [],
      rraccSummary: _placed ? rraccSummary : null,
      agreement: _placed ? agreement : null,
      consensus: _placed ? consensus : null,
      // Why `consensus` is null, or null beside a vote. An unplaced stream names its own reason.
      consensusReason: _placed ? consensusReason : _pl.reason,
      gait,
      gaitAxis: _placed ? 'ecg-relative' : 'acc-relative',
      off: _placed ? off : null,
      offReason: _pl.reason,
      accFs: fs,
      motionByTMin: _placed ? motionByTMin : null,
      // Why no epoch votes although each one has an index. Null when the epochs can vote.
      motionVoteReason: _placed && motionByTMin && /** @type {any} */ (motionByTMin)._hasRange === false ? 'no-motion-range' : null,
      motionCoverage: _placed ? motionCoverage : null,
      movementOnsets: _placed ? movementOnsets : [],
      durMin: +(nRows / fs / 60).toFixed(1)
    };
  }

  // ── multi-part split files (Polar Sensor Logger) ───────────────────────────
  // `…_ECG_part01of05.txt` … `of05` (and split ACC). Each part repeats the header.
  // Group by part-stripped base, concatenate in numeric part order (header from
  // part 1 only). Pure + DOM-free → unit-tested in both runners. The ECGDex app
  // streams primary-ECG part groups into one worker run and uses mergeMultipart
  // for the small companion (ACC/RR/HR) text streams.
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
    // parsed = [{name,text,kind?,stampMs?}]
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
        kind: arr[0].kind,
        stampMs: arr[0].stampMs,
        parts: held.got,
        partsAbsent: held.absent,
        fileParts: held
      });
    });
    return singles.concat(merged);
  }

  /* ── THE SUMMARY / SERIES EXPORT PAYLOAD, HEADLESS ──────────────────────────────────────────
     `buildV2()` and `exportJSON()` in ecgdex-app.js built this payload INLINE, so no committed
     fixture reached it and GATE B could not see a value in it move. The only evidence available
     to a reviewer was a pin on the app's source text, and a source pin dies on any reflow of the
     line (row `2026-11-24-four-nodes-summary-export-payload-has-no-known-answer`). These builders
     are the siblings of `ecgBuildNodeExport`: ONE implementation that the app, a committed
     fixture and any later road all call.
       r / list        — the recording(s). The app sorts the list ascending by t0Ms.
       opts.kernel     — the DexKernel namespace | null
       opts.provenance — GangliorProvenance.stamp() | null   (key always present)
       opts.generated  — ISO string (defaults to now at call time)
       opts.crossNight — the crossNight aggregate, computed by the caller from the SAME sorted
                         list (`ECGCross.crossNightBlock`). Absent ⇒ null, never a fabricated
                         aggregate (§∅).
     Field ORDER matches the app's historical payload byte-for-byte. */
  /* ONE TIMING BLOCK. `ecgBuildNodeExport` built this inline, so the SUMMARY payload — which
     declares the same `schema.name: 'ganglior.node-export'` — carried no `recording.timing` at all.
     A consumer reading the app's JSON download as a node-export found the shared fifteen-key block
     absent. The committed fixture is what made that visible: the gate that enumerates every equiv
     fixture reded on `absent — a builder stopped reaching the shared block` the first time this
     payload had a fixture to enumerate.
       `hostAxis` is the DISCIPLINED view (`_ecgPubAxis`), never the raw block: the builder reads
     `ppm` off whatever object it is handed, so a drawn column reaches `recording.timing` as an
     absence too. A measured axis hands over an identical copy. */
  function ecgTimingBlock(r) {
    if (!(typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock)) return null;
    return DexExport.timingBlock({
      hostAxis: _ecgPubAxis(r.hostAxis),
      timingSource: r.hostAxis ? r.hostAxis.timingSource : null,
      drawn: r.hostAxis ? r.hostAxis.deviceDrawn : null,
      /* ∅ `null` passes through: the shared builder reads an ARRAY as "looked and found none" and
         null as "did not look". `|| []` turned the second into a count of 0 (MSX-18). */
      resyncs: r.clockResyncs || null,
      // This node's seam instrument IS its counter-step detector, so the two counts are the same
      // measurement. The node says so; the shared builder no longer assumes it.
      seams: r.clockResyncs || null,
      seamsReason: r.clockResyncs ? null : 'no-device-clock-scan',
      /* The rate, and the two fields that say what happened to it. This node's span and step gates
         can measure a `ppm` and decline to spend it, so `applied` is the field that separates a
         corrected rate from a declined one, and `reason` names the gate. */
      rate: r.fs,
      rateRaw: r.fsRaw,
      rateApplied: r.hostAxis ? r.hostAxis.applied : null,
      rateReason: r.hostAxis ? r.hostAxis.reason : null,
      // Where `rate` came from (Tern batch 121 A2, DW-1). `null` where the node holds no label.
      fsSource: r.fsSource != null ? r.fsSource : null
    });
  }

  /* The AF rule on the RR intervals, as the export has carried it since schema 2. */
  function ecgRrRuleBlock(_rr) {
    return {
      verdict: _rr.verdict,
      flaggedWindowsPct: _rr.suspiciousPct,
      // the share is over the scored windows, of all the 32-beat windows of the record
      windowsScored: _rr.windowsScored == null ? null : _rr.windowsScored,
      windowsTotal: _rr.windowsTotal == null ? null : _rr.windowsTotal,
      deltaRREntropy: _rr.shannon,
      /* The denominator fact a reloaded export cannot otherwise reach: windows the screen
             refused because a dropout ran through them. `null` means the mask never arrived. */
      windowsSpanningGap: _rr.windowsSpanningGap == null ? null : _rr.windowsSpanningGap,
      /* Windows with enough usable beats that still gave no feature: no two neighbour intervals
             were left after the ectopic ones came out. They are in the denominator, unflagged. */
      windowsNoFeature: _rr.windowsNoFeature == null ? null : _rr.windowsNoFeature
    };
  }
  /* The 5-min windows that the epoch engine refused, each with its reason. The export of the page and
     the node-export both write this list. No refused window gives no key. */
  /** @param {any} r @returns {any} */
  function epochsRefusedKeys(r) {
    if (!Array.isArray(r.epochsRefused) || !r.epochsRefused.length) return {};
    return {
      epochsRefused: r.epochsRefused.map(function (/** @type {any} */ e) {
        const row = { tMin: e.tMin, n: e.n, reason: e.reason };
        if (e.sqi != null) Object.assign(row, { sqi: e.sqi });
        return row;
      })
    };
  }
  function ecgBuildSummaryExport(r, opts) {
    opts = opts || {};
    const p = r.profile || {};
    const round = (v, d = 2) => (v == null ? null : typeof v === 'number' ? +v.toFixed(d) : v);
    // ACC full-pipeline (reuse the render-time computation when present; else compute once)
    const accEx = r._accEx || (r.deviceACC && r.deviceACC.length && accExtras ? accExtras(r.deviceACC, r.accFs, r.t0Ms, axisEndSec(r), r.epochs, r.stages) : null);
    // per-5-min RRacc (median of high-confidence 30-s epochs) for timeseries alignment
    const accRespAt = ecgAccRespAt(accEx, r.epochs);
    const _geom = baevskyGeom(baevskySeries(r)); // ∅ only the measured intervals · Baevsky-SI inputs for the envelope (FOLLOWUP P4)
    const out = {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'ECGDex',
        nodeVersion: '1.1',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance !== undefined ? opts.provenance : null, // R1: build + input fingerprints
        doc: 'Single-signal ECG analyzer export. All metrics computed from raw ECG only. nulls = not computed at this recording length/quality. Time-series under `timeseries` are the cross-node currency (GlucoDex/CPAPDex/Ganglior consume these).',
        units: {
          rr: 'ms',
          hr: 'bpm',
          power: 'ms^2',
          sd: 'ms',
          time: 's',
          tMin: 'min',
          amplitude: 'uV',
          interval: 'ms',
          vo2: 'ml/kg/min',
          age: 'yr',
          ahi: 'events/h',
          cvhr: 'events/h',
          slope: 'ln-units/h',
          burden: '%',
          conf: '0..1'
        }
      },
      recording: {
        source: r.source,
        sampleRateHz: r.fs,
        /* ── WHERE THAT RATE CAME FROM (Tern batch 121 A2) ──────────────────────────────────────
           `ecgTimingResolve` falls back to 130 Hz with `fsSource 'assumed'` when no counter in the
           file is usable. The label reached the parser, `analyze` and one optional quality cell,
           and no export block beside the number it explains. Measured on three 20-min files of one
           beat per second and no stamp column: a 100 Hz file published `hr 78.0` and `durMin 15.4`,
           a 250 Hz file published `hr 31.2` and `durMin 38.4`, and the word `assumed` appeared zero
           times in either summary. ∅ `null`, never a guess, where the node holds no label.
           The SHARED timing block carries the same label as `fsSource` since DW-1: `ecgTimingBlock`
           passes it to `dex-export.js` `timingBlock` (board #12142, #12144). */
        sampleRateSource: r.fsSource != null ? r.fsSource : null,
        durationSec: round(r.durSec, 1),
        durationMin: r.durMin,
        tier: r.tier,
        tierNote: r.tierMsg,
        mode: r.mode,
        modeLabel: r.modeLabel,
        modeWhy: r.modeWhy,
        /* ∅ `!!` ERASED THE REFUSAL. With no ACC stream the node now states `ambulatory: null`,
           and `!!null` published `false` — the bus then read "measured, not ambulatory" over a
           record with no accelerometer. Consumers test `=== true`, so null costs them nothing. */
        ambulatory: r.ambulatory == null ? null : r.ambulatory,
        activityScore: r.activityScore,
        ...(r.activityScoreReason ? { activityScoreReason: r.activityScoreReason } : {}),
        /* ∅ A ZERO ANCHOR IS AN ANCHOR, never absence. The DSP reshape carries a 0 through now
           (`ecgdex-dsp.js:3831`), and this line nulled it again one layer later. */
        startEpochMs: r.t0Ms != null ? r.t0Ms : null,
        ...settleExportKeys(r),
        ...filePartsKeys(r),
        beats: r.nBeats,
        epochs5min: r.epochs.length,
        ...epochsRefusedKeys(r),
        longRecording: r.longRec,
        timing: ecgTimingBlock(r) // the SAME block the node-export writes — see `ecgTimingBlock`
      },
      quality: {
        analyzablePct: r.analyzablePct,
        cleanBeatPct: r.cleanBeatPct,
        coveragePct: r.coveragePct,
        mainWave: mainWaveExport(r.mainWave), // the SAME block the node-export writes
        activeMin: r.activeMin,
        spanMin: r.spanMin,
        fileSpanMin: r.fileSpanMin,
        uncoveredEdgeMin: r.uncoveredEdgeMin,
        fileCoveragePct: r.fileCoveragePct,
        gapMin: r.gapMin,
        gaps: r.nGaps,
        shortGaps: r.nShortGaps,
        shortGapSec: r.shortGapSec,
        lowCoverage: !!r.lowCoverage,
        correctionRatePct: r.correctionRate,
        beatsCorrected: r.nCorrected,
        ectopicBeatsCorrected: r.nEctopyCorrected,
        longShortPairBeatsCorrected: r.nLongShortCorrected,
        correctionNote:
          'beats replaced by local median: low-SQI + out-of-range + ectopic (>20% from local median, Malik/Kubios). ectopicBeatsCorrected isolates the ectopy-only fixes — these clean rMSSD/pNN50 of PAC/PVC spikes so the HRV agrees with PulseDex/Kubios. longShortPairBeatsCorrected counts the intervals that only the long-short rule took out. One R peak placed early or late makes such a pair, one extra peak does too, and so does an early beat with a full pause: the count does not tell them apart.',
        meanSQI: r.meanSQI,
        sqiNote:
          'kSQI · bSQI(±50ms) · RR-plausibility · flatline/rail · amplitude. Per-surge SQI rides on each Ganglior event as `sqi` (separate from `conf`, which now scales to CVHR surge magnitude).',
        meanSQICaveat:
          r.meanSQI != null && r.meanSQI < 0.6
            ? 'Mean SQI ' +
              r.meanSQI +
              ' is borderline (<0.6) — derived HRV/morphology are usable but lower-confidence; treat intervals & frequency metrics as directional and weight cross-node consensus accordingly.'
            : null,
        /* THE NOTE NAMED A DIVISOR THE CODE DOES NOT USE. It read "active time ÷ raw span", which
           is the division that would show a file edge carrying no beat; `coveragePct` divides by the
           beat span. Each number names its own divisor now. */
        coverageNote:
          'analyzablePct = cleanBeatPct × coveragePct. coveragePct = active(beat-covered) time ÷ the BEAT span (spanMin), so a file edge with no beat leaves it at 100. fileCoveragePct divides the same active time by the file span (fileSpanMin), and uncoveredEdgeMin names the minutes the beats never reached. When edgeSettle.applied is true, fileSpanMin leaves out the cut edges at the start and at the end of the file. Stray beats after strap-off do not inflate either one.'
      },
      hrv: {
        /* ∅ The key exists only on a record whose statistics all refused, so no other export moves. */
        ...(r.hrvAbsentReason ? { absentReason: r.hrvAbsentReason } : {}),
        time: {
          /* The key exists only on a record that doubts its own HRV; the Integrator already reads it. */
          ...(r.hrvLowConfidence ? { lowConfidence: true, lowConfidenceReason: r.hrvLowConfidenceReason } : {}),
          hr: r.dispHr,
          ...(r.dispHrReason ? { hrReason: r.dispHrReason } : {}),
          meanRR: r.meanRR,
          medianRR: r.medianRR,
          sdnn: r.dispSd,
          rmssd: r.dispRm,
          pnn50: r.dispPn,
          pnn20: r.dispPn20 ?? null,
          nn50: r.nn50,
          cv: r.cv,
          minRR: r.minRR,
          maxRR: r.maxRR,
          // The longest REMOVED span, so a consumer of the export can also tell the two apart.
          maxRRGapSpanning: r.maxRRGapSpanning,
          longestRR: r.longestRR,
          longRRCount: r.nLongRR,
          q25RR: r.q25,
          q75RR: r.q75,
          sdann: r.sdann,
          ...(r.sdannReason ? { sdannReason: r.sdannReason } : {}),
          sdnnIndex: r.sdnnIdx,
          lnRMSSD: r.lnrmssd,
          triangularIndex: r.triIdx,
          tinn: r.tinn ?? null,
          wholeRecordHR: r.hr,
          wholeRecordSDNN: r.sdnn,
          wholeRecordRMSSD: r.rmssd,
          wholeRecordPNN50: r.pnn50 ?? null,
          amo50: _geom.amo50,
          mode: _geom.mode,
          mxDMn: _geom.mxDMn,
          units: 'ms',
          geometricNote:
            'Baevsky-SI inputs (Brennan/Welltory convention): amo50 = amplitude of the modal RR (%), mode = modal RR (ms), mxDMn = RR variation range (SECONDS). Same values as the ⬇ HRVDex CSV columns; null when the NN series is empty.',
          windowNote:
            'sdnn/rmssd/pnn50 here are DISPLAY values = representative 5-min epoch median on overnight recordings (short recs: whole-record). For CROSS-NODE comparison use wholeRecordSDNN/wholeRecordRMSSD/wholeRecordPNN50 (whole-record) or sdnnIndex (mean of per-5-min SDNN).'
        },
        poincare: {
          sd1: r.sd1,
          sd2: r.sd2,
          sdsd: r.sdsd ?? null,
          sd2Base: r.sd2Base ?? null,
          guzikIndex: r.guzikIndex ?? null,
          portaIndex: r.portaIndex ?? null,
          ...(r.guzikIndex == null && r.hraReason ? { hraReason: r.hraReason } : {}),
          sd1sd2: r.sd1sd2,
          ellipseArea: r.ellArea,
          representativeWindow: r.poincareRep,
          representativeEpochIndex: r.poincareRepIdx ?? null,
          representativeEpochTMin: r.poincareRepTMin ?? null,
          pairsExcludedForGaps: r.poincarePairsCut ?? null,
          representativeWindowNote: r.poincareRep ? 'SD1/SD2 from the rep 5-min epoch (index/tMin given) so another node can reconstruct which window was plotted' : 'whole-record NN'
        },
        frequency: {
          totalPower: r.tp,
          vlf: r.vlf,
          lf: r.lf,
          hf: r.hf,
          lfhf: r.lfhf,
          lfnu: r.lfnu,
          /* MET-8e — the band peaks and VHF, as the node export carries them. */
          lfPeakHz: r.lfPeakHz ?? null,
          hfPeakHz: r.hfPeakHz ?? null,
          vhf: r.vhf ?? null,
          ...(r.lfPeakHz == null && r.lfPeakReason ? { lfPeakReason: r.lfPeakReason } : {}),
          ...(r.hfPeakHz == null && r.hfPeakReason ? { hfPeakReason: r.hfPeakReason } : {}),
          ...(r.vhf == null && r.vhfReason ? { vhfReason: r.vhfReason } : {}),
          ulf: r.ulf ?? null,
          ulfSpanH: r.ulfSpanH ?? null,
          ulfBins: r.ulfBins ?? null,
          ...(r.ulf == null && r.ulfReason ? { ulfReason: r.ulfReason } : {}),
          hfnu: r.hfnu,
          respRate: r.respRate,
          respRateEpochStats: r.respStats || null,
          method: 'Lomb–Scargle',
          respRateNote: 'respRate = whole-night scalar; respRateEpochStats = per-5-min EDR spread (min/max/median/sd) for resp-rate-instability screening (CPAPDex)'
        },
        nonlinear: {
          dfaAlpha1: r.dfa1,
          dfaAlpha2: r.dfa2 ?? null,
          sampleEntropy: r.sampen,
          ...(r.dfa1 == null && r.dfa1Reason ? { dfaAlpha1Reason: r.dfa1Reason } : {}),
          ...(r.dfa2 == null && r.dfa2Reason ? { dfaAlpha2Reason: r.dfa2Reason } : {}),
          ...(r.sampen == null && r.sampenReason ? { sampleEntropyReason: r.sampenReason } : {}),
          symbolicDynamics: {
            symDyn0V: r.symDyn0V ?? null,
            symDyn1V: r.symDyn1V ?? null,
            symDyn2LV: r.symDyn2LV ?? null,
            symDyn2UV: r.symDyn2UV ?? null,
            words: r.symDynWords ?? null,
            window: r.symDynWindow ?? null,
            ...(r.symDyn0V == null && r.symDynReason ? { reason: r.symDynReason } : {})
          },
          mse: {
            mseCI: r.mseCI ?? null,
            curve: r.mseCurve ?? null,
            n: r.mseN ?? null,
            ...(r.mseCI == null && r.mseReason ? { reason: r.mseReason } : {})
          },
          decelCapacity: r.dc,
          accelCapacity: r.ac,
          fragmentationPIP: r.pip,
          fragmentationIALS: r.ials,
          fragmentationPSS: r.pss,
          thresholds: {
            fragmentationPIPflagPct: null,
            decelCapacityLowMs: 4.5,
            decelCapacityNote: 'DC<4.5 ms = elevated all-cause mortality marker (PRSA, Bauer 2006)',
            pipNote: 'no published cut-off. Medians over 24 h of a 200 Hz ECG: healthy 55.4, coronary disease 65.4 (Costa 2017). The figure rises when the R-peak times are coarser',
            ialsNote: '1 / mean segment length — higher=more fragmented',
            pssNote: '% NN outside segments of three or more intervals'
          }
        }
      },
      personalization: {
        // DEEP-AUDIT §19 — the note below was FALSE for age/sex/weight/height/elevation/cpap: those six
        // could never be null, because the population default (42 y · M · 80 kg · 178 cm) was written as
        // if the user had entered it. A profile nobody filled in shipped as personal identity data.
        // `_ent()` writes a field ONLY when the cascade says the user actually set it ('you'), or a
        // recording detected it ('detected') — exactly the discipline hrMax/restingHR/vo2 already used.
        // What COMPUTE actually ran on is not lost: it moves to `assumedDefaults` below, labelled.
        profile: (function () {
          var o = p._origins || null;
          var ent = function (field, val) {
            return o && (o[field] === 'you' || o[field] === 'detected') ? val : null;
          };
          return {
            age: ent('age', p.age),
            sex: ent('sex', p.sex),
            weightKg: ent('weight', p.weight),
            heightCm: ent('height', p.height),
            elevationM: ent('elevation', p.elev),
            cpapBipap: ent('cpap', p.cpap ? 'yes-in-use' : 'not-used'),
            onCPAP: ent('cpap', !!p.cpap),
            hrMaxEntered: p.hrmax && p.hrmax > 0 ? p.hrmax : null,
            restingHREntered: p.rhr && p.rhr > 0 ? p.rhr : null,
            vo2maxGroundTruthEntered: p.vo2gt && p.vo2gt > 0 ? p.vo2gt : null,
            note: 'All fields the user entered/selected in the profile panel. null = left on auto/default.'
          };
        })(),
        // The population priors COMPUTE actually used where the user entered nothing. NOT personal data —
        // recorded so the derived numbers stay reproducible without pretending they describe this person.
        assumedDefaults: (function () {
          var o = p._origins || null;
          var asm = function (field, val) {
            return o && (o[field] === 'you' || o[field] === 'detected') ? null : val;
          };
          return {
            age: asm('age', p.age),
            sex: asm('sex', p.sex),
            weightKg: asm('weight', p.weight),
            heightCm: asm('height', p.height),
            elevationM: asm('elevation', p.elev),
            onCPAP: asm('cpap', !!p.cpap),
            source: 'population norm (NHANES age×sex; Tanaka HRmax) — the value the analysis ran on',
            note: 'null = the user supplied this field, so no default was needed. A non-null value here is NOT a measurement of this person.'
          };
        })(),
        ansAge: null /* ANS Age REMOVED 2026-06-21 (external-review WP-A); key kept null for node-export back-compat (consumers tolerate null). */,
        restingHR: r.rhrEff ?? null,
        /* The source of `restingHR`: 'profile' (entered), 'record', 'detected' (an earlier recording),
           'floor-held' (HR floor plus 8) or 'session-mean'. The last two are not a resting rate.
           `restingHRHoldReason` says why this record gave none. */
        restingHRBasis: r.rhrBasis ?? null,
        restingHRHoldReason: r.rhrHoldReason ?? null,
        restingHRNocturnalFloor: r.hrFloor ?? null,
        hrMax: r.hrmaxEff ?? null,
        /* PFN-1 (Shrike 345 B1) · an entry the margin test could not check reads as such, never as a
           plain `user`: with no resting HR, or a held rate only, the 45 bpm margin leg did not run (`hrmaxMarginChecked`). */
        hrMaxSource: r.hrmaxRejected ? 'tanaka(entry-rejected)' : p.hrmax > 0 ? (r.hrmaxMarginChecked === false ? 'user(margin-unchecked)' : 'user') : 'tanaka',
        vo2maxBase: r.vo2base ?? null,
        vo2maxAdjusted: r.vo2adj ?? null,
        vo2maxGroundTruth: r.vo2gt ?? null,
        altitudeFactor: r.altFactor ?? null,
        altitudeFactorFormula: 'no elevation entered → null; elev≤1500m → 1; else 1 − 0.0033·(elev−1500)/100',
        vo2maxFormula: 'Uth–Sørensen 15.3·HRmax/HRrest, ×altitudeFactor, then ×(1 + clamp(±0.08, 0.10·(lnRMSSD−3.4)))',
        expectedRMSSDForAge: r.expRmssd ?? null,
        expectedRestHRForAge: r.expRHR ?? null
      },
      apnea: r.ambulatory
        ? {
            reportable: false,
            suppressedReason: (r.apneaSuppressed && r.apneaSuppressed.suppressedReason) || 'ambulatory — CVHR invalid under exercise',
            cvhrIndex: null,
            onCPAP: !!p.cpap,
            method:
              'CVHR (Hayano) + CPC (Thomas 2005) — WITHHELD: recording is ambulatory/awake-active, exercise HR dynamics read as cardiogenic oscillation. Mirrors the R5 null-model pattern (index withheld with a reason, never fabricated).'
          }
        : r.longRec
          ? {
              cvhrIndex: r.cvhr.index,
              cvhrEvents: r.cvhr.events.length,
              onCPAP: !!p.cpap,
              /* `method` RE-WRITTEN 2026-07-31 (§10). It read "CVHR/cardiopulmonary-coupling proxy
                 (Hilmisson 2019) — ECG-only, screen not diagnosis", which claimed a coupling
                 computation that did not exist until #580 AND implied the block estimates apnea
                 burden. It now names the two things actually computed and states the one validated
                 relationship, with its measured strength — no proxy claim, no severity mapping.
                 `estimatedAHI` + `riskCategory` are GONE, not nulled: see ecgdex-profile.js. */
              method:
                'CVHR index (cyclic variation of HR, Hayano) + CPC band shares (Thomas 2005). NOT an apnea–hypopnea index: against device-scored residual AHI over 39 paired nights the CVHR index did not track it (r = −0.151, p = 0.36); only cpc.hfcPct did (r = −0.408, p = 0.009). Screen-adjacent signal, not diagnosis.',
              cpc: r.crc && r.crc.cpc ? r.crc.cpc : null,
              surgeEscalationPct: r.surgeEsc ? r.surgeEsc.escalationPct : null
            }
          : null,
      hrvStability: r.hrvStab
        ? {
            sigma_lnRMSSD_slope: r.hrvStab.sigma_lnRMSSD_slope,
            var_lnRMSSD_slope: r.hrvStab.var_lnRMSSD_slope,
            mean_lnRMSSD_slope: r.hrvStab.mean_lnRMSSD_slope,
            classification: r.hrvStab.classification,
            windows: r.hrvStab.nWindows,
            ref: 'Li & Kiyono 2026 Sensors 26(4):1118 [CC BY 4.0]',
            interpretation: 'slope<0 stabilizing (favourable) · slope>0 rising instability (glycemic-risk signal)',
            series: r.hrvStab.series
          }
        : null,
      cardiorespiratory: r.crc
        ? {
            edrRespRate: r.crc.respFromEDR,
            rsaEfficiencyRatio: r.crc.rsaEfficiencyRatio,
            rsaAmplitudeBpm: r.crc.rsaAmplitudeBpm,
            /* The share of the 4 Hz grid that a hole left with no beat, so the two RSA values do not read it. */
            rsaLeftOutFrac: r.crc.gridGapFrac,
            crcPLV: r.crc.crcPLV,
            /* The key is present only when the PLV is refused — the §1.10 idiom beside the EDR rate,
               so a measuring night's export keeps its bytes. */
            ...(r.crc.crcPLVReason ? { crcPLVReason: r.crc.crcPLVReason } : {}),
            /* The 60 s windows behind the mean, and the ones that a hole in the beats took out of it. */
            crcWindows: r.crc.crcWindows,
            crcWindowsLeftOut: r.crc.crcWindowsLeftOut,
            // 'shown' | 'not shown' | null with a reason; the highest value and the smallest window count of the 19 copies
            crcLink: r.crc.crcLink,
            ...(r.crc.crcLinkReason ? { crcLinkReason: r.crc.crcLinkReason } : {}),
            crcPLVChance: r.crc.crcPLVChance,
            crcShareAbove: r.crc.crcShareAbove,
            crcShifts: r.crc.crcShifts,
            crcWindowsMinShift: r.crc.crcWindowsMinShift,
            couplingStrength: null,
            couplingStrengthReason: r.crc.couplingStrengthReason,
            plvDuringSurges: r.crc.plvDuringSurges,
            plvBaseline: r.crc.plvBaseline,
            perEpochPLV: r.crc.epochCRC,
            method: 'EDR (R-peak amplitude modulation) ⟷ RR coupling — ECG-only, no airflow/PPG',
            refs: {
              rsaEfficiency: 'Border et al. 2025 arXiv:2507.00597 (RSA minimises cardiac power; ~1.5× insp HR optimum)',
              crcPLV: 'in-house: 1:1 phase in 60 s windows. arXiv:2508.00773 is related and differs: n:m phases at each heartbeat, windows of 50 beats, no limit given',
              crcLink: 'in-house: crcPLV above all 19 copies with the breath moved in a circle by 1/20 to 19/20 of the record; band ± 0.05 Hz around the breath rate, no published source for the width'
            },
            interpretation:
              'rsaEfficiencyRatio = insp:exp HR ratio (higher = stronger RSA). crcPLV ∈ [0,1], with no target: a record with no link also gives a value, and crcPLVChance is the highest that chance gave on this record. crcLink is not a finding on one night: chance alone shows a link in 1 of 20. crcShareAbove is near 0.05 by chance. plvDuringSurges against plvBaseline does not confirm or rule out a surge. All derived from existing pipeline outputs — zero new sensors.'
          }
        : null,
      morphology: r.morph
        ? {
            ectopy: {
              pvc: r.morph.nPVC,
              pac: r.morph.nPAC,
              // The two counts above are null when nothing was assessable, so the denominator travels.
              beatsAssessed: r.morph.beatsAssessed,
              beatsUnassessed: r.morph.beatsUnassessed,
              pvcBurdenPct: r.morph.pvcBurden,
              pacBurdenPct: r.morph.pacBurden,
              couplets: r.morph.couplets,
              ventricularRunsGE3: r.morph.runsGE3,
              bigeminyCycles: r.morph.bigeminyCycles,
              // onset to end on the median beat, the same number as `intervals.qrsDur`
              medianQRSWidthMs: r.morph.delin && r.morph.delin.valid ? r.morph.delin.qrsDur : null,
              // the beat-typing yardstick: one lobe of the BAND-PASSED beat, about half of a QRS duration
              typingLobeWidthMs: r.morph.medW
            },
            intervals: r.morph.delin.valid
              ? (function () {
                  var dq = r.morph.delin.qrsDur;
                  var qt = r.morph.qtcTrend || [];
                  // a window with no confirmed QRS edge never reaches the trend, so count it where it refused
                  var nSat = (r.morph.qtcTrendRefused || []).filter(function (w) {
                    return w.reason === 'qrs-edge-not-found';
                  }).length;
                  var satFrac = qt.length + nSat ? +(nSat / (qt.length + nSat)).toFixed(2) : null;
                  var sampleMs = +(1000 / (r.fs || 130)).toFixed(2);
                  return {
                    qrsDur: dq,
                    qrsDurDelineated: dq,
                    qrsDurSaturated: !!r.morph.delin.qrsSaturated,
                    qrsSaturatedWindowFraction: satFrac,
                    qrsDurMethod: 'median beat, onset to end: a 30 ms stretch with no slope above 5 % of the steepest',
                    qt: r.morph.delin.qt,
                    qtcBazett: r.morph.delin.qtcBazett,
                    qtcFridericia: r.morph.delin.qtcFrid,
                    // Why the three above read null: 't-wave-absent', 't-end-saturated',
                    // 'qrs-edge-not-found', 'qrs-implausible' or 'no-median-beat'. Null when they stand.
                    qtWithheldReason: r.morph.delin.qtReason,
                    tWaveResolved: r.morph.delin.tPresent,
                    // The beats the median template was built from: a QT off 8 beats reads like one off 808 otherwise.
                    nBeats: r.morph.medianBeat && r.morph.medianBeat.nUsed != null ? r.morph.medianBeat.nUsed : null,
                    pr: r.morph.delin.pr,
                    stLevel: r.morph.delin.st,
                    rAmplitude: r.morph.delin.Ramp,
                    tAmplitude: r.morph.delin.Tamp,
                    pWaveResolved: r.morph.delin.pPresent,
                    sampleGridMs: sampleMs,
                    precisionNote:
                      'Intervals reported in ms but resolved on a ' +
                      sampleMs +
                      ' ms sample grid (' +
                      ecgFsReadable(r.fs || 130) +
                      ' Hz) → ±1 sample (~' +
                      sampleMs +
                      ' ms) uncertainty. Clinical QT analysis wants ≥250 Hz; treat as a within-subject directional trend, single lead ≠ 12-lead.'
                  };
                })()
              : {
                  withheld: true,
                  reason:
                    r.morph.delin.qtReason === 'qrs-edge-not-found'
                      ? 'qrs-edge-not-found (no quiet stretch marks the QRS onset or its end)'
                      : 'no valid median beat (insufficient clean aligned normal beats)'
                },
            qtcTrend: r.morph.qtcTrend ? r.morph.qtcTrend : null,
            /* ∅ F2 — a window the blanking runs took is a NAMED absence, so it rides beside the
               trend rather than leaving a hole the note below has to explain in prose. The key
               appears only when a window refused, so a clean night keeps today's bytes. */
            ...(Array.isArray(r.morph.qtcTrendRefused) && r.morph.qtcTrendRefused.length ? { qtcTrendRefused: r.morph.qtcTrendRefused } : {}),
            qtcTrendNote: r.morph.qtcTrend
              ? 'Per-15-min windowed median-beat QTc (Bazett). The cross-node feed GlucoDex lines up against overnight glucose — rising QTc as glucose falls is the beat-level hypoglycemia⟷repolarisation link. Within-subject trend, single lead ≠ 12-lead. A window whose T-end could not be delineated inside the median-beat window (`qtSaturated` — no sample before the window edge confirms the end, no repolarisation downslope, or a T peak on the truncated search boundary) is WITHHELD entirely rather than reported at the window edge, so a shorter trend means those windows were dropped, not that the night was quiet. Of the windows that remain, `unstable:true` deviates >60 ms from their median — a residual delineation artifact (lead-vector or T-end flip), NOT physiology; exclude them before reading a QTc trend or correlating against glucose. A window with no value is listed in `qtcTrendRefused` with its minute, its beat count and its reason: `blanking-run` (a blanking run of the capture sidecar), `too-few-beats` (under 40), or the reason of the QT.'
              : 'Withheld — recording too short / too few clean windows for a QTc trend (single summary QTc in `intervals` only).',
            twa: r.morph.twa ? r.morph.twa.uv : null,
            tWaveAlternans: r.morph.twa
              ? {
                  uv: r.morph.twa.uv,
                  controlUv: r.morph.twa.controlUv,
                  nWindows: r.morph.twa.nWindows,
                  nBeats: r.morph.twa.nBeats,
                  max: r.morph.twa.max,
                  controlMaxUv: r.morph.twa.controlMaxUv,
                  // only on a refusal, so an export with a figure keeps its shape
                  ...(r.morph.twa.reason ? { reason: r.morph.twa.reason } : {}),
                  method: r.morph.twa.method,
                  note: 'Single-lead MMA screen, not the spectral clinical test. `uv` and `nBeats` are the medians over the windows. `max` is the largest window: `tMin` is its first beat, in minutes from the start of the recording. `controlUv` and `controlMaxUv` read the same beats in the order A, A, B, B, which cannot hold an alternans, so they give the figure of the noise. The step cap of the method makes a large alternans read too low when it fills less than half of a window. No limit applies.'
                }
              : null,
            afScreen: r.morph.af.engine
              ? {
                  engine: r.morph.af.engine,
                  verdict: r.morph.af.verdict,
                  reason: r.morph.af.reason,
                  /* the share of the analysed time in marked windows of 64 beats; the cut is 30 % */
                  flaggedTimePct: r.morph.af.flaggedTimePct,
                  windows: r.morph.af.windows,
                  flaggedWindows: r.morph.af.flaggedWindows,
                  /* each run of 5 or more marked windows; `startSample` indexes the joined signal */
                  episodes: r.morph.af.episodes,
                  windowCoverPct: r.morph.af.windowCoverPct,
                  rrRule: ecgRrRuleBlock(r.morph.af.rrRule),
                  note: 'Busit 0.3, a port of tenhz-af v2.2 (T. Jayarathna, MIT licence). It reads the signal in windows of 64 beats. `short-episode` is five or more marked windows in a row under the 30 % cut. Limits: bursts of noise and many early beats can read as fibrillation, atrial flutter has no answer of its own, and `no-af` does not exclude fibrillation. `rrRule` is the earlier rule on the RR intervals, with its own verdict. A screen of one lead, not a diagnosis.'
                }
              : {
                  ...ecgRrRuleBlock(r.morph.af),
                  note: 'RR-irregularity screen only — P-wave weak at 130 Hz. The rule takes the ectopic intervals out and reads five neighbour windows. Two limits: in short recordings at rest it read `possible-af` for 6.07 % of 1121 people without known fibrillation (95 % interval 4.74 to 7.63 %, ages 18 to 92; not measured over a night), and it does not name most records that hold little fibrillation. `no-af` does not exclude fibrillation.'
                },
            /* A second PVC caller. The page runs it after the first paint, so an export without a run says so. */
            klopytat: r.morph.klopytat
              ? {
                  state: r.morph.klopytat.state,
                  reason: r.morph.klopytat.reason == null ? null : r.morph.klopytat.reason,
                  version: r.morph.klopytat.version,
                  pvc: r.morph.klopytat.nPVC == null ? null : r.morph.klopytat.nPVC,
                  pvcBurdenPct: r.morph.klopytat.pvcBurden == null ? null : r.morph.klopytat.pvcBurden,
                  beatsAnswered: r.morph.klopytat.beatsAnswered == null ? null : r.morph.klopytat.beatsAnswered,
                  beatsRefused: r.morph.klopytat.beatsRefused == null ? null : r.morph.klopytat.beatsRefused,
                  /* null: the direction of the main wave is clear, so nothing was compared */
                  beatsRefusedByDirection: r.morph.klopytat.beatsRefusedByDirection == null ? null : r.morph.klopytat.beatsRefusedByDirection,
                  note: r.morph.klopytat.limits == null ? null : r.morph.klopytat.limits
                }
              : { state: 'not-run', reason: 'the page runs it after the first paint', pvc: null, pvcBurdenPct: null }
          }
        : null,
      sleep: r.ambulatory
        ? {
            suppressed: true,
            suppressedReason: (r.sleepSuppressed && r.sleepSuppressed.suppressedReason) || 'high-activity / ambulatory',
            stages: null,
            method:
              'Cardiorespiratory staging WITHHELD — ambulatory/awake-active recording (a walk is not a sleep study). Field kept present + explicitly suppressed so consumers never hit a missing key.'
          }
        : r.longRec
          ? (function () {
              var sm = r.stageMin || null,
                /* absence-ok: a LOCAL guard denominator only. The `tot > 0` test below is what turns
                   an absent total into a null fraction, and the published minute count reads
                   `r.totSleep` directly, so this zero can never reach a surface. */
                tot = r.totSleep || 0; // absence-ok: local guard denominator, never published
              var remF = sm && tot > 0 && sm.REM != null ? sm.REM / tot : null;
              // Physiological norm (adult): REM ~0.20–0.25. Flag an out-of-range single-signal
              // estimate rather than presenting it as measured truth. No deep share exists to flag.
              var flags = [];
              if (remF != null && (remF < 0.1 || remF > 0.35)) flags.push('REM ' + (remF * 100).toFixed(0) + '% outside plausible 13–25%');
              var net = r.stageNet || null;
              return {
                /* §∅: a long recording with no stage answer publishes null here and the reason
                   beside it, never 0 minutes of sleep. */
                totalSleepMin: r.totSleep ?? null,
                stageMinutes: sm,
                stageMinutesNote: sm ? ECG_STAGE_NREM_NOTE : null,
                /* The span that holds no stage, beside the minutes that do (reviewer item 920, F1).
                   The rich export already prints it. Without it a reader takes the staged minutes
                   for the whole night. */
                unstagedMin: r.unstagedMin ?? null,
                stagesReason: r.stagesReason || null,
                engine: net ? { id: net.id || null, release: net.release || null, epochSec: net.epochSec, gridSec: ECG_STAGE_GRID_S, gridRule: stageGridRule(net.epochSec) } : null,
                method: 'Stages from the built-in stage network over the beat series — a single-signal ESTIMATE, not a validated PSG hypnogram.',
                confidence: 'low',
                confidenceNote:
                  'Single autonomic channel cannot resolve true sleep stages reliably; minute counts are directional. Reconcile against another node (see Integrator staging_disagreement) or PSG.',
                plausibility: flags.length ? { ok: false, issues: flags } : { ok: true }
              };
            })()
          : null,
      acc: accEx
        ? {
            sampleRateHz: _fs2(accEx.accFs),
            durationMin: accEx.durMin,
            /* Why the stream was not placed against the ECG. Each field that needs the placement is then
               null, and without this key the null had no cause beside it. Absent on a placed stream. */
            ...(accEx.offReason ? { offReason: accEx.offReason } : {}),
            respiratoryRate: accEx.rraccSummary
              ? {
                  mean: accEx.rraccSummary.mean,
                  sd: accEx.rraccSummary.sd,
                  highConfidencePct: accEx.rraccSummary.highPct,
                  nEpochs30s: accEx.rraccSummary.nEpochs,
                  method:
                    'chest-axis ACC magnitude → detrend → FFT dominant 0.15–0.45 Hz per 30-s epoch; resp-band SNR ≥ ' +
                    EC_RRACC_SNR_DB +
                    ' dB = high-confidence (at most 5 % of white-noise epochs reach it)',
                  note: 'Independent of the ECG-derived EDR (see edrAgreement for cross-validation). Per-5-min values ride on timeseries.epochs[].accResp.'
                }
              : null,
            edrAgreement: accEx.agreement
              ? {
                  pairedEpochs: accEx.agreement.n,
                  pearsonR: accEx.agreement.r,
                  mae: accEx.agreement.mae,
                  meanDelta: accEx.agreement.meanDelta,
                  sdDelta: accEx.agreement.sdDelta,
                  limitsOfAgreement: accEx.agreement.loa,
                  disagreementRatePct: accEx.agreement.disagreeRate,
                  verdict: edrAgreementVerdict(accEx.agreement),
                  note: 'RRacc vs ECG-derived respiration (EDR), paired at the 5-min epoch cadence. The verdict reads the mean absolute error only, which is never smaller than the bias. Pearson r has no vote: a high r with a large bias is no agreement.'
                }
              : null,
            sleepStageConsensus: accEx.consensus
              ? {
                  consensusRatePct: accEx.consensus.rate,
                  epochs: accEx.consensus.n,
                  // §6.1 — the rate's denominator is epochs where the ACC actually voted; an
                  // Ambiguous vote is an ABSTENTION and leaves both sides of the ratio.
                  epochsVoted: accEx.consensus.nVoted,
                  epochsAbstained: accEx.consensus.nAbstained,
                  conflicts: accEx.consensus.nConflict,
                  conflictEpochs: accEx.consensus.conflicts.map((c) => ({ tMin: c.tMin, hrvStage: c.hrv, accVote: c.vote, direction: c.dir })),
                  method:
                    'gross-motion vote (jerk mean|ΔVM|, normalised 0–100): Wake>20 / Ambiguous 5–20 / Sleep<5, cross-checked vs the HRV+EDR stage. No vote when the 95th percentile of the night is under ' +
                    MOTION_VOTE_MIN_RANGE +
                    ' times its median. Ambiguous is an ABSTENTION: it is excluded from both sides of consensusRatePct.',
                  note: 'Conflicts may indicate PLMS, brief arousals without a sustained HR change, or sensor shift.'
                }
              : null,
            sleepStageConsensusReason: accEx.consensusReason,
            gait: accEx.gait
              ? accEx.gait.walking
                ? {
                    totalSteps: accEx.gait.totalSteps,
                    bouts: accEx.gait.bouts.length,
                    boutDetail: accEx.gait.bouts,
                    activityZones: accEx.gait.zonePct,
                    // The percentages divide by the covered minutes; a minute with a hole has no zone.
                    activityZoneMinutes: { covered: accEx.gait.zoneMinutesCovered, of: accEx.gait.zoneMinutes },
                    cadenceEpochs: accEx.gait.cadEpochs,
                    method: 'De-gravitated vertical magnitude band-passed 0.5–3.5 Hz, adaptive-threshold peak detection (≥ 250 ms inter-step). Single chest sensor → no left/right asymmetry.'
                  }
                : {
                    /* ∅ — The two arms that land here are NOT the same answer. Under 50 detected
                       steps the detector ran and concluded: `walking: false` is measured. At
                       `lowfs` it could not look at all, so both the conclusion and the count are
                       null and `reason` carries the cause (fixed at the producer, `_gait`). */
                    walking: accEx.gait.walking != null ? accEx.gait.walking : null,
                    totalSteps: accEx.gait.totalSteps != null ? accEx.gait.totalSteps : null,
                    reason:
                      accEx.gait.reason === 'lowfs'
                        ? 'ACC sample rate ' + _fs2(accEx.gait.accFs) + ' Hz < 7 Hz needed to resolve the 0.5–3.5 Hz step band'
                        : 'fewer than 50 steps detected (sleep / still recording)'
                  }
              : null,
            doc: 'Companion-accelerometer cross-checks computed in-node: independent respiratory rate, its agreement with ECG-derived respiration, sleep-stage motion consensus, and step/gait. ACC-derived, informational.'
          }
        : null,
      timeseries: {
        ...postureRuleKey(r),
        doc: 'Per-5-min-epoch aggregates — the primary cross-node feed. GlucoDex regresses epochRMSSD/epochHR for nocturnal autonomic-instability → IR-risk; epoch.qtc (when present, nearest 15-min windowed QTc) lets it line QTc up against overnight glucose.',
        epochs: r.epochs.map((e) => {
          const o = {
            tMin: e.tMin,
            tMs: ecgEpochMs(r, e),
            beats: e.n,
            /* The seconds those beats cover — see the node export's own projection (Tern batch
               121 A3). The two lists move together by the SHARED-SHAPE mandate. */
            coveredSec: e.coveredSec == null ? null : e.coveredSec,
            shortGapSec: e.shortGapSec == null ? null : e.shortGapSec,
            /* The window's mean beat quality, as the node export's row carries it (EP-1). A reader
               of this export could not see how clean a published window was. Null is an epoch
               that no per-beat quality reached. */
            sqi: e.sqi == null ? null : e.sqi,
            hr: e.hr,
            meanRR: e.meanRR,
            rmssd: e.rmssd,
            sdnn: e.sdnn,
            pnn50: e.pnn,
            lf: e.lf,
            hf: e.hf,
            lfhf: e.lfhf,
            respRate: e.resp,
            position: e.position || 'unknown'
          };
          Object.assign(o, epRateNote(e));
          // `mount-unknown` is a measured "not supine", so a reader needs the reason here too.
          if (e.positionReason) o.positionReason = e.positionReason;
          if (r.morph && r.morph.qtcTrend) {
            let best = null,
              bd = 1e9;
            for (const q of r.morph.qtcTrend) {
              const dd = Math.abs(q.tMin - e.tMin);
              if (dd < bd && dd <= 15) {
                bd = dd;
                best = q;
              }
            }
            if (best) o.qtc = best.qtc;
          }
          const ar = accRespAt[e.tMin.toFixed(1)];
          if (ar != null) o.accResp = ar;
          return o;
        }),
        sleepStages: r.longRec && !r.ambulatory ? r.stages.map((s) => ({ tMin: s.tMin, stage: s.stage })) : null
      },
      ganglior_events: r.events.map((ev) => {
        const { _sec, ...clean } = ev;
        return clean;
      }),
      reserved: {
        doc: 'Fields awaiting other fleet nodes/models; null until available.',
        osaTransformerLabels: null,
        osaTransformerRef: 'Almarshad 2026 Front.AI 9:1727091 (Phase 2 model)',
        deltaSBP: null,
        deltaSBPSource: 'BioZDex',
        glucoseCorrelation: null,
        glucoseSource: 'GlucoDex'
      }
    };
    /* The index's DENOMINATOR travels with it (DEEP-AUDIT-VI F3) — mirrors ecgBuildNodeExport
       field-for-field (SHARED-SHAPE mandate): `cvhrIndex` is events per hour of OBSERVED recording
       (nnRes.activeSec), not of wall span. Attached only when the index was computed. */
    if (out.apnea && out.apnea.cvhrIndex != null && r.cvhr && r.cvhr.denomSec > 0) out.apnea.cvhrHours = +(r.cvhr.denomSec / 3600).toFixed(2);
    /* §∅ — A NULL INDEX TRAVELS WITH ITS REASON. The mirror-window exclusion refuses the index when a
       dropout swallows most of the record's decision windows, and a bare `null` beside a `method`
       string reads as "no CVHR cycle occurred". The ambulatory branch carries its own
       `suppressed` flag, so this attaches only to the computed branch. */
    if (out.apnea && !r.ambulatory && out.apnea.cvhrIndex == null && r.cvhr && r.cvhr.reason) out.apnea.cvhrReason = r.cvhr.reason;
    if (out.apnea && !r.ambulatory && r.surgeEsc && r.surgeEsc.escalationReason) out.apnea.surgeEscalationReason = r.surgeEsc.escalationReason;
    return out;
  }

  /* ONE `generated` stamp for the series envelope. The app read `new Date().toISOString()` TWICE
     here, so a call that crossed a millisecond boundary published two different stamps for one
     file. One read cannot disagree with itself. */
  function ecgBuildSeriesExport(list, opts) {
    opts = opts || {};
    const recs = Array.isArray(list) ? list : [];
    if (recs.length === 0) return null;
    const generated = opts.generated || new Date().toISOString();
    return {
      kernel: opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'ECGDex',
        nodeVersion: '1.1',
        multiRecording: true,
        generated,
        provenance: opts.provenance !== undefined ? opts.provenance : null,
        doc: 'Array of per-recording v2.0 envelopes (each element is Integrator-readable unchanged) + a crossNight aggregate header.'
      },
      generated,
      recordingCount: recs.length,
      crossNight: opts.crossNight !== undefined ? opts.crossNight : null,
      recordings: recs.map((x) => ecgBuildSummaryExport(x, opts))
    };
  }

  /* `_fsReadable` and `_accRespAt` lived in ecgdex-app.js, and each still has a render-path
     caller. They move here beside the builder, and the app delegates: one road for each. */
  function ecgFsReadable(fs) {
    return Number.isFinite(fs) ? +fs.toFixed(2) : '—';
  }

  function ecgAccRespAt(accEx, epochs) {
    const at = {};
    if (accEx && accEx.rracc) {
      (epochs || []).forEach((e) => {
        const w = accEx.rracc.filter((x) => x.conf === 'high' && x.tStartMin >= e.tMin && x.tStartMin < e.tMin + 5).map((x) => x.rr);
        if (w.length) at[e.tMin.toFixed(1)] = +median(w).toFixed(1);
      });
    }
    return at;
  }

  global.ECGDSP = {
    genSynthetic,
    /* ∅ Exported so the surge-confidence refusal is pinnable without a raw-ECG run: `detectCVHR`
       cannot produce an absent amplitude. Additive; nothing else consumes it. */
    surgeConf,
    analyze,
    classifyMode,
    validateRR,
    validateNight,
    hrvConfidence,
    alignFirmwareRR,
    firmwareRREpochs,
    validateHR,
    /* §∅ — exported so the ORIGIN rule is pinnable. Reached only through `validateHR`, the
       fabricated origin is invisible: `validateHR` refuses below ten paired seconds and answers
       `null`, which is the same answer a correct refusal gives. Only the alignment itself shows
       WHERE a row was placed. Same reason the two HRV-geometry helpers below are exposed. */
    _alignDevSeconds,
    accAnalyze,
    accMount,
    accExtras,
    accMotionVote,
    epochMotionVote,
    movementOnsets: _movementOnsets, // exported for `movement-onset-parity` — the gate on the duplication
    /* Exposed for the `ecgdex-hrv-geometry` known-answer gate. Both were measured PSEUDO-TESTED
       2026-08-12 — covered by `analyze`, asserted by nobody — and the only route to them was a full
       raw-ECG run, which cannot pin a hand-derived histogram. Reaching them directly is what makes a
       known-answer possible. Additive export; nothing else consumes these. */
    triangularIndex,
    tinn,
    fragmentation,
    /* Same reason as the two above (`ecgdex-hrv-geometry`): measured PSEUDO-TESTED, and the only
       route to it was a full raw-ECG `analyze` run, which cannot pin a hand-derived thirds split.
       Additive; nothing else consumes it. */
    surgeEscalation,
    // Additive (contract rule: new data via a NEW field, never by changing an existing shape) —
    // the staging rules and the motion index are now gateable in their own right.
    netStageNight,
    netStageMinutes,
    stagesOnEpochGrid,
    ECG_STAGE_GRID_RULE,
    stageGridRule,
    /* The effort series and the refusal policy of the stage network. `ECG_STAGE_POLICY` is exported because the test
       holds it against @kestrel's ruled numbers in `tests/vectors/ecgdex-stage-model.json`, and a
       policy no test can read is a policy nobody checked. */
    strapEffort,
    ECG_STAGE_POLICY,
    ECG_STAGE_EPOCH_S,
    /* Additive, same reason the three above give: the stage emitter was PSEUDO-TESTED — reachable
       only through a full raw-ECG `analyze` run, which cannot plant a refused epoch and so cannot
       pin what the bus does with one. A null stage used to throw here on `.toLowerCase()`, and the
       leg that proves it no longer does needs to call this directly. */
    gangliorEvents,
    epochMotion,
    stampEpochPositions,
    bandpass,
    detectPeaks,
    ecgRails,
    // ∅ F1 — gated directly, because the span list is the only statement a lead-off makes
    ecgFlatSpans,
    /* Additive export for the PAT worker. `detectPeaks` returns INTEGER sample indices; `refinePeaks`
       is what turns them into the sub-sample R positions the rest of this node uses, and it was
       unreachable from outside — so every external consumer was silently stuck on whole samples, with
       no way to tell. Measured 2026-09-14 on a real H10 night (35 305 beats): integer vs sub-sample
       beat times differ by p50 1.85 ms, p95 6.09 ms, max 7.70 ms — one full sample at 129.99 Hz.
       Negligible against a heartbeat, not negligible against a 60 ms PAT bar. */
    refinePeaks,
    /* Additive, same contract rule as the block above. DEEP-SCOUT-HOLLOW-GATES-FOLLOWUPS §EP-rest could
       not reach the composite per-beat SQI weights (0.30·kSQI + 0.28·bSQI + 0.24·rrPlaus + 0.18·ampOK)
       through `analyze`, because `genSynthetic` — even `scenario:'ambulatory'` — emits beats at sqi≈1,
       where every term is 1 and any weights summing to 1 give the same answer. Exposing the pure function
       lets a test hand it crafted beats in which exactly ONE term differs, so each weight is pinned by a
       DIFFERENCE. Export-only: no call site changes, so this is compute-inert. */
    computeSQI,
    /* Additive, and it is what makes `computeSQI` REACHABLE from outside for the bSQI term.
       TCH-FUSED-ROBUST-HAT-FOLLOWUPS Do 5 finding 3: `computeSQI(int16, fs, peaks, times, peaksB)`
       requires `peaksB`, and only `detectPeaksB` produces it — so exporting the scorer without its
       second detector left the two-detector-agreement term unreachable, and a suspected-dead cue
       unmeasurable, from any consumer or gate. Export-only: no call site changes, compute-inert. */
    detectPeaksB,
    buildNN,
    longShortPairs,
    beatConfidence,
    beatTrust,
    hrConfidence,
    median,
    quant,
    mean,
    std,
    rmssd,
    /* Additive exports, same contract rule the blocks above state: the two §∅ refusals these carry
       were reachable only through a full raw-ECG `analyze` run, which cannot hand the estimator an
       empty successive-pair population or an epoch series whose rMSSD is null. Export-only — no call
       site changes. */
    pnn50,
    pnn20,
    hraIndices,
    symbolicDynamics,
    multiscaleEntropy,
    ulfPower,
    /* Additive, same rule: `nn50c` now takes the pair mask its percentage twin takes, and refuses an
       empty pair population. Both behaviours were reachable only through a full `analyze` run, which
       cannot hand the counter a crafted mask. Export-only — no call site changes, compute-inert. */
    nn50c,
    hrvStability,
    partKey,
    partsAbsent,
    partsAbsentText,
    partsDoubled,
    partsRefusedText,
    filePartsOf,
    mergeMultipart,
    lombScargle,
    nightBands,
    nightSpectrum,
    nuOf,
    /* Exported so their refusal guards are directly assertable. Additive only — no existing caller
       reaches them through this surface, and the internal call sites are unchanged. */
    poincareGeo,
    prsaCapacity,
    epochEngine, // §∅ epoch gap-exclusion + seam refusal, gated directly
    parseEcgRuns, // exported for its own legs: the row rule of the runs sidecar (Tern #25055, D17)
    placeRecordedSeams, // SEAM-SIDECAR-CONSUMPTION §4 — box-recorded seams onto this node's beat axis
    ecgDriftProfile: _ecgDriftProfile, // §3d drift strip — exported so the step, spike and no-reference arms are gateable without a 900 s text fixture
    ecgCaptureOrigin: _ecgCaptureOrigin, // which writer produced a file, decided from its name alone — the text of the two is identical
    attachEcgSidecars, // the one attach body for `_ECGRUNS` / `_ECGSEAMS` — the app's worker road calls it
    detectCVHR,
    couplingBySurge,
    surgeHoles,
    beatHeights,
    mainWaveDirection,
    detectOriented,
    oppositeBeats,
    cardiorespCoupling,
    plvWindows: _plvWindows, // the one phase-lock function of the record and its moved copies
    crcChance: _crcChance, // the chance level and its four refusals
    dfaAlpha1,
    dfaAlpha2,
    sampEn,
    parseTimestamp
  };

  /* ════════════════════════════════════════════════════════════════════════════════════════════
     THE ECG TIMING WALK — ONE implementation, BOTH lanes (DEEP-AUDIT-VI F2, 2026-09-01)
     ─────────────────────────────────────────────────────────────────────────────────────────────
     Everything this node knows about an ECG file's CLOCK — the sample rate, the dropouts, the
     mid-file resyncs, the host discipline, the device epoch — used to exist TWICE: here, and as a
     hand-written mirror inside `ecgdex-app.js`'s Blob worker. The banner below claimed the two
     were byte-for-byte; measured 2026-09-01 they were 96–320 ppm apart on real corpus nights,
     because this side gained the integer ns-counter rate, the host-axis correction and the resync
     discriminator and the worker's copy gained none of them. The app therefore analysed the same
     bytes on a different time axis than the gated headless path, and its exports carried no
     `hostAxis`/`deviceEpoch`/`tMsAt` at all.

     The fix is NOT to port the missing arithmetic into the worker — that is a third mirror, and
     this file already carries the tombstone of the last one (`CLOCK-UNIFY`, the worker's inline
     `_ckPF` that silently skipped the Clock Contract §2.7 range guard). It is to split the walk at
     the ONE line a Worker cannot cross:

       · `ecgTimingScan()`   — pure, SELF-CONTAINED arithmetic over rows. No DexClock, no closure
                               over module scope: `ecgdex-app.js` builds its worker from this
                               function's own `toString()`, so the worker RUNS this text rather
                               than a copy of it (gate: `ecgdex-app · worker runs the DSP's scan`).
                               It parses no timestamps — every stamp it meets travels out RAW.
                               One exception reads a SIZE and gives no clock: `isoMs` keeps packet
                               jitter out of the bounded list of host steps back.
       · `ecgTimingResolve()` — every DECISION, on the main thread where DexClock lives: which
                               candidates are resyncs, which axis sets `fs`, whether the host
                               correction is trustworthy, where each sample sits in time.

     WHY A RAW SCAN IS SUFFICIENT — the property that makes the split honest: a resync shifts the
     device axis by a constant, and every quantity the scan computes is a DIFFERENCE (sample-step
     sums, gap candidate deltas) or a value carried out verbatim (an anchor's raw counter). All of
     them are invariant under that shift, so the scan never needs to know a seam happened and
     `ecgTimingResolve` owns 100 % of the offset arithmetic. A scan that had to apply offsets could
     not be split from the parser, and this whole section would be a mirror again. */
  function ecgTimingScan() {
    // Local, deliberately: this function's TEXT is shipped into the app's Worker, so it may not
    // reference module scope. The two rate constants are the same numbers `ecgTimingResolve` and
    // the parser used before the split; the gate asserts the worker's copy of them agrees.
    var AXIS_EVERY = 500; // ≈3.8 s at 130 Hz → ~4000 anchors on a 434 min file
    var SAMPLE_MAX_MS = 50; // above this a delta is a dropout candidate, never a sample interval
    var nsCol = null,
      ecgCol = null,
      msCol = null, // the column the header names `[ms]`; null when it names none
      sawFirstRow = false,
      uvPerUnit = 1;
    var openBack = null; // the step back whose next row has not come yet
    /* ∅ THE DROP COUNTER AND THE STEP IT MUST NOT BE SPENT AS. A data row the sample column refuses
       is skipped, and before this counter a file that lost rows published the same shape as a file
       that lost none. `brokeAfter` carries the skip one row forward: the next accepted row's device
       step spans TWO sample intervals, and at 130 Hz that is 15.4 ms — under the 50 ms dropout
       threshold, so both rate chains below folded it in as ONE period and DEFLATED the published
       rate. `rateStepsAfterDrop` is the population that answers how often that happened. */
    var brokeAfter = false,
      rowsDropped = { sample: 0, short: 0, total: 0, rateStepsAfterDrop: 0 };
    var prevMs = null,
      msStep = null,
      stepSum = 0,
      stepN = 0,
      firstRelMs = null,
      lastRelMs = null;
    var prevNsMs = null,
      firstNsMs = null,
      firstNsInt = null,
      nsStepSum = 0,
      nsStepN = 0;
    var headStamps = [],
      lastStamp = null,
      prevStamp = null;
    var candidates = [],
      hostBacks = [],
      anchors = [];
    // The size of a host step only, never a clock: the shared parser does not travel into the Worker. NaN = not an ISO stamp.
    var isoMs = function (v) {
      var m = /^\s*(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(\.\d+)?/.exec(v);
      return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + Number(m[7] || 0) * 1000 : NaN; // absence-ok: a stamp with no fraction is on the whole second
    };
    return {
      /* Called for the FIRST line only, and only when its last column is non-numeric (i.e. it is a
         header). Locating the ns column BY HEADER NAME rather than by position is the same rule
         PpgDex's channel layout follows, and for the same reason: a positional guess is silently
         wrong on a layout it was not written for. */
      header: function (cols) {
        for (var hc = 0; hc < cols.length; hc++) if (/sensor\s*timestamp/i.test(cols[hc])) nsCol = hc;
        /* THE `[ms]` COLUMN BY HEADER NAME TOO. The third column of a file with three columns is the ECG
           value, and each fall of the signal then reads as a counter that runs back. */
        for (var mc = 0; mc < cols.length; mc++) if (mc !== nsCol && /\[ms\]/i.test(cols[mc]) && !/phone/i.test(cols[mc])) msCol = mc;
        /* THE SAMPLE COLUMN BY HEADER NAME, the same rule the HR column follows one screen down and
           for the same measured reason. Both parse bodies read `p[p.length - 1]`, and on the one real
           layout (`Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]`) that is the sample
           column only while every row carries four fields. A row truncated after the `[ms]` column
           hands the LAST field, and the last field is then a MILLISECOND COUNTER read as microvolts:
           a ~2.8e6 value clamped to the +32767 rail, a full-scale sample the device never emitted.
           A named column cannot slide, and a row too short to hold it is a drop with a reason.
           Returned rather than only remembered, because the caller owns the cell read. */
        /* THE UNIT TRAVELS WITH THE COLUMN. A header with `[mV]` or `[V]` was read as µV, so a beat of
           1 mV became 1 µV and no message said so. */
        for (var ec = 0; ec < cols.length; ec++) {
          var eh = String(cols[ec] == null ? '' : cols[ec])
            .trim()
            .toLowerCase();
          var eu = /[[(]\s*(n|u|\u00b5|\u03bc|m|)v\s*[\])]/.exec(eh);
          if (/\becg\b/.test(eh) || eu) {
            ecgCol = ec;
            if (eu) uvPerUnit = { n: 1e-3, m: 1e3, '': 1e6 }[eu[1]] || 1;
            break;
          }
        }
        return ecgCol;
      },
      // The sample in µV. A header that names no unit keeps µV, the unit of both known writers.
      toUv: function (v) {
        return v * uvPerUnit;
      },
      /* Called for a DATA row the caller could not read a sample from. `kind` is `'short'` when the
         row cannot hold the named sample column at all and `'sample'` when the cell is there and
         refuses — two different file defects, counted apart (the §∅ shape `_hrvParseSummaryRows`
         already publishes). */
      dropped: function (kind) {
        if (kind === 'short') rowsDropped.short++;
        else rowsDropped.sample++;
        rowsDropped.total++;
        brokeAfter = true;
      },
      /* One DATA row. `sampleIdx` is the caller's post-push sample count (1 for the first row), so
         `sampleIdx - 1` is the index of this row's sample — the `gaps[].idx` first-after-the-hole
         convention both producers must agree on (INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS §2.1). */
      row: function (p, sampleIdx) {
        var stamp = p[0] != null && String(p[0]).trim() ? p[0] : null;
        /* THE RECORDING'S ANCHOR is Clock Contract §4's "tMs of the first VALID sample" — the first
           stamp that PARSES, not merely the first that is non-empty: one malformed leading row
           invalidates that row, not the night. The scan cannot parse, so it carries the head stamps
           out and `ecgTimingResolve` takes the first that resolves.
           BOUNDED AT 64 (≈0.5 s of ECG), and the bound is stated rather than silent: an unbounded
           list would be an unbounded worker payload on a file whose stamp column is junk throughout,
           and a file with 64 consecutive unparseable stamps does not have a clock column this parser
           understands — `ecgTimingResolve` says exactly that instead of returning a later row's
           anchor. */
        if (stamp !== null && headStamps.length < 64) headStamps.push(stamp);
        /* The LAST valid row's phone stamp is the recording's clock END — kept RAW, empty included,
           so an unstamped final row resolves to `null` rather than reaching back for an earlier row's
           clock. READING the end is honest where reconstructing it from `durSec` + `gaps` is not:
           durSec is DATA seconds, so t0+durSec lands short of the truth by exactly the dropout time.
           Measured on the 2026-07-16..26 capture corpus, that shortfall put ECGDex's own events
           outside its declared window on 11 of 11 nights, by +8 min to +326 min. */
        /* A HOST CLOCK THAT WAS SET BACK, as a candidate: the text compare costs no parse and is right for ISO
           stamps. `ecgTimingResolve` reads the size. The list has a limit, so that a junk column stays small.
           Packet jitter puts thousands of stamps a few ms back, so a step that is clearly under the 1 s of the
           resolver does not take a place in the list. A stamp that `isoMs` cannot read keeps its place. */
        if (stamp !== null && lastStamp && stamp < lastStamp && hostBacks.length < 4096 && !(isoMs(stamp) - isoMs(lastStamp) > -999))
          hostBacks.push({ idx: sampleIdx - 1, stamp: stamp, prevStamp: lastStamp });
        lastStamp = p[0];
        sawFirstRow = true;
        /* This row follows a dropped one, so every device delta it opens spans the hole. The two rate
           chains below exclude it; the dropout CANDIDATE test does not, because the samples really
           are discontinuous here and that is the gap walk's business. */
        var spansDrop = brokeAfter;
        if (brokeAfter) {
          brokeAfter = false;
          rowsDropped.rateStepsAfterDrop++;
        }
        // Device counter for THIS row, in ms, RAW. `Number('')` is 0, not NaN, so the empty-string
        // case is excluded explicitly rather than by a sign test — and `> 0` would be WRONG: a
        // counter legitimately STARTS at 0, and rejecting row 0 anchors `firstNsMs` one sample late,
        // which reads as a 7.692 ms host↔device spread and flips `independent` on a derived column.
        var nsMs = null,
          prevNsOfRow = null;
        if (nsCol !== null && p.length > nsCol) {
          var nsRaw = p[nsCol];
          var rawNs = nsRaw === '' || nsRaw == null ? NaN : Number(nsRaw);
          if (isFinite(rawNs)) {
            /* A DEVICE STAMP IS AN INTEGER, AND `Number` CANNOT HOLD IT. The stamps count nanoseconds
               from 2000-01-01, about 8e17, where a double steps by 128 ns. That rounding changes
               each step by its own amount, so a column that was DRAWN from a sample rate shows many
               different steps and `hostAxis` reads it as a clock (Clock Contract §7). So the first
               stamp is subtracted as an integer, and only the difference becomes a number.
               `firstNsMs` stays the absolute value: the device-epoch check compares it at 48 h. A
               cell with a zero fraction (`…000.0`, as a second program can save it) is still a whole
               number. A cell with a real fraction or an exponent keeps the float path, and a drawn
               column of such cells can read as a clock. */
            var nsWhole = /^\s*(\d+)(?:\.0*)?\s*$/.exec(nsRaw);
            var nsInt = nsWhole ? BigInt(nsWhole[1]) : null;
            if (firstNsMs === null) {
              firstNsMs = rawNs / 1e6;
              firstNsInt = nsInt;
            }
            nsMs = nsInt !== null && firstNsInt !== null ? Number(nsInt - firstNsInt) / 1e6 : rawNs / 1e6 - firstNsMs;
            if (prevNsMs !== null) {
              var dn = nsMs - prevNsMs;
              // The ns column carries no float noise, so it needs no `msStep * 2.5` slack — the same
              // `< 50` guard the `[ms]` path uses excludes dropout rows from the rate.
              if (dn > 0 && dn < SAMPLE_MAX_MS && !spansDrop) {
                nsStepSum += dn;
                nsStepN++;
              }
            }
            /* The resync decision needs the PREVIOUS row's ns value; `prevNsMs` is about to hold
               THIS row's stepped one, and re-anchoring against that computes the adjustment off the
               wrong baseline (caught on the real 2026-08-27 seam: +86 s instead of −2.41e11 ms). */
            prevNsOfRow = prevNsMs;
            prevNsMs = nsMs;
          }
        }
        /* The millisecond chain: the named `[ms]` column; else the ns counter, when the header names one;
           else the third of four or more columns, which is the layout of a file with no header.
           The ns counter is absolute here, as the `[ms]` column is, so the parts of one recording compare. */
        var ms = msCol !== null ? parseFloat(p[msCol]) : nsCol !== null ? (nsMs !== null && firstNsMs !== null ? firstNsMs + nsMs : NaN) : p.length > 3 ? parseFloat(p[2]) : NaN;
        if (isFinite(ms)) {
          if (openBack !== null) {
            openBack.nextRawMs = ms;
            openBack = null;
          }
          if (firstRelMs === null) firstRelMs = ms;
          lastRelMs = ms;
          if (prevMs !== null) {
            var d = ms - prevMs;
            if (d > 0) {
              if (msStep === null && d < SAMPLE_MAX_MS && !spansDrop) msStep = d; // provisional step — anchors the gap threshold
              if (msStep && d > msStep * 2.5) {
                /* A CANDIDATE, not a verdict. Which clock says so is `ecgTimingResolve`'s
                     question, and answering it needs the phone stamps parsed — so both stamps
                     travel out and nothing here decides. */
                candidates.push({ idx: sampleIdx - 1, d: d, rawMs: ms, prevRawMs: prevMs, nsRelMs: nsMs, prevNsRelMs: prevNsOfRow, stamp: stamp, prevStamp: prevStamp });
              } else if (d < SAMPLE_MAX_MS && !spansDrop) {
                stepSum += d;
                stepN++;
              }
            } else if (d < 0) {
              /* EACH STEP BACK IS A CANDIDATE. No device interval is negative, so no bound applies. The
                   next row's value goes with it: one bad row steps back, and the next row steps forward. */
              openBack = {
                idx: sampleIdx - 1,
                d: d,
                rawMs: ms,
                prevRawMs: prevMs,
                nsRelMs: nsMs,
                prevNsRelMs: prevNsOfRow,
                stamp: stamp,
                prevStamp: prevStamp,
                nextRawMs: /** @type {number|null} */ (null)
              };
              candidates.push(openBack);
            }
          }
          prevMs = ms;
          /* The seam discriminator's "previous row" is the previous MS-CHAIN row, not simply the
               previous data row — a row without a usable `[ms]` column took part in neither delta. */
          prevStamp = p[0];
        }
        /* Host anchor, sampled. Emitted with the RAW device values and the RAW stamp; whether it is
           usable (does the stamp parse? did a resync invalidate it?) is resolved later. Row 1 is
           included so anchor 0 is exactly (0,0) once rebased — the node has already anchored `t0Ms`
           there, and a non-zero start would double-count it. */
        if (firstRelMs !== null && (sampleIdx === 1 || sampleIdx % AXIS_EVERY === 0) && stamp !== null) {
          var aRel = ms;
          if (isFinite(aRel) || nsMs !== null) anchors.push({ idx: sampleIdx - 1, rawMs: isFinite(aRel) ? aRel : null, nsRelMs: nsMs, stamp: stamp });
        }
      },
      done: function () {
        return {
          nsCol: nsCol,
          ecgCol: ecgCol,
          rowsDropped: rowsDropped,
          sawFirstRow: sawFirstRow,
          msStep: msStep,
          stepSum: stepSum,
          stepN: stepN,
          nsStepSum: nsStepSum,
          nsStepN: nsStepN,
          firstRelMs: firstRelMs,
          lastRelMs: lastRelMs,
          firstNsMs: firstNsMs,
          headStamps: headStamps,
          lastStamp: lastStamp,
          candidates: candidates,
          hostBacks: hostBacks,
          anchors: anchors
        };
      }
    };
  }

  /* Every clock DECISION, from a scan. Runs where DexClock does — the headless parser calls it
     directly, the app calls it on the main thread with the scan its Worker shipped back — so the
     two lanes cannot drift: there is one copy of this arithmetic and one copy of the scan's.
     Returns the timing half of a rec; the caller supplies `int16`/`source`. */
  function ecgTimingResolve(scan) {
    /* ── MID-FILE CLOCK RESYNC (DEEP-AUDIT-VI F1, 2026-09-01) ─────────────────────────────────────
       The H10 boots on its 2019-01-01 firmware epoch and adopts real time when a sync lands — and
       when that happens MID-FILE, both device columns (`[ms]` and `sensor [ns]`) step by the whole
       epoch difference (+241,586,765 s measured, 2026-08-27) while the phone column advances 86 s.
       The gap walk used to trust the device delta unconditionally, publishing a 2.41e8 s "dropout":
       coverage segments in 2034, coveragePct 0, and the Integrator silently dropping the night.
       THE DISCRIMINATOR IS PHYSICAL: through a real BLE dropout both clocks keep ticking, so the
       device delta ≈ the phone delta; only a clock step makes them disagree — by 7.6 years here,
       against which the 60 s bound below has 5 orders of headroom. An over-bound step is a
       RE-ANCHOR POINT (session-boundary semantics), never a dropout duration: the device axis is
       shifted so it continues at the phone-measured pace, the real gap (the phone delta) is
       recorded if it clears the normal gap threshold, and the event is surfaced via `clockResyncs`
       all the way to the export. When the phone stamps at the seam do not parse, a delta over the
       24 h ceiling still re-anchors — with `phoneDeltaMs: null` and NO gap entry, because a
       duration nothing measured must stay visible as unmeasured (§2.6), never fabricated. */
    // ECG_RESYNC_BOUND_MS is hoisted to module scope — the `_ACC` companion judges a seam by the same bound.
    var ECG_GAP_CEIL_MS = 86400000;
    /* The shortest hole that a step of the counter can keep, back or forward. The recorder computes the host
       stamp of a row back from the arrival of its packet, or gives one stamp to the whole packet, so two rows
       at the edge of a packet can be 0.5 s apart with no hole. A strap can start its counter again at each
       such edge, and the false holes then add up.
       LIMIT: a real hole of 1 s or less at such a step is lost, and the samples after it are early by it. */
    var ECG_STEP_HOLE_MIN_MS = 1000;
    var ECG_HOST_JITTER_MS = 300; // the host stamps go back by 287 ms at most with no step of the clock
    /* THE RECORDING'S ANCHOR — Clock Contract §4: `t0Ms` is the tMs of the FIRST VALID sample, i.e.
       the first stamp that PARSES. A malformed leading row invalidates that ROW, not the night, so
       the walk reads on; what it must never do is fabricate one (§2.6), and a file with no parseable
       stamp in `headStamps` keeps `t0Ms: null`. The app's Worker used to anchor on the first
       NON-EMPTY stamp instead — a quieter rule that turns one junk row into an anchorless night —
       and unifying the lanes here means the app adopts the contract's rule, not the reverse. */
    var t0Ms = null,
      offsetMin = null;
    var heads = scan.headStamps || [];
    for (var hi = 0; hi < heads.length; hi++) {
      var ht = parseTimestamp(heads[hi]);
      if (ht && ht.tMs != null) {
        t0Ms = ht.tMs;
        offsetMin = ht.offsetMin != null ? ht.offsetMin : null;
        break;
      }
    }

    // ── the seams, in row order: each one may shift the device axis and may leave a real gap ──
    var gaps = [];
    var clockResyncs = [];
    var clockMarks = []; // the rows where a clock stepped, for `placeRecordedSeams`
    var relOffsetMs = 0,
      nsOffsetMs = 0;
    var offsetAt = []; // {idx, relOffsetMs, nsOffsetMs} AFTER the seam at that row — for the anchors
    /* ⚠️ SEAM ANCHORS FOR THE DEVICE ABSCISSA — a step BETWEEN two anchors is otherwise smeared.
       `devMsAt` interpolates linearly between anchors sampled every ECG_ANCHOR_EVERY rows. A dropout
       is a STEP in the counter, and if it falls between two anchors the interpolation spreads it
       uniformly across that whole stride instead of placing it where it happened. Measured
       2026-09-13 on `synthetic_ecgdex_h10_gapped.txt`: two 20 s holes at rows 870 and 1741, anchors
       at stride 500 — the holes vanished from the beat times, every inter-beat delta fell under
       `GAP_S`, and `recording.durSec` inflated 17.07 → 59.40 s, i.e. the 60 s ENVELOPE reported as
       recorded time. That is a worse defect than the drift being fixed.
       So every seam contributes its own two anchors — the last sample before it and the first after —
       taken from the candidate's OWN ns readings, which is where the step's true size lives. */
    var seamAnchors = [];
    var msStep = scan.msStep;
    /* THE RAW COUNTER, for the refusal below. A counter that ran back is not a rate witness, also after
       this walk has put its seams right. So these two hold the forward seams only. */
    var rawSeams = [],
      rawNsOffsetMs = 0,
      rawOffsetAt = [],
      rawLastResyncRow = 0;
    var badRowIdx = -1; // the row of a one-row dip; the step out of it is no seam
    for (var ci = 0; ci < scan.candidates.length; ci++) {
      var c = scan.candidates[ci];
      var nsOffsetBefore = nsOffsetMs; // the offset governing the sample BEFORE this seam
      var prevAdj = c.prevRawMs + relOffsetMs;
      /* The phone stamps are parsed lazily, only at candidates. `pdc` clamps the known
         non-monotonic host stamps (≤287 ms backward) to zero rather than letting a negative
         "gap" through. */
      var rsPd = null,
        rsCurMs = null;
      if (c.prevStamp != null) {
        var rsPrev = parseTimestamp(c.prevStamp);
        var rsCur = c.stamp != null ? parseTimestamp(c.stamp) : null;
        if (rsPrev && rsPrev.tMs != null && rsCur && rsCur.tMs != null) rsPd = rsCur.tMs - rsPrev.tMs;
        if (rsCur) rsCurMs = rsCur.tMs;
      }
      var pdc = rsPd != null ? Math.max(0, rsPd) : null;
      if (c.d > 0) {
        var rawBefore = rawNsOffsetMs;
        if (pdc != null ? c.d - pdc > ECG_RESYNC_BOUND_MS : c.d > ECG_GAP_CEIL_MS) rawLastResyncRow = c.idx;
        if (c.nsRelMs != null && c.prevNsRelMs != null) {
          var rawAdj = pdc != null && c.d - pdc > ECG_RESYNC_BOUND_MS ? c.nsRelMs - c.prevNsRelMs - pdc : 0;
          if (Math.abs(rawAdj) > ECG_RESYNC_BOUND_MS) rawNsOffsetMs -= rawAdj;
          rawSeams.push({ idx: c.idx - 1, ns: c.prevNsRelMs + rawBefore }, { idx: c.idx, ns: c.nsRelMs + rawNsOffsetMs });
        }
        rawOffsetAt.push({ idx: c.idx, nsOffsetMs: rawNsOffsetMs });
        if (c.idx === badRowIdx + 1 && badRowIdx >= 0) continue;
      }
      if (c.d < 0) {
        /* A COUNTER THAT RUNS BACK. The counter cannot give the size of a hole at this row; the two host
           stamps can. The axis goes on by the host delta if that is a hole, and by one sample if not.
           LIMIT: in one row the host clock can go forward 200 s while the counter goes back. This reads a
           hole of 200 s, because the file cannot tell the two apart. PpgDex does the same. */
        var step = msStep || 0; // absence-ok: with no normal sample step in the file, the axis adds no time
        var hole = pdc != null && pdc > ECG_STEP_HOLE_MIN_MS;
        // ONE BAD ROW: the next row goes on from the row before. No gap, and no sample moves.
        var past = c.nextRawMs != null ? c.nextRawMs - c.prevRawMs : 0;
        if (past > 0 && past <= step * 5 && (past >= step * 1.5 || !hole)) {
          badRowIdx = c.idx;
          continue;
        }
        /* ROWS OUT OF ORDER move the two clocks back together, and that is no step of the counter.
           LIMIT: a hole in such a row is lost. The file holds nothing that shows its size. */
        if (rsPd != null && rsPd < -ECG_HOST_JITTER_MS && Math.abs(rsPd - c.d) <= ECG_HOST_JITTER_MS) continue;
        var goesOn = hole && pdc != null ? pdc : step;
        relOffsetMs -= c.d - goesOn;
        if (c.nsRelMs != null && c.prevNsRelMs != null && c.nsRelMs < c.prevNsRelMs) nsOffsetMs -= c.nsRelMs - c.prevNsRelMs - goesOn;
        clockResyncs.push({ idx: c.idx, deviceStepMs: Math.round(c.d), phoneDeltaMs: pdc != null ? Math.round(pdc) : null, atRelMs: prevAdj, hostOffsetMs: /** @type {number|null} */ (null) });
        if (hole) gaps.push({ idx: c.idx, ms: goesOn, atRelMs: prevAdj, endRelMs: prevAdj + goesOn });
      } else if (pdc != null && c.d - pdc > ECG_RESYNC_BOUND_MS) {
        // CLOCK RESYNC — re-anchor; the honest gap is the phone delta, if it is a gap at all. If not, one sample.
        var fwdHole = pdc > ECG_STEP_HOLE_MIN_MS;
        var fwdOn = fwdHole ? pdc : msStep || 0; // absence-ok: with no normal sample step in the file, the axis adds no time
        relOffsetMs -= c.d - fwdOn;
        clockResyncs.push({ idx: c.idx, deviceStepMs: Math.round(c.d), phoneDeltaMs: Math.round(Number(pdc)), atRelMs: prevAdj, hostOffsetMs: /** @type {number|null} */ (null) });
        if (c.nsRelMs != null && c.prevNsRelMs != null) {
          // the ns chain stepped at the same seam — re-anchor it identically
          var nsAdj = c.nsRelMs - c.prevNsRelMs - fwdOn;
          if (Math.abs(nsAdj) > ECG_RESYNC_BOUND_MS) nsOffsetMs -= nsAdj;
        }
        if (fwdHole) gaps.push({ idx: c.idx, ms: pdc, atRelMs: prevAdj, endRelMs: prevAdj + pdc });
      } else if (pdc == null && c.d > ECG_GAP_CEIL_MS) {
        // over the ceiling with no measurable phone delta: re-anchor, annotate, no gap entry
        relOffsetMs -= c.d;
        clockResyncs.push({ idx: c.idx, deviceStepMs: Math.round(c.d), phoneDeltaMs: null, atRelMs: prevAdj, hostOffsetMs: /** @type {number|null} */ (null) });
      } else {
        /* a dropout, not a sample interval — excluded from fs.
           THE `gaps[i].idx` CONVENTION: **`idx` is the FIRST SAMPLE AFTER the dropout — never the
           last one before it.** Both producers of this structure must agree; `tools/trio-batch.mjs
           mergeEcg` wrote `idx - 1` until 2026-07-31 and now writes `idx`. The consumer — the
           dead-time walk earlier in this file — tests `g.idx <= refIdx[k]`, which is only correct
           under first-after: a beat landing ON the boundary sample is after the hole and must carry
           the dead time. Pinned by the `gaps[].idx` leg in tests/dex-tests.js. */
        gaps.push({ idx: c.idx, ms: c.d, atRelMs: prevAdj, endRelMs: c.rawMs + relOffsetMs });
      }
      /* Both sides of the seam, on the ns axis, with the offset in force on each side — the BEFORE
         sample predates this seam's re-anchor, so it takes the offset as it stood on entry. Recorded
         for every candidate, gap or resync alike: a resync is a step too, and the reason the abscissa
         must not interpolate across it is the same. */
      // the same test as `_placeOnAxis` uses for a sidecar row
      if (rsPd != null && (c.d < -ECG_RESYNC_BOUND_MS || c.d - Math.max(0, rsPd) > ECG_RESYNC_BOUND_MS)) clockMarks.push({ idx: c.idx, tMs: rsCurMs, dev: true, stepMs: c.d });
      if (c.nsRelMs != null && c.prevNsRelMs != null) {
        seamAnchors.push({ idx: c.idx - 1, ns: c.prevNsRelMs + nsOffsetBefore });
        seamAnchors.push({ idx: c.idx, ns: c.nsRelMs + nsOffsetMs });
      }
      offsetAt.push({ idx: c.idx, relOffsetMs: relOffsetMs, nsOffsetMs: nsOffsetMs });
    }

    /* DEEP-AUDIT-II §4.3 (#5): derive fs from the MEAN non-gap sample interval — a stamp-span
       cross-check, NOT a single delta. The Polar Sensor Logger's `timestamp [ms]` column loses float
       precision as the value grows (7.692288 early → integer "8" late), so any ONE delta reads 125–167 Hz
       for a true 130 Hz stream (part-files parse at 143/167). Averaging every interval quantises the 7/8 ms
       jitter back to ~7.69 ms → 130, and gap dropouts are excluded. Falls back to the provisional step.
       PREFER THE INTEGER COUNTER, AND DO NOT ROUND IT. The `Math.round` below is right for the `[ms]`
       column and WRONG for this one, and the difference is seconds per night. Rounding forces the
       estimate to the NOMINAL 130 and discards the crystal: measured over the box corpus the H10's
       real rate is 129.9866–129.9966 Hz, so the rounded axis runs −45.9 to −125.5 ppm fast, i.e.
       −1.25 to −4.16 s across one night. That error then survives the host correction below, because
       correcting a rate cannot recover a rate that was quantised away first — the shipped axis
       diverged from the file's OWN host↔device record by up to 2894 ms on 2026-08-03, which is 2.4
       cardiac cycles and is what made PAT unmeasurable (`PAT-SAWTOOTH-ANSWERS-THE-130MS`).
       `nsStepN > 0` IS the "is it a counter" test: a stuck or absent column advances zero times, so it
       never reaches here, and the anchors fall back to `[ms]` in the same breath — one condition
       governing both, because an fs from one axis and anchors from the other would not compose. */
    /* §∅ — THE RATE NOW SAYS WHERE IT CAME FROM. When none of the three counters is usable `fs`
       stays at the H10's nominal 130 — a number with no measurement behind it — and is then spent as
       the file's timebase: `relSec`, every duration, every epoch edge. Nothing downstream could tell
       that 130 from the measured 129.9866–129.9966 this same corpus yields, because an assumed rate
       and a measured one are the same JS number.
       This is the F2 family of ABSENCE-SURVEY-2026-09-22 — "a rate or geometry defaulted, then spent
       as a timebase" — and the remedy is the one CLAUDE.md §7 already established for the AXIS:
       publish the provenance rather than the guess. `timingSource` exists for exactly this reason
       ("a device whose axis was DRAWN is not a clock… it must never be spent as a second clock") and
       has no counterpart for the RATE. §7 also warns, in the other direction, that "a refusal guards
       the RATE, not the AXIS" — here the axis can refuse while `fs` sails on fabricated.
       ⚠️ SCOPE: this makes the fabrication VISIBLE; it does not yet change what a consumer DOES with
       an assumed rate. Refusing a whole recording is a policy decision with a far wider blast radius
       and belongs in its own unit. `fsSource` is what a refusal would have to key on, and it does
       not exist today. */
    var fs = 130;
    var fsSource = 'assumed';
    var nsUsable = scan.nsStepN > 0;
    if (nsUsable) {
      fs = (1000 * scan.nsStepN) / scan.nsStepSum;
      fsSource = 'ns-counter';
    } else if (scan.stepN > 0) {
      fs = Math.round((1000 * scan.stepN) / scan.stepSum);
      fsSource = 'ms-step';
    } else if (scan.msStep && scan.msStep > 0) {
      fs = Math.round(1000 / scan.msStep);
      fsSource = 'ms-delta';
    }

    /* ONE DEVICE CLOCK PER AXIS — anchors from BEFORE the last resync are not on the clock the rest
       of the file is on, so they are dropped before `hostAxis` sees them. The resync block above
       makes the device axis CONTINUOUS across the seam (it imposes the phone delta), but continuity
       is not sameness: the pre-sync H10 counter is a different oscillator, and `hostAxis` measures
       every divergence RELATIVE TO ITS FIRST ANCHOR. Measured on the real 2026-08-27 seam file
       (resync 9.5 s in, 50 min long): the host−device residual walks +1508 ms across those first
       9.5 s and then holds flat (post-seam slope 38 ppm), so with anchor 0 inside the pre-sync
       segment `hostAxis` read the STEP as a rate — 484.7 ppm — and the span gate (50 min ≥ 40 min)
       let it into `fs`: 129.968 → 129.903, 500 ppm off the same H10's 6.5 h sibling, which is what
       `trio-batch mergeEcg` refused ("sessions disagree on fs"). A step is REPORTED, never absorbed
       into fs (the maxStepMs paragraph below) — and a clock CHANGE is the hardest step there is.
       Cost: the pre-seam rows get the flat out-of-range correction of the first post-seam anchor,
       and the seam's host↔device offset is surfaced on `clockResyncs[].hostOffsetMs`. */
    /* An anchor is usable only if its own stamp parses — which also settles the "was `t0Ms` known
       yet?" question the row-walk used to ask: `t0Ms` is the first stamp in the file, so any LATER
       stamp that parses arrives with the anchor already established. */
    var parsedAnchors = [];
    var ecgAnchorsAbsent = 0; // HA-1: anchor rows whose host or device stamp was absent
    for (var ai = 0; ai < scan.anchors.length; ai++) {
      var a = scan.anchors[ai];
      var aTs = t0Ms !== null ? parseTimestamp(a.stamp) : null;
      if (!(aTs && aTs.tMs != null)) {
        if (t0Ms !== null) ecgAnchorsAbsent++;
        continue;
      }
      // the offsets in force at this row — the seam arithmetic above, replayed onto the anchors
      var relOff = 0,
        nsOff = 0;
      for (var oi = 0; oi < offsetAt.length; oi++) {
        if (offsetAt[oi].idx <= a.idx) {
          relOff = offsetAt[oi].relOffsetMs;
          nsOff = offsetAt[oi].nsOffsetMs;
        }
      }
      /* BOTH candidate device axes were recorded by the scan and the choice is made HERE, once it is
         known whether the counter actually counts. A column present but STUCK — some writers emit a
         literal `0` placeholder — is not a clock (Clock Contract §7: "a device whose axis was DRAWN
         is not a clock"), and preferring it collapses every anchor onto devMs = 0, which hands
         hostAxis a degenerate axis and silently inverts `independent`. */
      var devVal = nsUsable ? (a.nsRelMs != null ? a.nsRelMs + nsOff : null) : a.rawMs != null && scan.firstRelMs != null ? a.rawMs + relOff - scan.firstRelMs : null;
      var rawOff = 0;
      for (var ri = 0; ri < rawOffsetAt.length; ri++) if (rawOffsetAt[ri].idx <= a.idx) rawOff = rawOffsetAt[ri].nsOffsetMs;
      // `rawDevMs` is the counter before a step back is put right: the tallies of a refused counter read it
      parsedAnchors.push({ idx: a.idx, devMs: devVal, rawDevMs: nsUsable && devVal !== null ? a.nsRelMs + rawOff : null, hostMs: aTs.tMs - t0Ms });
    }
    /* ── THE DEVICE ABSCISSA — where a sample SITS, read from the counter instead of counted ────────
       `fs` above is ONE mean period for the whole file, and a sample's position was derived from it as
       `idx / fs` (+ folded gap dead-time). That is a RATE spent as a POSITION, and the crystal does not
       hold one rate all night. Measured against each file's own ns counter over the 8 largest H10
       nights (2026-09-13): the shipped axis diverges by **0.56 s to 2.62 s**, median ~1.05 s — and it
       fires on nights with ZERO dropouts (5 of the 8), so this is crystal drift and not a gap
       artifact. The 2.4 s the audit recorded reproduces on 2026-08-07, at the upper tail.

       The counter is already in the file, one column over. These anchors carry it per row, so a
       sample's position is INTERPOLATED between measured stamps instead of extrapolated from a mean.

       ⚠️ THREE THINGS THAT WOULD EACH BE A DIFFERENT BUG:
       1 · Unlike `parsedAnchors` below, this list is NOT filtered to post-resync and does NOT require a
           parseable host stamp. Those two filters serve `hostAxis`, which measures host↔device
           divergence and needs one oscillator state and a host reading. An ABSCISSA needs neither: the
           seam arithmetic above has already made the counter continuous across a resync, and a row with
           an unreadable Phone stamp still has a perfectly good device stamp.
       2 · The counter SPANS A DROPOUT — measured on 2026-08-25, the five holes read 7042, 9490, 9560,
           7787 and 17875 nominal steps, not one step each. So the dead time is ALREADY in it, and the
           `deadSec` fold that `analyze` applies to the index axis must be SKIPPED on this one or the
           night is counted twice (+398 s on that file). Same for `tMsAt`.
       3 · Flat outside the anchors, never extrapolated along a slope — Clock Contract §7's rule for
           `correctionAt`, for the same reason: past the last anchor there is no measurement, and
           continuing a rate there fabricates one. */
    var devAnchorIdx = null,
      devAnchorMs = null,
      nonMonotone = false;
    if (nsUsable) {
      // stride anchors carry the drift; seam anchors carry the steps. Merged and sorted, because a
      // step between two stride anchors is exactly what a linear interpolation cannot represent.
      var _axis = function (/** @type {any[]} */ offs, /** @type {any[]} */ seams) {
        var cand = [],
          idx = [],
          ms = [];
        for (var da = 0; da < scan.anchors.length; da++) {
          var an = scan.anchors[da];
          if (an.nsRelMs == null) continue;
          var dOff = 0;
          for (var doi = 0; doi < offs.length; doi++) if (offs[doi].idx <= an.idx) dOff = offs[doi].nsOffsetMs;
          cand.push({ idx: an.idx, ns: an.nsRelMs + dOff });
        }
        for (var sa = 0; sa < seams.length; sa++) cand.push(seams[sa]);
        cand.sort(function (x, y) {
          return x.idx - y.idx;
        });
        for (var ca = 0; ca < cand.length; ca++) {
          var dv = cand[ca].ns;
          if (idx.length && !(dv > ms[ms.length - 1] && cand[ca].idx > idx[idx.length - 1])) {
            // an anchor at the SAME index is a duplicate (a seam row also sampled by the stride), not a
            // reversal — skip it silently; anything that moves BACKWARD disqualifies the column.
            if (cand[ca].idx === idx[idx.length - 1] && dv >= ms[ms.length - 1]) continue;
            return null;
          }
          idx.push(cand[ca].idx);
          ms.push(dv);
        }
        return { idx: idx, ms: ms };
      };
      /* ⚠️ A COUNTER THAT GOES BACKWARDS IS NOT A COUNTER — refuse the whole abscissa, never a
         truncated one. The seam arithmetic above closes every LEGITIMATE step (resync, dropout), so a
         remaining backward move means this column is not the quantity we think it is — Clock Contract
         §7's "the two columns are not the two clocks we think they are", where the sanctioned response
         is to refuse rather than to correct.
         Dropping the offending anchors and keeping the rest is the tempting middle and it is the worst
         option: it leaves an anchor set that covers a PREFIX of the record and then flat-extrapolates
         the nominal step across everything after it, which is the index axis wearing the counter's
         name. Measured 2026-09-13 on the suite's tiled long-record synthetic — it repeats a 60 s twin
         92× advancing only the ms column, so its ns column resets 92 times; the truncated set covered
         the first 60 s of a 92-minute file and the apnea path stopped being reached at all.
         Fail closed: no abscissa, and `analyze`/`tMsAt` fall back to the index axis + dead-time fold,
         which is exactly right for a file whose counter cannot be trusted. */
      /* The RAW counter decides, before the walk above puts a step back right: a counter that ran back
         stays refused. A record it accepts then takes the axis with the seams in place. */
      nonMonotone = _axis(rawOffsetAt, rawSeams) === null;
      var _ax = nonMonotone ? null : _axis(offsetAt, seamAnchors);
      if (_ax && _ax.idx.length >= 2) {
        devAnchorIdx = _ax.idx;
        devAnchorMs = _ax.ms;
      }
    }
    var _devStepMs = 1000 / fs;
    /* Device-axis position of sample `i`, in ms from the first sample. `i` may be fractional —
       `refinePeaks` returns sub-sample R positions. Null when there is no counter to read, which is
       the signal to fall back to the index axis rather than to guess. */
    function devMsAt(i) {
      if (!devAnchorIdx) return null;
      var lo = 0,
        hi = devAnchorIdx.length - 1;
      if (i <= devAnchorIdx[0]) return devAnchorMs[0] + (i - devAnchorIdx[0]) * _devStepMs;
      if (i >= devAnchorIdx[hi]) return devAnchorMs[hi] + (i - devAnchorIdx[hi]) * _devStepMs;
      while (lo + 1 < hi) {
        var mid = (lo + hi) >> 1;
        if (devAnchorIdx[mid] <= i) lo = mid;
        else hi = mid;
      }
      var span = devAnchorIdx[hi] - devAnchorIdx[lo];
      if (!(span > 0)) return devAnchorMs[lo];
      return devAnchorMs[lo] + ((i - devAnchorIdx[lo]) / span) * (devAnchorMs[hi] - devAnchorMs[lo]);
    }

    var lastResyncRow = clockResyncs.length ? clockResyncs[clockResyncs.length - 1].idx : null;
    var preResyncAnchorsDropped = 0;
    var rawAnchors = [];
    for (var ra = 0; ra < parsedAnchors.length; ra++) {
      if (parsedAnchors[ra].idx >= rawLastResyncRow && parsedAnchors[ra].rawDevMs !== null) rawAnchors.push({ devMs: parsedAnchors[ra].rawDevMs, hostMs: parsedAnchors[ra].hostMs });
    }
    if (lastResyncRow !== null && parsedAnchors.length) {
      var postResync = [];
      for (var pi = 0; pi < parsedAnchors.length; pi++) {
        if (parsedAnchors[pi].idx >= lastResyncRow) postResync.push(parsedAnchors[pi]);
        else preResyncAnchorsDropped++;
      }
      if (postResync.length) {
        var seamAnchor = postResync[0];
        clockResyncs[clockResyncs.length - 1].hostOffsetMs = seamAnchor.devMs != null && isFinite(seamAnchor.devMs) ? Math.round(seamAnchor.hostMs - seamAnchor.devMs) : null;
      }
      parsedAnchors = postResync;
    }
    var ecgAxisAnchors = [];
    for (var qi = 0; qi < parsedAnchors.length; qi++) {
      var qDev = parsedAnchors[qi].devMs;
      if (qDev != null && isFinite(qDev)) ecgAxisAnchors.push({ devMs: qDev, hostMs: parsedAnchors[qi].hostMs });
      else ecgAnchorsAbsent++;
    }

    /* Discipline `fs` to the host clock. Every beat time in this file is `peaks[k] / fs`, so correcting
       fs is what actually reaches the export — a separate `fsExact` nothing consumed would have been a
       fix in name only. Applied AFTER the integer rounding above, deliberately: that rounding exists to
       make the ESTIMATE robust (§4.3 — a single delta misreads 130 Hz as 125), and it must not then
       round the correction away. Result is a non-integer fs on real captures (130 → 130.0035) and an
       exactly unchanged one whenever the two clocks agree or too few anchors resolved.
       Unlike PpgDex — which carries a per-sample relSec and takes the full piecewise correction — an
       ECG rec is (int16, fs), and one scalar can express a RATE but not a STEP. A step is therefore
       REPORTED via hostAxis.maxStepMs and deliberately NOT corrected: absorbing a 3.22 s jump into fs
       would spread it across 434 min of otherwise good signal.

       SPAN GATE — a RATE needs a BASELINE, and `hostAxis` deliberately does not enforce one.
       That omission is correct for PpgDex, which consumes `correctionAt()`: an interpolation through
       measured anchors, whose residual is bounded by the jitter that caused it. It is NOT correct
       here, because this is the one consumer that reads `.ppm` — a rate — and a rate divides by the
       span. Short fragment ⇒ tiny denominator ⇒ host-stamp jitter is amplified into a fabricated
       crystal. Measured over 260 ECG fragments of the 2026-07-16..29 capture corpus, |ppm| against
       fragment span:

           <60 s   median 1208, max 16512   |   600-1200 s  median 43, max  196
          60-120   median  714, max 24036   |  1200-2400 s  median 42, max  151
         120-300   median  177, max 23235   |  2400-4800 s  median 20, max   52
         300-600   median   74, max   464   |     >4800 s   median 22, max   31

       The H10's real crystal is ~-25 ppm (the >2400 s fragments agree on that to within 30 ppm). Above
       2400 s no fragment exceeds 100 ppm; below 120 s, 86-89 % of them do. So 2400 s is where the
       estimate stops being a measurement of the crystal and starts being a measurement of the jitter.

       Why this matters beyond the time axis: `fs` is not only the beat clock. `detectPeaks`, the
       bandpass coefficients (aHp/aLp are built from 1/fs), `refinePeaks` and `computeSQI` all consume
       it as a RATE, so an uncorrected 133.2 Hz — which this corpus produced from a 62 s fragment —
       mis-designs the filter and the sub-sample refinement, not merely the timestamps.
       Refused ⇒ fs keeps the DEVICE crystal, the pre-WEARABLE-HOST-AXIS behaviour: wrong by ~25 ppm,
       where the ungated correction was wrong by up to 24036. The refusal is REPORTED, never silent. */
    var ECG_AXIS_MIN_SPAN_MS = 2400e3; // 40 min — the knee in the table above
    // A single anchor gap carrying more than this is a host clock STEP, not delivery jitter — see the
    // refusal arm below for the derivation (§7's 287 ms worst wander; 138.4 ms worst measured here).
    var ECG_AXIS_MAX_STEP_MS = 1000;
    var ecgHostAx = typeof DexClock !== 'undefined' && DexClock.hostAxis ? DexClock.hostAxis(ecgAxisAnchors, {}) : { ok: false };
    /* A REFUSED COUNTER REFUSES THE HOST AXIS TOO. The abscissa above refused this counter, so a sample
       gets its time from its index, and that time holds no counter step. `hostAxis` sorts its anchors by
       device time, so it can still accept them. Its correction then moved samples by the size of the
       step (250 s in the planted file), and its `ppm` reached `fs`, the drift profile and the export.
       The whole result is a refusal with its own reason. The two tallies stay, and they count
       the RAW counter: the walk above put its steps back right, so the anchors no longer show them. */
    if (nonMonotone) {
      var rawAx = typeof DexClock !== 'undefined' && DexClock.hostAxis ? DexClock.hostAxis(rawAnchors, {}) : ecgHostAx;
      ecgHostAx = {
        ok: false,
        counterRefused: true,
        reason: 'device-counter-not-monotone: the device counter went back or stood still, so it cannot be compared with the host clock and the time comes from the sample index',
        nDeviceRepeats: rawAx.nDeviceRepeats,
        nDeviceContradictions: rawAx.nDeviceContradictions
      };
    }
    /* Span from the anchors themselves — they are pushed in row order, so first→last IS the baseline
       the rate was divided by. Computed here rather than added to `DexClock.hostAxis` on purpose:
       clock.js is inlined into every bundle, so a field only ECGDex reads would re-stamp all eight
       provenance fragments to carry it. */
    var ecgAxisSpanMs = ecgAxisAnchors.length >= 2 ? ecgAxisAnchors[ecgAxisAnchors.length - 1].devMs - ecgAxisAnchors[0].devMs : 0;
    /* §3d's drift profile — the night figure against a NAMED reference, the per-window strip from the
       raw residuals, and each step or spike with its instant. Built from the anchors themselves, which
       exist only in this scope; `ECG_AXIS_MAX_STEP_MS` below is the pre-stated step bound this node
       already derived for its fs gate, reused rather than re-tuned. `spanMs` is handed over because
       the spine's own success object reports the span it measured the rate over. */
    /* ONE WINDOW LENGTH. `_SQ_EPOCH_SEC` is the same 300 s the epoch engine above walks and the HRV and
       staging code already use. The strip describes the whole recording, so it opens at the first
       sample; the epochs open at the settle floor or at a fusion window (EDGE-SETTLE-FLOOR §4.2). A test pins
       the two together over the committed fixtures. */
    var ecgDrift = _ecgDriftProfile(ecgAxisAnchors, ecgHostAx, t0Ms, ECG_AXIS_MAX_STEP_MS, _SQ_EPOCH_SEC);
    var ecgAxisApplied = false;
    /* INDEPENDENCE GATE — Clock Contract §7 states it outright: "FIRST ASK WHETHER THERE IS A SECOND
       CLOCK AT ALL — read `independent`, never a ~0 ppm." This consumer did not, and it is the one
       consumer that reads `.ppm` and divides `fs` by it.
       `independent === false` means the capture app DERIVED the host column from the device stamp, so
       the two columns are one clock and `ppm` measures the ROUNDING, not a crystal. Correcting by it
       fabricates a rate — the absence of a measurement wearing the shape of one, which is precisely
       what §7 says the spread discriminates. Measured 2026-08-09: the H10 ECG captures in this corpus
       show a host↔device residual spread of 0.98 ms on every night checked (one stamp quantum, against
       101.89–5124 ms where a real second clock exists), so EVERY one of them is a phone capture and
       every `fs` correction applied to them was derived from a column that is not a clock.
       `ok` is not enough and neither is the span gate: both are satisfied by a derived column. */
    var fsDevice = fs; // BEFORE any rate correction — `tMsAt` below needs the RAW device rate
    /* A DRAWN device axis (§7: inter-anchor deltas concentrated on one value — `sample_index × an
       assumed rate`, no oscillator behind it) is NOT refused here, and that is deliberate. The
       Contract's line is "it may be placed on the host timeline, but it must never be SPENT as a second
       clock". Correcting `fs` by `ppm` and riding `correctionAt` IS placing it on the host timeline —
       the host is then the only clock there is, and refusing would leave every sample on the assumed
       rate, which is strictly worse. PpgDex does the same (`relSec` takes `correctionAt` on a drawn
       axis and labels the result `'host'`). What "spending it" means, and what changes below on a drawn
       axis: `timingSource` reads `'host'` (never `'device+host'` — there is no second clock to agree
       with), `stability` is null (a σ_y(τ) curve over an assumed rate describes the writer's
       arithmetic, not a crystal), and `deviceDrawn`/`drawnShare` are forwarded so the verdict is
       visible rather than inferred from a ~0 ppm. The `independent` gate stays: a drawn axis with an
       INERT host column has no clock at all, and `ppm` there is rounding.
       Measured before this landed (2026-09-05, RESIDUE `2026-09-05-drawn-share-is-anchor-level`): on 25
       real `Polar_H10_*_ECG.txt` across 25 dates `drawnShare` is 0.0038–0.0677, `deviceDrawn` false on
       every one — the H10 counter is a real clock, so this arm is reached by no shipped H10 recording.
       It exists for the axis that IS drawn (an O2Ring counter, a Verity PPI stream) should one ever
       reach this parser, and so that `timingSource` cannot over-claim on it.
       `ecgAxisRefusal` names the ACTUAL cause. Until 2026-09-05 every refusal was reported as "span …
       too short" — including the independence refusal that fires on every phone-captured H10 night
       (spread ≈ one quantum), whose span is hours. A reason that names a different gate than the one
       that fired is worse than no reason. */
    var ecgAxisDrawn = ecgHostAx.ok && ecgHostAx.deviceDrawn === true;
    var ecgAxisRefusal = null;
    if (!ecgHostAx.ok)
      ecgAxisRefusal = null; // the ok:false branch below carries the spine's own reason
    else if (ecgHostAx.independent === false)
      ecgAxisRefusal =
        'host column is not a second clock (residual spread ' +
        (ecgHostAx.spreadMs != null ? ecgHostAx.spreadMs.toFixed(2) : '?') +
        ' ms, within one stamp quantum — the host stamp is the device stamp rounded), fs left on the device clock';
    else if (!isFinite(ecgHostAx.ppm)) ecgAxisRefusal = 'no finite host/device rate, fs left on the device clock';
    /* ── A STEP IS NOT A RATE, and the span gate below cannot see one ────────────────────────────────
       `ECG_AXIS_MIN_SPAN_MS` asks whether the baseline is long enough to resolve a crystal. It says
       nothing about whether the divergence ACCUMULATED like a rate or arrived all at once. A host-side
       clock step — an NTP correction, a suspend/resume, a stalled writer — lands in ONE anchor gap,
       and `hostAxis` then divides it by the whole span, turning a jump into a fabricated ppm. Clock
       Contract §7 already says `maxStepMs` "surfaces a genuine clock STEP smeared across one anchor
       gap rather than hiding it in a slope" — it is published for exactly this, and nothing read it.

       ⚠️ THE RATIO VERSION OF THIS RULE WAS WRONG, and it is recorded because it looked right and
       fired correctly on the real offender. The first cut refused when |maxStepMs| exceeded
       |totalMs| — one gap carrying more than the night's whole divergence. It is unsound: **a step
       inflates its own denominator.** `totalMs` is the NET end-to-end divergence, so a step ALIGNED
       with the drift adds to it and the ratio collapses. Caught by a planted control — 3006 ms step,
       3606 ms total, ratio 0.83, no refusal — and it only worked on 2026-08-26 because there the step
       (+3000 ms) and the drift oppose and net to −313 ms. A rule that holds by an accident of sign is
       not a rule.

       So bound the STEP ITSELF, which carries a physical meaning the ratio never had. Host delivery
       jitter is a tens-to-low-hundreds-of-ms quantity: Clock Contract §7 records host-stamp wander
       "up to 287 ms observed" on this corpus, and the 8 largest H10 nights measured 2026-09-13 top out
       at 138.4 ms (16.5 · 17.0 · 19.6 · 27.2 · 33.0 · 42.5 · 138.4). A second-scale jump is not
       delivery jitter, it is a clock event. 2026-08-26 carries 2999.7 ms.

           ECG_AXIS_MAX_STEP_MS = 1000   — 3.5x above §7's worst recorded wander,
                                           7.2x above the worst measured here,
                                           3.0x below the offender.

       Corroborated independently of any threshold: 08-26 quotes -10.02 ppm where the SAME DEVICE reads
       -19.8 to -23.0 on all seven other nights — one step ate half the crystal. After this gate 08-26
       is the ONLY one of the eight whose fs moves (-10.02 ppm, back onto the device clock); the other
       seven are inert to 0.00 ppm.
       ⚠️ This gates the RATE only. `tMsAt` rides the device counter (#2477) and `correctionAt` is an
       interpolation whose residual is bounded by what it observed — §7 is explicit that neither takes
       a span or step gate. Refusing here leaves `fs` on the device clock, which is the honest axis. */ else if (isFinite(ecgHostAx.maxStepMs) && Math.abs(ecgHostAx.maxStepMs) > ECG_AXIS_MAX_STEP_MS)
      ecgAxisRefusal =
        'one anchor gap carries a ' + Math.round(ecgHostAx.maxStepMs) + ' ms step (> ' + ECG_AXIS_MAX_STEP_MS + ' ms) — a host clock STEP, not a crystal rate, fs left on the device clock';
    else if (ecgAxisSpanMs < ECG_AXIS_MIN_SPAN_MS)
      ecgAxisRefusal = 'span ' + Math.round(ecgAxisSpanMs / 1000) + ' s < ' + ECG_AXIS_MIN_SPAN_MS / 1000 + ' s — too short to resolve a crystal rate, fs left on the device clock';
    if (ecgHostAx.ok && ecgAxisRefusal == null) {
      fs = fs / (1 + ecgHostAx.ppm / 1e6);
      ecgAxisApplied = true;
    }
    /* ── A SAMPLE'S POSITION IN TIME IS NOT A RATE — `tMsAt` rides the INTERPOLATION, not the ppm ────
       The block above corrects `fs`, and `fs` is the right thing to correct there: `detectPeaks`, the
       bandpass coefficients (built from 1/fs), `refinePeaks` and `computeSQI` all consume it as a RATE,
       and a rate needs the span gate that block spends a table justifying.

       A sample's POSITION IN TIME is a different quantity, and it was being derived from that same
       scalar — every consumer computing `t0Ms + (i / fs) * 1000`. Clock Contract §7 draws exactly this
       line: "`hostAxis` does not QUOTE a rate, it interpolates measured divergence, so its residual is
       bounded by what it observed. Gating on span would refuse the short fragments whose real error is
       ~3 s, i.e. exactly the case that needs it. A consumer that reads `.ppm` instead of
       `correctionAt()` is quoting a rate and DOES need a baseline."

       ECGDex sat on the wrong side of that sentence for TIME. The cost is measured, not theoretical:
       on 2026-08-03 the H10 reads -34.7 ppm, which over 475 min is 989 ms of divergence against the
       host-disciplined PpgDex axis (PpgDex already consumes `correctionAt` per sample). The observed
       ECG-to-PPG beat-lag walk on that night is ~1000 ms and WRAPS mod one RR — a sawtooth. The two
       agree, and that wrap is why whole-night PAT scatter reads 131-136 ms against a ~35 ms two-PPG
       control that couples on 11 of 14 nights.

       WHY `fsDevice`, NOT `fs`: if the span gate fired, `fs` already carries the ppm, and applying
       `correctionAt` on top would count the same divergence twice. The interpolation is measured
       against the DEVICE axis, so it must be applied to the device axis.

       WHY NO SPAN GATE HERE, and why that is not the oversight the ppm path was: `correctionAt` is
       linear between anchors and FLAT outside them, so a short fragment receives a small bounded
       correction rather than an amplified one. That boundedness is precisely what `.ppm` lacks. */
    var _ecgCorrAt = ecgHostAx.ok && ecgHostAx.independent !== false && typeof ecgHostAx.correctionAt === 'function' ? ecgHostAx.correctionAt : null;
    var _ecgMsPerSample = 1000 / fsDevice;
    /* ── A SAMPLE INDEX IS NOT A CLOCK ACROSS A DROPOUT ───────────────────────────────────────────
       `analyze` has folded gap dead-time into its beat times since DEEP-AUDIT-II §4.2 (#6) — "beat
       time is sample-index/fs, which silently UNDER-counts wall-clock across a dropout". `tMsAt` was
       written later, for the same axis, and never learned it: it is pure index arithmetic, so on a
       gappy night it under-reads by the whole accumulated dead time while `analyze`'s own series does
       not. Measured on 2026-09-12 (H10, 33 holes, Σ 2525 s): tMsAt − export = −260.7 s / −628.3 s /
       −2522.8 s at three tracked beats — the folded deadSec, exactly.

       It matters because `tMsAt` is what the PAT legs read (`pat-feasibility-worker.js:99`,
       `sensor-trio-worker.js:763`), while the PPG leg reads `relSec`, which SPANS its gaps. The first
       hole of that night lands 20 s in, so from there on the two legs are on different axes and every
       pair is mis-lagged by the dead time — pairs vanish rather than come out wrong, which is why PAT
       reads null on box nights instead of reading badly.

       Same rule as `analyze`, deliberately: a gap contributes `max(0, ms − one nominal step)`, because
       one step of the interval is the sample that WOULD have arrived and is already counted by the
       index arithmetic. The step here is the RAW device step, since `tMsAt` builds the device axis and
       applies the host interpolation on top of it (see `fsDevice` above); `analyze` uses the corrected
       `fs`, a difference of ~1e-5 ms per step against gaps measured in seconds.

       No consumer folds gaps itself, so nothing double-counts: the export's `rr.tSec` comes from
       `analyze`'s `times`, not from here, and every committed golden is contiguous. */
    var _ecgGaps =
      gaps && gaps.length
        ? gaps.slice().sort(function (a, b) {
            return a.idx - b.idx;
          })
        : null;
    var _ecgDeadPrefix = null;
    if (_ecgGaps) {
      _ecgDeadPrefix = new Float64Array(_ecgGaps.length);
      var _dead = 0;
      for (var _gk = 0; _gk < _ecgGaps.length; _gk++) {
        _dead += Math.max(0, _ecgGaps[_gk].ms - _ecgMsPerSample);
        _ecgDeadPrefix[_gk] = _dead;
      }
    }
    /* Dead ms accumulated at or before sample `i`. Binary search, because `tMsAt` is called per beat
       and per sample by `geometry-scan`; a linear scan would be O(beats x gaps). `i` may be fractional
       — a gap AT the sample counts, matching `analyze`'s `g[gi].idx <= refIdx[k]`. */
    function _ecgDeadMsBefore(i) {
      if (!_ecgGaps) return 0;
      var lo = 0,
        hi = _ecgGaps.length - 1,
        ans = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (_ecgGaps[mid].idx <= i) {
          ans = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      return ans < 0 ? 0 : _ecgDeadPrefix[ans];
    }
    // endEpochMs — the CLOCK position of the last sample, read from the file, never derived. Null when
    // the row carries no parseable stamp (§2.6: a missing stamp is visible, never fabricated). Kept
    // ALONGSIDE durSec, not instead of it: durSec answers "how much signal do I have", endEpochMs
    // answers "where does this recording end on the clock" — two questions one scalar cannot both answer.
    var endTs = scan.lastStamp != null ? parseTimestamp(scan.lastStamp) : null;
    var endEpochMs = endTs && endTs.tMs != null ? endTs.tMs : null;
    /* ── DEVICE-EPOCH PLAUSIBILITY — the 2019-origin annotation (H10-2019-ORIGIN, 2026-09-01) ─────────
       The H10 boots its sensor clock at a 2019-01-01 firmware default and adopts real time only when a
       sync lands. Measured over the full corpus: 87 of 455 H10 ECG files START on that fabricated
       origin and 84 of them never sync — a fifth of the H10 nights, internally perfect (130.00 Hz,
       monotonic) and absolutely wrong by ~7.6 years. Nothing in the capture persisted the sync outcome
       per night (live STATUS is a snapshot, journald rotates), so the file itself is the only evidence
       channel that survives — and the evidence IS in the file: the sensor-ns column counts from the
       Polar device epoch (2000-01-01, written in LOCAL wall time by the capture host's sync, so it
       compares against floating tMs with no zone term), and a synced device reads ~26 years where a
       2019-origin one reads ~19.
       ANNOTATE, NEVER REFUSE. These files' uV samples are fine and hostAxis anchoring measures
       divergence relative to the first anchor, so every relative quantity is sound — a first-row
       absolute-implausibility refusal would throw away 19 % of H10 nights.
       48 h threshold, deliberately coarse: it must keep the Verity's constant ~4 h offset and any
       zone/DST confusion (≤ ~14 h) on the plausible side — those are wrong-clock problems, not
       fabricated-epoch problems, and they are the hostAxis machinery's business. */
    var POLAR_EPOCH_MS = Date.UTC(2000, 0, 1); // sensor-ns epoch (capture-host `_POLAR_EPOCH`)
    var deviceEpochOffsetMs = scan.firstNsMs !== null && t0Ms !== null ? POLAR_EPOCH_MS + scan.firstNsMs - t0Ms : null;
    var deviceEpoch = deviceEpochOffsetMs !== null ? { offsetMs: Math.round(deviceEpochOffsetMs), plausible: Math.abs(deviceEpochOffsetMs) <= 48 * 3600e3 } : null;
    var timing = {
      fs: fs,
      /* THE RATE BEFORE THE HOST DIVISION (residue row
         `2026-10-29-the-timing-block-publishes-every-fact-about-the-rate-except-the-rate`). `fs`
         above may carry the `ppm`; this is what the file said. `hostAxis.applied` beside it says
         whether the division happened and `hostAxis.reason` names the gate that refused it, so the
         shared timing block can publish the rate and its provenance together. */
      fsRaw: fsDevice,
      /* ∅ `null`, never a zeroed object, when the scan carries no counter: the app's Worker ships a
         PLAIN object across `postMessage`, and one an earlier build produced holds no `rowsDropped`
         key at all. A fabricated 0 there would read as "this file lost nothing", which is the one
         thing an absent counter cannot say. */
      rowsDropped: scan.rowsDropped != null ? scan.rowsDropped : null,
      /* §∅ — the rate's PROVENANCE travels with the rate. 'ns-counter' | 'ms-step' | 'ms-delta' are
         measured from the file; 'assumed' means no counter was usable and `fs` is the H10's nominal
         130 with nothing behind it. A consumer that spends `fs` as a timebase can now tell the two
         apart, which it could not before — they are the same number. Same discipline as
         `quality.timingSource` for the axis (§7). */
      fsSource: fsSource,
      /* Absolute floating wall-clock ms of sample `i`, host-disciplined where a second clock exists
         and GAP-AWARE (see `_ecgDeadMsBefore` above — a sample index does not count the wall-clock a
         dropout consumed). `i` may be fractional — `refinePeaks` returns sub-sample R positions and
         they must not be rounded before the correction is applied. Consumers that need a TIME use
         this; consumers that need a RATE keep using `fs`. */
      tMsAt: function (i) {
        /* THE COUNTER FIRST, the index only as a fallback. `devMsAt` reads where the sample actually
           sat; `i * _ecgMsPerSample` derives it from one mean rate and needs the dead-time fold to
           reach the same place approximately (#2461). The counter ALREADY spans a dropout — measured
           7042-17875 nominal steps per hole — so adding `_ecgDeadMsBefore` on top of it would count
           the night twice. That is why the fold lives in the fallback branch and nowhere else. */
        /* ∅ No parsed stamp, no wall clock: `null + devMs` would read as a 1970 instant. */
        if (t0Ms == null) return null;
        var devMs = devMsAt(i);
        if (devMs == null) devMs = i * _ecgMsPerSample + _ecgDeadMsBefore(i);
        return t0Ms + devMs + (_ecgCorrAt ? _ecgCorrAt(devMs) : 0);
      },
      /* Device-axis ms of sample `i` (null when the file carries no usable counter) — exposed so
         `analyze` can build its beat clock on the same axis instead of re-deriving one. */
      devMsAt: devMsAt,
      /* Whether `tMsAt` is actually disciplined. Reported so a caller can tell a corrected axis from a
         device-clock one WITHOUT re-deriving the condition — and so `applied:false` on `hostAxis`
         (a REFUSED ppm) is never mistaken for "the time axis is uncorrected too". They are different
         gates now: the ppm is span-gated, the interpolation is not. */
      tMsCorrected: !!_ecgCorrAt,
      /* Mid-file device clock resyncs (DEEP-AUDIT-VI F1) — [] on every clean recording, and null
         where the file carries no device `[ms]` column: the scan compares that column row by row, so
         without it nothing was examined, and [] would publish a measured zero (MSX-18). Each entry:
         { idx, deviceStepMs, phoneDeltaMs (null when the seam's phone stamps did not parse), atRelMs }. */
      clockResyncs: scan.firstRelMs == null ? null : clockResyncs,
      gaps: gaps,
      t0Ms: t0Ms,
      offsetMin: offsetMin,
      endEpochMs: endEpochMs,
      firstRelMs: scan.firstRelMs,
      lastRelMs: scan.lastRelMs != null ? scan.lastRelMs + relOffsetMs : null,
      // See the block above — null when the file carries no sensor-ns column or no parseable host stamp.
      deviceEpoch: deviceEpoch,
      /* See the fs block above. `maxStepMs` is the one to read: a step is reported, never corrected.
         `applied` is the field that says whether `fs` actually moved — `ok` alone does NOT mean the
         correction reached the axis, because the span gate can measure a rate and still decline to
         trust it. A consumer asking "is this recording host-disciplined?" must read `applied`. */
      /* §3d's drift profile, built above. Published beside `hostAxis` rather than inside it, because
         that block RENAMES the spine's fields and this one is this node's own measurement. */
      driftProfile: ecgDrift,
      hostAxis: ecgHostAx.ok
        ? {
            ok: true,
            applied: ecgAxisApplied,
            anchors: ecgHostAx.n,
            /* Forwarded so a consumer can tell "corrected" from "declined, and why". Without these,
               `applied:false` is indistinguishable between a short fragment and a recording that
               never had a second clock — different problems with different remedies. */
            independent: ecgHostAx.independent != null ? ecgHostAx.independent : null,
            spreadMs: ecgHostAx.spreadMs != null ? ecgHostAx.spreadMs : null,
            /* The spine's sentence for "this host column is not an independent clock", FORWARDED.
               This block RENAMES, so an unlisted field is dropped — and these two were. `dex-export.js
               timingBlock` quotes `inertReason` where the producer wrote one and falls back to a generic
               sentence otherwise, so dropping it published the fallback over an axis whose measured
               `spreadMs` sits two keys away in the same export. PpgDex forwards both fields. */
            inertReason: ecgHostAx.inertReason || null,
            /* PpgDex's provenance lattice (Clock Contract §7). `independent === false` (every phone
               capture: the host column is the device stamp rounded, spread ≈ one quantum) means one
               clock ⇒ 'device'; a genuinely independent host column ⇒ 'device+host'; a DRAWN device
               axis under an independent host ⇒ 'host' — the counter carried no timing of its own, so
               whatever the host stamps say is all the timing there is (PpgDex's arm, verbatim). This
               block used to say the ECG axis is "never drawn, so the 'host' arm does not arise" — true
               of every real H10 file measured (see the fs block), and precisely the claim a producer
               must not hard-code about its input: the spine now measures it, so read the measurement.
               NOTE this says which clocks set the RATE/RELATIVE axis — `deviceEpoch` above is the
               orthogonal ABSOLUTE-origin fact. */
            timingSource: ecgHostAx.independent === false ? 'device' : ecgAxisDrawn ? 'host' : 'device+host',
            /* The verdict itself, forwarded (this block RENAMES, so an unlisted field is dropped — see
               `stability` below). Read `deviceDrawn` before quoting `ppm` as a crystal figure. */
            deviceDrawn: ecgHostAx.deviceDrawn === true,
            drawnShare: ecgHostAx.drawnShare != null ? ecgHostAx.drawnShare : null,
            drawnGridShare: ecgHostAx.drawnGridShare != null ? ecgHostAx.drawnGridShare : null,
            /* The DRAWN twin of `inertReason` above, forwarded on the same ground. Both can be
               non-null and neither implies the other — the split `clock.js` states beside the fields. */
            drawnReason: ecgHostAx.drawnReason || null,
            totalMs: ecgHostAx.totalMs,
            ppm: ecgHostAx.ppm,
            /* The unsmoothed twin of the `ppm` above, forwarded from the spine (`spanMs` below stays this
               node's own measurement). Same renaming trap as `stability`: listed here or dropped. */
            spanPpm: ecgHostAx.spanPpm,
            /* WHICH ARM MEASURED THE `ppm` ABOVE (row
               `2026-11-16-the-host-axis-estimator-name-reaches-no-consumer`). `clock.js` names the arm on
               all three of its returns, this list dropped it, and `dex-export.js timingBlock` therefore
               published a null arm over every ECGDex export. The two arms carry different biases — the
               running median's end-clamp under-reads — so the name belongs to the rate. The shared block
               nulls it wherever it quotes no rate, so a drawn column gains no attribution here.
               The export block at `:8608` is a SEPARATE list and keeps its declared key set. */
            ppmEstimator: ecgHostAx.ppmEstimator || null,
            maxStepMs: ecgHostAx.maxStepMs,
            spanMs: ecgAxisSpanMs,
            /* σ_y(τ) of the host−device divergence, forwarded from the spine. Like the fields above,
               this block RENAMES and therefore drops anything not listed — the same trap that ate this
               field in PpgDex on its first real-data run.
               WHY IT MATTERS HERE SPECIFICALLY: this node is the one that QUOTES a rate (it corrects
               `fs` from `ppm`), so it is the one that needs to say how much of that rate is real.
               `ppmUncertainty` is σ_y at the recording's own span — read the `ppm` above WITH it.
               It does NOT change the span gate: `ECG_AXIS_MIN_SPAN_MS` is untouched here, and the claim
               that 2400 s is too permissive was measured and WITHDRAWN (HOSTAXIS-STABILITY §3 —
               6.8-32.7 ppm uncertainty against 20-90 ppm errors is marginal, not wrong). Revisiting it
               needs a bound derived for the estimator `fs` actually uses, which ADEV is not. */
            // Null on a DRAWN axis even when the spine produced a curve: σ_y(τ) over `index × rate`
            // describes the writer's arithmetic, not a clock (PpgDex nulls it on the same ground).
            stability: ecgAxisDrawn ? null : ecgHostAx.stability || null,
            /* ONE DEVICE CLOCK PER AXIS (see the resync block above): anchors read off the pre-resync
               counter were not fed to the spine. Present only when it happened, so clean fixtures keep
               today's bytes; a consumer reading `anchors` beside this knows the count is post-seam. */
            anchorsDroppedPreResync: preResyncAnchorsDropped > 0 ? preResyncAnchorsDropped : undefined,
            /* HA-1 (row `2026-12-04-the-new-hostaxis-anchor-counts-reach-no-node-surface`): the anchors this axis lost. This node drops an anchor with an absent
               stamp BEFORE the spine sees it, so the spine's own `nAnchorsAbsent` reads 0 by construction;
               the absent count is this node's. Repeats and contradictions are the spine's. Present only
               when non-zero, the `anchorsDroppedPreResync` discipline, so a clean export keeps its bytes. */
            nAnchorsAbsent: ecgAnchorsAbsent > 0 ? ecgAnchorsAbsent : undefined,
            nDeviceRepeats: ecgHostAx.nDeviceRepeats > 0 ? ecgHostAx.nDeviceRepeats : undefined,
            nDeviceContradictions: ecgHostAx.nDeviceContradictions > 0 ? ecgHostAx.nDeviceContradictions : undefined,
            // The gate that actually fired (see `ecgAxisRefusal` in the fs block) — never a stock string.
            reason: ecgAxisApplied ? undefined : ecgAxisRefusal || undefined
          }
        : {
            ok: false,
            applied: false,
            reason: ecgHostAx.reason || 'no host anchors',
            // No usable host↔device anchor set ⇒ the published axis rides the device crystal alone.
            // A refused counter gives no axis either: the time is the sample index, and no clock timed it.
            timingSource: ecgHostAx.counterRefused ? 'none' : 'device',
            anchorsDroppedPreResync: preResyncAnchorsDropped > 0 ? preResyncAnchorsDropped : undefined,
            nAnchorsAbsent: ecgAnchorsAbsent > 0 ? ecgAnchorsAbsent : undefined,
            nDeviceRepeats: ecgHostAx.nDeviceRepeats > 0 ? ecgHostAx.nDeviceRepeats : undefined,
            nDeviceContradictions: ecgHostAx.nDeviceContradictions > 0 ? ecgHostAx.nDeviceContradictions : undefined
          }
    };
    var devRows = new Set(
      clockMarks.map(function (m) {
        return m.idx;
      })
    );
    (scan.hostBacks || []).forEach(function (h) {
      var a = parseTimestamp(h.prevStamp),
        b = parseTimestamp(h.stamp);
      var back = a && b && a.tMs != null && b.tMs != null ? b.tMs - a.tMs : 0;
      if (b && back < -ECG_STEP_HOLE_MIN_MS && !devRows.has(h.idx)) clockMarks.push({ idx: h.idx, tMs: b.tMs, dev: false, stepMs: back });
    });
    clockMarks.sort(function (a, b) {
      return a.idx - b.idx;
    });
    // absolute ms, so a cut of the record does not move them
    timing.clockPlaces = clockMarks
      .map(function (m) {
        return { tMs: m.tMs, axisMs: timing.tMsAt(m.idx), dev: m.dev, stepMs: m.stepMs };
      })
      .filter(function (m) {
        return m.axisMs != null && isFinite(m.axisMs);
      });
    if (!timing.clockPlaces.length) timing.clockPlaces = undefined;
    return timing;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PURE ECG TEXT PARSER  (the headless lane of the timing walk above)
  //  ─────────────────────────────────────────────────────────────────────
  //  The app streams raw ECG in a Web Worker (built from a Blob so it bundles) —
  //  but a Worker cannot run in the co-load realm (Data Unifier / OverDex / the
  //  test suite), so the headless compute() path needs a PURE, DOM-free parser
  //  for the SAME Polar Sensor Logger `*_ECG.txt` layout the worker reads:
  //    Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]   (~130 Hz)
  //  It no longer MIRRORS the worker — the two lanes now share `ecgTimingScan`
  //  (the worker runs its source) and `ecgTimingResolve` (both call it), so the
  //  only thing this function still owns is reading µV samples out of the text.
  //  A stampless file keeps t0Ms:null (Clock Contract §2.6: a missing anchor
  //  stays visible, never now()), and gangliorEvents already emits t:null/tMs:null
  //  for that case. Returns the SAME rec shape genSynthetic/the worker hand
  //  analyze(): { int16, fs, gaps, t0Ms, offsetMin, source, durSec, … }.
  // ════════════════════════════════════════════════════════════════════════
  /* ── THE VALIDITY SIDECAR READER (SAMPLE-VALIDITY-ENVELOPE §3.2, ECG row) ────────────────────
     The box writes `…_ECGRUNS.txt` beside every `_ECG.txt` (`capture-host/writers.py`, keyed on
     `ECG_RUN_MIN = 30`), and until now NOTHING read it: a validity band on an H10 night could only
     ever read UNKNOWN by construction rather than by measurement.

     ⚠️ THIS IS A FILE PARSER, NOT A SECOND RUN DETECTOR. `ecgdex-dsp.js` already reasons about
     constant runs for SATURATION (#2785, the `ecgRails` census below) and that work is untouched:
     it answers "where did the amplifier rail", keyed on an observed rail. The sidecar answers "where
     did the box record an absence", keyed on RUN LENGTH against the stream's own distribution —
     §∅'s rule, and the reason a `!= 0` test is exactly inverted for a stream whose µV crosses zero
     on every beat. Two questions, two witnesses; this reads the second one rather than re-deriving it.

     The header/row contract is the one `_PPGRUNS.txt` uses, byte for byte, because one writer emits
     both: `# stream=ecg rule=stuck min_run=N …` and rows
     `Phone timestamp;stream;value;first_index;n_samples;dur_ms;closed;rule`. */
  function parseEcgRuns(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board
       #9027; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). The writer stamps its
       own `# stream=… rule=…` header the moment it opens a new file, and that header sits in a
       64 KB buffer, so a capture that stopped before the first flush leaves exactly 0 bytes. The box
       side already names that state (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`), and
       a HEADER-ONLY file is the other fact — a rule stated and no run found — which still parses
       below. So an ABSENT text answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero runs. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var out = /** @type {any} */ ({
      params: null,
      minRun: null,
      mergeGapMax: null,
      rows: [],
      spans: [],
      malformed: false,
      emitted: 0,
      runsDetected: null,
      examined: null,
      sawHeader: false,
      comparable: false,
      /* The file's own names: the rule line's `stream=`, and every `stream=<s> channel=<c>` pair it
         declares. The accept rule below reads THESE rather than a literal — see its comment. */
      stream: null,
      declared: {},
      channels: [],
      /* A row this reader refused, counted and named. Silence here is what hid the defect the
         accept rule's comment records: a dropped row left no trace of its own. */
      dataRows: 0,
      rejected: 0,
      rejectedChannels: [],
      placedNone: false
    });
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        if (!out.params && /\bstream=/.test(line) && /\bmin_run=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          var mr = /\bmin_run=(\d+)/.exec(line);
          var mg = /\bmerge_gap_max=(\d+)/.exec(line);
          if (mr) out.minRun = +mr[1];
          if (mg) out.mergeGapMax = +mg[1];
          var st = /\bstream=(\S+)/.exec(line);
          if (st) out.stream = st[1].trim().toLowerCase();
        }
        /* `# stream=ecg channel=ecg [uV] class=variable …` — the ONE place the file pairs a channel
           label with the stream it belongs to. The channel may carry spaces, so it runs to `class=`. */
        var dec = /\bstream=(\S+)\s+channel=(.*?)\s+class=/.exec(line);
        if (dec) out.declared[dec[2].trim().toLowerCase()] = dec[1].trim().toLowerCase();
        var fin = /\btotal_runs=(\d+)/.exec(line);
        if (fin) out.runsDetected = (out.runsDetected || 0) + +fin[1];
        var ex = /\bexamined=(\d+)/.exec(line);
        if (ex) out.examined = (out.examined || 0) + +ex[1];
        continue;
      }
      if (/^Phone timestamp;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      var c = line.split(';');
      if (c.length < 8) {
        out.malformed = true;
        continue;
      }
      out.dataRows++;
      /* ∅ — AN EMPTY FIELD IS NOT SAMPLE 0 (Tern #25055, D17). `+''` is 0, so a row with no start
         field became a run from the first sample. The start is a whole number, 0 or more. The count
         is a whole number, 1 or more. A row that states anything else is malformed. */
      if (!/^\s*\d+\s*$/.test(c[3]) || !/^\s*\d+\s*$/.test(c[4]) || !(+c[4] >= 1)) {
        out.malformed = true;
        continue;
      }
      var first = +c[3];
      var n = +c[4];
      /* 🔴 COLUMN 1 IS THE CHANNEL, WHATEVER THE HEADER CALLS IT. The writer's header names the
         field `stream` and `_RunSidecar.emit_run` passes its per-channel key through it: the box
         writes `ecg [uV]` for the H10's single lead and `channel 0` for an optical channel, and the
         file's own `# stream=… channel=…` line states which stream each one belongs to. A rule
         comparing this column with the literal `ecg` therefore matched nothing the box has ever
         written — measured 2026-11-01 over the capture corpus: 335 of 335 recorded ECG blanking
         rows carry `ecg [uV]`, across the 36 nights that hold one, so EVERY real H10 night reached
         every consumer as an empty span list. The PPG sibling `parsePinnedRuns` already keys its
         rows by this column instead of matching a literal.
         The wrong-companion guard the old filter meant to be survives, keyed on what the FILE
         declares: a row is this signal's when the stream its own header pairs the channel with is
         an ECG stream. An undeclared channel falls back to the rule line's stream, and a sidecar
         that names no stream at all (the oldest vintage) is taken at its filename's word. */
      var channel = (c[1] || '').trim();
      var key = channel.toLowerCase();
      var owner = Object.prototype.hasOwnProperty.call(out.declared, key) ? out.declared[key] : out.stream;
      if (owner != null && !/^ecg/.test(owner)) {
        out.rejected++;
        if (out.rejectedChannels.indexOf(channel) < 0) out.rejectedChannels.push(channel);
        continue;
      }
      out.rows.push({ stream: key, channel: channel, value: +c[2], first: first, n: n });
      if (out.channels.indexOf(channel) < 0) out.channels.push(channel);
      out.spans.push({ first: first, n: n, value: +c[2] });
      out.emitted++;
    }
    /* ∅ — ROWS PRESENT AND NONE PLACED IS NOT A CLEAN STREAM. An empty `spans` is the right answer
       for a sidecar that looked and emitted nothing, and the wrong one for a sidecar whose rows this
       reader could not place: the two read identically to every consumer, which is exactly how the
       channel rule above stayed green for six weeks. */
    out.placedNone = out.dataRows > 0 && out.emitted === 0;
    /* A sidecar with no rule line cannot be compared against anything; an EMPTY one that DOES carry
       its rule is a real observation at that rule — the writer looked and emitted nothing. Those are
       different facts and the flag keeps them apart. (Mirrors `parsePinnedRuns`'s own note.) */
    out.comparable = out.minRun != null;
    return out;
  }

  /* THE BOX'S OWN CLOCK-SEAM SIDECAR — `<base>ECGSEAMS.txt`, written by `writers._SeamSidecar`
     beside the stream it judges. SEAM-SIDECAR-CONSUMPTION §4 sized this ingest and the owner ruled
     on §4.4 on 2026-11-05 (relayed as board #3569): a night with NO sidecar reads as seams UNKNOWN,
     never as a night with zero seams, and a window that spans a recorded seam REFUSES. The box
     compares each sample's device step against its host step and writes a row wherever the two
     disagree by more than its own `bound_ms`; a `# final` line reports, per writer session, how many
     intervals it examined.

     🔴 THE FILE CARRIES THREE POSITION COLUMNS AND EACH BREAKS DIFFERENTLY, so this reader keeps
     only the host stamp. `at_rel_ms` is measured on the DEVICE axis — the very axis the seam broke —
     and a resumed sidecar measures it from its seed rather than from the stream's first sample.
     `idx` is that writer session's `examined` counter, so it restarts at every reconnect while the
     file appends. The host stamp is continuous by construction, which is the whole basis of the
     header's `basis=device-minus-host`. So a seam is placed on the HOST axis or not at all: a row
     this reader cannot place is counted and named (§∅), never dropped and never placed at a guessed
     second.

     Mirrors `parseEcgRuns` above in shape, deliberately — the same four states for a companion
     (read · looked and found nothing · rows unplaceable · wrong stream) and the same `comparable`
     flag, so a consumer can tell a sidecar that stated its rule from one that did not. */
  function parseEcgSeams(text) {
    /* ∅ An absent text is `null`; a PRESENT, EMPTY one is a named refusal, never zero rows — the
       writer stamps its header on open, so 0 bytes is a capture that stopped before the first flush
       (ruling 2026-11-26; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var out = /** @type {any} */ ({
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
      dataRows: 0,
      malformed: 0,
      rejected: 0,
      rejectedReasons: [],
      sawHeader: false,
      comparable: false,
      /* Whether the sidecar's HEADER names a stream this node reads. See the assignment after the row
         loop for why the row-loop refusal cannot answer this. */
      streamKnown: true,
      placedNone: false
    });
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The parameter line is the one carrying BOTH `stream=` and `bound_ms=`. Keyed on the pair
           because the writer's optional `# pmd stream=…` line and every `# final stream=…` line also
           carry a stream, and a first-comment-wins rule would read the negotiated PMD rate as the
           seam threshold. */
        if (!out.params && /\bstream=/.test(line) && /\bbound_ms=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          var st = /\bstream=(\S+)/.exec(line);
          if (st) out.stream = st[1].trim().toLowerCase();
          var bm = /\bbound_ms=(\d+(?:\.\d+)?)/.exec(line);
          if (bm) out.boundMs = +bm[1];
          var rl = /\brule=(\S+)/.exec(line);
          if (rl) out.rule = rl[1].trim();
          var bs = /\bbasis=(\S+)/.exec(line);
          if (bs) out.basis = bs[1].trim();
          /* `device_axis=` NAMES WHAT THE DEVICE COLUMN IS, and the writer has emitted it on every
             parameter line since #4468 (`capture-host/writers.py` `DEVICE_AXES`). Four declared
             values: `device-clock`, `host-drawn`, `no-device-column` and `unknown`. A sidecar
             written before that commit carries NO such token, and that absence is `null` rather
             than the writer's own `unknown` — a declared `unknown` is the writer saying it looked,
             and collapsing the two is absence-as-value (§∅). The token travels VERBATIM: a value
             outside the declared set is the writer's programming error, and a reader that folded it
             into a default would hide it. */
          var da = /\bdevice_axis=(\S+)/.exec(line);
          if (da) out.deviceAxis = da[1].trim();
          continue;
        }
        /* `# final stream=<s> seams=<n> examined=<m>` — ONE per writer session, so a night that
           reconnected carries many. SUMMED, never replaced: the last line alone describes the last
           session, and §2 of the brief reads the sum against the stream's own interval count. */
        var fseams = /\bseams=(\d+)/.exec(line);
        var fexam = /\bexamined=(\d+)/.exec(line);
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
      var c = line.split(';');
      if (c.length < 7) {
        out.malformed++;
        continue;
      }
      out.dataRows++;
      /* THE WRONG COMPANION IS REFUSED BY WHAT THE FILE SAYS IT IS, never by the name it arrived
         under: the pairing that hands this text in reads a filename, and a stamp-nearest pairing can
         hand over the ACC stream's sidecar. An `_ACCSEAMS.txt` declares `stream=acc` in its own
         header. A sidecar that names no stream is taken at the caller's word — the alternative is
         discarding a real observation over a missing header. */
      if (out.stream != null && !/^ecg/.test(out.stream)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('stream=' + out.stream) < 0) out.rejectedReasons.push('stream=' + out.stream);
        continue;
      }
      /* The host stamp goes through the ONE parser (§🔒.2 via the local alias) — the writer formats
         it as zone-free local civil time, which is `tMs` by construction, and `new Date(str)` would
         read it as an instant in the viewer's zone. */
      var ts = parseTimestamp(c[0]);
      if (!ts || ts.tMs == null || !isFinite(ts.tMs)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('unparsed host stamp') < 0) out.rejectedReasons.push('unparsed host stamp');
        continue;
      }
      var dev = +c[2],
        pd = +c[3],
        resid = +c[4],
        hoff = +c[5],
        arel = +c[6],
        idx = +c[1];
      out.rows.push({
        tMs: ts.tMs,
        offsetMin: ts.offsetMin != null ? ts.offsetMin : null,
        idx: isFinite(idx) ? idx : null,
        deviceStepMs: isFinite(dev) ? dev : null,
        phoneDeltaMs: isFinite(pd) ? pd : null,
        residualMs: isFinite(resid) ? resid : null,
        hostOffsetMs: isFinite(hoff) ? hoff : null,
        atRelMs: isFinite(arel) ? arel : null
      });
    }
    /* ∅ — ROWS PRESENT AND NONE PLACED IS NOT A SEAM-FREE STREAM, the trap `parseEcgRuns` records
       one function above: an empty row list and an unplaceable one read identically downstream. */
    out.placedNone = out.dataRows > 0 && out.rows.length === 0;
    /* A sidecar that states the bound its rows came from can be compared with anything; one that
       does not is a row list at an unknown threshold. */
    out.comparable = out.boundMs != null;
    /* ⚠ THE WRONG-COMPANION REFUSAL IN THE ROW LOOP ABOVE SITS AFTER `dataRows++`, so a foreign
       sidecar carrying no data row never reaches it. Measured 2026-11-07 over the box archive: 259
       of 263 real sidecars read `seams=0`, so that rail guards the rare file and passes the common
       one. The header names the stream before the loop opens, so the fact belongs here, and
       `_ecgSeamState` reads it. An unnamed stream stays the caller's word, exactly as the loop's own
       comment argues. PulseDex has carried the same header-level fact as `basisKnown` since its
       reader landed; that name also folds in whether the stream can hold a device clock, which is a
       PulseDex fact, so this one is named for the single thing it decides. */
    out.streamKnown = out.stream == null || /^ecg/.test(out.stream);

    return out;
  }

  /* A HOST STEP MOVES THE STAMP AND NOT THE AXIS. `tMsAt` follows the device counter through it.
     `row` holds both steps of its interval. When the device step is sane and the host step is not, the host clock was set, and
     the stamp of this row and of each later row is off the axis by the same amount. `shift` is that
     amount, summed in file order; the position is the stamp less the shift.
     A row whose stamp is before the record can also belong to an earlier stretch of the stream, and
     the stamps cannot tell the two apart. Then the row is moved only when `at_rel_ms`, its device time
     from the start of the stream, agrees. A row with a step missing keeps its stamp.
     At a device step the parser puts the axis on at the host gap, and a negative gap counts as 0.
     This is the rule for a row that `_placeOnAxis` cannot place. */
  function _ecgSeamPos(row, shift, startMs) {
    var pos = row.tMs - shift,
      dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (typeof dev !== 'number' || typeof pd !== 'number') return { pos: pos, shift: shift };
    if (dev < -ECG_RESYNC_BOUND_MS || dev - Math.max(0, pd) > ECG_RESYNC_BOUND_MS) {
      var after = shift + Math.min(0, pd);
      return { pos: row.tMs - after, shift: after };
    }
    var step = pd - dev,
      moved = pos - step;
    if (Math.abs(step) <= ECG_RESYNC_BOUND_MS || startMs == null || !isFinite(startMs) || moved < startMs) return { pos: pos, shift: shift };
    if (pos < startMs && !(typeof row.atRelMs === 'number' && Math.abs(row.atRelMs - (moved - startMs)) <= ECG_RESYNC_BOUND_MS)) return { pos: pos, shift: shift };
    return { pos: moved, shift: shift + step };
  }

  /* THE SEAM READER USES THE SHIFT OF THE AXIS. A sidecar row whose stamp and kind are those of a mark sits where
     the axis put that mark. Before a row with no mark, each small host step that came first gives its shift. */
  function _placeOnAxis(row, places, st) {
    var dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (!places || typeof dev !== 'number' || typeof pd !== 'number') return null;
    var isDev = dev < -ECG_RESYNC_BOUND_MS || dev - Math.max(0, pd) > ECG_RESYNC_BOUND_MS;
    for (var j = st.next; j < places.length; j++) {
      var p = places[j];
      if (p.dev !== isDev || Math.abs(p.tMs - row.tMs) > 1) continue;
      st.next = j + 1;
      st.shift = row.tMs - p.axisMs;
      return p.axisMs;
    }
    var before = row.tMs - Math.max(0, pd);
    while (st.next < places.length && places[st.next].tMs <= before && (places[st.next].dev || places[st.next].stepMs >= -ECG_RESYNC_BOUND_MS)) {
      st.shift = places[st.next].tMs - places[st.next].axisMs;
      st.next++;
    }
    return null;
  }

  /* PLACES THE SEAMS THE BOX RECORDED ON THIS NODE'S OWN BEAT AXIS. Pure and exported, so the
     placement is testable without a 600 s synthetic recording: `axisFn(sampleIndex)` → floating
     wall-clock ms (`rec.tMsAt`), `nnPeak[k]` the sample index of kept beat k, `tt[k]` its second in
     the frame the epoch windows use. Returns the seconds to refuse plus the two counts.

     A seam lands on the FIRST KEPT BEAT AT OR AFTER its host stamp (less a host step, `_ecgSeamPos`), which is what §7's own
     `clockResyncs` loop does one block up with the device index — the same rule on the one axis a
     seam does not break. Four states are counted, never guessed:
       · no axis (a rec that never came from a parse) → every row unplaced
       · a non-finite stamp                          → that row unplaced
       · a stamp after the last kept beat            → unplaced, NOT clamped to `tt[N-1]`
       · a place before sample 0 (Tern #25055 D18)   → unplaced, NOT put on the first beat
     The last two are the trap: clamping would refuse an edge epoch over a seam that lies outside
     every window, and an over-refusal reads exactly like a correct one.

     `edgeMs` is present on a record the edge-settle floor cut. A stamp the record holds outside the
     cut is LOCATED, so it counts as placed, and it contributes no second: no scored window holds it. */
  function placeRecordedSeams(recordedSeams, axisFn, nnPeak, tt, N, edgeMs, places) {
    var out = { seamSec: /** @type {number[]} */ ([]), placed: 0, unplaced: 0 };
    if (!Array.isArray(recordedSeams) || !recordedSeams.length) return out;
    var startMs = edgeMs && edgeMs.startMs != null ? edgeMs.startMs : typeof axisFn === 'function' ? axisFn(0) : null;
    var st = { shift: 0, next: 0 };
    for (var i = 0; i < recordedSeams.length; i++) {
      var tMs = recordedSeams[i] && recordedSeams[i].tMs;
      if (typeof axisFn !== 'function' || tMs == null || !isFinite(tMs) || !(N > 0)) {
        out.unplaced++;
        continue;
      }
      var onAxis = _placeOnAxis(recordedSeams[i], places, st);
      if (onAxis != null) tMs = onAxis;
      else {
        var at = _ecgSeamPos(recordedSeams[i], st.shift, startMs);
        tMs = at.pos;
        st.shift = at.shift;
      }
      // The compare is with sample 0, not with the first kept beat: a seam between the two is in the record.
      if (startMs != null && isFinite(startMs) && tMs < startMs) {
        out.unplaced++;
        continue;
      }
      if (edgeMs && (tMs <= edgeMs.fromMs || (tMs > edgeMs.toMs && tMs <= edgeMs.endMs))) {
        out.placed++;
        continue;
      }
      var k = 0;
      while (k < N && axisFn(nnPeak[k]) < tMs) k++;
      if (k < N) {
        out.seamSec.push(tt[k]);
        out.placed++;
      } else out.unplaced++;
    }
    return out;
  }

  /* The seam channel's state for one recording, in the vocabulary the owner's ruling fixes:
       · no sidecar at all        → { seams: null,  reason: 'no-seam-sidecar' }   — UNKNOWN, never 0
       · read, rows placed        → { seams: n, examined: m, placed: p, reason: null }
       · read, rows unplaceable   → { seams: null, placed: 0, reason: 'seam-rows-unplaced' }
       · read, no row at all      → { seams: 0, examined: m, reason: null }       — a MEASURED zero
       · read, rows off the axis  → { seams: n, placed: p, reason: 'seams-unplaced-on-axis' }
       · foreign stream declared  → { seams: null, sidecarStream: s, reason: 'seam-foreign-stream' }
     A measured 0 carries NO reason, and every absence above carries one. That is the pair §∅
     exists for.
     `seams` counts the rows this reader placed on the host axis plus the ones it could not, because
     the file RECORDED them either way — `placed` is what reached the epoch engine, and the two
     differing is itself the finding. */
  /* `deviceAxis` carries the sidecar header's own `device_axis=` token through every state above,
     so a consumer of a seam never has to assume the device column was a clock. 36 of 58 recorded
     seams corpus-wide sit on a stream whose device stamp is a HOST-DRAWN grid, so the dominant case
     is the one a `basis=device-minus-host` line cannot name (residue row
     2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock). It is published
     UNCONDITIONALLY, `null` included: a key present only when the header declared an axis cannot
     tell "the sidecar said nothing" from "this reader does not report the axis", which is the very
     confusion the row logs. A drawn axis still carries real discontinuities of the axis this node
     places samples on, so no refusal here changes — the provenance travels BESIDE the count. */
  /* THE RUN-SIDECAR CHANNEL, ON THE SAME FOOTING AS THE SEAM CHANNEL BELOW (∅; SIGNAL-QUALITY-TABLE
     §3b). `blankingSpansReason` already travels through `analyze`, and it is non-null ONLY when rows
     went unplaced — so "the box wrote no `_ECGRUNS.txt`" and "a sidecar parsed and placed every row"
     reach a consumer as the same silence. That is the confusion the owner's 2026-11-05 seam ruling
     refused one stream over, and the signal-quality ledger has to state the run channel too. ALWAYS
     populated, like `_ecgSeamState`, and it names which of the four states this recording is in. */
  function _ecgRunsState(rec) {
    var sc = rec && rec.runsSidecar;
    if (!sc) return { runs: null, examined: null, placed: null, unplaced: null, minRun: null, stream: null, reason: 'no-runs-sidecar' };
    if (sc.placedNone)
      return {
        runs: null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: sc.dataRows != null ? sc.dataRows : null,
        minRun: sc.minRun != null ? sc.minRun : null,
        stream: sc.stream != null ? sc.stream : null,
        reason: 'runs-rows-unplaced'
      };
    var nSpans = Array.isArray(sc.spans) ? sc.spans.length : null;
    return {
      runs: nSpans,
      examined: sc.examined != null ? sc.examined : null,
      placed: nSpans,
      unplaced: sc.rejected != null ? sc.rejected : null,
      minRun: sc.minRun != null ? sc.minRun : null,
      stream: sc.stream != null ? sc.stream : null,
      reason: null
    };
  }

  function _ecgSeamState(rec, placed, unplaced) {
    var sc = rec && rec.seamsSidecar;
    if (!sc) return { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, reason: 'no-seam-sidecar' };
    if (sc.placedNone) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: sc.dataRows,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        reason: 'seam-rows-unplaced'
      };
    }
    /* A FOREIGN SIDECAR IS NOT A MEASURED ZERO ABOUT THIS STREAM (∅). The arm below publishes
       `seams: sc.rows.length` with `reason: null`, and over a sidecar that declares another stream
       and happens to carry no row that reads as a measured seam-free stream. `examined` would carry
       the OTHER stream's interval count beside it, which is the same absence-as-value one level up.
       `sidecarStream` names what the file said it was, so a reader sees the reason rather than
       inferring it from a count it cannot attribute.

       `=== false` RATHER THAN `!`: the frame road hands an already-parsed sidecar object across, and
       an object a previous build produced carries no `streamKnown` key at all. An absent key is not
       a foreign stream, so it keeps today's reading (∅ — absence is not a value). */
    if (sc.streamKnown === false) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: null,
        placed: 0,
        unplaced: 0,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        sidecarStream: sc.stream || null,
        reason: 'seam-foreign-stream'
      };
    }
    return {
      seams: sc.rows.length,
      deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
      examined: sc.examined != null ? sc.examined : null,
      placed: placed,
      unplaced: unplaced,
      boundMs: sc.boundMs != null ? sc.boundMs : null,
      /* A ROW THAT REACHED NO WINDOW IS NOT A SEAM THAT REFUSED ANYTHING, and `reason: null` beside a
         non-zero `seams` would read as "the refusal ran". It does not run for a row the beat axis
         cannot host — a stampless recording has no axis, and a seam after the last kept beat lies
         outside every window (see `placeRecordedSeams`). Named rather than left to `placed`, because
         a consumer that reads the count and not the pair is the whole failure mode here. */
      reason: unplaced > 0 ? 'seams-unplaced-on-axis' : null
    };
  }

  /* Does [i0, i0+len) touch any recorded blanking span? Sample indices, half-open, both sides. */
  function _intersectsRun(spans, i0, len) {
    if (!spans || !spans.length || !(len > 0)) return false;
    var a0 = i0,
      a1 = i0 + len;
    for (var k = 0; k < spans.length; k++) {
      var b0 = spans[k].first,
        b1 = spans[k].first + spans[k].n;
      if (a0 < b1 && b0 < a1) return true;
    }
    return false;
  }

  /* ONE attach body for BOTH validity sidecars, and exported because the browser's streaming road
     cannot reach a body that lives inside the parser. `ecgdex-app.js` sends a drop over 5 MB or of
     more than one part — which is the shape of every real overnight `_ECG.txt` — to the parse
     worker, then rebuilds the record from `ecgTimingResolve(d.scan)`; that record never passed
     through `parseECGLines`, so neither sidecar the drop carried ever reached the DSP there. A
     second copy of this block in the app would drift from this one, exactly as the app's third
     ingest copy drifted (DEEP-AUDIT-VI F2), so the block moves HERE and both roads call it.

     Mutates and returns the SAME `rec`. `opts.runsText` is the `_ECGRUNS.txt` companion's bytes and
     `opts.seamsText` the `_ECGSEAMS.txt` companion's; a call carrying neither leaves the record
     byte-identical, which is why no existing fixture input moves. LAST and OPTIONAL per §🧪. */
  function attachEcgSidecars(rec, opts) {
    if (!rec) return rec;
    /* The origin rides on the record because the LEDGER needs it and the text cannot say it. A caller
       that already decided keeps its answer, and a caller that handed over NO NAME gets no key at
       all: an attach with neither sidecar nor name leaves the record byte-identical (pinned by the
       `_ECGSEAMS drop lane` group), and `r.captureOrigin` then reads as the unknown it is. */
    if (rec.captureOrigin == null && opts && opts.name) rec.captureOrigin = _ecgCaptureOrigin(opts.name);
    /* It lives HERE, not only in `parseECGText`, so a STREAMED caller (`tools/trio-batch.mjs` folds
       60 MB files line by line) reaches the same validity a whole-text caller does. */
    var runs = parseEcgRuns(opts && opts.runsText);
    /* ∅ A PRESENT, EMPTY sidecar: absent validity with a named reason, never zero runs. Both keys
       ride THIS road alone, so a record paired with a sidecar, and one paired with none, keep the
       bytes they have today. */
    if (runs && runs.err) {
      rec.blankingSpans = null;
      rec.blankingSpansReason =
        'run sidecar present and empty (' + runs.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    } else if (runs) {
      rec.runsSidecar = runs;
      /* §∅ — a sidecar whose rows went unplaced measured nothing here, and `[]` would report that
         the box found no blanking. `null` is the absence; every consumer already guards for it
         (`Array.isArray`, or `runRanges`, which answers `[]` to a null), and the reason names what
         this reader could not place. */
      rec.blankingSpans = runs.placedNone ? null : runs.spans;
      if (runs.placedNone) rec.blankingSpansReason = 'sidecar rows unplaced: ' + (runs.rejectedChannels.join(', ') || 'malformed rows only');
    }
    /* …and the box's own clock-seam sidecar beside the same stream (SEAM-SIDECAR-CONSUMPTION §4,
       owner ruling 2026-11-05), on the same footing. */
    var seams = parseEcgSeams(opts && opts.seamsText);
    /* ∅ A PRESENT, EMPTY sidecar: absent validity with a named reason, never zero seams. */
    if (seams && seams.err) {
      rec.recordedSeams = null;
      rec.recordedSeamsReason =
        'seam sidecar present and empty (' + seams.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero seams';
      return rec;
    }
    if (seams) {
      rec.seamsSidecar = seams;
      /* §∅ — `[]` is the honest answer for a sidecar that examined intervals and recorded no seam,
         and the WRONG answer for one whose rows this reader could not place. `null` is the absence
         and the reason names which rows went unplaced. */
      rec.recordedSeams = seams.placedNone ? null : seams.rows;
      if (seams.placedNone) rec.recordedSeamsReason = 'seam sidecar rows unplaced: ' + (seams.rejectedReasons.join(', ') || 'malformed rows only');
    }
    return rec;
  }

  /* ∅ A 16-BIT ARRAY STORES 0 FOR A SAMPLE THAT IS NOT A NUMBER, and 0 is a legal sample. The runs are
     read before the change to 16 bits, and each one is a blanked span with its own reason. */
  /** @param {ArrayLike<number>} s @returns {{first:number, n:number, reason:string}[]} */
  function _nonFiniteRuns(s) {
    const runs = [];
    let open = null;
    for (let i = 0; i < s.length; i++) {
      if (Number.isFinite(s[i])) open = null;
      else if (open) open.n++;
      else runs.push((open = { first: i, n: 1, reason: 'non-finite-samples' }));
    }
    return runs;
  }

  function parseECGText(text, opts) {
    // Whole-text entry point — UNCHANGED contract, kept for the browser and every existing caller.
    // It delegates so there is exactly ONE parse body: a second copy would drift, and the two would
    // disagree about a real recording before anyone noticed.
    // `opts.runsText` is the `_ECGRUNS.txt` companion's bytes when the caller ingested one, and
    // `opts.seamsText` the `_ECGSEAMS.txt` companion's. LAST and OPTIONAL per §🧪: every existing
    // 1-arg call is byte-identical, and the no-sidecar path does not move a single fixture.
    return parseECGLines(String(text == null ? '' : text).split(/\r?\n/), { runsText: opts && opts.runsText, seamsText: opts && opts.seamsText, name: opts && opts.name });
  }

  // LINE-FEED entry point. Takes any ITERABLE of lines, so a Node caller can stream a file in bounded
  // chunks instead of materialising it: a 260 MB `_ECG.txt` costs a 260 MB string PLUS ~3.4 M line
  // objects under `split()`, and both die at once here. The numeric result is identical — the loop
  // below never looked at anything but one line at a time.
  function parseECGLines(lines, opts) {
    var cap = 1 << 16,
      arr = new Int16Array(cap),
      n = 0;
    var scan = ecgTimingScan();
    var sawHeaderRow = false;
    var ecgCol = null;
    function push(v) {
      if (n >= cap) {
        cap *= 2;
        var na = new Int16Array(cap);
        na.set(arr);
        arr = na;
      }
      arr[n++] = v;
    }
    for (var line0 of lines) {
      var line = String(line0).trim();
      if (!line) continue;
      var p = line.split(/[;\t,]/);
      /* The header NAMES the sample column; a headerless file keeps the last-field read, which is the
         only thing such a file offers. `scan.header` resolves the column, so this body and the app's
         Worker read the same rule out of one text. */
      var tooShort = ecgCol !== null && p.length <= ecgCol;
      var cell = tooShort ? '' : ecgCol !== null ? p[ecgCol] : p[p.length - 1];
      var v = parseFloat(cell == null ? '' : cell);
      if (!isFinite(v)) {
        // header / junk row (non-numeric sample column) — only the FIRST one is read for the layout
        if (!sawHeaderRow && n === 0) {
          sawHeaderRow = true;
          ecgCol = scan.header(p);
        } else scan.dropped(tooShort ? 'short' : 'sample');
        continue;
      }
      push(Math.max(-32768, Math.min(32767, Math.round(scan.toUv(v)))));
      scan.row(p, n);
    }
    var t = ecgTimingResolve(scan.done());
    var rec = {
      int16: arr.slice(0, n),
      fs: t.fs,
      fsRaw: t.fsRaw,
      fsSource: t.fsSource,
      rowsDropped: t.rowsDropped,
      /* ⚠️ THIS IS A RESHAPE AND IT DROPS WHATEVER IT DOES NOT NAME. `ecgTimingResolve` returns the
         node's whole timing product; this literal copies a fixed list out of it, so a field added
         there is INERT until it is added here too — silently, with no error and no failing test.
         `devMsAt` was added upstream and lost exactly here (2026-09-13), and PpgDex's export block
         carries the same warning after the same thing happened to `recording.hostAxis` (#2463). The
         `ecgdex-dsp · timing-reshape` group asserts this list against the resolver's own keys, so the
         next omission reds instead of vanishing. */
      tMsAt: t.tMsAt,
      devMsAt: t.devMsAt,
      tMsCorrected: t.tMsCorrected,
      clockResyncs: t.clockResyncs,
      clockPlaces: t.clockPlaces,
      gaps: t.gaps,
      t0Ms: t.t0Ms,
      offsetMin: t.offsetMin,
      source: 'file',
      durSec: n / t.fs,
      endEpochMs: t.endEpochMs,
      firstRelMs: t.firstRelMs,
      lastRelMs: t.lastRelMs,
      deviceEpoch: t.deviceEpoch,
      hostAxis: t.hostAxis,
      driftProfile: t.driftProfile
    };
    return attachEcgSidecars(rec, opts);
  }

  /* recording.coverage for an ECG recording — INTEGRATOR-GAP-AWARE-OVERLAP part 2.
     The dropouts `parseECGText` already found ARE the session boundaries: a BLE link drop ends one
     segment and its recovery starts the next. On the 2026-07-16..26 capture corpus one H10 night runs
     3 segments and one Verity night 24, so the envelope this node used to declare on its own is a
     bracket around a recording, not the recording.

     Prefers the exact relative-ms edges (`atRelMs`/`endRelMs`); falls back to `idx/fs` for a rec that
     reached us without them — a worker hand or a SignalFrame carries `{idx, ms}` only, and a coverage
     block reconstructed to the nearest sample period is still enormously better than an envelope. */
  function ecgCoverage(rec) {
    if (!rec || rec.t0Ms == null || !isFinite(rec.t0Ms)) return null;
    var gaps = rec.gaps;
    if (!Array.isArray(gaps) || !gaps.length) return null; // contiguous ⇒ no claim (DexExport contract)
    /* ∅ ABSENCE IS NULL. The old `: 130` wrote the H10's nominal rate over a rec that reached us
       without one. The EXACT branch below never reads `fs`; the FALLBACK branch converts SAMPLE
       COUNTS to ms with it, so a fabricated rate makes fabricated segment EDGES, and the Integrator
       reads those edges to extend its envelope. Fabricated edges are a discontinuity, not reduced
       coverage, so the fallback refuses (owner ruling 2026-09-17). */
    var fs = rec.fs > 0 ? rec.fs : null;
    var nSamp = rec.int16 && rec.int16.length != null ? rec.int16.length : null;
    var t0 = rec.t0Ms,
      segs = [];
    if (rec.firstRelMs != null && isFinite(rec.firstRelMs) && rec.lastRelMs != null && isFinite(rec.lastRelMs) && gaps[0] && gaps[0].atRelMs != null) {
      // ── EXACT: the parser kept both edges of every dropout, in the file's own ms column. ──
      var base = rec.firstRelMs,
        cur = 0;
      for (var i = 0; i < gaps.length; i++) {
        var g = gaps[i];
        if (!g || g.atRelMs == null || !isFinite(g.atRelMs) || g.endRelMs == null || !isFinite(g.endRelMs)) continue;
        var gs = g.atRelMs - base,
          ge = g.endRelMs - base;
        if (!(ge > gs)) continue;
        if (gs > cur) segs.push([t0 + cur, t0 + gs]);
        cur = Math.max(cur, ge);
      }
      var endOff = rec.lastRelMs - base;
      if (endOff > cur) segs.push([t0 + cur, t0 + endOff]);
    } else if (nSamp && fs != null) {
      /* ── FALLBACK: `{idx, ms}` only. A sample index is DATA time, not wall-clock time — after one
         dropout, sample k sits at k/fs PLUS every gap before it, so reading `idx/fs` as a clock
         position under-states every boundary by the accumulated silence. Walk instead: consume the
         segment's data seconds, then jump the gap. This is the path the trio-batch session merge
         takes (it rebuilds `gaps` by hand and carries no ms column), i.e. the exact shape this whole
         brief is about — so it has to be the correct one, not the convenient one.

         Both producers write `idx` as the FIRST sample AFTER the silence, and both write `ms` as the
         time from one sample to the next, so a gap holds one normal step. The data before the gap
         already counts that step (`dataMs` is n steps for n samples). The walk takes it off each gap,
         as the beat clock in `analyze` does. Without that, each segment after a gap starts one step
         late for each gap before it: 461 ms after 60 joins at 130 Hz. */
      var sorted = gaps
        .filter(function (x) {
          return x && x.idx != null && isFinite(x.idx) && x.ms != null && isFinite(x.ms) && x.ms > 0;
        })
        .sort(function (a, b) {
          return a.idx - b.idx;
        });
      var stepMs = 1000 / fs,
        wall = 0,
        prevIdx = 0;
      for (var j = 0; j < sorted.length; j++) {
        var gi = Math.max(prevIdx, Math.min(nSamp, sorted[j].idx));
        var dataMs = ((gi - prevIdx) / fs) * 1000;
        if (dataMs > 0) segs.push([t0 + wall, t0 + wall + dataMs]);
        wall += dataMs + Math.max(0, sorted[j].ms - stepMs);
        prevIdx = gi;
      }
      var tailMs = ((nSamp - prevIdx) / fs) * 1000;
      if (tailMs > 0) segs.push([t0 + wall, t0 + wall + tailMs]);
    } else return null;
    return typeof DexExport !== 'undefined' && DexExport && DexExport.coverageFromSegments ? DexExport.coverageFromSegments(segs, { source: 'ble-dropout' }) : null;
  }

  // COMPANION device-stream parsers (ECG-PPG-FOLLOWUPS-HANDOFF §2(b)) — the Polar Sensor
  // Logger sidecars the app's loadDeviceRR/HR/ACC parse with DOM FileReaders. These are the
  // PURE headless mirrors (Clock-Contract-faithful — regex parseTimestamp, NEVER Date.parse /
  // now()), referenced BY the polar-h10-ecg adapter so a Unifier/OverDex-routed `*_ECG.txt`
  // carries its matched `*_RR/_HR/_ACC` companions on the orchestrate path. compute() reads
  // rec.deviceRR/deviceHR/deviceACC straight off the frame; analyze() then runs
  // stampEpochPositions(deviceACC) → epochs[].position (posture) + accExtras. Mirrors PpgDex's
  // DSP-resident parseSensorXYZ/parseDevicePPI (companion parsers live in the DSP).
  // `*_RR.txt` (device RR, ms in the last column) → [{tsMs, rr}], 200–3000 ms.
  /* ∅ A DROPPED ROW IS COUNTED. Both parsers below skip a row they cannot read and a row outside the
     plausible band, and a file that lost half its rows published the same shape as a file that lost
     none. The counts ride as own properties on the returned array, because `compute()` rebuilds the
     recording and passes this array by reference (a sibling key on the recording would be lost there).
       rowsDropped   every data row that gave no value
       rowsOutOfBand the part of `rowsDropped` that held a number outside the band
     A header is not data: the first line with no readable value and no readable stamp, and any exact
     repeat of it (a multi-part file carries one header per part). */
  function parseDeviceRR(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/),
      out = /** @type {any} */ ([]),
      hdr = null,
      first = true;
    out.rowsDropped = 0;
    out.rowsOutOfBand = 0;
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t || t === hdr) continue;
      var p = t.split(/[;\t,]/);
      var rr = parseFloat(p[p.length - 1]);
      var ts = parseTimestamp(p[0]);
      if (first) {
        first = false;
        if (!isFinite(rr) && !ts) {
          hdr = t;
          continue;
        }
      }
      if (!isFinite(rr) || rr < 200 || rr > 3000) {
        out.rowsDropped++;
        if (isFinite(rr)) out.rowsOutOfBand++;
        continue;
      }
      out.push({ tsMs: ts && ts.tMs != null ? ts.tMs : null, rr: rr });
    }
    return out;
  }
  /* Resolve HR's column BY HEADER — never by position (DEEP-AUDIT-III §6.3).
     This read `p[p.length - 1]`, the LAST column. On BOTH real `_HR.txt` layouts the last column is
     an INTERVAL IN MILLISECONDS, not a rate:
        capture-host  Phone timestamp;sensor timestamp [ns];HR [bpm];RR-interval [ms]  → last = RR ms
        Polar SL      Phone timestamp;HR [bpm];HRV [ms];Breathing interval [rpm];      → last = HRV ms
                      (PSL writes 2 fields when HRV is absent and 3 when present, so the last column
                       is HR on some rows and HRV on others WITHIN ONE FILE)
     Measured on a real 21 613-row PSL file: the truth (its `HR [bpm]` column) is n=21613, mean 50.5,
     range 46–78; the positional read returned n=6396, mean 39.9 — 70 % of rows dropped and the
     survivors are millisecond values laundered through the 20–260 "plausible bpm" band. That feeds
     ECGDex's surfaced ECG-vs-device validation card: mean, range, mean-abs-error, correlation r and
     its excellent/good/weak pill. The correct implementation already existed one node over —
     `motiondex-dsp.js xyzColsFromHeader`; this is that, ported. */
  function hrColsFromHeader(headerLine) {
    var p = String(headerLine || '').split(/[;\t,]/);
    var idx = { hr: -1, rr: -1 };
    for (var i = 0; i < p.length; i++) {
      var h = p[i].trim().toLowerCase();
      // `\bhr\b` deliberately does NOT match "hrv" (no word boundary before the v), so the interval
      // column can never be taken for the rate column.
      if (idx.hr < 0 && (/\bhr\b/.test(h) || /heart\s*rate/.test(h) || /\[bpm\]/.test(h))) idx.hr = i;
      else if (idx.rr < 0 && (/rr[-\s]?interval/.test(h) || /\bhrv\b/.test(h))) idx.rr = i;
    }
    return idx.hr >= 0 ? idx : null;
  }
  // `*_HR.txt` (device onboard HR) → [{tsMs, hr}], 20–260 bpm.
  function parseDeviceHR(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/),
      out = /** @type {any} */ ([]);
    var cols = null,
      headerless = false,
      hdr = null;
    out.rowsDropped = 0;
    out.rowsOutOfBand = 0;
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t || t === hdr) continue;
      var p = t.split(/[;\t,]/);
      var first = cols === null && !headerless;
      if (first) {
        var fromHdr = hrColsFromHeader(t);
        if (fromHdr) {
          cols = fromHdr;
          hdr = t;
          continue; // the header line is not data
        }
        headerless = true;
      }
      // Headerless → decide BY SHAPE, per row: a bare list of rates has HR in column 0; anything
      // wider puts it in the first field after the stamp. Both known layouts agree, and unlike "the
      // last column" neither choice can land on an interval. A row whose chosen column is not a
      // plausible rate fails the band below and is skipped — an honest empty result rather than
      // milliseconds relabelled as bpm.
      var hrIdx = cols ? cols.hr : p.length === 1 ? 0 : 1;
      var hr = parseFloat(p[hrIdx]);
      var ts = parseTimestamp(p[0]);
      if (first && !isFinite(hr) && !ts) {
        hdr = t; // a header that names no rate column
        continue;
      }
      if (!isFinite(hr) || hr < 20 || hr > 260) {
        out.rowsDropped++;
        if (isFinite(hr)) out.rowsOutOfBand++;
        continue;
      }
      out.push({ tsMs: ts && ts.tMs != null ? ts.tMs : null, hr: hr }); // null stamp stays null — never fabricated
    }
    return out;
  }
  // `*_ACC.txt` (tri-axial accelerometer; last 3 numeric cols = x,y,z) → { acc:[{tsMs,x,y,z}],
  /* ── Companion hand-off (DEEP-AUDIT-II §10.4) ────────────────────────────────────────────────
     A dropped `_RR / _HR / _ACC` may arrive BEFORE its ECG, so the app parks it and grafts it onto
     the next recording that lacks its own. The parking slots were module-scope globals cleared ONLY
     by resetAll(), and the multi-file queue drain never cleared them between recordings — so once
     night A's companions were parked, night B inherited them whenever B's own companions were
     absent. `deviceKey` cannot discriminate: it is POLAR_<model>_<id>, per DEVICE, so two nights
     from the same H10 share it exactly.
     The missing rule is that a parked companion is CONSUMED by the recording it grafts onto. It
     belongs to one recording; after that it must not be pending for anything else.
     Pure and app-free so it can be gated at all — the graft decision previously lived inside a
     DOM-mutating handler where no test could reach it, which is why a cross-night leak that reaches
     the EXPORT (the ACC leg re-stamps `ev.meta.position`) shipped unnoticed.
     Returns { graft, remaining }: `graft` is what this recording should take, `remaining` is what
     stays parked. Never mutates either argument. */
  function planCompanionGraft(pending, rec) {
    var p = pending || {},
      r = rec || {};
    var graft = {},
      tookACC = false;
    if (p.deviceRR && !r.deviceRR) graft.deviceRR = p.deviceRR;
    if (p.deviceHR && !r.deviceHR) graft.deviceHR = p.deviceHR;
    if (p.deviceACC && !r.deviceACC) {
      graft.deviceACC = p.deviceACC;
      graft.accFs = p.accFs != null ? p.accFs : null;
      tookACC = true;
    }
    return {
      graft: graft,
      remaining: {
        deviceRR: graft.deviceRR ? null : p.deviceRR || null,
        deviceHR: graft.deviceHR ? null : p.deviceHR || null,
        deviceACC: tookACC ? null : p.deviceACC || null,
        accFs: tookACC ? null : p.accFs != null ? p.accFs : null
      }
    };
  }

  // accFs } — fs inferred from the median stamp dt. A stampless file is relative-from-0
  // (+ _relBase) so the caller can re-base onto the ECG's t0Ms (Clock Contract §2.6 — never now()).
  /* The ACC COMPANION's validity sidecar (`…_ACCRUNS.txt`, SAMPLE-VALIDITY-ENVELOPE §3.2).
     Separate from `parseEcgRuns` above by design, on two axes:
       · STREAM — that one filters to `stream=ecg`; an ACC sidecar's rows name CHANNELS (`X [mg]`),
         and any channel being blanked blanks the gravity vector, so all of them are taken.
       · KEY — that one is sample-keyed (`first_index`/fs), which is right for the ECG primary whose
         fs we derive. Here the spans are keyed by the writer's own `Phone timestamp` + `dur_ms`,
         because `parseDeviceACC` skips unparseable rows and our array index is therefore NOT the
         writer's sample index. Time is the frame both sides agree on.
     Returns absolute floating ms, the same frame `stampEpochPositions` aligns against. */
  function parseAccRunsTimed(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board
       #9027; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). The writer stamps its
       own `# stream=… rule=…` header the moment it opens a new file, and that header sits in a
       64 KB buffer, so a capture that stopped before the first flush leaves exactly 0 bytes. The box
       side already names that state (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`), and
       a HEADER-ONLY file is the other fact — a rule stated and no run found — which still parses
       below. So an ABSENT text answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero runs. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var out = /** @type {any} */ ({ minRun: null, spans: [], emitted: 0, malformed: 0, comparable: false });
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        if (out.minRun == null && /\bstream=/.test(line) && /\bmin_run=/.test(line)) {
          var mr = /\bmin_run=(\d+)/.exec(line);
          if (mr) out.minRun = +mr[1];
        }
        continue;
      }
      if (/^Phone timestamp;/.test(line)) continue;
      var c = line.split(';');
      /* A row that names no span is counted. The gap it stood for stays in the signal, so a reader
         must be able to say how many there were. An empty duration is no duration: `+''` is 0. */
      var st = c.length < 8 ? null : parseTimestamp((c[0] || '').trim());
      var dur = c.length < 8 || !c[5].trim() ? NaN : +c[5];
      if (!st || !isFinite(dur) || dur < 0) {
        out.malformed++;
        continue;
      }
      out.spans.push({ t0Ms: st.tMs, t1Ms: st.tMs + dur });
      out.emitted++;
    }
    /* No rule line ⇒ not comparable with anything. An empty file that DOES carry its rule is a real
       observation at that rule. Both refuse nothing, for different reasons. */
    out.comparable = out.minRun != null;
    return out;
  }

  /* A surface shows two decimals of the rate. The code that places samples uses the full number. */
  function _fs2(fs) {
    return fs == null ? null : +(+fs).toFixed(2);
  }

  /* The median rate of the 10 s blocks of `rows`, or null under 5 blocks. The rate of a block is the
     count of its kept steps divided by their sum (Tern #20296). A longer step is a loss and is left out:
     with a loss in most blocks, no median over the blocks can remove it. On the device clock the limit
     is 1.5 median steps, because one lost row makes a step of two (Tern #20318). On host stamps the
     arrival jitter alone makes such steps, so there a loss is above two median steps and longer than
     0.5 s, and a shorter loss on host stamps still lowers the rate. A step back makes the sum smaller
     and the rate larger, so it is left out above the same floor. Below 0.5 s on host stamps it stays:
     it is one half of the jitter, and without it a clean 202.77 Hz file reads 185. A stamp before the
     start of its block starts a new block, and a row with no stamp counts as a row. */
  function _accBlockRate(rows, onDevice) {
    var rates = [],
      floorMs = onDevice ? 0 : 500,
      dt = [],
      n = [],
      t0 = null,
      prev = -1;
    var close = function () {
      var per = dt.map(function (d, k) {
        return d / n[k];
      });
      var lim = (onDevice ? 1.5 : 2) * median(per),
        count = 0,
        sum = 0;
      for (var k = 0; k < dt.length; k++) {
        if (dt[k] < 0 ? -dt[k] > floorMs : lim > 0 && dt[k] > floorMs && dt[k] / n[k] > lim) continue;
        count += n[k];
        sum += dt[k];
      }
      if (sum > 0) rates.push((count * 1000) / sum);
    };
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i].tsMs;
      if (!Number.isFinite(t)) continue;
      if (t0 != null && t >= t0) {
        dt.push(t - rows[prev].tsMs);
        n.push(i - prev);
        prev = i;
        if (t - t0 < 10000) continue;
        close();
      }
      t0 = t;
      prev = i;
      dt = [];
      n = [];
    }
    if (rates.length < 5) return null;
    return median(rates);
  }

  function parseDeviceACC(text, opts) {
    var lines = String(text == null ? '' : text).split(/\r?\n/),
      out = [],
      ns0 = null;
    /* ∅ THE AXES BY HEADER NAME, AND A BLANK ONE IS A DROP — NEVER THE COLUMN BESIDE IT. This loop
       used to collect every FINITE field of the row and read the last three as X, Y, Z. The
       collection COMPACTS, so a row whose Z cell is blank handed back the three fields before it, and
       on the shipped layout (`Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]`) that puts
       the device NS COUNTER into X: a ~6e17 value published as milli-g, with Y and Z each one axis
       out of place, and no counter anywhere saying a cell was missing. A named column cannot slide,
       and a row the named cells refuse is counted as the drop it is.
         short  the row cannot hold the three axis columns at all
         axis   the cells are there and at least one carries no number
       The headerless file keeps the trailing-three read — it offers nothing else — but it reads the
       RAW cells in place, so a blank there is also a drop rather than a shift. */
    var axCols = null,
      sawAccHeader = false,
      rowsDropped = { short: 0, axis: 0, total: 0 };
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) continue;
      var p = t.split(/[;\t,]/);
      if (!sawAccHeader) {
        sawAccHeader = true;
        var cnd = { x: -1, y: -1, z: -1 };
        for (var hk = 0; hk < p.length; hk++) {
          var hh = String(p[hk] == null ? '' : p[hk])
            .trim()
            .toLowerCase();
          if (cnd.x < 0 && /^x\b/.test(hh)) cnd.x = hk;
          else if (cnd.y < 0 && /^y\b/.test(hh)) cnd.y = hk;
          else if (cnd.z < 0 && /^z\b/.test(hh)) cnd.z = hk;
        }
        if (cnd.x >= 0 && cnd.y >= 0 && cnd.z >= 0) {
          axCols = cnd;
          continue; // the header line is not data
        }
      }
      var ax, ay, az;
      if (axCols) {
        if (p.length <= axCols.x || p.length <= axCols.y || p.length <= axCols.z) {
          rowsDropped.short++;
          rowsDropped.total++;
          continue;
        }
        ax = parseFloat(p[axCols.x]);
        ay = parseFloat(p[axCols.y]);
        az = parseFloat(p[axCols.z]);
      } else {
        if (p.length < 3) {
          rowsDropped.short++;
          rowsDropped.total++;
          continue;
        }
        ax = parseFloat(p[p.length - 3]);
        ay = parseFloat(p[p.length - 2]);
        az = parseFloat(p[p.length - 1]);
      }
      if (!(Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az))) {
        rowsDropped.axis++;
        rowsDropped.total++;
        continue;
      }
      // Column 1 is `sensor timestamp [ns]` (ns since 2000-01-01) on EVERY PSL stream variant —
      // verified across 104 real Polar Sensor Logger ACC files and both of our own capture-host
      // layouts (the transitional 6-col one that carried `timestamp [ms]`, and the current 5-col).
      // BigInt is required: these values (~6e17) exceed Number.MAX_SAFE_INTEGER. A file without the
      // column throws here and falls back to the phone stamp below.
      // NOTE the /^\d+$/ guard: BigInt('') is 0n, NOT a throw. Without it a blank ns column makes
      // every row relNs=0, collapsing the whole file onto a single timestamp (fs then falls to the
      // default 4 Hz). Only an all-digit field is a device stamp; anything else falls back to phone.
      var relNs = NaN,
        nsRaw = String(p[1] == null ? '' : p[1]).trim();
      if (/^\d+$/.test(nsRaw)) {
        try {
          var bn = BigInt(nsRaw);
          if (ns0 === null) ns0 = bn;
          relNs = Number(bn - ns0);
        } catch {}
      }
      var ts = parseTimestamp(p[0]);
      out.push({ tsMs: ts && ts.tMs != null ? ts.tMs : null, relNs: relNs, x: ax, y: ay, z: az });
    }
    /* The counter travels even where the stream does not: a file this floor refuses may be refused
       BECAUSE its rows dropped, and a caller that reads `acc: null` with no count cannot tell a short
       file from a damaged one. */
    if (out.length < 30) return { acc: null, accFs: null, rowsDropped: rowsDropped };
    // ── Per-sample time comes from the DEVICE clock, anchored ONCE on the phone stamp ──────────────
    // The phone column is a host ARRIVAL stamp: decode_frame back-times each BLE frame from its own
    // notification arrival, and arrival jitters (bursty delivery) while the device clock does not. So
    // the phone column steps BACKWARDS at ~0.5-0.8 % of rows, always at a frame boundary (measured on
    // 2.4 M real rows, 2026-07-18: device column 0 backward steps, phone column 274/60 000, worst
    // 175 ms). Anchoring absolute time once on the phone stamp and spacing samples by the device
    // clock keeps the Clock-Contract floating wall-clock while removing the arrival jitter — the same
    // device-clock-preferred rule MotionDex/PpgDex already apply via relSecOf(). Falls back to the
    // per-row phone stamp when the ns column is absent or sparse.
    /* ── `isFinite` IS THE WRONG READER FOR THIS FIELD, AND THIS FUNCTION WRITES THE VALUE IT ADMITS ──
       `tsMs` above is `null` for a row whose phone column refuses `parseTimestamp`, which is what §∅
       requires absence to be written as. The GLOBAL `isFinite` coerces its argument, so `isFinite(null)`
       reads TRUE and such a row passes this guard and the three below it. The consequences are a
       Clock-Contract matter: this row can become the absolute-time anchor for every sample, and it can
       enter `accAnchors` as `{ devMs, hostMs: null }`, which `DexClock.hostAxis` spends on the RATE.
       `Number.isFinite` rejects `null` and keeps a real `0`, and it is already the reader two blocks
       below, where #5562 fixed the rate median for the same reason.
       ⚠️ THIS IS NOT THE MECHANICAL SWEEP that row `2026-09-28-bare-isfinite-admits-the-null-that-
       absence-is-null-requires` recommends against. That sweep is wrong because a bare `isFinite` call
       site may legitimately receive a numeric string, and only the call site knows. Here the producer
       is eleven lines above and it is `parseTimestamp`, which returns a number or `null` and never a
       string, so no legitimate input changes behaviour at these four sites. `relNs` keeps the bare
       reader: it is written as `NaN` or as a `Number`, and both readers agree on those. */
    var anchor = -1;
    for (var a = 0; a < out.length; a++) {
      if (Number.isFinite(out[a].tsMs) && isFinite(out[a].relNs)) {
        anchor = a;
        break;
      }
    }
    /* ── A COUNTER THAT REBASES IS NOT ONE CLOCK, AND THIS PARSER HAD NO WAY TO NOTICE ──────────────
       The rebuild below anchors ONCE on a phone stamp and spaces every later sample by the device
       counter. That is right, and it is right only while the counter is ONE continuous clock. The ECG
       stream of the same recording gets a full seam walk (`ecgTimingResolve`: candidates, resyncs,
       offsets, `clockResyncs` carried to the export); its `_ACC` companion got none, so a mid-file
       rebase shifted every sample after it, silently, by the size of the step.

       ⚠️ A BIG DEVICE JUMP IS NOT A STEP. Across a DROPOUT the counter legitimately advances by the
       whole gap — the property #2477 relies on — so jump size alone cannot decide. The discriminator
       is the SIBLING COLUMN: device and phone advance together across a dropout and disagree only
       across a rebase. Measured over the 8 largest real `_ACC` files (2026-09-14):

           2026-08-25   device 137 507 ms · phone 137 553 ms          → dropout (46 ms apart)
           2026-09-05   device 172 113 ms · phone 163 555 ms          → dropout
           2026-08-26   device 241 497 524 545 ms · phone 56 503 ms   → STEP (7.65 years)

       That last is the H10's 2019-origin firmware default adopting real time mid-file. One real step
       across the sample, and the SAME NIGHT's ECG stream handles it correctly while the ACC did not.

       THIS REFUSES, IT DOES NOT REPAIR. Re-anchoring the ACC axis across a seam is the ECG path's job
       and a unit of its own; a tripwire that reds the day a stream first carries a step is what
       FOLLOWUPS-VI §1.1/§1.3 asks of a node that has none. So a stepped counter is treated exactly as
       the already-handled "absent or sparse" case — keep the per-row PHONE stamps, which jitter but
       stay continuous — and the step is REPORTED rather than absorbed. */
    var accClockSteps = 0,
      accMaxStepMs = 0,
      accLastStepIdx = 0;
    for (var s1 = 1; s1 < out.length; s1++) {
      var pr = out[s1 - 1],
        cu = out[s1];
      if (!(isFinite(pr.relNs) && isFinite(cu.relNs) && Number.isFinite(pr.tsMs) && Number.isFinite(cu.tsMs))) continue;
      var disagree = Math.abs((cu.relNs - pr.relNs) / 1e6 - (cu.tsMs - pr.tsMs));
      if (disagree > ECG_RESYNC_BOUND_MS) {
        accClockSteps++;
        accLastStepIdx = s1;
        if (disagree > accMaxStepMs) accMaxStepMs = disagree;
      }
    }
    /* ── THE MOTION STREAM'S OWN AXIS (owner instruction 2026-11-15) ────────────────────────────────
       "The accelerometer's independent timing and signal quality remain unestablished. acc should be
       treated like ecg waveform, not tied to heartbeat." Until this block the node measured
       `accClockSteps` and `accMaxStepMs` here and NO consumer read either one: on `b965ab0fc` the
       only occurrence of each name in `ecgdex-dsp.js`, `ecgdex-app.js` and `ecgdex-render.js` was the
       return statement at the end of this function. The signal-quality table answered "no own axis"
       on timing and on drift, because the node placed motion samples against the ECG start and
       scored them through the beat series.

       BOTH CLOCKS ARE IN HAND HERE AND NOWHERE LATER. The rebuild below OVERWRITES `tsMs` with
       device-spaced times, so an anchor list built after it carries the device counter in both
       members and reads `independent === false` on every file — the Clock Contract's first question
       ("is there a second clock at all") answered wrong by construction. So the anchors are taken
       here, from the raw phone column, before anything rewrites it.

       §7 governs the rest:
       · ONE DEVICE CLOCK PER AXIS. A step is a change of clock, so anchors come from at or after the
         LAST step and the earlier ones are counted in `anchorsDroppedPreStep`, never mixed in.
       · A RATE NEEDS ITS QUALIFICATION. `ppm` never travels without `anchors` and `spanMs`.
       · THREE ANCHORS OR REFUSE. `hostAxis` refuses below three and returns `{ ok, reason, n }`; the
         block then carries a null rate with that reason, never a 0.
       · THIS REPORTS, IT DOES NOT CORRECT. `applied` is false: the samples keep the axis the rebuild
         below gives them, and applying a motion rate correction is a decision of its own.
       · A REFUSED AXIS NAMES NO SOURCE. `timingSource` is computed from `independent`, which a
         refusal does not publish, so the field stays null with its reason rather than claiming the
         `device+host` arm by default.
       The list is STRIDED to at most 512 anchors with the final eligible row always included: a
       200 Hz night holds millions of rows, the running median is width 21, and a rate measured over
       the file's own span does not sharpen with more samples of the same two columns. The stride and
       the eligible count are published, so a reader sees what was sampled. */
    var ACC_AXIS_ANCHOR_CAP = 512;
    var accAnchorsEligible = 0,
      accAnchorsDroppedPreStep = 0,
      accLastEligible = -1;
    for (var q1 = 0; q1 < out.length; q1++) {
      if (!(Number.isFinite(out[q1].tsMs) && isFinite(out[q1].relNs))) continue;
      if (q1 < accLastStepIdx) {
        accAnchorsDroppedPreStep++;
        continue;
      }
      accAnchorsEligible++;
      accLastEligible = q1;
    }
    var accStride = Math.max(1, Math.ceil(accAnchorsEligible / ACC_AXIS_ANCHOR_CAP)),
      accAnchors = [],
      accAnchorsAbsent = 0,
      _accSeen = 0,
      _accLastPushed = -1;
    for (var q2 = 0; q2 < out.length; q2++) {
      if (q2 < accLastStepIdx) continue;
      if (!(Number.isFinite(out[q2].tsMs) && isFinite(out[q2].relNs))) {
        accAnchorsAbsent++; // HA-1: every post-step row is an anchor candidate before the stride
        continue;
      }
      if (_accSeen++ % accStride) continue;
      accAnchors.push({ devMs: out[q2].relNs / 1e6, hostMs: out[q2].tsMs });
      _accLastPushed = q2;
    }
    // The span is the measurement's qualification, so the last eligible row rides even when the
    // stride would skip it — a span short by one stride is a span this file did not have.
    if (accLastEligible >= 0 && _accLastPushed !== accLastEligible) accAnchors.push({ devMs: out[accLastEligible].relNs / 1e6, hostMs: out[accLastEligible].tsMs });
    var accAx =
      typeof DexClock !== 'undefined' && DexClock.hostAxis
        ? DexClock.hostAxis(accAnchors, {})
        : { ok: false, reason: 'clock-module-absent: this bundle carries no clock.js, so no host axis can be built', n: accAnchors.length };
    var _accDrawn = accAx.deviceDrawn === true;
    /* ── WHAT THE RATE IS WORTH AT THIS SPAN ───────────────────────────────────────────────────────
       §7: "a consumer reading `.ppm` quotes a rate and needs a baseline". TWO DIFFERENT NUMBERS
       ANSWER THAT QUESTION, AND THIS BLOCK KEEPS THEM APART UNDER TWO NAMES.

       `ppmUncertainty` is the clock module's own σ_y(τ) at the recording's own span, read from
       `hostAxis.stability` exactly as the three other cells of this file read it. The module returns
       it as null whenever it refuses the curve: on a host column that is the device counter rounded,
       and on an anchor set too short for three τ points. This cell publishes that null.

       `hostJitterPpm` is this block's own floor: the divergence of each anchor from the first,
       differenced between neighbours, median absolute, divided by the span. That is the host
       column's jitter at ONE sample interval, so it is a lower bound on σ_y and not a stand-in for
       it. Measured on a constructed 52 Hz stream with a planted +50 ppm host and 3 ms of host
       jitter: over 600 s σ_y reads 20.47 ppm and this floor reads 3.10 ppm, and over 60 s they read
       204.68 ppm and 30.48 ppm. The floor under-reads the module by about 6.6x in both, so a reader
       who meets it as "the uncertainty" spends a confidence the anchors do not carry. `spreadMs` is
       a third thing again: max minus min over the whole file, drift and jitter added together.
       `ecgdex-render.js` prints "± N ppm at this span" from `ppmUncertainty` alone. */
    var accJitPpm = null;
    if (accAnchors.length >= 3) {
      var _d0 = accAnchors[0],
        _dif = [];
      for (var u1 = 1; u1 < accAnchors.length; u1++) {
        var _pv = accAnchors[u1 - 1].hostMs - _d0.hostMs - (accAnchors[u1 - 1].devMs - _d0.devMs),
          _cv = accAnchors[u1].hostMs - _d0.hostMs - (accAnchors[u1].devMs - _d0.devMs);
        _dif.push(Math.abs(_cv - _pv));
      }
      var _jit = median(_dif),
        _spanMs = accAnchors[accAnchors.length - 1].devMs - accAnchors[0].devMs;
      if (_jit != null && _spanMs > 0) accJitPpm = +((1e6 * _jit) / _spanMs).toFixed(2);
    }
    /* The rate passes the same check as the axis block of the export. A drawn counter has no
       oscillator, so a rate against it is no rate, also when the host is a second clock. */
    var accRefusal = /** @type {any} */ (_ecgPubRate(accAx)).ppmReason;
    var accHasRate = accAx.ok === true && accAx.independent !== false && accRefusal === undefined;
    var accTiming = {
      ok: accAx.ok === true,
      reason:
        accAx.ok !== true
          ? accAx.reason || 'the host axis refused and named no reason'
          : accAx.independent === false
            ? 'no second clock on this input: the host column is this device\u2019s own counter rounded, so it measures no rate against it'
            : accRefusal !== undefined
              ? accRefusal
              : null,
      anchors: accAx.anchors != null ? accAx.anchors : accAnchors.length,
      anchorsEligible: accAnchorsEligible,
      anchorStride: accStride,
      anchorsDroppedPreStep: accAnchorsDroppedPreStep,
      spanMs: accAx.spanMs != null ? accAx.spanMs : null,
      /* THE FIRST QUESTION IS WHETHER THERE IS A SECOND CLOCK, AND A ~0 ppm IS NOT THE ANSWER (§7).
         Measured on the constructed stream whose phone column is the device counter rounded to the
         millisecond: `hostAxis` answers ok with `independent: false` and a rate of 0.13 ppm. That
         number is arithmetic on one clock, so this block publishes NO rate for it and names the
         reason. The ECG channel's cell shows the rate with `independent` beside it; this one refuses
         it, because a reader who meets a number spends it. */
      ppm: accHasRate && accAx.ppm != null ? accAx.ppm : null,
      /* THE UNCERTAINTY FOLLOWS THE VALUE IT QUALIFIES. `ppm` above is null when this input carries
         no second clock, so a figure here would put an error bar beside a number the same cell
         refused to publish, and the render would append it to a refusal. Gated on the same
         conditions as `ppm`, and READ from the module rather than recomputed. */
      ppmUncertainty: accHasRate && accAx.stability && accAx.stability.ppmUncertainty != null ? accAx.stability.ppmUncertainty : null,
      /* The τ0 floor, under its own name, and gated exactly as the two figures above are. On a host
         column that is the device counter copied the divergence is identically zero, so an ungated
         floor publishes 0.00 ppm — the most confident number this cell can print, standing for the
         one thing it must never say. A column that is not a clock gets no floor either. */
      hostJitterPpm: accHasRate ? accJitPpm : null,
      spreadMs: accAx.spreadMs != null ? accAx.spreadMs : null,
      independent: accAx.independent != null ? accAx.independent : null,
      deviceDrawn: accAx.deviceDrawn != null ? accAx.deviceDrawn : null,
      drawnShare: accAx.drawnShare != null ? accAx.drawnShare : null,
      // The second share of the spine, on a drawn counter only, as in the axis block of the export.
      drawnGridShare: _accDrawn && accAx.drawnGridShare != null ? accAx.drawnGridShare : undefined,
      resyncs: accClockSteps,
      maxStepMs: accClockSteps ? Math.round(accMaxStepMs) : null,
      nAnchorsAbsent: accAnchorsAbsent > 0 ? accAnchorsAbsent : undefined,
      nDeviceRepeats: accAx.nDeviceRepeats > 0 ? accAx.nDeviceRepeats : undefined,
      nDeviceContradictions: accAx.nDeviceContradictions > 0 ? accAx.nDeviceContradictions : undefined,
      applied: false,
      timingSource: accAx.independent == null ? null : accAx.independent === false ? (_accDrawn ? 'none' : 'device') : _accDrawn ? 'host' : 'device+host',
      timingSourceReason: accAx.independent == null ? 'no host axis resolved on this stream, so no timing source can be named' : null
    };
    var allOnDevice = false;
    if (anchor >= 0 && accClockSteps === 0) {
      var nNs = 0;
      for (var b = 0; b < out.length; b++) if (isFinite(out[b].relNs)) nNs++;
      if (nNs > out.length * 0.9) {
        var tA = out[anchor].tsMs,
          rA = out[anchor].relNs;
        for (var c = 0; c < out.length; c++) {
          if (isFinite(out[c].relNs)) out[c].tsMs = tA + (out[c].relNs - rA) / 1e6;
        }
        // One row that keeps its host stamp puts host jitter between two device stamps.
        allOnDevice = nNs === out.length;
      }
    }
    /* ∅ F2 — A RATE NOTHING MEASURED IS NOT A RATE. The 4 below is a shape default, so the loops
       have a number; `accFsSource` says whether anything measured it. An assumed rate and a measured
       one are the same JS number, which is why the provenance travels BESIDE it — the same remedy
       `fsSource` already applies to the ECG rate in this file (ABSENCE-SURVEY bb7e618a8fd9). A
       consumer that spends the rate as a TIMEBASE reads this field and refuses; one that needs only a
       sample count does not. Measured over the corpus 2026-11-24: of 1958 `_ACC` files, 1410 measure
       the rate, 510 fall under the 120-sample floor and are refused already, 38 are empty, and NONE
       both clear the floor and lack stamps — so the refusal below drops no night in hand. */
    var fs = 4,
      accFsSource = 'assumed',
      ts2 = [];
    /* ∅ — `Number.isFinite`, never the global: `isFinite(null)` is TRUE, because the global coerces
       first and `Number(null)` is 0. A stamp-less row therefore entered this median as a measured
       ZERO. Where every row is stamp-less the median came out 0, which only looked harmless because
       `md > 0` then left the rate assumed; where SOME rows parse, each absent stamp pulled the median
       toward 0 and INFLATED the published rate. */
    for (var j = 0; j < out.length; j++) {
      if (Number.isFinite(out[j].tsMs)) ts2.push(out[j].tsMs);
    }
    if (ts2.length > 5) {
      var dt = [];
      for (var m = 1; m < ts2.length; m++) dt.push(ts2[m] - ts2[m - 1]);
      var md = median(dt);
      if (md > 0) {
        fs = Math.max(1, Math.min(200, Math.round(1000 / md)));
        accFsSource = 'ms-delta';
        /* THE RATE IS NOT ROUNDED (Tern #20220). Read as 25, a strap of 25.35 Hz put the end of a night
           into an earlier epoch. The median step alone cannot give the fraction: stamps in whole ms read
           39 ms, which is 25.64 Hz. So each block of 10 s gives its kept steps divided by their time, and
           the rate is the median of the blocks (`_accBlockRate`). */
        var blockFs = _accBlockRate(out, allOnDevice);
        if (blockFs != null) fs = Math.max(1, Math.min(500, blockFs));
      }
    }
    if (!Number.isFinite(out[0].tsMs)) {
      /* ∅ — per-sample time rebuilt FROM THE RATE, which is honest only when something measured the
         rate. A relative axis spaced by a MEASURED step is a documented design, and the caller re-bases
         it onto the ECG `t0Ms` (Clock Contract §2.6). The same loop over an ASSUMED 4 Hz manufactures a
         clock the file never carried, and it read exactly like the measured case
         (ABSENCE-SURVEY 8e7fbb47bd6f). So the synthesis now runs only on a measured rate and names the
         step it spent; an assumed rate leaves `tsMs` absent and states the reason. The old test used
         the global `isFinite`, which is TRUE for null, so this branch could not be reached at all by
         the stamp-less file it was written for. */
      if (accFsSource === 'assumed') {
        /** @type {any} */
        (out)._relBaseReason = 'acc-rate-assumed';
      } else {
        for (var q = 0; q < out.length; q++) out[q].tsMs = Math.round((q / fs) * 1000);
        /** @type {any} */
        (out)._relBase = true;
        /** @type {any} */
        (out)._relBaseSource = accFsSource;
      }
    }
    /* `accClockSteps` is the tripwire's whole product: 0 on every clean file, so a consumer that does
       not read it is unaffected, and non-zero says the device axis was NOT spent — the samples carry
       host arrival times instead. `accAxis` names which axis the caller is actually holding, because
       "device" and "host" here are the same numbers to look at and different things to trust. */
    /* §3.2 — the `…_ACCRUNS.txt` spans ride on the row array itself, the same idiom the seam list
       uses, so no consumer signature changes and a drop without a sidecar keeps today's bytes. */
    /* ── THE WAVEFORM FACTS OF THE MOTION STREAM, READ FROM THE SAMPLES ────────────────────────────
       Every figure below is computed from the ACC samples alone. None of them touches a beat, an
       epoch or the ECG start, which is what "treated like ecg waveform, not tied to heartbeat" asks
       for: the ECG channel reports a rail census and a flat-run share of its own, and this is the
       motion stream's own pair, on the same two facts.

       · THE GRAVITY ORACLE REPORTS, IT DOES NOT RESCALE. A unit tag is a claim and gravity is a
         measurement, so the median vector magnitude says which unit the file is ACTUALLY in. This is
         MotionDex's `inferAccUnit` rule, applied here because ECGDex's `_ACC` path reads no unit
         header at all and therefore has no declared unit to disagree with. Silently rescaling would
         replace a missing declaration with a guess, which is the fabrication the suite exists to
         prevent — so a magnitude outside every known band publishes a null unit with its reason.
       · THE RAIL IS A COUNT, NOT A SHARE, matching the ECG channel's cell for the same reason: the
         honest denominator for a share is the sample total, which this reshape does carry, so the
         count rides with `samples` beside it and the unit says what it counts. A file whose extreme
         value is reached by a single sample per axis holds NO rail, which is a measured third state
         and not a clean one (§∅).
       · A FLAT RUN IS MEASURED BY RUN LENGTH, never by value membership (§∅): a repeated triple is
         ordinary at rest for one sample and impossible for a second, so the threshold is one second
         of this file's own rate and it is published with the number.
       · THE SAMPLE TOTAL IS THE POPULATION, published so every share above can be re-derived. */
    var _accMagS = [],
      _accN = out.length,
      _accMagStride = Math.max(1, Math.ceil(_accN / 20000));
    for (var w1 = 0; w1 < _accN; w1 += _accMagStride) {
      var _r = out[w1];
      if (!(isFinite(_r.x) && isFinite(_r.y) && isFinite(_r.z))) continue;
      _accMagS.push(Math.sqrt(_r.x * _r.x + _r.y * _r.y + _r.z * _r.z));
    }
    var _accMag = median(_accMagS);
    var _accUnit = null;
    if (_accMag != null) {
      if (_accMag >= 0.5 && _accMag <= 1.8) _accUnit = 'g';
      else if (_accMag >= 500 && _accMag <= 1800) _accUnit = 'mg';
      else if (_accMag >= 5 && _accMag <= 18) _accUnit = 'm/s2';
    }
    /* ── THERE IS NO RAIL CENSUS HERE, AND THREE MEASUREMENTS SAY WHY ───────────────────────────
       A rail is the CONVERTER running out of range, so it is defined by the device's full-scale.
       No declared range for the motion stream reaches this node: the `_ACC` parser reads no unit
       header and no scale. The file's own extreme cannot stand in for one, and the three readings
       below each killed a version of this census that tried.
       1 · BY VALUE MEMBERSHIP. Counting every sample equal to an axis extreme read 4334 of 31200
           samples, 14 %, "at the rail" on a constructed 52 Hz sine with no clipping at all. A
           quantised peak touches its extreme and leaves, so the count was mostly peaks (∅ forbids
           a value-keyed detector for exactly this reason).
       2 · BY RUN LENGTH, WHICH IS THE RULE ∅ PRESCRIBES. Holds of three or more samples at an
           extreme still read 3003 of 31200 on the same clean stream, because a resting
           accelerometer wobbles over a narrow quantised range and sits at both ends of it.
       3 · AND THE READING THAT CLOSES IT. The same constructed motion gives a DIFFERENT hold count
           written in g and written in mg, and on a stream whose z axis is constant it reads 10000
           of 10000 samples held at an extreme. The device and the motion are identical in each
           case; only the written precision and the axis's own variation changed.
       So the hold count is a fact about the decimals in the file and about how still the subject
       was, and no threshold on it becomes a fact about the converter. A figure that reads 100 % on
       a clean record is worse than absent, because a reader takes it for a railed record. The cell
       publishes no value and names the missing INPUT, and this node carries no hold figures at all
       until a declared full-scale range reaches it. */
    // Flat runs: consecutive identical triples, counted by LENGTH against this file's own rate.
    var _accFlatMin = Math.max(2, Math.round(fs)),
      _accFlatN = 0,
      _accRun = 1;
    for (var w4 = 1; w4 <= _accN; w4++) {
      var _same = w4 < _accN && out[w4].x === out[w4 - 1].x && out[w4].y === out[w4 - 1].y && out[w4].z === out[w4 - 1].z;
      if (_same) {
        _accRun++;
        continue;
      }
      if (_accRun >= _accFlatMin) _accFlatN += _accRun;
      _accRun = 1;
    }
    /* ROUND THE PUBLISHED MAGNITUDE, because 13 decimals of a MEDIAN of quantised integers is false
       precision: the stream's own samples are whole mg or 3-decimal g, so the extra digits describe
       the median of a finite list and nothing about the sensor. Rounded to 2 decimals, which still
       separates the two unit bands by three orders of magnitude. The unit decision reads `_accMag`
       itself and is untouched. */
    var accQuality = {
      samples: _accN,
      magMedian: _accMag == null ? null : +_accMag.toFixed(2),
      magUnit: _accUnit,
      magUnitReason:
        _accUnit != null
          ? null
          : _accMag == null
            ? 'no finite triple in this stream, so gravity could not be read'
            : 'the median vector magnitude sits in no known unit band, so this stream carries no inferred unit',
      magSampled: _accMagS.length,
      magStride: _accMagStride,
      /* The one figure of this block that is a REFUSAL rather than a measurement. The reason names
         the missing input, and the comment above the census that is not here carries the three
         readings that rule a file-local definition out. */
      railSamples: null,
      railReason:
        'no-rail: a rail is the converter\u2019s full-scale limit, and no declared range for this stream reaches this node; the file\u2019s own extreme is not one, because a resting accelerometer holds at both ends of its quantised range',
      flatSamples: _accFlatN,
      flatPct: _accN > 0 ? +((100 * _accFlatN) / _accN).toFixed(2) : null,
      flatMinSamples: _accFlatMin,
      flatWindowSec: 1
    };
    var _accRuns = parseAccRunsTimed(opts && opts.runsText);
    /* §∅ — A SIDECAR THAT FOUND NO RUN IS A MEASUREMENT, AND ITS ABSENCE IS NOT. `_blankSpans`
       alone cannot carry that difference: a stream the box cleared and a stream the box never read
       both arrive here as no spans at all. `_runsSidecar` is present exactly when a sidecar parsed,
       so a consumer reads validity UNKNOWN from its absence rather than reading a clean stream. This
       is MotionDex's form of the same field, and `parseECG` above carries `runsSidecar` for the same
       reason. A PRESENT, EMPTY sidecar is neither of those states: it answers the named refusal of
       the ruling of 2026-11-26, and the reason below carries it, so the absence is attributed here
       rather than borrowed from the stream that was never paired. */
    if (_accRuns && _accRuns.err) {
      /** @type {any} */ (out)._runsSidecarReason =
        'run sidecar present and empty (' + _accRuns.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    } else if (_accRuns) {
      /** @type {any} */ (out)._runsSidecar = _accRuns;
      if (_accRuns.spans.length) /** @type {any} */ (out)._blankSpans = _accRuns.spans;
      else if (_accRuns.malformed) /** @type {any} */ (out)._runsSidecarReason = 'the reader ran and placed no row: ' + _accRuns.malformed + ' malformed row(s)';
    }
    /* §3.2's idiom: the blocks ride on the row array itself, so every path that already carries
       `deviceACC` — the app's module global, `planCompanionGraft`, the `analyze` reshape — carries
       the motion stream's own timing and waveform facts with it and no signature changes. The two
       fields are ALSO returned below, because a test reads the parser's own result. */
    /* ∅ — the rate's provenance rides on the STREAM, next to `_accTiming` and `_relBase`, because
       every holder of the samples holds it: the app keeps the array across a companion graft, and a
       parallel scalar on the REC would be a second source of truth that drifts on the first graft.
       The sibling field in this function's return object is the same local, for a caller that reads
       the return rather than the stream; only this one survives `planCompanionGraft`. */
    /** @type {any} */ (out)._accFsSource = accFsSource;
    /** @type {any} */ (out)._accTiming = accTiming;
    /** @type {any} */ (out)._accQuality = accQuality;
    /* On the STREAM as well as in the return, the reason the three fields above state: the app keeps
       the array across a companion graft and the return object does not survive it. */
    /** @type {any} */ (out).rowsDropped = rowsDropped;
    return {
      acc: out,
      accFs: fs,
      rowsDropped: rowsDropped,
      accFsSource: accFsSource,
      accClockSteps: accClockSteps,
      accMaxStepMs: accClockSteps ? Math.round(accMaxStepMs) : null,
      accAxis: accClockSteps ? 'host' : 'device',
      accTiming: accTiming,
      accQuality: accQuality
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PHASE-9 SIGNAL-ADAPTER — namespaced node surface (ECGDex.compute)
  //  (SIGNAL-ADAPTER-PHASE9-REMAINING-NODES, node 3 of 4 — the ECGDex leg.)
  //  Shared node-export builder: ONE event source (analyze→gangliorEvents→r.events)
  //  feeds BOTH the app's exportGanglior() and the headless compute(). DOM-free and
  //  self-contained — kernel/provenance arrive via opts (never reached off window
  //  here, CONTRIBUTING.md §6 / brief §1B). ECG is SINGLE-CHANNEL, so the canonical
  //  ecg SignalFrame uses the STANDARD {samples:Float32Array, fs, t0Ms} shape
  //  signal-spec.ecg declares — NOT PpgDex's packed multi-channel `samples` object
  //  (PPGDEX-FOLLOWUPS §8); compute() reads samples+fs straight off the frame.
  // ════════════════════════════════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════════════════
  //  MEASUREMENT BLOCKS — the SECOND emitter of the roadmap §1 `measurement` block (roadmap §12, ECGDex
  //  row; OxyDex is the first, `oxyBuildMeasurementBlocks`). Same discipline, one recording instead of
  //  one night element: three headline metrics, one block each, keyed by the ECG registry id (`hr` ·
  //  `rmssd` · `sdnn`), values = the WHOLE-RECORD numbers the rich export already publishes as
  //  hrv.time.wholeRecordHR/RMSSD/SDNN and the Integrator already reads as its consensus axis (R8) — the
  //  block adds LINEAGE, never a second computation, so numerical invariance is by construction. The
  //  epoch-median DISPLAY values (hrv.time.hr/rmssd/sdnn) are deliberately NOT blocks: two numbers under
  //  one metric id would be the "one name, two populations" defect with lineage attached.
  //
  //  basis: all three are 'derived' (LEXICON §4b) — a statistic over a beat train that a detector
  //  produced and Malik-corrected, not a reading off the sampled signal; the `measured` basis is for
  //  numbers read straight off samples (OxyDex's meanSpo2). Not the evidence ladder.
  //
  //  window: [t0Ms, endEpochMs] — the recording's CLOCK span (the parser's last stamped row), not the
  //  active-seconds duration; when the parsed end is absent (a `{int16,fs}` rec with no stamps) the beat
  //  span stands in and is named. clockDomain stays 'device': a host-disciplined night still expresses
  //  its axis in the device's counter (hostAxis interpolates onto it, §7), and its measured `spreadMs`
  //  is the one thing this emitter can publish that OxyDex cannot — the H10 has a second clock.
  //
  //  evidence: `inputHash` is the export's `recording.contentId` (SignalFrame content address of the NN
  //  train + t0Ms). No acquisition envelope joins the ECG path today — the capture-host envelope keys on
  //  the O2Ring .dat session_id — so `envelopeRef` is null WITH that reason, never a fabricated ref.
  //  code identity: `opts.code` ONLY. This DSP is BORN-CLEAN (the purity gate holds it DOM-free, unlike
  //  OxyDex's allow-listed file), so it never reads the bundle's <html data-manifest-hash> stamp itself —
  //  `hostCode` in signal-orchestrate.js (Data Unifier, OverDex) and the regen tool pass it in. ECGDex.html
  //  passes nothing: it drops these blocks. A caller that passes nothing gets `code: null` + the reason.
  // ═══════════════════════════════════════════════════════════════════════════
  function ecgBuildMeasurementBlocks(r, opts) {
    opts = opts || {};
    if (!r || typeof r !== 'object') return null;
    var t0 = r.t0Ms != null && isFinite(r.t0Ms) ? r.t0Ms : null;
    var tEnd = r.endEpochMs != null && isFinite(r.endEpochMs) ? r.endEpochMs : null;
    var windowNote = null;
    if (tEnd == null && t0 != null && r.spanMin != null && isFinite(r.spanMin) && r.spanMin > 0) {
      tEnd = t0 + Math.round(r.spanMin * 60000);
      windowNote = 'no parsed clock end on this input — endTMs is t0Ms + the beat-train span';
    }
    if (t0 == null || tEnd == null || tEnd <= t0) return null; // no placeable window → no block (never fabricate one)
    var code = opts.code && typeof opts.code === 'object' ? { manifestHash: opts.code.manifestHash, computeHash: opts.code.computeHash } : null;
    var contentId = opts.contentId != null ? opts.contentId : null;
    var acq = r.acquisitionEvidence || null;
    var envelopeRef = acq && acq.session_id ? String(acq.session_id) : null;
    var evidence = { envelopeRef: envelopeRef, inputHash: contentId };
    if (envelopeRef == null)
      evidence.envelopeReason = acq
        ? 'acquisition envelope attached without a session_id'
        : 'no acquisition envelope joins the ECG path — the capture-host envelope keys on the O2Ring .dat session_id; the H10 stream carries none';
    if (evidence.inputHash == null) evidence.inputReason = 'contentId unavailable (SignalFrame not co-loaded, or no NN train)';
    var ha = r.hostAxis && r.hostAxis.ok ? r.hostAxis : null;
    var window = {
      startTMs: t0,
      endTMs: tEnd,
      clockDomain: 'device',
      timingSource: ha && ha.timingSource ? ha.timingSource : 'device',
      spreadMs: ha && ha.spreadMs != null && isFinite(ha.spreadMs) ? ha.spreadMs : null
    };
    if (window.spreadMs == null)
      window.spreadReason = ha
        ? 'host axis present but published no spread'
        : 'single device clock — no host stamp column on this input (phone export or parsed rec), nothing to measure spread against';
    if (windowNote) window.windowReason = windowNote;
    var quality = {
      n: r.nBeats != null ? r.nBeats : null,
      durationMin: r.spanMin != null ? r.spanMin : null,
      analyzablePct: r.analyzablePct != null ? r.analyzablePct : null,
      coveragePct: r.coveragePct != null ? r.coveragePct : null
    };
    var mk = function (metricId, value, qualityOverride) {
      if (value == null || typeof value !== 'number' || !isFinite(value)) return null; // unmeasured ⇒ no block
      var b = {
        metricId: metricId,
        value: value,
        window: window,
        sourceChannel: 'H10:ecg',
        code: code,
        evidence: evidence,
        basis: 'derived',
        quality: qualityOverride || quality,
        uncertainty: null,
        uncertaintyReason: 'not estimated — this node carries no uncertainty model for whole-record HRV summaries (the firmware cross-check in `validation` is a comparison, not an interval)'
      };
      if (code == null)
        b.codeReason = 'no bundle identity: the caller passed no opts.code — a built page gives its data-manifest-hash and data-compute-hash, and the regen tool gives those of the shipped bundle';
      return b;
    };
    /* ∅ THE ECTOPY FIGURES REACH A GOLDEN. They were computed, rendered, and selected into NOTHING
       — `morph` rides through the reshape and stopped here, so `pvcBurden`/`ectopyBurden` appeared in
       no fixture and no regeneration of them could ever move. That is not a cosmetic gap: the
       artifact-gate defect fixed in #3002 made the owner's own night report 2,767 PVCs and 42
       ventricular runs from a strap lying off the body, and NOTHING in CI could have reddened,
       before the defect or after the fix (residue `2026-09-24-the-corpus-cannot-falsify-a-refusal-fix`).

       The metricIds are the REGISTERED ones, not invented: `ectopy` is the registry's burden metric
       (label "Ectopy", `measured`, and its alias table already resolves "pvc burden" → `ectopy`),
       and `pvc` is the count in beats. A `pvcBurden` metricId would be a fabricated metric identity,
       which is the §🎫 failure this node has paid for before.

       THE BURDEN'S DENOMINATOR IS NOT THE HRV ONE. `quality.n` above is `nBeats`, the beats that
       survived confidence-dropping for HRV; a burden is rated over `beatsAssessed`, the beats the
       CLASSIFIER could judge. Publishing the HRV count beside a burden would misstate its basis —
       the exact error #3002 exists to end — so these blocks carry their own. */
    var _m = r.morph || {};
    var _burdenQuality =
      _m.beatsAssessed != null
        ? {
            n: _m.beatsAssessed,
            durationMin: quality.durationMin,
            analyzablePct: quality.analyzablePct,
            coveragePct: quality.coveragePct,
            unassessedBeats: _m.beatsUnassessed != null ? _m.beatsUnassessed : null,
            artifactMaskedBeats: _m.beatsArtifactMasked != null ? _m.beatsArtifactMasked : null,
            /* THE READER THE MARKS NEVER REACHED. `beatConfidence` states its own calibration and
               carries a sentence for the absence, and `artifactGate` published three marks that no
               render, app, fusion or gate read (row
               `2026-11-16-the-ecgdex-artifactgate-marks-reach-no-reader`, board #6894). An absent
               count with no reason beside it is the silent absence `_sqCell` exists to forbid, so
               the sentence travels with the count into the view a reader meets. */
            artifactMaskedBeatsReason: _m.beatsArtifactMaskedReason != null ? _m.beatsArtifactMaskedReason : null
          }
        : null;
    var out = {};
    var blocks = [
      ['hr', r.hr, null],
      ['rmssd', r.rmssd, null],
      ['sdnn', r.sdnn, null],
      ['ectopy', _m.ectopyBurden, _burdenQuality],
      ['pvc', _m.nPVC, _burdenQuality]
    ];
    var any = false;
    for (var i = 0; i < blocks.length; i++) {
      var b = mk(blocks[i][0], blocks[i][1], blocks[i][2]);
      if (b) {
        out[blocks[i][0]] = b;
        any = true;
      }
    }
    return any ? out : null;
  }

  /* ── A RATE OVER A DRAWN COUNTER IS AN ABSENCE, NOT A NUMBER (§∅; PpgDex #4306, MotionDex #4308) ──
     Row `2026-11-03-the-shared-timing-block-quotes-a-rate-over-a-drawn-axis`, ECGDex's half. This is
     the node that SPENDS `ppm` — it divides `fs` by it — and the fs block above argues that case.
     Nothing here touches the correction: `applied` still says whether one rode, and on a drawn axis
     the host is the only clock there is, so placing the samples on it stays right. What this
     withholds is the QUOTE. A `ppm` published beside `deviceDrawn: true` reads as a crystal figure,
     and no crystal sits behind a column written as `sample_index × an assumed rate`.
     THE CONTROL IS THE SIBLING FIELD. `stability` is already null on a drawn axis in the rec-level
     block above, because `clock.js` refuses a σ_y(τ) curve over an assumed rate. A ppm is the same
     claim one derivative down: the divergence of a host clock from a counter with no oscillator.
     WHY NODE-LOCAL AND NOT A GUARD IN `timingBlock`. `clock.js:623-640` records the measurement:
     gating on `deviceDrawn` in the shared path "was tried and reverted", because a synthetic fixture
     legitimately uses a uniform device axis and is by construction indistinguishable from a
     fabricated one — it red 11 assertions including this node's own planted-drift recovery. So each
     node adopts the discipline at its own publication boundary, which is what PpgDex and MotionDex
     did. The shared builder needs no edit: it reads `ppm` off the object handed to it, so the
     disciplined view reaches `recording.timing` through the spine unchanged.
     THE REC-LEVEL BLOCK KEEPS THE MEASUREMENT. That object is what this node's own render and fs
     gate read; the figures reach the export under `drawnColumn`, a name no consumer can apply as a
     rate. A refused axis passes through untouched — its `ppm` is already absent, so a `drawnColumn`
     of two nulls would be an empty container standing in for an absence, the shape §∅ forbids. */
  function _ecgPubRate(ax) {
    var raw = { ppm: ax && ax.ppm != null ? ax.ppm : null, spanPpm: ax && ax.spanPpm != null ? ax.spanPpm : null };
    if (!(ax && ax.ok === true)) return raw;
    // TRI-STATE: an axis that published no verdict is UNMEASURED, and that cannot collapse into "it is a clock".
    var drawn = ax.deviceDrawn !== undefined ? ax.deviceDrawn : null;
    if (drawn === false) return raw;
    return {
      ppm: null,
      spanPpm: null,
      /* ONE VOCABULARY, NOT THREE. These are PpgDex's two sentences verbatim (`:1824`), and
         MotionDex publishes the same pair — a consumer keys on `drawn-column` across all three
         publishers. The spine's own measured sentence is NOT substituted in: it reaches the export
         through `timing.reason` and `drawnShare`, so nothing is lost and the tag stays stable. */
      ppmReason:
        drawn === true
          ? 'drawn-column — the device column is host-synthesised, so a rate against it describes a counter with no oscillator'
          : 'whether the device column is a clock is UNMEASURED, so no rate is published against it',
      drawnColumn: raw
    };
  }
  /* The publication view of the whole axis, for the handoff to the SHARED timing builder: the two
     quoted rate fields as published, every other field as it stands. `dex-export.js timingBlock`
     reads `ppm`/`spanPpm` off this object, so `recording.timing` inherits the discipline without a
     spine edit — and a measured axis hands over an identical copy. */
  function _ecgPubAxis(ax) {
    if (!ax) return ax;
    var out = /** @type {any} */ ({});
    for (var k in ax) if (Object.prototype.hasOwnProperty.call(ax, k)) out[k] = ax[k];
    var rate = /** @type {any} */ (_ecgPubRate(ax));
    out.ppm = rate.ppm;
    out.spanPpm = rate.spanPpm;
    if (rate.ppmReason !== undefined) out.ppmReason = rate.ppmReason;
    if (rate.drawnColumn !== undefined) out.drawnColumn = rate.drawnColumn;
    return out;
  }

  /* ══ THE SIGNAL-QUALITY TABLE — SIGNAL-QUALITY-TABLE-2026-11-14 §3/§3b, THE ECGDex PILOT ═════
     One row per INPUT CHANNEL, one cell per quality fact, plus a ledger of every sidecar the box can
     write for this node's streams. The point of the table is the honest cell: a reader sees which
     sensor facts were MEASURED, which were not, and why — before reading a single result card.

     ONE RULE GOVERNS EVERY CELL, and `tests/dex-tests.js` asserts it over the committed fixtures:
     a cell carries EITHER a finite value with `reason: null`, OR `value: null` with a named reason.
     Never both. So no cell can read `0` over a fact nobody measured (∅), which is the defect class
     the `_PPG.txt` in-band zeros taught this repo — and `_sqCell` makes the rule structural rather
     than a convention each new fact has to remember.

     RICH ONLY, beside `quality` (§4). `out.quality` is itself rich-gated, so the LIGHT Ganglior
     stream the app emits stays BYTE-IDENTICAL and only the one rich fixture moves. The node-local
     helper is deliberate (§5): a shared spine module would move `manifestHash` and `computeHash`
     on every carrier and put every corpus-backed fixture of those nodes into re-verification. */
  /* ── THE DRIFT PROFILE — §3d's night drift, its per-window strip, and every step with its instant ──
     WHY IT IS BUILT HERE and not read off `hostAxis`: the spine publishes SCALARS over the whole
     anchor set (`ppm`, `spanPpm`, `maxStepMs`, `rawMaxStepMs` and the ONE largest raw step), and a
     strip cannot be projected back out of them. The raw residual per anchor exists only inside
     `parseECG`, where the anchors do, so the walk happens at the one place that holds the input.
     ⚠️ THE REFERENCE IS NAMED, NEVER ASSUMED. §3d orders the references best first — a radio clock
     log, then host arrival stamps, then a device clock log, then another device in the same night.
     This node holds exactly one of them, the host arrival column, and it holds it only where that
     column is a second clock: `independent === false` means the capture app derived it from the
     device stamp, so there is NO reference and the night drift is `null` with `no-time-reference`,
     which §3d names as the one legal cause of that null. A ~0 ppm is not that answer.
     ⚠️ EVERY WINDOW APPEARS, including one with no anchor in it. A strip that silently drops an
     uncovered window draws a continuous drift over a stretch nothing measured (§∅). */
  function _ecgDriftProfile(anchors, ax, t0Ms, stepBoundMs, epochSec) {
    var epochMs = epochSec * 1000;
    var pts = [];
    /* A counter that went back gives no residual. Sorted by device time, its two stretches interleave,
       and each change of stretch then reads as a spike of the size of the step. */
    var counterRefused = !!(ax && ax.counterRefused);
    for (var i = 0; i < (anchors && !counterRefused ? anchors.length : 0); i++) {
      var d = anchors[i] ? Number(anchors[i].devMs) : NaN,
        h = anchors[i] ? Number(anchors[i].hostMs) : NaN;
      if (isFinite(d) && isFinite(h)) pts.push({ d: d, r: h - d });
    }
    pts.sort(function (x, y) {
      return x.d - y.d;
    });
    var n = pts.length;
    var okAxis = !!(ax && ax.ok === true);
    var indep = okAxis && ax.independent !== false;
    var refName = null,
      refReason = null;
    if (!okAxis) {
      refReason = 'no-time-reference: the host axis refused, so this recording holds no second clock to drift against — ' + ((ax && ax.reason) || 'no reason published');
    } else if (!indep) {
      refReason =
        'no-time-reference: the host column is the device stamp rounded (residual spread ' +
        (ax.spreadMs != null ? ax.spreadMs.toFixed(2) : '?') +
        ' ms), so it carries no timing the device column did not already have';
    } else {
      refName = 'host-arrival-stamps';
    }
    /* THE REFERENCES THIS NODE DOES NOT HOLD, listed rather than left out, so a reader sees that the
       second-best reference was used because the better ones are absent and not because nobody
       looked. The last one is the tri-device case, which belongs to the Combinator and not here. */
    var refAbsent = [
      { name: 'radio-clock-log', why: 'no radio clock log is written beside an ECG capture' },
      { name: 'device-clock-log', why: 'the H10 writes no clock log of its own' },
      { name: 'companion-device', why: 'a second device in the same night is a cross-node comparison, which this node cannot make alone' }
    ];
    var night = null;
    if (refName) {
      night = {
        ppm: ax.ppm != null && isFinite(ax.ppm) ? ax.ppm : null,
        spanPpm: ax.spanPpm != null && isFinite(ax.spanPpm) ? ax.spanPpm : null,
        spanMs: ax.spanMs != null ? ax.spanMs : null,
        anchors: n,
        /* σ_y at the recording's own span — §7 forbids a ppm that travels without the size of its own
           uncertainty, and this is the spine's own figure rather than a second estimate of it. */
        ppmUncertainty: ax.stability && ax.stability.ppmUncertainty != null ? ax.stability.ppmUncertainty : null,
        uncertaintyReason: ax.stability ? null : 'the spine published no stability curve for this axis'
      };
    }
    /* THE PER-WINDOW STRIP, from the RAW residual. The night figure rides a width-21 running median
       on purpose (one 470 ms host slip must not move the correction), and that smoother is wider than
       a single window's anchor count on a short recording — so smoothing inside a window would report
       the smoother. Each window's rate is the end-to-end raw residual over its own device span, and it
       carries the anchor count that produced it. */
    var windows = [];
    var lastDev = n ? pts[n - 1].d : 0;
    var nWin = n ? Math.floor(lastDev / epochMs) + 1 : 0;
    var buckets = /** @type {Array<Array<{ d: number, r: number }>>} */ ([]);
    for (var w = 0; w < nWin; w++) buckets.push([]);
    for (var q = 0; q < n; q++) {
      var bi = Math.floor(pts[q].d / epochMs);
      if (bi >= 0 && bi < nWin) buckets[bi].push(pts[q]);
    }
    for (var b = 0; b < nWin; b++) {
      var bp = buckets[b];
      var row = {
        tMin: +((b * epochMs) / 60000).toFixed(1),
        anchors: bp.length,
        ppm: /** @type {number|null} */ (null),
        reason: /** @type {string|null} */ (null),
        residFirstMs: /** @type {number|null} */ (null),
        residLastMs: /** @type {number|null} */ (null),
        residRangeMs: /** @type {number|null} */ (null)
      };
      if (!refName) {
        row.reason = refReason;
      } else if (bp.length < 3) {
        /* The spine's own floor, applied per window: it refuses a rate under three anchors, and a
           window is a smaller axis of the same kind. */
        row.reason = 'too-few-anchors in this window: ' + bp.length + ' of the 3 a rate needs';
      } else {
        var wSpan = bp[bp.length - 1].d - bp[0].d;
        row.residFirstMs = bp[0].r;
        row.residLastMs = bp[bp.length - 1].r;
        var lo = bp[0].r,
          hi = bp[0].r;
        for (var z = 1; z < bp.length; z++) {
          if (bp[z].r < lo) lo = bp[z].r;
          if (bp[z].r > hi) hi = bp[z].r;
        }
        row.residRangeMs = hi - lo;
        if (wSpan > 0) row.ppm = ((bp[bp.length - 1].r - bp[0].r) / wSpan) * 1e6;
        else row.reason = 'zero device span inside this window, so it carries no rate';
      }
      windows.push(row);
    }
    /* STEPS AND SPIKES, each with its instant. The bound is PRE-STATED by this node's fs gate
       (`ECG_AXIS_MAX_STEP_MS`), which was derived from the measured host-stamp wander and not from
       this recording — §🧾's rule that a threshold fitted to the data it judges decides nothing.
       A SPIKE is one anchor that departs and returns: both adjacent deltas exceed the bound and they
       oppose in sign. A STEP does not come back. The two need different remedies — a spike is one
       late arrival, a step is a clock event — so they are named apart rather than counted together. */
    var steps = [];
    for (var s = 1; s < n; s++) {
      var dlt = pts[s].r - pts[s - 1].r;
      if (!(Math.abs(dlt) > stepBoundMs)) continue;
      var nxt = s + 1 < n ? pts[s + 1].r - pts[s].r : null;
      var isSpike = nxt != null && Math.abs(nxt) > stepBoundMs && dlt * nxt < 0;
      steps.push({
        kind: isSpike ? 'spike' : 'step',
        atRelMs: pts[s].d,
        tMs: t0Ms != null && isFinite(t0Ms) ? t0Ms + pts[s].d : null,
        tMsReason: t0Ms != null && isFinite(t0Ms) ? null : 'this recording carries no parsed start stamp, so the instant has no wall-clock form',
        deltaMs: dlt,
        residMs: pts[s].r,
        prevResidMs: pts[s - 1].r
      });
      if (isSpike) s++; // the return leg of a spike is the same event, not a second one
    }
    return {
      epochSec: epochSec,
      reference: refName ? { name: refName, basis: 'the capture app’s own arrival stamp per row, measured against the device counter', tier: 'second of §3d’s four, the best this node holds' } : null,
      referenceReason: refReason,
      referencesAbsent: refAbsent,
      night: night,
      nightReason: night ? null : refReason,
      windows: windows,
      gridBasis: 'windows of ' + epochSec + ' s from the first sample; the HRV and staging epochs have the same length and open at `recording.epochGridStartMs`',
      coverage: { firstAnchorRelMs: n ? pts[0].d : null, lastAnchorRelMs: n ? pts[n - 1].d : null, anchors: n },
      /* §∅ — AN EMPTY LIST IS A MEASURED ZERO ONLY WHERE THE WALK RAN. Under two anchors there is no
         adjacent gap to examine, so the list is `null` with its reason and `stepsExamined` says how
         many gaps were actually read. An empty ARRAY beside `stepsExamined: 312` is the honest
         "none found"; an empty array beside nothing examined would be a claim. */
      steps: n >= 2 ? steps : null,
      stepsReason: n >= 2 ? null : counterRefused ? ax.reason : 'fewer than two host anchors, so no adjacent gap exists to examine for a step',
      stepsExamined: n >= 2 ? n - 1 : 0,
      stepBoundMs: stepBoundMs,
      stepBasis: 'pre-stated by this node’s fs gate from measured host-stamp wander, never fitted to this recording'
    };
  }
  var _SQ_EPOCH_SEC = 300;
  /* THE GENERIC HALF OF THIS TABLE LIVES IN `sq-table.js` (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4).
     The cell shape, the capture-origin reader and the sidecar-row state machine say nothing about
     ECG, so the second adopter reads them from the spine instead of from this node's files. The
     aliases are UNGUARDED on purpose: a bundle that drops the module throws at module evaluation,
     where a gate sees it, rather than disabling the table silently (CLAUDE.md §👥.3).
     WHAT STAYS HERE: `_ECG_SIDECAR_LEDGER` and `ecgSignalQuality`, because the channel set and the
     fact sources are facts about this node. */
  /* RESOLVED AT CALL TIME, never aliased at module evaluation. A module-level alias would oblige
     every realm that loads this DSP for an unrelated reason to carry the file: this DSP sits in
     thirty-odd analysis-tool vm realms that time R peaks and compute no quality fact at all. The
     accessor keeps the crash the §👥.3 rule asks for and moves it to the first real use, where
     the message names the absent file. A guarded alias would instead disable the table silently,
     which is the outcome that rule exists to prevent. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }
  function _sqLedgerRow(row, r, lanes) {
    return _sqSpine().sqLedgerRow(row, r, lanes);
  }

  /* ── THIS NODE'S SIDECAR LANES (§3b) ─────────────────────────────────────────────────────────────
     One resolver per companion this node actually reads. The resolver answers from THIS node's own
     record, which is why it lives here rather than in the spine: `runs`, `seams` and `deviceACC` are
     ECGDex's field names, and the next adopter reads different ones. Each returns one of the four
     states and the reason behind it; the spine holds the origin override that can still outrank a
     state, because that rule is the same for every node. */
  var _ECG_LANES = {
    ecgRuns: function (r, h) {
      var rs = r && r.runs;
      if (!rs || rs.reason === 'no-runs-sidecar')
        return h.vendor
          ? { state: 'not-applicable', reason: h.naWhy('_ECGRUNS.txt') }
          : {
              state: 'absent',
              reason: h.absentWhy('_ECGRUNS.txt', 'no blanking span is known — this is not a clean stream')
            };
      if (rs.reason) return { state: 'not-read', reason: 'the reader ran and placed no row: ' + rs.reason };
      return { state: 'read', reason: null };
    },
    ecgSeams: function (r, h) {
      var ss = r && r.seams;
      if (!ss || ss.reason === 'no-seam-sidecar')
        return h.vendor
          ? { state: 'not-applicable', reason: h.naWhy('_ECGSEAMS.txt') }
          : {
              state: 'absent',
              reason: h.absentWhy('_ECGSEAMS.txt', 'the seam count is unknown rather than zero')
            };
      if (ss.reason) return { state: 'not-read', reason: 'the reader ran and placed no row: ' + ss.reason };
      return { state: 'read', reason: null };
    },
    accRuns: function (r, h) {
      var acc = r && r.deviceACC;
      if (!acc || !acc.length)
        return {
          state: 'not-applicable',
          reason: 'this recording carries no motion companion, so no motion sidecar can apply to it'
        };
      if (acc._runsSidecarReason) return { state: 'not-read', reason: acc._runsSidecarReason };
      if (acc._runsSidecar) return { state: 'read', reason: null };
      if (h.vendor) return { state: 'not-applicable', reason: h.naWhy('_ACCRUNS.txt') };
      return {
        state: 'absent',
        reason: h.absentWhy('_ACCRUNS.txt', 'the held-value runs of the loaded motion companion are unknown')
      };
    }
  };
  function _ecgCaptureOrigin(name) {
    return _sqSpine().sqCaptureOrigin(name);
  }

  /* THE SIDECAR LEDGER'S ROWS (§3b). The NAMES are a projection of the registry in
     `tools/sidecar-census.mjs`, never a second declaration of the set: two declarations of one set
     drift apart (board #6195), so the `sidecar-census` gate reds when this list drops a name the
     registry carries. A browser bundle cannot import a `tools/*.mjs` file, which is why the
     projection exists at all — and why the parity check lives in the gate rather than here.

     `state` is the closed four of §3b: `read` · `absent` · `not-read` · `not-applicable`. A row with a
     fixed state below states a fact about THIS NODE's readers, which no recording can change; the
     three `lane` rows are computed per recording. ROWS WITH UNPLACED SIDECAR ROWS READ `not-read`:
     the state answers "did the fact reach the node", and for a reader that placed nothing the answer
     is no — the reason then names that the reader ran. That mapping keeps §3b's set at four states
     rather than inventing a fifth. */
  var _ECG_SIDECAR_LEDGER = [
    { key: 'ECGRUNS', file: '_ECGRUNS.txt', label: 'Signal gaps — ECG', lane: 'ecgRuns' },
    { key: 'ECGSEAMS', file: '_ECGSEAMS.txt', label: 'Clock jumps — ECG', lane: 'ecgSeams' },
    { key: 'ACCRUNS', file: '_ACCRUNS.txt', label: 'Signal gaps — motion', lane: 'accRuns' },
    {
      key: 'ACCSEAMS',
      file: '_ACCSEAMS.txt',
      label: 'Clock jumps — motion',
      state: 'not-read',
      reason: 'the box writes it beside the chest `_ACC.txt` and MotionDex reads it; this node has no motion-seam reader'
    },
    { key: 'HRSEAMS', file: '_HRSEAMS.txt', label: 'Clock jumps — heart rate', state: 'not-read', reason: 'this node reads the device `_HR.txt` rows and has no seam reader for them' },
    {
      key: 'PPISEAMS',
      file: '_PPISEAMS.txt',
      label: 'Clock jumps — beat intervals',
      state: 'not-read',
      reason: 'this node reads the device RR rows for the firmware cross-check and has no seam reader for them'
    },
    { key: 'PPGRUNS', file: '_PPGRUNS.txt', label: 'Signal gaps — optical', state: 'not-applicable', reason: 'an optical stream, which this node does not ingest' },
    { key: 'PPG2WRUNS', file: '_PPG2WRUNS.txt', label: 'Signal gaps — optical, 2nd stream', state: 'not-applicable', reason: 'an optical stream, which this node does not ingest' },
    { key: 'PPGSEAMS', file: '_PPGSEAMS.txt', label: 'Clock jumps — optical', state: 'not-applicable', reason: 'an optical stream, which this node does not ingest' },
    {
      key: 'ACCRAWRUNS',
      file: '_ACCRAWRUNS.txt',
      label: 'Signal gaps — motion, raw stream',
      state: 'not-applicable',
      reason: 'the optical device writes this raw motion stream, which this node does not ingest'
    },
    {
      key: 'RADIOCLOCK',
      file: '_RADIOCLOCK.csv',
      label: 'Radio clock log',
      state: 'not-read',
      reason: 'a parser stands in radio-clock.js, which 0 bundles inline and 0 node DSPs call (measured 2026-11-14), so no node reads this file'
    },
    { key: 'LINK', file: '_LINK.csv', label: 'Bluetooth link log', state: 'not-read', reason: 'one file per night, tied to no stream, and no node reads it' },
    { key: 'RTCLOG', file: '_RTCLOG.csv', label: 'Ring clock log', state: 'not-applicable', reason: 'the ring writes it, and this node ingests no ring stream' },
    { key: 'OXYFRAME', file: '_OXYFRAME.txt', label: 'Ring contact log', state: 'not-applicable', reason: 'the ring writes it, and this node ingests no ring stream' },
    /* THE REST OF THE REGISTERED SIDECARS. The set is `tools/sidecar-census.mjs` REGISTRY, held against
       this table by that gate's `nodeLedgerFindings`, so the table covers every spelling that registry
       declares rather than the ones this node happens to parse. The box derives further spellings by
       rule, one `…RUNS.txt` and one `…SEAMS.txt` per stream word, and the census absorbs those by suffix. A row the node does not read says which
       of the two it is: `not-read` means the box writes this file for a capture of this kind and this
       node has no reader for it, and `not-applicable` means another device's capture writes it. Both
       are facts; neither is a zero. */
    {
      key: 'CLOCK',
      file: '_CLOCK.csv',
      label: 'Host clock log',
      state: 'not-read',
      reason: 'a night journal of what disciplined the host clock, and this node reads the host stamps of its own stream instead'
    },
    {
      key: 'PMDARRIVAL',
      file: '_PMDARRIVAL.csv',
      label: 'Packet arrival log',
      state: 'not-read',
      reason: 'a per-session log of the host arrival stamp of every packet of the streams this node ingests, and no reader stands here'
    },
    {
      key: 'CLOCKSYNC',
      file: 'CLOCKSYNC.csv',
      label: 'Device clock sync log',
      state: 'not-read',
      reason: 'a per-device log of each clock-sync event and its skew, and no reader stands here'
    },
    {
      key: 'PMDNEG',
      file: 'PMDNEG.csv',
      label: 'Stream rate agreement log',
      state: 'not-read',
      reason: 'the per-stream record of the rate the device agreed to, which this node could hold against the rate it measures, and no reader stands here'
    },
    {
      key: 'STARTS',
      file: 'STARTS.csv',
      label: 'Daemon start log',
      state: 'not-read',
      reason: 'a night journal of each daemon start, which binds to no stream'
    },
    {
      key: 'WORN',
      file: 'WORN.csv',
      label: 'Wear state log',
      state: 'not-read',
      reason: 'a per-device journal of the wear state, which binds to no stream'
    },
    {
      key: 'WEDGEFIRE',
      file: 'WEDGEFIRE.csv',
      label: 'Device wedge log',
      state: 'not-read',
      reason: 'a journal of each device the box found wedged, which binds to no stream'
    },
    {
      key: 'ADAPTERHCI',
      file: 'ADAPTERHCI.csv',
      label: 'Radio health log',
      state: 'not-read',
      reason: 'a per-radio health report, which binds to no stream'
    },
    {
      key: 'OXYLIFE',
      file: 'OXYLIFE.csv',
      label: 'Ring lifecycle log',
      state: 'not-applicable',
      reason: 'the ring writes it, and this node ingests no ring stream'
    },
    {
      key: 'SESSIONDETECT',
      file: 'SESSIONDETECT.csv',
      label: 'CPAP session detector log',
      state: 'not-applicable',
      reason: 'the CPAP shadow runner writes it, and this node ingests no CPAP stream'
    },
    {
      key: 'AS11CLOCK',
      file: 'AS11CLOCK.csv',
      label: 'CPAP device clock log',
      state: 'not-applicable',
      reason: 'the CPAP clock discipline writes it, and this node ingests no CPAP stream'
    }
  ];

  /* The three computed rows. Each reads a state this node ALREADY carries — `r.runs` and `r.seams`
     from `analyze`, the motion sidecar off the ACC companion — so the ledger reports the node's own
     reading rather than a second opinion about the same files. */

  /* THE TABLE ITSELF. `ex` is the export under construction, read for the one fact that lives there
     rather than on `r`: the firmware cross-check, which is this node's only reference stream. */
  function ecgSignalQuality(r, ex) {
    r = r || {};
    /* The motion stream's own two blocks, read where they ride (§3.2's idiom). A recording with no
       motion companion has neither, and every acc cell below then states that rather than a 0. */
    var accT = r.deviceACC && r.deviceACC._accTiming ? r.deviceACC._accTiming : null,
      accQ = r.deviceACC && r.deviceACC._accQuality ? r.deviceACC._accQuality : null;
    var rail = r.ecgRail || null,
      terms = r.sqiTerms || null,
      ax = r.hostAxis || null,
      val = (ex && ex.validation) || null;
    /* §3: coverage is NEVER absent — zero coverage is a real value — and reduced coverage ANNOTATES
       (owner ruling 2026-09-17), so the gap count and the covered span travel beside the number. */
    var ecgCov = _sqCell(r.coveragePct, '% of the beat span covered', 'no coverage figure: the beat series carries no span to divide by', {
      gaps: r.nGaps != null ? r.nGaps : null,
      activeMin: r.activeMin != null ? r.activeMin : null,
      gapMin: r.gapMin != null ? r.gapMin : null,
      spanMin: r.spanMin != null ? r.spanMin : null,
      analyzablePct: r.analyzablePct != null ? r.analyzablePct : null
    });
    /* RAIL: the COUNT of samples at the file's own rail, not a share. §3 defines the fact as a share,
       and this reshape carries no sample total to divide by (`durSec` is ACTIVE data seconds, :3348,
       which is a different denominator) — so the honest cell is the number this node measured, with
       the unit saying what it counts. `absent: true` is the file having no rail at all, which is a
       measured third state and NOT a clean one (∅). */
    var ecgRail = _sqCell(
      rail && rail.absent ? null : rail ? rail.samples : null,
      'samples at the rail over the whole record',
      rail && rail.absent ? 'no-rail: this file holds no saturation rail, so no sample can sit at one' : 'no rail census ran on this recording',
      { absent: rail ? rail.absent : null, lo: rail ? rail.lo : null, hi: rail ? rail.hi : null, mirrorLo: rail ? rail.mirrorLo : null, mirrorHi: rail ? rail.mirrorHi : null }
    );
    var ecgFlat = _sqCell(terms ? terms.flatBadPct : null, '% of assessed beats inside a flat run', 'no per-beat run census ran on this recording', {
      n: terms ? terms.n : null,
      source: 'the per-beat flat-run term of this node’s own beat score'
    });
    var ecgSqi = _sqCell(r.meanSQI, 'mean per-beat score, 0 to 1', 'no beat score ran on this recording', {
      weights: '0.30·kSQI + 0.28·bSQI + 0.24·rrPlaus + 0.18·ampOK',
      terms: terms ? { n: terms.n, kSQI: terms.kSQI, bSQI: terms.bSQI, rrPlaus: terms.rrPlaus, ampOK: terms.ampOK } : null,
      cleanBeatPct: r.cleanBeatPct != null ? r.cleanBeatPct : null
    });
    /* TIMING: the cell's value is the RATE, because that is the one number a consumer spends. §7 of
       the Clock Contract forbids quoting `ppm` without its anchor count and span, so both ride in the
       cell, and `applied` says whether the correction actually reached `fs`. The resync count is a
       SEPARATE fact this node always measures (it detects its own steps), so it sits beside the
       value rather than under its reason. */
    // The same check as the axis block of the export, so the cell and the block never disagree.
    var ecgRefusal = /** @type {any} */ (_ecgPubRate(ax)).ppmReason;
    var ecgHasRate = !!(ax && ax.ok && ax.independent !== false && ecgRefusal === undefined);
    var ecgTiming = _sqCell(
      /* NO SECOND CLOCK MEANS NO RATE, AND THIS CELL PUBLISHED ONE ANYWAY. The gate is already in
         this file: the `fs` block one screen above refuses to divide `fs` when `independent === false`,
         because "the two columns are one clock and `ppm` measures the ROUNDING, not a crystal". The
         spine labels it (`inertReason`), the export forwards it (`hostAxis.reason`), and this cell
         showed the number instead — so the sentence that says the figure measures nothing is exactly
         the sentence a reader never saw, because a reason renders only when the value is absent.
         MEASURED 2026-11-16 over 15 real `Polar_H10_*_ECG` fragments of the phone-capture format:
         `independent` false on 15 of 15, `spreadMs` 0.9998 to 1.000 ms (median 0.99976 — one stamp
         quantum), `ok` true on 15 of 15, `inertReason` non-null on 15 of 15. So the cell published a
         rate on every one of them, and the refusal the producer had already computed reached no
         reader. The phone column of this capture format is the device counter rounded to the
         millisecond, which is why the residual spread IS the quantum.
         Those 15 are CORPUS and not repository files, so CI cannot re-run that census. The committed
         `synthetic_ecgdex_h10.txt` carries the same verdict (`independent` false, spread 0.92 ms),
         and the suite leg pins the behaviour there, where every rig can run it.
         WHY ONLY THE INDEPENDENCE ARM. The `fs` block has four refusals — independence, non-finite,
         a host clock step, and too short a span. The last two leave a real rate that is merely
         unresolved at this span, and the cell qualifies those in `_sqQualifier` with the anchor
         count, the span and `ppmUncertainty`. Independence is the one arm where there is no rate to
         qualify, because both columns came off one clock (Clock Contract §7: "First ask whether
         there IS a second clock — read `independent`, never a ~0 ppm").
         The AXIS is not refused, only the RATE: `timingSource` above still relabels this case to
         `'device'`, and the samples keep the device crystal, which is the honest axis. That split is
         the standing fleet remedy for an axis with no second clock, and it is what the motion cell
         below does too. No new string is minted here — the spine's own `inertReason` now renders.
         THE FIGURE IS NOT DESTROYED, only unquoted: `hostAxis.ppm` on the export still carries it,
         and this cell keeps the whole qualification beside the refusal (`anchors`, `spanMs`,
         `spreadMs`, `ppmUncertainty`), so a reader who wants the arithmetic has it and nobody meets
         it as a rate. PpgDex is the precedent, and it was settled by owner rule rather than taste
         (decision 2026-11-03): it publishes `ppm: null` on a drawn column, keeps both figures under
         `drawnColumn`, and leaves the `fs` correction alone — "this stops the QUOTE, not the
         correction". The two nodes gate on opposite sides of the same absence: PpgDex asks whether
         the DEVICE column is a clock, this asks whether the HOST column is one.
         SINCE 2027-01-01 THIS CELL ASKS BOTH (board #32929). On a drawn counter with a second clock,
         the axis block refused the rate and this cell still showed it. */
      ecgHasRate ? ax.ppm : null,
      'ppm of the device rate against the host axis',
      ax && ax.inertReason
        ? ax.inertReason
        : ax && ax.independent !== false && ecgRefusal !== undefined
          ? ecgRefusal
          : 'no second clock on this input: one device clock, nothing to measure a rate against',
      {
        independent: ax ? ax.independent : null,
        timingSource: ax && ax.timingSource ? ax.timingSource : r.hostAxis ? null : 'device',
        spreadMs: ax ? ax.spreadMs : null,
        anchors: ax ? ax.anchors : null,
        /* THE SPAN THE RATE WAS MEASURED OVER. §7 names the anchor count AND the span, and this cell
           published only the count, so every reader of this table got half the qualification. The
           figure is already on `hostAxis` (`spanMs`, forwarded from the spine since 2026-10-29);
           nothing here computes it. Measured 2026-11-15: the table printed `-6.67 ppm · from 16
           anchors` with no span anywhere in the cell. */
        spanMs: ax && ax.spanMs != null ? ax.spanMs : null,
        applied: ax ? ax.applied : null,
        /* σ_y AT THIS RECORDING'S OWN SPAN, beside the rate it qualifies. The cell published the
           anchor count and the span and left the band off, so a reader could see how long the
           baseline was and not how much of the rate it resolves — and the motion cell beside it
           carries one, which made the two columns answer different questions. It rides the same
           path as `stability` and is therefore null on a DRAWN axis by the same rule: σ_y over
           `index × rate` describes the writer's arithmetic, not a clock. */
        ppmUncertainty: ax && ax.stability && ax.stability.ppmUncertainty != null ? ax.stability.ppmUncertainty : null,
        /* A rate too, so it goes where the value goes. Beside a refused value it read as the answer.
           `hostAxis` keeps the figure. */
        spanPpm: ecgHasRate && ax.spanPpm !== undefined ? ax.spanPpm : null,
        maxStepMs: ax && ax.maxStepMs !== undefined ? ax.maxStepMs : null,
        resyncs: Array.isArray(r.clockResyncs) ? r.clockResyncs.length : null,
        fsRaw: r.fsRaw != null ? r.fsRaw : null,
        /* THE RATE'S PROVENANCE, BESIDE THE RATE. `ns-counter`, `ms-step` and `ms-delta` are
           measurements; `caller` means a canonical frame carried the rate; `assumed` means nothing
           in the file measured it and the cell is publishing the H10 nominal 130. This cell already
           qualifies the AXIS four ways and said nothing about where the RATE came from, so a file
           that measured 130 Hz and a file that measured nothing published one identical number.
           `null` when the rec carried no label, which is not a claim that the rate was measured. */
        fsSource: r.fsSource != null ? r.fsSource : null,
        fs: r.fs != null ? r.fs : null
      }
    );
    /* REFERENCE: this node HAS one — the strap's own RR train (`validation`) — so the cell carries a
       number rather than `no-reference`. The value is the median absolute interval difference, which
       is not the MAE §3 names: the block computes a median, so the unit says median and `mae` stays
       null with its own reason. Limits of agreement are not computed either, and say so. */
    var al = (val && val.alignment) || null;
    var ecgRef = _sqCell(
      al ? al.medianAbsMs : null,
      'ms, median absolute interval difference against the strap’s own RR',
      val ? 'the cross-check ran and published no alignment' : 'no-reference: this recording carries no device RR train to compare against',
      {
        source: val ? val.source : null,
        beatsCompared: val ? val.beatsCompared : null,
        biasPct: val ? val.dMeanPct : null,
        gapCutBeats: val ? val.gapCutBeats : null,
        pairingDecays: al ? al.pairingDecays : null,
        mae: null,
        maeReason: 'not computed: the cross-check publishes a median absolute difference, not a mean',
        loa: null,
        loaReason: 'not computed: this node publishes no limits of agreement for the RR comparison'
      }
    );
    /* THE EPOCH POPULATION — and the ONE before-and-after this table owes (§6). MEASURED, over one
       synthetic 20-minute 130 Hz stream run four times (no sidecar, runs only, seams only, both),
       diffing every published leaf: the table published 97 leaves before this cell existed and
       exactly one of them moved, the ledger's own state cell. No published quality NUMBER moved in
       any of the four runs, and that is still true of the 328 leaves a sidecar-less run publishes
       now — held leaf by leaf against the same recording with ONE sidecar, 18 differ, 16 of them
       inside this cell and 2 in the ledger row that records the read; with BOTH, 24 differ, 20 and
       two rows. Every cell above is computed from the stream before a sidecar is
       read, so its before value and its after value are one number. The population below is the fact
       the sidecars DO change, and the table did not carry it until now.
       `before` comes from a second pass over this node's own seams alone (`analyze`), because a
       `clock-seam` refusal has two possible authors and a count cannot be unsubtracted. */
    var sce = r.sidecarEpochEffect || null;
    /* THE PUBLISHED POPULATION IS `population`, NEVER `after`. `after` is half of the sidecar pair and
       is an absence whenever no sidecar applied (a Polar Sensor Logger export is always that case), so
       reading the cell's own value off it would blank the count on every sidecar-less recording. */
    var scePop = sce && sce.population ? sce.population : null;
    var ecgEpochs = _sqCell(
      scePop ? scePop.analysed : null,
      'windows of ' + _SQ_EPOCH_SEC + ' s that survived every refusal',
      'no epoch population reached this table: the analysis published no window count for this recording',
      {
        refused: scePop ? scePop.refused : null,
        byReason: scePop ? scePop.byReason : null,
        before: sce ? sce.before : null,
        /* §∅ — an absent `before` says why rather than repeating the population, which would read as a
           measured agreement between two passes where only one ran. */
        beforeReason: sce && !sce.before ? sce.reason : sce ? null : 'the analysis published no sidecar effect for this recording',
        after: sce ? sce.after : null,
        afterReason: sce ? sce.afterReason || null : 'the analysis published no sidecar effect for this recording',
        movedByReason: sce ? sce.movedByReason : null,
        placed: sce ? sce.placed : null,
        sidecarsApplied: sce ? sce.applied : null
      }
    );
    /* The claim that the cells above do NOT move, carried beside them rather than left for a reader to
       assume. The population is named, because it is one synthetic recording and not the corpus. */
    var ecgSidecarEffect = {
      changed: ['epochs'],
      unchanged: ['coverage', 'rail', 'flatline', 'snr', 'mains', 'nodeSqi', 'timing', 'reference', 'drift'],
      how: 'each unchanged fact is computed from the stream before any sidecar is read, so its before value and its after value are one number',
      population:
        'one synthetic 20-minute 130 Hz recording of 1199 beat intervals, run four times — no sidecar, runs only, seams only, both — and every published leaf of this table diffed between the runs',
      measured:
        '328 leaves on a sidecar-less run; held leaf by leaf against the same recording, 18 differ under one sidecar (16 inside the epochs cell, 2 in the ledger row that records the read) and 24 under both (20 and two rows) — no published quality number differs in any of the four runs',
      measuredOn: '2026-11-15'
    };
    /* §3d's DRIFT ROW. The value is the night rate against the reference the profile NAMED, and the
       extras carry what §7 forbids a ppm to travel without — the anchor count, the span, and the
       uncertainty of the rate itself. The per-window strip and the steps ride here too, so the render
       draws one cell's own data rather than re-deriving a second copy of it. */
    var dp = r.driftProfile || null;
    var dpn = dp && dp.night ? dp.night : null;
    var ecgDrift = _sqCell(
      dpn ? dpn.ppm : null,
      'ppm of the device rate against ' + (dp && dp.reference ? dp.reference.name : 'the best §3d reference'),
      dp ? dp.nightReason || 'the drift profile published no night figure and no reason' : 'the analysis published no drift profile for this recording',
      {
        /* THE GRID THE STRIP WAS CUT ON, published beside the strip (§6 box 9). The table, the epoch
           engine and this profile are three call sites of one epoch, and a reader comparing a refused
           epoch against a drift window compares two grids if they ever diverge — so the number travels
           with the strip rather than being inferred from the window spacing. */
        epochSec: dp ? dp.epochSec : null,
        reference: dp ? dp.reference : null,
        referenceReason: dp ? dp.referenceReason : null,
        referencesAbsent: dp ? dp.referencesAbsent : null,
        spanPpm: dpn ? dpn.spanPpm : null,
        spanMs: dpn ? dpn.spanMs : null,
        anchors: dpn ? dpn.anchors : dp ? dp.coverage.anchors : null,
        ppmUncertainty: dpn ? dpn.ppmUncertainty : null,
        uncertaintyReason: dpn ? dpn.uncertaintyReason : null,
        windows: dp ? dp.windows : null,
        gridBasis: dp ? dp.gridBasis : null,
        coverage: dp ? dp.coverage : null,
        steps: dp ? dp.steps : null,
        stepsReason: dp ? dp.stepsReason : 'no drift profile reached this table',
        stepsExamined: dp ? dp.stepsExamined : null,
        stepBoundMs: dp ? dp.stepBoundMs : null,
        stepBasis: dp ? dp.stepBasis : null
      }
    );
    var NO_ACC = 'this node ingests no motion channel on this recording';
    var ACC_NO_SPAN = 'the motion rows carry no two stamps, so the stream has no span to divide by';
    var ACC_SIDECAR_ONLY = 'the box’s run census is the only source of this fact, so before the sidecar applies it is unknown, never 0';
    var ACC_SIDECAR_AFTER =
      'no run census applied to this recording, so this fact has no after value either — a Polar Sensor Logger export is always this case, because the census is written by the capture host';
    var acc = r.deviceACC && r.deviceACC.length ? r.deviceACC : null;
    var accBlank = acc && Array.isArray(acc._blankSpans) ? acc._blankSpans : null;
    /* THE SPAN OF THE MOTION STREAM ITSELF, from its first stamp to its last (Tern #25222, point 5). The
       divisor was `r.durSec`, the ACTIVE seconds of the ECG, and no span was cut to the stream. A strap
       off the chest for an hour then gave a coverage of −556.9 %. */
    var accT0 = null,
      accT1 = null;
    if (acc) {
      for (var f = 0; f < acc.length && accT0 == null; f++) if (typeof acc[f].tsMs === 'number' && isFinite(acc[f].tsMs)) accT0 = acc[f].tsMs;
      for (var l = acc.length - 1; l >= 0 && accT1 == null; l--) if (typeof acc[l].tsMs === 'number' && isFinite(acc[l].tsMs)) accT1 = acc[l].tsMs;
    }
    var accSpanMs = accT0 != null && accT1 != null && accT1 > accT0 ? accT1 - accT0 : null;
    var accBlankMs = null,
      accHeldTo = -Infinity;
    if (accBlank && accSpanMs) {
      accBlankMs = 0;
      var accHeld = accBlank
        .filter(function (p) {
          return p && isFinite(p.t0Ms);
        })
        .sort(function (p, q) {
          return p.t0Ms - q.t0Ms;
        });
      for (var i = 0; i < accHeld.length; i++) {
        var sp = accHeld[i];
        /* THE ONE SHAPE EVERY PRODUCER WRITES — `{ t0Ms, t1Ms }`, absolute floating ms
           (`parseAccRunsTimed` :6612, hung on the row array at :6756; MotionDex's parser and
           `pat-align` write the same two keys, and this file's own epoch walk reads them at :4201).
           This reader took an `[a, b]` pair or `startMs`/`endMs`, which NOTHING in this repo emits,
           so every real span read as malformed, the sum stayed 0, and the table published a measured
           0 % held share over runs it had never read — the ∅ defect itself. Found by a hand probe of
           the published table, board #6309. The two guards below both stay: `typeof` rejects the
           `null` that `isFinite` alone admits, because `isFinite(null)` is true. */
        var a = sp ? sp.t0Ms : undefined,
          b = sp ? sp.t1Ms : undefined;
        if (typeof a === 'number' && typeof b === 'number' && isFinite(a) && isFinite(b) && b > a) {
          // Cut to the stream, and past the end of the span before it, so no held second counts twice.
          accBlankMs += Math.max(0, Math.min(b, accT1) - Math.max(a, accT0, accHeldTo));
          accHeldTo = Math.max(accHeldTo, b);
        }
      }
    }
    var accFlatPct = accBlankMs != null && accSpanMs ? +((100 * accBlankMs) / accSpanMs).toFixed(3) : null;
    /* THE MOTION CHANNEL. §3 asks for one row per input channel, and a table that showed only the ECG
       would read as a claim that the ECG is the only stream this node takes. Most of its cells are
       absences with named causes, which is the honest state and the reason the row belongs. The two
       it can fill come from the BOX's own run census, so coverage and flatline are complements here
       by construction — the comment says so rather than letting a reader read two measurements. */
    /* ── WHICH ABSENCES DRAW A CARD AND WHICH DO NOT (owner ruling 2026-11-27, in chat; board #9467) ──
       `if value doesnt exist, card probably shouldnt be displayed. if value failed to be measured, it
       should be displayed with reason`. The spine draws a `failed` cell and drops a `not-applicable`
       one, and the export keeps `null`, the reason and the state for both, so nothing is hidden from
       a machine reader (§∅).

       `NA` is for a fact that CANNOT exist here whatever arrives — the facts this node computes for
       no channel (in-band SNR, the mains ratio) and the facts the motion stream has none of, because
       the window walk and the quality score run over the ECG beat series. Each of those stays absent
       when a motion companion DOES arrive, which is exactly why a card for it taught a reader the
       opposite: bring the file and a number appears. It does not.

       `accNa` is for the three motion cells whose input IS the motion stream. With no companion there
       is no stream to measure, so the fact cannot exist; with the stream present and the box's run
       census missing the measurement was attempted and failed, and that card is the one a reader can
       act on.

       ⚠ IT IS KEYED ON THE SAME GUARD AS THE VALUE, never on the input census alone. A cell can carry
       a finite number over a stream this node never ingested — the covered share is a ratio of the
       ECG's own span, so the box's run census fills it with no motion samples in the drop — and
       `sqCell` THROWS on a finite value declared not-applicable. That throw is how this was found
       here instead of in a reader's panel. A number that exists is measured, whatever the input
       census says. */
    var NA = { state: 'not-applicable' };
    var accNa = function (v) {
      return typeof v === 'number' && isFinite(v) ? null : acc ? null : 'not-applicable';
    };
    var accCov = _sqCell(
      accFlatPct != null ? +(100 - accFlatPct).toFixed(3) : null,
      '% of the motion stream’s span outside the box’s held-value runs',
      acc ? (accBlank ? ACC_NO_SPAN : 'no `_ACCRUNS.txt` reached this node, so the covered share of the motion stream is unknown') : NO_ACC,
      {
        blankMs: accBlankMs,
        spanMs: accSpanMs,
        samples: acc ? acc.length : null,
        fs: r.accFs != null ? _fs2(r.accFs) : null,
        complementOf: 'flatline',
        state: accNa(accFlatPct != null ? +(100 - accFlatPct).toFixed(3) : null),
        /* §6's before-and-after for a fact the sidecar CREATES rather than moves: the box's run census
           is its only source, so before it applies the covered share is unknown — never 100. */
        before: null,
        beforeReason: ACC_SIDECAR_ONLY,
        after: accFlatPct != null ? +(100 - accFlatPct).toFixed(3) : null,
        afterReason: accFlatPct != null ? null : ACC_SIDECAR_AFTER
      }
    );
    /* ⚠️ TWO CENSUSES, ONE SUBJECT, AND THEY ARE NOT THE SAME MEASUREMENT. The cell's VALUE stays the
       box's, which marks the held-value runs the capture host found. The node now also counts runs of
       IDENTICAL TRIPLES at least one second long in the samples themselves — a frozen sensor or a
       repeated BLE frame, never rest. Folding the second into the first would publish two different
       rules under one unit, so the node's figure travels under its own name and the reason says so
       whenever the sidecar is absent. That also keeps `ACC_SIDECAR_ONLY` true: the box's run census
       really is the only source of the box's fact. */
    var accNodeFlatNote =
      accQ && accQ.flatPct != null
        ? '; the node’s own census of identical triples held for at least ' +
          accQ.flatWindowSec +
          ' s covers ' +
          accQ.flatPct +
          ' % of its samples, which is a different rule and not this cell’s value'
        : '';
    var accFlat = _sqCell(
      accFlatPct,
      '% of the motion stream’s span inside the box’s held-value runs',
      acc ? (accBlank ? ACC_NO_SPAN : 'no `_ACCRUNS.txt` reached this node, so no run census applies to the motion stream') + accNodeFlatNote : NO_ACC,
      {
        runs: accBlank ? accBlank.length : null,
        source: 'the box’s run sidecar, not a census this node computes',
        state: accNa(accFlatPct),
        nodeFlatPct: accQ ? accQ.flatPct : null,
        nodeFlatSamples: accQ ? accQ.flatSamples : null,
        nodeFlatMinSamples: accQ ? accQ.flatMinSamples : null,
        nodeFlatWindowSec: accQ ? accQ.flatWindowSec : null,
        nodeFlatSource: 'runs of identical x, y and z in the samples, counted by LENGTH against this file’s own rate',
        before: null,
        beforeReason: ACC_SIDECAR_ONLY,
        after: accFlatPct,
        afterReason: accFlatPct != null ? null : ACC_SIDECAR_AFTER
      }
    );
    var NOT_MEASURED_SNR = 'not-measured: this node computes no in-band SNR for the ECG; the band edges are pre-stated before that measurement (brief §8)';
    var NOT_MEASURED_MAINS = 'not-measured: this node computes no mains-hum ratio for any channel';
    return {
      /* The strip's grid, stated rather than implied: the per-window view aligns to the epochs the
         HRV and staging code already use (§6), which on this node is 300 s. Kestrel's ruling of
         2026-11-14 keeps that grid — a 300 s epoch holds exactly ten 30 s windows, so the
         Combinator's common grid nests inside it and no node has to invent windows. */
      epochSec: _SQ_EPOCH_SEC,
      channels: {
        ecg: {
          stream: 'H10:ecg',
          coverage: ecgCov,
          rail: ecgRail,
          flatline: ecgFlat,
          snr: _sqCell(null, 'dB', NOT_MEASURED_SNR, NA),
          mains: _sqCell(null, 'ratio to in-band power', NOT_MEASURED_MAINS, NA),
          nodeSqi: ecgSqi,
          timing: ecgTiming,
          reference: ecgRef,
          epochs: ecgEpochs,
          drift: ecgDrift,
          sidecarEffect: ecgSidecarEffect
        },
        acc: {
          stream: 'H10:acc',
          /* THE MOTION STREAM IS NOT A SECOND HEARTBEAT, AND SIX OF ITS TEN CELLS WERE SAYING IT WAS.
             Each of those six is absent for a STRUCTURAL reason — this node places motion samples
             against the ECG start and scores quality through the beat series, so the stream has no
             rate, no epoch and no score of its own — and each of the six stays absent when a motion
             companion DOES arrive, which the `acc` branch of those same cells proves line by line.
             Writing `this node ingests no motion channel` over them when no companion arrived told a
             reader the opposite: bring the file and a number appears. It does not. The file-dependent
             reason now stands only on the two cells the box's run census really fills, the structural
             reason stands on the rest whatever arrives, and the channel states the two facts that
             govern the whole column ONCE, here, instead of ten times down it. */
          scopeNote:
            'The motion stream carries its own host axis, built from its own two clocks before anything rewrites them: the rate, its uncertainty at this span, the anchor count and the timing source below are the motion stream\u2019s own, and no beat enters any of them. Its waveform facts are read from the samples alone. The epoch, score and in-band rows stay absent for a structural reason, because the window walk and the quality score of this node run over the ECG beat series.',
          inputNote: acc ? null : NO_ACC,
          coverage: accCov,
          /* THE ONE CELL OF THIS COLUMN THAT STAYS ABSENT FOR A REASON OF ITS OWN. Not structural
             (the samples are here) and not file-dependent: the FACT is undefined without a declared
             full-scale range, which this parser never reads, so the reason names the missing input.
             The census that would have filled it is not here, and the comment in `parseDeviceACC`
             carries the three readings that ruled a file-local definition out. */
          rail: _sqCell(
            null,
            'samples at the rail over the whole record',
            accQ ? accQ.railReason + (accQ.magUnit ? '; the samples themselves imply ' + accQ.magUnit + ', from a median vector magnitude of ' + accQ.magMedian : '') : NO_ACC,
            {
              samples: accQ ? accQ.samples : null,
              magMedian: accQ ? accQ.magMedian : null,
              magUnit: accQ ? accQ.magUnit : null,
              magUnitReason: accQ ? accQ.magUnitReason : null,
              magSampled: accQ ? accQ.magSampled : null,
              magStride: accQ ? accQ.magStride : null,
              source: 'no declared full-scale range reaches this node; the unit is INFERRED from gravity and is not a declared scale',
              /* The FACT is undefined without a declared full-scale range, and this parser reads none
                 from any file, so no card can be drawn for it. It becomes `failed` the day the parser
                 reads a scale and the census over it refuses. */
              state: 'not-applicable'
            }
          ),
          flatline: accFlat,
          snr: _sqCell(null, 'dB', 'not-measured: this node computes no in-band SNR for the motion stream', NA),
          mains: _sqCell(null, 'ratio to in-band power', NOT_MEASURED_MAINS, NA),
          nodeSqi: _sqCell(null, 'mean per-beat score, 0 to 1', 'no-score: this node scores quality through the ECG beat series, so it computes none for the motion stream', NA),
          timing: _sqCell(accT && accT.ok ? accT.ppm : null, 'ppm of the device rate against the host axis', accT ? accT.reason || 'the motion host axis resolved and published no rate' : NO_ACC, {
            independent: accT ? accT.independent : null,
            timingSource: accT ? accT.timingSource : null,
            timingSourceReason: accT ? accT.timingSourceReason : null,
            spreadMs: accT ? accT.spreadMs : null,
            anchors: accT ? accT.anchors : null,
            spanMs: accT ? accT.spanMs : null,
            ppmUncertainty: accT ? accT.ppmUncertainty : null,
            hostJitterPpm: accT ? accT.hostJitterPpm : null,
            anchorsEligible: accT ? accT.anchorsEligible : null,
            anchorStride: accT ? accT.anchorStride : null,
            anchorsDroppedPreStep: accT ? accT.anchorsDroppedPreStep : null,
            deviceDrawn: accT ? accT.deviceDrawn : null,
            drawnShare: accT ? accT.drawnShare : null,
            drawnGridShare: accT && accT.drawnGridShare != null ? accT.drawnGridShare : undefined,
            resyncs: accT ? accT.resyncs : null,
            maxStepMs: accT ? accT.maxStepMs : null,
            nAnchorsAbsent: accT && accT.nAnchorsAbsent > 0 ? accT.nAnchorsAbsent : undefined,
            nDeviceRepeats: accT && accT.nDeviceRepeats > 0 ? accT.nDeviceRepeats : undefined,
            nDeviceContradictions: accT && accT.nDeviceContradictions > 0 ? accT.nDeviceContradictions : undefined,
            /* The rate is REPORTED and not spent: the parser anchors the samples once on a phone
                 stamp and spaces them by the device counter, and applying a motion rate correction
                 on top of that is a decision of its own. A reader who sees `applied: false` beside a
                 rate knows the samples were not moved by it. */
            applied: accT ? accT.applied : null,
            state: accNa(accT && accT.ok ? accT.ppm : null)
          }),
          reference: _sqCell(null, 'ms', 'no-reference: no second motion stream reaches this node', NA),
          /* The epoch population is walked over the ECG BEAT series, so the motion row cannot carry a
             count of its own — stated rather than left as a hole in the row. */
          epochs: _sqCell(null, 'windows of ' + _SQ_EPOCH_SEC + ' s', 'no own epochs: the window walk runs over the ECG beat series, and the motion stream contributes no window to it', NA),
          drift: _sqCell(
            null,
            'ppm against a §3d reference',
            'no-reference: the motion stream now carries a host axis of its own, and the rate reads in the timing row above; this node runs no §3d drift profile over the motion stream, so that rate has no second reference to drift against',
            NA
          ),
          /* THE MOTION STREAM'S OWN WAVEFORM FACTS, read from the samples and from no beat. They sit
             on the channel rather than in the ten-row grid because the grid's rows are the facts both
             channels answer, and these three are the motion stream's alone: a gravity-magnitude
             oracle that REPORTS the unit it infers and never rescales, the sample total that is the
             denominator of every share here, and a flat-run share measured by RUN LENGTH against this
             file's own rate (∅ forbids a value-keyed detector: one repeated triple is ordinary at
             rest, a second is not). The row-level `flatline` cell keeps reading the box's run census,
             which is a different observer of the same phenomenon. */
          /* The acc half of §6's before-and-after. Here the sidecar CREATES the two facts rather than
             moving them: without the box's run census the covered and held shares are unknown. */
          sidecarEffect: {
            changed: ['coverage', 'flatline'],
            unchanged: ['rail', 'snr', 'mains', 'nodeSqi', 'timing', 'reference', 'epochs', 'drift'],
            how: 'the box’s `_ACCRUNS.txt` is the only source of the two changed facts, so each shows a null before value with its reason beside the value after',
            population: 'the same four runs as the ECG channel, on a recording that carries no motion companion, so both cells read null in all four',
            measuredOn: '2026-11-15'
          }
        }
      },
      sidecars: _ECG_SIDECAR_LEDGER.map(function (row) {
        var led = _sqLedgerRow(row, r, _ECG_LANES);
        /* A `read` row carries no reason, and the page draws its label. So the count of the rows that
           named no span goes in the label. */
        var ar = row.lane === 'accRuns' && led.state === 'read' ? r.deviceACC._runsSidecar : null;
        if (ar && ar.malformed) led.label += ' (' + ar.malformed + ' malformed row(s) skipped, so their gaps are not removed)';
        return led;
      })
    };
  }

  function ecgBuildNodeExport(r, opts) {
    opts = opts || {};
    // EXPORT-IDENTITY §2.1: computed ONCE here and shared by recording.contentId and the measurement
    // blocks' evidence.inputHash — one content address, two readers, no drift between them.
    var _contentId =
      typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId && r.nn && r.nn.length
        ? SignalFrame.computeContentId({ signalType: 'ecg', kind: 'intervals', intervals: r.nn, t0Ms: r.t0Ms != null ? r.t0Ms : null, usable: true })
        : null;
    // strip the internal _sec helper (surge events carry it for late-ACC re-stamp) —
    // mirrors buildV2's event map so the LIGHT Ganglior stream matches the rich one.
    var events = (r.events || []).map(function (ev) {
      var c = {};
      for (var k in ev) {
        if (k !== '_sec' && Object.prototype.hasOwnProperty.call(ev, k)) c[k] = ev[k];
      }
      return c;
    });
    var out = {
      // DEEP-AUDIT-2026-07-11 §16: NORMALIZE the stamp to the contract shape {version, hash}. Passing
      // opts.kernel through raw exported the DexKernel object itself ({K, VERSION, HASH}), and the
      // Integrator reads the lowercase keys — so this node always audited as kernel 'missing'.
      kernel: opts.kernel
        ? { version: (opts.kernel.version != null ? opts.kernel.version : opts.kernel.VERSION) || null, hash: (opts.kernel.hash != null ? opts.kernel.hash : opts.kernel.HASH) || null }
        : null,
      schema: {
        name: 'ganglior.node-export',
        // 2.1 — the MINOR bump lands with the `measurement` block (docs/EXPORT-SHAPES.md); OxyDex bumped first.
        version: '2.1',
        node: 'ECGDex',
        nodeVersion: '1.0',
        bus: 'ganglior',
        generated: opts.generated || new Date().toISOString(),
        provenance: opts.provenance || null,
        doc: 'ECGDex beat-derived events → Ganglior bus. tMs = floating wall-clock ms (UTC getters). null = unknown, never fabricated.'
      },
      // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: identity-free contentId, single-sourced in this
      // shared builder (both app exportGanglior + headless compute reach it). Folds the NN beat series.
      recording: {
        source: 'ecg',
        contentId: _contentId,
        startEpochMs: r.t0Ms != null ? r.t0Ms : null,
        ...settleExportKeys(r),
        ...filePartsKeys(r),
        // Declare the recording LENGTH so the Integrator can place a real window on this leg.
        // CAPTURE-HOST-INTEGRATOR-FOLD §2: without a duration key, integrator-dsp adaptEnvelopeNode
        // derives endMs from the LAST event only — so an EVENT-SPARSE ECG segment (e.g. a short clean
        // clip that trips no arrhythmia/CVHR event) collapses to a zero-length window at t0Ms and is
        // EXCLUDED from the fold's overlap intersection, dropping the strongest concurrent leg even
        // though its raw ECG genuinely overlapped the other nodes. `durSec` is the key the adapter
        // already honors generically (DEEP-AUDIT-II §7.6, added for MotionDex) — additive + back-compat.
        durSec: r.settle && r.settle.applied ? r.settle.recordedDurSec : r.durSec != null ? r.durSec : null,
        // …and the CLOCK end alongside it (the duration-semantics ruling, option (c)). `durSec` is DATA
        // seconds here (`n / fs`), so `t0 + durSec` is NOT where the recording ends whenever the link
        // dropped — it lands short by exactly the dropout time. `integrator-dsp normalizeFile` already
        // prefers `endEpochMs` over every duration key, so this is additive: absent ⇒ today's behaviour.
        endEpochMs: r.endEpochMs != null ? r.endEpochMs : null,
        offsetMin: r.offsetMin != null ? r.offsetMin : opts.offsetMin != null ? opts.offsetMin : null,
        events: events.length,
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). ECGDex owns a provenance lattice already (`:5648`), so it passes
           its OWN `timingSource` and the builder validates rather than re-derives it — no committed
           export changes meaning. `clockResyncs` is set only when non-empty, so `|| []` is the
           difference between "looked, found none" and "did not look", which §∅ forbids conflating.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        /* `hostAxis` below is the DISCIPLINED view (`_ecgPubAxis`), not the raw block: the builder
           reads `ppm` off whatever object it is handed, so a drawn column reaches `recording.timing`
           as an absence too. A measured axis hands over an identical copy. The comment sits OUT here
           because the suite's seam-count leg reads a 700-character window from the call below. */
        timing: ecgTimingBlock(r)
      },
      // roadmap §12 — per-instance lineage for the three headline HRV metrics (keyed by registry id); null
      // when no window can be placed. Present on BOTH the light and the rich export: lineage is not a
      // rich-only luxury, and the Integrator reads the light one.
      measurement: ecgBuildMeasurementBlocks(r, { code: opts.code, contentId: _contentId }),
      ganglior_events: events,
      reserved: { doc: 'Awaiting other fleet nodes; null until available.' }
    };
    /* SELF vs FIRMWARE — ON THE INTEGRATOR-FACING SURFACE, which is the whole point. `validateRR` has
       always been computed and shown in `valCard`, then discarded: it reached `ecgdex-app.js buildV2`
       (the AI-readable export) at most, and NEVER this builder. A cross-node consumer therefore could
       not see whether ECGDex's own detector agrees with the strap's, while PpgDex publishes the
       equivalent — an asymmetry with no reason behind it.
       ⚠️ The builder matters more than the field: `buildNodeExport` is what `trio-batch` writes, what
       the Integrator reads, and what the equivalence legs re-run. `buildV2` is none of those. A field
       added to the wrong one is invisible to every consumer AND to the gate that would have said so.
       ATTACHED ONLY WHEN THERE IS SOMETHING TO REPORT. An absent `_RR.txt` yields no key at all rather
       than `validation: null` — a null key is still a changed export shape, and every committed fixture
       lacks the companion, so omission keeps them byte-identical while real recordings gain the field. */
    /* THE HOST AXIS, ON THE INTEGRATOR-FACING SURFACE (HOSTAXIS-STABILITY §4.2). ECGDex has always
       COMPUTED one — it is what `tMsAt` rides — and never exported it, so a downstream reader could not
       tell a disciplined ECG axis from a raw device-clock one without re-deriving the condition.
       `applied` and `tMsCorrected` are different questions and both travel: the ppm correction to `fs`
       is span-gated, the interpolation is not, so `applied:false` does NOT mean the time axis is
       uncorrected. `stability.ppmUncertainty` is the number that makes `ppm` readable — measured
       −21.9 ± 9.3 ppm on a real box night, i.e. 2.4σ from zero. Omitted entirely when there is no host
       axis, rather than a null key: no committed fixture has one. */
    if (r.hostAxis && r.hostAxis.ok) {
      /* THE DISCIPLINED VIEW OF THE RATE (see `_ecgPubRate` above): both quoted fields go null over
         a drawn or unmeasured device column, the cause is named, and the old figures survive under
         `drawnColumn`. A measured axis takes this path with its bytes unchanged. */
      var ecgAxisPub = /** @type {any} */ (_ecgPubRate(r.hostAxis));
      out.recording.hostAxis = {
        /* THE GATE'S OWN VERDICT. The `if` one line up tests `r.hostAxis.ok` and this list dropped the
           key, so over an artifact it read `undefined` — row
           `2026-11-01-the-exported-host-axis-block-drops-the-ok-it-was-gated-on`, which measured the
           same drop in `ppgdex-dsp.js` and names both faces of the harm there. MotionDex's own field
           list names `ok` (`_mdExportAxis`), so the three publishers disagreed on one key.
           Forwarded rather than written as `true`, and `== null ? null` per §∅. `anchors` below
           carries the spine's `n`. */
        ok: r.hostAxis.ok == null ? null : r.hostAxis.ok === true,
        applied: r.hostAxis.applied,
        anchors: r.hostAxis.anchors,
        ppm: ecgAxisPub.ppm,
        /* The unsmoothed twin of `ppm`, forwarded from the spine. `spanMs` below stays this node's
           own (`:5656`) — the pair is additive and moves nothing. */
        spanPpm: ecgAxisPub.spanPpm,
        ppmUncertainty: r.hostAxis.stability ? r.hostAxis.stability.ppmUncertainty : null,
        maxStepMs: r.hostAxis.maxStepMs,
        spanMs: r.hostAxis.spanMs,
        independent: r.hostAxis.independent,
        spreadMs: r.hostAxis.spreadMs,
        timingSource: r.hostAxis.timingSource || null,
        // HA-1: the anchor losses, each present only when non-zero (see the fs block).
        nAnchorsAbsent: r.hostAxis.nAnchorsAbsent > 0 ? r.hostAxis.nAnchorsAbsent : undefined,
        nDeviceRepeats: r.hostAxis.nDeviceRepeats > 0 ? r.hostAxis.nDeviceRepeats : undefined,
        nDeviceContradictions: r.hostAxis.nDeviceContradictions > 0 ? r.hostAxis.nDeviceContradictions : undefined,
        tMsCorrected: r.tMsCorrected === true,
        stability: r.hostAxis.stability
          ? {
              slope: r.hostAxis.stability.slope,
              slopeSE: r.hostAxis.stability.slopeSE,
              /* The SE's own n. Without it `slopeSE` is not a claim a reader can size — and it is NOT
                 `taus`: the log-log fit drops any τ whose `adev` is exactly zero. */
              nTau: r.hostAxis.stability.nTau,
              noise: r.hostAxis.stability.noise,
              candidates: r.hostAxis.stability.candidates,
              optimalTauSec: r.hostAxis.stability.optimalTauSec,
              tauMaxSec: r.hostAxis.stability.tauMaxSec,
              /* THE CURVE (residue 2026-09-21-adev-curve-not-exported-by-either-node), straight from
                 `clock.js`'s builder as `{tauSec, adevPpm, n}`. The scalars beside it are projections
                 of exactly these points: `slope` is the log-log fit over them, `optimalTauSec` the τ
                 of the minimum, `ppmUncertainty` the last point. Publishing them without the curve
                 leaves a reader unable to see a KNEE — a slope fitted across one describes neither
                 side of it (§7: the slope names the mechanism). */
              curve: r.hostAxis.stability.curve || []
            }
          : null,
        note: 'quote `ppm` WITH `ppmUncertainty`; `stability:null` means there was no second clock (host column ≡ device stamp), not that the clock was perfect'
      };
      /* PRESENT ONLY WHEN DRAWN (the `anchorsDroppedPreResync` discipline: clean fixtures keep their
         bytes — and the KEY is absent, not `undefined`, so a deep-equal sees the same shape as JSON
         does). A consumer that finds `deviceDrawn:true` here must not spend `ppm` or this device as a
         clock — `integrator-dsp arrivalPairOffsets` already refuses on exactly this key. */
      if (r.hostAxis.deviceDrawn === true) {
        out.recording.hostAxis.deviceDrawn = true;
        out.recording.hostAxis.drawnShare = r.hostAxis.drawnShare;
        /* The spine has two shares, and each one can find a drawn column. With one of them here, a
           reader met 0.32 against a rule of 0.67 and could not see which share had decided. */
        out.recording.hostAxis.drawnGridShare = r.hostAxis.drawnGridShare;
      }
      /* THE TWO KEYS A DRAWN OR UNMEASURED COLUMN ADDS, and only such a column — the
         `anchorsDroppedPreResync` discipline once more, so every clean export keeps today's bytes
         and the key is ABSENT rather than `undefined`. Both sit in this node's declared key set. */
      if (ecgAxisPub.ppmReason !== undefined) out.recording.hostAxis.ppmReason = ecgAxisPub.ppmReason;
      if (ecgAxisPub.drawnColumn !== undefined) out.recording.hostAxis.drawnColumn = ecgAxisPub.drawnColumn;
    }
    /* TIMING PROVENANCE on the Integrator-facing surface (H10-2019-ORIGIN, 2026-09-01). ATTACHED ONLY
       WHEN PRESENT, same discipline as `hostAxis`/`validation` above: a null key is still a changed
       export shape, so recordings the parser could not judge (no ns column, no host stamp — every
       synthetic rec) keep today's bytes.
       `recording.timingSource` is a resolution path `integrator-dsp normalizeFile` already honors —
       which clocks built the RELATIVE axis. `recording.deviceEpoch` is the orthogonal ABSOLUTE fact:
       `plausible:false` marks a 2019-origin H10 (a fifth of the corpus's H10 nights) whose device
       clock never adopted real time — absolute time on such a night is host-provenance or nothing,
       while every relative/HRV quantity remains sound. Annotate, never refuse. */
    if (r.hostAxis && r.hostAxis.timingSource) out.recording.timingSource = r.hostAxis.timingSource;
    if (r.deviceEpoch) out.recording.deviceEpoch = { offsetMs: r.deviceEpoch.offsetMs, plausible: r.deviceEpoch.plausible };
    /* Mid-file clock resyncs (DEEP-AUDIT-VI F1) — attached only when one occurred, same
       no-null-key discipline as every provenance field above, so clean fixtures keep today's bytes.
       A consumer seeing this knows the device axis was RE-ANCHORED at these points and that the
       recording fuses two device epochs; the published times are already on the re-anchored axis. */
    if (Array.isArray(r.clockResyncs) && r.clockResyncs.length)
      out.recording.clockResyncs = r.clockResyncs.map(function (c) {
        var rs = { idx: c.idx, deviceStepMs: c.deviceStepMs, phoneDeltaMs: c.phoneDeltaMs, atRelMs: c.atRelMs };
        /* host−device offset at the seam, measured off the first post-resync anchor — the one place
           the two epochs' relationship is a NUMBER rather than a rate. Absent when no anchor landed
           past the seam (a resync inside the last 500 rows). */
        if (c.hostOffsetMs != null) rs.hostOffsetMs = c.hostOffsetMs;
        return rs;
      });
    /* §∅ — 5-min windows the epoch engine REFUSED to score (a clock seam or a blanking run inside
       the window, no detected beat at all, too few scorable beats, or a mean beat quality below the
       floor; the `low-sqi` row carries its `sqi`). Attached only when one exists, same no-null-key discipline, so clean
       fixtures keep today's bytes. A consumer counting `timeseries.epochs` against the span now has
       the holes named rather than inferred. */
    Object.assign(out.recording, epochsRefusedKeys(r));
    if (r.deviceRR && r.deviceRR.length) {
      /* AN OUTPUT COMPUTED OVER ABSENT INPUT REPORTS THE ABSENCE (§∅). The self train handed to the
         cross-check excludes the intervals `analyze` marked as straddling a dropout — the same
         exclusion the headline rMSSD/SDNN make — so the comparison is measurement against measurement.
         Fed the raw train, a single 1 232 840 ms "interval" (a 20-minute dropout, 2026-09-03) put the
         published dRMSSDPct at 65 797.8 against 7.1 % on the gap-cut train; a consumer reading
         `validation` as "does our detector agree with the strap" got NO on every gappy night for a
         reason that had nothing to do with either detector. `gapCutBeats` says how many were cut. */
      const _night = validateNight(r);
      if (_night) {
        const _v = _night.v,
          _nnCut = _night.nn;
        const _al = alignFirmwareRR(_nnCut, r.deviceRR, { fs: r.fs });
        out.validation = {
          source: 'device-rr',
          beatsCompared: _v.nSelf,
          // intervals the node marked as straddling a dropout, excluded from BOTH legs of this block
          gapCutBeats: _night.gapCutBeats,
          nDevice: _v.nDev,
          /* The refusal and the absent count travel WHEN PRESENT, the no-null-key discipline this
             block already applies above, so a measuring night keeps today's bytes. */
          ...(_v.devReason ? { devReason: _v.devReason } : {}),
          ...(_v.nDevAbsent ? { nDeviceAbsent: _v.nDevAbsent } : {}),
          /* The rows `parseDeviceRR` could not use. Attached only when a row was lost, the same
             no-null-key discipline as `nDeviceAbsent`, so a clean file keeps its bytes. */
          ...(r.deviceRR.rowsDropped ? { deviceRowsDropped: r.deviceRR.rowsDropped, deviceRowsOutOfBand: r.deviceRR.rowsOutOfBand } : {}),
          dMeanPct: _v.dMean,
          dRMSSDPct: _v.dRMSSD,
          dSDNNPct: _v.dSDNN,
          devEctopyCorrected: _v.devEctopyCorrected,
          devRawRMSSD: _v.devRawRMSSD,
          /* The summary fields above are invariant to WHICH beat matched which, so they stay healthy on
             a recording whose correspondence has come apart. `alignment.pairingDecays` is the leg that
             sees it; when true, every summary above is computed over progressively mismatched pairs and
             `stableWindowRange` names the deciles that are trustworthy. */
          alignment: _al
            ? {
                offset: _al.offset,
                medianAbsMs: _al.medianAbsMs,
                beatSurplus: _al.beatSurplus,
                offsetPerThird: _al.offsetPerThird,
                offsetStable: _al.offsetStable,
                medianAbsByWindow: _al.medianAbsByWindow,
                pairingDecays: _al.pairingDecays,
                stableWindowRange: _al.stableWindowRange,
                sampleMs: _al.sampleMs
              }
            : null,
          note: 'self-computed RR (sub-sample-refined Pan-Tompkins) vs the strap firmware RR; both Malik-corrected. Validation lane only — self-RR is never replaced by device RR'
        };
      }
    }
    /* SPARSE COVERAGE — INTEGRATOR-GAP-AWARE-OVERLAP part 2 (the emitter half of DEEP-AUDIT-III §6.2).
       `durSec` says how much signal there is and `endEpochMs` says where the recording ends on the
       clock; NEITHER says WHERE INSIDE that span the signal actually is. On a night of BLE reconnects
       those are different questions with a 3.3× different answer: measured 2026-07-23, three-way
       recorded overlap 2.1 h against a 6.86 h envelope — on the one night in eleven marked
       `confirmedAHIReportable`, whose `confirmedAHI` is divided by exactly that figure.
       ASSIGNED CONDITIONALLY, like `stats.sensorWarmupTrimmed` in oxydex-dsp and for the same reason:
       an always-present `coverage:null` would move EVERY clean export's bytes, including the committed
       provenance fixtures, to say nothing. Absent ⇒ no coverage claim ⇒ the Integrator uses the
       envelope, which for a contiguous recording IS the coverage. */
    if (r.coverage) out.recording.coverage = r.coverage;
    /* AN UNREAD VALIDITY SIDECAR SAYS SO ON THE EXPORT — §∅ (owner ruling 2026-09-17: a
       discontinuity refuses, reduced COVERAGE annotates) and residue row
       2026-11-01-no-folded-artefact-names-an-unread-ecg-sidecar. `parseECG` answers
       `blankingSpans: []` when the box recorded no blanking, and `null` plus a reason when it could
       not place a `_ECGRUNS.txt` row — so the state is readable in memory, while a folded artefact
       over an unread sidecar still read like a clean night, because no key carried it. The exclusion
       that sidecar would have driven never ran, so every metric above covers seconds the box may
       have marked blank. That ANNOTATES rather than refuses: the numbers stand, and this names what
       widened them. ASSIGNED CONDITIONALLY, like `coverage` above and for the same reason — a
       recording whose sidecar parsed, and one parsed without a sidecar at all, carry no key and
       their bytes do not move, the committed provenance fixtures included. */
    if (typeof r.blankingSpansReason === 'string' && r.blankingSpansReason) {
      out.recording.validity = { blankingSpans: null, blankingSpansReason: r.blankingSpansReason };
    }
    /* …AND WHETHER A SEAM SIDECAR WAS READ AT ALL — UNCONDITIONALLY, the one annotation on this
       export that every recording carries. Owner ruling 2026-11-05 (board #3569): a night with no
       seam sidecar reads as seams UNKNOWN, never as zero seams. `coverage` and `blankingSpans` above
       are assigned conditionally precisely so a clean export's bytes do not move; this key moves
       them BY ORDER, because an export silent about the channel is exactly what the ruling refuses.
       The four ECGDex fixtures were regenerated with it. A measured zero carries NO reason and an
       absence carries `no-seam-sidecar`: a consumer that cannot tell them apart reads an unread
       sidecar as a clean night, which is the defect one stream over in residue row
       2026-11-01-no-folded-artefact-names-an-unread-ecg-sidecar. */
    var seamAnn = r && r.seams && typeof r.seams === 'object' ? r.seams : { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, reason: 'no-seam-sidecar' };
    out.recording.validity = Object.assign({}, out.recording.validity, {
      seams: seamAnn.seams,
      seamsExamined: seamAnn.examined,
      seamsPlaced: seamAnn.placed,
      seamsUnplaced: seamAnn.unplaced,
      seamsBoundMs: seamAnn.boundMs,
      seamsDeviceAxis: seamAnn.deviceAxis,
      seamsReason: seamAnn.reason
    });
    /* …AND WHICH STREAM THE FILE ITSELF DECLARED, when that is not this one. Assigned
       CONDITIONALLY, like `coverage` and `clockResyncs` above, so a clean export's bytes do not
       move: the owner's ruling asks that the CHANNEL be stated unconditionally, which `seams` and
       `seamsReason` already do. This key is the diagnostic beside the reason — without it a reader
       of `seam-foreign-stream` cannot tell WHICH companion arrived, and the count it would have
       inferred belongs to another stream (∅). */
    if (seamAnn.sidecarStream != null) out.recording.validity.seamsSidecarStream = seamAnn.sidecarStream;
    // ── RICH export (gated: opts.rich) — ECG-PPG-FOLLOWUPS-HANDOFF §1 option (a) / ECGDEX-FOLLOWUPS-II §2 ──
    // By DEFAULT this builder emits the LIGHT export above (recording + ganglior_events) and the app's
    // exportGanglior() calls WITHOUT opts.rich → the app's Ganglior stream stays BYTE-IDENTICAL. Only the
    // orchestrate emitter (signal-orchestrate.emitEcgNodeExport) passes opts.rich, so a Unifier/OverDex-routed
    // ECG file additionally carries the slice the Integrator's adaptEnvelopeNode('ECGDex') consumes: the
    // whole-record HRV axis (wholeRecordRMSSD/SDNN — the consensus key), hrv.frequency.lfhf, quality.analyzablePct,
    // the per-5-min timeseries.epochs[].position grid (posture — populated once companions land, §2b), and the
    // sleep stage minutes. Field math MIRRORS ecgdex-app.js buildV2 (same `r`, same numbers). SHARED SHAPE with
    // ppgBuildNodeExport (PPGDEX-FOLLOWUPS §1) — keep the two aligned (the handoff's no-divergence mandate).
    if (opts.rich) {
      var nz = function (v) {
        return v == null || (typeof v === 'number' && !isFinite(v)) ? null : v;
      };
      var amb = !!r.ambulatory,
        lng = !!r.longRec;
      var _geom = baevskyGeom(baevskySeries(r)); // ∅ only the measured intervals · Baevsky-SI inputs for the envelope (FOLLOWUP-FINDINGS P4)
      /* ∅ F1 — `flatRuns` and `flatSec` are null when no scan ran, never 0: a consumer must be able
         to separate a record whose amplifier never stopped moving from one nobody scanned. */
      out.quality = {
        analyzablePct: nz(r.analyzablePct),
        cleanBeatPct: nz(r.cleanBeatPct),
        coveragePct: nz(r.coveragePct),
        ecgRail: r.ecgRail || null,
        /* The direction of the main wave. `turnedOver` says that the beats were placed on a copy with the opposite
           sign, so the beat times of two nights can differ by about 33 ms when only one of them was turned over. The
           amplitudes and the ST level keep the sign of the samples as recorded. */
        mainWave: mainWaveExport(r.mainWave),
        flatRuns: Array.isArray(r.flatSpans) ? r.flatSpans.length : null,
        flatSec: Array.isArray(r.flatSpans) ? nz(r.flatSec) : null
      };
      /* …AND THE SIGNAL-QUALITY TABLE BESIDE IT (SIGNAL-QUALITY-TABLE-2026-11-14 §4). `quality`
         above is four headline numbers; this is the table a reader sees BEFORE the first result
         card — one row per input channel, one cell per quality fact, and a ledger of every sidecar
         the box can write for these streams. Additive and rich-gated, so the LIGHT Ganglior stream
         the app emits does not move a byte and the change is MINOR. It reads `out.validation`,
         which the light block above has already built, for the one reference fact this node holds. */
      out.signalQuality = ecgSignalQuality(r, out);
      out.hrv = {
        /* ∅ The key exists only on a record whose statistics all refused, so no other export moves. */
        ...(r.hrvAbsentReason ? { absentReason: r.hrvAbsentReason } : {}),
        time: {
          /* The key exists only on a record that doubts its own HRV; the Integrator already reads it. */
          ...(r.hrvLowConfidence ? { lowConfidence: true, lowConfidenceReason: r.hrvLowConfidenceReason } : {}),
          hr: nz(r.dispHr),
          ...(r.dispHrReason ? { hrReason: r.dispHrReason } : {}),
          meanRR: nz(r.meanRR),
          sdnn: nz(r.dispSd),
          rmssd: nz(r.dispRm),
          pnn50: nz(r.dispPn),
          pnn20: nz(r.dispPn20),
          sdnnIndex: nz(r.sdnnIdx),
          wholeRecordHR: nz(r.hr),
          wholeRecordSDNN: nz(r.sdnn),
          wholeRecordRMSSD: nz(r.rmssd),
          // FOLLOWUP-FINDINGS P4 — the orchestrate path omitted these while ecgdex-app.js buildV2
          // emitted them, so an ECG file routed through Data Unifier / OverDex gave HRVDex a null
          // Baevsky-SI while the same file exported from the app gave a populated one. Both
          // builders now call ONE `baevskyGeom`, so they agree in value as well as in presence.
          amo50: nz(_geom.amo50),
          mode: nz(_geom.mode),
          mxDMn: nz(_geom.mxDMn),
          units: 'ms',
          geometricNote:
            'Baevsky-SI inputs (Brennan/Welltory convention): amo50 = amplitude of the modal RR (%), mode = modal RR (ms), mxDMn = RR variation range (SECONDS). Same values as the ⬇ HRVDex CSV columns; null when the NN series is empty.',
          windowNote:
            'sdnn/rmssd/pnn50 here are DISPLAY values = representative 5-min epoch median on overnight recordings (short recs: whole-record). For CROSS-NODE comparison use wholeRecordSDNN/wholeRecordRMSSD.'
        },
        /* TCH-REFERENCE-VALIDATION §D2 — ECGDex derives respiration TWO independent ways and used to
         export NEITHER: this block carried only {lf,hf,lfhf,method}. Both now ride the bus.
           respRate     — HF-peak of the RR spectrum (RSA). Same method PpgDex now uses (§D1), so the
                          two nodes are directly comparable.
           respFromEDR  — R-peak AMPLITUDE modulation (cardiorespCoupling). A genuinely INDEPENDENT
                          estimator: morphology, not rhythm. Do not conflate the two.
         Validated against CPAP's measured flow-sensor respiration: the RSA route under-reads by
         ~1.35 br/min, so consumers must treat these as biased estimates, not truth.

         DEEP-AUDIT-2026-07-11 §10: emit ALL FOUR bands, on ONE time scale. Dropping vlf/totalPower here
         was also the upstream half of §3 — HRVDex derives normalized units as hf/(totalPower − vlf), so an
         export carrying lf/hf but no totalPower collapsed its denominator to an epsilon and surfaced
         HF n.u. = 125,000,000 %. `window` names the scale the bands were measured on, so a consumer can
         refuse to compare a 5-min epoch median against a whole-record value. */
        frequency: {
          vlf: nz(r.vlf),
          lf: nz(r.lf),
          hf: nz(r.hf),
          totalPower: nz(r.tp),
          lfhf: nz(r.lfhf),
          /* MET-8e — the band peaks and VHF. VHF sits outside `totalPower`. A null names its cause. */
          lfPeakHz: nz(r.lfPeakHz),
          hfPeakHz: nz(r.hfPeakHz),
          vhf: nz(r.vhf),
          ...(r.lfPeakHz == null && r.lfPeakReason ? { lfPeakReason: r.lfPeakReason } : {}),
          ...(r.hfPeakHz == null && r.hfPeakReason ? { hfPeakReason: r.hfPeakReason } : {}),
          ...(r.vhf == null && r.vhfReason ? { vhfReason: r.vhfReason } : {}),
          ulf: r.ulf ?? null,
          ulfSpanH: r.ulfSpanH ?? null,
          ulfBins: r.ulfBins ?? null,
          ...(r.ulf == null && r.ulfReason ? { ulfReason: r.ulfReason } : {}),
          window: r.specWindow || null,
          /* ∅ S3 — the basis and its window population ride beside the bands, so a consumer tells a
             night's median from a two-window one, and a refused block from a measured zero. */
          basis: r.specBasis || null,
          windows: r.specWindows != null ? r.specWindows : null,
          refusedWindows: r.specRefusedWindows != null ? r.specRefusedWindows : null,
          ...(r.tp == null && r.bandsAbsentReason ? { bandsAbsentReason: r.bandsAbsentReason } : {}),
          method: 'Lomb–Scargle',
          respRate: nz(r.respRate),
          /* …and WHY, when there is no rate. The key rides the same conditional idiom
             `respFromEDRReason` uses a few blocks down, so a measuring night keeps today's bytes and
             a refused one names its cause instead of leaving a bare null. */
          ...(r.respRate == null && r.respRateReason ? { respRateReason: r.respRateReason } : {}),
          respRateMethod: 'RSA (HF-peak of RR spectrum)',
          respFromEDR: r.crc && r.crc.respFromEDR != null ? nz(r.crc.respFromEDR) : null,
          /* §1.10: a null `respFromEDR` is a REFUSAL and the export says why — but the reason is
             emitted ONLY when there is one. A `respFromEDRReason: null` on every measuring night
             would move every committed ECGDex export to carry a field that says nothing (the rich
             golden's equiv leg caught exactly that), so the key is present iff the rate is refused.
             `respFromEDR: null` alone already marks the refusal; this is its diagnostic. */
          ...(r.crc && r.crc.respFromEDRReason ? { respFromEDRReason: r.crc.respFromEDRReason } : {}),
          /* COVERAGE REACHES THE EXPORT, so the flag is consumed rather than merely computed. Emitted
             ONLY when some of the coupling grid was drawn rather than measured — a `0` on every clean
             night is noise, and the same argument the neighbouring reason field already makes.
             ⚠️ It REPORTS and does not yet REFUSE: nulling the coupling metrics above some coverage
             would need the corpus distribution of `gridGapFrac`, which nobody has measured. Inventing
             that cut here would be a planted density, so the number is published and the judgement is
             left to a consumer that can see it. */
          ...(r.crc && r.crc.nGridGap
            ? { couplingGridGapCells: r.crc.nGridGap, couplingGridGapFrac: r.crc.gridGapFrac, couplingWindows: r.crc.crcWindows, couplingWindowsLeftOut: r.crc.crcWindowsLeftOut }
            : {}),
          respFromEDRMethod: 'EDR (R-peak amplitude modulation)'
        }
      };
      /* PER-BEAT INTERVALS ON THE BUS (INTERVAL-SERIES-EXPORT).
         ECGDex computed RR for every beat and let it leave only through the app's ⬇ RR button — a
         human clicking, producing a file. Nothing headless could reach it: not the Integrator, not
         trio-batch, not any analysis. The cross-node feed was 5-minute epoch aggregates, so every
         question about beat timing had to re-run the DSP.

         That matters beyond convenience. The published joint clock-skew framework — Abdessalem K.
         (2026), "A software-only framework for synchronization of independently clocked cardiac-linked
         biomedical signals", Meas Sci Technol
         (doi:10.1088/1361-6501/ae6a09) — reduces the CLOCK-ONLY term of its synchronisation error to
         0.2-0.4 ms from IBI SEQUENCES ALONE (the clock-only residual, NOT end-to-end accuracy: total
         IBI RMSE after correction is 3.254-4.219 ms) — and this suite has three interval sources (chest RR, arm PPI, finger
         PPI) and exported none of them, which is why its alignment work has been fighting +/-45 s
         plateaus. */
      out.timeseries = {
        ...postureRuleKey(r),
        // The share of the night that the strap rows cover. Present only when rows are absent.
        ...(r._accEx && r._accEx.motionCoverage ? { motionObservedPct: r._accEx.motionCoverage.observedPct } : {}),
        // The rows that the sum of the stamps added or left out. Present only when that test acted.
        ...(r._accEx && r._accEx.motionCoverage && r._accEx.motionCoverage.rowsAdded != null
          ? { motionRowsAdded: r._accEx.motionCoverage.rowsAdded, motionRowsLeftOut: r._accEx.motionCoverage.rowsLeftOut }
          : {}),
        doc: 'Per-5-min-epoch aggregates — the primary cross-node feed (posture rides on epochs[].position; motionIndex = chest-ACC activity, night-normalised median→0 p95→100, null where the ACC did not observe that epoch; vlf·lf·hf·totalPower are absolute band powers in ms² on ONE scale, mirroring the night-level frequency block, so tp = vlf+lf+hf holds per epoch and a consumer can form VLF/LF or normalized units without a collapsed denominator — lfhf alone cannot see the VLF band where CVHR lives).',
        // §D2: the internal epoch already carried `resp` (ls.respRate) — this map dropped it, so no
        // per-epoch respiration ever reached the bus. It is the per-epoch series any cross-node
        // respiration work needs (a night median cannot be correlated against anything).
        // …and the SAME shape of loss applied to motion: the chest-ACC activity index was computed for
        // the staging vote and never left that block, so ECGDex published no motionIndex while PpgDex
        // and OxyDex both do — the correlated-TCH motion-ρ leg ran on two corners, not three. Measured
        // over the 2026-07-16..26 corpus, all 11 nights folded "ECGDex … 0 motion" with the H10 ACC
        // sitting right there in `rec.deviceACC`. Null (not 0) where the ACC observed nothing: "no
        // accelerometer covered this epoch" is not "the body was still".
        epochs: (r.epochs || []).map(function (e) {
          var _ax = r._accEx; // analyze() carries it on its return; it is NOT a local here
          var _mot = _ax && _ax.motionByTMin ? _ax.motionByTMin.get(e.tMin.toFixed(1)) : undefined;
          /* ALL FOUR BANDS ride here, not just the ratio (DEEP-STAGE-DESAT-CONFOUND §9, and
             DEEP-AUDIT-2026-07-11 §10 applied one level down). The epoch already carried vlf/lf/hf/tp;
             this map published only `lfhf`, which is structurally blind to the VLF band — so a consumer
             could not see cyclical-variation-of-heart-rate at all. CVHR is a 20–45 s oscillation ⇒
             0.022–0.05 Hz, and VLF is banded f < 0.04 (:1120), so its power lands in VLF while
             lfhf = LF/HF excludes VLF by construction. Measured on 38 nights: `lfhf` separates
             desat-overlapping Deep epochs from clean ones by −0 % (AUC 0.477, CI spans 0.5) while
             `vlf/lf` separates by +78 % (AUC 0.610, CI excludes 0.5).

             WHY THE WHOLE SET AND NOT JUST vlf+lf. §10 is the precedent and the warning: emitting
             lf/hf WITHOUT totalPower is what collapsed HRVDex's normalized-units denominator
             (hf/(totalPower − vlf)) and surfaced HF n.u. = 125,000,000 %. A partial band set is a
             known-harmful shape in this codebase, so the per-epoch series now mirrors the night-level
             `frequency` block exactly — vlf · lf · hf · totalPower · lfhf, one scale, Task-Force
             identity tp = vlf+lf+hf holding per epoch by construction (:1133).
             The per-epoch series carries no MF/SF/ULF/VHF band — the Task-Force set here is VLF, LF,
             HF, and that is the complete set a consumer can expect. VHF (MET-8e) rides the night
             block only, outside totalPower, so the identity above still holds.

             ADDITIVE ONLY — this publishes what analyze() already computed. No metric changes, no rule
             reads it, and §9.4 explicitly does NOT ship a VLF-keyed Deep rule (measured to make the
             metric worse on base-rate grounds). This exists so the separability question is answerable
             from a committed export instead of only from a raw-corpus re-analysis. */
          return {
            tMin: e.tMin,
            tMs: ecgEpochMs(r, e),
            hr: nz(e.hr),
            ...epRateNote(e),
            rmssd: nz(e.rmssd),
            sdnn: nz(e.sdnn),
            vlf: nz(e.vlf),
            lf: nz(e.lf),
            hf: nz(e.hf),
            totalPower: nz(e.tp),
            lfhf: nz(e.lfhf),
            resp: nz(e.resp),
            /* The EXPORTED epoch is built here, separately from the internal one — so the `hrStat`
               label has to be repeated at this seam or the field never leaves the node. It did not,
               on the first attempt: the bundles carried the string and every committed golden still
               read `hrStat: undefined`. Same statistic as the internal builder (60000/mean(RR)). */
            hrStat: 'rate-of-mean',
            /* PER-EPOCH QUALITY (TRIO-ARTIFACT-GATE §1) — projected at this seam too, because the
               exported epoch is built separately from the internal one and a field added only to the
               builder never leaves the node (that is exactly how `hrStat` shipped inert the first
               time). `beats` is the epoch's NN count AFTER artifact gating, so a consumer can tell a
               118 bpm epoch backed by 590 clean beats from one backed by 40. */
            sqi: nz(e.sqi),
            beats: e.n == null ? null : e.n,
            /* …and the SECONDS those beats cover (Tern batch 121 A3). `beats` alone cannot separate a
               full 5-min window from a 20 s island inside one: the engine admits a window at 20 beats,
               and 23 beats sat on 21 s of signal in the measured case. ∅ `null` where one kept beat
               spans no interval. */
            coveredSec: e.coveredSec == null ? null : e.coveredSec,
            shortGapSec: e.shortGapSec == null ? null : e.shortGapSec,
            motionIndex: _mot == null ? null : +_mot.toFixed(1),
            // Present only where absent strap rows cost this epoch its motion value.
            ...(_mot == null && _ax && _ax.motionCoverage && _ax.motionCoverage.refused.indexOf(e.tMin) >= 0 ? { motionIndexReason: _ax.motionCoverage.reason } : {}),
            ...epochMotionVote(_mot, _ax && _ax.motionVoteReason),
            position: e.position || 'unknown',
            /* The reason rides this seam as well, because the exported epoch is built separately
               from the internal one and a field added only to the builder never leaves the node —
               that is exactly how `hrStat` shipped inert above. Present only on a refusal, so a
               measured epoch keeps a byte-stable shape. */
            ...(e.positionReason ? { positionReason: e.positionReason } : {})
          };
        }),
        sleepStages:
          lng && !amb && Array.isArray(r.stages)
            ? r.stages.map(function (s) {
                return { tMin: s.tMin, stage: s.stage };
              })
            : null
      };
      /* ATTACHED ONLY WHEN NON-EMPTY, so a record without beats carries no field rather than an empty
         array a consumer would read as "measured, and flat" — and so existing fixtures stay inert. */
      /* INTEGRATOR-COMPARATORS A3 — the firmware comparison over the night. Rich only, and only beside a
         `validation` block, so an export with no `_RR.txt` keeps its bytes. */
      const _rrEp = out.validation ? firmwareRREpochs(r) : null;
      if (_rrEp) out.validation.epochs = _rrEp;
      if (r.nn && r.nn.length && r.tt && r.tt.length === r.nn.length) {
        out.timeseries.rr = {
          doc: "Per-beat RR intervals from SELF-COMPUTED, sub-sample-refined Pan-Tompkins R-peaks, Malik-corrected (the same series the app's ⬇ RR button writes). tSec[i] is the beat time in seconds from startEpochMs; ms[i] is the interval ENDING at that beat. Beat times are EXPLICIT, never reconstructed by cumulative sum: a dropout would otherwise be closed silently and every later beat shifted. Device firmware RR is deliberately NOT this series — the H10 _HR.txt is smoothed and under-states variance.",
          n: r.nn.length,
          tSec: r.tt.map(function (v) {
            return +v.toFixed(3);
          }),
          ms: r.nn.map(function (v) {
            return Math.round(v);
          }),
          /* WHICH INTERVALS ARE MEASUREMENTS. 1 = the value was interpolated by the Malik/ectopy gate,
             not observed. Without it the series mixes the two and a consumer cannot tell — and rMSSD
             over interpolated beats is not a measurement of anything. It also exposes an honest quirk
             this export made visible: `rr[0] = rr[1] || 1000` (computeSQI), because beat 0 has no
             predecessor, so the FIRST interval is a copy and is flagged as such. */
          corrected: r.nnCorrected && r.nnCorrected.length === r.nn.length ? r.nnCorrected.slice() : null,
          /* HOW MUCH TO TRUST EACH BEAT — the fused-weight hat's `c` (TCH-FUSED-ROBUST-HAT).
             density × SQI vs the record's own medians, AF-safe (a real fast rhythm keeps clean QRS ⇒
             c≈1); low only where beat-density is an upper outlier AND SQI is depressed, i.e. a
             spurious-detection burst. Distinct from `corrected` (an interpolation FLAG) and from
             epochs[].sqi (a 5-min mean): this is the per-beat weight `tchSigmasFused` multiplies in.
             Surviving beats are ≥0.5 — below that the beat was dropped, not down-weighted. */
          conf: r.nnConf && r.nnConf.length === r.nn.length ? r.nnConf.slice() : null
        };
        if (out.timeseries.rr.corrected) out.timeseries.rr.corrected[0] = 1;
      }
      out.sleep = amb
        ? { suppressed: true, suppressedReason: (r.sleepSuppressed && r.sleepSuppressed.suppressedReason) || 'high-activity / ambulatory', stages: null }
        : lng
          ? { totalSleepMin: nz(r.totSleep), stageMinutes: r.stageMin || null, unstagedMin: nz(r.unstagedMin), stagesReason: r.stagesReason || null }
          : null;
      // ECGDEX AUDIT F — the Integrator's adaptEnvelopeNode('ECGDex') reads json.apnea.cvhrIndex and
      // json.hrvStability.mean_lnRMSSD_slope, but this orchestrate-routed rich export OMITTED both
      // blocks — so a nocturnal ECG fused DIFFERENTLY by ingest route (the app's ⬇JSON button, which
      // runs buildV2, carried CVHR/slope; a raw-file→OverDex route did not).
      // MIRRORS ecgdex-app.js buildV2 field-for-field (same `r`, same reportable:false ambulatory
      // handling, same null cases when r.cvhr/r.hrvStab are absent) — honoring this builder's own
      // SHARED-SHAPE no-divergence mandate (ppgBuildNodeExport carries the sibling out.apnea).
      // 2026-07-31: the mandate had drifted — `cpc` shipped here (#580) but not in buildV2, so the
      // app's own ⬇JSON export omitted the very metric §9 validated. Both now carry it.
      // The Integrator also read json.apnea.estimatedAHI.value; that field is retired (§10) and the
      // read is left in place upstream, where it degrades to null. See the FOLLOWUPS brief.
      var p = r.profile || {};
      out.apnea = amb
        ? {
            reportable: false,
            suppressedReason: (r.apneaSuppressed && r.apneaSuppressed.suppressedReason) || 'ambulatory — CVHR invalid under exercise',
            cvhrIndex: null,
            onCPAP: !!p.cpap,
            method:
              'CVHR (Hayano) + CPC (Thomas 2005) — WITHHELD: recording is ambulatory/awake-active, exercise HR dynamics read as cardiogenic oscillation. Mirrors the R5 null-model pattern (index withheld with a reason, never fabricated).'
          }
        : lng
          ? {
              cvhrIndex: r.cvhr.index,
              cvhrEvents: r.cvhr.events.length,
              onCPAP: !!p.cpap,
              /* `method` RE-WRITTEN 2026-07-31 (ECGDEX-CARDIOPULMONARY-COUPLING §10). It read
                 "CVHR/cardiopulmonary-coupling proxy (Hilmisson 2019) — ECG-only, screen not
                 diagnosis": half of it named a coupling computation that did not exist until #580,
                 and the whole of it implied this block estimates apnea burden. It now names what IS
                 computed and states the one validated relationship WITH its measured strength, so a
                 consumer sees how weak the link is instead of inferring one from a citation.
                 `estimatedAHI` + `riskCategory` are REMOVED, not nulled — a null field invites
                 someone to fill it, which is how the AHI-labelled proxy arrived. */
              method:
                'CVHR index (cyclic variation of HR, Hayano) + CPC band shares (Thomas 2005). NOT an apnea–hypopnea index: against device-scored residual AHI over 39 paired nights the CVHR index did not track it (r = −0.151, p = 0.36); only cpc.hfcPct did (r = −0.408, p = 0.009). Screen-adjacent signal, not diagnosis.',
              /* CPC (Thomas 2005) — the half of the FORMER `method` string that had no implementation
                 until 2026-07-30. Exported UNREGISTERED and UNBADGED on purpose: it is here so the
                 published bands can be validated against device-scored residualAHI across the paired
                 CPAP nights, which is the evidence a badge would have to rest on. Per
                 ECGDEX-CARDIOPULMONARY-COUPLING §6, no tier above `emerging` before that passes, and
                 §9.4 of DEEP-STAGE-DESAT-CONFOUND still governs: nothing about `Deep` moves on this.
                 Shares are of COUPLING POWER, not of sleep time, and are only interpretable against
                 the uncorrelated-noise null measured for this estimator (VLFC 1.6 / LFC 23.6 /
                 HFC 74.8 %) — a band share is not "percent of the night". */
              cpc: r.crc && r.crc.cpc ? r.crc.cpc : null,
              surgeEscalationPct: r.surgeEsc ? r.surgeEsc.escalationPct : null
            }
          : null;
      /* The index's DENOMINATOR travels with it (DEEP-AUDIT-VI F3): `cvhrIndex` is events per
         hour of OBSERVED recording (nnRes.activeSec), not per hour of wall span, and a consumer
         reading "N /h" should be able to see which hours. Attached only when the index was
         computed — a refusal (N<60, implausible span) carries no basis, and the no-null-key
         discipline keeps the common export byte-stable on the refusal path. */
      if (out.apnea && out.apnea.cvhrIndex != null && r.cvhr && r.cvhr.denomSec > 0) out.apnea.cvhrHours = +(r.cvhr.denomSec / 3600).toFixed(2);
      /* §∅ — A NULL INDEX TRAVELS WITH ITS REASON, and this block MIRRORS `buildV2` in
         `ecgdex-app.js` field-for-field (SHARED-SHAPE mandate), so the two sites move together.
         The mirror-window exclusion refuses the index when a dropout swallows most of the
         record's decision windows, and a bare `null` beside a `method` string reads as "no CVHR
         cycle occurred". The ambulatory branch carries its own `suppressedReason`, so this
         attaches only to the computed branch. */
      if (out.apnea && !r.ambulatory && out.apnea.cvhrIndex == null && r.cvhr && r.cvhr.reason) out.apnea.cvhrReason = r.cvhr.reason;
      if (out.apnea && !r.ambulatory && r.surgeEsc && r.surgeEsc.escalationReason) out.apnea.surgeEscalationReason = r.surgeEsc.escalationReason;
      out.hrvStability = r.hrvStab
        ? {
            sigma_lnRMSSD_slope: r.hrvStab.sigma_lnRMSSD_slope,
            var_lnRMSSD_slope: r.hrvStab.var_lnRMSSD_slope,
            mean_lnRMSSD_slope: r.hrvStab.mean_lnRMSSD_slope,
            classification: r.hrvStab.classification,
            windows: r.hrvStab.nWindows,
            ref: 'Li & Kiyono 2026 Sensors 26(4):1118 [CC BY 4.0]',
            interpretation: 'slope<0 stabilizing (favourable) · slope>0 rising instability (glycemic-risk signal)',
            series: r.hrvStab.series
          }
        : null;
    }
    return out;
  }

  // Headless public surface — parse → analyze (REAL Pan-Tompkins pipeline, no Worker)
  // → shared node-export. Accepts a Polar Sensor Logger `*_ECG.txt` string, {text}, an
  // already-parsed rec {int16,fs}, or the canonical ecg SignalFrame {samples:Float32Array,fs,t0Ms}.
  /* A caller-supplied `source` is a machine TAG, never an input name. The export scrub decides
     `recording.source` by SHAPE (`export-schema.js` `_tagNotPath`), so a label with no path
     separator and no dotted extension survives a scrubbed export — row
     `2026-11-08-the-scrub-source-guard-keeps-an-extensionless-filename`. A name and a tag cannot be told
     apart by shape, so the WRITER decides: this node takes only its own kebab-case tag form and
     keeps its parser's tag otherwise. EXPORT-SOURCE-KEY-KINDS §3 — the boundary guard stays the
     tripwire and stops being the remedy. A caller holding a file NAME has no route here.
     The refused value is never copied anywhere. */
  var _SRC_TAG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  function _sourceTag(v) {
    return typeof v === 'string' && v.length <= 40 && _SRC_TAG_RE.test(v);
  }

  /* `compute` splits in two, so the RESULT object the app's export payload reads is reachable
     headlessly. `ecgComputeResult` is the sibling of `PulseDex.computeResult`: without it no
     committed fixture can reach `ecgBuildSummaryExport`, because only the app had an `r`. */
  function compute(input, opts) {
    opts = opts || {};
    const r = ecgComputeResult(input, opts);
    return ecgBuildNodeExport(r, opts);
  }

  function ecgComputeResult(input, opts) {
    opts = opts || {};
    var rec;
    if (input && input.samples != null && input.samples.length != null && !Array.isArray(input.samples.ch)) {
      // Canonical ecg SignalFrame (signal-frame.js): single-channel samples (Float32Array|Int16Array|number[])
      // + fs/t0Ms/offsetMin on the frame. signal-orchestrate.emitEcgNodeExport hands this STRAIGHT to
      // compute() (the §1/§4#2 compute()-shape contract — accept the canonical frame, not only {text}).
      // Rebuild the analyze-rec DIRECTLY from the frame's own samples (the polar-h10-ecg adapter already
      // ran ECGDex.parseECG — do NOT re-parse). Int16 is what analyze's SQI/rail checks expect, so coerce.
      var s = input.samples,
        N = s.length,
        int16 = s instanceof Int16Array ? s : new Int16Array(N),
        absentRuns = [];
      if (!(s instanceof Int16Array)) {
        absentRuns = _nonFiniteRuns(s);
        for (var i = 0; i < N; i++) {
          var vv = Math.round(s[i]);
          int16[i] = vv > 32767 ? 32767 : vv < -32768 ? -32768 : vv;
        }
      }
      /* §∅ — the SignalFrame twin of the parser's fallback: a canonical frame that arrives without
         `fs` gets the H10's nominal 130, which is a guess about a stream that may not be an H10 at
         all. Labelled rather than silently assumed, same vocabulary as the parser. */
      var fs = input.fs != null ? input.fs : 130;
      /* A frame that carries its parser's own label keeps it (Tern batch 162 F2): the H10 adapter
         passes `assumed` for a file with blank counters, and the rate stays the same 130. */
      var fsSource = input.fs != null ? (input.fsSource != null ? input.fsSource : 'caller') : 'assumed';
      /* ── THE PARSED RECORD CROSSES THE FRAME BOUNDARY WHOLE (HF-1; PpgDex has the same rule) ─────
         The H10 adapter ran `parseECG`, and this branch then built the record again from a fixed key
         list. Each key outside the list was lost: `gaps`, `devMsAt`, `tMsAt`, `hostAxis`,
         `blankingSpans`, `endEpochMs`. Made-up input: 50 min with a 20 min hole. The text road gave 6
         windows and the last one opened at 22:42:20. The frame road gave 5, the last one at 22:22:20.
         The adapter now sends the record beside `samples` (`parsedRec`).
         THE RECORD WINS ONLY WHILE IT STILL DESCRIBES THE FRAME: the sample array is the same object,
         and the rate and the start are the same values. A step that replaces one of them makes the
         record a description of other samples. */
      var pr = input.parsedRec;
      var prSame = !!pr && pr.int16 === s && (input.fs == null || pr.fs === input.fs) && (input.t0Ms == null || pr.t0Ms === input.t0Ms);
      if (prSame) rec = Object.assign({}, pr);
      else {
        /* ∅ A frame with no parsed record cannot know its holes or its blanking, so both are null and
           the reason goes on the export. An empty list would say that a scan ran and found none. */
        rec = {
          int16: int16,
          fs: fs,
          fsSource: fsSource,
          gaps: input.gaps || null,
          t0Ms: input.t0Ms != null ? input.t0Ms : null,
          offsetMin: input.offsetMin != null ? input.offsetMin : null,
          durSec: N / (fs || 130),
          blankingSpans: null,
          blankingSpansReason: 'signal frame without a parsed record that agrees with it: holes, clock steps and blanking were not read',
          seamsSidecar: input.seamsSidecar || null,
          recordedSeams: input.recordedSeams || null,
          recordedSeamsReason: input.recordedSeamsReason || null
        };
      }
      // what the adapter, the orchestrator or the caller adds to the frame, on both roads
      rec.source = _sourceTag(opts.source) ? opts.source : 'signal-frame';
      rec.deviceRR = input.deviceRR || null;
      rec.deviceHR = input.deviceHR || null;
      rec.deviceACC = input.deviceACC || null;
      rec.accFs = input.accFs || null;
      if (absentRuns.length) rec.blankingSpans = (rec.blankingSpans || []).concat(absentRuns);
    } else if (input && input.int16 != null && input.fs != null) {
      rec = input; // already a parsed rec (app / synthetic / test path)
    } else {
      var txt = typeof input === 'string' ? input : input && typeof input.text === 'string' ? input.text : input && input.samples && typeof input.samples.text === 'string' ? input.samples.text : null;
      if (txt == null) throw new Error('ECGDex.compute: need a Polar Sensor Logger *_ECG.txt string, {text}, a parsed rec {int16,fs}, or an ecg SignalFrame {samples:Float32Array,fs}.');
      /* §3.2 — `opts.runsText`, else `input.runsText` beside `input.text`: the `_ECGRUNS.txt` bytes when
         the caller has them. Absent, the call is the 1-arg parse it always was. */
      /* `input` is non-null here (a null input has no `txt` and threw above), and a string input reads
         `.runsText` as undefined, so no `input &&` guard: the guard was dead, and an `&&` that no input can
         flip is a mutant no test can kill. */
      var rt = typeof opts.runsText === 'string' ? opts.runsText : typeof input.runsText === 'string' ? input.runsText : null;
      /* …and `_ECGSEAMS.txt` on the same footing (SEAM-SIDECAR-CONSUMPTION §4). Either sidecar alone
         is enough to take the 2-arg path, and NEITHER leaves the call the 1-arg parse it always was. */
      var st = typeof opts.seamsText === 'string' ? opts.seamsText : typeof input.seamsText === 'string' ? input.seamsText : null;
      rec = rt || st ? parseECGText(txt, { runsText: rt, seamsText: st }) : parseECGText(txt);
    }
    if (_sourceTag(opts.source)) rec.source = opts.source;
    if (opts.offsetMin != null && rec.offsetMin == null) rec.offsetMin = opts.offsetMin;
    var r = analyzeSettled(rec, null, opts.epochWindow);
    if (r.offsetMin == null && rec.offsetMin != null) r.offsetMin = rec.offsetMin; // carry zone (analyze doesn't propagate it)
    return r;
  }

  global.ECGDSP.parseECG = parseECGText;
  global.ECGDSP.parseECGLines = parseECGLines; // bounded/streaming callers (Node fold path)
  /* THE SAMPLE-FRAME OVERLAP RULE, exported beside the parser that produces the spans. It was
     written with `parseEcgRuns` and then called by nobody: this node's own epoch path converts the
     spans to the SECONDS frame its windows use (`_blankSec`), so the sample-frame form had no
     consumer inside the node. It has one outside it — a consumer that derives beats from
     `_ECG.txt` itself holds RR intervals as SAMPLE index pairs, which is the frame the box wrote
     the runs in, and converting them to seconds only to compare would introduce a rounding the
     box's own numbers do not have. Exported rather than copied: a second body would drift, and a
     half-open predicate is exactly where an off-by-one hides. `analyze` does not call it, so
     `computeHash` moves without any number moving. */
  global.ECGDSP.intersectsRun = _intersectsRun;
  /* THE TWO HALVES OF THE TIMING WALK, exported because the APP LANE IS A CONSUMER (DEEP-AUDIT-VI F2)
     — not merely for assertability. `ecgdex-app.js` builds its streaming Worker from
     `ecgTimingScan.toString()` and calls `ecgTimingResolve` on the scan the Worker ships back, so
     these two are the app's parser as much as the headless one's. A change here changes both lanes,
     which is the entire point: the app used to carry a hand-written mirror that was 96–320 ppm off. */
  global.ECGDSP.ecgTimingScan = ecgTimingScan;
  global.ECGDSP.ecgTimingResolve = ecgTimingResolve;
  global.ECGDSP.parseDeviceRR = parseDeviceRR;
  global.ECGDSP.parseDeviceHR = parseDeviceHR;
  global.ECGDSP.parseDeviceACC = parseDeviceACC;
  global.ECGDSP.planCompanionGraft = planCompanionGraft; // §10.4 — pure, so the graft rule is gateable
  global.ECGDSP.hrvStability = hrvStability; // DEEP-AUDIT-II #39 — pure, so the per-window epoch count n is gateable
  /* TRIO-ARTIFACT-GATE §1 — pure, so "an absent per-beat SQI yields a null epoch sqi, never a
     clean-looking 1" is reachable. Attached to ECGDSP (the surface the suite consumes) rather than to
     ECGDex: the first attempt put it on ECGDex, and the three legs that depend on it SKIPPED silently
     while the group still read 10/10 green. A leg that cannot run is not a gate. */
  global.ECGDSP.epochEngine = epochEngine;
  global.ECGDSP.baevskySeries = baevskySeries; // ∅ D7 — the one interval set of the three callers
  global.ECGDSP.baevskyGeom = baevskyGeom; // FOLLOWUP-FINDINGS P4 — ONE source for both node-export builders (app buildV2 + orchestrate); pure, so the two are gateable against each other
  global.ECGDSP.compute = compute;
  global.ECGDSP.axisEndSec = axisEndSec;
  global.ECGDSP.edrAgreementVerdict = edrAgreementVerdict;
  global.ECGDSP.rraccSnrDb = EC_RRACC_SNR_DB;
  global.ECGDSP.analyzeSettled = analyzeSettled; // the app's road and `compute`'s road, one floor
  global.ECGDSP.settlePlan = settlePlan;
  global.ECGDSP.computeResult = ecgComputeResult; // the `r` that `buildSummaryExport` reads — the fixture's only road to it
  global.ECGDSP.buildNodeExport = ecgBuildNodeExport;
  global.ECGDSP.buildSummaryExport = ecgBuildSummaryExport; // the app's old `buildV2`, headless and fixture-backed
  global.ECGDSP.buildSeriesExport = ecgBuildSeriesExport;
  global.ECGDSP.fsReadable = ecgFsReadable;
  global.ECGDSP.accRespAt = ecgAccRespAt;
  // ONE namespaced global (brief §1A). ECGDex leaks nothing bare (the whole DSP is in this
  // IIFE) → no __DEX_NAMESPACED__ suppression gate needed; this is an explicit named global,
  // collision-free in the co-load realm. Standalone bundles still read ECGDSP.
  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST — reload ECGDex's OWN ganglior.node-export as a review-mode
  //  clinical VIEW (SELF-INGEST-FOLLOWUPS · ECGDex pass, EXPORT-INERT). ECGDex
  //  already emits a RICH node-export (buildV2 / exportSummary: recording +
  //  quality + hrv + epochs) AND a light one (exportGanglior: recording + events)
  //  — both schema.node 'ECGDex'. This reader accepts EITHER, single or a
  //  recordings[] multi wrapper, and returns whatever derived layer is present
  //  VERBATIM. PURE + DOM-FREE; never recomputes, never re-stamps (§3).
  // ═══════════════════════════════════════════════════════════════════════════
  function ecgLoadOwnExport(json) {
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a raw Polar H10 *_ECG.txt, or ECGDex\u2019s own .json export.' };
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'ECGDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-ECGDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    var carrier = Array.isArray(json.recordings) ? json.recordings : [json];
    var elements = carrier.map(function (el) {
      var e = JSON.parse(JSON.stringify(el));
      e._fromExport = true;
      e._reviewMode = true;
      return e;
    });
    /* ∅ §6 — the former `((a && a.tMs) || 0)` key read a `t`-only event as 1970-01-01, so an
       event this path cannot place LED the reloaded timeline. The shared key rebuilds the stamp from
       the element's own `recording.startEpochMs`, rolling past midnight, and keeps an unplaceable
       event last. Each element sorts under ITS OWN anchor, and the elements arrive chronological, so
       no anchor stands in for another. */
    var _evAnchor = function (el) {
      return el && el.recording ? el.recording.startEpochMs : null;
    };
    var evAll = Array.isArray(json.ganglior_events) ? DexClock.sortEventsByClock(json.ganglior_events, _evAnchor(json)) : [];
    if (!evAll.length)
      carrier.forEach(function (el) {
        if (Array.isArray(el.ganglior_events)) evAll = evAll.concat(DexClock.sortEventsByClock(el.ganglior_events, _evAnchor(el)));
      });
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
      recording: (carrier[0] && carrier[0].recording) || json.recording || null,
      hrv: (carrier[0] && carrier[0].hrv) || json.hrv || null,
      quality: (carrier[0] && carrier[0].quality) || json.quality || null,
      crossNight: json.crossNight || null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: elements.length > 1,
      raw: json
    };
  }

  global.ECGDex = global.ECGDex || {
    compute: compute,
    parseECG: parseECGText,
    parseECGLines: parseECGLines,
    analyze: analyze,
    genSynthetic: genSynthetic,
    computeResult: ecgComputeResult, // text|frame|rec → the `r` that buildSummaryExport reads
    buildNodeExport: ecgBuildNodeExport,
    buildSummaryExport: ecgBuildSummaryExport, // the app's old `buildV2`
    buildSeriesExport: ecgBuildSeriesExport,
    buildMeasurementBlocks: ecgBuildMeasurementBlocks, // roadmap §12 — the builder seam, so the plants can reach it
    _build: ecgBuildNodeExport,
    parseDeviceRR: parseDeviceRR,
    parseDeviceHR: parseDeviceHR,
    parseDeviceACC: parseDeviceACC,
    accMount: global.ECGDSP.accMount, // the adapter `polar-h10-ecg` reads it here
    coverage: ecgCoverage, // INTEGRATOR-GAP-AWARE-OVERLAP part 2 — pure, so the segment derivation is gateable
    planCompanionGraft: planCompanionGraft // §10.4 — pure, so the graft rule is gateable
  };
  global.ECGDex.loadOwnExport = ecgLoadOwnExport; // SELF-INGEST reload (review-mode clinical view)
  // scrub-for-sharing → the SHARED dexScrubExport (D1); lazy delegate, co-load order irrelevant.
  global.ECGDex.scrubExport = function (env) {
    if (global.DexExport && typeof global.DexExport.scrubExport === 'function') return global.DexExport.scrubExport(env);
    if (typeof global.dexScrubExport === 'function') return global.dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('ECGDex export refused: the shared scrub did not load.');
  };
})(window);

// ESM-MIGRATION: ecgdex-dsp is now a DUAL-MODE module. The IIFE above still attaches window.ECGDSP /
// window.ECGDex — the headless node API AND every classic co-load consumer (the orchestrators, both
// test runners, and the raw analysis workers, which classic-load this file via tools/build-core.js
// `classicify`). These re-exports let the owned ESM bundle's ecgdex-app.js `import { ECGDSP }` instead
// of reading window. The inlined WORKER_SRC in ecgdex-app.js is a hermetic string (references no module
// binding), so this export does not touch the worker realm.
export const ECGDSP = window.ECGDSP;
export const ECGDex = window.ECGDex;
