// Tepna — tests/glucodex-battery-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The GlucoDex probe battery (`tools/probe-batteries/glucodex-dsp.mjs`) must SEE a fault on the export
   road, at a clock seam and in a censored cell (residue
   2026-12-26-most-functions-of-glucodex-have-no-family-in-the-probe-battery).

   `probe-equivalence` calls a mutant equivalent when no answer of its family moves. A battery with no
   input for a branch gives that same "no answer moved", so the blindness has no other sign. Each leg here
   puts one hand-made mutant on one line of the source and asks the family NAMED for it whether an answer
   moves. The source on disk does not change, and each input is made up. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as battery from '../tools/probe-batteries/glucodex-dsp.mjs';
import { locateFamily } from '../tools/probe-equivalence.mjs';
import { loadRealm, runFamily } from '../tools/probe-realm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const SRC = read('glucodex-dsp.js');
const DEPS = battery.deps.map(read);

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};

const familyOf = (fn) => battery.families.find((f) => f.fn === fn) || null;
const answers = (src, fam) => {
  const r = loadRealm(battery, src, DEPS);
  if (r.err) throw new Error(r.err);
  return runFamily(r.ctx, fam, r.subj);
};
const baseline = new Map();
const base = (fam) => {
  if (!baseline.has(fam.probe)) baseline.set(fam.probe, answers(SRC, fam));
  return baseline.get(fam.probe);
};

