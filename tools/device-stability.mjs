/*
 * tools/device-stability.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * PER-DEVICE TIMING STABILITY, measured against the capture host.
 *
 * This executes the open item in `CROSS-DEVICE-DRIFT-AND-CLOSURE-2026-08-01-BRIEF.md` §5:
 *
 *   "If per-device timing σ is genuinely wanted, get a third MECHANICAL channel — or measure against
 *    the capture host, which is an independent timing path by construction. Two IMUs is one short."
 *
 * The second route is the one taken here, and the reason is that brief's own §2.6. It pointed
 * `integrator-tch.js` at timing and got σ_ECG = 128 ms — which is not the ECG's clock at all. Both
 * ECG-containing pairs carry PULSE ARRIVAL TIME, so a three-cornered hat over beat-derived offsets
 * attributes physiology to a device. TCH's precondition is independent per-device noise, and beat
 * offsets cannot satisfy it because the pulse is common to all three devices by construction.
 *
 * Measuring against the HOST removes that contamination completely: `Phone timestamp` vs
 * `sensor timestamp [ns]` involves no beat, no pulse, no physiology — it is one device's counter
 * against one disciplined clock. Nothing in it can carry a transit delay, which is exactly the
 * property §2.6 found missing and the reason it wanted "a third MECHANICAL channel".
 *
 * ⚠ WHAT THIS DOES *NOT* REMOVE — and the slope is what tells you. The host stamp is written on BLE
 * ARRIVAL, so the phase series carries delivery jitter (an integer number of connection intervals:
 * H10 45 ms, Verity 30 ms) and the host's own scheduler on top of the crystal. That contamination is
 * not a defect to be subtracted, it is a noise TYPE to be identified: delivery jitter is white phase
 * (τ⁻¹ — it averages away), while a crystal wandering is τ⁺¹ᐟ² (it does not). σ_y(τ)'s slope
 * separates them, which a single σ structurally cannot. This is why the answer here is a CURVE and
 * not the one number §5 asked for; see the brief's §Answer.
 *
 * ⚠ NOT A FOURTH ALLAN IMPLEMENTATION (HOSTAXIS-STABILITY §4.3 forbids one). The curve, the slope,
 * its SE and the noise-type naming all come from `DexClock` — the same spine core the bundles inline
 * and the same one pinned against `capture-host/allan.py` by the `detector-stability` parity group.
 * This file contributes the CORPUS WALK and the per-device roll-up, nothing numerical.
 *
 * Usage:
 *   node tools/device-stability.mjs <corpus-dir> [--json out.json] [--every N]
 *   node tools/device-stability.mjs --selftest
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { NIGHT_RE, coverageIdentity, gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--every', '--json'], boolean: ['--selftest', '--verdict-sample'], positional: true };

const require = createRequire(import.meta.url);
const DexClock = require(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'clock.js'));

/* Every 200th row, matching `dual-clock-rate.mjs`. The slope needs SPREAD, not every sample, and an
   8 h 130 Hz fragment still leaves ~19k points — far more than the ~10 octave τ the curve can carry.
   Subsampling by ROW keeps the series uniform in the DEVICE axis (the device counter advances at a
   constant rate by construction), which is what ADEV requires. */
export const DEFAULT_EVERY = 200;

/* A stream must be long enough to carry octave τ up to a useful fraction of its span. Below this the
   curve is 2–3 points and its slope is a line through noise — refused rather than printed, because a
   slope IS the finding here and a bad one names the wrong mechanism. */
export const MIN_SPAN_MIN = 20;
export const MIN_TAUS = 4;

/* 🔴 σ_y IS A FUNCTION OF τ, SO TWO DEVICES MAY ONLY BE COMPARED AT THE SAME τ.
   This is the whole reason the suite computes a curve instead of a number, and it is still easy to
   throw away at the last step by tabulating each stream's σ at ITS OWN longest τ. Measured on this
   corpus: τ₀ spans 1.13–19.48 s and τmax spans 311–16153 s, a 52× range — so a σ@τmax column ranks
   streams partly by how long they happened to run and at what rate they happened to sample.
   Every cross-device comparison here is therefore read at ONE reference τ, and a stream whose curve
   does not reach it is REFUSED rather than compared at whatever τ it does reach.
   256 s: octave-friendly (the curve is octave-spaced), an order above the largest τ₀ so it is never
   the first point, and well inside the ~1000 s median τmax so most streams reach it. */
export const REF_TAU_SEC = 256;
export const REF_TAU_TOLERANCE = 2; // nearest octave point must be within this factor of REF_TAU_SEC

/* A CRYSTAL DOES NOT CHANGE RATE BETWEEN FRAGMENTS OF ONE NIGHT — `dual-clock-rate.mjs`'s rule
   (MAX_CRYSTAL_SPREAD_PPM), and it must apply here too or this tool re-prints the numbers that one
   refuses. The O2Ring is the case it was written for: WEARABLE-DRIFT-DIRECT §7.1 records it swinging
   2282.6 ppm between fragments of a single night AFTER it stopped being drawn, so the drawn check
   alone no longer disqualifies it. A wide within-night spread is not an imprecise rate, it is the
   ABSENCE of one, and the honest response is to refuse the device for that night rather than print a
   median with a caveat beside it (CROSS-DEVICE-DRIFT-AND-CLOSURE §6: do not quote a ppm that has not
   closed). ⚠ Known limit, inherited: with only ONE usable fragment the spread cannot be computed and
   the check cannot fire. Such a night is marked `unchallenged`, not silently passed. */
export const MAX_CRYSTAL_SPREAD_PPM = 50;

/* The O2Ring's `sensor timestamp` is DRAWN — `sample_index × an assumed rate`, not a counter
   (O2RING-SYNTHESISED-AXIS §5, and CLAUDE.md §7's "a device whose axis was DRAWN is not a clock").
   A drawn axis has essentially every consecutive delta identical. This must be checked on EVERY row,
   not the subsample: quantisation is a property of ADJACENT samples, so comparing every 200th row
   would see jitter that is not there and clear a drawn axis. */
export const DRAWN_MODAL_SHARE = 0.99;

/* THE DECISION, SEPARATED FROM THE WALK so the gate drives it by value (report 459.3). `increasing`
   is the number of adjacent device deltas that ADVANCE the counter, and it is the population of the
   share. Zero of them is an absence: a counter stuck on one value, or one running backwards, told
   this function nothing about quantisation. The old inline form read `increasing > 0 && share >= …`,
   which published `false` — "this axis is not drawn" — having counted nothing (§∅). */
export function drawnFromPairs(same, increasing) {
  if (!(increasing > 0)) return null;
  return same / increasing >= DRAWN_MODAL_SHARE;
}

