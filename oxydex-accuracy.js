/*
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 */
/* ════ OxyDex · Accuracy Harness — OxyAccuracy (oxydex-accuracy.js) ══════════════════════════════════
   Harness machinery for the OxyDex math-correctness validation (Targets 1–2 of the
   reframed accuracy design). NOT shipped metrics: this module exists so the test
   suite can measure how OxyDex's DSP behaves, following the suite's convention
   that measurement lives in a DSP module and tests assert on it.

   Two pure functions, both absence-contract-clean:

     injectBias(series, biasPct)
       Adds biasPct (±) to every measured SpO₂ sample. Results clamp to [0, 100]
       (real sensors saturate; an unclamped +4% on a 98% sample would be a
       non-physical 102%). Null samples stay null — the absence contract holds
       under injection. An input sample outside [0, 100] or not finite is no
       saturation reading, so it is returned as null, never clamped.

     sensitivityReport(baseMetrics, biasedMetrics, biasPct)
       Compares two plain metric objects (as extracted from OxyDex DSP output)
       and returns per-metric deltas, boundary crossings, and masked/phantom
       event counts. This is the DSP-layer consequence of sensor bias: it
       quantifies fragility, it does not make OxyDex robust to bias.

   Layer boundary (the reframe): OxyDex receives SpO₂ from a wearable and computes
   metrics from it. It never sees arterial blood. Validating OxyDex against ABG
   would test the sensor, not the software. These functions test the calculator:
   its arithmetic (Target 1, via the real DSP entry points) and how wrong inputs
   propagate (Target 2, via injectBias + sensitivityReport).

   Dual-mode like the other DSP modules: the IIFE attaches window.OxyAccuracy for
   the classic co-load (both test runners), and the ESM re-export below serves
   the owned bundles. Plain global script otherwise — no imports.
   ══════════════════════════════════════════════════════════════════════════════════ */