/* [function, text on one line of it, the mutant]. The text must occur one time inside the function. */
const MUTANTS = [
  ['glucoBuildNodeExport', 'return nadir <= _floorVal;', 'return nadir < _floorVal;'],
  ['glucoBuildNodeExport', "floorSat && e && e.impulse === 'nocturnal_hypo'", "floorSat && e && e.impulse !== 'nocturnal_hypo'"],
  ['glucoBuildNodeExport', 'opts.rich ? glucoSignalQuality(r) : null', 'opts.rich ? null : null'],
  ['glucoBuildNodeExport', 'clockSeams: r.clockSeams || null', 'clockSeams: null'],
  ['glucoBuildNodeExport', 'nAbsentIn: r.nAbsentIn != null ? r.nAbsentIn : null', 'nAbsentIn: r.nAbsentIn != null ? r.nAbsentIn : 0'],
  ['glucoBuildSummaryExport', 'usedSlopeScalar: f.inputs.usedSlope && !f.slopeRecomputed', 'usedSlopeScalar: f.inputs.usedSlope && f.slopeRecomputed'],
  ['glucoBuildSummaryExport', 'labA1cGroundTruth: p.a1c && p.a1c > 0 ? p.a1c : null', 'labA1cGroundTruth: p.a1c'],
  ['asm', "o[f] === 'you' || o[f] === 'detected'", "o[f] === 'you'"],
  ['_met4Export', 'griHypo: r.griHypo == null ? null : r.griHypo', 'griHypo: r.griHypo == null ? 0 : r.griHypo'],
  ['glucoComputeResult', "new Error('GlucoDex.compute: need", "new Error('X: need"],
  ['_sourceTag', 'v.length <= 40', 'v.length < 40'],
  ['compute', 'glucoComputeResult(input, opts)', 'glucoComputeResult(input)'],
  ['glucoSignalQuality', '!(seams > 0) && q.expected', '!(seams > 99) && q.expected'],
  ['gdSqCensus', 'if (dur >= GD_SQ_FLAT_MIN) {', 'if (dur > GD_SQ_FLAT_MIN) {'],
  ['gdSqCensus', 'Math.max(cad * 2.5, cad + 3)', 'Math.min(cad * 2.5, cad + 3)'],
  ['glucoCells', 'series.gF[i] === W', 'series.gF[i] !== W'],
  ['glucoLoadOwnExport', "if (node !== 'GlucoDex')", "if (node === 'x')"],
  ['_gluEvSortKey', 'ev.tMs <= _GLU_EPOCH_MAX_MS', 'ev.tMs < _GLU_EPOCH_MAX_MS'],
  ['_gluSortEvents', 'return a.k - b.k || a.i - b.i;', 'return a.k - b.k || b.i - a.i;'],
  ['_gdDropAbsent', 'Math.abs(tIn.length - vIn.length)', '0'],
  ['_gdDropAbsent', 'if (!_gIsReading(v)) {', 'if (false) {'],
  ['censoredQuantile', 'lo < nBelow || hi > nBelow', 'lo <= nBelow || hi > nBelow'],
  ['censoredQuantile', 'hi > nBelow + sorted.length - 1', 'hi >= nBelow + sorted.length - 1'],
  ['_pctRefused', "'censored-rank'", "'x'"],
  ['perDay', 'dayKey(sm.tMs)', 'dayKey(0)'],
  ['parseCSV', 'p1.offsetMin !== p0.offsetMin', "p1.offsetMin === 'x'"],
  ['parseCSV', 'unexplained: dupTotal - dupAtSeam', 'unexplained: dupTotal'],
  ['parseCSV', 'rowsDropped.dayOrder++', 'rowsDropped.stamp++'],
  ['_gCensorSide', "w === 'high' || w === 'hi'", "w === 'high'"],
  ['_ckZoneMin', "zs[0] === '-' ? -1 : 1", '1'],
  ['_ckNumEpoch', 'n > _GLU_EPOCH_MAX_MS', 'n >= _GLU_EPOCH_MAX_MS'],
  ['clean', 'const _changes = Array.isArray(parsed.declaredChanges)', 'const _changes = !Array.isArray(parsed.declaredChanges)'],
  ['clean', 'Array.isArray(parsed.censored) ? parsed.censored : []', 'Array.isArray(parsed.censored) ? [] : []'],
  ['matchMeal', 'diff < -20 || diff > 75', 'diff < 20 || diff > 75'],
  ['postprandial', 'const DAY_MIN = 1440;', 'const DAY_MIN = 1441;'],
  ['pair', 'isFinite(a[i]) && b[i] != null', 'isFinite(a[i]) && b[i] == null'],
  ['hypoQtcRead', 'qtc > qtcBorderline', 'qtc >= qtcBorderline'],
  ['pearson', 'if (n < 3) return null;', 'if (n < 2) return null;'],
  ['detectClampSaturation', 'lo >= 53 && lo <= 57', 'lo > 53 && lo <= 57'],
  ['detectClampSaturation', 'lo >= 53 && lo <= 57', 'lo >= 53 && lo < 57'],
  ['detectClampSaturation', 'hi >= 195 && hi <= 205', 'hi > 195 && hi <= 205'],
  ['detectClampSaturation', 'hi >= 195 && hi <= 205', 'hi >= 195 && hi < 205'],
  ['detectClampSaturation', 'hi >= 195 && hi <= 205', 'hi >= 195 || hi <= 205'],
  ['detectClampSaturation', 'hi >= 195 && hi <= 205', 'hi >= 0 && hi <= 205'],
  ['detectClampSaturation', 'hi >= 195 && hi <= 205', 'hi >= 195 && hi <= 0'],
  ['detectClampSaturation', 'floor.saturated && ceiling.saturated && nearLingoFloor && nearLingoCeil', 'floor.saturated && ceiling.saturated || nearLingoFloor && nearLingoCeil'],
  ['detectClampSaturation', 'floor.saturated && ceiling.saturated && nearLingoFloor && nearLingoCeil', 'floor.saturated && ceiling.saturated && nearLingoFloor || nearLingoCeil'],
  ['detectClampSaturation', '(ceiling.saturated && nearLingoCeil)) vendor', '(ceiling.saturated || nearLingoCeil)) vendor']
];
for (const [fn, from, to] of MUTANTS) {
  const what = `${fn}: "${from}" → "${to}"`;
  const fam = familyOf(fn);
  if (!fam) {
    fails.push(`${what}: the battery has no family for ${fn}`);
    continue;
  }
  /* `perDay` has two declarations, so it has no one range: its text must occur one time in the file. */
  const lines = SRC.split('\n');
  const { range } = locateFamily(SRC, fn);
  const { start: lo, end: hi } = range || { start: 1, end: lines.length };
  const at = lines.map((l, i) => i).filter((i) => i + 1 >= lo && i + 1 <= hi && lines[i].includes(from));
  if (at.length !== 1) {
    fails.push(`${what}: ${at.length} lines match, so the mutant names no one line`);
    continue;
  }
  lines[at[0]] = lines[at[0]].replace(from, to);
  let got;
  try {
    got = answers(lines.join('\n'), fam);
  } catch (e) {
    fails.push(`${what}: the mutant did not load (${e.message})`);
    continue;
  }
  const was = base(fam);
  ok(got.length !== was.length || got.some((a, i) => a !== was[i]), `${what}: no answer moved`);
}

/* The shared modules sit behind a guard, so a realm that lost one still loads and answers null. */
{
  const r = loadRealm(battery, SRC, DEPS);
  const x = r.subj.APP.compute(r.subj.genSynthetic({ days: 3 }), { rich: true, generated: 'g' });
  ok(x.signalQuality != null, 'signalQuality is a table, so sq-table.js is in the realm');
  ok(x.crossNight != null, 'crossNight is an envelope, so glucodex-cross.js and crossnight-envelope.js are in the realm');
  ok(x.recording.contentId != null, 'contentId is set, so signal-frame.js is in the realm');
  ok(x.recording.timing != null, 'timing is a block, so dex-export.js is in the realm');
}

if (fails.length) {
  console.error(`glucodex-battery: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`glucodex-battery: ✓ ${pass} assertions`);
