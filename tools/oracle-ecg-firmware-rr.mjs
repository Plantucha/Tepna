#!/usr/bin/env node
/*
 * tools/oracle-ecg-firmware-rr.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE ORACLE HARNESS, ECG LEG — Tepna's Pan–Tompkins against an INDEPENDENT detector on real H10 nights
 *
 * Runs MEASUREMENT-PROVENANCE-ROADMAP §5's first target over the real corpus: every H10 night that
 * carries both `_ECG.txt` and `_RR.txt` is scored as ECGDex's own R-peak train (sub-sample-refined
 * Pan–Tompkins, Malik-corrected NN) against the strap FIRMWARE's RR train — Polar's detector, run in
 * the strap on the same lead — paired beat by beat, with HR/RR agreement, rMSSD and SDNN on the two
 * trains, and every band stated below BEFORE the first night was read.
 *
 * ── THE REFERENCE IS THE FIRMWARE, AND WHY THAT IS THE RIGHT ONE ─────────────────────────────────
 * §5 names "WFDB/PhysioNet tooling, NeuroKit2-class algorithms" as candidate references and asks for
 * quarantine (a dev-dependency, pinned, a SOUP note, never in a bundle). This harness needs none of
 * that: the corpus ALREADY carries a second, independent implementation of QRS detection on every
 * night — the strap's own firmware — and it is the one that matters for this hardware, because it saw
 * the same 130 Hz single lead the shipped detector sees. MIT-BIH answers a different question
 * (`tools/ecg-physionet-differential.mjs`: do we find the beats experts marked on 360 Hz tape) and is
 * already built. Zero runtime SOUP, zero new dev-deps; the quarantine is satisfied by construction.
 *
 * ── PLACEMENT ──────────────────────────────────────────────────────────────────────────────────
 * §5 says `tools/oracle/`. Both tool gates (`tools/selftest-all.mjs` and `tools/tools-index.mjs`) read
 * `tools/` NON-recursively, so a subdirectory would put this harness outside every gate — the
 * examined-nothing shape in the instrument built to catch it. It lives at the top level with an
 * `oracle-` prefix instead, and imports nothing a bundle could reach.
 *
 * ── MACHINE-PRINTED, EVERY RUN (§5's own rule) ─────────────────────────────────────────────────
 *   A REFERENCE IS A REFERENCE, NOT GROUND TRUTH. Disagreement opens an investigation, never an
 *   auto-fix. Agreement between two algorithms proves nothing physiological — both can be wrong the
 *   same way, and on this lead they share the signal, the electrode and the night.
 *
 * ── WHAT IS DELIBERATELY NOT COMPARED (the kind-instrument rule) ────────────────────────────────
 * ECGDex REFUSES artifact spans and pins rails; the firmware does not. Those are features, not
 * disagreements, and forcing a beat-for-beat comparison across them would score the refusal as a
 * miss. So the pairing is INDEX alignment on the interval trains (`ECGDSP.alignFirmwareRR`), which
 * re-fits its offset per window and REPORTS where the pairing decays instead of averaging over it;
 * the per-beat statistics below are taken over the alignment's own stable range. The `_RR.txt` axis
 * is arrival-stamped (BLE batching), so a time-window pairing is not available and is not faked.
 *
 * ── PRE-STATED BANDS — registered before the first run; do not move them after seeing a number ──
 * Per night, then POOLED as the median across nights with n beside it. One sample at 130 Hz is 7.7 ms.
 *
 *   BEAT COUNT     |nSelf − nDev| / nDev
 *                    ≤ 1 %      CONSISTENT — the two detectors see the same beats
 *                    1–3 %      SHORTFALL   — one side drops or adds beats; report which night
 *                    > 3 %      INVESTIGATE — not the same recording, or a detector failing on it
 *   PER-BEAT RR    median |self − firmware| over the stable range
 *                    ≤ 8 ms     CONSISTENT — within one sample of each other
 *                    8–20 ms    SHORTFALL
 *                    > 20 ms    INVESTIGATE
 *   RR LoA         95 % limits of agreement half-width (1.96·SD of paired differences, stable range)
 *                    ≤ 30 ms    CONSISTENT;  30–60 SHORTFALL;  > 60 INVESTIGATE
 *   MEAN RR        |dMean| ≤ 1 %  CONSISTENT;  1–3 % SHORTFALL;  > 3 % INVESTIGATE
 *   rMSSD          |dRMSSD| ≤ 10 % CONSISTENT; 10–25 % SHORTFALL; > 25 % INVESTIGATE
 *   SDNN           |dSDNN|  ≤ 5 %  CONSISTENT;  5–15 % SHORTFALL; > 15 % INVESTIGATE
 *   PAIRING DECAY  `alignFirmwareRR.pairingDecays` — COUNTED and LISTED, never banded: a night whose
 *                  pairing decays is the "disagreement opens an investigation" case by definition.
 *
 *   POOLED VERDICT per statistic = the band of the across-night MEDIAN, quoted with n nights and total
 *   beats. A night in INVESTIGATE is listed by name. Fewer than 10 scored nights ⇒ the pooled line
 *   prints UNDERPOWERED and no verdict. This tool ships no DSP change; a SHORTFALL or worse is a
 *   finding for a SEPARATE PR.
 *
 * ── PPG LEG ────────────────────────────────────────────────────────────────────────────────────
 * §5 also names PPG pulse detection on Verity nights. The Verity's `_PPI.txt` is the analogous
 * firmware train and CLAUDE.md records it as often header-only; this run reports its COVERAGE
 * (nights with ≥ 300 PPI rows) and compares nothing — the PPG comparison is its own unit, sized from
 * that count. Reported as coverage, not as a result.
 *
 * ── KNOWN LIMIT OF THE PAIRING, found on the first corpus run (2026-09-21) ────────────────────────
 * Per-beat agreement is BIMODAL over 52 nights: ~20 pair within a sample (median |Δ| ≈ 1 ms) and the
 * rest sit at 30–50 ms — not two detectors disagreeing by 5 samples, but the INDEX alignment losing
 * the train. The firmware RR file spans the whole BLE connection while ECGDex's NN covers the accepted
 * stretch, so on 45 of 52 nights the firmware has MORE beats (up to +34 %), often as bursts where
 * ECGDex refused; `alignFirmwareRR` re-fits its offset within ±60 beats per decile, and a burst wider
 * than that is unrecoverable for the rest of the night. `pairingDecays` does NOT flag it (a uniformly
 * wrong pairing is not a decaying one). So: read rMSSD / mean-RR (whole-train, pairing-free) as the
 * detector comparison; read the per-beat lines as "paired within a sample on N nights" and treat the
 * remainder as UNPAIRED, not disagreeing. The instrument that fixes this is a time-anchored pairing —
 * cumulate the firmware RR into a device axis, re-anchor it on the arrival stamps every few hundred
 * beats, and pair by tolerance window — which is the pairing §5 asked for and the next unit.
 *
 * ── TIME-ANCHORED PAIRING (added 2026-09-21, AFTER the index-alignment run and BEFORE its own first run) ──
 * The pairing §5 literally asks for. The firmware RR is CUMULATED into a device axis; per window of
 * 300 beats the axis is anchored to host time by the LOWER ENVELOPE (5th percentile) of
 * `arrival − cumulative` — arrival is never earlier than the beat, so the envelope is the minimum
 * delivery delay, and per-window fitting absorbs drift and any stretch the firmware did not deliver
 * (`anchorJumps` counts windows whose anchor moved > 2 s from the previous one). Beats are then paired
 * ONE-TO-ONE, nearest neighbour within ±150 ms; a firmware beat outside ECGDex's accepted coverage
 * (a gap > 3 s in its own beat train) is `outsideCoverage`, never a miss — the kind-instrument rule.
 *
 *   PRE-STATED BANDS (time pairing)
 *   MATCHED SELF      share of ECGDex beats with a firmware beat within the window
 *                       ≥ 97 %  CONSISTENT;  90–97 % SHORTFALL;  < 90 % INVESTIGATE
 *   MATCHED FIRMWARE  share of firmware beats INSIDE ECGDex coverage that pair
 *                       ≥ 97 %  CONSISTENT;  90–97 % SHORTFALL;  < 90 % INVESTIGATE
 *   RR ON PAIRS       self NN vs firmware RR on consecutively-matched pairs — the SAME bands as the
 *                     index pairing above (median |Δ| ≤ 8/20 ms; LoA ≤ 30/60 ms)
 *   ANCHOR JUMPS      counted and listed, not banded.
 *   COVERED FIRMWARE  share of anchored firmware beats inside ECGDex coverage: in the verdict, not banded.
 *   STREAM LATENCY    the firmware RR stream is delivered a CONSTANT ~2.7 s after the beat (measured
 *                     2026-07-24: p5–p95 spread 226 ms around it), which no arrival envelope can see
 *                     because every row carries it. It is recovered per night by COINCIDENCE SEARCH —
 *                     the lag in [−6, +6] s (10 ms steps) that maximises ±tol coincidences between the
 *                     two point processes — which does not use the index alignment and is robust to
 *                     surplus beats. Reported as `latencyMs`; a night whose best lag sits at the search
 *                     edge is REFUSED for the time leg (the answer would be the window).
 *   Pooled verdict = band of the across-night median, n beside it, ≥ 10 nights.
 *   ⚠️ ±150 ms and 300-beat windows are CHOICES, stated here; `--tol` / `--anchor-window` re-run them and
 *   a result that moves materially with them is reported as such, not as a finding about the detectors.
 *
 * ── NO FETCHING; ABSENCE IS A SKIP ─────────────────────────────────────────────────────────────
 * Never downloads. No nights ⇒ SKIP printing the roots searched, no metrics. P5 gates PUBLICATION
 * of benchmark numbers, not measurement (owner 2026-09-12): run it, act on it, do not quote it out.
 *
 *   node tools/oracle-ecg-firmware-rr.mjs --selftest
 *   node tools/oracle-ecg-firmware-rr.mjs --verdict-sample   # the tepna.verdict/1 object over SYNTHETIC pooled input — no corpus, no DSP;
 *                                                            # what `tools/verdict-adoption.mjs --check` runs in CI to assert the shape
 *   node tools/oracle-ecg-firmware-rr.mjs [--root <captures root>] [--min-beats 3600] [--limit N] [--tol 150] [--anchor-window 300] [--json]
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { coverageIdentity, digestNights, notANight, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { printVerdict } from './verdict-emit.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { exitFor } from './verdict-exit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOTS = ['/srv/data/tepna-corpus/smoketest-captures', join(HERE, '..', 'uploads', 'captures')];
const SAMPLE_MS_130 = 1000 / 130;

export const BANDS = {
  matchedPct: [97, 90],
  beatCountPct: [1, 3],
  medianAbsMs: [8, 20],
  loaMs: [30, 60],
  dMeanPct: [1, 3],
  dRMSSDPct: [10, 25],
  dSDNNPct: [5, 15],
  minNights: 10
};

export function band(key, v) {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  const [a, b] = BANDS[key];
  if (a > b) return v >= a ? 'CONSISTENT' : v >= b ? 'SHORTFALL' : 'INVESTIGATE'; // higher-is-better keys
  return v <= a ? 'CONSISTENT' : v <= b ? 'SHORTFALL' : 'INVESTIGATE';
}

/* ── time-anchored pairing ──────────────────────────────────────────────────────────────────── */

/* Firmware beat times on the HOST axis. `dev` = [{tsMs (arrival), rr}] in file order. The device axis is
   the cumulative RR; each window of `winBeats` is anchored by the 5th percentile of arrival − cumulative
   (the minimum delivery delay), and the anchor is applied to that window's beats. Returns
   {timesMs, anchors, anchorJumps}. */