(function (/** @type {any} */ root) {
  'use strict';

  var OxyAccuracy = {};

  /* ── injectBias ────────────────────────────────────────────────────────────
     series: array of SpO₂ samples — each element is a number, null, or an
             object with a numeric/null `spo2` field (a DSP row). Objects are
             shallow-copied; the input is never mutated.
     biasPct: the systematic bias to add, in percentage points (e.g. +2, -4).
     Returns a new array. Every measured sample moves by biasPct, clamped to
     [0, 100]. Null (absent) samples are returned as null / with spo2: null —
     bias is never invented for missing data. */

  function clamp100(v) {
    if (v == null) return null;
    if (typeof v !== 'number' || Number.isNaN(v)) return null;
    if (v < 0) return 0;
    if (v > 100) return 100;
    return v;
  }

  /* The clamp is for the SUM: a real sample that the bias pushes past a limit saturates there.
     A sample that is already outside 0 to 100, or not finite, is no saturation reading, so it
     stays absent and never becomes the legal value 0 or 100 (§∅; residue row
     2026-12-23-the-oxydex-accuracy-harness-compares-five-cases-wrongly, case 4). */
  function biasValue(v, biasPct) {
    if (v == null) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) return null;
    return clamp100(v + biasPct);
  }

  OxyAccuracy.injectBias = function (series, biasPct) {
    if (!Array.isArray(series)) return null;
    if (typeof biasPct !== 'number' || Number.isNaN(biasPct)) return null;
    /* An infinite bias is no shift: it would push each measured sample to the legal value 0 or
       100. Each sample is then absent, and a row keeps its other fields (residue row
       2026-12-24, Tern #24884 F3). */
    var finiteBias = Number.isFinite(biasPct);
    return series.map(function (s) {
      if (!finiteBias) {
        if (s != null && typeof s === 'object' && 'spo2' in s) {
          var gone = {};
          for (var g in s) {
            if (Object.prototype.hasOwnProperty.call(s, g)) gone[g] = s[g];
          }
          gone.spo2 = null;
          return gone;
        }
        return null;
      }
      if (s == null) return null;
      if (typeof s === 'number') return biasValue(s, biasPct);
      if (typeof s === 'object' && 'spo2' in s) {
        var copy = {};
        for (var k in s) {
          if (Object.prototype.hasOwnProperty.call(s, k)) copy[k] = s[k];
        }
        copy.spo2 = biasValue(s.spo2, biasPct);
        return copy;
      }
      return null;
    });
  };

  /* ── sensitivityReport ─────────────────────────────────────────────────────
     baseMetrics / biasedMetrics: plain objects of scalar metrics as extracted
       from OxyDex DSP output on the clean and the biased series, e.g.
         { odi3: 8.0, odi4: 3.1, nadir: 91, t90: 5.2, events: [...] }
       Values may be numbers or null. The `events` key, when present, holds an
       array of desaturation events, each with at least `startSec`/`endSec`
       (or an `id`); it is compared separately, not as a scalar.
     biasPct: the bias level that produced biasedMetrics (for the report).
     Returns:
       {
         method: 'injectBias clamp [0,100], nulls preserved; +bias masks, -bias invents',
         biasPct: <number>,
         deltas: { <metric>: { base, biased, absDelta, relDelta, boundaryCross } },
         maskedEvents: [<event ids>],    // in base, gone under +bias
         phantomEvents: [<event ids>],   // absent in base, appear under -bias
         uncomparedEvents: [{ id, side }], // neither an id nor an interval — nothing to compare it with
         nMasked: <number>, nPhantom: <number>, nUncompared: <number>,
         nJoined: <biased events that two or more base events match>,
         nSplit: <base events that two or more biased events match>,
           // the five counts are null when either event list is absent
         eventsReason: null | 'no-base-events' | 'no-biased-events' | 'no-event-lists',
         reason: null | 'no-base-metrics' | 'no-biased-metrics' | 'no-shared-metric'
                                         // non-null = nothing was compared
       }
     Events match by an overlap of spans in one unit (seconds, else indexes), and by id
     equality only when no such span is shared. A match is many to many. An event that carries neither
     an id nor an interval is named in uncomparedEvents — it is never counted as a removal
     and an invention at once.
     Absence rules: absDelta is null when either side is null. relDelta is null
     when base is null, 0, or biased is null — never 0/0 = 0. boundaryCross is
     null when the delta is null. A delta's reason is 'non-finite-base' or 'non-finite-biased'
     when a side is infinite; that side then reads null. */

  var BOUNDARIES = {
    /* ODI severity bands (/h). Metric names starting with 'odi' use these. */
    odi: [5, 15, 30],
    /* Hypoxemia threshold. */
    nadir: [88],
    minspo2: [88],
    /* Time-below-90% fraction (percent of night). */
    t90: [10]
  };

  function boundaryKey(name) {
    var n = String(name).toLowerCase();
    if (n.indexOf('odi') === 0) return 'odi';
    if (n === 'nadir' || n === 'minspo2' || n === 'min_spo2') return 'nadir';
    if (n === 't90' || n === 'ct90') return 't90';
    return null;
  }

  /* A limit opens the band above it: ODI 5 is in the 5 to 15 band, so 5 to 5.1 crosses nothing.
     Each limit that the move passes is named in `boundaries`, in the order of the move; the first
     one keeps the old `boundary` field (residue row 2026-12-23-the-oxydex-accuracy-harness-
     compares-five-cases-wrongly, case 3). */
  function crossesBoundary(base, biased, bounds) {
    var passed = [];
    for (var i = 0; i < bounds.length; i++) {
      var b = bounds[i];
      if (base < b !== biased < b) passed.push(b);
    }
    if (!passed.length) return null;
    var up = biased > base;
    passed.sort(function (x, y) {
      return up ? x - y : y - x;
    });
    return { boundary: passed[0], boundaries: passed, crossings: passed.length, from: base, to: biased, direction: up ? 'up' : 'down' };
  }

  function eventId(ev, idx) {
    if (ev && (typeof ev.id === 'string' || typeof ev.id === 'number')) return String(ev.id);
    if (ev && ev.startSec != null && ev.endSec != null) return ev.startSec + '-' + ev.endSec;
    if (ev && ev.startIdx != null && ev.endIdx != null) return ev.startIdx + '-' + ev.endIdx;
    return 'idx-' + idx;
  }

  /* A span in seconds and a span in row indexes are two units, so two events compare only in a
     unit that both carry: seconds first, then indexes (case 5 of the residue row). */
  function spanIn(ev, unit) {
    if (!ev) return null;
    var a0 = unit === 'sec' ? ev.startSec : ev.startIdx;
    var a1 = unit === 'sec' ? ev.endSec : ev.endIdx;
    /* A span is present only when its two ends are finite numbers: NaN never equals itself, so a
       NaN span matched nothing, not even the same event (row 2026-12-24-an-event-with-a-nan-span-
       is-lost-and-invented-at-once). */
    return typeof a0 === 'number' && typeof a1 === 'number' && Number.isFinite(a0) && Number.isFinite(a1) ? [a0, a1] : null;
  }

  /* An end before its start is no span, and the event cannot match itself. It is refused with a
     reason and named in uncomparedEvents (row 2026-12-24-an-event-with-a-reversed-span-does-not-
     match-itself). */
  function reversedSpan(ev) {
    var units = ['sec', 'idx'];
    for (var u = 0; u < units.length; u++) {
      var sp = spanIn(ev, units[u]);
      if (sp && sp[0] > sp[1]) return true;
    }
    return false;
  }

  function sharedSpans(a, b) {
    var units = ['sec', 'idx'];
    for (var u = 0; u < units.length; u++) {
      var sa = spanIn(a, units[u]);
      var sb = spanIn(b, units[u]);
      if (sa && sb) return [sa, sb];
    }
    return null;
  }

  function hasId(ev) {
    return !!(ev && (typeof ev.id === 'string' || typeof ev.id === 'number'));
  }

  function hasInterval(ev) {
    return !!(spanIn(ev, 'sec') || spanIn(ev, 'idx'));
  }

  /* When two events carry a span in one unit, the span decides: an id from a run is the place of
     the event in that run's list, so id 1 of the clean run and id 1 of the biased run can be two
     different desaturations. The id decides only when no shared span exists (case 1 of the
     residue row 2026-12-23-the-oxydex-accuracy-harness-compares-five-cases-wrongly). */
  function sameEvent(a, b) {
    var sp = sharedSpans(a, b);
    if (sp) return sp[0][0] <= sp[1][1] && sp[1][0] <= sp[0][1];
    return hasId(a) && hasId(b) && String(a.id) === String(b.id);
  }

  OxyAccuracy.sensitivityReport = function (baseMetrics, biasedMetrics, biasPct) {
    var report = {
      method: 'injectBias clamp [0,100], nulls preserved; +bias masks desaturations, -bias invents them',
      biasPct: typeof biasPct === 'number' && !Number.isNaN(biasPct) ? biasPct : null,
      deltas: {},
      maskedEvents: [],
      phantomEvents: [],
      uncomparedEvents: [],
      nMasked: 0,
      nPhantom: 0,
      nUncompared: 0,
      nJoined: 0,
      nSplit: 0,
      eventsReason: null,
      reason: null
    };
    // A report with no comparison in it is not a clean one, so it says why (§∅).
    if (baseMetrics == null || typeof baseMetrics !== 'object') {
      report.reason = 'no-base-metrics';
      return report;
    }
    if (biasedMetrics == null || typeof biasedMetrics !== 'object') {
      report.reason = 'no-biased-metrics';
      return report;
    }

    var keys = {};
    var k;
    for (k in baseMetrics) {
      if (Object.prototype.hasOwnProperty.call(baseMetrics, k) && k !== 'events') keys[k] = true;
    }
    for (k in biasedMetrics) {
      if (Object.prototype.hasOwnProperty.call(biasedMetrics, k) && k !== 'events') keys[k] = true;
    }
    for (k in keys) {
      var base = baseMetrics[k];
      var biased = biasedMetrics[k];
      /* An infinite value is no measurement: it gave NaN deltas and a crossing of every limit.
         It is refused with a named reason (Tern #24884 F2). */
      var bInf = typeof base === 'number' && (base === Infinity || base === -Infinity);
      var dInf = typeof biased === 'number' && (biased === Infinity || biased === -Infinity);
      var bNum = typeof base === 'number' && Number.isFinite(base) ? base : null;
      var dNum = typeof biased === 'number' && Number.isFinite(biased) ? biased : null;
      var absDelta = bNum == null || dNum == null ? null : dNum - bNum;
      var relDelta = bNum == null || bNum === 0 || dNum == null ? null : (dNum - bNum) / Math.abs(bNum);
      var boundaryCross = null;
      var bk = boundaryKey(k);
      if (absDelta != null && bk && BOUNDARIES[bk === 'odi' ? 'odi' : bk]) {
        var bounds = bk === 'odi' ? BOUNDARIES.odi : BOUNDARIES[bk];
        boundaryCross = crossesBoundary(bNum, dNum, bounds);
      }
      report.deltas[k] = {
        base: bNum,
        biased: dNum,
        absDelta: absDelta,
        relDelta: relDelta,
        boundaryCross: boundaryCross,
        reason: bInf ? 'non-finite-base' : dInf ? 'non-finite-biased' : null
      };
    }

    /* Event-list comparison: masked = in base, gone in biased; phantom = the reverse.
       Events match by a shared span, else by id. An unmatched event holding neither an id
       nor an interval has no identity to report a difference about, so it is named uncompared
       instead of being counted as a removal AND an invention. */
    /* An absent event list is not an empty one: the run reported no events at all, so no event
       can be called masked or invented against it. The counts are null and eventsReason names the
       absent side (Tern #24884 F1). */
    var hasBaseList = Array.isArray(baseMetrics.events);
    var hasBiasedList = Array.isArray(biasedMetrics.events);
    if (!hasBaseList || !hasBiasedList) {
      report.eventsReason = !hasBaseList && !hasBiasedList ? 'no-event-lists' : !hasBaseList ? 'no-base-events' : 'no-biased-events';
      report.nMasked = report.nPhantom = report.nUncompared = report.nJoined = report.nSplit = null;
      if (
        !Object.keys(report.deltas).some(function (d) {
          return report.deltas[d].absDelta !== null;
        })
      )
        report.reason = 'no-shared-metric';
      return report;
    }
    var baseEvents = baseMetrics.events;
    var biasedEvents = biasedMetrics.events;
    /* A match is not one to one. Two clean events that the bias joins into one are both still
       there, and one clean event that the bias splits in two invents nothing, so each side counts
       every counterpart. The joins and the splits are counted on their own (case 2 of the row). */
    var matchedBiased = [];
    var i, j;
    var baseHits = [];
    var biasedHits = [];
    for (i = 0; i < baseEvents.length; i++) baseHits[i] = 0;
    for (j = 0; j < biasedEvents.length; j++) biasedHits[j] = 0;
    for (i = 0; i < baseEvents.length; i++) {
      if (reversedSpan(baseEvents[i])) continue;
      for (j = 0; j < biasedEvents.length; j++) {
        if (reversedSpan(biasedEvents[j])) continue;
        if (sameEvent(baseEvents[i], biasedEvents[j])) {
          baseHits[i]++;
          biasedHits[j]++;
        }
      }
    }
    /* A refused event can carry the id of an event on the other side. That event then has its
       counterpart, but no compare is possible, so it is not masked or invented. It goes to
       uncomparedEvents with the reason counterpart-reversed (Tern #24903). */
    var baseCounterpart = [];
    var biasedCounterpart = [];
    for (i = 0; i < baseEvents.length; i++) {
      for (j = 0; j < biasedEvents.length; j++) {
        var revA = reversedSpan(baseEvents[i]);
        var revB = reversedSpan(biasedEvents[j]);
        if (revA === revB || !hasId(baseEvents[i]) || !hasId(biasedEvents[j])) continue;
        if (String(baseEvents[i].id) !== String(biasedEvents[j].id)) continue;
        if (revA) biasedCounterpart[j] = true;
        else baseCounterpart[i] = true;
      }
    }
    var matchedBase = [];
    for (i = 0; i < baseEvents.length; i++) matchedBiased[i] = baseHits[i] > 0;
    for (j = 0; j < biasedEvents.length; j++) matchedBase[j] = biasedHits[j] > 0;
    report.nSplit = baseHits.filter(function (n) {
      return n > 1;
    }).length;
    report.nJoined = biasedHits.filter(function (n) {
      return n > 1;
    }).length;
    for (i = 0; i < baseEvents.length; i++) {
      if (matchedBiased[i]) continue;
      if (reversedSpan(baseEvents[i])) report.uncomparedEvents.push({ id: eventId(baseEvents[i], i), side: 'base', reason: 'reversed-span' });
      else if (baseCounterpart[i]) report.uncomparedEvents.push({ id: eventId(baseEvents[i], i), side: 'base', reason: 'counterpart-reversed' });
      else if (hasId(baseEvents[i]) || hasInterval(baseEvents[i])) report.maskedEvents.push(eventId(baseEvents[i], i));
      else report.uncomparedEvents.push({ id: eventId(baseEvents[i], i), side: 'base' });
    }
    for (j = 0; j < biasedEvents.length; j++) {
      if (matchedBase[j]) continue;
      if (reversedSpan(biasedEvents[j])) report.uncomparedEvents.push({ id: eventId(biasedEvents[j], j), side: 'biased', reason: 'reversed-span' });
      else if (biasedCounterpart[j]) report.uncomparedEvents.push({ id: eventId(biasedEvents[j], j), side: 'biased', reason: 'counterpart-reversed' });
      else if (hasId(biasedEvents[j]) || hasInterval(biasedEvents[j])) report.phantomEvents.push(eventId(biasedEvents[j], j));
      else report.uncomparedEvents.push({ id: eventId(biasedEvents[j], j), side: 'biased' });
    }
    report.nMasked = report.maskedEvents.length;
    report.nPhantom = report.phantomEvents.length;
    report.nUncompared = report.uncomparedEvents.length;
    /* Two event lists that are present are a comparison, two empty ones among them. */
    return report;
  };

  /* Expose the boundary table for tests that want to assert the contract. */
  OxyAccuracy.BOUNDARIES = BOUNDARIES;

  root.OxyAccuracy = OxyAccuracy;
})(/** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this));

// ESM-MIGRATION: dual-mode re-export like the other DSP modules. The IIFE above
// attaches OxyAccuracy to the shared root (classic co-load); this lets ESM
// consumers import it directly.
export const OxyAccuracy = typeof globalThis !== 'undefined' ? globalThis.OxyAccuracy : null;
