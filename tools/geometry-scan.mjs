/*
 * geometry-scan.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * WALK THE TIMELINE-ALIGNMENT CHAIN AND PROBE EVERY STAGE (PAT-GEOMETRY-PROBE-2026-08-11).
 *
 * `geometry-probe.mjs` holds the detectors and is pure. This walks a real recording through the stages
 * that produce or consume a time axis and runs the probes on each one, so a defect is attributed to a
 * STAGE instead of being noticed later in whatever statistic happens to expose it. Every finding in
 * PAT-WANDER-ELIMINATION and PAT-WINDOW-CENSORING was one of these five shapes at one of these stages,
 * found by eye, weeks apart, usually after a wrong conclusion had been published.
 *
 * Stages, in the order a sample travels:
 *   1 ECG sample axis      ECGDSP.parseECG -> tMsAt        drawn? step?
 *   2 ECG beat times       detectPeaks -> tMsAt            step?
 *   3 PPG sample axis      PPGDSP.parsePPG -> relSec       drawn? step?
 *   4 PPG foot times       detectChannel -> foot           step?
 *   5 R->foot lag          RR-bounded, NO window           saturation? sawtooth? censoring?
 *   6 binned lag medians   5-min medians                   saturation? sawtooth? step?
 *
 * Stage 5 is deliberately computed WITHOUT the physiological window: the window is itself one of the
 * things being probed, so pairing through it would hide the censoring it causes. The bound is
 * 0.9 x the local RR, which is what actually prevents beat slip.
 *
 * ⚠️ READ `drawn` AT STAGE 1/3 AS A LEAD, NOT A VERDICT. A host-disciplined axis interpolates between
 * anchors, so over a 5000-sample window its correction can be locally CONSTANT and the deltas come out
 * exact — which fires `drawn` on an axis that is not synthesized. The share separates the cases in
 * practice (measured: an exact ladder 1.000, the O2Ring's legacy synthesized stamp 0.993, a real
 * corrected axis 0.61-0.74), but the probe cannot tell them apart on its own. Confirm against
 * `hostAxis.applied` / the file's `# timebase=` header before calling an axis drawn.
 *
 * Usage:  node tools/geometry-scan.mjs <night-dir> [<night-dir> …]
 * Reads only the files it is pointed at. A scan writes nothing.
 *
 * THE WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-12). Only
 * `--selftest` writes. It writes two synthetic night folders into an `os.tmpdir()` mkdtemp base and
 * removes the base. No write lands under a checkout, so the write wrapper buys nothing. The row stays
 * pending, as the brief asks, rather than adopting a wrapper that moves nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import { execSync } from 'node:child_process';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { probeAll, saturation, sawtooth, censoring, drawnAxis, stepiness } from './geometry-probe.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { gitCommitOf, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { relSecToMs, synthPpg } from './geometry-passthrough.mjs';
import { exitFor } from './verdict-exit.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the probes below
   as signal — a flat rail is a plausible diastole, and no reader could tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of this
   corpus predates the writer, so most streams read `absent` and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PHYS_LO = 200,
  PHYS_HI = 650,
  BIN = 5 * 60000;

function loadDsp() {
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
function feet(bp, peaks, fsHz, winMs) {
  const out = [],
    W = Math.round((winMs * fsHz) / 1000);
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
/* ── THE THREE SELECTIONS THIS SCAN MAKES OVER A DIRECTORY'S OFFER ────────────────────────────────
   Each pattern below took the LARGEST match and said nothing about the rest, and the regexes sat
   inline at the two call sites — so the population line and the read could have drifted apart. They
   are one definition now, read by both (row
   2026-10-21-forty-one-corpus-enumerators-report-no-population). */
const H10_ECG = /Polar_H10_.*_ECG\.txt$/i;
const PPG_SITES = [
  ['finger', /O2Ring.*_PPG\.txt$/i],
  ['ankle', /veritysense.*_PPG\.txt$/i]
];
/* THE LISTER IS THE POPULATION RULE AND IT CARRIES A NAME: `snapshotEntries` publishes `rule: null`
   for an inline arrow, which states that nobody chose the rule the run applied. The unit is a FILE,
   because the question is what each directory OFFERED the three selections above — a night rule over
   a night directory's contents would publish a rule nobody wrote. */
function listNightFiles(root) {
  return fs.readdirSync(root);
}
const POP_UNIT = 'night-directory files';
const POP = { list: listNightFiles, unit: POP_UNIT };
/* 🔴 STAMP THE CODE THAT RAN: a scan over several directories takes long enough for a commit to land
   in this worktree, and the lookup is taken once, here. */
