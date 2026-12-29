#!/usr/bin/env node
/*
 * tools/o2ring-dat-timefit.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * PIN THE O2RING'S STORED-SESSION CLOCK TO HOST TIME by fitting the onboard .dat against the live
 * SPO2.csv — the SAME 1 Hz session from the SAME ring, one stored, one delivered live and host-stamped.
 *
 * WHY. The live SPO2.csv arrives host-stamped (its rows carry the phone arrival time); the onboard .dat
 * is stamped only by the ring's free-running RTC (measured ~+151 s drift, resets on any battery event —
 * oxyii.set_time_frame). Both record SpO2/pulse/motion at 1 Hz, so the SpO2 series is a shared fingerprint.
 * Cross-correlate → the integer-second offset that aligns them IS `dat_clock − live_clock`; the live side
 * is already host time, so the offset transfers HOST TIME onto every stored session.
 *
 * A RULER at 1 Hz: the ceiling is ±1 s (the .dat is second-quantised), 50x coarser than the tap/buzz
 * marker — but it is AUTOMATIC, RETROSPECTIVE, needs no hardware, and runs on every night on disk. It also
 * VALIDATES the 0xC0 time-push (does the RTC write land? how far does it drift per night?) which nothing
 * else measures.
 *
 * .dat layout (framing per trio-batch.mjs; values decoded here, physiology-verified 2026-08-19):
 *   10-byte header · 3-byte records [spo2, pulse, motion] at 1 Hz · 0xFF 0xFF trailer.
 * SpO2 93-99, pulse 54-82, motion 0-5 on a real night — the byte roles are unambiguous from their ranges.
 *
 * WHY THIS IS NOT A §7 `DexClock.hostAxis` (Shrike 588). The Clock Contract §7 governs a stream whose
 * rows carry TWO stamps, host and device, on the SAME row. The .dat carries neither: its records are
 * bare 1 Hz triplets with no per-row stamp, host or device. The SPO2.csv carries one host stamp per row
 * and no device stamp. So no row pairs `{ devMs, hostMs }`, and `hostAxis` has no anchor to take.
 * `datStartHostMs` is therefore ONE OFFSET for the whole session, not an axis: it places .dat sample 0
 * on the host clock and assumes the ring's 1 Hz tick for the rest. A rate error inside the session is
 * outside what this fit can see, and the second-quantised .dat could not resolve one anyway.
 *
 * CONVERGENCE NEEDS AN OVERLAP FLOOR (Shrike 588 S2). `bestLag` accepts a lag over as little as
 * `LAG_MIN_N` = 60 s of overlap, which is enough to RANK lags. It is not enough to CONFIRM a clock
 * measurement: two legs over one minute can agree by chance. `converged` therefore also needs each leg
 * to rest on at least `CONVERGE_MIN_N` = 300 s of overlap, the same five minutes `trio-batch.mjs` asks of
 * each input before it fits. `--json` prints the floor beside the result.
 *
 * Usage: node tools/o2ring-dat-timefit.mjs --dat <_STORED.dat> --spo2 <_SPO2.csv> [--maxlag 600] [--json]
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */
import fs from 'node:fs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/** The fewest overlapping seconds over which `bestLag` scores a lag at all. */
export const LAG_MIN_N = 60;
/** The fewest overlapping seconds each leg needs before a fit can read `converged`. */
export const CONVERGE_MIN_N = 300;
/** The SPO2.csv columns this tool reads, by header name. `Motion` is read when present. */
export const SPO2_COLUMNS = { time: 'Time', spo2: 'Oxygen Level', pr: 'Pulse Rate', motion: 'Motion' };

const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : null;
};

/* WHERE THE SAMPLES OF A RING BINARY END: the rule of `_o2RingDataEnd` in `oxydex-dsp.js`, held here for the
   tools that load no DSP. `tests/trio-anchor-tests.mjs` compares the two on made-up files.
   A finished file ends with a 48-byte trailer, which is not samples. With the trailer present, an FF FF
   record with an SpO₂ reading behind it is one second with no reading, and the end is the first FF FF record
   with no reading behind it. With no trailer the first FF FF record ends the data, and `unread` counts the
   records behind it that look like readings. */
export function ringDataEnd(bytes) {
  const t = bytes.length - 48;
  const finished = bytes[t + 4] === 0x48 && bytes[t + 5] === 0x12 && bytes[t + 6] === 0x5a && bytes[t + 7] === 0xda;
  const limit = finished ? t : bytes.length;
  let stop = null;
  let unread = 0;
  for (let off = 10; off + 3 <= limit; off += 3) {
    const s = bytes[off];
    if (s >= 50 && s <= 100) {
      if (finished) stop = null;
      else if (stop !== null) unread++;
    } else if (stop === null && s === 0xff && bytes[off + 1] === 0xff) stop = off;
  }
  return { end: stop === null ? limit : stop, unread };
}

/** The seconds a ring binary covers, at one record a second. A second with no reading is one of them. */
export const ringSeconds = (bytes) => Math.max(0, Math.floor((ringDataEnd(bytes).end - 10) / 3));

