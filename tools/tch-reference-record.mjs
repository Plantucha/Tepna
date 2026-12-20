#!/usr/bin/env node
/*
 * tools/tch-reference-record.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE PUBLIC RECORD OF THE HAT'S REFERENCE CHECK — pooled figures only, and the card reads it.
 *
 * `tools/tch-firmware-reference.mjs` scores each night against a two-detector beat consensus and
 * writes one row per night to a ledger that lives OUTSIDE every checkout: those rows are numbers
 * about a person's nights, and the owner ruled on 2026-09-24 that they stay off the public repo.
 * This tool reads the two run objects that tool prints (`--axis host` and `--axis wall`, both with
 * `--solid auto`), keeps the POOLED figures, and writes two artifacts:
 *
 *   1. `analysis/published-numbers/tch-firmware-reference-<date>.json` — the published record.
 *   2. `codegen/generated/tch-reference-record.js` — the same bytes as a classic script, which
 *      `tools/build-analysis.mjs` inlines into `sensor-trio-night.html`. The card composes its
 *      validation note from it, so no number on the card is typed by hand
 *      (TCH-REFERENCE-POPULATIONS §5.3). A card that cannot find the record REFUSES the note; it
 *      never falls back to a stale sentence.
 *
 * WHAT IT DECIDES (two verdicts, both pre-stated):
 *
 *   `tch-reference-record:no-private-data` — three rules over every leaf of the record: no absolute
 *   filesystem path, no array of more than two ISO dates (a date range IS two), and no per-night row
 *   array. Rule 1 also REWRITES the run verdicts' `evidence`, which names the corpus root, to
 *   CORPUS_PLACEHOLDER; the scan then re-reads what was written, so the verdict judges the bytes and
 *   not the intention. A FAIL here means the record must not be committed.
 *
 *   `tch-reference-record:bias-stratum` (one per axis) — §4's second criterion, which the first
 *   full-corpus run left owed: is the solid stratum's mean bias the same sign as the all-nights mean
 *   AND inside the all-nights 95 % CI? Same sign and inside ⇒ the misread is the estimator's, not the
 *   nights'. The CI is a BOOT_DRAWS-draw bootstrap of the mean on a fixed seed, so it reproduces
 *   byte-for-byte. Three statuses, in this pre-stated order:
 *     · solid nights < CI_MIN_NIGHTS ⇒ UNDERPOWERED. The bound is twice the sibling tool's own
 *       MIN_NIGHTS and is a property of the COUNT, fixed before any value is read (§4: "The solid
 *       stratum will most likely read UNDERPOWERED. Report it with its n and a bound. Do not call it
 *       a FAIL.").
 *     · else, any judged corner whose all-nights CI CONTAINS ZERO ⇒ UNKNOWN. A sign comparison
 *       against an interval that straddles zero decides nothing, and reporting it as a PASS would
 *       read as agreement where there is no measurement.
 *     · else PASS when every judged corner meets both legs, FAIL otherwise.
 *   The H10 is REPORTED, NEVER JUDGED, exactly as in the sibling tool: the reference is built from
 *   its own detections, so its measured error is a lower bound on something the reference cannot see.
 *
 * The paired drift (host − wall on the reference-measured σ, per corner) is carried too, against
 * §4's 0.05 bpm line. It is a PAIRED comparison over the nights both runs scored.
 *
 * Pure, no network. Deterministic: same two run objects in, same bytes out, apart from `generated`
 * and `producedBy.commit`.
 *
 * USAGE
 *   node tools/tch-reference-record.mjs --host <host run.json> --wall <wall run.json> [--date YYYY-MM-DD]
 *   node tools/tch-reference-record.mjs --host h.json --wall w.json --out analysis/published-numbers/tch-firmware-reference-2026-11-06.json --js codegen/generated/tch-reference-record.js
 *   node tools/tch-reference-record.mjs --selftest | --verdict-sample
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). `--out` and `--js` join their path under
 * the root of this tool, and the two files they name are tracked. A run by full path from another
 * checkout wrote the record and its twin there. The run now refuses with exit 2 before it reads a
 * leg. A run with neither flag prints the record, writes no file and keeps its reach.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BAND_ABS, BAND_REL, MIN_NIGHTS, PASS_FRAC, median, withinBand } from './tch-firmware-reference.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { PRODUCER_COMMIT_NOTE } from './fold-generation.mjs';
import { LEDGER_PATH, PINNED_OPEN, parseRows } from './residue-ids.mjs';
import { exitForAll } from './verdict-exit.mjs';
import { writeRootOrDie } from './write-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const req = createRequire(import.meta.url);
const V = req(path.join(ROOT, 'verdict.js'));

export const SCHEMA = 'tepna.published-number-record/1';
export const KEYS = ['h10', 'verity', 'o2'];
export const JUDGED = ['verity', 'o2'];
export const AXES = ['host', 'wall'];
export const BOOT_DRAWS = 20000;
export const BOOT_SEED = 20260926;
export const CI_MIN_NIGHTS = 2 * MIN_NIGHTS;
export const DRIFT_LINE = 0.05;
export const CORPUS_PLACEHOLDER = '<box captures root>/**/{*_ECG.txt,*_RR.txt,*_PPG.txt,*_SPO2.csv}';
export const TWIN_GLOBAL = 'TCH_REFERENCE_RECORD';
export const SUPERSEDES = 'analysis/published-numbers/tch-firmware-reference-2026-10-18.json';
export const BRIEF = 'briefs/TCH-REFERENCE-POPULATIONS-2026-10-13-BRIEF.md';

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
/* ∅ THE MAXIMUM BIAS OF NOTHING IS NOT ZERO. Until 2026-11-15 `buildRecord` reduced every absent key
   to 0 before the maximum, so a run that scored no night published `maxAbsBias: 0` beside siblings
   that read null (`claims.h10Measured`, `dateFirst`, `rhoVO`) — an absence wearing the shape of a
   measured zero. The reduction runs over the keys that SCORED, and a measured bias of 0 stays 0:
   `Number.isFinite(0)` is true, so 0 is kept and only "no number at all" is refused. */
export function maxAbsBiasOf(med) {
  const scored = KEYS.filter((k) => med && med[k] && Number.isFinite(med[k].bias));
  return scored.length ? Math.max(...scored.map((k) => Math.abs(med[k].bias))) : null;
}

/* ∅ A RECORD THAT SCORED NO NIGHT IS A TEMPLATE, NOT A MEASUREMENT. `scrubVerdict`'s population is the
   record's LEAVES, so it reads PASS over a record with no scored night, and `main()` would write that
   file — a PASS over zero scored nights is invalid. */
