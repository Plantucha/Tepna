/* ════════════════════════════════════════════════════════════════════════════
 * tools/mask-h10-offset-bar.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE BAR OF `briefs/PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` SECTION 3, and nothing else.
 *
 * The question: does the PAT marker mask belong on by default? The ring's firmware inserts one `156`
 * row per detected beat, and `holdGaps: true` holds those rows over before any detection runs. Two
 * earlier bars could not decide it:
 *   · Wren's census measured MOVEMENT. A moved foot is not a wrong foot, so 338 failures sized the
 *     cost of the repair rather than its need.
 *   · A GEOMETRIC provenance bar reads chance or saturates. On one synthetic finger recording 9 of
 *     100 rounded feet sat on a marked sample against a 2.5 percent marked share, and the window
 *     from the previous foot to the next foot held a marked sample for 98 of 98 feet.
 *
 * So the referee is OUTSIDE the ring. The H10 R-peak is an independent fiducial, and no hold on the
 * ring's samples can reach it. Both streams carry the capture-host's own `Phone timestamp`, so the
 * two trains share one wall clock and need no inter-device acceleration alignment.
 *
 * 🔴 THE R-PEAK TRAIN IS TIMED ON THE DEVICE COUNTER, never as `t0 + i/fs`. Row
 * `2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock` measured the H10 at 130.027-130.033
 * samples per counter second worn and 129.92-130.00 off the strap, so an index-timed train walks by
 * up to seconds a night. This bar scores the offset IQR, which that walk would dominate.
 *
 * WHY THE IQR AND NOT THE MEDIAN. The foot-to-R offset carries the pulse transit plus the ring's own
 * transport latency, which are properties of the body and the link rather than of the mask. A leg
 * that times the same beats more consistently holds a TIGHTER offset spread, whatever its centre.
 *
 * CLI:
 *   node tools/mask-h10-offset-bar.mjs --selftest
 *   node tools/mask-h10-offset-bar.mjs --verdict-sample
 *   node tools/mask-h10-offset-bar.mjs --tree <corpus root> [--limit 20] [--json out.json]
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). It writes one file, at the path that
 * `--json` names, and that path resolves in the directory of the run. With no `--json` it writes no
 * file. The caller names the tree, so the tool takes no guard.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { populationVerdict, producedByOf, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { ecgRpeakTimes, loadDsps, ppgFootTimes, quantile } from './pat-matchrate-strict.mjs';
import { readRunsSidecar, VALIDITY_STATES, validityLine } from './trio-fold-validity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TOOL = 'tools/mask-h10-offset-bar.mjs';
const BRIEF = 'briefs/PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md';

/* ── the pre-stated constants, all of them from section 3 ──────────────────────────────────────── */
/* 🔴 THE 100-400 ms WINDOW OF SECTION 3 MEASURED OUT, and section 3.1 carries the replacement. On
   the 2026-08-14 night the foot-to-R lags read p25 566, p50 598 and p75 632 ms over a 1,146 ms
   median RR, so the whole distribution sat ABOVE the window. The window kept the 13 percent tail,
   10,787 of 13,035 feet counted above it, and the kept IQR read 156 ms inside a 300 ms window —
   the chance floor of `tools/pat-matchrate-strict.mjs`, measured as a property of the window.
   The centre is NOT the pulse transit alone: it carries the ring's own transport and processing
   latency, which is why the bar scores the SPREAD. These two constants therefore stay as a
   DIAGNOSTIC share, never as a filter, and no constant in this tool is fitted per night. */
export const DIAG_LO_MS = 100;
export const DIAG_HI_MS = 400;
export const MIN_PAIRS = 500;
export const MIN_OVERLAP_MIN = 20;
export const PASS_SHARE = 2 / 3;

/* ── one night, one leg: the foot-to-R offsets ─────────────────────────────────────────────────── */
/* Section 3 pairs each FOOT to the PRECEDING R-peak, which is the direction the physiology runs: a
   pulse arrives after the beat that made it. The two counts outside the window travel beside the
   kept ones, so a reader sees whether the window clipped the distribution rather than framing it.
   ∅ A foot before the first R-peak has no predecessor. It leaves as `noR`, never as a 0 ms offset. */
export function lagsToPrecedingR(rTimes, fTimes, lo = -Infinity, hi = Infinity) {
  const lags = [];
  let belowLo = 0,
    aboveHi = 0,
    noR = 0,
    i = 0;
  for (const f of fTimes) {
    while (i + 1 < rTimes.length && rTimes[i + 1] <= f) i++;
    if (!rTimes.length || rTimes[i] > f) {
      noR++;
      continue;
    }
    const lag = f - rTimes[i];
    if (lag < lo) belowLo++;
    else if (lag > hi) aboveHi++;
    else lags.push(lag);
  }
  return { lags, belowLo, aboveHi, noR };
}

/* ∅ `quantile` answers NaN over an empty train, and NaN is not an absence a reader can act on: it
   compares false against every threshold and prints as `null` through JSON, so the absence would
   arrive at the report either way and without its reason. Both helpers therefore return `null` for
   an empty train, and `scoreNight` reads that `null` as "this leg published no IQR". */
export function iqrOf(a) {
  if (!a.length) return null;
  const q1 = quantile(a, 0.25);
  const q3 = quantile(a, 0.75);
  return Number.isFinite(q1) && Number.isFinite(q3) ? q3 - q1 : null;
}

export function medianOf(a) {
  if (!a.length) return null;
  const m = quantile(a, 0.5);
  return Number.isFinite(m) ? m : null;
}

/* ── the two legs as two TRAINS of feet ───────────────────────────────────────────────────────── */
/* 🔴 A BUCKETED COMPARISON COUNTS BOUNDARY CROSSINGS, NOT MOVED FEET. The first version of this
   helper keyed each foot to a half-sample bucket, and on the 2026-08-14 night it read 35 percent of
   feet as differing while the median lag moved 0.58 ms. A sub-millisecond shift crosses a bucket
   edge for a share of the feet near that edge, so the measure reported its own grid. This version
   matches each foot to its NEAREST foot in the other leg and compares the distance against half a
   sample period, which is the finest move the grid can carry. */
