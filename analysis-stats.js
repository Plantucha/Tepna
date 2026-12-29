/*
 * analysis-stats.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE analysis-page statistics kernels — single-sourced so the paper-figure math
 * gets a regression net (TEST-COVERAGE-ANALYSIS, 2026-07-15).
 *
 * BACKGROUND: the standalone `*-analysis.html` research tools each carried their OWN
 * private copies of the reliability / agreement / correlation / change-point kernels
 * that produce the numbers cited in the σ + validation papers. Those copies were
 * covered ONLY by the static "Analysis tools are self-contained" gate (no external
 * <script src>, no file worker) — NOTHING executed the math. A sign error in the
 * three-cornered-hat solve or a between/within swap in the ICC would have shipped a
 * plausible-but-wrong figure with every gate green.
 *
 * This module lifts those kernels VERBATIM into one place, exposes them on
 * `window.AnalysisStats`, and is exercised by the known-answer group in
 * `tests/dex-tests.js` ('Analysis-page statistics kernels — known-answer'). The
 * analysis pages now DELEGATE to it (each aliases the kernel it needs under the same
 * local name, so call sites are untouched and behavior is preserved by construction).
 *
 * INVARIANTS honored:
 *   · Pure / no-deps / no-network / no-DOM — a plain kernel library, file://-safe,
 *     inlined into each tool by tools/build-analysis.mjs like any other sibling.
 *   · Each kernel is a BYTE-FAITHFUL copy of the page variant it replaces. Where two
 *     pages genuinely differed (bare-r `pearson` vs the Fisher-CI `pearsonCI`), BOTH
 *     variants are exposed under distinct names — never silently merged.
 *   · Deterministic only. Each bootstrap here draws from a generator with a stated seed, so the
 *     same input gives the same interval on every run and a test can pin it. A caller can pass
 *     its own `rand` or `seed`. Nothing in this file reads the random source of the browser.
 */
