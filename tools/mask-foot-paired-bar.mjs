/* ════════════════════════════════════════════════════════════════════════════
 * tools/mask-foot-paired-bar.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE BAR OF `briefs/PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` SECTION 3.3, and nothing else.
 *
 * Section 3's bar compared two DISTRIBUTIONS, and it could not decide the mask. The measurement that
 * killed it: the two legs differ on 1.68 percent of feet at the median, a matched foot moves 0.69 ms,
 * and the night lag IQR is set by the offset SAWTOOTH of peak-to-peak near one RR interval
 * (`PAT-SAWTOOTH-ANSWERS-THE-130MS-2026-08-10-BRIEF.md`). A 0.69 ms shift cannot show through a
 * spread that one RR interval wide, so PR 7646 read 94 ties of 95 scored nights.
 *
 * THIS BAR IS PAIRED, so the sawtooth cancels. Both legs read the SAME beat, so the ramp sits in both
 * lags and leaves their difference. The unit of evidence is one matched foot, not one night:
 *   · Match each held foot to a raw foot inside half a sample period.
 *   · Read each foot's lag to the preceding R-peak, on both legs.
 *   · Count the matched feet whose lag moves TOWARD the night's median lag, and those that move away.
 *   · A matched pair that did not move carries no information, so the sign test excludes it.
 *   · The night favours the hold when the toward share passes a half, at a two-sided binomial p under
 *     0.001 under a fair coin.
 *   · The feet only one leg found are weighed APART, on the distance from each lag to the night's
 *     central half. A held-only foot inside that band reads as credible.
 *   · The corpus bar stays two thirds of the scored nights, as section 3 pre-stated.
 *
 * WHY THE MEDIAN LAG IS THE TARGET. The R-to-foot interval is stable in its centre and loose in its
 * detail (`INTEGRATOR-PAT-VASCULAR-2026-07-18-BRIEF.md` section II.3). So the night's own median lag
 * is the best estimate of the true transit, and a foot timed better sits nearer it. The target comes
 * from the RAW leg alone, which is the incumbent: a target read from both legs would move with the
 * thing under test.
 *
 * THE PRECEDENT FOR A PAIRED READ. `PAT-UNDER-PERBLOCK-ALIGNMENT-2026-08-02-BRIEF.md` section 3g
 * compared the foot against the peak this way over 45 windows, and read a paired difference of
 * -0.5 plus or minus 5.1 points with 40 of 45 windows significant. A paired read at this scale
 * resolves a few points, where two IQRs resolve nothing.
 *
 * 🔴 THE R-PEAK TRAIN IS TIMED ON THE DEVICE COUNTER. `pairNight` of the section 3 tool owns that
 * pin and this bar inherits it, so the axis, the 500-pair floor, the 20-minute overlap floor and the
 * RR guard all read one definition. The RR guard is the one that matters here: a lag IQR above the
 * night's own median RR proves the R train has gaps, and a gapped train pairs feet with stale peaks.
 *
 * CLI:
 *   node tools/mask-foot-paired-bar.mjs --selftest
 *   node tools/mask-foot-paired-bar.mjs --verdict-sample
 *   node tools/mask-foot-paired-bar.mjs --tree <corpus root> [--limit 20] [--json out.json]
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). It writes one file, at the path that
 * `--json` names, and that path resolves in the directory of the run. With no `--json` it writes no
 * file. The caller names the tree, so the tool takes no guard.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, producedByOf, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { MIN_PAIRS, PASS_SHARE, iqrOf, lagsToPrecedingR, listPairedNights, medianOf, pairNight, walkTree } from './mask-h10-offset-bar.mjs';
import { loadDsps, ppgFootTimes, quantile } from './pat-matchrate-strict.mjs';
import { readRunsSidecar } from './trio-fold-validity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TOOL = 'tools/mask-foot-paired-bar.mjs';
const BRIEF = 'briefs/PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md';
/* PRE-STATED in section 3.3 of the brief, before this tool read one night. */
export const P_MAX = 0.001;

