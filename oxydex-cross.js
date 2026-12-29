/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Dex Suite · CROSS-NIGHT ANALYTICS ENGINE  (oxydex-cross.js)
   ────────────────────────────────────────────────────────────────────────
   ONE pure helper, duplicated locally per app (suite convention). Shared math
   for PpgDex, ECGDex's new multi-recording trends, AND OxyDex's Multi-Night
   Summary card. Computes, across loaded nights, per metric:
     1. central tendency + spread (n, mean, SD, median, IQR, min/max, CV%)
     2. trend — OLS slope vs night-index AND vs real date (uneven gaps),
        R², and a Mann–Kendall non-parametric test (τ, p) for short series
     3. significance — n≥7 first-half vs second-half delta + bootstrap 95% CI
     4. personal baseline + per-night z-scores (|z|≥2 flagged)
     5. coverage-weighting (each night weighted by analyzable %)
     6. consistency / streaks
   Input: series = [{ x:nightIndex, t:t0Ms, v:value, w:coverageWeight }, …]
   opts.good = 'up' | 'down' (which direction is healthy for this metric).
   Exposes window.OXYCross. Math is IDENTICAL to ppgdex-cross.js / ecgdex-cross.js (suite
   convention: duplicated locally per app). Used to ADD a robustness layer (Mann–Kendall,
   bootstrap CI, z-scores, coverage-weighting) to OxyDex's EXISTING Multi-Night Summary card.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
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
    /* ∅ THE DEGENERACY TEST IS RELATIVE, because `den` carries the SCALE of x. A flat x reaches
       `den === 0` only where x is exact in binary: 600 samples of 0.5 give exactly 0, and 600 samples
       of 0.4 leave -1.9e-9, which clears an ABSOLUTE 1e-12 floor and then fits a slope out of rounding
       noise alone. Measured 2026-12-01 on this file at `f76a4efce`: a flat x of 0.1 answered a slope of
       10.18 and 1/3 answered -320, against y = i mod 7 over 600 points. Against the scale of the sums
       both flat series read 0 or 3.3e-14, while a real series reads near 1. `cpapdex-cross.js` carries
       the same test since #5844. `!(x > y)` also answers null for a NaN. */
    if (!(Math.abs(den) > 1e-9 * Math.abs(sw * sxx))) return { slope: null, intercept: null, r2: null };
    const slope = (sw * sxy - sx * sy) / den,
      intercept = (sy - slope * sx) / sw;
    const num = sw * sxy - sx * sy;
    /* ∅ API sweep F088 — a y series with no variance has no R². A `|| 1e-12` stand-in for the zero
       denominator published 0 as a measured fit. The test is relative, like the x test above. */
    const yDen = sw * syy - sy * sy;
    if (!(Math.abs(yDen) > 1e-9 * Math.abs(sw * syy))) return { slope, intercept, r2: null };
    const r2v = (num * num) / (den * yDen);
    return { slope, intercept, r2: Math.max(0, Math.min(1, r2v)) };
  }

  // Mann–Kendall τ + normal-approx two-sided p
  function mannKendall(y) {
    const n = y.length;
    // ∅ API sweep F089 — no pair was examined below three points, so S is absent, like tau and p.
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
      // Guard a degenerate (near-zero) baseline spread: dividing by ~0 SD explodes
      // z to absurd magnitudes (±1e8 σ) that overflow the metric card. Floor the SD
      // relative to the baseline mean and clamp the result to a sane display range.
      /* §∅ — AN ABSENT PRIOR SD CANNOT BE FLOORED INTO A SIGMA. `Math.max(null, x)` coerces the
         null to 0 and returns the floor, so an undefined baseline spread used to produce a tiny
         positive divisor, an enormous z, and a `zSaturated: true` that claims the newest night
         diverged by more than 20 sigma from a baseline that measured nothing. A saturation flag is
         a finding about a MEASURED ratio; there is no ratio here. Both fields stay null. */
      const psFloor = psRaw == null ? null : Math.max(psRaw, 1e-6 * Math.max(1, Math.abs(pm)));
      baselineSd = r1(psFloor);
      let z = psFloor == null ? null : (vals[n - 1] - pm) / psFloor;
      /* §∅ — AN UNMEASURABLE RATIO IS ABSENT, NEVER 0σ. This read `if (!isFinite(z)) z = 0`, which
         published the strongest possible claim — "the newest night sits EXACTLY on its baseline" —
         for a baseline that produced no number at all. It was reachable: a coverage BLOCK divided by
         100 gave a NaN weight, `wmean` answered NaN, and every metric card printed a comforting 0σ.
         `z` keeps `null` and the two consumers that test `zLatest == null` already print an em dash
         (oxydex-render.js:1896/1901, crossnight-envelope.js:141). */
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
    /* ∅ API sweep F090 — the comparison needs both estimators. An absent tau or slope answers null, never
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

  // build the export crossNight block from a list of OxyDex night objects
  // Clock Contract — floating tMs displayed via getUTC* (viewer-timezone-independent)
  function _p2(x) {
    return (x < 10 ? '0' : '') + x;
  }
  /* A non-finite instant is absent too: `ms == null` alone printed `NaN-NaN-NaN` (Tern batch 76 A2). */
  function fmtDateUTC(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + _p2(d.getUTCMonth() + 1) + '-' + _p2(d.getUTCDate());
  }
  function fmtDateTimeUTC(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '—';
    const d = new Date(ms);
    return fmtDateUTC(ms) + ' ' + _p2(d.getUTCHours()) + ':' + _p2(d.getUTCMinutes());
  }
  // OxyDex metric defs (brief §1c): ODI4 · mean-SpO2 · T90 · NSI · sleep-efficiency · mean-HR
  // Carries label/unit/goodDirection so the shared envelope is self-describing.
  var OXY_DEFS = {
    odi4: {
      good: 'down',
      label: 'ODI-4',
      unit: '/hr',
      evidence: 'validated',
      get: function (n) {
        return n.odi4 ? n.odi4.rate : null;
      }
    },
    meanSpo2: {
      good: 'up',
      label: 'Mean SpO₂',
      unit: '%',
      evidence: 'measured',
      get: function (n) {
        return n.stats ? n.stats.meanSpo2 : null;
      }
    },
    t90: {
      good: 'down',
      label: 'T90',
      unit: '%',
      evidence: 'validated',
      get: function (n) {
        return n.stats ? n.stats.t90pct : null;
      }
    },
    nsi: {
      good: 'down',
      label: 'NSI',
      unit: '',
      evidence: 'experimental',
      get: function (n) {
        return n.comp ? n.comp.nsi : null;
      }
    },
    sleepEff: {
      good: 'up',
      label: 'Sleep Eff',
      unit: '%',
      evidence: 'emerging',
      get: function (n) {
        return n.motSleep ? n.motSleep.sleepEff : null;
      }
    },
    meanHr: {
      good: 'down',
      label: 'Mean HR',
      unit: 'bpm',
      evidence: 'measured',
      get: function (n) {
        return n.stats ? n.stats.meanHr : null;
      }
    },
    // -III §1: per-night PB BURDEN (oscillation episodes / hr) so the Integrator Longitudinal view trends
    // periodic breathing across nights + couples it (Pearson) against the other crossnight metrics. The
    // generic ganglior.crossnight ingester picks it up with no Integrator code. HEURISTIC per
    // oxydex-registry — OxyDex infers respiration from an SpO₂-oscillation proxy, so it is NEVER `measured`.
    pbIndex: {
      good: 'down',
      label: 'PB Index',
      unit: '/hr',
      evidence: 'heuristic',
      cite: 'Periodic-breathing oscillation episodes per hour — derived SpO₂-oscillation signature, not an airflow-scored event. Lowered from experimental by the Modrat read, pre-statements/2026-12-23-oxydex-event-indices-study.md (Kestrel #25466, Tern #25475): tested on the OxyDex code after #8732, not on the stamped file. One set decides: on challenge the rank correlation was 0.17, the area under the curve 0.57, and the gain over ODI-4 -0.16.',
      get: function (n) {
        if (!n.osc || n.osc.episodeCount == null) return null;
        var dm = pbMinutes(n);
        return dm && dm > 0 ? +(n.osc.episodeCount / (dm / 60)).toFixed(2) : null;
      }
    }
  };
  /* §∅ — THE MINUTES THE OSCILLATION DETECTOR COULD READ. `durationMin` is the envelope, first stamp to
     last, and no episode can be found across a hole, so a rate over the envelope fell with each missing
     hour and read as a low burden. A night with a hole states its recorded time in `stats.recordedMin`,
     and an older export states it only in `coverage.recordedSec`. A night that states neither has no
     declared hole, and its envelope is its recorded time. `nightWeight` carries the share beside it. */
  function pbMinutes(n) {
    var st = n.stats || {},
      rec = n.coverage && n.coverage.recordedSec;
    if (typeof st.recordedMin === 'number' && isFinite(st.recordedMin)) return st.recordedMin;
    if (typeof rec === 'number' && isFinite(rec)) return rec / 60;
    return st.durationMin;
  }
  function nightTms(n) {
    /* §∅ — a stated `startTs` must be a finite number. A NaN, an `Infinity` or a string reached the
       cross-night time axis as the night's `tMs` (residue 2026-12-01-the-oxydex-night-time-passes-a-
       non-finite-start-through). A stated but unusable stamp answers null; it does not borrow the
       date field, because a broken stamp is not an absent one. */
    if (n.stats && n.stats.startTs != null) return typeof n.stats.startTs === 'number' && isFinite(n.stats.startTs) ? n.stats.startTs : null;
    // The shape test stays here, so this still accepts exactly the nights it accepted. The INSTANT
    // comes from clock.js, which range-validates the components (Clock Contract §2.7) — the bare
    // `Date.UTC` that stood here turned a `2026-02-30` night into 2026-03-02. `parseTimestamp`
    // REQUIRES a time component, so a date-only field is anchored at midnight explicitly, which is
    // what `Date.UTC(y, m, d)` already meant. Called INSIDE the body: `OxyDex.src.html` loads this
    // file BEFORE clock.js, so a module-scope alias would throw at evaluation (CLAUDE.md §👥.3).
    if (n.date && /^\d{4}-\d{2}-\d{2}/.test(n.date)) {
      var p = DexClock.parseTimestamp(String(n.date).slice(0, 10) + ' 00:00:00');
      return p ? p.tMs : null;
    }
    return null;
  }
  function nightWeight(n) {
    var c = n.stats && n.stats.coverage != null ? n.stats.coverage : n.stats && n.stats.analyzedPct != null ? n.stats.analyzedPct : null;
    /* §∅ — THE COVERAGE A NIGHT PUBLISHES IS A BLOCK, AND THIS DIVIDED IT BY 100.
       `oxyCoverage` (oxydex-dsp.js:6876) sets `stats.coverage` from `DexExport.coverageFromSegments`
       (dex-export.js:145), which answers `{ kind, spanSec, segments[], recordedSec, n, source }` — a
       declaration, not a percentage. `c / 100` on that object is NaN, and `Math.max(0.05, NaN)` is
       NaN, so EVERY night that declares a hole weighed no number at all. A NaN weight is not a
       down-weighting: `wmean`/`wsd`/`ols` all go NaN, `central.mean` and `sd` publish null, and the
       ratio behind `zLatest` goes NaN and was then published as 0σ — "the newest night sits exactly
       on its baseline" — while the export's `_round(NaN)` emitted a null weight beside
       `weightAbsent:true`, filing a night measured at 68 % as a night nobody measured.
       Measured on the card's own five-night series with one 88 % night: mean/spread null and
       zLatest 0, where the same series at its real share reads mean 94.5, sd 3.0, zLatest 0.36.
       The share is `recordedSec / spanSec`, the two figures the block does publish; a block that
       states neither is unmeasured and answers null. The bare-number arm stays for `analyzedPct`
       and for every fixture that states a percentage, so nothing that worked before moves. */
    if (c != null && typeof c === 'object') {
      var recSec = c.recordedSec,
        spanSec = c.spanSec;
      c = typeof recSec === 'number' && isFinite(recSec) && typeof spanSec === 'number' && isFinite(spanSec) && spanSec > 0 ? (100 * recSec) / spanSec : null;
    }
    /* §∅ — a night that states NEITHER coverage NOR an analysed share returns `null`, never 1. An
       unmeasured night must not outweigh a night measured at 90 %. `crossnight-envelope.js` reads
       this null, flags the row with `weightAbsent`, weights the fits at its floor and publishes
       that floor as the coefficient it applied. */
    /* §∅ — a non-finite share is unmeasured too. `-Infinity` passed the null test and went through
       `Math.max` as a measured 5 % night (residue 2026-12-01-the-oxydex-night-weight-passes-a-non-
       finite-coverage-through). The global `isFinite` keeps a numeric string weighing as before. */
    /* A share has an upper limit of 1. Only `CrossNightEnvelope.build` set it, so on the fallback arm
       and on the robust-baseline card a night stated at 900 % weighed as nine full nights. */
    return c != null && isFinite(c) ? Math.max(0.05, Math.min(1, c / 100)) : null;
  }
  /* XCF-1 (board #13490) — THE POPULATION WAS PUBLISHED, THE LOSS WAS NOT. `crossNight` filters a
     non-finite value out and publishes `n` over the survivors alone, so a 20-night fold with 6
     absent values read `n: 14` and no key said which 6 went. `weightAbsentCount` beside it counts
     an absent WEIGHT, which is a different fact and names no night. PXC-1 (#7257) fixed this for
     `pulsedex-cross.js`, and this is that shape. The census stays OUTSIDE the engine region, which
     test group "Cross-Dex constant drift (P12)" holds byte-identical across six `*-cross.js` files,
     so it sits in the node block layer and no number moves. A night missing from one metric reduces
     COVERAGE and breaks no continuous stretch of signal, so this annotates and refuses nothing
     (owner ruling 2026-09-17). `orderBasis` names the axis that ordered the series: an undated
     night sorts last in both arms above and the engine trends over the index, which is a real axis
     and not a chronological one. */
  /* The reason reader of one metric. The DSP writes `absentReasons` beside its nulls; an export from before that
     key states the motion fault only, and any other absent value there stays unexplained. */
  function absentReasonOf(id) {
    return function (n) {
      var r = n && n.absentReasons ? n.absentReasons[id] : null;
      if (r == null && id === 'sleepEff' && n) r = n.sleepWakeReason;
      return typeof r === 'string' && r !== '' ? r : null;
    };
  }
  function _oxyDroppedCensus(block, items) {
    var rows = block && block.metrics;
    if (!rows || !Array.isArray(items)) return block;
    for (var id in OXY_DEFS) {
      var row = rows[id];
      if (!row || typeof row !== 'object') continue;
      var dropped = { n: 0, undated: 0, tMs: [], dates: [], byReason: {} };
      var reason = absentReasonOf(id);
      var undatedKept = 0;
      var get = OXY_DEFS[id].get;
      for (var i = 0; i < items.length; i++) {
        var v = get(items[i]);
        var raw = nightTms(items[i]);
        var t = typeof raw === 'number' && isFinite(raw) ? raw : null;
        if (typeof v === 'number' && isFinite(v)) {
          if (t == null) undatedKept++;
          continue;
        }
        dropped.n++;
        var why = reason(items[i]) || 'no-value';
        dropped.byReason[why] = (dropped.byReason[why] || 0) + 1; // absence-ok: a tally starts at 0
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
  // build the cross-night EXPORT block. MIGRATED to ganglior.crossnight v1.0 via the
  // shared CrossNightEnvelope.build (shape only) — math is OxyDex's local crossNight().
  // nightsChrono = ascending by time. Falls back to the legacy shape if the shared
  // builder isn't bundled.
  function crossNightBlock(nightsChrono) {
    if (global.CrossNightEnvelope) {
      var block = global.CrossNightEnvelope.build({
        node: 'OxyDex',
        nodeVersion: '1.0',
        unit: 'night',
        items: nightsChrono,
        t0Of: nightTms,
        weightOf: nightWeight,
        crossNight: crossNight,
        metrics: Object.keys(OXY_DEFS).map(function (id) {
          var d = OXY_DEFS[id];
          return { id: id, label: d.label, unit: d.unit, goodDirection: d.good, evidence: d.evidence, cite: d.cite, get: d.get, reason: absentReasonOf(id) };
        })
      });
      return _oxyDroppedCensus(block, nightsChrono);
    }
    // ── legacy fallback (pre-envelope shape) ──
    /* The caller's order numbered the nights here, so reversed input flipped the sign of `zLatest`
       and the trend label (Tern batch 76 A3). Sort by `nightTms`, undated nights last, as the
       envelope arm does; the sort is stable, so equal stamps keep the caller's order. */
    nightsChrono = (nightsChrono || []).slice().sort(function (a, b) {
      var ta = nightTms(a),
        tb = nightTms(b);
      if (ta == null) return tb == null ? 0 : 1;
      if (tb == null) return -1;
      return ta - tb;
    });
    var out = { doc: 'night-to-night robust stats — same crossNight() engine as PpgDex/ECGDex', metrics: {} };
    /* §∅ — THE FALLBACK ARM CANNOT ANSWER `null`. `nightWeight` answers null for a night that states
       neither coverage nor an analysed share, and `crossNight` reads `p.w != null ? p.w : 1` one stack
       frame down — so that null became a FULL weight and an unmeasured night outweighed a night measured
       at 20 %. Measured on two nights (90 at 20 %, 99 unmeasured): this loop published 97.5, where the
       floor gives 91.8. The envelope arm already reads the null as absent, weights it at the floor and
       counts the rows; this arm keeps the same floor COEFFICIENT and travels the absence on
       `weightAbsentCount`, in the envelope's own vocabulary. `ecgdex-cross.js` and `ppgdex-cross.js`
       carry the same repair in their own fallbacks. */
    var weights = nightsChrono.map(nightWeight);
    var covAbsent = weights.map(function (w) {
      return w == null || !isFinite(w);
    });
    for (var k in OXY_DEFS) {
      var d = OXY_DEFS[k];
      var ser = nightsChrono.map(function (n, i) {
        return { x: i, t: nightTms(n), v: d.get(n), w: covAbsent[i] ? 0.05 : weights[i] };
      });
      out.metrics[k] = crossNight(ser, { good: d.good });
    }
    out.weightAbsentCount = covAbsent.filter(Boolean).length;
    out.nights = nightsChrono.map(function (n) {
      /* A fallback row carries EVERY metric of `OXY_DEFS`, under the metric id. It carried three of the
         seven. A metric with no finite value is null, so the key stays in the JSON. */
      var row = { date: n.date || fmtDateUTC(nightTms(n)), startTs: nightTms(n) };
      for (var id in OXY_DEFS) {
        var v = OXY_DEFS[id].get(n);
        row[id] = typeof v === 'number' && isFinite(v) ? v : null;
      }
      return row;
    });
    return _oxyDroppedCensus(out, nightsChrono);
  }

  global.OXYCross = { crossNight, MK_MIN_N, crossNightBlock, ols, mannKendall, bootstrapDeltaCI, fmtDateUTC, fmtDateTimeUTC, OXY_DEFS, nightTms, nightWeight };
})(window);
