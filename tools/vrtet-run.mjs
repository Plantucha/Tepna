#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════════════════════════════
   tools/vrtet-run.mjs — the run program of study 6 (Vrtet), in a separate file
       node tools/vrtet-run.mjs --selftest                 # made-up files only; opens no recording
       node tools/vrtet-run.mjs tune --archive DIR --run DIR --note NOTE1 --ecg-label LABEL [--pre FILE]
       node tools/vrtet-run.mjs test --archive DIR --run DIR --note NOTE1 --note2 NOTE2 --ecg-label LABEL [--pre FILE]
   The pre-statement is the stamped copy at `PRE_STATEMENT`; `--pre` names another copy, and its
   SHA-256 must still be `PRE_STATEMENT_SHA256` (Tern #22423, item 4). Note-1 is the stamped text that
   names the hash of each file in `HASHED` (lines `sha256 <path> <hex>`) and the ECG label (a line
   `ecg-label: <label>`). The scoring is `tools/vrtet-score.mjs`, and this file changes none of its
   lines (board #22161).

   THE ORDER OF ONE RUN. Each step stops the run when it does not pass, and a later step does not run.
   Steps 1 to 6 open no recording and no hypnogram, and write nothing.
     1 · The pre-statement must have the pinned SHA-256.
     2 · The GO file of the part (`GO-tune` or `GO-test` in the run folder). Its first line must be
         `GO tune <SHA-256 of the pre-statement> <SHA-256 of note-1>`, or for the test part
         `GO test <SHA-256 of the pre-statement> <SHA-256 of note-1> <SHA-256 of note-2>`. The
         coordinator writes it, never this tool.
     3 · The stamp verify of the pre-statement, of note-1 and (test part) of note-2
         (`tools/pre-statement-stamp.mjs verify --json`, which sends nothing over the network). A
         status that is not PASS stops the run.
     4 · The hash of each file in `HASHED` must be the hash that note-1 gives: the closure of the
         import lines from the three tools and from the files that a vm loads, and those files. The ECG
         label must be given, and must be the label of note-1. The test part reads the two limits of
         note-2 (`LIMIT_FACTS`). An absent limit stops the run.
     5 · The names of the archive (the tool lists them and opens no file), the split of the 93 names
         (`splitCovisleep`) and the pairs. Each recording of the part pairs with its hypnogram by the
         person in the file name. A recording with no pair or with two pairs is refused and counted,
         and no file of it opens.
     6 · The two realms load. An error here stops the run before the mark, so the read is not spent.
     7 · The mark. The tool writes `<part>.mark.json` BEFORE the first hypnogram opens, with the time,
         both text hashes, the hash of each file in `HASHED`, the label and the pairs. The test part has
         one mark: when it exists, the run stops (one read of the test part). A tuning run takes the
         next free number.
     8 · The read, one recording at a time. For each: the facts of the reader, its `otherTexts`, the
         limits of note-2 (test part: a fact that is null or outside its limit refuses the recording),
         the vote of question 1, the road from the ECG to the heartbeat stage, and the row of question 2.
         An error in one recording refuses that recording with its own reason, and the run goes on.
         Each row goes to `<part>.rows.jsonl` beside the mark at once, so a stop keeps the rows read.
   DualSleep is NOT_RUN (board #22158): the set has no time column, so its rows have no time, and the
   reader refuses every file of it. The tool opens no file of that set.

   THE ROAD FROM THE ECG TO THE HEARTBEAT STAGE (board #22161, item 5). Shipped ECGDex functions only,
   and no constant changes. The ECG of the span goes as Polar Sensor Logger lines, the format of an H10
   night, into `ECGDSP.parseECGLines`, and the record into `ECGDSP.analyze`. Its `stages` are the
   5-minute stages of the node. The realm loads the same files and the same weights as
   `tools/regen-ecgdex-goldens.mjs`. The lines are made one at a time, so a night of 8 h at 512 Hz
   never sits in memory as text.
     - The unit: the EDF header gives it. µV stays, mV is × 1000 and V is × 1,000,000. Any other unit
       refuses, because the node reads µV.
     - The H10 writes whole µV in an Int16. A sample is rounded to 1 µV. A sample beyond ±32767 µV
       refuses the road, and the count is printed. An absent sample writes no line.
     - `analyze`, not `analyzeSettled`: the settle step can move the start of the epoch grid, and
       the grid must start at the first label. The tool refuses a record whose first ECG sample is 1 s
       or more after the start of the span, because the grid of the node starts at that sample.

   THE VERDICT. The test part writes one tepna.verdict/1 object for question 1 to `test.verdict.json`
   in the run folder, and prints it. `verdictObject` of `tools/vrtet-score.mjs` makes it, so the gate
   is `vrtet-score`. The tuning part enters no gate and writes no verdict. `--verdict-sample` prints
   the made-up sample of the score tool.

   THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The tool writes only in the
   folder that `--run` names: the mark (flag `wx`, never over a file) and the verdict. The selftest
   writes only in a new folder under the temporary folder of the system, and removes it. No run writes
   a tracked file, so the tool takes no guard.
   ════════════════════════════════════════════════════════════════════════════════════════════════ */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
import { covisleepNames, groupOfRow, hypFrom, personOfCovisleep, psgFrom, readCovisleepRecording, splitCovisleep } from './vrtet-reader.mjs';
import { labelsFor, madeUpNight, makeRealm, scoreQ1, scoreQ2, stageKappa, tableOf, verdictObject, verdictSample, voteNight, wakeShare } from './vrtet-score.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PRE_STATEMENT = '/srv/scratch/rook-research/pre-statements/2026-12-24-vrtet-motion-vote-and-position.md';
export const PRE_STATEMENT_SHA256 = '4e5c918f62fc0dc2c1d44b8a9ac04738788cf03913a76223e6afd2ba01a1d0bc';
export const PARTS = Object.freeze(['tune', 'test']);
export const TOOLS = Object.freeze(['tools/vrtet-score.mjs', 'tools/vrtet-reader.mjs', 'tools/vrtet-run.mjs']);
/* The files that `makeRealm` of the score tool loads for the vote. */
export const VOTE_FILES = Object.freeze(['clock.js', 'kernel-constants.js', 'ecgdex-dsp.js', 'motiondex-dsp.js']);
/* The files of the ECG realm, in load order, as `tools/regen-ecgdex-goldens.mjs` loads them. */
export const ECG_FILES = Object.freeze([
  'kernel-constants.js',
  'clock.js',
  'sq-table.js',
  'signal-frame.js',
  'dex-export.js',
  'metric-registry.js',
  'ecgdex-registry.js',
  'ecgdex-dsp.js',
  'ecgdex-morph.js',
  'ecgdex-stage-features.js'
]);
export const ECG_STAGER = 'ecgdex-stager.js';
export const ECG_WEIGHTS = 'ecg-klimbat-feature-net-v0.4.0-f16.json';
/* The files that a vm loads or that a child process runs. A walk of the import lines does not see
   them, so this list declares them by hand (Tern #22445, item 2). `VM_SITES` gives each file of the
   closure that holds a vm load, and the count of its loads. The selftest reds on a new load. */
export const READER_EDF = 'cpapdex-edf.js';
export const STAMP_TOOL = 'tools/pre-statement-stamp.mjs';
export const VM_LOADED = Object.freeze([...new Set([...VOTE_FILES, ...ECG_FILES, ECG_STAGER, ECG_WEIGHTS, READER_EDF, STAMP_TOOL])]);
export const VM_SITES = Object.freeze({
  'tools/vrtet-run.mjs': 1,
  'tools/vrtet-score.mjs': 1,
  'tools/vrtet-reader.mjs': 1,
  'tools/af-screen-rhythm-study.mjs': 1,
  'tools/ecg-physionet-differential.mjs': 1
});
/* Each file whose bytes decide a row: the closure of the import lines from `TOOLS` and `VM_LOADED`,
   and `VM_LOADED`. Note-1 gives the hash of each, and the run compares them before the mark (Tern
   #22423, items 1 and 5). The selftest reds when the closure holds a file that is not in this list. */
export const HASHED = Object.freeze([
  ...new Set([
    ...TOOLS,
    ...VM_LOADED,
    'tools/build-core.js',
    'tools/argv-guard.mjs',
    'tools/af-screen-rhythm-study.mjs',
    'tools/ecg-physionet-differential.mjs',
    'tools/seqnet-infer.mjs',
    'tools/verdict-emit.mjs',
    'tools/verdict-exit.mjs',
    'tools/write-root.mjs',
    'analysis-stats.js'
  ])
]);
/* ── the import closure ─────────────────────────────────────────────────────────────────────── */
const IMPORT_RX = [
  /^\s*import\s+(?:[^'"]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm,
  /^\s*export\s+[^'"]*?\sfrom\s+['"](\.{1,2}\/[^'"]+)['"]/gm,
  /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
  /\brequire_?\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g
];
export const VM_SITE_RX = /\brunInContext\(|\bnew vm\.Script\(|\bcompileFunction\(|\bnew Function\(/g;
/* The files that the import lines reach from `roots`, with the roots. A specifier with no file
   (an example in a comment) goes to `missing`, and the walk does not follow it. */
export function importClosure(roots, root = ROOT, read = (f) => readFileSync(join(root, f), 'utf8')) {
  const seen = new Set();
  const missing = [];
  const queue = [...roots];
  for (const f of queue) {
    if (seen.has(f)) continue;
    seen.add(f);
    if (!/\.(m?js|cjs)$/.test(f)) continue;
    const src = read(f);
    for (const rx of IMPORT_RX)
      for (const m of src.matchAll(rx)) {
        const r = relative(root, join(root, dirname(f), m[1]));
        if (!existsSync(join(root, r))) missing.push(`${r} (from ${f})`);
        else if (!seen.has(r)) queue.push(r);
      }
  }
  return { files: [...seen].sort(), missing };
}
/* The vm loads of each file, and the file names in the 8 lines before each load. */
export function vmSitesOf(files, root = ROOT, read = (f) => readFileSync(join(root, f), 'utf8')) {
  const out = {};
  for (const f of files) {
    if (!/\.(m?js|cjs)$/.test(f)) continue;
    const lines = read(f).split('\n');
    const at = [];
    lines.forEach((l, i) => {
      if (l.match(VM_SITE_RX)) at.push(i);
    });
    if (!at.length) continue;
    const names = new Set();
    for (const i of at) for (const l of lines.slice(Math.max(0, i - 8), i + 3)) for (const m of l.matchAll(/['"]([\w./-]+\.(?:js|json))['"]/g)) names.add(m[1]);
    out[f] = { count: at.length, names: [...names].sort() };
  }
  return out;
}
export const DUALSLEEP = Object.freeze({
  status: 'NOT_RUN',
  reason: 'DualSleep has no time column, so its rows have no time and no grid; the reader refuses each file of it, and the tool opens none (board #22158)'
});
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const hashesOf = (files, root = ROOT) => Object.fromEntries(files.map((f) => [f, sha256(readFileSync(join(root, f)))]));

/* ── note-1: the hash of each file and the ECG label ───────────────────────────────────────── */
const NOTE_HASH = /\bsha256\s+`?([^\s`]+)`?\s+`?([0-9a-f]{64})\b/;
const NOTE_LABEL = /^\s*[-*]?\s*ecg-label:\s*`?([^`\r\n]+?)`?\s*$/m;
export function readNote(text) {
  const hashes = {};
  const clash = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = NOTE_HASH.exec(line);
    if (!m) continue;
    if (hashes[m[1]] != null && hashes[m[1]] !== m[2]) clash.push(m[1]);
    hashes[m[1]] = m[2];
  }
  const l = NOTE_LABEL.exec(String(text));
  return { hashes, clash, label: l ? l[1].trim() : null };
}
export function compareHashes(note, actual) {
  const bad = [];
  for (const [f, h] of Object.entries(actual)) {
    if (note.hashes[f] == null) bad.push(`${f}: note-1 gives no hash`);
    else if (note.hashes[f] !== h) bad.push(`${f}: note-1 gives ${note.hashes[f].slice(0, 12)}…, and the file is ${h.slice(0, 12)}…`);
  }
  for (const f of note.clash) bad.push(`${f}: note-1 gives two hashes`);
  return bad;
}

/* ── note-2: the limits of the test part ────────────────────────────────────────────────────── */
/* Note-2 holds the limits from the tuning part, one line `limit <fact> <min> <max>` for each fact in
   `LIMIT_FACTS` (Tern #22445, item 3). The test part refuses a recording whose fact is null or is
   outside the limit. The tuning part reads no note-2. */
export const LIMIT_FACTS = Object.freeze(['firstRowToFirstLabelSec', 'spanShareWithRows']);
const NOTE_LIMIT = /^\s*[-*]?\s*limit\s+`?(\w+)`?\s+`?(-?[\d.]+(?:e-?\d+)?)`?\s+`?(-?[\d.]+(?:e-?\d+)?)`?\s*$/;
export function readLimits(text) {
  const limits = {};
  const bad = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = NOTE_LIMIT.exec(line);
    if (!m) continue;
    const [lo, hi] = [Number(m[2]), Number(m[3])];
    if (!LIMIT_FACTS.includes(m[1])) bad.push(`note-2 gives a limit for "${m[1]}", which is not a fact of the reader`);
    else if (limits[m[1]]) bad.push(`note-2 gives two limits for ${m[1]}`);
    else if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) bad.push(`the limit of ${m[1]} is not a range: ${m[2]} to ${m[3]}`);
    else limits[m[1]] = { min: lo, max: hi };
  }
  for (const k of LIMIT_FACTS) if (!limits[k]) bad.push(`note-2 gives no limit for ${k}`);
  return { limits, bad };
}
export function outsideLimits(facts, limits) {
  for (const k of LIMIT_FACTS) {
    const v = facts ? facts[k] : null;
    const { min, max } = limits[k];
    if (v == null || !Number.isFinite(v)) return `the fact ${k} is absent, and note-2 gives it a limit`;
    if (v < min || v > max) return `the fact ${k} is ${v}, outside the limit ${min} to ${max} of note-2`;
  }
  return null;
}

/* ── 1 · the GO file ────────────────────────────────────────────────────────────────────────── */
/* `noteShas` is the hash of note-1 for the tuning part, and the hashes of note-1 and note-2 (in
   this order) for the test part. */
export function checkGo(runDir, part, preSha, noteShas, read = readFileSync, exists = existsSync) {
  if (!PARTS.includes(part)) return { ok: false, reason: `the part "${part}" is not tune or test` };
  const f = join(runDir, `GO-${part}`);
  if (!exists(f)) return { ok: false, reason: `no GO file for the part ${part} (${f})` };
  const first = String(read(f, 'utf8')).split(/\r?\n/)[0].trim();
  const want = `GO ${part} ${preSha} ${[].concat(noteShas).join(' ')}`;
  if (first !== want) return { ok: false, reason: `the GO file says "${first}", not "${want}"` };
  return { ok: true, reason: null };
}

/* ── 2 · the stamp verify ───────────────────────────────────────────────────────────────────── */
export function verifyStamp(file, root = ROOT) {
  const r = spawnSync(process.execPath, [join(root, STAMP_TOOL), 'verify', '--json', file], { encoding: 'utf8', cwd: root });
  let v = null;
  try {
    v = JSON.parse(r.stdout);
  } catch {
    return { status: 'UNKNOWN', reason: `the stamp verify printed no verdict (exit ${r.status})` };
  }
  return { status: v && v.status, reason: (v && v.reason) || null, exit: r.status };
}

/* ── 3 and 4 · the names and the pairs ──────────────────────────────────────────────────────── */
export function listNames(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}
const PSG_NAME = /_PSG\.edf$/i;
/* The person of a file that is not a recording: `S`, `T1_` or `T2_`, then all the digits that follow
   and no further digit. `S2_x` is S2; `S20_x` is S20, never S2; `S02_x` is S2; `T1_10_x` is T1_10,
   never T1_1. */
const OTHER_PERSON = /^(S|T[12]_)0*(\d+)(?!\d)/i;
export function personOfOther(name) {
  const m = OTHER_PERSON.exec(basename(String(name)));
  return m ? `${m[1].toUpperCase()}${m[2]}` : null;
}
/* A Jupyter folder holds second copies of six hypnograms (Kestrel #22553). The pair step leaves
   out each file under such a folder and counts it. */
const IGNORED_DIR = /(^|\/)\.ipynb_checkpoints\//;
/* The two questions over the rows of one part. The bootstrap draws GROUPS (Kestrel #22591): the
   group of a row comes from its `id`, the base name of the recording. `T1_<n>` and `T2_<n>` are one
   group. Until 2026-12-24 the run gave the row itself to `personOfCovisleep`, which reads a name:
   each row gave no person, all rows fell into one group, and each interval was absent. */
export function scorePart(rows) {
  return {
    q1: scoreQ1(
      rows.map((r) => r.q1),
      { personOf: groupOfRow }
    ),
    q2: scoreQ2(
      rows.map((r) => r.q2),
      { personOf: groupOfRow }
    )
  };
}
export function pairByName(allNames) {
  const ignored = allNames.filter((n) => IGNORED_DIR.test(String(n)));
  const names = allNames.filter((n) => !IGNORED_DIR.test(String(n)));
  const psg = names.filter((n) => PSG_NAME.test(n));
  const byPerson = new Map();
  for (const n of names) {
    if (PSG_NAME.test(n)) continue;
    const p = personOfOther(n);
    if (p == null) continue;
    if (!byPerson.has(p)) byPerson.set(p, []);
    byPerson.get(p).push(n);
  }
  const pairs = [];
  const refused = [];
  for (const n of psg) {
    const person = personOfCovisleep(n);
    const cand = person == null ? [] : byPerson.get(person) || [];
    if (person == null) refused.push({ psg: n, reason: 'the name gives no person' });
    else if (cand.length === 0) refused.push({ psg: n, reason: 'no hypnogram file has the person of this recording' });
    else if (cand.length > 1) refused.push({ psg: n, reason: `${cand.length} files have the person of this recording: ${cand.join(', ')}` });
    else pairs.push({ psg: n, hyp: cand[0], person });
  }
  return { psg, pairs, refused, ignored: ignored.length };
}

/* ── 5 · the mark ───────────────────────────────────────────────────────────────────────────── */
export function writeMark(runDir, part, body, write = writeFileSync, exists = existsSync) {
  let f = join(runDir, `${part}.mark.json`);
  if (part === 'test' && exists(f)) return { ok: false, reason: `the mark ${f} exists: the test part has one read` };
  for (let k = 2; part === 'tune' && exists(f); k++) f = join(runDir, `${part}.mark.${k}.json`);
  write(f, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx' });
  return { ok: true, file: f };
}

/* ── the ECG realm and the road ─────────────────────────────────────────────────────────────── */
let ecgRealm = null;
/* The loader of this tool reads only a file of `HASHED`, and refuses any other (Tern #22445). */
export function readHashed(f, root = ROOT, list = HASHED) {
  if (!list.includes(f)) throw new Error(`vrtet-run: ${f} is not in HASHED, so the run does not load it`);
  return readFileSync(join(root, f), 'utf8');
}
export async function makeEcgRealm(root = ROOT, list = HASHED) {
  for (const f of ['tools/build-core.js', ECG_STAGER, ECG_WEIGHTS, ...ECG_FILES]) if (!list.includes(f)) throw new Error(`vrtet-run: ${f} is not in HASHED, so the run does not load it`);
  if (ecgRealm) return ecgRealm;
  const DexBuild = createRequire(join(root, 'tools/x.mjs'))('./build-core.js');
  const { makeStageNight } = await import(pathToFileURL(join(root, ECG_STAGER)).href);
  const noop = () => {};
  const el = () => ({ style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop }, setAttribute: noop, appendChild: noop, addEventListener: noop });
  const store = new Map();
  const sb = {
    console,
    setTimeout,
    clearTimeout,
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
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() }
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  for (const f of ECG_FILES) vm.runInContext(DexBuild.classicify(readHashed(f, root, list)), ctx, { filename: f });
  ctx.ECGDexStager = { stageNight: makeStageNight(JSON.parse(readHashed(ECG_WEIGHTS, root, list))) };
  if (!ctx.ECGDSP || typeof ctx.ECGDSP.parseECGLines !== 'function' || typeof ctx.ECGDSP.analyze !== 'function') throw new Error('vrtet-run: ECGDSP did not load');
  ecgRealm = ctx;
  return ctx;
}
export const UNIT_SCALE = Object.freeze({ uv: 1, µv: 1, μv: 1, mv: 1000, v: 1e6 });
export const INT16_MAX = 32767;
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 23);
/* The lines of a Polar Sensor Logger ECG file. A sample that is absent writes no line. */
export function* polarLines(ecg, scale) {
  yield 'Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]';
  const t0 = ecg.tsMs[0];
  for (let i = 0; i < ecg.data.length; i++) {
    const v = ecg.data[i];
    const ms = ecg.tsMs[i];
    if (!Number.isFinite(v) || !Number.isFinite(ms)) continue;
    yield `${isoOf(ms)};${BigInt(Math.round(ms * 1000)) * 1000n};${(ms - t0).toFixed(6)};${Math.round(v * scale)}`;
  }
}
export function heartbeatStages(realm, ecg, t0Ms, durSec) {
  const none = (reason, extra = {}) => ({ stages: null, reason, ...extra });
  if (!ecg) return none('no ECG');
  const scale =
    UNIT_SCALE[
      String(ecg.dim || '')
        .trim()
        .toLowerCase()
    ];
  if (scale == null) return none(`the ECG unit "${ecg.dim}" is not µV, mV or V`);
  let over = 0;
  let measured = 0;
  for (let i = 0; i < ecg.data.length; i++) {
    const v = ecg.data[i];
    if (!Number.isFinite(v)) continue;
    measured++;
    if (Math.abs(Math.round(v * scale)) > INT16_MAX) over++;
  }
  if (!measured) return none('the ECG of the span has no measured sample');
  if (over) return none(`${over} of ${measured} ECG samples are beyond ±${INT16_MAX} µV, the range of the H10 format`, { over, measured });
  const D = realm.ECGDSP;
  const rec = D.parseECGLines(polarLines(ecg, scale), { name: 'vrtet-ecg' });
  if (!rec || !rec.int16 || !rec.int16.length) return none('the shipped parser read no ECG sample');
  const lateSec = (rec.t0Ms - t0Ms) / 1000;
  if (!(Math.abs(lateSec) < 1)) return none(`the first ECG sample is ${lateSec.toFixed(3)} s from the start of the span, so the grid of the node does not start at the first label`, { lateSec });
  const r = D.analyze(rec);
  const st = (r && r.stages) || [];
  if (!st.length) return none(`the node gave no stage: ${(r && r.stagesReason) || 'no reason given'}`, { fsParsed: rec.fs });
  const nEp = Math.floor(durSec / 300);
  const stages = st.filter((s) => Number.isFinite(s.tMin) && s.tMin % 5 === 0 && s.tMin / 5 < nEp).map((s) => ({ tMin: s.tMin, stage: s.stage }));
  if (!stages.length) return none(`the node gave ${st.length} stages, and none of them lies on the grid of the ${nEp} label epochs`, { fsParsed: rec.fs, lateSec, nodeStages: st.length });
  return { stages, reason: null, fsStated: ecg.fs, fsParsed: rec.fs, lateSec, nodeStages: st.length };
}

/* ── 6 · one recording ──────────────────────────────────────────────────────────────────────── */
export function scoreRecording(voteRealm, ecgCtx, rec, vote = voteNight) {
  const id = rec.name;
  if (rec.refused) return { q1: { id, refused: rec.refused, table: null, cause: null }, q2: { id, refused: rec.refused }, road: null };
  const v1 = vote(voteRealm, rec.input);
  const q1 = { id, refused: v1.refused, table: v1.refused ? null : tableOf(v1.rows, rec.reference), cause: v1.cause || null, rate: v1.rate ?? null };
  /* The road has its own catch: an error in the road keeps question 1 and gives question 2 the
     reason (Tern #22445, item 1). A road with no stage gives question 2 its reason too. */
  let road;
  try {
    road = ecgCtx ? heartbeatStages(ecgCtx, rec.ecg, rec.input.t0Ms, rec.input.durSec) : { stages: null, reason: rec.ecgReason || 'no ECG' };
  } catch (e) {
    road = { stages: null, reason: `the ECG road threw: ${(e && e.message) || e}` };
  }
  let q2 = { id, refused: v1.refused || (road.stages ? null : road.reason), rate: null, stageKappa: null, wakeShare: wakeShare(rec.reference) };
  /* The second vote and the stage kappa belong to question 2, so they have their own catch: an
     error here keeps question 1 (Tern #22490). */
  if (!v1.refused && road.stages) {
    try {
      const v2 = vote(voteRealm, { ...rec.input, stages: road.stages });
      q2 = { ...q2, refused: v2.refused || null, rate: v2.rate ?? null, stageKappa: stageKappa(road.stages, rec.reference).kappa };
    } catch (e) {
      q2 = { ...q2, refused: `question 2 threw: ${(e && e.message) || e}`, rate: null, stageKappa: null };
    }
  }
  return { q1, q2, road };
}

/* ── one run ────────────────────────────────────────────────────────────────────────────────── */
const rowOut = (r) => ({
  q1: r.q1,
  q2: r.q2,
  road: r.road && { epochs: r.road.stages ? r.road.stages.length : null, reason: r.road.reason, fsParsed: r.road.fsParsed ?? null, lateSec: r.road.lateSec ?? null },
  facts: r.facts ?? null
});
export async function run(
  part,
  {
    archive,
    runDir,
    note = null,
    note2 = null,
    ecgLabel = null,
    preStatement = PRE_STATEMENT,
    preShaPin = PRE_STATEMENT_SHA256,
    verify = verifyStamp,
    readFile = readFileSync,
    log = console.log,
    ecgCtx = undefined,
    hashes = null
  } = {}
) {
  const stop = (step, reason) => {
    log(`STOP at ${step}: ${reason}`);
    return { stopped: step, reason };
  };
  if (!runDir || !archive || !note) return stop('arguments', '--archive, --run and --note are required');
  if (!existsSync(preStatement)) return stop('pre-statement', `no file at ${preStatement}`);
  const preSha = sha256(readFileSync(preStatement));
  if (preSha !== preShaPin) return stop('pre-statement', `${preStatement} has SHA-256 ${preSha}, not the pinned ${preShaPin}`);
  if (!existsSync(note)) return stop('note-1', `no file at ${note}`);
  const noteBuf = readFileSync(note);
  const noteSha = sha256(noteBuf);
  let note2Sha = null;
  let note2Buf = null;
  if (part === 'test') {
    if (!note2) return stop('note-2', '--note2 is required for the test part: note-2 gives the limits');
    if (!existsSync(note2)) return stop('note-2', `no file at ${note2}`);
    note2Buf = readFileSync(note2);
    note2Sha = sha256(note2Buf);
  }
  const go = checkGo(runDir, part, preSha, part === 'test' ? [noteSha, note2Sha] : noteSha);
  if (!go.ok) return stop('GO', go.reason);
  for (const [what, file] of [['pre-statement', preStatement], ['note-1', note], ...(part === 'test' ? [['note-2', note2]] : [])]) {
    const st = verify(file);
    if (!st || st.status !== 'PASS') return stop('stamp', `the stamp verify of the ${what} gave ${st && st.status}${st && st.reason ? `: ${st.reason}` : ''}`);
  }
  const noteRead = readNote(noteBuf.toString('utf8'));
  const actual = hashes || hashesOf(HASHED);
  const bad = compareHashes(noteRead, actual);
  if (bad.length) return stop('hashes', bad.join('; '));
  if (!ecgLabel) return stop('label', 'no --ecg-label: question 2 needs the ECG, and note-1 gives its label');
  if (noteRead.label !== ecgLabel) return stop('label', `--ecg-label is "${ecgLabel}", and note-1 gives ${noteRead.label == null ? 'no label' : `"${noteRead.label}"`}`);
  let limits = null;
  if (part === 'test') {
    const lr = readLimits(note2Buf.toString('utf8'));
    if (lr.bad.length) return stop('limits', lr.bad.join('; '));
    limits = lr.limits;
  }
  const names = listNames(archive);
  const pairing = pairByName(names);
  const split = splitCovisleep(pairing.psg);
  if (split.refused) return stop('split', split.refused);
  const inPart = new Set(part === 'tune' ? split.tuning : split.test);
  const pairs = pairing.pairs.filter((p) => inPart.has(basename(p.psg)));
  const refusedPairs = pairing.refused.filter((p) => inPart.has(basename(p.psg)));
  let voteRealm;
  let ctx;
  try {
    voteRealm = makeRealm();
    ctx = ecgCtx === undefined ? await makeEcgRealm() : typeof ecgCtx === 'function' ? await ecgCtx() : ecgCtx;
  } catch (e) {
    return stop('realm', `a realm did not load: ${(e && e.message) || e}`);
  }
  log(`part ${part}: ${inPart.size} recordings, ${pairs.length} pairs, ${refusedPairs.length} refused before any open`);
  log(`  ignored ${pairing.ignored} files under .ipynb_checkpoints`);
  log(`  groups ${(part === 'tune' ? split.tuningGroups : split.testGroups).length} (S<n>, and T1_<n> with T2_<n>)`);
  log(`  sha256 pre-statement ${preSha}`);
  log(`  sha256 note-1 ${noteSha}`);
  if (note2Sha) log(`  sha256 note-2 ${note2Sha}`);
  if (limits) for (const k of LIMIT_FACTS) log(`  limit ${k} ${limits[k].min} ${limits[k].max}`);
  for (const t of HASHED) log(`  sha256 ${t} ${actual[t]}`);
  for (const r of refusedPairs) log(`  refused ${r.psg}: ${r.reason}`);
  log(`DualSleep: ${DUALSLEEP.status} — ${DUALSLEEP.reason}`);
  const mark = writeMark(runDir, part, {
    part,
    at: new Date().toISOString(),
    preStatementSha256: preSha,
    note1Sha256: noteSha,
    note2Sha256: note2Sha,
    limits,
    stamp: 'PASS',
    ecgLabel,
    hashes: actual,
    pairs,
    refusedPairs,
    ignoredFiles: pairing.ignored
  });
  if (!mark.ok) return stop('mark', mark.reason);
  log(`mark ${mark.file}`);
  const rowsFile = mark.file.replace(/\.mark(\.\d+)?\.json$/, '.rows$1.jsonl');
  writeFileSync(rowsFile, '', { flag: 'wx' });
  const keep = (r) => appendFileSync(rowsFile, `${JSON.stringify(rowOut(r))}\n`);
  const rows = [];
  for (const r of refusedPairs) {
    const row = { q1: { id: basename(r.psg), refused: r.reason, table: null }, q2: { id: basename(r.psg), refused: r.reason }, road: null };
    rows.push(row);
    keep(row);
  }
  let readCount = 0;
  for (const p of pairs) {
    const id = basename(p.psg);
    let s;
    try {
      const rec = readCovisleepRecording(id, readFile(join(archive, p.psg)), readFile(join(archive, p.hyp)), { ecgLabel });
      rec.name = id;
      if (!rec.refused) readCount++;
      const f = rec.facts || {};
      log(
        `  ${id} ← ${p.hyp}: ${rec.refused ? `refused: ${rec.refused}` : `clock ${f.clock}, start from ${f.startFrom}, empty slots ${f.emptySlots}, slots with no row ${f.holeSlots}, EDF start offset ${f.edfStartOffsetSec} s, first row to first label ${f.firstRowToFirstLabelSec} s, span share with rows ${f.spanShareWithRows}`}`
      );
      log(`    otherTexts ${JSON.stringify(f.otherTexts || {})}`);
      const out = limits && !rec.refused ? outsideLimits(rec.facts, limits) : null;
      if (out) {
        rec.refused = out;
        log(`    refused: ${out}`);
      }
      s = scoreRecording(voteRealm, ctx, rec);
      s.facts = rec.facts || null;
      log(
        `    vote ${s.q1.refused ? `refused: ${s.q1.refused}` : `rate ${s.q1.rate}`} · stage ${s.road ? (s.road.stages ? `${s.road.stages.length} epochs, kappa ${s.q2.stageKappa}` : `none: ${s.road.reason}`) : 'none'}`
      );
    } catch (e) {
      const why = `the read threw: ${(e && e.message) || e}`;
      s = { q1: { id, refused: why, table: null, cause: null }, q2: { id, refused: why }, road: null };
      log(`  ${id}: refused: ${why}`);
    }
    rows.push(s);
    keep(s);
  }
  /* Tern #22714: a run that read no recording could not look, and it exits 2, never 0. */
  log(`read ${readCount} of ${rows.length} recordings${readCount === 0 ? ': the run could not look (exit 2)' : ''}`);
  const { q1, q2 } = scorePart(rows);
  log(`question 1 (${part}): ${q1.result}${part === 'tune' ? ' — the tuning part enters no gate' : ''}`);
  log(`question 2 (${part}): ${q2.result}, ${q2.n} of ${q2.eligible} recordings`);
  let verdict = null;
  if (part === 'test') {
    const head = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    const commit = head.status === 0 ? head.stdout.trim() : null;
    verdict = verdictObject(q1, { commit, commitReason: commit ? null : 'git gave no HEAD', at: new Date().toISOString() });
    writeFileSync(join(runDir, 'test.verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`, { flag: 'wx' });
    log(JSON.stringify(verdict));
  }
  return { stopped: null, part, mark: mark.file, rowsFile, rows, readCount, q1, q2, verdict, dualsleep: DUALSLEEP };
}

/* A stop, or a run that read no recording, could not look: exit 2. Else 0. */
export const exitCodeOf = (out) => (out.stopped || out.readCount === 0 ? 2 : 0);

/* ── selftest: made-up files only ───────────────────────────────────────────────────────────── */
/* A made-up ECG in µV: a beat of 1 mV each second or so, with a slow and a fast change of the rate. */
export function madeUpEcg(i, fs) {
  const t = i / fs;
  const rr = 1 + 0.05 * Math.sin((2 * Math.PI * t) / 4) + 0.1 * Math.sin((2 * Math.PI * t) / 1800);
  const ph = (t % rr) - 0.3;
  return 1000 * Math.exp(-(ph * ph) / (2 * 0.012 * 0.012)) + 200 * Math.exp(-((ph - 0.25) ** 2) / (2 * 0.04 ** 2));
}
export async function selftest() {
  const res = [];
  const ok = (name, cond, detail = '') => res.push({ name, ok: !!cond, detail });
  const tmp = mkdtempSync(join(tmpdir(), 'vrtet-run-'));
  try {
    /* pairs by name */
    const pr = pairByName([
      'edfs/S2_PSG.edf',
      'hyp/S2_hypnogram.edf',
      'edfs/S20_PSG.edf',
      'hyp/S20_hypnogram.edf',
      'edfs/T1_3_PSG.edf',
      'edfs/T1_4_PSG.edf',
      'hyp/T1_4_a.edf',
      'hyp/T1_4_b.edf',
      'edfs/T2_7_PSG.edf',
      'hyp/T2_07_hyp.edf',
      'README.md'
    ]);
    ok(
      'pair · S2 pairs with its own file and not with the file of S20',
      pr.pairs.find((p) => p.person === 'S2')?.hyp === 'hyp/S2_hypnogram.edf' && pr.pairs.find((p) => p.person === 'S20')?.hyp === 'hyp/S20_hypnogram.edf',
      JSON.stringify(pr.pairs)
    );
    ok('pair · a recording with no hypnogram is refused', /no hypnogram/.test(pr.refused.find((r) => r.psg === 'edfs/T1_3_PSG.edf')?.reason || ''));
    ok('pair · a recording with two candidate files is refused and names both', /2 files .*T1_4_a.*T1_4_b/.test(pr.refused.find((r) => r.psg === 'edfs/T1_4_PSG.edf')?.reason || ''));
    ok('pair · T2_07 is the person T2_7', pr.pairs.find((p) => p.person === 'T2_7')?.hyp === 'hyp/T2_07_hyp.edf');
    ok('pair · a name with no person stays out', pr.pairs.length === 3 && pr.refused.length === 2 && pr.ignored === 0, `${pr.pairs.length}/${pr.refused.length}`);
    /* the real name forms: 31 + 31 + 31 recordings, 93 hypnograms, and 6 second copies */
    const realPsg = covisleepNames('edfs/');
    const hypOf = (n) => n.replace('edfs/', 'cleaned_csv/').replace('_PSG.edf', '_Hypnogramme.csv');
    const copies = [1, 2, 3, 10, 20, 31].map((k) => `cleaned_csv/.ipynb_checkpoints/S${k}_Hypnogramme-checkpoint.csv`);
    const realPair = pairByName(['edfs/', 'cleaned_csv/', ...realPsg, ...realPsg.map(hypOf), ...copies]);
    ok('pair · the real forms give 93 pairs and no refusal', realPair.pairs.length === 93 && realPair.refused.length === 0, `${realPair.pairs.length}/${JSON.stringify(realPair.refused.slice(0, 2))}`);
    ok('pair · the 6 second copies are ignored and counted', realPair.ignored === 6 && !realPair.pairs.some((p) => /ipynb/.test(p.hyp)), String(realPair.ignored));
    ok(
      'pair · each recording takes its own hypnogram (T1_1 never T1_10)',
      realPair.pairs.every((p) => p.hyp === hypOf(p.psg)) && realPair.pairs.find((p) => p.person === 'T1_1')?.hyp === 'cleaned_csv/T1_1_Hypnogramme.csv'
    );
    const realSplit = splitCovisleep(realPair.psg);
    ok('split · the real forms give 19 and 74', !realSplit.refused && realSplit.tuning.length === 19 && realSplit.test.length === 74, realSplit.refused || '');
    const withCopy = pairByName([...realPsg, ...realPsg.map(hypOf), 'cleaned_csv/S2_Hypnogramme-checkpoint.csv']);
    /* the bootstrap draws groups: four made-up rows in three groups, one of them a T pair */
    const tab = (a, b, c, d) => ({ a, b, c, d, abstained: 0, abstainedWake: 0, abstainedSleep: 0, noReference: 0, noVote: 0 });
    const madeRows = [
      ['S1_PSG.edf', tab(30, 5, 4, 60)],
      ['S2_PSG.edf', tab(20, 10, 8, 70)],
      ['T1_3_PSG.edf', tab(25, 6, 9, 50)],
      ['T2_3_PSG.edf', tab(15, 12, 3, 80)]
    ].map(([id, table]) => ({ q1: { id, refused: null, table, cause: null }, q2: { id, refused: 'made-up' } }));
    const partRes = scorePart(madeRows);
    ok('score · the interval of question 1 draws 3 groups and is present', partRes.q1.lo != null && partRes.q1.hi != null, JSON.stringify({ lo: partRes.q1.lo, hi: partRes.q1.hi }));
    ok('pair · a second copy outside the Jupyter folder still refuses its recording', /2 files/.test(withCopy.refused.find((r) => r.psg === 'edfs/S2_PSG.edf')?.reason || ''));

    /* GO */
    const runDir = join(tmp, 'run');
    mkdirSync(runDir);
    ok('GO · no GO file stops', !checkGo(runDir, 'tune', 'abc', 'n1').ok);
    writeFileSync(join(runDir, 'GO-tune'), 'GO tune abc n1\n');
    ok('GO · the GO of tune opens tune', checkGo(runDir, 'tune', 'abc', 'n1').ok);
    ok('GO · the GO of tune does not open test', !checkGo(runDir, 'test', 'abc', 'n1').ok);
    ok('GO · a GO for another pre-statement stops', /not "GO tune def n1"/.test(checkGo(runDir, 'tune', 'def', 'n1').reason || ''));
    ok('GO · a GO for another note-1 stops', /not "GO tune abc n2"/.test(checkGo(runDir, 'tune', 'abc', 'n2').reason || ''));
    ok('GO · a part that is not tune or test stops', !checkGo(runDir, 'all', 'abc', 'n1').ok);

    /* note-1 */
    const h = 'a'.repeat(64);
    const nr = readNote(`- sha256 \`a.js\` \`${h}\`\n- ecg-label: \`ECG Fp1\`\n`);
    ok('note · a hash line and the label are read', nr.hashes['a.js'] === h && nr.label === 'ECG Fp1', JSON.stringify(nr));
    ok('note · a file that note-1 does not name stops', /b\.js: note-1 gives no hash/.test(compareHashes(nr, { 'a.js': h, 'b.js': h }).join(';')));
    ok('note · a file whose hash differs stops', /a\.js: note-1 gives aaaaaaaaaaaa…/.test(compareHashes(nr, { 'a.js': 'b'.repeat(64) }).join(';')));
    ok('note · two hashes for one file stop', /two hashes/.test(compareHashes(readNote(`sha256 a.js ${h}\nsha256 a.js ${'c'.repeat(64)}`), {}).join(';')));

    /* note-2 */
    const lim = readLimits('- limit `firstRowToFirstLabelSec` `0` `60`\n- limit spanShareWithRows 0.9 1\n');
    ok('note-2 · the two limits are read', lim.bad.length === 0 && lim.limits.firstRowToFirstLabelSec.max === 60 && lim.limits.spanShareWithRows.min === 0.9, JSON.stringify(lim));
    ok('note-2 · an absent limit is named', /no limit for spanShareWithRows/.test(readLimits('limit firstRowToFirstLabelSec 0 60').bad.join(';')));
    ok('note-2 · a range with min above max stops', /not a range/.test(readLimits('limit firstRowToFirstLabelSec 9 1\nlimit spanShareWithRows 0 1').bad.join(';')));
    ok('note-2 · a limit for a fact that the reader does not give stops', /"emptySlots"/.test(readLimits('limit emptySlots 0 1').bad.join(';')));
    ok('note-2 · a fact inside both limits passes', outsideLimits({ firstRowToFirstLabelSec: 30, spanShareWithRows: 0.95 }, lim.limits) === null);
    ok(
      'note-2 · a fact outside its limit refuses, with the fact',
      /firstRowToFirstLabelSec is 61, outside the limit 0 to 60/.test(outsideLimits({ firstRowToFirstLabelSec: 61, spanShareWithRows: 1 }, lim.limits) || '')
    );
    ok('note-2 · a null fact refuses', /spanShareWithRows is absent/.test(outsideLimits({ firstRowToFirstLabelSec: 0, spanShareWithRows: null }, lim.limits) || ''));
    ok(
      'GO · the GO of test needs the hash of note-2',
      (writeFileSync(join(runDir, 'GO-test'), 'GO test abc n1 n2\n'), checkGo(runDir, 'test', 'abc', ['n1', 'n2']).ok && !checkGo(runDir, 'test', 'abc', 'n1').ok)
    );

    /* HASHED is the closure (Tern #22445, item 2) */
    const clo = importClosure([...TOOLS, ...VM_LOADED]);
    ok(
      'hashed · each file of the import closure is in HASHED',
      clo.files.every((f) => HASHED.includes(f)),
      clo.files.filter((f) => !HASHED.includes(f)).join(', ')
    );
    ok(
      'hashed · each file of HASHED is in the closure or is loaded by a vm',
      HASHED.every((f) => clo.files.includes(f)),
      HASHED.filter((f) => !clo.files.includes(f)).join(', ')
    );
    ok(
      'hashed · the walk finds the files that Tern #22445 names',
      [
        'cpapdex-edf.js',
        'tools/seqnet-infer.mjs',
        'tools/af-screen-rhythm-study.mjs',
        'tools/ecg-physionet-differential.mjs',
        'tools/verdict-emit.mjs',
        'tools/verdict-exit.mjs',
        'tools/pre-statement-stamp.mjs'
      ].every((f) => clo.files.includes(f))
    );
    const planted = importClosure(['tools/vrtet-run.mjs'], ROOT, (f) => readFileSync(join(ROOT, f), 'utf8') + (f === 'tools/vrtet-run.mjs' ? "\nimport './build.mjs';\n" : ''));
    ok('hashed · a planted import is found, and is not in HASHED', planted.files.includes('tools/build.mjs') && !HASHED.includes('tools/build.mjs'), planted.missing.join(', '));
    const sites = vmSitesOf(clo.files);
    ok(
      'hashed · each vm load of the closure is a declared site',
      JSON.stringify(Object.fromEntries(Object.entries(sites).map(([f, v]) => [f, v.count]))) === JSON.stringify(Object.fromEntries(Object.entries(VM_SITES).sort())),
      JSON.stringify(sites)
    );
    const base = new Set(HASHED.map((f) => basename(f)));
    ok(
      'hashed · each file name beside a vm load is in HASHED',
      Object.values(sites).every((v) => v.names.every((n) => base.has(basename(n)))),
      JSON.stringify(Object.values(sites).flatMap((v) => v.names.filter((n) => !base.has(basename(n)))))
    );
    const plantSite = vmSitesOf(['tools/vrtet-reader.mjs'], ROOT, (f) => `${readFileSync(join(ROOT, f), 'utf8')}\nvm.run${'InContext'}(readFileSync('ecgdex-render.js', 'utf8'), ctx);\n`);
    ok(
      'hashed · a planted vm load is counted, and its file is not in HASHED',
      plantSite['tools/vrtet-reader.mjs'].count === 2 && plantSite['tools/vrtet-reader.mjs'].names.includes('ecgdex-render.js') && !base.has('ecgdex-render.js')
    );
    let refusedLoad = null;
    try {
      readHashed('ecgdex-render.js');
    } catch (e) {
      refusedLoad = e.message;
    }
    ok('hashed · the loader refuses a file outside HASHED', /not in HASHED/.test(refusedLoad || ''), refusedLoad);
    let refusedRealm = null;
    try {
      await makeEcgRealm(
        ROOT,
        HASHED.filter((f) => f !== 'ecgdex-morph.js')
      );
    } catch (e) {
      refusedRealm = e.message;
    }
    ok('hashed · the ECG realm refuses a list without one of its files', /ecgdex-morph\.js is not in HASHED/.test(refusedRealm || ''), refusedRealm);

    /* the mark */
    const m1 = writeMark(runDir, 'test', { a: 1 });
    const m2 = writeMark(runDir, 'test', { a: 2 });
    ok('mark · the test part has one mark, and a second read stops', m1.ok && !m2.ok && /one read/.test(m2.reason));
    const t1 = writeMark(runDir, 'tune', {});
    const t2 = writeMark(runDir, 'tune', {});
    ok('mark · a second tuning run takes the next number', t1.ok && t2.ok && /tune\.mark\.2\.json$/.test(t2.file));
    rmSync(runDir, { recursive: true });

    /* a made-up archive of 93 names: real files only for the parts that a leg opens */
    const arch = join(tmp, 'arch');
    mkdirSync(join(arch, 'edfs'), { recursive: true });
    mkdirSync(join(arch, 'cleaned_csv'), { recursive: true });
    const names = [];
    names.push(...covisleepNames(''));
    const split = splitCovisleep(names);
    ok('split · the made-up archive gives 19 tuning and 74 test names', !split.refused && split.tuning.length === 19 && split.test.length === 74);
    const wake = [0, 1, 2, 10, 11, 20, 21];
    const night = madeUpNight({ hours: 2, wakeEpochs: wake, strongEpochs: wake, seed: 3 });
    const labels = labelsFor(2, wake);
    const psgBuf = psgFrom(night, { leadSec: 600, ecg: true, ecgFs: 128, ecgDim: 'uV', ecgRange: 5000, ecgValues: madeUpEcg });
    const hypBuf = hypFrom(labels, '22.40.00');
    const tuneOne = split.tuning[0];
    /* One test recording has bytes too: its first label is 600 s after its first row, beyond the
       made-up limit of 60 s, so the limit of note-2 refuses it. */
    const testOne = [...split.test].sort().at(-1);
    const real = (n) => n === tuneOne || n === testOne;
    for (const n of names) {
      writeFileSync(join(arch, 'edfs', n), real(n) ? psgBuf : '');
      if (n !== split.tuning[1]) writeFileSync(join(arch, 'cleaned_csv', n.replace('_PSG.edf', '_Hypnogramme.csv')), real(n) ? hypBuf : '');
    }
    const preStatement = join(tmp, 'pre.md');
    writeFileSync(preStatement, 'a made-up pre-statement\n');
    const preSha = sha256(readFileSync(preStatement));
    const actual = hashesOf(HASHED);
    const note = join(tmp, 'note-1.md');
    writeFileSync(note, `# made-up note-1\n\n${HASHED.map((f) => `- sha256 \`${f}\` \`${actual[f]}\``).join('\n')}\n- ecg-label: ECG\n`);
    const noteSha = sha256(readFileSync(note));
    const note2 = join(tmp, 'note-2.md');
    writeFileSync(note2, '# made-up note-2\n\n- limit firstRowToFirstLabelSec 0 60\n- limit spanShareWithRows 0.9 1\n');
    const note2Sha = sha256(readFileSync(note2));
    const runB = join(tmp, 'runB');
    mkdirSync(runB);
    const opened = [];
    const spyRead = (f) => {
      opened.push({ f: basename(f), markThere: existsSync(join(runB, 'tune.mark.json')) || existsSync(join(runB, 'test.mark.json')) });
      return readFileSync(f);
    };
    const quiet = [];
    const log = (s) => quiet.push(s);
    const verified = [];
    const pass = (f) => {
      verified.push(basename(f));
      return { status: 'PASS' };
    };
    const base0 = { archive: arch, runDir: runB, note, note2, preStatement, preShaPin: preSha, verify: pass, readFile: spyRead, log, ecgLabel: 'ECG', ecgCtx: null };
    const noMarkTest = () => !existsSync(join(runB, 'test.mark.json'));
    const noMark = () => !existsSync(join(runB, 'tune.mark.json')) && !existsSync(join(runB, 'test.mark.json'));
    const r0 = await run('tune', base0);
    ok('order · no GO: the run stops before the stamp verify and before any open', r0.stopped === 'GO' && verified.length === 0 && opened.length === 0);
    writeFileSync(join(runB, 'GO-tune'), `GO tune ${preSha}\n`);
    const r0b = await run('tune', base0);
    ok('order · a GO line without the hash of note-1 stops', r0b.stopped === 'GO' && verified.length === 0);
    writeFileSync(join(runB, 'GO-tune'), `GO tune ${preSha} ${noteSha}\n`);
    const rp = await run('tune', { ...base0, preShaPin: 'f'.repeat(64) });
    ok('order · a pre-statement without the pinned hash stops before the GO', rp.stopped === 'pre-statement' && verified.length === 0 && opened.length === 0);
    ok('pin · the pinned hash is the hash of the stamped copy (Tern #22423)', PRE_STATEMENT_SHA256 === '4e5c918f62fc0dc2c1d44b8a9ac04738788cf03913a76223e6afd2ba01a1d0bc');
    const r1 = await run('tune', { ...base0, verify: (f) => (f === note ? { status: 'UNKNOWN', reason: 'a .tsr that does not parse' } : pass(f)) });
    ok(
      'order · a stamp verify of note-1 that is not PASS stops the run, and no file opens and no mark is written',
      r1.stopped === 'stamp' && /of the note-1 gave UNKNOWN/.test(r1.reason) && opened.length === 0 && noMark(),
      r1.reason
    );
    const r1b = await run('tune', { ...base0, verify: () => ({ status: 'FAIL' }) });
    ok('order · a stamp verify of the pre-statement that is not PASS stops the run', r1b.stopped === 'stamp' && /pre-statement gave FAIL/.test(r1b.reason));
    verified.length = 0;
    const rh = await run('tune', { ...base0, hashes: { ...actual, 'ecgdex-dsp.js': '0'.repeat(64) } });
    ok(
      'order · a file whose hash is not the hash of note-1 stops before the mark',
      rh.stopped === 'hashes' && /ecgdex-dsp\.js: note-1 gives/.test(rh.reason) && verified.join() === 'pre.md,note-1.md' && opened.length === 0 && noMark(),
      rh.reason
    );
    const rl = await run('tune', { ...base0, ecgLabel: null });
    ok('order · no --ecg-label stops before the mark', rl.stopped === 'label' && /no --ecg-label/.test(rl.reason) && opened.length === 0 && noMark());
    const rl2 = await run('tune', { ...base0, ecgLabel: 'EKG' });
    ok('order · a label that is not the label of note-1 stops before the mark', rl2.stopped === 'label' && /"ECG"/.test(rl2.reason) && noMark());
    const rr = await run('tune', {
      ...base0,
      ecgCtx: () => {
        throw new Error('made-up load error');
      }
    });
    ok('order · a realm that does not load stops before the mark', rr.stopped === 'realm' && /made-up load error/.test(rr.reason) && opened.length === 0 && noMark());
    const r2 = await run('test', base0);
    ok('order · the GO of tune does not run the test part', r2.stopped === 'GO' && opened.length === 0);

    /* the road, on the one made-up recording that opens */
    const ctx = await makeEcgRealm();
    const lines = [];
    const r3 = await run('tune', { ...base0, log: (s) => lines.push(s), ecgCtx: ctx });
    ok('run · the tuning run ends and scores', r3.stopped === null && r3.rows.length === 19, `${r3.stopped} ${r3.reason || ''} ${r3.rows && r3.rows.length}`);
    ok('order · the mark is on disk before the first hypnogram opens', opened.length > 0 && opened.every((o) => o.markThere), JSON.stringify(opened.slice(0, 2)));
    ok(
      'order · only files of the tuning part open',
      opened.every((o) => split.tuning.some((n) => o.f === n || o.f === n.replace('_PSG.edf', '_Hypnogramme.csv')))
    );
    ok(
      'pair · the tuning recording with no hypnogram is refused before any open, and counted',
      r3.rows.some((r) => r.q1.id === split.tuning[1] && /no hypnogram/.test(r.q1.refused || '')) && !opened.some((o) => o.f === split.tuning[1])
    );
    ok('print · otherTexts is printed for each recording that opens', lines.filter((l) => /^\s+otherTexts /.test(l)).length === 18, String(lines.filter((l) => /otherTexts/.test(l)).length));
    ok(
      'print · the hash of each file in HASHED is printed, and the mark holds them',
      HASHED.every((t) => lines.some((l) => l.includes(`sha256 ${t} ${actual[t]}`))) && JSON.parse(readFileSync(r3.mark, 'utf8')).hashes['ecgdex-dsp.js'] === actual['ecgdex-dsp.js']
    );
    ok('exit · a run that read a recording exits 0', r3.readCount === 1 && exitCodeOf(r3) === 0 && lines.some((l) => l === 'read 1 of 19 recordings'), String(r3.readCount));
    /* Tern #22714: the real run of 2026-12-24 read 0 of 19 and exited 0. Each hypnogram here is empty. */
    const archNone = join(tmp, 'arch-none');
    mkdirSync(join(archNone, 'edfs'), { recursive: true });
    mkdirSync(join(archNone, 'cleaned_csv'), { recursive: true });
    for (const n of names) {
      writeFileSync(join(archNone, 'edfs', n), real(n) ? psgBuf : '');
      writeFileSync(join(archNone, 'cleaned_csv', n.replace('_PSG.edf', '_Hypnogramme.csv')), '');
    }
    const runNone = join(tmp, 'run-none');
    mkdirSync(runNone, { recursive: true });
    writeFileSync(join(runNone, 'GO-tune'), `GO tune ${preSha} ${noteSha}\n`);
    const noneLines = [];
    const rNone = await run('tune', { ...base0, archive: archNone, runDir: runNone, log: (s) => noneLines.push(s), ecgCtx: ctx });
    ok(
      'exit · a run that read no recording could not look, and exits 2',
      rNone.stopped === null && rNone.readCount === 0 && exitCodeOf(rNone) === 2 && noneLines.some((l) => /^read 0 of 19 recordings: the run could not look/.test(l)),
      `${rNone.stopped} ${rNone.readCount}`
    );
    ok('exit · a stop exits 2', exitCodeOf({ stopped: 'GO' }) === 2);
    const rowLines = readFileSync(r3.rowsFile, 'utf8').trim().split('\n');
    ok('rows · each row of the tuning run is on disk', rowLines.length === 19 && rowLines.some((l) => JSON.parse(l).road?.epochs === 24), `${rowLines.length}`);
    ok(
      'DualSleep · NOT_RUN, with its reason, and no file of it opens',
      r3.dualsleep.status === 'NOT_RUN' && lines.some((l) => /^DualSleep: NOT_RUN/.test(l)) && !opened.some((o) => /PSG_\d+\.csv$/i.test(o.f))
    );
    const one = r3.rows.find((r) => r.q1.id === tuneOne);
    ok(
      'road · the made-up ECG gives a stage for each of the 24 epochs of the span',
      one?.road?.stages?.length === 24,
      JSON.stringify(one?.road && { n: one.road.stages && one.road.stages.length, why: one.road.reason })
    );
    ok(
      'road · the grid of the stages is the grid of the labels: 0, 5, … 115 min',
      one?.road?.stages?.every((s, i) => s.tMin === i * 5)
    );
    ok('road · the first ECG sample is at the start of the span (the lead of 10 min is cut)', one?.road && Math.abs(one.road.lateSec) < 1 / 128 + 1e-9, String(one?.road?.lateSec));
    ok('road · the rate of the parser is the rate of the file', one?.road && Math.abs(one.road.fsParsed - 128) < 0.01, String(one?.road?.fsParsed));
    ok(
      'road · question 2 gets a rate and a stage kappa from the road',
      one && one.q2.refused == null && Number.isFinite(one.q2.rate) && (one.q2.stageKappa == null || Number.isFinite(one.q2.stageKappa)),
      JSON.stringify(one?.q2)
    );
    const r4 = await run('tune', { ...base0, readFile: (f) => readFileSync(f), log: () => {} });
    ok('mark · a second tuning run writes a second mark and its own rows', r4.stopped === null && existsSync(join(runB, 'tune.mark.2.json')) && /tune\.rows\.2\.jsonl$/.test(r4.rowsFile));
    ok('verdict · the tuning part writes no verdict', r3.verdict === null && r4.verdict === null && !existsSync(join(runB, 'test.verdict.json')));
    writeFileSync(join(runB, 'GO-test'), `GO test ${preSha} ${noteSha}\n`);
    const rg = await run('test', { ...base0, log: () => {} });
    ok('order · a GO of test without the hash of note-2 stops', rg.stopped === 'GO' && noMarkTest());
    writeFileSync(join(runB, 'GO-test'), `GO test ${preSha} ${noteSha} ${note2Sha}\n`);
    const rn = await run('test', { ...base0, note2: null, log: () => {} });
    ok('order · a test run without --note2 stops before the GO', rn.stopped === 'note-2' && noMarkTest());
    const rs = await run('test', { ...base0, verify: (f) => (f === note2 ? { status: 'FAIL' } : { status: 'PASS' }), log: () => {} });
    ok('order · a stamp verify of note-2 that is not PASS stops the run', rs.stopped === 'stamp' && /note-2 gave FAIL/.test(rs.reason) && noMarkTest());
    const note2b = join(tmp, 'note-2b.md');
    writeFileSync(note2b, '- limit firstRowToFirstLabelSec 0 60\n');
    writeFileSync(join(runB, 'GO-test'), `GO test ${preSha} ${noteSha} ${sha256(readFileSync(note2b))}\n`);
    const rlim = await run('test', { ...base0, note2: note2b, log: () => {} });
    ok('order · a note-2 without a limit stops before the mark', rlim.stopped === 'limits' && /no limit for spanShareWithRows/.test(rlim.reason) && noMarkTest(), rlim.reason);
    writeFileSync(join(runB, 'GO-test'), `GO test ${preSha} ${noteSha} ${note2Sha}\n`);
    let reads = 0;
    const failFifth = (f) => {
      reads++;
      if (reads === 5) throw new Error('made-up read error');
      return readFileSync(f);
    };
    const lines5 = [];
    const r5 = await run('test', { ...base0, readFile: failFifth, log: (l) => lines5.push(l) });
    const vd = r5.verdict;
    ok(
      'note-2 · the test run prints both limits, and its mark holds note-2 and the limits',
      lines5.includes('  limit spanShareWithRows 0.9 1') &&
        JSON.parse(readFileSync(r5.mark, 'utf8')).note2Sha256 === note2Sha &&
        JSON.parse(readFileSync(r5.mark, 'utf8')).limits.firstRowToFirstLabelSec.max === 60
    );
    const t1row = r5.rows.find((r) => r.q1.id === testOne);
    ok(
      'note-2 · the test part refuses a recording outside a limit, with the fact',
      /firstRowToFirstLabelSec is 600, outside the limit 0 to 60 of note-2/.test(t1row?.q1.refused || '') && t1row.q1.table === null,
      JSON.stringify(t1row?.q1)
    );
    ok('note-2 · the tuning part reads no limit', JSON.parse(readFileSync(r3.mark, 'utf8')).limits === null && !lines.some((l) => /^\s+limit /.test(l)));
    ok(
      'read · an error in one recording refuses it with its own reason, and the run goes on',
      r5.stopped === null && r5.rows.filter((r) => /the read threw: made-up read error/.test(r.q1.refused || '')).length === 1,
      r5.reason
    );
    ok('rows · each of the 74 rows of the test run is on disk', readFileSync(r5.rowsFile, 'utf8').trim().split('\n').length === 74);
    ok(
      'verdict · the test part writes one tepna.verdict/1 of gate vrtet-score, and counts the 74 recordings',
      vd && vd.schema === 'tepna.verdict/1' && vd.gate === 'vrtet-score' && vd.population.eligible === 74 && existsSync(join(runB, 'test.verdict.json')),
      JSON.stringify(vd && { s: vd.schema, g: vd.gate, p: vd.population })
    );
    ok('verdict · 73 empty or failed files and one file outside a limit give no scored recording and NOT_RUN', vd && vd.status === 'NOT_RUN' && vd.population.checked === 0, vd && vd.status);
    const r6 = await run('test', { ...base0, log: () => {} });
    ok('mark · a second test run stops at the mark', r6.stopped === 'mark');

    /* the road refuses what it cannot carry */
    const rec = readCovisleepRecording(tuneOne, psgBuf, hypBuf, { ecgLabel: 'ECG' });
    const { t0Ms, durSec } = rec.input;
    const base1 = heartbeatStages(ctx, rec.ecg, t0Ms, durSec);
    const inMv = heartbeatStages(ctx, { ...rec.ecg, dim: 'mV', data: rec.ecg.data.map((v) => v / 1000) }, t0Ms, durSec);
    ok('road · the same ECG in mV gives the same stages', JSON.stringify(inMv.stages) === JSON.stringify(base1.stages));
    const throwing = {
      ECGDSP: {
        parseECGLines: () => {
          throw new Error('made-up road error');
        }
      }
    };
    const sr = scoreRecording(makeRealm(), throwing, { ...rec, name: tuneOne });
    ok(
      'road · an error in the road keeps question 1, and question 2 gets the reason',
      sr.q1.refused == null && sr.q1.table != null && /the ECG road threw: made-up road error/.test(sr.q2.refused || '') && sr.road.stages === null,
      JSON.stringify({ q1: sr.q1.refused, q2: sr.q2.refused })
    );
    const secondThrows = (realm, input) => {
      if (input.stages) throw new Error('made-up second vote error');
      return voteNight(realm, input);
    };
    const sv = scoreRecording(makeRealm(), ctx, { ...rec, name: tuneOne }, secondThrows);
    ok(
      'q2 · an error in the second vote keeps question 1 and its table, and question 2 gets the error',
      sv.q1.refused == null && sv.q1.table != null && sv.road.stages?.length === 24 && /question 2 threw: made-up second vote error/.test(sv.q2.refused || '') && sv.q2.rate === null,
      JSON.stringify({ q1: sv.q1.refused, q2: sv.q2.refused })
    );
    ok('road · an unknown unit refuses', /unit "mmHg"/.test(heartbeatStages(ctx, { ...rec.ecg, dim: 'mmHg' }, t0Ms, durSec).reason || ''));
    const big = heartbeatStages(ctx, { ...rec.ecg, data: rec.ecg.data.map((v, i) => (i === 50 ? 40000 : v)) }, t0Ms, durSec);
    ok('road · a sample beyond ±32767 µV refuses and is counted', big.stages === null && big.over === 1);
    const late = heartbeatStages(ctx, { ...rec.ecg, tsMs: rec.ecg.tsMs.subarray(128 * 10), data: rec.ecg.data.subarray(128 * 10) }, t0Ms, durSec);
    ok('road · an ECG that starts 10 s after the span refuses', late.stages === null && /10\.000 s from the start/.test(late.reason || ''), late.reason);
    const short = heartbeatStages(ctx, { ...rec.ecg, tsMs: rec.ecg.tsMs.subarray(0, 128 * 1800), data: rec.ecg.data.subarray(0, 128 * 1800) }, t0Ms, durSec);
    ok('road · a span too short for the node gives no stage, with the reason of the node', short.stages === null && /the node gave no stage/.test(short.reason || ''), short.reason);
    const offGrid = heartbeatStages(ctx, rec.ecg, t0Ms, 200);
    ok(
      'road · stages of which none lies on the label grid give no stage, with the reason',
      offGrid.stages === null && /none of them lies on the grid of the 0 label epochs/.test(offGrid.reason || ''),
      offGrid.reason
    );
    const holes = Float32Array.from(rec.ecg.data);
    for (let i = 128 * 600; i < 128 * 900; i++) holes[i] = Number.NaN;
    const lineCount = [...polarLines({ ...rec.ecg, data: holes }, 1)].length;
    ok('road · an absent sample writes no line', lineCount === 1 + rec.ecg.data.length - 128 * 300, `${lineCount}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return res;
}

if (isCliEntry(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a.includes('--selftest')) {
    const res = await selftest();
    for (const r of res) console.log(`${r.ok ? '  ✓' : '  ✗'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
    const bad = res.filter((r) => !r.ok).length;
    console.log(bad ? `${bad} of ${res.length} selftests FAILED` : `all ${res.length} selftests passed`);
    process.exit(bad ? 1 : 0);
  }
  if (a.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  const part = a[0];
  const opt = (k) => {
    const i = a.indexOf(k);
    return i >= 0 ? a[i + 1] : null;
  };
  if (!PARTS.includes(part)) {
    console.error('usage: node tools/vrtet-run.mjs tune|test --archive DIR --run DIR --note NOTE1 [--note2 NOTE2] --ecg-label LABEL [--pre FILE], or --selftest');
    process.exit(2);
  }
  const out = await run(part, {
    archive: opt('--archive'),
    runDir: opt('--run'),
    note: opt('--note'),
    note2: opt('--note2'),
    ecgLabel: opt('--ecg-label'),
    preStatement: opt('--pre') || PRE_STATEMENT
  });
  process.exit(exitCodeOf(out));
}
