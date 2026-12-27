/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * integrator-tch.js — Three-Cornered Hat (reference-free per-sensor error)
 *
 * PURE. NO DOM. Loaded as a plain global script (shares page scope) and by the
 * Node/browser test runners via env.IntegratorTCH. Deterministic — no Date.now,
 * no RNG, no I/O.
 *
 * WHAT — given THREE estimators of the SAME latent quantity (e.g. instantaneous
 * HR from ECGDex / PpgDex / OxyDex, or RMSSD from ECGDex / PpgDex / HRVDex),
 * recover EACH sensor's OWN error variance with NO gold-standard reference, from
 * the three pairwise-difference variances (Gray & Allan 1974):
 *
 *     V_AB = Var(A−B) = σ²_A + σ²_B − 2·Cov(n_A,n_B)
 *     σ²_A = ½(V_AB + V_AC − V_BC)      (classic — assumes Cov = 0)
 *     σ²_B = ½(V_AB + V_BC − V_AC)
 *     σ²_C = ½(V_AC + V_BC − V_AB)
 *
 * WHY NOT inside one PPG module — the three LEDs are co-located, so motion is
 * COMMON-MODE and TCH cancels common-mode by construction → false confidence.
 * The well-posed application is CROSS-NODE (chest/wrist/finger), where the noise
 * is largely independent. See INTEGRATOR-THREE-CORNERED-HAT-2026-07-02-BRIEF.md.
 *
 * CAVEAT (must be surfaced by the consumer): TCH measures PRECISION / instability,
 * NOT trueness — a bias shared by all three is invisible to it. That is fine for
 * the RMSSD-inflation problem, which IS excess variance. A further limit: POSITIVE
 * common-mode noise biases the classic estimate WITHOUT driving any variance
 * negative, so it cannot be detected reference-free — pass opts.rho (an externally
 * estimated common-mode correlation, e.g. from co-motion) to remove it; the auto
 * min-rho search only engages on the negative-variance failure mode.
 *
 * ⚠️ "EXTERNALLY estimated" IS LOAD-BEARING, AND ONE TEMPTING SOURCE IS NOT EXTERNAL.
 * A rho computed as corr(a−c, b−c) from the same three streams — which is what
 * tools/tch-per-epoch-rho.mjs returns — is the POLARIZATION IDENTITY:
 *     corr(a−c, b−c) ≡ ½(V_AC + V_BC − V_AB) / √(V_AC · V_BC)
 * i.e. a deterministic function of the three pairwise variances this solver already
 * has. Feeding it back as opts.rho adds no information and cannot break the
 * degeneracy it appears to resolve. Verified by simulation to 1.3e-15.
 * CROSS-DOMAIN-METHODS-FOLLOWUPS-2026-08-14 §1 proved rho is NOT identifiable from
 * three sources and WITHDREW the recommendation to "measure it directly" — this note
 * exists so that recommendation cannot be re-made from the code alone.
 * ════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  var EPS = 1e-9;

  /* ── basic stats (null/NaN-safe) ─────────────────────────────────────── */
  function _finite(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function mean(a) {
    var s = 0,
      n = 0;
    for (var i = 0; i < a.length; i++)
      if (_finite(a[i])) {
        s += a[i];
        n++;
      }
    return n ? s / n : null;
  }
  // population variance (÷N) — TCH difference-variances are consistent under ÷N
  function variance(a) {
    var m = mean(a);
    if (m == null) return null;
    var s = 0,
      n = 0;
    for (var i = 0; i < a.length; i++)
      if (_finite(a[i])) {
        var d = a[i] - m;
        s += d * d;
        n++;
      }
    return n ? s / n : null;
  }

  /* Variance of the paired difference (A−B), over indices where BOTH are finite. */
  function pairDiffVar(a, b) {
    var d = [];
    var n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) if (_finite(a[i]) && _finite(b[i])) d.push(a[i] - b[i]);
    if (d.length < 2) return null;
    return { v: variance(d), n: d.length };
  }

  /* ── Allan deviation vs averaging time τ (INTEGRATOR-THREE-CORNERED-HAT §3) ──
     Overlapping Allan variance/deviation of ONE evenly-spaced series at averaging
     factors `taus` (integers ≥1, in SAMPLES). For frequency-type data yᵢ (per-epoch
     HR / RMSSD levels): with m-sample overlapping averages ȳᵢ = mean(y[i..i+m-1]),
         AVAR(m) = 1/(2·K) · Σ (ȳ_{i+m} − ȳᵢ)²,   K = #{ i : i+2m ≤ N }
     Returns [{ m, avar, adev, n }] index-aligned to `taus`; avar/adev = null when the
     series is too short (N < 2m+1) or carries a non-finite sample. Assumes a REGULAR
     grid — index adjacency is treated as one step, so a gappy aligned epoch grid is
     approximated (fine for an indicative τ-curve, not a metrology claim). */
  function allanDeviation(series, taus) {
    var x = series || [],
      N = x.length,
      ok = true;
    for (var i = 0; i < N; i++)
      if (!_finite(x[i])) {
        ok = false;
        break;
      }
    var pre = null;
    if (ok) {
      pre = new Array(N + 1);
      pre[0] = 0;
      for (var j = 0; j < N; j++) pre[j + 1] = pre[j] + x[j];
    }
    return (taus || []).map(function (mRaw) {
      var m = Math.max(1, Math.round(mRaw));
      if (!ok || N < 2 * m + 1) return { m: m, avar: null, adev: null, n: 0 };
      var sum = 0,
        cnt = 0;
      for (var i = 0; i + 2 * m <= N; i++) {
        var d = (pre[i + 2 * m] - pre[i + m]) / m - (pre[i + m] - pre[i]) / m;
        sum += d * d;
        cnt++;
      }
      if (cnt < 1) return { m: m, avar: null, adev: null, n: 0 };
      var avar = sum / (2 * cnt);
      return { m: m, avar: avar, adev: Math.sqrt(avar), n: cnt };
    });
  }

  /* Per-sensor Allan-deviation-vs-τ via three-cornered hat in the ALLAN-VARIANCE
     domain — the ORIGINAL Gray–Allan use. The latent truth cancels in every pairwise
     difference, so AVAR(A−B, τ) reflects only sensor A+B noise at that averaging time;
     the classic TCH split then isolates each sensor's Allan variance:
         σ²ᵢ(τ) = ½( AVAR(i−j,τ) + AVAR(i−k,τ) − AVAR(j−k,τ) )  →  σᵢ(τ) = √σ²ᵢ(τ)
     seriesA/B/C: index-aligned plain-number arrays (alignTriplet output). opts.taus =
     averaging factors in samples (default [1,2,4,8]); opts.labels = node names. A τ whose
     series is too short yields null for that point; a slightly-negative split (the
     non-negativity artifact when a small-variance member is swamped by sampling noise)
     clamps to 0 — "error below the reference-free resolution at this τ", consistent with
     the classic σ-bar path. Classic (ρ=0) — indicative precision-vs-timescale that
     complements the ρ-aware whole-window σ bars. Returns { taus, adev:{label:[…|null]}, n:[…] } | null. */
  function allanTriplet(seriesA, seriesB, seriesC, opts) {
    opts = opts || {};
    var labels = opts.labels || ['A', 'B', 'C'];
    var taus = opts.taus || [1, 2, 4, 8];
    if (!seriesA || !seriesB || !seriesC) return null;
    // Same rule as threeCorneredHat — the tau-curve is keyed by label too (DA-V §2.1 F5).
    if (!_distinctLabels(labels)) return null;
    function diff(a, b) {
      var d = [],
        n = Math.min(a.length, b.length);
      for (var i = 0; i < n; i++) d.push(_finite(a[i]) && _finite(b[i]) ? a[i] - b[i] : NaN);
      return d;
    }
    var avAB = allanDeviation(diff(seriesA, seriesB), taus),
      avAC = allanDeviation(diff(seriesA, seriesC), taus),
      avBC = allanDeviation(diff(seriesB, seriesC), taus);
    var adev = {},
      ns = [],
      negAt = []; // per-tau: did the classic split go negative beyond tolerance (DA-V F6)
    adev[labels[0]] = [];
    adev[labels[1]] = [];
    adev[labels[2]] = [];
    for (var i = 0; i < taus.length; i++) {
      var Vab = avAB[i].avar,
        Vac = avAC[i].avar,
        Vbc = avBC[i].avar;
      if (Vab == null || Vac == null || Vbc == null) {
        adev[labels[0]].push(null);
        adev[labels[1]].push(null);
        adev[labels[2]].push(null);
        ns.push(0);
        continue;
      }
      /* A NEGATIVE SPLIT IS NOT RESOLVABLE AT THIS TAU — IT IS NOT ZERO (DEEP-AUDIT-V §2.1 F6).
         This clamped ANY negative split to 0 and published it as a real tau-curve point, so the
         renderer drew a finite marker at the BOTTOM of the chart: "this sensor is perfectly steady at
         that averaging time", from a solve that did not resolve. Measured on the golden's own
         geometry (N=24, four taus, 400 seeds): **19.8 % of published points were exactly 0**.

         The comment this replaces claimed the clamp was "the same as the classic sigma-bar path
         (threeCorneredHat's Math.max(cl.x,0))". THAT WAS FALSE, and it is why the defect looked
         principled: `threeCorneredHat` clamps only inside a +/-1e-9 tolerance (:346) and ANYTHING
         more negative sets `negative = true` and diverts to the correlated solve or returns ok:false.
         It never publishes a clamped negative as a measurement. This now uses the SAME tolerance, so
         the two really do agree — and the renderer's existing null-break becomes true by construction
         rather than by hope.

         `negativeAt` is published alongside so a consumer can say "not resolvable here" rather than
         infer it from a gap. NOTE the mechanism is deliberately NOT attributed to common-mode noise:
         injecting a common-mode term moved the count 440 -> 419, i.e. nothing. This ships on the
         honesty of 0-vs-null, not on a story about why the split goes negative. */
      var cl = classic(Vab, Vac, Vbc);
      var _tol = -1e-9; // the tolerance threeCorneredHat uses — single rule, two call sites
      var _neg = cl.a < _tol || cl.b < _tol || cl.c < _tol;
      adev[labels[0]].push(cl.a < _tol ? null : Math.sqrt(Math.max(cl.a, 0)));
      adev[labels[1]].push(cl.b < _tol ? null : Math.sqrt(Math.max(cl.b, 0)));
      adev[labels[2]].push(cl.c < _tol ? null : Math.sqrt(Math.max(cl.c, 0)));
      negAt.push(_neg);
      ns.push(Math.min(avAB[i].n, avAC[i].n, avBC[i].n));
    }
    return { taus: taus.slice(), adev: adev, n: ns, negativeAt: negAt, nNegative: negAt.filter(Boolean).length };
  }

  /* ── classic Gray–Allan closed form (assumes uncorrelated noise) ──────── */
  function classic(Vab, Vac, Vbc) {
    return {
      a: 0.5 * (Vab + Vac - Vbc),
      b: 0.5 * (Vab + Vbc - Vac),
      c: 0.5 * (Vac + Vbc - Vab)
    };
  }

  /* ── 3×3 linear solve (Cramer) — for the correlated Newton step ───────── */
  function solve3(M, y) {
    function det3(m) {
      return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    }
    var D = det3(M);
    if (Math.abs(D) < 1e-14) return null;
    var out = [];
    for (var col = 0; col < 3; col++) {
      var Mc = [M[0].slice(), M[1].slice(), M[2].slice()];
      for (var r = 0; r < 3; r++) Mc[r][col] = y[r];
      out[col] = det3(Mc) / D;
    }
    return out;
  }

  /* Solve the correlated system for a FIXED common-mode correlation rho.
     Model: Cov(n_i,n_j) = rho·s_i·s_j, so with s_i = √σ²_i:
        V_ij = s_i² + s_j² − 2·rho·s_i·s_j
     3 nonlinear eqs in (s_a,s_b,s_c). DAMPED Newton (backtracking line search on
     ‖f‖) with s clamped ≥ 0 — the raw system is nonlinear with multiple roots, so a
     bare Newton step from one start is unreliable. */
  function _residual(s, rho, Vab, Vac, Vbc) {
    return [s[0] * s[0] + s[1] * s[1] - 2 * rho * s[0] * s[1] - Vab, s[0] * s[0] + s[2] * s[2] - 2 * rho * s[0] * s[2] - Vac, s[1] * s[1] + s[2] * s[2] - 2 * rho * s[1] * s[2] - Vbc];
  }
  function _norm(f) {
    return Math.abs(f[0]) + Math.abs(f[1]) + Math.abs(f[2]);
  }
  function solveFixedRho(Vab, Vac, Vbc, rho, start) {
    var s = [Math.max(start[0], 1e-6), Math.max(start[1], 1e-6), Math.max(start[2], 1e-6)];
    for (var it = 0; it < 60; it++) {
      var f = _residual(s, rho, Vab, Vac, Vbc);
      if (_norm(f) < 1e-11) break;
      var sa = s[0],
        sb = s[1],
        sc = s[2];
      var J = [
        [2 * sa - 2 * rho * sb, 2 * sb - 2 * rho * sa, 0],
        [2 * sa - 2 * rho * sc, 0, 2 * sc - 2 * rho * sa],
        [0, 2 * sb - 2 * rho * sc, 2 * sc - 2 * rho * sb]
      ];
      var step = solve3(J, f);
      if (!step) return null;
      var lam = 1,
        cur = _norm(f),
        tried;
      for (var bt = 0; bt < 24; bt++) {
        tried = [Math.max(s[0] - lam * step[0], 0), Math.max(s[1] - lam * step[1], 0), Math.max(s[2] - lam * step[2], 0)];
        if (_norm(_residual(tried, rho, Vab, Vac, Vbc)) < cur) break;
        lam *= 0.5;
      }
      if (!(_finite(tried[0]) && _finite(tried[1]) && _finite(tried[2]))) return null;
      s = tried;
    }
    if (_norm(_residual(s, rho, Vab, Vac, Vbc)) > 1e-5) return null;
    return { a: s[0] * s[0], b: s[1] * s[1], c: s[2] * s[2] };
  }

  /* Multi-start wrapper: the fixed-rho system has multiple roots, so try several
     starts and keep the lowest-residual non-negative solution. */
  function _solveMulti(Vab, Vac, Vbc, rho) {
    var cl = classic(Vab, Vac, Vbc);
    var mV = (Vab + Vac + Vbc) / 3;
    var sq = function (x) {
      return Math.sqrt(Math.max(x, 1e-6));
    };
    var starts = [
      [sq(cl.a), sq(cl.b), sq(cl.c)],
      [sq(mV / 2), sq(mV / 2), sq(mV / 2)],
      [sq(Vab), sq(Vbc), sq(Vac)],
      [sq(Vab / 2) * 0.5, sq(Vab / 2), sq(Vac / 2)],
      [0.3, sq(Vab), sq(Vbc)],
      [sq(Vab), 0.3, sq(Vbc)]
    ];
    var best = null,
      bestRes = Infinity;
    for (var i = 0; i < starts.length; i++) {
      var sol = solveFixedRho(Vab, Vac, Vbc, rho, starts[i]);
      if (!sol || sol.a < -1e-6 || sol.b < -1e-6 || sol.c < -1e-6) continue;
      var res = _norm(_residual([sq(sol.a), sq(sol.b), sq(sol.c)], rho, Vab, Vac, Vbc));
      if (res < bestRes) {
        bestRes = res;
        best = { a: Math.max(sol.a, 0), b: Math.max(sol.b, 0), c: Math.max(sol.c, 0) };
      }
    }
    return best;
  }

  /* Generalized / correlated TCH (Premoli–Tavella / Ekström–Koppang spirit):
     the classic system is under-determined once noises correlate. We close it
     with a SINGLE common-mode rho (co-timed arousals hit all sites at once) and
     report the MINIMUM |rho| that restores a non-negative solution — i.e. "the
     smallest correlation you must assume to make the data consistent", which is
     exactly the honest quantity to surface. */
  /* THE GRID MUST END. The search walks rho upward by `rhoStep` until it passes `rhoMax`, so a step
     of 0, a negative step, a step too small to move the sum, and an endless `rhoMax` each made a loop
     that never returned. `null` already means "no fit on the grid", so a bad grid takes its own named
     reason: `correlated` throws it, and `threeCorneredHat` returns it as an ordinary refusal. */
  var RHO_STEP_MIN = 1e-6;
  function _rhoGridRefusal(opts) {
    if (opts.rhoStep != null && !(Number.isFinite(opts.rhoStep) && opts.rhoStep >= RHO_STEP_MIN)) return 'rhoStep must be a finite number of at least ' + RHO_STEP_MIN;
    if (opts.rhoMax != null && !Number.isFinite(opts.rhoMax)) return 'rhoMax must be a finite number';
    return null;
  }

  function correlated(Vab, Vac, Vbc, opts) {
    opts = opts || {};
    var badGrid = _rhoGridRefusal(opts);
    if (badGrid) throw new RangeError(badGrid);
    var rhoMax = opts.rhoMax != null ? opts.rhoMax : 0.95;
    var rhoStep = opts.rhoStep != null ? opts.rhoStep : 0.01;
    for (var rho = 0; rho <= rhoMax + EPS; rho += rhoStep) {
      var sol = _solveMulti(Vab, Vac, Vbc, rho);
      if (sol && sol.a >= -1e-6 && sol.b >= -1e-6 && sol.c >= -1e-6) {
        return {
          a: Math.max(sol.a, 0),
          b: Math.max(sol.b, 0),
          c: Math.max(sol.c, 0),
          rho: +rho.toFixed(4)
        };
      }
    }
    return null;
  }

  /* ── main entry ───────────────────────────────────────────────────────
     seriesA/B/C: arrays of the SAME quantity, index-aligned (use alignTriplet
     first for {tMin,v} epoch objects). labels: node names in A/B/C order.
     Returns per-sensor σ²/σ, the method used, the assumed rho, inverse-variance
     weights, the culprit (largest σ²), n, and an honest reason string. */
  /* CORNER LABELS MUST BE DISTINCT, AND THIS REFUSES WHEN THEY ARE NOT (DEEP-AUDIT-V §2.1 F5).
     Every result this module publishes is keyed BY LABEL — `_bylabel` does `o[labels[0]]=s.a;
     o[labels[1]]=s.b; o[labels[2]]=s.c` on a plain object — so two corners sharing a label silently
     OVERWRITE, and a "three-cornered hat" comes back with two keys and `ok:true`. Measured on one
     real geometry: `labels:['ECGDex','PpgDex','PpgDex']` returned
     `{ECGDex:1.008, PpgDex:16.779}` where the distinct-label solve gives
     `{ECGDex:1.008, PpgDex:2.961, HRVDex:16.779}` — the SECOND corner's error replacing the first's,
     i.e. the quieter device silently taking the noisier one's sigma, and the surviving weight then
     applied to BOTH rows in the reconciled mean.

     Reachable on real data: the capture tree writes a Verity `_PPG` and an O2Ring `_PPG` on the same
     night and BOTH route to PpgDex, so `schema.node` is not a device identity. The caller must supply
     something that is; this makes the requirement enforced rather than assumed. Refusing is right
     rather than de-duplicating here — a hat solved on two corners is not a three-cornered hat, and
     silently returning one would be the same lie in a smaller font. */
  function _distinctLabels(labels) {
    if (!labels || labels.length !== 3) return false;
    var a = String(labels[0]),
      b = String(labels[1]),
      c = String(labels[2]);
    return a !== b && a !== c && b !== c;
  }

  /* ── IS ONE SENSOR WORSE THAN ANOTHER, OR IS THE GAP A DRAW? (Swift F15) ────────────────────────
     Three sensors with equal error always give a largest σ², so the argmax alone named one of them the
     faulty one in each case. The gap between two sensors has an exact form that needs no σ² at all:
     Var(X−C) − Var(Y−C) is the covariance of (X−Y) and (X+Y−2C). It is zero when X and Y have equal
     error variance, also under one shared correlation between the errors. So the question is whether
     those two series are uncorrelated.
     The correlation is taken on RANKS, because one spike must not decide it. Its degrees of freedom use
     the EFFECTIVE number of epochs, because the errors of neighbour epochs are alike: at a lag-1
     correlation of 0.8 the plain count names a culprit among equals in one case of five.
     Returns the two-sided p, or null when the series cannot carry the test. */
  function _tP(r, df) {
    // Student's t, as its finite series for whole degrees of freedom
    var s = Math.min(1, Math.abs(r)),
      c2 = 1 - s * s,
      odd = df % 2 === 1,
      term = odd ? Math.sqrt(c2) : 1,
      sum = 0;
    for (var k = odd ? 3 : 2; k <= df; k += 2) {
      sum += term;
      term *= (c2 * (k - 1)) / k;
    }
    return Math.max(0, Math.min(1, 1 - (odd ? (2 / Math.PI) * (Math.asin(s) + s * sum) : s * sum)));
  }
  function _ranks(x) {
    var o = x
        .map(function (v, i) {
          return { v: v, i: i };
        })
        .sort(function (a, b) {
          return a.v - b.v;
        }),
      out = new Array(x.length),
      i = 0;
    while (i < o.length) {
      var j = i;
      while (j + 1 < o.length && o[j + 1].v === o[i].v) j++;
      for (var k = i; k <= j; k++) out[o[k].i] = (i + j) / 2; // equal values share the middle rank
      i = j + 1;
    }
    return out;
  }
  function _corr(x, y, lag) {
    var n = x.length,
      mx = 0,
      my = 0,
      sxy = 0,
      sxx = 0,
      syy = 0,
      i;
    for (i = 0; i < n; i++) {
      mx += x[i];
      my += y[i];
    }
    mx /= n; // one division, so that a constant series has a spread of exactly 0
    my /= n;
    for (i = 0; i < n; i++) {
      sxx += (x[i] - mx) * (x[i] - mx);
      syy += (y[i] - my) * (y[i] - my);
      if (i >= lag) sxy += (x[i] - mx) * (y[i - lag] - my);
    }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
  }
  function varianceGapP(X, Y, C) {
    var d = [],
      s = [];
    for (var i = 0; i < X.length; i++) {
      if (typeof X[i] !== 'number' || typeof Y[i] !== 'number' || typeof C[i] !== 'number' || !isFinite(X[i] + Y[i] + C[i])) continue;
      d.push(X[i] - Y[i]);
      s.push(X[i] + Y[i] - 2 * C[i]);
    }
    var n = d.length;
    if (n < 4) return null;
    d = _ranks(d);
    s = _ranks(s);
    var r = _corr(d, s, 0);
    if (r == null) return null;
    // a short series reads its own lag-1 correlation low, by about (1 + 4ρ)/n
    var lift = function (q) {
      return Math.min(0.97, Math.max(0, q + (1 + 4 * q) / n));
    };
    var both = lift(_corr(d, d, 1)) * lift(_corr(s, s, 1)),
      nEff = (n * (1 - both)) / (1 + both);
    return { p: _tP(r, Math.max(1, Math.floor(nEff) - 2)), n: n, nEff: +nEff.toFixed(1) };
  }
  var SEPARABLE_P = 0.05;

  function threeCorneredHat(seriesA, seriesB, seriesC, opts) {
    opts = opts || {};
    var labels = opts.labels || ['A', 'B', 'C'];
    var minN = opts.minN != null ? opts.minN : 12;
    if (!seriesA || !seriesB || !seriesC) return { ok: false, reason: 'need three series' };
    if (!_distinctLabels(labels)) return { ok: false, reason: 'corner labels are not distinct (' + labels.join(', ') + ') — a node label is not a device identity', labels: labels };
    var badGrid = _rhoGridRefusal(opts);
    if (badGrid) return { ok: false, reason: badGrid };

    var pAB = pairDiffVar(seriesA, seriesB);
    var pAC = pairDiffVar(seriesA, seriesC);
    var pBC = pairDiffVar(seriesB, seriesC);
    if (!pAB || !pAC || !pBC) return { ok: false, reason: 'insufficient paired overlap' };
    var n = Math.min(pAB.n, pAC.n, pBC.n);
    if (n < minN) return { ok: false, reason: 'overlap ' + n + ' < minN ' + minN, n: n };

    var Vab = pAB.v,
      Vac = pAC.v,
      Vbc = pBC.v;
    var cl = classic(Vab, Vac, Vbc);
    var method,
      rho,
      sig2,
      negative = false,
      extRejected = false;

    // (0) EXTERNAL common-mode rho supplied by the consumer (e.g. an ACC-derived
    // co-motion estimate, or a prior). Positive common-mode BIASES classic without
    // driving it negative, so it can't be detected reference-free — the honest fix
    // is to remove a correlation the consumer can independently estimate. Solve the
    // correlated system directly at that rho.
    if (opts.rho != null && opts.rho > 0) {
      var solX = _solveMulti(Vab, Vac, Vbc, opts.rho);
      if (solX && solX.a >= -1e-6 && solX.b >= -1e-6 && solX.c >= -1e-6) {
        method = 'correlated-external';
        rho = opts.rho;
        negative = cl.a < 0 || cl.b < 0 || cl.c < 0;
        sig2 = { a: Math.max(solX.a, 0), b: Math.max(solX.b, 0), c: Math.max(solX.c, 0) };
      } else {
        /* FU-IV §1.4 — the fall-through is now LEGIBLE, not merely inferable. A consumer that
           supplied a ρ below the geometry's non-negativity FLOOR used to land silently in the auto
           `correlated` branch below, which is boundary-seeking by construction (it returns the
           SMALLEST ρ that works), so the quiet corner pins at σ ≈ 0. The only way to detect that
           was to compare `method` against the ρ you passed. Measured on the committed 24-night
           trio corpus this is FOUR nights (2026-06-24 · 07-05 · 07-07 · 07-09) — distinct from
           2026-06-29, whose ρ WAS applied and was merely too small; FU-IV §1 counted all five as
           one population. Additive + back-compat: `externalRhoRejected` is false, and
           `externalRho` null, on every path that rejected nothing. */
        extRejected = true;
      }
    }

    if (sig2) {
      /* set by external-rho path */
    } else if (cl.a >= -1e-9 && cl.b >= -1e-9 && cl.c >= -1e-9) {
      method = 'classic';
      rho = 0;
      sig2 = { a: Math.max(cl.a, 0), b: Math.max(cl.b, 0), c: Math.max(cl.c, 0) };
    } else {
      negative = true;
      var corr = correlated(Vab, Vac, Vbc, opts);
      if (corr) {
        method = 'correlated';
        rho = corr.rho;
        sig2 = { a: corr.a, b: corr.b, c: corr.c };
      } else {
        // last resort: report the classic solution clamped, flagged not-ok
        method = 'classic-clamped';
        rho = null;
        sig2 = { a: Math.max(cl.a, 0), b: Math.max(cl.b, 0), c: Math.max(cl.c, 0) };
        return {
          ok: false,
          reason: 'negative variance; no non-negative correlated fit ≤ rhoMax',
          negative: true,
          method: method,
          n: n,
          externalRhoRejected: extRejected,
          externalRho: extRejected ? opts.rho : null,
          sigma2: _bylabel(labels, sig2),
          diffVar: { AB: Vab, AC: Vac, BC: Vbc }
        };
      }
    }

    var sigma2 = _bylabel(labels, sig2);
    var sigma = {};
    Object.keys(sigma2).forEach(function (k) {
      sigma[k] = Math.sqrt(sigma2[k]);
    });
    /* The auto min-ρ search stops at the first ρ that fits, and that fit puts a corner at σ ≈ 0. Such a
       corner is not a perfect sensor. Its σ is not resolved. */
    var loudest = _argmax(sigma2);
    var unresolved =
      method === 'correlated'
        ? labels.filter(function (k) {
            return sigma2[k] <= 1e-3 * sigma2[loudest];
          })
        : [];
    /* The largest σ² names a culprit only when it is separate from BOTH other sensors. The second alone is
       not enough: the auto-ρ fit can push a loud sensor to σ ≈ 0, and the quiet one then reads as second.
       With two equally loud sensors and 24 epochs, that named one of the two in 19 % of the nights. */
    var bySeries = {};
    bySeries[labels[0]] = seriesA;
    bySeries[labels[1]] = seriesB;
    bySeries[labels[2]] = seriesC;
    var order = labels.slice().sort(function (x, y) {
      return x === loudest ? -1 : y === loudest ? 1 : sigma2[y] - sigma2[x];
    });
    var toSecond = varianceGapP(bySeries[loudest], bySeries[order[1]], bySeries[order[2]]),
      toSmallest = varianceGapP(bySeries[loudest], bySeries[order[2]], bySeries[order[1]]);
    // the closer of the two decides; a series that cannot carry the test names nobody
    var closerIsSecond = !toSecond || (toSmallest && toSecond.p >= toSmallest.p),
      closer = closerIsSecond ? toSecond : toSmallest,
      separation = toSecond && toSmallest ? { from: order[closerIsSecond ? 1 : 2], p: closer.p, n: closer.n, nEff: closer.nEff } : null;
    var culprit = separation && separation.p < SEPARABLE_P ? loudest : null;
    /* The weights leave "equal" for a culprit, or when the largest is separate from the smallest. That pair
       is the widest of three, so its limit is a third. An unresolved σ ≈ 0 must not earn the top weight:
       without a culprit the weights stay equal, and with one that corner takes the σ² of the second.
       With a culprit and TWO unresolved corners, the second is itself unresolved. Both then go to the
       floor of `inverseVarianceWeights` and share the weight equally, and the culprit keeps the share
       that the floor leaves to it. The data does not order the two, so an equal share is the answer. */
    var weighted = culprit != null || (!unresolved.length && !!toSmallest && toSmallest.p < SEPARABLE_P / 3);
    var forWeights = {};
    labels.forEach(function (k) {
      forWeights[k] = !weighted ? 1 : unresolved.indexOf(k) >= 0 ? sigma2[order[1]] : sigma2[k];
    });
    var weights = inverseVarianceWeights(forWeights);
    return {
      ok: true,
      method: method,
      rho: rho,
      negative: negative,
      /* true ⇔ the caller supplied opts.rho and it did NOT admit a non-negative solve, so this
         result came from the auto min-ρ search instead. `externalRho` carries what was offered. */
      externalRhoRejected: extRejected,
      externalRho: extRejected ? opts.rho : null,
      n: n,
      sigma2: sigma2,
      sigma: sigma,
      weights: weights,
      /* null when the largest σ² is not separate from both others; `loudest` always holds the argmax. */
      culprit: culprit,
      /* `separation` is null when a test had too few pairs or no spread. That is no test result, so it has
         its own reason. */
      culpritReason: culprit != null ? null : separation ? 'sigmas-not-separable' : 'separation-not-testable',
      loudest: loudest,
      separation: separation,
      weightsBasis: weighted ? 'inverse-variance' : 'equal',
      unresolved: unresolved,
      diffVar: { AB: Vab, AC: Vac, BC: Vbc },
      caveat:
        'TCH estimates precision (instability), not trueness — a bias shared by all three sensors is invisible. Positive common-mode noise also biases classic without going negative; supply opts.rho to remove a co-motion correlation you can estimate externally.'
    };
  }

  function _bylabel(labels, s) {
    var o = {};
    o[labels[0]] = s.a;
    o[labels[1]] = s.b;
    o[labels[2]] = s.c;
    return o;
  }
  function _argmax(map) {
    var best = null,
      bv = -Infinity;
    Object.keys(map).forEach(function (k) {
      if (map[k] > bv) {
        bv = map[k];
        best = k;
      }
    });
    return best;
  }

  /* Inverse-variance fusion weights (∝ 1/σ²), normalized to sum 1. A noisier
     sensor contributes less to the single fused value. REGULARIZED: each σ² is
     floored at floorFrac×(max σ²) so a spuriously near-zero estimate — sampling
     noise at short records (~48–96 epochs) can drive one σ²→0 — cannot capture
     ~all the weight and hijack the reconciled value. Floor is inert when the
     variances are well-separated and none is pathologically small. */
  function inverseVarianceWeights(sigma2, opts) {
    opts = opts || {};
    var floorFrac = opts.floorFrac != null ? opts.floorFrac : 0.08;
    var ks = Object.keys(sigma2),
      maxS2 = 0;
    ks.forEach(function (k) {
      if (sigma2[k] > maxS2) maxS2 = sigma2[k];
    });
    var floorV = Math.max(EPS, floorFrac * maxS2);
    var inv = {},
      sum = 0;
    ks.forEach(function (k) {
      var s2 = Math.max(sigma2[k], floorV);
      inv[k] = 1 / s2;
      sum += inv[k];
    });
    var w = {};
    ks.forEach(function (k) {
      w[k] = sum ? inv[k] / sum : 1 / ks.length;
    });
    return w;
  }

  /* Align three arrays of {tMin (or opts.key), v} onto their COMMON keys, in
     ascending key order → { A:[…], B:[…], C:[…], keys:[…] } of plain numbers.
     Epoch grids from node exports (timeseries.epochs[].hr / .rmssd) feed straight in. */
  /* ── ONE COMMON WINDOW FOR EVERY LEG (EDGE-SETTLE-FLOOR-2026-10-18 §4.2) ────────────────────────
     Each leg is `{ startMs, endMs }`, with its own settle floors already taken off. The common start
     is the LATEST start and the common end is the EARLIEST end. A leg that states no finite start or
     end gives no window (`null`), and so does a set of legs with no time in common: an invented edge
     would put one leg on a grid that nothing measured. */
  function commonWindow(legs) {
    if (!Array.isArray(legs) || !legs.length) return null;
    var startMs = -Infinity,
      endMs = Infinity,
      grid = legs[0] && legs[0].gridSource === 'common-window' && _finite(legs[0].gridStartMs) ? legs[0].gridStartMs : null;
    for (var i = 0; i < legs.length; i++) {
      var l = legs[i];
      if (!l || !_finite(l.startMs) || !_finite(l.endMs)) return null;
      startMs = Math.max(startMs, l.startMs);
      endMs = Math.min(endMs, l.endMs);
      if (l.gridSource !== 'common-window' || l.gridStartMs !== grid) grid = null;
    }
    /* Legs that one fold computed on one grid already state the start. It comes from the session
       windows, which stand some seconds from the first samples, so it is read and not derived twice. */
    if (grid != null) startMs = grid;
    return endMs > startMs ? { startMs: startMs, endMs: endMs } : null;
  }

  /* WHY THERE IS NO COMMON WINDOW (§∅). `commonWindow` gives null for three states that need three
     different repairs, and a consumer that shows none of them hides a lost window: on 2026-12-19 the
     export scrub deleted the window from all 127 folded nights, and two consumers said nothing. `lost[i]`
     is true when the export of leg i names the window in its own `schema.scrubDropped`. Null with a window. */
  function commonWindowReason(legs, lost) {
    if (commonWindow(legs)) return null;
    if (!Array.isArray(legs) || !legs.length) return 'no-leg';
    for (var i = 0; i < legs.length; i++) if (lost && lost[i]) return 'window-lost-in-scrub';
    for (var j = 0; j < legs.length; j++) if (!legs[j] || !_finite(legs[j].startMs) || !_finite(legs[j].endMs)) return 'leg-states-no-window';
    return 'no-overlap';
  }
  /* True when the scrub deleted the computed span of this export. */
  function windowLostInScrub(exp) {
    var d = exp && exp.schema && exp.schema.scrubDropped;
    return Array.isArray(d) && (d.indexOf('recording.computeStartMs') >= 0 || d.indexOf('recording.computeEndMs') >= 0);
  }

  /* The epochs of one leg on the common grid: each keeps its value and takes the index of the nearest
     5-min window that opens at `win.startMs`. An epoch that opens before the common start, or runs
     past the common end, is not on the grid. `offsetSec` is how far this leg's own windows stand from
     the common ones, and it is 0 when the leg was computed on them. It is null with no epoch held. */
  function onCommonGrid(pts, win, epochMs) {
    var ep = epochMs || 300000,
      out = [],
      off = null;
    (pts || []).forEach(function (p) {
      if (!p || !_finite(p.tMs) || p.tMs < win.startMs || p.tMs + ep > win.endMs) return;
      var k = Math.round((p.tMs - win.startMs) / ep);
      var d = (p.tMs - win.startMs - k * ep) / 1000;
      if (off == null || Math.abs(d) > Math.abs(off)) off = d;
      out.push(Object.assign({}, p, { gridMin: (k * ep) / 60000 }));
    });
    return { pts: out, offsetSec: off };
  }

  function alignTriplet(objsA, objsB, objsC, opts) {
    opts = opts || {};
    var key = opts.key || 'tMin',
      val = opts.val || 'v';
    function toMap(objs) {
      var m = new Map();
      (objs || []).forEach(function (o) {
        if (o && _finite(o[key]) && _finite(o[val])) m.set(o[key], o[val]);
      });
      return m;
    }
    var mA = toMap(objsA),
      mB = toMap(objsB),
      mC = toMap(objsC);
    var keys = [];
    mA.forEach(function (_, k) {
      if (mB.has(k) && mC.has(k)) keys.push(k);
    });
    keys.sort(function (x, y) {
      return x - y;
    });
    return {
      keys: keys,
      A: keys.map(function (k) {
        return mA.get(k);
      }),
      B: keys.map(function (k) {
        return mB.get(k);
      }),
      C: keys.map(function (k) {
        return mC.get(k);
      })
    };
  }

  /* ── Pearson correlation over the common finite indices (null if <3 pairs or a
     degenerate/zero-variance member). Used by the decorrelation quality gate. ── */
  function pearson(a, b) {
    var xs = [],
      ys = [],
      n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++)
      if (_finite(a[i]) && _finite(b[i])) {
        xs.push(a[i]);
        ys.push(b[i]);
      }
    if (xs.length < 3) return null;
    var mx = mean(xs),
      my = mean(ys),
      sxy = 0,
      sxx = 0,
      syy = 0;
    for (var j = 0; j < xs.length; j++) {
      var dx = xs[j] - mx,
        dy = ys[j] - my;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    if (sxx < EPS || syy < EPS) return null;
    return sxy / Math.sqrt(sxx * syy);
  }

  /* ── Decorrelation quality gate (TRIO-METHODS-REUSE §Do 3) ──────────────────
     TCH assumes all three estimators track the SAME latent quantity. If one node is
     a failed extraction (lost contact / mis-detected beats), its series decorrelates
     from the other two and a 3-way solve folds that garbage into EVERY per-sensor σ
     (its large pairwise-difference variances contaminate the closed form), producing a
     confident-looking but meaningless result. This screen catches that case BEFORE the
     solve: a node is droppable iff BOTH its pairwise correlations fall below `minCorr`
     AND the surviving pair still agrees above `keepMinCorr`. Exactly-one → drop it and
     name the trustworthy pair; zero → proceed with the full triplet; two-or-more mutual
     decorrelations → AMBIGUOUS (can't tell which is truth) → don't drop, don't trust.
     PURE (no solve, no mutation). Consumer decides what to do with `drop`. */
  function screenTriplet(seriesA, seriesB, seriesC, opts) {
    opts = opts || {};
    var labels = opts.labels || ['A', 'B', 'C'];
    var minCorr = opts.minCorr != null ? opts.minCorr : 0.2;
    var keepMinCorr = opts.keepMinCorr != null ? opts.keepMinCorr : 0.4;
    if (!seriesA || !seriesB || !seriesC) return { ok: false, drop: null, reason: 'need three series' };
    var rAB = pearson(seriesA, seriesB),
      rAC = pearson(seriesA, seriesC),
      rBC = pearson(seriesB, seriesC);
    var corr = { AB: rAB, AC: rAC, BC: rBC };
    if (rAB == null || rAC == null || rBC == null) return { ok: false, drop: null, corr: corr, reason: 'insufficient overlap / degenerate series for the correlation screen' };
    // each node's two correlations, and the correlation of the OTHER pair if it is dropped
    var pairCorr = { A: [rAB, rAC], B: [rAB, rBC], C: [rAC, rBC] };
    var keptIfDropped = { A: rBC, B: rAC, C: rAB };
    var keys = ['A', 'B', 'C'];
    var cand = keys.filter(function (k) {
      return pairCorr[k][0] < minCorr && pairCorr[k][1] < minCorr;
    });
    if (cand.length === 0) return { ok: true, drop: null, corr: corr, reason: 'every node correlates with ≥one peer above ' + minCorr };
    if (cand.length >= 2) return { ok: false, drop: null, ambiguous: true, corr: corr, reason: cand.length + ' nodes mutually decorrelate — cannot identify the reliable pair' };
    var k = cand[0],
      keptR = keptIfDropped[k];
    var lbl = labels[keys.indexOf(k)];
    if (keptR == null || keptR < keepMinCorr)
      return {
        ok: false,
        drop: null,
        corr: corr,
        reason: 'candidate ' + lbl + ' decorrelates but the surviving pair also disagrees (r=' + (keptR == null ? '—' : keptR.toFixed(2)) + ') — not dropped'
      };
    var keptPair = keys
      .filter(function (x) {
        return x !== k;
      })
      .map(function (x) {
        return labels[keys.indexOf(x)];
      });
    return {
      ok: true,
      drop: lbl,
      keptPair: keptPair,
      corr: corr,
      reason: 'node ' + lbl + ' decorrelates from both peers (r<' + minCorr + '); ' + keptPair[0] + '–' + keptPair[1] + ' agree (r=' + keptR.toFixed(2) + ')'
    };
  }

  var API = {
    threeCorneredHat: threeCorneredHat,
    alignTriplet: alignTriplet,
    commonWindow: commonWindow,
    commonWindowReason: commonWindowReason,
    windowLostInScrub: windowLostInScrub,
    onCommonGrid: onCommonGrid,
    screenTriplet: screenTriplet,
    pearson: pearson,
    inverseVarianceWeights: inverseVarianceWeights,
    varianceGapP: varianceGapP,
    pairDiffVar: pairDiffVar,
    classic: classic,
    correlated: correlated,
    allanDeviation: allanDeviation,
    allanTriplet: allanTriplet,
    variance: variance,
    mean: mean,
    VERSION: '1.3.0'
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.IntegratorTCH = API;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
