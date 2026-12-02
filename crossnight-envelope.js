/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Ganglior · CROSS-NIGHT ENVELOPE  (crossnight-envelope.js)
   ────────────────────────────────────────────────────────────────────────
   The ONE shared piece in the cross-night system: the standardized, versioned
   *shape* (ganglior.crossnight v1.0) that every node emits and the Integrator
   reads. See CROSSNIGHT-ENVELOPE-SPEC.md.

   Design rule (important): this file standardizes the CONTAINER, not the MATH.
   The statistics engine `crossNight()` stays duplicated locally per node
   (suite convention — like parseTimestamp). `build()` is DEPENDENCY-INJECTED
   with the caller's local crossNight fn + raw-value getters, so adopting the
   envelope changes no node's numbers — only how they're packaged.

       crossNight(series, opts)      → MATH   → local per node (unchanged)
       CrossNightEnvelope.build(...) → SHAPE  → this file (shared)

   Exposes window.CrossNightEnvelope = { build, validate, ENGINE_VERSION, SHAPE_VERSION }.
   Pure; no DOM; no deps.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  const SHAPE_VERSION = '1.0'; // envelope shape (this contract)
  const ENGINE_VERSION = '1.0.0'; // crossNight() algorithm version (suite-wide)
  /* The weight a MEASURED near-zero coverage takes through the clamp below, and the weight the math
     takes for an UNMEASURED one. One absence, one number, and the row states which it took. */
  const W_FLOOR = 0.05;
  /* The smallest n at which the Mann–Kendall test can reach significance at all (Tern batch 58
     IN-6). The local engines test `p < SIGNIF_P` (0.1) with the continuity-corrected normal
     approximation. At n = 3 the most extreme ordering gives S = 3, var S = 3.67, z = 1.04,
     p = 0.30, so no series of 3 can pass and the label `stable` would assert a measured absence
     of trend that the test cannot measure. At n = 4 the extreme gives S = 6, z = 1.70, p = 0.089,
     which can pass. Below this n the trend label is `insufficient`. */
  const MK_MIN_N = 4;

  // ── Clock Contract — floating tMs rendered via getUTC* ──────────────────────
  function _p2(x) {
    return (x < 10 ? '0' : '') + x;
  }
  function fmtDateUTC(ms) {
    if (ms == null || !isFinite(ms)) return null;
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + _p2(d.getUTCMonth() + 1) + '-' + _p2(d.getUTCDate());
  }

  function _round(v, d) {
    return v == null || !isFinite(v) ? null : +v.toFixed(d == null ? 2 : d);
  }

  /* ────────────────────────────────────────────────────────────────────────
   build(opts) → ganglior.crossnight v1.0 envelope

   opts = {
     node, nodeVersion,                  // identity strings
     unit,                               // "session" | "recording" | "night"
     items,                              // [] of the node's per-item result objects, ANY order
     t0Of(item)        → floating tMs | null,
     weightOf(item)    → 0..1 | null   (coverage weight; `null` = UNMEASURED — see §∅ below.
                                        Omit the function entirely to declare uniform weighting),
     qualityFloorPct,                    // default 50 — below ⇒ lowQuality flag
     coverageWeighted,                   // default true (informational flag in window{})
     metrics: [ { id, label, unit, goodDirection:'up'|'down', get(item)→number|null,
                  reason(item)→string|null   (OPTIONAL — see `refused` in _shapeMetric) } ],
     crossNight,                         // the caller's LOCAL crossNight(series,opts) fn (math)
     engineVersion                       // optional override of the local engine's version
   }
   ──────────────────────────────────────────────────────────────────────── */
  function build(opts) {
    opts = opts || {};
    const CN = opts.crossNight;
    if (typeof CN !== 'function') throw new Error('CrossNightEnvelope.build: opts.crossNight (local engine fn) is required');
    const t0Of = opts.t0Of || ((it) => (it && it.t0Ms != null ? it.t0Ms : null));
    const weightOf = opts.weightOf || (() => 1);
    const floor = opts.qualityFloorPct != null ? opts.qualityFloorPct : 50;
    const metricsDef = opts.metrics || [];

    // sort items ascending by floating t0Ms (items with no t0 sort last, stable)
    const items = (opts.items || [])
      .slice()
      .map((it, origIdx) => ({ it, t0: t0Of(it), origIdx }))
      .sort((a, b) => (a.t0 == null) - (b.t0 == null) || (a.t0 || 0) - (b.t0 || 0) || a.origIdx - b.origIdx);

    const n = items.length;
    const t0s = items.map((x) => x.t0).filter((v) => v != null);
    const firstT0 = t0s.length ? t0s[0] : null,
      lastT0 = t0s.length ? t0s[t0s.length - 1] : null;

    /* ── per-item weight + quality flag ──
       §∅ — AN ABSENT COVERAGE IS `null`, NEVER A FULL NIGHT (residue row
       2026-11-16-cross-night-envelope-weights-an-absent-coverage-as-a-full-night). This block read
       `w == null || !isFinite(w) ? 1`, so a night whose provider could not measure coverage
       OUTWEIGHED a night measured at 90 %. The clamp already holds a measured weight at the floor,
       so only the absent arm took the other direction.
       THE ABSENCE TRAVELS ON A FLAG, NEVER ON THE NUMBER. `weight` keeps publishing the
       COEFFICIENT the fits applied, which is `W_FLOOR` here — the same number a measured
       near-zero coverage takes — and `weightAbsent:true` states that the night never earned it.
       That field is raw provenance for a re-derivation: `integrator-longitudinal.js seriesFor`
       hands it on as `w`, and all eight node engines read `p.w != null ? p.w : 1`, so a published
       `null` re-fabricates the FULL night at eight consumers one layer down (measured 2026-11-16,
       board #7002). The item also keeps its place in the population, in `window.spanDays` and in
       every metric's `n` — a FILTER would move the absence into the count and the published span
       instead (measured, board #6997), and the 2026-09-17 ruling says reduced coverage ANNOTATES.
       `lowQuality` reads `null`, because an unknown coverage is not a low one.
       A node that passes NO `weightOf` is untouched: the default below answers 1 for every item,
       which is uniform weighting DECLARED, and such a node carries `coverageWeighted:false` to say
       which it is. */
    const wRaw = items.map((x) => weightOf(x.it));
    const wAbsent = wRaw.map((w) => w == null || !isFinite(w));
    const weights = wRaw.map((w, i) => (wAbsent[i] ? W_FLOOR : Math.max(W_FLOOR, Math.min(1, w))));
    const lowQ = weights.map((w, i) => (wAbsent[i] ? null : w * 100 < floor));

    // ── metrics block ──
    const metrics = {};
    metricsDef.forEach((m) => {
      const series = items.map((x, i) => ({ x: i, t: x.t0, v: _safe(m.get(x.it)), w: weights[i] })).filter((p) => p.v != null);
      const st = CN(series, { good: m.goodDirection || 'up' }); // ← local node math, untouched
      metrics[m.id] = _shapeMetric(m, st, _refusals(m, items));
    });

    // ── series block (raw provenance for the Integrator to re-align/re-derive) ──
    const series = items.map((x, i) => {
      const values = {};
      metricsDef.forEach((m) => {
        const v = _safe(m.get(x.it));
        if (v != null) values[m.id] = v;
      });
      const row = { i, t0Ms: x.t0, date: fmtDateUTC(x.t0), weight: _round(weights[i], 3), lowQuality: lowQ[i], values };
      /* Additive and present only where the absence is, so a row over measured items carries the
         same bytes it carried before (spec §4: an additive optional field does not bump
         `schema.version`). `window.weightAbsentCount` below is always present instead, because a
         `0` there is a MEASURED zero — the envelope counted and found none. */
      if (wAbsent[i]) row.weightAbsent = true;
      return row;
    });

    // ── ranked headline callouts (|z| × significance) ──
    const cand = [];
    metricsDef.forEach((m) => {
      const M = metrics[m.id];
      if (!M) return;
      const z = M.baseline && M.baseline.zLatest;
      if (z != null && Math.abs(z) >= DexKernel.K.Z_HEADLINE) {
        /* §∅ — AT the clamp bound the published z is a FLOOR on |z|, not the ratio (residue
           `2026-11-11-crossnight-z-prints-a-saturated-clamp`). A headline callout is the loudest
           surface in the envelope, so it carries the inequality rather than a bare sigma. */
        const zSat = !!(M.baseline && M.baseline.zSaturated);
        const zTxt = zSat ? (z > 0 ? '≥ +' : '≤ −') + Math.abs(z) : (z > 0 ? '+' : '') + z;
        cand.push({ score: Math.abs(z), txt: `${m.label} ${zTxt}σ vs your ${M.n}-night baseline` });
      }
      if (M.change && M.change.significant)
        cand.push({
          score: 2.0 + Math.abs(M.change.deltaFirstHalfToSecond || 0) / 10,
          txt: `${m.label} shifted ${M.change.deltaFirstHalfToSecond > 0 ? '+' : ''}${M.change.deltaFirstHalfToSecond}${m.unit || ''} (95% CI excludes 0)`
        });
    });
    const headline = cand
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((c) => c.txt);

    return {
      schema: {
        name: 'ganglior.crossnight',
        version: SHAPE_VERSION,
        engine: 'crossNight',
        engineVersion: opts.engineVersion || ENGINE_VERSION,
        node: opts.node || 'unknown',
        nodeVersion: opts.nodeVersion || '1.0',
        generated: new Date().toISOString()
      },
      window: {
        unit: opts.unit || 'session',
        count: n,
        firstT0Ms: firstT0,
        lastT0Ms: lastT0,
        spanDays: firstT0 != null && lastT0 != null ? _round((lastT0 - firstT0) / 86400000, 2) : null,
        coverageWeighted: opts.coverageWeighted !== false,
        qualityFloorPct: floor,
        lowQualityCount: lowQ.filter(Boolean).length,
        /* The population of items whose coverage nobody measured. `lowQualityCount` counts items
           KNOWN to sit below the floor, and a `null` flag is not one of them. */
        weightAbsentCount: wAbsent.filter(Boolean).length
      },
      metrics,
      series,
      headline
    };
  }

  function _safe(v) {
    return v == null || (typeof v === 'number' && !isFinite(v)) ? null : v;
  }

  /* §∅ — A REFUSAL AND A METRIC THE NODE NEVER COMPUTED READ THE SAME (Tern batch 58 IN-2). The
     series filter above drops every item whose value is absent, so `n` shrinks and nothing says
     why. A node that REFUSED a metric on purpose (ECGDex refuses the CVHR index on a short or an
     ambulatory record) knows the reason, and the envelope threw it away.
     A metric definition may now carry an optional `reason(item)`. The envelope calls it only for
     an item whose value is absent, and counts each non-empty string it returns. An absent item
     whose `reason` answers nothing is counted as `unexplained`, because the envelope cannot tell
     a refusal from a value the node never computed there.
     A definition with no `reason` gets no `refused` block, so every node that has not adopted the
     getter publishes the bytes it published before (spec §4: an additive optional field). */
  function _refusals(m, items) {
    if (typeof m.reason !== 'function') return null;
    const byReason = {};
    let n = 0,
      unexplained = 0;
    items.forEach((x) => {
      if (_safe(m.get(x.it)) != null) return;
      const r = m.reason(x.it);
      if (typeof r === 'string' && r !== '') {
        byReason[r] = Object.prototype.hasOwnProperty.call(byReason, r) ? byReason[r] + 1 : 1;
        n++;
      } else unexplained++;
    });
    return { n, byReason, unexplained };
  }

  // map a raw crossNight() stats object → the contract's nested metric shape
  function _shapeMetric(m, st, refused) {
    st = st || {};
    const zFlag = ((z) => {
      if (z == null) return null;
      if (z <= -2) return 'below-2sigma';
      if (z >= 2) return 'above-2sigma';
      if (z <= -1) return 'below-1sigma';
      if (z >= 1) return 'above-1sigma';
      return null;
    })(st.zLatest);
    const label = st.n != null && st.n < MK_MIN_N ? 'insufficient' : st.trendLabel || 'stable';
    const change =
      st.n != null && st.n >= 7 && st.deltaHalves != null ? { deltaFirstHalfToSecond: st.deltaHalves, ci95: st.ci || null, significant: !!(st.ci && (st.ci[0] > 0 || st.ci[1] < 0)) } : null;
    const out = {
      label: m.label,
      unit: m.unit || '',
      goodDirection: m.goodDirection || 'up',
      evidence: m.evidence || null,
      cite: m.cite || null,
      n: st.n != null ? st.n : 0,
      // §∅ — the n<2 early return of crossNight() omits median/iqr/min/max; `_safe` writes null, never a dropped key.
      central: { mean: st.mean, sd: st.sd, median: _safe(st.median), iqr: _safe(st.iqr), min: _safe(st.min), max: _safe(st.max), cv: st.cv },
      // §9.3 — dirDisagree rides along: this projection is HAND-PICKED, so a field added to the
      // per-metric stat object is invisible to every consumer until it is named here.
      // §9.4 — `slopeBasis` rides along too, for the same reason the comment above gives: a consumer
      // reading `slopePerDay: null` cannot otherwise tell "no trend" from "the series is undated, so
      // a per-day rate does not exist"; `slopePerRecording` carries the figure that DOES exist.
      trend: {
        slopePerIndex: st.slope,
        slopePerDay: st.slopePerDay,
        slopePerRecording: st.slopePerRecording,
        slopeBasis: st.slopeBasis,
        r2: st.r2,
        r2date: st.r2date,
        mannKendall: { tau: st.tau, p: st.p },
        label,
        dirDisagree: !!st.trendDirDisagree
      },
      change,
      baseline: {
        window: st.n != null && st.n > 1 ? 'prior-' + (st.n - 1) : null,
        mean: _safe(st.baselineMean),
        sd: _safe(st.baselineSd),
        zLatest: st.zLatest != null ? st.zLatest : null,
        // §∅ — the projection above is HAND-PICKED, so the saturation flag is invisible to every
        // export consumer until it is named here beside the number it qualifies.
        zSaturated: !!st.zSaturated,
        flag: zFlag
      }
    };
    // IN-2 — present only when the definition carries `reason`; see `_refusals`.
    if (refused) out.refused = refused;
    return out;
  }

  /* ────────────────────────────────────────────────────────────────────────
   validate(env) → { ok, errors:[], warnings:[] }
   Structural conformance check (spec §6). Cheap; safe for consumers to gate on.
   ──────────────────────────────────────────────────────────────────────── */
  function validate(env) {
    const errors = [],
      warnings = [];
    const E = (c, msg) => {
      if (!c) errors.push(msg);
    };
    const W = (c, msg) => {
      if (!c) warnings.push(msg);
    };
    E(env && typeof env === 'object', 'envelope is not an object');
    if (!env || typeof env !== 'object') return { ok: false, errors, warnings };
    const s = env.schema || {};
    E(s.name === 'ganglior.crossnight', 'schema.name must be "ganglior.crossnight"');
    E(typeof s.version === 'string', 'schema.version missing');
    E(s.version && s.version.split('.')[0] === '1', 'unsupported major version (expected 1.x)');
    E(typeof s.engineVersion === 'string', 'schema.engineVersion missing (cannot compare trends safely)');
    E(env.window && typeof env.window === 'object', 'window block missing');
    E(env.metrics && typeof env.metrics === 'object', 'metrics block missing');
    E(Array.isArray(env.series), 'series must be an array');
    // per-metric checks
    Object.keys(env.metrics || {}).forEach((id) => {
      const m = env.metrics[id];
      E(m.label != null && m.unit != null, `metric "${id}" missing label/unit`);
      E(m.goodDirection === 'up' || m.goodDirection === 'down', `metric "${id}" goodDirection must be up|down`);
      E(m.trend && m.trend.mannKendall, `metric "${id}" missing trend.mannKendall`);
      W(!(m.n >= 7) || m.change != null, `metric "${id}" n≥7 but change block is null`);
      W(!(m.n < 7) || m.change == null, `metric "${id}" n<7 but change block present (should be null)`);
      if (m.n != null && m.n < MK_MIN_N) W(m.trend.label === 'insufficient', `metric "${id}" n<${MK_MIN_N} should label trend "insufficient"`);
    });
    // floating-clock sanity: series dates must match a getUTC* render of t0Ms
    (env.series || []).forEach((it, i) => {
      if (it.t0Ms != null) W(it.date === fmtDateUTC(it.t0Ms), `series[${i}].date is not a getUTC* render of t0Ms (Clock Contract)`);
    });
    return { ok: errors.length === 0, errors, warnings };
  }

  /* ────────────────────────────────────────────────────────────────────────
   validateNodeExport(json) → { ok, errors, warnings }
   Structural conformance for a NODE export (schema.name "ganglior.node-export";
   contract = Clock Contract §6 + EEGDEX brief). Advisory: consumers read by
   structure and should NEVER hard-reject on this — errors are precise diagnostics,
   not gates. FORWARD-COMPATIBLE: an unknown major schema.version is a WARNING, not
   an error (a v3 export with the same shape still ingests). Mirrors validate()'s style.
   ──────────────────────────────────────────────────────────────────────── */
  function validateNodeExport(json) {
    const errors = [],
      warnings = [];
    const E = (c, msg) => {
      if (!c) errors.push(msg);
    };
    const W = (c, msg) => {
      if (!c) warnings.push(msg);
    };
    E(json && typeof json === 'object', 'export is not an object');
    if (!json || typeof json !== 'object') return { ok: false, errors, warnings };
    const s = json.schema || {};
    E(s.name === 'ganglior.node-export', 'schema.name should be "ganglior.node-export"');
    E(typeof (s.node || json.node) === 'string', 'schema.node (or top-level node) missing');
    W(typeof s.version === 'string', 'schema.version missing');
    W(typeof s.version !== 'string' || s.version.split('.')[0] === '2', 'unknown major schema.version "' + s.version + '" — reading by structure (forward-compatible)');
    const bus = json.bus != null ? json.bus : s.bus;
    W(bus == null || /^(ganglior|fascia)$/i.test(String(bus)), 'unrecognized bus "' + bus + '" — accepted case-insensitively (never a reject reason)');
    // events: ganglior_events → fascia_events → events (same order the Integrator reads)
    const evs = Array.isArray(json.ganglior_events) ? json.ganglior_events : Array.isArray(json.fascia_events) ? json.fascia_events : Array.isArray(json.events) ? json.events : null;
    W(evs != null, 'no ganglior_events[] — nothing to fuse (a metrics-only summary export is valid but contributes no events)');
    // clock placement: needs a floating t0 OR events carrying absolute tMs
    const t0 = json.recording && json.recording.startEpochMs != null ? json.recording.startEpochMs : json.startEpochMs != null ? json.startEpochMs : json.t0Ms;
    const hasAbs = Array.isArray(evs) && evs.some((e) => e && Number.isFinite(e.tMs));
    W(Number.isFinite(t0) || hasAbs, 'no recording.startEpochMs and no event carries absolute tMs — events cannot be placed on the clock (date unknown, never fabricated)');
    (Array.isArray(evs) ? evs : []).forEach((e, i) => {
      E(e && typeof e === 'object', 'ganglior_events[' + i + '] is not an object');
      if (!e || typeof e !== 'object') return;
      E(typeof e.impulse === 'string' && e.impulse !== '', 'ganglior_events[' + i + '] missing impulse');
      E(typeof e.t === 'string' || Number.isFinite(e.tMs), 'ganglior_events[' + i + '] needs t "HH:MM:SS" or absolute tMs');
      W(e.conf == null || (typeof e.conf === 'number' && e.conf >= 0 && e.conf <= 1), 'ganglior_events[' + i + '] conf should be 0..1 or null');
      W(typeof e.t !== 'string' || /^\d{1,2}:\d{2}(:\d{2})?$/.test(e.t), 'ganglior_events[' + i + '] t "' + e.t + '" is not HH:MM[:SS]');
    });
    return { ok: errors.length === 0, errors, warnings };
  }

  global.CrossNightEnvelope = { build, validate, validateNodeExport, SHAPE_VERSION, ENGINE_VERSION, fmtDateUTC };
})(window);
