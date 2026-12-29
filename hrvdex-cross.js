/* ═════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Dex Suite · CROSS-NIGHT ANALYTICS ENGINE  (hrvdex-cross.js)
   ───────────────────────────────────────────────────────────────────────
   The HRVDex leg of residue `2026-11-08-three-nodes-emit-no-crossnight-export`:
   HRVDex, GlucoDex and MotionDex emitted no `ganglior.crossnight` envelope, so the
   Integrator longitudinal layer read nothing from them. This file added HRVDex;
   `glucodex-cross.js` and `motiondex-cross.js` added the other two. The row is closed.

   The math below is the suite's shared crossNight() engine, duplicated locally per
   node (suite convention — like parseTimestamp). This copy is BYTE-IDENTICAL to the
   region that `pulsedex-cross.js`, `ppgdex-cross.js` and `ecgdex-cross.js` already
   share, and `tests/dex-tests.js` holds the four against each other, so a drift in
   one of them reds. `oxydex-cross.js` and `cpapdex-cross.js` carry their own variants
   of the same math and stay outside that set (measured 2026-11-11). Only the metric
   table, the DEFS projection, the envelope call and the global name differ below.

   WHY EVERY ITEM WEIGHS THE SAME. The envelope down-weights an item by its coverage
   fraction, and a Welltory row carries none. A row states its own length in
   `_spanMin` or states nothing, and `recordedSec` in the node export is already
   `null` rather than 0 for the second case (DEEP-AUDIT-III §6.2). Deriving a weight
   from `_spanMin` would turn an unknown length into a coverage number, so every item
   weighs 1 and `window.coverageWeighted` reads false. The flag says which it is.

   Exposes window.HRVCross = { crossNight, crossNightBlock, selectRows, ols, mannKendall,
   bootstrapDeltaCI, METRICS, HRV_DEFS }.
   ═════════════════════════════════════════════════════════════════════════ */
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

  /* A row field is a number, null, or absent. The engine reads `v` and drops a non-finite one, so
     this reader states the absence once rather than at five call sites. NaN is what the CSV parser
     writes for an unreadable cell, and `0` is a legal rMSSD on a flat trace, so the test is
     finiteness and never truthiness. The test also reads the TYPE: the global `isFinite` converts
     `''`, `[]` and `false` to 0 and `true` to 1, so they entered a series as measured values (Tern
     batch 76 A1). A numeric string answers null too, because this reader is not a parser. */
  function _v(x) {
    return typeof x === 'number' && isFinite(x) ? x : null;
  }

  /* A NODE'S SCORE IS NOT THE VENDOR'S SCORE (#19931 section 2). `_hrv` could hold the readiness score of
     another node, on its own scale, so a change across the two was a change of the source. A row that
     an import wrote states it in one of three fields: the node name, the validity block, or the reason
     that the import carried none. The HRV Score reads the other rows only. */
  function _isImport(r) {
    return !!r && (r._upNode != null || r._upValidity != null || r._upReason === 'upstream-emitted-no-validity');
  }

  /* Each metric self-describes its `evidence` tier so the Integrator Longitudinal view BADGES the
     trend cards (evBadge reads metrics{}.evidence; an ungraded metric renders unbadged — a
     COVERAGE-MANDATE gap). Every field here is COPIED FROM `hrvdex-registry.js`, which is the source:
     `registry-defs-parity` holds label, unit, goodDirection and evidence of each id against
     HRV_REGISTRY and reds on a drift, with the registry winning.
     `get` reads the per-measurement row fields `_hrvParseSummaryRows` writes, so a row that carried
     no value contributes null and the envelope drops it from that metric's series instead of
     counting a zero.
     WHAT IS IN THIS TABLE, AND WHY LF/HF AND BAEVSKY SI ARE NOT. A metric qualifies only if it is
     (a) graded in `hrvdex-registry.js` and (b) carried by a parsed row in EVERY realm that calls
     `hrvBuildNodeExport` — the app, the Data Unifier, OverDex and the headless `HRVDex.compute`.
     LF/HF and Baevsky SI fail (b): they are `d_lfhf` and `d_si`, written by `computeDerived`, which
     the app runs and the headless path never does (measured 2026-11-11 — neither id appears in the
     committed export `uploads/synthetic_hrvdex_golden.node-export.json`, whose 30 measurement rows
     carry hr/meanRR/sdnn/rmssd/pnn50/mxdmn/sd1/sd2 and the vendor composites). A number in one realm
     and null in another is not a series, so the trend would say one thing to the app and another to
     the fold. `stress` and `hrvScore` are vendor composites, graded `experimental` here because the
     registry grades them so and the registry is what the badge reads — the same two ids PulseDex
     already trends. */
  /* THE RULES THAT SELECT ROWS (Tern #23085). The predicates are the ones of `hrvdex-dsp.js`, read at
     call time. Without that module no row is provably all-night or at rest. */
  const _dsp = () => (global.HRVDex && global.HRVDex._bare) || {};
  const _allNight = (r) => typeof _dsp()._hrvIsAllNight === 'function' && _dsp()._hrvIsAllNight(r);
  const _atRest = (r) => typeof _dsp()._hrvAtRest === 'function' && _dsp()._hrvAtRest(r);
  const _kindOf = (r) => (typeof _dsp()._hrvStatKind === 'function' ? _dsp()._hrvStatKind(r) : null);
  const METRICS = [
    { id: 'rmssd', label: 'rMSSD', unit: 'ms', goodDirection: 'up', evidence: 'validated', get: (r) => _v(r._rmssd) },
    { id: 'sdnn', label: 'SDNN', unit: 'ms', goodDirection: 'up', evidence: 'validated', get: (r) => _v(r._sdnn) },
    { id: 'hrRest', label: 'Resting HR', unit: 'bpm', goodDirection: 'down', evidence: 'measured', get: (r) => (_atRest(r) ? _v(r._hr) : null) },
    { id: 'stress', label: 'Stress', unit: '', goodDirection: 'down', evidence: 'experimental', get: (r) => _v(r._stress) },
    { id: 'hrvScore', label: 'HRV Score', unit: '', goodDirection: 'up', evidence: 'experimental', get: (r) => (_isImport(r) ? null : _v(r._hrv)) }
  ];
  // id-keyed projection of METRICS — the shape `registry-defs-parity` reads (it iterates Object.keys
  // and falls back to REG[defId] when idForLabel misses). Same objects, no second source of truth.
  const HRV_DEFS = METRICS.reduce((o, m) => {
    o[m.id] = m;
    return o;
  }, {});

  /* Build the cross-measurement EXPORT block from HRVDex's per-measurement rows. Standardized
     `ganglior.crossnight` v1.0 via the shared CrossNightEnvelope.build (SHAPE only) — the MATH is the
     local crossNight() above. A realm without the shared builder gets the legacy shape, the same
     fallback the other four cross modules carry.
     `unit:'recording'` — an HRVDex item is one Welltory measurement, as a PulseDex item is one
     reading; neither is a whole night. */
  /* XCF-1 (board #13490) — THE POPULATION WAS PUBLISHED, THE LOSS WAS NOT. `crossNight` filters a
     non-finite value out and publishes `n` over the survivors alone, so a 20-measurement window
     with 6 absent values read `n: 14` and no key said which 6 went. PXC-1 (#7257) fixed this for
     `pulsedex-cross.js`, and this is that shape. The census stays OUTSIDE the engine region, which
     test group "Cross-Dex constant drift (P12)" holds byte-identical across six `*-cross.js` files,
     so it sits in the node block layer and no number moves. A gap between measurements reduces
     COVERAGE and breaks no continuous stretch of signal, so this annotates and refuses nothing
     (owner ruling 2026-09-17). `orderBasis` names the axis that ordered the series: an undated
     measurement sorts last and the engine trends over the index, which is a real axis and not a
     chronological one. The stamp reader guards `_tMs` the way both arms above do. */
  function _hrvFmtDateUTC(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return null;
    const d = new Date(ms),
      p2 = (x) => (x < 10 ? '0' : '') + x;
    return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
  }
  /* ONE KIND OF ROW IN ONE TREND (Tern #23085). SDNN grows with the record length, so seven 5-minute
     rows and then seven 8 h rows read as a rise of 70 ms with p 0.012. The block trends the class that
     has more rows, and the all-night class on a tie. It adds no row of the other class to reach a floor.
     A generated row is not the wearer, so it leaves when a real row is present. A list of generated rows
     alone stays, and `generated` marks it. `reasonOf` keeps why each row left. */
  function _hrvSelectRows(list) {
    const reasonOf = new Map();
    const real = list.filter((r) => !(r && r._synthetic === true));
    const generated = list.length > 0 && real.length === 0;
    if (!generated) for (const r of list) if (r && r._synthetic === true) reasonOf.set(r, 'generated');
    const pool = generated ? list : real;
    const allNight = pool.filter(_allNight).length;
    const spot = pool.length - allNight;
    /* THE CLASS IS THE LENGTH AND THE KIND TOGETHER (#24191 D1). A whole-record SDNN and a median of
       window SDNNs do not belong in one series. The class with more rows wins. On a tie a stated
       whole-record class wins, then window medians, then a kind that no source states, and the
       all-night class goes before the spot class. */
    const KIND_RANK = ['whole-record', 'window-median', null];
    const classes = [];
    for (const kind of KIND_RANK)
      for (const night of [true, false]) {
        const n = pool.filter((r) => _allNight(r) === night && _kindOf(r) === kind).length;
        if (n) classes.push({ night, kind, n });
      }
    const win = classes.reduce((best, c) => (best && best.n >= c.n ? best : c), /** @type {any} */ (null));
    const rowClass = win ? (win.night ? 'all-night' : 'spot') : null;
    const rows = pool.filter((r) => _allNight(r) === win.night && _kindOf(r) === win.kind);
    for (const r of pool) {
      if (_allNight(r) !== win.night) reasonOf.set(r, 'other-record-class');
      else if (_kindOf(r) !== win.kind) reasonOf.set(r, 'other-statistic-kind');
    }
    /* A row with no stated length gets the spot treatment, and `spotRows` holds it. Its length is not
       known to be short, so `unknownSpanRows` counts it too (#24191 D2). */
    const unknownSpan = pool.filter((r) => !(r && typeof r._spanMin === 'number' && isFinite(r._spanMin))).length;
    return {
      rows,
      reasonOf,
      summary: {
        rowClass,
        statKind: win ? win.kind : null,
        rowsGiven: list.length,
        rowsTrended: rows.length,
        allNightRows: allNight,
        spotRows: spot,
        unknownSpanRows: unknownSpan,
        generatedExcluded: list.length - pool.length,
        generated
      }
    };
  }
  /* Why a row of the trended class gives this metric no value. A score that the source rule left out was
     a value, and a row with no stamp has no hour, so neither one is `no-value` or `not-at-rest`
     (#24191 D3). */
  function _importScoreOut(r) {
    return !!r && (r._scoreReason != null || (_isImport(r) && _v(r._hrv) != null));
  }
  function _absentWhy(id, r) {
    if (id === 'hrvScore' && _importScoreOut(r)) return 'import-score-excluded';
    if (id !== 'hrRest' || !r || _v(r._hr) == null) return 'no-value';
    return _v(r._tMs) == null ? 'no-stamp' : 'not-at-rest';
  }
  function _hrvDroppedCensus(block, items, sel) {
    const rows = block && block.metrics;
    if (!rows || !Array.isArray(items)) return block;
    block.rowSelection = sel.summary;
    for (const m of METRICS) {
      const row = rows[m.id];
      if (!row || typeof row !== 'object') continue;
      const dropped = { n: 0, undated: 0, tMs: [], dates: [], byReason: {} };
      let undatedKept = 0;
      for (const r of items) {
        const out = sel.reasonOf.get(r) || null;
        const v = out ? null : m.get(r);
        const t = r && typeof r._tMs === 'number' && isFinite(r._tMs) ? r._tMs : null;
        if (typeof v === 'number' && isFinite(v)) {
          if (t == null) undatedKept++;
          continue;
        }
        dropped.n++;
        const why = out || _absentWhy(m.id, r);
        dropped.byReason[why] = (dropped.byReason[why] || 0) + 1; // absence-ok: a tally starts at 0
        if (t == null) dropped.undated++;
        dropped.tMs.push(t);
        dropped.dates.push(_hrvFmtDateUTC(t));
      }
      row.droppedItems = dropped;
      /* A score that the source rule left out is a value that exists, so it has its own count beside
         `droppedItems.n`, which holds it too. 0 states that the rule looked and left out no score. */
      /* The ingest nulls the score before a row reaches this block, so it leaves `_scoreReason` behind.
         A row that still holds a score beside an import field counts too. */
      if (m.id === 'hrvScore') row.importScoresExcluded = items.filter(_importScoreOut).length;
      row.undatedKept = undatedKept;
      row.orderBasis = row.n ? (undatedKept ? 'arrival' : 'date') : null; // no value, so no axis ordered one (#24191 D4)
    }
    return block;
  }
  function crossNightBlock(given) {
    const all = Array.isArray(given) ? given : [];
    const sel = _hrvSelectRows(all);
    const list = sel.rows;
    if (global.CrossNightEnvelope) {
      const block = global.CrossNightEnvelope.build({
        node: 'HRVDex',
        nodeVersion: '1.0',
        unit: 'recording',
        items: list,
        t0Of: (r) => (r && typeof r._tMs === 'number' && isFinite(r._tMs) ? r._tMs : null),
        /* HQ-1 (Tern batch 203, 252 F2) — A ROW THAT STATES NO BEAT COUNT HAS NO MEASURED WEIGHT. The
           rule answered 1 for every row, so a row with no count weighed as one full reading. A row
           that states `_beats` keeps 1. A row that states none answers null, and the envelope marks
           it `weightAbsent` and keeps it in the population (reduced coverage annotates). The weights
           follow no coverage share, so `coverageWeighted` stays false, and the envelope then fits an
           absent weight as 1 (#18925). */
        weightOf: (r) => (r && typeof r._beats === 'number' && isFinite(r._beats) ? 1 : null),
        coverageWeighted: false,
        crossNight: crossNight,
        metrics: METRICS
      });
      return _hrvDroppedCensus(block, all, sel);
    }
    // ── legacy fallback (pre-envelope shape) ──
    /* ∅ §6 — the former `(a._tMs || 0)` key read an undated entry as 1970-01-01, so it sorted
       ahead of every dated one. An entry carries no date-less `t` to rebuild, so the shared event
       key does not apply here. An undated entry sorts LAST in arrival order, the same absence the
       envelope path's own `t0Of` answers with `null`. */
    const _sortKey = (r) => (r && typeof r._tMs === 'number' && isFinite(r._tMs) ? r._tMs : null);
    const sorted = [...list].sort((a, b) => {
      const ka = _sortKey(a);
      const kb = _sortKey(b);
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    const out = { doc: 'measurement-to-measurement robust stats — same crossNight() engine as ECGDex/OxyDex', metrics: {} };
    for (const m of METRICS) {
      const ser = sorted.map((r, i) => ({ x: i, t: r._tMs, v: m.get(r), w: 1 }));
      out.metrics[m.id] = crossNight(ser, { good: m.goodDirection });
    }
    return _hrvDroppedCensus(out, all, sel);
  }

  global.HRVCross = { crossNight, MK_MIN_N, crossNightBlock, selectRows: _hrvSelectRows, ols, mannKendall, bootstrapDeltaCI, METRICS, HRV_DEFS };
})(typeof window !== 'undefined' ? window : globalThis);
