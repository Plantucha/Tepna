/*
 * tools/probe-batteries/glucodex-dsp.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * THE glucodex-dsp.js BATTERY — inputs for `tools/probe-equivalence.mjs`.
 *
 * Full sweep 2026-08-10: 836 tested, 280 killed, 5 invalid, 551 survivors → 33.7 %, `canary: NONE`.
 * RE-SWEEP after the genSynthetic + locateColumns bootstraps: 835 tested, 314 killed, 5 invalid,
 * 516 survivors, `canary: PASSED`. With 48 recorded equivalents the DISTINGUISHABLE rate is
 * 314/782 = 40.2 %, up from 34.7 %.
 *
 * ⚠️ THE FLEET MAP'S ROW FOR THIS FILE IS WRONG. It reported 55 % from a 60-mutant sample (33/60);
 * the population is 33.7 %. One standard error on a 60-draw at this rate is 6.1 points, so 55 % sits
 * 3.5 SE away — not sampling noise. Three earlier files had confirmed the sampling method
 * (ppgdex 33→34.0, motiondex 37→37.3, cpapdex 40→40.4) and glucodex is the first to refute it. Quote
 * 33.7 %, and treat the map's other unswept rows as estimates rather than measurements.
 *
 * ── EVERY CONTRACT HERE WAS READ FROM THE SOURCE, NOT INFERRED ───────────────────────────────
 * That sentence is in this header because the cpapdex battery cost two rounds by doing the opposite:
 * `oximetryLane` got `{channels:[…]}` when the code reads `rec.signals` keyed by name, and
 * `_synthEdfSet` got 19 invented option names when it reads exactly one. Both produced batteries that
 * measured nothing. So, read from the source:
 *
 *   genSynthetic(opts)           opts.days (14), opts.profile ('healthy' | 'predm'), opts.cadence (5)
 *   parseNutrition(text)         CSV/TSV; delimiter auto-detected; header matched by SUBSTRING
 *   detectClampSaturation(vals)  a flat numeric array; `detected: null` with a reason under 20 finite readings
 *   parseCSV(text) · coreMetrics(vals) · analyze(parsed, progress, opts)
 *
 * ── WHERE THE SURVIVORS ARE ──────────────────────────────────────────────────────────────────
 *   90  genSynthetic           public
 *   62  clean                  not exported — reached through analyze()
 *   46  parseNutrition         public
 *   35  detectClampSaturation  public
 *   30  locateColumns          not exported — reached through parseCSV()
 *   24  postprandial · 20 detectSessions · 19 _ckMk · 18 excursions · 13 dawnPhenomenon
 * ══════════════════════════════════════════════════════════════════════════════════════════ */

/* The export road reads five shared modules through a guard (`typeof SQTable !== 'undefined'`), so a realm
   without them does not fail: `signalQuality`, `timing`, `contentId` and `crossNight` give null, and each
   mutant behind the guard reads as equivalent. `clock.js` is not in the GlucoDex bundle; it stays here
   because the battery had it. */
export const deps = ['kernel-constants.js', 'clock.js', 'signal-frame.js', 'sq-table.js', 'dex-export.js', 'crossnight-envelope.js', 'glucodex-cross.js'];

export function realmGlobals() {
  const ctx = {
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Symbol,
    Map,
    Set,
    RegExp,
    Error,
    TypeError,
    RangeError,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
    Float64Array,
    Float32Array,
    Int32Array,
    Uint8Array,
    Uint32Array,
    ArrayBuffer,
    DataView,
    setTimeout,
    clearTimeout,
    Promise,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} }
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  return ctx;
}

export function subject(ctx) {
  const G = ctx.GLUDSP;
  if (!G || typeof G.detectClampSaturation !== 'function') return null;
  /* The export road is on the second namespace, `GlucoDex`. */
  return Object.assign({}, G, { APP: ctx.GlucoDex || {} });
}

/* The digest of probe-realm.mjs: each member of a long list and of a typed array is in its hash, and
   null, NaN and 0 stay apart (#26962 B2, #26969 condition 3). */
import { digest as s } from '../probe-realm.mjs';
const call = (fn, args) => {
  if (typeof fn !== 'function') return 'ABSENT';
  try {
    return s(fn.apply(null, args));
  } catch (e) {
    return 'THREW:' + String(e && e.message).slice(0, 80);
  }
};

/* ── detectClampSaturation ────────────────────────────────────────────────────────────────────
   It contrasts the count AT the exact bound against the mean per-bin count just inside it, because a
   genuine tail THINS toward its extreme while a hardware clip PILES UP. The shipped bug it exists to
   catch is concrete: a real Abbott Lingo export railed at 54 mg/dL with 46 readings AT the floor
   against 15 and 14 beside it went undetected and shipped 37 unflagged nocturnal_hypo events at
   conf 0.97. So the cases below are that shape and its negation, plus the n<20 guard from both
   sides — nothing else in this function is reachable without them. */
function railed({ n = 300, floor = 54, atFloor = 46, inner = 15, base = 110 } = {}) {
  const v = [];
  for (let i = 0; i < atFloor; i++) v.push(floor);
  for (let i = 0; i < inner; i++) v.push(floor + 1);
  for (let i = 0; i < inner; i++) v.push(floor + 2);
  while (v.length < n) v.push(base + ((v.length * 7) % 40));
  return v;
}
function thinningTail({ n = 300, floor = 54, base = 110 } = {}) {
  const v = [];
  for (let k = 0; k < 12; k++) for (let i = 0; i < Math.max(1, 12 - k); i++) v.push(floor + k);
  while (v.length < n) v.push(base + ((v.length * 7) % 40));
  return v;
}
const CLAMP_CASES = [];
{
  for (const n of [0, 1, 19, 20, 21, 300]) CLAMP_CASES.push(railed({ n }));
  for (const atFloor of [0, 1, 14, 15, 16, 46, 200]) CLAMP_CASES.push(railed({ atFloor }));
  for (const inner of [0, 1, 15, 45, 46]) CLAMP_CASES.push(railed({ inner }));
  /* THE READING FLOOR, ON ITS EDGE (#26962 B1). `railed({ n })` adds 76 values before it reads `n`, so
     the five small `n` above are one list of 76. These lists hold exactly 19, 20 and 21 finite readings
     with a spread: `nRead <= 20` differs at 20 and `nRead < 19` differs at 19. The second three add
     non-finite members, because the floor counts the finite readings and not the length. */
  const exact = (k) => Array.from({ length: k }, (_, i) => (i < 8 ? 54 : 55 + ((i * 7) % 40)));
  for (const k of [19, 20, 21]) CLAMP_CASES.push(exact(k));
  for (const k of [19, 20, 21]) CLAMP_CASES.push(exact(k).flatMap((v, i) => (i % 4 ? [v] : [v, NaN])));
  /* BOTH ENDS, WITH THE KNOWN VENDOR BAND ON ITS EDGES. The lists above have a rail at 54 or far outside
     the band, and none has a rail at both ends. So no input separated `>= 53` from `> 53`, or one `&&` of
     the vendor rule from `||`. Each end has `[at the bound, one unit inside, two units inside]` readings:
     a full rail stands alone (30×), a soft rail has 3× its neighbours, and `none` is one reading. */
  const FULL = [30, 0, 0];
  const SOFT = [30, 10, 10];
  const NONE = [1, 0, 0];
  const twoEnds = (lo, hi, atLo, atHi) => {
    const v = [];
    atLo.forEach((n, d) => v.push(...new Array(n).fill(lo + d)));
    atHi.forEach((n, d) => v.push(...new Array(n).fill(hi - d)));
    for (let i = 0; i < 120; i++) v.push(100 + ((i * 7) % 40));
    return v;
  };
  for (const lo of [52, 53, 54, 57, 58]) for (const hi of [194, 195, 200, 205, 206]) for (const end of [FULL, SOFT]) CLAMP_CASES.push(twoEnds(lo, hi, end, end));
  for (const [lo, hi] of [
    [54, 200],
    [40, 200],
    [54, 300]
  ])
    for (const atLo of [FULL, SOFT, NONE]) for (const atHi of [FULL, SOFT, NONE]) CLAMP_CASES.push(twoEnds(lo, hi, atLo, atHi));
  CLAMP_CASES.push(thinningTail({}));
  CLAMP_CASES.push(railed({ floor: 40 }));
  CLAMP_CASES.push(railed({ floor: 400, base: 60 })); // a CEILING rail rather than a floor
  CLAMP_CASES.push(new Array(300).fill(100)); // every value identical ⇒ hi <= lo
  CLAMP_CASES.push(new Array(300).fill(0).map((_, i) => (i % 2 ? NaN : 100))); // half non-finite
  CLAMP_CASES.push(new Array(300).fill(NaN)); // wholly non-finite ⇒ lo/hi never set
  CLAMP_CASES.push([54, 54, 54]);
  CLAMP_CASES.push([]);
  CLAMP_CASES.push(null);
  CLAMP_CASES.push(undefined);
}

