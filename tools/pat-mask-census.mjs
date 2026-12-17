#!/usr/bin/env node
/*
 * tools/pat-mask-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 * HOW FAR WOULD THE PAT FOOT SET MOVE IF THE O2RING BEAT MARKERS WERE HELD OVER FIRST?
 *
 * By default `pat-feasibility-worker.js ppgFootTimes` runs `PPGDSP.detectChannel` on the raw
 * O2Ring pleth. The node's own `analyze` does not: it runs `holdOverGaps(c, rec.gap)` first, so every shipped PpgDex
 * number is detected over a channel whose `156` beat markers were held over. The PAT lane detects
 * over the markers themselves, and a marker is not a sample the device measured (§∅).
 *
 * Row `2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows` holds that defect. Wren measured it
 * on 2026-09-26 on the rig: masking shifts the finger feet by a constant -0.74..-0.49 ms per night
 * on 68 of 70 ring nights, which is harmless for PAT TIMING, and on 6 older nights 2.0-3.3 % of the
 * feet move past 40 ms, which is not harmless for the BEAT SET. The row concludes that masking "is
 * an owner yes/no, not a unit". Decision #10512 (Crane, 2026-11-30, under CLAUDE.md §7) flipped the
 * default in #6366: hold the markers over AND drop every foot that touches one (`PPGDSP.gapBeats`),
 * as the node does. This census then ran over the full walk on 2026-12-01 (3,893 recordings) and
 * read FAIL: 338 of 869 judged ring recordings moved past the bar. So decision #10704 (Kestrel,
 * 2026-12-01) put the default back. Decision #14808 (Heron, 2026-12-11, #7655) made the mask the default
 * again, on a correctness reading and not on this bar. `opts.holdGaps: false` is the opt-out now. A new
 * attempt at the default needs a new pre-statement, and this census over the full walk (never the
 * default sample of 24, which read 0 of 6) is its gate.
 *
 * THIS IS THE INSTRUMENT THAT RE-ASKS THAT QUESTION OVER TODAY'S CORPUS AND TODAY'S CODE. It decides
 * nothing about the shipped default. Its held leg carries the foot drop as well as the hold, so the
 * lost share counts the feet the drop removed as well as the feet the hold moved. It reports, per recording, how far the foot set moves, and it
 * judges that against the bar Wren pre-stated on 2026-09-26.
 *
 * THIS RUNS THE SHIPPED FUNCTION, NOT A PORT. Three tools copy `ppgFootTimes`, and #4220 measured
 * two copies drifting in opposite directions, so a move measured over a copy measures a third
 * pipeline. `tools/pat-pinned-move.mjs` states that rule for the pinned-span switch; this file
 * follows it and reuses that file's `loadWorker`, so one realm list serves both censuses. The worker
 * holds by default, so this file names BOTH legs: `holdGaps: false` and `holdGaps: true`. Each leg then
 * states what it held, and a pair that does not differ is refused.
 *
 * THE POPULATION IS THE RING, AND THE DSP DECIDES THAT, NOT A FILENAME. `parsePPG` publishes `gap`
 * only for the finger layout (`ppgdex-dsp.js`, the `sent` site), because `156` is the O2Ring's marker
 * and an ordinary raw value in a Verity count stream. So a recording whose record reads
 * `wouldHoldGapSamples == null` is EXCLUDED with that reason: the hold cannot reach it, and counting
 * it as a recording that held still would dilute the share with recordings never at risk.
 *
 * ∅ AN EMPTY SAMPLE REPORTS ITS ABSENCE. A share over no recording is `null` with a named reason,
 * never 0, and a verdict over `checked: 0` is NOT_RUN or UNDERPOWERED — never a PASS.
 *
 * WHAT IT DOES NOT CLAIM. It measures the FOOT SET, not the published PAT lag: a lag move needs the
 * paired ECG leg and its own run. It also measures the move, never whether the hold is RIGHT — the
 * node already holds, so the two legs here are two defensible pipelines and the owner picks one.
 *
 * CLI: --check (default) · --json · --selftest · --verdict-sample · --limit <n> · --tree <path>
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { SAMPLE_FLOOR, displayTree, loadWorker, pairRecordings, sampleOf } from './pat-pinned-move.mjs';
import { resolveCorpus } from './regen-goldens-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pat-mask-census.mjs';

/* 🔴 PRE-STATED, and not by this file: Wren stated all four numbers on 2026-09-26 before the run
   that produced the row, and this census adopts them unchanged so the two runs are comparable. A
   threshold derived from the data it judges is `UNKNOWN` by §🧾, which is why none of these moves. */
export const PAIR_TOL_MS = 40;
/* ∅ PAIR_TOL_MS CARRIES TWO ROLES, and only one of them a run can measure. It is the pairing
   window, and it is also the fourth number Wren pre-stated on 2026-09-26 as "feet past 40 ms". A
   shift that survived the pairing is bounded by the pairing, so the second role reads `null` with
   this reason rather than a 0 (§∅). A new pre-statement that wants the second number needs a
   window of its own, and that window is the PAT program's to state. */
export const BEYOND_TOL_REASON = `a paired shift cannot exceed the ${PAIR_TOL_MS} ms window that paired it, so a foot past it leaves as one lost plus one gained`;
export const BAR_MEDIAN_MS = 5;
export const BAR_IQR_MS = 10;
export const BAR_LOST_GAINED_PCT = 2;

