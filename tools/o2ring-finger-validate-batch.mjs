// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
// Batch real-data validation of the O2Ring finger-site round-trip (PPGDEX-O2RING-FINGER-SITE §6).
// Discovers every capture session with an O2Ring PPG + a paired H10 ECG + the ring's SPO2, matches
// each substantial PPG segment to the best-overlapping ECG, and runs the three-way HR comparison.
// One row per pair. NOT a CI gate (reads gitignored real captures) — an operator validation sweep.
//
//   node tools/o2ring-finger-validate-batch.mjs <dir> [<dir> ...]
import vm from 'node:vm';
import { readFileSync, readdirSync, statSync } from 'node:fs';

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { gitShort } from './verdict-emit.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the batch comparison below as signal —
   a flat rail is a plausible diastole, and no reader could tell it from one. `readRunsSidecar` names
   which of four things happened per stream, and the tally prints beside the numbers: §∅, an ABSENT
   sidecar is validity UNKNOWN for that stream, never a clean one. Most of this corpus predates the
   writer, so most streams read `absent` and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const Verdict = createRequire(import.meta.url)('../verdict.js');

/* ROOT is derived from THIS FILE's location, never hardcoded. Both O2Ring finger tools shipped with an
   absolute path to the author's throwaway worktree (`…/wt-fingerval`, `…/wt-fingerrt`) baked in. Those
   worktrees were removed the day they were made, so both tools have been UNRUNNABLE ANYWHERE since the
   commit that added them — including for the author — while two briefs cite them as the evidence for a
   hardware round-trip and for the ≥10-night tier call. Nothing caught it: they are operator sweeps over
   gitignored captures, so no gate runs them, and a tool that no gate runs is a tool nobody notices is
   dead. (ENGINE-VERIFICATION §0: a comment is not a measurement; a committed tool is not a working one.) */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;

function realm(files) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = { getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {}, appendChild() {} }), head: { appendChild() {} }, addEventListener() {} };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}
const P = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']).PPGDSP;
const E = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-registry.js', 'ecgdex-morph.js', 'ecgdex-dsp.js']).ECGDSP;
const CK = realm(['clock.js']).DexClock;

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
// cheap window read: the Phone-timestamp ISO of the first and last data rows (string-comparable, same-day/format)
function isoWindow(path) {
  const t = readFileSync(path, 'utf8');
  const nl = t.indexOf('\n');
  const first = t.slice(nl + 1, t.indexOf('\n', nl + 1)).split(';')[0];
  const lastNl = t.lastIndexOf('\n', t.length - 2);
  const last = t.slice(lastNl + 1).split(';')[0];
  return [first, last];
}
const overlapSec = (a, b) => {
  const lo = a[0] > b[0] ? a[0] : b[0],
    hi = a[1] < b[1] ? a[1] : b[1];
  if (lo >= hi) return 0;
  return (Date.parse(hi) - Date.parse(lo)) / 1000;
};