export function footDiff(rawTimes, heldTimes, fs) {
  const none = { feet: null, onlyRaw: null, onlyHeld: null, diffFeet: null, diffShare: null, medianShiftMs: null };
  if (!Number.isFinite(fs) || fs <= 0) return none;
  const tolMs = 500 / fs;
  const A = Array.from(rawTimes).sort((a, b) => a - b);
  const B = Array.from(heldTimes).sort((a, b) => a - b);
  /* The nearest-neighbour distance from each foot of `X` to the train `Y`, by one forward scan. */
  const dists = (X, Y) => {
    const out = [];
    let j = 0;
    for (const x of X) {
      if (!Y.length) {
        out.push(Infinity);
        continue;
      }
      while (j + 1 < Y.length && Math.abs(Y[j + 1] - x) <= Math.abs(Y[j] - x)) j++;
      out.push(Math.abs(Y[j] - x));
    }
    return out;
  };
  const dA = dists(A, B);
  const dB = dists(B, A);
  const onlyRaw = dA.filter((d) => d > tolMs).length;
  const onlyHeld = dB.filter((d) => d > tolMs).length;
  const diffFeet = onlyRaw + onlyHeld;
  /* ∅ A SHARE OVER AN EMPTY RAW TRAIN IS `null`, never a 0 that reads as perfect agreement. */
  const diffShare = A.length ? diffFeet / A.length : null;
  const matched = dA.filter((d) => d <= tolMs);
  return { feet: A.length, onlyRaw, onlyHeld, diffFeet, diffShare, medianShiftMs: medianOf(matched) };
}

/* ── one night: which leg wins it ──────────────────────────────────────────────────────────────── */
/* ∅ A NIGHT UNDER THE PAIR FLOOR HAS NO WINNER, and `null` says so beside its reason. A tie is a
   measured outcome and reads `tie`: the two legs timed the same beats to within one sample, which no
   run can resolve. The margin is the night's own sample period, because a difference under one
   sample is an artefact of the grid rather than a fact about the mask. */
export function scoreNight({ rawPairs, heldPairs, rawIqrMs, heldIqrMs, fs, rrMedianMs }) {
  if (!Number.isFinite(fs) || fs <= 0) return { winner: null, reason: 'the recording published no sample rate' };
  if (rawPairs < MIN_PAIRS || heldPairs < MIN_PAIRS) {
    return { winner: null, reason: `a leg paired under ${MIN_PAIRS} beats (raw ${rawPairs}, held ${heldPairs})` };
  }
  if (rawIqrMs == null || heldIqrMs == null) return { winner: null, reason: 'a leg published no IQR' };
  /* 🔴 THE RR INTERVAL BOUNDS THE LAG, so an IQR above it proves the PAIRING broke, not the mask.
     `lagsToPrecedingR` measures each foot against the R-peak that precedes it, and that lag
     therefore sits inside one RR interval whenever the R train covers the foot. A gap in the R
     train breaks that: every foot inside the gap pairs with the stale peak before it, and the lag
     then runs to minutes. The corpus run of 2026-12-11 read exactly that shape — the five nights
     that did NOT tie carried IQRs of 728, 2143, 41729, 50480 and 84856 ms, against a median RR
     near one second. So those five nights decided the bar on a broken pairing. The guard is
     SYMMETRIC between the legs and it reads no winner, so it cannot favour either one. */
  if (rrMedianMs != null && (rawIqrMs > rrMedianMs || heldIqrMs > rrMedianMs)) {
    return {
      winner: null,
      reason: `a leg's lag IQR passes the night's median RR of ${Math.round(rrMedianMs)} ms, so the R-peak train has gaps`
    };
  }
  const marginMs = 1000 / fs;
  if (heldIqrMs <= rawIqrMs - marginMs) return { winner: 'held', reason: null, marginMs };
  if (rawIqrMs <= heldIqrMs - marginMs) return { winner: 'raw', reason: null, marginMs };
  return { winner: 'tie', reason: null, marginMs };
}

/* ── the population and the verdict ───────────────────────────────────────────────────────────── */
export function summarise(rows) {
  const scored = rows.filter((r) => r.winner === 'held' || r.winner === 'raw' || r.winner === 'tie');
  const held = scored.filter((r) => r.winner === 'held').length;
  const raw = scored.filter((r) => r.winner === 'raw').length;
  const tie = scored.filter((r) => r.winner === 'tie').length;
  /* ∅ A SHARE OVER NO SCORED NIGHT IS `null`, never a 0 a reader takes for a measured defeat. */
  const heldShare = scored.length ? held / scored.length : null;
  return { scored: scored.length, held, raw, tie, heldShare };
}