/* ∅ The bar is an OR of three legs, so ONE breach decides it whatever the other legs read. A leg the
   tool can evaluate therefore still judges the recording, and `null` means only this: no available
   leg breached, and at least one leg carries no value. The all-three rule it replaces printed `?`
   over 9 real recordings on 2026-11-25, every one of which had lost or gained 200 % or more of its
   feet — a foot set the hold had already replaced, reported as unjudged. Thresholds stay exactly as
   Wren pre-stated them on 2026-09-26; only the combination changed. */
export const barVerdict = (med, iqr, lostGainedPct) => {
  const legs = [med === null ? null : Math.abs(med) >= BAR_MEDIAN_MS, iqr === null ? null : iqr >= BAR_IQR_MS, lostGainedPct === null ? null : lostGainedPct > BAR_LOST_GAINED_PCT];
  if (legs.some((l) => l === true)) return true;
  if (legs.some((l) => l === null)) return null;
  return false;
};
export const SAMPLE_DEFAULT = 24;

/* ── the pairing ──────────────────────────────────────────────────────────────────────────────── */
/* FEET PAIR BY SAMPLE INDEX WITHIN THE TOLERANCE, which is the row's own rule. Both legs share one
   `t0Ms` and one `fs`, so an index distance and a time distance are the same statement; the index is
   what the detector produced and carries no axis arithmetic of its own.
   ∅ A FOOT WITH NO PARTNER IS NOT A FOOT THAT MOVED ZERO. The unpaired counts leave separately, in
   both directions: `lost` is a raw foot the held leg no longer finds, `gained` is a held-leg foot the
   raw leg never found. A census that dropped them would report a tiny median over the survivors and
   call a changed beat set unchanged. */
export function pairFeet(rawIdx, heldIdx, tolSamples) {
  const pairs = [];
  let i = 0,
    j = 0,
    lost = 0,
    gained = 0;
  while (i < rawIdx.length && j < heldIdx.length) {
    const d = heldIdx[j] - rawIdx[i];
    if (Math.abs(d) <= tolSamples) {
      /* A nearer partner for the SAME raw foot may sit one step along, so the greedy step takes the
         closer of the two rather than the first inside the window. */
      const dNext = j + 1 < heldIdx.length ? heldIdx[j + 1] - rawIdx[i] : null;
      if (dNext !== null && Math.abs(dNext) < Math.abs(d) && Math.abs(dNext) <= tolSamples) {
        gained++;
        j++;
        continue;
      }
      pairs.push([rawIdx[i], heldIdx[j]]);
      i++;
      j++;
      continue;
    }
    if (d < 0) {
      gained++;
      j++;
    } else {
      lost++;
      i++;
    }
  }
  lost += rawIdx.length - i;
  gained += heldIdx.length - j;
  return { pairs, lost, gained };
}