/* ── parseNutrition ──────────────────────────────────────────────────────────────────────────
   Header columns are matched by SUBSTRING (`h.includes('date')`), `net carb` is matched before
   `carbs`, and the delimiter is auto-detected — so the branches are about header WORDING and
   separator, not about row values. Hence the header variants below. */
const nut = (header, rows, delim = ',') => [header.join(delim)].concat(rows.map((r) => r.join(delim))).join('\n');
const NUT_CASES = [];
{
  const R = [
    ['2026-07-01', '08:12', 'Breakfast', '420', '31', '38'],
    ['2026-07-01', '13:05', 'Lunch', '650', '54', '61'],
    ['2026-07-01', '19:40', 'Dinner', '780', '66', '72']
  ];
  NUT_CASES.push(nut(['Date', 'Time', 'Group', 'Energy', 'Net carbs', 'Carbs'], R));
  NUT_CASES.push(nut(['date', 'time', 'group', 'kcal', 'net carb', 'carbohydrate'], R));
  NUT_CASES.push(nut(['Day', 'Time', 'Group', 'Calories', 'Carbs', 'Net carbs'], R)); // order swapped
  NUT_CASES.push(
    nut(
      ['Date', 'Time', 'Group', 'Energy', 'Carbs'],
      R.map((r) => r.slice(0, 5))
    )
  ); // no net-carb column
  NUT_CASES.push(
    nut(
      ['Date', 'Time', 'Group', 'Energy', 'Net carbs'],
      R.map((r) => r.slice(0, 5))
    )
  ); // no plain carbs
  NUT_CASES.push(nut(['Date', 'Time', 'Group', 'Energy', 'Net carbs', 'Carbs'], R, '\t')); // TSV
  NUT_CASES.push(nut(['Date', 'Time', 'Group', 'Energy', 'Net carbs', 'Carbs'], R, ';'));
  NUT_CASES.push(nut(['Date'], [['2026-07-01']])); // one column, minimum rows
  NUT_CASES.push('Date,Time\n"2026-07-01","08:12"'); // quoted fields
  NUT_CASES.push('Date,Time\n"a,b",08:12'); // a delimiter INSIDE quotes
  NUT_CASES.push(nut(['Nope', 'Nada'], [['1', '2']])); // no recognised column at all
  NUT_CASES.push('Date,Time,Group,Energy\r\n2026-07-01,08:12,Breakfast,420'); // CRLF
  NUT_CASES.push('only one line');
  NUT_CASES.push('');
  NUT_CASES.push('\n\n');

  /* ⚠️ EVERY CASE ABOVE DATES ITS ROWS `2026-07-01` — ISO, and therefore UNAMBIGUOUS. So none of them
     reaches the file-level DMY/MDY resolution at all, and the control that mutates it
     (`if (c.length < 2 || !c[ci.date]) continue`, the loop that BUILDS `nutStamps`) read as
     equivalent: with the `!` dropped the array comes out empty, `_ckResolveDMY([], false)` falls back
     to the same MDY default an all-ISO file was already getting, and the output does not move.

     A parser can only be caught mis-resolving an order when the input HAS an order to resolve. */
  const R2 = (d) => [d, '08:12', 'Breakfast', '420', '31', '38'];
  const H2 = ['Date', 'Time', 'Group', 'Energy', 'Net carbs', 'Carbs'];
  // Ambiguous days only ⇒ nothing proves DMY ⇒ the MDY tiebreaker stands.
  NUT_CASES.push(nut(H2, [R2('05/07/2026'), R2('06/07/2026'), R2('07/07/2026')]));
  // One day > 12 PROVES DMY and locks it for the file — so 05/07 becomes 5 July, not 7 May.
  NUT_CASES.push(nut(H2, [R2('05/07/2026'), R2('13/07/2026'), R2('06/07/2026')]));
  // Same proof arriving LAST: the lock must be resolved from the whole file, not the first row.
  NUT_CASES.push(nut(H2, [R2('05/07/2026'), R2('06/07/2026'), R2('25/07/2026')]));
  // A row with an EMPTY date cell among dated ones — the other half of that `continue`.
  NUT_CASES.push(nut(H2, [R2('05/07/2026'), ['', '09:00', 'Snack', '120', '9', '11'], R2('13/07/2026')]));
  // Date-only cells (no time column populated) still have to resolve an order.
  NUT_CASES.push(
    nut(
      ['Date', 'Energy', 'Carbs'],
      [
        ['05/07/2026', '420', '38'],
        ['13/07/2026', '650', '61']
      ]
    )
  );
}

/* ── analyze() — THE GATEWAY TO MOST OF THE FILE ──────────────────────────────────────────────
   Of 516 survivors, the five original families covered ~190. The rest are not unreachable; they sit
   in functions the module does not export — `clean`, `detectSessions`, `applySessionCorrections`,
   `analyzableIndex`, `variability`, `daypartVariability`, `dawnPhenomenon`, `nocturnalHypo`,
   `excursions`, `postprandial`, `correlateNutrition`, `agp`, `perDay`, `tierOf` — and every one of
   them is called by `analyze(parsed, progress, opts)`, which IS exported.

   The contract, read from the source rather than guessed (the cpapdex lesson):
     parsed  {tMs, vMgdl, unit, t0Ms}  — exactly what parseCSV and genSynthetic both return
     opts    mealMarkers · biasOffset · levelSessions · deDrift · nutrition
     throws  when fewer than 6 readings survive cleaning

   `genSynthetic` supplies the input, so the generator this battery already exercises doubles as the
   fixture source — no invented shapes, and the two profiles differ in base level, dawn amplitude,
   three meal peaks and a decay constant. */
function series(G, { days = 3, profile = 'healthy', cadence = 5 } = {}) {
  return G.genSynthetic({ days, profile, cadence });
}
/* Deep-copy before mutating: `analyze` writes through `c.gV` when biasOffset is set, and a shared
   fixture would make each case depend on the order the previous ones ran in. */
const cp = (p) => ({ tMs: p.tMs.slice(), vMgdl: p.vMgdl.slice(), unit: p.unit, t0Ms: p.t0Ms, source: p.source });
function shift(p, fn) {
  const q = cp(p);
  for (let i = 0; i < q.vMgdl.length; i++) q.vMgdl[i] = fn(q.vMgdl[i], i, q.tMs[i]);
  return q;
}
function punch(p, fromFrac, toFrac) {
  // remove a contiguous block — a real sensor gap, which `clean` must account as gapMin not activeMin
  const q = cp(p);
  const a = Math.floor(q.tMs.length * fromFrac),
    b = Math.floor(q.tMs.length * toFrac);
  q.tMs.splice(a, b - a);
  q.vMgdl.splice(a, b - a);
  return q;
}

/* ONE probe, MANY families. A family's `fn` names the function whose LINE RANGE decides which
   survivors it claims and which kills serve as its controls — it does not have to be the function the
   probe calls. So the pipeline probe below is registered once per pipeline function: every family
   sees the same 50 fingerprints, but each is scored against its own function's mutants, and each
   therefore needs its own controls to separate. Registering them as a single `analyze` family would
   have classified only the 13 survivors inside `analyze` itself and silently left the other ~300
   untouched — the tool would have looked like it ran. */
/* ── MADE-UP FRAMES ───────────────────────────────────────────────────────────────────────────
   A formula and not `genSynthetic`: each value is readable from the call, and a mutant in the generator
   does not move these cases. The first instant is 2026-01-05 00:00, a made-up date. */
const MIN = 60000;
const F0 = Date.UTC(2026, 0, 5);
const wave = (m) => Math.round(120 + 45 * Math.sin((2 * Math.PI * m) / 480) + 15 * Math.sin((2 * Math.PI * m) / 170));
function frame({ hours = 48, cad = 5, at = wave, t0 = F0, extra = {} } = {}) {
  const tMs = [];
  const vMgdl = [];
  for (let m = 0; m < hours * 60; m += cad) {
    const v = at(m);
    if (v === undefined) continue; // no row at all
    tMs.push(t0 + m * MIN);
    vMgdl.push(v);
  }
  return Object.assign({ tMs, vMgdl, unit: 'mg/dL', t0Ms: tMs.length ? tMs[0] : null, source: 'made-up' }, extra);
}
/* `at` with a stretch replaced: [from, to) in minutes, and a value or undefined (no row). */
const cut =
  (...spans) =>
  (m) => {
    for (const [a, b, v] of spans) if (m >= a && m < b) return typeof v === 'function' ? v(m) : v;
    return wave(m);
  };
