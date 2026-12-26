<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

# Ganglior Cross-Night Envelope — `ganglior.crossnight` v1.0

> **Status:** DRAFT v1.0 (June 2026). The standardized, versioned shape every Dex node emits
> for night-to-night / session-to-session / recording-to-recording longitudinal statistics.
> Sits under the `crossNight` key of a multi-item `ganglior.node-export` wrapper, and is the
> single shape the **Integrator** reads to build its cross-node longitudinal panel. Reference
> implementation: `crossnight-envelope.js` (`window.CrossNightEnvelope.build / .validate`).

---

## 0. Why this exists

Today each node hand-rolls a `crossNightBlock()` that returns a slightly different shape
(`{doc, metrics, nights}` for PpgDex/ECGDex, a richer one for OxyDex). The nodes share the math by
convention (each `*-cross.js` duplicates the same `crossNight()` engine), but the **container
shape is not contractual** — so the Integrator would have to special-case every node.

This envelope fixes the *shape* (one contract, versioned) while leaving the *math* duplicated
locally per app (suite convention — see CLAUDE.md). The builder is dependency-injected with
each node's local `crossNight` function, so adopting the envelope does **not** centralize or
change any node's statistics — it only standardizes how they're packaged.

**Separation of concerns (the key idea):**

```
crossNight(series, opts)         → the MATH    → duplicated locally per node (unchanged)
CrossNightEnvelope.build(...)    → the SHAPE   → ONE shared file (this contract)
```

---

## 1. Where it lives

A node's per-item export is unchanged (`ganglior.node-export` v2.0). When the user loads ≥2 items,
the multi-item wrapper carries one envelope:

```jsonc
{
  "schema": { "name": "ganglior.node-export", "version": "2.0", "node": "PpgDex", "multiSession": true, ... },
  "sessionCount": 6,
  "crossNight": { /* ← THIS envelope (ganglior.crossnight v1.0) */ },
  "sessions": [ /* unmodified per-item v2.0 envelopes */ ]
}
```

The Integrator may also receive a bare envelope on its own (e.g. from the longitudinal store).
It is self-describing and never depends on its surrounding wrapper.

---

## 2. The shape (annotated)