/** The line that names the readings a decode left out, or null when it left out none. */
export const ringUnreadNote = (name, unread) => (unread > 0 ? `${name}: ${unread} record(s) that look like readings are behind the end of the data and were not read (the file has no trailer)` : null);

/** Decode the onboard .dat → per-second [{spo2,pr,motion}]. PURE-ish (reads a path).
 *  A second with no reading keeps its place, with three nulls (§∅): the row number is the time. */
export function readDat(path) {
  const b = fs.readFileSync(path);
  const out = [];
  const { end } = ringDataEnd(b);
  for (let off = 10; off + 3 <= end; off += 3) {
    const absent = b[off] === 0xff && b[off + 1] === 0xff;
    out.push(absent ? { spo2: null, pr: null, motion: null } : { spo2: b[off], pr: b[off + 1], motion: b[off + 2] });
  }
  return out;
}

/** Parse the ViHealth SPO2.csv → [{tMs, spo2, pr, motion}]. Time col is `HH:MM:SS DD/MM/YYYY` local.
 *  The columns are found BY HEADER NAME (`SPO2_COLUMNS`), as `o2ring-finger-roundtrip.mjs` reads the
 *  same file. A file whose first line lacks `Time`, `Oxygen Level` or `Pulse Rate` THROWS with the
 *  missing names: a positional read of an unknown layout would fit the wrong column without a word.
 *  `motion` is null when the file has no `Motion` column. An empty or non-numeric cell is null (§∅). */
export function readSpo2Csv(path) {
  return parseSpo2Csv(fs.readFileSync(path, 'utf8'));
}