/* Low / High cells as `parseCSV` hands them on: no row in the series, one `{ tMs, side }` member each. */
const cens = (from, to, side, cad = 5, off = 0) => {
  const out = [];
  for (let m = from; m < to; m += cad) out.push({ tMs: F0 + m * MIN + off, side });
  return out;
};
const seam = (m, fromOffsetMin, toOffsetMin) => ({ tMs: F0 + m * MIN, fromOffsetMin, toOffsetMin, stepMin: toOffsetMin - fromOffsetMin, reason: 'clock-seam' });

/* The absences `parseCSV` states beside the series. Each list below was on no case before, so each mutant
   in the code that reads it was reached with an empty list only. */
function SEAM_CENSOR_CASES() {
  const low = cens(1560, 1600, 'low'); // 02:00 on day 2, a nocturnal stretch
  const high = cens(840, 870, 'high');
  const F = (o) => frame(Object.assign({ hours: 72 }, o));
  const lowAt = cut([1560, 1600, undefined], [1540, 1560, 62], [1600, 1620, 64]);
  const cases = [
    [F({ at: lowAt, extra: { censored: low } }), {}],
    [F({ at: lowAt }), {}], // the same series, with nothing stated about the hole
    [F({ at: cut([840, 870, undefined], [825, 840, 262], [870, 885, 258]), extra: { censored: high } }), {}],
    [F({ at: cut([1560, 1600, undefined], [840, 870, undefined]), extra: { censored: high.concat(low) } }), {}],
    [F({ extra: { censored: cens(600, 630, 'low') } }), {}], // a cell ties with a reading
    [F({ extra: { censored: cens(600, 630, 'high', 5, 150000) } }), {}], // off the grid by half a step
    [F({ at: cut([1440, 2160, undefined]), extra: { censored: cens(1440, 2160, 'low') } }), {}], // most of a day below
    [F({ at: cut([1440, 2160, undefined]), extra: { censored: cens(1440, 2160, 'high') } }), {}],
    [F({ extra: { censored: [] } }), {}],
    // a clock seam: at noon, at midnight, two of them, and one outside the record
    [F({ extra: { clockSeams: [seam(2160, 60, 120)] } }), {}],
    [F({ extra: { clockSeams: [seam(1440, 120, 60)] } }), {}],
    [F({ extra: { clockSeams: [seam(720, 60, 120), seam(3600, 120, 60)] } }), {}],
    [F({ extra: { clockSeams: [seam(99999, 60, 120)] } }), {}],
    [F({ extra: { clockSeams: [] } }), {}],
    [F({ at: lowAt, extra: { censored: low, clockSeams: [seam(2160, 60, 120)] } }), {}],
    // the opening of a wear: declared, suspected and not stated
    [F({ at: cut([0, 60, 48]) }), {}],
    [F({ at: cut([0, 60, 48]) }), { warmupMin: 0 }],
    [F(), { warmupMin: 60 }],
    [F(), { warmupMin: 120 }],
    [F({ extra: { warmupMin: 60 } }), {}],
    [F({ at: cut([1440, 1590, undefined], [1590, 1650, 50]) }), { warmupMin: 60 }], // a second wear
    [F({ at: cut([1440, 1590, undefined], [1590, 1650, 50]), extra: { declaredChanges: [F0 + 1500 * MIN] } }), {}],
    [F({ at: cut([1440, 1590, undefined], [1590, 1650, 50]), extra: { declaredChanges: [F0 + 1200 * MIN] } }), {}],
    [F({ at: cut([1440, 1529, undefined]) }), { warmupMin: 60 }], // the two sides of the 90 min wear boundary
    [F({ at: cut([1440, 1535, undefined]) }), { warmupMin: 60 }],
    // absent and non-positive members
    [F({ at: cut([600, 660, null], [700, 730, NaN]) }), {}],
    [F({ at: cut([600, 660, 0], [700, 730, -4]) }), {}],
    [F({ at: cut([1440, 2880, 0]) }), {}], // a day with no positive reading
    // what the parser dropped, handed on as stated
    [F({ extra: { rowsDropped: { value: 2, stamp: 1, dayOrder: 0, change: 1 }, duplicateStamps: { total: 3, atSeam: 2, unexplained: 1 } } }), {}],
    // low and high excursions with both recovery ends
    [F({ at: cut([1500, 1530, 60], [1530, 1540, 74], [1540, 1560, 52], [3000, 3060, 270]) }), {}],
    [F({ at: cut([1500, 1510, 60], [4290, 4320, 50]) }), {}] // one too short, one open at the end
  ];
  const unequal = F();
  unequal.vMgdl = unequal.vMgdl.slice(0, -7); // the value list is shorter than the stamp list
  cases.push([unequal, {}]);
  return cases;
}

function analyzeProbe(G) {
  {
    const out = [];
    const base = series(G, { days: 3 });
    const long = series(G, { days: 14 });
    const pre = series(G, { days: 3, profile: 'predm' });

    /* Both profiles, three cadences, three lengths — the tier thresholds and the AGP binning all
         read off span and cadence rather than off values. */
    for (const profile of ['healthy', 'predm']) for (const days of [1, 3, 14]) for (const cadence of [5, 15]) out.push(call(G.analyze, [series(G, { days, profile, cadence }), null, {}]));

    /* biasOffset is applied with a Math.max(20, …) FLOOR, so a large negative offset is the only
         input that exercises the clamp — a small one leaves it untouched. */
    for (const biasOffset of [0, 12, -12, -200, 200]) out.push(call(G.analyze, [cp(base), null, { biasOffset }]));

    /* The session corrections, each alone and together: `sessionsOut` is recomputed only when one
         of them actually changed the series, which is a branch no single-flag case reaches. */
    for (const levelSessions of [false, true]) for (const deDrift of [false, true]) out.push(call(G.analyze, [cp(base), null, { levelSessions, deDrift }]));
    out.push(call(G.analyze, [cp(long), null, { levelSessions: true, deDrift: true }]));

    /* GAPS. `clean` splits active from gap time; a series with no gap never exercises that split,
         and the tier is a function of activeMin and pctActive rather than of span. */
    out.push(call(G.analyze, [punch(long, 0.3, 0.35), null, {}])); // one modest gap
    out.push(call(G.analyze, [punch(punch(long, 0.2, 0.25), 0.6, 0.7), null, {}])); // two gaps
    out.push(call(G.analyze, [punch(long, 0.1, 0.9), null, {}])); // most of the record missing

    /* VALUE REGIMES — the TIR cuts, the hypo detector and the excursion finder are all threshold
         comparisons, so each needs a series that sits ON the relevant side rather than near it. */
    out.push(call(G.analyze, [shift(base, (v) => v + 90), null, {}])); // persistent hyper
    out.push(call(G.analyze, [shift(base, (v) => Math.max(25, v - 60)), null, {}])); // persistent hypo
    out.push(call(G.analyze, [shift(base, () => 100), null, {}])); // perfectly flat: zero variability
    out.push(call(G.analyze, [shift(base, (v, i) => (i % 2 ? v + 45 : v - 45)), null, {}])); // maximal jitter
    /* A NOCTURNAL hypo specifically — the detector is time-of-day gated, so a hypo placed by index
         rather than by clock hour would miss it entirely. */
    out.push(
      call(G.analyze, [
        shift(base, (v, _i, t) => {
          const h = new Date(t).getUTCHours();
          return h >= 2 && h < 4 ? 58 : v;
        }),
        null,
        {}
      ])
    );
    /* A RAILED series — `clampSat` is read off parsed.vMgdl, i.e. BEFORE cleaning, so it is the one
         metric a post-clean fixture cannot move. */
    out.push(call(G.analyze, [shift(base, (v) => Math.max(54, Math.min(200, v))), null, {}]));

    /* MEAL MARKERS drive both `excursions` and `postprandial`; without them both take their
         unmarked branch and 44 survivors between them are unreachable. */
    /* A marker is `{ minOfDay, category, label }`, with `events` (stamps) when a food log dates it. The
         earlier cases gave `{ tMs, carbs }`, which `matchMeal` and `postprandial` do not read, so no
         excursion ever matched a meal. */
    const mealsAt = (p, hours, dated) => {
      const d0 = Date.UTC(new Date(p.t0Ms).getUTCFullYear(), new Date(p.t0Ms).getUTCMonth(), new Date(p.t0Ms).getUTCDate());
      return hours.map((h, k) => ({
        minOfDay: h * 60,
        category: ['light', 'medium', 'heavy'][k % 3],
        label: 'Meal ' + h,
        ...(dated ? { events: dated.map((day) => d0 + day * 86400000 + h * 3600000) } : {})
      }));
    };
    out.push(call(G.analyze, [cp(base), null, { mealMarkers: mealsAt(base, [8, 13, 19]) }]));
    out.push(call(G.analyze, [cp(base), null, { mealMarkers: mealsAt(base, [8]) }]));
    out.push(call(G.analyze, [cp(base), null, { mealMarkers: mealsAt(base, [8, 23], [0, 1]) }])); // dated, one near midnight
    out.push(call(G.analyze, [cp(base), null, { mealMarkers: [] }])); // empty is not the same as absent
    out.push(call(G.analyze, [cp(base), null, { mealMarkers: mealsAt(base, [3]) }])); // outside any excursion

    /* A daily row is joined on `key`, which `dayKeyStr` writes with no zero padding (`2026-1-5`). The
         earlier cases gave `date` with padding, so no day ever matched. */
    /* NUTRITION correlation only runs when `daily` is a non-empty array — three distinct states. */
    const day0 = new Date(base.t0Ms);
    const iso = (k) => {
      const d = new Date(Date.UTC(day0.getUTCFullYear(), day0.getUTCMonth(), day0.getUTCDate() + k));
      return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
    };
    out.push(call(G.analyze, [cp(base), null, { nutrition: { daily: [] } }]));
    out.push(
      call(G.analyze, [
        cp(base),
        null,
        {
          nutrition: {
            daily: [0, 1, 2].map((k) => ({
              key: iso(k),
              ms: day0.getTime() + k * 86400000,
              carbs: 180 + k * 40,
              energy: 2000,
              netCarbs: 150 + k * 40,
              sugars: 50 - k * k,
              fiber: 20 + k,
              protein: 80,
              added: 5
            }))
          }
        }
      ])
    );
    out.push(call(G.analyze, [cp(base), null, { nutrition: { daily: [{ key: '1999-01-01', carbs: 200 }] } }])); // no date overlap

    /* The `< 6 analyzable` throw, from both sides. */
    const tiny = (n) => {
      const q = cp(base);
      q.tMs = q.tMs.slice(0, n);
      q.vMgdl = q.vMgdl.slice(0, n);
      return q;
    };
    for (const n of [0, 1, 5, 6, 7, 40]) out.push(call(G.analyze, [tiny(n), null, {}]));

    /* A `progress` callback IS invoked five times with distinct stage strings; passing one proves
         the calls happen and in what order, which no null-progress case can show. */
    {
      const seen = [];
      call(G.analyze, [
        cp(base),
        (pct, msg) => {
          seen.push(pct + ':' + msg);
        },
        {}
      ]);
      out.push(JSON.stringify(seen));
    }

    out.push(call(G.analyze, [cp(pre), null, { biasOffset: 8, levelSessions: true, deDrift: true, mealMarkers: mealsAt(pre, [8, 13, 19]) }]));
    for (const bad of [null, undefined, {}, { tMs: [], vMgdl: [] }]) out.push(call(G.analyze, [bad, null, {}]));
    for (const [p, o] of SEAM_CENSOR_CASES()) out.push(call(G.analyze, [p, null, o]));
    return out;
  }
}