/* ── the statistics ──────────────────────────────────────────────────────────────────────────── */
export function medianOf(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function quantileOf(a, q) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/* ── one recording, both legs ────────────────────────────────────────────────────────────────── */
export function maskOne(worker, text) {
  /* BOTH LEGS ARE ASKED FOR BY NAME. The raw leg was a bare call, and #7655 made the hold the default
     on 2026-12-11. From then to 2026-12-17 this compared a held leg with a held leg and every ring
     recording read "held still". */
  const raw = worker.ppgFootTimes(text, null, { holdGaps: false });
  /* ∅ THE EXCLUSION IS READ OFF THE RECORD, never guessed from a name. `wouldHoldGapSamples` is a
      number on every finger recording, 0 included, and `null` where `parsePPG` published no mask. */
  if (raw.wouldHoldGapSamples == null) {
    return { reachable: false, reason: 'parsePPG published no gap mask, so this is not a finger layout and the hold cannot reach it' };
  }
  const held = worker.ppgFootTimes(text, null, { holdGaps: true });
  /* Each leg must SAY which leg it is. `gapSamplesHeld` is null where the switch was off and the marked
     count where it was on. Two legs on one side of the switch agree, and a census of them PASSes. */
  if (raw.gapSamplesHeld != null) throw new Error(`the raw leg held ${raw.gapSamplesHeld} marked sample(s), so the two legs do not compare a hold`);
  if (held.gapSamplesHeld !== raw.wouldHoldGapSamples)
    throw new Error(`the held leg held ${held.gapSamplesHeld ?? 'nothing (switch off)'} of ${raw.wouldHoldGapSamples} marked sample(s), so the two legs do not compare a hold`);
  const fs = raw.fs;
  const tolSamples = (PAIR_TOL_MS / 1000) * fs;
  const { pairs, lost, gained } = pairFeet(raw.feetIdx, held.feetIdx, tolSamples);
  const shifts = pairs.map(([a, b]) => ((b - a) / fs) * 1000);
  const med = medianOf(shifts);
  const q1 = quantileOf(shifts, 0.25);
  const q3 = quantileOf(shifts, 0.75);
  const iqr = q1 === null || q3 === null ? null : q3 - q1;
  /* ∅ A PAIRED SHIFT CANNOT EXCEED THE WINDOW THAT PAIRED IT, so this count was a manufactured
     zero. `pairFeet` pairs two feet only where their index distance is at most `tolSamples`, which
     is `PAIR_TOL_MS` in samples, so every shift above reads at most `PAIR_TOL_MS` and a count of
     shifts past it reads 0 at every rate and on every recording. Wren pre-stated "feet past 40 ms"
     on 2026-09-26 as a FOURTH number, and this pairing cannot express it: a foot that moved further
     leaves as one `lost` plus one `gained`, where the share leg already counts it. So the count
     reads `null` beside its reason, never a 0 a reader takes for evidence (§∅). The full walk of
     2026-12-01 printed `0 past 40 ms` on all 869 judged recordings, and row
     `2026-12-01-the-pat-marker-mask-is-opt-in-after-the-full-census-failed` quotes that 0. */
  /* ∅ The denominator is the RAW foot count, because the question is how far the published set moves
     and the pre-stated bar divides by the raw leg. A share over 0 feet is `null` with a reason. */
  const lostGainedPct = raw.n ? ((lost + gained) / raw.n) * 100 : null;
  const bar = barVerdict(med, iqr, lostGainedPct);
  return {
    reachable: true,
    reason: null,
    fs,
    gapSamples: raw.wouldHoldGapSamples,
    gapSamplesHeld: held.gapSamplesHeld,
    feetRaw: raw.n,
    feetHeld: held.n,
    paired: pairs.length,
    lost,
    gained,
    lostGainedPct,
    shiftMedianMs: med,
    shiftIqrMs: iqr,
    feetBeyondTol: null, // absence-ok: the pairing window bounds it, so no run can measure it
    feetBeyondTolReason: BEYOND_TOL_REASON,
    /* `movesBar` is the pre-stated verdict for ONE recording; `moves` is the weaker fact that any
       number changed at all. A census that reported only the second would call a 0.5 ms constant
       shift a move, which the row already measured as harmless for timing. */
    moves: raw.n !== held.n || lost > 0 || gained > 0,
    movesBar: bar
  };
}

/* ── the summary ─────────────────────────────────────────────────────────────────────────────── */
export function summarise(rows) {
  if (!rows.length) {
    return {
      n: 0,
      judged: 0,
      unjudged: 0,
      movers: null,
      moverShare: null,
      medianOfMediansMs: null,
      medianOfMediansN: 0,
      worstLostGainedPct: null,
      worstLostGainedN: 0,
      reason: 'no reachable recording was read, so every share would be a quotient of nothing'
    };
  }
  const movers = rows.filter((r) => r.movesBar === true).length;
  /* ∅ A ROW WHOSE BAR THE TOOL COULD NOT JUDGE IS NOT A ROW THAT HELD STILL. `maskOne` publishes
     `movesBar: null` when no pair of feet survives the tolerance, so the shift has no median and the
     pre-stated bar reaches nothing. The old share divided by `rows.length`, which put those rows in
     the denominator as though the tool had judged them and they had held still — and `movers === 0`
     over a population of them alone read as a PASS. The share now divides by the JUDGED rows, and
     `buildVerdict` moves the rest into `excluded`. */
  const judged = rows.filter((r) => r.movesBar === true || r.movesBar === false).length;
  const unjudged = rows.length - judged;
  const meds = rows.map((r) => r.shiftMedianMs).filter((m) => m !== null);
  const pcts = rows.map((r) => r.lostGainedPct).filter((p) => p !== null);
  return {
    n: rows.length,
    judged,
    unjudged,
    movers,
    moverShare: judged ? movers / judged : null,
    medianOfMediansMs: medianOf(meds),
    medianOfMediansN: meds.length, // the recordings behind the median, which can be fewer than `judged`
    worstLostGainedPct: pcts.length ? Math.max(...pcts) : null,
    worstLostGainedN: pcts.length, // every reachable row with feet, unjudged rows included
    reason: null,
    unjudgedReason: unjudged ? `${unjudged} of ${rows.length} reachable recording(s) breached no leg the tool could evaluate, and at least one leg carried no value` : null
  };
}

/* ∅ The three shift figures read `null` on a recording that paired no foot, so the printer states
   that absence instead of calling `.toFixed` on it. A crash here lost a whole corpus walk on
   2026-11-25, ten minutes in, after 3851 recordings had been enumerated. */
const fmt2 = (v) => (v == null ? '—' : v.toFixed(2));

/* ── the verdict ─────────────────────────────────────────────────────────────────────────────── */
/* ONE BUILDER, so the sample and a real run print the same object. */
export function buildVerdict({ rows, refused, unreachable, eligible, scanned, treeReason }) {
  const reachable = rows.filter((r) => r.reachable === true);
  const sum = summarise(reachable);
  const judged = sum.judged;
  const unjudged = sum.unjudged;
  let status = 'UNKNOWN';
  let reason = null;
  if (sum.n === 0) {
    if (unreachable || refused) {
      status = 'UNDERPOWERED';
      reason = `${unreachable + refused} recording(s) read and none published a gap mask, so the sample holds no recording the hold can reach`;
    } else {
      status = 'NOT_RUN';
      reason = `${treeReason || 'no PPG recording was read, so the move was not measured'} (the walk saw ${scanned} recording(s))`;
    }
  } else if (judged === 0) {
    status = 'UNDERPOWERED';
    reason = `${sum.n} reachable recording(s) read and the bar could evaluate no leg on any of them, so it reached none of them`;
  } else if (judged < SAMPLE_FLOOR) {
    status = 'UNDERPOWERED';
    reason = `${judged} judged recording(s), against a pre-stated floor of ${SAMPLE_FLOOR}${unjudged ? ` (${unjudged} more breached no evaluable leg)` : ''}`;
  } else if (sum.movers === 0) {
    status = 'PASS';
  } else {
    status = 'FAIL';
    reason = `${sum.movers} of ${judged} recording(s) move past the bar Wren pre-stated on 2026-09-26, so the mask moves a foot set past that bar. It is the default since decision #14808, which did not rest on this bar`;
  }
  return makeVerdict({
    tool: TOOL,
    gate: 'pat-mask-census',
    status,
    population: {
      checked: judged,
      eligible: judged + unjudged + unreachable + refused,
      excluded: unjudged + unreachable + refused
    },
    criterion: {
      name: 'recordings_whose_foot_set_moves_past_the_prestated_bar',
      threshold: 0,
      unit: 'recordings',
      direction: 'lte'
    },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            movers: sum.movers,
            moverShare: sum.moverShare,
            unjudged,
            medianOfMediansMs: sum.medianOfMediansMs,
            medianOfMediansN: sum.medianOfMediansN,
            worstLostGainedPct: sum.worstLostGainedPct,
            worstLostGainedN: sum.worstLostGainedN,
            barMedianMs: BAR_MEDIAN_MS,
            barIqrMs: BAR_IQR_MS,
            barLostGainedPct: BAR_LOST_GAINED_PCT,
            eligibleWalked: eligible
          },
    reason,
    evidence: [TOOL, 'pat-feasibility-worker.js', 'ppgdex-dsp.js']
  });
}

