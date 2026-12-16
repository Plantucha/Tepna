/*
 * geometry-passthrough.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * DOES THE ALIGNMENT CHAIN INTRODUCE GEOMETRY THAT WAS NOT IN ITS INPUT?
 *
 * `geometry-scan.mjs` runs the probes over REAL recordings, which characterises DATA: it says this
 * night censors, that night steps. It cannot say whether a FUNCTION is wrong, because a real night's
 * true geometry is unknown — that is precisely what is being argued about.
 *
 * This is the software test, and it is the actual mutation analogue. Synthesize an ECG and a PPG whose
 * geometry is known EXACTLY — uniform sampling, a constant heart rate, and every PPG foot placed a
 * fixed LAG_MS after its R-peak — then push both through the PRODUCTION functions:
 *
 *     ECGDSP.parseECG -> bandpass -> detectPeaks -> tMsAt
 *     PPGDSP.parsePPG -> detectChannel -> foot
 *     pairing -> lag series -> 5-min bin medians
 *
 * The true lag is FLAT by construction, so every probe must stay silent and the recovered lag must
 * equal LAG_MS. Anything else was introduced by the code between input and output — a saturation, a
 * sawtooth, a step or a drawn ladder that no recording put there.
 *
 * Then the mutants: perturb the INPUT with one known shape at a time (a host-stamp step, a rate error,
 * a dropout) and assert the chain propagates it to the output where the probes can see it. A chain
 * that stays silent on a planted input defect is not clean, it is BLIND — the same failure as a gate
 * that cannot fail, which this project has shipped more than once.
 *
 * Usage:  node tools/geometry-passthrough.mjs [--json]  |  --verdict-sample
 *
 * Exit: 0 every case came out as expected · 1 a case did not (FAIL) · 2 a case produced no R→foot pair,
 * so nothing was judged for it (NOT_RUN / SHORTFALL). One tepna.verdict/1 closes the run.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { probeAll } from './geometry-probe.mjs';
import { execSync } from 'node:child_process';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const ECG_HZ = 130;
export const PPG_HZ = 55;
export const RR_MS = 1000;
export const LAG_MS = 300;
const PHYS_LO = 200,
  PHYS_HI = 650;

/* A clean ECG: uniform sampling, a sharp QRS every RR_MS, host stamps exactly on the sample grid.
   `sensor timestamp [ns]` and `timestamp [ms]` are both consistent with that grid, so nothing in the
   input carries a shape. */
export function synthEcg(durSec, opts) {
  const o = opts || {};
  const n = Math.round(durSec * ECG_HZ);
  const t0 = Date.UTC(2026, 7, 1, 22, 0, 0);
  const lines = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
  for (let i = 0; i < n; i++) {
    const relMs = (i / ECG_HZ) * 1000;
    // one known perturbation at a time, applied to the HOST stamp only
    const stepMs = o.hostStepMs && i > n / 2 ? o.hostStepMs : 0;
    const rateErr = o.hostPpm ? relMs * o.hostPpm * 1e-6 : 0;
    const hostMs = t0 + relMs + stepMs + rateErr;
    const phase = relMs % RR_MS;
    /* A REALISTIC QRS, ~90 ms Q-R-S, plus a T wave. The first fixture used a 12 ms triangle — 1.6
       samples at 130 Hz — which Pan-Tompkins cannot localise consistently because its integration
       window is sized for a real complex, so the recovered lag scattered by 130 ms on an input that is
       flat by construction. That scatter was the FIXTURE, not the chain. Fifth unrealistically clean
       fixture in this session; the rule keeps being the same one. */
    const q = phase >= 0 && phase < 20 ? -120 * Math.sin((Math.PI * phase) / 20) : 0;
    const r = phase >= 20 && phase < 50 ? 950 * Math.sin((Math.PI * (phase - 20)) / 30) : 0;
    const sw = phase >= 50 && phase < 90 ? -220 * Math.sin((Math.PI * (phase - 50)) / 40) : 0;
    const tw = phase >= 220 && phase < 400 ? 180 * Math.sin((Math.PI * (phase - 220)) / 180) : 0;
    const qrs = q + r + sw + tw;
    const base = 40 * Math.sin(relMs / 2300);
    const d = new Date(hostMs);
    const stamp = d.toISOString().replace('Z', '').slice(0, 23);
    lines.push(stamp + ';' + Math.round(relMs * 1e6) + ';' + relMs.toFixed(6) + ';' + Math.round(qrs + base));
  }
  return lines.join('\n') + '\n';
}