export function firmwareHostTimes(dev, winBeats = 300, jumpMs = 2000) {
  const n = dev.length;
  const cum = new Float64Array(n);
  let c = 0;
  for (let i = 0; i < n; i++) {
    c += dev[i].rr;
    cum[i] = c;
  }
  const timesMs = new Float64Array(n);
  const anchors = [];
  let jumps = 0;
  for (let a = 0; a < n; a += winBeats) {
    const b = Math.min(n, a + winBeats);
    const offs = [];
    for (let i = a; i < b; i++) if (Number.isFinite(dev[i].tsMs)) offs.push(dev[i].tsMs - cum[i]);
    if (!offs.length) continue;
    offs.sort((x, y) => x - y);
    const anchor = offs[Math.floor(0.05 * (offs.length - 1))];
    if (anchors.length && Math.abs(anchor - anchors[anchors.length - 1]) > jumpMs) jumps++;
    anchors.push(anchor);
    for (let i = a; i < b; i++) timesMs[i] = cum[i] + anchor;
  }
  return { timesMs, anchors, anchorJumps: jumps };
}

/* Coverage spans of a beat train: contiguous runs with no gap > gapMs. [[startMs, endMs], …] */
export function coverageSpans(timesMs, gapMs = 3000) {
  const out = [];
  if (!timesMs.length) return out;
  let s = timesMs[0];
  for (let i = 1; i < timesMs.length; i++) {
    if (timesMs[i] - timesMs[i - 1] > gapMs) {
      out.push([s, timesMs[i - 1]]);
      s = timesMs[i];
    }
  }
  out.push([s, timesMs[timesMs.length - 1]]);
  return out;
}

function inSpans(t, spans) {
  for (const [a, b] of spans) if (t >= a && t <= b) return true;
  return false;
}

/* One-to-one nearest-neighbour pairing within ±tolMs between two SORTED time arrays. Greedy in
   |Δ| order over the candidate pairs, so a beat is never claimed twice. Returns {pairs:[[i,j,dMs]],
   unmatchedA, unmatchedB}. */
export function pairByTime(aMs, bMs, tolMs = 150) {
  const cands = [];
  let j = 0;
  for (let i = 0; i < aMs.length; i++) {
    while (j < bMs.length && bMs[j] < aMs[i] - tolMs) j++;
    for (let k = j; k < bMs.length && bMs[k] <= aMs[i] + tolMs; k++) cands.push([Math.abs(bMs[k] - aMs[i]), i, k]);
  }
  cands.sort((x, y) => x[0] - y[0]);
  const usedA = new Uint8Array(aMs.length);
  const usedB = new Uint8Array(bMs.length);
  const pairs = [];
  for (const [d, i, k] of cands) {
    if (usedA[i] || usedB[k]) continue;
    usedA[i] = 1;
    usedB[k] = 1;
    pairs.push([i, k, d]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  return { pairs, unmatchedA: aMs.length - pairs.length, unmatchedB: bMs.length - pairs.length };
}

/* Coincidence-maximising lag of train B relative to A: the shift s (ms) that maximises the number
   of A beats with a B beat within ±tol at time t_A + s. Coarse-to-fine: 100 ms steps over ±rangeMs,
   then 10 ms steps around the best. Returns {lagMs, coincidences, atEdge}. */
export function coincidenceLag(aMs, bMs, tolMs = 150, rangeMs = 6000) {
  const count = (lag) => {
    let c = 0;
    let j = 0;
    for (let i = 0; i < aMs.length; i++) {
      const t = aMs[i] + lag;
      while (j < bMs.length && bMs[j] < t - tolMs) j++;
      if (j < bMs.length && bMs[j] <= t + tolMs) c++;
    }
    return c;
  };
  /* Coarse scan for the peak AND the background: the count at a wrong lag is chance coincidence
     (~2·tol/RR of the beats), so a real latency shows as a peak well above the scan's median. No peak
     ⇒ REFUSE — a maximum always exists, a lag does not. */
  const coarse = [];
  for (let lag = -rangeMs; lag <= rangeMs; lag += 100) coarse.push([lag, count(lag)]);
  const counts = coarse.map((x) => x[1]).sort((x, y) => x - y);
  const background = counts[Math.floor(counts.length / 2)];
  let bestC = -1;
  for (const [, c] of coarse) if (c > bestC) bestC = c;
  /* The count PLATEAUS over ±tol around the true lag (every lag inside the window matches every
     beat), so the peak is a plateau and its CENTRE is the estimate — the first maximum would be the
     plateau's edge, biased by up to tol. Fine scan across the coarse plateau, then the median of the
     lags that attain the maximum. */
  const plateau = coarse.filter((x) => x[1] === bestC).map((x) => x[0]);
  const lo = Math.min(...plateau) - 100;
  const hi = Math.max(...plateau) + 100;
  let fineBest = -1;
  const fine = [];
  for (let lag = lo; lag <= hi; lag += 10) {
    const c = count(lag);
    fine.push([lag, c]);
    if (c > fineBest) fineBest = c;
  }
  const top = fine.filter((x) => x[1] === fineBest).map((x) => x[0]);
  const lagMs = top[Math.floor(top.length / 2)];
  const peakRatio = background > 0 ? fineBest / background : Number.POSITIVE_INFINITY;
  const atEdge = Math.abs(lagMs) >= rangeMs - 100;
  return { lagMs, coincidences: fineBest, background, peakRatio, atEdge, refused: atEdge || peakRatio < 2 };
}

/* The whole time-pairing leg for one night. selfMs = ECGDex beat times (host ms), selfNN = the NN
   interval ending at each beat, dev = firmware rows. */
/* Shrike 867 F1: THE SHARE COUNTS EVERY FIRMWARE BEAT ITS LABEL NAMES. A beat in an unanchored
   window left before the coverage test, so the share divided by a train that had dropped the beats
   the label claims to count, and the dropped beats could move a status. An unanchored beat is placed
   for the coverage test alone, at the night's median latency. It is never paired there. PURE. */
export function firmwareShare(paired, inCoverage, unanchoredInCoverage) {
  /* ∅ An unanchored count that was never measured leaves the denominator unknown, so the share is null. */
  if (!Number.isFinite(unanchoredInCoverage)) return null;
  const den = inCoverage + unanchoredInCoverage;
  return den > 0 ? (100 * paired) / den : null;
}

export function timePairing(selfMs, selfNN, dev, opts = {}) {
  const tol = opts.tolMs || 150;
  const fw = firmwareHostTimes(dev, opts.anchorWindow || 300);
  /* LATENCY PER WINDOW, not per night. Measured 2026-07-25/26: the stream's delivery lag sits at
     ~2.3–2.7 s for most of a night and STEPS at reconnections (1.3 s, 0.2 s, −1.2 s, +4.6 s windows
     observed), so one lag for the night pairs the majority and mis-pairs the rest. Each window of
     `lagWindow` firmware beats gets its own coincidence search against the self beats near it; a
     window with no peak is UNANCHORED — its beats are excluded from pairing and counted, never
     paired at the night's average. */
  const lagWin = opts.lagWindow || 600;
  const range = opts.lagRangeMs || 6000;
  const selfArr = Array.from(selfMs);
  const fwT = new Float64Array(fw.timesMs.length);
  const anchored = new Uint8Array(fw.timesMs.length);
  const lags = [];
  let unanchoredWindows = 0;
  let windows = 0;
  /* A window that STRADDLES a latency step has two peaks and its "best" lag pairs neither half
     (planted: 2.7 → 1.3 s mid-window lost the whole window). So a window whose best lag captures
     fewer than 70 % of its beats is HALVED and searched again, down to `minLagWindow` beats; only a
     window that cannot be anchored at that size is given up. */
  const minWin = opts.minLagWindow || 150;
  const anchorSpan = (a, b) => {
    const w = Array.from(fw.timesMs.subarray(a, b));
    windows++;
    const lo = w[0] - range - tol;
    const hi = w[w.length - 1] + range + tol;
    const near = selfArr.filter((t) => t >= lo && t <= hi);
    const L = near.length >= 50 ? coincidenceLag(near, w, tol, range) : { refused: true, coincidences: 0 };
    // halve FIRST — a straddling window's two half-peaks read as "no peak" against the chance
    // background, so a refusal at full size is not yet a refusal
    if ((L.refused || L.coincidences < 0.7 * w.length) && b - a >= 2 * minWin) {
      windows--;
      const mid = a + Math.floor((b - a) / 2);
      anchorSpan(a, mid);
      anchorSpan(mid, b);
      return;
    }
    if (L.refused) {
      unanchoredWindows++;
      return;
    }
    lags.push(L.lagMs);
    for (let i = a; i < b; i++) {
      fwT[i] = fw.timesMs[i] - L.lagMs;
      anchored[i] = 1;
    }
  };
  for (let a = 0; a < fw.timesMs.length; a += lagWin) anchorSpan(a, Math.min(fw.timesMs.length, a + lagWin));
  if (!lags.length) return { refused: 'no window found a coincidence peak — the two trains do not share a latency anywhere', windows, unanchoredWindows };
  const lagSorted = lags.slice().sort((x, y) => x - y);
  const spans = coverageSpans(selfMs, opts.coverageGapMs || 3000);
  const fwIn = [];
  let outside = 0;
  let unanchored = 0;
  let unanchoredIn = 0;
  const lagMed = median(lags);
  for (let i = 0; i < fwT.length; i++) {
    if (!anchored[i]) {
      unanchored++;
      if (inSpans(fw.timesMs[i] - lagMed, spans)) unanchoredIn++;
      continue;
    }
    if (inSpans(fwT[i], spans)) fwIn.push(i);
    else outside++;
  }
  const fwMs = fwIn.map((i) => fwT[i]);
  const P = pairByTime(Array.from(selfMs), fwMs, tol);
  const matchedSelfPct = selfMs.length ? (100 * P.pairs.length) / selfMs.length : null;
  const matchedFwPct = firmwareShare(P.pairs.length, fwMs.length, unanchoredIn);
  const dts = P.pairs.map((p) => p[2]);
  // RR on CONSECUTIVELY matched pairs: self interval i (ending at beat i) vs firmware rr at the matched row
  const dRR = [];
  for (let k = 1; k < P.pairs.length; k++) {
    const [i, j] = P.pairs[k];
    const [i0, j0] = P.pairs[k - 1];
    if (i === i0 + 1 && j === j0 + 1) dRR.push(selfNN[i] - dev[fwIn[j]].rr);
  }
  let rr = null;
  if (dRR.length >= 2) {
    const abs = dRR.map(Math.abs);
    const mean = dRR.reduce((x, y) => x + y, 0) / dRR.length;
    const sd = Math.sqrt(dRR.reduce((x, y) => x + (y - mean) * (y - mean), 0) / (dRR.length - 1));
    const sorted = dRR.slice().sort((x, y) => x - y);
    const q = (pq) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(pq * (sorted.length - 1))))];
    rr = { n: dRR.length, medianAbsMs: median(abs), biasMs: mean, loaMs: 1.96 * sd, empirical95Ms: (q(0.975) - q(0.025)) / 2 };
  }
  return {
    tolMs: tol,
    anchorWindow: opts.anchorWindow || 300,
    latencyMs: median(lags),
    latencySpreadMs: +(lagSorted[Math.floor(0.95 * (lagSorted.length - 1))] - lagSorted[Math.floor(0.05 * (lagSorted.length - 1))]).toFixed(0),
    lagWindows: windows,
    unanchoredWindows,
    unanchoredBeats: unanchored,
    unanchoredInCoverage: unanchoredIn,
    anchorJumps: fw.anchorJumps,
    nSelf: selfMs.length,
    nFirmware: fw.timesMs.length,
    firmwareInCoverage: fwMs.length,
    outsideCoverage: outside,
    paired: P.pairs.length,
    matchedSelfPct: matchedSelfPct == null ? null : +matchedSelfPct.toFixed(2),
    matchedFwPct: matchedFwPct == null ? null : +matchedFwPct.toFixed(2),
    medianDtMs: median(dts),
    rr,
    bands: {
      matchedSelf: band('matchedPct', matchedSelfPct),
      matchedFw: band('matchedPct', matchedFwPct),
      rrMedianAbs: band('medianAbsMs', rr && rr.medianAbsMs),
      rrLoa: band('loaMs', rr && rr.loaMs)
    }
  };
}