/* ── the summary line ────────────────────────────────────────────────────────────────────────── */
/* THE SAMPLE IS NOT THE WALK (residue 2026-11-26-pat-mask-census-prose-divides-the-sample-by-the-walk).
   This line divided the reachable rows by every WALKED recording, so a default run of 24 printed
   "24 of <corpus> recording(s) reachable" — a reachability share over recordings the run never
   opened. The verdict object always held the two apart: `population.eligible` counts the sample's
   own members and `result.eligibleWalked` holds the walk. Only the prose joined them.
   Each number now prints beside the denominator it belongs to, and the sample size prints at all.
   A pure function, so the selftest reads the line CI cannot reach over a real corpus. */
export function summaryLine({ reachable, sampled, walked, tree, unreachable, refused, unjudged, movers, judged }) {
  const share = movers === null ? 'no mover share' : `${movers} of ${judged} judged past the bar`;
  return `pat-mask-census: ${reachable} of ${sampled} SAMPLED recording(s) reachable · the sample holds ${sampled} of ${walked} walked recording(s) under ${tree} · ${unreachable} wrist layout · ${refused} refused · ${unjudged} unjudged · ${share}`;
}

/* ── the record id a published verdict may carry ─────────────────────────────────────────────── */
/* A capture filename carries a device serial, so a member list holds the VENDOR and a digest. */
export function maskRecord(p) {
  const name = String(p).split('/').pop() || '';
  const vendor = /^Wellue|O2Ring/i.test(name) ? 'Wellue' : /^Polar/i.test(name) ? 'Polar' : 'unknown';
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 0xffffffff;
  return `${vendor}:${h.toString(16).padStart(8, '0')}`;
}

/* ── the synthetic finger record the selftest runs ───────────────────────────────────────────── */
/* ONE CHANNEL, so `deriveSiteFromLayout` returns 'finger' and the sentinel pass runs. The baseline
   sits far from the marker value, so `markO2BeatMarkers` reads each planted 156 as isolated and
   rejects it — a marker beside a near-156 neighbour is KEPT by the DSP, and a selftest that planted
   those would assert over a mask that is empty. */
export function syntheticFingerPpg({ fs = 125, secs = 90, hz = 1.1, markerEvery = 0 } = {}) {
  const rows = ['Phone timestamp;sensor timestamp [ns];channel 0'];
  const n = fs * secs;
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    const iso = new Date(Date.UTC(2026, 8, 26, 22, 0, 0) + Math.round(t * 1000)).toISOString().replace('Z', '');
    const beat = Math.sin(2 * Math.PI * hz * t) + 0.3 * Math.sin(4 * Math.PI * hz * t);
    const plant = markerEvery > 0 && i > 0 && i % markerEvery === 0;
    const v = plant ? 156 : Math.round(50000 + 4000 * beat);
    rows.push(`${iso};${(843960926087160899n + BigInt(Math.round(t * 1e9))).toString()};${v}`);
  }
  return rows.join('\n');
}

/* ── the selftest ────────────────────────────────────────────────────────────────────────────── */
/* The real ring captures are gitignored personal biosignal data, so `--selftest` is what CI can run:
   the pure legs over planted arrays, plus one leg that enters the REAL worker realm over a synthetic
   finger record. That last leg is what reds when a shared module the worker dereferences moves. */
let ran = 0;
const ok = (what, cond) => {
  ran++;
  if (cond) return;
  console.error(`✗ ${what}`);
  process.exitCode = 1;
};