(function (root) {
  'use strict';

  /* ── shared low-level helpers (self-contained; identical to the page variants on
        every non-empty input the kernels below ever receive) ───────────────────── */
  function mean(a) {
    return a.length
      ? a.reduce(function (x, y) {
          return x + y;
        }, 0) / a.length
      : 0;
  }
  function variance(a) {
    var m = mean(a);
    return (
      a.reduce(function (s, x) {
        return s + (x - m) * (x - m);
      }, 0) /
      (a.length - 1)
    );
  }
  function sd(a) {
    return Math.sqrt(variance(a));
  }
  function median(a) {
    /* §∅ — a window that measured nothing has no median. `0` is a legal median on every input
       this kernel serves (a rate, a MAE, an occasion count), so the old guard published an
       unmeasured window as a measured zero. The one internal caller, `iccOneWay.medianOcc`,
       always maps a non-empty `g` (it returns null below k = 2). */
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) {
      return x - y;
    });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function sse(a) {
    if (a.length < 1) return 0;
    var m = mean(a),
      s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return s;
  }

  /* ══ RELIABILITY — nights-icc-analysis.js ═════════════════════════════════════ */
  // ANOVA one-way random-effects ICC(1,1) over ragged subjects.
  function iccOneWay(groups) {
    // groups: array of arrays (each subject's repeated measurements); keep subjects with ≥2 obs
    var g = groups.filter(function (a) {
      return a.length >= 2;
    });
    var k = g.length;
    if (k < 2) return null;
    var all = [];
    g.forEach(function (a) {
      a.forEach(function (v) {
        all.push(v);
      });
    });
    var N = all.length,
      grand = mean(all);
    var ssb = 0,
      ssw = 0,
      sumN2 = 0;
    g.forEach(function (a) {
      var mi = mean(a),
        ni = a.length;
      sumN2 += ni * ni;
      ssb += ni * (mi - grand) * (mi - grand);
      a.forEach(function (v) {
        ssw += (v - mi) * (v - mi);
      });
    });
    var dfb = k - 1,
      dfw = N - k;
    if (dfw <= 0) return null;
    var msb = ssb / dfb,
      msw = ssw / dfw;
    var n0 = (N - sumN2 / N) / dfb; // average group size (balanced → n per subject)
    var icc = (msb - msw) / (msb + (n0 - 1) * msw);
    icc = Math.max(0, Math.min(0.999, icc));
    var varB = Math.max(0, (msb - msw) / n0),
      varW = Math.max(0, msw);
    return {
      icc: icc,
      k: k,
      N: N,
      n0: n0,
      msb: msb,
      msw: msw,
      varB: varB,
      varW: varW,
      grand: grand,
      withinSD: Math.sqrt(varW),
      withinCVpct: grand ? (100 * Math.sqrt(varW)) / Math.abs(grand) : null,
      medianOcc: median(
        g.map(function (a) {
          return a.length;
        })
      )
    };
  }
  // Spearman–Brown: reliability of an average of m occasions.
  function spearmanBrown(icc, m) {
    return icc <= 0 ? 0 : (m * icc) / (1 + (m - 1) * icc);
  }
  // minimum occasions to reach target reliability (inverse Spearman–Brown).
  // The −1e-9 before ceil absorbs IEEE-754 rounding noise: when the true answer sits EXACTLY on an
  // integer boundary the operands (built via 1−target etc., not clean literals) round the ratio to,
  // e.g., 4.0000000000000009, which bare ceil would round up to 5. The epsilon (≫ float noise ~1e-15,
  // ≪ any real fractional occasion) restores the mathematical value without ever masking a genuine
  // fractional need — a ratio truly at 4.0000001 (needs 5) survives the subtraction. See
  // TEST-COVERAGE-ANALYSIS 2026-07-15.
  function minOccForReliability(icc, target) {
    if (icc <= 0) return Infinity;
    if (icc >= target) return 1;
    return Math.ceil((target * (1 - icc)) / ((1 - target) * icc) - 1e-9);
  }

  /* ══ REFERENCE-FREE AGREEMENT — sigma-no-reference-analysis.js ═════════════════ */
  // Generic three-cornered hat (returns per-device variance; neg = broken assumption).
  function threeCorneredHat(vAB, vAC, vBC) {
    return { a: 0.5 * (vAB + vAC - vBC), b: 0.5 * (vAB + vBC - vAC), c: 0.5 * (vAC + vBC - vAB) };
  }
  /* ── `contributions`: which leg moved this corner (VERDICT-CONTRIBUTIONS-2026-10-04 §1, `analytic`) ──
     The classic hat is a closed form, so attribution needs no re-solve and no resampling:
         σ²A = ½(V_AB + V_AC − V_BC)   ⇒   ∂σ²A/∂V_AB = +½, ∂σ²A/∂V_AC = +½, ∂σ²A/∂V_BC = −½
     Each leg's term is its own partial times its own variance, so the three terms SUM TO THE CORNER
     EXACTLY. That identity is the method's whole claim, and `dex-tests.js` asserts it.

     A variance is never negative, so exactly one delta per corner is ≤ 0: the SUBTRACTED leg, the one
     that drives a corner negative. That is the UNDERPOWERED corner the brief opens on, and the block
     names it without a bird reading code. (The brief's §1 example prints two negative deltas and labels
     a ms² figure `sigma.ankle`; it is illustrative arithmetic — no closed-form block over three
     variances can produce two negatives, and what the deltas sum to is the VARIANCE, so `of` here is
     `sigma2.<corner>`.)

     ∅ — a leg that did not run arrives non-finite. It is LISTED with `delta: null` and a reason, and it
     takes every other share and `dominant` with it: a share is a fraction of Σ|delta|, and one unknown
     term makes that denominator unknown. Normalising over the legs that DID run would manufacture the
     denominator, which `verdict.js _contributions` reds. Three zero variances are the same shape —
     Σ|delta| = 0, and 0/0 is not 0.

     `of`, `unit` and the leg keys belong to the CALLER: this kernel knows the algebra, not which site
     sits at which corner. A missing `of` or `unit` throws rather than defaulting, because an unlabelled
     or unit-less figure is a bug of wrong-unit severity (CLAUDE.md §📏, §🎫). */
  var _HAT_PARTIALS = {
    a: { ab: 0.5, ac: 0.5, bc: -0.5 },
    b: { ab: 0.5, ac: -0.5, bc: 0.5 },
    c: { ab: -0.5, ac: 0.5, bc: 0.5 }
  };
  function hatContributions(vAB, vAC, vBC, opts) {
    var o = opts || {};
    var p = _HAT_PARTIALS[o.corner];
    if (!p) throw new TypeError('hatContributions: opts.corner must be "a", "b" or "c", got ' + JSON.stringify(o.corner));
    if (typeof o.of !== 'string' || !o.of) throw new TypeError('hatContributions: opts.of must name the figure being attributed');
    if (typeof o.unit !== 'string') throw new TypeError('hatContributions: opts.unit must be a string in the figure’s own unit, e.g. "ms^2"');
    var keys = o.keys || {},
      reasons = o.reasons || {};
    var legs = [
      { n: 'ab', key: keys.ab || 'leg.ab', v: vAB },
      { n: 'ac', key: keys.ac || 'leg.ac', v: vAC },
      { n: 'bc', key: keys.bc || 'leg.bc', v: vBC }
    ];
    var unknown = 0,
      sumAbs = 0;
    var inputs = legs.map(function (L) {
      if (typeof L.v !== 'number' || !Number.isFinite(L.v)) {
        unknown++;
        return { key: L.key, share: null, delta: null, reason: reasons[L.n] || 'leg variance absent — this pair contributed no window' };
      }
      var d = p[L.n] * L.v;
      sumAbs += Math.abs(d);
      return { key: L.key, share: null, delta: d };
    });
    var block = { of: o.of, unit: o.unit, method: 'analytic', inputs: inputs, dominant: null };
    /* ∅: the denominator is unknown, so every share and `dominant` stay null — present, never omitted. */
    if (unknown > 0 || sumAbs === 0) return block;
    var maxAbs = -1;
    inputs.forEach(function (it) {
      it.share = Math.abs(it.delta) / sumAbs;
      if (Math.abs(it.delta) > maxAbs) {
        maxAbs = Math.abs(it.delta);
        block.dominant = it.key;
      }
    });
    return block;
  }
  /* ── PAIRWISE-ρ three-cornered hat (TCH-REFERENCE-VALIDATION R2) ──────────────────────────────────
     Classic TCH assumes the three corners' errors are MUTUALLY INDEPENDENT:
         Var(x_i − x_j) = σ²_i + σ²_j
     That assumption is measurably false for a respiration triplet: ECG-RSA and PPG-RSA are not
     independent looks at breathing — they read the same modulation — and the reference measured
     ρ(ECG,PPG) = 0.42. Under a violated assumption the solve does not fail loudly; it MOVES VARIANCE
     between corners, which is how a chest strap acquires an implausible σ.

     `integrator-tch.js` already has a correlated path, but it applies ONE COMMON-MODE ρ to all three
     pairs equally. That cannot express the actual structure — "ECG and PPG are coupled, the CPAP is
     independent" — and inflates every corner instead of the two that are really coupled (the brief's
     §4: common-mode ρ=0.42 moves CPAP 2.07 → 2.71, which is the wrong direction for the corner that
     is not part of the correlated pair).

     The honest model keeps a ρ PER PAIR:
         Var(x_i − x_j) = σ²_i + σ²_j − 2·ρ_ij·σ_i·σ_j
     Three equations, three unknowns — but NONLINEAR, so there is no closed form like the classic
     half-sum. Solved by Newton on (σ_a, σ_b, σ_c) with an analytic Jacobian, seeded from the classic
     ρ=0 solution (the right seed: it is the exact answer when every ρ is 0, so the correlated solve
     starts on the answer it is correcting).

     REFUSAL, not a fabricated number. Returns `{ok:false, reason}` when the seed is unusable, when
     Newton fails to converge, or when the solution is not physical (a negative variance). A ρ triple
     can be jointly impossible; producing a σ anyway is exactly the failure this generalisation exists
     to stop. */
  /* ── DISTANCE TO THE SINGULARITY (TCH-CORRELATED-SOLVE-KNIFE-EDGE §3) ────────────────────────────
     A correlated σ is not interpretable without it. On the real CPAP/ECG/PPG triplet the measured
     ρ(ECG,PPG) = 0.42 sits within 0.5 % of ρ_crit ≈ 0.422 — the correlation at which σ(CPAP) reaches
     zero and past which the model has no solution at all. The 0.19 bpm it returns there is the
     non-negativity boundary seen from the inside, not a quiet sensor. Crucially this happens at a
     POSITIVE σ, so the classic hat's negative-variance check (which `tch-multinight` already uses to
     exclude nights) never fires.

     COMPUTED BY BISECTING THE SOLVER, deliberately — not by a closed form. A second derivation of the
     boundary would be a second implementation of the model, free to disagree with the one that produces
     the σ being qualified; the sensor-trio power tool shipped exactly that duplication and needed a
     parity gate to bind it back. Bisection asks the real solver where it fails, so the answer cannot
     drift from the thing it describes.

     Reported for EVERY pair, including ones at ρ = 0: "how far is independence from collapse" is
     information even when no correlation was measured. `nearest` is the smallest move in any single ρ
     that breaks the solve. */
  function tchRhoCrit(vAB, vAC, vBC, rho) {
    var base = { ab: (rho && rho.ab) || 0, ac: (rho && rho.ac) || 0, bc: (rho && rho.bc) || 0 };
    var solves = function (pair, val) {
      /* _noCrit MUST ride along: without it each probe starts its own bisection and the recursion is
         unbounded (it blew the stack on the first run). The guard belongs on the object actually
         passed, not on the caller's. */
      var r = { ab: base.ab, ac: base.ac, bc: base.bc, _noCrit: true };
      r[pair] = val;
      if (near) r._near = near;
      var out = tchSigmasPairwiseFromVars(vAB, vAC, vBC, r);
      if (!out || !out.ok) return false;
      near = [out.a, out.b, out.c];
      return true;
    };
    /* A probe whose first start fails starts again from the σ of the last ρ that solved. That σ is the
       nearest known answer, and a failed start must not read as the critical ρ. */
    var near = null;
    var LIM = 0.999;
    var per = {},
      nearest = null;
    ['ab', 'ac', 'bc'].forEach(function (pair) {
      near = null; // the last σ of another pair stands at another ρ
      if (!solves(pair, base[pair])) {
        per[pair] = null;
        return;
      }
      var dirs = {},
        home = near;
      [1, -1].forEach(function (sign) {
        near = home;
        // walk out until it breaks — coarse, then bisect the bracket
        var lo = base[pair],
          hi = null;
        for (var step = 0.05; step <= 2.0; step += 0.05) {
          var v = base[pair] + sign * step;
          if (Math.abs(v) > LIM) {
            v = sign * LIM;
            if (solves(pair, v)) break; // never breaks inside the admissible range
            hi = v;
            break;
          }
          if (!solves(pair, v)) {
            hi = v;
            break;
          }
          lo = v;
        }
        if (hi === null) return; // no singularity in this direction
        for (var i = 0; i < 40; i++) {
          var mid = 0.5 * (lo + hi);
          if (solves(pair, mid)) lo = mid;
          else hi = mid;
        }
        dirs[sign > 0 ? 'up' : 'down'] = { at: hi, margin: Math.abs(hi - base[pair]) };
      });
      per[pair] = Object.keys(dirs).length ? dirs : null;
      Object.keys(dirs).forEach(function (d) {
        if (nearest === null || dirs[d].margin < nearest.margin) nearest = { pair: pair, dir: d, at: dirs[d].at, margin: dirs[d].margin };
      });
    });
    /* ── SENSITIVITY, NOT A REFUSAL THRESHOLD (KNIFE-EDGE §2) ────────────────────────────────────
       §2 asked to "refuse inside a margin of ρ_crit, picked from the data". Measured, there is no
       margin to pick: σ's sensitivity to ρ rises SMOOTHLY all the way to the boundary, with no regime
       change to threshold on —

         distance from ρ_crit   0.200   0.100   0.050   0.020   0.010   0.005   0.002
         σ(collapsing corner)   1.618   1.227   0.902   0.584   0.417   0.296   0.188
         dσ per 0.01 of ρ      −0.030  −0.051  −0.080  −0.133  −0.183  −0.242  −0.324

       That is EDR-THRESHOLD-MARGIN-FOLLOWUPS §3's rule applying again: state a margin only where the
       regimes separate; where they do not, publish the sensitivity. So the useful question is not "how
       close to ρ_crit is too close" but "HOW PRECISELY IS ρ KNOWN?" — and that is arithmetic the caller
       can do, because only the caller knows its ρ's uncertainty. `rhoFor0p1` is the ρ precision needed
       to pin σ to ±0.1 bpm; if the ρ estimate is looser than that, the σ is not identifiable, however
       far from the boundary it sits. */
    if (nearest) {
      var h = 0.005;
      var probe = function (v) {
        var r = { ab: base.ab, ac: base.ac, bc: base.bc, _noCrit: true };
        r[nearest.pair] = v;
        var o = tchSigmasPairwiseFromVars(vAB, vAC, vBC, r);
        if (!o || !o.ok) return null;
        // the corner that collapses is the one nearest zero at the operating point
        var m = Math.min(o.a, o.b, o.c);
        return m;
      };
      var atOp = probe(base[nearest.pair]);
      var away = probe(base[nearest.pair] - Math.sign(nearest.at - base[nearest.pair] || 1) * h);
      if (atOp !== null && away !== null && h > 0) {
        var dSigma = (atOp - away) / h; // per unit ρ
        nearest.sigmaPerRho = dSigma * 0.01; // per 0.01 of ρ — the readable unit
        nearest.rhoFor0p1 = Math.abs(dSigma) > 0 ? 0.1 / Math.abs(dSigma) : null;
      }
    }
    return { pairs: per, nearest: nearest };
  }

  // The power of 4 that puts the largest of three variances in [16, 64). null when the largest is 0 or not finite,
  // or so small (below about 1e-322) that the factor itself is 0.
  function _hatUnit(vAB, vAC, vBC) {
    var m = Math.max(Math.abs(vAB), Math.abs(vAC), Math.abs(vBC));
    if (!(m > 0) || !isFinite(m)) return null;
    return Math.pow(4, Math.floor(Math.log2(m) / 2) - 2) || null;
  }

  // The corner whose σ moves its equations least, and by how much. See the `sigma-below-residual` refusal.
  function _hatLowShare(x, rAB, rAC, rBC) {
    var ab = 2 * Math.abs(rAB) * x[0] * x[1],
      ac = 2 * Math.abs(rAC) * x[0] * x[2],
      bc = 2 * Math.abs(rBC) * x[1] * x[2],
      share = [x[0] * x[0] + Math.max(ab, ac), x[1] * x[1] + Math.max(ab, bc), x[2] * x[2] + Math.max(ac, bc)],
      k = share.indexOf(Math.min(share[0], share[1], share[2]));
    return { k: k, share: share[k] };
  }

  // The starts that follow a failed first one: the equal σ, then each of the two with all or one corner scaled.
  function _hatStarts(x, iso) {
    var out = [[iso, iso, iso]];
    [[iso, iso, iso], x].forEach(function (b) {
      [0.25, 4].forEach(function (q) {
        out.push([b[0] * q, b[1] * q, b[2] * q], [b[0] * q, b[1], b[2]], [b[0], b[1] * q, b[2]], [b[0], b[1], b[2] * q]);
      });
    });
    return out;
  }

  function tchSigmasPairwiseFromVars(vAB, vAC, vBC, rho) {
    rho = rho || {};
    /* HAT-6 · EACH REFUSAL HAS ITS OWN REASON. An absent variance ran Newton on NaN and came back as
       "admits no consistent σ triple", which is a statement about a triple nobody had. A ρ of −1.7
       solved, and a ρ of NaN became the 0 of independence. An OMITTED ρ stays 0: that is the
       default of the function. A ρ that is present must be a number in −1 to 1. */
    var vIn = { ab: vAB, ac: vAC, bc: vBC },
      pk = ['ab', 'ac', 'bc'],
      pi;
    for (pi = 0; pi < 3; pi++) {
      var vv0 = vIn[pk[pi]];
      if (typeof vv0 !== 'number' || !Number.isFinite(vv0))
        return { ok: false, reason: 'pair-variance-absent — the ' + pk[pi] + ' variance is not a finite number', code: 'pair-variance-absent', pair: pk[pi] };
    }
    for (pi = 0; pi < 3; pi++) {
      var r0 = rho[pk[pi]];
      if (r0 == null) continue;
      if (typeof r0 !== 'number' || !(r0 >= -1 && r0 <= 1)) return { ok: false, reason: 'rho-out-of-range — rho.' + pk[pi] + ' is not a number in -1 to 1', code: 'rho-out-of-range', pair: pk[pi] };
    }
    var rAB = rho.ab || 0,
      rAC = rho.ac || 0,
      rBC = rho.bc || 0;
    /* THE UNIT MUST NOT DECIDE THE ANSWER. Each limit below (1e-12, 1e-6, 1e-4, the seed floor, the pivot
       floor of `_solve3`) is an absolute number, so the same triple in another unit was refused for two
       roots at one scale and accepted at another. The solve therefore runs on variances whose largest is
       in [16, 64), the range of the planted triples in bpm² that pin these limits. The factor is a power
       of 4, so σ moves by a power of 2, both are exact in binary, and an input already in the range is not
       touched. Each number that leaves this function is in the unit of the caller. */
    var uV = _hatUnit(vAB, vAC, vBC);
    if (uV === null) {
      /* HAT-6 refused an absent and an infinite variance above. What is left is three zeros, or a scale
         below the range of a double. */
      var allZero = vAB === 0 && vAC === 0 && vBC === 0;
      return {
        ok: false,
        reason: allZero ? 'pair-variance-zero — each pair variance is 0, and no σ above 0 reproduces them' : 'pair-variance-too-small — the pair variances are too small for this solver',
        code: allZero ? 'pair-variance-zero' : 'pair-variance-too-small'
      };
    }
    var uS = Math.sqrt(uV),
      qAB = vAB / uV,
      qAC = vAC / uV,
      qBC = vBC / uV;
    /* SEEDING. The classic ρ=0 solve is the natural seed — it is the exact answer when every ρ is 0.
       But it must NOT be a precondition: a classic solve that returns a negative variance is precisely
       the symptom of correlated corners, i.e. the case this generalisation exists to solve. Refusing
       there would make the pairwise hat useless exactly where it is needed. (Found by this function's
       own self-test: planted σ = 1.5/1.5/5.0 with ρ = 0.6/−0.2/0.3 is a perfectly real triple whose
       classic seed is non-physical.) So fall back to an isotropic seed built from the observed
       variances, which carries no independence assumption at all. */
    var seed = threeCorneredHat(qAB, qAC, qBC);
    var x;
    if (seed.a > 0 && seed.b > 0 && seed.c > 0) {
      x = [Math.sqrt(seed.a), Math.sqrt(seed.b), Math.sqrt(seed.c)];
    } else {
      var iso = Math.sqrt(Math.max((qAB + qAC + qBC) / 6, 1e-9));
      x = [iso, iso, iso];
    }
    // residuals: f0 = σa²+σb²−2ρab·σa·σb − vAB, and the AC / BC siblings
    function F(v) {
      return [v[0] * v[0] + v[1] * v[1] - 2 * rAB * v[0] * v[1] - qAB, v[0] * v[0] + v[2] * v[2] - 2 * rAC * v[0] * v[2] - qAC, v[1] * v[1] + v[2] * v[2] - 2 * rBC * v[1] * v[2] - qBC];
    }
    /* One damped-Newton descent from a given seed. Returns the converged PHYSICAL root, or a refusal
       tag. Extracted so the multi-root hunt below can descend from many seeds with the identical
       arithmetic — the primary root (from the same seed policy as always) is bit-identical to the
       pre-F15 answer. */
    function solveFrom(x0) {
      var v = [x0[0], x0[1], x0[2]];
      for (var it = 0; it < 100; it++) {
        var f = F(v);
        if (Math.abs(f[0]) < 1e-12 && Math.abs(f[1]) < 1e-12 && Math.abs(f[2]) < 1e-12) break;
        // analytic Jacobian — each equation involves exactly two of the three unknowns
        var J = [
          [2 * v[0] - 2 * rAB * v[1], 2 * v[1] - 2 * rAB * v[0], 0],
          [2 * v[0] - 2 * rAC * v[2], 0, 2 * v[2] - 2 * rAC * v[0]],
          [0, 2 * v[1] - 2 * rBC * v[2], 2 * v[2] - 2 * rBC * v[1]]
        ];
        var d = _solve3(J, [-f[0], -f[1], -f[2]]);
        if (!d) return { fail: 'singular', it: it };
        // damped step: a full Newton step can overshoot a σ straight through zero
        var damp = 1;
        for (var k = 0; k < 3; k++) if (v[k] + damp * d[k] <= 0) damp = Math.min(damp, (0.5 * v[k]) / Math.abs(d[k] || 1e-12));
        v = [v[0] + damp * d[0], v[1] + damp * d[1], v[2] + damp * d[2]];
      }
      var fin0 = F(v);
      var w = Math.max(Math.abs(fin0[0]), Math.abs(fin0[1]), Math.abs(fin0[2]));
      if (!(w < 1e-6)) return { fail: 'no-converge', residual: w };
      if (!(v[0] > 0 && v[1] > 0 && v[2] > 0) || !isFinite(v[0] + v[1] + v[2])) return { fail: 'non-physical' };
      return { x: v, residual: w };
    }
    var primary = solveFrom(x);
    /* ONE FAILED START IS NOT A MISSING ANSWER. The first start alone decided "no consistent σ triple",
       and planted triples with a known answer were refused that way. So a failed first start is followed
       by a fixed list of others, and the first one that reaches a root goes on as the root of the first
       start would. This holds for the probe calls of `tchRhoCrit` too: there a failed start reads as the
       critical ρ. A first start that reaches a root is not affected, so its σ is the same to the bit. */
    var tried = 1,
      others = [];
    if (primary.fail) {
      others = rho._near ? [[rho._near[0] / uS, rho._near[1] / uS, rho._near[2] / uS]] : _hatStarts(x, Math.sqrt(Math.max((qAB + qAC + qBC) / 6, 1e-9)));
      var weak = null;
      for (var oi = 0; oi < others.length; oi++) {
        var next = solveFrom(others[oi]);
        tried++;
        if (next.fail) continue;
        if (_hatLowShare(next.x, rAB, rAC, rBC).share > next.residual) {
          primary = next;
          break;
        }
        weak = weak || next;
      }
      // A root that the data cannot tell from 0 gets the refusal below, and only when no start found a better one.
      if (primary.fail && weak) primary = weak;
    }
    if (primary.fail) {
      var why =
        primary.fail === 'singular'
          ? 'Jacobian singular at iteration ' + primary.it
          : primary.fail === 'no-converge'
            ? 'Newton did not converge (residual ' + (primary.residual * uV).toExponential(2) + ')'
            : 'the solution is not physical (a σ is ≤ 0 or non-finite)';
      return { ok: false, code: 'no-triple-found', starts: tried, reason: why + ' — the solver found no σ triple for this (variance, ρ) combination from ' + tried + ' starts' };
    }
    x = primary.x;
    var worst = primary.residual;
    /* A σ THAT THE DATA CANNOT TELL FROM 0 IS REFUSED (RESIDUE 2026-12-23-the-pairwise-hat-accepts-one-variance-near-zero).
       The variances 1e-12, 4 and 4 with ρbc 0.2 have no exact positive root. The damped step above
       halves a σ that would cross 0, so it walked σb down to 5.6e-37, and the solve left a residual
       of 1.0e-12 (on bc), under the absolute acceptance of 1e-6. It returned σ 1.0e-6, 5.6e-37 and
       2.0 as ok: a σ that no sensor made. The limit: each σ must move the equations that hold it by
       more than the residual that the solve left. Its share of one equation is σk² + 2|ρ|σk·σj; the
       test takes the larger of its two equations. Under that limit the σ could be 0, or any value up
       to the limit, and the data say nothing about it. Both sides scale as a variance, so the limit
       does not depend on the unit. An exact solve (residual 0) passes every positive σ. Only a NEW
       refusal can come from this test, never a new number. */
    var ls = _hatLowShare(x, rAB, rAC, rBC),
      corner = ['a', 'b', 'c'],
      low = ls.k;
    // Some corner fails exactly when the corner with the smallest share fails, and the reason names it.
    if (!(ls.share > worst))
      return {
        ok: false,
        code: 'sigma-below-residual',
        corner: corner[low],
        reason:
          'sigma-below-residual — σ' +
          corner[low] +
          ' ' +
          (x[low] * uS).toExponential(2) +
          ' moves its equations by ' +
          (ls.share * uV).toExponential(2) +
          ', not more than the residual ' +
          (worst * uV).toExponential(2) +
          ' that the solve left, so the data cannot tell it from 0'
      };
    /* ── MULTI-ROOT HUNT (DEEP-AUDIT-VI F15) ──────────────────────────────────────────────────────
       With any ρ ≠ 0 this quadratic system frequently admits MORE THAN ONE positive triple that
       reproduces the observed variances exactly (measured on the production single-ρ shape: 12 of 53
       planted physical systems; in 4 the seed's basin held a NON-planted root — one corner off 76 %,
       another 4×). Newton reports whichever root its seed reaches, so "the σ" was a property of the
       seed, not of the data — and a tiny ρ perturbation could jump it discontinuously. The kernel's
       doctrine is REFUSAL, not a fabricated number: descend from a deterministic spread of seeds, and
       if a DISTINCT admissible root exists, refuse and quote both. Skipped on internal probe calls
       (`_noCrit`: tchRhoCrit's ~120-step bisection and the sensitivity probe ask a different question
       — "does a solution exist HERE" — and their known answers must not move). */
    if (!(rho && rho._noCrit) && (rAB || rAC || rBC)) {
      var scale = Math.max(x[0], x[1], x[2]);
      var roots = [x];
      var SCALES = [0.25, 4];
      var seeds = [];
      for (var sc = 0; sc < SCALES.length; sc++) {
        seeds.push([x[0] * SCALES[sc], x[1] * SCALES[sc], x[2] * SCALES[sc]]);
        for (var ci = 0; ci < 3; ci++) {
          var s2 = [x[0], x[1], x[2]];
          s2[ci] *= SCALES[sc];
          seeds.push(s2);
        }
      }
      // Where the first start failed, the starts that followed it look for a second root as well.
      seeds = seeds.concat(others);
      for (var si = 0; si < seeds.length; si++) {
        var alt = solveFrom(seeds[si]);
        if (alt.fail) continue;
        var isNew = true;
        for (var ri = 0; ri < roots.length && isNew; ri++) {
          var dd = Math.max(Math.abs(alt.x[0] - roots[ri][0]), Math.abs(alt.x[1] - roots[ri][1]), Math.abs(alt.x[2] - roots[ri][2]));
          if (dd <= 1e-4 * (1 + scale)) isNew = false;
        }
        if (isNew) roots.push(alt.x);
      }
      if (roots.length > 1) {
        var quoted = roots
          .map(function (r) {
            return (
              '(' +
              r
                .map(function (q) {
                  var s = q * uS;
                  return s >= 0.01 ? s.toFixed(4) : s.toPrecision(5);
                })
                .join('/') +
              ')'
            );
          })
          .join(' vs ');
        return {
          ok: false,
          reason: 'multiple admissible sigma triples — ' + roots.length + ' distinct positive roots reproduce these variances under this ρ, so the data do not identify σ: ' + quoted,
          roots: roots.map(function (r) {
            return { a: r[0] * uS, b: r[1] * uS, c: r[2] * uS };
          })
        };
      }
    }
    /* ADDITIVE — a new field, so every existing caller is byte-unchanged. `_noCrit` breaks the
       recursion: tchRhoCrit calls this function ~120 times while bisecting, and each of those must not
       start its own bisection. */
    var crit = rho && rho._noCrit ? null : tchRhoCrit(vAB, vAC, vBC, { ab: rAB, ac: rAC, bc: rBC, _noCrit: true });
    return {
      ok: true,
      a: x[0] * uS,
      b: x[1] * uS,
      c: x[2] * uS,
      rhoCrit: crit,
      rho: { ab: rAB, ac: rAC, bc: rBC },
      classic: seed.a > 0 && seed.b > 0 && seed.c > 0 ? { a: Math.sqrt(seed.a) * uS, b: Math.sqrt(seed.b) * uS, c: Math.sqrt(seed.c) * uS } : null,
      classicWasNonPhysical: !(seed.a > 0 && seed.b > 0 && seed.c > 0),
      residual: worst * uV
    };
  }
  // 3×3 solve by Gaussian elimination with partial pivoting; null when singular.
  function _solve3(M, r) {
    var A = [M[0].slice(), M[1].slice(), M[2].slice()],
      b = r.slice(),
      i,
      j,
      k;
    for (i = 0; i < 3; i++) {
      var p = i;
      for (j = i + 1; j < 3; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
      if (Math.abs(A[p][i]) < 1e-14) return null;
      if (p !== i) {
        var t = A[p];
        A[p] = A[i];
        A[i] = t;
        var tb = b[p];
        b[p] = b[i];
        b[i] = tb;
      }
      for (j = i + 1; j < 3; j++) {
        var m = A[j][i] / A[i][i];
        for (k = i; k < 3; k++) A[j][k] -= m * A[i][k];
        b[j] -= m * b[i];
      }
    }
    var x = [0, 0, 0];
    for (i = 2; i >= 0; i--) {
      var s = b[i];
      for (j = i + 1; j < 3; j++) s -= A[i][j] * x[j];
      x[i] = s / A[i][i];
    }
    return x;
  }
  // Series-level sibling of `tchSigmas`, taking a per-PAIR ρ instead of assuming independence.
  /* ── Derived 1-Hz HR files → aligned HR + per-second fused-hat confidence (TCH-FUSED-ROBUST-HAT) ──
     `tools/derive-sigma-window.mjs` writes one row per second, header-named columns:
       H10    "tMs;hr;src[;c]"        Verity "tMs;hr;sqiMean[;c]"
     `c` is the DSP tier's `beatConfidence` (density × SQI, AF-safe) for that second, in [0,1] — the
     weight `tchSigmasFused` multiplies in. Files written before 2026-09-26 have no `c` column; they
     parse with `hasConf:false` and an EMPTY confidence map, and the consumer must then run the
     CLASSIC hat: defaulting an absent confidence to 1 and calling the fused hat would move the
     committed-corpus numbers with no measurement behind the move (§∅ — absence is null). Columns are
     found BY HEADER NAME, never by position, so the two layouts and any future column parse alike.
     `sqi` is the first finite `sqiMean` (the Verity file's per-window SQI the sigma page displays);
     for a header without `sqiMean` it falls back to a numeric third column in [0,1] — the exact
     legacy read — so a pre-2026-09-26 file yields the same value it always did. */
  // A cell as a number, and NaN for an empty or blank one: `+''` is 0, and an empty cell is not a 0.
  function _cellNum(cell) {
    return cell == null || String(cell).trim() === '' ? NaN : +cell;
  }
  function parseDerivedHr(text, opts) {
    opts = opts || {};
    var hrMin = opts.hrMin == null ? 30 : opts.hrMin,
      hrMax = opts.hrMax == null ? 220 : opts.hrMax;
    var L = String(text || '').split(/\r?\n/);
    var head = (L[0] || '').split(';').map(function (h) {
      return h.trim();
    });
    var iC = head.indexOf('c'),
      iQ = head.indexOf('sqiMean');
    var hr = new Map(),
      c = new Map(),
      sqi = null,
      nConf = 0;
    for (var i = 1; i < L.length; i++) {
      if (!L[i]) continue;
      var cc = L[i].split(';');
      /* ∅ `+''` is 0 and `isFinite(0)` is true, so a blank or whitespace stamp cell was STORED,
         at second 0 — 1970-01-01 — instead of being skipped. An empty cell is not an epoch. The HR
         column needs no such guard: `+''` is 0 and 0 fails the `hrMin` floor on the next line. */
      var ms = String(cc[0] == null ? '' : cc[0]).trim() === '' ? NaN : +cc[0],
        h = +cc[1];
      if (!isFinite(ms) || !(h >= hrMin && h <= hrMax)) continue;
      var sec = Math.floor(ms / 1000) * 1000;
      hr.set(sec, h);
      if (iC >= 0) {
        /* ∅ HAT-5 · the same `+''` trap as the stamp cell above: an EMPTY confidence cell read as a
           measured confidence of 0. An empty cell is no confidence, so it stores nothing, and
           `hasConf` then needs one measured value. */
        var v = _cellNum(cc[iC]);
        if (isFinite(v) && v >= 0 && v <= 1) {
          c.set(sec, v);
          nConf++;
        }
      }
      if (sqi == null) {
        var q = iQ >= 0 ? _cellNum(cc[iQ]) : iC < 0 ? _cellNum(cc[2]) : NaN;
        if (isFinite(q) && q >= 0 && q <= 1) sqi = q;
      }
    }
    return { hr: hr, c: c, sqi: sqi, hasConf: iC >= 0 && nConf > 0, columns: head, n: hr.size };
  }
  // The confidence series aligned to a window's key list: a second the map does not carry is 1 (a
  // beat the DSP saw and did not flag), which is the classic weight. Call it only for a file whose
  // `hasConf` is true — see parseDerivedHr on why an absent COLUMN must not become a series of 1s.
  function confidenceSeries(cMap, keys) {
    var out = new Array(keys.length);
    for (var i = 0; i < keys.length; i++) out[i] = cMap && cMap.has(keys[i]) ? cMap.get(keys[i]) : 1;
    return out;
  }

  /* ── Block-bootstrap CI whose ESTIMATOR FOLLOWS THE POINT (DEEP-AUDIT-VI F16) ─────────────────
     The sigma-no-reference live path pairs a FUSED-hat point (per-second DSP confidences
     down-weighting artifact bursts) with a CI bootstrapped from the CLASSIC unweighted hat — two
     different estimators, and on an artifact-flagged night the rendered σ sits entirely OUTSIDE its
     own rendered 95 % CI (measured: σ_H10 = 1.009 against [7.296, 12.801]). Single-sourced here so
     the page DELEGATES and the known-answer group can execute it: when the per-corner confidence
     arrays are supplied they are resampled in LOCKSTEP with the same block indices and every
     replicate runs tchSigmasFused — the same estimator as the point; without them every replicate
     runs the classic tchSigmas, which is what the committed-TRIOS path pairs with its classic
     point. `rand` is injectable. The default is `seededRng(opts.seed)`, seed 1 when none is given:
     one window always gets one interval. */
  function tchBlockBootstrapCI(hh, vv, oo, opts) {
    opts = opts || {};
    var cH = opts.cH || null,
      cV = opts.cV || null,
      cO = opts.cO || null;
    var fused = !!(cH && cV && cO);
    var B = opts.B || 200,
      rand = opts.rand || seededRng(opts.seed == null ? 1 : opts.seed);
    var n = hh.length,
      bl = Math.min(n, opts.blockS || 300),
      nb = Math.ceil(n / bl);
    var q = function (sorted, p) {
      return sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(p * sorted.length)))];
    };
    var acc = { h10: [], verity: [], o2: [] };
    for (var b = 0; b < B; b++) {
      var H = [],
        V = [],
        O = [],
        CH = fused ? [] : null,
        CV = fused ? [] : null,
        CO = fused ? [] : null;
      for (var k = 0; k < nb; k++) {
        var st = Math.floor(rand() * (n - bl + 1));
        for (var j = 0; j < bl; j++) {
          H.push(hh[st + j]);
          V.push(vv[st + j]);
          O.push(oo[st + j]);
          if (fused) {
            CH.push(cH[st + j]);
            CV.push(cV[st + j]);
            CO.push(cO[st + j]);
          }
        }
      }
      var s = fused ? tchSigmasFused(H, V, O, CH, CV, CO) : tchSigmas(H, V, O);
      var keys = ['h10', 'verity', 'o2'];
      for (var ki = 0; ki < 3; ki++) {
        var kk = keys[ki];
        if (s[kk] != null && isFinite(s[kk])) acc[kk].push(s[kk]);
      }
    }
    /* HAT-2 · THE INTERVAL FOLLOWS THE POINT, AND SAYS HOW MANY REPLICATES MADE IT. A replicate
       whose corner is refused leaves that corner's list, so the interval is conditioned on a real σ.
       When the POINT itself is refused, the few replicates that kept the corner still gave an
       interval once B was large enough: planted σ 0.05 / 2 / 2 read no point and 0.065 to 0.352 at
       B = 1000, from 4 % of the replicates, and null at B = 200. So a refused point gives no
       interval and `reasons` names why, and each interval carries `kept` beside `B`. */
    var point = fused ? tchSigmasFused(hh, vv, oo, cH, cV, cO) : tchSigmas(hh, vv, oo);
    var out = { estimator: fused ? 'fused' : 'classic', B: B, reasons: { h10: null, verity: null, o2: null } };
    var keys2 = ['h10', 'verity', 'o2'];
    for (var ko = 0; ko < 3; ko++) {
      var kn = keys2[ko];
      var a = acc[kn].sort(function (p1, p2) {
        return p1 - p2;
      });
      if (point[kn] == null) {
        out[kn] = null;
        out.reasons[kn] = 'point-refused';
      } else if (a.length < 20) {
        out[kn] = null;
        out.reasons[kn] = 'fewer-than-20-replicates';
      } else out[kn] = { lo: q(a, 0.025), hi: q(a, 0.975), kept: a.length };
    }
    return out;
  }

  /* ══ PAT THREE-CORNERED HAT — per-corner CI, a named status, and the drift-removed estimate ══════════
     (PAT-HAT-DRIFT-DIFFERENCED-2026-09-27). `pat-feasibility-worker.js threeHat` solves the classic hat on
     the three LEGS' 5-min medians (chest→finger, chest→ankle, finger→ankle); these functions only ADD to what
     it returns. The corner arithmetic is `threeCorneredHat` above, reused — never a private copy.

     WHY NOT `tchBlockBootstrapCI`. Three reasons, each disqualifying:
       · it resamples per-SITE series; the PAT hat has only the three legs, which are site DIFFERENCES;
       · its estimator is plain variance, while `threeHat` uses IQR/1.349. The CI must follow the point
         estimator (the rule F16 wrote that function for);
       · it DROPS a replicate whose σ is not real, and a CI conditioned on positivity can never span 0,
         which is the one question asked here.

     THE QUESTION A NEGATIVE ANSWERS. On 2026-09-26 the hat returned chest σ² = −32 ms² and the page said
     "the independence assumption failed". Measured: the 95 % CI was [−216, +225] ms², and INDEPENDENT errors
     in that geometry give a negative corner on 34 % of nights. A negative whose interval spans 0 is a
     precision limit (`underpowered`), not a finding about independence. */
  function _patQ(b, q) {
    // b SORTED ascending; linear interpolation, the same definition as the worker's `quantile`
    var i = (b.length - 1) * q,
      lo = Math.floor(i),
      hi = Math.ceil(i);
    return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (i - lo);
  }
  // The worker's dispersion, squared: (IQR / 1.349)².
  function _patRobustVar(v) {
    var b = v.slice().sort(function (x, y) {
      return x - y;
    });
    var s = (_patQ(b, 0.75) - _patQ(b, 0.25)) / 1.349;
    return s * s;
  }
  function _patSolve(ab, ac, bc) {
    var h = threeCorneredHat(_patRobustVar(ab), _patRobustVar(ac), _patRobustVar(bc));
    return { chest: h.a, finger: h.b, ankle: h.c };
  }
  // mulberry32 — SEEDED, so one night always gets one interval.
  function _patRand(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var PAT_CORNERS = ['chest', 'finger', 'ankle'];

  /* Block bootstrap over the WINDOW list: `ab`, `ac`, `bc` are the legs' per-window values, aligned.
     Blocks of `block` consecutive windows (default 6 = 30 min) keep the series' autocorrelation.
     EVERY replicate is kept, negative corners included. Returns the 2.5 / 97.5 % points of each
     corner's solved VARIANCE (ms²). `rand` is injectable; the default is seeded. */
  function patHatBootstrapCI(ab, ac, bc, opts) {
    opts = opts || {};
    var n = ab.length,
      bl = Math.min(n, opts.block || 6),
      B = opts.B || 1000,
      rand = opts.rand || _patRand(opts.seed == null ? 1 : opts.seed);
    var acc = { chest: [], finger: [], ankle: [] };
    for (var r = 0; r < B; r++) {
      var A = [],
        C = [],
        D = [];
      while (A.length < n) {
        var st = Math.floor(rand() * (n - bl + 1));
        for (var j = 0; j < bl && A.length < n; j++) {
          A.push(ab[st + j]);
          C.push(ac[st + j]);
          D.push(bc[st + j]);
        }
      }
      var h = _patSolve(A, C, D);
      for (var k = 0; k < 3; k++) acc[PAT_CORNERS[k]].push(h[PAT_CORNERS[k]]);
    }
    /* PAT-1 (Shrike 325 F2) — THE INTERVAL NAMES THE POPULATION IT RESAMPLED. The return gave the
       replicate count and the block length, and no field said how many windows the blocks came from.
       A 1000-replicate interval over 13 windows and one over 300 read alike. */
    var out = { B: B, block: bl, nWindows: n };
    for (var m = 0; m < 3; m++) {
      var v = acc[PAT_CORNERS[m]].sort(function (x, y) {
        return x - y;
      });
      out[PAT_CORNERS[m]] = { lo: _patQ(v, 0.025), hi: _patQ(v, 0.975) };
    }
    return out;
  }

  /* One status per corner, never a bare REFUSED:
       solved               variance ≥ 0 — σ is its root; `sigmaCI` from the clipped bounds;
       underpowered         variance < 0 but the CI reaches 0 — the data cannot place this corner below
                            `boundMs` (= √hi); not a statement about independence;
       independence-failed  the whole CI is below 0 — some pair of corners shares error. `explainRho` is the
                            correlation between the OTHER two corners that yields this variance with this
                            corner's own error at 0 (σ̂²_A = σ²_A + c_BC, so σ²_B = v_B + v_A,
                            σ²_C = v_C + v_A); null when that has no real solution. Coarse — see below. */
  function patHatCornerStatus(variance, ci) {
    var out = {};
    for (var k = 0; k < 3; k++) {
      var c = PAT_CORNERS[k],
        v = variance[c],
        iv = ci && ci[c];
      /* ∅ HAT-3 · an ABSENT variance had a status. `null >= 0` is true, so null read `solved` with
         σ 0, and NaN fell through to `underpowered`. A corner that nobody solved names that. */
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        out[c] = { status: 'absent', reason: 'variance-absent' };
      } else if (v >= 0) {
        out[c] = { status: 'solved', sigma: Math.sqrt(v), sigmaCI: iv ? [Math.sqrt(Math.max(iv.lo, 0)), Math.sqrt(Math.max(iv.hi, 0))] : null };
      } else if (!iv || iv.hi >= 0) {
        out[c] = { status: 'underpowered', boundMs: iv ? Math.sqrt(iv.hi) : null };
      } else {
        var o1 = PAT_CORNERS[(k + 1) % 3],
          o2 = PAT_CORNERS[(k + 2) % 3],
          p1 = variance[o1] + v,
          p2 = variance[o2] + v;
        var rho = p1 > 0 && p2 > 0 ? v / Math.sqrt(p1 * p2) : null;
        /* A COARSE point estimate: it names the pair and the sign, not a precise ρ. Measured over 40 planted
           nights (ρ = −0.8, 200 windows) it spanned −1.30 … −0.45, so it can land beyond ±1; that is
           published as it is, flagged, never clamped into range. */
        out[c] = { status: 'independence-failed', pair: [o1, o2], explainRho: rho, rhoOutOfRange: rho != null && Math.abs(rho) > 1 };
      }
    }
    return out;
  }

  /* THE PAT HAT'S THREE BLOCKS, on the brief's own leg keys (§2 row `hat per-site σ`, method `analytic`).
     `ab`, `ac`, `bc` are the legs' per-window values — the same inputs `_patSolve` takes — so the
     variances attributed here are the ones the hat actually solved: `_patRobustVar` (IQR/1.349)², never
     a plain variance beside it. An empty or single-window leg makes its variance non-finite, which the
     kernel lists as `delta: null` with a reason (∅), so a leg that never ran is never a leg of zero. */
  var PAT_LEG_KEYS = { ab: 'leg.chest-finger', ac: 'leg.chest-ankle', bc: 'leg.finger-ankle' };
  /* THE SAME THREE BLOCKS OVER LEG VARIANCES ALREADY SOLVED, for a caller whose pairwise dispersion is
     not `_patRobustVar` over per-window values. `tools/pat-three-corner.mjs` is one: its legs are
     per-window IQRs and its printed hat squares the MEDIAN of those IQRs, so handing its windows to
     `patHatContributions` would attribute an across-window spread the hat never solved — a block that
     does not sum to the figure beside it. Split the way `tchSigmasPairwise` and
     `tchSigmasPairwiseFromVars` already are, so the corner names, the leg keys and the `of` spelling
     stay single-sourced and no caller retypes them. */
  function patHatContributionsFromVars(vAB, vAC, vBC, opts) {
    var o = opts || {},
      pre = o.ofPrefix || 'sigma2',
      out = {};
    for (var k = 0; k < 3; k++) {
      out[PAT_CORNERS[k]] = hatContributions(vAB, vAC, vBC, {
        corner: 'abc'.charAt(k),
        of: pre + '.' + PAT_CORNERS[k],
        unit: 'ms^2',
        keys: PAT_LEG_KEYS,
        reasons: o.reasons
      });
    }
    return out;
  }
  function patHatContributions(ab, ac, bc, opts) {
    return patHatContributionsFromVars(_patRobustVar(ab), _patRobustVar(ac), _patRobustVar(bc), opts);
  }
  /* THE DRIFT-REMOVED HAT — the same solve on FIRST DIFFERENCES of adjacent windows' medians, each halved:
     ½·Var(x_{k+1} − x_k) is the Allan variance at τ = one window (Allan 1966, Proc. IEEE,
     doi:10.1109/PROC.1966.4634), and the hat on it is Gray & Allan 1974 (28th Annual Symposium on Frequency
     Control, doi:10.1109/FREQ.1974.200027). A drift slower than a window, shared by two sites, is a
     covariance that moves variance between corners (the classic hat puts it on the THIRD corner — planted:
     60 ms shared finger+ankle drift reads chest 26.8 ms vs true 8). Differencing removes it.
     ⚠️ NOT COMPARABLE to the classic σ: it excludes variation slower than τ, so it is usually lower, and that
     drop is not an instrument improvement. It CANNOT remove drift faster than a window, and a step between
     two windows counts once. Only windows exactly one step apart are paired. The differences are scaled by
     1/√2 BEFORE the solve, so the variances and the CI are already halved. */
  function patDifferencedHat(win, stepMs, opts) {
    opts = opts || {};
    var minPairs = opts.minPairs || 12,
      dab = [],
      dac = [],
      dbc = [],
      r2 = Math.SQRT1_2;
    /* PAT-1 (Shrike 325 F1) — A NaN LEG WAS A PAIR. The loop guarded the timestamp step alone and
       then built each difference with plain arithmetic. A window whose leg reads null or NaN made a
       difference of NaN, the array length published it as a counted pair, and `patHatBootstrapCI`
       drew it in every replicate. So the whole hat answered NaN over a population that said it held
       13 pairs. §∅ asks the output to report the absence: a pair needs SIX finite legs, and the
       excluded pairs travel beside `n` with the reason that excluded them. This is reduced coverage
       and it annotates, because each surviving pair still spans one window step (owner ruling
       2026-09-17). */
    var excluded = { stepMismatch: 0, nonFiniteLeg: 0, noTime: 0 };
    /* ∅ `isFinite(null)` is TRUE, because null coerces to 0, so a null leg would pass a bare
       `isFinite` guard and read as a measured 0 ms difference. The type test comes first. */
    var fin = function (x) {
      return typeof x === 'number' && Number.isFinite(x);
    };
    var finPair = function (w0, w1) {
      return fin(w0.ab) && fin(w0.ac) && fin(w0.bc) && fin(w1.ab) && fin(w1.ac) && fin(w1.bc);
    };
    for (var i = 0; i + 1 < win.length; i++) {
      /* ∅ HAT-4 · a window with NO TIME was a pair. `NaN > x` is false, so an undefined `t` passed
         the step test below and the pair counted as adjacent. A pair needs two measured times. */
      if (!fin(win[i].t) || !fin(win[i + 1].t)) {
        excluded.noTime++;
        continue;
      }
      if (Math.abs(win[i + 1].t - win[i].t - stepMs) > 1e-6 * stepMs) {
        excluded.stepMismatch++;
        continue;
      }
      if (!finPair(win[i], win[i + 1])) {
        excluded.nonFiniteLeg++;
        continue;
      }
      dab.push((win[i + 1].ab - win[i].ab) * r2);
      dac.push((win[i + 1].ac - win[i].ac) * r2);
      dbc.push((win[i + 1].bc - win[i].bc) * r2);
    }
    excluded.n = excluded.stepMismatch + excluded.nonFiniteLeg + excluded.noTime;
    if (dab.length < minPairs) return { ok: false, reason: dab.length + ' adjacent window pairs (< ' + minPairs + ')', n: dab.length, excludedPairs: excluded };
    var v = _patSolve(dab, dac, dbc),
      ci = patHatBootstrapCI(dab, dac, dbc, opts),
      sigma = {};
    for (var k = 0; k < 3; k++) sigma[PAT_CORNERS[k]] = v[PAT_CORNERS[k]] >= 0 ? Math.sqrt(v[PAT_CORNERS[k]]) : null;
    return {
      ok: true,
      n: dab.length,
      // PAT-1 (325 F1) — the adjacent pairs this hat did NOT solve, by the reason that excluded them.
      excludedPairs: excluded,
      tauMin: stepMs / 60000,
      variance: v,
      sigma: sigma,
      ci: ci,
      corners: patHatCornerStatus(v, ci),
      contributions: patHatContributions(dab, dac, dbc, { ofPrefix: 'sigma2.drift-removed' }),
      label: 'drift-removed σ at τ = ' + stepMs / 60000 + ' min — not comparable to the classic σ'
    };
  }

  /* ══ THE N-CORNERED HAT — ONE solver for 3 corners and for 4 ═══════════════════════
     Four sites (chest ECG, finger PPG, ankle PPG, forehead optics) give 6 pairwise variances for 4
     unknowns, so the system is OVER-DETERMINED by 2. That over-determination is what
     `tools/tch-estimator-bakeoff.mjs:338` asks for: its verdict rejects every HR-only candidate at
     N = 3 and states the ML/GCOV advantage IS over-determination at N ≥ 4, to be folded into the hat
     rather than swapped for it.

     THE ALGEBRA. Each pair gives one equation, v_ij = x_i + x_j, over the unknown variances x_i = σ²_i.
     The design matrix holds two ones per row, so AᵀA = (N − 2)·I + J. At N = 3 the system is square and
     the least-squares answer IS `threeCorneredHat` exactly — the suite asserts that identity, so one
     solver serves both widths and no page grows a private one (`pat-feasibility-worker.js:843`).

     WHAT IT REFUSES, BY NAME. Fewer than 3 corners, an absent or non-finite pair variance, fewer than
     `minWindows` windows, a singular design: each reads `ok: false` with its own `reason` and a null
     `variance`. A pair that never coupled is never a pair of zero (CLAUDE.md §∅).

     A NEGATIVE CORNER IS PUBLISHED. The variance stays as solved, and its `sigma` reads null with
     `negative-variance` beside it — the treatment the three-site path already gives
     (`patHatCornerStatus`). Least squares can push a corner negative that an exact triple kept
     positive, and the reverse, so `subHats` carries every classic triple and a reader sees that spread.

     `residual` MEASURES THE FIT, and nothing else does. With 6 equations over 4 unknowns the residual
     is the only reading that states whether a night fits the four-corner model at all. `rms` is in the
     squared unit of the caller's series: `opts.unit`, `ms^2` when the caller names none (the PAT
     pages, whose series are milliseconds). The night page's series are bpm, so it passes `bpm^2`.
     `df` is pairs − corners, and `perPair` names which pair disagrees. At N = 3, `df` is 0 and every
     residual is 0 by construction. Grade every output here `experimental`. */
  var N_HAT_MIN_WINDOWS = 12;
  function _nHatKey(names, i, j) {
    return names[i] + '|' + names[j];
  }
  function _nHatPick(obj, names, i, j) {
    var a = _nHatKey(names, i, j),
      b = _nHatKey(names, j, i);
    if (obj && obj[a] != null) return obj[a];
    if (obj && obj[b] != null) return obj[b];
    return null;
  }
  /* The pairwise dispersions the solver takes, built from each pair's per-window values with the
     statistic `_patSolve` already uses: (IQR / 1.349)². A pair under `minWindows` values is LEFT OUT
     rather than squared to 0, so `nCornerHat` then refuses it by name. */
  function nCornerPairVar(legWindows, names, opts) {
    var o = opts || {},
      minWin = o.minWindows == null ? N_HAT_MIN_WINDOWS : o.minWindows,
      out = {},
      i,
      j;
    for (i = 0; i < names.length; i++) {
      for (j = i + 1; j < names.length; j++) {
        var v = _nHatPick(legWindows, names, i, j);
        if (!v || v.length < minWin) continue;
        var rv = _patRobustVar(v);
        if (isFinite(rv)) out[_nHatKey(names, i, j)] = rv;
      }
    }
    return out;
  }
  function nCornerHat(pairVar, names, opts) {
    var o = opts || {},
      N = names ? names.length : 0,
      minWin = o.minWindows == null ? N_HAT_MIN_WINDOWS : o.minWindows,
      i,
      j,
      a,
      b;
    function fail(reason, extra) {
      var r = { ok: false, n: N, variance: null, sigma: null, pair: null, subHats: null, residual: null, reason: reason };
      if (extra) {
        for (var k in extra) r[k] = extra[k];
      }
      return r;
    }
    if (N < 3) return fail('fewer-than-three-corners');
    /* HAT-7 · two corners with ONE name read one pair twice and solved two unknowns as three. */
    for (i = 0; i < N; i++) for (j = i + 1; j < N; j++) if (names[i] === names[j]) return fail('duplicate-corner-name', { duplicate: names[i] });
    if (o.windows != null && o.windows < minWin) return fail('fewer-than-' + minWin + '-windows', { windows: o.windows });
    var pair = {},
      absent = [],
      rows = [],
      rhs = [],
      keys = [],
      ia = [],
      ja = [];
    for (i = 0; i < N; i++) {
      for (j = i + 1; j < N; j++) {
        var key = _nHatKey(names, i, j),
          v = _nHatPick(pairVar, names, i, j);
        if (v == null || !isFinite(v)) {
          absent.push(key);
          continue;
        }
        pair[key] = v;
        var row = new Array(N).fill(0);
        row[i] = 1;
        row[j] = 1;
        rows.push(row);
        rhs.push(v);
        keys.push(key);
        ia.push(i);
        ja.push(j);
      }
    }
    if (absent.length) return fail('pair-variance-absent', { absentPairs: absent, pair: pair });
    /* HAT-7 · a pair variance below 0 is not a variance. The solve took it and returned corners. */
    var negative = keys.filter(function (kk) {
      return pair[kk] < 0;
    });
    if (negative.length) return fail('pair-variance-negative', { negativePairs: negative, pair: pair });
    var XtX = [],
      Xty = new Array(N).fill(0);
    for (a = 0; a < N; a++) XtX.push(new Array(N).fill(0));
    for (i = 0; i < rows.length; i++) {
      for (a = 0; a < N; a++) {
        Xty[a] += rows[i][a] * rhs[i];
        for (b = 0; b < N; b++) XtX[a][b] += rows[i][a] * rows[i][b];
      }
    }
    var inv = invMat(XtX);
    if (!inv) return fail('singular-design', { pair: pair });
    var x = new Array(N).fill(0);
    for (a = 0; a < N; a++) {
      var s = 0;
      for (b = 0; b < N; b++) s += inv[a][b] * Xty[b];
      x[a] = s;
    }
    var variance = {},
      sigma = {},
      cornerReason = {};
    for (a = 0; a < N; a++) {
      variance[names[a]] = x[a];
      sigma[names[a]] = x[a] >= 0 ? Math.sqrt(x[a]) : null;
      cornerReason[names[a]] = x[a] >= 0 ? null : 'negative-variance';
    }
    var perPair = {},
      ss = 0;
    for (i = 0; i < keys.length; i++) {
      var e = rhs[i] - (x[ia[i]] + x[ja[i]]);
      perPair[keys[i]] = e;
      ss += e * e;
    }
    var subHats = [],
      k2;
    for (i = 0; i < N; i++) {
      for (j = i + 1; j < N; j++) {
        for (k2 = j + 1; k2 < N; k2++) {
          var t = [names[i], names[j], names[k2]],
            h = threeCorneredHat(pair[_nHatKey(names, i, j)], pair[_nHatKey(names, i, k2)], pair[_nHatKey(names, j, k2)]),
            sv = {},
            sg = {},
            trio = [h.a, h.b, h.c];
          for (a = 0; a < 3; a++) {
            sv[t[a]] = trio[a];
            sg[t[a]] = trio[a] >= 0 ? Math.sqrt(trio[a]) : null;
          }
          subHats.push({ names: t, variance: sv, sigma: sg });
        }
      }
    }
    return {
      ok: true,
      n: N,
      names: names.slice(),
      pairs: keys.length,
      pair: pair,
      variance: variance,
      sigma: sigma,
      cornerReason: cornerReason,
      subHats: subHats,
      residual: { rms: Math.sqrt(ss / keys.length), df: keys.length - N, perPair: perPair, unit: typeof o.unit === 'string' && o.unit ? o.unit : 'ms^2' },
      reason: null
    };
  }

  /* ∅ HAT-7 · A SECOND THAT ONE SERIES DID NOT MEASURE IS NOT A SECOND OF 0 bpm. `null - x` is `-x`,
     so one null in a series of 3,600 moved a σ of 0.5 to 1.15, and one NaN turned the fused hat to
     three nulls with no reason. A second needs three finite numbers. The others leave the hat, and
     the count of them travels in the result as `excluded.nonFiniteSample` beside `n`. This is
     reduced coverage, so it annotates (owner ruling 2026-09-17). `extra` arrays (the confidences)
     are cut in lockstep. With no such second the input arrays pass through untouched. */
  function _finiteSeconds(hh, vv, oo, extra) {
    var n = hh.length,
      bad = 0,
      i,
      e;
    var ok = function (x) {
      return typeof x === 'number' && Number.isFinite(x);
    };
    for (i = 0; i < n; i++) if (!(ok(hh[i]) && ok(vv[i]) && ok(oo[i]))) bad++;
    if (!bad) return { hh: hh, vv: vv, oo: oo, extra: extra, n: n, excluded: 0 };
    var H = [],
      V = [],
      O = [],
      X = extra.map(function (a) {
        return a ? [] : a;
      });
    for (i = 0; i < n; i++) {
      if (!(ok(hh[i]) && ok(vv[i]) && ok(oo[i]))) continue;
      H.push(hh[i]);
      V.push(vv[i]);
      O.push(oo[i]);
      for (e = 0; e < extra.length; e++) if (extra[e]) X[e].push(extra[e][i]);
    }
    return { hh: H, vv: V, oo: O, extra: X, n: H.length, excluded: bad };
  }
  function tchSigmasPairwise(hh, vv, oo, rho) {
    /* ∅ HAT-7 · the same rule as the two hats: a second needs three finite numbers. The count of
       the others travels as `excluded.nonFiniteSample` beside `n`. */
    var fs = _finiteSeconds(hh, vv, oo, []);
    hh = fs.hh;
    vv = fs.vv;
    oo = fs.oo;
    var dHV = [],
      dHO = [],
      dVO = [];
    for (var i = 0; i < hh.length; i++) {
      dHV.push(hh[i] - vv[i]);
      dHO.push(hh[i] - oo[i]);
      dVO.push(vv[i] - oo[i]);
    }
    var pw = tchSigmasPairwiseFromVars(variance(dHV), variance(dHO), variance(dVO), rho);
    pw.n = fs.n;
    pw.excluded = { nonFiniteSample: fs.excluded };
    return pw;
  }

  // Per-triple three-cornered-hat σ kernel. A=H10(ECG), B=Verity(PPG), C=O2Ring(pulse).
  function tchSigmas(hh, vv, oo) {
    var fs = _finiteSeconds(hh, vv, oo, []);
    hh = fs.hh;
    vv = fs.vv;
    oo = fs.oo;
    var dHV = [],
      dHO = [],
      dVO = [];
    for (var i = 0; i < hh.length; i++) {
      dHV.push(hh[i] - vv[i]);
      dHO.push(hh[i] - oo[i]);
      dVO.push(vv[i] - oo[i]);
    }
    var cv = threeCorneredHat(variance(dHV), variance(dHO), variance(dVO));
    return {
      h10: cv.a > 0 ? Math.sqrt(cv.a) : null,
      verity: cv.b > 0 ? Math.sqrt(cv.b) : null,
      o2: cv.c > 0 ? Math.sqrt(cv.c) : null,
      negVar: { h10: cv.a <= 0 ? cv.a : null, verity: cv.b <= 0 ? cv.b : null, o2: cv.c <= 0 ? cv.c : null },
      neg: cv.a <= 0 || cv.b <= 0 || cv.c <= 0,
      n: fs.n,
      excluded: { nonFiniteSample: fs.excluded },
      dHV: dHV,
      dHO: dHO,
      dVO: dVO
    };
  }
  // ── fused-weight hat (TCH-FUSED-ROBUST-HAT-2026-07-14) ────────────────────────
  // Per-second, per-corner confidence (cH/cV/cO from the DSP: density × SQI, AF-safe) weights each
  // difference series in a WEIGHTED-variance TCH — a corner's flagged seconds leave ITS differences
  // but not the others, so an artifact-inflated corner collapses to its true σ with no bias to the
  // clean ones. A GENTLE cross-sensor consensus (Tukey C=30 on the per-second spread vs the record's
  // own typical spread) is a soft secondary net for artifacts the DSP can't self-see. O(n); missing
  // confidences default to 1 ⇒ this reduces to (near-)classic variance. Same shape as tchSigmas.
  // Single-sourced HERE (sigma-no-reference-analysis.js delegates, like tchSigmas; the CPU/GPU
  // sensor-trio worker keeps its own Worker-local mirror). TCH-FUSED test-coverage pass 2026-07-15.
  function _wvar(d, w) {
    var sw = 0,
      swd = 0,
      i;
    for (i = 0; i < d.length; i++) {
      sw += w[i];
      swd += w[i] * d[i];
    }
    /* §∅ · nothing carried weight, so this variance was never measured. A 0 reads as a perfect
       agreement the data never showed. `tchSigmasFused` refuses the hat on a null leg. */
    if (sw <= 0) return null;
    var mu = swd / sw,
      s = 0;
    for (i = 0; i < d.length; i++) s += w[i] * (d[i] - mu) * (d[i] - mu);
    return s / sw;
  }
  function _consensusTrust(hh, vv, oo, C) {
    var n = hh.length,
      range = new Array(n),
      i;
    for (i = 0; i < n; i++) range[i] = Math.max(hh[i], vv[i], oo[i]) - Math.min(hh[i], vv[i], oo[i]);
    var srt = range.slice().sort(function (a, b) {
        return a - b;
      }),
      rMed = srt[srt.length >> 1] || 0;
    var ad = range
        .map(function (x) {
          return Math.abs(x - rMed);
        })
        .sort(function (a, b) {
          return a - b;
        }),
      rMad = 1.4826 * ad[ad.length >> 1]; // an empty `ad` gives NaN, which the test below takes as "no scale"
    /* HAT-1 · A ZERO MAD IS NOT A ZERO SPREAD. Three series on a coarse grid (whole bpm) put more
       than half of the seconds on the median range, so the MAD is 0, the scale fell to 1e-9 and each
       second above the median got weight 0: the "gentle floor" removed up to half of the night. The
       mean absolute deviation is not 0 there, and 1.2533 × it estimates the same σ under a normal
       law. Weight 1 at a zero MAD was tested and rejected (Tern, 2026-12-22): it removes the
       protection the weight exists for. */
    if (!(rMad > 0)) {
      var sAd = 0;
      for (i = 0; i < n; i++) sAd += ad[i];
      rMad = n ? (1.2533 * sAd) / n : 0;
    }
    if (!(rMad > 0)) rMad = 1e-9; // every range equal: z is 0 at each second, so each weight is 1
    var w = new Array(n);
    for (i = 0; i < n; i++) {
      var z = (range[i] - rMed) / rMad;
      w[i] = z <= 0 ? 1 : z >= C ? 0 : (1 - (z / C) * (z / C)) * (1 - (z / C) * (z / C));
    }
    return w;
  }
  /* ── CONFIDENCE-WEIGHTED STATISTICS (PAT classic vs fused, 2026-09-26) ─────────────────────────────
   ONE solver, an OPTIONAL weight. Every function below is a no-op when no weight accessor is passed, so
   the classic path is the same code on the same data and the two columns cannot drift into being two
   implementations of one statistic — which is the whole reason the fused column is trustworthy at all.

   THE WEIGHT IS A PRODUCT, and the alternatives were rejected on argument rather than taste. A PAT lag
   is the difference of two timestamps, so it is only as good as BOTH of its ends:

     w = c_A(⌊t/1000⌋) × c_B(⌊(t + lag)/1000⌋)

   · `min` cannot tell one marginal end from two — min(.5,.5) = min(.5,1) — so a pair trusted at neither
     end scores like a pair trusted at one.
   · `mean` lets a good end MASK a bad one — mean(.1,1) = .55 — which is precisely the inflation the
     fused column exists to remove.
   · the product separates both cases (.25 vs .5) and reads as "both ends must be trustworthy".

   ⚠️ WEIGHTING ACTS AFTER `coupledPAT`'s OWN FILTER, NEVER INSTEAD OF IT. The accepted set is already
   confined to ±LAG_TOL_MS of a 30 s local median; confidence re-weights what survived that, and a pair
   the filter rejected is not resurrected by a high `c`.

   ⚠️ AND IT RUNS ON THE FULL ACCEPTED SET, never on `packCp`'s ~4000-point decimation. Weighting the
   decimated list would silently change the population the window medians are taken over — caught by Wren
   before it shipped. That is why these run inside the worker, where the full `patAtR` is in scope. */
  function weightedMedian(vals, ws) {
    var n = vals.length;
    if (!n) return NaN;
    var idx = [];
    for (var i = 0; i < n; i++) idx.push(i);
    idx.sort(function (x, y) {
      return vals[x] - vals[y];
    });
    var tot = 0;
    for (i = 0; i < n; i++) tot += ws[idx[i]];
    if (!(tot > 0)) return NaN; // every surviving pair distrusted: no weighted centre exists (§∅ — not 0)
    var half = tot / 2,
      run = 0;
    for (i = 0; i < n; i++) {
      run += ws[idx[i]];
      if (run >= half) return vals[idx[i]];
    }
    return vals[idx[n - 1]];
  }
  function weightedQuantile(vals, ws, q) {
    var n = vals.length;
    if (!n) return NaN;
    var idx = [];
    for (var i = 0; i < n; i++) idx.push(i);
    idx.sort(function (x, y) {
      return vals[x] - vals[y];
    });
    var tot = 0;
    for (i = 0; i < n; i++) tot += ws[idx[i]];
    if (!(tot > 0)) return NaN;
    var want = tot * q,
      run = 0;
    for (i = 0; i < n; i++) {
      run += ws[idx[i]];
      if (run >= want) return vals[idx[i]];
    }
    return vals[idx[n - 1]];
  }
  /* The per-second confidence of one end, or `null` when the DSP gave none. NEVER 1 by default: an absent
   confidence and a measured-certain one are different facts, and the caller must show which (§∅). */
  function cAtSec(cMap, tMs) {
    if (!cMap || typeof cMap.get !== 'function') return null;
    var v = cMap.get(Math.floor(tMs / 1000));
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  /* Per-pair weights for one leg, plus what the pair of confidence sources actually delivered. A leg whose
   either end has no usable confidence is reported UNWEIGHTED — the caller labels it, and no number here
   pretends it was fused. */
  function legWeights(c, cA, cB) {
    if (!c || !c.ok) return { ok: false, reason: 'leg did not couple' };
    if (!cA || !cB) return { ok: false, reason: !cA && !cB ? 'neither end published a confidence series' : 'one end published no confidence series' };
    /* ∅ An empty map is a series with no graded second. It carries its own reason, so name that. */
    if (cA.size === 0 || cB.size === 0) {
      var why = (cA.size === 0 && cA.reason) || (cB.size === 0 && cB.reason) || null;
      return { ok: false, reason: (cA.size === 0 && cB.size === 0 ? 'both ends' : 'one end') + ' published an empty confidence series' + (why ? ': ' + why : '') };
    }
    var ws = [],
      nHit = 0;
    for (var i = 0; i < c.patAtR.length; i++) {
      var t = c.patAtR[i].t,
        a = cAtSec(cA, t),
        b = cAtSec(cB, t + c.patAtR[i].lag);
      if (a === null || b === null) {
        ws.push(0); // a pair we cannot weight is EXCLUDED from the fused statistic, never weighted as 1
        continue;
      }
      /* 🔴 `nHit` COUNTS PAIRS THAT CONTRIBUTE, not pairs whose ends were merely PRESENT — and the first
         draft got this wrong in the direction that overstates. A confidence of exactly 0 is a present,
         finite reading, so `cAtSec` returns it and the pair passed the null check above while contributing
         nothing to any weighted statistic. Counting it as covered reported `covered: 1` over a night where
         300 of 2400 pairs were distrusted — the coverage-without-a-denominator shape, in the very field
         added to prevent it. Found by the planted burst, whose expected coverage is 0.875. */
      var w = a * b;
      if (w > 0) nHit++;
      ws.push(w);
    }
    var covered = c.patAtR.length ? nHit / c.patAtR.length : 0;
    if (!nHit) return { ok: false, reason: 'no coupled pair had confidence at both ends' };
    return { ok: true, w: ws, covered: covered, nWeighted: nHit, nPairs: c.patAtR.length };
  }
  /* The fused twin of a leg's lag statistics. Same pairs, same filter, weighted centre and spread, plus the
   DENOMINATOR: how many of the accepted pairs could be weighted at all. */
  function fusedLeg(c, lw) {
    if (!lw.ok) return { ok: false, reason: lw.reason };
    var lags = c.patAtR.map(function (p) {
      return p.lag;
    });
    var med = weightedMedian(lags, lw.w);
    if (!isFinite(med)) return { ok: false, reason: 'every accepted pair was weighted to zero' };
    var used = lw.w.filter(function (w) {
      return w > 0;
    });
    var ones = used.map(function () {
      return 1;
    });
    var wLo = Infinity,
      wHi = -Infinity;
    used.forEach(function (w) {
      if (w < wLo) wLo = w;
      if (w > wHi) wHi = w;
    });
    return {
      ok: true,
      med: med,
      p25: weightedQuantile(lags, lw.w, 0.25),
      p75: weightedQuantile(lags, lw.w, 0.75),
      nWeighted: lw.nWeighted,
      nPairs: lw.nPairs,
      covered: lw.covered,
      /* The spread of the weights that count. `wFlat` says that they are all one value. The fused numbers are
         then the classic ones over those pairs, and a delta near zero says nothing about the weighting. */
      wP25: weightedQuantile(used, ones, 0.25),
      wP75: weightedQuantile(used, ones, 0.75),
      wFlat: wHi - wLo <= 1e-9
    };
  }

  function tchSigmasFused(hh, vv, oo, cH, cV, cO) {
    var fs = _finiteSeconds(hh, vv, oo, [cH, cV, cO]);
    hh = fs.hh;
    vv = fs.vv;
    oo = fs.oo;
    cH = fs.extra[0];
    cV = fs.extra[1];
    cO = fs.extra[2];
    var n = hh.length,
      dHV = [],
      dHO = [],
      dVO = [],
      wHV = [],
      wHO = [],
      wVO = [],
      i;
    var ct = _consensusTrust(hh, vv, oo, 30); // very-gentle floor; the per-corner DSP confidence is primary
    for (i = 0; i < n; i++) {
      dHV.push(hh[i] - vv[i]);
      dHO.push(hh[i] - oo[i]);
      dVO.push(vv[i] - oo[i]);
      var h = cH ? cH[i] : 1,
        v = cV ? cV[i] : 1,
        o = cO ? cO[i] : 1,
        t = ct[i];
      /* §∅ · mirrors `sensor-trio-worker.js`. An absent ARRAY defaults to 1 and the suite pins that.
         A NULL ELEMENT is one second the corner's grader never reached, so a zero weight excludes it
         from the two pairwise variances rather than lending it full trust. */
      var hOk = h != null && Number.isFinite(h),
        vOk = v != null && Number.isFinite(v),
        oOk = o != null && Number.isFinite(o);
      wHV.push(hOk && vOk ? t * h * v : 0);
      wHO.push(hOk && oOk ? t * h * o : 0);
      wVO.push(vOk && oOk ? t * v * o : 0);
    }
    var wvHV = _wvar(dHV, wHV),
      wvHO = _wvar(dHO, wHO),
      wvVO = _wvar(dVO, wVO);
    /* §∅ · a leg with no weighed second says nothing about either corner, so the hat refuses here too
       rather than splitting the one surviving pair variance between two corners. */
    if (wvHV == null || wvHO == null || wvVO == null) {
      return {
        h10: null,
        verity: null,
        o2: null,
        negVar: { h10: null, verity: null, o2: null },
        neg: null,
        reason: 'no-weighted-pairs',
        n: fs.n,
        excluded: { nonFiniteSample: fs.excluded },
        dHV: dHV,
        dHO: dHO,
        dVO: dVO
      };
    }
    var cv = threeCorneredHat(wvHV, wvHO, wvVO);
    return {
      h10: cv.a > 0 ? Math.sqrt(cv.a) : null,
      verity: cv.b > 0 ? Math.sqrt(cv.b) : null,
      o2: cv.c > 0 ? Math.sqrt(cv.c) : null,
      negVar: { h10: cv.a <= 0 ? cv.a : null, verity: cv.b <= 0 ? cv.b : null, o2: cv.c <= 0 ? cv.c : null },
      neg: cv.a <= 0 || cv.b <= 0 || cv.c <= 0,
      n: fs.n,
      excluded: { nonFiniteSample: fs.excluded },
      dHV: dHV,
      dHO: dHO,
      dVO: dVO
    };
  }
  // Bland–Altman summary of a difference series: bias, SD, 95% LoA half-width, Arms.
  function blandAltman(d) {
    var b = mean(d),
      s = sd(d);
    return { n: d.length, bias: b, sd: s, loa: 1.96 * s, arms: Math.sqrt(b * b + s * s) };
  }
  // Bare Pearson r (no guard/clamp) — the pairwise-control leg in the σ tool.
  function pearson(x, y) {
    var mx = mean(x),
      my = mean(y),
      sxy = 0,
      sx = 0,
      sy = 0;
    for (var i = 0; i < x.length; i++) {
      var dx = x[i] - mx,
        dy = y[i] - my;
      sxy += dx * dy;
      sx += dx * dx;
      sy += dy * dy;
    }
    return sxy / Math.sqrt(sx * sy);
  }

  /* Pearson r that REFUSES a degenerate series. ∅: a constant series has no correlation to report,
     so this returns `null` where `pearson` above divides 0 by 0 and returns NaN. The difference is
     load-bearing for `h10FailureClass` below, which reads `rHO == null` as "no correlation" — a NaN
     fails that test AND every `< 0.5` comparison, so a NaN r classifies a lead-faulted night as 'ok'.
     The two trio lanes each carried a private copy until 2026-11-10, and they had already diverged on
     exactly this point: the worker's guarded, the page's did not. */
  function pearsonOrNull(x, y) {
    var mx = mean(x),
      my = mean(y),
      sxy = 0,
      sx = 0,
      sy = 0;
    for (var i = 0; i < x.length; i++) {
      var dx = x[i] - mx,
        dy = y[i] - my;
      sxy += dx * dy;
      sx += dx * dx;
      sy += dy * dy;
    }
    return sx > 0 && sy > 0 ? sxy / Math.sqrt(sx * sy) : null;
  }

  /* ══ H10 (ECG) CORNER GATE — the single source for both trio lanes ══════════════ */
  /* Classify WHETHER the H10 (ECG) corner is trustworthy on a night — pure, so the suite binds it
     numerically (tests/dex-tests.js "H10 corner gate"). The SYMMETRIC sibling of the Verity gate, for
     the OTHER corner. Moved here from sensor-trio-worker.js on 2026-11-10: that file and
     sensor-trio-power-analysis.js each carried a copy and no gate executed either one.

     WHY H10 needs its own gate: TCH's negative-variance failure ALREADY nulls H10 first on shared-error
     nights (it is the smallest-true-σ corner, so σ²_h10=σ_h(σ_h−ρσ_partner) crosses zero soonest), but a
     DIFFERENT failure — a bad ECG lead for a whole night (poor electrode contact / motion) — yields a
     large POSITIVE σ_h10 that TCH faithfully reports (real corpus: 2026-06-12 σ_h10≈9.5 bpm, CI
     7.2–11.7, n≈18.7k). That is a genuine ~9 bpm ECG error, not a device σ, and with no gate it
     silently inflates the H10 aggregate (a lone outlier ~8× the next-highest real night).

     The fingerprint is specific and MEASURED on the corpus, so the gate fires on 06-12 alone:
       (1) σ_h10 implausibly large — every healthy real night is ≤1.25 bpm; the fault is 9.5. Threshold 5
           sits in the wide empty gap (same "wide of the observed band" philosophy as the Verity gate).
       (2) H10 has decorrelated from BOTH partners — rHO<0.5 AND rHV<0.5 (06-12: 0.43 / 0.38; every
           healthy night ≥0.79), i.e. H10 stopped tracking the true HR.
       (3) O2 & Verity STILL agree — rVO≥0.5 (06-12: 0.85). This is the guard that makes it H10-specific:
           it rejects the Verity-noisy nights (06-29 rVO=0.31, 07-02 rVO=0.21) where rHV is also low but
           the bad corner is VERITY, not H10 (and there σ_h10 is a healthy ~0.65, so (1) already spares
           them).

     Because a decorrelated H10 error is INDEPENDENT, it cancels out of the O2/Verity TCH estimates
     (σ²_o2=½(V_HO+V_VO−V_HV) — the inflated H10 terms cancel), so those two corners stay valid. Hence
     the caller nulls ONLY the H10 corner and KEEPS the night — unlike the Verity gate, whose
     harmonic-doubled corner is a partially-CORRELATED corruption that compromises the whole solve, so
     that one skips the night. Feed it `pearsonOrNull`, never `pearson`. */
  function h10FailureClass(sigmaH10, rHO, rHV, rVO) {
    if (sigmaH10 == null || sigmaH10 <= 5) return 'ok'; // plausible ECG σ (corpus ≤1.25)
    var bothLow = (rHO == null || rHO < 0.5) && (rHV == null || rHV < 0.5); // H10 decorrelated from both
    var pairAgrees = rVO != null && rVO >= 0.5; // ...while O2 & Verity still agree
    return bothLow && pairAgrees ? 'ecg-lead-fault' : 'ok';
  }

  /* ══ CORRELATION DECOMPOSITION — cgm-hrv-coupling-analysis.js ══════════════════ */
  // Pearson r with n, Fisher-z 95% CI, and the regression slope.
  /* `opts.groups` (optional): the series were centred on that many group means before the call
     (the within-patient leg). Centring spends one degree of freedom for each group, so the
     interval takes n − groups − 2 where the plain one takes n − 3 (Bland & Altman 1995,
     BMJ 310:446; board #19411 b). With too few rows for that, the r stands and the interval is
     null with `ciReason` (§∅). */
  function pearsonCI(xs, ys, opts) {
    var n = xs.length;
    if (n < 3) return null;
    var mx = mean(xs),
      my = mean(ys),
      sxy = 0,
      sxx = 0,
      syy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx,
        dy = ys[i] - my;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    if (sxx <= 0 || syy <= 0) return null;
    var r = sxy / Math.sqrt(sxx * syy);
    r = Math.max(-0.9999, Math.min(0.9999, r));
    // Fisher-z 95% CI
    var z = Math.atanh(r),
      k = opts && opts.groups != null ? opts.groups : null;
    if (k != null) {
      /* A group count that is no whole number from 1 up is no count of means: with −5 the interval
         came out NARROWER than the plain one (Osprey #20018 item 3). The r stands, the interval is null. */
      var kOk = Math.floor(k) === k && k >= 1,
        dfz = kOk ? n - k - 2 : null,
        seG = kOk && dfz >= 1 ? 1 / Math.sqrt(dfz) : null;
      return {
        r: r,
        n: n,
        nGroups: k,
        lo: seG == null ? null : Math.tanh(z - 1.96 * seG),
        hi: seG == null ? null : Math.tanh(z + 1.96 * seG),
        ciReason: !kOk ? 'groups-out-of-range' : seG == null ? 'too-few-rows' : null,
        slope: sxy / sxx,
        mx: mx,
        my: my
      };
    }
    var se = 1 / Math.sqrt(Math.max(1, n - 3));
    return { r: r, n: n, lo: Math.tanh(z - 1.96 * se), hi: Math.tanh(z + 1.96 * se), slope: sxy / sxx, mx: mx, my: my };
  }
  /* A generator with a seed (mulberry32), so a resampled interval is the same on every run. */
  function seededRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /* Pearson r over rows that come in clusters (nights of patients), with a 95 % interval that
     counts the clusters: a percentile bootstrap that draws whole clusters with replacement. The
     Fisher interval counts rows, and it holds a true 0 in 58 to 86 % of cohorts when the two
     variables carry a patient level (board #19411 a). `opts.B` draws (default 2000) and
     `opts.seed` (default 1) are in the result. Under `PEARSON_CLUSTER_MIN` clusters the r stands
     and the interval is null with `ciReason`: a percentile of so few distinct draws is no interval. */
  var PEARSON_CLUSTER_MIN = 10;
  /* Under this many draws the 2.5th percentile is one of the lowest five values, and one draw gives
     an interval of width zero (Osprey #20018 item 2). */
  var PEARSON_DRAWS_MIN = 200;
  /* §∅ — a cluster id that names nobody. `NaN == null` is false, so eight rows with a NaN id counted
     as ONE patient (Osprey #20018 item 1). An empty string names nobody either. */
  function clusterIdAbsent(v) {
    return v == null || v === '' || (typeof v === 'number' && !isFinite(v));
  }
  function pearsonClusterCI(xs, ys, ids, opts) {
    /* §∅ — an absent x or y is no 0. The cluster sums below would take `null` as 0, and a NaN ended
       as `degenerate-resamples`, a borrowed reason (Osprey #20018 item 4). No r either: the pooled
       r would hold the same 0. */
    if (ys && xs.length === ys.length && xs.length >= 3) {
      for (var f = 0; f < xs.length; f++) {
        if (typeof xs[f] !== 'number' || !isFinite(xs[f]) || typeof ys[f] !== 'number' || !isFinite(ys[f]))
          return { r: null, n: xs.length, nClusters: null, lo: null, hi: null, ciBasis: 'cluster-bootstrap', ciReason: 'value-absent', B: null, seed: null, slope: null, mx: null, my: null };
      }
    }
    var base = pearsonCI(xs, ys);
    if (!base) return null;
    var out = { r: base.r, n: base.n, nClusters: null, lo: null, hi: null, ciBasis: 'cluster-bootstrap', ciReason: null, B: null, seed: null, slope: base.slope, mx: base.mx, my: base.my };
    if (!ids || ids.length !== xs.length) {
      out.ciReason = 'cluster-ids-mismatch';
      return out;
    }
    var map = new Map(),
      i;
    for (i = 0; i < xs.length; i++) {
      if (clusterIdAbsent(ids[i])) {
        out.ciReason = 'cluster-id-absent';
        return out;
      }
      var c = map.get(ids[i]);
      if (!c) {
        c = [0, 0, 0, 0, 0, 0];
        map.set(ids[i], c);
      }
      c[0]++;
      c[1] += xs[i];
      c[2] += ys[i];
      c[3] += xs[i] * xs[i];
      c[4] += ys[i] * ys[i];
      c[5] += xs[i] * ys[i];
    }
    var cl = Array.from(map.values()),
      G = cl.length;
    out.nClusters = G;
    if (G < PEARSON_CLUSTER_MIN) {
      out.ciReason = 'too-few-clusters';
      return out;
    }
    var B = opts && opts.B != null ? opts.B : 2000,
      seed = opts && opts.seed != null ? opts.seed : 1;
    if (!(Math.floor(B) === B && B >= PEARSON_DRAWS_MIN)) {
      out.B = B;
      out.ciReason = 'too-few-draws';
      return out;
    }
    var rnd = seededRng(seed),
      rs = [];
    for (var b = 0; b < B; b++) {
      var t = [0, 0, 0, 0, 0, 0];
      for (i = 0; i < G; i++) {
        var pick = cl[Math.floor(rnd() * G)];
        for (var q = 0; q < 6; q++) t[q] += pick[q];
      }
      var sxx = t[3] - (t[1] * t[1]) / t[0],
        syy = t[4] - (t[2] * t[2]) / t[0],
        sxy = t[5] - (t[1] * t[2]) / t[0];
      if (sxx > 0 && syy > 0) rs.push(sxy / Math.sqrt(sxx * syy));
    }
    out.B = B;
    out.seed = seed;
    if (rs.length < 0.9 * B) {
      out.ciReason = 'degenerate-resamples';
      return out;
    }
    rs.sort(function (p, q2) {
      return p - q2;
    });
    var at = function (f) {
      var pos = f * (rs.length - 1),
        l = Math.floor(pos),
        h = Math.min(rs.length - 1, l + 1);
      return rs[l] + (rs[h] - rs[l]) * (pos - l);
    };
    out.lo = Math.max(-1, at(0.025));
    out.hi = Math.min(1, at(0.975));
    return out;
  }
  // Partial correlation r(x,y | z) from the three pairwise r's.
  function partialCorr(rxy, rxz, ryz) {
    var d = Math.sqrt((1 - rxz * rxz) * (1 - ryz * ryz));
    return d > 0 ? (rxy - rxz * ryz) / d : null;
  }

  /* ══ SIMPLE OLS — odi-bias-analysis.js / hrv-confound-analysis.js ══════════════ */
  /* One value throughout? Asked of the VALUES, never of a sum of squares: the mean of equal numbers
     can round one ulp off them, and a 1e-31 spread passes a truthiness test. */
  function allSame(v) {
    for (var i = 1; i < v.length; i++) if (v[i] !== v[0]) return false;
    return true;
  }
  /* A figure for a caption. An absent one prints the dash (§∅): `null.toFixed` throws, and
     `(100 * null).toFixed(0)` prints a confident "0". */
  function showFixed(v, digits, suffix) {
    return v == null || !isFinite(v) ? '—' : v.toFixed(digits) + (suffix || '');
  }
  // Slope/intercept/r² of y on x. The two pages' copies are algebraically identical;
  // this is the single canonical form.
  function ols(xs, ys) {
    var n = xs.length;
    if (n < 2) return null;
    var mx = mean(xs),
      my = mean(ys),
      sxx = 0,
      sxy = 0,
      syy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx,
        dy = ys[i] - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    if (!sxx || allSame(xs)) return null;
    var slope = sxy / sxx;
    // §∅ — a response that never varies leaves nothing to explain: r² is undefined, not 0.
    return { slope: slope, intercept: my - slope * mx, r2: syy && !allSame(ys) ? (sxy * sxy) / (sxx * syy) : null, n: n };
  }

  /* ══ MULTIPLE OLS WITH INFERENCE — hrv-confound-analysis.js ════════════════════ */
  function invMat(A) {
    // Gauss-Jordan inverse of n×n
    var n = A.length,
      M = A.map(function (row, i) {
        var aug = row.slice();
        for (var j = 0; j < n; j++) aug.push(i === j ? 1 : 0);
        return aug;
      });
    for (var col = 0; col < n; col++) {
      var piv = col;
      for (var r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-12) return null;
      var tmp = M[col];
      M[col] = M[piv];
      M[piv] = tmp;
      var d = M[col][col];
      for (var j = 0; j < 2 * n; j++) M[col][j] /= d;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === col) continue;
        var f = M[r2][col];
        for (var j2 = 0; j2 < 2 * n; j2++) M[r2][j2] -= f * M[col][j2];
      }
    }
    return M.map(function (row) {
      return row.slice(n);
    });
  }

  /* ══ STUDENT t — the reference curve of a fit with few degrees of freedom ═══════
     The normal curve is the limit for many degrees of freedom. At 2 degrees a 5 % test read
     off it fires in 19 % of fits with no effect (board #19474). `tP` and `tCrit` take any
     positive df, whole or not, because the by-cluster interval below has a fractional one. */
  function lnGamma(x) {
    // Lanczos, g = 7, 9 terms
    var c = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
    ];
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
    x -= 1;
    var s = c[0],
      t = x + 7.5;
    for (var i = 1; i < 9; i++) s += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(s);
  }
  // Regularised incomplete beta I_x(a, b): the continued fraction, by the modified Lentz rule.
  function betaI(x, a, b) {
    if (!(x > 0)) return 0;
    if (x >= 1) return 1;
    if (x > (a + 1) / (a + b + 2)) return 1 - betaI(1 - x, b, a);
    var front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
    var tiny = 1e-300,
      c = 1,
      d = 1 - ((a + b) * x) / (a + 1);
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    var h = d;
    for (var m = 1; m <= 400; m++) {
      var m2 = 2 * m,
        aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
      d = 1 + aa * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      var del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-14) break;
    }
    return front * h;
  }
  /* Two-sided p of a t statistic. §∅ — no degrees of freedom is no curve: null, never the
     normal one as a default. */
  function tP(t, df) {
    if (t == null || !isFinite(t) || !(df > 0) || !isFinite(df)) return null;
    return betaI(df / (df + t * t), df / 2, 0.5);
  }
  // The |t| that a two-sided test at `alpha` (default 0.05) needs. Bisection on tP.
  function tCrit(df, alpha) {
    if (!(df > 0) || !isFinite(df)) return null;
    var al = alpha == null ? 0.05 : alpha,
      lo = 0,
      hi = 2;
    if (!(al > 0 && al < 1)) return null;
    while (tP(hi, df) > al) {
      lo = hi;
      hi *= 2;
      if (hi > 1e300) return null;
    }
    for (var k = 0; k < 200 && hi - lo > 1e-13 * hi; k++) {
      var mid = 0.5 * (lo + hi);
      if (tP(mid, df) > al) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  /* ══ STANDARD ERROR BY CLUSTER — rows of one patient are not independent ═══════
     The rows of a study page are nights and its unit is the patient. A fit that counts nights
     gives a "95 % CI" that holds the truth in about half of the cohorts (board #19410). This is
     the sandwich by cluster (Liang & Zeger 1986, Biometrika 73:13) with the CR2 adjustment and
     the Satterthwaite degrees of freedom of Bell & McCaffrey (2002, Survey Methodology 28:169),
     under an independence working model. Each cluster costs one p×p eigen-problem, whatever
     its row count: X'(I − H)^(−1/2) = (I − X'X·B)^(−1/2) X'. */
  function symEig(S) {
    // cyclic Jacobi on a small symmetric matrix → { vals, vecs } with vecs[i][k] = component i of vector k
    var p = S.length,
      A = S.map(function (r) {
        return r.slice();
      }),
      V = [],
      i,
      j,
      k;
    for (i = 0; i < p; i++) {
      V.push(new Array(p).fill(0));
      V[i][i] = 1;
    }
    for (var sweep = 0; sweep < 60; sweep++) {
      var off = 0,
        diag = 0;
      for (i = 0; i < p; i++) {
        diag += A[i][i] * A[i][i];
        for (j = i + 1; j < p; j++) off += A[i][j] * A[i][j];
      }
      if (off <= 1e-30 * diag || off === 0) break;
      for (i = 0; i < p - 1; i++) {
        for (j = i + 1; j < p; j++) {
          if (A[i][j] === 0) continue;
          var theta = (A[j][j] - A[i][i]) / (2 * A[i][j]),
            tt = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)),
            cs = 1 / Math.sqrt(tt * tt + 1),
            sn = tt * cs;
          for (k = 0; k < p; k++) {
            var aki = A[k][i],
              akj = A[k][j];
            A[k][i] = cs * aki - sn * akj;
            A[k][j] = sn * aki + cs * akj;
          }
          for (k = 0; k < p; k++) {
            var aik = A[i][k],
              ajk = A[j][k];
            A[i][k] = cs * aik - sn * ajk;
            A[j][k] = sn * aik + cs * ajk;
          }
          for (k = 0; k < p; k++) {
            var vki = V[k][i],
              vkj = V[k][j];
            V[k][i] = cs * vki - sn * vkj;
            V[k][j] = sn * vki + cs * vkj;
          }
        }
      }
    }
    var vals = [];
    for (i = 0; i < p; i++) vals.push(A[i][i]);
    return { vals: vals, vecs: V };
  }
  function eigCompose(e, f) {
    // V · diag(f(λ)) · V'
    var p = e.vals.length,
      out = [],
      i,
      j,
      k;
    for (i = 0; i < p; i++) out.push(new Array(p).fill(0));
    for (k = 0; k < p; k++) {
      var fk = f(e.vals[k]);
      if (!fk) continue;
      for (i = 0; i < p; i++) for (j = 0; j < p; j++) out[i][j] += e.vecs[i][k] * fk * e.vecs[j][k];
    }
    return out;
  }
  function matMul(A, B) {
    var n = A.length,
      m = B[0].length,
      q = B.length,
      out = [];
    for (var i = 0; i < n; i++) {
      var row = new Array(m).fill(0);
      for (var k = 0; k < q; k++) {
        var aik = A[i][k];
        if (aik) for (var j = 0; j < m; j++) row[j] += aik * B[k][j];
      }
      out.push(row);
    }
    return out;
  }
  function matVec(A, v) {
    return A.map(function (row) {
      var s = 0;
      for (var j = 0; j < v.length; j++) s += row[j] * v[j];
      return s;
    });
  }
  /* → { se[], df[], why[], nClusters } or { reason }. `B` is (X'X)⁻¹. A cluster id is any value a Map
     can key; a null id is refused, since a row of no patient belongs to no cluster (§∅).
     §∅ — `tr1` is the mean of the variance estimate under the working model, in units of σ², and CR2
     makes it equal to B[a][a]. A cluster that fixes a direction of the fit by itself leaves a residual
     of zero there, so the estimate loses that part. What stays is too small, or it is rounding only.
     A term that lies along such a direction has no estimate without that cluster, so it has no SE and `why`
     names it. `alone` is the largest share of the variance of a term along one such direction. The share
     alone does not decide: a marker of one patient with 600 of 606 nights loses 0.0099 only, and the spread
     between patients is unknown all the same. Rounding gives a share below 1e-21 on centred columns, and
     200,000 nights of one patient still give 3e-5, so the limit is 1e-12.
     A column 1e3 or more from zero can blur the eigenvalue of 1, and `alone` then reads 0. The range of the
     df below refuses those terms: 0 of 15,000 made-up fits at 1e3 to 1e7 gave one a test.
     The df is (Σλ)²/Σλ² over at most one weight λ ≥ 0 for each cluster, so it is from 1 to the number of
     clusters. `tr2` is a difference of large sums, and a column far from zero can lose all its digits
     there. A df out of that range is thus rounding, and the term has no test. A caller centres its
     columns: a rounding error that stays in the range is not visible here. */
  function clusterSE(y, Xrows, beta, B, ids) {
    var n = Xrows.length,
      p = beta.length,
      a,
      b2,
      i;
    if (!ids || ids.length !== n) return { reason: 'cluster-ids-mismatch' };
    var groups = new Map();
    for (i = 0; i < n; i++) {
      if (clusterIdAbsent(ids[i])) return { reason: 'cluster-id-absent' };
      var g = groups.get(ids[i]);
      if (!g) {
        g = [];
        groups.set(ids[i], g);
      }
      g.push(i);
    }
    var G = groups.size;
    if (G <= p + 1) return { reason: 'too-few-clusters', nClusters: G };
    var eB = symEig(B);
    for (a = 0; a < p; a++) if (!(eB.vals[a] > 0)) return { reason: 'singular-design', nClusters: G };
    var Bh = eigCompose(eB, Math.sqrt),
      Bmh = eigCompose(eB, function (l) {
        return 1 / Math.sqrt(l);
      });
    var W = [],
      Wt = [],
      sd = new Array(p).fill(0),
      sd2 = new Array(p).fill(0),
      sdq = new Array(p).fill(0),
      alone = new Array(p).fill(0);
    for (a = 0; a < p; a++) {
      W.push(new Array(p).fill(0));
      var wa = [];
      for (b2 = 0; b2 < p; b2++) wa.push(new Array(p).fill(0));
      Wt.push(wa);
    }
    groups.forEach(function (rows) {
      var M = [],
        s = new Array(p).fill(0),
        r,
        c,
        k;
      for (r = 0; r < p; r++) M.push(new Array(p).fill(0));
      for (k = 0; k < rows.length; k++) {
        var x = Xrows[rows[k]],
          e = y[rows[k]];
        for (r = 0; r < p; r++) e -= beta[r] * x[r];
        for (r = 0; r < p; r++) {
          s[r] += x[r] * e;
          for (c = 0; c < p; c++) M[r][c] += x[r] * x[c];
        }
      }
      // S = B^½ M B^½ has its eigenvalues in [0, 1]; one at 1 is a cluster that fixes a direction
      // of the fit by itself, and that direction takes the pseudo-inverse.
      var eS = symEig(matMul(matMul(Bh, M), Bh));
      for (k = 0; k < p; k++) {
        if (1 - eS.vals[k] > 1e-10) continue;
        for (c = 0; c < p; c++) {
          var along = 0;
          for (r = 0; r < p; r++) along += Bh[r][c] * eS.vecs[r][k];
          alone[c] = Math.max(alone[c], (along * along) / B[c][c]);
        }
      }
      var F = eigCompose(eS, function (l) {
          return 1 - l > 1e-10 ? 1 / Math.sqrt(1 - l) : 0;
        }),
        F2 = eigCompose(eS, function (l) {
          return 1 - l > 1e-10 ? 1 / (1 - l) : 0;
        });
      var T = matMul(matMul(Bmh, F), Bh),
        T2 = matMul(matMul(Bmh, F2), Bh);
      var u = matVec(T, s);
      for (r = 0; r < p; r++) for (c = 0; c < p; c++) W[r][c] += u[r] * u[c];
      for (var term = 0; term < p; term++) {
        var bc = new Array(p);
        for (r = 0; r < p; r++) bc[r] = B[r][term];
        var m = matVec(M, bc),
          uw = matVec(T, m),
          t2m = matVec(T2, m),
          d = 0,
          q = 0,
          Buw = matVec(B, uw);
        for (r = 0; r < p; r++) {
          d += bc[r] * t2m[r];
          q += uw[r] * Buw[r];
        }
        sd[term] += d;
        sd2[term] += d * d;
        sdq[term] += d * q;
        var wt = Wt[term];
        for (r = 0; r < p; r++) for (c = 0; c < p; c++) wt[r][c] += uw[r] * uw[c];
      }
    });
    var V = matMul(matMul(B, W), B),
      se = [],
      df = [],
      why = [];
    for (a = 0; a < p; a++) {
      var BW = matMul(B, Wt[a]),
        tr1 = sd[a],
        trSq = 0;
      for (i = 0; i < p; i++) {
        tr1 -= BW[i][i];
        for (b2 = 0; b2 < p; b2++) trSq += BW[i][b2] * BW[b2][i];
      }
      var tr2 = sd2[a] - 2 * sdq[a] + trSq;
      if (alone[a] > 1e-12) {
        se.push(null);
        df.push(null);
        why.push('one-cluster-term');
        continue;
      }
      var dfa = (tr1 * tr1) / tr2;
      if (!(dfa >= 1 - 1e-6 && dfa <= G + 1e-6)) {
        se.push(null);
        df.push(null);
        why.push('term-df-out-of-range');
        continue;
      }
      why.push(null);
      se.push(V[a][a] >= 0 ? Math.sqrt(V[a][a]) : null);
      df.push(dfa);
    }
    return { se: se, df: df, why: why, nClusters: G };
  }

  /* multiple OLS: y ~ design rows (incl. intercept col). Returns coefficients + inference.
     `opts.clusters` (optional, one id for each row) makes the inference count clusters, not rows:
     se, t, p and ci then come from `clusterSE`, with `dfTerm` and `nClusters` beside them.
     `inferenceReason` is about the whole fit; `termReason` names why each single term has no test. */
  function olsFit(y, Xrows, opts) {
    var n = Xrows.length,
      p = Xrows[0].length;
    if (n <= p + 1) return null;
    var XtX = [],
      Xty = new Array(p).fill(0),
      a,
      b2,
      i;
    for (a = 0; a < p; a++) {
      XtX.push(new Array(p).fill(0));
    }
    for (i = 0; i < n; i++) {
      var xi = Xrows[i],
        yi = y[i];
      for (a = 0; a < p; a++) {
        Xty[a] += xi[a] * yi;
        for (b2 = 0; b2 < p; b2++) XtX[a][b2] += xi[a] * xi[b2];
      }
    }
    var inv = invMat(XtX);
    if (!inv) return null;
    var beta = new Array(p).fill(0);
    for (a = 0; a < p; a++) {
      var s = 0;
      for (b2 = 0; b2 < p; b2++) s += inv[a][b2] * Xty[b2];
      beta[a] = s;
    }
    var my = mean(y),
      ssTot = 0,
      sseR = 0;
    for (i = 0; i < n; i++) {
      var pred = 0,
        xj = Xrows[i];
      for (a = 0; a < p; a++) pred += beta[a] * xj[a];
      var e = y[i] - pred;
      sseR += e * e;
      ssTot += (y[i] - my) * (y[i] - my);
    }
    var df = n - p,
      sigma2 = sseR / df,
      se = [],
      t = [],
      pv = [],
      ci = [];
    /* §∅ — an exact fit leaves a residual that is only rounding. Its size is a fact about the
       arithmetic, so a t of 1e15 and a p of 0 from it are not a test result. The coefficients stand;
       the inference is null with its reason. The floor is an RMS residual of 1e-10 of the largest
       response, far under the last stored digit of any measured series. */
    var yMax = 0;
    for (i = 0; i < n; i++) yMax = Math.max(yMax, Math.abs(y[i]));
    var exact = Math.sqrt(sseR / n) <= 1e-10 * yMax;
    var clustered = !!(opts && opts.clusters),
      cl = clustered && !exact ? clusterSE(y, Xrows, beta, inv, opts.clusters) : null,
      reason = exact ? 'exact-fit' : cl && cl.reason ? cl.reason : null,
      termReason = [];
    for (a = 0; a < p; a++) {
      var s2 = reason ? null : cl ? cl.se[a] : Math.sqrt(sigma2 * inv[a][a]),
        dfa = reason ? null : cl ? cl.df[a] : df,
        crit = dfa == null ? null : tCrit(dfa);
      // §∅ — no standard error or no reference curve is no test: the coefficient stands alone.
      if (s2 == null || !(s2 > 0) || crit == null) {
        se.push(null);
        t.push(null);
        pv.push(null);
        ci.push(null);
        termReason.push(reason || (cl && cl.why[a]) || 'no-standard-error');
        continue;
      }
      termReason.push(null);
      se.push(s2);
      t.push(beta[a] / s2);
      pv.push(tP(beta[a] / s2, dfa));
      ci.push([beta[a] - crit * s2, beta[a] + crit * s2]);
    }
    var r2 = ssTot && !allSame(y) ? 1 - sseR / ssTot : null; // §∅ — a constant response has no r²
    return {
      beta: beta,
      se: se,
      t: t,
      p: pv,
      ci: ci,
      r2: r2,
      adjR2: r2 == null ? null : 1 - ((1 - r2) * (n - 1)) / df,
      n: n,
      df: df,
      sigma: Math.sqrt(sigma2),
      inferenceReason: reason,
      termReason: termReason,
      seBasis: clustered ? 'cluster' : 'row',
      nClusters: cl && cl.nClusters != null ? cl.nClusters : null,
      dfTerm: cl && cl.df ? cl.df : null
    };
  }
  // ROC from scores where HIGHER score = more suspicious; label = positive class bool.
  function roc(scores, labels) {
    var pairs = scores
      .map(function (s, i) {
        return { s: s, y: labels[i] };
      })
      .sort(function (a, b) {
        return b.s - a.s;
      });
    var P = labels.filter(Boolean).length,
      N = labels.length - P;
    if (!P || !N) return { auc: null, pts: [] };
    var tp = 0,
      fp = 0,
      pts = [{ x: 0, y: 0 }],
      auc = 0,
      prevFpr = 0,
      prevTpr = 0;
    /* DEEP-AUDIT-II §12.4 — tied scores must advance the curve as ONE block.
       Stepping one point at a time drew a staircase through each tie, so the area depended on
       whether positives or negatives happened to be ordered first WITHIN the tied group. `sort` is
       stable, so that is just input order — and the papers layer feeds it from workers, making the
       published AUC run-to-run nondeterministic. It also falsified hrv-confound-analysis.js's own
       order-invariance comment.
       The damage is not subtle: on 4 tied scores with mixed labels, permuting only the tied labels
       moves AUC between 1.0000 ("perfect discrimination") and 0.5556 ("barely above chance"), when
       the true value is 0.7778. NEITHER endpoint was correct.
       Advancing tp/fp across the whole tied block and drawing a single trapezoid over it is the
       diagonal through the tie — exactly the half-credit Mann–Whitney assigns — so `roc().auc` now
       equals `mannWhitneyAUC` identically, which is the gate. */
    var bi = 0;
    while (bi < pairs.length) {
      var bj = bi;
      while (bj < pairs.length && pairs[bj].s === pairs[bi].s) {
        if (pairs[bj].y) tp++;
        else fp++;
        bj++;
      }
      var tpr = tp / P,
        fpr = fp / N;
      auc += ((fpr - prevFpr) * (tpr + prevTpr)) / 2;
      pts.push({ x: fpr, y: tpr });
      prevFpr = fpr;
      prevTpr = tpr;
      bi = bj;
    }
    return { auc: auc, pts: pts };
  }

  /* ══ CHANGE-POINT + AUC — treatment-response-analysis.js ═══════════════════════ */
  // Single change-point: minimise within-segment SSE; k = first index of RIGHT segment.
  // requires ≥2 points each side. returns { k, r2, meanL, meanR } or null.
  function bestSplit(x) {
    var m = x.length;
    if (m < 4) return null;
    var total = sse(x),
      best = null;
    for (var k = 2; k <= m - 2; k++) {
      var L = x.slice(0, k),
        R = x.slice(k);
      var s = sse(L) + sse(R);
      if (!best || s < best.s) best = { k: k, s: s, meanL: mean(L), meanR: mean(R) };
    }
    if (!best) return null;
    /* ∅ A series with NO variance has no change point to find. The loop still returns its first
       legal k, and `total === 0` used to publish `r2: 0` beside it: a located change point with a
       measured fit of zero, over a series that never changed. There is nothing to locate, so this
       refuses (CLAUDE.md ∅ — a discontinuity refuses). A real change still has `total > 0`. */
    if (!(total > 0)) return null;
    best.r2 = Math.max(0, 1 - best.s / total);
    return best;
  }
  // Mann–Whitney AUC of pos vs neg.
  function mannWhitneyAUC(pos, neg) {
    if (!pos.length || !neg.length) return null;
    var c = 0;
    for (var i = 0; i < pos.length; i++)
      for (var j = 0; j < neg.length; j++) {
        if (pos[i] > neg[j]) c++;
        else if (pos[i] === neg[j]) c += 0.5;
      }
    return c / (pos.length * neg.length);
  }

  /* ══ RESUMABLE WORK QUEUE — the four pages that checkpoint a patient loop ═════════════
     A checkpoint used to store the dispatch cursor alone. The items that a lane still held at the
     save sat below the cursor with no result, and a resume started above them, so it lost up to one
     patient for each lane and named none. The queue keeps the dispatched items that have no result
     (`open`), and a resume takes those first. */
  function workQueue(total, saved) {
    var cursor = saved ? saved.cursor : 0,
      open = saved ? saved.open.slice() : [],
      redo = open.slice();
    return {
      // the next item index, or null when no work is left
      take: function () {
        if (redo.length) return redo.shift();
        if (cursor >= total) return null;
        open.push(cursor);
        return cursor++;
      },
      // call it in the same synchronous step that stores the item's result
      done: function (i) {
        var at = open.indexOf(i);
        if (at < 0) throw new Error('workQueue: item ' + i + ' is not open');
        open.splice(at, 1);
      },
      nDone: function () {
        return cursor - open.length;
      },
      state: function () {
        return { total: total, cursor: cursor, open: open.slice() };
      }
    };
  }
  // Items that a saved state still owes; null when the state cannot say (no `open` list, a bad count).
  function workLeft(saved) {
    if (!saved || !Array.isArray(saved.open)) return null;
    var whole = Number.isInteger(saved.total) && Number.isInteger(saved.cursor);
    if (!whole || saved.cursor < 0 || saved.cursor > saved.total) return null;
    return saved.total - saved.cursor + saved.open.length;
  }

  var AnalysisStats = {
    // helpers
    mean: mean,
    variance: variance,
    sd: sd,
    median: median,
    sse: sse,
    // reliability
    iccOneWay: iccOneWay,
    spearmanBrown: spearmanBrown,
    minOccForReliability: minOccForReliability,
    // reference-free agreement
    threeCorneredHat: threeCorneredHat,
    hatContributions: hatContributions,
    tchSigmas: tchSigmas,
    tchSigmasFused: tchSigmasFused,
    /* PAT classic-vs-fused (2026-09-26): the confidence-weighted statistics, exported so the planted
       known-answer test can EXECUTE them. They live here rather than in `pat-feasibility-worker.js` for
       the same reason `pat-align.js` was extracted from that worker — a worker's top-level function can
       only be source-scanned by the suite, so a mechanism kept there cannot carry its own plant. */
    weightedMedian: weightedMedian,
    weightedQuantile: weightedQuantile,
    legWeights: legWeights,
    fusedLeg: fusedLeg,
    tchBlockBootstrapCI: tchBlockBootstrapCI,
    patHatSolve: _patSolve,
    patHatBootstrapCI: patHatBootstrapCI,
    patHatCornerStatus: patHatCornerStatus,
    patDifferencedHat: patDifferencedHat,
    nCornerHat: nCornerHat,
    nCornerPairVar: nCornerPairVar,
    patHatContributions: patHatContributions,
    patHatContributionsFromVars: patHatContributionsFromVars,
    parseDerivedHr: parseDerivedHr,
    confidenceSeries: confidenceSeries,
    tchSigmasPairwise: tchSigmasPairwise,
    tchSigmasPairwiseFromVars: tchSigmasPairwiseFromVars,
    tchRhoCrit: tchRhoCrit,
    blandAltman: blandAltman,
    pearson: pearson,
    pearsonOrNull: pearsonOrNull,
    h10FailureClass: h10FailureClass,
    // correlation decomposition
    pearsonCI: pearsonCI,
    pearsonClusterCI: pearsonClusterCI,
    PEARSON_CLUSTER_MIN: PEARSON_CLUSTER_MIN,
    PEARSON_DRAWS_MIN: PEARSON_DRAWS_MIN,
    clusterIdAbsent: clusterIdAbsent,
    seededRng: seededRng,
    partialCorr: partialCorr,
    // regression
    ols: ols,
    showFixed: showFixed,
    olsFit: olsFit,
    tP: tP,
    tCrit: tCrit,
    invMat: invMat,
    roc: roc,
    // change-point
    bestSplit: bestSplit,
    mannWhitneyAUC: mannWhitneyAUC,
    // resumable cohort loops
    workQueue: workQueue,
    workLeft: workLeft
  };

  root.AnalysisStats = AnalysisStats;
  if (typeof module !== 'undefined' && module.exports) module.exports = AnalysisStats;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
