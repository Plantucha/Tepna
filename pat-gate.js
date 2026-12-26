/*
 * pat-gate.js — Tepna · the PAT feasibility promotion gate, single-sourced
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS (ENGINE-VERIFICATION-FINDINGS-2026-07-18-BRIEF §1.5).
 *
 * The PAT promotion gate — drift ≤ 60 ms · coupling ≥ 55 % · beat-to-beat IQR ≤ 60 ms —
 * is the bar `PAT-FEASIBILITY-2026-07-08-BRIEF` publishes and `INTEGRATOR-PAT-VASCULAR`
 * Phase 0 is measured against. Before this module it lived as bare literals in
 * `verdict()` inside `pat-feasibility-worker.js` AND was duplicated as five more literals
 * in `pat-feasibility.js`'s renderer, with no shared constant and NO test executing the
 * math (it had to be hand-extracted via `vm` to be checked at all).
 *
 * Two divergences between the published prose and the shipped code were found that way,
 * and both are preserved here DELIBERATELY and documented rather than silently "fixed":
 *
 *   1. A FOURTH condition exists that no brief states — `physical`: the median lag must
 *      fall in [60, 700] ms. A night meeting all three published bars but with a median
 *      lag outside that window returns WEAK COUPLING. It is a real sanity check (a lag
 *      below ~60 ms is not a pulse transit; above ~700 ms is a mis-match), so it stays —
 *      but it is now NAMED and testable instead of anonymous.
 *
 *   2. The tier is decided on RAW, UNCORRECTED drift. `verdict()` is called once, before
 *      the ACC-sync stage computes the drift-corrected coupling (`cpCorr`), and cpCorr
 *      never re-enters it. A night whose ACC-corrected drift cleared 60 ms would still
 *      report DRIFT-DOMINATED.
 *
 * On (2) this module deliberately does NOT change the meaning of the primary verdict —
 * whether the tier SHOULD reflect corrected drift is a scientific call for the owner, not
 * a refactor. Instead the caller now ALSO evaluates the gate on cpCorr and reports both,
 * each tagged with its `driftSource`. Nothing is silently promoted.
 *
 * ⚠️ **"Nothing is silently discarded" was FALSE from the day it was written, and is true again as of
 * 2026-09-02.** The caller did evaluate the gate on `cpCorr` and publish `vdCorr` — but only as far as
 * the WORKER. `pat-feasibility.js` read `m.vd` and never `m.vdCorr`, so the second verdict crossed the
 * worker boundary and was dropped at the last step: computed, carried, never consumed. The claim was
 * checked at the layer that produced the value and not at the layer that renders it, which is exactly
 * how an invariant asserted in a comment outlives the thing it describes. The renderer now surfaces
 * the corrected verdict beside the primary, tagged by the drift it reflects.
 *
 * The tier is STILL decided on raw drift and that is still deliberate — see (2) above. Surfacing the
 * second verdict decides nothing; promoting on it remains the owner's call.
 * See INTEGRATOR-PAT-VASCULAR Phase 0.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // The published bar (PAT-FEASIBILITY §"When either lands"), plus the two unstated
  // conditions found in code. Values are UNCHANGED from the shipped literals — this is a
  // single-sourcing pass, not a re-tuning one. Do not edit without a brief.
  var PAT_GATE = {
    COUPLING_MIN: 0.55, // matchRate ≥ — published
    BEAT_IQR_MAX_MS: 60, // residIQR ≤ — published
    /* Both bars keep their published VALUES; what they are measured against changed on 2026-08-10
       (PAT-DRIFT-STATISTIC). They now weigh `cp.stepP95` — the p95 |Δ bin median| between adjacent
       qualified bins — instead of `cp.driftRange`, which is bounded by, and saturates at, the 450 ms
       pairing window: nine box nights over ~6 h all read 420–442. Not a re-tuning; the numbers are
       untouched precisely so this cannot be one. `driftRange` stays in the payload as a diagnostic,
       and a caller that supplies only `driftRange` still gets the old behaviour. */
    DRIFT_MAX_MS: 60, // stepP95 ≤ for FEASIBLE — published
    DRIFT_DOMINATED_MS: 250, // stepP95 > ⇒ DRIFT-DOMINATED — unstated in prose
    LAG_MIN_MS: 60, // median lag ≥ — the `physical` window, unstated in prose
    LAG_MAX_MS: 700, // median lag ≤ — the `physical` window, unstated in prose
    /* The share of beats the `[200,650]` pairing window DISCARDS, above which the night is refused
       (PAT-WINDOW-CENSORING-2026-08-11). Not a tuned value: over the box corpus the two populations
       are 0.0 / 0.1 / 0.2 % against 4.9 – 97.4 %, so any bound between them separates the corpus, and
       2 % sits 10× above the clean group and 2.5× below the nearest censored one. Scoped to the
       ANALYSED BEATS, not to the file — which is why 2026-08-02 survives despite its device axis
       carrying a 22 s step elsewhere in the recording. */
    CENSORED_MAX_PCT: 2
  };

  /* Evaluate the gate for one night.
   *   ov = overlap summary {min}   cp = coupling summary {ok, matchRate, residIQR, med, driftRange}
   *   sc = shared-clock test {ok}
   * → { tier:'go'|'maybe'|'no', label, why:{…} }  — `why` exposes each leg so a consumer can
   *   say WHICH condition failed instead of just showing a label (the old code could not).
   *
   * Tier/label output is IDENTICAL to the pre-extraction verdict() for every input the caller
   * produces — same threshold VALUES, only named. Two deltas, both additive and deliberate:
   * `why` is new, and a null/undefined `ov`/`cp`/`sc` now returns a label instead of throwing
   * (the old code dereferenced them unguarded). No input that previously returned a tier
   * returns a different one. */
  /* `ax` (OPTIONAL, LAST — back-compat per CLAUDE.md) is the DexClock.hostAxis result for the night.
     NO SECOND CLOCK ⇒ NO VERDICT. Every number this gate weighs is a comparison BETWEEN TWO DEVICES,
     so it presupposes the two sit on one timebase. `hostAxis.independent === false` says they do not:
     the capture host's column was DERIVED from the device stamp (measured discriminator — residual
     spread ≤ ~1 ms, one stamp quantum, against 101.89–5124 ms where a real second clock exists), so
     each device rides its own crystal and per-device wander lands directly in the beat-lag scatter.
     It is then indistinguishable from the physiology the gate is trying to measure: on 2026-08-09
     every H10 night in the corpus measured 0.98 ms — all phone captures — while the PAT verdict built
     on them attributed 84–99 ms of scatter to PTT variability. That attribution is not identifiable
     without a shared clock, so the honest output is a refusal, not a tier.
     Absent `ax` the behaviour is UNCHANGED — only an explicit `false` refuses. That is deliberate
     back-compat, and it is why the refusal names itself in `label`: a caller that never passes an
     axis is visible as 'no axis' in `why`, not silently treated as if it had one. */
  /* ── THE DRIFT STATISTIC, SINGLE-SOURCED ──────────────────────────────────────────────────────
     WHICH number `DRIFT_MAX_MS` judges. The gate weighed `driftRange` until 2026-08-10 and weighs
     `cp.stepP95` since (PAT-DRIFT-STATISTIC), and the preference lived as two inline ternaries
     inside `verdict()`. A surface that wanted the same number had to re-derive it, and
     `pat-feasibility.js` instead coloured `driftRange` against the step's bar: one box night read
     135 ms of range against a 54 ms step, so the card printed amber under a FEASIBLE verdict. That
     is this file's own founding defect — five duplicated literals in a renderer — in a new place.
     `name` is the phrase a surface prints, so no page can show one quantity under the other's word,
     and `rangeMs` keeps the diagnostic beside it. Absence returns `Infinity` with `stat: null`:
     `verdict()` needs the bound to fail closed, and a renderer reads `stat` or `isFinite(ms)`. */
  function driftStatOf(cp) {
    var step = cp && isFinite(cp.stepP95) ? cp.stepP95 : NaN,
      range = cp && isFinite(cp.driftRange) ? cp.driftRange : NaN,
      /* A RANGE NEEDS TWO POINTS. `pat-feasibility-worker.js:847` computes `cp.driftRange` as max minus
         min over the bin medians, so a night with ONE occupied 5-minute bin publishes 0 — the best
         possible drift — for a quantity that had no second point to measure. `driftStats`' own
         `rangeOf` refuses under two entries; this fallback weighed the 0, and `verdict` then promoted
         the night to FEASIBLE on it. `binsTotal` is the population that produced `driftRange` (every
         bin median); `binsQualified` stands in when a caller publishes only that. A caller that
         publishes NEITHER is a pre-2026-08-10 shape and keeps its old behaviour, like every other
         absent field in this gate — the arm closes for the worker's payload, which always writes both. */
      bins = cp && isFinite(cp.binsTotal) ? cp.binsTotal : cp && isFinite(cp.binsQualified) ? cp.binsQualified : NaN;
    if (isFinite(step)) return { stat: 'stepP95', ms: step, name: 'p95 step between adjacent 5-min bins', rangeMs: isFinite(range) ? range : null };
    if (isFinite(range) && (!isFinite(bins) || bins >= 2)) return { stat: 'driftRange', ms: range, name: 'range of the 5-min lag medians', rangeMs: range };
    return {
      stat: null,
      ms: Infinity,
      name: 'no drift statistic',
      rangeMs: null,
      reason:
        isFinite(bins) && !(bins >= 2)
          ? 'drift not measurable: ' + bins + ' bin median' + (bins === 1 ? '' : 's') + ' — a range needs two'
          : 'drift not measurable: no step between qualified bins and no range'
    };
  }
  /* ── WHICH NIGHT THE PAGE FOCUSES, AND ON WHAT BASIS ─────────────────────────────────────────
     `pat-feasibility.js` chose with `focusNight(elig.length === 1 ? elig[0] : elig[0])` under a
     comment promising "the worst-drift night (most informative)". Both arms were `elig[0]`, so the
     promise was dead and the page focused the earliest night by key whatever the corpus looked
     like. The choice is over MEASUREMENTS, so it belongs beside the statistic it ranks on, and it
     returns its own `basis` because a reader must be able to tell a ranking from an arbitrary
     pick: `only` (nothing was chosen — the row's single-night handover), `worst-drift` (ranked on
     `driftStatOf`), `first` (no night carries a statistic YET, so the earliest by key stands in and
     SAYS so), `none` (no eligible night). §∅ — `first` is never dressed up as a ranking. */
  function pickFocusNight(keys, results) {
    var ks = (keys || []).slice().sort();
    if (!ks.length) return { key: null, basis: 'none', why: 'no eligible night' };
    if (ks.length === 1) return { key: ks[0], basis: 'only', why: 'the only eligible night — nothing was chosen' };
    var res = results || {},
      best = null,
      bestMs = -Infinity,
      bestName = null,
      bestStat = null;
    for (var i = 0; i < ks.length; i++) {
      var m = res[ks[i]];
      if (!m || !m.cp) continue;
      var ds = driftStatOf(m.cp);
      if (!Number.isFinite(ds.ms)) continue;
      if (ds.ms > bestMs) {
        bestMs = ds.ms;
        best = ks[i];
        bestName = ds.name;
        bestStat = ds.stat;
      }
    }
    if (best == null) return { key: ks[0], basis: 'first', why: 'no night has a drift statistic yet — the earliest by date', stat: null, ms: null };
    return { key: best, basis: 'worst-drift', why: 'the widest ' + bestName + ' of ' + ks.length + ' nights, at ' + bestMs.toFixed(0) + ' ms', stat: bestStat, ms: bestMs };
  }
  /* `ok` must read `false`: a leg that publishes no `ok` did not say no (back-compat). */
  function axisRefused(ax) {
    return !!ax && ax.ok === false && ax.timingSource !== 'host';
  }
  function verdict(ov, cp, sc, ax) {
    if (!ov || ov.min <= 0) return { tier: 'no', label: 'NO OVERLAP', why: null };
    if (ax && ax.independent === false)
      return {
        tier: 'no',
        label: 'NO SHARED CLOCK',
        why: {
          independent: false,
          spreadMs: ax.spreadMs != null ? ax.spreadMs : null,
          reason: 'host column is derived from the device stamp — the two devices are not on one timebase, so beat-lag scatter cannot be separated from per-device clock wander'
        }
      };
    /* A DRAWN AXIS IS NOT A CLOCK — AND IT FAILS THE CHECK ABOVE *OPEN*. `timingSource:'none'` is
       ppgdex-dsp's verdict (`ppgdex-dsp.js:740`) that the device axis was CONSTRUCTED — `sample_index ×
       an assumed rate` — AND that no host anchors were usable: the recording carries no timing
       information whatsoever (CLAUDE.md §7, "A device whose axis was DRAWN is not a clock").
       This CANNOT be folded into NO SHARED CLOCK, and that is the whole defect. That branch tests
       `independent === false`, but `'none'` is a hostAxis REFUSAL (`{ok:false, reason, n}`), so it
       carries no `independent` member at all — `undefined`, not `false`. The *more* degenerate input
       therefore walked straight through the guard that catches the *less* degenerate one: a leg with no
       clock passed where a leg with an unshared clock was refused.
       Why it must be a refusal and not a downgrade: under a drawn axis both trains advance at an
       ASSUMED rate, so the inter-device lag drifts by the difference of two rate errors and every PAT
       number below faithfully measures that drift as if it were PTT. `O2RING-SYNTHESISED-AXIS`
       retracted two of three pairs over exactly this, and `CLOCK-CLOSURE-THREE-SOURCE` recorded its
       signature — "six nights failed with all legs confident".
       `'host'` is deliberately NOT refused: the axis was drawn, but real host anchors then placed it on
       host time, so the two devices genuinely do sit on one timebase — which is the condition this gate
       exists to require, however the axis got there. Refusing it would cost the box nights that are the
       only ones with a second clock at all. */
    if (ax && ax.timingSource === 'none')
      return {
        tier: 'no',
        label: 'DRAWN AXIS',
        why: {
          timingSource: 'none',
          drawn: ax.drawn === undefined ? null : ax.drawn,
          quantizedShare: ax.quantizedShare == null ? null : ax.quantizedShare,
          reason:
            'the device axis was constructed from a sample index and an assumed rate, and no host anchors were usable — the recording carries no timing, so a beat-lag is a rate-error difference rather than a PTT'
        }
      };
    /* A REFUSED AXIS IS NOT A PASS. `{ok:false, reason, timingSource:'device'}` carries no `independent`
       member and is not `'none'`, so it went through both checks above and the night was graded on a leg
       that rides its own crystal. A refusal with source `'host'` stays legal, for the reason above. */
    if (axisRefused(ax))
      return {
        tier: 'no',
        label: 'AXIS REFUSED',
        why: {
          axisOk: false,
          timingSource: ax.timingSource == null ? null : ax.timingSource,
          axisReason: ax.reason == null ? null : ax.reason,
          reason:
            'the clock check refused the time axis of one device (' +
            (ax.reason == null ? 'it gave no reason' : ax.reason) +
            '), so that device runs on its own crystal and a beat-lag against the other one is not certified as a PTT'
        }
      };
    if (!cp || !cp.ok) return { tier: 'no', label: 'NOT COUPLED', why: null };
    if (!sc || !sc.ok) return { tier: 'no', label: 'NOT SIMULTANEOUS', why: sc ? simultaneityWhy(sc) : null };
    /* REFUSE A NIGHT THE WINDOW HAS EATEN. `[PHYS_LO, PHYS_HI]` was treated as a plausibility filter;
       it is a censoring cut, and where the inter-device offset puts the true lag outside it the window
       keeps an edge-biased remnant and every leg below is computed on that. This is a REFUSAL, not a
       downgrade, for the same reason as NO SHARED CLOCK: the quantity is not identifiable, so a tier
       would be a guess dressed as a measurement. Measured: 16 of 19 box site-nights lose most of their
       beats here, and one at 97.4 % (median lag 831 ms) still produced a confident PAT number.
       Absent `censoredPct` the behaviour is UNCHANGED — a caller that cannot compute it is not refused,
       which keeps every pre-2026-08-11 consumer working. */
    if (isFinite(cp.censoredPct) && cp.censoredPct > PAT_GATE.CENSORED_MAX_PCT)
      return {
        tier: 'no',
        label: 'WINDOW-CENSORED',
        why: {
          censoredPct: cp.censoredPct,
          censoredN: cp.censoredN != null ? cp.censoredN : null,
          reason:
            'the physiological window discards ' +
            cp.censoredPct.toFixed(1) +
            ' % of beats — the inter-device offset puts the true lag outside it, so what survives is an edge-biased remnant, not a transit time'
        }
      };

    var tightBeat = isFinite(cp.residIQR) && cp.residIQR <= PAT_GATE.BEAT_IQR_MAX_MS,
      goodMatch = cp.matchRate >= PAT_GATE.COUPLING_MIN,
      physical = cp.med >= PAT_GATE.LAG_MIN_MS && cp.med <= PAT_GATE.LAG_MAX_MS,
      /* Prefer `stepP95`; fall back to `driftRange` so a pre-2026-08-10 caller (or a night with too
         few adjacent qualified bins to form a step) behaves exactly as before rather than passing on
         a missing field. `driftStat` names which one was weighed, so a reader is never left guessing.
         `driftStatOf` holds that preference for every surface; `|| 'driftRange'` reproduces the
         earlier name on a night that has neither statistic, where the bound fails closed anyway. */
      _ds = driftStatOf(cp),
      /* NO BORROWED NAME. `_ds.stat || 'driftRange'` labelled a night that had NEITHER statistic with a
         statistic, and the ladder below then answered DRIFT-DOMINATED because `Infinity > DRIFT_DOMINATED_MS`
         — a diagnosis naming a cause nobody measured. The name stays null and the night is refused below. */
      driftStat = _ds.stat,
      driftMs = _ds.ms;
    var why = {
      tightBeat: tightBeat,
      goodMatch: goodMatch,
      physical: physical,
      driftStat: driftStat,
      driftMs: driftMs,
      driftReason: _ds.reason || null,
      driftOK: driftMs <= PAT_GATE.DRIFT_MAX_MS,
      driftRange: isFinite(cp.driftRange) ? cp.driftRange : null // diagnostic; see PAT_GATE comment
    };

    /* A CAUSE NEVER MEASURED IS NOT A CAUSE, AND NOT A MEASUREMENT OF ZERO. This sits AFTER every existing
       refusal (so it can never hide NO OVERLAP, NOT COUPLED, WINDOW-CENSORED …) and BEFORE the ladder. A
       night whose drift has no measured value used to reach here and leave as DRIFT-DOMINATED on
       `Infinity`. It now refuses with its own label, and `driftStat` stays null so no reader is told which
       quantity was weighed. */
    if (!isFinite(driftMs)) return { tier: 'no', label: 'DRIFT NOT MEASURED', why: why };
    if (goodMatch && tightBeat && physical && driftMs <= PAT_GATE.DRIFT_MAX_MS) return { tier: 'go', label: 'FEASIBLE', why: why };
    if (goodMatch && tightBeat && driftMs > PAT_GATE.DRIFT_DOMINATED_MS) return { tier: 'no', label: 'DRIFT-DOMINATED', why: why };
    if (tightBeat && physical) return { tier: 'maybe', label: 'PROMISING', why: why };
    return { tier: 'maybe', label: 'WEAK COUPLING', why: why };
  }

  /* SIMULTANEITY IS A PROPERTY OF THE OVERLAP, NOT OF THE FILE HEADERS (PAT-COMPENDIUM §9.1).
     The old form was `dT0 <= 5000 && |nEcg - nPpg| / max <= 0.12`, and BOTH halves measured something
     other than what they are named for. Measured over the 15 box nights on 2026-08-10 it refused 21 of
     30 pairings, and it refuses BEFORE `verdict()` looks at coupling or beat IQR — so the numbers that
     actually passed were never reached.
  
       · `dT0` is the difference in FILE START times. The capture host starts BLE streams sequentially
         and a device reconnects on its own schedule, so a stagger of 55 s to 16 276 s is routine and
         says nothing whatever about a shared timebase. A 5 s tolerance cannot be met by this rig.
       · `|nEcg - nPpg|` compares WHOLE-FILE beat counts for files of different lengths. On 2026-08-02
         the ECG covers 1.8 h and the PPG 10 h, giving 5551 vs 31 580 and a ratio of 0.824 — a duration
         mismatch reported as a clock failure.
  
     This is the SAME defect `matchRate` already carried and was fixed for (see the `nCoverable` note in
     coupledPAT): a statistic over whole files, on a pair that only overlaps in part, measures the
     recording geometry. `sharedClock` never got the same treatment.
  
     So: require a real common interval, and compare BEAT RATES rather than counts. A rate is
     duration-independent by construction, which is exactly the property the count form lacked. The
     0.12 tolerance is carried over unchanged and now applies to the rate — this is a fix to WHAT is
     measured, not a re-tuning of how much is allowed.
     `dT0` and `beatRatio` are still REPORTED, because they are useful diagnostics and because a reader
     comparing against a pre-2026-08-10 run needs to see the old numbers; they simply no longer decide. */
  var SC_RATE_TOL = 0.12, // was the beat-COUNT tolerance; same number, now on rates
    SC_MIN_OVERLAP_MIN = 5; // a common interval shorter than this cannot support a night's verdict
  /* A REFUSAL SAYS WHAT IT MEASURED. Every sibling refusal in `verdict` names its quantity; this one
     returned `why: null`, so the page could only print "NOT SIMULTANEOUS" beside a lag it had computed
     and the reader could not tell a real clock failure from a leg that miscounted. 2026-09-22 (owner):
     the ECG leg counted 77.9 R/min against 41.6 PPG feet/min — 46.5 % apart — because an artifact
     burst in the last 2.5 h of the strap's signal was being detected as beats. Owner's ruling on such a
     night: show it, with a visible "not certified" signature and the reason, never a silent refusal. */
  function simultaneityWhy(sc) {
    var fin = function (v, k) {
      return isFinite(v) ? +(v * (k || 1)).toFixed(3) : null;
    };
    var short = !(sc.overlapMin >= SC_MIN_OVERLAP_MIN);
    var ecgMin = fin(sc.ecgHz, 60),
      ppgMin = fin(sc.ppgHz, 60),
      pct = isFinite(sc.rateRatio) ? (sc.rateRatio * 100).toFixed(1) : null;
    return {
      overlapMin: fin(sc.overlapMin),
      minOverlapMin: SC_MIN_OVERLAP_MIN,
      rateRatio: fin(sc.rateRatio),
      tolerance: SC_RATE_TOL,
      ecgPerMin: ecgMin,
      ppgPerMin: ppgMin,
      reason: short
        ? 'the two recordings share ' + (isFinite(sc.overlapMin) ? Math.max(0, sc.overlapMin).toFixed(1) : '—') + ' min, below the ' + SC_MIN_OVERLAP_MIN + '-min floor a night verdict needs'
        : pct == null
          ? 'the beat rate of ' +
            (ecgMin == null && ppgMin == null ? 'both legs' : ecgMin == null ? 'the ECG leg' : ppgMin == null ? 'the PPG leg' : 'the pair') +
            ' could not be measured, so nothing shows that the two legs count the same heartbeats'
          : 'the two legs count different beat rates — ECG ' +
            (ecgMin == null ? '—' : ecgMin.toFixed(1)) +
            '/min vs PPG ' +
            (ppgMin == null ? '—' : ppgMin.toFixed(1)) +
            '/min, ' +
            pct +
            ' % apart against a ' +
            (SC_RATE_TOL * 100).toFixed(0) +
            ' % tolerance — so they are not counting the same heartbeats, and a lag between them is not certified as a PTT'
    };
  }

  /* THE ECG LEG MUST NOT COUNT ARTIFACT AS BEATS — ECGDex's own rule, reused, not re-derived.
     `detectPeaks` alone is the raw detector. ECGDex's `analyze` then drops every second whose
     `beatConfidence` (density-outlier AND SQI-depressed, both vs the record's own medians — AF-safe)
     is below 0.5; PAT's leg never did. Measured 2026-09-22: 34 871 raw peaks, 9 649 in one hour (161/min)
     during an artifact burst from ~03:40, against ECGDex's 18 663 beats and 18 646 PPG feet on the same
     night — which is what `sharedClock` then refused as a 46.5 % rate disagreement.
     `conf` is `ECGDSP.hrConfidence(...)`'s Map(absoluteSecond → c), keyed exactly as `analyze` keys it.
     No `conf` (a DSP without the helper) ⇒ nothing is dropped and `applied: false` says so. */
  var ARTIFACT_CONF_MIN = 0.5; // ecgdex-dsp.js analyze(): `if (c >= 0.5)` keeps the beat — same number
  /* `beatMs` (OPTIONAL, LAST) is the time of each peak, on the axis that keyed `conf`. A row count is not a
     time after a hole: with a 10 min hole, `peaks[k] / fs` read the confidence of a second 10 min early.
     Omitted, the keys are the row-count keys, as before. */
  function dropArtifactPeaks(peaks, conf, fs, t0Ms, beatMs) {
    var n = peaks ? peaks.length : 0;
    /* `droppedSec` and `artifactSec` are `null` on the unapplied path, never an empty Set and a 0 — "the
       gate did not run" and "it ran and dropped nothing" are different facts, and the caller unions the
       set with the blanking seconds below (§∅). `reason` names why the gate did not run. */
    var why =
      !conf || typeof conf.get !== 'function'
        ? 'no beat-confidence map'
        : !(fs > 0)
          ? 'no sample rate'
          : t0Ms != null && !isFinite(t0Ms)
            ? 'the start time is not finite, so no beat has a second to look up'
            : conf.size === 0
              ? conf.reason || 'the confidence map is empty'
              : beatMs != null && beatMs.length !== n
                ? 'the beat times do not match the peaks: ' + beatMs.length + ' times for ' + n + ' peaks'
                : /* An UNCALIBRATED map reads 1 in every second because its quality cue found nothing to
                   compare. ECGDex reports such a gate as not measured; a zero here would call the record
                   clean. A map with no `calibrated` mark comes from a caller that does not judge it. */
                  conf.calibrated === false
                  ? conf.reason || 'the beat-confidence map is not calibrated for this record'
                  : null;
    if (why) return { kept: peaks || [], nRaw: n, nDropped: 0, artifactSec: null, applied: false, droppedSec: null, reason: why };
    var t0 = t0Ms || 0,
      kept = [],
      dropped = new Set();
    for (var k = 0; k < n; k++) {
      var sec = Math.floor((beatMs != null ? beatMs[k] : t0 + (peaks[k] / fs) * 1000) / 1000);
      var c = conf.has(sec) ? conf.get(sec) : 1;
      if (c >= ARTIFACT_CONF_MIN) kept.push(peaks[k]);
      else dropped.add(sec);
    }
    return { kept: kept, nRaw: n, nDropped: n - kept.length, artifactSec: dropped.size, applied: true, droppedSec: dropped, reason: null };
  }

  /* ── A HOLE IS TIME THE ROWS DO NOT COUNT ────────────────────────────────────────────────────────
     `durSec` is a number of rows over a rate. After a hole the file ends later on the clock than
     `t0Ms + durSec` says, so the overlap read "NO OVERLAP" for two files that share 15 min.
     `timeHoles` finds each step of the time axis above `HOLE_STEPS` sample steps. `timeAt(i)` is the time
     of row i, `n` the row count, `stepMs` the sample step. `rows` (OPTIONAL) names the rows to look at,
     each the FIRST ROW AFTER a hole (the `gaps[].idx` rule of ECGDex); omitted, every row is read. */
  var HOLE_STEPS = 2; // the same bound as `TIME_GAP_STEPS` in ppgdex-dsp.js
  /* THE RECORDED CLOCK SEAMS OF ONE STREAM, as the parser put them on the record. `ms: null` is UNKNOWN and
     always has a reason; `[]` is a file that looked and found none. An unknown stream refuses nothing, and
     the reason goes beside the figures, so it never reads as a stream with no seam. */
  function seamsOf(rec) {
    var sc = rec && rec.seamsSidecar;
    if (sc && sc.streamKnown === false) return { ms: null, reason: 'seam-foreign-stream', unplaced: sc.rejected ?? null };
    if (!rec || !Array.isArray(rec.recordedSeams)) return { ms: null, reason: (rec && rec.recordedSeamsReason) || 'no-seam-sidecar', unplaced: sc ? (sc.rejected ?? null) : null };
    /* A sidecar that nobody could read has an empty list too, and an empty list says "no seam". It is unreadable
       when it has no parameter line, no column header, no final line and no row (Tern #26544). */
    if (sc && !rec.recordedSeams.length && !sc.params && !sc.sawHeader && !(sc.sessions && sc.sessions.length) && !sc.rejected) return { ms: null, reason: 'seam-sidecar-unreadable', unplaced: null };
    var bad = 0,
      ms = [];
    rec.recordedSeams.forEach(function (r) {
      if (r && isFinite(r.tMs) && r.tMs != null) ms.push(r.tMs);
      else bad++;
    });
    /* The capture writes a row only for a step above the limit that its parameter line names, so a count of 0
       is no statement about a smaller step (Tern #26603). A file that names no limit gives `null`. */
    return { ms: ms, reason: null, unplaced: sc && sc.rejected != null ? sc.rejected + bad : bad > 0 ? bad : null, boundMs: sc && sc.boundMs > 0 ? sc.boundMs : null };
  }
  /* The seams of a pair, or of all the corners of a hat: one seam in ANY stream refuses the window.
     `streams`: `{ name: seamsOf(…) }`. `ms` is null when no stream could be read. */
  function seamUnion(streams) {
    var ms = null,
      by = {};
    Object.keys(streams).forEach(function (k) {
      var s = streams[k];
      if (!s) return;
      by[k] = { recorded: s.ms ? s.ms.length : null, reason: s.reason, unplaced: s.unplaced, boundMs: s.boundMs == null ? null : s.boundMs };
      if (s.ms) ms = (ms || []).concat(s.ms);
    });
    return { ms: ms, streams: by, text: seamText(by) };
  }
  /* One line for the page and nothing else: `chest 1, ankle unknown (no-seam-sidecar)`. */
  function seamText(streams) {
    return Object.keys(streams || {})
      .map(function (k) {
        var s = streams[k];
        return (
          k +
          ' ' +
          (s.recorded == null ? 'unknown (' + s.reason + ')' : s.recorded + (s.boundMs > 0 ? ' (only steps above ' + s.boundMs / 1000 + ' s have a row)' : ' (the file names no limit)')) +
          (s.unplaced ? ', ' + s.unplaced + ' with no usable time' : '')
        );
      })
      .join(' · ');
  }
  function timeHoles(timeAt, n, stepMs, rows) {
    var out = [],
      m = rows ? rows.length : n;
    for (var k = 0; k < m; k++) {
      var i = rows ? rows[k] : k;
      if (!(i >= 1 && i < n)) continue;
      var a = timeAt(i - 1),
        b = timeAt(i);
      if (Number.isFinite(a) && Number.isFinite(b) && b - a > HOLE_STEPS * stepMs) out.push({ fromMs: a, toMs: b, idx: i });
    }
    return out;
  }
  /* TWO ANSWERS, AND THEY ARE NOT ONE NUMBER. `start`, `end` and `spanMin` are the shared window on the
     clock. `min` is the part of it that both files measured: the span without the holes of either file.
     Each limit on overlap reads `min`, so a long hole cannot pass as data. A leg with no `endMs` ends at
     `t0Ms + durSec`, and a leg with no `holes` has none to remove, as before. With no shared window, `min`
     is the negative span. */
  function overlapOf(a, b) {
    var endOf = function (leg) {
      return Number.isFinite(leg.endMs) ? leg.endMs : leg.t0Ms + leg.durSec * 1000;
    };
    var s = Math.max(a.t0Ms, b.t0Ms),
      e = Math.min(endOf(a), endOf(b)),
      hole = 0,
      reach = s;
    (a.holes || [])
      .concat(b.holes || [])
      .sort(function (x, y) {
        return x.fromMs - y.fromMs;
      })
      .forEach(function (h) {
        var lo = Math.max(h.fromMs, reach),
          hi = Math.min(h.toMs, e);
        if (hi > lo) {
          hole += hi - lo;
          reach = hi;
        }
      });
    return { start: s, end: e, spanMin: (e - s) / 60000, min: (e - s - hole) / 60000 };
  }

  function sharedClock(ecg, ppg, ov) {
    var dT0 = Math.abs(ecg.t0Ms - ppg.t0Ms),
      beatRatio = Math.abs(ecg.n - ppg.n) / Math.max(ecg.n, ppg.n, 1);
    /* A RATE IS BEATS OVER THE TIME THE LEG MEASURED. Once the ECG leg drops artifact seconds
       (`dropArtifactPeaks`), dividing its kept beats by the WHOLE file duration counts those seconds as
       beat-less time and under-reads the rate by exactly the dropped share: 2026-09-22, 18 663 beats over
       448 min = 41.7/min, against 54.0 PPG feet/min — a 22.8 % "disagreement" manufactured by the
       denominator. Over the 346 min the ECG actually measured it is 53.9/min. A leg that dropped nothing
       (no `artifactSec`) divides by its full duration exactly as before. */
    /* A BLANKING RUN IS UNMEASURED TIME TOO, AND IT OVERLAPS THE ARTIFACT SECONDS. The detector's
       answer to a rail is usually low-confidence as well, so adding the two durations subtracts the
       same second twice and over-reads the rate — the mirror of the defect this function's own
       comment above describes. `unmeasuredSec` is the UNION the caller counted (`runSeconds` ∪
       `droppedSec`), each second once; a leg that never computed one keeps the artifact-only
       denominator exactly as before. */
    var measured = function (leg) {
      var out = isFinite(leg.unmeasuredSec) && leg.unmeasuredSec > 0 ? leg.unmeasuredSec : isFinite(leg.artifactSec) && leg.artifactSec > 0 ? leg.artifactSec : 0;
      var s = leg.durSec - out;
      return s > 0 ? s : NaN;
    };
    var ecgHz = ecg.durSec > 0 ? ecg.n / measured(ecg) : NaN,
      ppgHz = ppg.durSec > 0 ? ppg.n / measured(ppg) : NaN;
    var rateRatio = isFinite(ecgHz) && isFinite(ppgHz) && Math.max(ecgHz, ppgHz) > 0 ? Math.abs(ecgHz - ppgHz) / Math.max(ecgHz, ppgHz) : Infinity;
    // No `ov` ⇒ the same measured minutes, from the one function the worker also calls.
    var overlapMin = ov && isFinite(ov.min) ? ov.min : overlapOf(ecg, ppg).min;
    return {
      dT0: dT0,
      beatRatio: beatRatio, // diagnostic only — see the note above
      ecgHz: ecgHz,
      ppgHz: ppgHz,
      rateRatio: rateRatio,
      overlapMin: overlapMin,
      ok: overlapMin >= SC_MIN_OVERLAP_MIN && rateRatio <= SC_RATE_TOL
    };
  }

  /* THE DRIFT STATISTICS (PAT-DRIFT-STATISTIC-2026-08-10). Lives here, not in the worker, for the
     same reason `sharedClock` moved: the worker is in no test lane, so logic left there is logic
     nothing executes. `bins` is one record per occupied 5-minute bin, in bin-index order:
       { bin, med, n, nBeats, iqr }   n = paired beats · nBeats = ECG beats in the SAME bin
     Two rules, both from the brief:
       · a bin qualifies on MATCH RATE (n/nBeats) and its own IQR — never on an absolute count of n,
         which is §3's defect; a bin at 3 % match is edge-censored toward PHYS_HI, not a measurement.
         THIS RULE HAS A NAME AND A CITATION — it is CIRCULAR ANALYSIS ("double dipping"): the use of one
         dataset for both selection and the selective analysis, invalid whenever the result statistic is
         not independent of the selection criterion. Selecting the bin with the tightest IQR selects the
         most CENSORED bin, because censoring toward PHYS_HI is what makes an IQR tight — committed here
         on 2026-08-12, when a 5-minute window at 11.6 ms residIQR was called the best and was 89 %
         censored. The prescribed remedy is stronger than "be careful": use INDEPENDENT data for the
         selection and for the analysis. Kriegeskorte, Simmons, Bellgowan & Baker, Nat Neurosci 12:535
         (2009), <https://www.nature.com/articles/nn.2303> — 42 % of 134 fMRI papers did this.
         See briefs/CROSS-DOMAIN-METHODS-2026-08-12-BRIEF.md §3
       · steps are taken only between bins ADJACENT IN INDEX, so a recording gap is not charged as a
         step — the lag is free to have moved during the gap and nothing observed it */
  var BIN_MATCH_MIN = 0.8;
  /* A bin also needs this many paired beats, beside the match rate and never in its place. A hole can leave a
     bin only a few beats, all of them paired, and the median of a few beats moves with their scatter. On
     made-up beats at the widest IQR that the gate accepts (60 ms), two bins of 60 beats with no drift differ by
     20 ms at p95, one third of `DRIFT_MAX_MS`. Two bins of 10 beats differ by 45 ms, and of 3 beats by 80 ms. */
  var BIN_BEATS_MIN = 60;
  function driftStats(bins, matchMin, iqrMax) {
    var mm = isFinite(matchMin) ? matchMin : BIN_MATCH_MIN,
      im = isFinite(iqrMax) ? iqrMax : PAT_GATE.BEAT_IQR_MAX_MS;
    var list = bins && bins.length ? bins : [];
    var qual = [];
    for (var i = 0; i < list.length; i++) {
      var b = list[i],
        nb = b.nBeats > 0 ? b.nBeats : 0,
        mr = nb ? b.n / nb : 0;
      if (nb && b.n >= BIN_BEATS_MIN && mr >= mm && isFinite(b.iqr) && b.iqr <= im) qual.push(b);
    }
    var steps = [];
    for (var k = 1; k < qual.length; k++) if (qual[k].bin === qual[k - 1].bin + 1) steps.push(Math.abs(qual[k].med - qual[k - 1].med));
    function rangeOf(a) {
      if (a.length < 2) return NaN;
      var lo = a[0],
        hi = a[0];
      for (var j = 1; j < a.length; j++) {
        if (a[j] < lo) lo = a[j];
        if (a[j] > hi) hi = a[j];
      }
      return hi - lo;
    }
    /* p95 by nearest-rank on the sorted steps. With few steps this lands on the maximum, which is the
       conservative direction: a short recording is judged by its worst observed step rather than being
       let through on a percentile it has too little data to support. */
    var srt = steps.slice().sort(function (x, y) {
      return x - y;
    });
    var stepP95 = srt.length ? srt[Math.min(srt.length - 1, Math.ceil(0.95 * srt.length) - 1)] : NaN;
    return {
      stepP95: stepP95,
      stepMed: srt.length ? srt[Math.floor(srt.length / 2)] : NaN,
      nSteps: steps.length,
      binsQualified: qual.length,
      binsTotal: list.length,
      driftRange: rangeOf(
        list.map(function (x) {
          return x.med;
        })
      ),
      driftRangeQual: rangeOf(
        qual.map(function (x) {
          return x.med;
        })
      )
    };
  }

  /* TWO LEGS, TWO AXES, ONE VERDICT. A PAT number is a comparison BETWEEN two recordings, so it is only
     as good as the WORSE of their two clocks — an honest H10 axis does not redeem a drawn ring one, and
     handing `verdict` whichever axis came first would let the good leg vouch for the bad. `verdict`
     takes a single `ax`, so *which* axis it gets is a gate policy, and it lives here rather than in the
     worker for the reason `verdict` and `sharedClock` moved here at all (ENGINE-VERIFICATION-FINDINGS
     §1.5): a criterion that lives in a Web Worker cannot be executed by a test.
     Ordering is SEVERITY, not preference. A drawn axis outranks a non-independent one because it is the
     stronger statement — no timing at all, versus real timing on an unshared crystal — and because the
     two are not comparable through `independent`, which a drawn axis does not carry (see `verdict`).
     Nulls are dropped rather than defaulted: a leg that reports no axis must not be read as a clean one,
     it simply does not vote, and if NO leg reports an axis the result is `null` so `verdict` keeps its
     documented back-compat behaviour of not refusing. */
  function worstAxis(a, b) {
    var xs = [a, b].filter(function (x) {
      return x != null;
    });
    if (!xs.length) return null;
    for (var i = 0; i < xs.length; i++) if (xs[i].timingSource === 'none') return xs[i];
    for (var k = 0; k < xs.length; k++) if (axisRefused(xs[k])) return xs[k];
    for (var j = 0; j < xs.length; j++) if (xs[j].independent === false) return xs[j];
    return xs[0];
  }

  /* HOW THE VERDICT PAIR IS PRESENTED — pure, so it is testable without a DOM (2026-09-02).
     `pat-feasibility.js` is an anonymous IIFE with no export surface, so the composition it used to
     do inline was unreachable from any test: `dex-tests.js` references the WORKER five times and the
     renderer zero. That asymmetry is why `vdCorr` could be published, cross the worker boundary and
     be dropped at the render step while every test stayed green — the tests scanned the layer that
     produced the value and never the layer that consumes it.

     Returns the cell TEXT and TITLE for a night's payload. It reads `vdCorr` and never decides with
     it: the tier stays the caller's, on raw drift, because promoting on corrected drift is the
     owner's scientific call (see (2) above). */
  function verdictCell(m) {
    if (!m || !m.vd) return { text: '', title: '' };
    var t = m.vd.label;
    /* THE NUMBER BESIDE THE LABEL OWES THE SAME ABSENCE TEST AS THE LABEL. `isFinite(cp.driftRange)` alone
       printed the one-bin 0 beside "DRIFT NOT MEASURED" — the refusal and the fabricated-looking number on
       one line. `driftStatOf` decides measurability once; a null `rangeMs` omits the figure. */
    var dg = driftStatOf(m.cp),
      dgCorr = driftStatOf(m.cpCorr);
    /* 🔴 THE FIGURE NAMES ITS STATISTIC NOW (Tern batch 14, G-4). `rangeMs` is the RANGE of the 5-min lag
       medians, and `DRIFT_MAX_MS` has judged `stepP95` since 2026-08-10 — so `FEASIBLE · 22ms` put a
       diagnostic beside a label decided on a different number, with nothing on the line to say which of
       the two the reader was looking at. One word in the text, and the title states the quantity the bar
       actually weighed, with its bar. The numbers are untouched; only their names are new. */
    if (m.cp && m.cp.ok && Number.isFinite(dg.rangeMs)) t += ' \u00b7 range ' + dg.rangeMs.toFixed(0) + 'ms';
    if (m.cpCorr && m.cpCorr.ok && Number.isFinite(dgCorr.rangeMs)) t += ' \u2192 ' + dgCorr.rangeMs.toFixed(0) + 'ms\u2726';
    var hasCorr = !!(m.vdCorr && m.vdCorr.label);
    if (hasCorr) t += ' \u00b7 corrected(floor): ' + m.vdCorr.label;
    var title =
      'primary verdict on ' +
      (m.driftSource || 'raw') +
      ' drift: ' +
      m.vd.label +
      '\n' +
      (hasCorr
        ? 'arrival-floor-corrected verdict: ' + m.vdCorr.label + (m.vdCorr.label === m.vd.label ? ' (agrees)' : ' (DIFFERS from primary)')
        : 'arrival-floor-corrected verdict: not available for this night') +
      '\n' +
      (dg.stat
        ? 'the bar judged ' + dg.name + ': ' + dg.ms.toFixed(0) + ' ms against ' + PAT_GATE.DRIFT_MAX_MS + ' ms. The figure beside the label is the range of the 5-min lag medians.'
        : dg.reason || 'no drift statistic was measurable');
    return { text: t, title: title, differs: hasCorr && m.vdCorr.label !== m.vd.label };
  }

  /* ── §∅ AT THE AGGREGATE LAYER ──────────────────────────────────────────────────────────────────
     #3203 gave every PER-NIGHT PAT quantity a reason sibling, written where the absence is made.
     The corpus-level medians ABOVE those quantities kept the older shape. The page filtered each
     night through a bare `isFinite` and took `median()` of what survived, so an aggregate over
     nothing published `"NaN"` in a card value, `"Infinity–-Infinity"` in a sub-line and — worst —
     the in-range verdict `wander · NON-LINEAR — needs continuous correction` from a card that had
     measured ZERO nights. §∅ forbids exactly that: absence is never a default and never an
     in-range sentinel.

     `coverStat` is the same remedy one layer up. It returns the subset, its COVERAGE and a reason
     that is non-null only when the statistic refuses, so the cards, the conclusion sentence and the
     download JSON read one source and cannot disagree about one absence.

     §∅'s two arms stay apart deliberately. `n === 0` REFUSES: `value` is NaN and `reason` names the
     quantity and the population it had. `0 < n < nTotal` is reduced COVERAGE: the value IS
     published, `n` and `nTotal` sit beside it and `reason` stays null. A caller can show coverage
     however it likes and can never read a refusal as a number.

     ⚠️ The keep test is `Number.isFinite`, never the global. `isFinite(null)` is TRUE, and §∅
     requires an unmeasured value to BE null, so the bare form admits the one shape it must reject
     and coerces it to 0 — a refused measurement becomes a zero in a published median. Measured at
     this ref: `floorSync.bufferingDiffMs` is written `null` by `pat-feasibility-worker.js`, and
     every call site reaching it is gated on the same condition the producer uses, so the bare
     filter has never yet been wrong here. It was one guard away from being wrong, which is the
     whole of row `2026-09-28-bare-isfinite-admits-the-null-that-absence-is-null-requires`. */
  function _medOf(sorted) {
    var m = sorted.length >> 1;
    return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  }
  function coverStat(rows, f, label) {
    var src = rows || [],
      vals = [];
    for (var i = 0; i < src.length; i++) {
      var v = f(src[i]);
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    var n = vals.length,
      nTotal = src.length;
    vals.sort(function (x, y) {
      return x - y;
    });
    return {
      n: n,
      nTotal: nTotal,
      covered: n === nTotal,
      values: vals,
      value: n ? _medOf(vals) : NaN,
      min: n ? vals[0] : NaN,
      max: n ? vals[n - 1] : NaN,
      reason: n ? null : (label || 'statistic') + ' not measurable: 0 of ' + nTotal + ' night' + (nTotal === 1 ? '' : 's') + ' published one'
    };
  }

  /* ── §∅ SAMPLE-VALIDITY-ENVELOPE §3.2 — THE SIDECAR CONSUMED, NOT MERELY CARRIED ─────────────────
     `…RUNS.txt` names the spans where the stream measured nothing. A fiducial detected inside one is
     not a beat: it is the detector's answer to a rail. Handing the sidecar to the parser and then
     reading the samples anyway is the half-wired shape — the bytes reach the record, no output moves,
     and every green test stays green. These helpers are the consuming end. They live in pat-gate.js
     rather than in the worker for the reason `sharedClock` moved here before them: a criterion inside
     a Worker cannot be executed by a test without hand-extraction. Spans arrive in SAMPLES, as the
     box wrote them, and are never converted to time until the second counting below. */
  function runRanges(spans) {
    var out = [];
    if (!spans || !spans.length) return out;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (!sp || !(sp.n > 0) || !isFinite(sp.first)) continue;
      out.push([sp.first, sp.first + sp.n - 1]);
    }
    out.sort(function (a, b) {
      return a[0] - b[0];
    });
    return out;
  }
  /* A CURSOR, not a membership test per position. A rail-heavy night emits thousands of runs and
     carries tens of thousands of beats, so the pairwise form is a 10^8 inner loop on exactly the
     recordings this exists for. Both sides are ascending, so one walk answers every position.
     ⚠️ The returned predicate is STATEFUL: it requires ascending input and is single-use. */
  function inRunsCursor(ranges) {
    var k = 0;
    return function (x) {
      while (k < ranges.length && ranges[k][1] < x) k++;
      return k < ranges.length && x >= ranges[k][0];
    };
  }
  function dropInRuns(positions, ranges) {
    var n = positions ? positions.length : 0;
    if (!n || !ranges || !ranges.length) return { kept: positions || [], nRaw: n, nDropped: 0, applied: false };
    var hit = inRunsCursor(ranges),
      kept = [];
    for (var i = 0; i < n; i++) if (!hit(positions[i])) kept.push(positions[i]);
    return { kept: kept, nRaw: n, nDropped: n - kept.length, applied: true };
  }
  /* The ranges BOTH lists cover. Used to answer "every optical channel was pinned here" without
     re-deriving it per beat: two sorted, disjoint lists walk in one pass. */
  function intersectRuns(a, b) {
    var out = [],
      i = 0,
      j = 0;
    if (!a || !b) return out;
    while (i < a.length && j < b.length) {
      var lo = Math.max(a[i][0], b[j][0]),
        hi = Math.min(a[i][1], b[j][1]);
      if (lo <= hi) out.push([lo, hi]);
      if (a[i][1] < b[j][1]) i++;
      else j++;
    }
    return out;
  }
  /* The whole seconds the runs cover, keyed EXACTLY as `dropArtifactPeaks` keys its own set
     (absolute second from `t0Ms`), so the two can be unioned. Any other key makes the union a
     concatenation that double-counts.
     `timeAt` (OPTIONAL, LAST) gives the time of a row on the axis the beats use. The runs are then read
     row by row, so a hole inside a run adds no second: `durSec` counts no row there either. */
  function runSeconds(ranges, fs, t0Ms, timeAt) {
    var out = new Set();
    if (!ranges || !ranges.length || !(fs > 0)) return out;
    /* A start or an edge that is not finite makes the loop below endless (Infinity) or empty (NaN), and an
       empty set reads as "no blanked time". No shipped caller sends one; it refuses by name. */
    if (t0Ms != null && !isFinite(t0Ms)) throw new Error('runSeconds: the start time is not finite');
    var t0 = t0Ms || 0;
    for (var i = 0; i < ranges.length; i++) {
      if (!isFinite(ranges[i][0]) || !isFinite(ranges[i][1])) throw new Error('runSeconds: run ' + i + ' has an edge that is not finite');
      if (timeAt) {
        for (var p = ranges[i][0]; p <= ranges[i][1]; p++) {
          var at = timeAt(p);
          if (!isFinite(at)) throw new Error('runSeconds: row ' + p + ' has a time that is not finite');
          out.add(Math.floor(at / 1000));
        }
        continue;
      }
      var a = Math.floor((t0 + (ranges[i][0] / fs) * 1000) / 1000),
        b = Math.floor((t0 + (ranges[i][1] / fs) * 1000) / 1000);
      for (var sec = a; sec <= b; sec++) out.add(sec);
    }
    return out;
  }

  /* THE MOVEMENT OF THE ARRIVAL FLOORS, for the card beside the corrected figures of both PAT pages.
     `legs`: [{ name, leg }] with the worker's `moved`, `movesJudged` and `moveLimitMs`; a leg that is absent or has
     no floor is left out. `baseMs` is the limit of a quiet stream: a leg with a higher limit is less sensitive, so
     the card says what can stay in (0.7 of the limit, measured on made-up nights). `n` is null when no leg could be judged (∅ — not 0 windows). */
  function floorMoveOf(legs, baseMs) {
    var n = null,
      limited = false,
      parts = [],
      raised = [];
    (legs || []).forEach(function (x) {
      var L = x.leg;
      if (!L || L.moved == null) return;
      if (!L.movesJudged) {
        limited = true;
        parts.push(x.name + ' not judged (too few minutes of arrivals)');
        return;
      }
      n = n == null ? L.moved : n + L.moved;
      if (L.moved) limited = true;
      if (L.moveLimitMs > baseMs) {
        limited = true;
        raised.push(x.name + ' up to about ' + Math.round(0.7 * L.moveLimitMs) + ' ms');
      }
      parts.push(x.name + ' ' + L.moved + ' of ' + L.windows + ' (limit ' + Math.round(L.moveLimitMs) + ' ms)');
    });
    if (!parts.length) return null;
    return {
      n: n,
      limited: limited,
      text:
        'floor windows refused as floor-moved: ' +
        parts.join(' · ') +
        '. A host-clock step moves about 14 minutes of this corrected axis, so the beats near it go out. A long gap can read as a step. A step below the limit stays in' +
        (raised.length ? ', and the noise of a stream raised its limit here: the lag error that can stay is, for ' + raised.join(' and ') : '') +
        '. A step in the first or the last 5 minutes can also stay in, because the map cannot judge them.'
    };
  }

  root.PATGate = {
    PAT_GATE: PAT_GATE,
    verdict: verdict,
    verdictCell: verdictCell,
    worstAxis: worstAxis,
    sharedClock: sharedClock,
    overlapOf: overlapOf,
    timeHoles: timeHoles,
    seamsOf: seamsOf,
    seamUnion: seamUnion,
    floorMoveOf: floorMoveOf,
    simultaneityWhy: simultaneityWhy,
    dropArtifactPeaks: dropArtifactPeaks,
    runRanges: runRanges,
    inRunsCursor: inRunsCursor,
    dropInRuns: dropInRuns,
    intersectRuns: intersectRuns,
    runSeconds: runSeconds,
    ARTIFACT_CONF_MIN: ARTIFACT_CONF_MIN,
    driftStats: driftStats,
    driftStatOf: driftStatOf,
    pickFocusNight: pickFocusNight,
    coverStat: coverStat,
    BIN_MATCH_MIN: BIN_MATCH_MIN,
    BIN_BEATS_MIN: BIN_BEATS_MIN,
    SC_RATE_TOL: SC_RATE_TOL,
    SC_MIN_OVERLAP_MIN: SC_MIN_OVERLAP_MIN,
    VERSION: '1.6.0'
  };
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