export async function selftest() {
  const TOL = 5;
  const same = pairFeet([10, 120, 230], [10, 120, 230], TOL);
  ok('identical foot sets pair whole, with nothing lost or gained', same.pairs.length === 3 && same.lost === 0 && same.gained === 0);
  const shifted = pairFeet([10, 120, 230], [12, 122, 232], TOL);
  ok('a uniform shift inside the tolerance still pairs whole', shifted.pairs.length === 3 && shifted.lost === 0 && shifted.gained === 0);
  ok(
    'and the shift it reports is the planted one',
    shifted.pairs.every(([a, b]) => b - a === 2)
  );
  const dropped = pairFeet([10, 120, 230], [10, 230], TOL);
  ok('a foot the held leg no longer finds is LOST, never a pair with a huge shift', dropped.lost === 1 && dropped.gained === 0 && dropped.pairs.length === 2);
  const added = pairFeet([10, 230], [10, 120, 230], TOL);
  ok('a foot only the held leg finds is GAINED', added.gained === 1 && added.lost === 0 && added.pairs.length === 2);
  const empty = pairFeet([], [], TOL);
  ok('∅ two empty sets pair into nothing, and fabricate no member', empty.pairs.length === 0 && empty.lost === 0 && empty.gained === 0);
  ok('∅ an empty left set reports every right foot as gained', pairFeet([], [1, 2, 3], TOL).gained === 3);

  /* 🔴 THE FOURTH PRE-STATED NUMBER CANNOT COME OUT OF THIS PAIRING, and the old field
     printed 0 for it on every recording. This leg walks every rate from 1 to 500 Hz and every
     index distance the pairing accepts, and counts the combinations whose paired shift passes the
     window. A 0 here is the proof that the field could never read anything else. */
  let pairable = 0;
  let pastWindow = 0;
  for (let fs = 1; fs <= 500; fs++) {
    const tol = (PAIR_TOL_MS / 1000) * fs;
    for (let d = 0; d <= Math.ceil(tol) + 1; d++) {
      if (Math.abs(d) > tol) continue;
      pairable++;
      if (Math.abs((d / fs) * 1000) > PAIR_TOL_MS) pastWindow++;
    }
  }
  ok(
    'no distance the pairing accepts yields a shift past the window, at any rate from 1 to 500 Hz',
    pairable > 5000 && pastWindow === 0,
    `${pairable} pairable combination(s), ${pastWindow} past the window`
  );
  ok('∅ so the reason the null carries names the window that bounds it', /cannot exceed the 40 ms window/.test(BEYOND_TOL_REASON));

  ok('the median of an odd set is its middle', medianOf([3, 1, 2]) === 2);
  ok('the median of an even set is the mean of the two middles', medianOf([1, 2, 3, 4]) === 2.5);
  ok('∅ the median of nothing is null, never 0', medianOf([]) === null);
  ok('the quartiles interpolate', quantileOf([0, 1, 2, 3, 4], 0.25) === 1 && quantileOf([0, 1, 2, 3, 4], 0.75) === 3);
  ok('∅ a quantile of nothing is null, never 0', quantileOf([], 0.25) === null);

  /* ── THE SUMMARY LINE NAMES ITS OWN DENOMINATORS ────────────────────────────────────────────
     The residue this fixes: a default run sampled 24 recordings and printed the reachable count
     against the WHOLE walk, which a reader takes for a reachability share. These legs pin both
     denominators and the sample size, over numbers CI can hold without a corpus. */
  const line = summaryLine({ reachable: 20, sampled: 24, walked: 311, tree: 'uploads/', unreachable: 3, refused: 1, unjudged: 2, movers: 0, judged: 18 });
  ok('the reachable count divides by the SAMPLE, never by the walk', /20 of 24 SAMPLED recording\(s\) reachable/.test(line), line);
  ok('…and the walk prints beside the sample size, so the sample is visible at all', /the sample holds 24 of 311 walked recording\(s\)/.test(line), line);
  ok('CONTROL · the walked count never stands as the reachable denominator', !/20 of 311/.test(line), line);
  ok('the mover share keeps its own denominator', /0 of 18 judged past the bar/.test(line), line);
  ok(
    '∅ no mover share prints as a named absence, never as 0 of 0',
    /no mover share/.test(summaryLine({ reachable: 0, sampled: 24, walked: 311, tree: 'uploads/', unreachable: 24, refused: 0, unjudged: 0, movers: null, judged: 0 }))
  );

  const sPart = summarise([
    { movesBar: false, shiftMedianMs: 1, lostGainedPct: 0.5 },
    { movesBar: null, shiftMedianMs: null, lostGainedPct: 0.8 },
    { movesBar: null, shiftMedianMs: null, lostGainedPct: null }
  ]);
  ok('each headline figure carries the count of recordings behind it', sPart.medianOfMediansN === 1 && sPart.worstLostGainedN === 2 && sPart.worstLostGainedPct === 0.8);
  const sEmpty = summarise([]);
  ok('∅ a summary over no recording reports null shares and a reason, never 0', sEmpty.movers === null && sEmpty.moverShare === null && /quotient of nothing/.test(sEmpty.reason));

  /* 🔴 THE REGRESSION THIS CRITERION EXISTS TO REFUSE: recordings read, none of them reachable, 0
     movers — and a count-the-movers verdict would call that a PASS over an empty set. */
  const vNone = buildVerdict({ rows: [], refused: 0, unreachable: 4, eligible: 4, scanned: 4, treeReason: null });
  ok('a sample the hold cannot reach is UNDERPOWERED, never a PASS over 0 at risk', vNone.status === 'UNDERPOWERED');
  ok('and it names why rather than reporting them as recordings that held still', /none published a gap mask/.test(vNone.reason || ''));
  ok('an unreachable recording is EXCLUDED, not checked', vNone.population.checked === 0 && vNone.population.excluded === 4);

  const vNothing = buildVerdict({ rows: [], refused: 0, unreachable: 0, eligible: 0, scanned: 0, treeReason: 'the corpus tree is not here' });
  ok('a run that read nothing at all is NOT_RUN — it examined nothing', vNothing.status === 'NOT_RUN');
  ok('and NOT_RUN carries result null by contract', vNothing.result === null);
  ok('and the tree reason travels in the reason, where no reader takes it for a result', /corpus tree is not here/.test(vNothing.reason || ''));

  const mk = (movesBar, med) => ({ reachable: true, movesBar, moves: movesBar, shiftMedianMs: med, lostGainedPct: 0.1 });
  const vThin = buildVerdict({ rows: [mk(false, -0.6), mk(false, -0.5)], refused: 0, unreachable: 0, eligible: 2, scanned: 2 });
  ok('a reachable sample under the pre-stated floor is UNDERPOWERED', vThin.status === 'UNDERPOWERED' && /floor of 3/.test(vThin.reason || ''));
  const vHeld = buildVerdict({ rows: [mk(false, -0.6), mk(false, -0.5), mk(false, -0.7)], refused: 0, unreachable: 1, eligible: 4, scanned: 4 });
  ok('a sample at the floor where no recording passes the bar is a PASS', vHeld.status === 'PASS');
  ok('and the PASS carries the constant shift the row already measured as harmless', vHeld.result.medianOfMediansMs === -0.6);
  const vMove = buildVerdict({ rows: [mk(true, -0.6), mk(false, -0.5), mk(false, -0.7)], refused: 0, unreachable: 0, eligible: 3, scanned: 3 });
  ok('one recording past the bar reads FAIL', vMove.status === 'FAIL');
  ok('and the FAIL says whose bar it is', /Wren pre-stated on 2026-09-26/.test(vMove.reason || ''));
  ok('checked + excluded = eligible holds across the partition', vHeld.population.checked + vHeld.population.excluded === vHeld.population.eligible);

  /* 🔴 THE SAME REGRESSION ONE LEVEL IN, measured 2026-11-25. `maskOne` publishes
     `movesBar: null` for a recording that paired no foot inside the tolerance, and the old share
     divided by every reachable row. So a sample of nothing but unjudged recordings carried 0 movers
     and read as a PASS over a population the bar never reached. */
  const mkU = (paired) => ({ reachable: true, movesBar: null, moves: true, shiftMedianMs: null, shiftIqrMs: null, lostGainedPct: null, paired });
  const vUn = buildVerdict({ rows: [mkU(0), mkU(0), mkU(0)], refused: 0, unreachable: 0, eligible: 3, scanned: 3 });
  ok('∅ a sample the bar reached on no recording is UNDERPOWERED, never a PASS over 0 movers', vUn.status === 'UNDERPOWERED');
  ok('and it names the legs it could not evaluate rather than a mover count', /could evaluate no leg on any of them/.test(vUn.reason || ''));
  ok('an unjudged recording is EXCLUDED, not checked', vUn.population.checked === 0 && vUn.population.excluded === 3 && vUn.population.eligible === 3);
  const vMix = buildVerdict({ rows: [mk(true, -0.6), mk(false, -0.5), mk(false, -0.7), mkU(0)], refused: 0, unreachable: 0, eligible: 4, scanned: 4 });
  ok('the mover share divides by the JUDGED recordings alone', vMix.result.moverShare === 1 / 3);
  ok('and the verdict carries the unjudged count where a reader sees it', vMix.result.unjudged === 1 && vMix.population.checked === 3);
  ok('checked + excluded = eligible holds with an unjudged row in the sample', vMix.population.checked + vMix.population.excluded === vMix.population.eligible);
  ok('∅ the printer states an absent shift median, never a number', fmt2(null) === '—' && fmt2(-0.6) === '-0.60');
  ok('CONTROL · a judged sample reports the share over its own rows', vHeld.result.moverShare === 0 && vHeld.result.unjudged === 0);

  /* ∅ The three-valued OR, head on. `null` must mean "no evaluable leg breached", never "a leg was
     absent", or a recording whose whole foot set the hold replaced reads as unjudged. */
  ok('∅ a lost-or-gained breach alone judges the recording, with both shift legs present', barVerdict(0.1, 0.2, 200) === true);
  ok('∅ and it still judges when the shift legs carry no value at all', barVerdict(null, null, 200) === true);
  ok('∅ a median breach alone judges it too', barVerdict(6, null, 0.5) === true);
  ok('∅ an absent leg leaves the row UNJUDGED when no evaluable leg breached', barVerdict(null, null, 0.5) === null);
  ok('∅ and a row with no evaluable leg at all stays unjudged', barVerdict(null, null, null) === null);
  ok('CONTROL · every leg present and none breached reads false, never null', barVerdict(0.1, 0.2, 0.5) === false);
  ok('CONTROL · the bar keeps the thresholds Wren pre-stated, so 5 ms exactly breaches', barVerdict(5, 0.2, 0.5) === true && barVerdict(4.99, 0.2, 0.5) === false);
  ok(
    'every non-PASS carries a reason',
    [vNone, vNothing, vThin, vMove].every((v) => typeof v.reason === 'string' && v.reason.length > 0)
  );
  ok('∅ the bar travels in the result, so a reader never guesses which threshold judged the run', vHeld.result.barMedianMs === BAR_MEDIAN_MS && vHeld.result.barIqrMs === BAR_IQR_MS);

  ok('a masked record carries no serial', !/0C301E3F|S4AW/.test(maskRecord('/x/Wellue_O2Ring-S_S4AW1234_20260824052358_PPG.txt')));
  ok('a masked record still names the vendor', maskRecord('/x/Wellue_O2Ring-S_S4AW1234_20260824052358_PPG.txt').startsWith('Wellue:'));
  ok('and a Polar stream reads Polar', maskRecord('/x/Polar_VeritySense_0C301E3F_1_PPG.txt').startsWith('Polar:'));

  /* ══ THE REALM CARRIES THE WHOLE WORKER SPINE — MEASURED, NOT LISTED ══════════════════════════
     A list of expected module names drifts from the worker, so this leg runs BOTH legs of `maskOne`
     over a synthetic finger record inside the real realm. The next shared-module addition reds here
     with its own ReferenceError rather than refusing every recording in silence. */
  {
    const worker = await loadWorker();
    const marked = syntheticFingerPpg({ markerEvery: 113 });
    let row = null,
      err = null;
    try {
      row = maskOne(worker, marked);
    } catch (e) {
      err = String((e && e.message) || e);
    }
    ok(`both legs run over a synthetic finger record in the real realm — threw: ${err || 'nothing'}`, row != null && row.reachable === true);
    ok('the DSP published a gap mask for the one-channel layout, so the hold reaches it', row != null && row.gapSamples > 0);
    ok('the held leg reports holding exactly the samples the mask marks', row != null && row.gapSamplesHeld === row.gapSamples);
    ok('the raw leg finds feet on the synthetic pulse', row != null && Number.isFinite(row.feetRaw) && row.feetRaw > 10);
    ok('both legs report a finite shift median, so the pairing found partners', row != null && Number.isFinite(row.shiftMedianMs));
    ok('the realm defines ConsensusDissent by name — the module whose absence refuses every recording', typeof worker.ConsensusDissent === 'object' && worker.ConsensusDissent !== null);
    ok('CONTROL · a name no file defines reads undefined in the same realm, so the leg above is not vacuous', typeof worker.NoSuchModuleHere === 'undefined');

    /* ∅ CONTROL · A FINGER RECORD WITH NO MARKER IS REACHABLE WITH A MEASURED ZERO, which is not the
       same fact as a layout the mask never covered. Both read 0 movement; only one was looked at. */
    /* Report 486 · a hold switch the worker ignores is refused, not read as a recording that held still. */
    const refusalOf = (holdGaps) => {
      try {
        maskOne({ ppgFootTimes: (t) => worker.ppgFootTimes(t, null, { holdGaps }) }, marked);
        return null;
      } catch (e) {
        return e.message;
      }
    };
    ok('a raw leg that held the markers refuses the recording by name', /the raw leg held \d+ marked/.test(refusalOf(true) || ''));
    ok('the hold moves the planted record, so the two legs differ', row != null && row.moves === true);
    ok('a held leg that held nothing refuses the recording by name', /switch off/.test(refusalOf(false) || ''));
    const clean = maskOne(worker, syntheticFingerPpg({ markerEvery: 0 }));
    ok('a finger record carrying no marker is REACHABLE with a measured zero', clean.reachable === true && clean.gapSamples === 0);
    ok('and holding nothing moves no foot', clean.feetRaw === clean.feetHeld && clean.lost === 0 && clean.gained === 0);
    ok('∅ and the count of feet past the window is null on a real row, never a measured 0', clean.feetBeyondTol === null);
    ok('∅ and that null travels with its reason', /one lost plus one gained/.test(clean.feetBeyondTolReason || ''));

    /* ∅ CONTROL · THE WRIST LAYOUT IS EXCLUDED BY THE DSP'S OWN SITE RULE, not by a filename. */
    const wrist = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
    for (let i = 0; i < 125 * 60; i++) {
      const t = i / 125;
      const iso = new Date(Date.UTC(2026, 8, 26, 22, 0, 0) + Math.round(t * 1000)).toISOString().replace('Z', '');
      const beat = Math.sin(2 * Math.PI * 1.1 * t);
      const v = (g) => Math.round(-300000 + g * 4000 * beat);
      wrist.push(`${iso};${(843960926087160899n + BigInt(Math.round(t * 1e9))).toString()};${v(1)};${v(0.9)};${v(1.1)};-614694`);
    }
    const w = maskOne(worker, wrist.join('\n'));
    ok('a wrist layout is UNREACHABLE, because 156 carries no meaning in a count stream', w.reachable === false);
    ok('and the exclusion names the DSP rule rather than a guess', /not a finger layout/.test(w.reason || ''));
  }
  console.log(`selftest: all ${ran} assertions passed`);
}