/* ── the lag of every foot, aligned to the foot train ─────────────────────────────────────────── */
/* ∅ A FOOT WITH NO PRECEDING R-PEAK IS `null`, NEVER A LAG. `lagsToPrecedingR` answers with a
   COMPACTED list plus a `noR` count, which is right for a distribution and wrong for a pairing: the
   paired test needs each lag beside its own foot. A compacted list would silently shift every lag
   after the first absent peak onto the wrong foot. */
export function lagsAligned(rTimes, fTimes) {
  const out = [];
  let i = 0;
  for (const f of fTimes) {
    while (i + 1 < rTimes.length && rTimes[i + 1] <= f) i++;
    out.push(!rTimes.length || rTimes[i] > f ? null : f - rTimes[i]);
  }
  return out;
}

/* ── the two foot trains, matched foot by foot ────────────────────────────────────────────────── */
/* Each foot takes its NEAREST foot in the other leg, inside the tolerance. The scan is forward and
   one pass, so the pairing is a function of the two trains and not of the walk order. */
export function matchFeet(rawTimes, heldTimes, tolMs) {
  const pairs = [];
  const onlyRaw = [];
  const onlyHeld = [];
  if (!Number.isFinite(tolMs) || tolMs <= 0) return { pairs, onlyRaw, onlyHeld, usable: false };
  const takenHeld = new Set();
  let j = 0;
  for (let i = 0; i < rawTimes.length; i++) {
    const t = rawTimes[i];
    while (j + 1 < heldTimes.length && Math.abs(heldTimes[j + 1] - t) <= Math.abs(heldTimes[j] - t)) j++;
    let best = -1;
    for (const k of [j - 1, j, j + 1]) {
      if (k < 0 || k >= heldTimes.length || takenHeld.has(k)) continue;
      if (Math.abs(heldTimes[k] - t) > tolMs) continue;
      if (best < 0 || Math.abs(heldTimes[k] - t) < Math.abs(heldTimes[best] - t)) best = k;
    }
    if (best < 0) onlyRaw.push(i);
    else {
      takenHeld.add(best);
      pairs.push([i, best]);
    }
  }
  for (let k = 0; k < heldTimes.length; k++) if (!takenHeld.has(k)) onlyHeld.push(k);
  return { pairs, onlyRaw, onlyHeld, usable: true };
}

