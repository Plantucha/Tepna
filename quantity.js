/*
 * quantity.js — Tepna boundary-only units-as-quantities (CORE, brief Phase 6)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * Enforce CLAUDE.md §Units STRUCTURALLY: SI/metric is canonical; conversion
 * happens ONLY at the I/O edge; you cannot add mmHg to bpm. A Quantity is a
 * tagged { value, unit, dim } — math stays in metric, imperial is a thin
 * presentation layer (brief §6). Adopt at the adapter boundary first (frames
 * carry SI), then the profile/display layer.
 *
 * ⚠ FIRST CONCRETE TARGET (independent review §8 item 1 — highest-value catch):
 * the Baevsky SI/CSI unit guard. HRVDex's d_si / d_csi read Mode / MxDMn straight
 * from the Welltory summary columns and ASSUME SECONDS with no bound. A vendor
 * export in MILLISECONDS mis-scales d_si by up to 10⁶× (it divides by BOTH
 * Mode·MxDMn) and d_csi by ~10³× — "plausible but wrong", exactly what the Clock
 * Contract prevents for time, now on amplitudes. `guardBaevsky()` here is the
 * pure boundary guard; wire it at the HRVDex summary-CSV ingest in HRVDex's
 * Phase-9 pass (a node edit → gated) so every future summary vendor inherits it.
 * DOM-free; loadable in node:vm.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // dimension of each known unit — adding across dimensions is forbidden.
  var DIM = {
    kg: 'mass',
    lb: 'mass',
    cm: 'length',
    m: 'length',
    in: 'length',
    ft: 'length',
    C: 'temp',
    F: 'temp',
    s: 'time',
    ms: 'time',
    'mmol/L': 'glucose',
    'mg/dL': 'glucose',
    bpm: 'rate',
    mmHg: 'pressure',
    '%': 'fraction',
    'mL/kg/min': 'vo2'
  };
  // canonical (metric/SI) unit per dimension — the single source of truth.
  var CANON = { mass: 'kg', length: 'm', temp: 'C', time: 's', glucose: 'mmol/L' };

  /* QU-1 — a unit is KNOWN when the vocabulary above names it. A named unit outside the vocabulary
     has no scale: `lbs` read as "already metric" stored 176 kg for a person of 80 kg, and the
     quantity became dimensionless. Such a value is absent (`null`), and the Quantity carries the
     reason `unknown-unit`. A call with NO unit (null or undefined) is a declared dimensionless
     number and passes. The own-property test keeps `toString` and `constructor` out of the vocabulary. */
  function knownUnit(unit) {
    return typeof unit === 'string' && Object.prototype.hasOwnProperty.call(DIM, unit);
  }
  function unitRefused(unit) {
    return unit != null && !knownUnit(unit);
  }

  /* SPN-1 §∅ — A VALUE THAT IS NOT A NUMBER IS ABSENT, AND THE REFUSAL CARRIES ITS OWN NAME.
     `isFinite` COERCES its argument: `isFinite('')` is true and `'' * 0.45359237` is 0, so an empty
     vendor cell stored 0 kg — a measured weight the file never held, at the one boundary §📏 permits a
     conversion. A boolean stored 0.45 kg the same way, and an array reached the already-metric arm and
     fell out as an array. The guard reads the TYPE first, so only a real number converts. */
  function valueRefused(value) {
    if (value == null) return 'absent-value';
    if (typeof value !== 'number') return 'non-numeric-value';
    if (!isFinite(value)) return 'non-finite-value';
    return null;
  }

  // → metric. Pure boundary conversion; never call mid-computation.
  function toMetric(value, unit) {
    if (valueRefused(value)) return null;
    if (unitRefused(unit)) return null;
    switch (unit) {
      case 'lb':
        return value * 0.45359237; // → kg
      case 'in':
        return value * 0.0254; // → m
      case 'ft':
        return value * 0.3048; // → m
      case 'cm':
        return value / 100; // → m
      case 'F':
        return ((value - 32) * 5) / 9; // → °C
      case 'ms':
        return value / 1000; // → s
      case 'mg/dL':
        return value / 18.0182; // → mmol/L (glucose)
      case 'kg':
      case 'm':
      case 'C':
      case 's':
      case 'mmol/L':
        return value; // already metric
      default:
        return value; // dimensionless / already-canonical clinical units
    }
  }
  // metric → an imperial/display unit, for the display switch ONLY (read field,
  // convert to metric immediately for math, convert back only to render).
  function toDisplay(metricValue, unit) {
    if (valueRefused(metricValue)) return null;
    if (unitRefused(unit)) return null;
    switch (unit) {
      case 'lb':
        return metricValue / 0.45359237;
      case 'in':
        return metricValue / 0.0254;
      case 'ft':
        return metricValue / 0.3048;
      case 'cm':
        return metricValue * 100;
      case 'F':
        return (metricValue * 9) / 5 + 32;
      case 'ms':
        return metricValue * 1000;
      case 'mg/dL':
        return metricValue * 18.0182;
      default:
        return metricValue;
    }
  }

  // A tagged quantity stored ALWAYS in its canonical metric unit.
  function Quantity(value, unit) {
    if (!(this instanceof Quantity)) return new Quantity(value, unit);
    var dim = knownUnit(unit) ? DIM[unit] : 'dimensionless';
    var canon = CANON[dim] || unit;
    this.dim = dim;
    this.unit = canon; // stored canonical
    this.value = toMetric(value, unit); // stored metric value
    this.reason = unitRefused(unit) ? 'unknown-unit' : valueRefused(value); // QU-1, SPN-1 — why `value` is null
  }
  Quantity.prototype.as = function (unit) {
    if ((knownUnit(unit) ? DIM[unit] : 'dimensionless') !== this.dim) throw new Error('dimension mismatch: cannot express ' + this.dim + ' as ' + unit);
    return toDisplay(this.value, unit);
  };
  Quantity.prototype.add = function (other) {
    if (!(other instanceof Quantity)) throw new Error('add expects a Quantity');
    if (other.dim !== this.dim) throw new Error('dimension mismatch: cannot add ' + this.dim + ' + ' + other.dim);
    // §∅: absence propagates — a null operand yields a null sum, never the surviving operand
    // (JS `null + 5 === 5` would silently fabricate a measured value from an unmeasured one).
    if (this.value == null || other.value == null) {
      var sum = new Quantity(null, this.unit);
      /* SPN-1 — the sum is absent BECAUSE an operand was. The constructor reads its own argument, so
         it would name the sum `absent-value` and lose why the sum holds nothing. */
      sum.reason = 'absent-operand';
      return sum;
    }
    return new Quantity(this.value + other.value, this.unit);
  };

  /* ── Baevsky SI/CSI unit guard ────────────────────────────────────────────
     Mode (most-frequent RR) and MxDMn (RR variation range) are physiologically
     RR-derived → in SECONDS they are O(0.1–2). In MILLISECONDS they are O(100–
     2000). The two bands are cleanly separable (an RR-derived seconds value is
     always < ~3; a ms value always > ~50), so a single threshold disambiguates.
       asSecondsRR(v) → seconds, dividing by 1000 iff v landed in the ms band.
       guardBaevsky(mode, mxdmn, meanRR?) → { modeS, mxdmnS, assumedMs, modeAssumedMs,
                                     mxdmnAssumedMs, flagged, modeFlagged, mxdmnFlagged,
                                     refused, settledBy, reason }
     `flagged` = the post-conversion value is outside a plausible RR range
     ([0.05, 3.0] s), or the unit of MxDMn came from `settledBy` → surface
     (never silently use), per the epistemic creed. `reason` says which. */
  var RR_MS_THRESHOLD = 10; // a seconds RR-quantity is < ~3; ms is > ~50 — 10 is a safe split
  var RR_MIN_S = 0.05,
    RR_MAX_S = 3.0;

  function asSecondsRR(v) {
    if (v == null || !isFinite(v)) return { valueS: null, assumedMs: false, flagged: true };
    var assumedMs = v >= RR_MS_THRESHOLD;
    var valueS = assumedMs ? v / 1000 : v;
    var flagged = !(valueS >= RR_MIN_S && valueS <= RR_MAX_S);
    return { valueS: valueS, assumedMs: assumedMs, flagged: flagged };
  }

  /* ── DERIVED-DISPERSION unit guard (DEEP-AUDIT-VI F5) ─────────────────────
     rMSSD, MxDMn and their siblings are NOT RR intervals — they are dispersion
     STATISTICS of RR, and their physiologic range CROSSES the RR threshold: a
     clinically real rMSSD of 8 ms (severe autonomic dysfunction) sits below
     RR_MS_THRESHOLD=10 and was classified as SECONDS, multiplied 1000×, and
     inverted the rendered clinical verdict (severe-low-HRV rendered green;
     measured +2.996 log-unit discontinuity between 10.0 and 9.9 ms). The
     statistic-appropriate split: a dispersion in SECONDS is ≤ ~0.3 (300 ms of
     rMSSD is already extreme); in MILLISECONDS it is ≥ ~1. 0.5 separates them
     in the clinically REAL domain — the residual boundary sits between 0.5 ms
     (sub-millisecond dispersion, not physiology) and 500 ms (equally not), so
     the discontinuity no longer lives where patients do. The plausibility band
     is likewise the dispersion band, not the RR band — under the RR band a
     CORRECT 38 ms → 0.038 s always flagged, so the flag carried no signal and
     call sites discarded it. */
  var DISP_MS_THRESHOLD = 0.5;
  var DISP_MIN_S = 0.0005,
    DISP_MAX_S = 0.5;
  /* From the threshold up to here a value is a possible one in either unit: 0.7 is a sub-millisecond
     dispersion, or a max-min of 700 ms. The guard still reads it as milliseconds, and says so with `flagged`. */
  var DISP_AMBIGUOUS_BELOW = 1;

  function asSecondsDispersion(v) {
    if (v == null || !isFinite(v)) return { valueS: null, assumedMs: false, flagged: true };
    var assumedMs = v >= DISP_MS_THRESHOLD;
    var valueS = assumedMs ? v / 1000 : v;
    var ambiguous = assumedMs && v < DISP_AMBIGUOUS_BELOW;
    var flagged = ambiguous || !(valueS >= DISP_MIN_S && valueS <= DISP_MAX_S);
    return { valueS: valueS, assumedMs: assumedMs, flagged: flagged };
  }

  /* 2026-12-23-baevsky-range-in-seconds-is-read-as-milliseconds — MODE SETTLES THE MxDMn UNIT.
     From DISP_MS_THRESHOLD up to below this limit, an MxDMn is a possible value in either unit: 1.2
     is a max-min of 1.2 s or of 1.2 ms. The dispersion guard alone read it as milliseconds, so Mode
     0.8 with MxDMn 0.7 (AMo50 40) gave an SI of 35,714 for 35.7, and MxDMn 1.2 gave 20,833 with no
     flag. Mode is an RR magnitude, and the unit of a plausible one is never in doubt. A seconds Mode reads the MxDMn as
     seconds, with the flag. A milliseconds Mode cannot settle it, because a known file form sends
     Mode in ms and MxDMn in s (Kestrel #20346, Ibis #20342): the guard gives no MxDMn and a named
     refusal. The limit 3 is Tern's (#20370 part 3).
     2026-12-23-hrvdex-csi-reads-ms-as-s-with-no-mode — WITH NO MODE, MEAN RR SETTLES IT. There is no
     index then, but MxDMn / Mean RR still needs the unit, and Mean RR is an RR interval too. The same
     rule applies. A plausible Mode comes first. A Mode outside the plausible RR range (0, 5 or 5000)
     settles nothing, so its row takes the path of Mean RR (QB-1, Tern #26398). With no plausible Mode
     and no plausible Mean RR, the band gives no MxDMn and a named refusal. */
  var BAEVSKY_MXDMN_UNSETTLED_BELOW = 3;
  var BAEVSKY_MXDMN_UNSETTLED = 'mxdmn-unit-unsettled-by-';

  function guardBaevsky(mode, mxdmn, meanRR) {
    /* Mode IS an RR magnitude (the most-frequent RR interval) — the RR guard is right for it.
       MxDMn is a dispersion (max−min of RR) — the RR guard misread every real MxDMn < 10 ms as
       seconds (d_csi 1000× high, verdict inverted with NO flag; d_si 1000× low). Each operand gets
       the guard for the quantity it actually is. */
    var m = asSecondsRR(mode),
      x = asSecondsDispersion(mxdmn),
      rr = asSecondsRR(meanRR),
      byMode = !m.flagged,
      witness = byMode ? m : rr,
      witnessName = byMode ? 'mode' : 'mean-rr',
      modeImplausible = m.valueS != null && m.flagged,
      refused = null,
      settledBy = null,
      why = null;
    if (x.valueS != null && mxdmn >= DISP_MS_THRESHOLD && mxdmn < BAEVSKY_MXDMN_UNSETTLED_BELOW) {
      if (witness.flagged || witness.assumedMs) {
        x = { valueS: null, assumedMs: false, flagged: true };
        if (!witness.flagged) {
          refused = 'ms-' + witnessName;
          why = 'the ' + (byMode ? 'Mode' : 'Mean RR') + ' of its row is in milliseconds';
        } else if (modeImplausible) {
          refused = 'implausible-mode';
          why = 'the Mode of its row is not plausible, and no plausible Mean RR stands beside it';
        } else if (rr.valueS != null) {
          refused = 'implausible-mean-rr';
          why = 'its row has no Mode, and the Mean RR is not plausible';
        } else {
          refused = 'absent-mode-and-mean-rr';
          why = 'its row has no Mode and no Mean RR';
        }
        refused = BAEVSKY_MXDMN_UNSETTLED + refused;
      } else {
        x = { valueS: mxdmn, assumedMs: false, flagged: true };
        settledBy = witnessName;
      }
    }
    return {
      modeS: m.valueS,
      mxdmnS: x.valueS,
      assumedMs: m.assumedMs || x.assumedMs,
      /* SPN-1 — WHICH OPERAND THE GUARD RESCALED. `assumedMs` is an OR over two independent guards,
         and HRVDex read it as a statement about both operands. A vendor file that sends Mode in
         milliseconds and MxDMn in seconds moves one operand, and the surface named two. Each guard's
         own verdict travels, so a surface can name the operand. */
      modeAssumedMs: m.assumedMs,
      mxdmnAssumedMs: x.assumedMs,
      flagged: m.flagged || x.flagged,
      modeFlagged: m.flagged,
      mxdmnFlagged: x.flagged,
      refused: refused,
      settledBy: settledBy, // 'mode' or 'mean-rr' when that interval gave MxDMn its unit, else null
      /* QB-2 — a unit that an interval settled is not a value outside its range, so each has its own text. */
      reason: refused
        ? 'Baevsky MxDMn between 0.5 and 3, and ' + why + ' — its unit is not settled, so no index'
        : settledBy && !modeImplausible
          ? 'Baevsky MxDMn between 0.5 and 3 is in seconds, because the ' + (byMode ? 'Mode' : 'Mean RR') + ' of its row is in seconds'
          : m.flagged || x.flagged
            ? 'Baevsky Mode/MxDMn outside its plausible range after unit normalization — value surfaced, not silently scaled'
            : null
    };
  }

  // Baevsky Stress Index from GUARDED (seconds) inputs — the canonical formula,
  // unit-safe. amo50 = AMo (% of RR in the modal bin). meanRRs in seconds.
  // AMo is a PERCENT by contract (1 < amo50 <= 100). A value ≤ 1 is ambiguous —
  // it may be a fraction (0.4 meaning 40%) or a true tiny percent — and a value
  // > 100 is an impossible percent; both REFUSE with a reason rather than
  // silently computing a 100×-wrong SI. `why` is an optional out-param; when
  // provided and the result is null, why.reason names the refusal.
  function baevskySI(amo50, modeS, mxdmnS, why) {
    function refuse(reason) {
      if (why) why.reason = reason;
      return null;
    }
    if (amo50 == null || modeS == null || mxdmnS == null) return refuse('missing-input');
    if (!isFinite(amo50) || !isFinite(modeS) || !isFinite(mxdmnS)) return refuse('non-finite-input');
    if (modeS <= 0 || mxdmnS <= 0) return refuse('non-positive-mode-or-mxdmn');
    if (amo50 > 100) return refuse('amo50-gt-100-not-a-percent');
    if (amo50 <= 1) return refuse('amo50-lte-1-ambiguous-fraction-or-percent');
    return amo50 / (2 * modeS * mxdmnS);
  }

  root.Quantity = Quantity;
  root.DexUnits = {
    Quantity: Quantity,
    toMetric: toMetric,
    toDisplay: toDisplay,
    knownUnit: knownUnit,
    valueRefused: valueRefused,
    DIM: DIM,
    CANON: CANON,
    asSecondsRR: asSecondsRR,
    asSecondsDispersion: asSecondsDispersion,
    guardBaevsky: guardBaevsky,
    baevskySI: baevskySI,
    RR_MS_THRESHOLD: RR_MS_THRESHOLD,
    DISP_MS_THRESHOLD: DISP_MS_THRESHOLD
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DexUnits;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
