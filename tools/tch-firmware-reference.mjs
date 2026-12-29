#!/usr/bin/env node
/*
 * tools/tch-firmware-reference.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE HR THREE-CORNERED HAT, CHECKED AGAINST A REFERENCE IT DOES NOT CONTAIN — every night, as a verdict.
 *
 * sensor-trio-night.html splits the HR disagreement of H10 · Verity · O2Ring into one σ per device with a
 * three-cornered hat. The hat cannot check itself, and `tools/r5-hr-reference.mjs` proves why a corner
 * cannot check it either: measured against one of its own corners, the comparison is an identity.
 *
 * THE REFERENCE is a FOURTH series: the beat intervals on which TWO INDEPENDENT R-PEAK DETECTORS agree —
 * ECGDex Pan–Tompkins on the raw `_ECG.txt`, and the strap FIRMWARE's own detector (`_RR.txt`), time-paired
 * window by window with the oracle's pairing functions (firmwareHostTimes → per-window coincidenceLag →
 * pairByTime; copied into the root `trio-reference.js`, which the page worker also loads) and kept only where the two intervals agree within
 * AGREE_MS (one 130 Hz sample is 7.7 ms). Per second: the median HR of those consensus intervals.
 *
 * THE CORNERS are built exactly as the page builds them, by the page's own worker functions: H10 from
 * `ecgHrMap` (Pan–Tompkins on the raw ECG), Verity from `ppgHrMapReal`, O2Ring from `o2MarkerHrMap` (its
 * `156` beat markers) with the page's fallbacks. For each: TRUE σ = SD(corner − reference), BIAS = mean,
 * and the error correlations ρ between corners, all on the seconds where the reference and all three
 * corners exist.
 *
 * JUDGED: the Verity and O2Ring corners. The H10 corner is REPORTED, NEVER JUDGED — the reference is
 * built from its own detections, so its measured error is a lower bound on a quantity the reference
 * cannot see (r5's rule, one step removed).
 *
 * TWO ESTIMATORS, ONE BAND (pre-stated 2026-09-26, before the first run):
 *   a corner PASSES when |σ_est − σ_true| ≤ BAND_ABS bpm OR ≤ BAND_REL × σ_true;
 *   an estimator is PASS when ≥ PASS_FRAC of the judged night-corners pass; UNDERPOWERED below MIN_NIGHTS.
 *   - classic hat (ρ = 0) — what sensor-trio-night shows today. THIS IS THE VERDICT'S STATUS.
 *   - correlated hat — `AnalysisStats.tchSigmasPairwiseFromVars` with the three error correlations
 *     MEASURED AGAINST THE REFERENCE, taken LEAVE-ONE-OUT (median over the OTHER nights). Never the
 *     night's own ρ: TCH-CORRELATED-SOLVE-KNIFE-EDGE §5 proves a ρ measured on the same data is the ρ at
 *     which a corner's σ collapses, and this reference shares the H10's beats. Reported beside the classic
 *     verdict as `result.correlated`; it becomes the page's estimator only if it passes the same band.
 *
 * MEASURED 2026-09-26 (Wren, rig, 37 box nights): classic hat 53/74 = 72 % — FAIL. Verity σ̂ 0.41 against a
 * true 0.73 bpm (hat below true on 32/36), O2Ring 1.46 vs 1.71 (all 37 within the band), H10 0.97 vs a
 * measured 0.81. Optical error correlation ρ(V,O) median 0.32, and bias ≤ 0.04 bpm on every corner. The
 * correlated hat with leave-one-out ρ moved every corner toward truth (Verity 0.61, H10 0.85) but
 * refused 10/36 nights and passed 60 % — also FAIL. WHY, and it is a property of the data, not a tuning
 * miss: the small optical corner is NOT IDENTIFIABLE when ρ(V,O) approaches σ_V/σ_O, because
 * ∂var(V−O)/∂σ_V = 2(σ_V − ρσ_O) → 0 and the difference variances stop depending on σ_V. These nights sit
 * there — ρ ≈ 0.32 against σ_V/σ_O ≈ 0.73/1.71 = 0.43 — so no ρ, measured or guessed, separates the two
 * optical corners reliably from pairwise differences alone. The reference-measured σ does not need to:
 * on a night with firmware RR it IS the answer, and this tool publishes it.
 *
 * RE-MEASURED 2026-11-26 (Heron, rig; the box captures root OFFERED 128 night directories, of which
 * 73 scored and 55 excluded, 2026-07-16 → 2026-11-20, at commit f07e30670): the finding above HOLDS
 * on twice the nights, and both estimators read worse.
 * Classic hat 109/146 = 74.7 % — FAIL. Correlated hat with leave-one-out ρ: 50.7 %, refused 26/73 —
 * FAIL. Median σ (reference / classic / correlated): H10 0.876 / 1.077 / 1.073 · Verity 0.869 / 0.587 /
 * 0.663 · O2Ring 2.309 / 2.081 / 1.468. Median ρ hv −0.021 · ho 0.024 · vo 0.254.
 * TWO READINGS THIS RUN ADDS, both about the chest corner this tool REPORTS AND NEVER JUDGES. The
 * correlated solve moves the chest by 0.004 bpm. And the chest couples to NEITHER optical corner
 * (ρ_hv, ρ_ho ≈ 0), so the classic chest variance reads σ_H10² + ρ_vo·σ_V·σ_O, whose shared term computes
 * to 0.51 bpm² against a chest variance of 0.77. The over-read is therefore almost all SHARED OPTICAL
 * error.
 * 🔴 DO NOT RETRY THE CORRELATED HAT ON THIS CORPUS: the optical pair sits at the identifiability edge
 * named above, where σ_V − ρ_vo·σ_O reads 0.28 bpm, so the pairwise difference variances barely depend
 * on σ_V and no ρ — measured, transferred or guessed — lifts the shared term off the chest.
 * Board #9375 · #9388, for row
 * `2026-11-26-four-corner-hat-still-over-reads-the-chest`.
 *
 * NIGHTLY: `--ledger <file.jsonl>` keeps one row per scored night (append-only, outside the repo — these
 * are numbers about a person's nights) and a run scores only the nights the ledger lacks, then pools ALL
 * rows for the verdict. The corpus stays where it is; nothing here is committed data.
 *
 * THREE POPULATIONS, ONE VERDICT EACH (TCH-REFERENCE-POPULATIONS §3): all eligible nights (the headline),
 * the rolling last 30 (a trend, never the headline), and the solid stratum — the nights whose own
 * `SOLID-VERDICT.json` reads PASS, read from the captures tree read-only. A night with no verdict file is
 * OUTSIDE the stratum, not a failed night.
 *
 * `--axis host|wall` IS THE PAIRED COMPARISON, and `host` is what the tool has always done: every corner
 * already rides the host-disciplined axis through its own DSP (`tMsAt` → `correctionAt`, `relSec`), so
 * `wall` is the counterfactual that makes `DexClock.hostAxis` refuse and leaves each device on its raw
 * counter. See `axisPatch` for the measurement behind that sentence. A LEDGER ROW IS KEYED BY NIGHT AND
 * AXIS, so a wall row can never satisfy a host run.
 *
 *   node tools/tch-firmware-reference.mjs --selftest
 *   node tools/tch-firmware-reference.mjs --verdict-sample            # corpus-free shape the adoption gate reads
 *   node tools/tch-firmware-reference.mjs --dir <captures root> [--night 2026-09-25]… [--ledger f.jsonl] [--json]
 *   node tools/tch-firmware-reference.mjs --dir <root> --axis wall --ledger wall.jsonl --json
 *   node tools/tch-firmware-reference.mjs --dir <root> --solid auto | --solid <file|2026-09-28,2026-09-30>
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). `--ledger` names the one file that a run
 * writes, and that path resolves in the directory of the run. With no `--ledger` it writes no file. The
 * selftest writes to temporary directories. The caller names the tree, so the tool takes no guard.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { intersectSnapshots, populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the reference legs below as signal —
   a flat rail is a plausible diastole, and no reader could tell it from one. `readRunsSidecar` names
   which of four things happened per stream, and the tally prints beside the numbers: §∅, an ABSENT
   sidecar is validity UNKNOWN for that stream, never a clean one. Most of this corpus predates the
   writer, so most streams read `absent` and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

import { printVerdict } from './verdict-emit.mjs';
import { exitForAll } from './verdict-exit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const req = createRequire(import.meta.url);
const AS = req(path.join(ROOT, 'analysis-stats.js'));

export const BAND_ABS = 0.3;
export const BAND_REL = 0.3;
export const PASS_FRAC = 0.8;
export const MIN_NIGHTS = 10;
const KEYS = ['h10', 'verity', 'o2'];
const JUDGED = ['verity', 'o2'];

/* ── pure core ─────────────────────────────────────────────────────────────────────────────────── */
const TR = req(path.join(ROOT, 'trio-reference.js'));
/* The reference core MOVED to the root `trio-reference.js` (one copy for this tool and the page worker). */
export const { AGREE_MS, MIN_SECONDS, median, corr, consensusPairs, perSecondMedian, scoreSeries, REFERENCE_AXES, REF_AXIS_DEFAULT, referenceBeatTimes, buildReference } = TR;
export function withinBand(est, truth) {
  return Number.isFinite(est) && Number.isFinite(truth) && (Math.abs(est - truth) <= BAND_ABS || Math.abs(est - truth) <= BAND_REL * truth);
}
/* Correlated hat for ONE night with ρ taken from the OTHER nights (leave-one-out). */
export function correlatedLOO(rows, idx) {
  const others = rows.filter((r, i) => i !== idx && r.ok);
  if (others.length < 3) return { ok: false, reason: 'fewer than 3 other nights to take ρ from' };
  const rho = { ab: median(others.map((r) => r.rho.hv)), ac: median(others.map((r) => r.rho.ho)), bc: median(others.map((r) => r.rho.vo)) };
  const v = rows[idx].vars,
    s = AS.tchSigmasPairwiseFromVars(v.hv, v.ho, v.vo, rho);
  if (!s || !s.ok) return { ok: false, reason: (s && s.reason) || 'correlated solve refused', rho };
  return { ok: true, rho, sigma: { h10: s.a, verity: s.b, o2: s.c } };
}
function judge(rows, pick) {
  let pass = 0,
    total = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r.ok) continue;
    const est = pick(r, i);
    for (const k of JUDGED) {
      total++;
      if (est && withinBand(est[k], r.trueSd[k])) pass++;
    }
  }
  return { pass, total, frac: total ? pass / total : null };
}
export function pool(rows) {
  const ok = rows.filter((r) => r.ok);
  const classic = judge(rows, (r) => r.hat);
  const corrRes = rows.map((r, i) => (r.ok ? correlatedLOO(rows, i) : null));
  const correlated = judge(rows, (r, i) => (corrRes[i] && corrRes[i].ok ? corrRes[i].sigma : null));
  const med = (f) => median(ok.map(f));
  const out = { nights: ok.length, classic, correlated: { ...correlated, refused: corrRes.filter((c) => c && !c.ok).length }, medians: {} };
  for (const k of KEYS)
    out.medians[k] = {
      trueSd: med((r) => r.trueSd[k]),
      bias: med((r) => r.bias[k]),
      classic: med((r) => r.hat[k]),
      correlated: median(corrRes.filter((c) => c && c.ok).map((c) => c.sigma[k]))
    };
  out.medians.rho = { hv: med((r) => r.rho.hv), ho: med((r) => r.rho.ho), vo: med((r) => r.rho.vo) };
  return out;
}
/* ── the axis switch and the three populations (TCH-REFERENCE-POPULATIONS §5.1) ─────────────────── */
export const AXES = ['host', 'wall'];
export const ROLLING_N = 30;
export const AXIS_WALL_REASON = '--axis wall: host discipline suppressed for the paired comparison';
export const SOLID_GATE = 'solid-night';