export function median(xs) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
}

/* Paired differences for the LoA. ⚠️ FIRST VERSION PAIRED WITH ONE GLOBAL OFFSET and read LoA ≈ 165 ms
   against a per-beat median of 0.45 ms on the same night — the two detectors differ by ~1.5 % of beats
   DISTRIBUTED through a night, so a single offset drifts by a beat somewhere and every later pair is
   off by one (differences at HRV scale, ~160 ms at the 95th percentile). That was the INSTRUMENT
   measuring its own pairing, not the detectors. So this pairs the way `ECGDSP.alignFirmwareRR` does:
   the night is cut into `windows`, each window fits its own offset (the one minimising the median
   |Δ| over ±maxOffset beats), and only the windows the alignment calls stable contribute. Returns
   {n, medianAbsMs, maxAbsMs, biasMs, loaMs, empirical95Ms, offsets} or null. */
export function pairedRR(selfNN, devRR, align, opts = {}) {
  if (!align || !Number.isFinite(align.offset)) return null;
  const windows = opts.windows || 10;
  const maxOff = opts.maxOffset || 60;
  const nWin = Array.isArray(align.medianAbsByWindow) ? align.medianAbsByWindow.length : windows;
  const nDev = devRR.length;
  if (nDev < windows * 2 || selfNN.length < windows * 2) return null;
  const d = [];
  const offsets = [];
  /* Shrike 867 S2: ONE DERIVED INTERVAL ENTERS THE DIFFERENCE SET ONCE. Each window picks its own
     offset, so two windows with different offsets read the same self interval, and the LoA and the
     pooled median then counted that match twice. `pairByTime` marks both sides for the time leg; the
     index leg marks the self side here, keeps the first window's claim and counts what it refused. */
  const used = new Set();
  let reused = 0;
  const lo = align.stableWindowRange ? align.stableWindowRange[0] : 0;
  const hi = align.stableWindowRange ? align.stableWindowRange[1] : nWin - 1;
  for (let w = 0; w < nWin; w++) {
    if (w < lo || w > hi) continue;
    const a = Math.floor((w * nDev) / nWin);
    const b = Math.floor(((w + 1) * nDev) / nWin);
    let best = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let off = -align.offset - maxOff; off <= -align.offset + maxOff; off++) {
      const tmp = [];
      for (let i = a; i < b; i++) {
        const sv = selfNN[i + off];
        if (Number.isFinite(sv) && Number.isFinite(devRR[i])) tmp.push(Math.abs(sv - devRR[i]));
      }
      if (tmp.length < 50) continue;
      const m = median(tmp);
      if (m < bestScore) {
        bestScore = m;
        best = off;
      }
    }
    if (best == null) continue;
    offsets.push(best);
    for (let i = a; i < b; i++) {
      const sv = selfNN[i + best];
      if (!(Number.isFinite(sv) && Number.isFinite(devRR[i]))) continue;
      if (used.has(i + best)) {
        reused++;
        continue;
      }
      used.add(i + best);
      d.push(sv - devRR[i]);
    }
  }
  if (d.length < 2) return null;
  const abs = d.map(Math.abs);
  const mean = d.reduce((x, y) => x + y, 0) / d.length;
  const sd = Math.sqrt(d.reduce((x, y) => x + (y - mean) * (y - mean), 0) / (d.length - 1));
  /* Beside the parametric LoA, the EMPIRICAL 95 % half-width ((p97.5 − p2.5)/2). Not banded — the
     band was registered on 1.96·SD and stays there — but printed, because one mispaired beat is a
     ±RR outlier that moves an SD by tens of ms while moving a percentile by nothing, and a reader
     must be able to see which of the two the LoA is measuring. */
  const sorted = d.slice().sort((x, y) => x - y);
  const q = (pq) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(pq * (sorted.length - 1))))];
  let mx = 0;
  for (const v of abs) if (v > mx) mx = v;
  return { n: d.length, medianAbsMs: median(abs), maxAbsMs: mx, biasMs: mean, loaMs: 1.96 * sd, empirical95Ms: (q(0.975) - q(0.025)) / 2, offsets, reusedSelfSkipped: reused };
}

/* §∅: the `_ECGRUNS.txt` sidecar beside the stream carries the blanking the samples cannot state —
   `0` is a legal ECG sample. An absent sidecar is validity UNKNOWN for that night, never a clean
   stream, so the tally prints beside the bands. `scoreNight` takes the TEXT and so cannot name a
   sidecar from a path: the sidecar rides `opts.runsText`, read by the caller that holds the path. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* One night: everything the bands need, or a refusal with its reason. */
export function scoreNight(ECGDSP, ecgText, rrText, opts = {}) {
  const rec = opts.runsText ? ECGDSP.parseECG(ecgText, { runsText: opts.runsText }) : ECGDSP.parseECG(ecgText);
  if (!rec || !rec.int16 || !rec.fs) return { ok: false, reason: 'ECG did not parse' };
  rec.deviceRR = ECGDSP.parseDeviceRR(rrText);
  if (!rec.deviceRR.length) return { ok: false, reason: 'firmware RR file carries no intervals' };
  const r = ECGDSP.analyze(rec, null);
  if (!r || !r.nn || r.nn.length < (opts.minBeats || 0)) return { ok: false, reason: 'fewer than ' + (opts.minBeats || 0) + ' NN beats (' + ((r && r.nn && r.nn.length) || 0) + ')' };
  /* THE SAME FILTER ON BOTH SIDES. `parseDeviceRR` keeps firmware intervals in 200–3000 ms; `r.nn`
     keeps every interval, including the ones that straddle a dropout (§∅ — flagged as `nnSpansGap`
     inside `analyze`, excluded from the headline rMSSD/SDNN there, and NOT published on the result).
     Fed raw, the self train carried 22 967 ms "rMSSD" on 2026-09-03 against a firmware 34.9 — the
     instrument comparing a non-measurement. So the self train is filtered to the firmware's own
     window before any comparison, and the count excluded is reported beside the night. ⚠️ ECGDex's
     own `validateRR`/`out.validation` are fed the raw train and carry this defect; that is a DSP
     change and a separate PR, per this tool's rule that it ships none. */
  const rawNN = Array.from(r.nn);
  const keep = rawNN.map((x) => Number.isFinite(x) && x >= 200 && x <= 3000);
  const selfNN = rawNN.filter((_, i) => keep[i]);
  /* TIME PAIRING: ECGDex beat times on the host axis (t0Ms + tt), the interval ending at each beat
     beside them; the same 200–3000 ms filter keeps the two legs on identical footing. */
  const t0 = r.t0Ms || rec.t0Ms || 0;
  const selfMs = [];
  const selfNNAtBeat = [];
  for (let i = 0; i < rawNN.length; i++) {
    if (!keep[i] || !Number.isFinite(r.tt[i])) continue;
    selfMs.push(t0 + r.tt[i] * 1000);
    selfNNAtBeat.push(rawNN[i]);
  }
  const tp = timePairing(selfMs, selfNNAtBeat, rec.deviceRR, { tolMs: opts.tolMs, anchorWindow: opts.anchorWindow });
  const selfExcluded = rawNN.length - selfNN.length;
  const v = ECGDSP.validateRR(selfNN, rec.deviceRR);
  if (!v) return { ok: false, reason: 'validateRR refused (too few intervals on one side)' };
  const al = ECGDSP.alignFirmwareRR(selfNN, rec.deviceRR, { fs: rec.fs });
  const devVals = rec.deviceRR.map((d) => d.rr);
  const pr = pairedRR(selfNN, devVals, al);
  const beatCountPct = (100 * Math.abs(v.nSelf - v.nDev)) / v.nDev;
  return {
    ok: true,
    fs: rec.fs,
    nSelf: v.nSelf,
    nDev: v.nDev,
    selfExcluded,
    beatCountPct: +beatCountPct.toFixed(3),
    dMeanPct: v.dMean,
    dRMSSDPct: v.dRMSSD,
    dSDNNPct: v.dSDNN,
    selfRMSSD: v.selfRMSSD,
    devRMSSD: v.devRMSSD,
    selfSDNN: v.selfSDNN,
    devSDNN: v.devSDNN,
    medianAbsMs: al ? al.medianAbsMs : null,
    medianAbsWorstMs: al ? al.medianAbsWorstMs : null,
    pairingDecays: !!(al && al.pairingDecays),
    offset: al ? al.offset : null,
    paired: pr,
    time: tp,
    bands: {
      beatCount: band('beatCountPct', beatCountPct),
      medianAbs: band('medianAbsMs', al ? al.medianAbsMs : null),
      loa: band('loaMs', pr ? pr.loaMs : null),
      dMean: band('dMeanPct', v.dMean),
      dRMSSD: band('dRMSSDPct', v.dRMSSD),
      dSDNN: band('dSDNNPct', v.dSDNN)
    }
  };
}

/* ── THE POPULATION THIS ORACLE WAS OFFERED ───────────────────────────────────────────────────────
   Row 2026-10-21-forty-one-corpus-enumerators-report-no-population. `discoverPairs` walks EVERY
   subdirectory of EVERY root and keeps the ones holding an H10 ECG+RR pair, so the set it scored is
   a subset of a set nobody reported. `snapshotNights` with a rule of `/./` is that walk's own rule,
   and a narrower night-shaped rule here would publish a population this tool never used.

   TWO ROOTS, ONE NIGHT NAME. `main` keys its one-pair-per-night Map on the bare directory name, so a
   name carried by both roots is ONE night to this tool. The union below therefore dedupes bare names
   rather than qualifying them by root: the population has to be the set the tool can score, not a
   larger set its own Map would collapse. */
export function unionNights(snaps) {
  const live = snaps.filter((s) => s.ok);
  const names = [...new Set(live.flatMap((s) => s.nights))].sort();
  const pool = (k) => [...new Set(live.flatMap((s) => s[k] || []))].sort();
  return {
    ok: live.length > 0,
    root: snaps.map((s) => s.root).join(' + '),
    reason: live.length ? null : snaps.map((s) => `${s.root}: ${s.reason}`).join('; '),
    /* One open root must not hide the reason that another root gave. */
    rootsNotOpened: snaps.filter((s) => !s.ok).map((s) => ({ root: s.root, reason: s.reason })),
    n: names.length,
    nights: names,
    digest: live.length ? digestNights(names) : null,
    maxCtimeMs: live.reduce((m, s) => (s.maxCtimeMs != null && (m === null || s.maxCtimeMs > m) ? s.maxCtimeMs : m), null),
    at: snaps.length ? snaps[0].at : null,
    rule: snaps.length ? snaps[0].rule : null,
    /* FORWARDED, not asserted: `unionNights` is exported and takes any snapshots, so a hand-written
       `false` here states the default-rule answer for a rule this function never sees. Every sibling
       above derives from `snaps`; this one now does too, and a snapshot that carried no answer
       forwards none. */
    ruleIsDefault: snaps.length ? (snaps[0].ruleIsDefault ?? null) : null,
    /* ∅: no root enumerated, so the rule's effect was never measured — not "it refused nothing". */
    rejectedNightShaped: live.length ? pool('rejectedNightShaped') : null,
    admittedNonNight: live.length ? pool('admittedNonNight') : null
  };
}