/** The text form of `readSpo2Csv`. PURE. */
export function parseSpo2Csv(text) {
  const L = String(text).replace(/^﻿/, '').split(/\r?\n/);
  const hdr = (L[0] || '').split(',').map((h) => h.trim());
  const col = (name) => hdr.indexOf(name);
  const iT = col(SPO2_COLUMNS.time),
    iS = col(SPO2_COLUMNS.spo2),
    iP = col(SPO2_COLUMNS.pr),
    iM = col(SPO2_COLUMNS.motion);
  const missing = [
    [iT, SPO2_COLUMNS.time],
    [iS, SPO2_COLUMNS.spo2],
    [iP, SPO2_COLUMNS.pr]
  ]
    .filter(([i]) => i < 0)
    .map(([, n]) => n);
  if (missing.length) throw new Error(`SPO2.csv header lacks ${missing.map((n) => JSON.stringify(n)).join(', ')} — first line ${JSON.stringify((L[0] || '').slice(0, 80))}`);
  const num = (s) => {
    if (s == null || String(s).trim() === '') return null;
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  };
  const out = [];
  for (let i = 1; i < L.length; i++) {
    const ln = L[i];
    if (!ln || ln[0] === '#') continue;
    const p = ln.split(',');
    const m = /^(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/.exec((p[iT] || '').trim());
    if (!m) continue;
    // Clock Contract §5: components verbatim → Date.UTC (floating wall clock), read back with getUTC*.
    const tMs = Date.UTC(+m[6], +m[5] - 1, +m[4], +m[1], +m[2], +m[3]);
    out.push({ tMs, spo2: num(p[iS]), pr: num(p[iP]), motion: iM < 0 ? null : num(p[iM]) });
  }
  return out;
}

/** Integer-second lag that best aligns two 1 Hz series (by minimum SAD over the overlap). Generic over
 *  the matched column — SpO2 OR pulse; both slide the same way. PURE. */
export function bestLag(datSpo2, csvSpo2, maxLag) {
  // both are 1 Hz; index k of each is one second. Slide the .dat against the csv.
  let best = Infinity,
    bestK = 0,
    bestN = 0;
  for (let k = -maxLag; k <= maxLag; k++) {
    let sad = 0,
      n = 0;
    for (let i = 0; i < csvSpo2.length; i++) {
      const j = i + k;
      if (j < 0 || j >= datSpo2.length) continue;
      const a = csvSpo2[i],
        d = datSpo2[j];
      /* A NaN sample is an ABSENT sample (§∅): `NaN <= 0` is false, so without the finite test it
         entered `n` and turned `sad` into NaN for the whole lag (Shrike 588 F2). */
      if (!Number.isFinite(a) || !Number.isFinite(d) || a <= 0 || d <= 0) continue;
      sad += Math.abs(a - d);
      n++;
    }
    if (n < LAG_MIN_N) continue; // need at least a minute of overlap to rank a lag
    const mean = sad / n;
    if (mean < best) {
      best = mean;
      bestK = k;
      bestN = n;
    }
  }
  /* 🔴 A WINNER AT ±maxLag IS AN UNCONVERGED SEARCH, NOT A LAG. The scan reports the argmin over a
     BOUNDED window, so a minimum sitting exactly on an edge means the real one is outside it and the
     number is the window's, not the clock's. This repo has already paid for that shape once:
     EXTERNAL-METHODS-SURVEY §2 diagnosed the aperiodic aligner by exactly this tell — "the peak
     riding the search boundary (3850 ms at ±4 s → 5750 at ±6 s → 9000 at ±9 s), what an argmax of
     noise does". Measured here 2026-08-23 on a real pair: the pulse column returned lagS = 600 with
     maxLag = 600 — reported as a fit, and consumed as one.
     `atBoundary` is returned rather than the fit suppressed, because widening `maxLag` is a
     legitimate response and the caller needs to know that is the remedy. */
  if (!Number.isFinite(best)) return null;
  return { lagS: bestK, meanAbsErr: best, n: bestN, atBoundary: Math.abs(bestK) === maxLag };
}

/* AGREEMENT TOLERANCE — MEASURED, not assumed. The default was 1 s, and 1 s is unreachable: across
   48 real .dat/SPO2 pairs from the corpus (2026-08-23) it accepts only 22 of 37 genuine matches, so
   `converged` failed on 41 % of sessions that plainly ARE the same session.

   Derived from the distribution of |spo2Lag − pulseLag| on pairs that are demonstrably one session.
   The pre-stated rule was "cover ~95 % of same-session pairs" — what changed after the run was the
   OPERATIONAL DEFINITION of same-session, and this file predicted the change before it was made:

     filtering on SPO2 error   — spo2Err < 0.5 (n=19) still admits a 13626 s disagreement, p95 = 173
     filtering on PULSE error  — pulseErr < 1.0 (n=26) admits a maximum of 8 s

   Three orders of magnitude, for the reason the docstring below already gave: SpO2 is a narrow-range
   integer that barely moves overnight, so a low mean-abs-error is cheap at many lags. Pulse is the
   confirming column, and using it as the same-session test is following this file's own reasoning,
   not fitting to the outcome.

   8 s is the OBSERVED CEILING, stable across three independent cutoffs that select different subsets
   (pulseErr < 0.5 / 0.8 / 1.0 all cap at 8), and it covers 95 % at the loosest band. It is not the
   value that maximises convergence — 20 s and 30 s both score higher — which is exactly why it is
   the one to take. */
export const AGREE_TOL_S = 8;

/** `--maxlag` → a whole number of seconds ≥ 1, 600 when absent, or null to refuse. PURE. */
export function parseMaxLag(raw) {
  if (raw == null) return 600;
  if (!/^\d+$/.test(String(raw).trim())) return null;
  const v = Number(raw);
  return Number.isSafeInteger(v) && v >= 1 ? v : null;
}

/** The ring's clock error at the start of a stored session, in whole seconds, positive when the ring
 *  runs AHEAD: the instant its RTC wrote into the file name, minus the host instant the fit puts sample 0
 *  at. The same sign as `rtc_offset_s` in `_RTCLOG.csv`. PURE.
 *
 *  ⚠️ `lagS` IS NOT THIS. It is how many samples the `.dat` started before the live file, and the fit
 *  never reads the name stamp: a ring worn 120 s before the host connected fits at 120 s with a perfect
 *  clock. null when either side is absent. */
export function ringClockErrorS(nameStampMs, datStartHostMs) {
  if (!Number.isFinite(nameStampMs) || !Number.isFinite(datStartHostMs)) return null;
  return Math.round((nameStampMs - datStartHostMs) / 1000);
}

/** Does the FITTED clock error (`ringClockErrorS`) disagree with the offset the ring REPORTS? PURE.
 *  FINISHED-WORK §B4's cross-check: `rtclog`'s readback is what the ring SAYS its clock is off by;
 *  the fit is what its stored data SHOWS. Two independent measurements of one quantity, so they can
 *  check each other — and a disagreement is the finding, never something to average away.
 *
 *  The allowance is `AGREE_TOL_S`, because the two columns of one true pair already differ by up to that
 *  much, so the fit itself is no finer (Tern #23997; until 2026-12-24 it was 1 s). Added to it is the
 *  drift the readback itself observed across the night — the readback is a point measurement and the
 *  session is not, so the clock legitimately moved between them by about that much.
 *
 *  Returns null when there is nothing to compare, which is NOT agreement: a night with no `_rtclog.csv`
 *  has one measurement, not two, and must never read as corroborated. */
export function timefitDisagrees(offsetS, reportedOffsetS, driftS) {
  if (!Number.isFinite(offsetS) || !Number.isFinite(reportedOffsetS)) return null;
  const allowance = AGREE_TOL_S + (Number.isFinite(driftS) ? Math.abs(driftS) : 0);
  return Math.abs(offsetS - reportedOffsetS) > allowance;
}

/** Do two independent fits agree to within `tol` seconds? null if either fit is missing. PURE.
 *  SpO2 is a coarse 1%-integer observable; pulse (bpm) is finer, so an agreeing pulse lag CONFIRMS the
 *  SpO2 lag with a sharper column — and a disagreement means one of the two fits is spurious. */
export function lagsAgree(a, b, tol = AGREE_TOL_S) {
  if (!a || !b) return null;
  return Math.abs(a.lagS - b.lagS) <= tol;
}

function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (nm, c, d = '') => {
    if (c) {
      pass++;
      console.log(`  ok   ${nm}`);
    } else {
      fail++;
      console.log(`  FAIL ${nm}${d ? ' — ' + d : ''}`);
    }
  };
  // a synthetic SpO2 walk, then the "dat" is the same series shifted by a KNOWN lag → recover it.
  const base = [];
  let v = 97;
  for (let i = 0; i < 1200; i++) {
    v += i % 7 === 0 ? -1 : i % 11 === 0 ? 1 : 0;
    v = Math.max(90, Math.min(99, v));
    base.push(v);
  }
  const LAG = 37;
  const dat = new Array(LAG).fill(97).concat(base); // dat leads csv by 37 s
  const r = bestLag(dat, base, 120);
  ok('recovers a planted +37 s lag', r.lagS === LAG, `got ${r.lagS}`);
  ok('a perfect match has ~0 error', r.meanAbsErr < 0.01, `err ${r.meanAbsErr}`);
  // a DIFFERENT lag is recovered (not hard-coded)
  const dat2 = new Array(10).fill(97).concat(base);
  ok('recovers a different lag (+10)', bestLag(dat2, base, 120).lagS === 10);
  // no overlap → refuse
  ok('too little overlap refuses', bestLag([97, 97], base, 5) === null);
  // dropouts (0/null) are skipped, not matched as equal
  const withGap = base.slice();
  for (let i = 100; i < 300; i++) withGap[i] = 0;
  ok('zero-SpO2 dropouts do not fake a match', bestLag(new Array(LAG).fill(97).concat(withGap), base, 120).lagS === LAG);
  // the SAME machinery on a PULSE-like series (50–80 bpm) recovers a planted lag — pulse is a valid column
  const pbase = [];
  let pr = 62;
  for (let i = 0; i < 1200; i++) {
    pr += i % 5 === 0 ? -1 : i % 8 === 0 ? 2 : 0;
    pr = Math.max(50, Math.min(80, pr));
    pbase.push(pr);
  }
  const pdat = new Array(23).fill(62).concat(pbase);
  ok('pulse series recovers a planted +23 s lag', bestLag(pdat, pbase, 120)?.lagS === 23);
  // the SpO2↔pulse cross-check
  ok('agreeing lags → true', lagsAgree({ lagS: 37 }, { lagS: 37 }) === true);
  ok('lags within tol agree', lagsAgree({ lagS: 37 }, { lagS: 38 }) === true);
  ok('disagreeing lags → false', lagsAgree({ lagS: 37 }, { lagS: 50 }) === false);
  ok('a missing fit → null (not a false agreement)', lagsAgree(null, { lagS: 37 }) === null);
  /* FINISHED-WORK-IMPROVEMENTS §B4 (2026-08-23) — machine-readable summary. */
  const fakeDat = new Array(37).fill({ spo2: 97, pr: 62, motion: 0 }).concat(Array.from({ length: 600 }, (_, i) => ({ spo2: 95 + ((i * 7) % 5), pr: 60 + ((i * 3) % 8), motion: 0 })));
  const fakeCsv = Array.from({ length: 600 }, (_, i) => ({ tMs: 1000000 + i * 1000, spo2: 95 + ((i * 7) % 5), pr: 60 + ((i * 3) % 8) }));
  const jf = fitDatToSpo2Csv({ dat: fakeDat, csv: fakeCsv, maxLag: 120 });
  ok('fitDatToSpo2Csv returns ok=true on a fittable pair', jf.ok === true, JSON.stringify(jf));
  ok('…and recovers the planted lag on the chosen column', jf.chosen && jf.chosen.lagS === 37, 'chosen.lagS=' + (jf.chosen && jf.chosen.lagS));
  ok('…and datStartHostMs = anchor − chosenLag·1000', jf.datStartHostMs === 1000000 - 37 * 1000, 'got ' + jf.datStartHostMs);
  ok('…and the two-column agree flag is honoured on a real match', jf.agree === true);
  const empty = fitDatToSpo2Csv({ dat: [], csv: [], maxLag: 120 });
  ok('an empty pair returns ok=false with a reason', empty.ok === false && typeof empty.reason === 'string', JSON.stringify(empty));
  ok('…and no fabricated chosen/anchor', empty.chosen == null && empty.anchorMs == null && empty.datStartHostMs == null);

  /* ── THE BOUNDARY GUARD ─────────────────────────────────────────────────────────────────────
     Two ramps that share no common lag inside the window: the minimum is forced to an edge, which
     is the shape a bounded argmin produces when the answer is not in range. Without the guard this
     returned lagS = ±maxLag and was consumed as a measured lag. */
  /* ⚠️ APERIODIC ON PURPOSE. A repeating series has MANY equal minima, so the scan returns whichever
     it meets first and the interior control fails for a reason that has nothing to do with the guard
     — measured while writing this: a period-7 ramp put the "interior" answer at lagS = −196. That is
     the comb degeneracy `PAT-NO-VALID-ANCHOR` §10 recorded, reproduced in miniature. */
  const wobble = (n, phase) => Array.from({ length: n }, (_, i) => 90 + Math.round(4 * Math.sin((i + phase) / 13) + 3 * Math.sin((i + phase) / 41)));
  const farA = wobble(400, 0);
  const farB = wobble(400, 137);
  const pinned = bestLag(farA, farB, 2);
  ok('a lag pinned to the window edge is FLAGGED, not reported as a fit', pinned == null || pinned.atBoundary === true, `lagS=${pinned && pinned.lagS} maxLag=2`);
  const interior = bestLag(farA, farA, 200);
  ok('…while a genuine interior minimum is not flagged', interior && interior.atBoundary === false && interior.lagS === 0, `lagS=${interior && interior.lagS}`);
  /* Both columns pinned ⇒ the fit REFUSES rather than handing back an edge value, and says that
     widening the window is the remedy. A caller that received lagS=±maxLag could not tell the
     difference between "the clocks are that far apart" and "the search ran out of room". */
  const bothPinned = fitDatToSpo2Csv({
    dat: farA.map((v, i) => ({ spo2: v, pr: v - 30, motion: 0 })),
    csv: farB.map((v, i) => ({ spo2: v, pr: v - 30, tMs: 1e12 + i * 1000 })),
    maxLag: 2
  });
  ok('both columns pinned ⇒ ok=false, with widening named as the remedy', bothPinned.ok === false && /maxlag/i.test(bothPinned.reason || ''), bothPinned.reason);
  ok('…and nothing is fabricated on that refusal', bothPinned.chosen == null && bothPinned.datStartHostMs == null);
  /* `ok` and `converged` must be able to DISAGREE, or the new flag carries no information. One leg
     pinned, the other interior: a fit is still chosen (ok) but it is single-legged (not converged). */
  const oneLeg = fitDatToSpo2Csv({
    dat: farA.map((v) => ({ spo2: v, pr: 60, motion: 0 })),
    csv: farA.map((v, i) => ({ spo2: v, pr: 60, tMs: 1e12 + i * 1000 })),
    maxLag: 200
  });
  ok('a flat pulse column cannot confirm ⇒ ok without converged', oneLeg.ok === true && oneLeg.converged === false, `ok=${oneLeg.ok} converged=${oneLeg.converged}`);
  const twoLeg = fitDatToSpo2Csv({
    dat: farA.map((v) => ({ spo2: v, pr: v - 30, motion: 0 })),
    csv: farA.map((v, i) => ({ spo2: v, pr: v - 30, tMs: 1e12 + i * 1000 })),
    maxLag: 200
  });
  ok('two independent interior legs that agree ⇒ CONVERGED', twoLeg.ok === true && twoLeg.converged === true, `converged=${twoLeg.converged} agree=${twoLeg.agree}`);
  /* The tolerance must still be able to REJECT, or `converged` becomes a synonym for `ok`. 8 s was
     measured as the ceiling of genuine same-session disagreement; a lag off by more than that is a
     different session, and must not be confirmed. */
  ok('the agreement tolerance is the measured 8 s', AGREE_TOL_S === 8);
  ok('…and a disagreement beyond it is REJECTED', lagsAgree({ lagS: 100 }, { lagS: 100 + AGREE_TOL_S + 1 }) === false);
  ok('…while one at the ceiling is accepted', lagsAgree({ lagS: 100 }, { lagS: 100 + AGREE_TOL_S }) === true);
  /* The old default of 1 s is what this replaced: it rejected 15 of 37 real same-session pairs. Pin
     that the new default is genuinely looser, so a silent revert to 1 fails here rather than in a
     downstream hook that quietly stops recording fits. */
  ok('the 6 s real-corpus pair (2026-07-19) now agrees, and would NOT have at tol 1', lagsAgree({ lagS: 6758 }, { lagS: 6764 }) === true && lagsAgree({ lagS: 6758 }, { lagS: 6764 }, 1) === false);

  /* ── THE §B4 CROSS-CHECK ─────────────────────────────────────────────────────────────────────
     Gated HERE because it cannot be exercised where it is consumed: no night in the local corpus
     carries a `_rtclog.csv`, so `trio-batch`'s `reportedOffsetS` is null on every night on this
     machine and the comparison branch never runs. Those sidecars live on the capture box. Untested
     arithmetic behind an unreachable branch is exactly what this repo keeps finding, so the logic is
     pure, exported, and asserted against planted values instead. */
  /* THE QUANTITY FIRST. The ring here starts 40 s before the live file, and its clock is wrong by a known
     amount in each direction. The lag is 40 s in all three, so a check on the lag reads a perfect clock
     as 40 s off and cannot see the sign of a wrong one. */
  const host0 = Date.UTC(2026, 6, 19, 22, 0, 0);
  const early = 40;
  // `base` repeats every 77 samples, so its SpO₂ leg has many equal lags. This walk does not repeat.
  let seed = 1;
  const roll = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  let dcS = 96;
  let dcP = 60;
  const dcSeries = Array.from({ length: 1200 }, () => {
    if (roll() < 0.08) dcS = Math.max(90, Math.min(99, dcS + (roll() < 0.5 ? -1 : 1)));
    if (roll() < 0.3) dcP = Math.max(50, Math.min(80, dcP + (roll() < 0.5 ? -2 : 1)));
    return { spo2: dcS, pr: dcP, motion: 0 };
  });
  const dcCsv = dcSeries.slice(early).map((x, i) => ({ ...x, tMs: host0 + (early + i) * 1000 }));
  const dcFit = fitDatToSpo2Csv({ dat: dcSeries, csv: dcCsv, maxLag: 120 });
  ok('the lag is the start delay', dcFit.converged && dcFit.chosen.lagS === early, JSON.stringify(dcFit.chosen));
  for (const err of [45, -45, 0]) ok(`a ring clock ${err} s off is read as ${err}`, ringClockErrorS(host0 + err * 1000, dcFit.datStartHostMs) === err);
  ok('no name stamp ⇒ null, never 0', ringClockErrorS(null, dcFit.datStartHostMs) === null);
  ok('no fitted start ⇒ null, never 0', ringClockErrorS(host0, null) === null);
  ok('a clock error matching the readback does NOT disagree', timefitDisagrees(-9, -9, 0) === false);
  ok('…nor one at the tolerance of the fit', timefitDisagrees(-9, -9 - AGREE_TOL_S, 0) === false);
  ok('…and one a second past it with no drift DOES', timefitDisagrees(-9, -10 - AGREE_TOL_S, 0) === true);
  ok('the observed drift widens the allowance', timefitDisagrees(-9, -22, 5) === false, 'allowance 8+5 = 13 s');
  ok('…but not without limit', timefitDisagrees(-9, -23, 5) === true);
  /* NULL IS NOT AGREEMENT. A night with no readback has ONE measurement, not two corroborating
     ones, and a consumer that renders `disagrees === false` as "confirmed" would be inventing a
     second opinion out of an absence — the fabricated-green shape §B1 was raised for. */
  ok('no readback ⇒ null, never false', timefitDisagrees(-9, null, 0) === null);
  ok('no fit ⇒ null, never false', timefitDisagrees(null, -9, 0) === null);

  /* SHRIKE 1086: the human path owes the same exit as `--json`. */
  const out1086 = [];
  ok(
    '1086 · both legs pinned ⇒ the human path exits 1 and prints the refusal',
    reportFit(bothPinned, (l) => out1086.push(l)) === 1 && out1086.some((l) => /refused: .*maxLag/.test(l)),
    out1086.join(' | ')
  );
  ok('1086 · …and marks each pinned leg as not a fit', out1086.filter((l) => /boundary — not a fit/.test(l)).length === 2, out1086.join(' | '));
  ok('1086 · a converged fit exits 0', reportFit(twoLeg, () => {}) === 0);

  /* ── SHRIKE 588 ──────────────────────────────────────────────────────────────────────────────
     S2: two agreeing interior legs over 120 s of overlap pass the 60 s ranking floor and must NOT
     read converged. The same pair over 400 s does (the `twoLeg` case above). */
  const short = wobble(120, 0);
  const shortFit = fitDatToSpo2Csv({
    dat: short.map((v) => ({ spo2: v, pr: v - 30, motion: 0 })),
    csv: short.map((v, i) => ({ spo2: v, pr: v - 30, tMs: 1e12 + i * 1000 })),
    maxLag: 30
  });
  ok(
    '588 S2 · two agreeing legs over 120 s are ok but NOT converged',
    shortFit.ok === true && shortFit.agree === true && shortFit.converged === false && shortFit.shortOverlap === true,
    JSON.stringify({ ok: shortFit.ok, agree: shortFit.agree, converged: shortFit.converged, n: shortFit.spo2 && shortFit.spo2.n })
  );
  ok('588 S2 · …and the floor travels on the result', shortFit.convergeMinN === CONVERGE_MIN_N && CONVERGE_MIN_N === 300);
  ok('588 S2 · the 400 s pair is not short', twoLeg.shortOverlap === false && twoLeg.spo2.n >= CONVERGE_MIN_N);
  /* F1: the columns are read by header name, whatever their order. */
  const reordered = parseSpo2Csv('Pulse Rate,Motion,Time,Oxygen Level\r\n61,3,17:45:20 12/09/2026,97\r\n62,,17:45:21 12/09/2026,96\r\n');
  ok('588 F1 · a reordered header is read by name', reordered.length === 2 && reordered[0].spo2 === 97 && reordered[0].pr === 61 && reordered[0].motion === 3, JSON.stringify(reordered[0]));
  ok('588 F1 · an empty Motion cell is null, not 0', reordered[1].motion === null);
  const vendor = parseSpo2Csv('﻿Time,Oxygen Level,Pulse Rate\n17:45:20 12/09/2026,97,61\n');
  ok('588 F1 · no Motion column ⇒ motion null; a BOM is ignored', vendor.length === 1 && vendor[0].motion === null && vendor[0].spo2 === 97, JSON.stringify(vendor));
  let threw = null;
  try {
    parseSpo2Csv('Time,SpO2,PR\n17:45:20 12/09/2026,97,61\n');
  } catch (e) {
    threw = e.message;
  }
  ok('588 F1 · a header without the named columns refuses, naming them', threw != null && /Oxygen Level/.test(threw) && /Pulse Rate/.test(threw), threw || 'did not throw');
  /* F2: a NaN sample is absent. 200 NaN seconds in a 400 s overlap leave n at 200, not 400. */
  const withNaN = farA.slice();
  for (let i = 0; i < 200; i++) withNaN[i] = Number.NaN;
  const nanFit = bestLag(withNaN, farA, 5);
  ok('588 F2 · NaN samples are not counted in n', nanFit && nanFit.n === 200 && Number.isFinite(nanFit.meanAbsErr), JSON.stringify(nanFit));
  ok('588 F2 · --maxlag refuses a non-number, zero and a fraction', parseMaxLag('abc') === null && parseMaxLag('0') === null && parseMaxLag('1.5') === null && parseMaxLag('-5') === null);
  ok('588 F2 · …and reads a whole number, with 600 when absent', parseMaxLag('120') === 120 && parseMaxLag(null) === 600);

  console.log(fail ? `\n${fail} FAILURE(S)` : `\n${pass} assertions — all green`);
  return fail ? 1 : 0;
}

