#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * resp-cardiac-suppression-e8.mjs — MOTIONDEX-RESPIRATORY-RATE-FOLLOWUPS §8
 * ------------------------------------------------------------------------------------------------
 * §8 names cardiac suppression as "the highest-value untried improvement": an adaptive notch at the
 * measured f_HR and 2f_HR on the H10's accelerometer, free because the ECG is co-recorded on the same
 * strap. It also supplies its own caveat, and the caveat is the reason this tool exists rather than a
 * notch:
 *
 *     "the shipped 4th-order zero-phase band-pass already attenuates -36.6 dB at 0.8 Hz, better than
 *      the literature synthesis's own recommendation, so the gain may be small — MEASURE BEFORE
 *      BUILDING."
 *
 * WHAT IS ACTUALLY BEING ASKED. A notch can only help if cardiac energy survives into the band the
 * estimator reads. `respChannel` band-passes 0.13-0.5 Hz (4th order each way, applied zero-phase by
 * filtfilt, so effectively 8th order) on a 5 Hz grid. The cardiac fundamental for this corpus sits at
 * 0.83-1.0 Hz (50-60 bpm) — ABOVE the 0.5 Hz corner, not inside the passband. So the question is not
 * "is the heart visible in the accelerometer" (it is, that is what seismocardiography reads) but "how
 * much of it is left AFTER the filter the estimator already applies". That is a ratio, and it is
 * measurable without building anything.
 *
 * SO THIS MEASURES, per H10 ACC FILE (never per night — one night can hold several):
 *   f_HR         from the paired H10 ECG (shipped ECGDSP detector, median RR) — the true rate, not a
 *                spectral guess off the accelerometer, which would be circular
 *   before/after cardiac power at f_HR and 2f_HR relative to the respiratory peak, on the SAME
 *                projection, with and without the shipped band-pass
 * A notch is worth building only if the AFTER ratio is high enough that removing it could move an
 * estimate. If cardiac is already tens of dB below the respiratory peak, no notch can recover
 * anything, and §8's own caveat is confirmed rather than assumed.
 *
 * WHY THE RATIO AND NOT THE ABSOLUTE POWER: the estimator picks a spectral PEAK in 0.13-0.5 Hz. What
 * can corrupt it is another peak comparable in height, not absolute energy somewhere in the record.
 *
 * SHIPPED CODE ONLY — MotionDex's `parseSensorXYZ`, RespAccAnalysis' own `respChannel` / `toGrid` /
 * `butterSOS` / `filtfilt`, ECGDSP's detector. The only new code is the periodogram, exercised
 * corpus-free by `--selftest` against planted sinusoids of known ratio.
 *
 * USAGE
 *   node tools/resp-cardiac-suppression-e8.mjs --dir <captures> [--max-nights 12]
 *   node tools/resp-cardiac-suppression-e8.mjs --selftest
 *   node tools/resp-cardiac-suppression-e8.mjs --verdict-sample   # the population verdict the adoption gate reads
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { median, quantile } from './ppi-match.mjs';
import { capByNights, coverageIdentity, gitCommitOf, headNightKeyWith, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d;
};
const SELFTEST = has('--selftest');
const DIR = opt('--dir', null);
const ACC_UNIT = 'H10 ACC files';
const MAX_NIGHTS = +opt('--max-nights', 12);

const FSC = 5; // Hz — RespAccAnalysis' common grid (its own _const.FSC; asserted at run time)
const RESP_LO = 0.13,
  RESP_HI = 0.5; // the band respChannel passes and the estimator reads

/* ── Welch periodogram. Hann-windowed, 50 % overlap, mean-removed per segment. Returns
      { f:[Hz], p:[power] }. Written here rather than borrowed because nothing in the spine exposes a
      PSD, and a 600-point DFT per segment is cheap at 5 Hz. ─────────────────────────────────────── */