function beatsFromPPG(path) {
  const runsText = runsOf(path, 'PPG');
  const text = readFileSync(path, 'utf8');
  const rec = runsText ? P.parsePPG(text, { runsText }) : P.parsePPG(text);
  const res = P.analyze(rec);
  const out = [];
  const feet = res.footSec || [];
  for (let k = 1; k < feet.length; k++) {
    const dt = feet[k] - feet[k - 1];
    if (dt > 0.3 && dt < 2) out.push({ tMs: rec.t0Ms + feet[k] * 1000, hr: 60 / dt });
  }
  return { out, res, rec };
}
function beatsFromECG(path) {
  const runsText = runsOf(path, 'ECG');
  const text = readFileSync(path, 'utf8');
  const rec = runsText ? E.parseECG(text, { runsText }) : E.parseECG(text);
  const res = E.analyze(rec);
  const out = [];
  const pk = res.peaks || [];
  /* THE SHARED AXIS ARITHMETIC, NEVER A PRIVATE COPY. `t0 + i/fs` times every beat on one
   whole-file rate, and the H10's samples-per-counter-second is not one number: 130.027-130.033
   worn, 129.92-130.00 off the body, with no counter step and no sample lost. So the worn beats
   read fast by the off-body share of the file, and the ECG train walks away from the PPG trains
   by up to seconds a night (row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock).
   `rPeakTimesOnAxis` carries the one copy of that arithmetic, falls back per sample to the index
   form when a record has no counter, and throws when a device axis breaks sortedness.
   THE AXIS HERE STAYS `linear`, WHICH IS BYTE-IDENTICAL TO THE PRIVATE FORM THIS TOOL HELD. PR #5022
   routed these three and passed `counter`, which moved numbers that committed briefs quote. The
   module states the rule beside the function: each remaining tool's default is an owner and
   PAT-program decision, because a flip moves every number that tool published. So the route lands
   and the flip waits for that word, with the axis now requestable through the one copy. */
  /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
     This batch validator pins the axis at the call site and offers no `--ecg-axis` front door.
     The axis is `linear`, pinned here, so a flip of the program default leaves every number
        this tool published where it is. */
  const t = rPeakTimesOnAxis(rec, Float64Array.from(pk), { axis: 'linear' });
  for (let k = 1; k < t.length; k++) {
    const dt = (t[k] - t[k - 1]) / 1000;
    if (dt > 0.3 && dt < 2) out.push({ tMs: t[k], hr: 60 / dt });
  }
  return out;
}
function ringHRSeries(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const hdr = lines[0].split(',').map((h) => h.trim());
  const iT = hdr.indexOf('Time'),
    iP = hdr.indexOf('Pulse Rate');
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    if (c.length <= iP) continue;
    const ts = CK.parseTimestamp((c[iT] || '').trim(), { preferDMY: true });
    const hr = parseFloat(c[iP]);
    if (ts && isFinite(hr) && hr > 0) out.push({ tMs: ts.tMs, hr });
  }
  return out;
}

/* Accept a shell glob without dying on it. `captures/*` expands to the session directories AND any
   stray file beside them (`status.json` here), and `readdirSync` on a file throws ENOTDIR — so the
   obvious invocation killed the whole sweep before a single row printed. Filter, don't assume. */
/* 🔴 AND A ROOT IT CANNOT STAT IS NOT THE SAME FACT AS A FILE. The filter returned `false` for both,
   so a captures directory this machine could not open left the sweep with no row, no count and no
   name — the glob reason above is real and it does not extend to EACCES. Each argument now says why
   it is out, and the roots line below prints every reason. */
/* 🔴 AN UNKNOWN DASHED TOKEN IS STILL A TYPO, and the filter below would swallow it silently (row
   2026-10-21-two-tools-take-a-bare-argv-token-as-data-with-no-guard). Every bare token is a captures
   root, so the POSITIONS are this tool's interface and `positional: true` keeps all of them — it
   refuses only a dashed token this tool does not read. Without it `--limit 5` dropped out of `dirs`,
   `5` read as a root, and the sweep ran over everything while its caller believed it had asked for
   five. The refusal sits inside the entry guard: `process.argv` belongs to whoever is running, so a
   module-scope call would judge an importer's arguments. */
if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--selftest', '--verdict-sample'], positional: true }, { tool: 'o2ring-finger-validate-batch' });
}
const rootsGiven = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const rootsPassedOver = [];
const dirs = process.argv.slice(2).filter((d) => {
  if (d.startsWith('--')) return false;
  try {
    if (statSync(d).isDirectory()) return true;
    rootsPassedOver.push(`${d}: not a directory`);
    return false;
  } catch (e) {
    rootsPassedOver.push(`${d}: ${e.code || e.message}`);
    return false;
  }
});
/* ── CHEAP EXITS BEFORE THE CORPUS IS TOUCHED ─────────────────────────────────────────────────────────
   `--verdict-sample` is what `tools/verdict-adoption.mjs --check` RUNS to read this tool's object (an
   adoption the gate cannot read is a claim, per its own message), and `--selftest` carries the plants.
   Both must answer without a capture directory, so they sit above the arg check. `gateVerdict` is a
   function DECLARATION and therefore hoisted, so it is callable here though it reads better at the tail
   beside the print it explains. */