```jsonc
{
  "schema": {
    "name": "ganglior.crossnight",     // discriminator — always this
    "version": "1.0",                  // ENVELOPE SHAPE version (bump on breaking shape change)
    "engine": "crossNight",            // algorithm family
    "engineVersion": "1.0.0",          // ALGORITHM version — trends from different engines
                                       //   must NOT be silently compared; consumers branch on this
    "node": "PpgDex",                  // emitting node
    "nodeVersion": "1.0",
    "generated": "2026-06-10T08:14:00.000Z"  // real-UTC export instant (NOT a floating tMs)
  },

  "window": {
    "unit": "session",                 // "session" | "recording" | "night" | "day" — node-agnostic; validate() warns on any other
    "count": 6,                        // items included
    "firstT0Ms": 1781724240000,        // floating tMs of earliest item (Clock Contract)
    "lastT0Ms": 1782156240000,         // floating tMs of latest item
    "spanDays": 5.0,                   // (last − first) / 86_400_000; null if ANY item is undated
    "undatedCount": 0,                 // # items with no t0 (they sort last; the span excludes none)
    "coverageWeighted": true,          // were aggregates weighted by per-item quality?
                                       //   default: true only when the node passed `weightOf`
    "qualityFloorPct": 50,             // items below this are flagged lowQuality (still shown)
    "lowQualityCount": 1,              // # items flagged
    "weightAbsentCount": 0             // # items whose coverage NOBODY MEASURED (flagged, floored)
  },

  // ── per-metric robust statistics ───────────────────────────────────────────
  // Keyed by stable metric id. Each metric is SELF-DESCRIBING (label/unit/goodDirection)
  // so a consumer never needs a hardcoded dictionary.
  "metrics": {
    "rmssd": {
      "label": "rMSSD",
      "unit": "ms",
      "goodDirection": "up",           // "up" | "down" — which way is healthy
      "n": 6,                          // items with a finite value for this metric; null if the engine gave none

      "central": {
        "mean": 41.2, "sd": 6.8, "median": 40.5,
        "iqr": 9.1, "min": 31.0, "max": 52.0,
        "cv": 16.5                     // coefficient of variation % — night-to-night consistency
      },

      "trend": {
        "slopePerIndex": 1.83,         // OLS slope vs item index (coverage-weighted)
        "slopePerDay": 2.10,           // OLS slope vs real date — honours uneven gaps; null if no t0
        "r2": 0.71, "r2date": 0.68,
        "mannKendall": { "tau": 0.73, "p": 0.04 },  // non-parametric trend (robust on short series)
        "label": "improving"           // "improving" | "stable" | "declining" | "insufficient"
                                       //   (resolved against goodDirection + MK significance)
      },

      "change": {                      // null unless n ≥ 7
        "deltaFirstHalfToSecond": 4.2, // mean(2nd half) − mean(1st half)
        "ci95": [0.8, 7.9],            // bootstrap 95% CI on that delta
        "significant": true,           // CI excludes 0
        "compared": { "first": { … }, "second": { … } }  // the two halves the delta compares:
                                       //   n, firstT0Ms, lastT0Ms, firstDate, lastDate (see §3)
      },

      "baseline": {
        "window": "prior-5",           // which items formed the personal baseline
        "mean": 40.1, "sd": 5.9,
        "zLatest": -1.8,               // last item that holds this metric vs personal baseline, in σ
        "zItem": 5,                    // series index `i` of the item the z describes
        "zT0Ms": 1782156240000,        // that item's floating t0Ms, or null if undated
        "flag": "below-1sigma"         // null | "below-1sigma" | "above-1sigma" | "below-2sigma" | "above-2sigma"
      }
    }
    // … one entry per tracked metric
  },

  // ── raw per-item values + provenance (lets the Integrator re-derive / cross-align) ──
  "series": [
    {
      "i": 0,
      "t0Ms": 1781724240000,           // floating tMs — cross-node alignment key
      "date": "2026-05-15",            // getUTC* render of t0Ms (Clock Contract §5)
      "weight": 0.92,                  // the COEFFICIENT the fits applied (0.05..1), never null
      "weightAbsent": true,            // present ONLY on an item with no measured coverage
      "lowQuality": false,             // null when weightAbsent — unknown is not low
      "values": { "rmssd": 38.0, "sdnn": 52.0, "hr": 58, "pi": 3.1 }
    }
    // … one per item, ascending by t0Ms
  ],

  // ── pre-computed user-facing callouts, ranked (|z| × significance) ──
  "headline": [
    "rMSSD +1.8σ vs your 6-night baseline",
    "ODI-4 shifted −3.4/hr (95% CI excludes 0)"
  ]
}
```

---

## 3. Field semantics & rules

- **`schema.generated`** is a real-UTC ISO instant (export wall-clock) — the *only* non-floating
  timestamp in the envelope. Everything time-physiological (`t0Ms`, `firstT0Ms`, `lastT0Ms`) is
  **floating wall-clock `tMs`** per the Clock Contract; render with `getUTC*`.
- **`metrics[*].goodDirection`** is mandatory and drives `trend.label`. `"up"` = higher is
  healthier (rMSSD, SpO₂, sleep-eff); `"down"` = lower is healthier (ODI-4, HR, NSI, AI, T90).
- **`trend.label`** = `improving`/`declining` only when Mann–Kendall is significant
  (`p < 0.10` and `|tau| > 0.15`) **and** resolved against `goodDirection`; else `stable`;
  `insufficient` when `n < 4`. At `n = 3` the test cannot pass: the most extreme ordering gives
  `p = 0.30`. At `n = 4` it gives `p = 0.089` (Tern batch 58 IN-6, 2026-12-02).
- **`trend.mannKendall.tau` is Kendall's tau-a, not tau-b** (board #20305 A2). Each `*-cross.js`
  engine computes `tau = S / (n(n−1)/2)`, with no correction for ties. Two equal values give a
  pair of 0 in `S` but stay in the denominator. Thus with ties `|tau|` is smaller than tau-b:
  three values of 58 and then three of 64 give tau 0.6, where tau-b is 0.77.
- **The `p` and the gate with ties.** The variance of `S`
  in the `p` has no tie term either, so `p` is larger than with that term. With ties, both
  parts of the `|tau| > 0.15` and `p < 0.10` gate are stricter, so a series with many equal
  values reads `stable` more often. A reader must not compare this `tau` with a tau-b from other
  software.
- **A `NaN` reads as a tie.** The comparison `d > 0 ? 1 : d < 0 ? -1 : 0` reads a `NaN` difference as a tie.
  No path reaches it, because `crossNight` drops each value that is not a finite number before
  the call, in all eight engines.