/* WHO ALREADY RIDES THE HOST AXIS — measured in the source before this option was written, because
   the brief's §2.3 reads as if nobody does. `sensor-trio-worker.js` indeed calls no `DexClock.hostAxis`,
   and it does not need to: the DSPs it delegates to own that call. ECGDex's `tMsAt` rides
   `correctionAt` (`ecgdex-dsp.js:5510`, and `ecgHrMap` uses `rec.tMsAt` for the beat's position in
   time), and PpgDex builds `relSec` from it (`ppgdex-dsp.js:1268`), which is what carries the Verity
   and the O2Ring corners. This tool loads `clock.js` into its realm, so EVERY corner it joins is
   already host-disciplined today.

   `--axis wall` is therefore the COUNTERFACTUAL leg of §3's paired comparison, not the status quo: it
   makes `hostAxis` return its own documented refusal, and each parser then falls back to the raw
   device counter — "ok:false ⇒ caller keeps the raw device axis" (`clock.js`, hostAxis's contract).
   NOTHING HERE CORRECTS A RATE (Clock Contract §7 forbids a node hand-rolling one); the only lever is
   whether the one correction the DSPs already own is allowed to run. In ECGDex that one refusal moves
   both legs at once — `fs` stays on the device clock and `tMsAt` stays on the device counter — which is
   exactly the "no host discipline" leg and is stated here so nobody reads `wall` as time-only.

   In BOTH modes the wrapper RECORDS each call, so a night can report whether a second clock existed at
   all. Clock Contract §7: read `independent`, never a ~0 ppm — AND read `deviceDrawn` first, because a
   host column synthesized from the device stamp can read `independent` while carrying no second clock
   at all (`CK_AXIS_DRAWN_SHARE` in `clock.js`). A drawn axis may be PLACED on a host timeline, never
   SPENT as a clock, so the summary tallies it as its own outcome instead of as independence. This tool
   REPORTS those flags beside the ppm and applies no rate itself. */
export function axisPatch(ctx, axis) {
  if (AXES.indexOf(axis) < 0) throw new Error('unknown axis "' + axis + '" — one of ' + AXES.join('|'));
  const D = ctx && ctx.DexClock;
  if (!D || typeof D.hostAxis !== 'function') return { axis, patched: false, reason: 'the realm carries no DexClock.hostAxis, so there is nothing to discipline or to suppress' };
  const real = D.hostAxis;
  ctx.__axis = axis;
  ctx.__axisCalls = [];
  ctx.__axisTag = null;
  const wrapped = function (anchors, opts) {
    const r = axis === 'wall' ? { ok: false, reason: AXIS_WALL_REASON, n: anchors ? anchors.length : 0 } : real(anchors, opts);
    ctx.__axisCalls.push({
      tag: ctx.__axisTag,
      ok: !!r.ok,
      n: Number.isFinite(r.n) ? r.n : null,
      ppm: Number.isFinite(r.ppm) ? r.ppm : null,
      independent: r.independent === undefined ? null : r.independent,
      deviceDrawn: r.deviceDrawn === undefined ? null : r.deviceDrawn,
      drawnShare: Number.isFinite(r.drawnShare) ? r.drawnShare : null
    });
    return r;
  };
  try {
    D.hostAxis = wrapped;
  } catch {
    /* a frozen export is replaced wholesale below */
  }
  if (D.hostAxis !== wrapped) ctx.DexClock = Object.assign({}, D, { hostAxis: wrapped });
  return { axis, patched: true, reason: null };
}
/* What the recorder saw, per corner. `independent` counts, never a mean ppm: a tally of real second
   clocks is the thing a reader of a corrected axis needs first — and `deviceDrawn` decides FIRST, so a
   drawn host column is tallied as `drawn` rather than inflating either `independent` or `inert`.
   `calls` EQUALS `drawn + independent + inert + unknown`, and a selftest leg holds the identity. */
export function axisSummary(calls) {
  const by = {};
  for (const c of calls || []) {
    const k = c.tag || 'untagged';
    if (!by[k]) by[k] = { calls: 0, refused: 0, drawn: 0, independent: 0, inert: 0, unknown: 0, _ppm: [] };
    const s = by[k];
    s.calls++;
    if (!c.ok) s.refused++;
    if (c.deviceDrawn === true) s.drawn++;
    else if (c.independent === true) s.independent++;
    else if (c.independent === false) s.inert++;
    /* A CALL THAT ANSWERED NOTHING NAMES ITSELF, so `calls` equals the four buckets. The tally exists
       to answer whether a second clock existed, and an absent answer that falls out of every bucket
       reads as a smaller denominator rather than as an open question. */ else s.unknown++;
    if (c.ppm != null) s._ppm.push(c.ppm);
  }
  for (const k of Object.keys(by)) {
    by[k].ppmMedian = median(by[k]._ppm);
    delete by[k]._ppm;
  }
  return by;
}

/* THE SOLID STRATUM comes from the box's per-night `SOLID-VERDICT.json`, READ-ONLY (brief §3). A night
   with no verdict file is OUTSIDE the stratum and is NOT a failed night — ∅: absence is not a 0, and
   it is not a FAIL either. A file whose gate is not `solid-night` is unreadable here rather than
   assumed: fail closed, and say how many. */
export function solidFromDir(dir, nights) {
  const inSet = [],
    absent = [],
    notPass = [],
    unreadable = [];
  for (const n of nights || []) {
    const p = path.join(dir, n, 'SOLID-VERDICT.json');
    let text = null;
    try {
      text = fs.readFileSync(p, 'utf8');
    } catch (e) {
      /* ENOENT IS THE ONLY ABSENCE. A truncated, half-written or unreadable file is not "no verdict
         file": the stratum would drop a night a reader could repair, and the night would leave the
         bucket that shows it (§∅). Every other read error is unreadable, and the count says so. */
      (e && e.code === 'ENOENT' ? absent : unreadable).push(n);
      continue;
    }
    let v = null;
    try {
      v = JSON.parse(text);
    } catch {
      unreadable.push(n);
      continue;
    }
    if (!v || v.gate !== SOLID_GATE) unreadable.push(n);
    else if (v.status === 'PASS') inSet.push(n);
    else notPass.push(n);
  }
  return { nights: inSet, absent, notPass, unreadable, parsed: true, source: 'SOLID-VERDICT.json (gate ' + SOLID_GATE + ', status PASS) under the captures root', reason: null };
}
/* `--solid auto` | a path to a list | a comma- or space-separated list of YYYY-MM-DD.
   A spec that names no night is an ERROR, never an empty stratum: a typo must not read as "no solid
   nights", which is the examined-nothing shape with a number beside it. */
export function parseSolidSpec(spec, opts) {
  opts = opts || {};
  if (spec == null || spec === '') return { nights: [], parsed: false, source: null, reason: 'no --solid list given' };
  if (spec === 'auto') {
    if (!opts.dir) return { nights: [], parsed: false, source: null, reason: '--solid auto needs --dir to find the per-night SOLID-VERDICT.json' };
    return solidFromDir(opts.dir, opts.nights || []);
  }
  let text = spec,
    source = '--solid <list>';
  if (fs.existsSync(spec)) {
    text = fs.readFileSync(spec, 'utf8');
    source = spec;
  }
  const nights = [
    ...new Set(
      text
        .split('\n')
        .map((l) => l.replace(/#.*$/, ''))
        .join(' ')
        .split(/[\s,]+/)
        .filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t))
    )
  ].sort();
  if (!nights.length) return { nights: [], parsed: false, source: null, reason: 'no YYYY-MM-DD night in --solid ' + JSON.stringify(spec.slice(0, 60)) };
  return { nights, parsed: true, source, absent: [], notPass: [], unreadable: [], reason: null };
}

/* The night span a population covers — the date range §6 asks every verdict to carry. */
export function dateSpan(rows) {
  /* A DATE range, so only a night that IS a date contributes: a synthetic row's name is not a date,
     and reporting `synthetic-0 → synthetic-9` as a range would be a shape with no meaning. */
  const d = (rows || [])
    .map((r) => r && r.night)
    .filter((n) => typeof n === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n))
    .sort();
  return { first: d.length ? d[0] : null, last: d.length ? d[d.length - 1] : null };
}
/* THREE POPULATIONS, one verdict each (brief §3). `rolling30` is a TREND and never the headline, so
   it carries its own gate name; `solid` is a STRATUM beside the headline. A listed solid night the run
   holds no row for is simply not in the population — it was not examined, so it is neither checked nor
   excluded here, and `listed` says how many the list named. */
export function selectPopulations(rows, solid) {
  const byDate = (rows || []).slice().sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  const set = new Set((solid && solid.nights) || []);
  const inSet = byDate.filter((r) => set.has(r.night));
  return [
    { name: 'all', gate: 'tch-firmware-reference', label: 'all eligible nights', rows: byDate, listed: null, notRun: null },
    { name: 'rolling30', gate: 'tch-firmware-reference:rolling30', label: 'rolling last ' + ROLLING_N + ' eligible nights', rows: byDate.slice(-ROLLING_N), listed: null, notRun: null },
    {
      name: 'solid',
      gate: 'tch-firmware-reference:solid',
      label: 'solid nights only (' + SOLID_GATE + ' PASS)',
      rows: inSet,
      listed: set.size,
      notRun: inSet.length ? null : ((solid && solid.reason) || 'the solid list names ' + set.size + ' night(s) and this run scored none of them') + ' — no solid stratum was examined'
    }
  ];
}
/* A LEDGER ROW IS KEYED BY NIGHT **AND** AXIS. Without the axis a wall-axis row satisfies a host-axis
   run and the paired comparison silently compares a population with itself. A legacy row carries no
   `axis` field and reads as `host`, which is what it was: every row written before this option existed
   was produced with `clock.js` in the realm, i.e. host-disciplined. THE SAME HOLDS FOR THE REFERENCE
   AXIS: a row with no `referenceAxis` reads as `device`, which is the only axis the reference was ever
   built on before `--reference-axis` existed. A matched-axis row and a mixed-axis row must never share
   a key, or the paired comparison compares a population with itself. */
/* A `--night` NAME THE ROOT DOES NOT HOLD IS A TYPO, and the caller hears it as a usage error. The
   names come from the opening snapshot, so this answer reads the one population every figure
   describes. */
export function unknownNightNames(have, only) {
  return (only || []).filter((n) => (have || []).indexOf(n) < 0);
}

export function ledgerKey(night, axis, refAxis) {
  return String(night) + '\u0000' + (axis || 'host') + '\u0000' + (refAxis || REF_AXIS_DEFAULT);
}

/* DO THE REFERENCE BEATS AND THE CORNERS SHARE ONE CLOCK? (Shrike 709 S1.) The reference's beat
   times ride the raw device counter under `device`, and the corners ride the host-corrected axis
   under `--axis host`. Only that pair differs. Under `wall` both ride the device counter, and under
   `corrected` the reference moves onto the corners' axis. The verdict carries the answer as a field,
   so two axis words never read as agreement. */