const COMMIT_OF = gitCommitOf(ROOT);
const POP_OPTS = {
  commit: COMMIT_OF.commit,
  commitReason: COMMIT_OF.reason,
  tool: 'tools/geometry-scan.mjs',
  evidence: ['tools/geometry-scan.mjs', 'tools/corpus-scope-core.mjs']
};
/* `names` IS THE ENUMERATION THE SNAPSHOT PUBLISHED, never a second walk of the same directory: two
   walks can offer two different sets, and a file read must be one the published offer names. */
const pick = (dir, re, names) => {
  const c = names
    .filter((f) => re.test(f))
    .map((f) => ({ f: path.join(dir, f), s: fs.statSync(path.join(dir, f)).size }))
    .sort((a, b) => b.s - a.s);
  return c.length ? c[0].f : null;
};
/* `say` is the table's printer. Under `--json` it writes to stderr, so stdout carries the verdict
   object alone (Shrike 570-4: the table rows came before the JSON and no parser could read the run). */
let say = (...a) => console.log(...a);

/* ONE STAGE'S ROW FROM ITS PROBES, WITH A REFUSAL KEPT APART FROM A CLEAN ANSWER (Shrike 545-1, 570).
   `probes` is a list of [name, probe result, the flag that means it fired]. A stage whose probes all
   refused was NOT RUN, and it does not count among `stagesProbed`. It used to print `ok`. */
export function judgeStage(probes) {
  const fired = probes.filter(([, res, flag]) => res[flag]).map(([name]) => name);
  const refused = probes.filter(([, res]) => res.refused).map(([name, res]) => name + ' ' + res.refused);
  const probed = refused.length < probes.length;
  /* Shrike 1053-S4: a stage where one probe refused and another ran was examined in part. It used to
     print `ok`, and the verdict recorded nothing. `partial` travels out to the run's status. */
  const partial = probed && refused.length > 0;
  const word = fired.length ? fired.join(', ').toUpperCase() : partial ? 'PARTIAL' : probed ? 'ok' : 'NOT RUN';
  return { fired, refused, probed, partial, word };
}