- **An undated order has no trend** (Tern batch 81 C1, 2026-12-03). When `trend.slopeBasis` is not
  `"day"`, the engine read the points in sort order. That order is not a measured sequence.
  `trend.label` is then `insufficient`, and `change` is `null`. `trend.labelReason` is
  `"undated-item"` when at least one point has no stamp. It is `"no-day-rate"` when every point has
  a stamp and the engine gave no rate per day, for example because all stamps are equal (2026-12-26).
  `slopeBasis` names the fit that gave a value, so it is then `"recording"`. `labelReason` is additive and
  optional, so §4 holds the shape at v1.0.
- **`refused`** (optional, additive) is present when the metric definition carries a
  `reason(item)` getter, or when at least one item holds no value. It counts the items whose value is
  absent: `n` with a stated reason, `byReason` keyed by that reason, and `unexplained` for the rest.
  A definition with no getter states no cause, so each of its absent items is `unexplained`. A metric
  without the block has a value on every item (Tern batch 58 IN-2, 2026-12-02; extended 2026-12-22).
- **`change`** is `null` for `n < 7` (bootstrap CI not meaningful on tiny samples), and `null` over
  an undated order (see above).
- **`change.compared`** (additive) names the two halves: `first` and `second`, each with `n`,
  `firstT0Ms`, `lastT0Ms`, `firstDate` and `lastDate`. A half holds only items that carry the metric,
  so it can span less than half of the window. An odd `n` leaves the middle item in neither half. The
  field is `null` when the engine counted other points than the envelope passed.
- **`baseline.window`** is `prior-<n − 1>` from `n = 3`, and `null` below it. At `n = 2` the block
  holds no mean and no SD, so it names no baseline (Tern batch 81 C2, 2026-12-03).
- **`baseline.zLatest`** uses prior-items mean±SD over the items that hold the metric. It describes
  the LAST item that holds the metric, which `zItem` and `zT0Ms` name. That item is not always the
  newest item. A headline callout fires only when `zItem` is the newest DATED item, and it counts
  the baseline as the `n − 1` prior items. `flag` set when `|z| ≥ 1`.
- **An undated item is never the z subject** (Tern batch 76 A4, 2026-12-03). The undated item stays
  in `central` and the baseline mean and SD. When the last item that holds the metric is
  undated, the envelope gives the engine the undated items first, so `zItem` names the newest dated
  item. With no dated item, `zLatest` and `zItem` are `null` and `baseline.zReason` is
  `"no-dated-item"`. `zReason` is additive and optional, so §4 holds the shape at v1.0.
- **Quality:** low-quality items are **shown** in `series` (with `lowQuality:true`) but
  down-weighted in every fit/aggregate via `weight`. Never silently dropped.
- **Absent coverage (§∅):** a `weightOf` that returns `null` states that NOBODY MEASURED this
  item's coverage. The item then publishes `weightAbsent: true` and `lowQuality: null`, and
  `window.weightAbsentCount` counts it. **The absence travels on the flag, never on the number:**
  `weight` always states the COEFFICIENT the fits applied, which here is the same 0.05 floor a
  measured near-zero coverage takes. That field is re-derivation provenance — a consumer reads it
  back as the per-point weight — so a `null` there re-fabricates a full-weight night in every
  consumer that defaults an absent weight to 1. **The item keeps its place** in `window.count`, in
  `firstT0Ms`/`lastT0Ms`/`spanDays` and in every metric's `n`, which removes the unearned
  confidence without removing the record; dropping the item instead would move the absence into the
  count and the published span. In a block with `coverageWeighted: true`, an unmeasured coverage
  **never** weighs 1 — that made an unmeasured night outweigh a night measured at 90 %. In a block with
  `coverageWeighted: false` no item has a coverage share, so an absent weight fits as 1 and only the
  flag and the count mark it. The 0.05 floor there made one kind of row outvote the other 20 to 1. A node with no coverage notion at all omits `weightOf`
  entirely, weighs every item 1 and says so through `coverageWeighted: false` (the default when no
  `weightOf` is passed). An item on which NO metric measured a value takes the same `weightAbsent`
  path: it measured nothing, so it earned no weight. `weightAbsent` is additive and optional, so §4
  holds the shape at v1.0.
- **Per-metric weight (Tern batch 77 A4):** a metric def MAY carry its own `weightOf(item)`. Use it
  when the metric covers only part of the item, as CPAPDex ODI covers only the oximetry hours. The
  envelope reads it with the same clamp, the same 0.05 floor and the same §∅ absent arm as the item
  weight. That metric's fits use it, and each series row that holds the metric's value publishes it in
  `metricWeights: { <id>: w }`. An absent weight also adds the id to `metricWeightAbsent`, and the
  metric block counts those rows in `ownWeight.weightAbsentCount`. A consumer that re-derives a metric
  reads `metricWeights[id]` before `weight`. A def with no `weightOf` reads the item weight, so these
  fields are additive and optional, and §4 holds the shape at v1.0.