export function nothingScored(rec) {
  const n = rec && rec.claims && rec.claims.nightsScored;
  return !(n > 0);
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

export function okRows(run) {
  return ((run && run.detail && run.detail.nights) || []).filter((r) => r && r.ok);
}

/* ── the bootstrap: one PRNG, one seed, so a CI is a fact about the data and not about the run ──── */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootCiMean(xs, draws = BOOT_DRAWS, seed = BOOT_SEED) {
  const x = xs.filter(Number.isFinite);
  if (!x.length) return null;
  const rnd = mulberry32(seed);
  const ms = new Array(draws);
  for (let b = 0; b < draws; b++) {
    let s = 0;
    for (let i = 0; i < x.length; i++) s += x[(rnd() * x.length) | 0];
    ms[b] = s / x.length;
  }
  ms.sort((a, b) => a - b);
  return { n: x.length, mean: mean(x), median: median(x), lo: ms[Math.floor(0.025 * draws)], hi: ms[Math.ceil(0.975 * draws) - 1] };
}

/* ── §8's paired drift, recomputed from the two runs rather than quoted from the brief ──────────── */
/* A PAIR IS ONLY A PAIR WHEN BOTH LEGS CARRY THE SAME REFERENCE AXIS. `detail.axis` was the only
   thing the two legs were ever checked on, and that check cannot see which timebase the REFERENCE was
   built on (`tools/tch-firmware-reference.mjs --reference-axis`, residue
   2026-10-18-tch-reference-and-h10-corner-sit-on-two-axes). A device-axis host leg against a
   corrected-axis wall leg differs in TWO things at once, and the difference would be published as the
   host discipline's cost. A legacy run carries no `detail.referenceAxis` and reads as `device`, which
   is the only axis the reference ever had before the option existed. */
export const REF_AXIS_DEFAULT = 'device';
export function runReferenceAxis(run) {
  return (run && run.detail && run.detail.referenceAxis) || REF_AXIS_DEFAULT;
}
/* THE GATE READS THE STAMP WITHOUT A DEFAULT (Shrike 716 S2, S3). Two runs that never stamped
   `detail.referenceAxis` both read `device` above, so the match guard found nothing to refuse, and the
   record published `device` as its own claim. A legacy run and a run whose stamp was lost read the
   same. This names each leg that carries no stamp. `main` refuses such a leg unless the caller passes
   `--legacy-unstamped`, and the record carries the list in `referenceAxisLegs.unstamped`, so a reader can tell "built on device" from
   "never said". */
export function stampMissing(runs) {
  return ['host', 'wall', 'hostCorrected', 'wallCorrected'].filter((k) => runs && runs[k] && !(runs[k].detail && runs[k].detail.referenceAxis));
}
/* BOTH FILES OR NEITHER (Shrike 716 S1). Each file is written to a temporary path first, and the
   renames run only after both writes succeeded, so a failed write leaves no record without its twin. */
export function writePair(files) {
  const tmp = [];
  try {
    for (const [p, body] of files) {
      const t = p + '.tmp-' + process.pid;
      fs.writeFileSync(t, body);
      tmp.push([t, p]);
    }
  } catch (e) {
    for (const [t] of tmp) fs.rmSync(t, { force: true });
    throw e;
  }
  for (const [t, p] of tmp) fs.renameSync(t, p);
}
export function pairedDrift(hostRun, wallRun) {
  const hRef = runReferenceAxis(hostRun),
    wRef = runReferenceAxis(wallRun);
  if (hRef !== wRef) {
    const corners = {};
    for (const k of KEYS) corners[k] = null;
    return {
      quantity: 'reference-measured σ, host axis − wall axis, per night',
      nights: 0,
      first: null,
      last: null,
      line: DRIFT_LINE,
      referenceAxis: null,
      refused:
        'the host leg built its reference on the ' +
        hRef +
        ' axis and the wall leg on the ' +
        wRef +
        ' axis — a σ is not comparable across reference axes either, so the difference would carry two changes at once',
      corners
    };
  }
  const H = new Map(okRows(hostRun).map((r) => [r.night, r]));
  const W = new Map(okRows(wallRun).map((r) => [r.night, r]));
  const nights = [...H.keys()].filter((n) => W.has(n)).sort();
  const corners = {};
  for (const k of KEYS) {
    const d = nights.map((n) => H.get(n).trueSd[k] - W.get(n).trueSd[k]).filter(Number.isFinite);
    corners[k] = d.length
      ? { n: d.length, medianAbs: r3(median(d.map(Math.abs))), median: r3(median(d)), hostLarger: d.filter((v) => v > 0).length, material: median(d.map(Math.abs)) > DRIFT_LINE }
      : null;
  }
  return {
    quantity: 'reference-measured σ, host axis − wall axis, per night',
    nights: nights.length,
    first: nights[0] || null,
    last: nights[nights.length - 1] || null,
    line: DRIFT_LINE,
    referenceAxis: hRef,
    refused: null,
    corners
  };
}

/* ── per corner, how many nights the classic hat put inside the pre-stated band ─────────────────── */
export function inBandCounts(run) {
  const rows = okRows(run);
  const out = {};
  for (const k of KEYS) {
    const judged = rows.filter((r) => r.hat && r.trueSd && Number.isFinite(r.hat[k]) && Number.isFinite(r.trueSd[k]));
    const pass = judged.filter((r) => withinBand(r.hat[k], r.trueSd[k])).length;
    const fraction = judged.length ? r3(pass / judged.length) : null;
    /* THE CORNER'S LABEL IS THE PER-NIGHT RATE AGAINST THE PRE-STATED PASS_FRAC, never the pooled
       medians. On this corpus every corner's MEDIAN σ̂ sits inside the band while the Verity clears it
       on 54 % of nights: a median difference is not the band test, and a card that read the medians
       would call a corner checked that the estimator misses half the time. */
    out[k] = { pass, of: judged.length, fraction, status: fraction == null ? null : fraction >= PASS_FRAC ? 'reference-checked' : 'unvalidated', reads: readsHowOff(rows, k) };
  }
  return out;
}

/* over-reads / under-reads: the SIGN of (hat − true) on the pooled medians, so the card never has to
   decide it from a hard-coded sentence. The sign is a direction and says nothing about the band —
   whether the corner is reference-checked is the per-night rate in `inBandCounts`. */
export function readsHowOff(rows, k) {
  const hat = median(rows.map((r) => r.hat && r.hat[k]).filter(Number.isFinite));
  const tru = median(rows.map((r) => r.trueSd && r.trueSd[k]).filter(Number.isFinite));
  if (!Number.isFinite(hat) || !Number.isFinite(tru)) return null;
  if (r3(hat) === r3(tru)) return 'matches';
  return hat > tru ? 'over-reads' : 'under-reads';
}

/* ── §4's second criterion ──────────────────────────────────────────────────────────────────────── */
export function biasStratum(run, opts = {}) {
  const rows = okRows(run);
  const solidList = (run && run.detail && run.detail.solid && run.detail.solid.nights) || [];
  const solid = new Set(solidList);
  const sol = rows.filter((r) => solid.has(r.night));
  const corners = {};
  for (const k of KEYS) {
    const all = bootCiMean(rows.map((r) => r.bias && r.bias[k]).filter(Number.isFinite), opts.draws, opts.seed);
    const str = sol.length ? bootCiMean(sol.map((r) => r.bias && r.bias[k]).filter(Number.isFinite), opts.draws, opts.seed) : null;
    /* BOTH LEGS ARE EVALUATED AT THE PUBLISHED PRECISION — the three decimals this record prints,
       which is what a reader can re-check. On the raw doubles a constant sample's mean differs in the
       last bits between two sample sizes, and `inside` then flips on a float artifact rather than on
       a measurement; the CI widths here are ~0.01–0.08 bpm, two orders above the rounding step. */
    const zeroCrossing = all ? r3(all.lo) <= 0 && r3(all.hi) >= 0 : null;
    const sameSign = all && str ? Math.sign(r3(all.mean)) === Math.sign(r3(str.mean)) : null;
    const insideCi = all && str ? r3(str.mean) >= r3(all.lo) && r3(str.mean) <= r3(all.hi) : null;
    corners[k] = {
      judged: JUDGED.indexOf(k) >= 0,
      allNights: all ? { n: all.n, mean: r3(all.mean), median: r3(all.median), ci: [r3(all.lo), r3(all.hi)] } : null,
      stratum: str ? { n: str.n, mean: r3(str.mean), median: r3(str.median), ci: [r3(str.lo), r3(str.hi)] } : null,
      sameSign,
      insideCi,
      zeroCrossing,
      meets: sameSign === true && insideCi === true
    };
  }
  const judged = KEYS.filter((k) => corners[k].judged);
  const n = sol.length;
  const met = judged.filter((k) => corners[k].meets).length;
  const crossing = judged.filter((k) => corners[k].zeroCrossing === true);
  let status, reason;
  if (!rows.length) {
    status = 'NOT_RUN';
    reason = 'the run scored no night, so no bias exists to stratify';
  } else if (n < CI_MIN_NIGHTS) {
    status = 'UNDERPOWERED';
    reason = `${n} solid night(s) against the pre-stated minimum of ${CI_MIN_NIGHTS} (twice the sibling tool's MIN_NIGHTS of ${MIN_NIGHTS}) — the per-corner comparison is reported, not decided`;
  } else if (crossing.length) {
    status = 'UNKNOWN';
    reason = `the all-nights bias CI contains zero on ${crossing.join(' and ')}, so a sign comparison decides nothing`;
  } else if (met === judged.length) {
    status = 'PASS';
    reason = null;
  } else {
    status = 'FAIL';
    reason = `${met}/${judged.length} judged corner(s) meet both legs — a stratum bias outside the all-nights CI says the nights, not the estimator, carry part of the misread`;
  }
  return { status, reason, stratumNights: n, stratumListed: solidList.length, allNights: rows.length, judged, met, corners };
}

export function biasStratumVerdict(run, meta = {}) {
  const b = biasStratum(run, meta);
  const span = okRows(run)
    .map((r) => r.night)
    .sort();
  const solidSpan = okRows(run)
    .filter((r) => ((run.detail && run.detail.solid && run.detail.solid.nights) || []).indexOf(r.night) >= 0)
    .map((r) => r.night)
    .sort();
  return V.make({
    gate: 'tch-reference-record:bias-stratum',
    status: b.status,
    population: {
      name: 'solid vs all',
      checked: b.stratumNights,
      eligible: b.allNights,
      excluded: b.allNights - b.stratumNights,
      first: solidSpan[0] || span[0] || null,
      last: solidSpan[solidSpan.length - 1] || span[span.length - 1] || null
    },
    criterion: { name: 'solid_stratum_mean_bias_same_sign_and_inside_all_nights_95ci', threshold: b.judged.length, unit: 'judged corners', direction: 'gte' },
    result: b.status === 'NOT_RUN' ? null : { axis: (run.detail && run.detail.axis) || null, met: b.met, judged: b.judged, draws: BOOT_DRAWS, seed: BOOT_SEED, corners: b.corners },
    evidence: ['tools/tch-reference-record.mjs', 'tools/tch-firmware-reference.mjs', CORPUS_PLACEHOLDER],
    reason: b.reason,
    producedBy: { tool: 'tools/tch-reference-record.mjs', commit: meta.commit || null, ...(meta.commit ? {} : { commitReason: 'not run from a git checkout' }) },
    at: meta.at
  });
}

/* ── §4's materiality line, spent on ONE pre-stated question ────────────────────────────────────── */
/* DOES MATCHING THE REFERENCE AXIS REMOVE THE H10's HOST-MINUS-WALL GAP?
   TCH-REFERENCE-POPULATIONS §8 published +0.540 bpm median Δσ on the H10 with host larger on 53 of 54
   nights, one-sided, against −0.444 (7 of 54) and −0.278 (15 of 54) on the two optical corners. §8's
   own reading: the H10's direction is the §2.3 axis defect rather than drift, because the reference
   rode the raw device counter while the corner rode the corrected one.

   THE CRITERION IS STATED HERE, BEFORE THE RUN THAT JUDGES IT (brief
   TCH-REFERENCE-AXIS-MATCH-2026-10-20 §3): with the reference placed on the corner's own axis, the
   H10's median paired |Δσ| against the wall leg is AT OR UNDER §4's materiality line of
   ${DRIFT_LINE} bpm. PASS ⇒ the published gap was the mismatch. FAIL ⇒ the gap survives a matched
   axis and the mismatch is not its cause — which is a finding, not a threshold to move.

   THE SIDEDNESS IS REPORTED, NEVER DECIDED, and its band is pre-stated too: a two-sided difference
   puts `hostLarger` inside [${AXIS_MATCH_SIDED[0]}, ${AXIS_MATCH_SIDED[1]}] of the scored nights.
   It is a second quantity over the same data, and a verdict carries one criterion. */
export const AXIS_MATCH_LINE = DRIFT_LINE;
export const AXIS_MATCH_SIDED = [0.25, 0.75];
export function axisMatchVerdict(runs, meta = {}) {
  const drift = pairedDrift(runs.host, runs.wall),
    hRef = runReferenceAxis(runs.host),
    h = drift.corners.h10,
    frac = h && drift.nights ? h.hostLarger / h.n : null;
  let status, reason, result;
  if (drift.refused) {
    status = 'NOT_RUN';
    reason = drift.refused;
    result = null;
  } else if (hRef !== 'corrected') {
    status = 'NOT_APPLICABLE';
    /* The contract wants `result: null` here, and that is the right shape: the criterion does not
       bind, so there is no measurement of it. The figures this run DOES hold are the mismatch's own
       cost, and they ride `pairedDrift` in the record beside this verdict. */
    reason =
      'the host leg built its reference on the ' +
      hRef +
      ' axis (' +
      drift.nights +
      ' paired night(s)), so this run is the mismatch itself and not a test of it — re-run the host leg with --reference-axis corrected';
    result = null;
  } else if (!h || drift.nights < MIN_NIGHTS) {
    status = 'UNDERPOWERED';
    reason = drift.nights + ' paired night(s) against the pre-stated minimum of ' + MIN_NIGHTS + (h ? '' : ' and no H10 Δσ was computable');
    result = { referenceAxis: hRef, h10: h, nights: drift.nights };
  } else {
    status = h.medianAbs <= AXIS_MATCH_LINE ? 'PASS' : 'FAIL';
    reason =
      status === 'PASS'
        ? null
        : 'the H10 median |Δσ| is ' +
          h.medianAbs +
          " bpm with the reference on the corner's own axis, over §4's line of " +
          AXIS_MATCH_LINE +
          ' bpm (host larger on ' +
          h.hostLarger +
          ' of ' +
          h.n +
          ' nights) — a matched reference axis does not account for the gap';
    result = {
      referenceAxis: hRef,
      h10: h,
      verity: drift.corners.verity,
      o2: drift.corners.o2,
      nights: drift.nights,
      sidedness: {
        hostLarger: h.hostLarger,
        of: h.n,
        fraction: frac == null ? null : r3(frac),
        band: AXIS_MATCH_SIDED,
        twoSided: frac != null && frac >= AXIS_MATCH_SIDED[0] && frac <= AXIS_MATCH_SIDED[1]
      }
    };
  }
  return V.make({
    gate: 'tch-reference-record:axis-match',
    status,
    population: {
      name: 'nights paired across the two clock axes',
      checked: status === 'NOT_RUN' ? 0 : drift.nights,
      eligible: status === 'NOT_RUN' ? 0 : drift.nights,
      excluded: 0,
      first: drift.first,
      last: drift.last
    },
    criterion: { name: 'h10_median_abs_dsigma_matched_reference_axis_vs_wall', threshold: AXIS_MATCH_LINE, unit: 'bpm', direction: 'lte' },
    result,
    evidence: ['tools/tch-reference-record.mjs', 'tools/tch-firmware-reference.mjs', 'briefs/TCH-REFERENCE-AXIS-MATCH-2026-10-20-BRIEF.md', CORPUS_PLACEHOLDER],
    reason,
    producedBy: { tool: 'tools/tch-reference-record.mjs', commit: meta.commit || null, ...(meta.commit ? {} : { commitReason: 'not run from a git checkout' }) },
    at: meta.at
  });
}

/* ── the privacy scrub: rewrite, then judge what was written ────────────────────────────────────── */
const ABS_PATH = /(^|[\s"'(=])(\/[A-Za-z0-9_.-]+\/[^\s"')]*|[A-Za-z]:\\[^\s"')]*)/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function scrubPaths(x) {
  if (typeof x === 'string') return ABS_PATH.test(x) ? CORPUS_PLACEHOLDER : x;
  if (Array.isArray(x)) return x.map(scrubPaths);
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x)) o[k] = scrubPaths(x[k]);
    return o;
  }
  return x;
}

