#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * pulse-agreement.mjs — the O2Ring's 1 Hz VENDOR pulse vs an HR derived from its own finger PPG.
 * ----------------------------------------------------------------------------
 * OXYDEX-PULSE-RESOURCING-FOLLOWUPS §3 asks for the MEASURED agreement on the real corpus; the parent
 * only has a synthetic (Δ≈2 bpm). A negative result is explicitly allowed.
 *
 * ── WHY THE FIRST TWO PASSES FAILED, AND WHAT PAIRS THE DATA CORRECTLY ──────────────────────────
 *
 * Pass 1 compared the largest PPG FRAGMENT against the WHOLE-NIGHT vendor median: bias −0.83 bpm,
 * SD 4.58, LoA −9.8…+8.1 — numbers that look publishable and are meaningless, because the two series
 * cover different spans.
 *
 * Pass 2 restricted to a matched window and found that on 5 of 6 nights the fragment and the vendor
 * file share ZERO samples. It reported n=1 and refused to estimate, which was right — but it read the
 * cause as "different capture sessions on the same date" and stopped there.
 *
 * THE ACTUAL CAUSE is one line of file selection. The ring writes ONE `_SPO2.csv` PER `_PPG.txt`,
 * sharing a 14-digit session stamp:
 *     Wellue_O2Ring-S_S8AW2100_20260727001113_PPG.txt
 *     Wellue_O2Ring-S_S8AW2100_20260727001113_SPO2.csv
 * Pass 2 took `find … _SPO2.csv | head -1` (an arbitrary session) and the LARGEST `_PPG.txt` (usually
 * a different one), so on almost every night it window-matched two unrelated sessions and correctly
 * found no overlap. Measured over the corpus: 117 PPG fragments against ~115 SPO2 CSVs, 1:1 per
 * session. Nothing was wrong with the data and nothing needed session INFERENCE — the pairing key
 * was in the filename all along.
 *
 * ── WHAT THIS TOOL MEASURES ─────────────────────────────────────────────────────────────────────
 *
 * Pairs by session stamp, then compares PER 5-MIN EPOCH rather than one median per session: PPGDSP
 * already yields `epochs[].hr` from its own beat detection, so each epoch is matched against the
 * median vendor pulse over that epoch's OWN wall-clock window. That turns a handful of session
 * medians into a paired series, which is what a Bland-Altman needs.
 *
 * ── WHAT IT STILL REFUSES TO DO ─────────────────────────────────────────────────────────────────
 *
 * NO SILENT FALLBACK. An epoch whose vendor window is thinly covered is DROPPED and counted, never
 * back-filled from a wider window; a session with no usable epoch is SKIPPED and counted. A silent
 * fallback converts "these do not overlap" into a bias — the same failure shape as reporting a
 * sentinel-filled file as coverage (CPAP-SA2-OXIMETRY-SOURCE, refuted the same day).
 *
 * Both sides are stamped with `DexClock.parseTimestamp`, never `Date.parse` — the O2Ring writes
 * `HH:MM:SS DD/MM/YYYY`, which `Date.parse` returns NaN for. Pass 1 did exactly that, matched zero
 * samples, and fell through to the invalid comparison above without erroring.
 *
 * USAGE  node tools/pulse-agreement.mjs [--src <dir>] [--min-cov 0.5]
 * ════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { readFileSync, existsSync, statSync, writeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM, AND THE STATE RIDES BACK ───────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader can tell it from one.
   `readRunsSidecar` names which of four things happened per stream: §∅, reduced coverage annotates,
   and an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of this corpus
   predates the writer, so most streams read `absent` and parse exactly as they did before.

   A CHILD READS, THE PARENT REPORTS. One child per session means the tally lives in a process that
   prints nothing, so each child hands its own tally back on the JSON line and the parent sums them.
   Passing the sidecar is not reporting its absence, and a tally that dies with the child reports
   nothing at all. A child that failed to parse states no validity, which is the honest count. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const R = new URL('..', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const SELF = fileURLToPath(import.meta.url);

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
/* ── PURE RULES (Shrike 630) ────────────────────────────────────────────────────────────────────
   A coverage fraction that is not a number in (0, 1] admits an EMPTY vendor window: NaN fails every
   comparison and 0 passes every count, so `med([])` then paired a PPG HR with a null. */
export function minCovError(v) {
  return v > 0 && v <= 1 ? null : `--min-cov must be a number in (0, 1], got ${JSON.stringify(String(v))}`;
}
/* An empty window never pairs, whatever the fraction says. */
export function windowCovered(n, minCov) {
  return n > 0 && n >= 300 * minCov;
}
/* A find that exited non-zero listed a truncated tree. Its first stderr line names the cause. */
export function findFailure(err) {
  if (!err) return null;
  const first = String((err.stderr && err.stderr.toString()) || '')
    .split('\n')
    .find((l) => l.trim());
  return first ? first.trim() : `find exited ${err.status ?? 'abnormally'} with no message`;
}
/* Each night ships its median WITH the epoch count it rests on. */
export function perNightSummary(pairs) {
  const out = {};
  for (const n of [...new Set(pairs.map((p) => p.night))]) {
    const dn = pairs.filter((p) => p.night === n).map((p) => p.d);
    out[n] = { median: +med(dn).toFixed(2), n: dn.length };
  }
  return out;
}
function med(a) {
  const s = a.slice().sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
if (argv.includes('--selftest')) {
  let n = 0,
    bad = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) bad++;
    console.log(`${cond ? '✓' : '✗'} ${name}`);
  };
  ok('a fraction of 0.5 is valid', minCovError(0.5) === null);
  ok('a fraction of 1 is valid', minCovError(1) === null);
  ok('NaN is refused', /min-cov/.test(minCovError(NaN)));
  ok('0 is refused', minCovError(0) !== null);
  ok('a fraction over 1 is refused', minCovError(1.01) !== null);
  ok('an empty window never pairs, even at a tiny fraction', windowCovered(0, 1e-9) === false);
  ok('an empty window never pairs, even at a fraction of 0', windowCovered(0, 0) === false);
  ok('Infinity is refused', minCovError(Number.POSITIVE_INFINITY) !== null);
  ok('150 samples cover half of 300 s', windowCovered(150, 0.5) === true);
  ok('149 samples do not', windowCovered(149, 0.5) === false);
  ok('a clean find is no failure', findFailure(null) === null);
  ok('a failed find names its first stderr line', findFailure({ status: 1, stderr: Buffer.from('\nfind: x: Permission denied\nfind: y\n') }) === 'find: x: Permission denied');
  ok('a failed find with no stderr buffer still reads as a failure', /exited 2/.test(findFailure({ status: 2 })));
  ok('a silent failed find still reads as a failure', /exited 1/.test(findFailure({ status: 1, stderr: Buffer.from('') })));
  const pn = perNightSummary([
    { night: 'A', d: 1 },
    { night: 'A', d: 3 },
    { night: 'B', d: -2 }
  ]);
  ok('each night ships its median and its n', pn.A.median === 2 && pn.A.n === 2 && pn.B.median === -2 && pn.B.n === 1);
  console.log(`${bad ? '✗' : '✓'} pulse-agreement selftest: ${n - bad}/${n} assertions passed`);
  process.exit(bad ? 1 : 0);
}
/* VERDICT-CONTRACT §3b — no agreement band was ever pre-stated (the numbers are on record), so the object is
   UNKNOWN by design with bias / SD / LoA in `result`; `--verdict-sample` is what the adoption gate reads. */
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample('tools/pulse-agreement.mjs'), null, 1));
  process.exit(0);
}
const SRC = opt('--src', '/run/media/michal/647A504F7A50205A');
/* AN ABSENT INPUT PATH IS NOT A MEASUREMENT. The default below points at a removable volume that
   is not always mounted (and is no longer where the primary checkout lives), so the common failure
   is that the directory simply is not there. Without this, this run reported "no O2Ring files found" and exited 0 — a caller reading the exit
   code sees success, and the output reads as a finding about the data rather than about the path.
   Refuse with exit 2, the convention `tools/hostaxis-estimator-bakeoff.mjs` already uses. This is
   §∅ one layer out: absence must stay visible, never be reported as a value. */