- **Undated items** sort last. When any item is undated, `spanDays` is `null` and `undatedCount`
  says how many items have no stamp, because a span over the dated items does not describe the window.
  An undated item does not take the z or the headline (see `baseline.zLatest`).
- **Missing metric on an item** → omit from that metric's `n`/series-value; never coerce to 0.

---

## 4. Versioning policy

| Bump | When |
|---|---|
| `schema.version` (shape) | A field is removed/renamed/retyped, or a required field added. Additive *optional* fields do **not** bump it. |
| `schema.engineVersion` (math) | Any change to `crossNight()` numerics (slope, MK, bootstrap, z). Consumers must not compare trends across differing `engineVersion`. |

Consumers branch on `schema.version`'s **major**. A v1.x envelope is forward-readable by a v1.y
consumer (additive-only within a major). The longitudinal store records the `engineVersion` that
produced each stored aggregate so historical trends aren't silently re-mixed.

---

## 5. Consumer guidance (Integrator)

1. Validate with `CrossNightEnvelope.validate(env)`. It also checks the blocks against each other:
   `window.count` equals `series.length`, each metric `n` is at most `window.count`, a `weightAbsent`
   row carries the `W_FLOOR` weight (or 1 when `coverageWeighted` is false), and `weightAbsentCount` equals the flagged rows. At minimum,
   check `schema.name === "ganglior.crossnight"` and the major version.
2. Align across nodes by **`series[].t0Ms` / `date`** — two nodes recording the same civil night
   produce the same floating `t0Ms` by construction (Clock Contract), so a date join is exact
   without anyone sharing a timezone.
3. Read `metrics[id].goodDirection`/`unit`/`label` directly — do not hardcode per-node metric
   dictionaries.
4. For cross-node correlation, prefer the raw `series[].values` (re-derive jointly) over the
   per-node `trend` (which is single-signal).

---

## 6. Conformance checklist (every node that emits a `crossNight` block)

- [ ] Block validates against `CrossNightEnvelope.validate`.
- [ ] `schema.name === "ganglior.crossnight"`, `version` + `engineVersion` present.
- [ ] All `t0Ms`/`firstT0Ms`/`lastT0Ms` are floating wall-clock; `date` is a `getUTC*` render.
- [ ] Every metric carries `label`, `unit`, `goodDirection`.
- [ ] `change` is `null` when `n < 7`; `trend.label === "insufficient"` when `n < 4`.
- [ ] Low-quality items appear in `series` flagged, not dropped.
- [ ] An item with no measured coverage carries `weightAbsent`, stays in `count` and in the span,
      and weighs the floor. It weighs 1 only when `coverageWeighted` is false.
- [ ] `engineVersion` matches the local `crossNight` implementation's version.

---

## 7. Adoption status