export function buildVerdict({ rows, walked, unreachable, tree, commit, unlisted = [] }) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const s = summarise(rows);
  const eligible = rows.length;
  const checked = s.scored;
  const excluded = eligible - checked;
  let status, reason;
  if (eligible === 0) {
    status = 'NOT_RUN';
    reason = `no directory under ${tree} paired a ring PPG export with an H10 ECG export over ${MIN_OVERLAP_MIN} minutes`;
  } else if (checked === 0) {
    status = 'UNDERPOWERED';
    reason = `no night of ${eligible} scored, because each fell out on the pair floor, the RR guard or an absent pairing`;
  } else if (s.heldShare >= PASS_SHARE) {
    status = 'PASS';
    reason = null;
  } else if (s.heldShare > 0.5) {
    status = 'SHORTFALL';
    reason = `the held leg won ${s.held} of ${checked} scored night(s) (raw ${s.raw}, tie ${s.tie}), a bare majority under the two-thirds bar`;
  } else {
    /* ∅ A SHARE AT OR UNDER HALF IS THREE DIFFERENT OUTCOMES, so the reason names all three counts.
       A corpus the raw leg WINS and a corpus of TIES both land here, and they say opposite things
       about the hold: the first reads a cost, and the second reads no measurable cost either way. */
    status = 'FAIL';
    reason = `the held leg won ${s.held} of ${checked} scored night(s) (raw ${s.raw}, tie ${s.tie}), at or under half`;
  }
  /* Shrike 2176 A4: a PASS over a tree with an unlisted directory is a PASS over part of it. */
  const nUnlisted = unlisted.length;
  if (nUnlisted && status === 'PASS') {
    status = 'SHORTFALL';
    reason = `${nUnlisted} directory(ies) under ${tree} could not be listed, so the nights they hold were never offered; the held leg won ${s.held} of ${checked} scored night(s) on the rest`;
  } else if (nUnlisted) reason += `; ${nUnlisted} directory(ies) under ${tree} could not be listed`;
  /* Shrike 2691 F2 and F3: a candidate export that did not stat, read or parse is input the run
     dropped, also when another candidate of that night paired. A PASS over one is a PASS over part
     of the offer, the same rule as an unlisted directory. */
  const nUnread = rows.reduce((a, r) => a + (Array.isArray(r.unreadCandidates) ? r.unreadCandidates.length : 0), 0);
  if (nUnread && status === 'PASS') {
    status = 'SHORTFALL';
    reason = `${nUnread} candidate export(s) did not stat, read or parse, so the pair of their night was chosen without them; the held leg won ${s.held} of ${checked} scored night(s)`;
  } else if (nUnread) reason += `; ${nUnread} candidate export(s) did not stat, read or parse`;
  const sidecars = sidecarTally(rows);
  const v = Verdict.make({
    gate: 'mask-h10-offset-bar',
    status,
    scope: 'internal',
    population: { checked, eligible, excluded },
    criterion: { name: 'held_leg_night_share', threshold: PASS_SHARE, unit: 'share', direction: 'gte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            ...s,
            minPairs: MIN_PAIRS,
            diagWindowMs: [DIAG_LO_MS, DIAG_HI_MS],
            lagWindow: null,
            ecgAxis: 'counter',
            walked,
            unreachable,
            unlisted: nUnlisted,
            unreadCandidates: nUnread,
            sidecars,
            nights: rows
          },
    evidence: [TOOL, BRIEF, 'tools/pat-matchrate-strict.mjs'],
    reason,
    producedBy: producedByOf(TOOL, commit)
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`mask-h10-offset-bar: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}

/* The validity sidecar states over every night, in the shared vocabulary, or null when no night read
   one. Shrike 2691 F3: an absent sidecar is validity UNKNOWN for that stream, so the count says how
   much of the run read its streams without one. It annotates; it does not refuse (§∅, coverage). */
export function sidecarTally(rows) {
  // a COUNT of streams per state: a state no stream reached is 0 streams, and the whole tally is null when no night read one
  const out = Object.fromEntries(VALIDITY_STATES.map((k) => [k, 0]));
  let any = false;
  for (const r of rows)
    for (const k of VALIDITY_STATES) {
      const n = r && r.sidecars && r.sidecars[k];
      if (Number.isFinite(n)) {
        out[k] += n;
        any = true;
      }
    }
  return any ? out : null;
}

export function summaryLine({ walked, eligible, scored, held, raw, tie, heldShare }) {
  const share = heldShare == null ? 'no scored night, so no share' : `${(heldShare * 100).toFixed(1)} percent held`;
  return `walked ${walked} dir(s) · ${eligible} candidate night(s) · ${scored} scored · held ${held}, raw ${raw}, tie ${tie} · ${share}`;
}

/* ── night discovery ──────────────────────────────────────────────────────────────────────────── */
/* A night is dozens of fragments, because a BLE link drops and reconnects. Taking the first file of
   each device would pair two recordings that never overlapped, and the offsets would read as a
   measured negative rather than as a harness fault. So the largest few fragments of each device are
   parsed, and the pair with the longest true overlap wins — the same rule
   `tools/pat-matchrate-strict.mjs` follows, and parts stay unmerged there too. */
/* THE RING WRITES TWO PPG FILES. `_PPG.txt` carries the three LEDs this bar reads feet from, and
   `_PPG2W.txt` carries the second wavelength, which is another stream. The pattern named a
   digit-suffixed `_PPG<n>.txt` that no writer emits, so the selftest compared against a tag the
   capture-filename census could not find in the writer (2026-12-11). */
export const RING_RE = /^wellue_.*_ppg\.txt$/i;
export const ECG_RE = /_ecg\.txt$/i;
const CANDIDATES = 4;

/* Shrike 2691 F3: a file that does not stat has no size to rank by. Before, it ranked as size 0, and
   the cut below could drop it with no word. Now it leaves the ranking and its name goes to `failed`. */
export function biggest(dir, re, n, failed = null) {
  const out = [];
  for (const f of readdirSync(dir).filter((x) => re.test(x))) {
    const p = join(dir, f);
    try {
      out.push({ f: p, size: statSync(p).size });
    } catch (e) {
      if (failed)
        failed.push(
          `${f}: stat failed: ${String((e && e.message) || e)
            .split('\n')[0]
            .slice(0, 120)}`
        );
    }
  }
  return out.sort((a, b) => b.size - a.size).slice(0, n);
}

/* Shrike 2691 F3: `tally` counts the sidecar state of each stream read, so a night publishes how
   many of its streams read without a sidecar. The held re-read in `runNight` passes none, because
   `pairNight` already counted that file. */
const runsOf = (p, stream, tally = null) => readRunsSidecar(p, stream, tally ? { tally } : {}).runsText;

/* THE RAW LEG READS THE RAW FEET. `ppgFootTimes` holds the marker gaps by DEFAULT, so a bare call
   read the held feet, and both bars then compared the held mask against itself (Shrike report 1045
   S1). The raw leg opts out explicitly. The readers are injectable only so the selftest can read the
   options this call site passes, which no fixture-free leg could otherwise pin. */
// The default reader is a wrapper that CALLS ecgRpeakTimes, so the PAT ECG-axis census in
// tests/dex-tests.js still counts this file as a caller and reads its pinned axis at the call site.
export function pairNight(dir, { ecgTimes = (text, o) => ecgRpeakTimes(text, o), footTimes = ppgFootTimes } = {}) {
  /* Shrike 2625: a file that did not read or parse is named in `failed`. Before, the catch returned
     null, and the night read "no ring PPG export beside an H10 ECG export", which was false.
     Shrike 2691 F2: `failed` now travels on EVERY return, also when another candidate pairs. */
  const failed = [];
  const sidecars = {};
  const ecgs = biggest(dir, ECG_RE, CANDIDATES, failed);
  const rings = biggest(dir, RING_RE, CANDIDATES, failed);
  if (!ecgs.length || !rings.length) return failed.length ? { unread: true, failed, sidecars } : null;
  const read = (list, fn, kind) =>
    list
      .map((c) => {
        try {
          const rec = fn(readFileSync(c.f, 'utf8'), c.f);
          if (rec && rec.t0Ms != null) return { path: c.f, rec };
          failed.push(`${kind} ${basename(c.f)}: parsed no stamped record`);
          return null;
        } catch (e) {
          failed.push(
            `${kind} ${basename(c.f)}: ${String((e && e.message) || e)
              .split('\n')[0]
              .slice(0, 120)}`
          );
          return null;
        }
      })
      .filter(Boolean);
  /* AXIS, DECLARED 2026-12-11 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
     The bar compares one mask against another over ONE R-peak train, so a flip of the program
     default would move both legs together. The lag numbers this tool publishes do not: an IQR
     reads the axis it was timed on. So the counter axis is pinned here, which is the value the
     default carries today, and the published IQRs stay the numbers a reader can reproduce. */
  const E = read(ecgs, (text, p) => ecgTimes(text, { runsText: runsOf(p, 'ECG', sidecars), axis: 'counter' }), 'ECG');
  const P = read(rings, (text, p) => footTimes(text, runsOf(p, 'PPG', sidecars), { holdGaps: false }), 'PPG');
  if (!E.length || !P.length) return { unread: true, failed, sidecars };
  let best = null;
  for (const e of E)
    for (const p of P) {
      const s = Math.max(e.rec.t0Ms, p.rec.t0Ms);
      const end = Math.min(e.rec.t0Ms + e.rec.durSec * 1000, p.rec.t0Ms + p.rec.durSec * 1000);
      const min = (end - s) / 60000;
      if (min > (best ? best.overlapMin : 0)) best = { ecg: e, ppg: p, overlapMin: min };
    }
  if (!best) return { noOverlap: true, failed, sidecars };
  return best.overlapMin >= MIN_OVERLAP_MIN ? { ...best, failed, sidecars } : { ...best, failed, sidecars, tooShort: true };
}

export function runNight(dir, readers = {}) {
  const pair = pairNight(dir, readers);
  if (!pair) return { dir, reachable: false, reason: 'no ring PPG export beside an H10 ECG export' };
  /* Shrike 2691 F2: each row names the candidates that did not stat, read or parse, and the verdict
     counts them. An unreachable row names them in its reason too. */
  const un = { unreadCandidates: pair.failed, sidecars: pair.sidecars };
  const also = pair.failed.length ? `; ${pair.failed.length} candidate(s) did not stat, read or parse: ${pair.failed.slice(0, 3).join(' · ')}` : '';
  if (pair.unread) return { dir, reachable: false, reason: `an export did not read or parse: ${pair.failed.slice(0, 3).join(' · ')}`, ...un };
  if (pair.noOverlap) return { dir, reachable: false, reason: `the H10 ECG and ring PPG exports do not overlap in time${also}`, ...un };
  if (pair.tooShort) {
    return { dir, reachable: false, reason: `the best pair overlapped ${pair.overlapMin.toFixed(1)} min, under ${MIN_OVERLAP_MIN}${also}`, ...un };
  }
  /* 🔴 BOTH TRAINS ARE CLIPPED TO THE OVERLAP, and the first run without this clip reported the
     reason to keep it. One night's ring fragment ran 251 minutes against a shorter ECG fragment, so
     every foot past the last R-peak paired with that stale peak: 18,896 of 21,168 feet counted above
     the window, and the kept lags filled it almost uniformly (IQR 156 ms in a 300 ms window). That
     is the chance floor `tools/pat-matchrate-strict.mjs` documents, measured here as a property of
     the window rather than of the mask. A foot with no R-peak inside the overlap leaves as `noR`. */
  const t0 = Math.max(pair.ecg.rec.t0Ms, pair.ppg.rec.t0Ms);
  const t1 = Math.min(pair.ecg.rec.t0Ms + pair.ecg.rec.durSec * 1000, pair.ppg.rec.t0Ms + pair.ppg.rec.durSec * 1000);
  const clip = (times) => Array.from(times).filter((t) => t >= t0 && t <= t1);
  const rTimes = clip(pair.ecg.rec.times);
  let held = null;
  try {
    held = ppgFootTimes(readFileSync(pair.ppg.path, 'utf8'), runsOf(pair.ppg.path, 'PPG'), { holdGaps: true });
  } catch (e) {
    /* ∅ The held leg refuses a recording whose rows are all markers. The night leaves with that reason. */
    return { dir, reachable: false, reason: `the held leg refused: ${(e && e.message) || e}`, ...un };
  }
  const legOf = (times) => {
    /* The lag set is UNWINDOWED, because the lag to the PRECEDING R-peak is already bounded by that
       night's own RR interval. The IQR is robust to the tail a dropped beat makes, so no filter is
       owed, and a filter is what biased the first run. */
    const l = lagsToPrecedingR(rTimes, clip(times));
    const inDiag = l.lags.filter((x) => x >= DIAG_LO_MS && x <= DIAG_HI_MS).length;
    return { pairs: l.lags.length, medianMs: medianOf(l.lags), iqrMs: iqrOf(l.lags), inDiagWindow: inDiag, noR: l.noR };
  };
  /* The median RR comes from the CLIPPED R train, so it describes the stretch the legs are read on. */
  const rrDiffs = [];
  for (let i = 1; i < rTimes.length; i++) rrDiffs.push(rTimes[i] - rTimes[i - 1]);
  const rrMedianMs = medianOf(rrDiffs);
  const rawLeg = legOf(pair.ppg.rec.times);
  const heldLeg = legOf(held.times);
  const fs = pair.ppg.rec.fs;
  const fd = footDiff(clip(pair.ppg.rec.times), clip(held.times), fs);
  const call = scoreNight({
    rawPairs: rawLeg.pairs,
    heldPairs: heldLeg.pairs,
    rawIqrMs: rawLeg.iqrMs,
    heldIqrMs: heldLeg.iqrMs,
    fs,
    rrMedianMs
  });
  return {
    dir,
    reachable: true,
    reason: call.reason,
    overlapMin: +pair.overlapMin.toFixed(1),
    fs,
    nR: rTimes.length,
    rrMedianMs,
    overlapT0Ms: t0,
    gapSamples: held.gapSamplesHeld ?? null,
    footDiff: fd,
    raw: rawLeg,
    held: heldLeg,
    winner: call.winner,
    ...un
  };
}

/* Shrike 2176 A4: a directory the walk could not list is named in `unlisted`, because the nights it
   holds were never offered and a verdict over the rest is a verdict over part of the tree. */
export function walkTree(tree, limit, unlisted = null, readdir = (d) => readdirSync(d, { withFileTypes: true })) {
  const out = [];
  const stack = [tree];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try {
      entries = readdir(d);
    } catch (e) {
      if (unlisted)
        unlisted.push(
          `${d}: ${String((e && e.message) || e)
            .split('\n')[0]
            .slice(0, 120)}`
        );
      continue;
    }
    if (entries.some((e) => e.isFile() && RING_RE.test(e.name)) && entries.some((e) => e.isFile() && ECG_RE.test(e.name))) {
      out.push(d);
      if (limit !== null && out.length >= limit) break;
    }
    for (const e of entries) if (e.isDirectory()) stack.push(join(d, e.name));
  }
  return out;
}

/* THE LISTER IS THE RULE for this population, and `snapshotEntries` publishes its NAME, so it is
   a declared function and never an inline arrow. Members are relative to the tree, because a
   member name travels into a published verdict. */
export function listPairedNights(tree) {
  const cut = tree.endsWith('/') ? tree.length : tree.length + 1;
  return walkTree(tree, null).map((d) => (d.startsWith(tree) ? d.slice(cut) : d));
}

/* ── the selftest ─────────────────────────────────────────────────────────────────────────────── */
const ok = (what, cond) => ({ what, pass: !!cond });

export function selftest() {
  const t = [];
  const R = [1000, 2000, 3000];
  t.push(ok('a foot 250 ms after its R-peak is kept', lagsToPrecedingR(R, [1250]).lags[0] === 250));
  t.push(ok('a foot at the low edge is kept', lagsToPrecedingR(R, [1100], 100, 400).lags.length === 1));
  t.push(ok('a foot at the high edge is kept', lagsToPrecedingR(R, [1400], 100, 400).lags.length === 1));
  t.push(ok('a foot 99 ms after its R-peak counts below the window', lagsToPrecedingR(R, [1099], 100, 400).belowLo === 1));
  t.push(ok('a foot 401 ms after its R-peak counts above the window', lagsToPrecedingR(R, [1401], 100, 400).aboveHi === 1));
  t.push(ok('a lag over the window is not kept', lagsToPrecedingR(R, [1401], 100, 400).lags.length === 0));
  t.push(ok('a foot before the first R-peak leaves as noR', lagsToPrecedingR(R, [900]).noR === 1));
  t.push(ok('a foot before the first R-peak is no 0 ms offset', lagsToPrecedingR(R, [900]).lags.length === 0));
  t.push(ok('the PRECEDING R-peak wins, never the next one', lagsToPrecedingR(R, [2200]).lags[0] === 200));
  t.push(ok('every R-peak may serve a foot', lagsToPrecedingR(R, [1200, 2200, 3200]).lags.length === 3));
  t.push(ok('an empty R train keeps nothing', lagsToPrecedingR([], [1200]).lags.length === 0));
  t.push(ok('an empty R train counts the foot as noR', lagsToPrecedingR([], [1200]).noR === 1));

  t.push(ok('the IQR of a constant train is 0', iqrOf([5, 5, 5, 5]) === 0));
  t.push(ok('an empty train publishes no IQR', iqrOf([]) === null));
  t.push(ok('the IQR of 1 to 5 reads 2', iqrOf([1, 2, 3, 4, 5]) === 2));

  const base = { rawPairs: 900, heldPairs: 900, fs: 100 };
  t.push(ok('a tighter held leg wins the night', scoreNight({ ...base, rawIqrMs: 40, heldIqrMs: 20 }).winner === 'held'));
  t.push(ok('a tighter raw leg wins the night', scoreNight({ ...base, rawIqrMs: 20, heldIqrMs: 40 }).winner === 'raw'));
  t.push(ok('a sub-sample difference reads tie', scoreNight({ ...base, rawIqrMs: 20, heldIqrMs: 19.5 }).winner === 'tie'));
  t.push(ok('a difference of exactly one sample wins', scoreNight({ ...base, rawIqrMs: 20, heldIqrMs: 10 }).winner === 'held'));
  t.push(ok('the margin is the sample period', scoreNight({ ...base, rawIqrMs: 20, heldIqrMs: 10 }).marginMs === 10));
  const idT = [1000, 2000, 3000, 4000];
  t.push(ok('two identical trains differ on no foot', footDiff(idT, idT, 125).diffFeet === 0));
  t.push(ok('the diff publishes its own denominator', footDiff(idT, idT, 125).feet === 4));
  t.push(ok('one moved foot reads as two differing feet', footDiff(idT, [1000, 2000, 3000, 9000], 125).diffFeet === 2));
  t.push(ok('one added foot reads as one differing foot', footDiff(idT, [...idT, 5000], 125).diffFeet === 1));
  t.push(ok('a sub-sample move reads as the same foot', footDiff(idT, [1000, 2000, 3000, 4001], 125).diffFeet === 0));
  t.push(ok('a sub-sample move still publishes its shift', footDiff([1000, 2000], [1001, 2001], 125).medianShiftMs === 1));
  t.push(ok('a shift over half a sample reads as a differing foot', footDiff([1000], [1005], 125).diffFeet === 2));
  t.push(ok('an empty held train differs on every raw foot', footDiff(idT, [], 125).diffFeet === 4));
  t.push(ok('two identical trains publish a zero shift', footDiff(idT, idT, 125).medianShiftMs === 0));
  t.push(ok('an empty raw train publishes no diff share', footDiff([], idT, 125).diffShare === null));
  t.push(ok('an absent sample rate publishes no diff', footDiff(idT, idT, 0).diffFeet === null));
  t.push(ok('an IQR over the median RR has no winner', scoreNight({ ...base, rawIqrMs: 41729, heldIqrMs: 41739, rrMedianMs: 980 }).winner === null));
  t.push(ok('the RR guard names the RR it read', /median RR of 980 ms/.test(scoreNight({ ...base, rawIqrMs: 41729, heldIqrMs: 41739, rrMedianMs: 980 }).reason)));
  t.push(ok('the RR guard reads one broken leg as broken', scoreNight({ ...base, rawIqrMs: 40, heldIqrMs: 5000, rrMedianMs: 980 }).winner === null));
  t.push(ok('an absent RR leaves the guard asleep', scoreNight({ ...base, rawIqrMs: 41729, heldIqrMs: 41729, rrMedianMs: null }).winner === 'tie'));
  t.push(ok('an IQR under the median RR still scores', scoreNight({ ...base, rawIqrMs: 40, heldIqrMs: 20, rrMedianMs: 980 }).winner === 'held'));
  t.push(ok('a night under the pair floor has no winner', scoreNight({ ...base, heldPairs: 499, rawIqrMs: 40, heldIqrMs: 1 }).winner === null));
  t.push(ok('that night names the floor in its reason', /under 500 beats/.test(scoreNight({ ...base, heldPairs: 499, rawIqrMs: 40, heldIqrMs: 1 }).reason)));
  t.push(ok('a rateless recording has no winner', scoreNight({ ...base, fs: null, rawIqrMs: 40, heldIqrMs: 1 }).winner === null));
  t.push(ok('an absent IQR has no winner', scoreNight({ ...base, rawIqrMs: null, heldIqrMs: 1 }).winner === null));

  const rows = [{ winner: 'held' }, { winner: 'held' }, { winner: 'raw' }, { winner: null }];
  const s = summarise(rows);
  t.push(ok('a scored count excludes the nulled night', s.scored === 3));
  t.push(ok('a held share counts only scored nights', Math.abs(s.heldShare - 2 / 3) < 1e-12));
  t.push(ok('a tie counts as scored', summarise([{ winner: 'tie' }]).scored === 1));
  t.push(ok('no scored night publishes no share', summarise([{ winner: null }]).heldShare === null));

  const vOf = (rws) => buildVerdict({ rows: rws, walked: rws.length, unreachable: 0, tree: 'uploads/', commit: null });
  const mk = (w, n) => Array.from({ length: n }, () => ({ winner: w }));
  const vPass = vOf([...mk('held', 2), ...mk('raw', 1)]);
  t.push(ok('two thirds held reads PASS', vPass.status === 'PASS'));
  t.push(ok('a PASS carries no reason', vPass.reason === null));
  t.push(ok('the population adds up', vPass.population.checked + vPass.population.excluded === vPass.population.eligible));
  t.push(ok('the criterion names the share', vPass.criterion.name === 'held_leg_night_share'));
  t.push(ok('the criterion is pre-stated at two thirds', vPass.criterion.threshold === PASS_SHARE));
  t.push(ok('the verdict evidence names the brief', vPass.evidence.includes(BRIEF)));
  t.push(ok('the result names the counter axis', vPass.result.ecgAxis === 'counter'));
  t.push(ok('the result publishes no lag window', vPass.result.lagWindow === null));
  t.push(ok('a default call windows nothing', lagsToPrecedingR(R, [1900]).lags[0] === 900));
  const vShort = vOf([...mk('held', 3), ...mk('raw', 2)]);
  t.push(ok('a bare majority reads SHORTFALL', vShort.status === 'SHORTFALL'));
  t.push(ok('a SHORTFALL names the count', /3 of 5/.test(vShort.reason)));
  const vFail = vOf([...mk('held', 1), ...mk('raw', 1)]);
  t.push(ok('a half share reads FAIL', vFail.status === 'FAIL'));
  t.push(ok('a FAIL names the tie count', /tie 0/.test(vFail.reason)));
  const vUnl = buildVerdict({ rows: [...mk('held', 2), ...mk('raw', 1)], walked: 3, unreachable: 0, tree: 'uploads/', commit: null, unlisted: ['/u/x: EACCES'] });
  t.push(ok('a PASS over a tree with an unlisted directory reads SHORTFALL', vUnl.status === 'SHORTFALL' && /could not be listed/.test(vUnl.reason)));
  t.push(ok('the result counts the unlisted directories', vUnl.result.unlisted === 1));
  const de = (name, dir) => ({ name, isFile: () => !dir, isDirectory: () => dir });
  const unl = [];
  walkTree('/t', null, unl, (d) => {
    if (d === '/t') return [de('a', true), de('b', true)];
    if (d === '/t/a') return [];
    throw new Error('EACCES: denied');
  });
  t.push(ok('the walk names a directory it could not list', unl.length === 1 && /^\/t\/b: EACCES/.test(unl[0])));
  /* 🔴 A ONE-SIDED CRITERION STAYS DECISIVE UNDER TIES, so a tie-heavy corpus reads FAIL and not
     UNDERPOWERED. An earlier draft read a tie sweep as UNDERPOWERED, and the corpus run showed how
     brittle that is: one night of 95 went to the raw leg, and that one night would have flipped the
     status. The question is whether the HOLD wins two thirds, a held share of 0 answers it, and the
     reason carries the tie count for the reader. Section 3.2 of the brief holds the reversal. */
  /* THE POPULATION PRIMITIVE IS THE FLEET'S, so these legs pin how this tool feeds it: the lister
     carries a name a verdict can publish, and a night that arrives mid-run reads as movement. */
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
  const pvStable = populationVerdict(snapOf(['a', 'b'], '2026-12-11T00:00:00Z'), snapOf(['a', 'b'], '2026-12-11T00:10:00Z'), popOpts);
  const pvMoved = populationVerdict(snapOf(['a', 'b'], '2026-12-11T00:00:00Z'), snapOf(['a', 'b', 'c'], '2026-12-11T00:10:00Z'), popOpts);
  t.push(ok('the corpus lister carries a name the snapshot can publish', listPairedNights.name === 'listPairedNights'));
  t.push(ok('a steady offer reports a stable population', pvStable.status === 'PASS'));
  t.push(ok('a night that arrives mid-run reports movement', pvMoved.status === 'SHORTFALL'));
  t.push(ok('and the movement reason names what arrived', /1 arrived/.test(pvMoved.reason || '')));
  t.push(ok('the movement population counts the arrival as excluded', pvMoved.population.excluded === 1));

  const vTies = vOf(mk('tie', 95));
  t.push(ok('a tie sweep stays decisive under a one-sided bar', vTies.status === 'FAIL'));
  t.push(ok('a tie sweep names every tie', /tie 95/.test(vTies.reason)));
  const vUnder = vOf(mk(null, 4));
  t.push(ok('no scored night reads UNDERPOWERED', vUnder.status === 'UNDERPOWERED'));
  t.push(ok('an UNDERPOWERED run excludes every night', vUnder.population.excluded === 4));
  const vNone = vOf([]);
  t.push(ok('no paired night reads NOT_RUN', vNone.status === 'NOT_RUN'));
  t.push(ok('a NOT_RUN publishes no result', vNone.result === null));

  t.push(ok('a three-LED ring export matches the ring pattern', RING_RE.test('Wellue_ONRing-S_SN01_0C301E3F_PPG.txt')));
  t.push(ok('a second-wavelength export is no three-LED stream', !RING_RE.test('Wellue_ONRing-S_SN01_0C301E3F_PPG2W.txt')));
  t.push(ok('a ring RUNS sidecar is no ring stream', !RING_RE.test('Wellue_ONRing-S_SN01_0C301E3F_PPGRUNS.txt')));
  t.push(ok('a ring SEAMS sidecar is no ring stream', !RING_RE.test('Wellue_ONRing-S_SN01_0C301E3F_PPGSEAMS.txt')));
  t.push(ok('a Verity PPG is no ring stream', !RING_RE.test('Polar_Verity_Sense_AAAA_PPG.txt')));
  t.push(ok('an ECG export matches the ECG pattern', ECG_RE.test('Polar_H10_AAAA_ECG.txt')));
  t.push(ok('an ECG RUNS sidecar is no ECG stream', !ECG_RE.test('Polar_H10_AAAA_ECGRUNS.txt')));

  const line = summaryLine({ walked: 102, eligible: 40, scored: 30, held: 20, raw: 8, tie: 2, heldShare: 20 / 30 });
  t.push(ok('the summary line names the walked count', /walked 102 dir/.test(line)));
  t.push(ok('the summary line names the share', /66\.7 percent held/.test(line)));
  t.push(ok('no scored night prints no share', /no scored night/.test(summaryLine({ walked: 1, eligible: 0, scored: 0, held: 0, raw: 0, tie: 0, heldShare: null }))));

  {
    /* The raw leg of `pairNight` must ask for the RAW feet. Spies stand in for both readers, so the
       leg reads the options the call site passes, not a value two readers could both return. */
    const dir = mkdtempSync(join(tmpdir(), 'mask-pair-'));
    try {
      writeFileSync(join(dir, 'h10_AAAA_ECG.txt'), 'x');
      writeFileSync(join(dir, 'wellue_AAAA_PPG.txt'), 'x');
      const seen = [];
      const rec = { t0Ms: 0, durSec: 3600, times: [] };
      const pair = pairNight(dir, {
        ecgTimes: () => rec,
        footTimes: (_text, _runs, opts) => {
          seen.push(opts);
          return rec;
        }
      });
      t.push(ok('pairNight pairs the two spied files', pair && pair.overlapMin === 60 && !pair.tooShort));
      t.push(ok('the raw leg asks for the raw feet (holdGaps false)', seen.length === 1 && seen[0] && seen[0].holdGaps === false));
      /* Shrike 2625: a read or parse failure is named, never "no ring PPG export". */
      const boom = runNight(dir, {
        ecgTimes: () => {
          throw new Error('bad ECG');
        },
        footTimes: () => rec
      });
      t.push(
        ok('2625 · an ECG export that throws is named with its error', !boom.reachable && /did not read or parse/.test(boom.reason) && /ECG h10_AAAA_ECG\.txt: bad ECG/.test(boom.reason), boom.reason)
      );
      const blank = runNight(dir, { ecgTimes: () => rec, footTimes: () => null });
      t.push(ok('2625 · a PPG export that parses no stamped record is named', !blank.reachable && /PPG wellue_AAAA_PPG\.txt: parsed no stamped record/.test(blank.reason), blank.reason));
      const apart = runNight(dir, { ecgTimes: () => rec, footTimes: () => ({ t0Ms: 7200000, durSec: 60, times: [] }) });
      t.push(ok('2625 · two exports that do not overlap say so', !apart.reachable && /do not overlap/.test(apart.reason), apart.reason));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  {
    /* Shrike 2691 F2 and F3, on disk. One ECG pairs; a second ECG does not parse, and a third is a
       dangling link that does not stat. Both names travel on the pair, and the verdict counts them. */
    const dir = mkdtempSync(join(tmpdir(), 'mask-2691-'));
    try {
      writeFileSync(join(dir, 'h10_AAAA_ECG.txt'), 'xx');
      writeFileSync(join(dir, 'h10_BBBB_ECG.txt'), 'x');
      symlinkSync(join(dir, 'gone'), join(dir, 'h10_CCCC_ECG.txt'));
      writeFileSync(join(dir, 'wellue_AAAA_PPG.txt'), 'x');
      const rec = { t0Ms: 0, durSec: 3600, times: [] };
      const readers = { ecgTimes: (text) => (text === 'xx' ? rec : null), footTimes: () => rec };
      const pair = pairNight(dir, readers);
      t.push(ok('2691 · the good ECG still pairs', pair && pair.ecg && /h10_AAAA_ECG/.test(pair.ecg.path) && !pair.tooShort));
      t.push(
        ok(
          '2691 · a candidate that fails beside a pair is named',
          pair && pair.failed.length === 2 && pair.failed[0].startsWith('h10_CCCC_ECG.txt: stat failed: ') && pair.failed[1] === 'ECG h10_BBBB_ECG.txt: parsed no stamped record',
          pair && pair.failed
        )
      );
      t.push(ok('2691 · a stat failure leaves the ranking', biggest(dir, ECG_RE, 4).length === 2));
      t.push(ok('2691 · each stream read counts its sidecar state', pair && pair.sidecars.absent === 3 && Object.keys(pair.sidecars).length === 1, pair && pair.sidecars));
      writeFileSync(join(dir, 'h10_AAAA_ECGRUNS.txt'), '# runs\n');
      const pair2 = pairNight(dir, readers);
      t.push(ok('2691 · a sidecar on disk counts as its own state', pair2 && pair2.sidecars.absent === 2 && Object.values(pair2.sidecars).reduce((x, y) => x + y, 0) === 3, pair2 && pair2.sidecars));
      const short = runNight(dir, { ecgTimes: (text) => (text === 'xx' ? { t0Ms: 0, durSec: 60, times: [] } : null), footTimes: () => rec });
      t.push(
        ok(
          '2691 · an unreachable row names its failed candidates',
          !short.reachable && /under 20; 2 candidate\(s\) did not stat, read or parse: h10_CCCC_ECG\.txt: stat failed/.test(short.reason) && short.unreadCandidates.length === 2,
          short.reason
        )
      );
      const apart2 = runNight(dir, { ecgTimes: (text) => (text === 'xx' ? rec : null), footTimes: () => ({ t0Ms: 7200000, durSec: 60, times: [] }) });
      t.push(ok('2691 · a no-overlap row names its failed candidates', /do not overlap in time; 2 candidate/.test(apart2.reason) && apart2.unreadCandidates.length === 2, apart2.reason));
      rmSync(join(dir, 'h10_AAAA_ECG.txt'));
      rmSync(join(dir, 'h10_BBBB_ECG.txt'));
      const statOnly = pairNight(dir, { ecgTimes: () => rec, footTimes: () => rec });
      t.push(ok('2691 · a leg with only a file that does not stat reads unread', statOnly && statOnly.unread === true && /h10_CCCC_ECG\.txt: stat failed/.test(statOnly.failed[0]), statOnly));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const held3 = [{ winner: 'held' }, { winner: 'held' }, { winner: 'held' }];
    const vOk = buildVerdict({ rows: held3, walked: 3, unreachable: 0, tree: 'uploads/', commit: null });
    t.push(ok('2691 · a run with no failed candidate stays PASS and counts 0', vOk.status === 'PASS' && vOk.result.unreadCandidates === 0 && vOk.result.sidecars === null));
    const rowsBad = [{ winner: 'held', unreadCandidates: ['a: x'], sidecars: { absent: 2 } }, { winner: 'held', unreadCandidates: [], sidecars: { read: 2, absent: 1 } }, { winner: 'held' }];
    const vBad = buildVerdict({ rows: rowsBad, walked: 3, unreachable: 0, tree: 'uploads/', commit: null });
    t.push(ok('2691 · a PASS over a failed candidate reads SHORTFALL', vBad.status === 'SHORTFALL' && /^1 candidate export\(s\) did not stat, read or parse/.test(vBad.reason), vBad.reason));
    t.push(ok('2691 · the verdict counts the failed candidates', vBad.result.unreadCandidates === 1));
    t.push(
      ok(
        '2691 · the verdict sums the sidecar states',
        vBad.result.sidecars && vBad.result.sidecars.absent === 3 && vBad.result.sidecars.read === 2 && vBad.result.sidecars.unreadable === 0,
        vBad.result.sidecars
      )
    );
    const vFail = buildVerdict({ rows: [{ winner: 'raw', unreadCandidates: ['a: x', 'b: y'] }], walked: 1, unreachable: 0, tree: 'uploads/', commit: null });
    t.push(ok('2691 · a FAIL keeps its status and names the failed candidates', vFail.status === 'FAIL' && /; 2 candidate export\(s\) did not stat, read or parse$/.test(vFail.reason), vFail.reason));
  }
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

/* ── the CLI ──────────────────────────────────────────────────────────────────────────────────── */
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
  if (has('--selftest')) process.exit(selftest() ? 0 : 1);
  if (has('--verdict-sample')) {
    const rows = [{ winner: 'held' }, { winner: 'held' }, { winner: 'raw' }];
    console.log(JSON.stringify(buildVerdict({ rows, walked: 3, unreachable: 0, tree: 'uploads/', commit: headCommit() }), null, 1));
    return;
  }
  const tree = valueOf('--tree', join(ROOT, 'uploads'));
  if (!existsSync(tree)) {
    console.error(`mask-h10-offset-bar: no tree at ${tree} — name one with --tree`);
    process.exit(2);
  }
  const limRaw = valueOf('--limit', null);
  const limit = limRaw === null ? null : Number(limRaw); // ∅ an absent cap reads null, never zero
  loadDsps();
  /* THE OFFER IS REPORTED, NEVER ASSUMED. The opening walk and the closing walk are the two
     snapshots, so a night that arrives or leaves during the run cannot read as one population.
     `--limit` is a selection over the offer, and the line below names what it left unread. */
  const offerOf = () => snapshotEntries(tree, { list: listPairedNights, unit: 'nights' });
  const popBefore = offerOf();
  const unlisted = [];
  const dirs = walkTree(tree, limit, unlisted);
  const rows = [];
  let unreachable = 0;
  for (const d of dirs) {
    const r = runNight(d);
    if (!r.reachable) unreachable++;
    /* ∅ AN UNREACHABLE NIGHT STAYS IN THE POPULATION, as an excluded row carrying its reason. The
       first corpus run dropped those rows, so `eligible` read 99 where 102 directories qualified
       and `excluded` read 0 over three nights nothing examined. */
    rows.push(r);
  }
  const v = buildVerdict({ rows, walked: dirs.length, unreachable, tree, commit: headCommit(), unlisted });
  const s = summarise(rows);
  console.log(JSON.stringify(v));
  console.log('');
  console.log(`▸ ${summaryLine({ walked: dirs.length, eligible: rows.length, ...s })}`);
  const nUnread = v.result ? v.result.unreadCandidates : 0;
  if (nUnread) {
    const names = rows.flatMap((r) => r.unreadCandidates || []).slice(0, 3);
    console.log(`▸ ${nUnread} candidate export(s) did not stat, read or parse: ${names.join(' · ')}`);
  }
  const vl = v.result ? validityLine(v.result.sidecars) : null;
  if (vl) console.log(`▸ ${vl}`);
  if (unlisted.length) console.log(`▸ ${unlisted.length} directory(ies) could not be listed, so the nights they hold were never offered: ${unlisted.slice(0, 3).join(' · ')}`);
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