export function welch(x, fs, segSec) {
  const n = Math.min(x.length, Math.max(64, Math.round((segSec || 120) * fs)));
  const step = Math.max(1, Math.floor(n / 2));
  const nf = Math.floor(n / 2) + 1;
  const acc = new Float64Array(nf);
  let segs = 0;
  const w = new Float64Array(n);
  let wp = 0;
  for (let i = 0; i < n; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    wp += w[i] * w[i];
  }
  for (let s = 0; s + n <= x.length; s += step) {
    let m = 0;
    for (let i = 0; i < n; i++) m += x[s + i];
    m /= n;
    for (let k = 0; k < nf; k++) {
      let re = 0,
        im = 0;
      const c = (-2 * Math.PI * k) / n;
      for (let i = 0; i < n; i++) {
        const v = (x[s + i] - m) * w[i];
        re += v * Math.cos(c * i);
        im += v * Math.sin(c * i);
      }
      acc[k] += (re * re + im * im) / (fs * wp);
    }
    segs++;
  }
  if (!segs) return null;
  const f = new Float64Array(nf),
    p = new Float64Array(nf);
  for (let k = 0; k < nf; k++) {
    f[k] = (k * fs) / n;
    p[k] = acc[k] / segs;
  }
  return { f, p };
}

/* peak power inside [lo,hi], and the frequency it sits at */
export function bandPeak(psd, lo, hi) {
  let best = -1,
    bf = null;
  for (let k = 0; k < psd.f.length; k++) {
    if (psd.f[k] < lo || psd.f[k] > hi) continue;
    if (psd.p[k] > best) {
      best = psd.p[k];
      bf = psd.f[k];
    }
  }
  return best < 0 ? null : { power: best, hz: bf };
}

/* power at a target frequency, taken as the max within +/- tol so a slightly-drifting HR is not
   missed by landing between bins */
export function powerAt(psd, hz, tol) {
  return bandPeak(psd, hz - (tol || 0.03), hz + (tol || 0.03));
}

/* A RATIO WITH NO POWER IS AN ABSENCE, NOT A FLOOR (Shrike report 671 F1). The old guard
   `Math.max(r, 1e-30)` turned a bin with no power into −300 dB, and that reading joined the same
   median as a measured −80 dB. A ratio that is not a finite positive number now reads null, and
   every summary below counts it apart. */
const db = (r) => (Number.isFinite(r) && r > 0 ? 10 * Math.log10(r) : null);

/* ONE STRATUM, ITS OWN POPULATION. The median and IQR run over the finite readings only, and the
   summary carries how many files gave one and how many did not. */
function stratumSummary(vals) {
  const have = vals.filter((v) => Number.isFinite(v));
  if (!have.length) return { n: 0, absent: vals.length, median: null, q1: null, q3: null };
  return { n: have.length, absent: vals.length - have.length, median: median(have), q1: quantile(have, 0.25), q3: quantile(have, 0.75) };
}

/* THE WORST RATIO PER STRATUM (Shrike report 671 S2). The headline took one maximum over the f_HR
   and the 2f_HR columns together, so it ran over twice the files it named. Each stratum now keeps
   its own maximum and its own n. */
function worstOf(rows, key) {
  const have = rows.map((r) => r[key]).filter((v) => Number.isFinite(v));
  return have.length ? { db: Math.max(...have), n: have.length } : { db: null, n: 0 };
}