/* THE OTHER HALF OF A RULE WIDER THAN NIGHT-SHAPED comes from `corpus-scope.mjs` now. The set
   arithmetic was identical in both device oracles and only the sentence about what the night lacked
   differed, so a widening of the question moved two files
   (row 2026-10-22-the-removal-namer-is-duplicated-in-two-oracles). This tool keeps the sentence —
   below, where it says the directory held no H10 pair — and the legs that accept the shared namer
   against ITS OWN shape: a pair list with no `ok`, where a pair's existence is the read. */

/* ── corpus discovery: an ECG file and the RR file that shares its stamp ──────────────────────── */
/* A DIRECTORY NOBODY COULD READ IS NOT A DIRECTORY THAT HOLDS NO PAIR (§∅). `unread` collects it by name
   with its reason. A plain file in the root answers ENOTDIR, and that one is a fact, not a refusal. */
export function discoverPairs(root, unread = []) {
  const out = [];
  if (!existsSync(root)) return out;
  let nights;
  try {
    nights = readdirSync(root).sort();
  } catch (e) {
    unread.push({ night: null, dir: root, reason: (e && e.code) || String(e) });
    return out;
  }
  for (const night of nights) {
    const d = join(root, night);
    let names;
    try {
      names = readdirSync(d);
    } catch (e) {
      if (!e || e.code !== 'ENOTDIR') unread.push({ night, dir: d, reason: (e && e.code) || String(e) });
      continue;
    }
    for (const n of names) {
      const m = /^(Polar_H10_[^_]+_(\d{14}))_ECG\.txt$/.exec(n);
      if (!m) continue;
      const rr = m[1] + '_RR.txt';
      if (names.includes(rr)) out.push({ night, stamp: m[2], ecg: join(d, n), rr: join(d, rr), bytes: statSync(join(d, n)).size });
    }
  }
  return out;
}

export function ppiCoverage(root) {
  let nights = 0;
  let usable = 0;
  if (!existsSync(root)) return { nights, usable };
  for (const night of readdirSync(root)) {
    let names;
    try {
      names = readdirSync(join(root, night));
    } catch {
      continue;
    }
    const ppi = names.filter((n) => /VeritySense.*_PPI\.txt$/.test(n));
    if (!ppi.length) continue;
    nights++;
    const rows = Math.max(
      ...ppi.map(
        (n) =>
          readFileSync(join(root, night, n), 'utf8')
            .split('\n')
            .filter((l) => /^\d{4}-/.test(l)).length
      )
    );
    if (rows >= 300) usable++;
  }
  return { nights, usable };
}

/** PURE. The covered share of one night in percent, or null when the time leg refused or gave no counts. */
export function coveredPct(t) {
  if (!t || t.refused || !Number.isFinite(t.firmwareInCoverage) || !Number.isFinite(t.outsideCoverage)) return null;
  const all = t.firmwareInCoverage + t.outsideCoverage;
  return all ? (100 * t.firmwareInCoverage) / all : null;
}

export function pooled(rows) {
  const ok = rows.filter((r) => r.ok);
  const stat = (k, get) => {
    const v = ok.map(get);
    const m = median(v);
    const n = v.filter(Number.isFinite).length;
    /* The floor counts the nights that gave a value. A night whose leg refused gives none. */
    return { median: m, n, band: n >= BANDS.minNights ? band(k, m) : 'UNDERPOWERED' };
  };
  return {
    nights: ok.length,
    refused: rows.length - ok.length,
    beats: ok.reduce((a, r) => a + r.nSelf, 0),
    beatCount: stat('beatCountPct', (r) => r.beatCountPct),
    medianAbs: stat('medianAbsMs', (r) => r.medianAbsMs),
    loa: stat('loaMs', (r) => (r.paired ? r.paired.loaMs : null)),
    empirical95: { median: median(ok.map((r) => (r.paired ? r.paired.empirical95Ms : null))), n: ok.filter((r) => r.paired).length, band: 'not banded' },
    dMean: stat('dMeanPct', (r) => r.dMeanPct),
    dRMSSD: stat('dRMSSDPct', (r) => r.dRMSSDPct),
    dSDNN: stat('dSDNNPct', (r) => r.dSDNNPct),
    withinSample: ok.filter((r) => Number.isFinite(r.medianAbsMs) && r.medianAbsMs <= BANDS.medianAbsMs[0]).length,
    unpaired: ok.filter((r) => Number.isFinite(r.medianAbsMs) && r.medianAbsMs > BANDS.medianAbsMs[1]).length,
    time: {
      latency: { median: median(ok.map((r) => (r.time && !r.time.refused ? r.time.latencyMs : null))), n: ok.filter((r) => r.time && !r.time.refused).length, band: 'not banded' },
      refused: ok.filter((r) => r.time && r.time.refused).map((r) => r.night),
      matchedSelf: stat('matchedPct', (r) => (r.time ? r.time.matchedSelfPct : null)),
      matchedFw: stat('matchedPct', (r) => (r.time ? r.time.matchedFwPct : null)),
      rrMedianAbs: stat('medianAbsMs', (r) => (r.time && r.time.rr ? r.time.rr.medianAbsMs : null)),
      rrLoa: stat('loaMs', (r) => (r.time && r.time.rr ? r.time.rr.loaMs : null)),
      rrEmpirical95: { median: median(ok.map((r) => (r.time && r.time.rr ? r.time.rr.empirical95Ms : null))), n: ok.filter((r) => r.time && r.time.rr).length, band: 'not banded' },
      medianDt: { median: median(ok.map((r) => (r.time ? r.time.medianDtMs : null))), n: ok.filter((r) => r.time).length, band: 'not banded' },
      /* The share of anchored firmware beats inside our coverage. It has no band: a refusal of a noisy stretch is a
         property of ECGDex, and the verdict states how much of the night the figures cover. */
      covered: { median: median(ok.map((r) => coveredPct(r.time))), n: ok.filter((r) => coveredPct(r.time) !== null).length, band: 'not banded' },
      outsideCoverage: ok.reduce((a, r) => a + (r.time && !r.time.refused ? r.time.outsideCoverage : 0), 0),
      unanchoredBeats: ok.reduce((a, r) => a + (r.time && !r.time.refused ? r.time.unanchoredBeats : 0), 0),
      unanchoredWindows: ok.reduce((a, r) => a + (r.time ? r.time.unanchoredWindows || 0 : 0), 0),
      latencySpread: { median: median(ok.map((r) => (r.time && !r.time.refused ? r.time.latencySpreadMs : null))), n: ok.filter((r) => r.time && !r.time.refused).length, band: 'not banded' },
      anchorJumps: ok.filter((r) => r.time && r.time.anchorJumps > 0).map((r) => r.night + ':' + r.time.anchorJumps),
      investigate: ok.filter((r) => r.time && r.time.bands && Object.values(r.time.bands).includes('INVESTIGATE')).map((r) => r.night)
    },
    decays: ok.filter((r) => r.pairingDecays).map((r) => r.night),
    investigate: ok.filter((r) => Object.values(r.bands).includes('INVESTIGATE')).map((r) => r.night)
  };
}

/* ── THE VERDICT OBJECT — tepna.verdict/1 (VERDICT-CONTRACT §1; `verdict.js` is the authority) ───────
   ONE object per gate: the headline criterion is the per-beat agreement on TIME-MATCHED pairs (RR |Δ|
   median ≤ 8 ms — the roadmap §5 comparison, pre-stated in this header), over the population of nights
   scored. Status: UNDERPOWERED below minNights (reason carries both numbers) · FAIL when the headline
   band is INVESTIGATE · SHORTFALL when the headline holds but a stated tail does not (the LoA band, or
   any secondary band, at SHORTFALL/INVESTIGATE — the reason names which) · PASS when every band is
   CONSISTENT. `result` carries the medians at published precision beside full precision. Pure. */