/* A clean PPG: uniform sampling, one pulse per RR_MS with its FOOT exactly LAG_MS after the matching
   R-peak. The pulse is a smooth rise-and-decay so the foot detector has a real upstroke to find. */
export function synthPpg(durSec, opts) {
  const o = opts || {};
  const n = Math.round(durSec * PPG_HZ);
  const t0 = Date.UTC(2026, 7, 1, 22, 0, 0);
  const lines = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
  for (let i = 0; i < n; i++) {
    const relMs = (i / PPG_HZ) * 1000;
    const stepMs = o.hostStepMs && i > n / 2 ? o.hostStepMs : 0;
    const rateErr = o.hostPpm ? relMs * o.hostPpm * 1e-6 : 0;
    const hostMs = t0 + relMs + stepMs + rateErr;
    // phase measured from the FOOT instant, which sits LAG_MS after each R
    let ph = (relMs - LAG_MS) % RR_MS;
    if (ph < 0) ph += RR_MS;
    const v = ph < 250 ? Math.sin((Math.PI * ph) / 250) : 0;
    /* THREE DISTINCT CHANNELS. Identical channels are the REPLICATED-column case: the parser collapses
       them to one and treats the file as O2Ring-like, which carries a 125 Hz assumption — so a 55 Hz
       fixture came back parsed at 125 and every downstream number was scrambled by 125/55. The parser
       is right; the fixture was unrealistic. A 3-LED sensor's channels differ in DC and amplitude. */
    const d = new Date(hostMs);
    const stamp = d.toISOString().replace('Z', '').slice(0, 23);
    const c0 = Math.round(400000 + 9000 * v);
    const c1 = Math.round(378000 + 7400 * v);
    const c2 = Math.round(601000 + 12500 * v);
    lines.push(stamp + ';' + Math.round(relMs * 1e6) + ';' + c0 + ';' + c1 + ';' + c2 + ';-130');
  }
  return lines.join('\n') + '\n';
}

export function loadDsp() {
  const DexBuild = createRequire(import.meta.url)(path.join(ROOT, 'tools', 'build-core.js'));
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Math,
    JSON,
    Date,
    Uint8Array,
    Int16Array,
    Float32Array,
    Float64Array,
    Array,
    Object,
    Number,
    String,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    Infinity,
    NaN
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  for (const f of ['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js'])
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  return { E: ctx.ECGDSP, P: ctx.PPGDSP };
}

const asc = (a) =>
  Array.from(a)
    .filter(Number.isFinite)
    .sort((x, y) => x - y);
const qt = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN);
const med = (a) => qt(asc(a), 0.5);

function feetOf(bp, peaks, fsHz) {
  const out = [],
    W = Math.round((150 * fsHz) / 1000);
  for (let k = 0; k < peaks.length; k++) {
    const p = peaks[k],
      prev = k > 0 ? peaks[k - 1] : Math.max(0, p - W),
      lo = Math.max(prev, p - W);
    let mi = lo,
      mv = bp[lo];
    for (let j = lo; j < p; j++)
      if (bp[j] < mv) {
        mv = bp[j];
        mi = j;
      }
    let ms = mi,
      msv = -Infinity;
    for (let j = mi; j < p; j++) {
      const dv = bp[j + 1] - bp[j];
      if (dv > msv) {
        msv = dv;
        ms = j;
      }
    }
    out.push(msv > 1e-12 ? Math.max(lo, Math.min(p, ms - (bp[ms] - mv) / msv)) : ms);
  }
  return out;
}

