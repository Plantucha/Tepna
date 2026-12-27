/* ════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * cpap-corpus.mjs — drive a WHOLE ResMed SD card through the REAL CPAPDex.
 *
 * Walks a day-foldered SD-card tree, groups each night's EDF files into session
 * sets, and runs the real headless surface — CPAPDex.compute({edfSets}) → a
 * `ganglior.node-export` per night — in a vm realm co-loaded exactly as
 * CPAPDex.src.html does. No re-implemented parser; the modules under test ARE
 * the shipped ones.
 *
 * This is the harness behind briefs/CPAP-REAL-CORPUS-2026-07-11-BRIEF.md, and it
 * is the existence proof for that brief's §F3: the FIXTURE-PROVENANCE claim that
 * CPAPDex "can't join the equivalence gate (its real input is a BINARY multi-file
 * EDF set, not a {text}/CSV)" is FALSE — binary multi-file EDF runs headless in
 * Node just fine.
 *
 *   node tools/cpap-corpus.mjs --root <sd-card-dir> [--out exports.json [--replace]] [--stats]
 *   node tools/cpap-corpus.mjs --selftest     runs of this file on made-up cards in the temp folder
 *
 * An `--out` file that exists is a refusal before the first night opens. `--replace` allows it.
 *
 * The tree is the stock ResMed layout: <root>/YYYYMMDD/YYYYMMDD_HHMMSS_{BRP,PLD,SA2,EVE,CSL}.edf
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
 * writes only to the path that the caller gives to `--out`. No default lands in a checkout.
 * `--selftest` writes made-up cards under `os.tmpdir()` and removes them.
 * ════════════════════════════════════════════════════════════════════════════ */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// ESM-MIGRATION: shed cpapdex-dsp.js's top-level export/import via the single classicify source before
// vm-loading (else "Unexpected token 'export'"). No-op on the classic co-load files.
const DexBuild = createRequire(import.meta.url)('./build-core.js');

/* ── args ─────────────────────────────────────────────────────────────────── */
const ARGV_SPEC = { valued: ['--root', '--out'], boolean: ['--replace', '--stats', '--selftest', '--verdict-sample'] };
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), ARGV_SPEC, { tool: 'cpap-corpus' });
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const ROOT = arg('--root', null);
const OUT = arg('--out', null);
const STATS = process.argv.includes('--stats');
const REPLACE = process.argv.includes('--replace');
// EDF names whose stamp field the owner refused — folded into `problems` below, never dropped silently.
const stampRefusals = [];
/* ── THE POPULATION THIS HARNESS REPORTS OVER ────────────────────────────────────────────────
   Row 2026-10-21-forty-one-corpus-enumerators-report-no-population. The headline said
   `nights: N`, which counted the day folders that COMPUTED — never what the card offered, so a
   card half of whose nights failed to read reported the same shape as a clean one, and `problems`
   carried the difference in prose only. The population below is the day-folder set this run
   walked, published once before the read and once after, so a folder arriving or leaving mid-run
   is a FAIL rather than a silently different denominator. */
const POP_TOOL = 'tools/cpap-corpus.mjs';
/* CPAP-CLOCK-CONSUMER §4 — the capture box writes one measured AS11 clock per card night, as
   `<day>/Tepna_CPAPCLOCK.json` (`capture-host/nights_index.py` CPAP_CLOCK). */
const CLOCK_COMPANION_NAME = 'Tepna_CPAPCLOCK.json';
const POP_EV = [POP_TOOL, 'tools/corpus-scope-core.mjs'];
/* A NAMED lister: `snapshotEntries` publishes `rule: list.name`, and an inline arrow publishes
   `rule: null`. This function IS the walk below — the stock ResMed day folder, `YYYYMMDD`. */