/* PURE verdict — what one stream's fit entitles this tool to CONCLUDE. Separated from the I/O so the
   gate can drive it by value with no files. Ordering is load-bearing and mirrors `classifyRate`:
   a DRAWN axis outranks a derived host column (a drawing is disqualified for a stronger reason than
   an absent second clock), and a length complaint never pre-empts either — "too short" invites "so
   use a longer file", which on a drawn or phone-captured axis is precisely wrong. */
export function classifyStability(r) {
  if (!r || r.ok !== true) return 'unreadable';
  /* 🔴 A FIELD WHOSE POPULATION WAS EMPTY IS NULL, AND NULL IS NOT A PASS (§∅; report 459.3).
     `drawn` read `false` whenever the walk counted NO adjacent device delta at all, so a stream
     whose counter never advances — the most quantised axis there is — cleared the very check that
     exists to disqualify a drawn axis, over an empty population. The producer below now publishes
     `null` there, and a stream whose drawn-ness nobody established is refused by its own name.
     An ABSENT key is the same absence as `null`: a caller that does not measure the field cannot
     answer for it either. The legs that read the ORDER below therefore pass `drawn: false`. */
  if (r.drawn === null || r.drawn === undefined) return 'drawn-undetermined';
  if (r.drawn) return 'drawn-device-axis';
  if (r.independent === false) return 'no-second-clock';
  /* The spine publishes `independent` as a boolean beside `ok: true` (`clock.js:846`), so this arm
     cannot fire on a row this tool built. It stays because `=== false` alone reads an absent field
     as a second clock, which is the §∅ collapse one field down, in the field the Clock Contract
     §🔒.7 names first ("First ask whether there IS a second clock — read `independent`"). */
  if (r.independent !== true) return 'second-clock-undetermined';
  if (!r.stability) return 'no-curve';
  if (r.spanMin < MIN_SPAN_MIN || r.stability.taus < MIN_TAUS) return 'too-short';
  return 'stability';
}

/* ⚠ UNITS. `allanFromPhase` is given phase in MILLISECONDS and τ in SECONDS, so its `adev` is a
   fractional frequency in ms/s = 1e-3 — which is exactly why the spine turns it into ppm by
   multiplying by 1000. The spine's own field names (`atShortestMs` / `atLongestMs`) therefore read
   as milliseconds and are not; they are ms/s. Everything below is converted to PPM at the boundary
   and labelled ppm, because ppm is the unit this suite already quotes rates in, and a σ_y beside a
   ppm rate is only interpretable if both are the same unit. Reporting the raw value as "ms" would
   understate it 1000-fold. (The spine's misleading field name is left alone here — renaming it is a
   shared-spine change — and is recorded in the follow-up brief.) */
export const MS_PER_S_TO_PPM = 1000;

/* σ_y at ONE reference τ, so two devices can be compared at all. Returns null — never the nearest
   point regardless of distance — when the curve does not reach the reference: a σ quoted at 1000 s
   and one quoted at 30 s are different quantities, and silently substituting is the error this
   function exists to prevent. */
export function sigmaAtRefTau(curve, targetSec) {
  const target = targetSec || REF_TAU_SEC;
  if (!curve || !curve.length) return null;
  let best = null;
  for (const p of curve) {
    if (!(p.tau > 0) || !(p.adev > 0)) continue;
    const ratio = p.tau > target ? p.tau / target : target / p.tau;
    if (ratio > REF_TAU_TOLERANCE) continue;
    if (best === null || ratio < best.ratio) best = { tau: p.tau, ppm: p.adev * MS_PER_S_TO_PPM, ratio };
  }
  return best;
}

/* A device's within-night rate agreement, and the verdict it earns. PURE, so the gate drives it by
   value. `unchallenged` is deliberately NOT a pass: one fragment cannot contradict itself, and
   reporting that as agreement is the shape of check this suite keeps finding passing while
   examining nothing.
 *
 * 🔴 THE RAW SPREAD IS THE WRONG TEST, AND IT WAS THE FIRST ONE WRITTEN HERE. Comparing fragment
 * rates by max−min treats a −21.0 ± 2.4 ppm measurement and a −119.5 ± 309 ppm one as two readings
 * of equal standing, so the second "disagrees" with the first by 98 ppm. It does not disagree at
 * all — it is the SAME measurement, made over 28 minutes instead of 563. Measured on this corpus:
 * that naive rule failed 25 of 40 device-nights including 10 H10 nights, which would have
 * contradicted WEARABLE-DRIFT-DIRECT §1's ±2–3 ppm — and the brief was right, because it filtered to
 * fragments > 3 MB and this did not.
 *
 * So the test is whether the scatter is EXPLAINED BY THE FRAGMENTS' OWN UNCERTAINTIES: an
 * inverse-variance weighted mean, then reduced χ². That is only possible because `hostAxis.stability`
 * publishes `ppmUncertainty` — σ_y at the recording's own span. This is the concrete payoff of the
 * σ_y(τ) work: without the curve there is no σ_i, and without σ_i this decision cannot be made
 * correctly at all, only made confidently.
 *
 * ⚠ NOT `integrator-tch.js inverseVarianceWeights`, deliberately. That function FLOORS each σ² at
 * 8 % of the largest, to stop a spuriously near-zero σ² from capturing all the weight on short
 * records. Here the σ are genuinely separated by two orders of magnitude (2.4 ppm against 376 ppm)
 * and the smallest is the most trustworthy, not the most suspect — so its regularisation would
 * discard exactly the fragment that carries the answer. Same formula, opposite failure mode; the
 * reuse would have been wrong. (This is the §3.4 open item, answered with a reason.) */
export const CRYSTAL_MAX_REDUCED_CHI2 = 3;