/* Push one synthetic pair through the production chain and return what came out the other end. */
export function passthrough(dsp, durSec, ecgOpts, ppgOpts) {
  const { E, P } = dsp;
  const er = E.parseECG(synthEcg(durSec, ecgOpts));
  const R = Array.from(E.detectPeaks(er.int16, E.bandpass(er.int16, er.fs), er.fs)).map((i) => er.tMsAt(i));
  const pr = P.parsePPG(synthPpg(durSec, ppgOpts));
  const det = P.detectChannel(pr.ch[0], pr.fs);
  /* Shrike 1053-S3: an absent axis is not the nominal grid. A foot with no measured time is dropped
     and counted in `feetNoAxis`; with no axis at all, the chain gives no pair and says why. */
  const toMs = relSecToMs(pr);
  const feetAll = toMs ? feetOf(det.bp, det.peaks, pr.fs).map(toMs) : [];
  const F = feetAll.filter((x) => x !== null);
  const lag = [];
  let j = 0;
  for (let i = 0; i + 1 < R.length; i++) {
    const r = R[i],
      rr = R[i + 1] - r;
    if (!(rr > 300 && rr < 2000)) continue;
    while (j < F.length && F[j] < r) j++;
    for (let k = j; k < F.length; k++) {
      const L = F[k] - r;
      if (L > 0.9 * rr) break;
      if (L > 0) {
        lag.push([r, L]);
        break;
      }
    }
  }
  const v = lag.map((x) => x[1]);
  const t0 = lag.length ? lag[0][0] : 0,
    t1 = lag.length ? lag[lag.length - 1][0] : 0,
    bm = [];
  for (let b = t0; b < t1; b += 300000) {
    const w = lag.filter((x) => x[0] >= b && x[0] < b + 300000).map((x) => x[1]);
    if (w.length >= 20) bm.push(med(w));
  }
  /* THE PROBE'S OWN STATE TRAVELS OUT WITH ITS `fired` (Shrike 569-2). The clean case printed
     `(none)`, which read as five probes that ran and stayed silent. In fact the clean lag series is flat,
     so `probeAll` called it degenerate and ran no probe. `degenerate`, `refused` and `reason` now say
     which. `binN` says whether the bin probe ran at all: it needs 12 bins (Shrike 569-3). */
  const pa = probeAll(v, { lo: PHYS_LO, hi: PHYS_HI, period: RR_MS });
  const pb = bm.length >= 12 ? probeAll(bm, { lo: PHYS_LO, hi: PHYS_HI, period: RR_MS }) : null;
  return {
    nR: R.length,
    nF: F.length,
    nPairs: v.length,
    ecgFs: er.fs,
    ppgFs: pr.fs,
    medLag: med(v),
    lagIqr: qt(asc(v), 0.75) - qt(asc(v), 0.25),
    binMed: bm,
    binN: bm.length,
    fired: pa.fired,
    degenerate: !!pa.degenerate,
    refused: pa.refused,
    reason: v.length ? pa.reason || null : toMs ? 'no R→foot pair came out of the chain' : 'parsePPG gave no relSec axis',
    feetNoAxis: feetAll.length - F.length,
    binFired: pb ? pb.fired : [],
    binRefused: pb ? pb.refused : null
  };
}

/* THE PPG SAMPLE INDEX → floating ms, ON THE MEASURED AXIS ONLY (Shrike 1053-S3). The old inline
   mapper fell back to `index / fs` when `relSec` was absent or one sample was non-finite, so the probe
   got a perfectly uniform axis, which is the one shape stage 3 looks for. This returns `null` when
   there is no axis, and the mapper it returns gives `null` for an index whose neighbours were not
   measured. Shared with `geometry-scan.mjs`, so the two tools read one axis. */