if (!existsSync(SRC)) {
  console.error(`✗ input path does not exist: ${SRC}\n  Pass --src <dir>, or mount the volume.`);
  process.exit(2);
}

/* Fraction of an epoch's 300 s that must carry a vendor sample for the epoch to be paired. Deliberately
   not tuned: it is "at least half the window actually observed". `--min-cov` re-runs it, and the
   sensitivity is reported in the brief rather than assumed away. */
const MIN_COV = +opt('--min-cov', '0.5');
if (minCovError(MIN_COV)) {
  console.error('✗ ' + minCovError(MIN_COV));
  process.exit(2);
}

const el = () => ({
  style: {},
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  appendChild() {},
  addEventListener() {},
  setAttribute() {},
  getAttribute: () => null,
  querySelector: () => null
});
function realm() {
  const DexBuild = require(R + 'tools/build-core.js');
  const ctx = {
    console,
    Math,
    Date,
    JSON,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    Number,
    String,
    Array,
    Object,
    TextDecoder,
    performance,
    Set,
    Map,
    Symbol,
    Float64Array,
    Float32Array,
    Uint8Array,
    Int32Array,
    RegExp,
    Error,
    Promise,
    ArrayBuffer,
    DataView
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.document = { createElement: el, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, head: el(), body: el(), documentElement: el() };
  ctx.navigator = { userAgent: 'node' };
  vm.createContext(ctx);
  for (const f of ['kernel-constants.js', 'clock.js', 'ppgdex-dsp.js']) vm.runInContext(DexBuild.classicify(readFileSync(R + f, 'utf8'), f), ctx, { filename: f });
  return ctx;
}

/* ── child mode: analyse ONE session, emit one JSON line ─────────────────────────────────────────
   A child per session because the corpus holds 140 MB fragments: a fresh heap per session is
   returned to the OS on exit, so nothing accumulates across 117 of them. */
if (argv.includes('--one')) {
  const ppgPath = opt('--one', null);
  const csvPath = opt('--csv', null);
  const ctx = realm();
  const out = { ppg: path.basename(ppgPath), ok: false, reason: null, epochs: [], t0Ms: null, durSec: null, vendor: [], unparsedStamps: 0 };
  try {
    ctx.__t = readFileSync(ppgPath, 'utf8');
    ctx.__rt = runsOf(ppgPath, 'PPG');
    const r = JSON.parse(
      vm.runInContext(
        `(function(){
           var rec = __rt ? PPGDSP.parsePPG(__t, { runsText: __rt }) : PPGDSP.parsePPG(__t);
           var a = PPGDSP.analyze(rec);
           return JSON.stringify({
             t0Ms: rec.t0Ms, durSec: rec.durSec, fs: rec.fs, site: rec.site,
             epochs: (a && a.epochs ? a.epochs : []).map(function (e) { return { tMin: e.tMin, hr: e.hr }; })
           });
         })()`,
        ctx
      )
    );
    ctx.__t = null;
    ctx.__rt = null;
    Object.assign(out, r, { ok: true });
  } catch (e) {
    out.reason = 'analyze failed: ' + String((e && e.message) || e).slice(0, 120);
  }
  try {
    const lines = readFileSync(csvPath, 'utf8').trim().split('\n');
    const hdr = lines[0].split(/[;,]/).map((x) => x.trim().toLowerCase());
    const pi = hdr.findIndex((h) => /pulse|hr\b|heart/.test(h));
    const ti = hdr.findIndex((h) => /time|stamp/.test(h));
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(/[;,]/);
      const v = +c[pi];
      if (!(isFinite(v) && v >= 30 && v <= 220)) continue;
      ctx.__s = String(c[ti]).trim();
      const t = vm.runInContext('(function(){var p=DexClock.parseTimestamp(__s,{preferDMY:true});return p?p.tMs:null;})()', ctx);
      if (t != null) out.vendor.push([t, v]);
      else out.unparsedStamps++;
    }
  } catch {
    out.reason = (out.reason ? out.reason + '; ' : '') + 'vendor read failed';
  }
  /* SYNCHRONOUS write to fd 1, looping over partial writes. A long session's JSON is ~500 KB, and
     `process.stdout.write` to a PIPE is ASYNC: followed by `process.exit()` it truncates at the pipe
     buffer boundary — measured, every payload cut at exactly 146176 bytes. The parent then failed to
     JSON.parse it and counted the session "analyse failed", silently dropping the SEVEN LARGEST
     sessions (the actual overnight recordings) while still printing a healthy-looking bias from the
     short fragments that survived. Dropping the `exit()` instead makes the child hang, because the
     vm realm keeps the loop alive — so write synchronously and exit deliberately.
     (Redirecting to a FILE hides the whole bug: file writes are already synchronous.) */
  /* the one line this child prints is the only way its tally reaches a reader */
  out.validity = VALIDITY;
  const buf = Buffer.from(JSON.stringify(out) + '\n');
  for (let off = 0; off < buf.length; ) off += writeSync(1, buf, off, buf.length - off);
  process.exit(0);
}

