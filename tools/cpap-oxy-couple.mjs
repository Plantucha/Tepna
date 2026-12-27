/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * cpap-oxy-couple.mjs — cross-node event↔event coupling with a SHUFFLED NULL.
 *
 * Folds O2Ring (OxyDex) into a CPAP corpus and asks the question the Integrator
 * cannot currently ask: is a co-occurrence between two nodes' events BETTER THAN
 * CHANCE?
 *
 * The null model is a circular time-shift surrogate: re-run the same match after
 * displacing every event of node A by ±5–15 min. That preserves both nodes'
 * marginal event rates and destroys only the ALIGNMENT — so the observed-vs-null
 * ratio ("lift") isolates genuine temporal coupling from two signals simply both
 * being busy. Without it, any two frequent event streams look "related".
 *
 * Both nodes emit floating wall-clock tMs (the Clock Contract). That gives them one
 * UNIT and not one clock: the clock of the CPAP device has been tens of minutes wrong
 * (CROSS-DEVICE-CLOCK-SKEW-2026-07-29). CPAPDex states the measured shift of a night in
 * `recording.clockAlignment` and moves no stamp. So this tool adds that shift to each CPAP
 * stamp, it scores only a night that has one, and it counts every other night with the reason.
 *
 * CONSUMER of the shared `event-coupling.js` primitive (was its prototype; the
 * local copy is deleted, so this tool cannot drift from the gated module).
 * Generalizes to any (node A event, node B event) pair — CPAP apnea × desat,
 * ECG arrhythmia × desat, …
 *
 * ⚠️ Re-running this through the FIXED primitive RETRACTED the original §M1
 * magnitude: the prototype's null did not WRAP, so surrogates fell off the end
 * of a night where no desat could match them → chance deflated → lift inflated.
 * Re-derived on 44 paired nights, NO event class couples above chance
 * (CPAP-REAL-CORPUS-FOLLOWUPS §2). Read `maxLift` before believing any `lift`.
 * That result is OLDER than the clock brief, and no run on aligned stamps exists. It
 * can be an effect of the clock, so it is no evidence that the events are independent.
 *
 *   node tools/cpap-oxy-couple.mjs --exports <cpap-exports.json> --oxy <dir-of-O2Ring-csv>
 *
 * (--exports is the output of `tools/cpap-corpus.mjs --out`.)
 * ════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { classifyEvents, couplingPerNight, DURATION_ROWS, durationRow, pairNights, ringSpans } from './cpap-oxy-couple-core.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
/* VERDICT-CONTRACT §3b — no band was ever pre-stated for the lift (its numbers are on record), so the
   object is UNKNOWN by design with the lifts in `result`; `--verdict-sample` is what the adoption gate reads. */