if (process.argv.includes('--verdict-sample')) {
  /* A representative object, not a measurement: the shape a real run emits, with the batch counts of the
     documented sweep (88/92) so a reader sees the UNKNOWN in its natural setting. */
  console.log(JSON.stringify(gateVerdict({ pass: 88, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: gitShort() })));
  process.exit(0);
}
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  let bad = 0,
    good = 0;
  const ok = (name, cond, detail) => {
    console.log((cond ? '  ✓ ' : '  ✕ ') + name + (detail ? '  — ' + detail : ''));
    if (cond) good++;
    else bad++;
  };
  /* PLANT 1 · no stated bar ⇒ UNKNOWN, never PASS. This is the row's whole point: `N/M` read as a pass. */
  const noBar = gateVerdict({ pass: 92, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: null });
  ok('PLANT · a batch with NO stated aggregate bar is UNKNOWN, not PASS', noBar.status === 'UNKNOWN', 'got ' + noBar.status);
  ok(
    'PLANT · …even when every pair passes (92/92) — a clean batch cannot talk itself into a bar',
    noBar.status === 'UNKNOWN' && /no pre-stated aggregate criterion/.test(noBar.reason || ''),
    noBar.reason || 'no reason'
  );
  /* PLANT 2 · one failing pair still cannot read PASS. Under a stated bar it is judged; with none it stays
     UNKNOWN. Both halves asserted, because "not PASS" is satisfied by FAIL too and that would be the wrong
     answer when no bar exists. */
  const oneFail = gateVerdict({ pass: 91, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: null });
  ok('PLANT · a batch with one failing pair does not read PASS', oneFail.status !== 'PASS', 'got ' + oneFail.status);
  ok('PLANT · …and it is UNKNOWN rather than FAIL, because no bar exists to fail against', oneFail.status === 'UNKNOWN', 'got ' + oneFail.status);
  /* CONTROL · the seam works, so UNKNOWN is a statement about the DOC and not about this code. */
  const withBar = gateVerdict({ pass: 91, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: null, aggregateBar: { minFraction: 0.95 } });
  ok('CONTROL · given a bar, the tool decides (91/92 ≥ 0.95 ⇒ PASS)', withBar.status === 'PASS', 'got ' + withBar.status);
  const underBar = gateVerdict({ pass: 80, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: null, aggregateBar: { minFraction: 0.95 } });
  ok('CONTROL · and fails below it (80/92 < 0.95 ⇒ FAIL)', underBar.status === 'FAIL', 'got ' + underBar.status);
  ok(
    'CONTROL · a bar is never inferred from the batch — the same counts give UNKNOWN without one',
    gateVerdict({ pass: 80, tot: 92, errs: 0, medianDeltaRing: 0.4, commit: null }).status === 'UNKNOWN'
  );
  /* NOT_RUN · no eligible pair examined nothing; it must not read as a clean batch. */
  const none = gateVerdict({ pass: 0, tot: 0, errs: 3, medianDeltaRing: null, commit: null });
  ok('no eligible pair ⇒ NOT_RUN with checked:0, never PASS', none.status === 'NOT_RUN' && none.population.checked === 0, none.status + ' checked=' + none.population.checked);
  ok(
    'every emitted object validates under verdict.js',
    [noBar, oneFail, withBar, underBar, none].every((v) => Verdict.validate(v).ok)
  );
  /* SHRIKE 590 · the population is the OFFER. 12 offered, 3 scored, 1 errored: eligible 12, not 4. */
  const offeredV = gateVerdict({ pass: 3, tot: 3, errs: 1, medianDeltaRing: 0.4, commit: null, offered: 12 });
  ok(
    '590 S1 · eligible is the offer (12), checked the scored pairs (3), and they add up',
    offeredV.population.eligible === 12 && offeredV.population.checked === 3 && offeredV.population.excluded === 9,
    JSON.stringify(offeredV.population)
  );
  const offeredNone = gateVerdict({ pass: 0, tot: 0, errs: 2, medianDeltaRing: null, commit: null, offered: 5 });
  ok(
    '590 S3 · an offer of 5 that scored nothing is NOT_RUN over eligible 5',
    offeredNone.status === 'NOT_RUN' && offeredNone.population.eligible === 5 && offeredNone.population.excluded === 5,
    JSON.stringify(offeredNone.population)
  );
  const idn = offerIdentity(
    { ppg: 8, inIncompleteRoots: 1 },
    [
      { file: 'a', dR: 1 },
      { file: 'b', err: 'x' }
    ],
    [{ skip: 'unreadable' }, { skip: 'unpartnered' }, { skip: 'no-beats' }, { skip: 'no-window' }, { skip: 'no-feet' }]
  );
  ok(
    '590 S1 · the named parts sum to the offer',
    idn.holds === true && idn.scored === 1 && idn.errored === 1 && idn.unreadable === 1 && idn.noFeet === 1 && idn.inIncompleteRoots === 1,
    JSON.stringify(idn)
  );
  ok(
    '590 · both offer-based objects validate under verdict.js',
    [offeredV, offeredNone].every((v) => Verdict.validate(v).ok)
  );
  ok('1086 · an absent foot list is null, never zero feet', footList({}) === null && footList(null) === null && footList({ footSec: [1, 2] }).length === 2);
  ok('590 S1 · a file left out breaks the identity', offerIdentity({ ppg: 8, inIncompleteRoots: 1 }, [{ file: 'a' }], []).holds === false);
  /* The summary line is the format `tools/selftest-all.mjs` parses — it refused the first version with
     "end its selftest with `all <N> selftests passed`", so a tool whose assertions all pass can still be
     reported as green-but-uncountable, which is how a tool quietly losing its selftest would hide. */
  console.log(bad ? '✕ ' + bad + ' of ' + (good + bad) + ' selftests failed' : '✓ all ' + good + ' selftests passed');
  process.exit(bad ? 1 : 0);
}
if (!dirs.length) {
  /* NAME WHAT WAS PASSED OVER. An argument that is not a directory, or one whose stat threw, is
     already held in `rootsPassedOver` with its reason — a bare "no directories given" over a run that
     WAS given an argument tells the reader the opposite of what happened. */
  console.error(
    'no directories given — usage: node tools/o2ring-finger-validate-batch.mjs <captures-dir> [...]' +
      (rootsPassedOver.length ? `\n  ${rootsGiven.length} argument(s) given, all passed over: ${rootsPassedOver.join('; ')}` : '')
  );
  process.exit(2);
}
/* ── THE POPULATION IS PER ROOT, BECAUSE THE SWEEP IS MULTI-ROOT ─────────────────────────────────
   `snapshotEntries` reads ONE root, so a single snapshot over the first argument would publish one
   directory's listing as the whole sweep's population (row
   2026-10-28-the-multi-root-enumerators-need-a-census-not-a-night-snapshot). One snapshot per root,
   then the roots line states how many were offered and which are out, and each root publishes its
   own stability verdict at the tail. The lister carries a NAME so the published rule is not null,
   and the loop reads the snapshot's own members rather than taking a second listing — two reads of
   one directory can disagree, and then no figure names which one it was taken over. */
