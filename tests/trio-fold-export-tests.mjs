// Tepna — tests/trio-fold-export-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* A planted night of each trio node goes through the code of the fold: compute, the settle time from
   before the cut, then the scrub that writes the file. Two claims are held here.
     1. The scrub drops no key that nobody decided to drop. #8135 added five keys to the export and did
        not declare them, so all 127 folded nights lost them and no gate read the list.
     2. `recording.edgeSettle.measured` sees an artefact the cut removes, and it moves nothing else.
   The module list is READ from `trio-batch.mjs`, so the realm here is the realm of the fold. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import * as X from '../tools/trio-fold-export.mjs';
import { mergeEcg } from '../tools/trio-fold-merge.mjs';

const DexBuild = createRequire(import.meta.url)('../tools/build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
let pass = 0;
const fails = [];
const same = (got, want, what) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else fails.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

const tb = read('tools/trio-batch.mjs');
const mods = [...tb.match(/const COMPUTE_MODULES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
same(mods.length >= 14, true, 'the fold names its modules');

const noop = () => {};
const el = () => ({ style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, setAttribute: noop, appendChild: noop, addEventListener: noop });
const ctx = { console, setTimeout, clearTimeout, TextEncoder, TextDecoder, performance, navigator: { userAgent: 'node' }, localStorage: { getItem: () => null, setItem: noop, removeItem: noop } };
ctx.window = ctx.self = ctx;
ctx.addEventListener = noop;
ctx.document = {
  getElementById: () => null,
  createElement: el,
  querySelector: () => null,
  querySelectorAll: () => [],
  head: el(),
  body: el(),
  documentElement: el(),
  addEventListener: noop,
  readyState: 'complete'
};
ctx.__DEX_NAMESPACED__ = true;
vm.createContext(ctx);
for (const f of mods) vm.runInContext(DexBuild.classicify(read(f)), ctx, { filename: f });

/* ── THE PLANTED NIGHT ── 1500 s of beats a little under 1 s apart, or 2400 s of 1 Hz SpO₂ and pulse.
   `noisy` seconds at the start hold an artefact. `jumpS` moves the device counter 5000 s forward at that second. */
const T0 = Date.UTC(2026, 5, 17, 1, 0, 0);
const iso = (ms) => new Date(Math.round(ms)).toISOString().slice(0, 23);
const wob = (s) => 0.04 * Math.sin(0.2 * Math.PI * s) + 0.02 * Math.sin(0.5 * Math.PI * s);
function ecgText(noisy, jumpS = Infinity) {
  const FS = 130;
  const beat = new Set();
  for (let t = 0.5; t < 1500; t += 0.95 + wob(t)) beat.add(Math.round(t * FS));
  const rows = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
  for (let i = 0; i < FS * 1500; i++) {
    const s = i / FS;
    let v = 20 * Math.sin((2 * Math.PI * i) / 37) + (beat.has(i) ? 900 : beat.has(i - 1) ? -300 : beat.has(i - 2) ? 120 : 0);
    if (s < noisy) v = 1500 * Math.sin(i * i * 0.013) + (i % 53 === 0 ? 2500 : 0);
    const dev = s + (s >= jumpS ? 5000 : 0);
    rows.push(`${iso(T0 + s * 1000)};${Math.round(dev * 1e9)};${(dev * 1000).toFixed(3)};${v.toFixed(1)}`);
  }
  return rows.join('\n') + '\n';
}
function ppgText(noisy) {
  const FS = 55;
  const rows = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
  let ph = 0;
  for (let i = 0; i < FS * 1500; i++) {
    const s = i / FS;
    ph += (2 * Math.PI) / FS / (0.95 + wob(s));
    const v = Math.round(s < noisy ? 20000 + 9000 * Math.sin(i * i * 0.017) : 20000 + 3000 * Math.sin(ph) + 800 * Math.sin(2 * ph + 0.6));
    rows.push(`${iso(T0 + s * 1000)};${Math.round(s * 1e9)};${v};${v + 50 + (i % 3)};${v - 50 - (i % 2)};400`);
  }
  return rows.join('\n');
}
function oxyText(noisy) {
  const rows = ['Time,Oxygen Level,Pulse Rate,Motion'];
  for (let s = 0; s < 2400; s++) {
    const [d, t] = iso(T0 + s * 1000).split('T');
    const [y, m, day] = d.split('-');
    const c = s % 300;
    rows.push(`${t.slice(0, 8)} ${day}/${m}/${y},${s < noisy ? '--' : c >= 200 && c < 230 ? 90 : 96},${s < noisy ? '--' : 60 + Math.round(4 * Math.sin(s / 20))},0`);
  }
  return rows.join('\n');
}

const opts = { rich: true, kernel: ctx.DexKernel };
const NODES = {
  ecg: (noisy, jumpS) => {
    const rec = ctx.ECGDSP.parseECG(ecgText(noisy, jumpS));
    return { ex: ctx.ECGDex.compute(rec, { ...opts, source: 'polar-h10-ecg' }), uncut: () => ctx.ECGDSP.analyze(rec, null) };
  },
  ppg: (noisy) => {
    const rec = ctx.PpgDex.parsePPG(ppgText(noisy), {});
    return { ex: ctx.PpgDex.compute(rec, { ...opts, source: 'polar-sense-ppg' }), uncut: () => ctx.PPGDSP.analyze(rec, null) };
  },
  oxy: (noisy) => ({ ex: ctx.OxyDex.compute({ text: oxyText(noisy), fileMeta: { name: 'night.csv' } }, { ...opts, source: 'o2ring-csv' }), uncut: null })
};
const WINDOW = ['computeStartMs', 'computeEndMs', 'edgeSettle', 'epochGridStartMs', 'epochGridSource'];
const DROPS = {
  ecg: ['signalQuality'],
  ppg: ['recording.device', 'recording.deviceReason', 'signalQuality'],
  oxy: ['nights[].file', 'nights[].signalQuality']
};
for (const key of Object.keys(NODES)) {
  const floor = ctx.DexKernel.EDGE_SETTLE[key].startSec;
  const plain = NODES[key](0);
  const before = JSON.stringify(plain.ex);
  const m = X.stateUncutSettle(key, plain.ex, plain.uncut);
  same([m && m.startS <= 20, m && m.endS <= 20, m && m.reason], [true, true, null], `${key}: a clean night settles at once, measured before the cut`);
  const back = JSON.parse(JSON.stringify(plain.ex));
  delete back.recording.edgeSettle.measured;
  same(JSON.stringify(back) === before, true, `${key}: the measurement adds one block and moves nothing else`);

  const scrubbed = ctx.dexScrubExport(plain.ex);
  same(X.unreviewedDrops(scrubbed), [], `${key}: the scrub drops no key that nobody decided to drop`);
  /* The exact list, so a reason that outlives its key is seen too. */
  same([...scrubbed.schema.scrubDropped].sort(), DROPS[key], `${key}: the scrub drops these keys and no other`);
  same(
    WINDOW.filter((k) => scrubbed.recording[k] == null),
    [],
    `${key}: the computed window survives the scrub`
  );
  same(scrubbed.recording.edgeSettle.measured, m, `${key}: the settle time from before the cut survives the scrub`);

  /* An artefact inside the floor. The cut removes it from the metrics, and the measurement sees it. */
  const dirty = NODES[key](floor - 10);
  const md = X.stateUncutSettle(key, dirty.ex, dirty.uncut);
  same(md && md.startS >= floor - 20 && md.startS <= floor + 20, true, `${key}: the measurement sees ${floor - 10} noisy seconds inside the floor (${md && md.startS} s)`);
}

/* ── THE CONDITIONAL KEYS ── a device counter that steps forward publishes its re-anchor. */
const jumped = ctx.dexScrubExport(NODES.ecg(0, 700).ex);
same(Array.isArray(jumped.recording.clockResyncs) && jumped.recording.clockResyncs.length, 1, 'ecg: a re-anchor of the device counter survives the scrub');
same(X.unreviewedDrops(jumped), [], 'ecg: a night with a re-anchor loses no unreviewed key');

/* ── THE PLANTS ── */
const planted = NODES.oxy(0).ex;
planted.recording.zzNewKey = 1;
same(X.unreviewedDrops(ctx.dexScrubExport(planted)), ['recording.zzNewKey'], 'PLANT · a new undeclared key is named');
let threw = null;
try {
  X.unreviewedDrops({ schema: {} });
} catch (e) {
  threw = e.message;
}
same(/no scrubDropped list/.test(threw || ''), true, 'an export with no list is refused, never read as "nothing dropped"');
same(
  X.stateUncutSettle('ecg', { recording: { edgeSettle: { applied: false } } }, () => fails.push('analysed an uncut record')),
  null,
  'a record the node did not cut is not analysed twice'
);
same(
  Object.values(X.DELIBERATE_DROPS).every((r) => r.length > 20),
  true,
  'each deliberate drop states its reason'
);

/* ── A MERGED NIGHT HAS ONE CLOCK ── 61 fragments of 10 s, each 15 s after the one before, through the
   real merge. The segments of `ECGDex.coverage` and the beats of `ECGDSP.analyze` must both put the last
   fragment at its own stamp. Both walk `rec.gaps`, and one step kept for each join is 461 ms here. */
{
  const FS = 130;
  const fragment = (k) => {
    const int16 = new Int16Array(10 * FS);
    for (let b = 0; b < 10; b++) int16.set([900, -300, 120], FS / 2 + b * FS);
    return { int16, fs: FS, t0Ms: T0 + k * 15_000 };
  };
  const night = mergeEcg(
    Array.from({ length: 61 }, (_, k) => fragment(k)),
    { warn: noop }
  );
  same(night.gaps.length, 60, 'merged night: 60 joins are 60 gaps');
  const cov = ctx.ECGDex.coverage(night);
  same(cov.n, 61, 'merged night: each fragment is one segment');
  same(Math.abs(cov.segments[60].startMs - (T0 + 900_000)) <= 1, true, 'merged night: the last segment starts at its stamp');
  const beats = [...ctx.ECGDSP.analyze(night, null).times].filter((t) => t >= 895);
  same(beats.length, 10, 'merged night: the last fragment holds its ten beats');
  same(
    beats.every((t, b) => Math.abs(t - (900.5 + b)) < 0.002),
    true,
    'merged night: the beat clock puts them at the same stamps'
  );
}

/* ── TWO RING FILES OF ONE NIGHT ── In order they are one night. Where the second starts five minutes before
   the first ends, OxyDex builds none, and the line of the fold says why and counts the files. */
{
  const p2 = (n) => String(n).padStart(2, '0');
  const ringFile = (startSec, n) => {
    const rows = ['Time,Oxygen Level,Pulse Rate,Motion'];
    for (let i = 0; i < n; i++) {
      const d = new Date(T0 + (startSec + i) * 1000);
      rows.push(`${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} ${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()},${96 + (i % 2)},${58 + (i % 5)},0`);
    }
    return rows.join('\n') + '\n';
  };
  const run = (second) => {
    const text = X.joinRingText([ringFile(0, 7200), ringFile(second, 7200)]);
    const input = { text, fileMeta: { name: 'night.csv' } };
    return { text, ex: ctx.OxyDex.compute(input, { ...opts, source: 'o2ring-csv' }), why: ctx.OxyDex.computeRefusal(input) };
  };
  const inOrder = run(7260);
  same(inOrder.text.split('\n').filter((l) => l.startsWith('Time,')).length, 1, 'two ring files: the header is kept one time');
  same(inOrder.text.trimEnd().split('\n').length, 14401, 'two ring files: every row is kept');
  same([inOrder.ex !== null, inOrder.why], [true, null], 'two ring files in order build one night');
  const overlap = run(6900);
  same([overlap.ex, overlap.why && overlap.why.reason], [null, 'multiple-sessions'], 'two ring files that overlap build no night');
  const line = X.ringRefusalText(overlap.why, 2);
  same(line.includes('(multiple-sessions): ' + overlap.why?.detail) && line.endsWith('a join of 2 ring file(s)'), true, 'the line gives the reason, the detail and the count of the files');
  same(X.ringRefusalText(null, 1), 'no night, and OxyDex names no reason; the input was a join of 1 ring file(s)', 'an unnamed refusal says that it has no name');
}
same(/if \(!ex\) throw new Error\(ringRefusalText\(OxyDex\.computeRefusal\(oxyIn\), parts\.length\)\);/.test(tb), true, 'trio-batch.mjs prints why the ring night was not built');
same(/const text = joinRingText\(parts\);/.test(tb), true, 'trio-batch.mjs joins the ring files with the tested join');

/* ── THE FOLD CALLS BOTH ── */
for (const k of ['ecg', 'ppg', 'oxy']) same(tb.includes(`stateUncutSettle('${k}', ex`), true, `trio-batch.mjs measures the ${k} leg before the scrub`);
same(/const lost = unreviewedDrops\(scrubbed\);/.test(tb), true, 'writeExport names a drop that nobody decided');

/* ── ONE PARSED FILE WITH A CUT (Swift, board #28044) ── 1200 s of samples, 30 s of measured silence at 600 s, and a
   hole of unknown length at 900 s of signal. The record ends at 930 s, and the export may not call the rest recorded. */
{
  const rows = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
  for (let k = 0; k < 156_000; k++) {
    const ms = (k * 1000) / 130 + (k >= 78_000 ? 30_000 : 0);
    rows.push(`${iso(T0 + ms)};${Math.round(ms * 1e6)};${ms.toFixed(3)};${k % 124 < 3 ? 1000 : Math.round(20 * Math.sin(k / 9))}`);
  }
  const whole = ctx.ECGDSP.parseECGLines(rows);
  const holed = { ...whole, gaps: [...whole.gaps, { idx: 117_000, ms: Number.NaN }] };
  const cut = mergeEcg([holed], { warn: noop });
  const rec = ctx.ECGDex.compute(cut, { source: 'polar-h10-ecg' }).recording;
  same(whole.endEpochMs - T0, 1_229_992, 'CONTROL · the parsed file ends after 1230 s');
  same(rec.endEpochMs - T0, 929_992, 'a cut file ends at its last good sample');
  same([rec.coverage.segments.map((x) => Math.round(x.durSec)), Math.round(rec.coverage.recordedSec)], [[600, 300], 900], '…and its coverage holds no part of the stretch that left');
  same(cut.unmeasuredLeftOut[0].startEpochMs - T0, 930_000, '…and the stretch starts one step later');
  same(holed.endEpochMs - T0, 1_229_992, '…and the parsed record keeps its own end');
}

if (fails.length) {
  console.error(`trio-fold-export: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`trio-fold-export: ✓ ${pass} assertions — the fold keeps the window and the settle time from before the cut`);