if (process.argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample('tools/cpap-oxy-couple.mjs'), null, 1));
  process.exit(0);
}
/* `--selftest`: `couplingPerNight` over synthetic nights with a known answer. It reads no file and
   builds no OxyDex realm, so it runs before the `--exports` / `--oxy` check. */
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  let pass = 0;
  let fail = 0;
  const ok = (cond, name) => {
    if (cond) pass++;
    else {
      fail++;
      console.log('  ✗ ' + name);
    }
  };
  const T0 = Date.UTC(2026, 5, 10, 23, 0, 0);
  const H = 3600e3;
  const cov = [[T0, T0 + 8 * H]];
  // night 1: a desat about every 10 min, each one 20 s after an apnea — every observed event is a hit
  // at 0–30 s. The jitter keeps the grid aperiodic: a periodic B resonates with the shifted null.
  const d1 = [];
  for (let k = 1; k <= 40; k++) d1.push({ tMs: T0 + k * 600e3 + ((k * k * 53) % 240) * 1e3 + 20e3 });
  const ev1 = d1.map((d) => ({ tMs: d.tMs - 20e3, durSec: 15, _d: d1, _cov: cov }));
  // five events after the oximeter stopped: unobserved, so EXCLUDED, never misses
  for (let k = 1; k <= 5; k++) ev1.push({ tMs: cov[0][1] + k * 60e3, durSec: 15, _d: d1, _cov: cov });
  // night 2: the oximeter saw no desat at all — 4 events, 0 hits, still counted
  const d2 = [];
  const ev2 = [1, 2, 3, 4].map((k) => ({ tMs: T0 + 24 * H + k * H, durSec: 15, _d: d2, _cov: [[T0 + 24 * H, T0 + 32 * H]] }));

  const r = couplingPerNight(ev1.concat(ev2), [0, 30e3]);
  ok(r.n === 44, `n counts observed events of both nights (got ${r.n}, want 44)`);
  ok(r.excluded === 5, `events outside the oximeter span are excluded (got ${r.excluded}, want 5)`);
  // pooled by summing hits: 40/44, never the mean of the per-night 100 % and 0 %
  ok(Math.abs(r.observedPct - (40 / 44) * 100) < 1e-9, `hits pool across nights (got ${r.observedPct}, want ${(40 / 44) * 100})`);
  ok(r.chancePct > 0 && r.chancePct < 15, `a 30 s window over a 10 min desat grid has a small, nonzero chance rate (got ${r.chancePct})`);
  ok(r.lift > 5 && !r.saturated, `a planted coupling reads as a high, unsaturated lift (got ×${r.lift})`);
  // 44 events at a few % chance expect about one hit from chance alone: the flag says so
  ok(r.underpowered === r.expectedHits < 3, `underpowered follows expectedHits < 3 (expectedHits ${r.expectedHits})`);
  ok(Math.abs(r.expectedHits - (r.n * r.chancePct) / 100) < 1e-9, 'expectedHits = n × chance');

  // a window wider than the desat spacing cannot resolve a coupling: saturated, not a negative
  const wide = couplingPerNight(ev1, [0, 900e3]);
  ok(wide.saturated && wide.maxLift < 1.5, `a 15 min window over a 6–14 min grid is saturated (maxLift ${wide.maxLift})`);

  // the same events displaced 5 min from every desat: no hit, and the lift says so
  const off = d1.map((d) => ({ tMs: d.tMs - 320e3, durSec: 15, _d: d1, _cov: cov }));
  const r0 = couplingPerNight(off, [0, 30e3]);
  ok(r0.n === 40 && r0.observedPct === 0 && r0.lift === 0, `a planted anti-alignment reads lift ×0 (got ×${r0.lift})`);

  // night 2 alone: no desat — n carries, the rates stay finite
  const r2 = couplingPerNight(ev2, [0, 30e3]);
  ok(r2.n === 4 && r2.observedPct === 0, `a desat-free night counts its events as misses (got n=${r2.n}, ${r2.observedPct} %)`);

  // the same night with a ring that stopped after 2.5 h: two events are unobserved, desat or no desat
  const r2s = couplingPerNight(
    ev2.map((e) => ({ ...e, _cov: [[T0 + 24 * H, T0 + 26.5 * H]] })),
    [0, 30e3]
  );
  ok(r2s.n === 2 && r2s.excluded === 2, `a desat-free night excludes what the ring did not see (got n=${r2s.n}, excluded ${r2s.excluded})`);

  const empty = couplingPerNight([], [0, 30e3]);
  ok(empty.n === 0 && Number.isNaN(empty.lift), 'no events: n 0 and lift NaN, never 0');
  // no event that the ring observed → no chance rate: no bound on the lift, and no power
  const unseen = couplingPerNight([{ tMs: T0 - H, durSec: 15, _d: d1, _cov: cov }], [0, 30e3]);
  ok(unseen.n === 0 && unseen.excluded === 1, `an event before the ring started is excluded (n ${unseen.n}, excluded ${unseen.excluded})`);
  for (const [name, x] of [
    ['no events', empty],
    ['no observed event', unseen]
  ])
    ok(Number.isNaN(x.maxLift) && x.underpowered === true, `${name}: maxLift is absent, never Infinity, and the flag for no power is set (maxLift ${x.maxLift}, ${x.underpowered})`);

  if (fail) {
    console.log(`cpap-oxy-couple selftest: ${pass} passed, ${fail} failed`);
    process.exit(1);
  }
  console.log(`all ${pass} selftests passed`);
  process.exit(0);
}
/* ── the population this tool reads ───────────────────────────────────────────
   Row 2026-10-21-forty-one-corpus-enumerators-report-no-population: the table below counted the
   nights it SCORED and said nothing about the nights it was OFFERED, so an O2Ring night the pairing
   dropped left no trace. The population is the `*.csv` files under `--oxy`; the scored set is the
   files that gave time to a scored CPAP night. Every other file is named with its reason, and the
   arithmetic is asserted rather than trusted. */