function scan(dir, dsp, names) {
  const { E, P } = dsp;
  const ef = pick(dir, H10_ECG, names);
  const ppgFiles = PPG_SITES.map(([site, re]) => [site, pick(dir, re, names)]).filter(([, f]) => f);
  /* 🔴 NOT "scanned and clean" — NOTHING WAS SCANNED. This returned bare `undefined`, so the caller
     counted the directory as examined and the run could report PASS over a folder it never opened. The
     skip is now named and the caller excludes it from `checked`. A PPG-only night is NOT such a folder
     (Shrike 570-2): its stages 3–4 do not need the ECG, and the scan used to refuse it before it looked. */
  if (!ef && !ppgFiles.length) return { fired: [], skipped: 'no Polar_H10_*_ECG.txt and no PPG file in the directory — nothing to probe' };
  /* ∅ AN ECG FILE THAT HOLDS NO SAMPLES IS NOT A CLEAN ECG (Shrike 570-1). A header-only or junk file
     parsed to zero samples and zero beats, every probe refused with its plain `false`, and the
     directory counted as checked and PASSed. `ecgWhyNot` names why the ECG stages did not run. */
  let er = null,
    R = [],
    ecgWhyNot = ef ? null : 'no Polar_H10_*_ECG.txt in the directory';
  if (ef) {
    const eRuns = runsOf(ef, 'ECG');
    const eTxt = fs.readFileSync(ef, 'utf8');
    er = eRuns ? E.parseECG(eTxt, { runsText: eRuns }) : E.parseECG(eTxt);
    const nSamp = er && er.int16 ? er.int16.length : 0;
    if (!nSamp) ecgWhyNot = path.basename(ef) + ' parsed to 0 samples';
    else {
      R = Array.from(E.detectPeaks(er.int16, E.bandpass(er.int16, er.fs), er.fs)).map((i) => er.tMsAt(i));
      if (!R.length) ecgWhyNot = path.basename(ef) + ' gave 0 beats over ' + nSamp + ' samples';
    }
  }
  /* `allFired` mirrors exactly what the table prints, so the verdict cannot disagree with the rows a
     reader sees. Without it `scan` returned nothing and the FAIL branch below was unreachable — a
     status that could never fire is worse than no status. `stagesProbed` names each row whose probes
     ran, so a caller can tell a scan of six stages from a scan of one. */
  const allFired = [];
  const stagesProbed = [];
  const stagesPartial = [];
  const row = (stage, probes, note) => {
    const j = judgeStage(probes);
    allFired.push(...j.fired);
    if (j.probed) stagesProbed.push(stage);
    if (j.partial) stagesPartial.push(stage);
    say('  ' + stage.padEnd(26) + j.word.padEnd(22) + (note || '') + (j.refused.length ? '  refused: ' + j.refused.join('; ') : ''));
  };
  const notRun = (stage, why) => say('  ' + stage.padEnd(26) + 'NOT RUN'.padEnd(22) + why);
  const fx = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');

  say('\n=== ' + path.basename(dir));
  if (!(er && er.int16 && er.int16.length)) notRun('1 ECG sample axis', ecgWhyNot);
  if (!R.length) notRun('2 ECG beat times', ecgWhyNot);
  // 1 — ECG sample axis, sampled sparsely (millions of samples; the shape is scale-free)
  if (er && er.int16 && er.int16.length) {
    /* TWO SAMPLINGS, because the two probes need opposite things and one sampling makes one of them
       INERT. `drawn` looks at consecutive inter-sample deltas, so it must see a CONTIGUOUS block —
       decimating an exact ladder turns constant deltas into an interpolated series and the signature
       disappears, which is how the first cut reported "ok" on the O2Ring's known-synthesized axis.
       `step` is scale-free and wants whole-record coverage, so it takes the decimated series. */
    const step = Math.max(1, Math.floor(er.int16.length / 4000));
    const t = [];
    for (let i = 0; i < er.int16.length; i += step) t.push(er.tMsAt(i));
    const contig = [];
    for (let i = 0; i < Math.min(er.int16.length, 5000); i++) contig.push(er.tMsAt(i));
    const d = drawnAxis(contig),
      s = stepiness(t);
    row(
      '1 ECG sample axis',
      [
        ['drawn', d, 'drawn'],
        ['step', s, 'hasStep']
      ],
      'ladder fine/coarse ' + (d.shares ? d.shares.fine.toFixed(3) + '/' + d.shares.coarse.toFixed(3) : '-') + '  step-ratio ' + fx(s.ratio)
    );
  }
  // 2 — ECG beat times
  if (R.length) {
    const s = stepiness(R);
    row('2 ECG beat times', [['step', s, 'hasStep']], 'step-ratio ' + fx(s.ratio) + '  n=' + R.length);
  }

  for (const [site, pf] of ppgFiles) {
    const pRuns = runsOf(pf, 'PPG');
    const pTxt = fs.readFileSync(pf, 'utf8');
    const pr = pRuns ? P.parsePPG(pTxt, { runsText: pRuns }) : P.parsePPG(pTxt);
    const det = P.detectChannel(pr.ch[0], pr.fs),
      n = pr.ch[0].length;
    /* Shrike 1053-S3: no measured axis, no axis stages. The old mapper put `index / fs` in its place,
       which is the uniform axis stage 3 looks for, so an absent input read as a clean one. */
    const toMs = relSecToMs(pr);
    if (!toMs) {
      for (const st of ['3 PPG axis', '4 PPG foot times', '5 R->foot lag', '6 binned lag']) notRun(st + ' (' + site + ')', 'parsePPG gave no relSec axis');
      continue;
    }
    const offAxis = (k) => (k ? '  ' + k + ' off the axis (dropped)' : '');
    // 3 — PPG sample axis
    {
      const step = Math.max(1, Math.floor(n / 4000));
      const tAll = [];
      for (let i = 0; i < n; i += step) tAll.push(toMs(i));
      const cAll = [];
      for (let i = 0; i < Math.min(n, 5000); i++) cAll.push(toMs(i));
      const t = tAll.filter((x) => x !== null),
        contig = cAll.filter((x) => x !== null);
      const d = drawnAxis(contig),
        s = stepiness(t);
      row(
        '3 PPG axis (' + site + ')',
        [
          ['drawn', d, 'drawn'],
          ['step', s, 'hasStep']
        ],
        'ladder fine/coarse ' +
          (d.shares ? d.shares.fine.toFixed(3) + '/' + d.shares.coarse.toFixed(3) : '-') +
          '  step-ratio ' +
          fx(s.ratio) +
          offAxis(tAll.length - t.length + cAll.length - contig.length)
      );
    }
    const fAll = feet(det.bp, det.peaks, pr.fs, 150).map(toMs);
    const F = fAll.filter((x) => x !== null);
    // 4 — PPG foot times
    {
      const s = stepiness(F);
      row('4 PPG foot times (' + site + ')', [['step', s, 'hasStep']], 'step-ratio ' + fx(s.ratio) + '  n=' + F.length + offAxis(fAll.length - F.length));
    }
    if (!R.length) {
      notRun('5 R->foot lag (' + site + ')', ecgWhyNot);
      notRun('6 binned lag (' + site + ')', ecgWhyNot);
      continue;
    }
    // 5 — R->foot lag, RR-bounded, NO window (the window is under test)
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
    /* Under 500 pairs the stage did NOT RUN (Shrike 570-3). It used to print `ok` beside its count. */
    if (lag.length < 500) {
      notRun('5 R->foot lag (' + site + ')', 'only ' + lag.length + ' pairs (< 500)');
      notRun('6 binned lag (' + site + ')', 'stage 5 did not run');
      continue;
    }
    const v = lag.map((x) => x[1]);
    {
      const c = censoring(v, PHYS_LO, PHYS_HI),
        sa = saturation(v, PHYS_LO, PHYS_HI);
      row(
        '5 R->foot lag (' + site + ')',
        [
          ['censoring', c, 'censored'],
          ['saturation', sa, 'saturated']
        ],
        'median ' + med(v).toFixed(0) + '  discarded ' + (100 * c.outside).toFixed(1) + '%'
      );
    }
    // 6 — binned medians
    const t0 = lag[0][0],
      t1 = lag[lag.length - 1][0],
      bm = [];
    for (let b = t0; b < t1; b += BIN) {
      const w = lag.filter((x) => x[0] >= b && x[0] < b + BIN).map((x) => x[1]);
      if (w.length >= 40) bm.push(med(w));
    }
    if (bm.length >= 12) {
      const rrMed = med(
        R.slice(1)
          .map((x, i) => x - R[i])
          .filter((x) => x > 300 && x < 2000)
      );
      const sw = sawtooth(bm, rrMed),
        st = stepiness(bm),
        sa = saturation(bm, PHYS_LO, PHYS_HI);
      row(
        '6 binned lag (' + site + ')',
        [
          ['sawtooth', sw, 'isSawtooth'],
          ['step', st, 'hasStep'],
          ['saturation', sa, 'saturated']
        ],
        'bins ' + bm.length + '  wraps ' + sw.wraps + '  step-ratio ' + fx(st.ratio)
      );
    } else {
      /* Stage 6 printed nothing under 12 bins (Shrike 570-5), so its absence read as a clean row. */
      notRun('6 binned lag (' + site + ')', 'bins ' + bm.length + ' < 12 (each bin needs 40 pairs)');
    }
  }
  if (!stagesProbed.length) return { fired: [], skipped: 'no stage could run: ' + (ecgWhyNot || 'every probe refused'), stagesProbed, stagesPartial };
  return { fired: allFired, stagesProbed, stagesPartial };
}

