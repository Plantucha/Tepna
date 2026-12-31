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

   Exposes window.CrossNightEnvelope = { build, validate, ENGINE_VERSION, SHAPE_VERSION, WINDOW_UNITS, … }.
   Pure; no DOM; no deps.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  const SHAPE_VERSION = '1.0'; // envelope shape (this contract)
  const ENGINE_VERSION = '1.0.0'; // crossNight() algorithm version (suite-wide)
  /* The weight a MEASURED near-zero coverage takes through the clamp below, and the weight the math
     takes for an UNMEASURED one. One absence, one number, and the row states which it took. */
  const W_FLOOR = 0.05;
  /* The default coverage, in percent, below which `build` flags an item `lowQuality`. The item keeps
     its values and its coverage weight. `K.QFLOOR` (kernel-constants.js) is also 50 and is a second
     rule: it refuses one HRV source. A change of one does not move the other. */
  const QUALITY_FLOOR_PCT = 50;
  /* The smallest n at which the Mann–Kendall test can reach significance at all (Tern batch 58
     IN-6). The local engines test `p < SIGNIF_P` (0.1) with the continuity-corrected normal
     approximation. At n = 3 the most extreme ordering gives S = 3, var S = 3.67, z = 1.04,
     p = 0.30, so no series of 3 can pass and the label `stable` would assert a measured absence
     of trend that the test cannot measure. At n = 4 the extreme gives S = 6, z = 1.70, p = 0.089,
     which can pass. Below this n the trend label is `insufficient`. */
  const MK_MIN_N = 4;
  /* What one item of a window can be, listed once. Every emitter in the suite states one of these, and
     `validate` warns on any other word: a reader that groups windows by unit cannot place it. */
  const WINDOW_UNITS = Object.freeze(['session', 'recording', 'night', 'day']);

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
     unit,                               // one of WINDOW_UNITS; absent reads "session"
     items,                              // [] of the node's per-item result objects, ANY order
     t0Of(item)        → floating tMs | null,
     weightOf(item)    → 0..1 | null   (coverage weight; `null` = UNMEASURED — see §∅ below.
                                        Omit the function entirely to declare uniform weighting),
     qualityFloorPct,                    // default QUALITY_FLOOR_PCT — below ⇒ lowQuality flag
     coverageWeighted,                   // default true (informational flag in window{})
     metrics: [ { id, label, unit, goodDirection:'up'|'down', get(item)→number|null,
                  reason(item)→string|null   (OPTIONAL — see `refused` in _shapeMetric),
                  weightOf(item)→0..1|null   (OPTIONAL — this metric's own weight; see mW below) } ],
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
    /* A6 (Tern batch 63) — the flag defaulted to true, so a node that passed no `weightOf` said its
       aggregates were coverage-weighted while every item weighed 1. The default now reads whether
       the caller passed a weight function. An explicit `coverageWeighted` still wins. */
    const coverageWeighted = opts.coverageWeighted != null ? opts.coverageWeighted !== false : typeof opts.weightOf === 'function';
    const floor = opts.qualityFloorPct != null ? opts.qualityFloorPct : QUALITY_FLOOR_PCT;
    const metricsDef = opts.metrics || [];

    // sort items ascending by floating t0Ms (items with no t0 sort last, stable)
    const items = (opts.items || [])
      .slice()
      .map((it, origIdx) => ({ it, t0: t0Of(it), origIdx }))
      .sort((a, b) => (a.t0 == null) - (b.t0 == null) || (a.t0 || 0) - (b.t0 || 0) || a.origIdx - b.origIdx);

    const n = items.length;
    const t0s = items.map((x) => x.t0).filter((v) => v != null);
    /* A3 (Tern batch 63) — an item with no stamp sorts last and sits outside first/last, so the
       span described the dated items only and read 0 over one dated item among undated ones. The
       span is null when any item is undated, and `undatedCount` says how many are. */
    const undatedCount = n - t0s.length;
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
    /* A4 (Tern batch 63) — an item on which no metric measured anything (a refused session) took
       the full weight its provider gave, and `lowQuality` read false. It measured nothing, so its
       weight is absent like an unmeasured coverage: `weightAbsent` true and `lowQuality` null. */
    const measuredAny = items.map((x) => !metricsDef.length || metricsDef.some((m) => _safe(m.get(x.it)) != null));
    const wAbsent = wRaw.map((w, i) => w == null || !isFinite(w) || !measuredAny[i]);
    /* The floor belongs to a node that weighs by coverage. When `coverageWeighted` is false no item
       has a share, so an absent weight fits as 1 and only the flag marks it (#18925): five rows at
       40 with a count and five at 80 without one gave a mean of 41.9 for a true 60. */
    const absentW = coverageWeighted ? W_FLOOR : 1;
    const weights = wRaw.map((w, i) => (wAbsent[i] ? absentW : Math.max(W_FLOOR, Math.min(1, w))));
    const lowQ = weights.map((w, i) => (wAbsent[i] ? null : w * 100 < floor));

    /* ── per-metric weight (Tern batch 77 A4) ──
       One weight per item fits a metric measured over the item's whole span. CPAPDex ODI is
       measured over the oximetry hours only, so a night with 15 min of oximetry weighed as much as
       a night with 6 h. A metric def MAY carry its own `weightOf(item)`, read with the SAME clamp,
       floor and §∅ absent arm as the item weight above. A def without one reads the item weight, so
       every other metric and every other node keeps its bytes. */
    const mW = {};
    metricsDef.forEach((m) => {
      if (typeof m.weightOf !== 'function') return;
      const raw = items.map((x) => m.weightOf(x.it));
      const absent = raw.map((w) => w == null || typeof w !== 'number' || !isFinite(w));
      mW[m.id] = { w: raw.map((w, i) => (absent[i] ? W_FLOOR : Math.max(W_FLOOR, Math.min(1, w)))), absent };
    });

    // ── metrics block ──
    const metrics = {};
    metricsDef.forEach((m) => {
      const own = mW[m.id];
      const series = items.map((x, i) => ({ x: i, t: x.t0, v: _safe(m.get(x.it)), w: own ? own.w[i] : weights[i] })).filter((p) => p.v != null);
      const st = CN(series, { good: m.goodDirection || 'up' }); // ← local node math, untouched
      /* A4 (Tern batch 76) — the sort above puts an undated item LAST, and every node engine takes
         its last point as the subject of `zLatest` and every earlier point as the baseline. An
         undated item therefore became the "newest night" of the z and of the headline. The undated
         item keeps its place in the central statistics and the trend, which read `st`. The z is
         read from a second engine call on the same points, with the undated ones moved to the
         front: they stay in the baseline, and the newest DATED item is the subject. With no dated
         item there is no newest night, so the z is null with the reason `no-dated-item`. */
      let zSt = st,
        zLast = series.length ? series[series.length - 1] : null,
        zReason = null;
      if (zLast && zLast.t == null) {
        const dated = series.filter((p) => p.t != null);
        if (dated.length) {
          zSt = CN(series.filter((p) => p.t == null).concat(dated), { good: m.goodDirection || 'up' });
          zLast = dated[dated.length - 1];
        } else {
          zSt = { zLatest: null, baselineMean: null, baselineSd: null, zSaturated: false };
          zLast = null;
          zReason = 'no-dated-item';
        }
      }
      metrics[m.id] = _shapeMetric(m, st, _refusals(m, items), zLast, zSt, zReason, series);
      /* Additive, present only on a metric that carries its own weight: the count of the items in
         its series whose weight nobody measured. */
      if (own) metrics[m.id].ownWeight = { weightAbsentCount: series.filter((p) => own.absent[p.x]).length };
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
      /* The per-metric weight travels on the row for a re-derivation, beside the value it weighs.
         Present only where a metric carries its own weight and the row has its value. */
      metricsDef.forEach((m) => {
        const own = mW[m.id];
        if (!own || values[m.id] == null) return;
        (row.metricWeights || (row.metricWeights = {}))[m.id] = _round(own.w[i], 3);
        if (own.absent[i]) (row.metricWeightAbsent || (row.metricWeightAbsent = [])).push(m.id);
      });
      return row;
    });

    // ── ranked headline callouts (|z| × significance) ──
    // A4 (Tern batch 76) — the newest night is the newest DATED item; undated items sort last.
    let newestDated = -1;
    for (let i = n - 1; i >= 0; i--)
      if (items[i].t0 != null) {
        newestDated = i;
        break;
      }
    const cand = [];
    metricsDef.forEach((m) => {
      const M = metrics[m.id];
      if (!M) return;
      const z = M.baseline && M.baseline.zLatest;
      /* A1 (Tern batch 63) — the z describes the LAST item that holds this metric, which need not
         be the newest item. The callout reads as the newest night, so it fires only when the z
         item IS the newest item. An older z stays in `baseline` with its own `zItem`/`zT0Ms`. */
      if (z != null && Math.abs(z) >= DexKernel.K.Z_HEADLINE && M.baseline.zItem === newestDated) {
        /* §∅ — AT the clamp bound the published z is a FLOOR on |z|, not the ratio (residue
           `2026-11-11-crossnight-z-prints-a-saturated-clamp`). A headline callout is the loudest
           surface in the envelope, so it carries the inequality rather than a bare sigma. */
        const zSat = !!(M.baseline && M.baseline.zSaturated);
        const zTxt = zSat ? (z > 0 ? '≥ +' : '≤ −') + Math.abs(z) : (z > 0 ? '+' : '') + z;
        /* A2 — the baseline holds the PRIOR items, `n − 1`, never `n` (`baseline.window` says so). */
        cand.push({ score: Math.abs(z), txt: `${m.label} ${zTxt}σ vs your ${M.n - 1}-${opts.unit || 'session'} baseline` });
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
        spanDays: undatedCount === 0 && firstT0 != null && lastT0 != null ? _round((lastT0 - firstT0) / 86400000, 2) : null,
        undatedCount,
        coverageWeighted,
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
    /* XW-1 (F-5) — ONLY A FINITE NUMBER IS MEASURED. A string, a boolean or an object passed
       through as a value, where the four engines admit a finite number alone. */
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  /* §∅ — A REFUSAL AND A METRIC THE NODE NEVER COMPUTED READ THE SAME (Tern batch 58 IN-2). The
     series filter above drops every item whose value is absent, so `n` shrinks and nothing says
     why. A node that REFUSED a metric on purpose (ECGDex refuses the CVHR index on a short or an
     ambulatory record) knows the reason, and the envelope threw it away.
     A metric definition may now carry an optional `reason(item)`. The envelope calls it only for
     an item whose value is absent, and counts each non-empty string it returns. An absent item
     whose `reason` answers nothing is counted as `unexplained`, because the envelope cannot tell
     a refusal from a value the node never computed there.
     A definition with no `reason` can state no cause, so each of its absent items is `unexplained`.
     It gets the block only when an item is absent: a fold of `count 3` and `n 2` then says that one
     item left. A full series gets no block and keeps its bytes (spec §4: an additive field). */
  function _refusals(m, items) {
    const asks = typeof m.reason === 'function';
    const byReason = {};
    let n = 0,
      unexplained = 0;
    items.forEach((x) => {
      if (_safe(m.get(x.it)) != null) return;
      const r = asks ? m.reason(x.it) : null;
      if (typeof r === 'string' && r !== '') {
        byReason[r] = Object.prototype.hasOwnProperty.call(byReason, r) ? byReason[r] + 1 : 1;
        n++;
      } else unexplained++;
    });
    if (!asks && unexplained === 0) return null;
    return { n, byReason, unexplained };
  }

  /* The two halves that `deltaFirstHalfToSecond` compares, as each engine's `bootstrapDeltaCI` cuts
     them: the first and the last floor(n/2) of the points that HOLD the metric. An odd n leaves the
     middle point in neither. Fourteen nights with seven values in the first week compare two parts of
     that week, and the delta alone read as the change over the fortnight.
     Null when the engine counted other points than these, because the cut is then not known. */
  function _comparedHalves(points, n) {
    if (!Array.isArray(points) || points.length !== n) return null;
    const half = Math.floor(n / 2);
    const span = (part) => {
      const a = part[0].t,
        b = part[part.length - 1].t;
      return { n: part.length, firstT0Ms: a, lastT0Ms: b, firstDate: fmtDateUTC(a), lastDate: fmtDateUTC(b) };
    };
    return { first: span(points.slice(0, half)), second: span(points.slice(n - half)) };
  }

  /* The trend word for a page. `insufficient` has two meanings: too few recordings, and recordings with
     no measured order. Without the reason, a reader can think that the page needs more nights. A label
     with no reason, or with a reason that this list does not hold, stands as it is. */
  const LABEL_REASONS = { 'no-day-rate': 'no spread in the start times', 'undated-item': 'a start time is absent' };
  function trendText(label, reason) {
    const why = Object.prototype.hasOwnProperty.call(LABEL_REASONS, reason) ? LABEL_REASONS[reason] : null;
    return why ? label + ' · ' + why : label;
  }

  // map a raw crossNight() stats object → the contract's nested metric shape
  function _shapeMetric(m, st, refused, last, zSt, zReason, points) {
    st = st || {};
    // A4 (Tern batch 76) — the baseline and its z may come from the dated-subject engine call.
    const zs = zSt || st;
    const zFlag = ((z) => {
      if (z == null) return null;
      if (z <= -2) return 'below-2sigma';
      if (z >= 2) return 'above-2sigma';
      if (z <= -1) return 'below-1sigma';
      if (z >= 1) return 'above-1sigma';
      return null;
    })(zs.zLatest);
    /* A8 (Tern batch 63) — an engine answer with no `n` read `n: 0` and a `stable` trend. An absent
       count is `null`, and a trend over an absent count is `insufficient`. */
    /* C1 (Tern batch 81, CN-F) — an engine that cannot place every point on a day reads the points in
       sort order, and the sort puts an undated item last. That order is not a measured sequence, so
       a trend label and a first-half-to-second-half change over it describe the sort, not the
       nights. The basis is `day` only when every point carries a stamp; any other basis refuses the
       label and writes no change block. The reason is `undated-item` when a point has no stamp, and
       `no-day-rate` when every point has one and the engine still gave no rate per day, as it does
       for stamps that are all equal. The n<2 early return carries
       `slopeBasis: null` and is already `insufficient` by count, so it keeps its count reason. */
    const undated = st.n != null && st.n >= MK_MIN_N && st.slopeBasis !== 'day';
    const label = st.n == null || st.n < MK_MIN_N || undated ? 'insufficient' : st.trendLabel || 'stable';
    const change =
      !undated && st.n != null && st.n >= 7 && st.deltaHalves != null
        ? { deltaFirstHalfToSecond: st.deltaHalves, ci95: st.ci || null, significant: !!(st.ci && (st.ci[0] > 0 || st.ci[1] < 0)), compared: _comparedHalves(points, st.n) }
        : null;
    const out = {
      label: m.label,
      unit: m.unit || '',
      goodDirection: m.goodDirection || 'up',
      evidence: m.evidence || null,
      cite: m.cite || null,
      n: _safe(st.n),
      // §∅ — the n<2 early return of crossNight() omits median/iqr/min/max; `_safe` writes null, never a dropped key.
      central: { mean: st.mean, sd: st.sd, median: _safe(st.median), iqr: _safe(st.iqr), min: _safe(st.min), max: _safe(st.max), cv: st.cv },
      // §9.3 — dirDisagree rides along: this projection is HAND-PICKED, so a field added to the
      // per-metric stat object is invisible to every consumer until it is named here.
      // §9.4 — `slopeBasis` rides along too, for the same reason the comment above gives: a consumer
      // reading `slopePerDay: null` cannot otherwise tell "no trend" from "the series is undated, so
      // a per-day rate does not exist"; `slopePerRecording` carries the figure that DOES exist.
      trend: {
        // A7 (Tern batch 63) — `_safe`, so an engine answer that omits a field publishes null, never a dropped key.
        slopePerIndex: _safe(st.slope),
        slopePerDay: st.slopePerDay,
        slopePerRecording: st.slopePerRecording,
        slopeBasis: st.slopeBasis,
        r2: _safe(st.r2),
        r2date: _safe(st.r2date),
        mannKendall: { tau: st.tau, p: st.p },
        label,
        // ∅ — an engine publishes null when no comparison ran (n < 2, a null τ or a null slope); a `!!`
        // read that null as "the two estimators agree". Only a boolean answer is an answer.
        dirDisagree: typeof st.trendDirDisagree === 'boolean' ? st.trendDirDisagree : null
      },
      change,
      baseline: {
        /* C2 (Tern batch 81, CN-F) — a baseline needs at least two prior items for a mean and an sd,
           and the engines publish neither below n 3. A window at n 2 named a one-item baseline that
           no figure in this block describes. */
        window: st.n != null && st.n >= 3 ? 'prior-' + (st.n - 1) : null,
        mean: _safe(zs.baselineMean),
        sd: _safe(zs.baselineSd),
        zLatest: zs.zLatest != null ? zs.zLatest : null,
        /* A1 (Tern batch 63) — the item the z describes: the last item that holds this metric. It
           is not always the newest item, so the z names its own item and stamp. */
        zItem: zs.zLatest != null && last ? last.x : null,
        zT0Ms: zs.zLatest != null && last ? _safe(last.t) : null,
        // §∅ — the projection above is HAND-PICKED, so the saturation flag is invisible to every
        // export consumer until it is named here beside the number it qualifies.
        zSaturated: !!zs.zSaturated,
        flag: zFlag
      }
    };
    // C1 — additive, present only when the trend refused for want of a dated order.
    if (undated) out.trend.labelReason = points.every((p) => Number.isFinite(p.t)) ? 'no-day-rate' : 'undated-item';
    // A4 — additive, present only when the z refused for want of a dated item.
    if (zReason) out.baseline.zReason = zReason;
    // IN-2 — present when the definition carries `reason`, or when an item is absent; see `_refusals`.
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
    if (env.window && typeof env.window === 'object') W(WINDOW_UNITS.indexOf(env.window.unit) >= 0, `window.unit "${env.window.unit}" is not one of ${WINDOW_UNITS.join(', ')}`);
    E(env.metrics && typeof env.metrics === 'object', 'metrics block missing');
    E(Array.isArray(env.series), 'series must be an array');
    // per-metric checks
    Object.keys(env.metrics || {}).forEach((id) => {
      const m = env.metrics[id];
      E(m.label != null && m.unit != null, `metric "${id}" missing label/unit`);
      E(m.goodDirection === 'up' || m.goodDirection === 'down', `metric "${id}" goodDirection must be up|down`);
      E(m.trend && m.trend.mannKendall, `metric "${id}" missing trend.mannKendall`);
      // C1 — an undated order refuses the change block by design, and names the reason.
      W(!(m.n >= 7) || m.change != null || (m.trend && (m.trend.labelReason === 'undated-item' || m.trend.labelReason === 'no-day-rate')), `metric "${id}" n≥7 but change block is null`);
      W(!(m.n < 7) || m.change == null, `metric "${id}" n<7 but change block present (should be null)`);
      if (m.n != null && m.n < MK_MIN_N) W(m.trend.label === 'insufficient', `metric "${id}" n<${MK_MIN_N} should label trend "insufficient"`);
    });
    /* A5 (Tern batch 63) — CROSS-BLOCK checks. Each block above read alone, so a window that
       disagreed with its own series, or an absent weight published at full weight, passed. */
    const ser = Array.isArray(env.series) ? env.series : [];
    if (env.window && Array.isArray(env.series)) E(env.window.count === ser.length, `window.count ${env.window.count} ≠ series.length ${ser.length}`);
    Object.keys(env.metrics || {}).forEach((id) => {
      const mn = env.metrics[id].n;
      if (mn != null && env.window) E(mn <= env.window.count, `metric "${id}" n ${mn} > window.count ${env.window.count}`);
    });
    const absentWant = env.window && env.window.coverageWeighted === false ? 1 : _round(W_FLOOR, 3);
    ser.forEach((it, i) => {
      if (it.weightAbsent === true) E(it.weight === absentWant, `series[${i}] weightAbsent but weight ${it.weight} ≠ ${absentWant === 1 ? 'the uniform weight' : 'W_FLOOR'} ${absentWant}`);
    });
    ser.forEach((it, i) => {
      (Array.isArray(it.metricWeightAbsent) ? it.metricWeightAbsent : []).forEach((id) => {
        E(it.metricWeights && it.metricWeights[id] === _round(W_FLOOR, 3), `series[${i}] metricWeightAbsent "${id}" but its weight ≠ W_FLOOR ${_round(W_FLOOR, 3)}`);
      });
    });
    if (env.window && env.window.weightAbsentCount != null)
      E(env.window.weightAbsentCount === ser.filter((it) => it.weightAbsent === true).length, 'window.weightAbsentCount ≠ the series rows marked weightAbsent');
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

  global.CrossNightEnvelope = { build, trendText, validate, validateNodeExport, SHAPE_VERSION, ENGINE_VERSION, MK_MIN_N, WINDOW_UNITS, fmtDateUTC };
})(window);