/* ════════════════════════════════════════════ SELFTEST ═════════════════════════════════════════ */
function selftest() {
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? '  ok   ' : '  FAIL ') + m);
    if (!c) fail++;
  };
  const fs = FSC,
    dur = 600;
  const n = fs * dur;
  // planted: respiration 0.25 Hz amplitude 1, cardiac 1.0 Hz amplitude 0.1 -> power ratio -20 dB
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    x[i] = Math.sin(2 * Math.PI * 0.25 * t) + 0.1 * Math.sin(2 * Math.PI * 1.0 * t);
  }
  const psd = welch(x, fs, 120);
  ok(!!psd, 'welch returns a spectrum');
  const rp = bandPeak(psd, RESP_LO, RESP_HI);
  ok(rp && Math.abs(rp.hz - 0.25) < 0.02, `the respiratory peak is found at ${rp ? rp.hz.toFixed(3) : 'n/a'} Hz (planted 0.25)`);
  const cp = powerAt(psd, 1.0, 0.03);
  const ratio = db(cp.power / rp.power);
  ok(Math.abs(ratio - -20) < 1.5, `the planted -20 dB cardiac:respiratory ratio measures ${ratio.toFixed(1)} dB`);

  // a pure respiratory signal must show essentially nothing at 1 Hz
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = Math.sin((2 * Math.PI * 0.25 * i) / fs);
  const psd2 = welch(y, fs, 120);
  ok(db(powerAt(psd2, 1.0, 0.03).power / bandPeak(psd2, RESP_LO, RESP_HI).power) < -60, 'a cardiac-free signal reads far below -60 dB at f_HR');

  // and the measurement must not be fooled by a peak OUTSIDE the respiratory band
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) z[i] = 5 * Math.sin((2 * Math.PI * 1.0 * i) / fs) + Math.sin((2 * Math.PI * 0.25 * i) / fs);
  const psd3 = welch(z, fs, 120);
  ok(Math.abs(bandPeak(psd3, RESP_LO, RESP_HI).hz - 0.25) < 0.02, 'a large 1 Hz peak does not become the respiratory peak — the band is respected');
  ok(db(powerAt(psd3, 1.0, 0.03).power / bandPeak(psd3, RESP_LO, RESP_HI).power) > 10, '…and it is correctly reported as a POSITIVE cardiac:respiratory ratio');

  ok(db(0) === null, 'a ratio with no power reads null, not a -300 dB floor');
  ok(db(Number.NaN) === null && db(-1) === null, 'a ratio that is not a positive number reads null');
  ok(Math.abs(db(0.01) - -20) < 1e-9, 'a positive ratio still reads in dB');
  const sm = stratumSummary([-20, null, -10, -30]);
  ok(sm.n === 3 && sm.absent === 1 && sm.median === -20, `a stratum counts its absent readings apart (${JSON.stringify(sm)})`);
  const none = stratumSummary([null, null]);
  ok(none.n === 0 && none.absent === 2 && none.median === null, 'a stratum with no reading has a null median, not a zero');
  const strata = [
    { aF: -40, a2: -5 },
    { aF: -35, a2: null }
  ];
  const wF = worstOf(strata, 'aF');
  const w2 = worstOf(strata, 'a2');
  ok(wF.db === -35 && wF.n === 2, `the f_HR worst runs over its own files (${JSON.stringify(wF)})`);
  ok(w2.db === -5 && w2.n === 1, `the 2f_HR worst runs over its own files (${JSON.stringify(w2)})`);
  ok(worstOf([], 'aF').db === null, 'no file gives no worst, not a number');

  console.log(fail ? `\nselftest: ${fail} FAILURE(S)` : '\nselftest: all green');
  return fail;
}

if (SELFTEST) process.exit(selftest() ? 1 : 0);

/* THE SAMPLE THE ADOPTION GATE READS (§🧾, `tools/verdict-adoption.json`): this tool's population
   verdict over ONE FABRICATED population, listed by a closure, so the object is complete, the corpus
   is never touched and the shape cannot drift from `snapshotEntries`. */
function verdictSample() {
  const at = '2026-10-30T00:00:00Z';
  const snap = snapshotEntries('uploads/sample', { list: () => ['sample-a', 'sample-b'], unit: ACC_UNIT, at });
  return populationVerdict(snap, snap, { tool: 'tools/resp-cardiac-suppression-e8.mjs', at, evidence: ['tools/resp-cardiac-suppression-e8.mjs'] });
}
export { verdictSample };
if (has('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
if (!DIR) {
  console.error('need --dir <captures>  (or --selftest)');
  process.exit(2);
}

/* ═══════════════════════════════════════════ CORPUS RUN ════════════════════════════════════════ */
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;
function realm(files) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    documentElement: { outerHTML: '' }
  };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}
const Mr = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'motiondex-registry.js', 'motiondex-dsp.js']);
const M = Mr.MotionDSP || Mr.MOTIONDSP || Mr.MotionDex;
const A = realm(['resp-acc-analysis.js']).RespAccAnalysis;
const E = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-registry.js', 'ecgdex-morph.js', 'ecgdex-dsp.js']).ECGDSP;
if (!M || typeof M.parseSensorXYZ !== 'function') {
  console.error('MotionDex parseSensorXYZ unavailable — cannot parse the H10 ACC stream');
  process.exit(2);
}
if (A._const.FSC !== FSC) {
  console.error(`grid mismatch: RespAccAnalysis FSC=${A._const.FSC}, this tool assumes ${FSC}`);
  process.exit(2);
}