const POP_TOOL = 'tools/cpap-oxy-couple.mjs';
const POP_EV = [POP_TOOL, 'tools/corpus-scope-core.mjs'];
function listOxyCsv(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => /\.csv$/i.test(f))
    .sort();
}
/* §∅ + owner ruling 2026-09-17: an enumeration that ran and offered nothing, or a run that scored
   nothing, is a DISCONTINUITY and refuses (exit 2). A partial population annotates and exits 0. */
function exitCodeFor(population, scored, events) {
  return population.status === 'NOT_RUN' || scored === 0 || events === 0 ? 2 : 0;
}
const EXPORTS = arg('--exports', null);
const OXYDIR = arg('--oxy', null);
if (!EXPORTS || !OXYDIR) {
  console.error('usage: node tools/cpap-oxy-couple.mjs --exports <cpap-exports.json> --oxy <dir-of-O2Ring-csv>');
  process.exit(2);
}

/* ── OxyDex realm ─────────────────────────────────────────────────────────── */
const noop = () => {};
const el = () => ({
  style: {},
  dataset: {},
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  setAttribute: noop,
  getAttribute: () => null,
  appendChild: noop,
  append: noop,
  removeChild: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop
});
const sb = {
  console,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  crypto: globalThis.crypto,
  document: {
    getElementById: () => null,
    createElement: el,
    createTextNode: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
    head: el(),
    body: el(),
    documentElement: el(),
    addEventListener: noop,
    readyState: 'complete'
  },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop, clear: noop }
};
sb.window = sb;
sb.self = sb;
sb.globalThis = sb;
const ctx = vm.createContext(sb);
ctx.__DEX_NAMESPACED__ = true;
/* 🔴 THE ESM RE-EXPORT LINE MUST GO BEFORE A `vm` EVER SEES THE TEXT. `oxydex-dsp.js` ends with
   `export const OxyDex = window.OxyDex;` for the owned bundle's import edge, and a `vm.Script` is
   not a module, so the raw text throws `SyntaxError: Unexpected token 'export'` at module
   evaluation — before this tool reads one file of corpus. Measured 2026-10-28 on the real card: the
   tool could not run at all. Every other realm-building tool here already strips the line
   (`probe-equivalence.mjs:803`, `mutation-crawl.mjs:215`), and this one had been left behind. */
const stripEsm = (text) => text.replace(/^export\s.*$/gm, '');
for (const f of ['kernel-constants.js', 'clock.js', 'clock-seam.js', 'oxydex-util.js', 'oxydex-dsp.js']) vm.runInContext(stripEsm(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });

/* ── load both sides, pair by overlapping floating clock ──────────────────── */
/* THE ENUMERATION COMES FIRST, BEFORE THE EXPORT SET IS EVEN READ. An `--oxy` directory that
   offers no file is the absence this tool exists to notice, and reporting it where it is found
   means a missing oximeter set never arrives as a parse error about the other side (§∅). */