const listRingCaptureFiles = (root) => readdirSync(root);
const POP = { list: listRingCaptureFiles, unit: 'capture-files' };
const opening = dirs.map((d) => ({ dir: d, snap: snapshotEntries(d, POP) }));
for (const o of opening) if (!o.snap.ok) rootsPassedOver.push(`${o.dir}: ${o.snap.reason}`);
const walkable = opening.filter((o) => o.snap.ok);
console.log(`roots: ${rootsGiven.length} given, ${walkable.length} walked` + (rootsPassedOver.length ? `, ${rootsPassedOver.length} out (${rootsPassedOver.join('; ')})` : ', none out'));
if (!walkable.length) {
  console.error('no captures directory could be enumerated — usage: node tools/o2ring-finger-validate-batch.mjs <captures-dir> [...]');
  process.exit(2);
}
const rows = [];
/* ── EVERY OFFERED PPG FILE LEAVES ONE NAMED TRACE (Shrike 590 S1) ──────────────────────────────────
   A file is scored, errors, or lands in `skips` with ONE reason: `unreadable` (its window read threw),
   `unpartnered` (no ECG or SpO₂ inside 45 s), `no-beats` (a source gave no beat, or none inside the
   common window) or `no-window` (the three beat trains share no span). The read error and the empty
   result used to share one `windowless` counter, so an EACCES read the same as a quiet night.
   `offerIdentity` then states that the parts sum to the offer. */