/* The pipeline functions this reaches, each claiming its own survivors. `analyze` itself is last so
   the list reads in call order. */
const PIPELINE_FNS = [
  'clean',
  'detectSessions',
  'applySessionCorrections',
  'analyzableIndex',
  'variability',
  'daypartVariability',
  'dawnPhenomenon',
  'nocturnalHypo',
  'excursions',
  'postprandial',
  'correlateNutrition',
  'agp',
  'perDay',
  'tierOf',
  'analyze'
];

/* ── parseCSV: what a file STATES beside its values ─────────────────────────────────────────── */
const p2 = (n) => String(n).padStart(2, '0');
const isoAt = (m, zone = '') => {
  const d = new Date(F0 + m * MIN);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:00${zone}`;
};
const csv = (rows, hdr = 'Timestamp,Event,Glucose mg/dL') => [hdr].concat(rows.map((r) => r.join(','))).join('\n');
const STATED_CSV = [];
{
  const N = 60;
  const row = (i, cell, zone, ev = 'EGV') => [isoAt(i * 5, zone), ev, cell === undefined ? wave(i * 5) : cell];
  const list = (fn) => Array.from({ length: N }, (_, i) => fn(i));
  STATED_CSV.push(csv(list((i) => row(i, undefined, 'Z'))));
  STATED_CSV.push(csv(list((i) => row(i, undefined, '+02:00'))));
  STATED_CSV.push(csv(list((i) => row(i, undefined, i < 30 ? '-05:00' : '-04:30')))); // west of UTC, and a half hour
  // the zone moves: the wall clock steps back one hour, so 12 stamps come twice
  STATED_CSV.push(csv(list((i) => row(i < 30 ? i : i - 12, undefined, i < 30 ? '+02:00' : '+01:00'))));
  STATED_CSV.push(csv(list((i) => row(i < 30 ? i : i + 12, undefined, i < 30 ? '+01:00' : '+02:00'))));
  STATED_CSV.push(csv(list((i) => row(i, undefined, i % 2 ? '+01:00' : '')))); // stated on half of the rows
  // the same stamp two times with no zone to explain it: an equal value, then a different one
  STATED_CSV.push(csv(list((i) => row(i)).concat([row(10), row(20, 199)])));
  for (const [lo, hi] of [
    ['Low', 'High'],
    ['LO', 'HI'],
    ['lower', 'highest']
  ])
    STATED_CSV.push(csv(list((i) => row(i, i > 20 && i < 26 ? lo : i > 40 && i < 44 ? hi : undefined))));
  STATED_CSV.push(csv(list((i) => row(i, i < 50 ? 'Low' : undefined)))); // most cells below the range
  STATED_CSV.push(csv(list((i) => row(i, undefined, i < 30 ? '+02:00' : '+01:00')).concat([row(29, 'Low', '+02:00')])));
  // a sensor change row carries no glucose cell; other empty rows do not state a change
  for (const ev of ['Sensor Change', 'Sensor Start', 'sensor_insert', 'Calibration']) STATED_CSV.push(csv(list((i) => row(i)).concat([row(24.5, '', '', ev)])));
  STATED_CSV.push(csv(list((i) => row(i)).concat([['not a date', 'Sensor Change', '']])));
  // day order: settled by a day over 12, left to the default, and contradictory
  const slash = (a, b) => (i) => [`${p2(a(i))}/${p2(b(i))}/2026 ${p2(Math.floor(i / 12))}:${p2((i % 12) * 5)}`, 'EGV', wave(i * 5)];
  STATED_CSV.push(
    csv(
      list(
        slash(
          () => 13,
          () => 2
        )
      )
    )
  );
  STATED_CSV.push(
    csv(
      list(
        slash(
          () => 2,
          () => 13
        )
      )
    )
  );
  STATED_CSV.push(
    csv(
      list(
        slash(
          () => 2,
          () => 3
        )
      )
    )
  );
  STATED_CSV.push(
    csv(
      list(
        slash(
          (i) => (i < 30 ? 13 : 2),
          (i) => (i < 30 ? 2 : 13)
        )
      )
    )
  );
  STATED_CSV.push(
    csv(
      list((i) =>
        i < 20
          ? slash(
              (k) => (k < 10 ? 13 : 2),
              (k) => (k < 10 ? 2 : 13)
            )(i)
          : row(i)
      )
    )
  ); // the ISO rows survive
  // mmol/L by its median, with a Low cell
  STATED_CSV.push(
    csv(
      list((i) => row(i, i === 9 ? 'Low' : (wave(i * 5) / 18.018).toFixed(1))),
      'Timestamp,Event,Glucose mmol/L'
    )
  );
}

const BASE_FAMILIES = PIPELINE_FNS.map((fn) => ({
  name: `${fn} · via analyze() — the whole pipeline`,
  fn,
  probe: analyzeProbe
})).concat([
  {
    name: 'genSynthetic · the generator (90 survivors)',
    fn: 'genSynthetic',
    probe: (G) => {
      const out = [];
      /* THE THREE OPTIONS IT ACTUALLY READS — days, profile, cadence. Both profiles matter: they
         switch base, dawn amplitude, three meal peaks and the decay constant, so a battery on one
         profile leaves every one of those constants unexercised. */
      for (const profile of ['healthy', 'predm', undefined, null, 'nonsense'])
        for (const days of [1, 2, 14]) for (const cadence of [1, 5, 15]) out.push(call(G.genSynthetic, [{ profile, days, cadence }]));
      for (const o of [undefined, {}, { days: 0 }, { cadence: 0 }, { days: -1 }, { cadence: -5 }, { days: 0.5 }, { cadence: 1440 }]) out.push(call(G.genSynthetic, [o]));
      return out;
    }
  },
  {
    name: 'detectClampSaturation · the rail detector (35 survivors)',
    fn: 'detectClampSaturation',
    probe: (G) => CLAMP_CASES.map((v) => call(G.detectClampSaturation, [v]))
  },
  {
    name: 'parseNutrition · header + delimiter (46 survivors)',
    fn: 'parseNutrition',
    probe: (G) => NUT_CASES.map((t) => call(G.parseNutrition, [t]))
  },
  {
    name: 'coreMetrics · the metric block',
    fn: 'coreMetrics',
    probe: (G) => {
      const out = [];
      const flat = (n, v) => new Array(n).fill(v);
      /* TIR_CUT is the published band; only values ON each cut separate a `<` from a `<=`. */
      for (const v of [54, 69, 70, 71, 100, 179, 180, 181, 250, 251]) out.push(call(G.coreMetrics, [flat(300, v)]));
      out.push(call(G.coreMetrics, [flat(300, 0).map((_, i) => 40 + i)])); // a full sweep across every band
      out.push(call(G.coreMetrics, [[]]));
      out.push(call(G.coreMetrics, [flat(19, 100)]));
      out.push(call(G.coreMetrics, [flat(300, NaN)]));
      out.push(call(G.coreMetrics, [flat(300, 100).map((v, i) => (i % 7 ? v : NaN))]));
      out.push(call(G.coreMetrics, [null]));
      /* Censored cells beside the readings. 9 readings and 0 to 4 cells an end put a percentile rank ON the
         first or the last reading, one place inside it, and one place into the censored end. */
      const nine = [60, 71, 83, 97, 112, 128, 145, 163, 182];
      for (let below = 0; below <= 4; below++) for (let above = 0; above <= 4; above++) out.push(call(G.coreMetrics, [nine, { below, above }, 'mg/dL']));
      for (const unit of ['mg/dL', 'mmol/L']) out.push(call(G.coreMetrics, [[], { below: 3, above: 0 }, unit]), call(G.coreMetrics, [flat(40, 70), { below: 1, above: 1 }, unit]));
      return out;
    }
  },
  {
    name: 'parseCSV · CGM ingest (reaches locateColumns)',
    fn: 'parseCSV',
    probe: (G) => {
      const out = [];
      /* ⚠️ THE FIRST VERSION OF THIS FAMILY MEASURED NOTHING, and it looked thorough while doing it.
         It stamped rows `M-D-YYYY HH:MM` — DASH-separated. That is not one of the Clock Contract §2.4
         vendor formats (which are slash-separated) and not ISO, so `_ckParse` returned null for EVERY
         row, every row hit the `if (!isFinite(ms)) continue`, and `parseCSV` threw the SAME
         "Parsed only 0 valid readings" for all nine of its supposedly-different CSVs. Fourteen inputs
         collapsed to FOUR distinct answers and five controls read as equivalent.

         The tell was in the probe output — `battery 14 inputs, 4 distinct answers` — and the cause was
         not a narrow battery. It was that NOT ONE INPUT REACHED THE CODE BEING MUTATED. Verified by
         executing the real `parseCSV` against four candidate formats before writing a line of this:
         dash M-D-YYYY → 0 rows; MM/DD/YYYY, ISO and DD/MM/YYYY → 300 rows each.

         Every mutant below sits AFTER a successful parse, so each needs a CSV that survives the
         `T.length < 10` throw. That floor is why "add more malformed inputs" was the wrong instinct:
         malformed inputs all land on the same exception. */
      const p2 = (x) => String(x).padStart(2, '0');
      const ISO = (t) => `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())} ${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}`;
      const MDY = (t) => `${p2(t.getUTCMonth() + 1)}/${p2(t.getUTCDate())}/${t.getUTCFullYear()} ${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}`;
      const DMY = (t) => `${p2(t.getUTCDate())}/${p2(t.getUTCMonth() + 1)}/${t.getUTCFullYear()} ${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}`;
      const rows = (n, { stamp = MDY, hdr = 'Device Timestamp,Historic Glucose mg/dL', val = (i) => String(100 + (i % 40)), sep = ',', day0 = 1 } = {}) => {
        const L = [hdr];
        for (let i = 0; i < n; i++) {
          const t = new Date(Date.UTC(2026, 6, day0, 0, 0, 0) + i * 300000);
          L.push(stamp(t) + sep + val(i));
        }
        return L.join(sep === ',' ? '\n' : '\n');
      };

      /* The `T.length < 10` throw boundary, from both sides — 9 rows throws, 10 parses. */
      for (const n of [0, 1, 2, 9, 10, 300]) out.push(call(G.parseCSV, [rows(n)]));

      /* All three accepted stamp shapes, each of which must now actually parse. */
      out.push(call(G.parseCSV, [rows(300, { stamp: ISO })]));
      out.push(call(G.parseCSV, [rows(300, { stamp: DMY })])); // ambiguous days ⇒ MDY tiebreaker
      /* ── THE FILE-LEVEL DMY LOCK, which needed two attempts to test ────────────────────────────
         First attempt: `rows(300, {stamp: DMY, day0: 13})`. It reads like a lock test and is not one.
         300 rows at 5-minute cadence span ~25 h, so with day0=13 EVERY row is dated the 13th or 14th
         — every row is self-unambiguous, `_ckParse` resolves each one correctly on its own, and the
         file-level lock changes nothing. The control that empties `tsStamps` stayed blind.

         The lock only has an observable effect on rows that CANNOT resolve themselves. So the shape
         that catches it is a file of AMBIGUOUS days (≤ 12) containing ONE proving row (> 12): the
         proof has to travel from that row to all the others. Without the lock the ambiguous rows fall
         to the MDY tiebreaker and land in a different month entirely. */
      out.push(call(G.parseCSV, [rows(300, { stamp: DMY, day0: 13 })])); // all rows self-unambiguous
      {
        const amb = rows(300, { stamp: DMY, day0: 5 }).split('\n'); // 05–06 July: ambiguous either way
        amb.splice(150, 0, '13/07/2026 04:00,118'); // the single row that PROVES DMY for the file
        out.push(call(G.parseCSV, [amb.join('\n')]));
      }

      /* The unit branch: median < 30 ⇒ mmol/L ⇒ every value multiplied. Needs a REAL parse. */
      out.push(call(G.parseCSV, [rows(300, { hdr: 'Device Timestamp,Historic Glucose mmol/L', val: (i) => ((100 + (i % 40)) / 18).toFixed(1) })]));
      /* …and both sides of that threshold, since `med < 30` is a mutation target. */
      out.push(call(G.parseCSV, [rows(300, { val: () => '29' })]));
      out.push(call(G.parseCSV, [rows(300, { val: () => '31' })]));

      /* European decimal comma with a `;` delimiter — the `.replace(',', '.')` on gRaw. */
      out.push(call(G.parseCSV, [rows(300, { sep: ';', hdr: 'Device Timestamp;Historic Glucose mmol/L', val: (i) => String(((100 + (i % 40)) / 18).toFixed(1)).replace('.', ',') })]));
      /* Quoted values — the `^["']|["']$` strip. */
      out.push(call(G.parseCSV, [rows(300, { val: (i) => `"${100 + (i % 40)}"` })]));
      /* TAB-delimited. */
      out.push(call(G.parseCSV, [rows(300, { sep: '\t', hdr: 'Device Timestamp\tHistoric Glucose mg/dL' })]));
      out.push(call(G.parseCSV, [rows(300, { hdr: 'Timestamp,Glucose' })]));
      out.push(call(G.parseCSV, [rows(300).replace(/\n/g, '\r\n')]));

      /* NON-NUMERIC rows interleaved among good ones — the `if (!isFinite(g)) continue` whose dropped
         `!` inverts which rows survive. With the good rows present, the two answers differ; with only
         bad rows both throw and the mutant is invisible. That asymmetry is why this case exists. */
      {
        const good = rows(300).split('\n');
        const mixed = [good[0]];
        for (let i = 1; i < good.length; i++) {
          mixed.push(good[i]);
          if (i % 10 === 0) mixed.push(good[i].replace(/,[\d."]+$/, ',Low'));
        }
        out.push(call(G.parseCSV, [mixed.join('\n')]));
      }
      /* Rows whose GLUCOSE parses but whose STAMP does not — isolates the second `continue`. */
      out.push(
        call(G.parseCSV, [
          rows(300)
            .split('\n')
            .map((l, i) => (i > 0 && i % 7 === 0 ? l.replace(/^[^,]+/, 'not-a-date') : l))
            .join('\n')
        ])
      );
      /* RAGGED rows — `gCol >= cells.length`. */
      out.push(
        call(G.parseCSV, [
          rows(300)
            .split('\n')
            .map((l, i) => (i > 0 && i % 5 === 0 ? l.split(',')[0] : l))
            .join('\n')
        ])
      );
      /* NEWEST-FIRST — vendors export descending; exercises the index sort. */
      out.push(call(G.parseCSV, [[rows(300).split('\n')[0]].concat(rows(300).split('\n').slice(1).reverse()).join('\n')]));
      /* Blank lines scattered through — the `trim().length` filter. */
      out.push(call(G.parseCSV, [rows(300).split('\n').join('\n\n')]));

      for (const raw of ['', 'one line', 'a,b\n1,2', null, undefined]) out.push(call(G.parseCSV, [raw]));
      for (const raw of STATED_CSV) out.push(call(G.parseCSV, [raw]));
      return out;
    }
  }
]);