/* FINISHED-WORK-IMPROVEMENTS §B4 (2026-08-23) — the tool's HEADER claimed it *"runs on every night on
   disk"* while nothing invoked it; downstream hooks (`nightqc` beside the RTC digest, trio-batch beside
   the arrival sidecar) need a machine-readable summary, not the human-readable console dump.
   `fitDatToSpo2Csv({dat, csv, maxLag}) → { spo2, pulse, agree, chosen, anchorMs, datStartHostMs, ok, reason }`
   is a PURE-ish function over parsed inputs (paths are handled by callers via readDat/readSpo2Csv, so this
   sits atop the same primitives without new I/O). `ok` is true only when a fit was recovered; on refusal
   `reason` names why. `--json` on the CLI serialises this shape and skips the human render. */
export function fitDatToSpo2Csv({ dat, csv, maxLag = 600 }) {
  const spo2 = bestLag(
    dat.map((x) => x.spo2),
    csv.map((x) => x.spo2),
    maxLag
  );
  const pulse = bestLag(
    dat.map((x) => x.pr),
    csv.map((x) => x.pr),
    maxLag
  );
  if (!spo2 && !pulse) {
    return { ok: false, converged: false, reason: 'no lag with enough overlap — same session?', spo2: null, pulse: null, agree: null, chosen: null, anchorMs: null, datStartHostMs: null };
  }
  /* An unconverged leg must not be SELECTED, and must not be allowed to cast an agreement vote —
     two legs both pinned to the same boundary would "agree" to 0 s and read as a confirmed fit.
     A boundary leg is therefore dropped from selection entirely; if both are pinned there is no fit
     to report and the caller is told to widen the window rather than handed the edge value. */
  const okSpo2 = spo2 && !spo2.atBoundary ? spo2 : null;
  const okPulse = pulse && !pulse.atBoundary ? pulse : null;
  if (!okSpo2 && !okPulse) {
    return {
      ok: false,
      converged: false,
      reason: `both columns' best lag sits at ±maxLag (${maxLag} s) — the search did not converge; widen --maxlag or the sessions do not overlap`,
      spo2,
      pulse,
      agree: null,
      chosen: null,
      anchorMs: null,
      datStartHostMs: null
    };
  }
  const agree = lagsAgree(okSpo2, okPulse);
  const chosen = okPulse && (agree === true || !okSpo2) ? okPulse : okSpo2;
  const anchorMs = csv.length ? csv[0].tMs : null;
  const datStartHostMs = anchorMs != null && chosen ? anchorMs - chosen.lagS * 1000 : null;
  /* 🔴 `ok` IS NOT `converged`, AND A CONSUMER MUST BRANCH ON THE SECOND ONE. Dropping a boundary
     leg stops a fabricated value being selected; it does NOT establish that the surviving leg found
     the right minimum. Measured 2026-08-23 on a real pair: at maxLag 600 the pulse leg is pinned and
     SpO2 survives at 400 s; widen to 3600 and SpO2 is pinned while pulse survives at 3581 s. Both
     pass `ok`, and they disagree by 3181 s — the answer tracking the search width, which is the tell
     EXTERNAL-METHODS-SURVEY §2 used to void an entire alignment result.
     CONVERGED therefore demands what a single leg cannot supply: two independent columns, both
     strictly inside the window, agreeing. That is the condition a downstream hook should require
     before recording a fit as a clock measurement. */
  /* AND EACH LEG RESTS ON `CONVERGE_MIN_N` SECONDS (Shrike 588 S2). Two legs over the 60 s ranking
     floor can agree by chance, and a consumer that branches on `converged` records the fit as a clock
     measurement. `shortOverlap` names the case, so a caller can tell it from a disagreement. */
  const shortOverlap = !!(okSpo2 && okPulse && Math.min(okSpo2.n, okPulse.n) < CONVERGE_MIN_N);
  const converged = !!(okSpo2 && okPulse && agree === true && !shortOverlap);
  return {
    ok: !!chosen,
    converged,
    convergeMinN: CONVERGE_MIN_N,
    shortOverlap,
    reason: chosen ? null : 'neither column yielded a fit',
    spo2,
    pulse,
    agree,
    chosen,
    anchorMs,
    datStartHostMs
  };
}