const offer = { ppg: 0, rootsMissingAKind: [], inIncompleteRoots: 0 };
const skips = [];
for (const { dir: d, snap } of walkable) {
  const files = snap.members.map((f) => join(d, f));
  const ppgs = files.filter((f) => /O2Ring.*_PPG\.txt$/.test(f) && statSync(f).size > 200000);
  const ecgs = files.filter((f) => /H10.*_ECG\.txt$/.test(f) && statSync(f).size > 200000);
  const spo2s = files.filter((f) => /O2Ring.*_SPO2\.csv$/.test(f));
  offer.ppg += ppgs.length;
  if (!ppgs.length || !ecgs.length || !spo2s.length) {
    offer.inIncompleteRoots += ppgs.length;
    offer.rootsMissingAKind.push(
      `${d.split('/').pop()}: ${[!ppgs.length && 'no PPG over 200 kB', !ecgs.length && 'no ECG over 200 kB', !spo2s.length && 'no SpO₂ csv'].filter(Boolean).join(' and ')}`
    );
    continue;
  }
  const ecgWin = ecgs.map((f) => ({ f, w: isoWindow(f) }));
  const spoWin = spo2s.map((f) => ({
    f,
    w: (() => {
      const l = readFileSync(f, 'utf8').split(/\r?\n/);
      const p = (s) => {
        const m = CK.parseTimestamp((s.split(',')[0] || '').trim(), { preferDMY: true });
        return m ? new Date(m.tMs).toISOString().slice(0, 19) : null;
      };
      return [p(l[1] || ''), p(l[l.length - 2] || l[l.length - 1] || '')];
    })()
  }));
  for (const pf of ppgs) {
    let pw;
    try {
      pw = isoWindow(pf);
    } catch (e) {
      skips.push({ sess: d, file: pf, skip: 'unreadable', code: e.code || String(e.message).slice(0, 40) });
      continue;
    }
    const be = ecgWin.map((e) => ({ ...e, ov: overlapSec(pw, e.w) })).sort((a, b) => b.ov - a.ov)[0];
    if (!be || be.ov < 45) {
      skips.push({ sess: d, file: pf, skip: 'unpartnered', partner: 'ECG' }); // need a real shared window
      continue;
    }
    const bs = spoWin.map((s) => ({ ...s, ov: s.w[0] && s.w[1] ? overlapSec(pw, s.w) : 0 })).sort((a, b) => b.ov - a.ov)[0];
    if (!bs || bs.ov < 45) {
      skips.push({ sess: d, file: pf, skip: 'unpartnered', partner: 'SpO2' });
      continue;
    }
    let pB, eB, rB;
    try {
      pB = beatsFromPPG(pf);
      eB = beatsFromECG(be.f);
      rB = ringHRSeries(bs.f);
    } catch (err) {
      rows.push({ sess: d, file: pf.split('/').pop().slice(-22), err: String(err).slice(0, 60) });
      continue;
    }
    const lo = Math.max(pB.out[0]?.tMs ?? Infinity, eB[0]?.tMs ?? Infinity, rB[0]?.tMs ?? Infinity);
    const hi = Math.min(pB.out.at(-1)?.tMs ?? -Infinity, eB.at(-1)?.tMs ?? -Infinity, rB.at(-1)?.tMs ?? -Infinity);
    if (!pB.out.length || !eB.length || !rB.length) {
      skips.push({ sess: d, file: pf, skip: 'no-beats', empty: [!pB.out.length && 'PPG', !eB.length && 'ECG', !rB.length && 'ring'].filter(Boolean).join('+') });
      continue;
    }
    if (!(hi > lo)) {
      skips.push({ sess: d, file: pf, skip: 'no-window' });
      continue;
    }
    const win = (a) => a.filter((x) => x.tMs >= lo && x.tMs <= hi).map((x) => x.hr);
    const mP = median(win(pB.out)),
      mE = median(win(eB)),
      mR = median(win(rB));
    if (mP == null || mE == null || mR == null) {
      skips.push({ sess: d, file: pf, skip: 'no-beats', empty: 'inside the common window' });
      continue;
    }
    /* An absent foot list is not zero feet (Shrike 1086). The pair is skipped with its own name. */
    const feetArr = footList(pB.res);
    if (feetArr == null) {
      skips.push({ sess: d, file: pf, skip: 'no-feet' });
      continue;
    }
    rows.push({
      sess: d.replace(homedir() + '/', ''),
      file: pf.split('/').pop().slice(-22),
      winSec: Math.round((hi - lo) / 1000),
      mP,
      mE,
      mR,
      dR: Math.abs(mP - mR),
      dE: Math.abs(mP - mE),
      feet: feetArr.length,
      single: pB.res.ledSingleChannel,
      led: pB.res.ledAgreementPct
    });
  }
}