/* ══ THE EXPORT ROAD ═════════════════════════════════════════════════════════════════════════
   `compute` → `glucoComputeResult` → `analyze` → `glucoBuildNodeExport` / `glucoBuildSummaryExport`, with
   `glucoSignalQuality` in between. The builders PROJECT a result, so most of their survivors sit in a
   `== null ? null : x` arm. Two inputs decide such an arm: a full result and one with the field absent. */
const GEN = '2026-01-15T12:00:00.000Z';
const result = (G, p, o) => G.APP.computeResult(p, o || {});
const kit = (G) => {
  const c = SEAM_CENSOR_CASES();
  return [
    result(G, frame()),
    result(G, c[0][0]), // Low cells at night
    result(G, c[2][0]), // High cells
    result(G, c[9][0]), // a clock seam
    result(G, frame({ hours: 72, at: (m) => (m % 1440 < 300 ? 54 : wave(m)) })), // held on a floor each night
    result(G, frame({ hours: 72, at: cut([600, 960, 131], [1500, 1530, undefined], [2000, 2300, undefined]) })), // flat run, short and long gap
    result(G, frame({ hours: 72, at: (m) => (m % 1440 >= 240 && m % 1440 < 480 ? 90 + ((m % 1440) - 240) / 4 : 110 + (m % 7)) })), // a dawn rise
    result(G, frame({ hours: 72 }), { mealMarkers: [{ minOfDay: 485, category: 'heavy', label: 'Lunch' }] })
  ];
};
/* Each member of a result set to null, one at a time, and each nested member of the named blocks. */
const DROPS = [
  'clampSat',
  'events',
  'series',
  'daily',
  'auc',
  'episodes',
  'dawn',
  'nocturnalHypo',
  'postprandial',
  'daypart',
  'cadence',
  't0Ms',
  'durDays',
  'spanMin',
  'sessions',
  'sessionCorr',
  'outOfRange',
  'warmedOver',
  'warmupWindow',
  'warmupSuspect',
  'rowsDropped',
  'clockSeams',
  'duplicateStamps',
  'nAbsentIn',
  'nNonPositiveIn',
  'mean',
  'gmi',
  'cv',
  'tir',
  'grade',
  'gri',
  'griHypo',
  'griHyper',
  'absentReasons',
  'excursions',
  'hourly',
  'mage',
  'mealMarkers',
  'nutrition',
  'compDayCandidates',
  'nocturnalNightsCovered',
  'nocturnalNightDates',
  'episodeEndRule',
  'sessionsReason',
  'dailyRefused'
];
const dropEach = (r) => DROPS.map((k) => Object.assign({}, r, { [k]: null }));