const snapBefore = snapshotEntries(OXYDIR, { list: listOxyCsv, unit: 'files' });
if (!snapBefore.ok) {
  console.error(`refused: ${snapBefore.reason} — ${OXYDIR}`);
  console.log('POPULATION ' + JSON.stringify(populationVerdict(snapBefore, snapBefore, { tool: POP_TOOL, evidence: POP_EV })));
  process.exit(2);
}
const commitOf = gitCommitOf();
if (snapBefore.n === 0) {
  console.log('POPULATION ' + JSON.stringify(populationVerdict(snapBefore, snapBefore, { tool: POP_TOOL, commit: commitOf.commit, commitReason: commitOf.reason, evidence: POP_EV })));
  console.error(`refused: ${OXYDIR} offered no O2Ring file at all`);
  process.exit(2);
}
const CP = JSON.parse(fs.readFileSync(EXPORTS, 'utf8')).exports;
const rings = snapBefore.members.map((f) => {
  try {
    // `fileMeta.fname` is where the parser looks for the date of a file with time-only stamps
    const input = { text: fs.readFileSync(path.join(OXYDIR, f), 'utf8'), fileMeta: { fname: f } };
    const e = ctx.OxyDex.compute(input, { fname: f, kernel: ctx.DexKernel });
    if (!e) {
      const why = typeof ctx.OxyDex.computeRefusal === 'function' ? ctx.OxyDex.computeRefusal(input) : null;
      return { file: f, reason: 'OxyDex built no night' + (why ? ` (${why.reason})` : '') };
    }
    if (!Number.isFinite(e.recording?.startEpochMs)) return { file: f, reason: 'the ring export states no start' };
    return { file: f, ...ringSpans(e), desats: (e.ganglior_events || []).filter((x) => x.impulse === 'desat_event') };
  } catch (err) {
    return { file: f, reason: `unreadable: ${err.message}` };
  }
});
const { nights, files, cpapUnplaced } = pairNights(rings, CP);
const used = files.filter((x) => x.used);
const computed = rings.filter((r) => !r.reason).length;
const holesUnknown = nights.filter((n) => !n.holesKnown).length;
console.log(`OxyDex nights: ${computed}  |  CPAP nights scored (>1 h overlap, measured clock): ${nights.length} from ${used.length} ring file(s)`);
if (cpapUnplaced) console.log(`  ⚠ ${cpapUnplaced} CPAP night(s) state no start or no therapy time, so no ring file can pair with them`);
if (holesUnknown) console.log(`  ⚠ ${holesUnknown} night(s): the ring export shows no 1 Hz series, so its holes are unknown and count as observed`);

/* ── each class of CPAP event against the desats of its own night ── */
const { classes: CLASSES, unplaced } = classifyEvents(nights);
if (unplaced) console.log(`  ⚠ ${unplaced} respiratory event(s) carry no stamp, so no window can hold them`);

const WINDOWS = [
  [0, 30e3, '0–30 s'],
  [0, 60e3, '0–60 s'],
  [0, 90e3, '0–90 s'],
  [0, 120e3, '0–120 s']
];
console.log('\n── EVENT → DESAT COUPLING  (observed% vs shuffled-null%, lift) ──');
console.log('   n = events the OXIMETER WAS OBSERVING. Events outside its spans, or in a hole, are');
console.log('   EXCLUDED, not scored as misses — counting them manufactures anti-coupling.');
console.log(
  '  window     ' +
    Object.keys(CLASSES)
      .map((k) => `${k} (n=${CLASSES[k].length})`.padEnd(24))
      .join('')
);
for (const [lo, hi, label] of WINDOWS) {
  const cells = Object.values(CLASSES).map((evs) => {
    // scope each event's B-set to its OWN night (carried on _d)
    const r = couplingPerNight(evs, [lo, hi]);
    const flag = r.saturated ? ' SAT' : r.underpowered ? ' LOW-N' : '';
    if (!r.n) return 'n=0 —'.padEnd(26);
    return `n=${r.n} ${r.observedPct.toFixed(1)}%v${r.chancePct.toFixed(1)}% ×${r.lift.toFixed(2)}${flag}`.padEnd(26);
  });
  console.log('  ' + label.padEnd(11) + cells.join(''));
}

/* The object — UNKNOWN, carrying every class × window lift with its n / chance / expectedHits and the
   UNDERPOWERED / SATURATED flags verbatim (the table above is explanation; the object is the API).
   Population = events the oximeter was observing, summed over classes at the first window; the
   excluded are the events outside its spans and the events with no stamp. */
let scoredEvents = 0; // events the oximeter observed at the first window; the exit code reads it
{
  const cells = {};
  let nAll = 0;
  let exclAll = 0;
  for (const [lo, hi, label] of WINDOWS)
    for (const k of Object.keys(CLASSES)) {
      const r = couplingPerNight(CLASSES[k], [lo, hi]);
      cells[k + '@' + label] = {
        n: r.n,
        observedPct: isFinite(r.observedPct) ? +r.observedPct.toFixed(2) : null,
        chancePct: isFinite(r.chancePct) ? +r.chancePct.toFixed(2) : null,
        lift: isFinite(r.lift) ? +r.lift.toFixed(3) : null,
        expectedHits: isFinite(r.expectedHits) ? +r.expectedHits.toFixed(2) : null,
        underpowered: !!r.underpowered,
        saturated: !!r.saturated
      };
      if (lo === WINDOWS[0][0] && hi === WINDOWS[0][1]) {
        nAll += r.n;
        exclAll += r.excluded || 0;
      }
    }
  scoredEvents = nAll;
  printVerdict(
    undeclaredVerdict({
      tool: 'tools/cpap-oxy-couple.mjs',
      stat: { label: 'event → desat coupling lift per class × window (observed % / shuffled-null %)', cells },
      population: { checked: nAll, eligible: nAll + exclAll + unplaced },
      evidence: [EXPORTS || '<--exports>', OXYDIR || '<--oxy>']
    })
  );
}