export function referenceTimebase(axis, refAxis) {
  const a = axis || 'host',
    r = refAxis || REF_AXIS_DEFAULT;
  const ref = r === 'corrected' ? (a === 'wall' ? 'device counter (the wall axis applies no correction)' : 'host-corrected axis') : 'raw device counter, no correctionAt';
  const corners = a === 'wall' ? 'device counter' : 'host-corrected axis';
  return { reference: ref, corners, shared: !(a === 'host' && r === 'device') };
}

export function verdictObject(P, rows, meta) {
  meta = meta || {};
  const r3 = (x) => (Number.isFinite(x) ? +x.toFixed(3) : null);
  const span = dateSpan(rows);
  const axis = meta.axis || 'host';
  /* BOTH axes ride the verdict. A σ measured against a reference on the device counter and one
     measured against a reference on the corrected axis are different measurements of the same night;
     a reader that sees only `axis` cannot tell them apart. */
  const refAxis = meta.referenceAxis || REF_AXIS_DEFAULT;
  const tb = referenceTimebase(axis, refAxis);
  const axisWord =
    'axis ' +
    axis +
    ' · reference axis ' +
    refAxis +
    (tb.shared ? '' : ' · the reference beats ride the raw device counter and the corners ride the host-corrected axis, so the H10 σ carries the correction');
  let status,
    reason = null;
  if (meta.notRun) {
    status = 'NOT_RUN';
    reason = meta.notRun;
  } else if (P.nights === 0 && rows.length > 0) {
    /* AN EMPTY RESULT IS NOT A THIN ONE (Shrike 709 S3). Every eligible night refused, so the run
       measured nothing. UNDERPOWERED names a stratum with too few nights, and it keeps exit 0. */
    status = 'UNKNOWN';
    const why = {};
    for (const r of rows) {
      const k = String(r.reason || 'no reason given').slice(0, 60);
      why[k] = (why[k] || 0) + 1; // absence-ok: a tally starts at zero
    }
    const top = Object.entries(why)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3)
      .map(([k, n]) => `${n}× ${k}`)
      .join('; ');
    reason = `0 of ${rows.length} eligible night(s) scored — every night refused (${top}) · ${axisWord}`;
  } else if (P.nights < MIN_NIGHTS) {
    status = 'UNDERPOWERED';
    reason = `${P.nights} night(s) scored < the pre-stated minimum of ${MIN_NIGHTS} · ${axisWord}`;
  } else if (P.classic.frac >= PASS_FRAC) status = 'PASS';
  else {
    status = 'FAIL';
    reason = `classic hat: ${P.classic.pass}/${P.classic.total} optical night-corners within ±${BAND_ABS} bpm or ±${BAND_REL * 100} % of the reference-measured σ (< ${PASS_FRAC * 100} %); Verity σ̂ ${r3(P.medians.verity.classic)} vs true ${r3(P.medians.verity.trueSd)} bpm, ρ(V,O) ${r3(P.medians.rho.vo)} · ${axisWord}`;
  }
  /* ∅ A POPULATION THE RUN COULD NOT VERIFY CANNOT CARRY A PASS. The movement verdict reports
     NOT_RUN when a snapshot could not enumerate the root, and the figures below then describe
     whichever set the enumeration caught. Before this block the headline said PASS over that set,
     and only `detail.populationStability` carried the fact.
     🔴 THE MOVE IS ONE-WAY. PASS and UNDERPOWERED become UNKNOWN, and a FAIL stays a FAIL with the
     population fact named in its reason. An unverifiable population must never turn a measured
     failure into "we cannot tell", and NOT_RUN already examined nothing. */
  if (meta.populationUnverified && status !== 'NOT_RUN') {
    if (status === 'FAIL') reason = `${reason} · and the population could not be verified: ${meta.populationUnverified}`;
    else {
      reason = `the population could not be verified: ${meta.populationUnverified} · the figures describe ${P.nights} night(s) the run caught, which would otherwise read ${status} · ${axisWord}`;
      status = 'UNKNOWN';
    }
  }
  const m = {};
  for (const k of KEYS) m[k] = { trueSd: r3(P.medians[k].trueSd), bias: r3(P.medians[k].bias), classic: r3(P.medians[k].classic), correlated: r3(P.medians[k].correlated) };
  return {
    schema: 'tepna.verdict/1',
    gate: meta.gate || 'tch-firmware-reference',
    axis,
    referenceAxis: refAxis,
    referenceTimebase: tb,
    scope: 'internal',
    status,
    population: {
      name: meta.population || 'all',
      checked: P.nights,
      eligible: rows.length,
      excluded: rows.length - P.nights,
      first: span.first,
      last: span.last,
      ...(meta.listed == null ? {} : { listed: meta.listed })
    },
    criterion: { name: 'classic_hat_optical_corners_within_band_fraction', threshold: PASS_FRAC, unit: 'fraction', direction: 'gte' },
    result:
      status === 'NOT_RUN' || (status === 'UNDERPOWERED' && !P.nights)
        ? null
        : {
            classicPassFraction: r3(P.classic.frac),
            correlated: { passFraction: r3(P.correlated.frac), refused: P.correlated.refused, status: P.correlated.frac >= PASS_FRAC ? 'PASS' : 'FAIL' },
            medians: m,
            rho: { hv: r3(P.medians.rho.hv), ho: r3(P.medians.rho.ho), vo: r3(P.medians.rho.vo) }
          },
    evidence: ['tools/tch-firmware-reference.mjs', ...(meta.roots || []).map((r) => `${r}/**/{*_ECG.txt,*_RR.txt,*_PPG.txt,*_SPO2.csv}`)],
    reason,
    producedBy: {
      tool: 'tools/tch-firmware-reference.mjs',
      commit: meta.commit || null,
      ...(meta.commit ? {} : { commitReason: meta.sample ? '--verdict-sample: synthetic rows, no code identity claimed' : 'not run inside a git checkout' })
    },
    at: (meta.at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  };
}

/* ── synthetic nights (selftest + --verdict-sample): planted σ and ρ, known truth ─────────────── */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return (s & 0xffffff) / 0x1000000;
  };
}
function gauss(r) {
  return Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());
}
export function syntheticMaps(seed, sig, rhoVO, n = 4000) {
  const r = rng(seed),
    REF = new Map(),
    H = new Map(),
    V = new Map(),
    O = new Map();
  for (let s = 0; s < n; s++) {
    const hr = 55 + 5 * Math.sin(s / 600) + gauss(r),
      z = gauss(r),
      zv = gauss(r),
      zo = gauss(r);
    REF.set(s, hr);
    H.set(s, hr + sig.h10 * gauss(r));
    // a shared optical term makes corr(eV, eO) = rhoVO with the planted marginal σs
    V.set(s, hr + sig.verity * (Math.sqrt(rhoVO) * z + Math.sqrt(1 - rhoVO) * zv));
    O.set(s, hr + sig.o2 * (Math.sqrt(rhoVO) * z + Math.sqrt(1 - rhoVO) * zo));
  }
  return { REF, H, V, O };
}
export function syntheticRows(k, rhoVO, sig = { h10: 0.8, verity: 0.7, o2: 1.7 }) {
  return Array.from({ length: k }, (_, i) => {
    const m = syntheticMaps(1000 + i, sig, rhoVO);
    return { night: 'synthetic-' + i, ...scoreSeries(m.REF, m.H, m.V, m.O) };
  });
}
export function verdictSample() {
  const rows = syntheticRows(12, 0.3);
  return verdictObject(pool(rows), rows, { roots: ['<synthetic>'], commit: null, at: '2026-09-26T20:00:00Z', sample: true });
}