export function privateDataFindings(rec) {
  const f = [];
  let leaves = 0;
  const walk = (x, at) => {
    if (Array.isArray(x)) {
      const dates = x.filter((v) => typeof v === 'string' && ISO_DATE.test(v));
      if (dates.length > 2) f.push(`${at}: ${dates.length} ISO dates in one array — a date RANGE is two, a list of nights is per-night data`);
      if (x.some((v) => v && typeof v === 'object' && !Array.isArray(v) && ('trueSd' in v || 'bias' in v || 'hat' in v))) f.push(`${at}: an array of per-night rows`);
      x.forEach((v, i) => walk(v, `${at}[${i}]`));
      return;
    }
    if (x && typeof x === 'object') {
      for (const k of Object.keys(x)) walk(x[k], at ? `${at}.${k}` : k);
      return;
    }
    leaves++;
    if (typeof x === 'string' && ABS_PATH.test(x)) f.push(`${at}: an absolute filesystem path`);
  };
  walk(rec, '');
  return { findings: f, leaves };
}

export function scrubVerdict(rec, meta = {}) {
  const p = privateDataFindings(rec);
  /* ∅ A PASS OVER ZERO SCORED NIGHTS IS THE EXAMINED-NOTHING SHAPE. This gate's population is the
     record's LEAVES, never its nights, so it certified a record that scored nothing and `main()` wrote
     the file. §∅ makes an absent population NOT_RUN with a named reason, and verdict.js refuses a
     `result` on a NOT_RUN, so the three fields move together. A leak still reads FAIL: the leaves were
     examined and a finding outranks the absence, so a NOT_RUN never hides it. */
  const empty = nothingScored(rec);
  const nights = rec && rec.claims ? rec.claims.nightsScored : null;
  return V.make({
    gate: 'tch-reference-record:no-private-data',
    status: p.findings.length ? 'FAIL' : empty ? 'NOT_RUN' : 'PASS',
    scope: 'publishable',
    population: { name: 'record leaves', checked: p.leaves, eligible: p.leaves, excluded: 0 },
    criterion: { name: 'record_leaves_free_of_corpus_paths_night_lists_and_per_night_rows', threshold: 0, unit: 'findings', direction: 'lte' },
    result: !p.findings.length && empty ? null : { findings: p.findings.length, rules: 3 },
    evidence: ['tools/tch-reference-record.mjs', meta.out || 'analysis/published-numbers/tch-firmware-reference-<date>.json'],
    reason: p.findings.length
      ? p.findings.slice(0, 6).join(' · ')
      : empty
        ? 'no night scored: claims.nightsScored reads ' + JSON.stringify(nights) + ', so this record carries no measurement to certify — a PASS over zero scored nights is invalid'
        : null,
    producedBy: { tool: 'tools/tch-reference-record.mjs', commit: meta.commit || null, ...(meta.commit ? {} : { commitReason: 'not run from a git checkout' }) },
    at: meta.at
  });
}

/* ── BOTH REFERENCE AXES, SIDE BY SIDE ──────────────────────────────────────────────────────────────
   Owner ruling 2026-11-06 (board #3934 item 1): the record publishes BOTH legs, the device figures
   kept and the corrected figures beside them with labels, replacing no published figure. The record
   stated ONE reference axis until now, and `briefs/TCH-REFERENCE-AXIS-MATCH-2026-10-20-BRIEF.md` §7
   held the other leg in prose, where nothing recomputes it.

   A leg is keyed by the axis its own runs DECLARE, never by the flag that carried them, so a pair
   mislabelled at the command line cannot publish under the wrong label. A leg the producer was not
   given reads `null` beside a named reason — §∅: never an empty block, and never the other leg's
   numbers. */
export const REF_LEGS = ['device', 'corrected'];
export const REF_LEG_LABEL = {
  device: 'device axis — the status quo: the two-detector reference rides the raw device counter (ecgdex-dsp.js analyze)',
  corrected: "corrected axis — the reference rides the record's own tMsAt, the axis the H10 corner already rides, which is what makes the H10 leg a same-axis comparison"
};
export const REF_LEGS_NOTE =
  'the same corpus read twice, once per REFERENCE axis, labelled. Each leg carries its own scored population, its own pooled medians and its own host-minus-wall paired drift, so the two are read side by side and neither replaces the other. The canonical leg named by referenceAxisCanonical is the one every other field in this record is computed from';
export function referenceAxisLeg(hostRun, wallRun) {
  if (!hostRun || !wallRun) return null;
  const H = (hostRun.verdicts || []).find((v) => v.population && v.population.name === 'all');
  const res = (H && H.result) || {};
  const med = res.medians || {};
  const scored = okRows(hostRun)
    .map((r) => r.night)
    .sort();
  const medians = {};
  for (const k of KEYS) medians[k] = med[k] ? { trueSd: r3(med[k].trueSd), hat: r3(med[k].classic), bias: r3(med[k].bias) } : null;
  return {
    referenceAxis: runReferenceAxis(hostRun),
    referenceAxisStamped: !!(hostRun && hostRun.detail && hostRun.detail.referenceAxis),
    label: REF_LEG_LABEL[runReferenceAxis(hostRun)] || null,
    nightsScored: H && H.population ? H.population.checked : null,
    nightsEligible: H && H.population ? H.population.eligible : null,
    dateFirst: scored[0] || null,
    dateLast: scored[scored.length - 1] || null,
    classicPassFraction: r3(res.classicPassFraction),
    medians,
    inBand: inBandCounts(hostRun),
    pairedDrift: pairedDrift(hostRun, wallRun)
  };
}
export function referenceAxisLegs(runs) {
  const out = { note: REF_LEGS_NOTE, device: null, corrected: null, absent: null, unstamped: stampMissing(runs) };
  for (const [h, w] of [
    [runs.host, runs.wall],
    [runs.hostCorrected, runs.wallCorrected]
  ]) {
    const leg = referenceAxisLeg(h, w);
    if (leg && REF_LEGS.indexOf(leg.referenceAxis) >= 0 && !out[leg.referenceAxis]) out[leg.referenceAxis] = leg;
  }
  const missing = REF_LEGS.filter((l) => !out[l]);
  out.absent = missing.length ? missing.join(' · ') + ' — the producer was given no run pair on that reference axis, so this record publishes no figure for it' : null;
  return out;
}
/* The second pair is OPTIONAL, and every way of getting it wrong is named rather than averaged into
   the first pair. A one-sided pair cannot carry a paired drift; two pairs on the SAME reference axis
   are not a side-by-side, they are one leg published twice. */
export function refLegsRefusal(runs) {
  if (!runs.hostCorrected && !runs.wallCorrected) return null;
  if (!runs.hostCorrected || !runs.wallCorrected) return 'the second reference-axis leg needs BOTH --host-corrected and --wall-corrected — one run alone carries no paired drift';
  for (const ax of AXES) {
    const key = ax === 'host' ? 'hostCorrected' : 'wallCorrected';
    const got = runs[key].detail && runs[key].detail.axis;
    if (got !== ax) return `--${ax}-corrected names a run whose detail.axis is ${JSON.stringify(got)} — a σ is not comparable across clock axes, so the two may not be swapped`;
  }
  if (runReferenceAxis(runs.hostCorrected) !== runReferenceAxis(runs.wallCorrected))
    return `the --*-corrected pair built its reference on the ${runReferenceAxis(runs.hostCorrected)} and ${runReferenceAxis(runs.wallCorrected)} axes — run both on one --reference-axis, or its drift carries two changes at once`;
  if (runReferenceAxis(runs.hostCorrected) === runReferenceAxis(runs.host))
    return `both pairs built their reference on the ${runReferenceAxis(runs.host)} axis — a side-by-side needs two DIFFERENT reference axes, never one leg published twice`;
  return null;
}