/* ── duration strata — a long apnea OUGHT to desaturate if the coupling is real ───────────────
   ⚠️ But a ×0.0 here is NOT a proof. The parent brief read the longest bucket's ×0.0 as "provably
   no signal"; with ~48 events at a ~5% chance rate you expect ~2.7 hits, so ZERO is an ordinary
   outcome (p ≈ 7%). `expHits` and the UNDERPOWERED flag say so, so the number cannot be over-read. */
console.log('\n── central apneas, stratified by duration (0–90 s window) ──');
for (const { label } of DURATION_ROWS) {
  const g = CLASSES.central.filter((e) => durationRow(e.durSec) === label);
  if (!g.length) continue;
  const r = couplingPerNight(g, [0, 90e3]);
  if (!r.n) {
    console.log(`  ${label.padEnd(8)} n=   0 (${String(r.excluded).padStart(3)} unobserved)   — no event was observed`);
    continue;
  }
  const note = r.underpowered
    ? `   ⚠ UNDERPOWERED — chance alone gives only ${r.expectedHits.toFixed(1)} hits; a low lift here is NOT evidence of absence`
    : r.saturated
      ? '   ⚠ SATURATED — uninformative'
      : '';
  console.log(
    `  ${label.padEnd(8)} n=${String(r.n).padStart(4)} (${String(r.excluded).padStart(3)} unobserved)   observed ${r.observedPct.toFixed(1)}%   chance ${r.chancePct.toFixed(1)}%   lift ×${r.lift.toFixed(2)}   expHits ${r.expectedHits.toFixed(1)}${note}`
  );
}

/* ── the population, published ────────────────────────────────────────────────
   Offered vs paired, with every dropped file named. `notCovered` reads `row[key]`, so the covered
   set is rows carrying the offered NAME — a list of bare strings would cover nothing. */
function publishPopulation() {
  const snapAfter = snapshotEntries(OXYDIR, { list: listOxyCsv, unit: 'files' });
  const population = populationVerdict(snapBefore, snapAfter, {
    commit: commitOf.commit,
    commitReason: commitOf.reason,
    tool: POP_TOOL,
    evidence: POP_EV
  });
  const dropped = files.filter((x) => !x.used);
  const uncovered = notCovered(
    snapBefore,
    used.map((x) => ({ _file: x.file })),
    { key: '_file' }
  );
  console.log(
    `\npopulation: ${snapBefore.n} O2Ring file(s) offered under ${OXYDIR} · ${computed} computed an OxyDex export · ${used.length} scored in ${nights.length} CPAP night(s) · movement ${population.status}`
  );
  console.log('  ' + ruleLine(population));
  const byReason = new Map();
  for (const d of dropped) byReason.set(d.reason, (byReason.get(d.reason) || []).concat(d.file));
  for (const [reason, names] of byReason) console.log(`  not scored, ${names.length} file(s) — ${reason}, by name: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}`);
  /* The control: each offered file is used or has a reason, or one of the counts is wrong. */
  if (uncovered.length !== dropped.length || files.length !== snapBefore.n) {
    throw new Error(`population arithmetic: ${snapBefore.n} offered, ${used.length} used, ${dropped.length} with a reason, ${uncovered.length} not covered`);
  }
  console.log('POPULATION ' + JSON.stringify(population));
  return population;
}
/* Pairs alone are not a score. Nights that paired but carried no apnea or hypopnea, or whose events
   all fell in unobserved spans, put n=0 on every row above, and the run still exited 0. */
if (nights.length && scoredEvents === 0) console.error('no respiratory event was scored on any paired night — the table above measures nothing');
process.exit(exitCodeFor(publishPopulation(), nights.length, scoredEvents));
