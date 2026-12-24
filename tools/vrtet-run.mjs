#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════════════════════════════
   tools/vrtet-run.mjs — the run program of study 6 (Vrtet), in a separate file
       node tools/vrtet-run.mjs --selftest                 # made-up files only; opens no recording
       node tools/vrtet-run.mjs tune --archive DIR --run DIR --ecg-label LABEL
       node tools/vrtet-run.mjs test --archive DIR --run DIR --ecg-label LABEL
   The pre-statement is `pre-statements/2026-12-24-vrtet-motion-vote-and-position.md` (stamped). The
   scoring is `tools/vrtet-score.mjs`, and this file changes none of its lines (board #22161).

   THE ORDER OF ONE RUN. Each step stops the run when it does not pass, and a later step does not run.
     1 · The GO file of the part (`GO-tune` or `GO-test` in the run folder). Its first line must be
         `GO <part> <SHA-256 of the pre-statement>`. The coordinator writes it, never this tool.
     2 · The stamp verify of the pre-statement (`tools/pre-statement-stamp.mjs verify --json`, which
         sends nothing over the network). A status that is not PASS stops the run.
     3 · The names of the archive. The tool lists them and opens no file.
     4 · The split of the 93 names (`splitCovisleep`) and the pairs. Each recording of the part pairs
         with its hypnogram by the person in the file name. A recording with no pair or with two pairs
         is refused and counted, and no file of it opens.
     5 · The mark. The tool writes `<part>.mark.json` BEFORE the first hypnogram opens, with the time,
         the SHA-256 of each tool and the list of pairs. The test part has one mark: when it exists,
         the run stops (one read of the test part). A tuning run takes the next free number.
     6 · The read, one recording at a time. For each: the facts of the reader, its `otherTexts`, the
         vote of question 1, the road from the ECG to the heartbeat stage, and the row of question 2.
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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
import { hypFrom, personOfCovisleep, psgFrom, readCovisleepRecording, splitCovisleep } from './vrtet-reader.mjs';
import { labelsFor, madeUpNight, makeRealm, scoreQ1, scoreQ2, stageKappa, tableOf, verdictObject, verdictSample, voteNight, wakeShare } from './vrtet-score.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PRE_STATEMENT = 'pre-statements/2026-12-24-vrtet-motion-vote-and-position.md';
export const PARTS = Object.freeze(['tune', 'test']);
export const TOOLS = Object.freeze(['tools/vrtet-score.mjs', 'tools/vrtet-reader.mjs', 'tools/vrtet-run.mjs']);
export const DUALSLEEP = Object.freeze({
  status: 'NOT_RUN',
  reason: 'DualSleep has no time column, so its rows have no time and no grid; the reader refuses each file of it, and the tool opens none (board #22158)'
});
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* ── 1 · the GO file ────────────────────────────────────────────────────────────────────────── */
export function checkGo(runDir, part, preSha, read = readFileSync, exists = existsSync) {
  if (!PARTS.includes(part)) return { ok: false, reason: `the part "${part}" is not tune or test` };
  const f = join(runDir, `GO-${part}`);
  if (!exists(f)) return { ok: false, reason: `no GO file for the part ${part} (${f})` };
  const first = String(read(f, 'utf8')).split(/\r?\n/)[0].trim();
  const want = `GO ${part} ${preSha}`;
  if (first !== want) return { ok: false, reason: `the GO file says "${first}", not "${want}"` };
  return { ok: true, reason: null };
}

/* ── 2 · the stamp verify ───────────────────────────────────────────────────────────────────── */
export function verifyStamp(file, root = ROOT) {
  const r = spawnSync(process.execPath, [join(root, 'tools/pre-statement-stamp.mjs'), 'verify', '--json', file], { encoding: 'utf8', cwd: root });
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
/* The person of a file that is not a recording: `S` or `T`, then all the digits that follow.
   `S2_x` is S2; `S20_x` is S20, never S2 (the digits are greedy); `S02_x` is S2. */
const OTHER_PERSON = /^([ST])0*(\d+)/i;
export function personOfOther(name) {
  const m = OTHER_PERSON.exec(basename(String(name)));
  return m ? `${m[1].toUpperCase()}${m[2]}` : null;
}
export function pairByName(names) {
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
  return { psg, pairs, refused };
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
export async function makeEcgRealm(root = ROOT) {
  if (ecgRealm) return ecgRealm;
  const DexBuild = createRequire(join(root, 'tools/x.mjs'))('./build-core.js');
  const { makeStageNight } = await import(pathToFileURL(join(root, 'ecgdex-stager.js')).href);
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
  for (const f of [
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
  ])
    vm.runInContext(DexBuild.classicify(readFileSync(join(root, f), 'utf8')), ctx, { filename: f });
  ctx.ECGDexStager = { stageNight: makeStageNight(JSON.parse(readFileSync(join(root, 'ecg-klimbat-feature-net-v0.4.0-f16.json'), 'utf8'))) };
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
  return { stages, reason: null, fsStated: ecg.fs, fsParsed: rec.fs, lateSec, nodeStages: st.length };
}

/* ── 6 · one recording ──────────────────────────────────────────────────────────────────────── */
export function scoreRecording(voteRealm, ecgCtx, rec) {
  const id = rec.name;
  if (rec.refused) return { q1: { id, refused: rec.refused, table: null, cause: null }, q2: { id, refused: rec.refused }, road: null };
  const v1 = voteNight(voteRealm, rec.input);
  const q1 = { id, refused: v1.refused, table: v1.refused ? null : tableOf(v1.rows, rec.reference), cause: v1.cause || null, rate: v1.rate ?? null };
  const road = ecgCtx ? heartbeatStages(ecgCtx, rec.ecg, rec.input.t0Ms, rec.input.durSec) : { stages: null, reason: rec.ecgReason || 'no ECG' };
  let q2 = { id, refused: v1.refused || null, rate: null, stageKappa: null, wakeShare: wakeShare(rec.reference) };
  if (!v1.refused && road.stages) {
    const v2 = voteNight(voteRealm, { ...rec.input, stages: road.stages });
    q2 = { ...q2, refused: v2.refused || null, rate: v2.rate ?? null, stageKappa: stageKappa(road.stages, rec.reference).kappa };
  }
  return { q1, q2, road };
}

/* ── one run ────────────────────────────────────────────────────────────────────────────────── */
export async function run(
  part,
  { archive, runDir, ecgLabel = null, preStatement = join(ROOT, PRE_STATEMENT), verify = verifyStamp, readFile = readFileSync, log = console.log, ecgCtx = undefined } = {}
) {
  const stop = (step, reason) => {
    log(`STOP at ${step}: ${reason}`);
    return { stopped: step, reason };
  };
  if (!runDir || !archive) return stop('arguments', 'both --archive and --run are required');
  const preSha = sha256(readFileSync(preStatement));
  const go = checkGo(runDir, part, preSha);
  if (!go.ok) return stop('GO', go.reason);
  const stamp = verify(preStatement);
  if (!stamp || stamp.status !== 'PASS') return stop('stamp', `the stamp verify gave ${stamp && stamp.status}${stamp && stamp.reason ? `: ${stamp.reason}` : ''}`);
  const names = listNames(archive);
  const pairing = pairByName(names);
  const split = splitCovisleep(pairing.psg);
  if (split.refused) return stop('split', split.refused);
  const inPart = new Set(part === 'tune' ? split.tuning : split.test);
  const pairs = pairing.pairs.filter((p) => inPart.has(basename(p.psg)));
  const refusedPairs = pairing.refused.filter((p) => inPart.has(basename(p.psg)));
  const tools = Object.fromEntries(TOOLS.map((t) => [t, sha256(readFileSync(join(ROOT, t)))]));
  log(`part ${part}: ${inPart.size} recordings, ${pairs.length} pairs, ${refusedPairs.length} refused before any open`);
  for (const t of TOOLS) log(`  sha256 ${t} ${tools[t]}`);
  for (const r of refusedPairs) log(`  refused ${r.psg}: ${r.reason}`);
  log(`DualSleep: ${DUALSLEEP.status} — ${DUALSLEEP.reason}`);
  const mark = writeMark(runDir, part, { part, at: new Date().toISOString(), preStatementSha256: preSha, stamp: stamp.status, tools, pairs, refusedPairs });
  if (!mark.ok) return stop('mark', mark.reason);
  log(`mark ${mark.file}`);
  const voteRealm = makeRealm();
  const ctx = ecgCtx === undefined ? (ecgLabel ? await makeEcgRealm() : null) : ecgCtx;
  const rows = refusedPairs.map((r) => ({ q1: { id: basename(r.psg), refused: r.reason, table: null }, q2: { id: basename(r.psg), refused: r.reason }, road: null }));
  for (const p of pairs) {
    const rec = readCovisleepRecording(basename(p.psg), readFile(join(archive, p.psg)), readFile(join(archive, p.hyp)), { ecgLabel });
    rec.name = basename(p.psg);
    const f = rec.facts || {};
    log(
      `  ${rec.name} ← ${p.hyp}: ${rec.refused ? `refused: ${rec.refused}` : `clock ${f.clock}, start from ${f.startFrom}, empty slots ${f.emptySlots}, first row to first label ${f.firstRowToFirstLabelSec} s, span share with rows ${f.spanShareWithRows}`}`
    );
    log(`    otherTexts ${JSON.stringify(f.otherTexts || {})}`);
    const s = scoreRecording(voteRealm, ctx, rec);
    log(
      `    vote ${s.q1.refused ? `refused: ${s.q1.refused}` : `rate ${s.q1.rate}`} · stage ${s.road ? (s.road.stages ? `${s.road.stages.length} epochs, kappa ${s.q2.stageKappa}` : `none: ${s.road.reason}`) : 'none'}`
    );
    rows.push(s);
  }
  const q1 = scoreQ1(
    rows.map((r) => r.q1),
    { personOf: personOfCovisleep }
  );
  const q2 = scoreQ2(
    rows.map((r) => r.q2),
    { personOf: personOfCovisleep }
  );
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
  return { stopped: null, part, mark: mark.file, rows, q1, q2, verdict, dualsleep: DUALSLEEP };
}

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
      'edfs/T3_PSG.edf',
      'edfs/T4_PSG.edf',
      'hyp/T4_a.edf',
      'hyp/T4_b.edf',
      'edfs/T7_PSG.edf',
      'hyp/T07_hyp.edf',
      'README.md'
    ]);
    ok(
      'pair · S2 pairs with its own file and not with the file of S20',
      pr.pairs.find((p) => p.person === 'S2')?.hyp === 'hyp/S2_hypnogram.edf' && pr.pairs.find((p) => p.person === 'S20')?.hyp === 'hyp/S20_hypnogram.edf',
      JSON.stringify(pr.pairs)
    );
    ok('pair · a recording with no hypnogram is refused', /no hypnogram/.test(pr.refused.find((r) => r.psg === 'edfs/T3_PSG.edf')?.reason || ''));
    ok('pair · a recording with two candidate files is refused and names both', /2 files .*T4_a.*T4_b/.test(pr.refused.find((r) => r.psg === 'edfs/T4_PSG.edf')?.reason || ''));
    ok('pair · T07 is the person T7', pr.pairs.find((p) => p.person === 'T7')?.hyp === 'hyp/T07_hyp.edf');
    ok('pair · a name with no person stays out', pr.pairs.length === 3 && pr.refused.length === 2, `${pr.pairs.length}/${pr.refused.length}`);

    /* GO */
    const runDir = join(tmp, 'run');
    mkdirSync(runDir);
    ok('GO · no GO file stops', !checkGo(runDir, 'tune', 'abc').ok);
    writeFileSync(join(runDir, 'GO-tune'), 'GO tune abc\n');
    ok('GO · the GO of tune opens tune', checkGo(runDir, 'tune', 'abc').ok);
    ok('GO · the GO of tune does not open test', !checkGo(runDir, 'test', 'abc').ok);
    ok('GO · a GO for another pre-statement stops', /not "GO tune def"/.test(checkGo(runDir, 'tune', 'def').reason || ''));
    ok('GO · a part that is not tune or test stops', !checkGo(runDir, 'all', 'abc').ok);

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
    mkdirSync(join(arch, 'hyp'), { recursive: true });
    const names = [];
    for (let k = 1; k <= 31; k++) names.push(`S${k}_PSG.edf`);
    for (let k = 1; k <= 62; k++) names.push(`T${k}_PSG.edf`);
    const split = splitCovisleep(names);
    ok('split · the made-up archive gives 19 tuning and 74 test names', !split.refused && split.tuning.length === 19 && split.test.length === 74);
    const wake = [0, 1, 2, 10, 11, 20, 21];
    const night = madeUpNight({ hours: 2, wakeEpochs: wake, strongEpochs: wake, seed: 3 });
    const labels = labelsFor(2, wake);
    const psgBuf = psgFrom(night, { leadSec: 600, ecg: true, ecgFs: 128, ecgDim: 'uV', ecgRange: 5000, ecgValues: madeUpEcg });
    const hypBuf = hypFrom(labels, '22.40.00');
    const tuneOne = split.tuning[0];
    for (const n of names) {
      writeFileSync(join(arch, 'edfs', n), n === tuneOne ? psgBuf : '');
      if (n !== split.tuning[1]) writeFileSync(join(arch, 'hyp', n.replace('_PSG.edf', '_hypnogram.edf')), n === tuneOne ? hypBuf : '');
    }
    const preStatement = join(tmp, 'pre.md');
    writeFileSync(preStatement, 'a made-up pre-statement\n');
    const preSha = sha256(readFileSync(preStatement));
    const runB = join(tmp, 'runB');
    mkdirSync(runB);
    const opened = [];
    const spyRead = (f) => {
      opened.push({ f: basename(f), markThere: existsSync(join(runB, 'tune.mark.json')) || existsSync(join(runB, 'test.mark.json')) });
      return readFileSync(f);
    };
    const quiet = [];
    const log = (s) => quiet.push(s);
    let verified = 0;
    const pass = () => {
      verified++;
      return { status: 'PASS' };
    };
    const r0 = await run('tune', { archive: arch, runDir: runB, preStatement, verify: pass, readFile: spyRead, log, ecgCtx: null });
    ok('order · no GO: the run stops before the stamp verify and before any open', r0.stopped === 'GO' && verified === 0 && opened.length === 0);
    writeFileSync(join(runB, 'GO-tune'), `GO tune ${preSha}\n`);
    const r1 = await run('tune', { archive: arch, runDir: runB, preStatement, verify: () => ({ status: 'UNKNOWN', reason: 'a .tsr that does not parse' }), readFile: spyRead, log, ecgCtx: null });
    ok('order · a stamp verify that is not PASS stops the run, and no file opens and no mark is written', r1.stopped === 'stamp' && opened.length === 0 && !existsSync(join(runB, 'tune.mark.json')));
    const r2 = await run('test', { archive: arch, runDir: runB, preStatement, verify: pass, readFile: spyRead, log, ecgCtx: null });
    ok('order · the GO of tune does not run the test part', r2.stopped === 'GO' && opened.length === 0);

    /* the road, on the one made-up recording that opens */
    const ctx = await makeEcgRealm();
    const lines = [];
    const r3 = await run('tune', { archive: arch, runDir: runB, preStatement, verify: pass, readFile: spyRead, log: (s) => lines.push(s), ecgLabel: 'ECG', ecgCtx: ctx });
    ok('run · the tuning run ends and scores', r3.stopped === null && r3.rows.length === 19, `${r3.stopped} ${r3.rows && r3.rows.length}`);
    ok('order · the mark is on disk before the first hypnogram opens', opened.length > 0 && opened.every((o) => o.markThere), JSON.stringify(opened.slice(0, 2)));
    ok(
      'order · only files of the tuning part open',
      opened.every((o) => split.tuning.some((n) => o.f === n || o.f === n.replace('_PSG.edf', '_hypnogram.edf')))
    );
    ok(
      'pair · the tuning recording with no hypnogram is refused before any open, and counted',
      r3.rows.some((r) => r.q1.id === split.tuning[1] && /no hypnogram/.test(r.q1.refused || '')) && !opened.some((o) => o.f === split.tuning[1])
    );
    ok('print · otherTexts is printed for each recording that opens', lines.filter((l) => /^\s+otherTexts /.test(l)).length === 18, String(lines.filter((l) => /otherTexts/.test(l)).length));
    ok(
      'print · each tool hash is printed',
      TOOLS.every((t) => lines.some((l) => l.includes(`sha256 ${t} `)))
    );
    ok(
      'DualSleep · NOT_RUN, with its reason, and no file of it opens',
      r3.dualsleep.status === 'NOT_RUN' && lines.some((l) => /^DualSleep: NOT_RUN/.test(l)) && !opened.some((o) => /\.csv$/i.test(o.f))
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
    const r4 = await run('tune', { archive: arch, runDir: runB, preStatement, verify: pass, readFile: (f) => readFileSync(f), log: () => {}, ecgCtx: null });
    ok('mark · a second tuning run writes a second mark', r4.stopped === null && existsSync(join(runB, 'tune.mark.2.json')));
    ok('verdict · the tuning part writes no verdict', r3.verdict === null && r4.verdict === null && !existsSync(join(runB, 'test.verdict.json')));
    writeFileSync(join(runB, 'GO-test'), `GO test ${preSha}\n`);
    const r5 = await run('test', { archive: arch, runDir: runB, preStatement, verify: pass, readFile: () => Buffer.alloc(0), log: () => {}, ecgCtx: null });
    const vd = r5.verdict;
    ok(
      'verdict · the test part writes one tepna.verdict/1 of gate vrtet-score, and counts the 74 recordings',
      vd && vd.schema === 'tepna.verdict/1' && vd.gate === 'vrtet-score' && vd.population.eligible === 74 && existsSync(join(runB, 'test.verdict.json')),
      JSON.stringify(vd && { s: vd.schema, g: vd.gate, p: vd.population })
    );
    ok('verdict · 74 empty files give no scored recording and NOT_RUN', vd && vd.status === 'NOT_RUN' && vd.population.checked === 0, vd && vd.status);

    /* the road refuses what it cannot carry */
    const rec = readCovisleepRecording(tuneOne, psgBuf, hypBuf, { ecgLabel: 'ECG' });
    const { t0Ms, durSec } = rec.input;
    const base = heartbeatStages(ctx, rec.ecg, t0Ms, durSec);
    const inMv = heartbeatStages(ctx, { ...rec.ecg, dim: 'mV', data: rec.ecg.data.map((v) => v / 1000) }, t0Ms, durSec);
    ok('road · the same ECG in mV gives the same stages', JSON.stringify(inMv.stages) === JSON.stringify(base.stages));
    ok('road · an unknown unit refuses', /unit "mmHg"/.test(heartbeatStages(ctx, { ...rec.ecg, dim: 'mmHg' }, t0Ms, durSec).reason || ''));
    const big = heartbeatStages(ctx, { ...rec.ecg, data: rec.ecg.data.map((v, i) => (i === 50 ? 40000 : v)) }, t0Ms, durSec);
    ok('road · a sample beyond ±32767 µV refuses and is counted', big.stages === null && big.over === 1);
    const late = heartbeatStages(ctx, { ...rec.ecg, tsMs: rec.ecg.tsMs.subarray(128 * 10), data: rec.ecg.data.subarray(128 * 10) }, t0Ms, durSec);
    ok('road · an ECG that starts 10 s after the span refuses', late.stages === null && /10\.000 s from the start/.test(late.reason || ''), late.reason);
    const short = heartbeatStages(ctx, { ...rec.ecg, tsMs: rec.ecg.tsMs.subarray(0, 128 * 1800), data: rec.ecg.data.subarray(0, 128 * 1800) }, t0Ms, durSec);
    ok('road · a span too short for the node gives no stage, with the reason of the node', short.stages === null && /the node gave no stage/.test(short.reason || ''), short.reason);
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
    console.error('usage: node tools/vrtet-run.mjs tune|test --archive DIR --run DIR --ecg-label LABEL, or --selftest');
    process.exit(2);
  }
  const out = await run(part, { archive: opt('--archive'), runDir: opt('--run'), ecgLabel: opt('--ecg-label') });
  process.exit(out.stopped ? 2 : 0);
}