const walk = (d, o = []) => {
  try {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, o);
      else o.push({ p, size: st.size });
    }
  } catch (_e) {}
  return o;
};
const ACC_RE = /H10.*_ACC\.txt$/i;

/* THE LISTER IS THE POPULATION RULE, AND IT CARRIES A NAME ON PURPOSE. `snapshotEntries` publishes
   `rule: null` for an inline arrow (`corpus-scope.mjs:329`), which would state that nobody chose the
   rule this run applied. The unit is a FILE, not a night: `--dir` is a capture tree and not the
   `YYYY-MM-DD` root `snapshotNights` reads, so a night snapshot here would manufacture a population.
   🔴 IT MUST NOT SWALLOW AN UNREADABLE ROOT. `walk` catches every error, so a root nobody can open
   returns `[]`, and the snapshot would then publish `n: 0` — a MEASUREMENT of zero over a directory
   nothing read (§∅). The root's own readdir runs outside that catch, so the snapshot reports
   `ok: false` with the reason instead. */
function listH10Acc(root) {
  readdirSync(root);
  return walk(root)
    .filter((f) => ACC_RE.test(f.p))
    .map((f) => relative(root, f.p));
}

const snap = snapshotEntries(DIR, { list: listH10Acc, unit: ACC_UNIT });
/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading a night of ACC takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commitOf = gitCommitOf(ROOT);
const all = walk(DIR);
/* ── THE CAP IS NAMED FOR NIGHTS, SO IT SELECTS NIGHTS ────────────────────────────────────────────
   Row 2026-11-05-three-more-max-nights-caps-still-cut-files: this line sorted the matched ACC files
   by descending SIZE and sliced `--max-nights` of them, so the flag kept the LONGEST sessions and a
   night recorded as two sessions spent two of the budget. The rule and the head probe live in
   `corpus-scope-core.mjs`; the parser is this tool's.

   THE ACC NIGHT KEY IS THE FIRST ROW'S PARSED STAMP. `parseSensorXYZ` returns rows carrying `tMs`,
   so the key comes from the clock the node itself read and never from the 14-digit filename stamp,
   which is the SESSION's start taken before the link is up. A head that parses to no row, or to a
   row with no stamp, is a night UNKNOWN (§∅): the cap offers it after every dated night and the line
   below names how many there were. The probe's sidecar read is untallied, because this run's numbers
   describe the sessions it SCORED. */