/** The human report of a fit, and the exit code that it owes (Shrike 1086). A refused fit exits 1 on
 *  this path as on `--json`. Before, a fit with both legs on the ±maxLag boundary printed each
 *  boundary lag and exited 0. */
export function reportFit(fit, log = console.log) {
  if (!fit.ok && !fit.spo2 && !fit.pulse) {
    log('  no lag with enough overlap — is this the same session?');
    return 1;
  }
  const report = (nm, r, unit) =>
    log(
      r
        ? `  ${nm} lag: dat leads csv by ${r.lagS} s   (mean |Δ${unit}| ${r.meanAbsErr.toFixed(3)} over ${r.n} s)${r.atBoundary ? '  ⚠ at the ±maxLag boundary — not a fit' : ''}`
        : `  ${nm} lag: no fit`
    );
  log('');
  report('SpO₂ ', fit.spo2, 'SpO₂');
  report('pulse', fit.pulse, 'bpm');
  if (!fit.ok) {
    log(`  ✗ refused: ${fit.reason}`);
    return 1;
  }
  if (fit.agree === true) log(`  ✓ the two columns AGREE — the lag is confirmed by an independent, finer observable`);
  else if (fit.agree === false) log(`  ⚠ SpO₂ ${fit.spo2.lagS}s vs pulse ${fit.pulse.lagS}s DISAGREE by ${Math.abs(fit.spo2.lagS - fit.pulse.lagS)}s — one fit is spurious; treat as unconfirmed`);
  if (fit.spo2 && fit.spo2.meanAbsErr > 1.5) log('  ⚠ SpO₂ mean error > 1.5 % — that fit is weak on its own');
  if (fit.datStartHostMs != null) {
    log(`  ⇒ .dat sample 0 sits at host ${new Date(fit.datStartHostMs).toISOString().slice(11, 19)} (floating) — its RTC stamp can now be checked against this`);
  }
  return 0;
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(process.argv.slice(2), { valued: ['--dat', '--spo2', '--maxlag'], boolean: ['--selftest', '--json'] }, { tool: 'o2ring-dat-timefit' });
  if (process.argv.includes('--selftest')) process.exit(selftest());
  const datP = arg('--dat'),
    csvP = arg('--spo2');
  if (!datP || !csvP) {
    console.log('usage: --dat <_STORED.dat> --spo2 <_SPO2.csv> [--maxlag <whole seconds ≥ 1>] [--json]');
    process.exit(2);
  }
  /* `Number('abc')` is NaN, and a NaN window scans no lag at all (Shrike 588 F2). Refuse it. */
  const maxLagRaw = arg('--maxlag');
  const maxLag = parseMaxLag(maxLagRaw);
  if (maxLag == null) {
    console.error(`✗ o2ring-dat-timefit: --maxlag must be a whole number of seconds ≥ 1, got ${JSON.stringify(maxLagRaw)}`);
    process.exit(2);
  }
  let dat, csv;
  try {
    dat = readDat(datP);
    csv = readSpo2Csv(csvP);
  } catch (e) {
    /* A file this tool cannot read is a refusal with a reason, in the same JSON shape `nightqc.py`
       parses, never a stack trace on stderr with an empty stdout. */
    const reason = `input unreadable — ${String(e.message).slice(0, 160)}`;
    if (process.argv.includes('--json')) process.stdout.write(JSON.stringify({ ok: false, converged: false, convergeMinN: CONVERGE_MIN_N, reason }) + '\n');
    else console.error(`✗ o2ring-dat-timefit: ${reason}`);
    process.exit(1);
  }
  const fit = fitDatToSpo2Csv({ dat, csv, maxLag });
  if (process.argv.includes('--json')) {
    // Callers (nightqc's RTC digest hook, a trio-batch enrichment pass) parse this shape directly.
    // The two input sizes travel too so a caller can flag "session too short" without re-decoding.
    process.stdout.write(
      JSON.stringify({
        ok: fit.ok,
        converged: fit.converged,
        convergeMinN: CONVERGE_MIN_N,
        shortOverlap: fit.shortOverlap ?? false,
        reason: fit.reason,
        datSec: dat.length,
        csvSec: csv.length,
        spo2: fit.spo2,
        pulse: fit.pulse,
        agree: fit.agree,
        chosenLagS: fit.chosen ? fit.chosen.lagS : null,
        anchorMs: fit.anchorMs,
        datStartHostMs: fit.datStartHostMs
      }) + '\n'
    );
    process.exit(fit.ok ? 0 : 1);
  }
  const med = (a) => {
    const v = a.filter(Number.isFinite).sort((x, y) => x - y);
    return v.length ? v[v.length >> 1] : 'no reading';
  };
  console.log(`  dat : ${dat.length} s   spo2 median ${med(dat.map((r) => r.spo2))}  pulse median ${med(dat.map((r) => r.pr))}`);
  console.log(`  csv : ${csv.length} s   host-stamped ${new Date(csv[0]?.tMs).toISOString().slice(11, 19)}–${new Date(csv[csv.length - 1]?.tMs).toISOString().slice(11, 19)} (floating)`);
  process.exit(reportFit(fit));
}