/* ── parent: enumerate sessions, fan out, aggregate ──────────────────────────────────────────── */
let found = '';
try {
  found = execFileSync('find', [SRC, '-name', '*O2Ring*_PPG.txt'], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
} catch (e) {
  /* A NON-ZERO FIND LISTED A TRUNCATED TREE (Shrike 630 F2). The sessions under an unreadable
     subtree never reach the count, so the agreement would describe a population nobody chose.
     Refuse with exit 2 and name the cause; narrow `--src` to run over the readable part. */
  console.error(`✗ find could not read all of ${SRC}: ${findFailure(e)}`);
  process.exit(2);
}
/* One entry per SESSION STAMP — the corpus is mirrored across several trees, so the same basename
   appears more than once; the stamp is the identity, the path is incidental. */
const byStamp = new Map();
for (const raw of found.split('\n')) {
  const p = raw.trim();
  if (!p) continue;
  const m = path.basename(p).match(/_(\d{14})_PPG\.txt$/);
  if (m && !byStamp.has(m[1])) byStamp.set(m[1], p);
}
const stamps = [...byStamp.keys()].sort();
if (!stamps.length) {
  /* An empty offer is an absent input, not a finding about agreement. */
  console.log('no O2Ring *_PPG.txt found under ' + SRC);
  process.exit(2);
}

console.log(`O2Ring vendor pulse vs finger-PPG HR — ${stamps.length} session(s) under ${SRC}`);
console.log("paired PER 5-MIN EPOCH on each session's own wall-clock window (see file header for why)\n");

const pairs = [];
const perSession = [];
let noCsv = 0,
  failed = 0,
  noEpoch = 0,
  noHr = 0,
  unparsedStamps = 0,
  thin = 0;

for (const st of stamps) {
  const ppgPath = byStamp.get(st);
  const csvPath = ppgPath.replace(/_PPG\.txt$/, '_SPO2.csv');
  const night = st.slice(0, 8);
  if (!existsSync(csvPath)) {
    noCsv++;
    continue;
  }
  let rec;
  try {
    const line = execFileSync(process.execPath, ['--max-old-space-size=6000', SELF, '--one', ppgPath, '--csv', csvPath], {
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString();
    rec = JSON.parse(line.trim().split('\n').pop());
    for (const k of Object.keys((rec && rec.validity) || {})) VALIDITY[k] = (Number.isFinite(VALIDITY[k]) ? VALIDITY[k] : 0) + rec.validity[k];
  } catch (e) {
    if (process.env.PA_DEBUG) console.log('    FAIL ' + st + ': ' + String((e && e.message) || e).slice(0, 200));
    failed++;
    continue;
  }
  if (Number.isFinite(rec && rec.unparsedStamps)) unparsedStamps += rec.unparsedStamps;
  if (!rec.ok || !rec.epochs.length || rec.t0Ms == null) {
    noEpoch++;
    continue;
  }
  let used = 0;
  for (const e of rec.epochs) {
    if (e.hr == null || !isFinite(e.hr)) {
      noHr++;
      continue;
    }
    const a = rec.t0Ms + e.tMin * 60000,
      b = a + 300000;
    const win = rec.vendor.filter((r) => r[0] >= a && r[0] < b).map((r) => r[1]);
    if (!windowCovered(win.length, MIN_COV)) {
      thin++;
      continue;
    }
    const v = med(win);
    pairs.push({ night, stamp: st, tMin: e.tMin, ppg: e.hr, vendor: v, d: +(e.hr - v).toFixed(2) });
    used++;
  }
  if (used) perSession.push({ night, stamp: st, epochs: used, sizeMB: +(statSync(ppgPath).size / 1e6).toFixed(1) });
}

console.log(`sessions: ${stamps.length} · no sibling CSV ${noCsv} · analyse failed ${failed} · no usable epoch ${noEpoch}`);
console.log(`epochs dropped for thin vendor coverage (<${Math.round(MIN_COV * 100)}% of 300 s): ${thin}`);
console.log(`epochs with no PPG HR (outside the population): ${noHr} · vendor rows with an unparsed stamp: ${unparsedStamps}`);
/* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). `null` over an empty tally, because four
   zeros read exactly like a sweep where every sidecar was there. */
const validity = validityLine(VALIDITY);
if (validity) console.log(validity);
console.log(`\n${perSession.length} session(s) contributed ${pairs.length} paired epoch(s):`);
for (const s of perSession) console.log(`  ${s.night}  ${s.stamp}  ${String(s.epochs).padStart(3)} epoch(s)  ${String(s.sizeMB).padStart(6)} MB`);

if (pairs.length < 10) {
  console.log(`\nn=${pairs.length} paired epochs — too few for a distribution. Reporting the values, not a bias:`);
  for (const p of pairs) console.log(`  ${p.night} t+${p.tMin}min  ppg ${p.ppg}  vendor ${p.vendor}  d ${p.d}`);
  process.exit(0);
}

const ds = pairs.map((p) => p.d);
const bias = ds.reduce((a, b) => a + b, 0) / ds.length;
const sd = Math.sqrt(ds.reduce((a, b) => a + (b - bias) * (b - bias), 0) / (ds.length - 1));
const nights = [...new Set(pairs.map((p) => p.night))];
console.log(`\n-- AGREEMENT (ppg - vendor), ${pairs.length} paired epochs across ${nights.length} night(s) --`);
console.log(`  bias   ${bias.toFixed(2)} bpm`);
console.log(`  SD     ${sd.toFixed(2)} bpm`);
console.log(`  LoA    ${(bias - 1.96 * sd).toFixed(2)} .. ${(bias + 1.96 * sd).toFixed(2)} bpm  (bias +/- 1.96 SD)`);
console.log(`  median d ${med(ds).toFixed(2)} · range ${Math.min(...ds).toFixed(1)} .. ${Math.max(...ds).toFixed(1)}`);

/* PER NIGHT — a bias pooled over epochs is dominated by whichever night contributed most of them, so
   the per-night medians are printed beside it. If they disagree, the pooled figure is the wrong summary. */
console.log('\n  per night (median d, n epochs):');
for (const n of nights) {
  const dn = pairs.filter((p) => p.night === n).map((p) => p.d);
  console.log(`    ${n}  ${med(dn).toFixed(2)} bpm  (n=${dn.length})`);
}

/* The object — UNKNOWN, carrying the Bland–Altman summary and the per-night medians verbatim (the
   table above is explanation; the object is the API). Population = epochs with a finite PPG HR; excluded = the `thin`
   ones whose vendor window fell under MIN_COV coverage. */
printVerdict(
  undeclaredVerdict({
    tool: 'tools/pulse-agreement.mjs',
    stat: {
      label: 'PPG-derived pulse − vendor pulse, per paired epoch (bpm)',
      biasBpm: +bias.toFixed(3),
      sdBpm: +sd.toFixed(3),
      loaBpm: [+(bias - 1.96 * sd).toFixed(2), +(bias + 1.96 * sd).toFixed(2)],
      medianBpm: +med(ds).toFixed(3),
      nights: nights.length,
      perNightMedianBpm: perNightSummary(pairs),
      epochsWithNoPpgHr: noHr,
      vendorRowsUnparsedStamp: unparsedStamps
    },
    population: { checked: pairs.length, eligible: pairs.length + thin }, // `thin` = epochs whose vendor window fell under MIN_COV coverage
    evidence: [SRC]
  })
);