export function verdictObject(P, rows, meta) {
  meta = meta || {};
  const r2 = (x) => (Number.isFinite(x) ? +x.toFixed(2) : null);
  const t = P.time || {};
  const head = t.rrMedianAbs || { median: null, band: 'UNDERPOWERED' };
  const result = {
    rrMedianAbsMs: r2(head.median),
    rrMedianAbsMsFull: Number.isFinite(head.median) ? head.median : null,
    matchedSelfPct: r2(t.matchedSelf && t.matchedSelf.median),
    matchedFwPct: r2(t.matchedFw && t.matchedFw.median),
    rrLoaMs: r2(t.rrLoa && t.rrLoa.median),
    rrEmpirical95Ms: r2(t.rrEmpirical95 && t.rrEmpirical95.median),
    dMeanPct: r2(P.dMean && P.dMean.median),
    dRMSSDPct: r2(P.dRMSSD && P.dRMSSD.median),
    beatCountPct: r2(P.beatCount && P.beatCount.median),
    coveredFwPct: r2(t.covered && t.covered.median),
    nightsTimeLegRefused: t.refused ? t.refused.length : null,
    nightsBelow90Pct: t.investigate ? t.investigate.length : null,
    /* The names too, because a PASS carries no reason (`verdict.js`) and a median hides fewer than half of the nights. */
    nightsBelow90: t.investigate || null
  };
  const secondaries = {
    beatCount: P.beatCount && P.beatCount.band,
    rrLoa: t.rrLoa && t.rrLoa.band,
    matchedSelf: t.matchedSelf && t.matchedSelf.band,
    matchedFw: t.matchedFw && t.matchedFw.band,
    dMean: P.dMean && P.dMean.band,
    dRMSSD: P.dRMSSD && P.dRMSSD.band,
    dSDNN: P.dSDNN && P.dSDNN.band
  };
  let status;
  let reason = null;
  /* NOT_RUN EXAMINED NOTHING; UNDERPOWERED EXAMINED TOO FEW (VERDICT-CONTRACT §1). With no ECG+RR
     pair under any root this oracle scored no night at all, and the band arithmetic below would call
     that UNDERPOWERED — a claim that it looked at nights and found too few of them. `meta.notRun`
     carries the real reason and the count of directories the walk OFFERED, so an absent corpus
     (`eligible: 0`) and a corpus holding no H10 pair (`eligible: N`) stop reading alike. */
  if (meta.notRun) {
    const eligible = meta.notRun.eligible || 0;
    return {
      schema: 'tepna.verdict/1',
      gate: 'oracle-ecg-firmware-rr',
      scope: 'internal',
      status: 'NOT_RUN',
      population: { checked: 0, eligible, excluded: eligible },
      criterion: { name: 'rr_delta_median_time_paired', threshold: BANDS.medianAbsMs[0], unit: 'ms', direction: 'lte' },
      result: null,
      evidence: ['tools/oracle-ecg-firmware-rr.mjs', ...(meta.roots || []).map((r) => `${r}/**/{*_ECG.txt,*_RR.txt}`)],
      reason: meta.notRun.reason,
      producedBy: {
        tool: 'tools/oracle-ecg-firmware-rr.mjs',
        commit: meta.commit || null,
        ...(meta.commit ? {} : { commitReason: 'not run inside a git checkout' })
      },
      at: (meta.at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
    };
  }
  if (P.nights < BANDS.minNights) {
    status = 'UNDERPOWERED';
    reason = `${P.nights} night(s) scored < the pre-stated minimum of ${BANDS.minNights}`;
  } else if (head.band === 'UNDERPOWERED') {
    /* VRD-oracle-ecg-1: the nights SCORED clear the floor but the headline's own band could not be
       computed (fewer nights carry a finite rr |Δ| median than the floor). No criterion value exists,
       so the ladder must not fall through to PASS. */
    status = 'UNDERPOWERED';
    reason = `${head.n == null ? 0 : head.n} night(s) carry a finite rr |Δ| median < the pre-stated minimum of ${BANDS.minNights} (${P.nights} scored)`;
  } else if (head.band === 'INVESTIGATE') {
    status = 'FAIL';
    reason = `per-beat RR |Δ| median ${r2(head.median)} ms > ${BANDS.medianAbsMs[1]} ms (INVESTIGATE band)`;
  } else {
    const off = Object.entries(secondaries).filter(([, b]) => b && b !== 'CONSISTENT' && b !== 'not banded');
    if (head.band === 'SHORTFALL' || off.length) {
      status = 'SHORTFALL';
      const parts = [];
      if (head.band === 'SHORTFALL') parts.push(`headline RR |Δ| ${r2(head.median)} ms in the ${BANDS.medianAbsMs[0]}–${BANDS.medianAbsMs[1]} ms SHORTFALL band`);
      for (const [k, b] of off)
        parts.push(`${k} ${b}${k === 'rrLoa' ? ` (LoA ${r2(t.rrLoa.median)} ms vs ≤ ${BANDS.loaMs[0]}; empirical 95 % ${r2(t.rrEmpirical95 && t.rrEmpirical95.median)} ms — tail-driven)` : ''}`);
      if (t.investigate && t.investigate.length) parts.push(`${t.investigate.length} night(s) < 90 % matched: ${t.investigate.join(', ')}`);
      reason = parts.join('; ');
    } else status = 'PASS';
  }
  return {
    schema: 'tepna.verdict/1',
    gate: 'oracle-ecg-firmware-rr',
    scope: 'internal',
    status,
    population: { checked: P.nights, eligible: rows.length, excluded: rows.length - P.nights },
    criterion: { name: 'rr_delta_median_time_paired', threshold: BANDS.medianAbsMs[0], unit: 'ms', direction: 'lte' },
    result: status === 'UNDERPOWERED' && !Number.isFinite(head.median) ? null : result,
    evidence: ['tools/oracle-ecg-firmware-rr.mjs', ...(meta.roots || []).map((r) => `${r}/**/{*_ECG.txt,*_RR.txt}`)],
    reason,
    producedBy: {
      tool: 'tools/oracle-ecg-firmware-rr.mjs',
      commit: meta.commit || null,
      ...(meta.commit ? {} : { commitReason: meta.sample ? '--verdict-sample: synthetic pooled input, no code identity claimed' : 'not run inside a git checkout' })
    },
    at: (meta.at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  };
}

/* ── --verdict-sample: the object the adoption gate reads (VERDICT-CONTRACT §3b: `emits.cmd` must be
   cheap and corpus-free — CI runs it). SYNTHETIC pooled input, fixed `at`, no git call: it asserts the
   SHAPE the tool emits, never a number about any night. The same fixture is the selftest's. */
export const SAMPLE_POOLED = Object.freeze({
  nights: 52,
  beatCount: { median: 0.3, band: 'CONSISTENT' },
  dMean: { median: 0.4, band: 'CONSISTENT' },
  dRMSSD: { median: 1.2, band: 'CONSISTENT' },
  dSDNN: { median: 4, band: 'CONSISTENT' },
  time: {
    rrMedianAbs: { median: 0.45, band: 'CONSISTENT' },
    rrLoa: { median: 35.3, band: 'SHORTFALL' },
    rrEmpirical95: { median: 1.9 },
    matchedSelf: { median: 98.7, band: 'CONSISTENT' },
    matchedFw: { median: 99.2, band: 'CONSISTENT' },
    covered: { median: 97.5 },
    refused: [],
    investigate: ['2026-09-20', '2026-09-04']
  }
});
export const SAMPLE_ROWS = Object.freeze(Array.from({ length: 55 }, (_, i) => ({ ok: i < 52 })));
export function verdictSample() {
  return verdictObject(SAMPLE_POOLED, SAMPLE_ROWS, { roots: ['<synthetic>'], commit: null, at: '2026-09-21T18:40:12Z', sample: true });
}

function header() {
  return [
    'oracle-ecg-firmware-rr — ECGDex Pan–Tompkins vs the H10 FIRMWARE detector, real nights',
    '  A REFERENCE IS A REFERENCE, NOT GROUND TRUTH. Disagreement opens an investigation, never an auto-fix.',
    '  Agreement between two algorithms proves nothing physiological — they share the lead, the electrode and the night.',
    '  Bands were registered in this file before the first run; a band moved after a number is a number, not a test.'
  ].join('\n');
}

function fmt(x, d = 1) {
  return x == null || !Number.isFinite(x) ? 'n/a' : x.toFixed(d);
}

function report(rows, P, cov, roots) {
  const L = [header(), ''];
  L.push(`roots: ${roots.join(' · ')}`);
  L.push(`nights scored ${P.nights} · refused ${P.refused} · beats ${P.beats}`);
  L.push('');
  L.push(
    'night        stamp           nSelf  nDev   excl  Δn%    med|Δ| ms  LoA ms  emp95   bias ms  dMean%  dRMSSD%  dSDNN%   decay  bands        | time: lat.ms self% fw%  RR|Δ|  LoA   outside jumps'
  );
  for (const r of rows) {
    if (!r.ok) {
      L.push(`${r.night}  ${r.stamp}  ⊘ ${r.reason}`);
      continue;
    }
    const b = r.bands;
    const worst = Object.values(b).includes('INVESTIGATE') ? 'INVESTIGATE' : Object.values(b).includes('SHORTFALL') ? 'SHORTFALL' : 'CONSISTENT';
    L.push(
      `${r.night}  ${r.stamp}  ${String(r.nSelf).padStart(5)}  ${String(r.nDev).padStart(5)}  ${String(r.selfExcluded).padStart(4)}  ${fmt(r.beatCountPct, 2).padStart(5)}  ${fmt(r.medianAbsMs, 2).padStart(9)}  ${fmt(r.paired && r.paired.loaMs).padStart(6)}  ${fmt(r.paired && r.paired.empirical95Ms).padStart(5)}  ${fmt(r.paired && r.paired.biasMs).padStart(7)}  ${fmt(r.dMeanPct).padStart(6)}  ${fmt(r.dRMSSDPct).padStart(7)}  ${fmt(r.dSDNNPct).padStart(6)}   ${r.pairingDecays ? 'YES' : ' no'}   ${worst.padEnd(11)} | ${r.time && r.time.refused ? '⊘ ' + r.time.refused : r.time ? fmt(r.time.latencyMs, 0).padStart(6) + ' ' + fmt(r.time.matchedSelfPct).padStart(5) + ' ' + fmt(r.time.matchedFwPct).padStart(5) + '  ' + fmt(r.time.rr && r.time.rr.medianAbsMs, 2).padStart(5) + '  ' + fmt(r.time.rr && r.time.rr.loaMs).padStart(5) + '  ' + String(r.time.outsideCoverage).padStart(6) + ' ' + String(r.time.anchorJumps).padStart(4) : 'n/a'}`
    );
  }
  L.push('');
  const line = (name, s, unit) => `  ${name.padEnd(14)} median ${fmt(s.median, 2)} ${unit}  (n=${s.n})  → ${s.band}`;
  L.push(`POOLED (median across ${P.nights} nights, ${P.beats} beats; verdict needs ≥ ${BANDS.minNights} nights):`);
  L.push(line('beat count Δ', P.beatCount, '%'));
  L.push(line('per-beat |Δ|', P.medianAbs, 'ms'));
  L.push(line('RR LoA', P.loa, 'ms'));
  L.push(line('RR emp. 95 %', P.empirical95, 'ms'));
  L.push(line('mean RR Δ', P.dMean, '%'));
  L.push(line('rMSSD Δ', P.dRMSSD, '%'));
  L.push(line('SDNN Δ', P.dSDNN, '%'));
  L.push(
    `  per-beat pairing: within one sample (≤ ${BANDS.medianAbsMs[0]} ms) on ${P.withinSample} night(s) · beyond ${BANDS.medianAbsMs[1]} ms (read as UNPAIRED — see the header's known limit) on ${P.unpaired}`
  );
  L.push(`  pairing decays on ${P.decays.length} night(s)${P.decays.length ? ': ' + P.decays.join(', ') : ''}`);
  L.push(`  INVESTIGATE on ${P.investigate.length} night(s)${P.investigate.length ? ': ' + P.investigate.join(', ') : ''}`);
  L.push('');
  L.push(
    `TIME-ANCHORED PAIRING (±${rows.find((r) => r.ok && r.time) ? rows.find((r) => r.ok && r.time).time.tolMs : '?'} ms, one-to-one; firmware beats outside ECGDex coverage excluded, not missed):`
  );
  L.push(line('stream latency', P.time.latency, 'ms'));
  L.push(line('latency p5–p95', P.time.latencySpread, 'ms'));
  L.push(line('matched self', P.time.matchedSelf, '%'));
  L.push(line('matched firmw.', P.time.matchedFw, '%'));
  L.push(line('covered firmw.', P.time.covered, '%'));
  L.push(line('RR |Δ| pairs', P.time.rrMedianAbs, 'ms'));
  L.push(line('RR LoA pairs', P.time.rrLoa, 'ms'));
  L.push(line('RR emp. 95 %', P.time.rrEmpirical95, 'ms'));
  L.push(line('|Δt| of pairs', P.time.medianDt, 'ms'));
  L.push(
    `  firmware beats outside ECGDex coverage: ${P.time.outsideCoverage} · anchor jumps on ${P.time.anchorJumps.length} night(s)${P.time.anchorJumps.length ? ': ' + P.time.anchorJumps.join(', ') : ''}`
  );
  L.push(`  time leg refused on ${P.time.refused.length} night(s)${P.time.refused.length ? ': ' + P.time.refused.join(', ') : ''}`);
  L.push(`  INVESTIGATE (time leg) on ${P.time.investigate.length} night(s)${P.time.investigate.length ? ': ' + P.time.investigate.join(', ') : ''}`);
  L.push('');
  L.push(`PPG leg (coverage only, not compared): Verity nights with a _PPI.txt ${cov.nights}, with ≥ 300 rows ${cov.usable}`);
  L.push('  one sample at 130 Hz = ' + SAMPLE_MS_130.toFixed(2) + ' ms; bands: count ≤1/3 % · |Δ| ≤8/20 ms · LoA ≤30/60 ms · mean ≤1/3 % · rMSSD ≤10/25 % · SDNN ≤5/15 %');
  return L.join('\n');
}

/* ── selftest: the PLANTS. No corpus, no DSP — the arithmetic and the bands, each with a case that
   must fire and a case that must not. ──────────────────────────────────────────────────────────── */
function selftest() {
  const fails = [];
  let ran = 0; // incremented by the assertion helper itself — a count is computed, never typed
  const ok = (c, m) => {
    ran++;
    return c ? null : fails.push(m);
  };
  ok(
    band('medianAbsMs', 7.7) === 'CONSISTENT' && band('medianAbsMs', 8) === 'CONSISTENT' && band('medianAbsMs', 8.01) === 'SHORTFALL' && band('medianAbsMs', 21) === 'INVESTIGATE',
    'band edges are closed on the consistent side'
  );
  ok(band('dRMSSDPct', null) === 'n/a' && band('dRMSSDPct', Number.NaN) === 'n/a', 'an absent statistic is n/a, never a band');
  ok(median([3, 1, 2]) === 2 && median([4, 1, 3, 2]) === 2.5 && median([]) === null, 'median: odd, even, empty');
  // pairedRR: a planted constant offset of +5 ms with self shifted by 2 beats
  // NON-periodic: a periodic train makes every offset ≡ k (mod period) tie, which is a plant artifact
  let seed = 7;
  const dev = Array.from({ length: 1000 }, () => {
    seed = (seed * 16807) % 2147483647;
    return 700 + (seed % 400);
  });
  const self = [0, 0].concat(dev.map((x) => x + 5));
  const pr = pairedRR(self, dev, { offset: 2, medianAbsByWindow: [1, 1, 1, 1], stableWindowRange: null });
  ok(
    pr && pr.n === 1000 && pr.medianAbsMs === 5 && pr.maxAbsMs === 5 && Math.abs(pr.biasMs - 5) < 1e-9 && pr.loaMs === 0,
    'PLANT: a +5 ms constant offset at beat offset 2 pairs every beat, bias 5, LoA 0'
  );
  // stable range restricts the pairs: windows 0..1 of 4 ⇒ first half only
  const pr2 = pairedRR(self, dev, { offset: 2, medianAbsByWindow: [1, 1, 1, 1], stableWindowRange: [0, 1] });
  ok(pr2 && pr2.n === 500, 'the stable window range restricts the pairs (' + (pr2 && pr2.n) + ')');
  // a jittered difference gives a non-zero LoA that 1.96·SD reproduces
  const self3 = [0, 0].concat(dev.map((x, i) => x + (i % 2 ? 10 : -10)));
  const pr3 = pairedRR(self3, dev, { offset: 2, medianAbsByWindow: [1], stableWindowRange: null });
  ok(pr3 && Math.abs(pr3.loaMs - 1.96 * Math.sqrt((1000 * 100) / 999)) < 1e-6, 'LoA is 1.96·SD of the signed differences');
  ok(pr3 && Math.abs(pr3.empirical95Ms - 10) < 1e-9, 'the empirical 95 % half-width of a ±10 ms alternation is 10 ms');
  // ONE mispaired beat (a ±900 ms outlier among 1000) moves the SD-based LoA by tens of ms and the empirical one by ~nothing
  const self4 = self.slice();
  self4[500] += 900;
  const pr4 = pairedRR(self4, dev, { offset: 2, medianAbsByWindow: [1], stableWindowRange: null });
  ok(
    pr4 && pr4.loaMs > 50 && pr4.empirical95Ms < 1,
    'PLANT: one mispaired beat inflates 1.96·SD (' + fmt(pr4 && pr4.loaMs) + ' ms) and not the empirical width (' + fmt(pr4 && pr4.empirical95Ms, 2) + ')'
  );
  /* Shrike 867 S2: window 0 fits offset +30 and window 1 fits 0, so both read self 500..529. */
  const selfO = new Array(dev.length + 30).fill(Number.NaN);
  for (let i = 0; i < 500; i++) selfO[i + 30] = dev[i];
  for (let i = 500; i < dev.length; i++) selfO[i] = dev[i];
  const prO = pairedRR(selfO, dev, { offset: 0, medianAbsByWindow: [1, 1], stableWindowRange: null });
  ok(prO && prO.offsets.join() === '30,0', `867 S2 · the plant fits two offsets (got ${prO && prO.offsets})`);
  ok(prO && prO.n === dev.length - 30 && prO.reusedSelfSkipped === 30, `867 S2 · a self interval two windows read enters once (n ${prO && prO.n}, skipped ${prO && prO.reusedSelfSkipped})`);
  ok(pr && pr.reusedSelfSkipped === 0, '867 S2 CONTROL · one offset across windows reuses nothing');
  /* Shrike 867 F1 */
  ok(firmwareShare(90, 100, 20) === 75, '867 F1 · unanchored beats inside coverage stay in the share denominator');
  ok(firmwareShare(90, 100, 0) === 90 && firmwareShare(0, 0, 0) === null, '867 F1 CONTROL · no unanchored beat leaves the share as before, and an empty train is null');
  ok(firmwareShare(90, 100, undefined) === null && firmwareShare(90, 100, null) === null, '867 F1 ∅ · an unmeasured unanchored count gives a null share, never the share over a smaller train');
  ok(
    /const matchedFwPct = firmwareShare\(P\.pairs\.length, fwMs\.length, unanchoredIn\);/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')),
    '867 F1 · timePairing divides through firmwareShare'
  );
  ok(pairedRR(self, dev, null) === null && pairedRR([1], [1], { offset: 0 }) === null, 'no alignment or too few beats ⇒ null, not a number');
  // PLANT: a beat DELETED from self mid-night shifts every later pair by one. A global offset would
  // read HRV-scale differences for the whole second half; per-window fitting recovers the pair.
  const self5 = self.slice();
  self5.splice(500, 1);
  const pr5 = pairedRR(self5, dev, { offset: 2, medianAbsByWindow: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], stableWindowRange: null });
  ok(
    pr5 && pr5.medianAbsMs === 5 && pr5.empirical95Ms < 1 && pr5.offsets.length === 10 && new Set(pr5.offsets).size === 2,
    'PLANT: a deleted beat mid-night is absorbed by per-window offsets (' + (pr5 && pr5.offsets.join(',')) + ')'
  );
  // ── TIME PAIRING PLANTS ──
  // a firmware train whose arrival stamps carry +[0,900] ms batching delay and +0.05 % drift: the
  // per-window lower envelope must recover beat times within ~the batching floor, not the median delay
  let rseed = 11;
  const rrs = Array.from({ length: 3000 }, () => {
    rseed = (rseed * 16807) % 2147483647;
    return 700 + (rseed % 400); // non-periodic: a periodic train aliases every coincidence lag
  });
  let tcum = 0;
  const trueMs = [];
  const devRows = [];
  // HOST-time truth: the device runs slow by 500 ppm relative to the host (a real-scale value), so the
  // beat's host time is cum·1.0005; delivery adds a 30 ms floor plus [0, 900) ms batching. The floor is
  // inseparable from the anchor by construction, so the recovered times sit ~30–75 ms LATE, uniformly.
  for (let i = 0; i < rrs.length; i++) {
    tcum += rrs[i];
    trueMs.push(1000000 + tcum * 1.0005);
    devRows.push({ tsMs: 1000000 + tcum * 1.0005 + 30 + ((i * 7919) % 900), rr: rrs[i] });
  }
  const fw = firmwareHostTimes(devRows, 300);
  const errs = Array.from(fw.timesMs, (t, i) => t - trueMs[i]);
  const errSorted = errs.slice().sort((a, b) => a - b);
  ok(
    fw.anchorJumps === 0 && median(errs) > 0 && median(errs) < 150 && errSorted[errSorted.length - 1] - errSorted[0] < 300,
    'PLANT: the envelope anchor recovers beat times through batching + drift, late by the inseparable delivery floor only (median err ' +
      fmt(median(errs)) +
      ' ms, spread ' +
      fmt(errSorted[errSorted.length - 1] - errSorted[0]) +
      ')'
  );
  // an un-delivered stretch: 200 beats missing from the firmware file mid-night ⇒ the cumulative axis
  // falls behind by their sum; per-window anchoring re-absorbs it and reports ONE jump
  const devGap = devRows.filter((_, i) => i < 1500 || i >= 1700);
  const fwG = firmwareHostTimes(devGap, 300);
  ok(fwG.anchorJumps >= 1, 'PLANT: an un-delivered stretch shows as an anchor jump (' + fwG.anchorJumps + ')');
  // pairing: exact same trains ⇒ 100 % both ways, |Δt| 0; a beat DELETED from self is one unmatched firmware
  const A = trueMs.map((t) => t);
  const PB = pairByTime(A, A, 150);
  ok(PB.pairs.length === A.length && PB.unmatchedA === 0 && PB.unmatchedB === 0, 'pairing: identical trains pair 1:1');
  const Adel = A.filter((_, i) => i !== 1000);
  const PD = pairByTime(Adel, A, 150);
  ok(PD.pairs.length === Adel.length && PD.unmatchedB === 1 && PD.unmatchedA === 0, 'pairing: one deleted beat ⇒ exactly one unmatched on the other side, nothing else disturbed');
  // one-to-one: two self beats 100 ms apart near one firmware beat claim it once
  const PT = pairByTime([1000, 1100], [1050], 150);
  ok(PT.pairs.length === 1 && PT.unmatchedA === 1, 'pairing: a firmware beat is claimed once (nearest wins)');
  // coverage: firmware beats in a 10-minute hole of the self train are OUTSIDE coverage, not missed
  const selfHole = A.filter((t) => !(t > 1000000 + 1200000 && t < 1000000 + 1800000));
  const nnHole = selfHole.map(() => 900);
  const tpH = timePairing(selfHole, nnHole, devRows, { tolMs: 150, anchorWindow: 300 });
  // a window entirely inside the hole has no self beats to anchor to ⇒ UNANCHORED; a beat near the
  // hole's edges in an anchored window ⇒ outsideCoverage. Both are "not a miss", and they sum.
  ok(
    tpH.outsideCoverage + tpH.unanchoredBeats > 500 && tpH.matchedSelfPct > 95 && tpH.firmwareInCoverage + tpH.outsideCoverage + tpH.unanchoredBeats === devRows.length,
    'PLANT: firmware beats inside a self hole are outsideCoverage (' +
      tpH.outsideCoverage +
      ') or unanchored (' +
      tpH.unanchoredBeats +
      '), never misses; matchedSelf ' +
      fmt(tpH.matchedSelfPct) +
      ' %'
  );
  const lagP = coincidenceLag(
    A,
    A.map((t) => t + 2700),
    150,
    6000
  );
  ok(Math.abs(lagP.lagMs - 2700) <= 20 && !lagP.atEdge, 'PLANT: a 2.7 s constant stream latency is recovered by coincidence search (' + lagP.lagMs + ' ms)');
  const beyond = coincidenceLag(
    A,
    A.map((t) => t + 7000),
    150,
    6000
  );
  ok(beyond.refused === true, 'a latency beyond the search range is REFUSED (no peak: ratio ' + beyond.peakRatio.toFixed(2) + ', edge ' + beyond.atEdge + '), never reported as a lag');
  const unrelated = coincidenceLag(
    A,
    A.map((t, i) => t + ((i * 7919) % 5000) - 2500),
    150,
    6000
  );
  ok(unrelated.refused === true, 'two trains with no shared latency are refused (ratio ' + unrelated.peakRatio.toFixed(2) + ')');
  const tpL = timePairing(
    A,
    A.map(() => 900),
    devRows.map((d) => ({ tsMs: d.tsMs + 2700, rr: d.rr })),
    { tolMs: 150, anchorWindow: 300 }
  );
  ok(
    !tpL.refused && Math.abs(tpL.latencyMs - 2700) <= 150 && tpL.matchedSelfPct > 95,
    'PLANT: the time leg removes the latency and pairs (' + tpL.latencyMs + ' ms, ' + fmt(tpL.matchedSelfPct) + ' %)'
  );
  const stepped = devRows.map((d, i) => ({ tsMs: d.tsMs + (i < 1500 ? 2700 : 1300), rr: d.rr }));
  const tpS = timePairing(
    A,
    A.map(() => 900),
    stepped,
    { tolMs: 150, anchorWindow: 300, lagWindow: 600 }
  );
  ok(
    !tpS.refused && tpS.matchedSelfPct > 95 && Number(tpS.latencySpreadMs) > 1000,
    'PLANT: a latency STEP mid-night (2.7 → 1.3 s) is followed per window — matched ' + fmt(tpS.matchedSelfPct) + ' %, spread ' + tpS.latencySpreadMs + ' ms'
  );
  ok(band('matchedPct', 97) === 'CONSISTENT' && band('matchedPct', 96.9) === 'SHORTFALL' && band('matchedPct', 89) === 'INVESTIGATE', 'higher-is-better band edges');

  // pooled: UNDERPOWERED below minNights, banded at or above
  const mk = (n, night) => ({
    ok: true,
    night,
    nSelf: 100,
    beatCountPct: 0.2,
    medianAbsMs: 3,
    dMeanPct: 0.1,
    dRMSSDPct: 2,
    dSDNNPct: 1,
    paired: { loaMs: 12 },
    pairingDecays: n % 3 === 0,
    bands: { beatCount: 'CONSISTENT', medianAbs: 'CONSISTENT', loa: 'CONSISTENT', dMean: 'CONSISTENT', dRMSSD: 'CONSISTENT', dSDNN: n === 4 ? 'INVESTIGATE' : 'CONSISTENT' }
  });
  const few = pooled([mk(1, 'a'), mk(2, 'b'), { ok: false }]);
  ok(few.nights === 2 && few.refused === 1 && few.medianAbs.band === 'UNDERPOWERED', 'fewer than minNights ⇒ UNDERPOWERED, no verdict');
  const many = pooled(Array.from({ length: 12 }, (_, i) => mk(i, 'n' + i)));
  ok(
    many.nights === 12 && many.medianAbs.band === 'CONSISTENT' && many.investigate.length === 1 && many.investigate[0] === 'n4' && many.decays.length === 4,
    'at minNights the median is banded, INVESTIGATE nights and decays are LISTED'
  );
  ok(/NOT GROUND TRUTH/.test(header()) && /proves nothing physiological/.test(header()), "the header prints §5's two caveats");
  for (const f of fails) console.error('  ✗ ' + f);
  // verdictObject — tepna.verdict/1 (VERDICT-CONTRACT): the four statuses the oracle can emit, each with its reason
  {
    const V = createRequire(import.meta.url)('../verdict.js');
    const mkP = (over) => ({ ...SAMPLE_POOLED, ...over });
    const rows52 = SAMPLE_ROWS;
    const meta = { roots: ['/corpus'], commit: '3c0dbdec', at: '2026-09-21T18:40:12Z' };
    const sf = verdictObject(mkP(), rows52, meta);
    ok(
      sf.status === 'SHORTFALL' &&
        /rrLoa SHORTFALL/.test(sf.reason) &&
        /35.3/.test(sf.reason) &&
        /2 night/.test(sf.reason) &&
        sf.population.checked === 52 &&
        sf.population.excluded === 3 &&
        sf.population.eligible === 55,
      'verdict: headline met, LoA tail not → SHORTFALL naming the tail and the nights, population as an equality'
    );
    ok(V.validate(sf).ok, 'verdict: the SHORTFALL object validates under verdict.js: ' + V.validate(sf).errors.join(' | '));
    const pass = verdictObject(mkP({ time: { ...mkP().time, rrLoa: { median: 20, band: 'CONSISTENT' }, investigate: [] } }), rows52, meta);
    ok(pass.status === 'PASS' && pass.reason === null && V.validate(pass).ok, 'verdict: every band CONSISTENT → PASS with reason null, valid');
    const fail = verdictObject(mkP({ time: { ...mkP().time, rrMedianAbs: { median: 25, band: 'INVESTIGATE' } } }), rows52, meta);
    ok(fail.status === 'FAIL' && /25/.test(fail.reason) && V.validate(fail).ok, 'verdict: headline INVESTIGATE → FAIL with the number, valid');
    const few = verdictObject(
      mkP({ nights: 3, time: { rrMedianAbs: { median: null, band: 'UNDERPOWERED' } } }),
      Array.from({ length: 3 }, () => ({ ok: true })),
      meta
    );
    ok(
      few.status === 'UNDERPOWERED' && /3 night/.test(few.reason) && /minimum of 10/.test(few.reason) && few.result === null && V.validate(few).ok,
      'verdict: below minNights → UNDERPOWERED naming both numbers, result null, valid'
    );
    // The board finding #19138: rows go through `pooled`, so each case is an input that a run can make.
    {
      const night = (i, over = {}, time = {}) => ({
        ...mk(1, 'n' + i),
        time: {
          latencyMs: 2700,
          matchedSelfPct: 99,
          matchedFwPct: 99,
          medianDtMs: 2,
          firmwareInCoverage: 950,
          outsideCoverage: 50,
          unanchoredBeats: 0,
          rr: { medianAbsMs: 1, loaMs: 12, empirical95Ms: 2 },
          bands: {},
          ...time
        },
        ...over
      });
      const refused = { time: { refused: 'no window' } };
      const say = (f) => {
        const rows = Array.from({ length: 10 }, (_, i) => f(i));
        return verdictObject(pooled(rows), rows, meta);
      };
      const good = say((i) => night(i));
      ok(
        good.status === 'PASS' && good.result.coveredFwPct === 95 && good.result.beatCountPct === 0.2,
        'verdict CONTROL: ten good nights PASS, and the verdict states the covered share and the beat count'
      );
      const one = say((i) => night(i, i ? refused : {}));
      ok(one.status === 'UNDERPOWERED' && /^1 night/.test(one.reason) && V.validate(one).ok, 'verdict: one night of ten with a time pairing → UNDERPOWERED');
      const none = say((i) => night(i, refused));
      ok(none.status === 'UNDERPOWERED' && /^0 night/.test(none.reason) && V.validate(none).ok, 'verdict: a time leg that refused on each night → UNDERPOWERED');
      const nine = say((i) => night(i, i < 1 ? refused : {}));
      ok(nine.status === 'UNDERPOWERED' && /^9 night/.test(nine.reason), 'verdict: nine finite nights of ten scored are below the floor of ten');
      const count = say((i) => night(i, { beatCountPct: 60 }));
      ok(count.status === 'SHORTFALL' && /beatCount INVESTIGATE/.test(count.reason) && V.validate(count).ok, 'verdict: a beat count 60 % off → SHORTFALL that names the band');
      const four = say((i) => night(i, {}, i < 4 ? { matchedSelfPct: 60, bands: { matchedSelf: 'INVESTIGATE' } } : {}));
      ok(
        four.status === 'PASS' && four.reason === null && four.result.nightsBelow90Pct === 4 && four.result.nightsBelow90.join() === 'n0,n1,n2,n3' && V.validate(four).ok,
        'verdict: four low nights of ten keep the median rule, and the result names them'
      );
      ok(
        coveredPct({ refused: 'x' }) === null && coveredPct({ firmwareInCoverage: 0, outsideCoverage: 0 }) === null && coveredPct({ firmwareInCoverage: 1, outsideCoverage: 9 }) === 10,
        'covered share: null with no beats, 10 % for one beat of ten'
      );
    }
    // VRD-oracle-ecg-1: 12 nights scored but only 5 finite headline medians must not reach PASS.
    const hole = verdictObject(
      mkP({ nights: 12, time: { ...mkP().time, rrMedianAbs: { median: null, n: 5, band: 'UNDERPOWERED' } } }),
      Array.from({ length: 12 }, () => ({ ok: true })),
      meta
    );
    ok(
      hole.status === 'UNDERPOWERED' && /\b5 night/.test(hole.reason) && hole.result === null && V.validate(hole).ok,
      'verdict: scored nights above the floor but an uncomputable headline → UNDERPOWERED, never PASS'
    );
    const noGit = verdictObject(mkP(), rows52, { roots: [], commit: null, at: '2026-09-21T18:40:12Z' });
    ok(noGit.producedBy.commit === null && typeof noGit.producedBy.commitReason === 'string' && V.validate(noGit).ok, 'verdict: no checkout → commit null WITH a reason (∅), valid');
    const smp = verdictSample();
    ok(
      smp.scope === 'internal' &&
        smp.status === 'SHORTFALL' &&
        smp.producedBy.commit === null &&
        /synthetic/.test(smp.producedBy.commitReason) &&
        smp.at === '2026-09-21T18:40:12Z' &&
        V.validate(smp).ok,
      'verdict: --verdict-sample is internal-scope, SHORTFALL over the synthetic fixture, claims no commit, fixed `at`, valid: ' + V.validate(smp).errors.join(' | ')
    );
  }
  // population — the three states that printed ONE identical SKIP, with no verdict, before this change
  {
    const V = createRequire(import.meta.url)('../verdict.js');
    const at = '2026-09-21T18:40:12Z';
    const nr = (eligible, reason) => verdictObject(SAMPLE_POOLED, [], { roots: ['/corpus'], commit: '3c0dbdec', at, notRun: { eligible, reason } });
    const absent = nr(0, 'no root enumerated (ENOENT), so no night was read');
    ok(
      absent.status === 'NOT_RUN' && absent.population.checked === 0 && absent.population.eligible === 0 && absent.result === null && V.validate(absent).ok,
      'population: an unenumerable root publishes NOT_RUN over nothing, never the UNDERPOWERED the band arithmetic would reach: ' + V.validate(absent).errors.join(' | ')
    );
    const offered = nr(3, 'no H10 ECG+RR pair under any root — 3 directories offered, 0 holding a pair');
    ok(
      offered.status === 'NOT_RUN' && offered.population.eligible === 3 && offered.population.excluded === 3 && V.validate(offered).ok,
      'population: three directories offered and none holding a pair is a DIFFERENT object from an absent root'
    );
    const snapA = { ok: true, root: '/a', reason: null, nights: ['2026-07-25', '2026-07-26'], maxCtimeMs: 10, at, rule: '/./', rejectedNightShaped: [], admittedNonNight: ['logs'] };
    const snapB = { ok: true, root: '/b', reason: null, nights: ['2026-07-26', 'logs'], maxCtimeMs: 20, at, rule: '/./', rejectedNightShaped: [], admittedNonNight: ['logs'] };
    const u = unionNights([snapA, snapB]);
    ok(
      u.ok && u.n === 3 && u.maxCtimeMs === 20 && u.admittedNonNight.length === 1 && u.digest !== null,
      'population: two roots sharing one bare night name count it ONCE, because the pair Map keys on that name'
    );
    const half = unionNights([snapA, { ...snapB, ok: false, reason: 'EACCES', nights: [] }]);
    ok(half.ok && half.rootsNotOpened.length === 1 && half.rootsNotOpened[0].reason === 'EACCES', 'population: one open root does not hide the reason that another root gave');
    const lines = removedLines({ ...half, n: 5 }, ['n1', 'n2'], [{ night: 'n2', dir: '/a/n2', reason: 'EACCES' }]);
    ok(
      lines.length === 3 && /removed 1 of .*: n1$/.test(lines[0]) && /could not be read.*n2 \(EACCES\)/.test(lines[1]) && /root \/b did not open \(EACCES\)/.test(lines[2]),
      'population: a night nobody could read is not listed as holding no pair'
    );
    const shut = [];
    ok(
      discoverPairs(fileURLToPath(import.meta.url), shut).length === 0 && shut.length === 1 && shut[0].night === null && shut[0].reason === 'ENOTDIR',
      'population: a root that cannot be listed leaves a named reason and does not throw'
    );
    const dead = unionNights([{ ok: false, root: '/a', reason: 'ENOENT', nights: [], maxCtimeMs: null, at, rule: '/./' }]);
    ok(
      dead.ok === false && dead.n === 0 && dead.digest === null && dead.rejectedNightShaped === null && dead.admittedNonNight === null,
      "population: nothing enumerated ⇒ the rule's effect reads null (∅), never an empty list"
    );
    ok(notANight(u, [{ night: '2026-07-25' }]).join(',') === '2026-07-26,logs', 'population: the read removed two directories, and the line NAMES them rather than counting them');
    /* This last one is a CONTRACT statement, not a detector: a mutation swapping the union's `live`
       filter for `snaps` leaves it passing, because a snapshot that failed to enumerate already
       carries an empty night list. The four above it each red under a named mutation (PR body). */
    ok(notANight(dead, []).length === 0, 'population: no enumeration names no removal');
  }

  /* THE EXIT MAP, held against the five statuses the ladder publishes (Shrike report 405). Main's
     scored path returned a literal 0, so the FAIL leg below was 0 there. */
  ok(oracleExit({ status: 'FAIL' }, false) === 1, 'exit: an INVESTIGATE-band FAIL reaches the caller as 1');
  ok(oracleExit({ status: 'NOT_RUN' }, true) === 2, 'exit: a NOT_RUN that could not read the corpus exits 2');
  ok(oracleExit({ status: 'NOT_RUN' }, false) === 0, 'exit: the SAME NOT_RUN over a corpus it did read names an empty set and exits 0');
  ok(oracleExit({ status: 'SHORTFALL' }, false) === 0, 'exit: a middle-band SHORTFALL is a reading, not a violation, and exits 0');
  ok(oracleExit({ status: 'UNDERPOWERED' }, false) === 0, 'exit: an UNDERPOWERED thin corpus exits 0');
  ok(oracleExit({ status: 'PASS' }, false) === 0, 'exit: a PASS exits 0');
  ok(
    ['FAIL', 'NOT_RUN', 'SHORTFALL', 'UNDERPOWERED', 'PASS'].every((st) => typeof oracleExit({ status: st }, false) === 'number'),
    'CONTROL · all five statuses this ladder publishes return a number, so no leg above passed on undefined'
  );
  console.log(fails.length ? `${fails.length} failed of ${ran}` : `all ${ran} selftests passed`);
  return fails.length ? 1 : 0;
}

const dirs = (n) => `${n} ${n === 1 ? 'directory' : 'directories'}`;

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    /* not a checkout → commit null with commitReason (the verdict says so) */
    return null;
  }
}

