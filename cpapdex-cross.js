/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · CROSS-NIGHT ANALYTICS ENGINE  (cpapdex-cross.js)
   ────────────────────────────────────────────────────────────────────────
   ONE pure helper, duplicated locally per app (suite convention — same math as
   oxydex-cross.js / ppgdex-cross.js / ecgdex-cross.js, BYTE-IDENTICAL crossNight
   so the P12 cross-Dex drift gate holds). Computes, across loaded nights, per
   outcome metric:
     1. central tendency + spread (n, mean, SD, median, IQR, min/max, CV%)
     2. trend — OLS slope vs night-index AND vs real date (uneven gaps), R²,
        + a Mann–Kendall non-parametric test (τ, p) for short series
     3. significance — n≥7 first-half vs second-half delta + bootstrap 95% CI
     4. personal baseline + per-night z-scores (|z|≥Z_HEADLINE flagged)
     5. coverage-weighting (each night weighted by therapy-hour completeness)

   CPAP trend metrics are OUTCOMES with a clear good-direction — residual AHI,
   usage hours, large-leak %, central-apnea index, and ODI (only the nights an
   oximeter was attached). Delivered PRESSURE is a therapy SETTING, not an
   outcome, so it is deliberately NOT trended here (a rising pressure is not
   "worse"). Input series = [{ x:nightIdx, t:t0Ms, v:value, w:coverageWeight }].
   Clock Contract: t0Ms is floating; dates rendered via getUTC*.
   Exposes window.CPAPCross.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  // Physiology-kernel constants. In a bundle/browser realm kernel-constants.js is already
  // co-loaded and DexKernel is a global. Under CommonJS nothing has loaded it, so pull it
  // in for its side effect — it self-registers on globalThis (it is already dual-realm) —
  // which makes the bare `DexKernel` reads below resolve. Without this, requiring this
  // module threw and buildLongitudinal() silently produced crossNight:null (brief §F5).
  // CrossNightEnvelope stays OPTIONAL: it is behind a truthiness guard and simply absent
  // under CommonJS, which selects the local (non-envelope) code path by design.
  if (typeof DexKernel === 'undefined' && typeof require !== 'undefined') {
    try {
      require('./kernel-constants.js');
    } catch (_e) {
      /* browser/bundle realm — already global */
    }
  }

  const r1 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 10) / 10);
  const r2 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
  const r3 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 1000) / 1000);

  function wmean(vals, w) {
    let s = 0,
      sw = 0;
    for (let i = 0; i < vals.length; i++) {
      s += vals[i] * w[i];
      sw += w[i];
    }
    return sw ? s / sw : NaN;
  }
  function mean(a) {
    let s = 0;
    for (const v of a) s += v;
    return a.length ? s / a.length : NaN;
  }
  /* Coverage-WEIGHTED sample SD — the companion wmean always needed (DEEP-AUDIT-II §9.1).
     CV% was `100 * sd(vals) / wmean(vals, w)`: an UNWEIGHTED spread over a WEIGHTED centre, so a
     night the envelope had deliberately down-weighted still contributed its full deviation. On
     routine CPAP partial-use that read 74.6 % where the consistent figure is 49.8 %. It also
     breached the spec in writing — CROSSNIGHT-ENVELOPE-SPEC §3: low-quality items are "down-weighted
     in EVERY fit/aggregate via `weight`". `ols(idx, vals, w)` one line below already passed weights;
     only the spread did not.
     Reliability-weight form: V1 = Σw, V2 = Σw²; s² = Σw(x−m_w)² / (V1 − V2/V1).
     With UNIFORM weights V1 = n and V2 = n, so the denominator is exactly n−1 — it reduces to the
     Bessel-corrected sd() below, bit for bit. That is why every existing fixture holds: the whole
     crossnight suite feeds a uniform weight vector, which is also why this was never exercised. */
  /* §∅ — AN UNDEFINED WEIGHTED SD IS ABSENT, NEVER 0. Two cases produce no number: fewer than two
     observations, and an effective sample size of one (all the weight on a single night, which is a
     real one-recording night). Both used to return `0`, and 0 is an in-band LEGAL value here — it
     reads as "this series has no variability at all", the strongest dispersion claim the scale
     carries, from data that supports none. `null` is the honest answer, and `r1(null)` is already
     `null`, so `sd` publishes an absence. Every caller below now tests for it. The sibling `median`
     and `quantile` in this file already refuse an empty input, so this closes the one estimator
     that did not. */
  function wsd(vals, w) {
    if (vals.length < 2) return null;
    const m = wmean(vals, w);
    let V1 = 0,
      V2 = 0,
      acc = 0;
    for (let i = 0; i < vals.length; i++) {
      const wi = w[i];
      V1 += wi;
      V2 += wi * wi;
      const d = vals[i] - m;
      acc += wi * d * d;
    }
    const denom = V1 > 0 ? V1 - V2 / V1 : 0;
    return denom > 0 ? Math.sqrt(acc / denom) : null;
  }
  function sd(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    let s = 0;
    for (const v of a) {
      const d = v - m;
      s += d * d;
    }
    return Math.sqrt(s / (a.length - 1));
  }
  function median(a) {
    if (!a.length) return NaN;
    const b = [...a].sort((x, y) => x - y),
      n = b.length;
    return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
  }
  function quantile(a, q) {
    if (!a.length) return NaN;
    const b = [...a].sort((x, y) => x - y),
      p = (b.length - 1) * q,
      lo = Math.floor(p),
      hi = Math.ceil(p);
    return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (p - lo);
  }

  // OLS slope/intercept/R² of y vs x (weighted)
  function ols(x, y, w) {
    const n = x.length;
    if (n < 2) return { slope: null, intercept: null, r2: null };
    let sw = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      syy = 0;
    for (let i = 0; i < n; i++) {
      const wi = w ? w[i] : 1;
      sw += wi;
      sx += wi * x[i];
      sy += wi * y[i];
      sxx += wi * x[i] * x[i];
      sxy += wi * x[i] * y[i];
      syy += wi * y[i] * y[i];
    }
    const den = sw * sxx - sx * sx;
    /* ∅ THE DEGENERACY TEST IS RELATIVE, because `den` carries the SCALE of the x values. A channel
       with no variance reaches `den === 0` only where x is exact in binary: 600 samples of 0.5 give
       exactly 0, and 600 samples of 0.4 give -1.9e-9, which clears an ABSOLUTE 1e-12 floor and then
       fits a slope of 0.021 out of rounding noise alone. A flat or dead BLE channel is a real
       live-capture case, so that slope reaches a card. Against the scale of the sums the two flat
       series read 0 and 3.3e-14, while a respiratory waveform reads 0.999 — five orders of magnitude
       of separation, and the ratio is free of the amplitude. Measured 2026-11-25 on those three
       series. `!(x > y)` also answers null for a NaN. */
    if (!(Math.abs(den) > 1e-9 * Math.abs(sw * sxx))) return { slope: null, intercept: null, r2: null };
    const slope = (sw * sxy - sx * sy) / den,
      intercept = (sy - slope * sx) / sw;
    const num = sw * sxy - sx * sy;
    /* ∅ API sweep F066 — a y series with no variance explains nothing and leaves nothing unexplained,
       so R² has no value. A `|| 1e-12` stand-in for the zero denominator published 0 as a measured fit. */
    const yDen = sw * syy - sy * sy;
    if (!(Math.abs(yDen) > 1e-9 * Math.abs(sw * syy))) return { slope, intercept, r2: null };
    const r2v = (num * num) / (den * yDen);
    return { slope, intercept, r2: Math.max(0, Math.min(1, r2v)) };
  }

  // Mann–Kendall τ + normal-approx two-sided p
  function mannKendall(y) {
    const n = y.length;
    // ∅ API sweep F067 — no pair was examined below three points, so S is absent, like tau and p.
    if (n < 3) return { tau: null, p: null, S: null };
    let S = 0;
    for (let i = 0; i < n - 1; i++)
      for (let j = i + 1; j < n; j++) {
        const d = y[j] - y[i];
        S += d > 0 ? 1 : d < 0 ? -1 : 0;
      }
    /* Equal values take variance from S, so each group of t equal values subtracts its own
       term. Without it, 58 58 58 64 64 64 read p 0.133, not 0.081 (exact: 0.100). */
    const ties = new Map();
    for (const v of y) ties.set(v, (ties.get(v) || 0) + 1); // absence-ok: a tally starts at 0
    let tieTerm = 0;
    for (const t of ties.values()) tieTerm += t * (t - 1) * (2 * t + 5);
    const varS = (n * (n - 1) * (2 * n + 5) - tieTerm) / 18;
    let z = 0;
    if (S > 0) z = (S - 1) / Math.sqrt(varS);
    else if (S < 0) z = (S + 1) / Math.sqrt(varS);
    const p = 2 * (1 - normCdf(Math.abs(z)));
    const tau = S / (0.5 * n * (n - 1));
    return { tau: r2(tau), p: r3(Math.max(0, Math.min(1, p))), S };
  }
  function normCdf(x) {
    return 0.5 * (1 + erf(x / Math.SQRT2));
  }
  function erf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x >= 0 ? y : -y;
  }

  /* XW-1 (Tern batch 233 F-2) — below this many points the Mann-Kendall test cannot reach
     significance, so the label is `insufficient`, never `stable`. It equals
     `CrossNightEnvelope.MK_MIN_N`; the test "XW-1 · every engine shares MK_MIN_N" pins the two. */
  const MK_MIN_N = 4;

  // bootstrap 95% CI on (second-half mean − first-half mean)
  /* XW-1 (F-4) — THE DELTA USES THE SAME WEIGHTS AS THE MEAN BESIDE IT. The engine publishes
     `wmean(vals, w)`, but this delta read no weight, so a down-weighted partial night moved the
     half means at full weight. Each half mean and each resample now carry the weight of the item
     they drew. An absent `w` weighs every item 1, which gives the unweighted delta exactly. A
     resample whose weights sum to 0 has no mean, so it leaves the distribution. */
  function bootstrapDeltaCI(vals, w) {
    const n = vals.length;
    if (n < 7) return { delta: null, ci: null };
    const wt = Array.isArray(w) && w.length === n ? w : vals.map(() => 1);
    const half = Math.floor(n / 2);
    const A = vals.slice(0, half),
      B = vals.slice(n - half);
    const wA = wt.slice(0, half),
      wB = wt.slice(n - half);
    const delta = wmean(B, wB) - wmean(A, wA);
    if (!isFinite(delta)) return { delta: null, ci: null };
    const B_iter = 1000,
      deltas = [];
    let seed = 12345;
    const rnd = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; // §9.5 — Math.imul: exact mod-2^32 multiply (bare * reached ~2.3e18 > 2^53 → low bits rounded away → entropy collapse at n≥18)
      // ∅ API sweep F130 — divide by 2^31, so a state of 0x7fffffff reads just under 1 and never indexes past the end.
      return seed / 0x80000000;
    };
    for (let b = 0; b < B_iter; b++) {
      const ra = [],
        rwa = [],
        rb = [],
        rwb = [];
      for (let i = 0; i < A.length; i++) {
        const j = Math.floor(rnd() * A.length);
        ra.push(A[j]);
        rwa.push(wA[j]);
      }
      for (let i = 0; i < B.length; i++) {
        const j = Math.floor(rnd() * B.length);
        rb.push(B[j]);
        rwb.push(wB[j]);
      }
      const d = wmean(rb, rwb) - wmean(ra, rwa);
      if (isFinite(d)) deltas.push(d);
    }
    if (!deltas.length) return { delta: r2(delta), ci: null };
    deltas.sort((a, b) => a - b);
    return { delta: r2(delta), ci: [r2(quantile(deltas, 0.025)), r2(quantile(deltas, 0.975))] };
  }

  function crossNight(series, opts) {
    opts = opts || {};
    const good = opts.good || 'up';
    /* §∅ — the global `isFinite` converts its argument, so `''`, `[]` and `false` entered as 0 and `true` as 1
       (Tern batch 76 A1). A series value is a number or it is absent; the reader is not a parser. */
    const pts = series.filter((p) => typeof p.v === 'number' && isFinite(p.v));
    const n = pts.length;
    /* XW-1 (F-6) — WEIGHTS THAT SUM TO 0 MEASURE NOTHING. `wmean` answers no mean for them, and the
       full return then published a median, a range and a slope beside a null mean. A series whose
       weights sum to 0 (or to no number) takes the absent return, the same as a series of one. */
    let sumW = 0;
    // A weight below 0 is no weight: it put the mean outside the range of the values.
    const wOf = (p) => (p.w != null ? Math.max(0, p.w) : 1);
    for (const p of pts) sumW += wOf(p);
    if (n < 2 || !(sumW > 0))
      return {
        n,
        mean: n === 1 && sumW > 0 ? r2(pts[0].v) : null,
        sd: null,
        // XC-2 (A6) — this return carries every key of the full return, so no key leaves the JSON.
        // One item gives no order statistic, no spread, no trend and no baseline: each key is null.
        median: null,
        iqr: null,
        min: null,
        max: null,
        cv: null,
        slope: null,
        slopePerDay: null,
        slopePerRecording: null,
        slopeBasis: null,
        r2: null,
        r2date: null,
        tau: null,
        p: null,
        trendDirDisagree: null,
        zLatest: null,
        zSaturated: false,
        baselineMean: null,
        baselineSd: null,
        deltaHalves: null,
        ci: null,
        trendLabel: '—'
      };
    const vals = pts.map((p) => p.v),
      w = pts.map(wOf);
    /* XS-1 — the recording axis is the item's POSITION in the population, not its rank among the
       observed points. The envelope writes `x: i` before it drops an absent value, so a series with
       one absent cell arrives with a hole in `x`; an index rebuilt from the filtered array closed
       the hole and steepened the slope (8 items, one absent: 1.21 against 1.0). The positions are
       read only when EVERY point carries one and they strictly rise as whole numbers; any other
       series keeps the rank axis, which is all it has. */
    const hasPos = pts.every((p, i) => Number.isInteger(p.x) && p.x >= 0 && (i === 0 || p.x > pts[i - 1].x));
    const idx = pts.map((p, i) => (hasPos ? p.x : i));
    const m = wmean(vals, w),
      s = wsd(vals, w);
    const med = median(vals),
      iqr = quantile(vals, 0.75) - quantile(vals, 0.25);
    // A CV needs a scale with a true zero. A series that goes below 0 has none, and its mean can be near 0.
    const cv = s != null && m !== 0 && Math.min(...vals) >= 0 ? Math.abs((100 * s) / m) : null;
    // OLS vs night index (coverage-weighted)
    const byIdx = ols(idx, vals, w);
    // OLS vs real date (days since first) honours uneven gaps
    // A NaN stamp is no date: it declared a day basis with no rate (Tern batch 76 A2).
    const haveT = pts.every((p) => Number.isFinite(p.t));
    let slopePerDay = null,
      slopePerRecording = null,
      slopeBasis = null,
      r2date = null;
    if (haveT) {
      const days = pts.map((p) => (p.t - pts[0].t) / 86400000);
      const od = ols(days, vals, w);
      slopePerDay = r2(od.slope);
      r2date = r2(od.r2);
      if (od.slope != null) slopeBasis = 'day';
    }
    /* The basis names the fit that gave a value. Stamps that are all equal have no spread, so the day fit
       is null while every stamp is present: the basis read `day` beside two null rates. */
    if (slopeBasis == null) {
      /* DEEP-AUDIT-II §9.4 — an INDEX slope is not a PER-DAY slope, and must not be shipped under the
         per-day name. This branch runs when even ONE item lacks a date or the day fit has no
         value, and it used to assign
         `byIdx.slope` — change per RECORDING — straight to `slopePerDay`, which every consumer renders
         with a `/d` suffix. A 12-recording series spanning 90 days then reported its per-recording
         change as a daily one: ~7.5x overstated, and always in the alarming direction, since the same
         delta compressed into a shorter apparent window looks steeper.
         Same rule §8.4 already applied to the footer span: report the real quantity when it is
         knowable, and say what you actually have when it is not — never present one as the other.
         So the per-day figure is null here (honestly unavailable), the index slope keeps its own
         honest name, and `slopeBasis` tells the consumer which it is holding. */
      slopePerDay = null;
      slopePerRecording = byIdx.slope != null ? r2(byIdx.slope) : null;
      if (byIdx.slope != null) slopeBasis = 'recording';
    }
    const mk = mannKendall(vals);
    // personal baseline = mean±SD of all-but-latest; z of latest
    let zLatest = null;
    let zSaturated = false;
    let baselineMean = null,
      baselineSd = null;
    if (n >= 3) {
      /* DEEP-AUDIT-II §9.2 — the personal baseline must carry the SAME weights as the centre it is
         compared against. `central.mean` is wmean(vals, w), but the baseline behind zLatest was
         mean(prior) / sd(prior): UNWEIGHTED. A 6 %-coverage night therefore moved the baseline as
         if it were a full night, and a genuine −2.4σ event on the newest night read as ordinary.
         Spec breach in writing (CROSSNIGHT-ENVELOPE-SPEC §3: low-quality items are "down-weighted
         in EVERY fit/aggregate via `weight`"). Same identity as §9.1: uniform weights reproduce the
         old numbers exactly, which is why every committed fixture holds. */
      const prior = vals.slice(0, n - 1);
      const priorW = w.slice(0, n - 1);
      const pm = wmean(prior, priorW),
        psRaw = wsd(prior, priorW);
      baselineMean = r2(pm);
      // Guard a degenerate (near-zero) baseline spread: dividing by ~0 SD explodes z to
      // absurd magnitudes (±1e8 σ) that overflow the trend card. Floor the SD relative to
      // the baseline mean and clamp the result to a sane display range.
      /* §∅ — AN ABSENT PRIOR SD CANNOT BE FLOORED INTO A SIGMA. `Math.max(null, x)` coerces the
         null to 0 and returns the floor, so an undefined baseline spread used to produce a tiny
         positive divisor, an enormous z, and a `zSaturated: true` that claims the newest night
         diverged by more than 20 sigma from a baseline that measured nothing. A saturation flag is
         a finding about a MEASURED ratio; there is no ratio here. Both fields stay null. */
      const psFloor = psRaw == null ? null : Math.max(psRaw, 1e-6 * Math.max(1, Math.abs(pm)));
      baselineSd = r1(psFloor);
      let z = psFloor == null ? null : (vals[n - 1] - pm) / psFloor;
      /* §∅ — AN UNMEASURABLE RATIO IS ABSENT, NEVER 0σ — the sibling of residue
         `2026-11-11-crossnight-z-prints-a-saturated-clamp`. This read `if (!isFinite(z)) z = 0`, so a
         baseline that produced no number at all published "the newest night sits exactly at your
         baseline". It is reachable: `crossNight` reads `p.w` without a numeric check, and ONE
         non-finite weight in the prior makes every weighted moment NaN — CPAPDex's own
         `nightWeight` answers NaN for a non-numeric usage statement, and the legacy block path
         hands it straight through, where one series read `zLatest 0` beside `baselineSd null`.
         `zLatest` keeps `null` (its `zLatest != null` readers print an em dash and `zFlag` answers
         null), and `zSaturated` stays false rather than claiming a clamp that never ran.
         Same fix as `oxydex-cross.js` (unit `oxycross`); the six clones are graded against each
         other, so a fallback in three of them is a fallback in the family. */
      if (z != null && !isFinite(z)) z = null;
      /* A SATURATED BOUND IS NOT A MEASUREMENT (residue
         `2026-11-11-crossnight-z-prints-a-saturated-clamp`). The clamp above is a DISPLAY guard, so
         AT the bound the published number stops being the ratio it names: three steady recordings
         (52.0, 52.1, 52.0 ms) plus one 94.0 ms fragment give `baselineSd` 0.1 and `zLatest` exactly
         20, where the true ratio is about 890. §∅ forbids presenting that bound as a measured sigma.
         It equally forbids `null` here, because the saturation IS the finding and an em dash would
         drop the largest divergence on the card. So the bounded number stays and `zSaturated` tells
         every consumer the number is a FLOOR on |z|, never an estimate of it. The surfaces print it
         as "≥", and the projection in `crossnight-envelope.js` is hand-picked, so the field is
         invisible to the export until it is named there too. */
      const Z_SAT = 20;
      zSaturated = z != null && Math.abs(z) > Z_SAT;
      zLatest = z == null ? null : r2(Math.max(-Z_SAT, Math.min(Z_SAT, z)));
    }
    // significance
    const boot = bootstrapDeltaCI(vals, w);
    // trend label by good-direction + Mann-Kendall significance
    /* DEEP-AUDIT-II §9.3 — the label's DIRECTION and its SIGNIFICANCE must come from the SAME test.
       `rising` was taken from the OLS slope while `signif` came from Mann–Kendall, so the sentence
       "there is a significant trend, and it is improving" was assembled from two different
       estimators. They disagree exactly where it matters: MK is rank-based and robust, OLS is
       leverage-sensitive, so a single endpoint outlier flips the slope without moving τ — the audit
       measured "improving" printed beside τ = −0.6 on 10.3 % of endpoint-outlier series.
       Direction now comes from τ, the same statistic that decided the trend was real. `slopePerDay`
       is still reported separately as the magnitude — this changes which estimator names the
       DIRECTION, not what OLS is for.
       When the two disagree in sign the series has endpoint leverage worth knowing about, so it is
       reported rather than silently resolved. */
    let trendLabel = n < MK_MIN_N ? 'insufficient' : 'stable';
    const rising = (mk.tau || 0) > 0; // §9.3 — direction from the significance test, not OLS
    const olsRising = (byIdx.slope || 0) > 0;
    /* ∅ API sweep F068 — the comparison needs both estimators. An absent tau or slope answers null, never
       a claim of agreement. A tau or slope of exactly 0 points no way, so it cannot disagree: false. */
    const dirDisagree = mk.tau == null || byIdx.slope == null ? null : !!(mk.tau && byIdx.slope) && rising !== olsRising;
    const signif = mk.p != null && mk.p < DexKernel.K.SIGNIF_P && Math.abs(mk.tau || 0) > DexKernel.K.SIGNIF_TAU;
    if (signif && n >= MK_MIN_N) {
      const improving = (good === 'up' && rising) || (good === 'down' && !rising);
      trendLabel = improving ? 'improving' : 'declining';
    }
    /* A LABEL NEEDS A MEASURED ORDER. Items with one stamp, or with no stamp, stand in the order of
       arrival, so a trend label and a change between the halves describe the list and not the nights.
       The envelope refuses both (`_shapeMetric`). The engine gives the same refusal here, because the
       fallback arm and two pages read this answer with no envelope between. tau, p and the slope per
       recording stay, and `slopeBasis` names their axis. */
    const noOrder = n >= MK_MIN_N && slopeBasis !== 'day';
    if (noOrder) trendLabel = 'insufficient';
    return {
      n,
      mean: r2(m),
      sd: r1(s),
      median: r2(med),
      iqr: r1(iqr),
      min: r2(Math.min.apply(null, vals)),
      max: r2(Math.max.apply(null, vals)),
      cv: r1(cv),
      slope: byIdx.slope != null ? r3(byIdx.slope) : null,
      slopePerDay,
      slopePerRecording,
      slopeBasis,
      r2: byIdx.r2 != null ? r2(byIdx.r2) : null,
      r2date,
      tau: mk.tau,
      p: mk.p,
      trendDirDisagree: dirDisagree, // §9.3 — OLS slope and Mann-Kendall τ point opposite ways (endpoint leverage)
      zLatest,
      zSaturated,
      baselineMean,
      baselineSd,
      deltaHalves: noOrder ? null : boot.delta,
      ci: noOrder ? null : boot.ci,
      ...(noOrder ? { trendLabelReason: haveT ? 'no-day-rate' : 'undated-item' } : {}),
      trendLabel
    };
  }

  // ── Clock Contract — floating tMs displayed via getUTC* ──
  function _p2(x) {
    return (x < 10 ? '0' : '') + x;
  }
  /* A non-finite instant is absent too: `ms == null` alone printed `NaN-NaN-NaN` (Tern batch 77 A2). */
  function fmtDateUTC(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + _p2(d.getUTCMonth() + 1) + '-' + _p2(d.getUTCDate());
  }

  // night-level ODI = desats POOLED over analyzed hours across available-oximeter sessions (null if
  // no oximeter that night). NOT a mean of the per-session rates — that would let a 40-minute nap
  // weigh as much as a 6-hour sleep. Same arithmetic as residualAHI. DEEP-AUDIT §20.
  /* Tern batch 77 A5 — when one session carried denominators, the pool dropped every session
     that had a rate but no denominator, and nothing said so. `nightOdiPool` names the count it
     left out (`excluded`, reason `no-denominator`) and the hours it pooled (`hours`), which also
     weigh the night's ODI (A4). The legacy arm states `hours: null`: nobody measured them. */
  function nightOdiPool(n) {
    if (!n || !n.sessions) return null;
    var live = n.sessions.filter(function (s) {
      return s.oximetry && s.oximetry.available && typeof s.oximetry.odi === 'number' && isFinite(s.oximetry.odi);
    });
    if (!live.length) return null;
    var desats = 0,
      hours = 0,
      pooled = 0;
    live.forEach(function (s) {
      var o = s.oximetry;
      if (typeof o.desatCount === 'number' && isFinite(o.desatCount) && typeof o.analyzedHours === 'number' && o.analyzedHours > 0) {
        desats += o.desatCount;
        hours += o.analyzedHours;
        pooled++;
      }
    });
    // 2 dp — the same precision the lane and the cross-metrics report ODI at (an unrounded quotient
    // would ship 5.99880023995201 into the crossnight series for what is a 6.00 /hr night).
    if (hours > 0)
      return {
        odi: +(desats / hours).toFixed(2),
        hours: hours,
        excluded: live.length - pooled,
        excludedReason: live.length - pooled > 0 ? 'no-denominator' : null,
        basis: 'pooled-hours',
        meaned: null
      };
    // LEGACY session objects (no lane denominators recorded) — fall back to the per-session rate,
    // which is exact for the single-session case and only approximate when several are pooled.
    var sum = 0;
    live.forEach(function (s) {
      sum += s.oximetry.odi;
    });
    /* ∅ CQX-1 F1 — A COUNT THE CODE NEVER TOOK IS NOT A ZERO. This arm ran because NO session
       stated a denominator, and it returned `excluded: 0` — a measured count of none left out —
       for sessions it never counted. `odiPoolExcluded` below read that 0 as a fact and published
       `{ sessions: 0, nights: 0, reason: 'no-denominator' }`: a reason that names the condition
       the count reports as absent. The count is `null` here, under its own token, and the arm
       names the BASIS it meaned on, because a mean over `live.length` weighs a 20-minute oximetry
       session exactly as a 6-hour one. `meaned` carries the population that mean covered, so the
       night block can state it. The value itself does not move. */
    return {
      odi: sum / live.length,
      hours: null,
      excluded: null,
      excludedReason: 'no-denominator-legacy',
      basis: 'session-mean',
      meaned: live.length
    };
  }
  function nightOdi(n) {
    var p = nightOdiPool(n);
    return p ? p.odi : null;
  }
  /* Tern batch 77 A4 — ODI is measured over the oximetry hours, not the mask-on hours, so it
     weighs by them: a night with 15 min of oximetry no longer weighs as a 6 h night. A night that
     states no oximetry hours returns `null`, and the envelope flags it, as `nightWeight` does. */
  function nightOdiWeight(n) {
    var p = nightOdiPool(n);
    return p && p.hours != null ? Math.max(0.05, Math.min(1, p.hours / CPAP_WEIGHT_CAP_H)) : null;
  }
  /* The A5 count for a run of nights: sessions left out of a pool, and the nights that lost one.
     ∅ CQX-1 F1 — and the population those two counts were MEASURED over, because a 0 beside no
     population reads as "nothing was left out" on a run of nights where nothing was ever counted.
     `pooledNights` states how many nights took the arm that can count an exclusion; the session-mean
     arm reports its own nights and the sessions it meaned under `no-denominator-legacy`, and the
     basis set names which arms produced the series a reader is looking at. */
  function odiPoolExcluded(nights) {
    var sessions = 0,
      nightsHit = 0,
      pooledNights = 0,
      meanedSessions = 0,
      meanedNights = 0,
      meanedUnstated = 0,
      tokens = {},
      bases = {};
    nights.forEach(function (n) {
      var p = nightOdiPool(n);
      if (!p) return;
      if (p.basis) bases[p.basis] = 1;
      if (p.excluded == null) {
        /* ∅ Adding a bare zero for an arm that stated no population would make the sum read as a
           measured count of the sessions meaned. A pool that states no population travels on its
           own counter instead, and the sum refuses while one does. */
        if (typeof p.meaned === 'number' && isFinite(p.meaned)) meanedSessions += p.meaned;
        else meanedUnstated++;
        meanedNights++;
        tokens[p.excludedReason || 'no-denominator-legacy'] = 1;
        return;
      }
      pooledNights++;
      if (p.excluded > 0) {
        sessions += p.excluded;
        nightsHit++;
        tokens[p.excludedReason || 'no-denominator'] = 1;
      }
    });
    var tok = Object.keys(tokens).sort();
    return {
      sessions: pooledNights ? sessions : null,
      nights: pooledNights ? nightsHit : null,
      pooledNights: pooledNights,
      meanedSessions: meanedNights && !meanedUnstated ? meanedSessions : null,
      meanedNights: meanedNights,
      // ∅ the session-mean nights whose own population went unstated, so a null above has a count.
      meanedUnstated: meanedUnstated,
      reason: tok.length === 1 ? tok[0] : tok.length > 1 ? 'mixed-absences' : null,
      reasonSet: tok,
      basisSet: Object.keys(bases).sort()
    };
  }
  // CPAPDex outcome metric defs — each an OUTCOME with a clear good-direction.
  /* §∅ — THE NIGHT'S USAGE IS ITS POOLED MASK-ON FIGURE, never its recording envelope.
   `night.therapyHours` sums wall spans, so every reader below once graded, weighed or counted
   the envelope under a label the registry defines as "Total mask-on hours (pressure > 0)".
   `metrics.usageHours` is null when a session went unmeasured, and a null leaves the population
   rather than scoring as a night below the line. A back-compat `{therapyHours}` stub carries no
   metrics block, and its figure comes from `buildSession`, where `durMin` is mask-on already.
   `cpapdex-dsp.js buildLongitudinal` holds the same helper, because this module resolves lazily
   and may be absent. Row
   `2026-11-07-the-cpap-usage-kpi-draws-the-recording-envelope-under-the-mask-on-label`. */
  function nightUsageHours(n) {
    if (!n) return null;
    if (n.metrics) return n.metrics.usageHours != null ? n.metrics.usageHours : null;
    /* ∅ CQX-1 F2 — `buildNight` states which quantity `therapyHours` sums, and anything but
       mask-on leaves this reader. A stub states no basis and keeps the reading the note above
       defends. */
    if (n.therapyHoursBasis && n.therapyHoursBasis !== 'mask-on') return null;
    return n.therapyHours != null ? n.therapyHours : null;
  }

  /* A metric field is a number or it is absent. The getters returned the field as found, so an empty
     string reached the export and made the Integrator Pearson r NaN (Tern batch 77 A3). */
  function _num(x) {
    return typeof x === 'number' && isFinite(x) ? x : null;
  }
  var CPAP_DEFS = {
    residualAHI: {
      good: 'down',
      label: 'Residual AHI',
      unit: '/hr',
      evidence: 'measured',
      get: function (n) {
        return n.metrics ? _num(n.metrics.residualAHI) : null;
      }
    },
    usageHours: {
      good: 'up',
      label: 'Usage Hours',
      unit: 'hr',
      evidence: 'measured',
      get: function (n) {
        return _num(nightUsageHours(n));
      }
    },
    largeLeakPct: {
      good: 'down',
      label: 'Large Leak %',
      unit: '%',
      evidence: 'validated',
      get: function (n) {
        return n.metrics ? _num(n.metrics.largeLeakPct) : null;
      }
    },
    centralIndex: {
      good: 'down',
      label: 'Central Apnea Index',
      unit: '/hr',
      evidence: 'measured',
      get: function (n) {
        return n.metrics ? _num(n.metrics.centralIndex) : null;
      }
    },
    odi: { good: 'down', label: 'ODI', unit: '/hr', evidence: 'validated', get: nightOdi, weightOf: nightOdiWeight },
    // -III §1: device-scored PERIODIC-BREATHING burden (% therapy in CSL Cheyne-Stokes/PB spans) so the
    // Integrator Longitudinal view trends PB across nights + couples it against residualAHI/centralIndex/etc.
    // The generic ganglior.crossnight ingester picks it up with no Integrator code. MEASURED per
    // cpapdex-registry — firmware-scored CSL annotation, a direct device read.
    periodicBreathingPct: {
      good: 'down',
      label: 'Periodic Breathing',
      unit: '%',
      evidence: 'measured',
      cite: '% therapy in CSL Cheyne-Stokes/PB spans — device-scored',
      get: function (n) {
        return n.metrics ? _num(n.metrics.periodicBreathingPct) : null;
      }
    }
  };
  /* A NaN stamp is no date: `!= null` alone made it a dated night that the envelope sorted first
     (Tern batch 77 A2). */
  function nightTms(n) {
    return n && typeof n.t0Ms === 'number' && isFinite(n.t0Ms) ? n.t0Ms : null;
  }
  /* Tern batch 200 (244 M1) — the cap, named once. Both weight functions read it, and the trend
     rows publish it beside the basis they weighed on, so a reader of a weighted mean can see WHY
     it differs from the unweighted tile above it. Six hours is the completeness ceiling the
     original note argues for; this change keeps the number and states it. */
  var CPAP_WEIGHT_CAP_H = 6;
  // weight each night by MASK-ON completeness (a 40-min session weighs less than a full night)
  function nightWeight(n) {
    var h = nightUsageHours(n);
    /* §∅ — a night that states no mask-on hours returns `null`, never 1: an unmeasured session
       must not outweigh a measured full night. `crossnight-envelope.js` reads this null, flags the
       row with `weightAbsent`, weights the fits at its floor and publishes that floor as the
       coefficient it applied. */
    return h != null ? Math.max(0.05, Math.min(1, h / CPAP_WEIGHT_CAP_H)) : null;
  }

  /* XCF-1 (board #13490) — THE POPULATION WAS PUBLISHED, THE LOSS WAS NOT. `crossNight` filters a
     non-finite value out and publishes `n` over the survivors alone, so a 20-night fold with 6 absent
     values read `n: 14` and no key said which 6 went. The annotations below are different facts:
     `weighedNights` and `unweighedNights` count the nights that DID carry the value, and
     `weightAbsentCount` counts an absent weight. PXC-1 (#7257) fixed the loss for
     `pulsedex-cross.js`, and this is that shape. The census stays OUTSIDE the engine region, which
     test group "Cross-Dex constant drift (P12)" holds byte-identical across six `*-cross.js` files,
     so it sits in the node block layer and no number moves. A night missing from one metric reduces
     COVERAGE and breaks no continuous stretch of signal, so this annotates and refuses nothing
     (owner ruling 2026-09-17). `orderBasis` names the axis that ordered the series: an undated night
     carries no stamp for the engine to place, and the trend then runs over the index, which is a real
     axis and not a chronological one. One call covers both arms, as the weight-basis pass does. */
  function _cpDroppedCensus(block, items) {
    var rows = block && block.metrics;
    if (!rows || !Array.isArray(items)) return block;
    for (var id in CPAP_DEFS) {
      var row = rows[id];
      if (!row || typeof row !== 'object') continue;
      var dropped = { n: 0, undated: 0, tMs: [], dates: [] };
      var undatedKept = 0;
      var get = CPAP_DEFS[id].get;
      for (var i = 0; i < items.length; i++) {
        var v = get ? get(items[i]) : null;
        var raw = nightTms(items[i]);
        var t = typeof raw === 'number' && isFinite(raw) ? raw : null;
        if (typeof v === 'number' && isFinite(v)) {
          if (t == null) undatedKept++;
          continue;
        }
        dropped.n++;
        if (t == null) dropped.undated++;
        dropped.tMs.push(t);
        dropped.dates.push(fmtDateUTC(t));
      }
      row.droppedItems = dropped;
      row.undatedKept = undatedKept;
      row.orderBasis = row.n ? (undatedKept ? 'arrival' : 'date') : null; // no value, so no axis ordered one (#24191 D4)
    }
    return block;
  }
  // build the cross-night EXPORT block via the shared CrossNightEnvelope (shape only;
  // math is CPAPDex's local crossNight). nightsChrono = ascending by time.
  function crossNightBlock(nightsChrono) {
    var block;
    // An absent list gives the empty block. Both arms stopped on it, because the annotations below read the list too.
    nightsChrono = nightsChrono || [];
    if (global.CrossNightEnvelope) {
      block = global.CrossNightEnvelope.build({
        node: 'CPAPDex',
        nodeVersion: '1.0',
        unit: 'night',
        items: nightsChrono,
        t0Of: nightTms,
        weightOf: nightWeight,
        crossNight: crossNight,
        metrics: Object.keys(CPAP_DEFS).map(function (id) {
          var d = CPAP_DEFS[id];
          return { id: id, label: d.label, unit: d.unit, goodDirection: d.good, evidence: d.evidence, cite: d.cite, get: d.get, weightOf: d.weightOf };
        })
      });
    } else {
      // legacy fallback (pre-envelope shape)
      block = { doc: 'night-to-night robust stats — same crossNight() engine as the rest of the suite', metrics: {} };
      /* §∅ — The fallback arm cannot hand `nightWeight`'s null on: `crossNight` reads
         `p.w != null ? p.w : 1`, so a night with no mask-on hours would weigh as a FULL night. An
         absence keeps the floor COEFFICIENT and travels on a count beside the number, as in
         `ecgdex-cross.js`. */
      var wRaw = nightsChrono.map(nightWeight);
      var wAbsent = wRaw.map(function (w) {
        return w == null;
      });
      var wUse = wRaw.map(function (w, i) {
        return wAbsent[i] ? 0.05 : w;
      });
      for (var k in CPAP_DEFS) {
        var d = CPAP_DEFS[k];
        /* A metric with its own weight (ODI, Tern batch 77 A4) reads it here too, with the same floor. */
        var ser = nightsChrono.map(function (n, i) {
          var ow = d.weightOf ? d.weightOf(n) : undefined;
          return { x: i, t: nightTms(n), v: d.get(n), w: d.weightOf ? (ow == null ? 0.05 : ow) : wUse[i] };
        });
        block.metrics[k] = crossNight(ser, { good: d.good });
        // The count beside the floor, over the nights that have a value: the envelope's `ownWeight`.
        if (d.weightOf)
          block.metrics[k].ownWeight = {
            weightAbsentCount: nightsChrono.filter(function (n, i) {
              return Number.isFinite(ser[i].v) && d.weightOf(n) == null;
            }).length
          };
      }
      block.weightAbsentCount = wAbsent.filter(Boolean).length;
    }
    // Tern batch 77 A5 — the sessions each ODI pool left out, beside the ODI they shaped.
    if (block.metrics && block.metrics.odi) block.metrics.odi.poolExcluded = odiPoolExcluded(nightsChrono);
    /* Tern batch 200 (244 M1) — THE ROW NAMES THE WEIGHT IT MEANED ON. Every mean here is weighted
       by night completeness, capped at `CPAP_WEIGHT_CAP_H` hours, while the tile above the card
       means over mask-on hours UNCAPPED (CT-1 #7048). The card printed two different means under
       one label and no row said which weight produced which. The cap stays, for the reason CT-1
       states — the slope needs it — and this annotation makes the two numbers readable as the two
       measurements they are. It adds fields and moves no value. The unweighed count is the
       population a reader needs: a night that carries the value and states no hours is weighed at
       the envelope's floor, not at its own completeness. */
    var hoursFor = function (id, n) {
      if (id === 'odi') {
        var pl = nightOdiPool(n);
        return pl && pl.hours != null ? pl.hours : null;
      }
      return nightUsageHours(n);
    };
    Object.keys(block.metrics || {}).forEach(function (id) {
      var row = block.metrics[id];
      if (!row || typeof row !== 'object') return;
      var d = CPAP_DEFS[id] || {};
      var hrs = 0,
        weighed = 0,
        unweighed = 0;
      for (var i = 0; i < nightsChrono.length; i++) {
        var nn = nightsChrono[i];
        if (d.get && _num(d.get(nn)) == null) continue;
        var h = hoursFor(id, nn);
        if (h == null) {
          unweighed++;
          continue;
        }
        hrs += h;
        weighed++;
      }
      row.weightBasis = id === 'odi' ? 'pooled oximetry hours' : 'mask-on hours';
      row.weightCapHours = CPAP_WEIGHT_CAP_H;
      row.weighedHours = weighed ? +hrs.toFixed(2) : null;
      row.weighedNights = weighed;
      row.unweighedNights = unweighed;
    });
    _cpDroppedCensus(block, nightsChrono);
    // FOLLOWUPS-II §P8 — device-SETTING change-points. crossNight() above deliberately does NOT trend
    // delivered PRESSURE (a setting, not an outcome), and classifyModeLongitudinal medians over ≥7 nights
    // (smooths a step), so a real EPAP/pressure step is structurally invisible to the trend metrics. This
    // additive block flags it via robust L1 binary segmentation. Empty array ⇒ no setting change detected;
    // consumers that ignore the field are unaffected (additive, not a contract change).
    block.pressureChangePoints = ['epap95', 'pressureEnvIqr'].reduce(function (acc, metric) {
      var pser = nightsChrono.map(function (n, i) {
        return { x: i, t: nightTms(n), v: n && n.metrics ? n.metrics[metric] : null };
      });
      return acc.concat(pressureChangePoints(pser, { metric: metric }));
    }, []);
    return block;
  }

  /* compliancePct — % of nights meeting ≥4 h usage (CMS-style adherence) over the
   last 30 calendar nights. Separate from the per-metric trends (it's an aggregate count). */
  function compliancePct(nights, thresholdH, nowMs) {
    thresholdH = thresholdH == null ? 4 : thresholdH;
    if (!nights || !nights.length) return null;
    var ok = 0,
      scored = 0;
    // CPAP-L2 — the same 30 calendar nights `buildLongitudinal` reads; whole list without the DSP.
    var dsp = global && global.CpapDsp;
    var win = dsp && dsp.complianceWindow ? dsp.complianceWindow(nights, nowMs).nights : nights;
    win.forEach(function (n) {
      /* ∅ An absent usage datum is not a night of no therapy: it leaves BOTH sides of the
       ratio. The fallback here used to make such a night a scored night below the line. */
      var h = nightUsageHours(n);
      if (h == null) return;
      scored++;
      if (h >= thresholdH) ok++;
    });
    return scored ? +((ok / scored) * 100).toFixed(1) : null;
  }

  /* ── Cross-night device-SETTING change-point detector (FOLLOWUPS-II §P8 KNOWN GAP) ──
   crossNight() trends OUTCOMES and deliberately excludes delivered pressure (a SETTING). So a real
   device-setting step — e.g. the EPAP-min lowered mid-corpus — is invisible to the longitudinal layer:
   the 5-min P90 envelope PRESERVES the step but nothing FLAGS it. This flags it.

   Algorithm: L1-cost binary segmentation (the canonical robust change-point method), chosen by a 4-way
   bake-off scored against the real 180-night corpus. At each level it scans every split with ≥MINLEN
   nights per side, picks the split minimizing total within-segment L1 cost (Σ|v−median|), and ACCEPTS it
   only if (a) the median step |medL−medR| clears absFloor (an independent step-height guard, in the
   signal's own units) AND (b) the cost drop beats a data-scaled BIC-like penalty PEN_K·gMAD·log(span);
   then recurses into both halves. Median (L1) fit + MAD scale make it immune to the unbalanced-split flaw
   a mean/variance fit suffers on a noisy post-change regime — so on the real corpus it nails the epap95
   step at 2026-06-12 (10.7→6.8) with ZERO false positives AND honestly returns EMPTY on the noise-dominated
   pressureEnvIqr (no fabricated change). series = [{ x, t, v }]; opts.absFloor overrides the step floor. */
  function pressureChangePoints(series, opts) {
    opts = opts || {};
    var MINLEN = 7; // a device setting holds ≥7 nights (same window classifyModeLongitudinal trusts)
    var absFloor = typeof opts.absFloor === 'number' ? opts.absFloor : 1.2;

    // finite values in chronological order (carry the wall-clock stamp for the export)
    var vals = [],
      xs = [],
      ts = [];
    for (var i = 0; i < series.length; i++) {
      var s = series[i];
      if (s && typeof s.v === 'number' && isFinite(s.v)) {
        vals.push(s.v);
        xs.push(typeof s.x === 'number' ? s.x : i);
        ts.push(typeof s.t === 'number' && isFinite(s.t) ? s.t : null);
      }
    }
    var n = vals.length;
    if (n < 2 * MINLEN) return [];

    function med(arr, lo, hi) {
      var m = arr.slice(lo, hi).sort(function (a, b) {
        return a - b;
      });
      var len = m.length,
        mid = len >> 1;
      return len & 1 ? m[mid] : 0.5 * (m[mid - 1] + m[mid]);
    }
    function l1cost(arr, lo, hi) {
      var c = 0,
        mv = med(arr, lo, hi);
      for (var k = lo; k < hi; k++) c += Math.abs(arr[k] - mv);
      return c;
    }

    // DEEP-AUDIT-II §6.1 — step-IMMUNE robust scale for the penalty term. The old global MAD (about the
    // global median) is CONTAMINATED by the very setting-steps we detect: a clean 12→6→9 inflated it so
    // the real step's cost drop could not clear PEN_K·scale·log(span) — ZERO change-points found — and
    // appending a later regime shifted the global median/MAD enough to ERASE an earlier change point
    // (the §6.1 append-non-invariance: cp detection flipped on more data). The MAD of SUCCESSIVE
    // DIFFERENCES is immune to level shifts (the few large diffs AT the steps are outliers its median
    // ignores), so it measures WITHIN-regime noise only. /√2 makes it EQUAL the old global MAD on pure
    // white noise (median|Δ| = √2·MAD), so the zero-false-positive behaviour on a noise-dominated series
    // (e.g. pressureEnvIqr — the finding pins it EMPTY) is preserved BY CONSTRUCTION, while clean steps
    // are now found and detection is append-invariant. Verified over synthetics reproducing both corpus
    // profiles + a noise-only false-positive sweep; owner re-verifies at release on the full SD card.
    var adiff = [];
    for (var j = 1; j < n; j++) adiff.push(Math.abs(vals[j] - vals[j - 1]));
    var nScale = adiff.length ? med(adiff, 0, adiff.length) / Math.SQRT2 : 0;
    if (nScale <= 0) nScale = 1e-9;
    var PEN_K = 4.0; // sensitivity dial: lower ⇒ noise leaks in, higher ⇒ small real steps missed

    var cps = [];
    function recurse(lo, hi) {
      var span = hi - lo;
      if (span < 2 * MINLEN) return;
      var whole = l1cost(vals, lo, hi);
      var bestDrop = -Infinity,
        bestK = -1;
      for (var k = lo + MINLEN; k <= hi - MINLEN; k++) {
        if (Math.abs(med(vals, lo, k) - med(vals, k, hi)) < absFloor) continue; // step-height guard
        var drop = whole - (l1cost(vals, lo, k) + l1cost(vals, k, hi));
        if (drop > bestDrop) {
          bestDrop = drop;
          bestK = k;
        }
      }
      if (bestK < 0) return;
      if (bestDrop <= PEN_K * nScale * Math.log(span)) return; // data-scaled BIC-like penalty (step-immune scale)
      cps.push({ k: bestK, before: med(vals, lo, bestK), after: med(vals, bestK, hi) });
      recurse(lo, bestK);
      recurse(bestK, hi);
    }
    recurse(0, n);

    cps.sort(function (a, b) {
      return a.k - b.k;
    });
    /* CPAP-L6 — A DRIFT IS NOT A STEP. Both guards above compare a split with ONE flat level, and a
       ramp always beats that, so a slow drift came back as one or two dated steps. Each point now has
       to beat a straight line over its two adjacent segments. The test is local, so a staircase of
       real steps keeps each of them. The weakest point goes first and its neighbours are re-tested. */
    function lineCost(lo, hi) {
      var sl = [];
      for (var p = lo; p < hi; p++) for (var q = p + 1; q < hi; q++) if (xs[q] !== xs[p]) sl.push((vals[q] - vals[p]) / (xs[q] - xs[p]));
      var m = sl.length ? med(sl, 0, sl.length) : 0;
      var res = [];
      for (var r = lo; r < hi; r++) res.push(vals[r] - m * xs[r]);
      return l1cost(res, 0, res.length);
    }
    function edge(i) {
      return i < 0 ? 0 : i >= cps.length ? n : cps[i].k;
    }
    for (;;) {
      var worst = 0,
        worstI = -1;
      for (var w = 0; w < cps.length; w++) {
        var lo0 = edge(w - 1),
          hi0 = edge(w + 1);
        var gain = lineCost(lo0, hi0) - (l1cost(vals, lo0, cps[w].k) + l1cost(vals, cps[w].k, hi0));
        if (gain <= worst) {
          worst = gain;
          worstI = w;
        }
      }
      if (worstI < 0) break;
      cps.splice(worstI, 1);
    }
    /* CPAP-L6 — MINLEN bounds the EVIDENCE, not the date. A step in the last nights was dated MINLEN
       nights before the end. With the two levels known, the date is the split within ±MINLEN that
       costs least against them. */
    var levels = cps.map(function (cp, i) {
      return { b: med(vals, edge(i - 1), cp.k), a: med(vals, cp.k, edge(i + 1)) };
    });
    levels.forEach(function (L, i) {
      var lo1 = Math.max(edge(i - 1) + 1, cps[i].k - MINLEN),
        hi1 = Math.min(edge(i + 1) - 1, cps[i].k + MINLEN),
        bestC = Infinity,
        bestAt = cps[i].k;
      for (var k1 = lo1; k1 <= hi1; k1++) {
        var c1 = 0;
        for (var t1 = lo1; t1 < hi1; t1++) c1 += Math.abs(vals[t1] - (t1 < k1 ? L.b : L.a));
        if (c1 < bestC) {
          bestC = c1;
          bestAt = k1;
        }
      }
      cps[i].k = bestAt;
    });
    // DEEP-AUDIT-II §6.1 — recompute before/after from the FINAL segment boundaries, NOT from each
    // recursion's [lo,hi]. Binary segmentation nests: the top split stored `after = med(k1, n)`, a
    // median spanning the NEXT change — so it was neither a real held setting nor equal to the next
    // point's `before` (a self-contradicting export where cp[0].after ≠ cp[1].before, a `before` value
    // that was never a setting, and a wrong `delta`). A change point divides two adjacent segments, so
    // its before/after are those two segment medians — cp[i].after == cp[i+1].before by construction,
    // and every value is a genuine held-regime level.
    var bnd = [0];
    for (var b0 = 0; b0 < cps.length; b0++) bnd.push(cps[b0].k);
    bnd.push(n);
    var segMed = [];
    for (var g = 0; g < bnd.length - 1; g++) segMed.push(med(vals, bnd[g], bnd[g + 1]));
    var out = [];
    for (var c = 0; c < cps.length; c++) {
      var kk = cps[c].k;
      var beforeMed = segMed[c];
      var afterMed = segMed[c + 1];
      var nextK = c + 1 < cps.length ? cps[c + 1].k : n;
      out.push({
        nightIdx: xs[kk],
        tMs: ts[kk],
        dateUTC: fmtDateUTC(ts[kk]),
        metric: opts.metric || null,
        before: +beforeMed.toFixed(2),
        after: +afterMed.toFixed(2),
        delta: +(afterMed - beforeMed).toFixed(2),
        direction: afterMed < beforeMed ? 'down' : 'up',
        holdNights: nextK - kk
      });
    }
    return out;
  }

  // ── LIVE-vs-SD COMPARATOR (CPAPDEX-LIVE-SD-COMPARATOR brief) ──────────────────────────────────────
  // Compare a BLE-live-captured channel to the device SD-card channel of the same night. Refusal-first;
  // the alignment OFFSET the comparator applies is a first-class finding (a large one means the two
  // device clocks disagree — the EdfSink 4 h bug class), never a silently-absorbed nuisance. Agreement
  // is scale/offset regression + Bland-Altman (bias + limits of agreement), NEVER Pearson r.
  // FULL-RATE fine lag (samples): the best integer sample shift L of b relative to a maximizing the
  // NORMALIZED cross-correlation, over +/- maxLagSamp. Flow is quasi-periodic, so a 1 Hz-downsampled
  // xcorr smooths away the sub-second phase and mis-locks (a 7.5-sample error collapses the scale from
  // 0.98 to 0.78); this correlates at the device rate to nail the phase. Subsamples for speed.
  function _fineLag(av, ai0, bv, bi0, n, maxLagSamp) {
    var best = 0,
      bestScore = -Infinity;
    var step = Math.max(1, Math.floor(n / 20000)); // cap ~20k points per lag
    for (var L = -maxLagSamp; L <= maxLagSamp; L++) {
      var sxy = 0,
        sx = 0,
        sy = 0,
        sxx = 0,
        syy = 0,
        c = 0;
      for (var i = 0; i < n; i += step) {
        var bi = bi0 + i + L;
        if (bi < 0 || bi >= bv.length) continue;
        var x = av[ai0 + i],
          y = bv[bi];
        sxy += x * y;
        sx += x;
        sy += y;
        sxx += x * x;
        syy += y * y;
        c++;
      }
      if (c < 10) continue;
      var den = Math.sqrt((c * sxx - sx * sx) * (c * syy - sy * sy));
      var score = den > 1e-9 ? (c * sxy - sx * sy) / den : -Infinity;
      if (score > bestScore) {
        bestScore = score;
        best = L;
      }
    }
    /* ∅ No lag scored (each one too short or zero-variance, as on a flat or dead live channel), so
       no lag was determined: null, never the initial 0. */
    return bestScore > -Infinity ? { lag: best, score: bestScore } : null;
  }

  /* CX-3 step 2 — THE WIDE SEARCH THAT ONLY REFUSES. The fine search takes the best lag inside ±5 s,
     also when the true offset is outside it, and no floor on its score separates the two cases: a
     regular breath gives 0.986 at a wrong lag and 0.979 at a right one. So the flow is searched again
     over ±310 s. A best lag outside the fine reach refuses the pair. The comparator never aligns to
     the wide lag, because that lag can sit on the wrong breath.
     The rule and its test are stated in the plan of board #25942; the result is #26142 (Tern, #26144).
     Its ground is made-up flow only: 2160 of 2160 missed pairs refused, 1620 of 1620 found pairs kept.
     5 min is a choice from two layouts, and not a measured edge. Two files of 5 min failed: at a lag
     near the end of the files some seconds overlap, and a short overlap scores high by chance. */
  var WIDE_LAG_SEC = 310;
  var WIDE_MIN_OVERLAP_SEC = 300;
  var WIDE_BASIS = 'made-up flow only';
  /* The smallest overlap over all lags of ±maxLagSamp. The overlap is a concave function of the lag,
     so its lowest value is at one of the two ends. */
  function _minOverlap(bi0, bLen, n, maxLagSamp) {
    var at = function (L) {
      return Math.max(0, Math.min(n, bLen - bi0 - L) - Math.max(0, -(bi0 + L)));
    };
    return Math.min(at(-maxLagSamp), at(maxLagSamp));
  }

  // a, b = { t0Ms, fs, values }. `a` is the LIVE side, `b` the SD side.
  function compareChannel(a, b, opts) {
    opts = opts || {};
    var maxLagSec = opts.maxLagSec == null ? 5 : opts.maxLagSec; // FINE correction only. A WIDE xcorr to align through a BROKEN clock is a v2 opt-in
    // diagnostic ONLY: respiratory flow is quasi-periodic, so a wide search can lock onto the
    // WRONG breath (the beat-trains-align-only-mod-RR failure, respiratory form). Refusal-first
    // is the permanent default — a large clock disagreement is a finding, not a thing to align out.
    var tol = opts.tolerance == null ? 0 : opts.tolerance; // 0 => derive from residual SD
    if (!a || !b || !a.values || !b.values || !a.values.length || !b.values.length) {
      return { ok: false, reason: 'a channel is absent in one file — nothing to compare' };
    }
    /* ∅ A FABRICATED RATE AND A FABRICATED EPOCH ARE BOTH REFUSALS HERE, never defaults. `fs` converts
       every sample count this comparator reports into time — `endMs`, `ai0`, `bi0`, `overlapN`, the
       fine lag, the ~10-min window `fs * 600`, and the published `overlapMin`, `appliedLagSec` and
       `scaleOverTime[].startMin`. A 1 Hz stand-in for a rate no EDF header carried makes every one of
       them read as a measurement. And `clockOffsetSec` IS this comparator's headline finding, so an
       epoch-0 stand-in for an absent start stamp manufactures a ~57-year disagreement, which the
       overlap refusal below then words as an EdfSink UTC-vs-local-civil clock defect — a borrowed
       reason for a different cause. Absent on BOTH sides it reads a perfect 0 s agreement instead.
       Each refusal names its own absence. CPAPDex carries no `clock.js`, so `DexClock` is undefined
       here and the arithmetic stays local. */
    var fs = Number.isFinite(a.fs) && a.fs > 0 ? a.fs : Number.isFinite(b.fs) && b.fs > 0 ? b.fs : null;
    /* ∅ API sweep F065 — ONE RATE TIMES BOTH LANES. Every index below converts at `fs`, and nothing here
       resamples, so two measured rates that differ would pair samples at the wrong times. Refuse. */
    if (Number.isFinite(a.fs) && a.fs > 0 && Number.isFinite(b.fs) && b.fs > 0 && Math.abs(a.fs - b.fs) > 1e-6 * Math.max(a.fs, b.fs)) {
      return {
        ok: false,
        reason: 'the two EDF headers carry different sample rates (live ' + a.fs + ' Hz, SD ' + b.fs + ' Hz), and this comparator does not resample'
      };
    }
    if (fs == null) {
      return {
        ok: false,
        reason: 'no sample rate in either EDF header — every span, lag and window this comparator reports converts sample counts at that rate'
      };
    }
    if (!Number.isFinite(a.t0Ms) || !Number.isFinite(b.t0Ms)) {
      var _noT0 = Number.isFinite(a.t0Ms) ? 'SD' : Number.isFinite(b.t0Ms) ? 'live' : 'live and SD';
      return {
        ok: false,
        clockOffsetSec: null,
        reason: 'no recording start stamp on the ' + _noT0 + ' side — the header clock disagreement IS the finding here, so it cannot read an assumed epoch'
      };
    }
    // The header-clock disagreement — the FINDING. Positive => the live header starts LATER than the SD.
    var clockOffsetSec = (a.t0Ms - b.t0Ms) / 1000;
    // Align on the device clock: the overlapping device-time window.
    var startMs = Math.max(a.t0Ms, b.t0Ms);
    var endMs = Math.min(a.t0Ms + (a.values.length / fs) * 1000, b.t0Ms + (b.values.length / fs) * 1000);
    if (endMs - startMs < 1000) {
      // A large delta between a live capture and its SD twin is defect DETECTION, not an alignment
      // problem — the comparator is the instrument that screams when the EdfSink clock-bug class
      // reappears; aligning through it would launder the scream into a rosy scale. Quantify it.
      return {
        ok: false,
        clockOffsetSec: clockOffsetSec,
        reason:
          'no overlapping device-clock span — the headers disagree by ' +
          Math.round(clockOffsetSec) +
          ' s (' +
          (clockOffsetSec / 3600).toFixed(2) +
          ' h). Same-night live+SD files MUST overlap, so a\n' +
          'large delta is a clock defect (EdfSink UTC-vs-local-civil class), not a different night.'
      };
    }
    var ai0 = Math.round(((startMs - a.t0Ms) / 1000) * fs);
    var bi0 = Math.round(((startMs - b.t0Ms) / 1000) * fs);
    var overlapN = Math.floor(((endMs - startMs) / 1000) * fs);
    // Fine lag: correlate the clock-aligned overlap at 1 Hz; apply it on top of the clock alignment.
    var fine = _fineLag(a.values, ai0, b.values, bi0, overlapN, Math.round(maxLagSec * fs));
    var lagSamp = fine && fine.lag;
    /* CX-3 step 2 — on request only (`opts.wideLagSec`); `cpapCompare` requests it for the flow. */
    var wideCheck = null;
    if (opts.wideLagSec > maxLagSec && fine) {
      var wideSamp = Math.round(opts.wideLagSec * fs);
      wideCheck = { ran: false, reachSec: opts.wideLagSec, minOverlapSec: WIDE_MIN_OVERLAP_SEC, basis: WIDE_BASIS };
      if (_minOverlap(bi0, b.values.length, overlapN, wideSamp) < WIDE_MIN_OVERLAP_SEC * fs) {
        wideCheck.reason = 'files-too-short';
      } else {
        wideCheck.ran = true;
        var wide = _fineLag(a.values, ai0, b.values, bi0, overlapN, wideSamp);
        if (wide && Math.abs(wide.lag) > Math.round(maxLagSec * fs)) {
          /* No scale, no bias and no limits: they would compare breaths that do not belong together. */
          return {
            ok: false,
            reason: 'lag-not-found',
            overlapMin: overlapN / fs / 60,
            clockOffsetSec: clockOffsetSec,
            fineLagScore: fine.score,
            lagSearchSec: maxLagSec,
            wideSearch: wideCheck
          };
        }
      }
    }
    /* ∅ An undetermined fine lag pairs on the header clock alone and publishes no lag. */
    var lag = lagSamp == null ? null : lagSamp / fs; // seconds, for the offset report
    var bi = bi0 + (lagSamp == null ? 0 : lagSamp);
    var A = [],
      B = [];
    for (var i = 0; i < overlapN; i++) {
      var ia = ai0 + i,
        ib = bi + i;
      if (ia < 0 || ia >= a.values.length || ib < 0 || ib >= b.values.length) continue;
      A.push(a.values[ia]);
      B.push(b.values[ib]);
    }
    if (A.length < 2) return { ok: false, reason: 'too few paired samples after alignment' };
    var reg = ols(A, B); // B ≈ slope·A + intercept
    /* ∅ A REGRESSION THAT DID NOT FIT HAS NO RESIDUAL. `ols` answers null for all three coefficients
       when the live channel carries no variance (`Math.abs(den) < 1e-12`), and a flat or dead BLE
       channel is a real live-capture case — the refusal above guarantees two paired samples, so the
       n < 2 branch is not the only route here. `(reg.slope || 0)` fitted a FLAT ZERO line instead:
       `resid` became raw B, and `residSD` published the SD of the SD-side channel as a POST-regression
       residual, on the same card where `scale.a` already read `—`. The diffs are independent of the
       fit, so `bias`, the Bland-Altman band and the excursion count stay measured here. */
    var _regOk = reg.slope != null && reg.intercept != null;
    var resid = [],
      diffs = [];
    for (var k = 0; k < A.length; k++) {
      if (_regOk) resid.push(B[k] - (reg.slope * A[k] + reg.intercept));
      /* Live minus SD, as the tile, the registry and the guide say. A bias above 0 means that the
         live path reads higher. */
      diffs.push(A[k] - B[k]);
    }
    var residSD = _regOk ? sd(resid) : null,
      bias = mean(diffs),
      dsd = sd(diffs);
    // Excursions are counted against the Bland-Altman agreement band (bias ± 1.96·SD-of-diffs) — the
    // SAME band the panel prints as loLoA/hiLoA. Earlier this used 1.96·residSD (the POST-regression
    // residual SD) against the RAW diffs, so a pair with scale ≠ 1 (the systematic gain the residual
    // removes but the raw diff keeps) counted ~a third of samples "outside" a band far too tight — 33.7%
    // on a near-identity twin. Against the LoA, a consistent pair sits ~5% outside by construction.
    var t = tol > 0 ? tol : 1.96 * dsd;
    var excursions = 0;
    for (var m = 0; m < diffs.length; m++) if (Math.abs(diffs[m] - bias) > t) excursions++;
    // Windowed scale-over-time — the stable-vs-time-varying finding. A single scale over a 5 h night can
    // launder a drift; per-window regression surfaces it. Flat windows ⇒ stable (the identity verdict).
    var winN = Math.max(1, Math.round(fs * 600)); // ~10-min windows
    var scaleOverTime = [];
    for (var w = 0; w + winN <= A.length; w += winN) {
      var wr = ols(A.slice(w, w + winN), B.slice(w, w + winN));
      scaleOverTime.push({ startMin: w / fs / 60, scale: wr.slope, n: winN });
    }
    var _ws = scaleOverTime
      .map(function (x) {
        return x.scale;
      })
      .filter(function (v) {
        return v != null;
      });
    /* The reason key appears ONLY on the no-fit path, so a fitting night emits the same three keys as
       before and no committed fixture moves. */
    var _scale = { a: reg.slope, b: reg.intercept, residSD: residSD };
    if (!_regOk) _scale.residSDAbsentReason = 'the live channel carries no variance over the overlap, so the regression has no slope and no residual';
    /* Conditional, like the reason key above, so a pair with a determined lag keeps its keys. */
    var _lagWhy =
      lag == null ? 'no lag scored over the overlap (too few paired samples or no variance at every lag), so no fine lag was determined and the pairing is on the header clock alone' : null;
    var scaleStable = _ws.length < 2 ? null : Math.max.apply(null, _ws) - Math.min.apply(null, _ws) < (opts.scaleStableTol == null ? 0.05 : opts.scaleStableTol);
    var _cmp = {
      ok: true,
      overlapMin: A.length / fs / 60,
      alignmentOffsetSec: lag == null ? clockOffsetSec : clockOffsetSec + lag, // total device-clock offset the comparator applied
      clockOffsetSec: clockOffsetSec, // the header disagreement alone (the finding)
      appliedLagSec: lag,
      /* CX-3 — the correlation at the applied lag, and the reach of the search. The search takes the
         best lag inside its reach, also when the true offset is outside it. The scale, the bias and
         the limits then compare breaths that do not belong together, and a low score shows that. */
      appliedLagScore: fine ? fine.score : null,
      lagSearchSec: maxLagSec,
      scale: _scale,
      // RIDER 4 (direction ambiguity). Roles are assigned by POSITION and cannot be sniffed (the
      // capture-host writes a byte-compatible ResMed BRP). The lead's literal guard — scale far from 1
      // AND its reciprocal near 1 — is mathematically EMPTY for positive scale (|x−1|>0.15 excludes
      // 0.952<x<1.053), because swapping a near-identity pair STAYS near identity (just the reciprocal),
      // so a swap of the pins we see is harmless. A scale that IS far from identity is therefore either a
      // genuine amplitude difference OR swapped roles of a genuinely-different pair — indistinguishable
      // from scale alone. So the honest surface is: flag departure from identity and show BOTH scale and
      // reciprocal, naming the two explanations. scale.a is SD/live (hence the 0.9977 pin).
      /* §∅ — NO FIT IS NOT A NEAR-IDENTITY FIT. `reg.slope > 0 && …` read `null > 0` as false, so the
         two routes that fit no slope (`ols` returns `slope: null` at cross.js:116 `n < 2` and :141 a
         degenerate denominator) published the clean "scale is near unity" answer on a card whose
         `scale.a` already read `—`. This function already knows the difference: `_regOk` above guards
         the residual consumer on the same null. An unfitted pair answers null — absent, not reassuring
         — and the render arm (`if (c.scaleFarFromUnity)`) raises no alarm for either value. */
      scaleFarFromUnity: _regOk && isFinite(reg.slope) ? reg.slope > 0 && Math.abs(reg.slope - 1) > 0.15 : null,
      blandAltman: { bias: bias, loLoA: bias - 1.96 * dsd, hiLoA: bias + 1.96 * dsd },
      divergence: { excursionFrac: A.length ? excursions / A.length : 0, pairedSamples: A.length },
      scaleOverTime: scaleOverTime,
      scaleStable: scaleStable
    };
    if (_lagWhy) _cmp.appliedLagReason = _lagWhy;
    if (wideCheck) _cmp.wideSearch = wideCheck;
    return _cmp;
  }
  /* v1.1 — the channels a live-vs-SD BRP comparison may cover, in panel order. A real BRP.edf carries
     BOTH (`_BRP_SPECS` in cpap_edf.py = Flow.40ms + Press.40ms, verbatim from the AirSense 11 format)
     on the SD side AND on the capture-host EdfSink side, so pressure needed no new capture work — the
     channel was always in both files and only flow was ever handed to the comparator.
     ⚠ PLD (the derived 2 s channels) is NOT here and must not be added on the strength of this list:
     the live path emits `_BRP.edf` only (`cpap_edf.build_pld` exists but is wired to nothing), so a
     PLD comparison would have no live side at all. It joins when the live EDF set completes. */
  var COMPARE_CHANNELS = ['Flow.40ms', 'Press.40ms'];

  /* Build the two channel maps for `cpapCompare` from a readEDF-style LIVE record plus the SD raws the
     app retained at load. PURE — no DOM, no file I/O — so the wiring itself is gate-backed rather than
     living only in an app closure where nothing can see it.

     A channel is included ONLY when BOTH sides carry non-empty data. One-sided inclusion would render a
     refusal card that tells the user nothing actionable, and — the case that matters — a flow-only live
     file must still produce EXACTLY the v1 result rather than a panel half full of "absent" cards. */
  function buildCompareSets(live, sdRaws) {
    var liveSet = {},
      sdSet = {},
      n = 0;
    if (!live || !live.signals || !sdRaws) return null;
    for (var i = 0; i < COMPARE_CHANNELS.length; i++) {
      var lab = COMPARE_CHANNELS[i];
      var l = live.signals[lab],
        r = sdRaws[lab];
      if (!l || !l.data || !l.data.length) continue;
      if (!r || !r.values || !r.values.length) continue;
      liveSet[lab] = { t0Ms: live.clock && live.clock.t0Ms, fs: l.fs, values: l.data };
      sdSet[lab] = { t0Ms: r.t0Ms, fs: r.fs, values: r.values };
      n++;
    }
    return n ? { liveSet: liveSet, sdSet: sdSet, channels: n } : null;
  }

  // liveSet / sdSet: readEDF-style channel maps { <label>: { t0Ms, fs, values } }. Refusal-first at the
  // set level; per-channel refusals do not abort the others.
  function cpapCompare(liveSet, sdSet, opts) {
    opts = opts || {};
    if (!liveSet || !sdSet) return { ok: false, reason: 'need BOTH a live and an SD file — one alone is not a comparison' };
    // RIDER 3: a different DEVICE is a harder refusal than a different night. recording_id encodes the
    // device (serial/mid/vid); if the caller passes both and they differ, refuse — these are not two
    // records of one therapy session. (Date-mismatch is refused per-channel by the overlap test below.)
    if (opts.liveRecId != null && opts.sdRecId != null && String(opts.liveRecId).trim() !== String(opts.sdRecId).trim()) {
      return {
        ok: false,
        reason:
          'the two files are from DIFFERENT DEVICES — recording_id "' +
          String(opts.liveRecId).trim() +
          '" (live) ≠ "' +
          String(opts.sdRecId).trim() +
          '" (SD). A live-vs-SD comparison must be one device; this is a harder mismatch than a different night.'
      };
    }
    var labels = {};
    for (var la in liveSet) labels[la] = 1;
    for (var lb in sdSet) labels[lb] = 1;
    var channels = {},
      anyOk = false;
    for (var lab in labels) {
      /* The flow only: the study has no pressure channel, and a good pressure pair scores lower. */
      channels[lab] = compareChannel(liveSet[lab], sdSet[lab], lab === 'Flow.40ms' ? Object.assign({ wideLagSec: WIDE_LAG_SEC }, opts) : opts);
      if (channels[lab].ok) anyOk = true;
    }
    return anyOk ? { ok: true, channels: channels } : { ok: false, reason: 'no channel could be compared', channels: channels };
  }

  var api = {
    MK_MIN_N,
    crossNight,
    crossNightBlock,
    pressureChangePoints,
    compliancePct,
    ols,
    mannKendall,
    bootstrapDeltaCI,
    fmtDateUTC,
    CPAP_DEFS,
    nightTms,
    nightWeight,
    nightOdi,
    nightOdiPool,
    nightOdiWeight,
    /* ∅ CQX-1 — the two readers the fix is about, so a test can hold them directly instead of
       reading them back out of a built block. */
    odiPoolExcluded,
    nightUsageHours,
    cpapCompare,
    compareChannel,
    buildCompareSets,
    COMPARE_CHANNELS
  };

  // Dual-realm, matching the house pattern already used by cpapdex-dsp.js / -edf.js /
  // -fusion.js. This file used to close over a bare `window` and expose NOTHING to
  // CommonJS, so `require('./cpapdex-cross.js')` THREW ("window is not defined") — which
  // is why buildLongitudinal() handed back crossNight:null in every Node realm, silently
  // (brief §F5). Browser behaviour is unchanged: global.CPAPCross is still set.
  //
  // `globalThis` (not null) is passed in Node because the body does bare `global.X`
  // feature lookups (CrossNightEnvelope): it needs a real object on which the optional
  // dependency is simply absent, so the existing truthiness guard does its job.
  if (global) global.CPAPCross = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null);