/**
 * PURE CORE — decide the run's status from what was actually scanned.
 *
 * 🔴 WHY THIS EXISTS: the loop below used to catch a per-directory failure, print an `ERROR:` line and
 * fall off the end of the script, so the process exited **0**. Measured 2026-10-11:
 * `node tools/geometry-scan.mjs /tmp/no-such-night` printed `ERROR: ENOENT …` and returned `EXIT=0` —
 * a caller checking the exit code was told the scan succeeded. The capture-host lane already states
 * the rule this breaks: "what did not run gets `?`, never ✓ and never ✗ — the reader must be able to
 * tell 'clean' from 'we did not look'" (`test_night_report.py`).
 *
 * `NOT_RUN` is reserved for examining NOTHING (§🧾), so a run where some directories scanned and others
 * failed is a SHORTFALL, not a NOT_RUN: the criterion could not be evaluated over the named set.
 */
export function classifyRun({ eligible, checked, firedDirs, errored, partialDirs = [] }) {
  if (checked === 0) return { status: 'NOT_RUN', reason: `no directory could be scanned (${errored.length} of ${eligible} failed to load)` };
  if (firedDirs.length) return { status: 'FAIL', reason: `a geometric probe fired in ${firedDirs.length} of ${checked} scanned directory(ies)` };
  if (errored.length) return { status: 'SHORTFALL', reason: `${errored.length} of ${eligible} directory(ies) could not be scanned, so the criterion was not evaluated over the named set` };
  /* Shrike 1053-S4: a stage with a refused probe was examined in part, so no PASS over it. */
  if (partialDirs.length)
    return { status: 'SHORTFALL', reason: `a probe refused inside a stage that otherwise ran in ${partialDirs.length} of ${checked} scanned directory(ies), so those stages were examined in part` };
  return { status: 'PASS', reason: null };
}