/* ONE PRINTER FOR THE POPULATION, read by the scoring path and the SKIP alike. Two printers drift, and
   the one that drifts unseen is the one nobody runs (row
   2026-10-21-the-reference-validation-population-path-runs-on-no-box-here). */
export function removedLines(union, bare, unread) {
  const list = (a) => `${a.slice(0, 12).join(', ')}${a.length > 12 ? `, … (+${a.length - 12})` : ''}`;
  const shut = new Map(unread.filter((u) => u.night !== null).map((u) => [u.night, u.reason]));
  const empty = bare.filter((n) => !shut.has(n));
  const closed = bare.filter((n) => shut.has(n)).map((n) => `${n} (${shut.get(n)})`);
  const out = [];
  if (empty.length) out.push(`  the read removed ${empty.length} of ${dirs(union.n)}, holding no H10 ECG+RR pair: ${list(empty)}`);
  if (closed.length) out.push(`  ∅ ${closed.length} of ${dirs(union.n)} could not be read, so whether a pair is there is unknown: ${list(closed)}`);
  for (const r of union.rootsNotOpened || []) out.push(`  ∅ the root ${r.root} did not open (${r.reason}), so nothing under it was offered`);
  return out;
}

function printPopulation(v, union, pairs, unread) {
  /* A STABILITY VERDICT IS NOT A COVERAGE FIGURE (residue
     `2026-12-08-nine-tools-print-a-stability-verdict-as-a-coverage-figure`). `populationVerdict`
     counts the nights that STAYED in the root between the two snapshots, and never the nights this
     run covered. `tools/tch-multinight.mjs` carries the first repair of this sentence. */
  if (v) console.log(`\n  root stability: ${v.status} — ${v.population.checked} of ${v.population.eligible} night(s) stayed in the root through the run${v.reason ? ` · ${v.reason}` : ''}`);
  else console.log(`\n  population: ${dirs(union.n)} offered under ${union.root}${union.ok ? '' : ` · ${union.reason}`}`);
  const rl = ruleLine(v && v.result ? v : { result: { rule: union.rule, ruleRejectedNightShaped: union.rejectedNightShaped, ruleAdmittedNonNight: union.admittedNonNight } });
  if (rl) console.log(rl);
  const bare = notANight(union, pairs);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The difference alone: the only
     count printed above is `v.population.checked`, which labels MOVEMENT between two listings. */
  coverageIdentity(union, pairs, bare);
  for (const line of removedLines(union, bare, unread)) console.log(line);
}