/* §∅: the RUNS sidecar beside each stream carries the validity the samples cannot — a resting ACC
   axis and an ECG baseline both sit at `0` legally. An absent sidecar is validity UNKNOWN for that
   stream, never a clean one, so the SCORED sessions' reads run through one tallying helper and the
   tally prints beside the dB figures. The probe read above stays untallied on purpose: this run's
   numbers describe the sessions it scored. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const headNightKey = headNightKeyWith({
  parse: (t, o) => {
    const rt = o && o.runsText;
    return rt ? M.parseSensorXYZ(t, { runsText: rt }) : M.parseSensorXYZ(t);
  },
  runsOf: (path) => readRunsSidecar(path, 'ACC').runsText,
  t0Of: (rows) => (rows && rows.length && Number.isFinite(rows[0].tMs) ? rows[0].tMs : null)
});
const _cap = capByNights(
  all.filter((f) => ACC_RE.test(f.p)),
  MAX_NIGHTS,
  headNightKey
);
const accs = _cap.kept;

console.log('MOTIONDEX-RESPIRATORY-RATE-FOLLOWUPS §8 — is there cardiac energy left to notch?');
console.log(`grid ${FSC} Hz · respiratory band ${RESP_LO}-${RESP_HI} Hz · f_HR from the paired H10 ECG\n`);
console.log('file                                    f_HR    respHz   BEFORE band-pass        AFTER band-pass');
console.log('                                        (Hz)             fHR_dB   2fHR_dB        fHR_dB   2fHR_dB');

const rows = [];
for (const f of accs) {
  let rowsXYZ;
  try {
    const accRuns = runsOf(f.p, 'ACC');
    const accText = readFileSync(f.p, 'utf8');
    rowsXYZ = accRuns ? M.parseSensorXYZ(accText, { runsText: accRuns }) : M.parseSensorXYZ(accText);
  } catch (_e) {
    continue;
  }
  if (!rowsXYZ || rowsXYZ.length < FSC * 600) continue;

  /* f_HR from the paired ECG — the SAME session, which Polar Sensor Logger guarantees by writing one
     14-digit stamp per session across every stream (`..._20260716213451_{ACC,ECG,HR}.txt`). So the
     pairing is a filename substitution, not an overlap search, and a missing sibling is skipped rather
     than approximated with a neighbouring session's heart rate. */
  const ecgPath = f.p.replace(/_ACC\.txt$/i, '_ECG.txt');
  let fHR = null;
  try {
    const ecgRuns = runsOf(ecgPath, 'ECG');
    const ecgText = readFileSync(ecgPath, 'utf8');
    const er = ecgRuns ? E.parseECG(ecgText, { runsText: ecgRuns }) : E.parseECG(ecgText);
    const eres = E.analyze(er);
    if (eres && eres.peaks && eres.peaks.length > 100) {
      const rr = [];
      for (let i = 1; i < eres.peaks.length; i++) {
        const d = (eres.peaks[i] - eres.peaks[i - 1]) / er.fs;
        if (d > 0.3 && d < 2) rr.push(d);
      }
      if (rr.length > 50) fHR = 1 / median(rr);
    }
  } catch (_e) {}
  if (!fHR) continue;

  // AFTER: exactly what the estimator reads
  const rc = A.respChannel(rowsXYZ);
  if (!rc || !rc.channel || rc.channel.length < FSC * 600) continue;
  // BEFORE: the same dominant projection on the same grid, WITHOUT the 0.13-0.5 band-pass
  const keys = ['x', 'y', 'z'];
  const chRaw = [];
  for (let a = 0; a < 3; a++) {
    const v = new Float64Array(rowsXYZ.length);
    for (let i = 0; i < rowsXYZ.length; i++) v[i] = rowsXYZ[i][keys[a]];
    chRaw.push(A.toGrid(v, rc.hz));
  }
  const before = A.dominantProjection(chRaw);

  const pB = welch(before, FSC, 120),
    pA = welch(rc.channel, FSC, 120);
  if (!pB || !pA) continue;
  const rB = bandPeak(pB, RESP_LO, RESP_HI),
    rA = bandPeak(pA, RESP_LO, RESP_HI);
  if (!rB || !rA) continue;
  const f2 = Math.min(2 * fHR, FSC / 2 - 0.05);
  const row = {
    rec: relative(DIR, f.p),
    name: f.p
      .split('/')
      .pop()
      .replace(/Polar_H10_\d+_/, '')
      .replace('_ACC.txt', '')
      .slice(0, 30),
    fHR,
    respHz: rA.hz,
    bF: db(powerAt(pB, fHR).power / rB.power),
    b2: db(powerAt(pB, f2).power / rB.power),
    aF: db(powerAt(pA, fHR).power / rA.power),
    a2: db(powerAt(pA, f2).power / rA.power)
  };
  rows.push(row);
  const n1 = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1));
  console.log(`${row.name.padEnd(40)} ${fHR.toFixed(3)}   ${rA.hz.toFixed(3)}    ${n1(row.bF).padStart(7)}  ${n1(row.b2).padStart(7)}       ${n1(row.aF).padStart(7)}  ${n1(row.a2).padStart(7)}`);
}

/* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing walk is what says so. Without it a result
   that moved because the tree gained a capture is indistinguishable from one that moved because a
   file changed. */
const population = populationVerdict(snap, snapshotEntries(DIR, { list: listH10Acc, unit: ACC_UNIT }), {
  commit: commitOf.commit,
  commitReason: commitOf.reason,
  tool: 'tools/resp-cardiac-suppression-e8.mjs',
  evidence: ['tools/resp-cardiac-suppression-e8.mjs', 'tools/corpus-scope.mjs']
});