export function crystalVerdict(entries) {
  /* `Number.isFinite`, NEVER the global. The global coerces first, so `isFinite(null)` is TRUE and a
     rate-less fragment survived this filter and entered the spread AS 0 ppm — an absent rate read as a
     perfect one (§∅). A genuine `ppm: 0` reading is a measurement and still passes. */
  const f = (entries || []).map((e) => (typeof e === 'number' ? { ppm: e, ppmUncertainty: null } : e)).filter((e) => e && Number.isFinite(e.ppm));
  /* A FRAGMENT WITH NO RATE LEFT NO TRACE (report 459.3, minor). The filter above drops it, and `n`
     counted what survived — so "over 4 fragments" described a night of five and said nothing about
     the fifth. `offered` is what the caller handed over and `dropped` is the difference, on every
     arm including the two that refuse. A reader can then tell a quiet night from a quiet filter. */
  const offered = (entries || []).length;
  const dropped = offered - f.length;
  if (f.length === 0) return { verdict: 'none', spreadPpm: null, n: 0, chi2: null, offered, dropped };
  if (f.length === 1) return { verdict: 'unchallenged', spreadPpm: null, n: 1, chi2: null, offered, dropped };
  const spread = Math.max(...f.map((e) => e.ppm)) - Math.min(...f.map((e) => e.ppm));
  /* Fast path, and the sibling tool's rule kept intact: fragments already agreeing inside
     MAX_CRYSTAL_SPREAD_PPM are a crystal whether or not uncertainties are available. */
  if (spread <= MAX_CRYSTAL_SPREAD_PPM) return { verdict: 'crystal', spreadPpm: spread, n: f.length, chi2: null, offered, dropped };
  const usable = f.filter((e) => Number.isFinite(e.ppmUncertainty) && e.ppmUncertainty > 0);
  /* No uncertainties ⇒ the χ² test cannot run. Fall back to the raw bound rather than inventing a
     σ — a fabricated error bar would make every spread explicable. */
  if (usable.length !== f.length) return { verdict: 'not-a-crystal', spreadPpm: spread, n: f.length, chi2: null, offered, dropped, note: 'no uncertainties; raw-spread bound only' };
  let sw = 0,
    swx = 0;
  for (const e of usable) {
    const w = 1 / (e.ppmUncertainty * e.ppmUncertainty);
    sw += w;
    swx += w * e.ppm;
  }
  const mean = swx / sw;
  let chi2 = 0;
  for (const e of usable) chi2 += ((e.ppm - mean) / e.ppmUncertainty) ** 2;
  const red = chi2 / (usable.length - 1);
  return {
    verdict: red <= CRYSTAL_MAX_REDUCED_CHI2 ? 'crystal' : 'not-a-crystal',
    spreadPpm: spread,
    n: f.length,
    chi2: red,
    offered,
    dropped,
    weightedPpm: mean,
    weightedSigmaPpm: Math.sqrt(1 / sw)
  };
}

/* Device identity from the capture-host / Polar-Sensor-Logger filename convention
   `<Vendor>_<Model>_<DeviceId>_<YYYYMMDDHHMMSS>_<STREAM>.<ext>` (CAPTURE-HOST §7). The DEVICE is the
   unit of the roll-up — the question §5 asks is "WHICH clock is unstable", and a clock belongs to a
   device, not to a stream. Streams are kept underneath so a per-stream disagreement stays visible
   rather than being averaged into the device's answer. */
export function parseName(base) {
  const m = /^([A-Za-z0-9]+)_([A-Za-z0-9-]+)_([A-Za-z0-9]+)_(\d{14})_([A-Z0-9]+)\.(txt|csv)$/.exec(base);
  if (!m) return null;
  return { vendor: m[1], model: m[2], deviceId: m[3], stamp: m[4], stream: m[5] };
}

function parsePhone(s) {
  // Clock Contract §5: components as written -> Date.UTC (floating wall clock). Never Date.parse.
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(s);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0);
}

/* Read one raw stream into `{devMs, hostMs}` anchors and hand them to the spine. */
async function stabilityOf(file, every) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  const anchors = [];
  let header = null,
    n = 0;
  let prevRaw = null,
    dRef = null,
    dSame = 0,
    dTot = 0,
    dPairs = 0;
  for await (const line of rl) {
    if (header === null) {
      header = line;
      continue;
    }
    n++;
    const f = line.split(';');
    if (f.length < 2) continue;
    const rawNs = Number(f[1]);
    if (isFinite(rawNs) && rawNs > 0) {
      if (prevRaw !== null) {
        const dd = rawNs - prevRaw;
        dPairs++;
        if (dd > 0) {
          if (dRef === null) dRef = dd;
          if (dd === dRef) dSame++;
          dTot++;
        }
      }
      prevRaw = rawNs;
    }
    if (n % every !== 0) continue;
    const ph = parsePhone(f[0]);
    if (ph == null || !isFinite(rawNs) || rawNs <= 0) continue;
    anchors.push({ devMs: rawNs / 1e6, hostMs: ph });
  }
  if (anchors.length < 3) return { ok: false, reason: 'too-few-anchors', rows: n };
  const ax = DexClock.hostAxis(anchors, {});
  if (!ax || ax.ok !== true) return { ok: false, reason: (ax && ax.reason) || 'refused', rows: n, anchors: anchors.length };
  const spanMin = (anchors[anchors.length - 1].devMs - anchors[0].devMs) / 60000;
  /* `stability` publishes σ at the curve's OWN ends but not the curve, and a common-τ read needs the
     points. Rebuild the phase series exactly as `hostAxis` does — sort by device time, r = host −
     device, relative to the first anchor — and hand it to the SAME spine core the axis used, so this
     is one more read of one curve, not a second opinion. The selftest pins the two against each
     other; if they ever disagree, this construction is wrong, not the spine's. */
  let curve = null,
    refSigma = null;
  if (ax.stability) {
    const pts = anchors
      .map((a) => ({ d: Number(a.devMs), r: Number(a.hostMs) - Number(a.devMs) }))
      .filter((p) => isFinite(p.d) && isFinite(p.r))
      .sort((x, y) => x.d - y.d);
    const r0 = pts[0].r;
    curve = DexClock.allanFromPhase(
      pts.map((p) => p.r - r0),
      ax.stability.tau0Sec
    );
    refSigma = sigmaAtRefTau(curve, REF_TAU_SEC);
  }
  return {
    ok: true,
    rows: n,
    anchors: anchors.length,
    spanMin,
    /* A rate is reported ONLY to sit beside its uncertainty. WEARABLE-DRIFT-DIRECT §7.5's convention
       is preserved verbatim from `hostAxis` — do not re-sign it here; two sign conventions in this
       family were each established only by PLANTING TRUTH, and each wrong guess produced a
       confident, publishable, wrong answer. */
    ppm: ax.ppm,
    independent: ax.independent,
    spreadMs: ax.spreadMs,
    /* NULL, NEVER `false`, WHEN THE WALK COUNTED NO PAIR. `dTot` counts adjacent device deltas that
       INCREASE, so a counter that repeats one value, or one that runs backwards, leaves it at 0 and
       the old `dTot > 0 && …` published `false` — "this axis is not drawn", measured over nothing.
       `adjacentPairs` is the denominator a reader needs to tell the two apart, and
       `nonIncreasingPairs` says which way the counter failed to advance. */
    drawn: drawnFromPairs(dSame, dTot),
    modalDeltaShare: dTot > 0 ? dSame / dTot : null,
    increasingPairs: dTot,
    adjacentPairs: dPairs,
    nonIncreasingPairs: dPairs - dTot,
    stability: ax.stability,
    /* THE ONLY FIGURE THAT MAY BE COMPARED ACROSS DEVICES. Null when the curve does not reach the
       reference τ — such a stream is dropped from the comparison, not compared at its own τ. */
    refSigma
  };
}