async function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 1));
    return 0;
  }
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
  };
  const roots = argv.includes('--root') ? [arg('--root')] : DEFAULT_ROOTS;
  const minBeats = +arg('--min-beats', 3600);
  const limit = +arg('--limit', 0);
  /* ONE WALK PER POPULATION: this snapshot is the SAME listing `discoverPairs` reads, taken with the
     walk's own rule. A second hand-rolled filter here would report a set the run never scored. */
  const popBefore = unionNights(roots.map((r) => snapshotNights(r, { re: /./ })));
  /* 🔴 STAMP THE CODE THAT RAN. This stood after the scoring loop, so a run spanning a commit named
     a tree it never ran — measured on the PPG twin, which read a sha committed eight minutes after
     its own start. Node loaded the module here; the identity of the producer is the identity here. */
  const commitAtStart = gitCommit();
  let pairs = [];
  const unread = [];
  for (const r of roots) pairs = pairs.concat(discoverPairs(r, unread));
  if (!pairs.length) {
    /* A SKIP THAT PUBLISHES NOTHING IS NOT A VERDICT, AND `--json` DID NOT EMIT JSON HERE. Measured
       2026-10-22: with an absent root this branch printed seven prose lines and exited 0, under
       `--json` too, so a consumer asking for the object got unparseable text and a success code.
       No `corpus-population` verdict rides this path: nothing ran between two snapshots, and
       comparing one snapshot with itself would publish a PASS over `checked: 0`. */
    const commitSkip = commitAtStart;
    const v = verdictObject(pooled([]), [], {
      roots,
      commit: commitSkip,
      notRun: {
        eligible: popBefore.n,
        reason: popBefore.ok
          ? `no H10 ECG+RR pair under any root — ${dirs(popBefore.n)} offered, 0 holding a pair${unread.length ? `, ${unread.length} of them not readable` : ''}`
          : `no root enumerated (${popBefore.reason}), so no night was read`
      }
    });
    if (argv.includes('--json')) console.log(JSON.stringify({ ...v, detail: { roots, population: popBefore, unread } }, null, 1));
    else {
      console.log(header() + '\nSKIP — no H10 ECG+RR pairs found. Searched:\n  ' + roots.join('\n  ') + '\nNo metrics reported; this tool never fetches.');
      printPopulation(null, popBefore, pairs, unread);
      printVerdict(v);
    }
    /* A RUN THAT SCORED NOTHING IS NOT A SUCCESSFUL RUN, and exit 0 is the only thing an unattended
       caller reads. Row 2026-09-04-respacc-empty-run-exits-zero records the same shape in a reporter
       whose empty run wrote no figures and still exited 0, and #2269 closed it the same way. 2 keeps
       FAIL's 1 distinct: 1 means the oracle scored nights and the criterion missed, 2 means it scored
       none. The sibling `oracle-ppg-device-beats.mjs` already exits 2 on an absent root. One map now
       carries that rule for every tool: `couldNotLook` is what makes this NOT_RUN a 2, where an
       empty but readable set earns 0. */
    return oracleExit(v, true);
  }
  // one pair per night: the largest ECG file (the overnight session, not a fragment)
  const byNight = new Map();
  for (const p of pairs) if (!byNight.has(p.night) || byNight.get(p.night).bytes < p.bytes) byNight.set(p.night, p);
  let chosen = [...byNight.values()].sort((a, b) => (a.night < b.night ? -1 : 1));
  if (limit > 0) chosen = chosen.slice(0, limit);
  const { getDsps } = await import(join(HERE, 'pat-matchrate-strict.mjs'));
  const { ECGDSP } = getDsps();
  const rows = [];
  const t0 = Date.now();
  for (const p of chosen) {
    let s;
    try {
      s = scoreNight(ECGDSP, readFileSync(p.ecg, 'utf8'), readFileSync(p.rr, 'utf8'), {
        minBeats,
        tolMs: +arg('--tol', 150),
        anchorWindow: +arg('--anchor-window', 300),
        runsText: runsOf(p.ecg, 'ECG')
      });
    } catch (e) {
      s = { ok: false, reason: 'threw: ' + String(e && e.message).slice(0, 80) };
    }
    rows.push({ night: p.night, stamp: p.stamp, ...s });
    process.stderr.write(`  ${p.night} ${s.ok ? 'scored' : '⊘ ' + s.reason} · ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  }
  const P = pooled(rows);
  const cov = ppiCoverage(roots[0]);
  const commit = commitAtStart;
  const verdict = verdictObject(P, rows, { roots, commit });
  /* THE SET MAY HAVE MOVED WHILE THIS RAN: `tepna-corpus-tier.service` re-tiers daily, so the walk
     above and the scoring below can see different nights. The population verdict is that comparison. */
  const population = populationVerdict(popBefore, unionNights(roots.map((r) => snapshotNights(r, { re: /./ }))), {
    commit,
    tool: 'tools/oracle-ecg-firmware-rr.mjs',
    evidence: ['tools/oracle-ecg-firmware-rr.mjs', 'tools/corpus-scope.mjs']
  });
  // VERDICT-CONTRACT §1: the object IS the API. --json emits it at the top level; the report detail rides under `detail`.
  if (argv.includes('--json')) console.log(JSON.stringify({ ...verdict, detail: { bands: BANDS, roots, pooled: P, ppiCoverage: cov, nights: rows, corpusPopulation: population, unread } }, null, 1));
  else {
    console.log(report(rows, P, cov, roots) + '\n');
    const validity = validityLine(VALIDITY);
    if (validity) console.log('  ' + validity);
    printVerdict(verdict);
    printPopulation(population, popBefore, pairs, unread);
  }
  /* 🔴 THE VERDICT NOW REACHES THE CALLER (Shrike report 405). This stood at `return 0`, so a FAIL
     the criterion found was printed and then reported as a successful run, and an unattended caller
     reads the code alone. The scored path read every night it could, so `couldNotLook` is false and
     a NOT_RUN here names an empty set rather than a refusal. */
  return oracleExit(verdict, false);
}

/* ONE NAMED MAP FOR BOTH EXITS, so the split above is a declaration a selftest can hold. The only
   per-site choice is `couldNotLook`: the refusal path could not read the corpus at all, and the
   scored path read every night it could, where a NOT_RUN names an empty set.

   SHORTFALL NEEDS NO ENTRY, and the ladder above says why: this oracle FAILs on the INVESTIGATE
   band, and its SHORTFALL is the middle band or an off-band secondary — a reading about the signal
   rather than a criterion violation. UNDERPOWERED is the thin-corpus state and earns 0 as well. */
function oracleExit(v, couldNotLook) {
  return exitFor(v.status, { couldNotLook });
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c));