function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (c, m) => {
    ran++;
    if (!c) fails.push(m);
  };
  const V = req(path.join(ROOT, 'verdict.js'));
  // 1 · the measurement recovers planted truth
  const m = syntheticMaps(7, { h10: 0.8, verity: 0.7, o2: 1.7 }, 0);
  const s0 = scoreSeries(m.REF, m.H, m.V, m.O);
  ok(s0.ok && Math.abs(s0.trueSd.verity - 0.7) < 0.05 && Math.abs(s0.trueSd.o2 - 1.7) < 0.08, 'true σ recovers the planted σ (ρ = 0)');
  // 2 · with independent errors the classic hat is right; with correlated optical errors it under-reads them
  ok(s0.hat.verity != null && Math.abs(s0.hat.verity - 0.7) < 0.1, 'classic hat is right when ρ = 0');
  const mc = syntheticMaps(8, { h10: 0.8, verity: 0.7, o2: 1.7 }, 0.4),
    sc = scoreSeries(mc.REF, mc.H, mc.V, mc.O);
  ok(sc.ok && Math.abs(sc.rho.vo - 0.4) < 0.06, 'ρ(V,O) measured against the reference recovers the planted 0.4');
  ok(sc.hat.verity == null || sc.hat.verity < sc.trueSd.verity - 0.1, 'ANTI-VACUITY · the classic hat under-reads a correlated optical corner');
  ok(sc.hat.h10 > sc.trueSd.h10 + 0.1, 'ANTI-VACUITY · …and charges the shared error to the H10');
  // 3 · leave-one-out: a planted outlier night's own ρ never reaches its own solve
  const rows = syntheticRows(8, 0.4);
  rows.push({ night: 'outlier', ...scoreSeries(...Object.values(syntheticMaps(99, { h10: 0.8, verity: 0.7, o2: 1.7 }, 0.9))) });
  const loo = correlatedLOO(rows, rows.length - 1);
  ok(loo.rho && Math.abs(loo.rho.bc - 0.4) < 0.08, 'leave-one-out ρ for the outlier comes from the OTHER nights (≈0.4, not its own 0.9)');
  // 4 · where σ is identifiable (ρ well below σ_small/σ_large = 0.7/1.7 ≈ 0.41), the reference ρ fixes the hat
  const P = pool(syntheticRows(12, 0.3));
  ok(P.correlated.frac >= PASS_FRAC && P.correlated.frac > P.classic.frac, 'correlated hat (ρ from the reference) passes where the classic hat fails, ρ = 0.3');
  // 4b · PAST ρ = σ_small/σ_large (0.41 here) TWO σ TRIPLES FIT, and the solve must mostly REFUSE, never pass by luck.
  //      Up to that edge one triple fits. A refusal there was a failed first start of the solver and no property of
  //      the data: the solver of 2026-09-26 refused 33 of 40 made-up nights at ρ = 0.36, and each had its answer.
  const Pn = pool(syntheticRows(12, 0.36));
  ok(Pn.correlated.refused === 0 && Pn.correlated.frac >= PASS_FRAC, 'before the edge the correlated solve finds the triple of each night, ρ = 0.36 (' + Pn.correlated.refused + ' refused)');
  const Pe = pool(syntheticRows(12, 0.44));
  ok(Pe.correlated.refused >= 6 && Pe.correlated.frac < PASS_FRAC, 'past ρ = σV/σO the correlated solve refuses most nights and does not PASS, ρ = 0.44 (' + Pe.correlated.refused + ' refused)');
  // 5 · band + verdict contract
  ok(withinBand(1.0, 1.25) && withinBand(2.0, 2.5) && !withinBand(0.41, 0.73), 'band: ±0.3 bpm or ±30 %; the measured Verity miss fails it');
  const vs = verdictSample();
  ok(V.validate(vs).ok, 'verdict sample validates: ' + V.validate(vs).errors.join(' | '));
  const few = syntheticRows(3, 0);
  ok(verdictObject(pool(few), few, { at: '2026-09-26T20:00:00Z' }).status === 'UNDERPOWERED', 'fewer than MIN_NIGHTS ⇒ UNDERPOWERED, never PASS');
  const bad = [{ night: 'x', ok: false, reason: 'no overlap' }];
  const vb = verdictObject(pool(bad), bad, { at: '2026-09-26T20:00:00Z' });
  ok(vb.population.checked === 0 && vb.population.excluded === 1 && V.validate(vb).ok, 'an all-refused run is UNDERPOWERED over checked 0, and says so');
  /* ∅ A POPULATION THE RUN COULD NOT VERIFY CANNOT CARRY A PASS, AND CANNOT ERASE A FAIL. The
     movement verdict reads NOT_RUN when a snapshot could not enumerate the root, and the headline
     used to publish PASS over whichever set the enumeration caught. */
  const AT = { at: '2026-09-26T20:00:00Z' };
  const UNV = { ...AT, populationUnverified: 'the opening snapshot could not enumerate the root' };
  const good = syntheticRows(12, 0);
  const vGood = verdictObject(pool(good), good, AT);
  const vUnv = verdictObject(pool(good), good, UNV);
  ok(
    vGood.status === 'PASS' && vUnv.status === 'UNKNOWN' && /could not be verified/.test(vUnv.reason) && V.validate(vUnv).ok,
    'ANTI-VACUITY · the same rows read PASS with a verified population and UNKNOWN without one'
  );
  const hard = syntheticRows(12, 0.4);
  const vHard = verdictObject(pool(hard), hard, UNV);
  ok(vHard.status === 'FAIL' && /could not be verified/.test(vHard.reason), 'an unverifiable population never turns a measured FAIL into UNKNOWN, and the reason names it');
  const vFew = verdictObject(pool(few), few, UNV);
  const vNr = verdictObject(pool(few), few, { ...UNV, notRun: 'no --solid list' });
  ok(vFew.status === 'UNKNOWN' && vNr.status === 'NOT_RUN', 'an UNDERPOWERED figure over an unverified population reads UNKNOWN, and a NOT_RUN examined nothing either way');
  // 6 · the axis switch: one call site, both modes recorded, and an unknown axis fails closed
  const fakeReal = (anchors) => ({ ok: true, n: anchors.length, ppm: -20.5, independent: true, correctionAt: () => 5 });
  const A3 = [
    { devMs: 0, hostMs: 0 },
    { devMs: 1000, hostMs: 1001 },
    { devMs: 2000, hostMs: 2003 }
  ];
  const cH = { DexClock: { hostAxis: fakeReal } };
  ok(axisPatch(cH, 'host').patched === true, 'axisPatch installs on a realm that carries DexClock.hostAxis');
  cH.__axisTag = 'h10';
  const rH = cH.DexClock.hostAxis(A3);
  ok(rH.ok === true && rH.ppm === -20.5 && typeof rH.correctionAt === 'function', 'ANTI-VACUITY · host mode passes the real axis through untouched, `correctionAt` included');
  const cW = { DexClock: { hostAxis: fakeReal } };
  axisPatch(cW, 'wall');
  cW.__axisTag = 'verity';
  const rW = cW.DexClock.hostAxis(A3);
  ok(rW.ok === false && rW.reason === AXIS_WALL_REASON && rW.correctionAt === undefined, "wall mode returns hostAxis's OWN refusal shape, so every parser keeps the raw device axis");
  ok(axisSummary(cH.__axisCalls).h10.independent === 1 && axisSummary(cW.__axisCalls).verity.refused === 1, 'both modes RECORD the call, tagged by corner — `independent`, never a ~0 ppm');
  /* A DRAWN AXIS IS NOT A SECOND CLOCK, and it arrives wearing independence. Shown to discriminate in
     both directions on the same recorder: the drawn call lands in `drawn` and NOT in `independent`,
     while the call above (no `deviceDrawn`) still counts as independent. */
  const cD = { DexClock: { hostAxis: () => ({ ok: true, n: 3, ppm: -20.5, independent: true, deviceDrawn: true, drawnShare: 0.91, correctionAt: () => 0 }) } };
  axisPatch(cD, 'host');
  cD.__axisTag = 'o2';
  cD.DexClock.hostAxis(A3);
  const sD = axisSummary(cD.__axisCalls).o2;
  ok(sD.drawn === 1 && sD.independent === 0 && sD.inert === 0, 'a drawn host column tallies as `drawn`, never as independence (Clock Contract §7)');
  /* ∅ A CALL THAT ANSWERED NOTHING IS NOT A SMALLER DENOMINATOR. `hostAxis` can return ok with no
     `independent` field at all, and such a call used to fall out of every bucket, so `calls` exceeded
     the buckets and no counter explained the gap. */
  const cU = { DexClock: { hostAxis: () => ({ ok: true, n: 3, ppm: 0, correctionAt: () => 0 }) } };
  axisPatch(cU, 'host');
  cU.__axisTag = 'o2';
  cU.DexClock.hostAxis(A3);
  const sU = axisSummary(cU.__axisCalls).o2;
  ok(
    sU.calls === 1 && sU.unknown === 1 && sU.drawn + sU.independent + sU.inert === 0 && sD.unknown === 0,
    'a call that answers nothing about a second clock lands in `unknown`, so `calls` equals the four buckets'
  );
  let threw = null;
  try {
    axisPatch({ DexClock: { hostAxis: fakeReal } }, 'wallclock');
  } catch (e) {
    threw = String((e && e.message) || e);
  }
  ok(threw != null && /unknown axis/.test(threw), 'an unknown --axis THROWS rather than quietly running one of the two');
  const bare = axisPatch({}, 'host');
  ok(bare.patched === false && /no DexClock/.test(bare.reason), 'a realm with no DexClock says so instead of crashing mid-night');
  ok(
    ledgerKey('2026-09-26', 'wall') !== ledgerKey('2026-09-26', 'host') && ledgerKey('2026-09-26', null) === ledgerKey('2026-09-26', 'host'),
    'the ledger key separates the two axes, and a legacy row with no axis reads as host — which is what it was'
  );
  // 6b · the reference's own axis: the two timebases, the plant that separates them, and no silent fallback
  const mkRec = (corr) => ({
    t0Ms: 1000000,
    tMsCorrected: !!corr,
    devMsAt: (i) => i * 10,
    tMsAt: (i) => 1000000 + i * 10 + (corr ? corr(i * 10) : 0)
  });
  /* nn[1] is out of band on purpose: both branches must drop the same beat, or a "same axis"
     comparison would also be comparing different beat sets. */
  const rBeats = { t0Ms: 1000000, nn: [900, 50, 1000, 1000], tt: [0, 0.01, 0.02, 0.03], refIdx: [0, 1, 2, 3] };
  const rbD = referenceBeatTimes(mkRec(null), rBeats, 'device');
  ok(rbD.ms.join(',') === '1000000,1000020,1000030' && rbD.nn.join(',') === '900,1000,1000' && rbD.axis === 'device', 'the device branch is t0 + tt·1000 over the in-band beats, unchanged');
  const rbZ = referenceBeatTimes(
    mkRec(() => 0),
    rBeats,
    'corrected'
  );
  ok(rbZ.ms.join(',') === rbD.ms.join(',') && rbZ.nn.join(',') === rbD.nn.join(','), 'NEGATIVE CONTROL · with a zero correction the corrected axis reproduces the device axis beat for beat');
  const rbC = referenceBeatTimes(
    mkRec((d) => d * 0.001),
    rBeats,
    'corrected'
  );
  ok(
    rbC.ms.length === 3 && rbC.ms.every((t, k) => Math.abs(t - rbD.ms[k] - (rbD.ms[k] - 1000000) * 0.001) < 1e-9) && rbC.ms[2] !== rbD.ms[2],
    'ANTI-VACUITY · a planted +1000 ppm correction moves every reference beat time by exactly the plant (' + (rbC.ms[2] - rbD.ms[2]).toFixed(3) + ' ms at the last beat)'
  );
  ok(rbC.applied === true && rbD.applied === false, 'the row reports whether the correction was LIVE (rec.tMsCorrected), which is not the same gate as which axis was asked for');
  /* THE REAL SHAPE: `analyze`'s confidence filter drops beats, so nn/tt is SHORTER than refIdx and
     carries no index into it. Recovery is by device ms, so the survivors still place exactly. */
  const filtered = referenceBeatTimes(
    mkRec((d) => d * 0.001),
    { t0Ms: 1000000, nn: [900, 1000, 1000], tt: [0, 0.02, 0.05], refIdx: [0, 1, 2, 3, 4, 5] },
    'corrected'
  );
  ok(
    filtered.ms.length === 3 && filtered.matched === 3 && Math.abs(filtered.ms[2] - (1000000 + 50 + 0.05)) < 1e-9,
    'a filtered nn/tt shorter than refIdx still places every surviving beat — the beat is found by its device ms, never by its position'
  );
  let threwRef = null;
  try {
    referenceBeatTimes(mkRec(null), rBeats, 'corrrected');
  } catch (e) {
    threwRef = String((e && e.message) || e);
  }
  ok(threwRef != null && /unknown reference axis/.test(threwRef), 'an unknown --reference-axis THROWS rather than quietly running the default');
  const noAcc = referenceBeatTimes({ t0Ms: 1000000 }, rBeats, 'corrected');
  ok(noAcc.ms === null && /needs rec.tMsAt/.test(noAcc.reason), 'a record with no tMsAt REFUSES the night by name — it never falls back to the device axis wearing the corrected label');
  const noCounter = referenceBeatTimes({ t0Ms: 1000000, tMsAt: (i) => 1000000 + i * 10, devMsAt: () => null }, rBeats, 'corrected');
  ok(noCounter.ms === null && /no usable device counter/.test(noCounter.reason), 'a record whose counter is unusable refuses: there is no device axis to place on the corrected one');
  const shortIdx = referenceBeatTimes(mkRec(null), { ...rBeats, refIdx: [0, 1] }, 'corrected');
  ok(
    shortIdx.ms === null && shortIdx.matched === 1 && /beat-clock identity/.test(shortIdx.reason),
    'beats that match no refined peak by device ms refuse the night — a partial match means the identity broke, so no mixture is scored'
  );
  const holedRec = { ...mkRec(null), tMsAt: (i) => (i === 2 ? NaN : 1000000 + i * 10) };
  const holed = referenceBeatTimes(
    holedRec,
    { t0Ms: 1000000, nn: Array.from({ length: 200 }, () => 1000), tt: Array.from({ length: 200 }, (_, i) => i * 0.01), refIdx: Array.from({ length: 200 }, (_, i) => i) },
    'corrected'
  );
  ok(holed.ms.length === 199 && holed.dropped === 1 && holed.matched === 199, '§∅ · one unplaceable beat in 200 is dropped and COUNTED, never placed at t0');
  const holedMany = referenceBeatTimes(holedRec, rBeats, 'corrected');
  ok(holedMany.ms === null && /beat-clock identity/.test(holedMany.reason), 'one unplaceable beat in three is past the 99 % floor, so that night refuses instead of scoring two thirds of a reference');
  /* DECOY · the key must separate the matched pair from the mixed one. A device-axis reference under
     --axis host is exactly the row the paired comparison must not accept as a corrected-axis row. */
  ok(
    ledgerKey('2026-09-26', 'host', 'corrected') !== ledgerKey('2026-09-26', 'host', 'device') &&
      ledgerKey('2026-09-26', 'host') === ledgerKey('2026-09-26', 'host', 'device') &&
      ledgerKey('2026-09-26', 'wall', 'corrected') !== ledgerKey('2026-09-26', 'host', 'corrected'),
    'the ledger key separates the reference axes too, and a legacy row with no referenceAxis reads as device — the only axis the reference ever had'
  );
  const vref = verdictObject(pool(syntheticRows(3, 0)), syntheticRows(3, 0), { axis: 'host', referenceAxis: 'corrected', at: '2026-10-20T00:00:00Z' });
  ok(vref.referenceAxis === 'corrected' && /axis host · reference axis corrected/.test(vref.reason || ''), 'the verdict carries the reference axis and every non-PASS reason names BOTH axes');
  ok(
    verdictObject(pool(syntheticRows(3, 0)), syntheticRows(3, 0), { at: '2026-10-20T00:00:00Z' }).referenceAxis === 'device',
    'a verdict written with no reference axis reads as device, so a legacy verdict file is not relabelled'
  );
  // 7 · the solid stratum, read-only from each night's own verdict; a typo never reads as "no solid nights"
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tchref-solid-'));
  const plant = (n, o) => {
    fs.mkdirSync(path.join(tmp, n));
    if (o) fs.writeFileSync(path.join(tmp, n, 'SOLID-VERDICT.json'), JSON.stringify(o));
  };
  plant('2026-09-01', { gate: SOLID_GATE, status: 'PASS' });
  plant('2026-09-02', { gate: SOLID_GATE, status: 'UNKNOWN' });
  plant('2026-09-03', null);
  plant('2026-09-04', { gate: 'solid-night-draft', status: 'PASS' });
  const sd = solidFromDir(tmp, ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04']);
  ok(
    sd.nights.join(',') === '2026-09-01' && sd.notPass.length === 1 && sd.absent.length === 1 && sd.unreadable.length === 1,
    'solid = PASS under gate ' + SOLID_GATE + '; a non-PASS, an absent file and a foreign gate each stay OUT and are counted separately'
  );
  /* ∅ A CORRUPT VERDICT FILE IS NOT AN ABSENT ONE. A half-written `SOLID-VERDICT.json` used to land
     in `absent`, which reads as "the box wrote no verdict for this night" and hides a night a reader
     could repair. ENOENT is the one absence; every other read or parse error is unreadable. */
  fs.mkdirSync(path.join(tmp, '2026-09-05'));
  fs.writeFileSync(path.join(tmp, '2026-09-05', 'SOLID-VERDICT.json'), '{"gate":"solid-nig');
  /* AND THE READ HALF IS A SEPARATE PATH FROM THE PARSE HALF. A name that is there but yields no
     bytes — a directory in the file's place — reaches the read, not the parse. Only ENOENT answers
     "the box wrote no verdict for this night". */
  fs.mkdirSync(path.join(tmp, '2026-09-06'));
  fs.mkdirSync(path.join(tmp, '2026-09-06', 'SOLID-VERDICT.json'));
  const sdD = solidFromDir(tmp, ['2026-09-03', '2026-09-06']);
  ok(sdD.absent.join(',') === '2026-09-03' && sdD.unreadable.join(',') === '2026-09-06', 'a name the read cannot turn into bytes counts as unreadable, so only an absent file lands in `absent`');
  const sdT = solidFromDir(tmp, ['2026-09-03', '2026-09-05']);
  ok(sdT.absent.join(',') === '2026-09-03' && sdT.unreadable.join(',') === '2026-09-05', 'a truncated SOLID-VERDICT.json counts as unreadable, and only a file that is not there counts as absent');
  const lf = path.join(tmp, 'list.txt');
  fs.writeFileSync(lf, '# 2026-08-31 was excluded\n2026-09-01\n2026-09-02\n');
  ok(parseSolidSpec(lf, {}).nights.join(',') === '2026-09-01,2026-09-02', 'a --solid FILE reads one night per line, and a # comment contributes none of its dates');
  ok(parseSolidSpec('2026-09-02, 2026-09-01', {}).nights.join(',') === '2026-09-01,2026-09-02', 'a --solid comma list parses and sorts');
  const typo = parseSolidSpec('2026-9-1', {});
  ok(typo.parsed === false && !typo.nights.length && /no YYYY-MM-DD/.test(typo.reason), 'a malformed --solid spec FAILS CLOSED with a reason, never as an empty stratum');
  ok(parseSolidSpec('auto', {}).parsed === false && /needs --dir/.test(parseSolidSpec('auto', {}).reason), '--solid auto without --dir names what it lacks');
  fs.rmSync(tmp, { recursive: true, force: true });
  /* THE ROW NAMES ITS CANDIDATE COUNT. Each input takes the LARGEST match of its regex, so a night
     holding two exports of one stream feeds the biggest one to the measurement and the row said
     nothing about the choice. The refusal path carries the counts too, because an input with zero
     candidates is the refusal's own explanation. */
  const candTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tch-cand-'));
  fs.writeFileSync(path.join(candTmp, 'O2Ring_AAAA_SPO2.csv'), 'a'.repeat(10));
  fs.writeFileSync(path.join(candTmp, 'O2Ring_BBBB_SPO2.csv'), 'b'.repeat(400));
  const cand = scoreNightDir({}, candTmp);
  ok(
    cand.ok === false && (cand.inputCandidates || {}).spo2 === 2 && (cand.inputCandidates || {}).ecg === 0 && /missing ecg/.test(cand.reason),
    'the row says how many files each input regex matched, so a reader tells a sole export from one picked out of two'
  );
  fs.rmSync(candTmp, { recursive: true, force: true });
  /* A `--night` TYPO IS A USAGE ERROR. It used to yield an empty population and UNDERPOWERED at exit
     0, so a caller read a mis-typed name as a corpus with too few nights. */
  ok(
    unknownNightNames(['2026-09-01'], ['2026-09-01']).length === 0 && unknownNightNames(['2026-09-01'], ['2026-9-1']).join(',') === '2026-9-1',
    'a --night name the opening snapshot does not hold is reported, and a name it holds is not'
  );
  // 8 · three populations, one verdict each, each carrying ITS OWN date range
  const dates = Array.from({ length: 40 }, (_, i) => '2026-09-' + String(i + 1).padStart(2, '0'));
  const dated = syntheticRows(40, 0.4).map((r, i) => ({ ...r, night: dates[i] }));
  const sol = { nights: [dates[0], dates[5], dates[39], '2026-12-31'], parsed: true, reason: null };
  const pops = selectPopulations(dated, sol);
  ok(pops.length === 3 && pops.map((p) => p.name).join(',') === 'all,rolling30,solid', 'three populations: all · rolling30 · solid');
  ok(pops[1].rows.length === ROLLING_N && pops[1].rows[0].night === dates[10] && pops[1].rows[ROLLING_N - 1].night === dates[39], 'rolling30 takes the LAST 30 by date, not the first 30');
  ok(pops[2].rows.length === 3 && pops[2].listed === 4, 'a listed solid night this run holds no row for is not in the population, and `listed` says how many the list named');
  const pv = pops.map((p) =>
    verdictObject(pool(p.rows), p.rows, { roots: ['<synthetic>'], commit: null, axis: 'wall', gate: p.gate, population: p.name, listed: p.listed, notRun: p.notRun, at: '2026-10-18T00:00:00Z' })
  );
  ok(
    pv.every((v) => V.validate(v).ok),
    'every population verdict validates: ' + pv.map((v) => V.validate(v).errors.join(' | ')).join(' // ')
  );
  ok(pv[0].population.first === dates[0] && pv[0].population.last === dates[39] && pv[1].population.first === dates[10], 'each verdict carries the date range of ITS OWN population');
  ok(
    pv[0].gate === 'tch-firmware-reference' && pv[1].gate === 'tch-firmware-reference:rolling30' && pv[2].gate === 'tch-firmware-reference:solid',
    'the headline keeps the gate name existing readers quote; the trend and the stratum name themselves'
  );
  ok(
    pv[2].status === 'UNDERPOWERED' && pv.every((v) => v.axis === 'wall' && (v.status === 'PASS' || /axis wall/.test(v.reason || ''))),
    'the axis rides every verdict and every non-PASS reason names it — a σ is not comparable across axes'
  );
  const noSolid = selectPopulations(dated, parseSolidSpec(null, {}))[2];
  const nv = verdictObject(pool(noSolid.rows), noSolid.rows, { roots: ['<synthetic>'], commit: null, gate: noSolid.gate, population: 'solid', notRun: noSolid.notRun, at: '2026-10-18T00:00:00Z' });
  ok(nv.status === 'NOT_RUN' && nv.result === null && V.validate(nv).ok, 'no --solid list ⇒ the solid verdict reads NOT_RUN with result null — never a PASS, a FAIL or an UNDERPOWERED over nothing');
  /* ── the population a run measures is one continuous set ───────────────────────────────────────
     Residue `2026-10-20-a-daily-corpus-resync-moves-the-population-mid-measurement`: the daily
     re-sync preserves mtimes, so a night arriving mid-run moves ctime alone and two legs 60 s apart
     read 93 night directories and 97. The arrival and departure arithmetic is proven in
     `tools/corpus-scope.mjs --selftest` over real temp directories, including the leg that shows the
     root's own mtime does not move. What is proven HERE is the wiring: that this tool reaches the
     primitive, reports the real night set, and takes its two snapshots around the scoring loop
     rather than beside each other. ⚠️ No leg drives an end-to-end SHORTFALL, because an arrival
     cannot be timed into another process's run without blocking that process on a FIFO, and a gate
     leg that can hang is worse than a named limit. The ordering legs below are what a later edit
     would break. */
  const popTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tch-pop-'));
  try {
    for (const n of ['2026-09-01', '2026-09-02']) fs.mkdirSync(path.join(popTmp, n));
    fs.writeFileSync(path.join(popTmp, 'README.md'), 'not a night\n');
    fs.mkdirSync(path.join(popTmp, '2026-09-0'));
    /* THE CHILD MEASURES THE EMPTY RUN THROUGH A REAL PROCESS (report 414.A3, Shrike 709 S3). These
       nights hold no ECG pair, so the run scores nothing. That is an empty result, not a thin one: it
       reads UNKNOWN and exits 2, so `tepna-tchref-nightly` keeps the previous verdict file and says
       why. Before 709 it read UNDERPOWERED at exit 0, and the unit read 0 as success. A thin stratum
       that scored nights still keeps 0 (the `populationExit` legs above). The `try` stays, so a
       non-zero code reads as a number here rather than letting `execFileSync` throw the run away. */
    let out = null,
      code = 0;
    try {
      out = execFileSync(process.execPath, [path.join(HERE, 'tch-firmware-reference.mjs'), '--dir', popTmp, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      out = e.stdout;
      code = e.status;
    }
    ok(code === 2, 'END TO END · a root whose nights score nothing exits 2, never the 0 of a thin stratum — code ' + code);
    const child = JSON.parse(String(out).slice(String(out).indexOf('{')));
    ok(child.status === 'UNKNOWN' && /every night refused/.test(child.reason || ''), 'END TO END · …and the object on stdout reads UNKNOWN and names the refusals');
    const ps = child.detail.populationStability;
    ok(ps && ps.gate === 'corpus-population' && V.validate(ps).ok, 'a run carries a validating `corpus-population` verdict beside its own');
    ok(ps.status === 'PASS' && ps.reason === null, 'a root that does not move during the run reads PASS with no reason');
    ok(ps.population.checked === 2 && ps.population.eligible === 2 && ps.population.excluded === 0, 'the figure is the real night count, and nothing is excluded from a set that did not move');
    /* `populationVerdict` publishes the root with the home directory written as `~`, so compare the
       same form. A raw compare red whenever TMPDIR sits under $HOME, which is the fleet's own
       workaround for the rig's /tmp quota. */
    ok(ps.result.n === 2 && ps.result.digest && ps.result.root === popTmp.split(os.homedir()).join('~'), 'the verdict names the root it enumerated and digests the set, so two runs are comparable');
    ok(ps.producedBy.commit !== null, 'the commit is read before the verdict is built, never left null in a checkout');
  } finally {
    fs.rmSync(popTmp, { recursive: true, force: true });
  }
  /* ⚠️ Every anchor below is ASSEMBLED FROM FRAGMENTS. Written as a literal, each one's first
     occurrence in this file is the leg's own text, which sits above `main` — so `indexOf` would
     compare two selftest-internal positions and the ordering would read as satisfied whatever
     `main` does. That is §👥.4's `pgrep -f` self-match two layers down, and it scored one of these
     three legs green before the fragments went in. */
  const src = fs.readFileSync(path.join(HERE, 'tch-firmware-reference.mjs'), 'utf8');
  const at = (...frag) => src.indexOf(frag.join(''));
  const iOpen = at('const popBe', 'fore = snapshotNights(dir)');
  /* The anchor moved with the code it describes: the scored list is now DERIVED from the opening
     snapshot, so the thing to pin is that derivation and not a second night regex. */
  const iEnum = at('const nights = popBe', 'fore.nights.filter(');
  const iRows = at('let rows = [...seen', '.values()]');
  const iClose = at('const popAf', 'ter = snapshotNights(dir)');
  const iCut = at('intersectSnapshots(popBefore,', ' popAfter)');
  const iSelect = at('parseSolidSpec(solid', 'Spec');
  ok(
    [iOpen, iEnum, iRows, iClose, iCut, iSelect].every((n) => n > 0),
    'ANTI-VACUITY · every ordering anchor is found, so no leg below passes on a pair of −1s'
  );
  ok(iOpen < iEnum, 'ORDERING · the opening snapshot is taken before the nights are enumerated');
  /* The typo guard rides the SAME snapshot the figures describe, and it answers before any night is
     scored. Assembled from fragments for the reason the block above states. */
  /* THE SCORED ROW CARRIES THE CANDIDATE COUNTS TOO, and no leg above can reach that return: the
     scored path needs a realm and a real night. So this one is PINNED IN THE SOURCE, assembled from
     fragments for the reason the block above states. A plant that drops the field from the scored
     row reds here and nowhere else. */
  const iCand = at('      inputCan', 'didates,\n      ...s\n    };');
  ok(iCand > 0, 'PINNED · the scored row publishes `inputCandidates`, which only a real night exercises');
  const iTypo = at('const unknownNames = unknown', 'NightNames(popBefore.nights, only)');
  ok(iTypo > iOpen && iTypo < iEnum && /return 2;/.test(src.slice(iTypo, iTypo + 340)), 'ORDERING · a --night name the root does not hold returns 2, before any night is enumerated');
  ok(at('fs\n    .readdir', 'Sync(dir)') < 0, 'ONE WALK · the scored nights come out of the snapshot, so no second enumeration of the root can disagree with the verdict');
  ok(iClose > iRows, 'ORDERING · the closing snapshot is taken after the scoring loop, not beside the opening one');
  ok(iCut < iSelect, 'ORDERING · the intersection narrows the rows before any population is selected from them');
  /* ══ THE REALM CARRIES THE WHOLE WORKER SPINE — MEASURED, NOT LISTED ═══════════════════════════
     `sensor-trio-worker.js` ppgHrMapReal calls `ConsensusDissent.signsOf` UNGUARDED inside a
     try/catch that writes `self.__ppgErr` and returns null. One missing file in the realm's load list
     therefore nulls the Verity corner on EVERY night, and each night reads "a corner produced no HR
     map", which is a sentence about the recording. Measured 2026-11-06 over the box captures root
     before the fix: checked 0 of 114 eligible, medians null, while the published 2026-10-18 record
     scored 54 of 94.

     A LIST OF EXPECTED NAMES WOULD DRIFT FROM THE WORKER. This leg runs the corner over a synthetic
     3-LED pulse and reads the error the worker recorded itself, so the next shared-module addition
     reds here carrying its own ReferenceError. */
  {
    const SFS = 135,
      SSECS = 90,
      SHZ = 1.1;
    const rows = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
    for (let i = 0; i < SFS * SSECS; i++) {
      const t = i / SFS;
      const iso = new Date(Date.UTC(2026, 8, 28, 21, 0, 0) + Math.round(t * 1000)).toISOString().replace('Z', '');
      const beat = Math.sin(2 * Math.PI * SHZ * t) + 0.3 * Math.sin(4 * Math.PI * SHZ * t);
      const v = (g) => Math.round(-300000 + g * 4000 * beat);
      rows.push(iso + ';' + (843960926087160899n + BigInt(Math.round(t * 1e9))).toString() + ';' + v(1) + ';' + v(0.9) + ';' + v(1.1) + ';-614694');
    }
    const rctx = loadRealm('host', REF_AXIS_DEFAULT);
    rctx.__synthPPG = rows.join('\n');
    const synthMap = vm.runInContext('ppgHrMapReal(__synthPPG)', rctx);
    const synthErr = rctx.__ppgErr;
    ok(synthErr == null, 'the worker records NO error building a Verity HR map in this realm — a missing module reads here as its own throw: ' + (synthErr ? String(synthErr).slice(0, 120) : 'none'));
    ok(!!synthMap, 'the Verity corner produces an HR map over a synthetic 3-LED pulse, so this realm carries every module ppgHrMapReal dereferences');
    ok(vm.runInContext('typeof ConsensusDissent', rctx) !== 'undefined', 'the realm defines ConsensusDissent by name — the module whose absence nulled the Verity corner on every night in the corpus');
    ok(vm.runInContext('typeof NoSuchModuleInThisRealm', rctx) === 'undefined', 'CONTROL · a name no file defines reads undefined in the same realm, so the leg above is not vacuous');
  }

  /* EVERY ROW THE SCORER RETURNS NAMES ITS REFERENCE AXIS, or it reads `device` under
     `REF_AXIS_DEFAULT`. `main` filters the row set on that field, so a corrected-axis run DROPS an
     axisless row from its OWN population, and a `--ledger` files a corrected-axis measurement under
     the device key that the filter's comment says is never a substitute.

     Measured 2026-11-06 over the box captures root: the no-HR-map path was the one return site here
     that named no axis, and the three nights it refused left the corrected leg reporting 71 scored
     of 111 eligible where both device legs read 71 of 114. `corpus-population` read PASS with one
     digest over all three runs, and `checked + excluded = eligible` held inside each verdict, so
     nothing in the output said a night had left the population. */
  {
    const selfSrc = fs.readFileSync(path.join(HERE, 'tch-firmware-reference.mjs'), 'utf8');
    /* THE ANCHORS ARE SPLIT LITERALS ON PURPOSE. Written whole, each one occurs in this leg's own
       source AHEAD of the declaration it means to find, so the slice started here and swallowed the
       plants below — the scan then named a planted row as a real defect. */
    const i0 = selfSrc.indexOf('export function ' + 'scoreNightDir(ctx, dir)');
    const i1 = selfSrc.indexOf('\nasync function ' + 'main(argv)', i0 + 1);
    const scorer = i0 >= 0 && i1 > i0 ? selfSrc.slice(i0, i1) : '';
    ok(scorer.length > 2000, 'ANTI-VACUITY · the scorer source is located, ' + scorer.length + ' chars between its own two anchors — a leg over an empty slice examines nothing');
    const rets = scorer.match(/return \{[^}]*\bnight\b[^}]*\}/g) || [];
    ok(rets.length >= 4, 'ANTI-VACUITY · the scan reads ' + rets.length + ' row-shaped return site(s) in the scorer, refusals and the scored row together');
    const axisless = rets.filter((r) => !/referenceAxis/.test(r));
    ok(axisless.length === 0, 'every row the scorer returns names its reference axis — axisless: ' + (axisless.map((r) => r.slice(0, 70)).join(' | ') || 'none'));
    const planted = ["return { night, axis, ok: false, reason: 'x' }", 'return { night, axis, referenceAxis: refAxis, ok: true }'];
    const caught = planted.filter((r) => (r.match(/return \{[^}]*\bnight\b[^}]*\}/) || [''])[0] && !/referenceAxis/.test(r));
    ok(caught.length === 1 && caught[0] === planted[0], 'CONTROL · the same scan over a PLANTED pair names the axisless row and only that one, so the leg above can fail');
  }

  /* ══ THE EXIT CODE (report 414.A3) ═══════════════════════════════════════════════════════════ */
  const vStat = (st) => ({ status: st });
  const EST = { status: 'PASS' };
  ok(populationExit([vStat('PASS')], EST) === 0, 'a PASS over an established population exits 0');
  ok(populationExit([vStat('FAIL')], EST) === 1, 'a measured FAIL exits 1, never the 0 it used to leave');
  ok(populationExit([vStat('PASS'), vStat('FAIL'), vStat('PASS')], EST) === 1, 'one FAIL among passes reaches the caller, because the worst code wins');
  ok(populationExit([vStat('UNDERPOWERED')], EST) === 0, 'UNDERPOWERED keeps 0, which the shared map calls the expected state of a thin stratum');
  ok(populationExit([vStat('UNKNOWN')], EST) === 0, 'UNKNOWN keeps 0 by the tolerance declared here, as the sibling record declares it');
  ok(populationExit([vStat('NOT_RUN')], EST) === 0, 'the empty NOT_RUN of the solid stratum keeps 0, because an empty set is not a refusal');
  ok(populationExit([], EST) === 2, 'a run that published no verdict at all exits 2');
  ok(populationExit([vStat('GREEN')], EST) === 2, 'a status outside the enum exits 2, and never 0');
  ok(populationExit([vStat('PASS')], { status: 'NOT_RUN' }) === 2, 'a PASS over a population the run could not establish exits 2');
  ok(populationExit([vStat('PASS')], { status: 'UNKNOWN' }) === 2, 'an UNKNOWN population stability earns the same 2');
  ok(populationExit([vStat('FAIL')], { status: 'NOT_RUN' }) === 1, 'a FAIL outranks the unestablished population, as the shared map requires');
  ok(populationExit([vStat('PASS')], { status: 'SHORTFALL' }) === 0, 'a SHORTFALL population narrowed the rows and established them, so 0 stands');
  ok(populationExit([vStat('PASS')], null) === 0, 'a caller with no stability object at all reads the verdicts alone');
  // Shrike 709 S3 · every night refused: UNKNOWN with the reasons, and exit 2, never UNDERPOWERED at 0
  const refusedRows = [
    { night: '2026-01-01', ok: false, reason: 'missing ECG' },
    { night: '2026-01-02', ok: false, reason: 'missing ECG' }
  ];
  const vEmpty = verdictObject(pool(refusedRows), refusedRows, { roots: ['<synthetic>'], commit: null, at: '2026-10-18T00:00:00Z' });
  ok(
    vEmpty.status === 'UNKNOWN' && /0 of 2 eligible/.test(vEmpty.reason) && /2× missing ECG/.test(vEmpty.reason) && V.validate(vEmpty).ok,
    '709 S3 · a run whose every night refused reads UNKNOWN and names the refusals'
  );
  ok(populationExit([vEmpty], EST) === 2, '709 S3 · a population that held nights and scored none exits 2');
  ok(populationExit([{ status: 'UNDERPOWERED', population: { checked: 3, eligible: 5 } }], EST) === 0, '709 S3 · a thin population that scored nights keeps 0');
  // Shrike 709 S1 · the timebase rides the verdict
  ok(
    !referenceTimebase('host', 'device').shared && referenceTimebase('wall', 'device').shared && referenceTimebase('host', 'corrected').shared,
    '709 S1 · only host corners against a device-counter reference differ in clock'
  );
  ok(
    vEmpty.referenceTimebase && vEmpty.referenceTimebase.shared === false && /host-corrected axis/.test(vEmpty.reason),
    '709 S1 · the default verdict says the two clocks differ, in a field and in the reason'
  );
  /* PINNED IN THE SOURCE: no leg can reach `main`'s own return, because the scored path needs a realm
     and a real night. A plant that restores `return 0;` there reds here and nowhere else. */
  ok(at('  return populationExit(verdicts', ', popStability);\n}') > 0, 'PINNED · `main` returns every published population through `populationExit`');
  ok(at('  return 0;\n}\n\nif (isCliEntry', '') < 0, 'PINNED · no `return 0` ends `main` any more');
  ok(at("import { exitForAll } from './verdict-exit", ".mjs';") > 0, 'PINNED · the code map arrives from the shared module, never a local ternary');
  ok(
    at('  const absentNights = only.filter', '((n) => !popBefore.nights.includes(n));') > 0,
    'PINNED · a `--night` spec is held against the opening snapshot, the population every figure reports over'
  );

  console.log(fails.length ? `SELFTEST FAIL (${fails.length}/${ran})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length ? 1 : 0;
}

/* ── corpus side: the page's own worker functions in a headless realm ─────────────────────────── */
/* EXPORTED because a second realm list is how the Verity corner goes null. The load list above is
   the one place that tracks what `sensor-trio-worker.js` dereferences, and `consensus-dissent.js`
   proved the cost of a copy that fell one module behind it: every night threw, the catch swallowed
   the throw, and 114 nights read as a corpus with no Verity data. `tools/stitch-31d-run.mjs` reads
   the same realm rather than carrying its own list. */
export function loadRealm(axis, refAxis) {
  const DexBuild = req(path.join(ROOT, 'tools', 'build-core.js'));
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Math,
    JSON,
    Date,
    Map,
    Set,
    Uint8Array,
    Int16Array,
    Int32Array,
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
    Proxy,
    Symbol,
    Error,
    RegExp,
    BigInt
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = () => {};
  ctx.postMessage = () => {};
  /* 🔴 `consensus-dissent.js` IS PART OF THE SPINE THIS WORKER NEEDS. `sensor-trio-worker.js`
     ppgHrMapReal calls `ConsensusDissent.signsOf` UNGUARDED, inside a try/catch that writes
     `self.__ppgErr` and returns null. With the module absent every night threw a ReferenceError, the
     catch swallowed it, the Verity corner read null and the night was refused as "a corner produced no
     HR map" — measured 2026-11-06 over the box captures root: checked 0 of 114 eligible, medians null,
     while the published 2026-10-18 record scored 54. §👥.3's silent disablement, one realm list behind
     a shared-module addition. The sibling realms in `beat-correspondence.mjs`,
     `pat-literature-spec.mjs` and `pat-matchrate-strict.mjs` already load it. */
  for (const f of [
    'clock.js',
    'kernel-constants.js',
    'metric-registry.js',
    'analysis-stats.js',
    'ecgdex-dsp.js',
    'ppgdex-dsp.js',
    'consensus-dissent.js',
    'trio-reference.js',
    'sensor-trio-worker.js'
  ])
    vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(ROOT, f), 'utf8')), ctx, { filename: f });
  /* The realm carries `clock.js`, so every parser below disciplines its own axis unless this says
     otherwise. The patch also RECORDS each call, which is how a night reports whether the device had a
     second clock at all. */
  const patched = axisPatch(ctx, axis || 'host');
  if (!patched.patched) throw new Error('axis ' + (axis || 'host') + ' not installed: ' + patched.reason);
  const rA = refAxis || REF_AXIS_DEFAULT;
  if (REFERENCE_AXES.indexOf(rA) < 0) throw new Error('unknown reference axis "' + rA + '" — one of ' + REFERENCE_AXES.join('|'));
  ctx.__refAxis = rA;
  return ctx;
}
/* THE INPUT FOLLOWS SIZE, AND NOW THE ROW SAYS HOW MANY FILES IT PASSED OVER. A night directory can
   hold two `_ECG.txt` exports — a restart, a re-export, a concatenated dump — and the biggest one
   then feeds both the reference and the H10 corner. The pick itself stays, because the brief puts the
   choice out of scope. What changes is that the row names the candidate count, so a reader of the
   artifact can tell a sole file from one picked out of three. */
function largest(dir, re) {
  const c = fs.readdirSync(dir).filter((f) => re.test(f));
  const pick = c.length ? path.join(dir, c.sort((a, b) => fs.statSync(path.join(dir, b)).size - fs.statSync(path.join(dir, a)).size)[0]) : null;
  return { path: pick, candidates: c.length };
}
export function scoreNightDir(ctx, dir) {
  const E = ctx.ECGDSP,
    fn = (n) => vm.runInContext(n, ctx),
    night = path.basename(dir),
    axis = ctx.__axis || 'host',
    refAxis = ctx.__refAxis || REF_AXIS_DEFAULT,
    tag = (t) => {
      ctx.__axisTag = t;
    };
  if (Array.isArray(ctx.__axisCalls)) ctx.__axisCalls.length = 0;
  const picks = {
    ecg: largest(dir, /H10.*_ECG\.txt$/),
    rr: largest(dir, /H10.*_RR\.txt$/),
    ppg: largest(dir, /VeritySense.*_PPG\.txt$/),
    ring: largest(dir, /O2Ring.*_PPG\.txt$/),
    spo2: largest(dir, /_SPO2\.csv$/)
  };
  const f = {},
    inputCandidates = {};
  for (const k of Object.keys(picks)) {
    f[k] = picks[k].path;
    inputCandidates[k] = picks[k].candidates;
  }
  const missing = ['ecg', 'rr', 'ppg'].filter((k) => !f[k]).concat(f.ring || f.spo2 ? [] : ['ring']);
  if (missing.length) return { night, axis, referenceAxis: refAxis, ok: false, inputCandidates, reason: 'missing ' + missing.join(', ') };
  try {
    const ecgTxt = fs.readFileSync(f.ecg, 'utf8');
    const ecgRuns = runsOf(f.ecg, 'ECG');
    tag('reference·h10');
    const rec = ecgRuns ? E.parseECG(ecgTxt, { runsText: ecgRuns }) : E.parseECG(ecgTxt),
      dev = E.parseDeviceRR(fs.readFileSync(f.rr, 'utf8')),
      r = E.analyze(rec, null);
    const B = buildReference(rec, r, dev, refAxis);
    if (B.reason) return { night, axis, referenceAxis: refAxis, ok: false, reason: B.reason };
    const ref = B.ref,
      selfNN = ref.nn,
      cp = B.cp,
      REF = B.REF;
    /* ⚠️ THE REFERENCE AND THE H10 CORNER DO NOT SHARE AN AXIS (read 2026-10-18, Osprey; left
       standing on purpose). `analyze` builds `r.tt` from `rec.devMsAt` — the RAW device counter,
       with no `correctionAt` (`ecgdex-dsp.js:2824-2831`) — while the H10 corner's HR series below
       rides `rec.tMsAt`, which adds the correction (`ecgdex-dsp.js:5610`). Under `--axis host` the
       two therefore diverge across a night by the host discipline's own correction, and the H10's
       apparent error against a reference derived from its own beats carries that divergence; under
       `--axis wall` both collapse onto the device counter and agree. Moving the reference onto
       `tMsAt` changes the estimator's inputs, which the brief puts out of scope (§7), so this stays
       a named defect rather than a silent repair. */
    const unwrap = (x) => (x && x.hr ? x.hr : x);
    tag('h10');
    const H = unwrap(fn('ecgHrMap')(ecgTxt));
    tag('verity');
    const V = unwrap(fn('ppgHrMapReal')(fs.readFileSync(f.ppg, 'utf8')));
    const vErr = ctx.__ppgErr || null;
    tag('o2');
    let O = null,
      o2Source = null;
    if (f.ring) {
      const t = fs.readFileSync(f.ring, 'utf8');
      O = fn('o2MarkerHrMap')(t);
      if (O) o2Source = 'ring·156-markers';
      else {
        O = unwrap(fn('ppgHrMapReal')(t));
        if (O) o2Source = 'ring·PPGDSP';
      }
    }
    if (!O && f.spo2) {
      O = fn('o2PulseMap')(fs.readFileSync(f.spo2, 'utf8'));
      if (O) o2Source = 'ring·SpO2-csv';
    }
    if (!H || !V || !O) {
      /* NAME THE THROW. A bare "a corner produced no HR map" reported a ReferenceError in this
         realm's own load list as a fact about the recording, and 114 nights of it read as a corpus
         with no Verity data. The worker records each failure in `__ecgErr` / `__ppgErr`; a refusal
         that does not quote them says nothing a reader can act on. */
      const why = [
        !H ? 'H10' + (ctx.__ecgErr ? ': ' + String(ctx.__ecgErr).slice(0, 90) : '') : null,
        !V ? 'Verity' + (vErr ? ': ' + String(vErr).slice(0, 90) : '') : null,
        !O ? 'O2Ring' : null
      ].filter(Boolean);
      return { night, axis, referenceAxis: refAxis, ok: false, reason: 'a corner produced no HR map (' + why.join(' · ') + ')' };
    }
    const s = scoreSeries(REF, H, V, O);
    return {
      night,
      axis,
      referenceAxis: refAxis,
      o2Source,
      reference: { consecutivePairs: cp.consecutive, agreeing: cp.pairs.length, seconds: REF.size, beats: selfNN.length, axisApplied: ref.applied, unplaceable: ref.dropped },
      hostAxis: axisSummary(ctx.__axisCalls),
      inputCandidates,
      ...s
    };
  } catch (e) {
    return { night, axis, referenceAxis: refAxis, ok: false, reason: String((e && e.message) || e).slice(0, 160) };
  }
}

/* THE EXIT CODE CARRIES THE VERDICT (report 414.A3). `main` used to end `return 0`, so a measured
   FAIL left the same code as a PASS. The usage guard returned 2, so the tool separated "misused"
   from "ran" and never "ran and failed".

   ONE SHARED MAP, NEVER A SIXTH HAND-ROLLED TERNARY. `tools/verdict-exit.mjs` exists because the
   same audit read five tools each inventing its own status-to-code ternary, and three of the five
   disagreed about SHORTFALL. The sibling `tools/tch-reference-record.mjs` reads this file's own
   constants and already exits through `exitForAll`, so this tool takes that map and that shape of
   declaration rather than a local answer.

   THE TOLERANCE IS A DECLARATION, in one named place a selftest holds. UNKNOWN keeps 0 here, as it
   does in the sibling: the figures exist, the population behind them is the only thing the run could
   not verify, and the nightly unit must still publish the object. The shared map keeps UNDERPOWERED
   and NOT_RUN at 0 by its own measurement, and report 408 names UNDERPOWERED the expected state of
   the solid stratum.

   THE EXIT COVERS EVERY PUBLISHED POPULATION, never the headline alone. `exitForAll` takes the worst
   code, so one FAIL among four PASSes reaches a caller that reads nothing else.

   A POPULATION THE RUN COULD NOT ESTABLISH CANNOT CARRY A PASS. When the closing snapshot fails to
   read the root, `populationVerdict` reads NOT_RUN or UNKNOWN, and every figure then describes a set
   the run never verified (report 414.A3, second finding). That earns 2, so `tepna-tchref-nightly`
   keeps the previous verdict file and says why. A FAIL outranks it, as the shared map requires. */
export function populationExit(verdicts, popStability) {
  const code = exitForAll(verdicts, { tolerate: ['UNKNOWN'] });
  if (code === 1) return 1;
  /* A POPULATION THAT HELD NIGHTS AND SCORED NONE MEASURED NOTHING (Shrike 709 S3). The UNKNOWN
     tolerance covers figures over an unverified population, and here no figure exists. A NOT_RUN
     stratum examined nothing by declaration, so it keeps its 0. */
  if ((verdicts || []).some((v) => v && v.status !== 'NOT_RUN' && v.population && v.population.checked === 0 && v.population.eligible > 0)) return 2;
  const st = popStability && popStability.status;
  if (st === 'NOT_RUN' || st === 'UNKNOWN') return 2;
  return code;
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
  const dir = arg('--dir');
  const axis = arg('--axis') || 'host';
  const refAxis = arg('--reference-axis') || REF_AXIS_DEFAULT;
  if (!dir || !fs.existsSync(dir) || AXES.indexOf(axis) < 0 || REFERENCE_AXES.indexOf(refAxis) < 0) {
    console.error(
      'usage: node tools/tch-firmware-reference.mjs --selftest | --verdict-sample | --dir <captures root> [--axis host|wall] [--reference-axis device|corrected] [--solid auto|<file|list>] [--night YYYY-MM-DD]… [--ledger f.jsonl] [--json]'
    );
    if (AXES.indexOf(axis) < 0) console.error('  --axis must be one of ' + AXES.join('|') + ', got ' + JSON.stringify(axis));
    if (REFERENCE_AXES.indexOf(refAxis) < 0) console.error('  --reference-axis must be one of ' + REFERENCE_AXES.join('|') + ', got ' + JSON.stringify(refAxis));
    return 2;
  }
  /* THE OPENING POPULATION, taken before anything is scored. A daily job re-syncs this root with
     mtimes preserved, so a night can arrive mid-run and no timestamp on the root shows it (residue
     `2026-10-20-a-daily-corpus-resync-moves-the-population-mid-measurement`: two legs 60 s apart
     read 93 night directories and 97). The closing snapshot is taken after the scoring loop and the
     figure is reported over the INTERSECTION, so every population below describes one continuous
     set rather than whichever set the enumeration happened to catch. */
  const popBefore = snapshotNights(dir);
  const only = argv.flatMap((a, i) => (a === '--night' && argv[i + 1] ? [argv[i + 1]] : []));
  /* A `--night` SPEC THAT NAMES NO NIGHT IS A MISUSE (report 414.A3, third finding). It used to
     filter the list to nothing, score nothing, and publish UNDERPOWERED at a PASS's exit code. A
     `--solid` spec that resolves to nothing already returns 2 below, so the two specs answer alike
     now. The opening snapshot is the population every figure is reported over, so it is the right
     list to hold the spec against. */
  const absentNights = only.filter((n) => !popBefore.nights.includes(n));
  if (absentNights.length) {
    console.error('--night: no such night under the root — ' + absentNights.join(', '));
    return 2;
  }
  /* A `--night` SPEC THAT NAMES NO DIRECTORY IS A USAGE ERROR, never a thin population. A typo used
     to yield zero rows and UNDERPOWERED at exit 0, so a caller read a mis-typed name as a corpus
     with too few nights. The `--solid` spec already returns 2 on the same mistake, and the two
     specs now answer a typo the same way. The names come from the opening snapshot, so this check
     reads the one population every figure below describes. */
  const unknownNames = unknownNightNames(popBefore.nights, only);
  if (unknownNames.length) {
    console.error('--night: the captures root holds no directory named ' + unknownNames.join(', '));
    return 2;
  }
  const ledger = arg('--ledger');
  const seen = new Map();
  if (ledger && fs.existsSync(ledger))
    for (const l of fs.readFileSync(ledger, 'utf8').split('\n'))
      if (l.trim()) {
        const r = JSON.parse(l);
        seen.set(ledgerKey(r.night, r.axis, r.referenceAxis), r);
      }
  /* THE SCORED SET IS THE SNAPSHOT, NEVER A THIRD WALK. This used to re-enumerate `dir` here, so
     the verdict below described one walk and the loop scored another, and a night arriving between
     the two was scored into a figure whose population never saw it. The intersection repaired the
     symptom after the fact; taking the list from `popBefore` removes the second population
     (RESIDUE 2026-10-21-forty-one-corpus-enumerators-report-no-population). */
  const nights = popBefore.nights.filter((n) => !only.length || only.includes(n));
  let ctx = null;
  for (const n of nights) {
    if (seen.has(ledgerKey(n, axis, refAxis))) continue;
    ctx = ctx || loadRealm(axis, refAxis);
    const row = scoreNightDir(ctx, path.join(dir, n));
    seen.set(ledgerKey(n, axis, refAxis), row);
    if (ledger) fs.appendFileSync(ledger, JSON.stringify(row) + '\n');
    console.error(`${n}  axis ${axis}/${refAxis}  ${row.ok ? 'scored ' + row.n + ' s' : 'refused: ' + row.reason}`);
  }
  /* A row from the OTHER axis — EITHER axis — is a different measurement of the same night, never a
     substitute. The reference axis filters here as well as keying the ledger, because a legacy ledger
     holds device-axis rows under both `--axis` values. */
  let rows = [...seen.values()]
    .filter((r) => (r.axis || 'host') === axis && (r.referenceAxis || REF_AXIS_DEFAULT) === refAxis && (!only.length || only.includes(r.night)))
    .sort((a, b) => (a.night < b.night ? -1 : 1));
  let commit = null;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    /* not a checkout → commit null with commitReason */
  }
  const popAfter = snapshotNights(dir);
  const popStability = populationVerdict(popBefore, popAfter, { commit, tool: 'tools/tch-firmware-reference.mjs', evidence: ['tools/tch-firmware-reference.mjs'] });
  /* The intersection narrows the FIGURE. A night that arrived mid-run is not scored into a
     population it was absent from at the start, and one that left is not counted as present. The
     ledger may hold rows for either, which is why the filter is by name against the intersection
     rather than by what `seen` contains. */
  if (popStability.status !== 'PASS') console.error(`population: ${popStability.reason}`);
  /* NOT_RUN is the one movement status that leaves the population UNKNOWN: neither snapshot read the
     root, or the root offered nothing. SHORTFALL still narrows the rows below, which is a measured
     population and not an unverified one. */
  const popUnverified = popStability.status === 'NOT_RUN' ? popStability.reason || 'the movement verdict reports NOT_RUN' : null;
  if (popStability.status === 'SHORTFALL') {
    const keep = new Set(intersectSnapshots(popBefore, popAfter).nights);
    const dropped = rows.filter((r) => !keep.has(r.night)).map((r) => r.night);
    rows = rows.filter((r) => keep.has(r.night));
    if (dropped.length) console.error(`population: ${dropped.length} row(s) left out of every figure: ${dropped.join(', ')}`);
  }
  const solidSpec = arg('--solid');
  const solid = parseSolidSpec(solidSpec, { dir, nights: rows.map((r) => r.night) });
  if (solidSpec && !solid.parsed) {
    console.error('--solid: ' + solid.reason);
    return 2;
  }
  const P = pool(rows);
  const pops = selectPopulations(rows, solid);
  const verdicts = pops.map((p) =>
    verdictObject(pool(p.rows), p.rows, {
      roots: [dir],
      commit,
      axis,
      referenceAxis: refAxis,
      gate: p.gate,
      population: p.name,
      listed: p.listed,
      notRun: p.notRun,
      populationUnverified: popUnverified
    })
  );
  /* The ALL population stays at the top level, byte-shape unchanged for every existing reader
     (`tepna-tchref-nightly.service` writes this object straight to its verdict file); the two new
     populations ride beside it in `verdicts`. */
  const verdict = verdicts[0];
  if (argv.includes('--json'))
    console.log(
      JSON.stringify(
        {
          ...verdict,
          verdicts,
          detail: {
            axis,
            referenceAxis: refAxis,
            solid,
            populationStability: popStability,
            populations: pops.map((p) => ({ name: p.name, label: p.label, nights: p.rows.length, listed: p.listed })),
            pooled: P,
            nights: rows
          }
        },
        null,
        1
      )
    );
  else {
    const f = (x) => (Number.isFinite(x) ? x.toFixed(2) : '—');
    console.log(`HR three-cornered hat vs the two-detector reference — ${P.nights} night(s) scored of ${rows.length} · axis ${axis} · reference axis ${refAxis}`);
    for (const k of KEYS) {
      const M = P.medians[k];
      console.log(
        `  ${k.padEnd(7)} true σ ${f(M.trueSd)} · classic hat ${f(M.classic)} · correlated (LOO ρ) ${f(M.correlated)} · bias ${f(M.bias)} bpm${k === 'h10' ? '   (reported, not judged)' : ''}`
      );
    }
    const validity = validityLine(VALIDITY);
    if (validity) console.log(`  ${validity}`);
    console.log(`  ρ of errors vs reference: HV ${f(P.medians.rho.hv)} · HO ${f(P.medians.rho.ho)} · VO ${f(P.medians.rho.vo)}`);
    console.log(
      `  classic ${P.classic.pass}/${P.classic.total} · correlated ${P.correlated.pass}/${P.correlated.total} (refused ${P.correlated.refused}) within ±${BAND_ABS} bpm or ±${BAND_REL * 100} %`
    );
    for (const v of verdicts)
      console.log(
        `  ${v.population.name.padEnd(9)} ${v.status.padEnd(13)} checked ${v.population.checked}/${v.population.eligible}` +
          (v.population.first ? ` · ${v.population.first} → ${v.population.last}` : '') +
          (v.population.listed == null ? '' : ` · ${v.population.listed} listed`)
      );
    printVerdict(verdict);
  }
  return populationExit(verdicts, popStability);
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c));