const SQ = { clampSat: { floor: { saturated: true, value: 54, pct: 9 }, ceiling: { saturated: false, value: null }, detected: true } };
const hypoEv = (minMgdl) => ({ t: '02:00:00', tMs: F0 + 120 * MIN, impulse: 'nocturnal_hypo', node: 'GlucoDex', conf: 0.9, meta: { minMgdl, durMin: 20 } });

const morph = (o) =>
  Object.assign(
    {
      qtc: 471,
      qtcMethod: 'Fridericia',
      qtcProlonged: true,
      qtcBorderline: 450,
      qtcLong: 470,
      pr: 160,
      qrsDur: 92,
      stLevel: 0.02,
      hypoQtcRisk: 'elevated',
      nNocturnalHypo: 2,
      minNightGlucose: 58,
      nHyposOutsideEcgNight: 1,
      nHyposUnstamped: 0,
      hypoScopeReason: null,
      hypoScopeBasis: 'duration',
      qtcTrend: { n: 12, r: 0.4, qtcRange: 31, note: 'made-up' },
      twa: { uv: 12, controlUv: 4, abnormal: false, note: 'made-up' },
      trendAvailable: true,
      twaAvailable: true
    },
    o
  );
const fusion = (o) =>
  Object.assign(
    {
      inputs: { usedSlope: true, nEpochs: 88 },
      slopeRecomputed: false,
      slope: -0.03,
      surgeEsc: 14,
      coupling: 0.6,
      cvhrIdx: 9,
      autoRisk: 41,
      slopeRisk: 50,
      surgeRisk: 30,
      couplingRisk: 40,
      glyVar: 33,
      morph: morph(),
      concordance: 'made-up',
      nightOverlap: true,
      overlapMs: 3600000,
      ecgStartMs: F0,
      ecgEndMs: F0 + 480 * MIN,
      ecgSpanBasis: 'duration',
      alignNote: 'made-up',
      alignReason: null,
      nightCV: 21
    },
    o
  );
const PROFILE = { age: 40, sex: 'F', diab: 'none', therapy: 'none', a1c: 5.4 };
const origins = (v) => ({ age: v, sex: v, diabetes: v, dxTherapy: v, glucoseTargetLo: v, glucoseTargetHi: v });
const dayRow = (k, o) =>
  Object.assign({ key: `2026-1-${5 + k}`, ms: F0 + k * 1440 * MIN, netCarbs: 120 + 30 * k, carbs: 150 + 20 * k, sugars: 40 - 5 * k, added: 9, fiber: 20 + k * k, energy: 2000, protein: 80 }, o);