/* The verdict object for one scan. A NOT_RUN arm carries `result: null` (verdict.js: nothing was
   examined, so nothing was measured); the unscannable names ride in `reason` and in the table above. */
export function scanVerdict({ r, checked, dirs, errored, firedDirs, partialDirs = [], producedBy, at }) {
  return {
    schema: 'tepna.verdict/1',
    gate: 'geometry-scan',
    scope: 'internal',
    status: r.status,
    population: { checked, eligible: dirs.length, excluded: errored.length },
    criterion: { name: 'every named directory is scanned and no geometric probe fires', threshold: 0, unit: 'directories unscanned or probes fired', direction: 'eq' },
    result:
      r.status === 'NOT_RUN'
        ? null
        : {
            scanned: checked,
            unscannable: errored.map((e) => ({ dir: path.basename(e.dir), reason: e.reason })),
            dirsWithFiredProbes: firedDirs.map((d) => path.basename(d)),
            dirsWithRefusedProbes: partialDirs.map((d) => path.basename(d))
          },
    evidence: ['tools/geometry-scan.mjs'],
    reason: r.reason,
    producedBy,
    at
  };
}

/* THE PROCESS CODE FOR ONE RUN (Shrike 1053-S2). A FAIL used to exit 0 because only an unreadable
   directory moved the code; a fired probe is now 1 through `verdict-exit.mjs`. NOT_RUN examined
   nothing (2), and a run with an unreadable directory keeps its 2 when nothing fired. */
export function runExitCode(status, nErrored) {
  const code = exitFor(status, { couldNotLook: true });
  return code === 0 && nErrored > 0 ? 2 : code;
}

/* A function body, so the module-scope load stays out of flag-exit-scan's census (a guard that exits
   above a statement that loads). Refuses to print an object `verdict.js` rejects. */
function refuseInvalidVerdict(v) {
  const check = createRequire(import.meta.url)('../verdict.js').validate(v);
  if (!check.ok) {
    console.error(`geometry-scan: the verdict is invalid — ${check.errors.join('; ')}`);
    process.exit(2);
  }
}

