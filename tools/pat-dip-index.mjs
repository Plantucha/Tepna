#!/usr/bin/env node
/*
 * tools/pat-dip-index.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE ΔPAT DIP INDEX PER NIGHT — the relative estimand (PAT-RELATIVE-REFRAME-2026-08-17 §3.1).
 *
 * Runs `PATAlign.patDipEvents` (twin-gated in `tests/dex-tests.js`, `pat-align · dip-detector`) over
 * real nights, using `pat-finger-coupler.mjs`'s own train extraction — the same R-peak and foot
 * trains its absolute-PAT analysis reads, so the two estimands are compared on identical fiducials
 * and neither can blame the other's parsing.
 *
 * WHAT IT PRINTS, per night: the dip index (events/h of covered beat time), the event depths, the
 * artifact share, and `medianAbsDevMs` — the per-beat noise floor Θ competes with. The index is an
 * AUTONOMIC statistic (arousal surrogate); it is not BP and not "vascular" (the brief carries the
 * citations and the restraint argument).
 *
 * ⚠️ NO CHANCE FLOOR YET. Unlike the coupler this does not circular-shift a surrogate; a dip is a
 * within-train excursion, so the honest null is a beat-order shuffle within windows, which is owed
 * before any cross-corpus claim. Until then the numbers are DESCRIPTIVE.
 *
 *   node tools/pat-dip-index.mjs <captures-root> [--theta 10] [--beats 4] [--json]
 */