export function relSecToMs(pr) {
  const rel = pr ? pr.relSec : null;
  const n = rel ? rel.length : 0;
  if (!n || !Number.isFinite(pr.t0Ms)) return null;
  return (i) => {
    const a = Math.floor(i),
      b = Math.min(n - 1, a + 1);
    const sa = rel[a],
      sb = rel[b];
    if (!Number.isFinite(sa) || !Number.isFinite(sb)) return null;
    return pr.t0Ms + (sa + (sb - sa) * (i - a)) * 1000;
  };
}

/* THE CASES AND WHAT EACH ONE MUST PRODUCE, stated before the run (§🧾). `expect` is the probe that
   must fire. The clean case must come out FLAT, with its lag inside the band the shared test holds
   (`tests/dex-tests.js`, group geometry-passthrough): LAG_MS − 60 to LAG_MS + 10 ms. */
export const CASES = [
  { name: 'CLEAN — nothing planted', ecg: {}, ppg: {}, expect: null },
  { name: 'ECG host stamp STEP +400 ms', ecg: { hostStepMs: 400 }, ppg: {}, expect: 'step' },
  { name: 'PPG host stamp STEP +400 ms', ecg: {}, ppg: { hostStepMs: 400 }, expect: 'step' },
  { name: 'PPG host rate error +5000 ppm', ecg: {}, ppg: { hostPpm: 5000 }, expect: 'sawtooth' },
  { name: 'ECG host rate error +5000 ppm', ecg: { hostPpm: 5000 }, ppg: {}, expect: 'sawtooth' }
];
export const LAG_BAND = [LAG_MS - 60, LAG_MS + 10];

/* One case's verdict line. `ok: null` means the chain gave no pair, so nothing was judged. Shrike 569-1:
   the clean median lag was printed and never compared with LAG_MS, so a chain that shifted the lag
   by any amount still printed `(none)`. */
export function judgeCase(c, r) {
  if (!r.nPairs) return { ok: null, why: r.reason };
  /* Shrike 1053-S1: the bin probe runs over the 5-minute medians and its names are printed, so it
     is part of the judgement. A clean case whose bins fire is not flat; a planted shape that fires
     only in the bins still fired. */
  const binFired = r.binFired || [];
  if (!c.expect) {
    const flat = (r.degenerate || (!r.fired.length && !r.refused.length)) && !binFired.length;
    const inBand = r.medLag >= LAG_BAND[0] && r.medLag <= LAG_BAND[1];
    const firedNames = r.fired.concat(binFired.map((x) => 'bin:' + x));
    if (!flat) return { ok: false, why: 'the clean input did not come out flat: ' + (firedNames.join(', ') || 'refused ' + r.refused.join(', ')) };
    if (!inBand) return { ok: false, why: 'median lag ' + r.medLag.toFixed(1) + ' ms is outside ' + LAG_BAND[0] + '–' + LAG_BAND[1] + ' ms' };
    return { ok: true, why: null };
  }
  return r.fired.includes(c.expect) || binFired.includes(c.expect) ? { ok: true, why: null } : { ok: false, why: 'the planted ' + c.expect + ' did not fire' };
}

export function runVerdict(judged, producedBy, at) {
  const eligible = judged.length;
  const excluded = judged.filter((j) => j.ok === null).length;
  const checked = eligible - excluded;
  const failed = judged.filter((j) => j.ok === false);
  const status = checked === 0 ? 'NOT_RUN' : failed.length ? 'FAIL' : excluded ? 'SHORTFALL' : 'PASS';
  const reason =
    status === 'NOT_RUN'
      ? 'no case produced an R→foot pair, so nothing was judged'
      : status === 'FAIL'
        ? failed.length + ' of ' + checked + ' case(s) did not come out as expected: ' + failed.map((j) => j.name + ' (' + j.why + ')').join('; ')
        : status === 'SHORTFALL'
          ? excluded + ' of ' + eligible + ' case(s) produced no R→foot pair'
          : null;
  return {
    schema: 'tepna.verdict/1',
    gate: 'geometry-passthrough',
    // internal: a synthetic check of this repo's own chain, never quoted outside it.
    scope: 'internal',
    status,
    population: { checked, eligible, excluded },
    criterion: { name: 'the clean case comes out flat with its lag in band, and every planted case fires its probe', threshold: 0, unit: 'cases not as expected', direction: 'eq' },
    result: status === 'NOT_RUN' ? null : { failed: failed.length, cases: judged.map((j) => ({ name: j.name, ok: j.ok, why: j.why })) },
    evidence: ['tools/geometry-passthrough.mjs', 'tools/geometry-probe.mjs'],
    reason,
    producedBy,
    at
  };
}