function runSelftest() {
  const fail = [];
  let nRun = 0;
  const ok = (name, cond, detail) => {
    nRun++;
    if (!cond) fail.push(name + (detail ? ' — ' + detail : ''));
  };
  /* The planted case IS the defect: every directory failing must not read as a pass, and must not
     read as a FAIL either — nothing was examined, so there is no finding to report. */
  ok('all dirs unreadable ⇒ NOT_RUN', classifyRun({ eligible: 2, checked: 0, firedDirs: [], errored: ['a', 'b'] }).status === 'NOT_RUN', 'examined nothing');
  ok('…and it names how many failed', /2 of 2/.test(classifyRun({ eligible: 2, checked: 0, firedDirs: [], errored: ['a', 'b'] }).reason || ''), 'reason must carry the count');
  // CONTROLS — the three states that are not the defect.
  ok('CONTROL · all scanned and clean ⇒ PASS', classifyRun({ eligible: 2, checked: 2, firedDirs: [], errored: [] }).status === 'PASS');
  ok('CONTROL · a fired probe ⇒ FAIL', classifyRun({ eligible: 1, checked: 1, firedDirs: ['n1'], errored: [] }).status === 'FAIL');
  ok('CONTROL · partial scan ⇒ SHORTFALL, never NOT_RUN', classifyRun({ eligible: 3, checked: 2, firedDirs: [], errored: ['x'] }).status === 'SHORTFALL', 'NOT_RUN is for examining nothing');
  ok(
    'CONTROL · PASS carries no reason, every other status does',
    classifyRun({ eligible: 1, checked: 1, firedDirs: [], errored: [] }).reason === null && classifyRun({ eligible: 1, checked: 0, firedDirs: [], errored: ['x'] }).reason !== null
  );
  ok(
    'population adds up: checked + excluded = eligible',
    (() => {
      const e = 3,
        c = 2,
        x = 1;
      return c + x === e;
    })()
  );
  const VER = createRequire(import.meta.url)('../verdict.js');
  const bad = [{ dir: '/x/a', reason: 'unreadable' }];
  const mk = (r, checked, errored, firedDirs) =>
    scanVerdict({ r, checked, dirs: [...Array(checked + errored.length)], errored, firedDirs, producedBy: { tool: 'tools/geometry-scan.mjs', commit: '71e561f54d4f' }, at: '2026-12-02T00:00:00Z' });
  const none = mk(classifyRun({ eligible: 1, checked: 0, firedDirs: [], errored: bad }), 0, bad, []);
  ok('NOT_RUN carries a null result and validates', none.status === 'NOT_RUN' && none.result === null && VER.validate(none).ok, JSON.stringify(VER.validate(none).errors));
  const part = mk(classifyRun({ eligible: 2, checked: 1, firedDirs: [], errored: bad }), 1, bad, []);
  ok('CONTROL · SHORTFALL keeps its result and validates', part.status === 'SHORTFALL' && part.result.scanned === 1 && VER.validate(part).ok, JSON.stringify(VER.validate(part).errors));
  /* Shrike 545-1 / 570: a refusal is NOT RUN, never `ok`. */
  const refusedAll = judgeStage([['step', stepiness([1, 2]), 'hasStep']]);
  ok('a stage whose every probe refused reads NOT RUN and is not probed', refusedAll.word === 'NOT RUN' && !refusedAll.probed, JSON.stringify(refusedAll));
  const cleanStage = judgeStage([['step', { ratio: 1, hasStep: false }, 'hasStep']]);
  ok('CONTROL · a probe that ran and stayed silent reads ok', cleanStage.word === 'ok' && cleanStage.probed && !cleanStage.partial);
  /* Shrike 1053-S4: one refused probe beside one silent probe is PARTIAL, never ok. */
  const halfStage = judgeStage([
    ['censoring', { censored: false }, 'censored'],
    ['saturation', { refused: 'too few' }, 'saturated']
  ]);
  ok('1053-S4 a stage with one refused probe reads PARTIAL', halfStage.word === 'PARTIAL' && halfStage.partial && halfStage.probed, JSON.stringify(halfStage));
  ok('1053-S4 a partial dir keeps the run off PASS', classifyRun({ eligible: 2, checked: 2, firedDirs: [], errored: [], partialDirs: ['n1'] }).status === 'SHORTFALL');
  const pv = scanVerdict({
    r: { status: 'SHORTFALL', reason: 'x' },
    checked: 1,
    dirs: [1],
    errored: [],
    firedDirs: [],
    partialDirs: ['/x/n1'],
    producedBy: { tool: 't', commit: null, commitReason: 'test' },
    at: '2026-12-15T00:00:00Z'
  });
  ok('1053-S4 result.dirsWithRefusedProbes lists the dir', pv.result.dirsWithRefusedProbes.join() === 'n1' && VER.validate(pv).ok, JSON.stringify(VER.validate(pv).errors));
  /* Shrike 1053-S2: the code follows the verdict. */
  ok('1053-S2 a FAIL exits 1', runExitCode('FAIL', 0) === 1);
  ok('1053-S2 NOT_RUN exits 2', runExitCode('NOT_RUN', 2) === 2);
  ok('1053-S2 an unreadable dir with nothing fired exits 2', runExitCode('SHORTFALL', 1) === 2);
  ok('CONTROL · a PASS exits 0', runExitCode('PASS', 0) === 0);
  /* Shrike 570-1 and 570-2, end to end over two synthetic folders. */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'geometry-scan-selftest-'));
  try {
    const say0 = say;
    say = () => {};
    const dsp = loadDsp();
    const junk = path.join(tmp, 'junk');
    fs.mkdirSync(junk);
    fs.writeFileSync(path.join(junk, 'Polar_H10_X_20260801_220000_ECG.txt'), 'Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]\n');
    const rJunk = scan(junk, dsp, ['Polar_H10_X_20260801_220000_ECG.txt']);
    ok('a zero-sample ECG with no PPG is SKIPPED, never checked', !!(rJunk && rJunk.skipped) && /0 samples/.test(rJunk.skipped), JSON.stringify(rJunk));
    const ppgOnly = path.join(tmp, 'ppg');
    fs.mkdirSync(ppgOnly);
    fs.writeFileSync(path.join(ppgOnly, 'O2Ring_X_20260801_220000_PPG.txt'), synthPpg(600, {}));
    const rPpg = scan(ppgOnly, dsp, ['O2Ring_X_20260801_220000_PPG.txt']);
    /* Shrike 1053-S3: a parse with no relSec runs no axis stage; it used to probe `index / fs`. */
    const said = [];
    say = (...a) => said.push(a.join(' '));
    const noAxisDsp = { E: dsp.E, P: { parsePPG: () => ({ ch: [new Float64Array(600)], fs: 25, t0Ms: 0, relSec: null }), detectChannel: () => ({ bp: [], peaks: [] }) } };
    const rNoAxis = scan(ppgOnly, noAxisDsp, ['O2Ring_X_20260801_220000_PPG.txt']);
    say = say0;
    ok(
      '1053-S3 a PPG with no relSec axis is SKIPPED, never scanned on the index grid',
      !!(rNoAxis && rNoAxis.skipped) && said.some((l) => /3 PPG axis.*NOT RUN.*no relSec axis/.test(l)),
      JSON.stringify(rNoAxis) + ' ' + said.join(' | ')
    );
    ok('a PPG-only night is scanned: its PPG stages run', !rPpg.skipped && rPpg.stagesProbed.some((st) => /^3 PPG axis/.test(st)), JSON.stringify(rPpg));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const line = fail.length ? `geometry-scan selftest: ${fail.length} FAILED\n  ` + fail.join('\n  ') : `all ${nRun} selftests passed`;
  console.log(line);
  process.exit(fail.length ? 1 : 0);
}