/* THE OTHER HALF OF THE POPULATION. The verdict above is about MOVEMENT — what arrived or left while
   the run read. It says nothing about the offered files this run did not score, and a COUNT of them
   names nothing to chase, so the removals go out by name. Both causes land here: the `--max-nights`
   cap and the per-file skips. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered ${snap.unit} the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read scored ${rows.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  const missed = notCovered(snap, rows, { key: 'rec' });
  if (missed.length) console.log(`  it removed ${missed.length}, by name: ${missed.slice(0, 8).join(' · ')}${missed.length > 8 ? ` · … (+${missed.length - 8})` : ''}`);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The unit here is a RECORDING, not a night,
     and the printed count is what a reader takes away, so it is handed over. A second path keyed to
     one recording would make that length exceed the distinct count, and this is where it says so. */
  coverageIdentity(snap, rows, missed, { key: 'rec', printedScored: rows.length });
  /* THE CAP'S OWN UNIT, STATED. The old line said `largest first` over a count of files under a flag
     named for nights, which describes two different selections at once. */
  if (accs.length < snap.n)
    console.log(
      `  the --max-nights ${MAX_NIGHTS} cap kept ${_cap.keptNights.length} of ${_cap.nights.length} dated night(s), earliest first, whole nights only · ${snap.n - accs.length} offered file(s) left` +
        (_cap.droppedNights.length ? ` · nights left by name: ${_cap.droppedNights.slice(0, 8).join(' · ')}${_cap.droppedNights.length > 8 ? ` · … (+${_cap.droppedNights.length - 8})` : ''}` : '') +
        (_cap.undated.length ? ` · ∅ ${_cap.undated.length} candidate head(s) carried no clock, offered after every dated night, ${_cap.keptUndated.length} read` : '')
    );
}

/* 🔴 A RUN THAT SCORED NOTHING STILL OWES ITS POPULATION. The early exit below used to be the only
   line such a run printed, so the one case where the population is the whole story was the one case
   that reported none. */
/* A RUN THAT SCORED NOTHING IS NOT A COMPLETED RUN (Shrike report 671 S2). It prints its
   population and exits 2, the code for a run that examined nothing. */
if (!rows.length) {
  console.log(`\nno ${ACC_UNIT} scored — §8 cannot be adjudicated on this corpus.`);
  printPopulation();
  process.exit(2);
}
const col = (k) => rows.map((r) => r[k]);
const fmt = (a) => {
  const sm = stratumSummary(a);
  if (!sm.n) return `no reading (${sm.absent} file(s) gave none)`;
  return `median ${sm.median.toFixed(1)}  IQR ${sm.q1.toFixed(1)}–${sm.q3.toFixed(1)}  n ${sm.n}${sm.absent ? ` · ${sm.absent} absent` : ''}`;
};
/* The kept set, not the corpus (Shrike report 671 F2): the cap keeps the earliest nights only. */
console.log(`\n${rows.length} ${ACC_UNIT} scored, of the ${accs.length} the --max-nights ${MAX_NIGHTS} cap kept (earliest nights first)\n`);
console.log(`  cardiac : respiratory-peak power, in dB (negative = cardiac is BELOW the respiratory peak)`);
console.log(`    at f_HR    before band-pass  ${fmt(col('bF'))} dB`);
console.log(`               AFTER  band-pass  ${fmt(col('aF'))} dB`);
console.log(`    at 2f_HR   before band-pass  ${fmt(col('b2'))} dB`);
console.log(`               AFTER  band-pass  ${fmt(col('a2'))} dB`);
console.log(`\n  f_HR ${fmt(col('fHR').map((v) => v * 1))} Hz   ·   respiratory peak ${fmt(col('respHz'))} Hz`);
const worstLine = (w) => (w.db == null ? 'no reading' : `${w.db.toFixed(1)} dB over ${w.n} file(s)`);
console.log(`\n  WORST post-filter cardiac ratio, scored ${ACC_UNIT}:`);
console.log(`    at f_HR   ${worstLine(worstOf(rows, 'aF'))}`);
console.log(`    at 2f_HR  ${worstLine(worstOf(rows, 'a2'))}`);
console.log('  A notch can only recover what survives the filter already applied. Read that number');
console.log('  against the respiratory peak it would have to compete with — the estimator picks the');
console.log('  LARGEST peak in 0.13-0.5 Hz, so a component this far down cannot move the pick.');
const validity = validityLine(VALIDITY);
if (validity) console.log('  ' + validity);

printPopulation();