function producedBy() {
  let commit = null;
  try {
    commit = execSync('git rev-parse --short=12 HEAD', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    commit = null;
  }
  return commit
    ? { tool: 'tools/geometry-passthrough.mjs', commit }
    : { tool: 'tools/geometry-passthrough.mjs', commit: null, commitReason: 'not a git checkout — no HEAD to attribute this object to' };
}

function refuseInvalidVerdict(v) {
  const check = createRequire(import.meta.url)('../verdict.js').validate(v);
  if (!check.ok) {
    console.error(`geometry-passthrough: the verdict is invalid — ${check.errors.join('; ')}`);
    process.exit(2);
  }
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  /* Shrike 569-4: an unknown flag ran the whole survey and exited 0. */
  refuseUnknownArgvOrExit(argv, { boolean: ['--json', '--verdict-sample', '--help', '-h'] }, { tool: 'tools/geometry-passthrough.mjs' });
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: node tools/geometry-passthrough.mjs [--json]  |  --verdict-sample');
    process.exit(0);
  }
  /* For the adoption gate: one valid object, and nothing was examined. */
  if (argv.includes('--verdict-sample')) {
    const v = runVerdict([], producedBy(), new Date().toISOString());
    refuseInvalidVerdict(v);
    process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
    process.exit(0);
  }
  const asJson = argv.includes('--json');
  const say = asJson ? (...a) => console.error(...a) : (...a) => console.log(...a);
  const dsp = loadDsp();
  /* 3900 s gives 13 bins of 5 min. At 1800 s the chain made 6 bins, under the 12 the bin probe needs,
     so `binFired` was always empty (Shrike 569-3). */
  const DUR = 3900;
  say('case                             fs(ecg/ppg)   pairs   medLag   IQR  bins | probes fired | verdict');
  const judged = [];
  for (const c of CASES) {
    const r = passthrough(dsp, DUR, c.ecg, c.ppg);
    const all = r.fired.concat(r.binFired.map((x) => 'bin:' + x));
    const shape = all.length ? all.join(', ') : r.degenerate ? 'flat (degenerate: no probe ran)' : r.refused.length ? 'refused: ' + r.refused.join(', ') : '(none)';
    const j = { name: c.name, ...judgeCase(c, r) };
    judged.push(j);
    say(
      c.name.padEnd(32) +
        (r.ecgFs.toFixed(1) + '/' + r.ppgFs.toFixed(1)).padStart(11) +
        String(r.nPairs).padStart(8) +
        (Number.isFinite(r.medLag) ? r.medLag.toFixed(1) : '-').padStart(9) +
        (Number.isFinite(r.lagIqr) ? r.lagIqr.toFixed(1) : '-').padStart(6) +
        String(r.binN).padStart(6) +
        ' | ' +
        shape +
        ' | ' +
        (j.ok === null ? 'NOT RUN — ' + j.why : j.ok ? 'as expected' : 'NOT AS EXPECTED — ' + j.why)
    );
  }
  const v = runVerdict(judged, producedBy(), new Date().toISOString());
  refuseInvalidVerdict(v);
  if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
  else console.log(`\n${v.status}${v.reason ? ' — ' + v.reason : ''}`);
  /* Shrike 569-5: the survey always exited 0, so a blind chain was green to any caller. */
  process.exit(v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2);
}
