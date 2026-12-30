/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Dex Suite · CROSS-NIGHT ANALYTICS ENGINE  (pulsedex-cross.js)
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
   Exposes window.PulseCross. Math IDENTICAL to ppgdex/ecgdex/oxydex-cross.js
   (suite convention: duplicated locally per app).
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';
  /* §∅ AN ABSENT STAMP IS NOT 1970. The legacy fallback below once sorted on `(a.t0Ms || 0)`, so a
     recording with no parsed stamp took the FIRST place in the list and read as the oldest one. A
     record with no finite stamp now sorts AFTER every dated one and keeps its insertion order; a
     measured stamp of 0 is still a stamp. The helper stays LOCAL and pure for two reasons: the arm
     that holds it runs only when `CrossNightEnvelope` is ABSENT, so it cannot borrow a comparator
     from that module, and tests/dex-tests.js slices it out of this source and runs it. Twin of
     `_byStamp` in ecgdex-app.js. */
  function _byStamp(key) {
    return function (a, b) {
      const x = a ? a[key] : undefined,
        y = b ? b[key] : undefined;
      const fx = typeof x === 'number' && isFinite(x),
        fy = typeof y === 'number' && isFinite(y);
      if (fx && fy) return x - y;
      if (fx) return -1;
      if (fy) return 1;
      return 0;
    };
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
      /* §∅ — AN UNMEASURABLE RATIO IS ABSENT, NEVER 0σ. The line below read `z = 0` when the
         ratio was not finite, which published the strongest claim the scale can carry — "the newest
         item sits EXACTLY on its baseline" — for a baseline that produced no number at all. ONE
         non-finite weight in the prior sends every weighted moment to NaN, so the same object reported
         `mean`, `cv` and `baselineSd` as null beside a reassuring 0σ: the one number a reader trusts
         was the only fabricated one. `z` keeps `null`, and `zSaturated` reads false rather than
         claiming a clamp that never ran. Every reader already tests `zLatest != null` and prints an em
         dash, and `crossnight-envelope.js` answers a null `zFlag`. These clones are graded
         byte-for-byte by the P12 drift group, so this text is identical in all six. Found by Shrike in
         its ABSENCE audit; the OxyDex twin shipped in #5229. */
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

  // ENVELOPE-FOLLOWUPS-V §2: each metric self-describes its `evidence` tier (sourced from
  // pulsedex-registry.js) so the Integrator Longitudinal view BADGES the crossnight trend/coupling
  // cards (evBadge reads metrics{}.evidence; an ungraded metric renders unbadged — a COVERAGE-MANDATE
  // gap). Tiers mirror the registry exactly: rMSSD/SDNN/ln rMSSD/Baevsky SI validated · Pulse HR
  // measured · DFA α1 emerging.
  // REGISTRY-PROJECTION Phase 2 (array-node residue): hoisted to module scope + exported as PULSE_DEFS
  // below so `registry-defs-parity` can gate it against PULSE_REGISTRY. It was function-local, which is
  // why that gate could only ⊘ SKIP. Read-only here — CrossNightEnvelope.build never mutates it.
  const METRICS = [
    { id: 'rmssd', label: 'rMSSD', unit: 'ms', goodDirection: 'up', evidence: 'validated', get: (s) => s.dispRm },
    { id: 'sdnn', label: 'SDNN', unit: 'ms', goodDirection: 'up', evidence: 'validated', get: (s) => s.dispSd },
    { id: 'lnRMSSD', label: 'ln rMSSD', unit: '', goodDirection: 'up', evidence: 'validated', get: (s) => s.lnrmssd },
    { id: 'hr', label: 'Pulse HR', unit: 'bpm', goodDirection: 'down', evidence: 'measured', get: (s) => s.dispHr },
    { id: 'dfaAlpha1', label: 'DFA α1', unit: '', goodDirection: 'up', evidence: 'emerging', get: (s) => s.dfa1 },
    // MET-8b — the long-term exponent trends beside α1. A stored row from before it carries no `dfa2`.
    { id: 'dfaAlpha2', label: 'DFA α2', unit: '', goodDirection: 'up', evidence: 'emerging', get: (s) => (s.dfa2 == null ? null : s.dfa2) },
    { id: 'si', label: 'Baevsky SI', unit: '', goodDirection: 'down', evidence: 'validated', get: (s) => s.si }
  ];
  // id-keyed projection of METRICS — the shape `registry-defs-parity` reads (it iterates Object.keys and
  // falls back to REG[defId] when idForLabel misses). Same objects, no second source of truth.
  const PULSE_DEFS = METRICS.reduce((o, m) => {
    o[m.id] = m;
    return o;
  }, {});

  // build the cross-recording EXPORT block from a list of PulseDex result objects.
  // Standardized ganglior.crossnight v1.0 via the shared CrossNightEnvelope.build
  // (shape only) — MATH is PulseDex's local crossNight(). Falls back to a legacy
  // shape if the shared builder isn't bundled. `unit:'recording'` (PulseDex sessions
  // are daily readings / overnight files, not strictly nights).
  /* XC-2 (Tern batch 78, A4) — the fallback row date comes from this local helper. It reads the floating
     stamp through getUTC* (Clock Contract §5) and needs no other module. A stamp that is absent or
     not finite has no date, as in the envelope. */
  function _fmtDateUTC(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    const d = new Date(ms),
      p2 = (x) => (x < 10 ? '0' : '') + x;
    return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
  }
  /* PXC-1 (Shrike 318 F1, F2) — THE POPULATION WAS PUBLISHED, THE LOSS WAS NOT.
     `crossNight` filters a non-finite value out and publishes `n` over the survivors alone, so a
     20-recording window with 6 absent values read `n: 14` and no key said which 6 went. The engine
     region is byte-identical across six `*-cross.js` files (test group "Cross-Dex constant drift
     (P12)"), so this census stays OUTSIDE it, in the node block layer, which is where the sibling
     `cpapdex-cross.js` already names `weighedNights` and `unweighedNights` per metric. §∅ asks an
     output over absent input to report the absence; a gap between recordings reduces COVERAGE and
     never breaks one continuous stretch of signal, so this annotates and refuses nothing (owner
     ruling 2026-09-17).
     The population is the node's own item list, which is the list each metric drew from.
     F2 — AN UNDATED RECORDING EARNS ITS PLACE BY ARRIVING. `_byStamp` sorts an undated recording
     last and keeps arrival order among the undated ones, and the engine then trends over the index
     axis: it nulls `slopePerDay` and keeps `slope`, `r2` and `tau`. The index axis is a real axis,
     it is just not a chronological one here, and one undated recording must not discard a trend
     measured over twenty dated ones. So the fix is a NAME: `orderBasis` tells a consumer what
     ordered the series it is reading. */
  /* ONE RECORD LENGTH IN ONE TREND (Tern #23118). SDNN grows with the record length, so a run of
     5-minute readings and then a run of whole nights reads as a rise that no body made. The block
     trends the length class that has more recordings, and the longer class on a tie. It adds no
     recording of another class to reach a floor. The limits are the ones of `classifyRecording` in
     `pulsedex-dsp.js`, and a test holds the two together.
     EXERCISE IS ITS OWN CLASS. A run or a ride of 20 minutes is as short as a reading at rest, and
     one trend over the two shows a change that is only the difference between them. The class reads
     `mode`, which holds the choice of the wearer when there is one. So a resting record that the
     automatic rule takes for exercise comes back when the wearer sets its type to spot.
     A RECORDING THAT STATES NO LENGTH IS `unknown`. It takes the trend only when no recording of the
     list has a stated class, because an absent length must not outvote a measured one. A generated recording is not the wearer, so it leaves when a real recording is present.
     A list of generated recordings alone stays, and `generated` marks it. */
  const PX_OVERNIGHT_MIN = 90;
  const PX_CONTINUOUS_MIN = 20 * 60;
  function recordClass(s) {
    const d = s && typeof s.durMin === 'number' && isFinite(s.durMin) ? s.durMin : null;
    if (d == null) return 'unknown';
    if (s.mode === 'exercise') return 'exercise';
    return d >= PX_CONTINUOUS_MIN ? 'continuous' : d >= PX_OVERNIGHT_MIN ? 'overnight' : 'spot';
  }
  function selectRows(given) {
    const list = Array.isArray(given) ? given : [];
    const reasonOf = new Map();
    const isGen = (s) => !!s && s.synthetic === true;
    const real = list.filter((s) => !isGen(s));
    const generated = list.length > 0 && real.length === 0;
    if (!generated) for (const s of list) if (isGen(s)) reasonOf.set(s, 'generated');
    const pool = generated ? list : real;
    const counts = { spot: 0, overnight: 0, continuous: 0, exercise: 0, unknown: 0 };
    for (const s of pool) counts[recordClass(s)]++;
    let rowClass = null;
    if (pool.length) {
      rowClass = 'continuous';
      if (counts.overnight > counts[rowClass]) rowClass = 'overnight';
      if (counts.spot > counts[rowClass]) rowClass = 'spot';
      if (counts.exercise > counts[rowClass]) rowClass = 'exercise';
      if (counts.unknown === pool.length) rowClass = 'unknown';
    }
    const rows = pool.filter((s) => recordClass(s) === rowClass);
    const LEFT = { exercise: 'exercise-recording', unknown: 'no-record-length' };
    for (const s of pool) if (recordClass(s) !== rowClass) reasonOf.set(s, LEFT[recordClass(s)] || 'other-record-class');
    return {
      rows,
      reasonOf,
      summary: {
        rowClass,
        rowsGiven: list.length,
        rowsTrended: rows.length,
        spotRows: counts.spot,
        overnightRows: counts.overnight,
        continuousRows: counts.continuous,
        exerciseRows: counts.exercise,
        unknownRows: counts.unknown,
        generatedExcluded: list.length - pool.length,
        generated
      }
    };
  }
  function _pxDroppedCensus(block, items, sel) {
    const rows = block && block.metrics;
    if (!rows || !Array.isArray(items)) return block;
    block.rowSelection = sel.summary;
    for (const m of METRICS) {
      const row = rows[m.id];
      if (!row || typeof row !== 'object') continue;
      const dropped = { n: 0, undated: 0, tMs: [], dates: [], byReason: {} };
      let undatedKept = 0;
      for (const s of items) {
        const out = sel.reasonOf.get(s) || null;
        const v = out ? null : m.get(s);
        const t = s && typeof s.t0Ms === 'number' && isFinite(s.t0Ms) ? s.t0Ms : null;
        if (typeof v === 'number' && isFinite(v)) {
          if (t == null) undatedKept++;
          continue;
        }
        dropped.n++;
        const why = out || 'no-value';
        dropped.byReason[why] = (dropped.byReason[why] || 0) + 1; // absence-ok: a tally starts at 0
        if (t == null) dropped.undated++;
        dropped.tMs.push(t);
        dropped.dates.push(_fmtDateUTC(t));
      }
      row.droppedItems = dropped;
      row.undatedKept = undatedKept;
      row.orderBasis = row.n ? (undatedKept ? 'arrival' : 'date') : null; // no value, so no axis ordered one (#24191 D4)
    }
    return block;
  }
  function crossNightBlock(given) {
    const all = Array.isArray(given) ? given : [];
    const sel = selectRows(all);
    const list = sel.rows;
    if (window.CrossNightEnvelope) {
      const block = window.CrossNightEnvelope.build({
        node: 'PulseDex',
        nodeVersion: '1.0',
        unit: 'recording',
        items: list,
        t0Of: (s) => s.t0Ms,
        /* §∅ — An unmeasured share answers `null`, never an in-band 0.05. The old arm sent an
           absent share through the floor clamp, so the recording published as one MEASURED at 5 per
           cent and no reader could tell the two apart (#6802). The envelope reads `null` as
           UNMEASURED: it applies the same floor coefficient, flags the row `weightAbsent`, leaves
           `lowQuality` null, and counts the rows in `window.weightAbsentCount`. The local floor clamp
           stays, for parity with the five other providers. A measured 0 keeps the floor, because 0 is
           a real share. */
        weightOf: (s) => (typeof s.coverage === 'number' && isFinite(s.coverage) ? Math.max(0.05, s.coverage / 100) : null),
        crossNight: crossNight,
        metrics: METRICS
      });
      return _pxDroppedCensus(block, all, sel);
    }
    // ── legacy fallback (pre-envelope shape) ──
    const sorted = [...list].sort(_byStamp('t0Ms'));
    /* §∅ — The fallback arm cannot answer `null`: `crossNight` reads `p.w != null ? p.w : 1`, so a
       null weight becomes a FULL recording one layer down. So an absence keeps the floor COEFFICIENT
       and travels on a flag beside the number, in the envelope's own vocabulary. */
    const covAbsent = sorted.map((s) => typeof s.coverage !== 'number' || !isFinite(s.coverage));
    const cov = sorted.map((s, i) => (covAbsent[i] ? 0.05 : Math.max(0.05, Math.min(1, s.coverage / 100))));
    const out = { doc: 'recording-to-recording robust stats — same crossNight() engine as ECGDex/OxyDex', metrics: {} };
    for (const m of METRICS) {
      const ser = sorted.map((s, i) => ({ x: i, t: s.t0Ms, v: m.get(s), w: cov[i] }));
      out.metrics[m.id] = crossNight(ser, { good: m.goodDirection });
    }
    out.weightAbsentCount = covAbsent.filter(Boolean).length;
    /* XC-2 (Tern batch 78, A4) — the fallback publishes its rows, as the ECGDex and PPGDex fallbacks
       do. A row carries EVERY metric of the list, under the metric id. A metric with no finite value
       on the row is `null`, so the key stays in the JSON. */
    out.nights = sorted.map((s, i) => {
      // JSON drops an `undefined`, so an absent stamp and an absent share are null and keep their keys.
      const t0 = typeof s.t0Ms === 'number' && isFinite(s.t0Ms) ? s.t0Ms : null;
      const row = { t0Ms: t0, date: _fmtDateUTC(t0), coverage: covAbsent[i] ? null : s.coverage, ...(covAbsent[i] ? { weightAbsent: true } : {}) };
      for (const m of METRICS) {
        const v = m.get(s);
        row[m.id] = typeof v === 'number' && isFinite(v) ? v : null;
      }
      return row;
    });
    return _pxDroppedCensus(out, [...all].sort(_byStamp('t0Ms')), sel);
  }

  /* 166 F3 — THE CARD AND THE EXPORT READ ONE BLOCK. `renderCrossNightPx` held its own list of
     seven metrics, its own weights and its own engine calls, while the export read `METRICS` through
     `crossNightBlock`. So the surface omitted `ln rMSSD`, which the export publishes, and it printed
     a raw trend label over a sort order the envelope refuses as `insufficient` with the reason
     `undated-item`. This projects the block the export writes onto the flat fields the card reads,
     so one computation feeds both surfaces.

     The projection normalises the two block shapes, because a bundle without
     `crossnight-envelope.js` takes the legacy arm, whose `metrics[id]` is the raw engine answer.
     It is HAND-PICKED, as the envelope's own projection is: a field the card wants to print stays
     invisible to the card until this function names it. */
  function _cardStat(M) {
    if (!M) return {};
    const c = M.central || {},
      t = M.trend || {},
      b = M.baseline || {},
      ch = M.change || null;
    return {
      n: M.n,
      mean: c.mean,
      sd: c.sd,
      cv: c.cv,
      slopePerDay: t.slopePerDay,
      tau: t.mannKendall ? t.mannKendall.tau : null,
      p: t.mannKendall ? t.mannKendall.p : null,
      trendLabel: t.label,
      trendLabelReason: t.labelReason || null,
      zLatest: b.zLatest,
      zSaturated: !!b.zSaturated,
      deltaHalves: ch ? ch.deltaFirstHalfToSecond : null,
      ci: ch ? ch.ci95 : null
    };
  }
  function crossNightCard(list) {
    const block = crossNightBlock(list);
    const envelope = !!(block && block.schema && block.schema.name === 'ganglior.crossnight');
    const rows = (envelope ? block.series : block.nights) || [];
    /* The box of the card speaks of the newest recording. A z describes the last recording that holds its
       metric, which can be an older one, so `zNewest` says if the z belongs to the newest DATED recording. */
    const newest = envelope ? rows.reduce((k, row, i) => (row.t0Ms != null ? i : k), -1) : -1;
    const metrics = METRICS.map((m) => {
      const M = (block.metrics || {})[m.id] || null;
      const st = envelope ? _cardStat(M) : Object.assign({}, M);
      st.zNewest = st.zLatest != null && (!envelope || M.baseline.zItem === newest);
      /* XW-1 (F-3) — AN ABSENT RECORDING KEEPS ITS POSITION AS A NULL. The filter here closed the
         gap, so the spark joined the two neighbours of a recording with no value. */
      const values = rows.map((row) => {
        const v = envelope ? (row.values ? row.values[m.id] : null) : row[m.id];
        return typeof v === 'number' && isFinite(v) ? v : null;
      });
      return { id: m.id, label: m.label, unit: m.unit || '', goodDirection: m.goodDirection, evidence: m.evidence, st: st, values: values };
    });
    /* The envelope ranks its own callouts, so the card prints the ranking the export published. The
       legacy arm has none, and these are the two rules the envelope applies, over the flat stats. */
    const headline = envelope
      ? block.headline || []
      : metrics.reduce((acc, m) => {
          const s = m.st;
          if (s.zLatest != null && Math.abs(s.zLatest) >= DexKernel.K.Z_HEADLINE) acc.push(m.label + ' ' + _zTxt(s) + 'σ vs your ' + (s.n - 1) + '-recording baseline');
          if (s.ci && (s.ci[0] > 0 || s.ci[1] < 0) && s.n >= 7) acc.push(m.label + ' shifted ' + (s.deltaHalves > 0 ? '+' : '') + s.deltaHalves + m.unit + ' (95% CI excludes 0)');
          return acc;
        }, []);
    return {
      count: envelope ? block.window.count : rows.length,
      weightAbsentCount: (envelope ? block.window.weightAbsentCount : block.weightAbsentCount) ?? null,
      rowSelection: block.rowSelection,
      metrics: metrics,
      headline: headline
    };
  }
  /* ∅ — AT the clamp bound the published z is a FLOOR on the sigma, not the ratio (residue
     `2026-11-11-crossnight-z-prints-a-saturated-clamp`), so every reader prints the inequality. */
  function _zTxt(s) {
    return s.zSaturated ? (s.zLatest > 0 ? '≥ +' : '≤ −') + Math.abs(s.zLatest) : (s.zLatest > 0 ? '+' : '') + s.zLatest;
  }
  global.PulseCross = { crossNight, MK_MIN_N, selectRows, recordClass, crossNightBlock, crossNightCard, cardZText: _zTxt, ols, mannKendall, bootstrapDeltaCI, METRICS, PULSE_DEFS };
})(window);