/* 🔴 THE LABEL MUST NAME THE τ THE READINGS WERE TAKEN AT (report 459.2). `sigmaAtRefTau` admits the
   nearest octave point within `REF_TAU_TOLERANCE`, so a per-device median over those readings can
   pool a σ measured at 128 s with one measured at 512 s and print it as `σ_y(256 s)` — the silent
   substitution this file's own header calls the error `sigmaAtRefTau` exists to prevent. The
   tolerance stays, because an octave-spaced curve rarely lands on 256 s exactly. What changes is
   that the population rides beside the figure, and a pooled label says it pooled.
   The per-stream line always printed its own τ (`:395`), so the defect lived one level above the
   figure it belongs to — which is the level a reader stops at. */
export function refTauPopulation(readings) {
  const taus = (readings || []).map((r) => (r && r.refSigma ? r.refSigma.tau : r && r.tau)).filter((t) => Number.isFinite(t) && t > 0);
  const bySec = {};
  for (const t of taus) {
    const k = String(Math.round(t));
    bySec[k] = (bySec[k] || 0) + 1; /* absence-ok: a tally seeded at zero, never a measured value */
  }
  const distinct = Object.keys(bySec)
    .map(Number)
    .sort((x, y) => x - y);
  return { n: taus.length, distinct, bySec, min: distinct.length ? distinct[0] : null, max: distinct.length ? distinct[distinct.length - 1] : null };
}

/** One τ ⇒ name it. Several ⇒ name every one of them with its count, and mark the figure POOLED. */
export function refTauLabel(pop) {
  if (!pop || !pop.n) return `σ_y(${REF_TAU_SEC}s)`;
  if (pop.distinct.length === 1) return `σ_y(${pop.distinct[0]}s)`;
  return `σ_y(pooled ≈${REF_TAU_SEC}s over τ ${pop.distinct.map((t) => `${t}s×${pop.bySec[String(t)]}`).join(' ')})`;
}

function median(a) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/* THE CORPUS-FREE SAMPLE THE ADOPTION GATE RUNS: a population that did NOT move across the run,
   over synthetic snapshots, so the sample costs no corpus read and runs where the captures are not.
   The rule is the DEFAULT one, so the two night questions report `[]` — a measurement that the rule
   refused nothing, which is a different statement from `null` (nobody looked). */
function verdictSample() {
  const at = '2026-10-28T00:00:00Z';
  const nights = ['2026-06-11', '2026-06-12', '2026-06-13'];
  const snap = {
    ok: true,
    root: '<corpus-dir>',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(NIGHT_RE),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: [],
    passedOver: []
  };
  return populationVerdict(snap, snap, { tool: 'tools/device-stability.mjs', at, evidence: ['tools/device-stability.mjs'] });
}

export { verdictSample };