const EXPORT_FAMILIES = [
  {
    name: 'glucoComputeResult · each input form of the adapter',
    fn: 'glucoComputeResult',
    probe: (G) => {
      const C = G.APP.computeResult;
      const p = frame();
      const samples = p.tMs.map((tMs, i) => ({ tMs, v: p.vMgdl[i] }));
      const sf = (o) => Object.assign({ samples, unit: 'mg/dL', t0Ms: p.t0Ms }, o);
      const text = STATED_CSV[0];
      const out = [p, sf({}), sf({ unit: null, t0Ms: null }), text, { text }, { samples: { text } }].map((x) => call(C, [x, {}]));
      out.push(call(C, [sf({ samples: samples.map((x, i) => (i > 50 && i < 60 ? { tMs: x.tMs, v: null } : x)) }), {}])); // absent, never 0
      out.push(call(C, [sf({ samples: [{ tMs: F0, v: null }].concat(samples) }), {}]));
      /* What the frame states about itself must arrive at `analyze`: one member at a time. */
      for (const o of [
        { censored: cens(600, 640, 'low') },
        { rowsDropped: { value: 1, stamp: 2, dayOrder: 3, change: 0 } },
        { clockSeams: [seam(1440, 60, 120)] },
        { duplicateStamps: { total: 2, atSeam: 0, unexplained: 2 } },
        { declaredChanges: [F0] },
        { dayOrderReason: 'day-order-contradictory' },
        { nStatedOffsets: 4 },
        { warmupMin: 60 }
      ])
        out.push(call(C, [sf(o), {}]), call(C, [Object.assign({}, p, o), {}]));
      for (const source of ['libre-3', 'dexcom', 'Libre 3', '3x', 'a--b', 'a'.repeat(40), 'a'.repeat(41), '', null, 7])
        out.push(call(C, [p, { source }]), call(C, [sf({}), { source }]), call(C, [text, { source }]));
      for (const o of [{ warmupMin: 60 }, { biasOffset: 9 }, { mealMarkers: [{ minOfDay: 485, category: 'heavy', label: 'x' }] }, undefined, null]) out.push(call(C, [p, o]));
      for (const bad of [null, undefined, {}, { samples: [] }, { samples: {} }, { text: null }, 5, []]) out.push(call(C, [bad, {}]));
      return out;
    }
  },
  {
    name: 'compute · the node result in one call',
    fn: 'compute',
    probe: (G) => {
      const C = G.APP.compute;
      const out = [];
      for (const o of [undefined, null, {}, { generated: GEN }, { rich: true }, { source: 'libre-3' }, { kernel: { version: '1', hash: 'h' } }, { warmupMin: 60 }]) out.push(call(C, [frame(), o]));
      for (const [p, o] of SEAM_CENSOR_CASES().slice(0, 12)) out.push(call(C, [p, Object.assign({ rich: true }, o)]));
      out.push(call(C, [STATED_CSV[2], {}]), call(C, [null, {}]));
      return out;
    }
  },
  {
    name: 'glucoBuildNodeExport · the bus export',
    fn: 'glucoBuildNodeExport',
    probe: (G) => {
      const B = G.APP.buildNodeExport;
      const rs = kit(G);
      const out = [];
      for (const r of rs) out.push(call(B, [r, { generated: GEN }]), call(B, [r, { generated: GEN, rich: true }]));
      for (const r of dropEach(rs[0]).concat(dropEach(rs[4]))) out.push(call(B, [r, { rich: true }]));
      for (const kernel of [{ version: '1', hash: 'h' }, { VERSION: '2', HASH: 'H' }, { version: '1', VERSION: '2' }, {}]) out.push(call(B, [rs[0], { kernel }]));
      for (const provenance of [null, { build: 'b' }]) out.push(call(B, [rs[0], { provenance }]));
      /* The floor flag: a nadir on the rail, over it, one unit over it, and not known. */
      for (const floor of [SQ.clampSat.floor, { saturated: false, value: 54 }, { saturated: true, value: null }, null])
        for (const n of [53, 54, 55, 60, null, NaN, undefined])
          out.push(call(B, [Object.assign({}, rs[0], { clampSat: { floor, ceiling: null }, events: [hypoEv(n), Object.assign(hypoEv(n), { impulse: 'dawn_surge' })] }), {}]));
      out.push(call(B, [Object.assign({}, rs[0], SQ), { rich: true }]));
      out.push(call(B, [Object.assign({}, rs[0], { clampSat: { floor: null, ceiling: { saturated: true, value: 400 }, detected: true } }), { rich: true }]));
      out.push(call(B, [Object.assign({}, rs[0], { clampSat: { floor: null, ceiling: null, detected: null, reason: 'made-up' } }), { rich: true }]));
      for (const bad of [null, {}]) out.push(call(B, [bad, {}]));
      return out;
    }
  },
  {
    name: 'glucoBuildSummaryExport · the page export',
    fn: 'glucoBuildSummaryExport',
    probe: (G) => {
      const B = G.APP.buildSummaryExport;
      const rs = kit(G);
      const base = rs[0];
      const w = (o, opts) => call(B, [Object.assign({}, base, o), opts || { generated: GEN }]);
      const out = rs.map((r) => call(B, [r, { generated: GEN }]));
      for (const r of dropEach(base)) out.push(call(B, [r, {}]));
      for (const kernel of [{ version: '1', hash: 'h' }, { VERSION: '2', HASH: 'H' }, {}]) out.push(w({}, { kernel, provenance: { build: 'b' } }));
      // who stated each profile value: the user, a detector, the default, or nobody recorded it
      for (const v of ['you', 'detected', 'default', null]) out.push(w({ profile: Object.assign({ _origins: origins(v) }, PROFILE), tgtLo: 72, tgtHi: 175 }));
      for (const f of Object.keys(origins(''))) out.push(w({ profile: Object.assign({ _origins: Object.assign(origins('default'), { [f]: 'you' }) }, PROFILE), tgtLo: 72, tgtHi: 175 }));
      out.push(w({ profile: PROFILE }));
      for (const a1c of [0, -1, null, 5.4]) out.push(w({ profile: Object.assign({}, PROFILE, { a1c }) }));
      out.push(w({ gmiCheck: { gmi: 5.6, lab: 5.4, delta: 0.2, agree: true } }), w({ calib: { labEAG: 108, sensorMean: 101, bias: 7, applied: true, appliedOffset: 7, magnitude: 'small' } }));
      // the fusion block, whole and with each member absent
      out.push(w({ fusion: fusion() }), w({ fusion: fusion({ slopeRecomputed: true }) }), w({ fusion: fusion({ inputs: { usedSlope: false, nEpochs: 0 } }) }));
      for (const k of Object.keys(fusion())) if (k !== 'inputs') out.push(w({ fusion: fusion({ [k]: null }) }));
      for (const k of Object.keys(morph())) out.push(w({ fusion: fusion({ morph: morph({ [k]: null }) }) }));
      for (const minOfDay of [0, 59, 60, 605, 1439]) out.push(w({ mealMarkers: [{ minOfDay, category: 'heavy', label: 'x' }] }));
      out.push(w({ mealMarkers: [] }));
      for (const days of [2, 3, 5]) {
        const p = frame({ hours: 24 * days });
        const daily = Array.from({ length: days }, (_, k) => dayRow(k));
        out.push(call(B, [result(G, p, { nutrition: { daily, shape: 'daily' } }), {}]));
      }
      for (const bad of [null, {}]) out.push(call(B, [bad, {}]));
      return out;
    }
  },
  {
    name: 'glucoSignalQuality · the shared quality table',
    fn: 'glucoSignalQuality',
    probe: (G) => {
      const Q = G.APP.signalQuality;
      const rs = kit(G);
      const out = rs.map((r) => call(Q, [r]));
      for (const r of dropEach(rs[5])) out.push(call(Q, [r]));
      out.push(call(Q, [Object.assign({}, rs[0], SQ)]), call(Q, [{}]), call(Q, [null]));
      return out;
    }
  },
  {
    name: 'gdSqCensus · flat runs, gaps and the rails',
    fn: 'gdSqCensus',
    probe: (G) => {
      const out = [];
      const clamp = { floor: { saturated: true, value: 54 }, ceiling: { saturated: true, value: 250 } };
      const held = (len, v) => frame({ at: cut([600, 600 + len, v]) });
      // the two sides of the 120 min flat floor, off a rail and on one
      for (const len of [115, 120, 125, 130, 300]) for (const v of [131, 54, 250]) for (const c of [null, clamp]) out.push(call(G.sqCensus, [held(len, v), 5, c]));
      // a hole in a steady run: it ends the run when it is wider than max(2.5 cadence, cadence + 3)
      for (const cad of [1, 2, 5, 15])
        for (const hole of [1, 2, 3, 4]) out.push(call(G.sqCensus, [frame({ hours: 12, cad, at: (m) => (m > 360 && m < 360 + hole * cad ? undefined : 131) }), cad, null]));
      // a step that is a gap and one that is not: the limit is max(2.5 cadence, cadence + 3)
      for (const cad of [1, 5, 15, 30, 31]) for (const hole of [cad, cad * 2, cad * 3, 600]) out.push(call(G.sqCensus, [frame({ cad, at: cut([600, 600 + hole, undefined]) }), cad, null]));
      out.push(call(G.sqCensus, [frame({ at: cut([600, 660, null], [700, 730, NaN]) }), 5, null]));
      for (const cad of [null, 0, NaN]) out.push(call(G.sqCensus, [frame(), cad, null]));
      for (const bad of [null, {}, { tMs: [], vMgdl: [] }, { tMs: 5, vMgdl: [1] }, { tMs: [F0], vMgdl: [100] }]) out.push(call(G.sqCensus, [bad, 5, null]));
      return out;
    }
  },
  {
    name: 'glucoCells · the per-cell table',
    fn: 'glucoCells',
    probe: (G) => {
      const FLAG = { OK: 0, WARMUP: 1, GAP: 2, COMPRESSION: 3, GAP_LONG: 4, BELOW: 5, ABOVE: 6 };
      const N = 7;
      const S = { N, gT: Array.from({ length: N }, (_, i) => F0 + i * 5 * MIN), gV: [100.4, 101.5, 99, NaN, 98, NaN, 0], gF: [0, 1, 2, 3, 4, 5, 6], FLAG };
      return [S, Object.assign({}, S, { FLAG: null }), Object.assign({}, S, { FLAG: Object.assign({}, FLAG, { WARMUP: 2 }) }), { N: 0 }, null, undefined].map((x) => call(G.glucoCells, [x]));
    }
  },
  {
    name: 'glucoLoadOwnExport · the reload of an own export',
    fn: 'glucoLoadOwnExport',
    probe: (G) => {
      const L = G.APP.loadOwnExport;
      const j = G.APP.compute(SEAM_CENSOR_CASES()[0][0], { generated: GEN, provenance: { build: 'b' } });
      const S = j.schema;
      const w = (o) => call(L, [Object.assign({}, j, o)]);
      const ev = (t, tMs) => ({ t, tMs, impulse: 'x', node: 'GlucoDex', conf: 0.5 });
      const out = [w({}), w({ schema: null }), w({ schema: Object.assign({}, S, { name: 'other' }) })];
      for (const node of ['OxyDex', ' GlucoDex ', '', null]) out.push(w({ schema: Object.assign({}, S, { node }) }));
      out.push(w({ schema: Object.assign({}, S, { scrubbed: true, derivedFrom: 'x' }) }));
      out.push(w({ ganglior_events: [ev('01:00:00', F0 + 1500 * MIN), ev('23:00:00', F0 + 1380 * MIN), ev(null, null), ev('02:00:00', null)] }));
      for (const startEpochMs of [null, NaN, '5']) out.push(w({ recording: { startEpochMs }, ganglior_events: [ev('02:00:00', null), ev('01:00:00', null)] }));
      out.push(w({ ganglior_events: null, recording: null, kernel: null, glucose: null }), call(L, [null]), call(L, [{}]), call(L, ['text']));
      return out;
    }
  },
  {
    name: '_ckNumEpoch · a stamp that is a number',
    fn: '_ckNumEpoch',
    probe: (G) => [F0, F0 / 1000, 1e11, 1e11 - 1, 1e8, 1e8 - 1, 4e12, 4e12 + 1, 0, -1, NaN, Infinity, String(F0), String(F0 / 1000), '123456789', '12345678901234'].map((x) => call(G._ckParse, [x]))
  },
  {
    name: '_gluEvSortKey · the sort key of an event',
    fn: '_gluEvSortKey',
    probe: (G) => {
      const out = [];
      const t0 = F0 + 1320 * MIN; // 22:00
      for (const tMs of [F0, 1e11, 1e11 - 1, 4e12, 4e12 + 1, 0, null, NaN, String(F0)]) out.push(call(G._evSortKeyMs, [{ tMs, t: '01:30:00' }, t0]));
      for (const t of ['22:00:00', '21:59:30', '21:59:00', '21:58:59', '01:30', '01:30:15.250', '1:30:00', '24:00:00', '25:00:00', '10:60:00', 'x', '', null])
        for (const z of [t0, null, NaN]) out.push(call(G._evSortKeyMs, [{ t }, z]));
      for (const ev of [null, undefined, {}]) out.push(call(G._evSortKeyMs, [ev, t0]));
      return out;
    }
  },
  {
    name: '_gluSortEvents · the order of the events',
    fn: '_gluSortEvents',
    probe: (G) => {
      const E = (id, tMs, t) => ({ id, tMs, t });
      const a = [E(1, F0 + 9e5), E(2, null), E(3, F0), E(4, F0 + 9e5), E(5, null, '00:05:00'), E(6, NaN), E(7, F0 + 1)];
      return [a, a.slice().reverse(), [], [E(1, null), E(2, null)], [E(1, F0)], null, undefined].flatMap((x) => [call(G.sortEventsByClock, [x, F0]), call(G.sortEventsByClock, [x, null])]);
    }
  },
  {
    name: 'hypoQtcRead · hypoglycaemia beside QTc',
    fn: 'hypoQtcRead',
    probe: (G) => {
      const out = [];
      const H = [[], [{ min: 61 }], [{ min: 61 }, { min: 55 }], [{ min: null }, { min: 60 }], null];
      for (const h of H)
        for (const q of [null, 0, 430, 450, 451, 470, 471])
          for (const sc of [undefined, { reason: null }, { reason: 'ecg-span-unknown' }, { reason: 'ecg-start-absent' }, { reason: 'other' }])
            out.push(call(G.hypoQtcRead, [h, q, 450, 470, q === 471 ? 'F' : 'M', sc]));
      return out;
    }
  }
];
for (const [fn, member, cases] of [
  [
    'pearson',
    'pearson',
    () =>
      [
        [
          [1, 2, 3],
          [2, 4, 7]
        ],
        [
          [1, 2, 3, 4],
          [4, 3, 2]
        ],
        [
          [1, 1, 1],
          [1, 2, 3]
        ],
        [
          [1, 2, 3],
          [5, 5, 5]
        ],
        [
          [1, 2],
          [1, 2]
        ],
        [[], []],
        [
          [1, 2, 3, 4, 5],
          [2, 1, 4, 3, 5]
        ]
      ].map((a) => a.concat([{}]))
  ],
  ['pearsonP', 'pearsonP', () => [0, 0.2, -0.5, 0.9, 1, -1, null, NaN].flatMap((r) => [2, 3, 4, 10, 40].map((n) => [r, n]))],
  ['corrStrength', 'corrStrength', () => [null, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, -0.3, -0.75].flatMap((r) => [2, 3, 7, 14, 30].flatMap((n) => [null, 0.01, 0.05, 0.2].map((p) => [r, n, p])))]
])
  EXPORT_FAMILIES.push({
    name: `${fn} · direct`,
    fn,
    probe: (G) =>
      cases().map((a) => {
        const own = a.slice();
        return call(G[member], own) + '|' + s(own[2]); // `pearson` writes n and p into its third argument
      })
  });
