/*
 * event-coupling.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE cross-node event-coupling primitive (CPAP-REAL-CORPUS-2026-07-11-BRIEF §P5, §M1).
 *
 * Question it answers: "do node A's events PRECEDE node B's events, or do the two streams
 * merely co-occur because both are frequent?" — e.g. CPAP apnea × OxyDex desaturation,
 * ECGDex arrhythmia × desat, GlucoDex excursion × anything.
 *
 * ── Why a chance baseline is MANDATORY (§M1) ────────────────────────────────────────────
 * Two frequent event streams co-occur BY CONSTRUCTION. A raw co-occurrence rate is therefore not
 * evidence of anything: on the real corpus the dominant class's raw co-occurrence looks like a
 * finding and is not one. That lesson stands — but note that §M1's *positive* result (a rare class
 * at ×3.3–10) was itself an ARTIFACT of a broken null and is RETRACTED. A chance baseline only
 * protects you if the baseline is right; three separate defects below each fooled it in turn.
 *
 * ── What the last run on real nights can say: NOT that nothing couples ───────────────────────────
 * The run of 2026-07-12 used the corrected test (wrapping null + coverage + power), and it found no
 * event class above chance. THE CLOCKS OF THAT RUN WERE NOT ALIGNED.
 * `CROSS-DEVICE-CLOCK-SKEW-2026-07-29` later found a large offset between the CPAP and the other
 * devices, and such an offset hides a true link. No result on aligned stamps is on record
 * (2026-12-26), so the question is open. `tools/cpap-oxy-couple.mjs` applies the measured shift.
 *
 * ── The null: CIRCULAR time-shift surrogates ────────────────────────────────────────────
 * Displace every A event by ±5–15 min and re-measure. This preserves both streams' marginal
 * rates and their within-stream structure, destroying ONLY the A↔B alignment — so it isolates
 * true coupling rather than shared burden.
 *
 * The shift MUST WRAP (circularly, within the recording span). A plain additive shift lets
 * A events fall off the end of the recording, where no B can ever match them; that DEFLATES
 * chancePct and therefore INFLATES lift — i.e. it manufactures couplings in exactly the
 * direction a careless reader wants to believe. `tools/cpap-oxy-couple.mjs`'s prototype
 * shifted without wrapping; this module does not.
 *
 * ⚠️ RESONANCE CAVEAT. Circular surrogates degrade when stream B is near-PERIODIC and a shift
 * is commensurate with its period (shift ≡ 0 mod period re-aligns the same phase, so the null
 * reproduces the observed rate and lift collapses toward 1 — a false NEGATIVE). Default shifts
 * are deliberately NOT all multiples of one another. If B is periodic by nature, pass
 * `nullShifts` that are incommensurate with its period.
 *
 * ⚠️⚠️ COVERAGE CAVEAT — the one that actually bit. AN ABSENT READING IS NOT A MISS.
 * An event stream has an OBSERVATION WINDOW. B's device was on for part of the night, not all of
 * it. If an A-event happens while B is NOT RECORDING, "no B nearby" says nothing about coupling —
 * it says B was switched off. The suite already holds this principle one level down (DEEP-AUDIT
 * §17–21: *an absent reading is not a score of zero*); this is the same error one level up.
 *
 * Left uncorrected it does not merely add noise — it BIASES, and in the direction that looks like
 * a finding. An A-event outside B's recording is a FORCED miss at shift 0, yet the circular shuffle
 * can carry it BACK INTO the recording, where it CAN hit. So chance rises above observed and lift
 * lands BELOW 1 — manufactured ANTI-coupling. On the real corpus **30% of apneas fell outside the
 * oximeter's recording window**, and the primitive duly reported lift ×0.72 with a "×0.0 longest-
 * duration bucket" that read as a striking physiological finding. It was an artifact. Supplying
 * coverage moves the same data to **×1.04 — exactly chance** (`CPAP-REAL-CORPUS-FOLLOWUPS` §2).
 *
 * So: an A-event counts ONLY if its WHOLE window [t+lo, t+hi] lies inside a coverage span, and its
 * surrogate wraps inside that SAME span — observed and null measured on identical footing. Events
 * outside are reported as `excluded`, never as misses. Omit `coverage` and you get the old
 * behaviour plus `coverageAssumed: true`, so nobody receives the broken answer silently.
 *
 * ⚠️ SATURATION CAVEAT — and why every measurement reports `maxLift`. If the window is wide
 * relative to B's mean inter-event interval, then EVERY A event finds a B by chance alone, the
 * null rate approaches 100%, and lift is driven toward 1.0 BY ARITHMETIC — even when the
 * coupling is perfect. A lift of ~1.0 is therefore ambiguous on its own: it means either "no
 * coupling" or "this window is too wide to resolve one", and those must never be conflated.
 * The bound is exact, so we publish it rather than leave it implicit:
 *
 *     maxLift = 100 / chancePct        // the largest lift this window COULD return
 *
 * At chancePct = 90%, maxLift = 1.11 — the window cannot demonstrate a coupling however real it
 * is. `saturated` (maxLift < 1.5) flags such a window as UNINFORMATIVE, not as a negative result.
 * Read a lift of 1.0 as evidence of absence ONLY on an unsaturated window.
 *
 * ⚠️⚠️ SHARED-MODULATION CAVEAT — the FIFTH, and the one this null cannot see at all. The four
 * above are properties of the shift (wrap), the observation (coverage), the window (saturation) and
 * B's periodicity (resonance). This one is a property of the WORLD: two INDEPENDENT streams whose
 * RATES are both modulated by one shared process at a scale FINER than the shifts are reported as
 * coupled, because the shift carries A's events out of the bouts B's events sit in and the null hit
 * rate drops. The surrogates preserve each stream's marginal rate but not the shared modulation, so
 * there is no shift that destroys the alignment without also destroying the thing being tested.
 *
 * MEASURED, not argued (`docs/COUPLING-BOUT-FPR-2026-09-20.md`, 400 SHHS1 records, Integrator
 * config, bands registered before the run): the false-positive rate is a CURVE in the scale of the
 * shared feature — 87.6 % at 90 s · 57.7 % at 3 min · 30.0 % at the 5-min bout scale · 13 % at
 * 10 min · 4.4 % with no shared modulation. Real OSA event streams are bouted (median Fano factor
 * of 10-min counts 3.73 against Poisson's 1, 390 records), so this is not a hypothetical regime.
 *
 * WHAT IT MEANS FOR A VERDICT. `real: true` at this window does not distinguish "A drives B" from
 * "A and B share a rate process finer than ±5–17 min". For the Integrator's desat ⟷ HR-surge pair
 * that distinction is mostly moot — both are driven by the same apneas, and that IS a coupling —
 * but for any pair whose only link is a shared bout process (position, REM), a significant lift is
 * the inherited kind about 30 % of the time. A consumer owes itself the SCALE STATEMENT, not a
 * flag: a per-record diagnostic was measured and REJECTED (fano10 / rateLift AUC ≤ 0.76 against a
 * pre-registered 0.8), because the vulnerability is roughly uniform over nights and a flag ranking
 * them would tell a reader that THIS night is safe when the next one at the same statistic is not.
 * The p-value is untouched; what changes is what a significant one licenses you to say.
 *
 * ⚠️ GROUPED-EVENTS CAVEAT — the SIXTH, a limit of the shift SET. The set of `shiftsForAlpha` holds 80
 * shifts, all between 5 and 17 minutes. When both streams come in groups, near shifts give near
 * counts, so the 80 surrogates are worth fewer than 80 and p is too small. No shared process is
 * necessary for this: the two streams can be independent. Measured on made-up series (40 events
 * against 10 or 30 per hour in 8 h, the Integrator window, 2,000 runs for each case): groups of 8
 * gave p < 0.05 in 11.6 % of the runs, single events in 3.6 % to 3.7 %; the nominal value is 5 %.
 * Shifts over the full 8 h repaired groups of 8, but gave 8.0 % for groups of 40 minutes and found
 * fewer true links in 3 h. The set thus stays as it is until a better one is measured.
 *
 * ⚠️ SHORT-PIECE CAVEAT — and why every measurement reports `nullRealigned`. Each surrogate wraps inside
 * its own piece of the coverage. In a short piece a shift of 5 to 17 minutes can wrap to near ZERO, and
 * that copy scores like the real order: a true link then gets a high p. This makes no false link, it
 * hides a true one. `nullRealigned` counts the shifts that put more than half of the events back within
 * one window width of their real time. With m shifts, a real link cannot be sure to get below
 * (1 + nullRealigned) / (1 + m). When that is not below alpha, a high p is NOT evidence of no link.
 * A low p stays good, because these copies can only make p larger.
 *
 * ── Duration stratification — useful, but NOT a proof on its own ─────────────────────────
 * A long event ought to couple if the coupling is real, so stratifying A by duration is a genuine
 * check. ⚠️ But the parent brief over-read it: the longest bucket came back ×0.0 and was called
 * "provably no signal". With ~48 events and a ~5% chance rate you expect ~2.7 hits, so ZERO is an
 * ordinary outcome (p ≈ 7%), not a proof. A stratum is only informative when `underpowered` is
 * false — small buckets are exactly where a ×0.0 is most tempting and least meaningful.
 *
 * ── Contract ────────────────────────────────────────────────────────────────────────────
 *   coupling(eventsA, eventsB, opts) → {
 *     n, hits, expectedHits, underpowered, excluded, coverageMs, coverageAssumed,
 *     observedPct, chancePct, lift, maxLift, saturated, nullPcts, spanMs, window,
 *     nullRealigned, coverageRefused, windowSweep[], strata[]
 *   }
 *
 *   eventsA / eventsB : [{ tMs, … }]  — floating wall-clock ms (CLAUDE.md §🔒). Extra fields
 *                                       (e.g. durSec) ride along and are used by stratifyBy.
 *   opts.window       : [loMs, hiMs]  — a "hit" = some B lands in [tA+lo, tA+hi]. Default [0, 60s].
 *   opts.nullShifts   : [ms, …]       — surrogate displacements. Default ±5–15 min, incommensurate.
 *   opts.seams        : [tMs, …] — clock seams inside the coverage (EVX-1, Shrike 341 A2). Each one splits
 *                                      the span it falls in, so no hit window spans a seam. Omit it and
 *                                      `seams` reads null (unknown), never 0.
 *   opts.coverage     : [[t0,t1], …] — ⚠️ THE SPANS IN WHICH **B WAS OBSERVING**. Pass this whenever
 *                                      you know it. See the coverage caveat below — omitting it is
 *                                      what made the primitive report ANTI-coupling on real data.
 *   opts.span         : [t0Ms, t1Ms]  — the recording extent the circular wrap runs over.
 *                                       Omitted → derived from the union of both streams' extents
 *                                       and reported back as `spanMs` (derivation is a real
 *                                       methodological choice; it is surfaced, never hidden).
 *   opts.windowSweep  : [[lo,hi], …]  — extra windows to re-run. Default 0–30 s / 0–60 s / 0–120 s.
 *   opts.stratifyBy   : 'durSec'      — numeric field on eventsA to bucket by. Default: no strata.
 *   opts.strataEdges  : [e1, e2, …]   — bucket boundaries. Omitted → quartiles of the field.
 *
 * ⚠️ POWER CAVEAT — and why every measurement reports `expectedHits`. A lift of ×0.0 sounds decisive
 * and is usually just SMALL. With n=48 events and a 5.6% chance rate you expect ~2.7 hits, so seeing
 * ZERO has probability e^-2.7 ≈ 7% — unremarkable. The real corpus produced exactly that, and the
 * parent brief read the ×0.0 longest-duration bucket as "provably no signal". It was not proof; it
 * was an underpowered bucket. `underpowered` (expectedHits < 3) marks a measurement whose LOW lift
 * carries no information. Absence of evidence is not evidence of absence — read `lift` only when
 * `underpowered` and `saturated` are both false.
 *
 * `lift` = observedPct / chancePct. Honest edges: chance 0 & observed 0 → NaN ("no information",
 * NOT 1.0); chance 0 & observed > 0 → Infinity. Never fabricated, per the suite's never-invent rule.
 *
 * Standalone spine module — NOT in dex-coload.js (wiring it there would re-bundle all 8 apps to
 * carry code most of them do not use); it rides the nodes that actually consume it. The INTEGRATOR
 * now does, twice: `apneaCoupling` (integrator-dsp.js, the desat<->surge coupling verdict) and the
 * apnea chance-null, which scores circular-shift surrogates through the published matching and
 * takes its shift set from `shiftsForAlpha` below (DEEP-AUDIT-VI-FOLLOWUPS §4.2). So it IS inlined
 * into Integrator.html — this line used to say "no app consumes it yet", which stopped being true
 * when the Integrator picked it up and was still being read as current.
 * Dual-realm.   Self-test:  node event-coupling.js --selftest
 * ═══════════════════════════════════════════════════════════════════════════════════════ */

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
(function (root) {
  'use strict';

  var DEFAULT_WINDOW = [0, 60000];
  // ±5–15 min, but deliberately NOT round (see the resonance caveat above). Whole-MINUTE
  // shifts are a trap: they are all multiples of 60 s, so against any stream B with a round
  // periodicity (60 s, 30 s, 120 s — not exotic at all) every surrogate re-lands A on the SAME
  // phase, the null reproduces the observed rate, and lift collapses to ~1 — a FALSE NEGATIVE.
  // These offsets are second-level and share no common factor with 30/60/120 s, so no round
  // periodicity in B can re-phase them.  (Caught by this module's own gate: a 60 s-periodic B
  // scored a planted, perfect coupling at lift 1.006 under whole-minute shifts.)
  var DEFAULT_SHIFTS = [-887000, -809000, -663000, -461000, -317000, 317000, 461000, 663000, 809000, 887000];
  var DEFAULT_SWEEP = [
    [0, 30000],
    [0, 60000],
    [0, 120000]
  ];

  function _finiteTs(events) {
    var out = [];
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (e && e.tMs != null && isFinite(e.tMs)) out.push(e);
    }
    return out;
  }

  function _quantile(sorted, p) {
    if (!sorted.length) return NaN;
    var idx = (sorted.length - 1) * p,
      lo = Math.floor(idx),
      hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  /* Sorted-B + binary search: the first B at or after t. O(|A|·log|B|) per surrogate. */
  function _lowerBound(sortedB, t) {
    var lo = 0,
      hi = sortedB.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (sortedB[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /* Fraction of A events (already shifted) with some B in [tA+lo, tA+hi]. */
  function _hitRate(shiftedA, sortedB, lo, hi) {
    var hits = 0;
    for (var i = 0; i < shiftedA.length; i++) {
      var t = shiftedA[i];
      var j = _lowerBound(sortedB, t + lo);
      if (j < sortedB.length && sortedB[j] <= t + hi) hits++;
    }
    return { hits: hits, pct: shiftedA.length ? (hits / shiftedA.length) * 100 : NaN };
  }

  /* Circular displacement within [s0, s1). This is the whole point — see the header. */
  function _wrap(tMs, shift, s0, width) {
    if (!(width > 0)) return tMs + shift; // degenerate span → cannot wrap
    var d = (tMs - s0 + shift) % width;
    if (d < 0) d += width;
    return s0 + d;
  }

  function _lift(observedPct, chancePct) {
    if (!isFinite(observedPct) || !isFinite(chancePct)) return NaN;
    if (chancePct === 0) return observedPct === 0 ? NaN : Infinity; // never coerce to 1.0
    return observedPct / chancePct;
  }

  // The largest lift a window COULD return at this chance rate (observed caps at 100%).
  // Publishing it is what stops a saturated window's lift≈1.0 being misread as "no coupling".
  var SATURATION_MAX_LIFT = 1.5;
  // Below ~3 expected hits, a ZERO observation is ordinary (P(0) = e^-3 ≈ 5%), so a low lift says
  // nothing about coupling — only about sample size. This is the POWER floor.
  var MIN_EXPECTED_HITS = 3;
  function _maxLift(chancePct) {
    if (!isFinite(chancePct)) return NaN; // no chance rate → no bound; Infinity would read as "no limit"
    if (chancePct <= 0) return Infinity;
    return 100 / chancePct;
  }

  /* A time that somebody measured. Global `isFinite(null)` is TRUE, so a null bound read as the year 1970. */
  function _isTime(x) {
    return typeof x === 'number' && isFinite(x);
  }
  function _isSpan(x) {
    return !!x && _isTime(x[0]) && _isTime(x[1]);
  }

  /* ── COVERAGE — where was B actually OBSERVING? ────────────────────────────────────────────
     Merge the caller's coverage spans (sorted, overlaps fused). An A-event outside every span
     is not a MISS; it is UNOBSERVED, and the difference is the whole ballgame (see the header). */
  function _mergeSpans(spans) {
    var s = (spans || [])
      .filter(function (x) {
        return _isSpan(x) && x[1] > x[0];
      })
      .map(function (x) {
        return [x[0], x[1]];
      })
      .sort(function (a, b) {
        return a[0] - b[0];
      });
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var last = out[out.length - 1];
      if (last && s[i][0] <= last[1]) last[1] = Math.max(last[1], s[i][1]);
      else out.push(s[i]);
    }
    return out;
  }

  /* EVX-1 (Shrike 341 A2) · A CLOCK SEAM SPLITS THE SPAN IT FALLS IN. Eligibility tests containment, so
     a window inside one span reads as one continuous stretch of signal. A seam inside the span breaks
     that: the two sides sit on two clocks, and a hit across the jump is arithmetic, not a coupling
     (owner ruling 2026-09-17: a discontinuity refuses). Splitting AFTER the merge matters, because the
     merge fuses two spans that touch and would join the halves again. `n` counts the seams that fell
     strictly inside a span, so a reader sees how many cuts the coverage took. */
  function _splitAtSeams(spans, seams) {
    var out = [],
      n = 0;
    for (var i = 0; i < spans.length; i++) {
      var a = spans[i][0],
        b = spans[i][1];
      var cuts = seams
        .filter(function (x) {
          return x > a && x < b;
        })
        .sort(function (x, y) {
          return x - y;
        });
      n += cuts.length;
      for (var k = 0; k < cuts.length; k++) {
        out.push([a, cuts[k]]);
        a = cuts[k];
      }
      out.push([a, b]);
    }
    return { spans: out, n: n };
  }

  /* An A-event is ELIGIBLE for a given window only if its ENTIRE window [t+lo, t+hi] lies inside a
     span where B was observing — otherwise a "no hit" says nothing about B, only about B's absence.
     Its surrogate must then wrap inside that SAME domain, so the observed rate and the null rate are
     measured on identical footing. That footing is exactly what the un-covered version broke:
     an event past the end of B's recording is a FORCED miss at shift 0, yet a shift can carry it back
     INTO the recording where it CAN hit — so chance > observed, and lift lands BELOW 1. That is
     manufactured ANTI-coupling, and it is what produced the ×0.72 / ×0.0 readings on the real corpus. */
  function _eligible(A, spans, lo, hi) {
    var out = [];
    for (var i = 0; i < A.length; i++) {
      var t = A[i].tMs;
      for (var j = 0; j < spans.length; j++) {
        var d0 = spans[j][0] - lo; // earliest t whose window still starts inside the span
        var d1 = spans[j][1] - hi; // latest   t whose window still ends   inside the span
        var w = d1 - d0;
        if (w <= 0) continue; // span shorter than the window → it can observe nothing
        if (t >= d0 && t <= d1) {
          out.push({ e: A[i], t: t, d0: d0, w: w });
          break;
        }
      }
    }
    return out;
  }

  /* One (window × event-set) measurement against the circular-shift null.
     E = eligible events, each carrying its OWN wrap domain (see _eligible). */
  function _measure(E, sortedB, lo, hi, shifts) {
    if (!E.length) {
      return {
        n: 0,
        hits: 0,
        expectedHits: NaN,
        underpowered: true,
        observedPct: NaN,
        chancePct: NaN,
        lift: NaN,
        maxLift: NaN,
        saturated: false,
        nullPcts: [],
        nullRealigned: NaN,
        pPerm: NaN,
        pFloor: NaN
      };
    }
    var tA = E.map(function (x) {
      return x.t;
    });
    var obs = _hitRate(tA, sortedB, lo, hi);

    var nullPcts = shifts
      .map(function (s) {
        var shifted = E.map(function (x) {
          return _wrap(x.t, s, x.d0, x.w); // wrap INSIDE this event's own observed domain
        });
        return _hitRate(shifted, sortedB, lo, hi).pct;
      })
      .filter(function (p) {
        return isFinite(p);
      });

    var chancePct = nullPcts.length
      ? nullPcts.reduce(function (a, b) {
          return a + b;
        }, 0) / nullPcts.length
      : NaN;

    // Shifts that leave more than half of the events within one window width of their real time (header,
    // SHORT-PIECE CAVEAT). Inside that distance the copy can still hit the B event of the real order.
    var nullRealigned = shifts.filter(function (s) {
      var near = E.filter(function (x) {
        return Math.abs(_wrap(x.t, s, x.d0, x.w) - x.t) <= hi - lo;
      }).length;
      return near * 2 > E.length;
    }).length;

    var maxLift = _maxLift(chancePct);
    // ── POWER. How many hits would CHANCE ALONE have produced? ──────────────────────────────────
    // A lift of ×0.0 sounds decisive and is usually just SMALL. With n=48 and a 5.6% chance rate you
    // expect ~2.7 hits, so observing ZERO has probability e^-2.7 ≈ 7% — unremarkable. The real corpus
    // produced exactly that, and the parent brief read it as "provably no signal". It was not proof;
    // it was an underpowered bucket. Publish the expected count so a zero cannot masquerade as one.
    var expectedHits = isFinite(chancePct) ? (E.length * chancePct) / 100 : NaN;
    return {
      n: E.length,
      hits: obs.hits,
      expectedHits: isFinite(expectedHits) ? +expectedHits.toFixed(2) : NaN,
      // TRUE ⇒ chance alone would rarely have produced a hit here, so a LOW lift (even ×0.0) is
      // NOT evidence of absence — it is evidence of a small sample. Read `lift` only when false.
      // No chance rate at all (an empty shift list) is no power either, so it is TRUE there too.
      underpowered: !(expectedHits >= MIN_EXPECTED_HITS),
      nullRealigned: nullRealigned,
      observedPct: obs.pct,
      chancePct: chancePct,
      lift: _lift(obs.pct, chancePct),
      maxLift: maxLift,
      // TRUE ⇒ this window cannot demonstrate a coupling however real; its lift is
      // UNINFORMATIVE, not a negative result. See the saturation caveat in the header.
      saturated: isFinite(maxLift) && maxLift < SATURATION_MAX_LIFT,
      nullPcts: nullPcts,
      // ── SIGNIFICANCE (DEEP-AUDIT-III §3.2) ───────────────────────────────────────────────────
      // `lift > 1` is NOT a test. Under the null, chancePct is the surrogate distribution's own
      // MEAN, so "observed > chance" is a fair coin: a consumer using it as a verdict fires on
      // ~50% of genuinely independent streams (measured: 162 of 300 trials). The honest statistic
      // is the exact one-sided permutation p-value — the rank of the observation among its own
      // surrogates, +1 on both sides so the observation counts as one of the arrangements
      // (Phipson & Smyth 2010; an unadjusted k/m can return p=0, which asserts impossibility).
      pPerm: _pPerm(obs.pct, nullPcts),
      // The SMALLEST p this many surrogates can return. With 10 shifts pFloor = 1/11 = 0.091, so a
      // p<0.05 verdict is UNREACHABLE however strong the coupling — the power to make a claim has
      // to be bought before the claim can be made. Publish it so "not significant" can never be
      // confused with "not enough surrogates to tell".
      pFloor: nullPcts.length ? 1 / (nullPcts.length + 1) : NaN
    };
  }

  /* Exact one-sided permutation p — P(surrogate ≥ observed), +1/+1 corrected. NaN in ⇒ NaN out. */
  function _pPerm(observedPct, nullPcts) {
    if (!isFinite(observedPct) || !nullPcts.length) return NaN;
    var atLeast = 0;
    for (var i = 0; i < nullPcts.length; i++) if (nullPcts[i] >= observedPct) atLeast++;
    return (1 + atLeast) / (1 + nullPcts.length);
  }

  /* How many surrogates does a verdict at `alpha` need, and which ones?

     Reachability is the floor: p = (1+k)/(1+m), so pFloor = 1/(m+1) must be < alpha. At alpha=0.05
     that is m ≥ 20 — and the default set (10) deliberately cannot support it, which is the point:
     a consumer that wants to SAY "significant at alpha" has to buy the power to say it.

     But reachability alone leaves a knife-edge. At m=20, p<0.05 requires k=0 — the observation must
     beat EVERY surrogate — so a SINGLE extreme surrogate turns a real coupling into a null result.
     That is not hypothetical here: the resonance caveat in this module's header describes exactly
     how one shift can re-phase onto stream B's period and score like the observation. So size the
     set for RESOLUTION too: tolerate up to `tolerate` exceedances and still clear alpha, i.e.
     (1+tolerate)/(1+m) < alpha. At alpha=0.05, tolerate=3 ⇒ m ≥ 80.

     Magnitudes are PRIME seconds (no common factor with 30/60/120 s, so no round periodicity in B
     can re-phase them all) and paired ± so the null is symmetric about the observation. */
  var _PRIME_SEC = [
    307, 317, 331, 349, 367, 383, 401, 421, 439, 457, 479, 491, 509, 523, 547, 563, 587, 601, 619, 641, 659, 677, 691, 709, 727, 743, 761, 787, 809, 827, 853, 877, 887, 907, 929, 947, 967, 983, 997,
    1013
  ];
  function shiftsForAlpha(alpha, tolerate) {
    var tol = tolerate == null ? 3 : tolerate;
    var need = Math.floor((1 + tol) / alpha); // (1+tol)/(1+m) < alpha  ⇒  m > (1+tol)/alpha − 1
    var out = [];
    for (var i = 0; i < _PRIME_SEC.length && out.length < need; i++) {
      out.push(_PRIME_SEC[i] * 1000);
      if (out.length < need) out.push(-_PRIME_SEC[i] * 1000);
    }
    /* The table holds 40 primes, so it buys 80 shifts at most. A caller that asked for more reads here how
       many it did not get. 0 means that the set is the whole request. */
    /** @type {any} */ (out).shortfall = need - out.length;
    return out;
  }

  /**
   * coupling(eventsA, eventsB, opts) — see the header block for the full contract.
   * Pure: no clock reads, no RNG, no I/O. Deterministic for identical inputs.
   */
  function coupling(eventsA, eventsB, opts) {
    opts = opts || {};
    var A = _finiteTs(eventsA || []);
    var B = _finiteTs(eventsB || []);

    var win = opts.window || DEFAULT_WINDOW;
    var lo = win[0],
      hi = win[1];
    var shifts = (opts.nullShifts || DEFAULT_SHIFTS).filter(_isTime);

    var sortedB = B.map(function (e) {
      return e.tMs;
    }).sort(function (a, b) {
      return a - b;
    });

    /* ── COVERAGE: the spans in which B was OBSERVING (the fix — see the header) ──────────────
       Supplied by the caller, because only the caller knows when B's device was recording. If it
       is NOT supplied we fall back to the union of both streams' extents — the old behaviour — and
       set `coverageAssumed: true`, so a consumer cannot silently receive the broken answer. That
       fallback is a GUESS: it assumes B observed everywhere A did, which is exactly the assumption
       that produced sub-chance lift on the real corpus (30% of apneas fell outside the oximeter's
       recording, yet were counted as misses). Pass `coverage` whenever you know it. */
    var coverageAssumed = !(opts.coverage && opts.coverage.length);
    var spans;
    if (!coverageAssumed) {
      spans = _mergeSpans(opts.coverage);
    } else if (_isSpan(opts.span)) {
      spans = _mergeSpans([[opts.span[0], opts.span[1]]]);
    } else {
      var all = A.concat(B).map(function (e) {
        return e.tMs;
      });
      spans = all.length ? _mergeSpans([[Math.min.apply(null, all), Math.max.apply(null, all)]]) : [];
    }
    /* EVX-1 · the seam list is optional; a non-finite entry is no seam at all, never a cut at 0. */
    var seamsIn = null;
    if (Array.isArray(opts.seams)) {
      var _cut = _splitAtSeams(
        spans,
        opts.seams.filter(function (x) {
          return typeof x === 'number' && isFinite(x);
        })
      );
      spans = _cut.spans;
      seamsIn = _cut.n;
    }
    var coverageMs = spans.reduce(function (s, x) {
      return s + (x[1] - x[0]);
    }, 0);

    var E = _eligible(A, spans, lo, hi);
    var out = _measure(E, sortedB, lo, hi, shifts);
    out.window = [lo, hi];
    out.spanMs = coverageMs; // back-compat name; now the OBSERVED extent, not a naive envelope
    out.coverageMs = coverageMs;
    out.coverageAssumed = coverageAssumed;
    // Spans the caller gave with a bound that is not a time. Nothing was read from them.
    out.coverageRefused = coverageAssumed
      ? 0
      : opts.coverage.filter(function (x) {
          return !_isSpan(x);
        }).length;
    // A-events discarded because B was NOT OBSERVING then. These are not misses — they are
    // unobserved, and counting them as misses is what manufactured anti-coupling.
    out.excluded = A.length - E.length;
    out.nSupplied = A.length;
    // EVX-1 · the seams that cut the coverage; null when the caller supplied no seam list (unknown).
    out.seams = seamsIn;

    // ── window sweep: is the lift stable across windows, or an artifact of one? ──
    // Eligibility is re-computed PER WINDOW: a wider window needs more observed room after the
    // event, so an event near the end of coverage can qualify at 0–30 s and not at 0–120 s.
    var sweep = opts.windowSweep || DEFAULT_SWEEP;
    out.windowSweep = sweep.map(function (w) {
      var m = _measure(_eligible(A, spans, w[0], w[1]), sortedB, w[0], w[1], shifts);
      return {
        window: [w[0], w[1]],
        n: m.n,
        hits: m.hits,
        expectedHits: m.expectedHits,
        underpowered: m.underpowered,
        nullRealigned: m.nullRealigned,
        observedPct: m.observedPct,
        chancePct: m.chancePct,
        lift: m.lift,
        maxLift: m.maxLift,
        saturated: m.saturated
      };
    });

    // ── duration strata: the decisive check (§M1) ──
    out.strata = [];
    if (opts.stratifyBy) {
      var key = opts.stratifyBy;
      var vals = A.map(function (e) {
        return e[key];
      })
        .filter(function (v) {
          return v != null && isFinite(v);
        })
        .sort(function (a, b) {
          return a - b;
        });

      if (vals.length) {
        var edges = opts.strataEdges || [_quantile(vals, 0.25), _quantile(vals, 0.5), _quantile(vals, 0.75)];
        // Dedupe: a degenerate field (all one value) collapses to a single bucket rather
        // than emitting empty strata that read as "we looked and found nothing".
        var uniq = [];
        for (var i = 0; i < edges.length; i++) {
          if (isFinite(edges[i]) && uniq.indexOf(edges[i]) === -1) uniq.push(edges[i]);
        }
        var bounds = [-Infinity].concat(uniq, [Infinity]);

        for (var b = 0; b < bounds.length - 1; b++) {
          var loB = bounds[b],
            hiB = bounds[b + 1];
          /* jshint loopfunc:true */
          var bucket = A.filter(function (e) {
            var v = e[key];
            return v != null && isFinite(v) && v >= loB && (hiB === Infinity ? true : v < hiB);
          });
          if (!bucket.length) continue;
          // eligibility applies inside a stratum too — an unobserved long event is not a
          // long event that failed to couple. (The ×0.0 "longest bucket" was exactly this.)
          var sm = _measure(_eligible(bucket, spans, lo, hi), sortedB, lo, hi, shifts);
          out.strata.push({
            by: key,
            lo: loB,
            hi: hiB,
            n: sm.n,
            hits: sm.hits,
            expectedHits: sm.expectedHits,
            underpowered: sm.underpowered,
            nullRealigned: sm.nullRealigned,
            observedPct: sm.observedPct,
            chancePct: sm.chancePct,
            lift: sm.lift,
            maxLift: sm.maxLift,
            saturated: sm.saturated,
            excluded: bucket.length - sm.n
          });
        }
      }
    }

    return out;
  }

  /* ══ self-test ═══════════════════════════════════════════════════════════════════════ */
  function selfTest() {
    var pass = 0,
      fail = 0,
      log = [];
    function ok(name, cond, got) {
      cond ? pass++ : fail++;
      log.push((cond ? '✓ ' : '✗ ') + name + (cond ? '' : ' — got ' + got));
    }
    function near(a, b, tol) {
      return a != null && isFinite(a) && Math.abs(a - b) <= tol;
    }

    // Deterministic LCG — no Math.random (it would break reproducibility).
    // §9.5 — Math.imul: exact mod-2^32 multiply (bare `*` reached ~2.3e18 > 2^53 → low bits rounded away).
    var _s = 12345;
    function rnd() {
      _s = (Math.imul(_s, 1103515245) + 12345) & 0x7fffffff;
      return _s / 0x7fffffff;
    }

    var T0 = Date.UTC(2026, 5, 13, 23, 0, 0); // floating tMs, per the Clock Contract
    var SPAN_MS = 3 * 3600 * 1000; // 3 h recording

    // Stream B: ~every 60 s with ±15 s deterministic jitter (jitter defeats the resonance
    // failure the header warns about — a perfectly periodic B would re-phase the surrogates).
    var B = [];
    for (var i = 0; i < 180; i++) {
      B.push({ tMs: T0 + i * 60000 + Math.round((rnd() - 0.5) * 30000) });
    }
    var span = [T0, T0 + SPAN_MS];

    // ── 1. planted coupling: every A sits 2 s before a B ──
    var Acoupled = [];
    for (var j = 10; j < 170; j++) Acoupled.push({ tMs: B[j].tMs - 2000, durSec: 30 });
    var r1 = coupling(Acoupled, B, { window: [0, 10000], span: span });
    ok('planted coupling: observed = 100%', near(r1.observedPct, 100, 0.01), r1.observedPct);
    ok('planted coupling: lift >> 1 (≥3)', r1.lift >= 3, r1.lift);
    ok('planted coupling: chance is non-zero (circular wrap kept A in-span)', r1.chancePct > 0 && r1.chancePct < 60, r1.chancePct);
    ok('planted coupling: hits = n', r1.hits === r1.n, r1.hits + '/' + r1.n);

    // ── 2. the null itself: A independent of B → lift ≈ 1 (this is the whole §M1 point) ──
    var Aindep = [];
    for (var k = 0; k < 160; k++) Aindep.push({ tMs: T0 + Math.floor(rnd() * SPAN_MS), durSec: 30 });
    var r2 = coupling(Aindep, B, { window: [0, 10000], span: span });
    ok('independent streams: lift ≈ 1 (0.6–1.6) despite frequent co-occurrence', r2.lift > 0.6 && r2.lift < 1.6, r2.lift);
    ok('independent streams: raw co-occurrence is NOT ~0 (the trap the null defuses)', r2.observedPct > 5, r2.observedPct);

    // ── 3. circular wrap: chance must not collapse (the prototype's non-wrapping bug) ──
    // A huge shift past the recording end must still land in-span and score a real rate.
    var rWrap = coupling(Acoupled, B, {
      window: [0, 10000],
      span: span,
      nullShifts: [SPAN_MS * 4 + 137000]
    });
    ok('circular wrap: a 4×-span shift still yields a finite, non-zero chance', isFinite(rWrap.chancePct) && rWrap.chancePct > 0, rWrap.chancePct);

    // ── 4. duration strata: coupling planted ONLY in the long events (§M1's decisive check) ──
    var Amixed = [];
    for (var m = 10; m < 90; m++) Amixed.push({ tMs: B[m].tMs - 2000, durSec: 60 }); // long → coupled
    for (var n = 90; n < 170; n++) Amixed.push({ tMs: B[n].tMs + 30000, durSec: 5 }); // short → not
    var r4 = coupling(Amixed, B, { window: [0, 10000], span: span, stratifyBy: 'durSec' });
    ok('strata: emitted', r4.strata.length >= 2, r4.strata.length);
    var longS = r4.strata[r4.strata.length - 1];
    var shortS = r4.strata[0];
    ok('strata: LONG bucket couples (lift ≥ 3)', longS && longS.lift >= 3, longS && longS.lift);
    ok('strata: SHORT bucket does not (lift < 1)', shortS && shortS.lift < 1, shortS && shortS.lift);
    ok('strata: pooled lift HIDES the split (between the two)', r4.lift > shortS.lift && r4.lift < longS.lift, r4.lift);

    // ── 5. window sweep + SATURATION ────────────────────────────────────────────────────
    // B fires ~every 60 s here, so a 0–60 s / 0–120 s window is WIDER than B's inter-event
    // interval: every A finds a B by chance, chance → 100%, and lift is crushed toward 1.0
    // BY ARITHMETIC even though the coupling is perfect. That is not a negative result, and
    // the primitive must say so rather than report a bare lift ≈ 1.0 (which a reader would
    // take as "no coupling"). This is the trap `saturated`/`maxLift` exist to close.
    ok('sweep: 3 windows by default', r1.windowSweep.length === 3, r1.windowSweep.length);

    var tight = r1.windowSweep[0]; // 0–30 s — narrower than B's interval → informative
    var wide = r1.windowSweep[2]; // 0–120 s — 2× B's interval        → saturated
    ok('sweep: the TIGHT window resolves the planted coupling (lift ≥ 1.5, unsaturated)', tight.lift >= 1.5 && !tight.saturated, 'lift ' + tight.lift.toFixed(2) + ' saturated=' + tight.saturated);
    ok(
      'sweep: the WIDE window is flagged SATURATED, not reported as "no coupling"',
      wide.saturated === true && wide.maxLift < 1.5,
      'lift ' + wide.lift.toFixed(2) + ' maxLift ' + wide.maxLift.toFixed(2) + ' saturated=' + wide.saturated
    );
    ok(
      'sweep: saturated lift ≈ 1.0 is an ARITHMETIC ceiling — lift ≤ maxLift always',
      r1.windowSweep.every(function (w) {
        return !isFinite(w.maxLift) || w.lift <= w.maxLift + 1e-9;
      }),
      r1.windowSweep
        .map(function (w) {
          return w.lift.toFixed(2) + '≤' + w.maxLift.toFixed(2);
        })
        .join(' ')
    );
    ok('sweep: an unsaturated window is what licenses reading lift ≈ 1 as absence', r2.windowSweep[0].saturated === false && r2.windowSweep[0].lift < 1.6, 'lift ' + r2.windowSweep[0].lift.toFixed(2));

    // ── 6. honest edges — never fabricate a lift ──
    var rEmpty = coupling([], B, { span: span });
    ok('empty A: n=0, lift NaN (not 1.0), no throw', rEmpty.n === 0 && isNaN(rEmpty.lift), rEmpty.lift);
    var rNoB = coupling(Acoupled, [], { window: [0, 10000], span: span });
    ok('empty B: observed 0, lift NaN (0/0 is "no information", not "no effect")', rNoB.observedPct === 0 && isNaN(rNoB.lift), rNoB.lift);

    // ── 7. RESONANCE: the trap the non-round default shifts exist to dodge ──────────────
    // A perfectly PERIODIC B (60 s grid) + whole-MINUTE surrogates = every shift re-lands A on
    // the same phase, so the null reproduces the observed rate and a perfect planted coupling
    // reads as lift ≈ 1.0 — a false negative. Same data, non-round default shifts → recovered.
    var Bper = [],
      Aper = [];
    for (var q = 0; q < 120; q++) Bper.push({ tMs: T0 + q * 60000 });
    for (var w = 10; w < 110; w++) Aper.push({ tMs: Bper[w].tMs - 2000 });
    var MINUTES = [-15, -13, -11, -7, -5, 5, 7, 11, 13, 15].map(function (x) {
      return x * 60000;
    });

    var rRes = coupling(Aper, Bper, { window: [0, 10000], span: span, nullShifts: MINUTES });
    ok('resonance: whole-minute shifts vs a 60 s-periodic B DO collapse a real coupling to ~1', rRes.lift < 1.2, rRes.lift);
    var rFix = coupling(Aper, Bper, { window: [0, 10000], span: span }); // default shifts
    ok('resonance: the non-round DEFAULT shifts recover that same coupling (lift ≥ 3)', rFix.lift >= 3, rFix.lift);
    ok(
      'resonance: no default shift is a whole number of minutes',
      API.DEFAULT_SHIFTS.every(function (s) {
        return s % 60000 !== 0;
      }),
      API.DEFAULT_SHIFTS.join(',')
    );

    /* ── 8. COVERAGE: an absent reading is not a miss ────────────────────────────────────────
       Reproduces the real-corpus artifact in miniature. B (the oximeter) records only the FIRST
       HALF of the night. A (apneas) occur across the WHOLE night and are TRULY INDEPENDENT of B —
       so the honest answer is lift ≈ 1.
       Without coverage, the second-half A-events are forced misses at shift 0, yet the shuffle
       carries them back into the recorded half where they CAN hit → chance > observed → lift < 1:
       ANTI-coupling, out of thin air. With coverage, they are excluded and lift returns to ~1. */
    var HALF = T0 + SPAN_MS / 2;
    var Bhalf = B.filter(function (b) {
      return b.tMs <= HALF;
    }); // oximeter off at half-time
    var Aall = [];
    // Draw within [0, SPAN − window] so EVERY A-event's [0,10 s] window fits inside the recording:
    // the only exclusion mechanism under test here is COVERAGE, not a span-end overrun. Without this
    // the `excluded === 0` assertion below is luck-of-the-LCG (an event landing in the final 10 s
    // overruns and excludes) — §9.5 hardening so the corrected Math.imul sequence is sequence-agnostic.
    for (var z = 0; z < 900; z++) Aall.push({ tMs: T0 + Math.floor(rnd() * (SPAN_MS - 10000)) }); // independent of B

    var noCov = coupling(Aall, Bhalf, { window: [0, 10000], span: span });
    var withCov = coupling(Aall, Bhalf, { window: [0, 10000], coverage: [[T0, HALF]] });

    /* The artifact's SIZE is geometry-dependent (how much of A is unobserved, how far the shifts
       reach, how B is distributed) — on the real corpus it was ×0.72, here it is milder. What is
       INVARIANT is the mechanism and its direction: an unobserved event is scored as a MISS, and a
       shuffle can rescue it, so the bias runs DOWNWARD and independent streams read as anti-coupled.
       Assert the mechanism and the corrected answer — not a magnitude tuned to this fixture. */
    ok('§coverage: WITHOUT coverage, INDEPENDENT streams read BELOW chance (lift < 0.95) — the artifact', noCov.lift < 0.95, noCov.lift);
    ok('§coverage:   … and it says so — coverageAssumed = true', noCov.coverageAssumed === true, noCov.coverageAssumed);
    ok('§coverage:   … the uncovered half is silently scored as MISSES (n counts them all)', noCov.n === Aall.length && noCov.excluded === 0, noCov.n + '/' + noCov.excluded);

    ok('§coverage: WITH coverage, the same data reads as CHANCE (0.8–1.25) — the artifact is gone', withCov.lift > 0.8 && withCov.lift < 1.25, withCov.lift);
    ok(
      '§coverage:   … unobserved events are EXCLUDED, not counted as misses',
      withCov.excluded > 50 && withCov.n === withCov.nSupplied - withCov.excluded,
      withCov.excluded + ' excluded of ' + withCov.nSupplied
    );
    ok('§coverage:   … coverageAssumed = false when supplied', withCov.coverageAssumed === false);
    ok('§coverage: coverageMs reports the OBSERVED extent, not the naive envelope', Math.abs(withCov.coverageMs - SPAN_MS / 2) < 1000, withCov.coverageMs);

    // a real coupling INSIDE the covered half must still be found (coverage must not hide signal)
    var Acoup = Bhalf.slice(5, 60).map(function (b) {
      return { tMs: b.tMs - 2000 };
    });
    var rc = coupling(Acoup, Bhalf, { window: [0, 10000], coverage: [[T0, HALF]] });
    ok('§coverage: a REAL coupling inside the covered span is still detected (lift ≥ 3)', rc.lift >= 3, rc.lift);

    // an event whose WINDOW runs past the end of coverage is unobserved for that window
    var edge = coupling([{ tMs: HALF - 2000 }], Bhalf, { window: [0, 10000], coverage: [[T0, HALF]] });
    ok('§coverage: an event whose WINDOW overruns the coverage end is excluded (n = 0)', edge.n === 0 && edge.excluded === 1, edge.n + '/' + edge.excluded);

    /* ── 9. POWER: a ×0.0 on a tiny bucket is not a finding ──────────────────────────────────
       The parent brief read a ×0.0 longest-duration bucket (n≈48, chance ≈5%) as "provably no
       signal". Expected hits there ≈ 2.7, so ZERO is an ordinary outcome (p ≈ 7%). Absence of
       evidence is not evidence of absence — and a small bucket is exactly where a ×0.0 is most
       tempting and least meaningful. `underpowered` says so out loud. */
    var tiny = Bhalf.slice(0, 12).map(function (b) {
      return { tMs: b.tMs + 40000 };
    }); // 12 events, no coupling
    var rp = coupling(tiny, Bhalf, { window: [0, 10000], coverage: [[T0, HALF]] });
    ok('§power: a tiny bucket reports expectedHits', isFinite(rp.expectedHits), rp.expectedHits);
    ok('§power: … and is flagged UNDERPOWERED (a low lift here is not evidence of absence)', rp.underpowered === true, 'expectedHits=' + rp.expectedHits);
    ok('§power: a well-powered measurement is NOT flagged', withCov.underpowered === false, 'expectedHits=' + withCov.expectedHits);
    ok('§power: expectedHits = n × chance (the count chance alone would have produced)', Math.abs(rp.expectedHits - (rp.n * rp.chancePct) / 100) < 0.02, rp.expectedHits);

    // ── 10. purity: identical inputs → identical output ──
    var rA = coupling(Amixed, B, { window: [0, 10000], span: span, stratifyBy: 'durSec' });
    var rB = coupling(Amixed, B, { window: [0, 10000], span: span, stratifyBy: 'durSec' });
    ok('deterministic: identical inputs → identical output', JSON.stringify(rA) === JSON.stringify(rB), 'differs');

    return { pass: pass, fail: fail, log: log };
  }

  var API = { coupling: coupling, selfTest: selfTest, DEFAULT_SHIFTS: DEFAULT_SHIFTS, shiftsForAlpha: shiftsForAlpha };

  /** @type {any} */ (root).EventCoupling = /** @type {any} */ (root).EventCoupling || API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;

  // Node CLI self-test. `process` is cast to `any` (the D.2 type-gate runs with types:[] — no @types/node);
  // behavior is unchanged (this block only runs under `node event-coupling.js --selftest`).
  var _g = /** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : {});
  var _proc = _g.process;
  if (_proc && _proc.argv && _proc.argv.indexOf('--selftest') !== -1) {
    var r = selfTest();
    r.log.forEach(function (l) {
      console.log('  ' + l);
    });
    console.log('\n  EventCoupling self-test: ' + r.pass + ' passed, ' + r.fail + ' failed\n');
    if (typeof _proc.exitCode !== 'undefined') _proc.exitCode = r.fail ? 1 : 0;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