function listDayFolders(root) {
  return fs
    .readdirSync(root)
    .filter((d) => /^\d{8}$/.test(d))
    .sort();
}
function sampleDays() {
  return ['20260610', '20260611', '20260612'];
}
/* THE SAMPLE LIVES IN A NAMED HELPER, because `corpus-reads.mjs` blanks a `verdictSample` body
   before it decides whether this tool reports a population: a fabricated call left at top level
   would clear the tool over a walk no run makes. It reads no card and prints the object ALONE,
   because `verify:verdict-adoption` parses stdout as JSON. */
function verdictSample() {
  const at = '2026-10-28T00:00:00Z';
  const snap = snapshotEntries('<sd-card>/DATALOG', { list: sampleDays, unit: 'days', at });
  return populationVerdict(snap, snap, { tool: POP_TOOL, at, evidence: POP_EV });
}
if (process.argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
/* The shared exit rule of this slice, pure so a caller and a test can both read it: a card nobody
   can enumerate and a run that computed no night both exit 2; reduced coverage annotates and
   exits 0 (owner ruling 2026-09-17, §∅). */
function exitCodeFor(population, scored) {
  return population.status === 'NOT_RUN' || scored === 0 ? 2 : 0;
}
/* THE SELF-TEST STARTS THIS FILE on made-up cards in the temp folder. A leg over a helper stays green
   when nobody calls the helper, so each leg reads the exit code, the words and the export of a child.
   The EDF set is the closed-form one of `tools/make-synthetic-edf.mjs`, and it holds no person. */
function selftest() {
  let ran = 0;
  let bad = 0;
  const is = (label, got, want) => {
    ran++;
    if (got !== want) bad++;
    console.log(`${got === want ? 'ok  ' : 'FAIL'} ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'cpap-corpus-selftest-'));
  const at = (...p) => path.join(box, ...p);
  const run = (...args) => {
    const got = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { encoding: 'utf8', timeout: 60000 });
    return { code: got.status, err: got.stderr, out: got.stdout };
  };
  const edf = (type) => fs.readFileSync(path.join(REPO, 'uploads', `20260613_231433_${type}.edf`));
  const putDay = (card, day, files) => {
    fs.mkdirSync(at(card, day), { recursive: true });
    for (const [type, bytes] of Object.entries(files)) fs.writeFileSync(at(card, day, `${day}_231433_${type}.edf`), bytes);
  };
  try {
    const night = Object.fromEntries(['BRP', 'CSL', 'EVE', 'PLD', 'SA2'].map((t) => [t, edf(t)]));
    /* One of the ten scored events becomes an arousal, which is not in the AHI. The length is the same. */
    const apnea = 'Obstructive Apnea';
    const nine = Buffer.from(night.EVE.toString('latin1').replace(apnea, 'Arousal'.padEnd(apnea.length)), 'latin1');
    const { EVE: _eve, ...unscored } = night;
    putDay('card', '20200101', night);
    putDay('card', '20200102', { ...night, EVE: nine });
    putDay('card', '20200103', unscored);
    putDay('card', '20200104', { ...night, SA2: night.SA2.subarray(0, 300) });
    putDay('card', '20200105', {});
    putDay('card', '20200106', {});
    fs.writeFileSync(at('card', '20200106', 'notes.txt'), 'x');
    putDay('card', 'not-a-day', night);
    putDay('small', '20200101', night);
    putDay('none', '20200105', {});
    fs.mkdirSync(at('empty'));

    const no = (label, r, words) => is(label, `${r.code} ${`${r.err}${r.out}`.includes(words)} ${/^nights:/m.test(r.out)}`, '2 true false');
    no('an unknown flag with a correct root refuses before a read', run('--root', at('small'), '--out', at('a.json'), '--stat'), 'unknown flag --stat');
    no('--out with no value refuses', run('--root', at('small'), '--out'), '--out needs a value');
    no('no root refuses', run('--out', at('a.json')), 'usage:');
    no('a root that does not exist refuses', run('--root', at('nowhere'), '--out', at('a.json')), 'refused:');
    no('a folder for --out that does not exist refuses before a read', run('--root', at('small'), '--out', at('gone', 'a.json')), 'does not exist');
    is('no refusal wrote a file', fs.existsSync(at('a.json')), false);
    is('an empty root is no pass', run('--root', at('empty')).code, 2);
    is('a card with no computed night is no pass', run('--root', at('none')).code, 2);

    fs.writeFileSync(at('old.json'), 'old');
    no('an --out file that exists refuses before a read', run('--root', at('small'), '--out', at('old.json')), 'exists, and --replace is absent');
    is('and its bytes stay', fs.readFileSync(at('old.json'), 'utf8'), 'old');
    is('--replace writes over it', `${run('--root', at('small'), '--out', at('old.json'), '--replace').code} ${fs.readFileSync(at('old.json'), 'utf8').startsWith('{"exports":[{')}`, '0 true');

    const good = run('--root', at('card'), '--out', at('new.json'));
    is('a card with computed nights exits 0', good.code, 0);
    is('the run names its root and the count of day folders', good.err.includes(`input: ${at('card')} — 6 day folder(s) offered`), true);
    const doc = good.code === 0 ? JSON.parse(fs.readFileSync(at('new.json'), 'utf8')) : { exports: [], problems: [] };
    /* TEN EVENTS IN 2.483 h ARE 4.03 AN HOUR, NINE ARE 3.62, and a night with no event file has no score. */
    is(
      'each day carries its own hours and its own residual AHI',
      doc.exports.map((e) => `${e._day} ${e.metrics.usageHours} ${e.metrics.residualAHI}`).join('|'),
      '20200101 2.483 4.03|20200102 2.483 3.62|20200103 2.483 null|20200104 2.483 4.03'
    );
    is(
      'each dropped file and each dropped day is a row',
      doc.problems.map((x) => `${x.day} ${x.why.split(':')[0]}`).join('|'),
      '20200104 EDF read|20200105 empty folder|20200106 no session set|20200106 unrecognised filename (not YYYYMMDD_HHMMSS_TYPE.edf)'
    );
    is('a day with a file that failed is reduced coverage', good.out.includes('1 computed day folder(s) are REDUCED COVERAGE — an EDF file failed to read: 20200104'), true);
    is('a day with no export is named', good.out.includes('2 offered day folder(s) produced no export, by name: 20200105 · 20200106'), true);
  } finally {
    fs.rmSync(box, { recursive: true, force: true });
  }
  console.log(bad ? `\n${bad} FAILED of ${ran}` : `\nall ${ran} selftests passed`);
  return bad ? 1 : 0;
}
if (IS_CLI && process.argv.includes('--selftest')) process.exit(selftest());
if (!ROOT) {
  console.error('usage: node tools/cpap-corpus.mjs --root <sd-card-dir> [--out exports.json [--replace]] [--stats]');
  process.exit(2);
}
/* THE OUTPUT IS JUDGED BEFORE THE FIRST NIGHT OPENS. An export is an input of a later result, so a
   second run must not change it without a word. */
if (OUT) {
  const parent = path.dirname(path.resolve(OUT));
  const why = !fs.existsSync(parent) ? `the folder ${parent} does not exist` : fs.existsSync(OUT) && !REPLACE ? `${OUT} exists, and --replace is absent` : null;
  if (why) {
    console.error(`refused: --out: ${why}`);
    process.exit(2);
  }
}

/* ── realm: the CPAPDex.src.html script order (headless subset — no render/app) ── */
export function cpapRealm() {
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
  const sandbox = {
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
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  // NOTE: cpapdex-cross.js MUST be co-loaded — buildLongitudinal() reaches CPAPCross
  // through the browser global only (cpapdex-dsp.js:227), so a plain require() realm
  // gets crossNight:null SILENTLY. See the brief's §F5.
  const CO_LOAD = [
    'kernel-constants.js',
    'ganglior-provenance.js',
    'signal-frame.js',
    'metric-registry.js',
    'clock.js',
    'crossnight-envelope.js',
    'cpapdex-registry.js',
    'cpapdex-edf.js',
    'cpapdex-dsp.js',
    'cpapdex-cross.js',
    'cpapdex-fusion.js'
  ];
  for (const f of CO_LOAD) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

/* ── SD-card tree → per-night EDF session sets ────────────────────────────────
   The session-grouping rule, which is NOT obvious and has one trap:
     cluster files whose stamps are within ±60 s of the set's anchor, AND
     a SECOND file of a type opens a NEW set.
   Without that second clause a brief mask-off/on inside one minute writes a
   second CSL/EVE pair that silently OVERWRITES the first → lost events.
   (8 sessions in the reference corpus hit exactly this.)                      */
export function sessionSetsForDay(dir) {
  const stampOf = (f) => {
    const m = /^(\d{8})_(\d{6})_([A-Z0-9]+)\.edf$/i.exec(f);
    /* A NAME OUTSIDE THE STOCK LAYOUT IS A ROW, never a silent drop (Tern batch 48 C2). The day
       then read "empty folder" over a folder that held files. The stock card writes only stamped
       EDF names into a day folder (0 others on the workshop card, 2026-12-02), so a row here costs
       no noise on a real card. */
    if (!m) {
      stampRefusals.push({ day: path.basename(dir), why: 'unrecognised filename (not YYYYMMDD_HHMMSS_TYPE.edf)', file: f });
      return null;
    }
    const [, d, t, type] = m;
    /* THE FILENAME STAMP HAS ONE OWNER — `DexClock.fileStamp` (clock.js:255; Clock Contract §4,
       anchor source 2), off the realm this module already loads `clock.js` into. The slices that
       stood here fed a bare `Date.UTC`, which rolls an out-of-range component onto a real instant
       rather than refusing, so a `20261332_225058_BRP.edf` clustered onto
       2027-02-01T22:50:58 (measured 2026-10-27) and the day folder it sat in said nothing. The owner range-validates and requires a plausible year; a
       null is reported as a problem of this day, not filtered away with the non-EDF names (§∅). */
    const got = ctx.DexClock.fileStamp(d + '_' + t);
    if (!got) {
      stampRefusals.push({ day: path.basename(dir), why: 'filename stamp field is not a readable time (DexClock.fileStamp)', file: f });
      return null;
    }
    return { sec: got.tMs / 1000, type: type.toUpperCase(), file: f };
  };
  const stamps = fs
    .readdirSync(dir)
    // The clock companion is not an EDF and not a stray name: the pre-pass below reads it.
    .filter((f) => f !== CLOCK_COMPANION_NAME)
    .map(stampOf)
    .filter(Boolean)
    .sort((a, b) => a.sec - b.sec);
  /* ONE RULE, ONE PLACE. The nearest-set rule stood here alone from 2026-07-29, and the app and the
     adapter kept the first-match rule of the shared reader (EDF-1, board #26739). The rule now lives
     in `CpapEdf.groupSessionSets`, and this harness calls it over the names the stamp owner accepted. */
  return ctx.CpapEdf.groupSessionSets(stamps.map((s) => s.file));
}

/* ── run ──────────────────────────────────────────────────────────────────── */
const ctx = cpapRealm();
const exports_ = [];
const problems = [];
/* Day folders where at least one EDF file failed to read (Tern batch 48 C4). Such a day can still
   compute a night from the files that did read, so it counted as covered and the verdict said
   nothing. It is REDUCED COVERAGE, not a discontinuity, so it annotates and never refuses (owner
   ruling 2026-09-17, §∅). */
const readFailedDays = new Set();

const snapBefore = snapshotEntries(ROOT, { list: listDayFolders, unit: 'days' });
if (!snapBefore.ok) {
  console.error(`refused: ${snapBefore.reason} — ${ROOT}`);
  console.log('POPULATION ' + JSON.stringify(populationVerdict(snapBefore, snapBefore, { tool: POP_TOOL, evidence: POP_EV })));
  process.exit(2);
}
console.error(`input: ${ROOT} — ${snapBefore.n} day folder(s) offered`);
const commitOf = gitCommitOf();

/* ── THE CLOCK COMPANIONS, read before any night (Muse #13991 finding B, unit CQC-1) ──────────
   The app keeps every companion it was given across drops, and each session takes the companion
   whose anchor window covers ITS device start (`CpapDsp.clockAlignment`). So this pass reads every
   day folder's companion into ONE list, and every night below gets the whole list. Before this
   pass the tool listed the file as an unrecognised name and computed every night on rung none,
   while the app declared a measured rung on the same card. The alignment is DECLARED, never
   applied: no tMs moves. A companion that does not parse is a row and is left out, as the app
   leaves it out "with a word". */
const clockCompanions = [];
for (const day of snapBefore.members) {
  const f = path.join(ROOT, day, CLOCK_COMPANION_NAME);
  if (!fs.existsSync(f)) continue;
  let cc = null;
  try {
    cc = ctx.CpapDsp.parseClockCompanion(JSON.parse(fs.readFileSync(f, 'utf8')), CLOCK_COMPANION_NAME);
  } catch {
    cc = null;
  }
  if (cc) clockCompanions.push(cc);
  else problems.push({ day, why: 'malformed CPAP clock file, ignored', file: CLOCK_COMPANION_NAME });
}

/* The loop walks the SNAPSHOT, not a second `readdirSync`: the published population and the
   scored set then come from one enumeration, so the arithmetic control below is about the run
   rather than about two reads of the same directory. */
for (const day of snapBefore.members) {
  const dir = path.join(ROOT, day);
  const clusters = sessionSetsForDay(dir);
  if (!clusters.length) {
    /* "empty folder" ONLY over an empty listing (Tern batch 48 C2, C3). A folder whose every name
       was refused or unrecognised already carries one row per name, and this row says why the day
       built no set, not that the card wrote nothing. */
    const names = fs.readdirSync(dir).filter((f) => f !== CLOCK_COMPANION_NAME);
    problems.push({ day, why: names.length ? 'no session set: no file name reads as a ResMed EDF stamp' : 'empty folder' });
    continue;
  }

  const sets = [];
  for (const c of clusters) {
    const set = {};
    for (const [type, s] of Object.entries(c.byType)) {
      const b = fs.readFileSync(path.join(dir, s.file));
      try {
        set[type] = ctx.CpapEdf.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      } catch (e) {
        problems.push({ day, why: 'EDF read: ' + e.message, file: s.file });
        readFailedDays.add(day);
      }
    }
    set._fname = day + '/' + Object.values(c.byType)[0].file;
    sets.push(set);
  }

  let exp = null;
  try {
    exp = ctx.CPAPDex.compute({ edfSets: sets, clockCompanions });
  } catch (e) {
    problems.push({ day, why: 'compute: ' + e.message });
    continue;
  }
  if (!exp) {
    problems.push({ day, why: 'compute returned null' });
    continue;
  }
  // A folder with sessions of two nights gives one export for each night.
  for (const one of exp.nights || [exp]) {
    one._day = day;
    exports_.push(one);
  }
}

problems.push(...stampRefusals);

/* THE TOTAL CARRIES ITS POPULATION (Tern batch 48 C1). `therapyHours || 0` added a null night as
   0 h, so a total over 3 nights with 1 null read like a total over 3. The sum runs over the nights
   that carry a finite value, prints that count beside it, and prints "–" when no night does. */
const hoursOf = exports_.map((e) => e.recording?.therapyHours).filter((h) => typeof h === 'number' && Number.isFinite(h));
const hoursTxt = hoursOf.length ? `${hoursOf.reduce((s, h) => s + h, 0).toFixed(1)} over ${hoursOf.length} of ${exports_.length} night(s)` : `– (0 of ${exports_.length} night(s) carry it)`;
const evs = exports_.reduce((s, e) => s + (e.ganglior_events || []).length, 0);
console.log(`nights: ${exports_.length}  |  therapy hours: ${hoursTxt}  |  ganglior events: ${evs}  |  problems: ${problems.length}`);
for (const p of problems) console.log(`  ! ${p.day}: ${p.why}${p.file ? ' (' + p.file + ')' : ''}`);

if (STATS) {
  const mean = (a) => {
    const f = a.filter((x) => x != null && isFinite(x));
    return f.length ? f.reduce((s, x) => s + x, 0) / f.length : NaN;
  };
  const col = (k) => exports_.map((e) => e.metrics?.[k]);
  console.log('\n  metric              mean');
  for (const k of ['usageHours', 'residualAHI', 'centralIndex', 'obstructiveIndex', 'hypopneaIndex', 'medianPressure', 'p95Pressure', 'epap95', 'p95Leak', 'largeLeakPct']) {
    const m = mean(col(k));
    console.log(`  ${k.padEnd(20)}${(isFinite(m) ? m.toFixed(2) : '–').padStart(7)}`);
  }
  const mix = {};
  exports_.forEach((e) =>
    (e.ganglior_events || []).forEach((ev) => {
      mix[ev.impulse] = (mix[ev.impulse] || 0) + 1;
    })
  );
  console.log('\n  impulse mix:', JSON.stringify(mix));
}

if (OUT) {
  fs.writeFileSync(
    OUT,
    JSON.stringify({ exports: exports_, problems }, (k, v) => (ArrayBuffer.isView(v) ? undefined : v)),
    /* `wx` fails on a file that arrived while this ran. */
    { flag: REPLACE ? 'w' : 'wx' }
  );
  console.log(`\nwrote ${OUT}`);
}

/* ── ONE PUBLISHER, CALLED BEFORE THE ONE EXIT ───────────────────────────────────────────────
   `problems` already names each failure, but nothing said what the denominator was: the two
   counts that matter are the folders the card OFFERED and the nights that produced an export. */
function publishPopulation() {
  const population = populationVerdict(snapBefore, snapshotEntries(ROOT, { list: listDayFolders, unit: 'days' }), {
    commit: commitOf.commit,
    commitReason: commitOf.reason,
    tool: POP_TOOL,
    evidence: POP_EV
  });
  console.log(
    `\npopulation: ${snapBefore.n} day folder(s) offered under ${ROOT} · ${exports_.length} computed a night export · movement ${population.status}` +
      (population.reason ? ` — ${population.reason}` : '')
  );
  const rule = ruleLine(population);
  if (rule) console.log(rule);
  /* Reduced coverage rides the verdict, by name (Tern batch 48 C4). A computed day with a failed
     EDF read stays in `checked`, and this block says it is not a full read. */
  const reduced = exports_.map((e) => e._day).filter((d) => readFailedDays.has(d));
  /* A NOT_RUN verdict carries `result: null` by contract, so the block rides a verdict that read. */
  if (population.result) population.result = Object.assign({}, population.result, { reducedCoverage: { unit: 'days', n: reduced.length, members: reduced, reason: 'edf-read-failed' } });
  if (reduced.length)
    console.log(
      `  ${reduced.length} computed day folder(s) are REDUCED COVERAGE — an EDF file failed to read: ${reduced.slice(0, 8).join(' · ')}${reduced.length > 8 ? ` · … (+${reduced.length - 8})` : ''}`
    );
  /* The exports, not their names — `notCovered` reads `row[key]`, and the day folder rides each
     export as `_day`. */
  const unscored = notCovered(snapBefore, exports_, { key: '_day' });
  if (unscored.length)
    console.log(`  ${unscored.length} offered day folder(s) produced no export, by name: ${unscored.slice(0, 8).join(' · ')}${unscored.length > 8 ? ` · … (+${unscored.length - 8})` : ''}`);
  if (unscored.length !== snapBefore.n - exports_.length) throw new Error(`population arithmetic: ${snapBefore.n} offered − ${exports_.length} scored ≠ ${unscored.length} unscored`);
  console.log('POPULATION ' + JSON.stringify(population));
  return population;
}

/* 🔴 THIS EXITED 0 OVER AN EMPTY CARD — the way a run that read every night exits. A harness that
   computed no export at all is not a weaker result, it is no result (§∅). */
process.exit(exitCodeFor(publishPopulation(), exports_.length));