/* ── the record ─────────────────────────────────────────────────────────────────────────────────── */
export function buildRecord(runs, meta = {}) {
  const axes = {};
  for (const ax of AXES) {
    const run = runs[ax];
    if (!run) continue;
    const pops = {};
    for (const v of run.verdicts || []) pops[(v.population && v.population.name) || v.gate] = scrubPaths(v);
    const P = (run.detail && run.detail.pooled) || {};
    axes[ax] = { populations: pops, classic: P.classic || null, correlated: P.correlated || null, inBand: inBandCounts(run), biasStratum: biasStratum(run, meta) };
  }
  const H = axes.host && axes.host.populations.all;
  const Hres = (H && H.result) || {};
  const med = Hres.medians || {};
  const drift = pairedDrift(runs.host, runs.wall);
  /* THE SCORED SPAN, NOT THE ELIGIBLE ONE. A population verdict's first/last covers every eligible
     night, refusals included; the card prints a night COUNT beside its dates, so the two must
     describe the same set or the note reads as 54 nights spread over a range that holds 94. */
  const scored = okRows(runs.host)
    .map((r) => r.night)
    .sort();
  const maxAbsBias = maxAbsBiasOf(med);
  const rec = {
    schema: SCHEMA,
    producer: 'tools/tch-reference-record.mjs',
    producerCommit: meta.commit || null,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    invocation:
      'node tools/tch-reference-record.mjs --host <host run of tools/tch-firmware-reference.mjs --axis host --solid auto --json> --wall <the same with --axis wall> --out <this file> --js codegen/generated/tch-reference-record.js, plus --host-corrected/--wall-corrected for the second reference-axis leg',
    generated: meta.generated || new Date().toISOString().slice(0, 10),
    supersedes: SUPERSEDES,
    brief: BRIEF,
    inputs: {
      path: '<box captures root>/<night>/',
      committed: false,
      note: 'raw H10 ECG + firmware RR, Verity PPG, O2Ring PPG; gitignored and owner-ruled (2026-09-24) to stay off the public repo, so only POOLED figures are recorded here — no per-night row, no night list'
    },
    deterministic:
      'the reference and every corner are deterministic functions of the files; no sampling. The stratum CI is a ' +
      BOOT_DRAWS +
      '-draw bootstrap of the mean on the fixed seed ' +
      BOOT_SEED +
      ', so it reproduces byte-for-byte',
    publishedIn: 'sensor-trio-night.html (the validation note under the per-device heroes), which inlines codegen/generated/tch-reference-record.js — the card composes every figure from this record',
    axisCanonical: 'host',
    referenceAxisCanonical: runReferenceAxis(runs.host),
    /* the legs whose run carried no `detail.referenceAxis`; [] when every leg stamped its axis */
    referenceAxisNote:
      'which timebase the two-detector REFERENCE was built on. device is the status quo and the default: the beat clock is the raw device counter (ecgdex-dsp.js analyze). corrected places the reference on rec.tMsAt, the same axis the H10 corner already rides, which is what makes the H10 leg a same-axis comparison',
    axisNote:
      'host is the status quo: ECGDex and PpgDex already add DexClock.hostAxis correctionAt to the device counter, so the card runs on the host-disciplined axis. wall is the counterfactual leg — hostAxis suppressed, each parser on its raw device counter',
    band: { abs: BAND_ABS, rel: BAND_REL, passFraction: PASS_FRAC, minNights: MIN_NIGHTS },
    axes,
    pairedDrift: drift,
    referenceAxisLegs: referenceAxisLegs(runs),
    /* TWO SPANS, NAMED. `claims.dateFirst/dateLast` is the span of the nights that were SCORED and is
       the pair that belongs beside `nightsScored`; each verdict's own `population.first/last` is the
       ELIGIBLE span, which is wider because a night can be eligible and refused. The card prints the
       scored pair, and this note exists because quoting a count from one set with a range from the other
       is the §2 defect in a different place. */
    claimsNote:
      'dateFirst/dateLast is the span of the SCORED nights (nightsScored). eligibleFirst/eligibleLast, and each verdict population.first/last, is the wider ELIGIBLE span: a night can be eligible and refused. Never quote a count from one set with a range from the other',
    claims: {
      nightsScored: (H && H.population.checked) || null,
      nightsEligible: (H && H.population.eligible) || null,
      dateFirst: scored[0] || null,
      dateLast: scored[scored.length - 1] || null,
      eligibleFirst: (H && H.population.first) || null,
      eligibleLast: (H && H.population.last) || null,
      classicPassFraction: r3(Hres.classicPassFraction),
      h10Measured: r3(med.h10 && med.h10.trueSd),
      h10Hat: r3(med.h10 && med.h10.classic),
      verityTrue: r3(med.verity && med.verity.trueSd),
      verityHat: r3(med.verity && med.verity.classic),
      o2True: r3(med.o2 && med.o2.trueSd),
      o2Hat: r3(med.o2 && med.o2.classic),
      rhoVO: r3(Hres.rho && Hres.rho.vo),
      maxAbsBias: r3(maxAbsBias),
      maxAbsBiasReason: maxAbsBias == null ? 'no-key-scored' : null,
      solidNightsScored: (axes.host && axes.host.populations.solid && axes.host.populations.solid.population.checked) || null,
      solidClassicPassFraction: r3(axes.host && axes.host.populations.solid && axes.host.populations.solid.result && axes.host.populations.solid.result.classicPassFraction),
      driftMedianAbs: { h10: drift.corners.h10 && drift.corners.h10.medianAbs, verity: drift.corners.verity && drift.corners.verity.medianAbs, o2: drift.corners.o2 && drift.corners.o2.medianAbs }
    },
    result: { verdicts: [] }
  };
  rec.result.verdicts = [scrubVerdict(rec, meta), ...AXES.filter((ax) => runs[ax]).map((ax) => biasStratumVerdict(runs[ax], meta)), axisMatchVerdict(runs, meta)];
  return rec;
}

export function twinSource(rec, outPath) {
  return (
    '/*\n' +
    ' * codegen/generated/tch-reference-record.js — Tepna · THE PUBLISHED REFERENCE RECORD (GENERATED)\n' +
    ' * Copyright 2026 Michal Planicka\n' +
    ' * SPDX-License-Identifier: Apache-2.0\n' +
    ' * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the\n' +
    ' * project root, or http://www.apache.org/licenses/LICENSE-2.0\n' +
    ' * ═════════════════════════════════════════════════════════════════════════════════════════════\n' +
    ' * @generated by tools/tch-reference-record.mjs from ' +
    outPath +
    ' — DO NOT EDIT.\n' +
    ' * The published record of the hat reference check, as a classic script, so\n' +
    ' * sensor-trio-night.html can compose its validation note from the record instead of quoting it.\n' +
    ' * Pooled figures only (owner ruling 2026-09-24): no per-night row, no night list.\n' +
    ' */\n' +
    'window.' +
    TWIN_GLOBAL +
    ' = ' +
    JSON.stringify(rec, null, 1) +
    ';\n'
  );
}

export function readRun(p) {
  const r = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!r || !r.detail || !Array.isArray(r.detail.nights) || !Array.isArray(r.verdicts))
    throw new Error(`${p} is not a --json run of tools/tch-firmware-reference.mjs (needs detail.nights + verdicts)`);
  return r;
}

export function verdictSample() {
  const rows = ['2026-09-28', '2026-09-29', '2026-09-30'].map((night, i) => ({
    night,
    ok: true,
    bias: { h10: 0.04 + i / 100, verity: 0.01, o2: -0.1 },
    hat: { h10: 1, verity: 0.6, o2: 2.9 },
    trueSd: { h10: 0.84, verity: 0.8, o2: 2.97 }
  }));
  const run = { detail: { axis: 'host', solid: { nights: ['2026-09-28', '2026-09-29'] }, nights: rows } };
  return biasStratumVerdict(run, { commit: null, at: '2026-10-18T00:00:00Z' });
}

/* ── selftest ───────────────────────────────────────────────────────────────────────────────────── */
function synthRun(axis, opts = {}) {
  const shift = opts.shift || 0;
  const nights = Array.from({ length: opts.n || 24 }, (_, i) => '2026-09-' + String(i + 1).padStart(2, '0'));
  const rows = nights.map((night, i) => ({
    night,
    ok: true,
    axis,
    trueSd: { h10: 0.8 + shift + i / 200, verity: 0.7 + i / 300, o2: 1.7 + i / 100 },
    hat: { h10: 0.95, verity: 0.41, o2: 1.66 },
    bias: { h10: 0.04 + (opts.solidBias && i < 6 ? 0.2 : 0), verity: 0.02, o2: -0.1 },
    rho: { hv: 0, ho: 0, vo: 0.3 },
    vars: { hv: 1, ho: 1, vo: 1 }
  }));
  const solid = nights.slice(0, opts.solid === undefined ? 6 : opts.solid);
  const pop = (name, gate, n) => ({
    schema: 'tepna.verdict/1',
    gate,
    status: 'FAIL',
    scope: 'internal',
    population: { name, checked: n, eligible: n, excluded: 0, first: nights[0], last: nights[n - 1] },
    criterion: { name: 'classic_hat_optical_corners_within_band_fraction', threshold: PASS_FRAC, unit: 'fraction', direction: 'gte' },
    result: {
      classicPassFraction: 0.7,
      medians: { h10: { trueSd: 0.84, bias: 0.04, classic: 0.95 }, verity: { trueSd: 0.73, bias: 0.02, classic: 0.41 }, o2: { trueSd: 1.71, bias: -0.1, classic: 1.66 } },
      rho: { hv: 0, ho: 0, vo: 0.3 }
    },
    evidence: ['tools/tch-firmware-reference.mjs', '/srv/data/corpus/captures/**/*_ECG.txt'],
    reason: 'synthetic · axis ' + axis,
    producedBy: { tool: 'tools/tch-firmware-reference.mjs', commit: 'deadbee' },
    at: '2026-10-18T00:00:00Z'
  });
  return {
    ...pop('all', 'tch-firmware-reference', rows.length),
    verdicts: [pop('all', 'tch-firmware-reference', rows.length), pop('rolling30', 'tch-firmware-reference:rolling30', rows.length), pop('solid', 'tch-firmware-reference:solid', solid.length)],
    detail: { axis, solid: { nights: solid }, nights: rows }
  };
}