| Node | Per-item export | `crossNight` envelope |
|---|---|---|
| **PpgDex** | v2.0 ✓ | **emits `ganglior.crossnight` v1.0 ✓** (reference adopter) |
| **ECGDex** | v2.0 ✓ (arrayed at ≥2) | **emits `ganglior.crossnight` v1.0 ✓** (migrated — shape only, math unchanged; in-app card untouched) |
| **OxyDex** | v2.0 array (≤2 nights byte-identical) | **emits `ganglior.crossnight` v1.0 ✓** (migrated; export wraps to `{nights, crossNight}` only at ≥3 nights) |
| **PulseDex** | bare object (single) / arrayed at ≥2 | **emits `ganglior.crossnight` v1.0 ✓** (multi-day model added; single-recording byte-identical; `rowSelection` names the one length class that the block trends, `spot`, `overnight` or `continuous`, and `droppedItems.byReason` counts what left) |
| **CPAPDex** | v2.0 ✓ | **emits `ganglior.crossnight` v1.0 ✓** (`cpapdex-cross.js`; carries `pressureChangePoints`, `compliancePct`) |
| **HRVDex** | v2.0 ✓ | **emits `ganglior.crossnight` v1.0 ✓** (`hrvdex-cross.js`, 2026-11-11; `unit:'recording'`, uniform item weights — a Welltory row states no coverage fraction; ids rmssd·sdnn·hrRest·stress·hrvScore; `hrvScore` reads vendor rows only, and `metrics.hrvScore.importScoresExcluded` counts the scores that the source rule left out, at the parser, the restore or the import; the block trends one record class, all-night or spot, `hrRest` reads all-night and morning rows only, and a generated row leaves when a real row is present; `rowSelection` states the class and the counts, and `droppedItems.byReason` states why a row left; the native rolling 7-day z-scores/slopes stay in the app) |
| **GlucoDex** | v2.0 ✓ | **emits `ganglior.crossnight` v1.0 ✓** (`glucodex-cross.js`, 2026-11-11; `unit:'day'` over the `perDay()` series, uniform item weights — a day row states a sample count and no denominator; ids mean·gmi·cv·tir·timeBelow·timeAbove; the native AGP / MODD / MAGE reads stay in the app, because they are whole-wear numbers with no per-day series) |
| **MotionDex** | v2.0 ✓ | **emits `ganglior.crossnight` v1.0 ✓** (`motiondex-cross.js`, 2026-11-11; `unit:'session'` over the sessions `motiondex-app.js` now keeps, uniform item weights — a session states no coverage fraction; ids movementIndex·immobileFrac·sqiConf·supineFrac·respRate; items are per-session node-export envelopes, so the export's own refusals travel into the fold) |
| **Integrator** | — | consumer; reads this shape only |

**8 of the 8 nodes emit** (the `Integrator` row below is a consumer, not a candidate emitter — an earlier
"5 of 9" counted it). *(Table completed 2026-07-18 — it previously omitted CPAPDex, which does emit, and
listed no non-emitters at all, so it read as full adoption. Verified by `ls -1 *-cross.js` = exactly 5 on that date, and by
executing `integrator-longitudinal.js`: an HRVDex-shaped node-export ingests as `{"count":0}`, a real envelope
as `{"count":1}`. The generic longitudinal consumer presupposes the producer — a node with no envelope is
structurally absent from the cross-node date join, per `ENGINE-VERIFICATION-FINDINGS-2026-07-18-BRIEF.md` §1.7.
The related stale prose in `integrator-longitudinal.js` has since been FIXED — its header then read
"FIVE of the eight nodes emit" and named them (it reads EIGHT since 2026-11-11), so this note's own warning is retired. Both statements are
now gate-backed: `crossnight-adoption` asserts this table against `ls *-cross.js` in both directions, so
neither the doc nor the header can drift from the filesystem again.)* *(2026-11-11 — HRVDex joined the emitters: `hrvdex-cross.js` wraps HRVDex's OWN crossNight engine in the shared envelope, so no HRVDex number changed, and the block rides in `hrvBuildNodeExport`, which the app, the Data Unifier and OverDex all call. GlucoDex and MotionDex remain, so residue `2026-11-08-three-nodes-emit-no-crossnight-export` stays open for them.)*

*(2026-11-11 — GlucoDex joined the emitters in the same way: `glucodex-cross.js` carries the engine region BYTE-IDENTICAL to the four siblings and folds `r.daily`, the per-day series `perDay()` already wrote, so no GlucoDex number changed. MotionDex alone remains, and residue `2026-11-08-three-nodes-emit-no-crossnight-export` stays open for it. MotionDex is a different unit, not a smaller one: one MotionDex file is one session, `compute(input)` reads one recording, and the node holds no multi-session series to fold, so an envelope over it needs a multi-session model first.)*

*(2026-11-11 — MotionDex joined the emitters and the table is now full: `motiondex-cross.js` carries the engine region BYTE-IDENTICAL to the five siblings, and the suite holds the six against each other. MotionDex was `the unmitigated case` because it held no series to fold — one file was one session and `compute(input)` read one recording, so the node replaced its result on every load. `motiondex-app.js` now KEEPS each computed session, keyed by that session's own floating `t0Ms`, which is the same multi-day model PulseDex gained for the same reason. A single loaded session still exports the same bytes under the same name; at two or more the export wraps to an array of per-session v2.0 envelopes plus the aggregate header, the ECGDex shape. The items the engine folds ARE those envelopes rather than raw `compute()` summaries, because `buildNodeExport` is where this node's refusals live — it nulls `immobileFrac` over a device-clock seam and unwraps the SQI block through its own absent-flag list — so folding the summary would copy that judgement into a second place. Five of the ten graded ids are absent from the table for one stated reason: the export's `motion` block does not carry them.)*

Migration is shape-only and additive — no node's `crossNight()` math changes.