console.log('=== O2Ring finger-site round-trip — REAL-DATA VALIDATION SWEEP ===\n');
console.log('sess/day       win(s)  PPG-HR  ring-HR  ECG-HR   Δring  ΔECG  feet  single  led   verdict');
let pass = 0,
  tot = 0;
for (const r of rows) {
  if (r.err) {
    console.log(`  ${r.sess}  ${r.file}  ERR ${r.err}`);
    continue;
  }
  tot++;
  const ok = r.dR <= 3 && r.dE <= 3 && r.feet > 10;
  if (ok) pass++;
  const day = r.sess.split('/').pop();
  console.log(
    `${day}   ${String(r.winSec).padStart(5)}  ${r.mP.toFixed(1).padStart(5)}  ${r.mR.toFixed(1).padStart(6)}  ${r.mE.toFixed(1).padStart(6)}   ${r.dR.toFixed(1).padStart(4)}  ${r.dE.toFixed(1).padStart(4)}  ${String(r.feet).padStart(4)}  ${String(r.single).padStart(5)}  ${String(r.led).padStart(4)}   ${ok ? 'PASS' : 'FAIL'}`
  );
}
/* 0/0 IS NOT A PASS LINE (Shrike 590 S3). With no scored pair the sentence says so. */
console.log(tot ? `\n${pass}/${tot} pairs PASS (both Δ ≤ 3 bpm, feet detected).` : '\nno pair was scored — nothing to PASS or FAIL.');
const ledger = offerIdentity(offer, rows, skips);
/* ── WHAT THE SWEEP WAS OFFERED, beside what it scored (§∅ — reduced coverage annotates) ──────────
   Every `continue` above removes an offered PPG file for its own reason, and the batch line counts
   only the survivors. Named here so the two numbers can be read together. */
console.log(
  `  population: ${ledger.offered} PPG file(s) over 200 kB offered by ${walkable.length} walked root(s); ${ledger.scored} scored, ${ledger.errored} errored, ` +
    `${ledger.unreadable} unreadable, ${ledger.unpartnered} without an ECG or SpO₂ partner inside 45 s, ${ledger.noBeats} with no beats, ${ledger.noWindow} without a common window, ${ledger.noFeet} with no foot list, ` +
    `${ledger.inIncompleteRoots} in a root that lacked a whole kind` +
    (offer.rootsMissingAKind.length ? ` (${offer.rootsMissingAKind.join('; ')})` : '') +
    (ledger.holds ? '' : ` — ⚠ the parts sum to ${ledger.sum}, not ${ledger.offered}`)
);
for (const k of skips)
  console.log(`  skip ${k.skip.padEnd(11)} ${k.file.split('/').pop().slice(-22)}${k.code ? '  ' + k.code : ''}${k.partner ? '  no ' + k.partner : ''}${k.empty ? '  ' + k.empty : ''}`);
for (const { dir: d, snap } of walkable) {
  const population = populationVerdict(snap, snapshotEntries(d, POP), { tool: 'tools/o2ring-finger-validate-batch.mjs', evidence: ['tools/o2ring-finger-validate-batch.mjs'] });
  const rule = ruleLine(population);
  if (rule) console.log(`  ${rule}`);
  const validity = validityLine(VALIDITY);
  if (validity) console.log(`  ${validity}`);
  console.log(`POPULATION ${JSON.stringify(population)}`);
}