function selftest() {
  let ran = 0;
  const fails = [];
  const ok = (c, m) => {
    ran++;
    if (!c) fails.push(m);
  };
  const host = synthRun('host', { shift: 0.5 });
  const wall = synthRun('wall', { shift: 0 });

  const d = pairedDrift(host, wall);
  ok(d.nights === 24 && d.corners.h10.medianAbs === 0.5 && d.corners.h10.hostLarger === 24, 'the paired drift is host − wall on the SAME nights: a planted +0.5 bpm reads as 0.5 on every night');
  ok(d.corners.verity.medianAbs === 0 && d.corners.verity.material === false, 'a corner with no planted drift reads 0 and is not material against the ' + DRIFT_LINE + ' bpm line');
  ok(pairedDrift(host, { detail: { nights: [] } }).nights === 0, 'no shared night ⇒ no paired result, never a one-sided difference');
  /* THE MIXED PAIR. Both legs here hold the SAME nights and the same planted +0.5 bpm, so the drift is
     computable — and must still be refused, because the two legs disagree on the reference axis. A
     comparator that drifts them anyway publishes the axis change as the host discipline's cost. */
  const hostCorr = { ...host, detail: { ...host.detail, referenceAxis: 'corrected' } };
  const mixed = pairedDrift(hostCorr, wall);
  ok(
    mixed.refused != null && /different reference axes|reference on the corrected axis/.test(mixed.refused) && mixed.nights === 0 && KEYS.every((k) => mixed.corners[k] === null),
    'DECOY · a corrected-axis host leg against a device-axis wall leg is REFUSED, not drifted (' + (mixed.refused || 'not refused').slice(0, 60) + '…)'
  );
  const matched = pairedDrift(hostCorr, { ...wall, detail: { ...wall.detail, referenceAxis: 'corrected' } });
  ok(
    matched.refused === null && matched.nights === 24 && matched.corners.h10.medianAbs === 0.5 && matched.referenceAxis === 'corrected',
    'ANTI-VACUITY · the same two legs on a MATCHED reference axis drift exactly as before and the result names the axis'
  );
  ok(
    runReferenceAxis(host) === 'device' && runReferenceAxis({}) === 'device' && pairedDrift(host, wall).referenceAxis === 'device',
    'a legacy run with no detail.referenceAxis reads as device — the only axis the reference ever had'
  );
  // Shrike 716 S2, S3 · the stamp is read without a default
  ok(
    stampMissing({ host: { detail: {} }, wall: { detail: { referenceAxis: 'device' } }, hostCorrected: { detail: { referenceAxis: 'corrected' } } }).join() === 'host',
    '716 S2 · a leg with no detail.referenceAxis is named, and a stamped leg is not'
  );
  ok(stampMissing({ host: { detail: { referenceAxis: 'device' } }, wall: { detail: { referenceAxis: 'device' } } }).length === 0, '716 S3 · two stamped legs leave the unstamped list empty');
  // Shrike 716 S1 · both files land, and no temporary file stays
  {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tchrec-'));
    try {
      writePair([
        [path.join(d, 'a.json'), '{}\n'],
        [path.join(d, 'a.js'), '// twin\n']
      ]);
      /* Named paths, not a directory listing: `tools/corpus-reads.mjs` reads a listing as an enumeration. */
      const at = (n) => fs.existsSync(path.join(d, n));
      const tmpLeft = () => ['a.json', 'a.js', 'b.json', 'b.js'].some((n) => at(n + '.tmp-' + process.pid));
      ok(at('a.json') && at('a.js') && !tmpLeft(), '716 S1 · the pair lands under its own names and no temporary file stays');
      let threw = false;
      try {
        writePair([
          [path.join(d, 'b.json'), '{}\n'],
          [path.join(d, 'no-such-dir', 'b.js'), '//\n']
        ]);
      } catch {
        threw = true;
      }
      ok(threw && !at('b.json') && at('a.json') && !tmpLeft(), '716 S1 · a failed second write leaves no record without its twin, and no temporary file');
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
  /* the axis-match criterion: five pre-stated outcomes over planted pairs */
  const wallCorr = { ...wall, detail: { ...wall.detail, referenceAxis: 'corrected' } };
  const amNA = axisMatchVerdict({ host, wall }, { at: '2026-10-20T00:00:00Z' });
  ok(
    amNA.status === 'NOT_APPLICABLE' && /is the mismatch itself/.test(amNA.reason) && V.validate(amNA).ok,
    'a device-axis host leg is NOT_APPLICABLE — it IS the mismatch, so it cannot test it (' + V.validate(amNA).errors.join(' | ') + ')'
  );
  const amMixed = axisMatchVerdict({ host: hostCorr, wall }, { at: '2026-10-20T00:00:00Z' });
  ok(
    amMixed.status === 'NOT_RUN' && amMixed.result === null && amMixed.population.checked === 0 && V.validate(amMixed).ok,
    'a mixed pair examined nothing ⇒ NOT_RUN over checked 0, never a PASS by refusal'
  );
  const amFail = axisMatchVerdict({ host: hostCorr, wall: wallCorr }, { at: '2026-10-20T00:00:00Z' });
  ok(
    amFail.status === 'FAIL' && /0.5 bpm/.test(amFail.reason) && amFail.result.sidedness.twoSided === false && amFail.result.sidedness.hostLarger === 24 && V.validate(amFail).ok,
    'ANTI-VACUITY · the planted +0.5 bpm one-sided gap FAILS the ' + AXIS_MATCH_LINE + ' bpm line and the sidedness is reported beside it'
  );
  const corr = (r) => ({ ...r, detail: { ...r.detail, referenceAxis: 'corrected' } });
  const amPass = axisMatchVerdict({ host: corr(synthRun('host', { shift: 0 })), wall: corr(synthRun('wall', { shift: 0 })) }, { at: '2026-10-20T00:00:00Z' });
  ok(
    amPass.status === 'PASS' && amPass.result.h10.medianAbs === 0 && amPass.reason === null && amPass.result.sidedness.fraction === 0 && V.validate(amPass).ok,
    'two legs that agree exactly on the H10 PASS and carry no reason — and read `hostLarger` 0, because a difference of zero has no side'
  );
  /* THE SHAPE THE BRIEF IS ACTUALLY ASKING ABOUT: a gap that survives but has lost its direction.
     ±0.02 bpm alternating is under the line AND two-sided, which is what "the mismatch accounted for
     it" looks like — distinct from the exact-zero leg above, which no real night produces. */
  const alt = corr(synthRun('host', { shift: 0 }));
  alt.detail = { ...alt.detail, nights: alt.detail.nights.map((r, i) => ({ ...r, trueSd: { ...r.trueSd, h10: r.trueSd.h10 + (i % 2 ? 0.02 : -0.02) } })) };
  const amTwo = axisMatchVerdict({ host: alt, wall: corr(synthRun('wall', { shift: 0 })) }, { at: '2026-10-20T00:00:00Z' });
  ok(
    amTwo.status === 'PASS' && amTwo.result.h10.medianAbs === 0.02 && amTwo.result.sidedness.hostLarger === 12 && amTwo.result.sidedness.twoSided === true,
    'ANTI-VACUITY · a ±0.02 bpm alternating gap PASSES the line and reads TWO-SIDED (12 of 24), which is the outcome the criterion was written to detect'
  );
  const amFew = axisMatchVerdict({ host: corr(synthRun('host', { shift: 0.5, n: 4 })), wall: corr(synthRun('wall', { shift: 0, n: 4 })) }, { at: '2026-10-20T00:00:00Z' });
  ok(amFew.status === 'UNDERPOWERED' && /4 paired night/.test(amFew.reason) && V.validate(amFew).ok, 'fewer than MIN_NIGHTS paired nights ⇒ UNDERPOWERED, never a PASS on four nights');
  ok(
    buildRecord({ host, wall }, { at: '2026-10-20T00:00:00Z' }).result.verdicts.filter((v) => v.gate === 'tch-reference-record:axis-match').length === 1,
    'the record carries exactly one axis-match verdict'
  );

  const ci = bootCiMean([1, 1, 1, 1, 1]);
  ok(ci.lo === 1 && ci.hi === 1 && ci.mean === 1, 'the bootstrap of a constant is that constant');
  /* Two separate calls over the same sample, held in two variables so the comparison reads as a
     reproducibility check rather than a self-comparison (biome noSelfCompare). The seed is what makes
     this hold: a published CI a reader cannot recompute is not a published number. */
  const firstDraw = JSON.stringify(bootCiMean([0, 1, 2, 3, 9]));
  const secondDraw = JSON.stringify(bootCiMean([0, 1, 2, 3, 9]));
  ok(firstDraw === secondDraw, 'the fixed seed makes the CI reproducible byte-for-byte');
  ok(bootCiMean([]) === null, 'an empty sample has no CI — null, never a zero-width interval');

  const b = biasStratum(host);
  ok(b.status === 'UNDERPOWERED' && /6 solid night/.test(b.reason) && /20/.test(b.reason), 'a stratum below CI_MIN_NIGHTS is UNDERPOWERED and the reason names both counts');
  ok(b.corners.h10.judged === false && b.corners.verity.judged === true && b.corners.o2.judged === true, 'the H10 is reported, never judged');
  const big = biasStratum(synthRun('host', { n: 30, solid: 22 }));
  ok(big.status === 'PASS' && big.reason === null, 'a stratum at or above the bound with every judged corner inside the CI PASSes');
  const crossing = synthRun('host', { n: 30, solid: 22 });
  crossing.detail.nights.forEach((r, i) => {
    r.bias.verity = i % 2 ? 0.2 : -0.2;
  });
  ok(biasStratum(crossing).status === 'UNKNOWN' && /contains zero/.test(biasStratum(crossing).reason), 'an all-nights CI that straddles zero decides nothing: UNKNOWN, never a PASS');
  ok(biasStratum({ detail: { nights: [] } }).status === 'NOT_RUN', 'no scored night ⇒ NOT_RUN');
  ok(
    V.validate(biasStratumVerdict(host, { at: '2026-10-18T00:00:00Z' })).ok,
    'the stratum verdict validates: ' + V.validate(biasStratumVerdict(host, { at: '2026-10-18T00:00:00Z' })).errors.join(' | ')
  );
  ok(V.validate(verdictSample()).ok, 'the verdict sample validates');

  const ib = inBandCounts(host);
  ok(ib.verity.of === 24 && ib.verity.pass + (24 - ib.verity.pass) === 24, 'the in-band count is per corner over the nights that have both numbers');
  ok(ib.o2.reads === 'matches' || ib.o2.reads === 'under-reads' || ib.o2.reads === 'over-reads', 'every corner reports the DIRECTION the hat reads against the reference');
  ok(ib.o2.status === 'reference-checked' || ib.o2.status === 'unvalidated', 'every corner carries the label the card prints, decided by the per-night rate against PASS_FRAC');
  ok(
    inBandCounts({ detail: { nights: [{ night: '2026-09-01', ok: true, hat: { verity: 0.4 }, trueSd: { verity: 0.75 } }] } }).verity.status === 'unvalidated',
    'a corner outside the band on its only night is unvalidated, whatever the median difference is'
  );
  ok(readsHowOff([{ hat: { verity: 0.41 }, trueSd: { verity: 0.73 } }], 'verity') === 'under-reads', 'a hat below the reference under-reads');
  ok(readsHowOff([{ hat: { verity: 0.72 }, trueSd: { verity: 0.7 } }], 'verity') === 'over-reads', 'a hat just above the reference over-reads — the direction is the sign, not the band');

  const rec = buildRecord({ host, wall }, { commit: 'abc1234', generated: '2026-10-18', at: '2026-10-18T00:00:00Z' });
  ok(rec.schema === SCHEMA && rec.producer === 'tools/tch-reference-record.mjs', 'the record names its schema and its producer');
  ok(JSON.stringify(rec).indexOf('/srv/data/corpus') < 0, 'the corpus path the run verdicts carried is NOT in the record');
  ok(rec.axes.host.populations.all.evidence.indexOf(CORPUS_PLACEHOLDER) >= 0, 'the scrub REWRITES the path to the placeholder rather than dropping the evidence');
  const sv = rec.result.verdicts[0];
  ok(sv.gate === 'tch-reference-record:no-private-data' && sv.status === 'PASS' && sv.scope === 'publishable', 'a clean record carries a publishable PASS from the scrub');
  ok(V.validate(sv).ok, 'the scrub verdict validates: ' + V.validate(sv).errors.join(' | '));
  ok(sv.population.checked > 50, 'the scrub examined the record leaf by leaf, not a sample: ' + sv.population.checked);
  const planted = JSON.parse(JSON.stringify(rec));
  planted.axes.host.populations.all.evidence.push('/srv/data/tepna-corpus/2026-09-28/ring_PPG.txt');
  ok(scrubVerdict(planted).status === 'FAIL' && /absolute filesystem path/.test(scrubVerdict(planted).reason), 'CONTROL · a planted corpus path FAILs the scrub');
  const planted2 = JSON.parse(JSON.stringify(rec));
  planted2.axes.host.nightList = ['2026-09-01', '2026-09-02', '2026-09-03'];
  ok(scrubVerdict(planted2).status === 'FAIL' && /ISO dates/.test(scrubVerdict(planted2).reason), 'CONTROL · a three-date list FAILs the scrub, because a date range is two');
  const planted3 = JSON.parse(JSON.stringify(rec));
  planted3.axes.host.rows = [{ trueSd: { h10: 1 }, bias: { h10: 0 } }];
  ok(scrubVerdict(planted3).status === 'FAIL' && /per-night rows/.test(scrubVerdict(planted3).reason), 'CONTROL · an array of per-night rows FAILs the scrub');
  ok(rec.claims.nightsScored === 24 && rec.claims.dateFirst === '2026-09-01', 'the claims block carries the population the card prints');
  ok(rec.axes.host.classic === null || (typeof rec.axes.host.classic === 'object' && !Array.isArray(rec.axes.host.classic)), 'the pooled band counts ride the axis, as counts and never as rows');
  const refused = synthRun('host', { n: 24 });
  refused.detail.nights.unshift({ night: '2026-08-01', ok: false, reason: 'missing rr' });
  refused.verdicts[0].population.first = '2026-08-01';
  ok(
    buildRecord({ host: refused, wall }, { at: '2026-10-18T00:00:00Z' }).claims.dateFirst === '2026-09-01',
    'the claims date range is the SCORED span, so the night count and the dates describe one set'
  );
  ok(rec.claims.driftMedianAbs.h10 === 0.5, 'the claims block carries the paired drift the card does not print but the brief quotes');

  /* ══ CARD WIRING ══════════════════════════════════════════════════════════════════════════════════
     The JS half of the card is scanned by `tests/dex-tests.js` (it is in both lanes' `env.sources`).
     The BUILT PAGE is not in either lane — it is 1.3 MB of inlined bundle — so the two HTML invariants
     are checked here, from the tool that owns the contract: the note host must be EMPTY in the source
     page (a static sentence there is defect 1 reappearing), and the record must be inlined AHEAD of the
     card, since `window.TCH_REFERENCE_RECORD` is read at module evaluation. Paths resolve from this
     file, not from the cwd, so the check holds under `selftest-all` from any directory. */
  const cardHtml = path.join(HERE, '..', 'sensor-trio-night.html');
  if (fs.existsSync(cardHtml)) {
    const html = fs.readFileSync(cardHtml, 'utf8');
    const host = html.match(/<div class="chart-note ts-valnote" id="tsValNote"[^>]*><\/div>/);
    ok(!!host, 'the built page carries the note host, empty — a static pooled sentence there outlives the run that justified it');
    const iRec = html.indexOf('data-inline-src="codegen/generated/tch-reference-record.js"');
    const iCard = html.indexOf('data-inline-src="sensor-trio-night.js"');
    ok(iRec > 0 && iCard > 0 && iRec < iCard, 'the record is inlined AHEAD of the card (' + iRec + ' < ' + iCard + ') — the card reads the global at evaluation');
    /* The superseded record IS named in the page — once, as the current record's own `supersedes`
       field, which is provenance and must survive. What must not survive is a SECOND mention: a prose
       sentence or a card constant still pointing at the retired run. So the count is pinned to the
       inlined record's own, rather than to zero (a zero here would red on correct provenance). */
    /* COUNTED BY SPLITTING ON THE LITERAL, never by a regex built from it. A `new RegExp` over an
       escaped basename escapes `.` and leaves a backslash unescaped, which `js/incomplete-sanitization`
       reds as a high-severity alert — correctly, because the escape is partial. A split needs no
       escape at all, so there is no sanitiser to get wrong. */
    const retiredName = path.basename(SUPERSEDES);
    const countOf = (text) => text.split(retiredName).length - 1;
    const retired = countOf(html);
    const inRecord = countOf(twinSource(rec, 'x.json'));
    ok(retired === inRecord && inRecord === 1, 'the superseded record is named once, as provenance, and nowhere else in the page (page ' + retired + ', record ' + inRecord + ')');
  } else {
    ok(false, 'sensor-trio-night.html is not beside this tool — the card-wiring legs examined nothing (§4b)');
  }

  const twin = twinSource(rec, 'analysis/published-numbers/tch-firmware-reference-2026-11-06.json');
  ok(/@generated by tools\/tch-reference-record\.mjs/.test(twin) && /DO NOT EDIT/.test(twin), 'the twin says it is generated and by what');
  ok(/SPDX-License-Identifier: Apache-2\.0/.test(twin), 'the twin carries the SPDX header');
  const sandbox = { window: {} };
  new Function('window', twin.replace(/^#!.*\n/, ''))(sandbox.window);
  ok(JSON.stringify(sandbox.window[TWIN_GLOBAL]) === JSON.stringify(rec), 'the twin evaluates to the record, field for field');

  /* ══ BOTH REFERENCE AXES, SIDE BY SIDE ═══════════════════════════════════════════════════════════
     The owner ruled that the record publishes both legs. These legs hold three things: each leg's
     figures come from its OWN runs, a leg that was not measured is null beside a reason rather than an
     empty block, and the filing is by the axis the runs DECLARE rather than by the flag that carried
     them. */
  {
    const hostC = corr(synthRun('host', { shift: 0.02 }));
    const wallC = corr(synthRun('wall', { shift: 0 }));
    const both = referenceAxisLegs({ host, wall, hostCorrected: hostC, wallCorrected: wallC });
    ok(both.device && both.corrected && both.absent === null, 'both pairs ⇒ both legs published and nothing absent');
    ok(both.device.referenceAxis === 'device' && both.corrected.referenceAxis === 'corrected', 'each leg names its own reference axis');
    ok(
      both.device.label !== both.corrected.label && /device axis/.test(both.device.label) && /corrected axis/.test(both.corrected.label),
      'each leg carries its own label, so a reader never has to infer which figure is which'
    );
    /* ANTI-VACUITY · the two legs are measured, not copied: the planted drifts differ by construction. */
    ok(
      both.device.pairedDrift.corners.h10.medianAbs === 0.5 && both.corrected.pairedDrift.corners.h10.medianAbs === 0.02,
      'each leg drifts its OWN host/wall pair — planted 0.5 and 0.02 bpm read back as themselves (' +
        both.device.pairedDrift.corners.h10.medianAbs +
        ' / ' +
        both.corrected.pairedDrift.corners.h10.medianAbs +
        ')'
    );
    ok(both.device.pairedDrift.refused === null && both.corrected.pairedDrift.refused === null, 'neither leg is internally mixed, so neither drift is refused');
    ok(both.device.nightsScored === 24 && both.device.dateFirst === '2026-09-01' && both.device.classicPassFraction === 0.7, "the leg reads its own run's scored population and pooled fraction");
    /* §∅ — ABSENCE IS NAMED, NEVER AN EMPTY BLOCK AND NEVER THE OTHER LEG'S NUMBERS. */
    const one = referenceAxisLegs({ host, wall });
    ok(
      one.device && one.corrected === null && /corrected/.test(one.absent || ''),
      'one pair ⇒ the measured leg published, the other null with a reason naming it (' + (one.absent || 'no reason').slice(0, 44) + '…)'
    );
    ok(JSON.stringify(one.corrected) === 'null', 'CONTROL · the absent leg is literally null, not an empty object a reader could mistake for a measurement');
    /* THE FILING IS BY DECLARATION. Hand the corrected pair in as the FIRST pair and the device pair
       as the second: a producer keyed by flag name would publish each under the wrong label. */
    const swapped = referenceAxisLegs({ host: hostC, wall: wallC, hostCorrected: host, wallCorrected: wall });
    ok(
      swapped.device.referenceAxis === 'device' && swapped.corrected.referenceAxis === 'corrected' && swapped.corrected.pairedDrift.corners.h10.medianAbs === 0.02,
      'a pair handed in under the other flag still files under the axis it declares'
    );
    /* An axis name outside the published set is filed nowhere and reported absent, rather than
       inventing a third leg no reader has a label for. */
    const oddH = { ...host, detail: { ...host.detail, referenceAxis: 'vendor' } };
    const odd = referenceAxisLegs({ host: oddH, wall: { ...wall, detail: { ...wall.detail, referenceAxis: 'vendor' } } });
    ok(
      odd.device === null && odd.corrected === null && /device/.test(odd.absent) && /corrected/.test(odd.absent),
      'CONTROL · an unpublished reference-axis name files no leg and both legs read absent'
    );

    /* The refusals. Every way of handing in a bad second pair is named at the front door, so no leg is
       averaged into the first pair or published twice under two labels. */
    ok(
      refLegsRefusal({ host, wall }) === null && refLegsRefusal({ host, wall, hostCorrected: hostC, wallCorrected: wallC }) === null,
      'ANTI-VACUITY · no second pair and a good second pair both pass'
    );
    ok(/BOTH --host-corrected and --wall-corrected/.test(refLegsRefusal({ host, wall, hostCorrected: hostC }) || ''), 'a one-sided second pair is refused — one run carries no paired drift');
    ok(/may not be swapped/.test(refLegsRefusal({ host, wall, hostCorrected: wallC, wallCorrected: hostC }) || ''), 'a second pair with its clock axes swapped is refused');
    ok(/two changes at once/.test(refLegsRefusal({ host, wall, hostCorrected: hostC, wallCorrected: wall }) || ''), 'a second pair mixed across reference axes is refused');
    ok(
      /never one leg published twice/.test(refLegsRefusal({ host, wall, hostCorrected: synthRun('host', { shift: 0.02 }), wallCorrected: synthRun('wall', { shift: 0 }) }) || ''),
      'two pairs on the SAME reference axis are refused — that is one leg twice, not a side-by-side'
    );

    /* The record carries the block, and the canonical leg is the one every other field came from. */
    const recBoth = buildRecord({ host, wall, hostCorrected: hostC, wallCorrected: wallC }, { commit: 'abc1234', at: '2026-11-06T00:00:00Z', generated: '2026-11-06' });
    ok(!!recBoth.referenceAxisLegs && recBoth.referenceAxisLegs.note.length > 40, 'the record publishes the side-by-side block with a note saying what the two legs are');
    ok(
      recBoth.referenceAxisLegs[recBoth.referenceAxisCanonical] !== null &&
        recBoth.referenceAxisLegs[recBoth.referenceAxisCanonical].pairedDrift.corners.h10.medianAbs === recBoth.pairedDrift.corners.h10.medianAbs,
      'the canonical leg of the block is the one the record-level pairedDrift was computed from — the two can never disagree'
    );
    ok(privateDataFindings(recBoth).findings.length === 0, 'the side-by-side block adds no corpus path, night list or per-night row to the record');
  }

  /* ══ THE COMMITTED RECORD AGAINST THE PRODUCER THAT WOULD WRITE IT TODAY ═════════════════════════
     Every other check in this file compares a FRESHLY BUILT record with its own twin. Both sides move
     together, so neither can ever see a field the PUBLISHED file never had. #3792 gave `buildRecord`
     FOUR fields: two naming the axis the REFERENCE rode, and `pairedDrift.referenceAxis` /
     `pairedDrift.refused`, which say whether the two legs were comparable at all. The record
     published on 2026-10-18 predates every one of them, so it states one of its two axes and its
     drift block cannot distinguish "computed" from "refused". Nothing noticed.

     This leg compares the two key SETS. It is a RATCHET rather than a red, because closing the gap
     means re-running both corpus legs and re-publishing a number over a corpus that has moved since
     (brief §7a), which is the owner's decision under residue row
     `2026-10-20-the-published-tch-reference-figures-ride-the-mismatched-axis`. So the known gap is
     declared, dated and keyed to that row, and a field missing OUTSIDE it reds as a new defect.

     §∅ — THE GAP IS NOT CLOSED BY TYPING THE DEFAULT IN. `REF_AXIS_DEFAULT` is what a run with no flag
     USES; it is not a record of what the published run rode. Writing it into the file would turn an
     unmeasured provenance fact into a published one. */
  /* 🔴 EACH HELD-BACK FIELD CARRIES ITS OWN ROW AND DATE. The gap began as one list keyed to one
     row, and a second row then held a field back for a different reason: `producerCommitNote` says
     what a `producerCommit` is worth (row below, 2026-11-01) and is a constant that is true of any
     cut, so unlike the axis fields it is not an unmeasured fact. Writing it in would still EDIT a
     published record, which is the one thing a record may never suffer, so it waits for the same
     re-publication. Keying the list to one row would have filed it under the axis defect. */
  /* 🔴 THE GAP IS EMPTY, AND EMPTY IS WHAT THE RATCHET BELOW WAS BUILT TO FORCE. Five entries sat
     here while the published record predated the fields the producer writes: the two reference-axis
     keys, the two `pairedDrift` keys, and `producerCommitNote`. Re-publishing the record wrote all
     five, so every entry closed in the same diff, and the two pins they held in
     `tools/residue-ids.mjs` PINNED_OPEN went with them. Nothing below is a floor on this object's
     SIZE: the plants carry the anti-vacuity, so a list that empties cannot force a session to keep a
     spent exemption alive to stay green. */
  const PUBLISHED_FIELD_GAP = { top: {}, pairedDrift: {} };
  /* 🔴 A RATCHET KEYED TO A ROW DIES WITH THAT ROW. The ratchet below reds the day the record is
     re-published, so an exemption cannot outlive its fix. Nothing guarded the OTHER end. The
     `producerCommitNote` entry named `2026-10-21-a-producer-commit-can-name-a-tree-it-never-held`
     until #4203 settled it: the producers were fixed, so the row was answered, while the records
     already published still carry a bare sha. An entry naming a settled row reads as live and tracks
     nothing, so these legs hold every named row to an OPEN state and the entry now points at the row
     carrying the remaining half. They stay local to this list rather than sweeping the tree, because a
     sweep would have to decide what a `row:` property means in code it does not own. `parseRows` is
     imported so the state vocabulary is read from the tool that defines it, never re-spelled here.
     Residue 2026-11-01-the-published-records-predate-the-producer-commit-note. */
  {
    const named = Object.entries(PUBLISHED_FIELD_GAP.top)
      .map(([k, v]) => ['top.' + k, v])
      .concat(Object.entries(PUBLISHED_FIELD_GAP.pairedDrift).map(([k, v]) => ['pairedDrift.' + k, v]));
    /* NO `named.length >= N` HERE. The gap is allowed to be empty, and the plants below are what
       keep the two legs over the real list from passing by vacuity. */
    const ledgerPath = path.join(ROOT, LEDGER_PATH);
    if (fs.existsSync(ledgerPath)) {
      const rows = parseRows(fs.readFileSync(ledgerPath, 'utf8'));
      ok(rows.length >= 500, 'ANTI-VACUITY · the ledger parsed (' + rows.length + ' row(s)) — an unparsed table would pass the two legs below by vacuity');
      const state = new Map(rows.map((r) => [r.id, r.state]));
      /* ONE classifier, read twice: once over the real list and once over a plant, so a control cannot
         drift away from the check it is controlling. */
      const classify = (entries) => ({
        absent: entries.filter(([, v]) => !state.has(v.row)).map(([k, v]) => k + ' → ' + v.row),
        settled: entries.filter(([, v]) => state.has(v.row) && state.get(v.row) !== 'OPEN').map(([k, v]) => k + ' → ' + v.row + ' [' + state.get(v.row) + ']')
      });
      const real = classify(named);
      ok(real.absent.length === 0, 'every held-back field names a row this ledger carries — absent: ' + (real.absent.join(', ') || 'none'));
      ok(real.settled.length === 0, 'every held-back field names a row that is still OPEN — a settled row tracks nothing: ' + (real.settled.join(', ') || 'none'));
      /* 🔴 THE OTHER DIRECTION: THE PIN HAS TO BE READABLE WHERE THE ROW IS PICKED UP. The legs
         above hold a named row open, and a picker reading `residue-ids.mjs --open` sees a lead
         saying the fix may have landed — for these rows it never can. `PINNED_OPEN` carries that
         statement beside the row, so this leg holds the two lists together: a gap entry whose row
         is not declared there would pin a row silently, which is the failure the row below names. */
      const pinned = new Set(PINNED_OPEN.map((e) => e.row));
      const unpublished = [...new Set(named.map(([, v]) => v.row))].filter((r) => !pinned.has(r));
      ok(
        unpublished.length === 0,
        'every row these legs pin open is declared in residue-ids PINNED_OPEN, so a picker reads the pin beside the row — undeclared: ' + (unpublished.join(', ') || 'none')
      );
      ok(
        [...new Set([['top.plant', { row: '1970-01-01-no-such-row' }]].map(([, v]) => v.row))].filter((r) => !pinned.has(r)).length === 1,
        'CONTROL · the same read over a planted gap row reports it undeclared, so the leg above is not vacuous'
      );
      const aSettled = rows.find((r) => r.state !== 'OPEN' && r.state !== '');
      ok(!!aSettled, 'ANTI-VACUITY · the ledger carries a settled row for the plant to borrow');
      const plant = classify([
        ['top.plantAbsent', { row: '1970-01-01-no-such-row', declared: '1970-01-01' }],
        ['top.plantSettled', { row: aSettled ? aSettled.id : 'top.plantAbsent', declared: '1970-01-01' }]
      ]);
      ok(plant.absent.length === 1 && plant.absent[0].indexOf('top.plantAbsent') === 0, 'CONTROL · the absent leg fires on a key no ledger carries (' + (plant.absent.join(', ') || 'nothing') + ')');
      ok(
        plant.settled.length === 1 && plant.settled[0].indexOf('top.plantSettled') === 0,
        'CONTROL · the settled leg fires on a row this ledger reads as settled (' + (plant.settled.join(', ') || 'nothing') + ')'
      );
    } else {
      ok(false, 'briefs/RESIDUE.md is not beside this tool — the gap-row legs examined nothing (§4b)');
    }
  }
  /* The dated record filename is read out of the twin's own header, so this test pins no run. */
  const twinOnDisk = path.join(ROOT, 'codegen', 'generated', 'tch-reference-record.js');
  if (fs.existsSync(twinOnDisk)) {
    const tsrc = fs.readFileSync(twinOnDisk, 'utf8');
    const m = tsrc.match(/@generated by \S+ from (\S+\.json)/);
    ok(!!m, 'the published twin header names the record it came from, so no dated filename is pinned here');
    const recPath = m ? path.join(ROOT, m[1]) : null;
    if (recPath && fs.existsSync(recPath)) {
      const pub = JSON.parse(fs.readFileSync(recPath, 'utf8'));
      const want = Object.keys(rec);
      ok(want.length >= 15, 'ANTI-VACUITY · the producer writes a substantial record to compare against (' + want.length + ' field(s))');
      const missing = want.filter((k) => !(k in pub));
      const unexpected = missing.filter((k) => !(k in PUBLISHED_FIELD_GAP.top));
      ok(unexpected.length === 0, 'the published record carries every provenance field the producer writes, outside the declared gap — new: ' + (unexpected.join(', ') || 'none'));
      const dWant = Object.keys(rec.pairedDrift || {});
      ok(dWant.length >= 4, 'ANTI-VACUITY · the paired-drift block has fields to compare (' + dWant.length + ')');
      const dUnexpected = dWant.filter((k) => !(k in (pub.pairedDrift || {}))).filter((k) => !(k in PUBLISHED_FIELD_GAP.pairedDrift));
      ok(dUnexpected.length === 0, 'the published pairedDrift block carries every field the producer writes, outside the declared gap — new: ' + (dUnexpected.join(', ') || 'none'));
      /* A FROZEN EXEMPTION AGES. This reds the day the record is re-published, so the entry cannot
         outlive the gap it excuses. */
      const gapTop = Object.keys(PUBLISHED_FIELD_GAP.top);
      const gapDrift = Object.keys(PUBLISHED_FIELD_GAP.pairedDrift);
      const closed = gapTop.filter((k) => k in pub).concat(gapDrift.filter((k) => k in (pub.pairedDrift || {})));
      ok(
        closed.length === 0,
        'the declared gap is still real — a re-published record must drop its entry from PUBLISHED_FIELD_GAP in the same diff: ' +
          (closed.map((k) => k + ' (row ' + (PUBLISHED_FIELD_GAP.top[k] || PUBLISHED_FIELD_GAP.pairedDrift[k]).row + ')').join(', ') || 'none closed')
      );
      /* EVERY ENTRY NAMES A ROW AND A DATE, so no key can be parked in the gap unattributed. */
      const unattributed = gapTop
        .map((k) => ['top.' + k, PUBLISHED_FIELD_GAP.top[k]])
        .concat(gapDrift.map((k) => ['pairedDrift.' + k, PUBLISHED_FIELD_GAP.pairedDrift[k]]))
        .filter(([, v]) => !(v && /^20\d\d-\d\d-\d\d$/.test(v.declared) && /^20\d\d-\d\d-[\w-]+$/.test(v.row)))
        .map(([k]) => k);
      ok(unattributed.length === 0, 'every held-back field names its row and the date it was declared — unattributed: ' + (unattributed.join(', ') || 'none'));
      /* CONTROL · the attribution read goes vacuous on an empty gap, so one plant proves it can
         still see an entry that names no row and no date. The predicate is the same expression. */
      const attributed = (v) => !!(v && /^20\d\d-\d\d-\d\d$/.test(v.declared) && /^20\d\d-\d\d-[\w-]+$/.test(v.row));
      ok(!attributed({ declared: 'soon', row: 'a-row' }) && !attributed({}), 'CONTROL · an entry with no date and no parseable row reads unattributed');
      /* The planted key is dated BELOW the ledger's own floor, so `tools/residue-citations.mjs`
         reads it as a fixture rather than as a citation of a row that does not exist. */
      ok(attributed({ declared: '2026-10-26', row: '2026-01-02-a-planted-row' }), 'ANTI-VACUITY · a well-formed entry reads attributed, so the leg above can fail');
      /* §∅ — the record may omit the axis, and it may state it; what it may not do is carry it empty. */
      ok(
        !('referenceAxisCanonical' in pub) || (typeof pub.referenceAxisCanonical === 'string' && pub.referenceAxisCanonical.length > 0),
        'a stated reference axis is a non-empty string — an empty one is the in-range sentinel §∅ bans'
      );
    } else {
      ok(false, 'the record named by the twin header is not on disk — the field-set legs examined nothing (§4b)');
    }
  } else {
    ok(false, 'codegen/generated/tch-reference-record.js is not beside this tool — the field-set legs examined nothing (§4b)');
  }

  /* ∅ THE MAXIMUM BIAS OF NOTHING (Muse N5-1, residue 2026-11-15-tch-reference-record-maxabsbias-zero-when-nothing-scored). */
  ok(maxAbsBiasOf({}) === null, 'a record with no scored key reads maxAbsBias null, never 0 (got ' + JSON.stringify(maxAbsBiasOf({})) + ')');
  ok(maxAbsBiasOf({ h10: { bias: null }, verity: {} }) === null, 'a key present but unmeasured contributes nothing to the maximum');
  ok(maxAbsBiasOf({ h10: { bias: 0 } }) === 0, 'ANTI-VACUITY · a MEASURED bias of 0 stays 0: the fix refuses absence, not zero');
  ok(maxAbsBiasOf({ h10: { bias: -1.25 }, verity: { bias: 0.5 } }) === 1.25, 'the maximum is over the absolute biases of the keys that scored');
  /* END TO END over the producer, not the helper: a helper-only test still passes when `buildRecord`
     keeps its old reduction, so the two lower legs are what actually hold the fix in place. */
  const emptyRuns = { host: { detail: { nights: [] }, verdicts: [] }, wall: { detail: { nights: [] }, verdicts: [] } };
  let emptyRec = null;
  try {
    emptyRec = buildRecord(emptyRuns, {});
  } catch (e) {
    ok(false, 'buildRecord over a run pair that scored nothing (threw ' + e.message + ')');
  }
  ok(
    !!emptyRec && emptyRec.claims.maxAbsBias === null,
    'END TO END · a record that scored no night publishes maxAbsBias null, never 0 (got ' + JSON.stringify(emptyRec && emptyRec.claims.maxAbsBias) + ')'
  );
  ok(!!emptyRec && emptyRec.claims.maxAbsBiasReason === 'no-key-scored', 'the absent maximum names its reason beside the value');
  ok(
    !!emptyRec && emptyRec.result.verdicts[0].status === 'NOT_RUN',
    'END TO END · the scrub verdict over zero scored nights is NOT_RUN, never PASS (got ' + JSON.stringify(emptyRec && emptyRec.result.verdicts[0].status) + ')'
  );
  const emptyLeak = JSON.parse(JSON.stringify(emptyRec || {}));
  if (emptyLeak.axes && emptyLeak.axes.host) emptyLeak.axes.host.nightList = ['2026-09-01', '2026-09-02', '2026-09-03'];
  else emptyLeak.nightList = ['2026-09-01', '2026-09-02', '2026-09-03'];
  ok(
    scrubVerdict(emptyLeak).status === 'FAIL',
    'CONTROL · a leak in a record that scored nothing still FAILs: the NOT_RUN never hides a finding (got ' + JSON.stringify(scrubVerdict(emptyLeak).status) + ')'
  );
  ok(
    nothingScored({ claims: { nightsScored: null } }) && nothingScored({ claims: { nightsScored: 0 } }) && !nothingScored({ claims: { nightsScored: 24 } }),
    'the refusal reads zero and null as nothing scored, and 24 as scored'
  );

  /* THE EXIT MAP OVER THE PUBLISHED LIST, and the tolerance it declares (Shrike report 408). Main
     returned a literal 0, so every leg below was 0 there. */
  ok(recordExit([{ status: 'FAIL' }]) === 1, 'exit: a published FAIL reaches the caller as 1');
  ok(recordExit([{ status: 'PASS' }, { status: 'FAIL' }, { status: 'UNKNOWN' }]) === 1, 'exit: the WORST code wins over a list of four verdicts');
  ok(recordExit([{ status: 'UNKNOWN' }]) === 0, 'exit: the tolerated UNKNOWN of a straddling CI is a reading, and exits 0');
  ok(recordExit([{ status: 'UNDERPOWERED' }, { status: 'PASS' }]) === 0, 'exit: an UNDERPOWERED stratum beside a PASS exits 0');
  ok(recordExit([]) === 2, 'exit: a record publishing NO verdict examined nothing, and exits 2');
  ok(recordExit([{ status: 'PASS' }, { status: 'bogus' }]) === 2, 'exit: a status the contract does not name exits 2, never 0');
  ok(
    ['PASS', 'FAIL', 'SHORTFALL', 'UNDERPOWERED', 'NOT_RUN', 'NOT_APPLICABLE', 'UNKNOWN'].every((st) => typeof recordExit([{ status: st }]) === 'number'),
    'CONTROL · all seven contract statuses return a number, so no leg above passed on undefined'
  );
  console.log(fails.length ? `SELFTEST FAIL (${fails.length}/${ran})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length ? 1 : 0;
}

async function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 1));
    return 0;
  }
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : null;
  };
  const hostPath = arg('--host');
  const wallPath = arg('--wall');
  if (!hostPath || !wallPath) {
    console.error('usage: node tools/tch-reference-record.mjs --host <host run.json> --wall <wall run.json> [--date YYYY-MM-DD] [--out <record.json>] [--js <twin.js>] [--legacy-unstamped]');
    console.error('       the second reference-axis leg is optional: [--host-corrected <run.json>] [--wall-corrected <run.json>], both or neither');
    console.error('       node tools/tch-reference-record.mjs --selftest | --verdict-sample');
    return 2;
  }
  /* The header's write reading: `--out` and `--js` land on tracked files, so the run refuses first. */
  if (arg('--out') || arg('--js')) writeRootOrDie(import.meta.url);
  let commit = null;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    /* not a checkout → producerCommit null */
  }
  const runs = { host: readRun(hostPath), wall: readRun(wallPath) };
  for (const ax of AXES) {
    const got = runs[ax].detail.axis;
    if (got !== ax) {
      console.error(`--${ax} names a run whose detail.axis is ${JSON.stringify(got)} — a σ is not comparable across axes, so the two legs may not be swapped`);
      return 2;
    }
  }
  const hostCorrPath0 = arg('--host-corrected'),
    wallCorrPath0 = arg('--wall-corrected');
  const unstamped = stampMissing({
    ...runs,
    ...(hostCorrPath0 ? { hostCorrected: readRun(hostCorrPath0) } : {}),
    ...(wallCorrPath0 ? { wallCorrected: readRun(wallCorrPath0) } : {})
  });
  if (unstamped.length && !argv.includes('--legacy-unstamped')) {
    console.error(
      `--${unstamped.map((k) => k.replace('Corrected', '-corrected')).join(', --')} names a run with no detail.referenceAxis, so the reference timebase is unknown — re-run it with tools/tch-firmware-reference.mjs --json, or pass --legacy-unstamped to read it as device and record that it carried no stamp`
    );
    return 2;
  }
  if (runReferenceAxis(runs.host) !== runReferenceAxis(runs.wall)) {
    console.error(
      `--host built its reference on the ${runReferenceAxis(runs.host)} axis and --wall on the ${runReferenceAxis(runs.wall)} axis — run both legs with the same --reference-axis, or the published drift carries two changes at once`
    );
    return 2;
  }
  const hostCorrPath = arg('--host-corrected');
  const wallCorrPath = arg('--wall-corrected');
  if (hostCorrPath) runs.hostCorrected = readRun(hostCorrPath);
  if (wallCorrPath) runs.wallCorrected = readRun(wallCorrPath);
  const legRefusal = refLegsRefusal(runs);
  if (legRefusal) {
    console.error(legRefusal);
    return 2;
  }
  const out = arg('--out');
  const rec = buildRecord(runs, { commit, generated: arg('--date') || undefined, out: out || undefined });
  const scrub = rec.result.verdicts[0];
  if (scrub.status !== 'PASS') {
    console.error('REFUSED — the record is not publishable: ' + scrub.reason);
    console.log(JSON.stringify(scrub, null, 1));
    return 1;
  }
  const js = arg('--js');
  const files = [];
  if (out) files.push([path.join(ROOT, out), JSON.stringify(rec, null, 1) + '\n']);
  if (js) files.push([path.join(ROOT, js), twinSource(rec, out || 'analysis/published-numbers/tch-firmware-reference-' + rec.generated + '.json')]);
  if (files.length) writePair(files);
  if (!out && !js) console.log(JSON.stringify(rec, null, 1));
  else {
    console.error(
      `record: ${rec.claims.nightsScored} night(s) scored of ${rec.claims.nightsEligible}, ${rec.claims.dateFirst} → ${rec.claims.dateLast} · axis ${rec.axisCanonical} · reference axis ${rec.referenceAxisCanonical} · legs ${REF_LEGS.filter((l) => rec.referenceAxisLegs[l]).join('+') || 'none'}`
    );
    for (const v of rec.result.verdicts) console.error(`  ${v.gate.padEnd(38)} ${v.status}${v.reason ? ' — ' + v.reason : ''}`);
    console.error(`  wrote ${[out, js].filter(Boolean).join(' + ')}`);
  }
  /* 🔴 EVERY PUBLISHED VERDICT NOW REACHES THE CALLER (Shrike report 408). This stood at
     `return 0`, so the four statuses printed above were the only trace of a FAIL, and a caller that
     reads the code saw a clean run. The worst code wins.

     UNKNOWN IS TOLERATED HERE, AND THE HEADER PRE-STATES WHY: `bias-stratum` publishes UNKNOWN
     whenever a judged corner's all-nights CI straddles zero, which is a reading ABOUT the nights
     rather than a failure to look. UNDERPOWERED needs no entry, because it earns 0 everywhere and §4
     names it the expected state of the solid stratum. */
  return recordExit(rec.result.verdicts);
}

/* THE TOLERANCE IS A DECLARATION, so it sits in one named place a selftest can hold. */
function recordExit(verdicts) {
  return exitForAll(verdicts, { tolerate: ['UNKNOWN'] });
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c));