for (const [fn, host] of [
  ['tzOffset', '_ckNumEpoch'],
  ['pair', 'glucoBuildSummaryExport'],
  ['_met4Export', 'glucoBuildSummaryExport'],
  ['glucoTimingBlock', 'glucoBuildSummaryExport'],
  ['ent', 'glucoBuildSummaryExport'],
  ['asm', 'glucoBuildSummaryExport'],
  ['_sqSpine', 'glucoSignalQuality'],
  ['_sqCell', 'glucoSignalQuality'],
  ['_onRail', 'glucoBuildNodeExport'],
  ['_sourceTag', 'glucoComputeResult']
])
  EXPORT_FAMILIES.push({ name: `${fn} · via ${host}`, fn, probe: EXPORT_FAMILIES.find((f) => f.fn === host).probe });

/* ══ REGISTERING WHAT THE PROBES ALREADY RUN (tools/probe-reach.mjs) ═════════════════════════
   `probe-coverage` said this battery claimed a minority of the file's survivors. The tempting
   reading — "the batteries are too narrow" — is refuted by `probe-reach`, which counts which
   functions each probe actually EXECUTES and reports for this file:

       NAMED, NOT REACHED   0

   The inputs were never the problem. These functions were already being called; nothing claimed
   their survivors, because a family reports only on mutants inside the line range of the `fn` it
   NAMES. Each is registered under the probe that most exercises it — a survivor needs only ONE
   family to claim it, so naming more would re-run the same fingerprints for nothing.

   ⚠️ Registration is not classification. Each family must still separate its own controls, and one
   whose probe reaches a function without its OUTPUT depending on it will report BLIND and void —
   correctly. This removes the cheapest reason for a blind family, nothing more.

   `perDay` stays excluded as `fn-ambiguous`: `glucoseAuc` has a local arrow of the same name. Only a
   rename in the source can end that. */
const REACHED = {
  coreMetrics: ['censoredQuantile', '_pctRefused'],
  analyze: [
    'mean',
    'std',
    'quantile',
    'median',
    'round',
    '_ana',
    '_absent',
    'mage',
    'conga',
    'modd',
    'gvp',
    'bgRisk',
    'magRate',
    'grade',
    'adrrStats',
    'hourOf',
    'dayKey',
    'hhmm',
    'byDay',
    'buildEvents',
    'spikeAt',
    '_looksLikeGenuineHypo',
    'gaussian',
    'meanOf',
    '_wearStarts',
    'cellAt',
    'blockFires',
    'isNight',
    'medOf',
    '_censoredIn',
    'sessionDays',
    '_gIsReading',
    'why',
    '_pathView',
    'glycemiaRisk',
    'glucoseEpisodes',
    'glucoseAuc',
    'nocturnalNightsCovered',
    'stat',
    'matchMeal',
    '_gdDropAbsent',
    'gdSqCensus',
    'close',
    'flush'
  ],
  parseCSV: ['_ckDMY', '_ckResolveDMY', '_ckMk', '_ckParse', 'parseTimestamp', 'detectDelimiter', 'locateColumns', '_gCensorSide', '_gNumCell', '_ckZoneMin', '_ckIsSlashOrder'],
  parseNutrition: ['_ckDateOnly', 'carbCategory', 'dayKeyStr', 'splitRow', 'find', 'num']
};

export const families = BASE_FAMILIES.concat(EXPORT_FAMILIES).concat(
  Object.entries(REACHED).flatMap(([host, fns]) => {
    const src = BASE_FAMILIES.find((f) => f.fn === host);
    if (!src) return [];
    return fns.map((fn) => ({ name: `${fn} · via the ${host} probe (registered, not re-run)`, fn, probe: src.probe }));
  })
);