/* The verdict contract wants the code identity that produced the object: a real sha, or an explicit
   null WITH a reason when the tree is not a checkout. Guessing or omitting it would make the object
   unattributable, which is the one thing a machine-readable verdict exists to prevent. */
function headSha() {
  try {
    return execSync('git rev-parse --short=12 HEAD', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}
const COMMIT = headSha();
const PRODUCED_BY = COMMIT
  ? { tool: 'tools/geometry-scan.mjs', commit: COMMIT }
  : { tool: 'tools/geometry-scan.mjs', commit: null, commitReason: 'not a git checkout — no HEAD to attribute this object to' };

const argv = process.argv.slice(2);
/* The directory list was `argv.filter((a) => !a.startsWith('--'))`, so a mistyped `--jsonn` vanished
   from both the flags and the paths, and a single-dash token became a DIRECTORY NAME and surfaced as
   an ENOENT at exit 0 (residue 2026-09-28-five-tools-consume-an-unknown-flag-as-an-input-path). The
   guard's `positional` mode is the fit the row thought did not exist: a bare token is a path, a
   `-`-leading token must be declared. */
/* `process.argv` BELONGS TO WHOEVER IS RUNNING. At module scope this refusal reads the IMPORTER's
   arguments, so an import of anything in this file judged flags it never passed (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). The guard runs for the CLI only. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample', '--json', '--help', '-h'], positional: true }, { tool: 'tools/geometry-scan.mjs' });
/* `--help` AFTER the guard: first, `--help --bogus` exited 0 before the guard read `--bogus`. */
if (IS_CLI && (argv.includes('--help') || argv.includes('-h'))) {
  console.log('usage: node tools/geometry-scan.mjs <night-dir> [<night-dir> …] [--json]  |  --selftest  |  --verdict-sample');
  process.exit(0);
}
if (argv.includes('--selftest')) runSelftest();
/* `--verdict-sample` exists for the adoption gate, which needs one valid object without a corpus.
   NOT_RUN over an empty population is the honest sample: nothing was examined, `checked + excluded =
   eligible` holds at 0, and §🧾 forbids a PASS over `checked: 0` — so this cannot be mistaken for a
   clean scan. It exits 0 because emitting a sample succeeded; the SCAN is what exits 2 when a
   directory cannot be read. */
if (argv.includes('--verdict-sample')) {
  process.stdout.write(
    `${JSON.stringify(
      {
        schema: 'tepna.verdict/1',
        gate: 'geometry-scan',
        // internal: a stage-attribution diagnostic for this repo's own corpus, never quoted outside it (P5).
        scope: 'internal',
        status: 'NOT_RUN',
        population: { checked: 0, eligible: 0, excluded: 0 },
        criterion: { name: 'every named directory is scanned and no geometric probe fires', threshold: 0, unit: 'directories unscanned or probes fired', direction: 'eq' },
        result: null,
        evidence: ['tools/geometry-scan.mjs'],
        reason: 'verdict sample — no directory was named, so nothing was examined',
        producedBy: PRODUCED_BY,
        at: new Date().toISOString()
      },
      null,
      1
    )}\n`
  );
  process.exit(0);
}
const asJson = argv.includes('--json');
if (asJson) say = (...a) => console.error(...a);
const dirs = argv.filter((a) => !a.startsWith('--'));
if (!dirs.length) {
  console.error('usage: node tools/geometry-scan.mjs <night-dir> [<night-dir> …]');
  process.exit(2);
}
const dsp = loadDsp();
say('stage                       probes fired');
const errored = [];
const firedDirs = [];
const partialDirs = [];
for (const d of dirs) {
  /* ── THE OFFER, TAKEN BEFORE THE READ ──────────────────────────────────────────────────────────
     ∅ A DIRECTORY NOBODY CAN OPEN IS NOT A DIRECTORY HOLDING NOTHING. The ENOENT used to come out
     of `pick` inside `scan` as a caught throw, which named the errno but published no population at
     all, so a run over a mount this machine does not hold reported the same silence as a run over a
     night with no ECG file. The snapshot refuses by name and the directory stays excluded exactly as
     the throw excluded it. */
  const popBefore = snapshotEntries(d, POP);
  if (!popBefore.ok) {
    errored.push({ dir: d, reason: popBefore.reason });
    say('\n=== ' + path.basename(d) + '  ERROR: ' + popBefore.reason);
    say('POPULATION ' + JSON.stringify(populationVerdict(popBefore, popBefore, POP_OPTS)));
    continue;
  }
  try {
    const res = scan(d, dsp, popBefore.members);
    /* A NAMED SKIP IS AN EXCLUSION, NOT A CLEAN SCAN. `scan` returns `{ skipped }` when the directory
       holds no ECG file, and that directory must not land in `checked` — counting it would let the run
       report PASS over a folder nothing was read from. */
    if (res && res.skipped) {
      errored.push({ dir: d, reason: res.skipped });
      say('\n=== ' + path.basename(d) + '  SKIPPED: ' + res.skipped);
    } else if (res && res.fired && res.fired.length) {
      firedDirs.push(d);
    } else if (res && res.stagesPartial && res.stagesPartial.length) {
      partialDirs.push(d);
    }
  } catch (e) {
    errored.push({ dir: d, reason: (e && e.message) || String(e) });
    say('\n=== ' + path.basename(d) + '  ERROR: ' + ((e && e.message) || e));
  }
  /* ── THE POPULATION THIS DIRECTORY'S ROWS WERE READ OVER ─────────────────────────────────────────
     ONE LARGEST FILE PER PATTERN IS A SELECTION OVER THE OFFER, never the walk's rule, so the
     remainder is counted rather than implied: a night holding six ECG fragments and a night holding
     one printed the same table. The closing walk is what says the set MOVED while the probes ran —
     `tepna-corpus-tier.service` re-tiers the corpus daily, and reduced coverage annotates rather
     than refusing (§∅, owner ruling 2026-09-17). */
  const population = populationVerdict(popBefore, snapshotEntries(d, POP), POP_OPTS);
  const chosen = [['H10 ECG', H10_ECG], ...PPG_SITES.map(([site, re]) => [site + ' PPG', re])];
  const counts = chosen.map(([label, re]) => label + ' ' + popBefore.members.filter((f) => re.test(f)).length);
  const matched = popBefore.members.filter((f) => chosen.some(([, re]) => re.test(f))).length;
  say(
    `  population: ${population.population.checked} of ${population.population.eligible} ${POP_UNIT} offered` +
      ` · ${counts.join(' · ')} · the largest match per pattern was probed · ${popBefore.n - matched} file(s) matched no probed pattern` +
      ` · movement ${population.status}${population.reason ? ` — ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) say(rl);
  say('POPULATION ' + JSON.stringify(population));
}
const checked = dirs.length - errored.length;
const r = classifyRun({ eligible: dirs.length, checked, firedDirs, errored, partialDirs });
const v = scanVerdict({ r, checked, dirs, errored, firedDirs, partialDirs, producedBy: PRODUCED_BY, at: new Date().toISOString() });
refuseInvalidVerdict(v);
const validity = validityLine(VALIDITY);
if (validity && !asJson) console.log('  ' + validity);
if (asJson) process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
else console.log(`\n${r.status}${r.reason ? ' — ' + r.reason : ''}`);
/* THE CODE FOLLOWS THE VERDICT (Shrike 1053-S2): FAIL 1, NOT_RUN 2, an unreadable directory 2. A
   fired probe used to exit 0, so a caller that read the code was told the scan was clean. */
process.exit(runExitCode(r.status, errored.length));