/* ── main ────────────────────────────────────────────────────────────────────────────────────── */
/* THE ARGV HELPERS SIT AT MODULE SCOPE, not inside `main`: the flag-arity scan bounds a helper's
   body at the next column-0 declaration, so an indented pair reads as ONE body (row
   2026-11-01-the-flag-arity-scan-bounds-a-helper-body-at-column-0). */
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valueOf = (f) => {
  const i = argv.indexOf(f);
  return i === -1 ? null : argv[i + 1];
};
async function main() {
  refuseUnknownArgvOrExit(argv, { valued: ['--limit', '--tree'], boolean: ['--check', '--json', '--selftest', '--verdict-sample'] }, { tool: 'pat-mask-census' });
  if (has('--selftest')) {
    await selftest();
    // Zero is the success code itself, so no measurement reaches this line.
    process.exit(process.exitCode || 0); // absence-ok: a process exit code, not a measurement
  }
  if (has('--verdict-sample')) {
    /* A walk over a root that cannot exist: it reads no recording, so the one builder above prints
       NOT_RUN — the status that says it examined nothing, never a PASS over an empty set. */
    const paired = pairRecordings(resolve(ROOT, 'no-such-tree-for-a-verdict-sample'));
    printVerdict(buildVerdict({ rows: [], refused: 0, unreachable: 0, eligible: 0, scanned: paired.scanned, treeReason: paired.reason }));
    process.exit(0);
  }
  const limitRaw = valueOf('--limit');
  const limit = limitRaw == null ? SAMPLE_DEFAULT : Number(limitRaw);
  if (!Number.isFinite(limit) || limit < 1) {
    console.error(`${TOOL}: --limit must be a positive number, read ${String(limitRaw)}`);
    process.exit(2);
  }
  const tree = valueOf('--tree') || resolveCorpus(ROOT);
  /* THE POPULATION THIS ROOT OFFERS is published by `tools/pat-pinned-move.mjs`, which walks the
     same `_PPG.txt` set under the same root. One census per population movement claim is enough; a
     second snapshot here would print a second verdict about the same walk. */
  const paired = pairRecordings(String(tree));
  const all = [...paired.withCompanion, ...paired.withoutCompanion].sort();
  const sample = sampleOf(all, limit);
  const rows = [];
  let refused = 0;
  let unreachable = 0;
  let worker = null;
  if (sample.length) worker = await loadWorker();
  /* The reason prints ONCE, because it holds for every row: a reader who meets `null` in a row
     needs it, and 869 copies of it hide the rows. */
  if (sample.length) console.log(`  ∅ every row reads "past ${PAIR_TOL_MS} ms: null" — ${BEYOND_TOL_REASON}`);
  for (const p of sample) {
    const rec = maskRecord(p);
    let text = null;
    if (!existsSync(p)) {
      refused++;
      console.log(`  ⊘ ${rec} — it left the tree between the walk and the read`);
      continue;
    }
    try {
      text = readFileSync(p, 'utf8');
    } catch (e) {
      refused++;
      console.log(`  ⊘ ${rec} — unreadable: ${(e && e.message) || e}`);
      continue;
    }
    let row = null;
    try {
      row = maskOne(worker, text);
    } catch (e) {
      refused++;
      console.log(`  ⊘ ${rec} — ${String((e && e.message) || e)}`);
      text = null;
      continue;
    }
    text = null; // one recording at a time: the next read must not wait on this buffer
    if (!row.reachable) {
      unreachable++;
      console.log(`  ⊘ ${rec} — ${row.reason}`);
      continue;
    }
    rows.push({ rec, ...row });
    const mark = row.movesBar === true ? '△' : row.movesBar === false ? '=' : '?';
    console.log(
      `  ${mark} ${rec} — ${row.gapSamples} marker sample(s) held · feet ${row.feetRaw} raw · ${row.feetHeld} held · shift median ${fmt2(row.shiftMedianMs)} ms · IQR ${fmt2(row.shiftIqrMs)} ms · ${row.lost} lost · ${row.gained} gained (${fmt2(row.lostGainedPct)} %) · past ${PAIR_TOL_MS} ms: null${row.movesBar === null ? ` · BAR UNJUDGED: ${row.paired} foot pair(s) survived the ${PAIR_TOL_MS} ms tolerance and no evaluable leg breached the bar` : ''}`
    );
  }
  const verdict = buildVerdict({ rows, refused, unreachable, eligible: all.length, scanned: paired.scanned, treeReason: paired.reason });
  const sum = summarise(rows);
  console.log(
    summaryLine({
      reachable: rows.length,
      sampled: sample.length,
      walked: all.length,
      tree: displayTree(String(tree)),
      unreachable,
      refused,
      unjudged: sum.unjudged,
      movers: sum.movers,
      judged: sum.judged
    })
  );
  printVerdict(verdict, { json: has('--json') });
  process.exit(exitFor(verdict.status, { couldNotLook: true }));
}

if (isCliEntry(import.meta.url)) await main();