/* ── ONE tepna.verdict/1, AND IT SAYS UNKNOWN (CLAUDE.md §🧾) ──────────────────────────────────────────
   PRE-STATED CRITERION, with its source:
     · PER PAIR — `|PPG − ring| ≤ 3 bpm` AND `|PPG − ECG| ≤ 3 bpm` AND `feet > 10`. Exact, and it is the
       rule the per-pair column already applies; source `docs/O2RING-FINGER-ROUNDTRIP-2026-07-20.md`
       §"Validation sweep — not one session, ninety-two".
     · AGGREGATE — **none exists**. That same doc records the accepted run as 88/92 and attributes each of
       the four non-passes to the reference side individually (a ring field reading 70 where PpgDex tracked
       the ECG; two short/noisy ECG clips; one flat ECG that parseECG refused). It states a MEASUREMENT of
       that batch, not a bar for future batches.

   🔴 SO THE BATCH-LEVEL STATUS IS UNKNOWN, and inventing a bar here would be the one thing the contract
   forbids: "a threshold derived from the data it judges emits status: UNKNOWN with that as the reason"
   (VERDICT-CONTRACT §criterion). An all-pairs rule would also CONVICT the run the doc ratified — a
   post-hoc band in reverse — and a fraction chosen to clear 88/92 would be a band fitted to its own
   evidence. The bar belongs in that doc (a fraction, or "every non-pass attributed to the reference
   side"), authored by whoever owns the finger-path claim; until then this tool decides per pair and says
   so, which is strictly more than the bare `N/M` it printed before.
   Residue 2026-09-22-finger-validate-batch-has-no-aggregate-bar.

   Pure and exported so the plants can drive it without a capture corpus. */
/** The offer, split into parts that must sum to it. PURE. `holds` is false when a file was counted
 *  twice or left out — the identity is printed beside the population line. */
export function offerIdentity(offerIn, rowsIn, skipsIn) {
  const by = (k) => skipsIn.filter((x) => x.skip === k).length;
  const errored = rowsIn.filter((r) => r.err).length;
  const parts = {
    scored: rowsIn.length - errored,
    errored,
    unreadable: by('unreadable'),
    unpartnered: by('unpartnered'),
    noBeats: by('no-beats'),
    noWindow: by('no-window'),
    noFeet: by('no-feet'),
    inIncompleteRoots: offerIn.inIncompleteRoots
  };
  const sum = Object.values(parts).reduce((a, b) => a + b, 0);
  return { offered: offerIn.ppg, ...parts, sum, holds: sum === offerIn.ppg };
}

/** The PPG result's foot list, or null when the result carries none (Shrike 1086). PURE. */
export function footList(res) {
  return res && Array.isArray(res.footSec) ? res.footSec : null;
}

/* `offered`, when given, is the population's `eligible`: every PPG file the walk offered (Shrike 590
   S1). `checked` is the scored pairs and `excluded` the rest, so the object describes the whole offer
   and not only the survivors. Without it the older `tot + errs` form holds, for the sample and for
   callers that predate the ledger. */