async function main() {
  const args = process.argv.slice(2);
  refuseUnknownArgvOrExit(args, ARGV_SPEC, { tool: 'device-stability' });
  if (args.includes('--selftest')) return selftest();
  /* BEFORE the corpus argument is read: the sample must run where no corpus is mounted. */
  if (args.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return;
  }
  const dir = positionalArgs(args, ARGV_SPEC)[0];
  if (!dir) {
    console.error('usage: node tools/device-stability.mjs <corpus-dir> [--json out.json] [--every N]');
    process.exit(2);
  }
  const everyIx = args.indexOf('--every');
  const every = everyIx >= 0 ? Number(args[everyIx + 1]) : DEFAULT_EVERY;
  const jsonIx = args.indexOf('--json');

  /* THE NIGHT RULE IS THE POPULATION RULE. `snapshotNights` applies the same `YYYY-MM-DD` filter the
     hand-rolled listing here spelled by hand, and it publishes what that filter did with the rest of
     the listing — which a local `readdirSync().filter()` discards before anyone can report it.
     🔴 AN UNREADABLE ROOT REFUSES, IT DOES NOT REPORT ZERO (§∅). The snapshot returns `ok: false`
     with the reason instead of throwing, so the refusal has to be taken HERE: a run that read on
     past it would publish `0 night(s) offered`, which is a measurement of zero over a directory
     nothing opened. The hand-rolled `readdirSync` threw, which was honest; reporting its `n` would
     not be. */
  const snap = snapshotNights(dir);
  if (!snap.ok) {
    console.error(`refused: ${snap.reason} — ${dir}`);
    process.exit(2);
  }
  const nights = snap.nights;
  /* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. A σ_y curve per stream over a
     corpus takes long enough for a commit to land in this worktree, and Node loaded this module at
     the start. */
  const commitOf = gitCommitOf();

  const rows = [];
  /* THE WALK'S OWN CENSUS, PER NIGHT (report 459.4). A file this loop never listed and a stream it
     listed and then refused left the SAME trace downstream: absent from `rows`. The coverage line
     below then reported one cause for both. These four counters are what separate them. */
  const walk = new Map();
  const walkOf = (night) => {
    if (!walk.has(night)) walk.set(night, { night, files: 0, nameUnparsed: 0, otherStream: 0, eligible: 0, readFailed: 0 });
    return walk.get(night);
  };
  for (const night of nights) {
    const nd = path.join(dir, night);
    const w = walkOf(night);
    for (const base of fs.readdirSync(nd).sort()) {
      w.files++;
      const nm = parseName(base);
      if (!nm) {
        w.nameUnparsed++;
        continue;
      }
      // Streams whose rows carry a `sensor timestamp [ns]` column. HR/RR/PPI/OXYFRAME do not.
      if (!/^(ECG|PPG|ACC|GYRO|MAG)$/.test(nm.stream)) {
        w.otherStream++;
        continue;
      }
      w.eligible++;
      const full = path.join(nd, base);
      let r;
      try {
        r = await stabilityOf(full, every);
      } catch (e) {
        r = { ok: false, reason: 'unreadable: ' + e.message };
      }
      if (r.ok === false) w.readFailed++;
      const verdict = classifyStability(r);
      rows.push({ night, device: nm.model + '_' + nm.deviceId, model: nm.model, stream: nm.stream, file: base, verdict, ...r });
      const st = r.stability;
      console.log(
        [
          night,
          (nm.model + '/' + nm.stream).padEnd(24),
          verdict.padEnd(18),
          /* A REFUSED stream prints — where its numbers were. Printing them beside the reason they are
             not measurements invites exactly the quote the reason forbids (WEARABLE-DRIFT-DIRECT §7). */
          verdict === 'stability' ? (r.ppm >= 0 ? '+' : '') + r.ppm.toFixed(1) + ' ppm' : '—',
          verdict === 'stability' ? 'slope ' + st.slope.toFixed(2) + '±' + st.slopeSE.toFixed(2) : '—',
          verdict === 'stability' ? st.noise || '(ambiguous)' : '—',
          verdict === 'stability' ? (r.refSigma ? `σ_y(${r.refSigma.tau.toFixed(0)}s) ${r.refSigma.ppm.toFixed(1)} ppm` : 'σ_y(ref) — curve does not reach τ') : '—'
        ].join('  ')
      );
    }
  }

  /* IS THIS DEVICE A CRYSTAL AT ALL, on this night? Applied per (night, device) because that is the
     scope over which a crystal must hold its rate. A device that fails here is excluded from the
     stability roll-up: a σ_y curve describes a clock, and this check is what establishes there is
     one to describe. */
  const crystal = new Map();
  for (const r of rows) {
    if (r.verdict !== 'stability') continue;
    const k = r.night + '|' + r.model;
    if (!crystal.has(k)) crystal.set(k, []);
    crystal.get(k).push({ ppm: r.ppm, ppmUncertainty: r.stability.ppmUncertainty });
  }
  const crystalOf = new Map();
  for (const [k, ppms] of crystal) crystalOf.set(k, crystalVerdict(ppms));
  console.log('\n=== IS IT A CRYSTAL? (within-night rate spread, per device-night) ===');
  const notCrystal = [...crystalOf].filter(([, v]) => v.verdict === 'not-a-crystal');
  for (const [k, v] of [...crystalOf].sort()) {
    if (v.verdict === 'crystal') continue; // the expected case; only the exceptions are worth lines
    console.log(
      `  ${k.padEnd(28)} ${v.verdict.padEnd(14)} ` +
        (v.spreadPpm === null
          ? '(n=1)'
          : `raw spread ${v.spreadPpm.toFixed(1)} ppm over ${v.n} of ${v.offered} fragments` +
            (v.dropped ? ` (${v.dropped} carry no rate)` : '') +
            (v.chi2 === null ? '' : `  χ²red ${v.chi2.toFixed(2)}` + (v.weightedPpm != null ? `  ⇒ ${v.weightedPpm.toFixed(1)} ± ${v.weightedSigmaPpm.toFixed(1)} ppm` : '')))
    );
  }
  /* Every arm of `crystalVerdict` publishes `dropped`, so no fallback belongs here. An arm that ever
     omits it must give NaN and show itself, rather than add a silent zero to a fleet-wide total. */
  const droppedFragments = [...crystalOf].reduce((a, [, v]) => a + v.dropped, 0);
  console.log(
    `  ${[...crystalOf].filter(([, v]) => v.verdict === 'crystal').length} device-nights hold a crystal · ${notCrystal.length} do not · ${droppedFragments} fragment(s) carried no rate and entered no spread`
  );

  // Per-DEVICE roll-up — the question §5 actually asks: which clock is unstable?
  const byDevice = new Map();
  for (const r of rows) {
    if (r.verdict !== 'stability') continue;
    if (crystalOf.get(r.night + '|' + r.model).verdict === 'not-a-crystal') continue;
    if (!byDevice.has(r.model)) byDevice.set(r.model, []);
    byDevice.get(r.model).push(r);
  }
  console.log(`\n=== PER-DEVICE σ_y AT A COMMON τ = ${REF_TAU_SEC} s ===`);
  console.log('(streams whose curve does not reach it are DROPPED, never compared at their own τ)');
  console.log(`(a reading is the nearest octave point within a factor of ${REF_TAU_TOLERANCE} of ${REF_TAU_SEC} s, so each label below names the τ its readings share, or the set they span)`);
  const summary = [];
  for (const [model, rs] of [...byDevice].sort()) {
    const withRef = rs.filter((r) => r.refSigma);
    const tauPop = refTauPopulation(withRef);
    const slopes = rs.map((r) => r.stability.slope);
    const noises = [...new Set(rs.map((r) => r.stability.noise || '(ambiguous)'))];
    const ref = withRef.map((r) => r.refSigma.ppm);
    const s = {
      device: model,
      streams: rs.length,
      streamsAtRefTau: withRef.length,
      nights: new Set(rs.map((r) => r.night)).size,
      medianSlope: median(slopes),
      slopeRange: [Math.min(...slopes), Math.max(...slopes)],
      refTauSec: REF_TAU_SEC,
      medianSigmaAtRefTauPpm: ref.length ? median(ref) : null,
      sigmaAtRefTauRangePpm: ref.length ? [Math.min(...ref), Math.max(...ref)] : null,
      /* The τ the median was actually read at, per reading. A single-valued set makes the label a
         plain `σ_y(<τ>s)`; more than one makes it POOLED by name. */
      refTauPopulation: tauPop,
      noiseTypes: noises
    };
    summary.push(s);
    console.log(
      `${model.padEnd(14)} n=${String(withRef.length).padStart(3)}/${String(rs.length).padEnd(3)} over ${s.nights} nights  ` +
        `slope ${s.medianSlope.toFixed(2)} [${s.slopeRange[0].toFixed(2)}…${s.slopeRange[1].toFixed(2)}]  ` +
        (ref.length
          ? `${refTauLabel(tauPop)} ${s.medianSigmaAtRefTauPpm.toFixed(0)} ppm [${s.sigmaAtRefTauRangePpm[0].toFixed(0)}…${s.sigmaAtRefTauRangePpm[1].toFixed(0)}]  `
          : 'σ_y(ref) — no stream reached τ  ') +
        `${noises.join(',')}`
    );
  }
  // Refusals are reported as a census, never silently dropped — a stream missing from the roll-up
  // because it was refused and one missing because it was never read look identical otherwise.
  const census = {};
  for (const r of rows) census[r.verdict] = (census[r.verdict] || 0) + 1;
  console.log(
    '\nverdicts: ' +
      Object.entries(census)
        .map(([k, v]) => `${k}=${v}`)
        .join(' · ')
  );

  /* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing snapshot is what says so.
     `tepna-corpus-tier.service` re-tiers the corpus daily, so a walk this long can open over one
     night set and close over another. Without the second snapshot a roll-up that moved because the
     tree gained a night is indistinguishable from one that moved because a stream changed. The
     status labels MOVEMENT across the run, never coverage; the night counts are separate. */
  const population = populationVerdict(snap, snapshotNights(dir), {
    commit: commitOf.commit,
    commitReason: commitOf.reason,
    tool: 'tools/device-stability.mjs',
    evidence: ['tools/device-stability.mjs', 'tools/corpus-scope-core.mjs']
  });
  /* 🔴 THE PRINTED FIGURE IS THE SET THE ARITHMETIC COUNTS (report 459.1). This read every row,
     including a row whose read FAILED, while `notCovered` and `coverageIdentity` both skip
     `ok === false`. A night whose every stream failed to read therefore rode in this set and in
     `missed` at once, and the identity guard threw mid-run — measured 2026-12-08 over a planted
     two-night root: `the line prints 2 scored where the arithmetic counts 1`, exit 1, after the
     whole walk and with the `--json` artifact never written. */
  const scoredNights = new Set(rows.filter((r) => r.ok !== false).map((r) => r.night));
  console.log(`\npopulation: ${snap.n} night(s) offered under the root · ${scoredNights.size} scored · movement ${population.status}` + (population.reason ? ` — ${population.reason}` : ''));
  const populationRule = ruleLine(population);
  if (populationRule) console.log(populationRule);
  /* THE OTHER HALF OF THE POPULATION. The verdict above is about MOVEMENT; it says nothing about the
     offered nights this run never scored, and a COUNT of them names nothing to chase.
     🔴 TWO CAUSES, NEVER ONE SENTENCE (report 459.1). A night can fall out because it holds no
     ECG/PPG/ACC/GYRO/MAG stream at all — the only streams whose rows carry a `sensor timestamp [ns]`
     column, which is a property of the night and not of the clock. It can also fall out because
     every such stream it holds FAILED TO READ, which is a property of this run. The old line stated
     the first cause for both, and sent a reader to look for a capture that is right there. */
  const missed = notCovered(snap, rows, { key: 'night' });
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). A night can carry
     several device rows, so the printed figure is `scoredNights.size` — the DISTINCT nights scored. */
  coverageIdentity(snap, rows, missed, { key: 'night', printedScored: scoredNights.size });
  const nameList = (xs) => `${xs.slice(0, 8).join(' · ')}${xs.length > 8 ? ` · … (+${xs.length - 8})` : ''}`;
  const noStream = missed.filter((n) => (walk.get(n) ? walk.get(n).eligible : 0) === 0);
  const everyReadFailed = missed.filter((n) => (walk.get(n) ? walk.get(n).eligible : 0) > 0);
  if (noStream.length) console.log(`  ${noStream.length} offered night(s) carry no host-stamped stream, by name: ${nameList(noStream)}`);
  if (everyReadFailed.length) {
    const why = (n) => [...new Set(rows.filter((r) => r.night === n && r.ok === false).map((r) => String(r.reason || 'refused').split(':')[0]))].join(', ');
    console.log(`  ${everyReadFailed.length} offered night(s) hold a host-stamped stream this run could not read, by name: ${nameList(everyReadFailed.map((n) => `${n} (${why(n)})`))}`);
  }
  const walkTotals = [...walk.values()].reduce(
    (a, w) => ({
      files: a.files + w.files,
      nameUnparsed: a.nameUnparsed + w.nameUnparsed,
      otherStream: a.otherStream + w.otherStream,
      eligible: a.eligible + w.eligible,
      readFailed: a.readFailed + w.readFailed
    }),
    {
      files: 0,
      nameUnparsed: 0,
      otherStream: 0,
      eligible: 0,
      readFailed: 0
    }
  );
  console.log(
    `  walk: ${walkTotals.files} file(s) listed · ${walkTotals.eligible} of an eligible stream · ${walkTotals.readFailed} of those unreadable · ${walkTotals.nameUnparsed} name(s) this tool cannot parse · ${walkTotals.otherStream} other stream(s), which carry no device column`
  );
  console.log('POPULATION ' + JSON.stringify(population));

  if (jsonIx >= 0) {
    const crystalRows = [...crystalOf].map(([k, v]) => ({ night: k.split('|')[0], device: k.split('|')[1], ...v }));
    fs.writeFileSync(
      args[jsonIx + 1],
      JSON.stringify(
        {
          corpus: dir,
          every,
          refTauSec: REF_TAU_SEC,
          population,
          rows,
          crystal: crystalRows,
          summary,
          census,
          walk: [...walk.values()],
          walkTotals,
          nightsWithNoEligibleStream: noStream,
          nightsEveryReadFailed: everyReadFailed
        },
        null,
        2
      )
    );
    console.log('wrote ' + args[jsonIx + 1]);
  }
}