/* ── the sign test ───────────────────────────────────────────────────────────────────────────── */
/* Lanczos log-gamma, so an exact binomial tail runs over thousands of feet without an overflow. */
const LG_C = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function logGamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  let x = z - 1;
  let a = 0.99999999999980993;
  for (let i = 0; i < LG_C.length; i++) a += LG_C[i] / (x + i + 1);
  const t = x + LG_C.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function logChoose(n, k) {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/* ∅ `null` OVER AN EMPTY SIGN TEST. A p-value of 1 would read as "measured, and it says nothing",
   where no observation was taken at all. */
export function binomTwoSidedP(k, n) {
  if (!Number.isInteger(k) || !Number.isInteger(n) || n <= 0 || k < 0 || k > n) return null;
  const L2 = Math.log(2);
  const tail = (from, to) => {
    let s = 0;
    for (let i = from; i <= to; i++) s += Math.exp(logChoose(n, i) - n * L2);
    return s;
  };
  return Math.min(1, 2 * Math.min(tail(0, k), tail(k, n)));
}

/* The night's central half of the raw lags, which is where a one-leg foot reads as credible. */
export function centralHalf(lags) {
  if (!lags.length) return { lo: null, hi: null };
  const xs = [...lags].sort((a, b) => a - b);
  const lo = quantile(xs, 0.25);
  const hi = quantile(xs, 0.75);
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : { lo: null, hi: null };
}

export function credibleCount(lags, band) {
  if (band.lo == null || band.hi == null) return null;
  return lags.filter((x) => x != null && x >= band.lo && x <= band.hi).length;
}

/* ── one night's call ────────────────────────────────────────────────────────────────────────── */
export function scoreNightPaired({ rawPairs, heldPairs, fs, rrMedianMs, rawIqrMs, heldIqrMs, matched, toward, away }) {
  const no = (reason) => ({ favours: null, reason, n: null, share: null, p: null });
  if (!Number.isFinite(fs) || fs <= 0) return no('the recording published no sample rate');
  if (rawPairs < MIN_PAIRS || heldPairs < MIN_PAIRS) return no(`a leg paired under ${MIN_PAIRS} beats (raw ${rawPairs}, held ${heldPairs})`);
  if (rawIqrMs == null || heldIqrMs == null) return no('a leg published no IQR');
  /* THE RR INTERVAL BOUNDS THE LAG, as section 3's bar measured. The guard is symmetric and names no
     winner, because a gapped R train breaks the pairing for both legs at once. */
  if (rrMedianMs != null && (rawIqrMs > rrMedianMs || heldIqrMs > rrMedianMs)) {
    return no(`a leg's lag IQR passes the night's median RR of ${Math.round(rrMedianMs)} ms, so the R-peak train has gaps`);
  }
  const n = toward + away;
  /* A NIGHT WHERE THE MASK MOVED NOTHING IS A DECISION, not an exclusion: the bar looked at every
     matched foot and found no lag to re-time. It reads as a tie, with the matched count beside it. */
  if (n === 0) return { favours: 'tie', reason: `no matched foot of ${matched} changed its distance to the median lag`, n: 0, share: null, p: null };
  const p = binomTwoSidedP(toward, n);
  const share = toward / n;
  if (p != null && p < P_MAX && share > 0.5) return { favours: 'held', reason: null, n, share, p };
  if (p != null && p < P_MAX && share < 0.5) return { favours: 'raw', reason: null, n, share, p };
  return { favours: 'tie', reason: null, n, share, p };
}

const runsOf = (p, stream) => readRunsSidecar(p, stream, {}).runsText;

export function runNightPaired(dir) {
  const pair = pairNight(dir);
  if (!pair) return { dir, reachable: false, reason: 'no ring PPG export beside an H10 ECG export' };
  if (pair.tooShort) return { dir, reachable: false, reason: `the best pair overlapped ${pair.overlapMin.toFixed(1)} min, under the floor` };
  const t0 = Math.max(pair.ecg.rec.t0Ms, pair.ppg.rec.t0Ms);
  const t1 = Math.min(pair.ecg.rec.t0Ms + pair.ecg.rec.durSec * 1000, pair.ppg.rec.t0Ms + pair.ppg.rec.durSec * 1000);
  const clip = (times) => Array.from(times).filter((t) => t >= t0 && t <= t1);
  const rTimes = clip(pair.ecg.rec.times);
  let held = null;
  try {
    held = ppgFootTimes(readFileSync(pair.ppg.path, 'utf8'), runsOf(pair.ppg.path, 'PPG'), { holdGaps: true });
  } catch (e) {
    /* ∅ The held leg refuses a recording whose rows are all markers. The night leaves with that reason. */
    return { dir, reachable: false, reason: `the held leg refused: ${(e && e.message) || e}` };
  }
  const rawFeet = clip(pair.ppg.rec.times);
  const heldFeet = clip(held.times);
  const rawLag = lagsAligned(rTimes, rawFeet);
  const heldLag = lagsAligned(rTimes, heldFeet);
  const rawSet = rawLag.filter((x) => x != null);
  const heldSet = heldLag.filter((x) => x != null);
  const target = medianOf(rawSet);
  const band = centralHalf(rawSet);
  const rrDiffs = [];
  for (let i = 1; i < rTimes.length; i++) rrDiffs.push(rTimes[i] - rTimes[i - 1]);
  const rrMedianMs = medianOf(rrDiffs);
  const fs = pair.ppg.rec.fs;
  const m = matchFeet(rawFeet, heldFeet, Number.isFinite(fs) && fs > 0 ? 500 / fs : Number.NaN);
  let toward = 0;
  let away = 0;
  let samePlace = 0;
  let unreadable = 0;
  const signedMs = [];
  for (const [i, j] of m.pairs) {
    if (rawLag[i] == null || heldLag[j] == null) {
      unreadable++;
      continue;
    }
    if (heldFeet[j] === rawFeet[i]) {
      samePlace++;
      continue;
    }
    signedMs.push(heldLag[j] - rawLag[i]);
    if (target == null) continue;
    const d = Math.abs(heldLag[j] - target) - Math.abs(rawLag[i] - target);
    if (d < 0) toward++;
    else if (d > 0) away++;
  }
  const call = scoreNightPaired({
    rawPairs: rawSet.length,
    heldPairs: heldSet.length,
    fs,
    rrMedianMs,
    rawIqrMs: iqrOf(rawSet),
    heldIqrMs: iqrOf(heldSet),
    matched: m.pairs.length,
    toward,
    away
  });
  const heldOnlyLags = m.onlyHeld.map((k) => heldLag[k]);
  const rawOnlyLags = m.onlyRaw.map((k) => rawLag[k]);
  return {
    dir,
    reachable: true,
    reason: call.reason,
    overlapMin: +pair.overlapMin.toFixed(1),
    fs,
    nR: rTimes.length,
    rrMedianMs,
    targetLagMs: target,
    centralHalfMs: band.lo == null ? null : [band.lo, band.hi],
    feet: { raw: rawFeet.length, held: heldFeet.length, matched: m.pairs.length, samePlace, moved: signedMs.length, unreadable },
    paired: { toward, away, n: call.n, share: call.share, p: call.p, medianSignedMs: medianOf(signedMs) },
    oneLeg: {
      heldOnly: m.onlyHeld.length,
      heldOnlyCredible: credibleCount(heldOnlyLags, band),
      rawOnly: m.onlyRaw.length,
      rawOnlyCredible: credibleCount(rawOnlyLags, band)
    },
    favours: call.favours
  };
}

/* ── the corpus verdict ──────────────────────────────────────────────────────────────────────── */
export function summarise(rows) {
  const s = { scored: 0, held: 0, raw: 0, tie: 0 };
  for (const r of rows) {
    if (!r.favours) continue;
    s.scored++;
    s[r.favours]++;
  }
  return { ...s, heldShare: s.scored ? s.held / s.scored : null };
}

export function buildVerdict({ rows, walked, unreachable, tree, commit }) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  /* THE OBJECT IS VALIDATED ON EVERY PATH, so a status the contract refuses never reaches a reader. */
  const mk = (o) => {
    const v = Verdict.make(o);
    const chk = Verdict.validate(v);
    if (!chk.ok) throw new Error(`mask-foot-paired-bar: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
    return v;
  };
  const s = summarise(rows);
  const eligible = rows.length;
  const checked = s.scored;
  const evidence = [TOOL, BRIEF, 'tools/mask-h10-offset-bar.mjs'];
  const criterion = { name: 'paired_sign_test_night_share', threshold: PASS_SHARE, unit: 'share', direction: 'gte' };
  const base = { gate: 'mask-foot-paired-bar', scope: 'internal', criterion, evidence, producedBy: producedByOf(TOOL, commit) };
  if (eligible === 0) {
    return mk({
      ...base,
      status: 'NOT_RUN',
      population: { checked: 0, eligible: 0, excluded: 0 },
      result: null,
      reason: `no directory under ${tree} holds a ring PPG export beside an H10 ECG export`
    });
  }
  const population = { checked, eligible, excluded: eligible - checked };
  const result = {
    ...s,
    minPairs: MIN_PAIRS,
    pMax: P_MAX,
    ecgAxis: 'counter',
    walked,
    unreachable,
    nights: rows
  };
  if (checked === 0) {
    return mk({
      ...base,
      status: 'UNDERPOWERED',
      population,
      result,
      reason: `no night of ${eligible} scored, because each fell out on the pair floor, the RR guard or an absent pairing`
    });
  }
  if (s.heldShare >= PASS_SHARE) return mk({ ...base, status: 'PASS', population, result, reason: null });
  if (s.heldShare > 0.5) {
    return mk({
      ...base,
      status: 'SHORTFALL',
      population,
      result,
      reason: `the held leg won ${s.held} of ${checked} scored night(s), over half and under the pre-stated ${(PASS_SHARE * 100).toFixed(1)} percent`
    });
  }
  return mk({
    ...base,
    status: 'FAIL',
    population,
    result,
    reason: `the held leg won ${s.held} of ${checked} scored night(s) (raw ${s.raw}, tie ${s.tie}), at or under half`
  });
}

export function summaryLine({ walked, eligible, scored, held, raw, tie, heldShare }) {
  const share = heldShare == null ? 'no scored night' : `${(heldShare * 100).toFixed(1)} percent held`;
  return `walked ${walked} dir(s) · ${eligible} candidate night(s) · ${scored} scored · held ${held}, raw ${raw}, tie ${tie} · ${share}`;
}

/* ── the selftest ────────────────────────────────────────────────────────────────────────────── */
/* Every leg runs on fabricated trains and fabricated snapshots, so the selftest reads no corpus. */
export function selftest() {
  const t = [];
  const ok = (what, pass) => ({ what, pass: !!pass });
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;

  /* the per-foot lag */
  const rT = [100, 1100, 2100];
  const lags = lagsAligned(rT, [50, 250, 1300, 3000]);
  t.push(ok('every foot takes one lag slot, so a pairing cannot shift', lags.length === 4));
  t.push(ok('a foot before the first R-peak reads null, never a lag', lags[0] === null));
  t.push(ok('a lag measures to the PRECEDING R-peak', lags[1] === 150 && lags[2] === 200));
  t.push(ok('a foot after the last R-peak still reads its lag', lags[3] === 900));
  t.push(
    ok(
      'a foot train with no R-peak at all reads all null',
      lagsAligned([], [10, 20]).every((x) => x === null)
    )
  );

  /* the matcher */
  const m = matchFeet([100, 200, 300], [102, 205, 400], 5);
  t.push(ok('two feet inside the tolerance pair up', m.pairs.length === 2 && m.pairs[0][0] === 0 && m.pairs[1][1] === 1));
  t.push(ok('a raw foot with no partner reads as one-leg', m.onlyRaw.length === 1 && m.onlyRaw[0] === 2));
  t.push(ok('and so does a held foot with no partner', m.onlyHeld.length === 1 && m.onlyHeld[0] === 2));
  t.push(ok('each held foot pairs at most once', new Set(m.pairs.map((x) => x[1])).size === m.pairs.length));
  const mBad = matchFeet([100], [100], Number.NaN);
  t.push(ok('a tolerance with no sample rate refuses the match', !mBad.usable && mBad.pairs.length === 0));

  /* the sign test */
  t.push(ok('the log binomial coefficient matches the exact count', near(Math.exp(logChoose(10, 5)), 252, 1e-6)));
  t.push(ok('an even split carries no evidence', binomTwoSidedP(5, 10) === 1));
  t.push(ok('ten of ten reads the exact two-sided tail', near(binomTwoSidedP(10, 10), 2 / 1024, 1e-12)));
  t.push(ok('the test is symmetric in the two directions', near(binomTwoSidedP(0, 10), binomTwoSidedP(10, 10), 1e-15)));
  t.push(ok('200 of 250 passes the pre-stated p bar', binomTwoSidedP(200, 250) < P_MAX));
  t.push(ok('an empty sign test reads null, never a p of one', binomTwoSidedP(0, 0) === null));

  /* the credibility band */
  const band = centralHalf([50, 10, 30, 40, 20]);
  t.push(ok('the central half brackets the median of an unsorted set', band.lo != null && band.lo <= 30 && band.hi >= 30));
  t.push(ok('a one-leg foot inside the band reads as credible', credibleCount([30, 100000, null], band) === 1));
  t.push(ok('an absent band reports no count, never a zero', credibleCount([30], centralHalf([])) === null));

  /* the night call */
  const base = { rawPairs: 1000, heldPairs: 1000, fs: 100, rrMedianMs: 1000, rawIqrMs: 60, heldIqrMs: 60, matched: 1000 };
  const held = scoreNightPaired({ ...base, toward: 200, away: 50 });
  t.push(ok('a night whose feet move toward the median favours the hold', held.favours === 'held' && held.p < P_MAX));
  t.push(ok('a night whose feet move away favours the raw leg', scoreNightPaired({ ...base, toward: 50, away: 200 }).favours === 'raw'));
  t.push(ok('a near-even night reads a tie, and names its share', scoreNightPaired({ ...base, toward: 10, away: 9 }).favours === 'tie'));
  const floor = scoreNightPaired({ ...base, rawPairs: 100, toward: 200, away: 50 });
  t.push(ok('a leg under the pair floor scores no night', floor.favours === null && /500/.test(floor.reason)));
  const guard = scoreNightPaired({ ...base, rawIqrMs: 1200, toward: 200, away: 50 });
  t.push(ok('a lag IQR over the median RR scores no night', guard.favours === null && /gaps/.test(guard.reason)));
  const still = scoreNightPaired({ ...base, toward: 0, away: 0 });
  t.push(ok('a night the mask never moved reads a tie with its matched count', still.favours === 'tie' && /1000/.test(still.reason)));
  t.push(ok('a recording with no sample rate scores no night', scoreNightPaired({ ...base, fs: null, toward: 9, away: 1 }).favours === null));

  /* the corpus verdict */
  const rowsOf = (list) => list.map((f) => ({ favours: f }));
  const vOf = (list) => buildVerdict({ rows: rowsOf(list), walked: list.length, unreachable: 0, tree: 'uploads/', commit: null });
  const pass = vOf(['held', 'held', 'raw']);
  t.push(ok('two thirds of the scored nights passes the pre-stated bar', pass.status === 'PASS'));
  t.push(ok('the pass carries its criterion, pre-stated before the run', pass.criterion.threshold === PASS_SHARE));
  t.push(ok('a bare majority falls short of the bar', vOf(['held', 'held', 'held', 'raw', 'raw']).status === 'SHORTFALL'));
  const fail = vOf(['held', 'raw', 'raw', 'raw']);
  t.push(ok('a minority of held nights fails', fail.status === 'FAIL' && /raw 3/.test(fail.reason)));
  const under = vOf([null, null]);
  t.push(ok('a corpus where no night scored reads UNDERPOWERED', under.status === 'UNDERPOWERED'));
  t.push(ok('and its population counts every night as excluded', under.population.excluded === 2 && under.population.checked === 0));
  const none = buildVerdict({ rows: [], walked: 0, unreachable: 0, tree: 'uploads/', commit: null });
  t.push(ok('a tree with no paired night reads NOT_RUN over an empty result', none.status === 'NOT_RUN' && none.result === null));
  const s4 = summarise(rowsOf(['held', 'held', 'raw', null]));
  t.push(ok('the summary counts only the scored nights', s4.scored === 3 && near(s4.heldShare, 2 / 3, 1e-12)));
  t.push(ok('the population arithmetic closes on every verdict', pass.population.checked + pass.population.excluded === pass.population.eligible));

  /* the corpus offer */
  const snapOf = (members, at) => ({
    ok: true,
    root: 'uploads/',
    reason: null,
    n: members.length,
    unit: 'nights',
    members,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: 'listPairedNights',
    ruleIsDefault: null,
    rejectedNightShaped: null,
    admittedNonNight: null,
    passedOver: null
  });
  const popOpts = { tool: TOOL, commit: null, commitReason: 'the selftest publishes no commit', at: '2026-12-11T00:00:00Z' };
  const steady = snapOf(['a', 'b'], '2026-12-11T00:00:00Z');
  const pvStable = populationVerdict(steady, snapOf(['a', 'b'], '2026-12-11T00:10:00Z'), popOpts);
  const pvMoved = populationVerdict(steady, snapOf(['a', 'b', 'c'], '2026-12-11T00:10:00Z'), popOpts);
  t.push(ok('the corpus lister carries a name the snapshot can publish', listPairedNights.name === 'listPairedNights'));
  t.push(ok('a steady offer reports a stable population', pvStable.status === 'PASS'));
  t.push(ok('a night that arrives mid-run reports movement', pvMoved.status === 'SHORTFALL'));
  t.push(ok('and the movement reason names what arrived', /1 arrived/.test(pvMoved.reason || '')));

  {
    /* THE EXIT CODE, THROUGH THE REAL CLI: a folder with no paired night exits 2 and says so. */
    const dir = mkdtempSync(join(tmpdir(), 'mask-empty-'));
    try {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--tree', dir], { encoding: 'utf8', timeout: 60000 });
      t.push(ok('an empty folder could not look, and exits 2', r.status === 2 && /could not look: /.test(r.stderr)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const fails = t.filter((x) => !x.pass).map((x) => x.what);
  console.log(fails.length ? `SELFTEST FAIL (${fails.length}/${t.length})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${t.length}/${t.length})`);
  return fails.length === 0;
}

/* ── the CLI ─────────────────────────────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valueOf = (f, dflt) => {
  const i = argv.indexOf(f);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};

function headCommit() {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

async function main() {
  refuseUnknownArgvOrExit(argv, { valued: ['--tree', '--limit', '--json'], boolean: ['--selftest', '--verdict-sample'] }, { tool: 'mask-foot-paired-bar' });
  if (has('--selftest')) process.exit(selftest() ? 0 : 1);
  if (has('--verdict-sample')) {
    const rows = [{ favours: 'held' }, { favours: 'held' }, { favours: 'raw' }];
    console.log(JSON.stringify(buildVerdict({ rows, walked: 3, unreachable: 0, tree: 'uploads/', commit: headCommit() }), null, 1));
    return;
  }
  const tree = valueOf('--tree', join(ROOT, 'uploads'));
  if (!existsSync(tree)) {
    console.error(`mask-foot-paired-bar: no tree at ${tree} — name one with --tree`);
    process.exit(2);
  }
  const limRaw = valueOf('--limit', null);
  const limit = limRaw === null ? null : Number(limRaw); // ∅ an absent cap reads null, never zero
  loadDsps();
  /* THE OFFER IS REPORTED, NEVER ASSUMED, as the section 3 tool does: two snapshots of the same
     lister bracket the run, so a night that arrives or leaves cannot read as one population. */
  const offerOf = () => snapshotEntries(tree, { list: listPairedNights, unit: 'nights' });
  const popBefore = offerOf();
  const dirs = walkTree(tree, limit);
  const rows = [];
  let unreachable = 0;
  for (const d of dirs) {
    const r = runNightPaired(d);
    if (!r.reachable) unreachable++;
    /* ∅ AN UNREACHABLE NIGHT STAYS IN THE POPULATION, as an excluded row carrying its reason. */
    rows.push(r);
  }
  const v = buildVerdict({ rows, walked: dirs.length, unreachable, tree, commit: headCommit() });
  const s = summarise(rows);
  console.log(JSON.stringify(v));
  console.log('');
  console.log(`▸ ${summaryLine({ walked: dirs.length, eligible: rows.length, ...s })}`);
  const population = populationVerdict(popBefore, offerOf(), { tool: TOOL, commit: headCommit(), evidence: [TOOL, BRIEF] });
  console.log(`POPULATION ${JSON.stringify(population)}`);
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`▸ offer ${popBefore.n} paired night(s) under the tree · ${dirs.length} walked · movement ${population.status}${population.reason ? ` — ${population.reason}` : ''}`);
  const out = valueOf('--json', null);
  if (out) {
    writeFileSync(out, `${JSON.stringify(v, null, 1)}\n`);
    console.log(`▸ wrote ${out}`);
  }
  /* No paired night means that this run examined nothing. A caller that reads the code alone sees no pass. */
  if (v.status === 'NOT_RUN') {
    console.error(`${TOOL}: could not look: ${v.reason}`);
    process.exitCode = 2;
  }
}

if (isCliEntry(import.meta.url)) await main();