export function gateVerdict({ pass: nPass, tot: nTot, errs, medianDeltaRing, commit, at, aggregateBar, offered }) {
  const producedBy = { tool: 'tools/o2ring-finger-validate-batch.mjs', commit: commit == null ? null : commit };
  if (commit == null) producedBy.commitReason = 'not run inside a git checkout';
  /* `aggregateBar` is a seam for the day the doc states one — NOT a default. Absent ⇒ UNKNOWN. It is
     never derived from nPass/nTot here, and the plant below asserts that a batch cannot talk itself into
     a bar. */
  const decided = aggregateBar && typeof aggregateBar.minFraction === 'number';
  const status = nTot === 0 ? 'NOT_RUN' : decided ? (nPass / nTot >= aggregateBar.minFraction ? 'PASS' : 'FAIL') : 'UNKNOWN';
  const v = Verdict.make({
    gate: 'o2ring-finger-validate-batch',
    status,
    population: (() => {
      const eligible = Number.isInteger(offered) && offered >= nTot ? offered : nTot + errs;
      const checked = status === 'NOT_RUN' ? 0 : nTot;
      return { checked, eligible, excluded: eligible - checked };
    })(),
    criterion: decided
      ? { name: 'pairs_passing_fraction', threshold: aggregateBar.minFraction, unit: 'fraction', direction: 'gte' }
      : { name: 'pairs_passing_fraction', threshold: null, thresholdReason: 'no batch-level bar was pre-stated', unit: 'fraction', direction: 'gte' },
    result: status === 'NOT_RUN' ? null : { pairsPass: nPass, pairsTotal: nTot, pairsErrored: errs, medianAbsDeltaRing: medianDeltaRing == null ? null : medianDeltaRing },
    evidence: ['tools/o2ring-finger-validate-batch.mjs', 'docs/O2RING-FINGER-ROUNDTRIP-2026-07-20.md'],
    reason:
      status === 'NOT_RUN'
        ? 'no eligible pair: no capture session on disk carried an O2Ring PPG with a paired H10 ECG and the ring SPO2'
        : status === 'UNKNOWN'
          ? 'no pre-stated aggregate criterion — the per-pair rule is exact, but docs/O2RING-FINGER-ROUNDTRIP-2026-07-20.md records 88/92 as a measurement and states no batch-level bar. Deriving one from this batch would be a threshold taken from the data it judges.'
          : status === 'FAIL'
            ? nPass +
              ' of ' +
              nTot +
              ' pairs passed (' +
              (nTot ? (nPass / nTot).toFixed(3) : '0') +
              '), below the stated bar of ' +
              aggregateBar.minFraction +
              ' — short by ' +
              (nTot ? (aggregateBar.minFraction - nPass / nTot).toFixed(3) : '0')
            : null,
    producedBy,
    at: (at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('o2ring-finger-validate-batch produced an invalid verdict: ' + chk.errors.join('; '));
  return v;
}

const _errs = ledger.errored + ledger.unreadable;
const _dRs = rows
  .filter((r) => !r.err)
  .map((r) => r.dR)
  .sort((a, b) => a - b);
const _med = _dRs.length ? (_dRs.length % 2 ? _dRs[_dRs.length >> 1] : (_dRs[(_dRs.length >> 1) - 1] + _dRs[_dRs.length >> 1]) / 2) : null;
console.log('\nVERDICT (tepna.verdict/1) ' + JSON.stringify(gateVerdict({ pass, tot, errs: _errs, medianDeltaRing: _med, commit: gitShort(), offered: ledger.offered })));

/* ── A SWEEP THAT WAS OFFERED NOTHING EXITS 2 (§∅) ───────────────────────────────────────────────
   Every walked root enumerated and not one held a PPG file over the floor, so there was no
   population to score and the NOT_RUN above is the whole run; exiting 0 would give a sweep that
   examined nothing a complete sweep's status. A root that DID offer files, none of them eligible, is
   a different fact: the offer is printed beside the figure and the batch keeps its own exit. */
if (!offer.ppg) {
  console.error(`✕ no PPG file over 200 kB under any of the ${walkable.length} walked root(s) — nothing was offered to score`);
  process.exit(2);
}
/* ── AN OFFER THAT SCORED NOTHING EXITS 2 AS WELL (Shrike 590 S3) ────────────────────────────────
   The guard above tested the offer, so 12 offered files that all errored or found no partner exited 0
   under a NOT_RUN verdict. The exit now follows what was SCORED, and the reasons print split. */
if (!tot) {
  console.error(
    `✕ ${ledger.offered} PPG file(s) offered and not one pair scored — ${ledger.errored} errored, ${ledger.unreadable} unreadable, ` +
      `${ledger.unpartnered} unpartnered, ${ledger.noBeats} with no beats, ${ledger.noWindow} without a common window, ${ledger.noFeet} with no foot list, ${ledger.inIncompleteRoots} in a root that lacked a whole kind`
  );
  process.exit(2);
}