import { readdirSync, existsSync } from 'node:fs';
import { populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { pairsIn } from './pat-finger-coupler.mjs';
import { loadDsps, ecgRpeakTimes, ppgFootTimes } from './pat-matchrate-strict.mjs';
import { readFileSync, statSync } from 'node:fs';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { badRowLine, pairSeams, partialLine, sharedSpan } from './pat-seams.mjs';

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────
   Row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar: the foot extractor has
   taken a `runsText` validity sidecar since the PAT foot ports landed, and this caller handed it
   none, so a blanking run the box recorded reached the foot detector as signal — a flat rail is a
   plausible diastole, and no reader could tell it from one. `readRunsSidecar` names which of four
   things happened per stream, and the tally prints beside the numbers: §∅, reduced coverage
   annotates, and an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of
   this corpus predates the writer, so most streams read `absent` and parse exactly as they did
   before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--theta', '--beats', '--leg'], boolean: ['--json', '--verdict-sample'], positional: true };

const require = createRequire(import.meta.url);
const PATAlign = require('../pat-align.js');

const argv = process.argv.slice(2);
/* `process.argv` BELONGS TO WHOEVER IS RUNNING: at module scope this refusal would read the
   IMPORTER's arguments, so it runs for the CLI only (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pat-dip-index' });
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const ROOT = positionalArgs(argv, ARGV_SPEC).find((a) => existsSync(a));
const THETA = +opt('--theta', 10);
const NBEATS = +opt('--beats', 4);
const AS_JSON = argv.includes('--json');
const LEG = opt('--leg', 'finger'); // finger (O2Ring, via the coupler's own pairing) | ankle (Verity)

/* Overlap-aware ECG×Verity pairing — the coupler's `pairsIn` is deliberately ring-locked (its whole
   point is not falling back to the wrist), so the ankle leg gets its own selector with the SAME
   overlap-max rule. Pairing biggest-with-biggest instead is how this tool's first ankle probe read
   floors of ~1150 ms: two non-overlapping sessions, nearest-lag ≈ uniform mod one RR. */
const RE_VERITY = /(?:VeritySense|Polar_Sense).*_PPG\.txt$/i;
const RE_ECG2 = /_ECG\.txt$/i;
function anklePair(dir) {
  const cand = (re) =>
    readdirSync(dir)
      .filter((f) => re.test(f))
      .map((f) => ({ f: join(dir, f), size: statSync(join(dir, f)).size }))
      .sort((a, b) => b.size - a.size)
      .slice(0, 4);
  /* The callback takes the PATH beside the text — the sidecar is named from the path, and only
     this layer holds it. BOTH legs take it now: a string at `ecgRpeakTimes` position two is the
     `_ECGRUNS.txt` bytes, and an object there is still `opts`, so no existing caller moved (row
     2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar, ported 2026-11-05). */
  const parse = (list, fn) =>
    list
      .map((c) => {
        try {
          const r = fn(readFileSync(c.f, 'utf8'), c.f);
          return r.t0Ms == null ? null : { file: basename(c.f), path: c.f, rec: r };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
     This tool names no axis anywhere, so it passes none and inherits the program default.
     INHERITED AXIS IS `counter`. CORRECTED 2026-12-01: this block read `linear` from 2026-11-25,
     and PR #4783 had already moved the shared default on 2026-11-10, owner-accepted. So every
     number here is a counter-axis number, and a later flip of the program default moves them.
     The suite group `pat · ecg-axis · declared` holds this token against the shared default. */
  const E = parse(cand(RE_ECG2), (text, path) => ecgRpeakTimes(text, runsOf(path, 'ECG')));
  const P = parse(cand(RE_VERITY), (text, path) => ppgFootTimes(text, runsOf(path, 'PPG')));
  let best = null;
  for (const e of E)
    for (const p of P) {
      const s0 = Math.max(e.rec.t0Ms, p.rec.t0Ms);
      const e0 = Math.min(e.rec.t0Ms + e.rec.durSec * 1000, p.rec.t0Ms + p.rec.durSec * 1000);
      const min = (e0 - s0) / 60000;
      if (min > (best?.overlapMin ?? 0)) best = { ecg: e, ppg: p, overlapMin: min };
    }
  return best ? [best] : [];
}

/** The clock seams of one selected pair. Both dip tools read them here, so one rule covers the two. */
const seamsOf = (pair) =>
  pairSeams([
    { path: pair.ecg.path, stream: 'ECG' },
    { path: pair.ppg.path, stream: 'PPG' }
  ]);

/** Minutes the foot train lost in gaps that the detector still counts as covered. A foot interval over
 *  1.5 times the median holds no pulse for its excess, and only a gap over `maxGapMs` leaves the
 *  denominator. Null when the trains share no stretch. PURE. */
function shortGapMin(R, F, maxGapMs = 5000) {
  const sh = sharedSpan(R, F);
  if (!sh) return null;
  const d = [];
  for (let i = 1; i < F.length; i++) if (F[i - 1] >= sh.lo && F[i] <= sh.hi) d.push(F[i] - F[i - 1]);
  if (!d.length) return null;
  const med = d.slice().sort((a, b) => a - b)[d.length >> 1];
  let lost = 0;
  for (const x of d) if (x > 1.5 * med && x <= maxGapMs) lost += x - med;
  return lost / 60000;
}

const DASH = (v, unit = '') => (v == null ? '—' : v + unit);

function main() {
  /* Without this, pairsIn's per-file try/catch converts "DSPs not loaded" into "no ECG+ring pair" —
     a wrong diagnosis wearing an honest skip's clothes (it cost this tool its first run). */
  loadDsps();
  if (!ROOT) {
    console.error('usage: node tools/pat-dip-index.mjs <captures-root> [--theta 10] [--beats 4] [--json]');
    process.exit(2);
  }
  /* THE POPULATION IS MEASURED, NOT ASSUMED. `tepna-corpus-tier.service` re-tiers the corpus daily,
     so a run can open over one night set and close over another and report a figure that describes
     neither. `snapshotNights` is the same enumeration this loop used to do by hand, and the closing
     snapshot turns a moved population into a SHORTFALL verdict instead of a silent narrowing. */
  const popBefore = snapshotNights(ROOT);
  const nights = popBefore.nights;
  const rows = [];
  for (const night of nights) {
    const pair = (LEG === 'ankle' ? anklePair(join(ROOT, night)) : pairsIn(join(ROOT, night)))[0];
    if (!pair) {
      rows.push({ night, skip: 'no overlapping ECG+' + (LEG === 'ankle' ? 'Verity' : 'ring') + ' pair' });
      continue;
    }
    const R = pair.ecg.rec.times,
      F = pair.ppg.rec.times;
    const seams = seamsOf(pair);
    const r = PATAlign.patDipEvents(R, F, { minDipMs: THETA, minBeats: NBEATS, ...(seams.tMs ? { seamsMs: seams.tMs } : {}) });
    const gapMin = shortGapMin(R, F);
    if (!r.ok) {
      rows.push({
        night,
        skip: r.reason,
        files: { ecg: pair.ecg.file, ppg: pair.ppg.file },
        seamsUnknown: seams.unknown,
        seamsPartial: seams.partial,
        seamBadRows: seams.nBad,
        seamsApplied: r.seams ? r.seams.applied : null,
        segmentsApplied: r.segments ? r.segments.applied : null,
        noiseFloorMs: r.medianAbsDevMs != null ? +r.medianAbsDevMs.toFixed(1) : undefined,
        artifactPct: r.artifactShare != null ? +(100 * r.artifactShare).toFixed(1) : undefined
      });
      continue;
    }
    rows.push({
      night,
      files: { ecg: pair.ecg.file, ppg: pair.ppg.file },
      overlapMin: +pair.overlapMin.toFixed(0),
      nPairs: r.nPairs,
      coveredHr: +r.coveredHr.toFixed(2),
      dipIndexPerHr: +r.dipIndexPerHr.toFixed(2),
      chancePerHr: +r.chanceIndexPerHr.toFixed(2),
      lift: r.liftVsChance == null ? null : +r.liftVsChance.toFixed(1),
      nEvents: r.nEvents,
      medianDepthMs: r.nEvents
        ? +r.events
            .map((e) => e.medianDepthMs)
            .sort((a, b) => a - b)
            [r.nEvents >> 1].toFixed(1)
        : null,
      artifactPct: +(100 * r.artifactShare).toFixed(1),
      noiseFloorMs: +r.medianAbsDevMs.toFixed(1),
      /* PAT-1 (321 F1) — `false` means no seam list reached the detector, so the denominator above is
         seam-blind. `seamsUnknown` names each leg whose list this run could not read: one read leg
         makes `seamsApplied` true while the other leg stays unknown. */
      seamsUnknown: seams.unknown,
      seamsPartial: seams.partial,
      seamBadRows: seams.nBad,
      // The same contract for the sensor connections: `false` means no list reached the detector.
      segmentsApplied: r.segments ? r.segments.applied : null,
      nNoBaseline: r.nNoBaseline,
      seamsApplied: r.seams ? r.seams.applied : null,
      seamExcludedMin: r.seams && r.seams.applied ? +(r.seams.excludedMs / 60000).toFixed(2) : null,
      /* The covered hours hold these minutes although the foot train has no beat in them. */
      footGapMinInCovered: gapMin == null ? null : +gapMin.toFixed(2)
    });
  }
  const population = populationVerdict(popBefore, snapshotNights(ROOT), { tool: 'tools/pat-dip-index.mjs' });
  if (AS_JSON) {
    console.log(JSON.stringify({ theta: THETA, minBeats: NBEATS, rows, population }, null, 1));
    return;
  }
  console.log(`ΔPAT dip index — Θ=${THETA} ms, ≥${NBEATS} core beats (descriptive; no chance floor yet)\n`);
  console.log('night        overlap  pairs  covered  gapMin  dips/h  chance/h  lift  medDepth  artifact%  noiseFloor');
  for (const r of rows) {
    if (r.skip) {
      console.log(`${r.night}  ⊘ ${r.skip}`);
      continue;
    }
    console.log(
      `${r.night}  ${String(r.overlapMin + 'm').padStart(6)}  ${String(r.nPairs).padStart(5)}  ` +
        `${String(r.coveredHr + 'h').padStart(7)}  ${String(DASH(r.footGapMinInCovered)).padStart(6)}  ${String(r.dipIndexPerHr).padStart(6)}  ${String(r.chancePerHr).padStart(8)}  ${String(r.nEvents ? (r.lift == null ? '∞' : r.lift) : '—').padStart(4)}  ` +
        `${String(r.medianDepthMs == null ? '—' : r.medianDepthMs + 'ms').padStart(8)}  ${String(r.artifactPct).padStart(8)}  ${String(r.noiseFloorMs + 'ms').padStart(9)}`
    );
  }
  const blind = rows.filter((r) => r.seamsApplied === false).length;
  const half = rows.filter((r) => r.seamsApplied && r.seamsUnknown.length).length;
  const asked = rows.filter((r) => r.seamsApplied != null).length;
  console.log(`\nclock seams: ${asked - blind - half} of ${asked} night(s) had the seam list of both legs · ${half} had one leg · ${blind} had none, so their covered hours can hold a seam.`);
  console.log(badRowLine(rows.map((r) => r.seamBadRows)));
  console.log(partialLine(rows.map((r) => r.seamsPartial)));
  if (rows.some((r) => r.segmentsApplied === false)) console.log('\nNo sensor-connection list reached the detector, so a run or a covered span can cross a reconnect.');
  /* The text run says it too. A population that moved under a table nobody re-read is the defect. */
  /* A STABILITY VERDICT IS NOT A COVERAGE FIGURE (residue
     `2026-12-08-nine-tools-print-a-stability-verdict-as-a-coverage-figure`). `populationVerdict`
     counts the nights that STAYED in the root between the two snapshots, and never the nights this
     run covered. `tools/tch-multinight.mjs` carries the first repair of this sentence. */
  console.log(
    `\nroot stability: ${population.status} — ${population.population.checked} of ${population.population.eligible} night(s) stayed in the root through the run` +
      (population.reason ? `\n  ${population.reason}` : '')
  );
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* The corpus-free sample the adoption gate runs: the measured shape this tool reports, which is a
   population that did NOT move across the run. Synthetic snapshots, so the sample costs no corpus
   read and stays runnable where the captures are absent. */
function verdictSample() {
  const at = '2026-10-21T00:00:00Z';
  const nights = ['2026-06-11', '2026-06-12', '2026-06-13'];
  const snap = { ok: true, root: ROOT_SAMPLE, reason: null, n: nights.length, nights, digest: null, maxCtimeMs: null, at };
  return populationVerdict(snap, snap, { tool: 'tools/pat-dip-index.mjs', at });
}

const ROOT_SAMPLE = '/srv/data/tepna-corpus/smoketest-captures';

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI && argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
} else if (IS_CLI) main();
export { main, anklePair, seamsOf, shortGapMin };