/* KNOWN ANSWER. The tool's contribution is the walk and the roll-up, so what must be pinned is that a
   PLANTED noise type comes back named — otherwise the corpus numbers are a shape, not a measurement
   (`assertions-encode-shape-not-contract`).
   ⚠ THE TWO RANDOM WALKS ARE NOT THE SAME MECHANISM, and confusing them is easy because both are
   "a random walk". y = dx/dt, so a random walk in PHASE is white FREQUENCY noise — slope −1ᐟ², which
   still averages away, only slower. The mechanism that does NOT average away is a random walk in
   FREQUENCY (slope +1ᐟ²), where every extra minute of averaging makes the estimate WORSE. Those two
   have opposite engineering consequences, so all three are planted: if the tool cannot separate −1,
   −1ᐟ² and +1ᐟ² it cannot answer §5, because §5's question is precisely "does averaging help". */
function selftest() {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647; // MINSTD — exact in a double, same series in both lanes
    return seed / 2147483647 - 0.5;
  };
  const N = 4000,
    dt = 1000;
  let fails = 0,
    ran = 0;
  const say = (ok, msg) => {
    ran++;
    if (!ok) fails++;
    console.log((ok ? 'PASS ' : 'FAIL ') + msg);
  };

  // (1) WHITE PHASE — independent jitter on each host stamp. Expect slope ~ -1.
  let a = [];
  for (let i = 0; i < N; i++) a.push({ devMs: i * dt, hostMs: i * dt + 200 * rnd() });
  let r = DexClock.hostAxis(a, {});
  say(r.ok === true && r.stability != null, 'white phase yields a curve');
  say(r.stability && r.stability.slope < -0.8, `white phase slope ~ -1 (got ${r.stability && r.stability.slope.toFixed(2)})`);

  // (2) RANDOM-WALK PHASE = WHITE FREQUENCY. Expect ~ -1/2: averaging still helps, but slower.
  a = [];
  let w = 0;
  for (let i = 0; i < N; i++) {
    w += 20 * rnd();
    a.push({ devMs: i * dt, hostMs: i * dt + w });
  }
  const wfm = DexClock.hostAxis(a, {});
  say(wfm.ok === true && wfm.stability != null, 'random-walk phase yields a curve');
  say(wfm.stability && wfm.stability.slope > -0.75 && wfm.stability.slope < -0.25, `random-walk phase reads as white FREQUENCY, slope ~ -0.5 (got ${wfm.stability && wfm.stability.slope.toFixed(2)})`);

  /* (3) RANDOM-WALK FREQUENCY — the mechanism where more averaging makes the answer WORSE. Integrate
     the walk once more (frequency wanders, so phase is its integral). Expect a POSITIVE slope, the
     one verdict that would change what a caller should do with a long recording. */
  a = [];
  let freq = 0,
    ph2 = 0;
  for (let i = 0; i < N; i++) {
    freq += 0.02 * rnd();
    ph2 += freq * dt;
    a.push({ devMs: i * dt, hostMs: i * dt + ph2 });
  }
  const rwfm = DexClock.hostAxis(a, {});
  say(rwfm.ok === true && rwfm.stability != null, 'random-walk frequency yields a curve');
  say(rwfm.stability && rwfm.stability.slope > 0.2, `random-walk frequency reads POSITIVE — averaging hurts (got ${rwfm.stability && rwfm.stability.slope.toFixed(2)})`);
  say(r.stability.slope < wfm.stability.slope && wfm.stability.slope < rwfm.stability.slope, 'the three planted mechanisms come back strictly ordered -1 < -1/2 < +1/2');

  // (4) NO SECOND CLOCK — a host column that is the device stamp rounded. Must refuse, not describe.
  a = [];
  for (let i = 0; i < N; i++) a.push({ devMs: i * dt + 0.4 * rnd(), hostMs: Math.round(i * dt) });
  const inert = DexClock.hostAxis(a, {});
  say(inert.ok !== true || inert.independent === false, 'a derived host column reads independent:false');
  say(inert.ok !== true || inert.stability === null, '…and yields NO curve rather than one built from rounding');
  /* `drawn: false` is now EXPLICIT here. The row is about independence, and a row that leaves
     `drawn` out no longer answers for it — see the §∅ arm in `classifyStability`. */
  say(classifyStability({ ok: true, drawn: false, independent: false, stability: null }) === 'no-second-clock', 'classifyStability names it');

  // (5) ORDERING — a drawn axis outranks a derived host column and both outrank a length complaint.
  say(classifyStability({ ok: true, drawn: true, independent: false, stability: null, spanMin: 1 }) === 'drawn-device-axis', 'a drawn axis outranks no-second-clock');
  say(classifyStability({ ok: true, drawn: false, independent: false, stability: null, spanMin: 1 }) === 'no-second-clock', 'no-second-clock outranks too-short');

  /* (6) THE COMMON-τ READ. σ_y(τ) is a function, so the one figure compared across devices must be
     read at ONE τ — and a curve that does not reach it must drop out rather than contribute its own.
     Planted white phase (σ ∝ τ⁻¹) makes the expected value checkable rather than merely present. */
  const curve = DexClock.allanFromPhase(
    Array.from({ length: 2048 }, () => 200 * rnd()),
    1
  );
  const at256 = sigmaAtRefTau(curve, 256);
  const at256sRaw = curve.find((p) => p.tau === (at256 && at256.tau)).adev;
  say(at256 != null && at256.tau >= 128 && at256.tau <= 512, `a curve reaching 256 s is read there (τ=${at256 && at256.tau})`);
  say(sigmaAtRefTau(curve, 1e6) === null, 'a curve that does NOT reach the reference τ returns null, not its own longest point');
  const at64 = sigmaAtRefTau(curve, 64);
  say(at64 && at256 && at64.ppm > at256.ppm, `white phase falls with τ, so σ(64s) > σ(256s) (${at64 && at64.ppm.toFixed(1)} > ${at256 && at256.ppm.toFixed(1)} ppm)`);
  say(at256 && Math.abs(at256.ppm - at256sRaw * MS_PER_S_TO_PPM) < 1e-9, 'the reference read is in PPM — the spine value times 1000, not relabelled');

  /* (7) THE CRYSTAL CHECK — a rate that moves between fragments of one night is the ABSENCE of a
     rate, not an imprecise one. And one fragment cannot contradict itself: `unchallenged` must not
     read as a pass. */
  say(crystalVerdict([-20.3, -19.1, -21.6]).verdict === 'crystal', 'fragments agreeing to ±3 ppm are a crystal');
  say(crystalVerdict([-188.0]).verdict === 'unchallenged', 'a single fragment is UNCHALLENGED, never a pass');
  say(crystalVerdict([]).verdict === 'none', 'no fragments is not a verdict either');
  /* A FRAGMENT WITH NO RATE IS COUNTED, NOT DROPPED IN SILENCE (report 459.3, minor). */
  const withNaN = crystalVerdict([
    { ppm: -20.3, ppmUncertainty: 2 },
    { ppm: -19.1, ppmUncertainty: 2 },
    { ppm: null, ppmUncertainty: 2 }
  ]);
  say(withNaN.n === 2 && withNaN.offered === 3 && withNaN.dropped === 1, `a rate-less fragment is named, not dropped (n=${withNaN.n} of ${withNaN.offered})`);
  say(crystalVerdict([-20.3, -19.1]).dropped === 0, 'CONTROL: two readings with rates drop none');
  const zeroPpm = crystalVerdict([0, 0.4, -0.3]);
  say(zeroPpm.n === 3 && zeroPpm.dropped === 0 && zeroPpm.verdict === 'crystal', `CONTROL: a measured 0 ppm is a reading, not an absence (n=${zeroPpm.n}, dropped ${zeroPpm.dropped})`);
  say(crystalVerdict([]).offered === 0 && crystalVerdict([]).dropped === 0, 'an empty offer drops nothing and says so');
  /* THE CASE THAT OVERTURNED THE FIRST VERSION, taken verbatim from 2026-08-01 H10: one precise long
     fragment and four imprecise short ones. Raw spread 132 ppm; every short value within ~1σ. */
  const real2601 = [
    { ppm: -119.5, ppmUncertainty: 309.1 },
    { ppm: -93.3, ppmUncertainty: 155.1 },
    { ppm: -13.2, ppmUncertainty: 93.3 },
    { ppm: -19.7, ppmUncertainty: 121.3 },
    { ppm: 12.5, ppmUncertainty: 306.9 },
    { ppm: -21.0, ppmUncertainty: 2.4 }
  ];
  const cv = crystalVerdict(real2601);
  say(cv.verdict === 'crystal', `a 132 ppm raw spread explained by its own error bars IS a crystal (χ²red ${cv.chi2 && cv.chi2.toFixed(2)})`);
  say(Math.abs(cv.weightedPpm - -21.0) < 1.0, `…and the weighted rate is carried by the precise fragment (${cv.weightedPpm && cv.weightedPpm.toFixed(1)} ppm, not the -39 ppm unweighted mean)`);
  /* And it must still REFUSE a genuine incoherence — the O2Ring, whose fragments disagree far beyond
     any of their error bars. Otherwise the fix above would simply have disabled the check. */
  const ring = [
    { ppm: -967.7, ppmUncertainty: 12.0 },
    { ppm: 904.4, ppmUncertainty: 18.0 },
    { ppm: 2454.3, ppmUncertainty: 25.0 }
  ];
  say(crystalVerdict(ring).verdict === 'not-a-crystal', 'fragments disagreeing far beyond their error bars are still refused');
  say(
    crystalVerdict([
      { ppm: -20, ppmUncertainty: null },
      { ppm: 400, ppmUncertainty: null }
    ]).verdict === 'not-a-crystal',
    'with no uncertainties available it falls back to the raw bound, never inventing a sigma'
  );

  /* (8) THE PHASE SERIES THIS TOOL REBUILDS MUST BE THE ONE THE SPINE USED. If the reconstruction
     drifts from `hostAxis`'s, every common-τ figure describes a different series than the slope and
     noise type printed beside it — and nothing downstream would show it. */
  const anch = [];
  let ww = 0;
  for (let i = 0; i < 2000; i++) {
    ww += 8 * rnd();
    anch.push({ devMs: i * 500, hostMs: i * 500 + ww + 300 * rnd() });
  }
  const ha = DexClock.hostAxis(anch, {});
  const pts = anch.map((a) => ({ d: a.devMs, r: a.hostMs - a.devMs })).sort((x, y) => x.d - y.d);
  const rebuilt = DexClock.allanFromPhase(
    pts.map((p) => p.r - pts[0].r),
    ha.stability.tau0Sec
  );
  say(Math.abs(rebuilt[rebuilt.length - 1].adev - ha.stability.atLongestMs) < 1e-9, 'the rebuilt phase series reproduces hostAxis σ at τmax exactly');
  say(Math.abs(rebuilt[0].adev - ha.stability.atShortestMs) < 1e-9, '…and at τ₀');

  // (9) The filename convention the per-device roll-up depends on.
  const nm = parseName('Polar_VeritySense_0C301E3F_20260807215043_PPG.txt');
  say(nm && nm.model === 'VeritySense' && nm.deviceId === '0C301E3F' && nm.stream === 'PPG', 'filename parses to device + stream');
  say(parseName('QC-SUMMARY.json') === null, 'a non-capture file is not mistaken for a stream');

  /* (10) A FIELD MEASURED OVER NOTHING IS NULL, AND NULL IS NOT A PASS (report 459.3). `drawn` was
     `dTot > 0 && share >= DRAWN_MODAL_SHARE`, so a walk that counted no adjacent device delta
     published `false` — "not drawn" — over an empty population. Each leg carries its CONTROL, so a
     repair that refuses everything reds too. */
  say(drawnFromPairs(0, 0) === null, 'a modal share over ZERO advancing pairs is null, never `false`');
  say(drawnFromPairs(99, 100) === true, `CONTROL: ${DRAWN_MODAL_SHARE} of the pairs identical still reads DRAWN`);
  say(drawnFromPairs(1, 100) === false, 'CONTROL: a jittering counter still reads not-drawn');
  const long = { ok: true, independent: true, stability: { taus: 9, slope: -1 }, spanMin: 99 };
  say(classifyStability({ ...long, drawn: null }) === 'drawn-undetermined', 'a drawn share measured over NO pair refuses by its own name');
  say(classifyStability(long) === 'drawn-undetermined', '…and so does a row that carries no `drawn` field at all');
  say(classifyStability({ ...long, drawn: false }) === 'stability', 'CONTROL: a share measured over real pairs still reads stability');
  say(classifyStability({ ...long, drawn: true }) === 'drawn-device-axis', 'CONTROL: a drawn axis is still named first');
  say(classifyStability({ ok: true, drawn: false, stability: { taus: 9 }, spanMin: 99 }) === 'second-clock-undetermined', 'an ABSENT `independent` is not a second clock either');
  say(classifyStability({ ok: true, drawn: false, independent: false, stability: { taus: 9 }, spanMin: 99 }) === 'no-second-clock', 'CONTROL: `independent: false` keeps its own reason');

  /* (11) THE τ THE READINGS WERE TAKEN AT RIDES WITH THE MEDIAN (report 459.2). `sigmaAtRefTau`
     admits the nearest octave point within a factor of REF_TAU_TOLERANCE, so a per-device median can
     pool 128 s and 512 s readings; the label must say so rather than assert 256 s. */
  const mixed = refTauPopulation([{ refSigma: { tau: 128, ppm: 9 } }, { refSigma: { tau: 512, ppm: 3 } }, { refSigma: { tau: 512, ppm: 4 } }]);
  say(mixed.n === 3 && mixed.distinct.length === 2 && mixed.min === 128 && mixed.max === 512, `three readings over two τ are counted as such (τ ${mixed.distinct.join(',')})`);
  say(mixed.bySec['512'] === 2 && mixed.bySec['128'] === 1, '…with the count AT each τ, not just the span');
  const mixedLabel = refTauLabel(mixed);
  say(/pooled/.test(mixedLabel) && /128s×1/.test(mixedLabel) && /512s×2/.test(mixedLabel), `a pooled median says POOLED and names every τ (${mixedLabel})`);
  say(!/^σ_y\(256s\)/.test(mixedLabel), '…and never prints the bare reference τ over readings taken elsewhere');
  const oneTau = refTauPopulation([{ refSigma: { tau: 256, ppm: 3 } }, { refSigma: { tau: 256, ppm: 4 } }]);
  say(refTauLabel(oneTau) === 'σ_y(256s)', 'CONTROL: readings that DO share τ keep the plain label');
  say(refTauLabel(refTauPopulation([{ refSigma: { tau: 128, ppm: 3 } }])) === 'σ_y(128s)', 'one reading at 128 s is labelled 128 s, never the reference τ');
  const none = refTauPopulation([]);
  say(none.n === 0 && none.distinct.length === 0 && none.min === null, 'no reading is a population of zero with no τ, never a τ of 0');
  say(refTauLabel(none) === `σ_y(${REF_TAU_SEC}s)`, '…and the empty label falls back to the reference τ it reached nothing at');

  console.log(fails ? `\n${fails} of ${ran} FAILED` : `\nall ${ran} selftests passed`);
  process.exit(fails ? 1 : 0);
}

/* ⚠️ THE ABSENT-argv GUARD IS LOAD-BEARING, and it now lives in `isCliEntry` (`tools/argv-guard.mjs`):
   without it this file cannot be IMPORTED at all.
   `pathToFileURL(undefined)` throws `ERR_INVALID_ARG_TYPE`, and argv[1] is undefined under
   `node -e`, `node --eval`, a REPL, and any embedding host. That made this module unimportable in
   exactly the contexts a consumer uses, and the failure is worse than a crash: `tests/run-tests.mjs`
   wraps its tool imports in `try { … } catch { return null }`, so an importing gate would have gone
   silently to SKIP rather than red. The sibling `dual-clock-rate.mjs:223` has always carried the
   guard; this file did not, and the gap only surfaced when something tried to import it
   (CROSS-DEVICE-DRIFT-FOLLOWUPS §Done-when, sharing the crystal rule). */
if (isCliEntry(import.meta.url)) main();
