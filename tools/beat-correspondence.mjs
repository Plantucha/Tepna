#!/usr/bin/env node
/*
 * tools/beat-correspondence.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE BEAT-CORRESPONDENCE AUDIT — the measurement `papers/dead-ends.html` §2.7 names as outstanding:
 *   "matching beat counts to 0.02 % refutes net dropout but not local insertion/deletion pairs,
 *    which preserve the total while scrambling which foot belongs to which beat."
 *
 * The formal object is the VICTOR–PURPURA edit distance on point processes (Victor & Purpura 1996,
 * doi:10.1152/jn.1996.76.2.1310; INTERDISCIPLINARY-LITERATURE §13h.2): transform train A into train B
 * at minimum cost — delete a beat (cost 1), insert a beat (cost 1), or shift a beat by Δt (cost q·|Δt|).
 * 2/q is the timescale at which shifting costs as much as delete+insert: the explicit form of the
 * "same beat moved, or a different beat?" boundary every matching window leaves implicit. The dynamic
 * programme returns the ALIGNMENT, not just a score — which beats pair, which are insertions, which
 * deletions — i.e. the audit itself.
 *
 * WHY THIS IS NOT AN UNWRAP. §4's GNSS cycle-slip line was closed as not-owed because the unwrap was
 * the wrong construction (a wrong multiple rides a cumulative sum all night — JOINT-UNWRAP measured
 * it). An edit-distance alignment never unwraps: there is no cumulative phase, only pairings, so one
 * bad region costs its own indels and cannot poison the rest of the night.
 *
 * BANDED, AND THE BAND EDGE IS A REFUSAL. Full DP over two ~30k-beat trains is ~10⁹ cells. With the
 * §2-RESULT-IV integer-lag anchor the true alignment stays near one diagonal, so the DP runs in a
 * Sakoe–Chiba band around it (Sakoe & Chiba 1978 — already in the diagnosis §3.4). ⚠️ If the optimal
 * path TOUCHES the band boundary the answer is the band, not the data — the same lesson as
 * CROSS-DEVICE-DRIFT §4's "a result piled against a window edge is the window" — so edge contact
 * returns ok:false rather than a number. Planted-truth test: a shift beyond the band REFUSES rather
 * than reporting a wrong alignment.
 *
 * ⚠️ WHAT THIS MUST NEVER BE USED FOR (diagnosis §3.4, verbatim): an association method quantifies
 * AMBIGUITY; it must never be used to FORCE a coupling result. This tool counts indel pairs under an
 * anchor established independently (interval-sequence NCC); it does not certify PAT.
 *
 * Usage:
 *   node tools/beat-correspondence.mjs --selftest
 *   node tools/beat-correspondence.mjs <night-dir> [--q 1/150] [--band 48] [--max-residual-ms <ms>]
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { dissentStampLine, dissentStampOf, refpickOf, refpickStampLine } from './consensus-dissent-core.mjs';
import { gitShort } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, readSeamsSidecar, validityLine } from './trio-fold-validity.mjs';
/* The ECG axis arithmetic is single-sourced in `pat-matchrate-strict.mjs` for row
   2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock: this tool held a private `t0 + i/fs`,
   so no axis request could reach it. `rPeakTimesOnAxis` is pure in the parsed record, so this
   import loads no second DSP spine beside the realm below. */
import { dropGapFeet, holdOverGaps, rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';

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

/* ── AND THE BOX'S CLOCK-SEAM SIDECAR RIDES WITH THE SAME STREAM ────────────────────────────
   Report 431 A2, verified on `origin/main` 2026-12-08: this audit took the validity sidecar alone and
   held no seam reader, so a clock step inside the night reached `vpAlign` as drift. `vpAlign` removes
   ONE median offset for the whole night, and a step smaller than the 48-beat band never walks the
   band edge, so the path stays inside and every crossing match pays `q·|dt|` a little at a time. The
   printed indel rate then describes a night whose two halves sat on different clocks.

   A seam is a DISCONTINUITY, so the run REFUSES under its own name (owner ruling 2026-09-17, §∅); a
   dropout is reduced COVERAGE and still scores. An ABSENT seam sidecar is seams UNKNOWN for that
   stream, never a clean clock: the 2026-11-06 census measured 292 seam sidecars corpus-wide, and most
   of this corpus predates the writer. */
const SEAM_VALIDITY = {};
const seamsOf = (streamPath, stream) => readSeamsSidecar(streamPath, stream, { tally: SEAM_VALIDITY }).seamsText;

/* ∅ FOUR STATES, NEVER ONE COUNT THAT STANDS FOR ALL OF THEM. Both DSPs write `rec.seamsSidecar` when
   a sidecar reached the parse, `recordedSeams: null` plus a `recordedSeamsReason` when its rows went
   unplaced or it arrived empty, and no field at all when the caller handed none (`ecgdex-dsp.js`
   `attachEcgSidecars`, `ppgdex-dsp.js` `attachPpgSeams`). `tMs` is `null` in every state but `read`,
   so no consumer can read an absent sidecar as a seam-free stream. A row this reader cannot place
   counts in `nUnplaceable` rather than vanishing into a smaller total. */
export function seamBlock(rec, seamsText) {
  const why = rec && typeof rec.recordedSeamsReason === 'string' && rec.recordedSeamsReason ? rec.recordedSeamsReason : null;
  const sawSidecar = !!(rec && rec.seamsSidecar);
  if (seamsText == null) return { sidecar: 'absent', reason: null, nSeams: null, nUnplaceable: null, tMs: null };
  if (why) return { sidecar: sawSidecar ? 'unplaced' : 'empty', reason: why, nSeams: null, nUnplaceable: null, tMs: null };
  if (!sawSidecar) return { sidecar: 'unplaced', reason: 'the seam text reached no parse, so this stream was not examined', nSeams: null, nUnplaceable: null, tMs: null };
  const rows = Array.isArray(rec.recordedSeams) ? rec.recordedSeams : [];
  const tMs = rows.map((r) => r && r.tMs).filter((v) => Number.isFinite(v));
  return { sidecar: 'read', reason: null, nSeams: rows.length, nUnplaceable: rows.length - tMs.length, tMs };
}

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--q', '--band', '--ecg-axis', '--max-residual-ms'], boolean: ['--selftest', '--verdict-sample'], positional: true };
const ECG_AXES = ['linear', 'piecewise', 'counter'];

const TOOL = 'tools/beat-correspondence.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)(join(ROOT, 'tools', 'build-core.js'));

/* ── PURE CORE ──────────────────────────────────────────────────────────────────────────────── */

/* Integer beat-index anchor by normalised cross-correlation of INTERVAL sequences — §2-RESULT-IV's
   method, reimplemented pure so the gate can drive it. Intervals, not times: an RR sequence is
   aperiodic where a beat train is not ([[beat-trains-align-only-mod-rr]]), so the NCC peak is unique
   where a time comb is one tooth among many. `margin` (best − second-best, excluding neighbours of
   the best) is the identifiability measure; the caller decides what margin is enough — RESULT-IV's
   two identifiable nights sit at 0.196–0.223 against ≤0.036 for the 24 unidentifiable ones. */
export function nccAnchor(intervalsA, intervalsB, maxLag) {
  const a = intervalsA,
    b = intervalsB;
  if (!a || !b || a.length < 32 || b.length < 32) return { ok: false, reason: 'too-few-intervals' };
  const L = Math.min(maxLag || 400, Math.max(a.length, b.length) - 16);
  let best = { lag: 0, ncc: -2 },
    second = -2;
  for (let lag = -L; lag <= L; lag++) {
    let n = 0,
      sa = 0,
      sb = 0,
      saa = 0,
      sbb = 0,
      sab = 0;
    const lo = Math.max(0, -lag),
      hi = Math.min(a.length, b.length - lag);
    if (hi - lo < 32) continue;
    for (let i = lo; i < hi; i++) {
      const x = a[i],
        y = b[i + lag];
      n++;
      sa += x;
      sb += y;
      saa += x * x;
      sbb += y * y;
      sab += x * y;
    }
    const cov = sab - (sa * sb) / n,
      va = saa - (sa * sa) / n,
      vb = sbb - (sb * sb) / n;
    const ncc = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : -2;
    if (ncc > best.ncc) {
      if (Math.abs(best.lag - lag) > 2) second = Math.max(second, best.ncc);
      best = { lag, ncc };
    } else if (ncc > second && Math.abs(lag - best.lag) > 2) second = ncc;
  }
  if (best.ncc <= -2) return { ok: false, reason: 'no-overlap' };
  return { ok: true, lag: best.lag, ncc: best.ncc, margin: best.ncc - second };
}

/* Victor–Purpura alignment inside a Sakoe–Chiba band around a seed diagonal.
   timesA/timesB in ms, sorted ascending. `lag` in BEAT INDEX (from nccAnchor); `offsetMs` the time
   offset to remove before matching (median of tB[i+lag] − tA[i], computed by the caller or here).
   `q` in 1/ms: match cost q·|Δt|, indel cost 1, so a shift beyond 2/q ms is dearer than delete+insert.
   Returns ok:false with a reason instead of a number when the answer would be the band, not the data. */
export function vpAlign(timesA, timesB, opts) {
  const o = opts || {};
  const q = o.q > 0 ? o.q : 1 / 150; // default: 2/q = 300 ms — well past honest beat scatter, inside one RR
  const band = o.band > 0 ? o.band | 0 : 48;
  /* ∅ THE ACCEPTANCE BAR IS STATED, NEVER IMPLIED (row
     2026-12-08-beat-correspondence-a-pairing-inside-two-over-q-counts-as-matched, shrike report 431
     A1). `matched++` in the traceback below runs on the dynamic programme's move alone, so the only
     bar on a matched beat's residual was whatever `2 / q` came to. At q = 10 that bar is 0.2 ms, and
     at q = 1/2000 it is 4 s — a whole RR past any honest partner. The bar now rides the result, and
     a matched beat past it refuses the alignment rather than adding to a count.
     DECISION 2026-12-08 (Heron, `CLAUDE.md` §7): the default bar stays the cost model's own boundary
     `2 / q`, so no caller's figures move. The rejected option was a fixed 40 ms, the strict window
     `tools/pat-matchrate-strict.mjs:98` states — it refuses a real night over honest scatter. A
     caller that holds a physiological bar states it as `maxResidualMs`. */
  const residualBarMs = o.maxResidualMs > 0 ? o.maxResidualMs : 2 / q;
  const lag = Number.isFinite(o.lag) ? o.lag | 0 : 0;
  const nA = timesA ? timesA.length : 0,
    nB = timesB ? timesB.length : 0;
  if (nA < 2 || nB < 2) return { ok: false, reason: 'too-few-beats', nA, nB };

  /* Offset: remove the constant clock/transit offset so q acts on RESIDUAL Δt, not on the clock.
     ⚠️ NEAREST-NEIGHBOUR, NOT INDEX-PAIRED — this was a measured bug, not a style choice. The first
     version took the median of tB[i+lag] − tA[i], and a SINGLE planted insertion shifted every
     subsequent index pairing by one whole beat: 90 % of the sampled deltas landed one RR off, the
     median picked that wrong population, and the DP recovered by inventing a spurious delete+insert
     pair (planted 1 insertion → reported d=1, i=2). The estimator was poisoned by exactly the indels
     the tool exists to count. Nearest-neighbour deltas ignore indices entirely: every surviving beat's
     nearest partner sits at the true offset, and indel victims are a minority the median rejects.
     Mod-RR caveat, stated: this identifies the offset only within ±RR/2 of zero — which holds for the
     ECG↔PPG transit this audits (PAT ≪ RR/2) and is the same limit [[beat-trains-align-only-mod-rr]]
     records; the beat-INDEX ambiguity is nccAnchor's job, not this estimator's. */
  let offsetMs = o.offsetMs;
  if (!Number.isFinite(offsetMs)) {
    const d = [];
    const step = Math.max(1, (nA / 512) | 0 || 1);
    for (let i = 0; i < nA; i += step) {
      const x = timesA[i];
      let lo = 0,
        hi = nB - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (timesB[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      const cand = lo > 0 && Math.abs(timesB[lo - 1] - x) < Math.abs(timesB[lo] - x) ? timesB[lo - 1] : timesB[lo];
      d.push(cand - x);
    }
    d.sort((x, y) => x - y);
    if (!d.length) return { ok: false, reason: 'no-overlap' };
    offsetMs = d[d.length >> 1];
  }

  /* Banded DP. Rows = A (i), columns constrained to j ∈ [i + lag − band, i + lag + band].
     moves: 1 = match (diag), 2 = delete A (up), 3 = insert B (left). */
  const W = 2 * band + 1;
  const INF = Infinity;
  let prev = new Float64Array(W).fill(INF),
    cur = new Float64Array(W);
  const moves = new Uint8Array((nA + 1) * W);
  const jOf = (i, k) => i + lag - band + k;
  // row 0: aligning nothing of A against j beats of B = j insertions (only where the band allows)
  for (let k = 0; k < W; k++) {
    const j = jOf(0, k);
    prev[k] = j >= 0 && j <= nB ? j : INF;
  }
  for (let i = 1; i <= nA; i++) {
    cur.fill(INF);
    for (let k = 0; k < W; k++) {
      const j = jOf(i, k);
      if (j < 0 || j > nB) continue;
      let bestC = INF,
        mv = 0;
      // delete A[i-1]: from (i-1, j) — same j, band index shifts by −1 going down a row
      if (k + 1 < W && prev[k + 1] !== INF && prev[k + 1] + 1 < bestC) {
        bestC = prev[k + 1] + 1;
        mv = 2;
      }
      // insert B[j-1]: from (i, j-1)
      if (k - 1 >= 0 && cur[k - 1] !== INF && cur[k - 1] + 1 < bestC) {
        bestC = cur[k - 1] + 1;
        mv = 3;
      }
      // match A[i-1] with B[j-1]: from (i-1, j-1) — same k in the previous row
      if (j >= 1 && prev[k] !== INF) {
        const c = prev[k] + q * Math.abs(timesB[j - 1] - offsetMs - timesA[i - 1]);
        if (c < bestC) {
          bestC = c;
          mv = 1;
        }
      }
      cur[k] = bestC;
      moves[i * W + k] = mv;
    }
    [prev, cur] = [cur, prev];
  }
  const endK = nB - (nA + lag) + band;
  if (endK < 0 || endK >= W) return { ok: false, reason: 'end-outside-band', nA, nB, lag, band };
  const distance = prev[endK];
  if (!Number.isFinite(distance)) return { ok: false, reason: 'no-path-in-band', nA, nB, lag, band };

  // Traceback: count pairings and indels, and record whether the path ever TOUCHES the band edge.
  let i = nA,
    k = endK,
    matched = 0,
    delA = 0,
    insB = 0,
    beyondBar = 0,
    edgeContact = false,
    sumAbsDt = 0,
    maxAbsDt = 0;
  let kMin = endK,
    kMax = endK,
    firstContactI = null;
  while (i > 0 || jOf(i, k) > 0) {
    if (k < kMin) kMin = k;
    if (k > kMax) kMax = k;
    if (k === 0 || k === W - 1) {
      edgeContact = true;
      if (firstContactI === null) firstContactI = i;
    }
    const mv = i > 0 ? moves[i * W + k] : 3;
    if (mv === 1) {
      const j = jOf(i, k);
      const dt = Math.abs(timesB[j - 1] - offsetMs - timesA[i - 1]);
      sumAbsDt += dt;
      if (dt > maxAbsDt) maxAbsDt = dt;
      if (dt > residualBarMs) beyondBar++;
      matched++;
      i--; // k unchanged: diagonal keeps the same band index
    } else if (mv === 2) {
      delA++;
      i--;
      k++;
    } else {
      insB++;
      k--;
      if (i === 0 && jOf(i, k) < 0) break;
    }
  }
  /* Edge contact ⇒ the optimum was CONSTRAINED, so the counts describe the band. Refuse — same rule
     as hostAxis's implausible-rate bound: when the input cannot be trusted the answer is "no answer",
     not a confident wrong one. */
  if (edgeContact) return { ok: false, reason: 'alignment-touches-band-edge — widen --band or fix the anchor', nA, nB, lag, band, kMin, kMax, firstContactI };
  /* A matched beat past the stated bar makes the counts describe the WINDOW and not the agreement, so
     the indel rate reads low over beats nothing paired honestly. Refuse — the rule the band-edge
     contact above takes. */
  if (beyondBar)
    return {
      ok: false,
      reason: `matched-beat-past-the-residual-bar — ${beyondBar} of ${matched} matched beat(s) sit past the ${residualBarMs.toFixed(3)} ms bar (worst ${maxAbsDt.toFixed(3)} ms); raise --max-residual-ms or raise q`,
      nA,
      nB,
      lag,
      band,
      matched,
      beyondBar,
      residualBarMs,
      maxAbsDtMs: matched ? maxAbsDt : null
    };
  return {
    ok: true,
    q,
    twoOverQMs: 2 / q,
    residualBarMs,
    band,
    lag,
    offsetMs,
    nA,
    nB,
    matched,
    deletionsA: delA,
    insertionsB: insB,
    indelRate: (delA + insB) / (nA + nB),
    meanAbsDtMs: matched ? sumAbsDt / matched : null,
    maxAbsDtMs: matched ? maxAbsDt : null,
    distance
  };
}

/* ── selftest: PLANTED TRUTH, not plausibility ──────────────────────────────────────────────── */
function selftest() {
  let seed = 424242;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647; // MINSTD — same series in any lane
    return seed / 2147483647 - 0.5;
  };
  let fails = 0,
    passes = 0;
  const say = (ok, msg) => {
    if (ok) passes++;
    else fails++;
    console.log((ok ? 'PASS ' : 'FAIL ') + msg);
  };

  // A realistic beat train: ~1000 ms RR with HRV.
  const A = [];
  let t = 0;
  for (let i = 0; i < 3000; i++) {
    t += 1000 + 120 * rnd();
    A.push(t);
  }

  // (1) IDENTITY + jitter: everything matches, zero indels.
  const B1 = A.map((x) => x + 40 + 20 * rnd());
  let r = vpAlign(A, B1, { q: 1 / 150, band: 32 });
  say(r.ok === true && r.deletionsA === 0 && r.insertionsB === 0 && r.matched === 3000, `jittered identity: all matched, 0 indels (got m=${r.matched} d=${r.deletionsA} i=${r.insertionsB})`);

  // (2) PLANTED INDELS — the audit case. Delete 7 beats from B, insert 4 spurious ones.
  const B2 = A.map((x) => x + 40 + 20 * rnd());
  const delIdx = [200, 500, 900, 1400, 1900, 2300, 2800];
  for (let d = delIdx.length - 1; d >= 0; d--) B2.splice(delIdx[d], 1);
  const insAt = [300, 1100, 1700, 2500];
  for (const j of insAt) B2.splice(j, 0, (B2[j - 1] + B2[j]) / 2 + 100 * rnd());
  B2.sort((x, y) => x - y);
  r = vpAlign(A, B2, { q: 1 / 150, band: 32 });
  say(r.ok === true && r.deletionsA === 7 && r.insertionsB === 4, `planted 7 deletions + 4 insertions recovered exactly (got d=${r.deletionsA} i=${r.insertionsB})`);
  say(r.ok === true && r.matched === 3000 - 7, `matched count is n − deletions (got ${r.matched})`);

  // (3) BEAT-INDEX LAG: B starts 25 beats in. nccAnchor finds it; vpAlign under it is clean.
  const B3 = A.slice(25).map((x) => x + 40 + 15 * rnd());
  const rrA = A.slice(1).map((x, i) => x - A[i]);
  const rrB3 = B3.slice(1).map((x, i) => x - B3[i]);
  const an = nccAnchor(rrA, rrB3, 200);
  say(an.ok === true && an.lag === -25, `nccAnchor recovers a planted −25-beat lag (got ${an.lag}, ncc ${an.ncc && an.ncc.toFixed(3)})`);
  r = vpAlign(A, B3, { q: 1 / 150, band: 32, lag: an.lag });
  say(r.ok === true && r.deletionsA === 25 && r.insertionsB === 0, `under that anchor: the 25 unpaired leading beats are DELETIONS, not noise (got d=${r.deletionsA} i=${r.insertionsB})`);

  // (4) THE BAND EDGE REFUSES — a lag past the band must not return a confident wrong alignment.
  r = vpAlign(A, B3, { q: 1 / 150, band: 8, lag: 0 });
  say(r.ok === false, `a 25-beat lag against an 8-beat band REFUSES (${r.reason || 'no reason'}) rather than reporting`);

  /* (5) q IS LOAD-BEARING, shown at its extremes — and the first version of this test expected the
     wrong thing at the top end, which is worth keeping visible. q→0: shifting is free, so planted
     indels are ABSORBED as cheap matches — the audit under-counts (11 planted → 3 seen). q→∞ on the
     long train: the all-indel optimum must WALK THE BAND EDGE, so the honest outcome is the REFUSAL,
     not a count — asserting `matched === 0` there was asserting a number the band forbids reporting.
     On a short train with a full-width band the all-indel path is unconstrained and matched IS 0. */
  const rLo = vpAlign(A, B2, { q: 1e-9, band: 32 });
  say(rLo.ok === true && rLo.deletionsA + rLo.insertionsB < 11, `q→0 ABSORBS planted indels — the audit under-counts (11 planted, ${rLo.deletionsA + rLo.insertionsB} seen)`);
  /* (5b) THE STATED BAR TURNS THAT ABSORPTION INTO A REFUSAL (row
     2026-12-08-beat-correspondence-a-pairing-inside-two-over-q-counts-as-matched). The q→0 run above
     IS the defect in one line: the bar it carried was 2/q = 2e9 ms, so a beat a whole second from its
     partner paired as a cheap match, and 11 planted indels read as 3. A caller that states a
     physiological bar reads the refusal instead, and the refusal counts the beats past the bar. */
  say(rLo.residualBarMs === 2 / 1e-9, `the absorbing run PUBLISHES the bar it accepted (${rLo.residualBarMs} ms)`);
  say(rLo.maxAbsDtMs > 1000, `…and the worst residual it accepted is a whole RR (${rLo.maxAbsDtMs.toFixed(1)} ms)`);
  const rBar = vpAlign(A, B2, { q: 1e-9, band: 32, maxResidualMs: 40 });
  say(rBar.ok === false && /matched-beat-past-the-residual-bar/.test(rBar.reason || ''), `a stated 40 ms bar REFUSES the absorbing run: ${rBar.reason || 'no reason'}`);
  say(
    rBar.beyondBar > 700 && rBar.beyondBar < rBar.matched && rBar.residualBarMs === 40,
    `the refusal counts the beats past the bar (${rBar.beyondBar} of ${rBar.matched} past ${rBar.residualBarMs} ms)`
  );
  /* CONTROL · the bar is not a blanket refusal: the honest run's worst residual is 10.2 ms, so the
     same 40 ms bar passes it. A guard that refuses both runs proves nothing. */
  const rBarOk = vpAlign(A, B2, { q: 1 / 150, band: 32, maxResidualMs: 40 });
  say(rBarOk.ok === true && rBarOk.residualBarMs === 40 && rBarOk.maxAbsDtMs < 40, `CONTROL · the same 40 ms bar passes the honest run (worst ${rBarOk.maxAbsDtMs.toFixed(1)} ms)`);
  say(vpAlign(A, B2, { q: 1 / 150, band: 32 }).residualBarMs === 300, 'an unstated bar reads the cost model boundary, 2/q = 300 ms');
  const rHiLong = vpAlign(A, B2, { q: 10, band: 32 });
  say(rHiLong.ok === false, `q→∞ on the long train REFUSES (all-indel path needs the band edge): ${rHiLong.reason || 'no reason'}`);
  const As = A.slice(0, 60),
    Bs = B1.slice(0, 60);
  /* Two wrong expectations preceded this line, each corrected by the code being right:
     q=10 matched five beats — their residuals sat under 2/q = 0.2 ms, exactly as the cost model says.
     q=1e6 still matched ONE — the estimated offset is the MEDIAN of sampled deltas, so one beat's
     residual is exactly 0 by construction, and 0 beats any q. "Every beat is an indel" is reachable
     only with an offset the data did not choose: */
  const rHi = vpAlign(As, Bs, { q: 1e6, band: 70, offsetMs: 0 });
  say(
    rHi.ok === true && rHi.matched === 0 && rHi.deletionsA === 60 && rHi.insertionsB === 60,
    `q→∞ with an unconstraining band: every beat is an indel (m=${rHi.matched} d=${rHi.deletionsA} i=${rHi.insertionsB})`
  );

  // (6) refusal on degenerate input.
  say(vpAlign([], [], {}).ok === false && vpAlign([1], [1], {}).ok === false, 'degenerate trains refuse');
  say(nccAnchor([1, 2], [1, 2], 10).ok === false, 'nccAnchor refuses under 32 intervals');

  /* summary moved to the END of the function — it used to print before the verdict block below, so a
     failure there exited 1 while the report still read "all passed". And the count is now in the form
     tools/selftest-all.mjs parses, so this tool stops being "green but unparseable" in that census. */
  /* ── THE VERDICT: what this audit may and may not claim ─────────────────────────────────────────── */
  const vb = { nA: 30000, nB: 29800, indelRate: 0.021, meanAbsDtMs: 18.4, commit: null };
  const noBand = gateVerdict(vb);
  say(noBand.status === 'UNKNOWN', `PLANT · a clean 2.1 % indel rate is UNKNOWN without a cited band (got ${noBand.status})`);
  say(/no pre-stated criterion/.test(noBand.reason || ''), 'PLANT · …and the reason names the absent band, not the number');
  /* ∅ THE UNDECIDED CRITERION STATES NO RATE TEST (row
     2026-12-08-beat-correspondence-the-undecided-criterion-holds-for-every-rate). It read
     `threshold: 0` with `direction: 'gte'` over unit `fraction`, which EVERY non-negative indel rate
     meets, so the object said UNKNOWN and its criterion said a met threshold. */
  say(
    noBand.criterion.name === 'indel_rate_vs_cited_norm' && noBand.criterion.threshold === null && /no published norm/.test(noBand.criterion.thresholdReason),
    `PLANT · the undecided criterion states a null threshold and its reason (got ${JSON.stringify(noBand.criterion)})`
  );
  say(gateVerdict({ ...vb, indelRate: 0.0001 }).status === 'UNKNOWN', 'PLANT · a near-perfect 0.01 % rate is ALSO UNKNOWN — a good number cannot supply its own bar');
  const READ = { ECG: 'read', PPG: 'read' };
  const given = gateVerdict({ ...vb, seams: READ, band: { maxIndelRate: 0.05, source: 'test-only, not a norm' } });
  say(given.status === 'PASS', `CONTROL · given a sourced band, 2.1 % ≤ 5 % ⇒ PASS (got ${given.status})`);
  const over = gateVerdict({ ...vb, seams: READ, indelRate: 0.09, band: { maxIndelRate: 0.05, source: 'test-only, not a norm' } });
  say(over.status === 'FAIL' && /exceeds the cited band/.test(over.reason || ''), 'CONTROL · and 9 % > 5 % ⇒ FAIL, naming the band it exceeded');
  say(gateVerdict({ ...vb, band: { maxIndelRate: 0.05 } }).status === 'UNKNOWN', 'CONTROL · a band without a SOURCE does not count as cited');
  /* A REFUSAL IS NOT A GOOD RESULT — the distinction the exit codes could not carry. */
  const ref = gateVerdict({ ...vb, refusal: 'anchor unidentifiable' });
  say(ref.status === 'UNKNOWN' && ref.result === null && ref.population.checked === 0, `a refusal is UNKNOWN with checked:0 and NO result (got ${ref.status})`);
  say(/A refusal is not a low indel rate/.test(ref.reason || ''), '…and says so, because a refused alignment has no rate to be low');
  const noPair = gateVerdict({ nA: 0, nB: 0, indelRate: null, meanAbsDtMs: null, refusal: 'no-pair', commit: null });
  say(noPair.status === 'NOT_RUN', `no ECG/PPG pair ⇒ NOT_RUN (got ${noPair.status})`);
  /* ∅ THE MEAN'S DENOMINATOR, planted both ways (report 431 A3). A caller that named `matched`
     publishes it; one that named none publishes `null`, which is the absence rather than a zero. */
  const withM = gateVerdict({ ...vb, matched: 29100 });
  say(withM.result.matched === 29100, `the object publishes the mean's denominator (got ${JSON.stringify(withM.result.matched)})`);
  say(gateVerdict(vb).result.matched === null, 'CONTROL · a caller that named no denominator publishes null, never 0');
  /* ∅ the worst residual and the bar it passed, planted both ways (row
     2026-12-08-beat-correspondence-a-pairing-inside-two-over-q-counts-as-matched). */
  const withR = gateVerdict({ ...vb, maxAbsDtMs: 112.6, residualBarMs: 300 });
  say(
    withR.result.maxAbsDtMs === 112.6 && withR.result.residualBarMs === 300,
    `the object publishes the worst residual beside its bar (got ${JSON.stringify([withR.result.maxAbsDtMs, withR.result.residualBarMs])})`
  );
  say(gateVerdict(vb).result.maxAbsDtMs === null && gateVerdict(vb).result.residualBarMs === null, 'CONTROL · a caller that named neither publishes null, never 0');
  /* ∅ THE SEAM CHANNEL'S FOUR STATES, planted (report 431 A2). An absent sidecar must not read like
     a stream the box examined and found seam-free, so `tMs` is null in every state but `read`. */
  const sbAbsent = seamBlock({}, null);
  say(sbAbsent.sidecar === 'absent' && sbAbsent.tMs === null && sbAbsent.nSeams === null, `an absent seam sidecar reads ABSENT with null counts (got ${JSON.stringify(sbAbsent)})`);
  const sbEmpty = seamBlock({ recordedSeamsReason: 'seam sidecar present and empty (sidecar-empty)' }, 'x');
  say(sbEmpty.sidecar === 'empty' && sbEmpty.tMs === null, `a present, empty sidecar reads EMPTY with its own reason (got ${sbEmpty.sidecar})`);
  const sbUnplaced = seamBlock({ seamsSidecar: {}, recordedSeams: null, recordedSeamsReason: 'seam sidecar rows unplaced: malformed rows only' }, 'x');
  say(sbUnplaced.sidecar === 'unplaced' && sbUnplaced.tMs === null, `rows that went unplaced read UNPLACED, never zero seams (got ${sbUnplaced.sidecar})`);
  const sbRead = seamBlock({ seamsSidecar: {}, recordedSeams: [{ tMs: 1000 }, { tMs: null }] }, 'x');
  say(
    sbRead.sidecar === 'read' && sbRead.nSeams === 2 && sbRead.nUnplaceable === 1 && sbRead.tMs.length === 1,
    `a read sidecar counts every row and names the unplaceable one (got ${JSON.stringify(sbRead)})`
  );
  const sbClean = seamBlock({ seamsSidecar: {}, recordedSeams: [] }, 'x');
  say(sbClean.sidecar === 'read' && sbClean.nSeams === 0 && sbClean.tMs.length === 0, 'CONTROL · a sidecar that examined and recorded no seam is a measured zero, not an absence');
  /* ── Shrike 873 ──────────────────────────────────────────────────────────────────────────────── */
  const cited = { maxIndelRate: 0.05, source: 'test-only, not a norm' };
  const seamAbsent = gateVerdict({ ...vb, seams: { ECG: 'read', PPG: 'absent' }, band: cited });
  say(seamAbsent.status === 'UNKNOWN' && /seams UNKNOWN for PPG/.test(seamAbsent.reason || ''), `S2 · an ABSENT PPG seam sidecar holds a cited-band PASS at UNKNOWN (got ${seamAbsent.status})`);
  const seamFail = gateVerdict({ ...vb, indelRate: 0.09, seams: { ECG: 'empty', PPG: 'read' }, band: cited });
  say(seamFail.status === 'UNKNOWN' && /seams UNKNOWN for ECG/.test(seamFail.reason || ''), `S2 · …and a FAIL over an unexamined ECG clock too (got ${seamFail.status})`);
  say(gateVerdict({ ...vb, band: cited }).status === 'UNKNOWN', 'S2 · a caller that names no seam state names no stream read');
  say(/seams UNKNOWN for ECG and PPG/.test(noBand.reason || ''), 'S2 · …and the no-band reason names both unexamined streams');
  const withMg = gateVerdict({ ...vb, seams: READ, anchorMargin: 0.21, planeMargin: 0.04, pair: { ecg: 'a_ECG.txt', ppg: 'b_PPG.txt', ecgEligible: 4, ppgEligible: 3 } });
  say(
    withMg.result.anchorMargin === 0.21 && withMg.result.planeMargin === 0.04 && withMg.result.pair?.ecgEligible === 4 && withMg.result.seams.PPG === 'read',
    `S1 F1 · both margins, the seam states and the pair ride the object (got ${JSON.stringify(withMg.result)})`
  );
  const noM = gateVerdict({ ...vb, seams: READ, planeMargin: Infinity });
  say(noM.result.anchorMargin === null && noM.result.planeMargin === null && noM.result.pair === null, 'S1 · an absent or infinite margin reads null, never a number');
  say(anchorRefusal({ ok: true, margin: 0 }) !== null && /anchor-ambiguous/.test(anchorRefusal({ ok: true, margin: 0 })), 'S1 · a TIED anchor refuses under its own name');
  say(anchorRefusal({ ok: true, margin: 0.2 }) === null, 'S1 CONTROL · an anchor with a margin does not refuse');
  say(/^anchor: too-few/.test(anchorRefusal({ ok: false, reason: 'too-few-intervals' }) || ''), 'S3 · an anchor refusal keeps the reason nccAnchor gave');
  const pl = (d) => ({ r: d == null ? { ok: false } : { ok: true, distance: d } });
  const tie = pickPlane([pl(100), pl(100), pl(140)]);
  say(tie.refusal !== null && /plane-ambiguous/.test(tie.refusal) && tie.margin === 0, `S1 · two planes at one VP distance refuse (got ${JSON.stringify(tie.refusal)})`);
  const won = pickPlane([pl(140), pl(100), pl(null)]);
  say(
    won.refusal === null && won.best.r.distance === 100 && Math.abs(won.margin - 0.4) < 1e-12 && won.scored === 2,
    'S1 CONTROL · a plane with a margin wins, and the margin is the ratio over the next'
  );
  const lone = pickPlane([pl(null), pl(90), pl(null)]);
  say(lone.refusal === null && lone.margin === null, 'S1 · one scored plane gives no margin, so the margin reads null');
  say(/all-planes-refused/.test(pickPlane([pl(null), pl(null)]).refusal || ''), 'S3 · no scored plane is a named refusal');
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  say(/\n {2}if \(anRef\) refuse\(anRef\);/.test(src) && /\n {2}if \(pick\.refusal\) refuse\(pick\.refusal/.test(src), 'S3 · the anchor and the plane refusals go through the object emitter');
  say(/\n {2}console\.log\('VERDICT ' \+ JSON\.stringify\(v\)\);\n {2}process\.exit\(exitFor\(v\.status/.test(src), 'S3 · the measurement path prints its object and exits with its code');
  say(
    [noBand, given, over, ref, noPair, seamAbsent, withMg].every((v) => Verdict.validate(v).ok),
    'every emitted object validates under verdict.js'
  );
  console.log(fails ? `\n${fails} of ${passes + fails} FAILED` : `\nall ${passes} selftests passed`);
  process.exit(fails ? 1 : 0);
}

/* ── the real corpus run ────────────────────────────────────────────────────────────────────── */
let ECGDSP, PPGDSP, PATGate;
function loadDsps() {
  if (ECGDSP) return;
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.__DEX_NAMESPACED__ = true;
  const ctx = vm.createContext(sandbox);
  for (const f of ['clock.js', 'kernel-constants.js', 'pat-gate.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js']) {
    const p = join(ROOT, f);
    if (!existsSync(p)) throw new Error('module not found: ' + f);
    vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: f });
  }
  ECGDSP = ctx.ECGDSP || (ctx.ECGDex && ctx.ECGDex._bare);
  PPGDSP = ctx.PPGDSP || (ctx.PpgDex && ctx.PpgDex._bare);
  PATGate = ctx.PATGate;
  for (const [n, v] of Object.entries({ ECGDSP, PPGDSP, PATGate })) if (!v) throw new Error('beat-correspondence: ' + n + ' did not load');
  /* ∅ `PATGate` CARRIES THE BLANKING REFUSAL, SO AN UNBOUND REALM MUST STOP THE RUN. A `typeof`
     guard here would turn a realm that never loaded `pat-gate.js` into a silent return of the
     pre-sidecar numbers — the §👥.3 conversion of a crash into silent disablement. */
  for (const fn of ['runRanges', 'inRunsCursor', 'dropInRuns'])
    if (typeof PATGate[fn] !== 'function') throw new Error('beat-correspondence: PATGate.' + fn + ' unavailable — the sidecar refusals cannot run');
}

/* ── @port-from pat-feasibility-worker.js#ecgRpeakTimes ─────────────────────────
   @port-sha ac6188adb84e
   RECONCILED 2026-12-29 against that source text, for the mark of a wide PVC. The worker now gives the
   samples before the filter (`oriented.samples`) to `refinePeaks`. This copy does not call
   `refinePeaks`, so no beat time of it moves.
   RECONCILED 2026-12-28 against that source text, for an empty confidence map. The worker returns one
   more field, `artifactGateReason`, and no beat moves. NOT PORTED: this copy runs no artifact gate, so
   it has no reason to give.
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence, its artifact seconds and its blanked seconds on the time axis of the beats, and it
   publishes `endMs`, `holes` and `seams`. This copy counts no such second. The rule that
   times a beat did not change, so no beat time of this copy changes.
   RECONCILED 2026-12-27 against that source text, for the inverted lead. The worker takes its first
   beats from `ECGDSP.detectOriented`, and this copy does the same. NOT PORTED: the field `mainWave`
   of the result, which no caller of this copy reads.
   RECONCILED 2026-12-24 against that source text. The worker's leg now publishes the reason of an
   artifact gate that did not run (`artifactGateReason`) and `null` seconds for it. This copy runs no
   artifact gate, so no line of it changes and no number it publishes moves.
   RECONCILED 2026-12-02 against that source text, for Tern batch 12 row P-1. The worker's leg asked
   `ecgAxisAvailable` before it timed a beat: a record with no `tMsAt` or no `devMsAt` falls to the
   mean rate, and the leg now publishes the axis it USED, the axis the caller asked for, a named
   reason when the two differ, and the beats a counter could not place. THIS COPY NEEDS NO CHANGE:
   `rPeakTimesOnAxis` REFUSES an axis the record cannot serve rather than falling back, which is the
   stronger half of the same rail, and a caller here names its axis and holds the answer already (the
   deviation declared above). So no number this tool publishes moves.
   RECONCILED 2026-11-26 against that source text, for row
   2026-11-26-the-pat-worker-holds-a-knobless-piecewise-ecg-axis. The worker's leg gained `opts.axis`
   at position three, over the three axis names this copy already carries, and it gained the
   sortedness refusal the shared `rPeakTimesOnAxis` has held since #4783. THE TWO DEFAULTS DIFFER BY
   DESIGN: the worker keeps `piecewise`, the axis its pages shipped, and this copy keeps `counter`.
   A flip on either side moves published numbers, so each default stays a PAT-programme and owner
   call. The worker also publishes `ecgAxis` beside its train. DELIBERATELY NOT PORTED: a caller here
   names its axis through `axisOpts` and already holds the answer, while the worker's own consumers
   carried no request at all, which is the row's defect.
   RECONCILED 2026-11-05 against that source text, for row
   2026-10-28-pat-legs-refuse-only-the-spans-a-sidecar-confirmed. The worker's leg now publishes a
   validity record on all three companion states rather than a bare `null`, and holds its unmeasured
   union at `null` where the companion's rows went unplaced. The `blanking` block below already
   carried both facts — `sidecar: 'absent' | 'read' | 'unplaced'` with `null` sizes beside the parser's
   own reason — so this copy reconciles with no code change. The worker's `validity` record serves the
   worker's own consumers, which is why it stays outside this port.
   PORTED 2026-11-05 for row 2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar.
   `runsText` (OPTIONAL, LAST — §🧪) carries the `_ECGRUNS.txt` bytes. A blanking run the box
   recorded now leaves ahead of the R-peak train, which is where §∅ puts the rail: a peak inside a
   recorded run is no beat at all, never a low-confidence one. Absent, every line below runs as it
   did, so no published number moves on the no-sidecar path.
   AXIS, DECLARED 2026-11-11 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
   The source times a peak on `rec.tMsAt` and falls back to the index form; this copy held the
   index form alone, so the deviation went undeclared and no axis request could reach it. The
   axis now rides `opts.axis` at position three, and `--ecg-axis` names it. The default is
   `linear`, so every number this tool published stays the number it published.
   TWO DELIBERATE DEVIATIONS from the source text. This copy returns an OBJECT, because the bare
   `Float64Array` left no room for the absence, and §∅ holds an output over absent input to
   reporting it. And `PATGate` binds above with a refusal instead of the source's `typeof` guard.
   DELIBERATELY NOT PORTED: the source's `hrConfidence`, `dropArtifactPeaks` gating and
   `unmeasuredSec`, which this tool has never run. */
function ecgRpeakTimes(text, runsText, opts) {
  /* BOTH COMPANIONS TRAVEL IN THE CALL'S OWN ARGUMENT LIST, because the validity ratchet reads a
     companion only there. That ratchet also reads the GUARDED TERNARY below as the wired shape, and
     its regex allows ONE `)` before the `:`, so a NESTED ternary reads as a bare call and reds the
     pin. So `seamsText` rides in BOTH objects, and a null one reaches the parser as an absent
     sidecar: `parseEcgSeams` answers null to every non-string. */
  const seamsText = opts && opts.seamsText != null ? opts.seamsText : null; // an empty seam file is not an absent one
  const rec = runsText ? ECGDSP.parseECG(text, { runsText, seamsText }) : ECGDSP.parseECG(text, { seamsText });
  if (rec.t0Ms == null) throw new Error('ECG file carried no phone timestamp.');
  /* The one road to the first beats, as in the worker: on a lead whose main wave points down, the places come from a
     copy with the opposite sign. */
  const oriented = ECGDSP.detectOriented(rec.int16, rec.fs);
  const detected = oriented.peaks;
  const sawSidecar = !!rec.runsSidecar;
  const unplacedWhy = typeof rec.blankingSpansReason === 'string' && rec.blankingSpansReason ? rec.blankingSpansReason : null;
  const blankRanges = PATGate.runRanges(rec.blankingSpans);
  const blanked = PATGate.dropInRuns(detected, blankRanges);
  const peaks = blanked.kept;
  /* The DEFAULT stays `linear` here, and `rPeakTimesOnAxis` defaults to `counter`, so this call
     names its axis rather than inheriting one. Owner ruling 2026-11-06 was measure first, and no
     measurement has moved this tool's published numbers onto the device counter. */
  const t = rPeakTimesOnAxis(rec, peaks, { axis: (opts && opts.axis) || 'linear' });
  /* ∅ `nDropped` reads `null` when no run set reached this leg and `0` when one arrived and named
     no run inside the stream. A measured zero is not an absence. */
  return {
    times: t,
    nDetected: detected.length,
    blanking: {
      sidecar: sawSidecar ? (unplacedWhy ? 'unplaced' : 'read') : 'absent',
      reason: unplacedWhy,
      nRanges: sawSidecar && !unplacedWhy ? blankRanges.length : null,
      nDropped: sawSidecar && !unplacedWhy ? blanked.nDropped : null
    },
    seams: seamBlock(rec, seamsText)
  };
}
/* ── @port-from pat-feasibility-worker.js#ppgFootTimes ─────────────────────────
   @port-sha e8a7c8c6ae83
   RECONCILED 2026-12-28 against that source text, for holes and recorded seams. The worker now counts
   its confidence and its unmeasured seconds on the time axis of the feet, and it publishes `endMs`,
   `holes` and `seams`. This copy counts no such second. The rule that times a foot did not change,
   so no foot time of this copy changes.
   RECONCILED 2026-12-27 against that source text. The worker now reads the beat quality at whole
   samples, and with one voting channel it reads it on the voter. This copy reads no beat quality,
   so no line of it changes.
   RECONCILED 2026-12-25 against that source text, for PG-1. The parse marks the rows that it could
   not place at a clock step in `rec.stepAbsent`. The worker drops each foot that touches one, on the
   held leg and on the raw leg. This copy drops the same feet, through `dropGapFeet`.
   RECONCILED 2026-12-22 against that source text. The worker refuses a recording whose rows are ALL
   device markers, because the hold then fills every row with 0. This copy refuses it too, with the
   same reason, and its raw leg still runs.
   RECONCILED 2026-12-11 against that source text, for decision #14808 (Heron). The worker's mask is
   the DEFAULT now, and an explicit `opts.holdGaps === false` is the opt-out. Brief
   `PAT-MARKER-MASK-DEFAULT-2026-12-11-BRIEF.md` §3.3 pre-stated a paired bar against the H10 R-peak
   and §3.4 ran it over 95 scored nights, which prices the hold at -0.68 ms per matched foot. A
   movement bar cannot referee a correctness question, and the ring writes the marker rows itself.
   This copy carries the same default, so the copies hold one rule.
   PORTED 2026-12-01 for decision #10704 (Kestrel). The worker's mask read OPT-IN then: a truthy
   `opts.holdGaps` holds the O2Ring marker rows over before `detectChannel` and drops every foot
   that touches one (`PPGDSP.gapBeats`). Absent, the leg is RAW, as it was before 2026-11-30. #6366
   (decision #10512) had made the mask the default; the full corpus census then moved 338 of 869
   judged ring recordings past the bar Wren pre-stated on 2026-09-26. This copy gates both steps on
   the same switch, through `holdOverGaps` / `dropGapFeet` from `pat-matchrate-strict.mjs`, so the
   copies hold one rule.
   RECONCILED 2026-11-26 against that source text, for the four-site PAT unit. The worker gained
   three options, OPTIONAL and LAST in the signature: `sign` forces the channel polarity,
   `footHiHz` re-times the foot in a narrower band, and `seamsText` carries the stream's own seam
   sidecar. DELIBERATELY NOT PORTED. Only the forehead corner supplies them, and that corner lives
   in the worker alone — no caller of this copy reads a headband frame log. With all three absent
   the worker runs every line below as it did, so no published number moves. The source's own
   `parsePPG` call carries `seamsText` beside `runsText` inside the SAME guarded ternary this copy
   holds, because the validity ratchet reads a companion only in a call's own argument list. A copy
   passing `runsText` alone reaches the same parse, so the shape stays as written below.
   RECONCILED 2026-11-25 against that source text, for row
   2026-09-26-pat-finger-feet-detected-on-unmasked-156-rows. The worker gained an optional
   `opts.holdGaps`, which holds the sentinel gaps over before `detectChannel` the way the node's
   `analyze` already does, plus `gapSamplesHeld` / `wouldHoldGapSamples` on its record.
   DELIBERATELY NOT PORTED, and the reason is the census rather than the cost: `tools/pat-mask-census.mjs`
   loads the WORKER into a vm and calls both legs there, because a move measured over a copy measures
   a third pipeline (`tools/pat-pinned-move.mjs` states that rule and this unit follows it). So no
   caller of this copy needs the switch, and porting it would put a second unexercised hold in the
   tree. The unconditional half IS visible here: with the switch absent the worker holds nothing, so
   every line below still runs as it did and no published number moves.
   RECONCILED 2026-11-06 against that source text, for row
   2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return. The worker now reads the
   polarity signs BEFORE the pass and keeps the return as a stamp, which is the shape this copy
   already ran, so no line here changed. One difference remains, and it is the LANE: this copy
   labels through the node core, the worker through the browser `consensus-dissent.js`.
   `tests/dex-tests.js` holds the two vocabularies and all five shapes equal over a planted sign
   table, so a lane that renamed an abstention reds rather than drifting.
   PORTED 2026-11-05 for rows 2026-11-03-a-third-foot-detector-copy-carries-no-port-declaration and
   2026-10-17-sample-parsers-called-without-their-sidecar. This copy had no `runsText` PARAMETER, so
   no caller could have handed it one — the guarded ternary below is the shape the shared extractor
   ships (row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar). It then handed
   the bytes to `parsePPG` and returned a bare `Float64Array`, so every pinned span the sidecar
   placed ended here. The ECG leg above reported its own sidecar and this one reported nothing.
   THE SOURCE'S TWO PINNED RULES ARRIVE WHOLE. `parsePPG` publishes per-channel pinned spans on
   every path, and only a `_PPGRUNS.txt` companion sets `pinnedCrossCheck`. A foot pinned on EVERY
   channel was measured by nothing, so the confirmed path refuses it; one pinned channel of three
   leaves a foot two channels measured, which is reduced COVERAGE and rides out as `partial`. The
   unconfirmed path walks the same feet, keeps every one, and sizes what it WOULD refuse — §∅ holds
   a count of 0 apart from the `null` that says no span set existed to scan.
   TWO DELIBERATE DEVIATIONS from the source text. This copy returns an OBJECT, for the reason the
   ECG leg above states. And `PATGate` binds in `loadDsps` with a refusal instead of the source's
   `typeof` guard.
   DELIBERATELY NOT PORTED: the source's `opts`, which carries `axis`, `refine` and the
   `pinnedFromRecompute` counterfactual switch. This tool reads one pair on one axis, and the
   counterfactual belongs with the leg that measured it (#4234). So position two stays the sidecar
   and no caller can ask for an axis here. */
function ppgFootTimes(text, runsText, opts) {
  /* The source's own `parsePPG` call carries `seamsText` beside `runsText` inside this same guarded
     ternary, and the port note below says why the worker's `seamsText` OPTION stayed out. The
     SIDECAR did not: `tools/beat-correspondence.mjs` is a caller of its own and reads the box's.
     Both objects name `seamsText`, for the ratchet reason written on `ecgRpeakTimes` above. */
  const seamsText = opts && opts.seamsText != null ? opts.seamsText : null; // an empty seam file is not an absent one
  const rec = runsText ? PPGDSP.parsePPG(text, { runsText, seamsText }) : PPGDSP.parsePPG(text, { seamsText });
  if (rec.t0Ms == null) throw new Error('PPG file carried no phone timestamp.');
  const hold = !(opts && opts.holdGaps === false);
  /* ∅ All rows are markers, so the hold has no good sample and would write 0 in every row. */
  if (hold && rec.gap && rec.gap.length && rec.gap.every((g) => g)) throw new Error('every PPG sample is a device marker, so the file holds no measured sample.');
  const chIn = hold && rec.gap ? rec.ch.map((c) => holdOverGaps(c, rec.gap)) : rec.ch;
  const per = chIn.map((c) => PPGDSP.detectChannel(c, rec.fs));
  /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
     (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
     first would ratify a reference chosen under the polarity the device-wide majority overrules.
     The call is a no-op on a unanimous set and on a 1-1 split, so no undissenting night moves. */
  /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS STREAM MOVED. The signs are read BEFORE the pass,
     because after it the dissenter carries the majority sign and every stream reads unanimous — row
     2026-11-04-pat-figures-were-published-under-the-overruled-polarity. The stamp leaves with the
     times, which is also the shape the shared extractor ships (an object, never a bare array). */
  const vote = PPGDSP.polarityVote(per, rec.fs);
  const signsBefore = vote.signs;
  const polarity = dissentStampOf(
    signsBefore,
    PPGDSP.applyConsensusPolarity(per, (i, sgn) => PPGDSP.detectChannel(chIn[i], rec.fs, sgn), rec.fs),
    vote.maj
  );
  /* THE SHIPPED PICK, NOT A PORTED ARGMAX. `ppgdex-dsp.js#analyze` ranks the RAW channels by
     `channelSNR` and then lets `harmonicOutlierRefIdx` move the reference onto a coherent majority.
     This leg published a figure under a peak-count argmax, which picks a different channel on 37 of
     54 nights — row 2026-11-03-three-pick-rules-disagree-on-the-consensus-reference-on-thirty-seven-nights.
     The core holds no copy of either function, so the call injects both and the rule stays single-sourced.
     ORDER: the polarity pass above runs first, which is the order `analyze` ships. `pickChannel`
     scores the raw channels, so the pass cannot move the SNR ranking, and the guard reads the
     post-polarity peak counts the way `analyze` reads them. */
  const refpick = refpickOf(per, 'snr-pick-guarded', {
    pickChannel: PPGDSP.pickChannel,
    harmonicOutlierRefIdx: PPGDSP.harmonicOutlierRefIdx,
    rec
  });
  const refIdx = refpick.idx;
  /* ∅ A NIGHT NO CHANNEL SCORED HAS NO REFERENCE. `analyze` keeps channel 0 there, and this leg
     keeps it too rather than inventing a second rule. The stamp carries `scored: false` out of
     band, so a reader sees the pick that evidence never chose. */
  /* @polarity-decision applies
     The edit distance now compares a train the whole channel set voted on against the ECG’s. */
  const gapDrop = dropGapFeet(PPGDSP.consensusBeats(per, refIdx, rec.fs), hold ? rec.gap : null, PPGDSP.gapBeats);
  const cons = dropGapFeet(gapDrop.cons, rec.stepAbsent, PPGDSP.stepAbsentBeats).cons;
  /* ∅ THE PINNED WALK. `rec.spans` is per optical channel and a consensus foot is the median
     position across the channels that agreed, so it belongs to no single channel. A cursor per
     channel answers "was this foot pinned here", and the hit count against the channel count is
     what separates a refusal from reduced coverage. */
  const spansPerCh = Array.isArray(rec.spans) ? rec.spans : null;
  const chCursors = (spansPerCh || []).map((sp) => PATGate.inRunsCursor(PATGate.runRanges((sp && sp.spans) || [])));
  const confirmed = !!rec.pinnedCrossCheck;
  let nAllPinned = 0,
    nPartPinned = 0;
  const keptIdx = [];
  for (let fi = 0; fi < cons.feet.length; fi++) {
    let hits = 0;
    for (let cj = 0; cj < chCursors.length; cj++) if (chCursors[cj](cons.feet[fi])) hits++;
    if (chCursors.length && hits === chCursors.length) {
      nAllPinned++;
      /* ANNOTATE, NEVER DROP, where nothing confirmed these spans: the counting path keeps the foot,
         so `times` reads exactly what it read before this count existed. */
      if (confirmed) continue;
    }
    if (hits) nPartPinned++;
    keptIdx.push(fi);
  }
  /* Per-ELEMENT guard on relSec, copied from pat-matchrate-strict verbatim — the array can exist with
     non-finite entries, and an array-level truthiness check propagates NaN into every downstream time. */
  const rel = rec.relSec,
    fs = rec.fs,
    t0 = rec.t0Ms;
  const t = new Float64Array(keptIdx.length);
  for (let i = 0; i < keptIdx.length; i++) {
    const idx = cons.feet[keptIdx[i]];
    const sec = rel && rel[idx] != null && isFinite(rel[idx]) ? rel[idx] : idx / fs;
    t[i] = t0 + sec * 1000;
  }
  return {
    times: t,
    n: t.length,
    nDetected: cons.feet.length,
    gapFeetDropped: gapDrop.dropped,
    /* a LABEL for the reader, never a path this tool built (`trio-fold-validity.mjs` owns the name) */
    pinnedSource: rec.pinnedCrossCheck ? '_PPGRUNS.txt' : null,
    channelsScanned: spansPerCh ? chCursors.length : null,
    droppedAllPinned: confirmed && spansPerCh ? nAllPinned : null,
    partialPinned: confirmed && spansPerCh ? nPartPinned : null,
    wouldDropAllPinned: !confirmed && spansPerCh ? nAllPinned : null,
    wouldPartialPinned: !confirmed && spansPerCh ? nPartPinned : null,
    /* the dissent stamp travels with the times (row
       2026-11-04-pat-figures-were-published-under-the-overruled-polarity) */
    polarity,
    signs: signsBefore,
    /* the pick stamp travels with the times, beside the polarity stamp (box 1 of
       CONSENSUS-REFPICK-FOLLOWUPS): a figure must name the rule behind its feet */
    refpick,
    seams: seamBlock(rec, seamsText)
  };
}

/* The two local ports above are exported for `tests/trio-fold-validity-tests.mjs`, which runs
   them over a synthetic stream: a source scan cannot tell a sidecar that is READ from one that is
   accepted and dropped. */
export { loadDsps, ecgRpeakTimes, ppgFootTimes };

/* ── ONE tepna.verdict/1, AND IT SAYS UNKNOWN — NO BAND EXISTS (CLAUDE.md §🧾) ──────────────────────────
   The audit either REFUSES (anchor unidentifiable · band-edge contact · every mod-RR plane refused) or
   prints an indel rate, a residual and a VP distance with NO threshold anywhere in the file. Its PASS/FAIL
   words are selftest-only.

   WHAT THE TREE HOLDS, read 2026-09-27 rather than assumed: nothing. No brief states what indel rate this
   audit passes at — `dead-ends §2.7` names the MEASUREMENT as outstanding, not its bar. So there is no
   norm to cite and no regime boundary to point at.

   🔴 AND A BAND SHOULD NOT BE INVENTED FROM THE CORPUS NUMBERS, which are already on record: that is the
   post-hoc band the contract's UNKNOWN clause names, and it is the same trap KNIFE-EDGE §2 and
   EDR-THRESHOLD-MARGIN §3 describe from the other side — state a margin only where the regimes SEPARATE,
   and where they do not, publish the sensitivity instead of a threshold. Nobody has shown an indel-rate
   regime boundary here, so this tool publishes its numbers with UNKNOWN and a reason. `band` below is the
   seam for the day a norm is cited, never a default and never taken from the run.
   Residue 2026-09-22-beat-correspondence-has-no-band.

   THE REFUSALS BECOME MACHINE-READABLE, which is what the tool genuinely decides and was exit codes only:
   an unidentifiable anchor or an all-planes-refused sweep is UNKNOWN (it ran and could not decide — an
   instrument failure, per the contract's own wording), and an absent ECG/PPG pair is NOT_RUN.
   Pure and exported so the plants drive it without a night. */
export function gateVerdict({ nA, nB, indelRate, meanAbsDtMs, maxAbsDtMs, residualBarMs, matched, refusal, commit, at, band, seams, anchorMargin, planeMargin, pair }) {
  const producedBy = { tool: 'tools/beat-correspondence.mjs', commit: commit == null ? null : commit };
  if (commit == null) producedBy.commitReason = 'not run inside a git checkout';
  const decided = band && typeof band.maxIndelRate === 'number' && typeof band.source === 'string';
  const pairs = (nA || 0) + (nB || 0);
  /* ∅ A SEAM TEST THAT EXAMINED NOTHING IS NOT A CLEAN CLOCK (Shrike 873 S2). `seamBlock` gives
     `tMs: null` for an absent, empty or unplaced sidecar, and the gate in `main` reads that as no
     seams. So a stream whose seam state is not `read` holds the status at UNKNOWN, and the reason
     names it. A caller that names no seam state at all names no stream read, which is the same
     absence. */
  const seamStates = seams && typeof seams === 'object' ? seams : null;
  const seamsUnknown = seamStates ? Object.keys(seamStates).filter((k) => seamStates[k] !== 'read') : ['ECG', 'PPG'];
  const seamNote = seamsUnknown.length ? `seams UNKNOWN for ${seamsUnknown.join(' and ')}: the seam test examined nothing on that stream, so no rate over it can pass or fail` : null;
  const status = refusal === 'no-pair' ? 'NOT_RUN' : refusal ? 'UNKNOWN' : !decided ? 'UNKNOWN' : seamNote ? 'UNKNOWN' : indelRate <= band.maxIndelRate ? 'PASS' : 'FAIL';
  const finiteOrNull = (x) => (Number.isFinite(x) ? x : null);
  const inert = status === 'NOT_RUN';
  const v = Verdict.make({
    gate: 'beat-correspondence',
    status,
    population: { checked: inert || refusal ? 0 : pairs, eligible: pairs, excluded: inert || refusal ? pairs : 0 },
    criterion: decided
      ? { name: 'indel_rate_vs_cited_norm', threshold: band.maxIndelRate, unit: 'fraction', direction: 'lte' }
      : /* ∅ AN UNDECIDED RUN STATES NO RATE TEST (row
           2026-12-08-beat-correspondence-the-undecided-criterion-holds-for-every-rate, shrike report
           431). The criterion names the rule that a cited band would complete, and its null threshold
           says that no band exists. The result below carries the rate. */
        { name: 'indel_rate_vs_cited_norm', threshold: null, thresholdReason: 'no published norm for this rate is cited', unit: 'fraction', direction: 'lte' },
    /* ∅ A MEAN TRAVELS WITH ITS DENOMINATOR. Report 431 A3, verified 2026-12-08: the object published
       `meanAbsDtMs` and never `matched`, so a consumer of the object alone could not recover how many
       beats backed the number. `indelRate`'s denominator already rode the object as `beatsEcg` plus
       `beatsPpg`. `matched` reads `null` when the caller named none, which is the absence, never 0. */
    /* ∅ AND THE WORST RESIDUAL TRAVELS WITH THE BAR IT PASSED. A mean hides the one beat the window
       let through, and the aligner published `maxAbsDtMs` that no layer read (row
       2026-12-08-beat-correspondence-a-pairing-inside-two-over-q-counts-as-matched). Both read `null`
       when the caller named none, which is the absence, never 0. */
    result:
      inert || refusal
        ? null
        : {
            beatsEcg: nA,
            beatsPpg: nB,
            indelRate: indelRate,
            meanAbsDtMs: meanAbsDtMs,
            maxAbsDtMs: Number.isFinite(maxAbsDtMs) ? maxAbsDtMs : null,
            residualBarMs: Number.isFinite(residualBarMs) ? residualBarMs : null,
            matched: Number.isFinite(matched) ? matched : null,
            /* Shrike 873 S1 and F1: the two identifiability margins and the pair the run read travel
               with the rate, so a reader of the object alone sees how near the anchor and the plane
               came to a tie, and which files of how many backed the number. `planeMargin` is null
               when fewer than two planes scored, because no second plane gives no margin. */
            seams: seamStates,
            anchorMargin: finiteOrNull(anchorMargin),
            planeMargin: finiteOrNull(planeMargin),
            pair: pair && typeof pair === 'object' ? pair : null
          },
    evidence: ['tools/beat-correspondence.mjs'],
    reason:
      refusal === 'no-pair'
        ? 'no H10 _ECG / Verity _PPG pair in the night directory — nothing was examined'
        : refusal
          ? 'the audit REFUSED and did not produce a correspondence: ' + refusal + '. A refusal is not a low indel rate; it is the absence of an alignment to score.'
          : !decided
            ? 'no pre-stated criterion — no brief states what indel rate this audit passes at (dead-ends §2.7 names the measurement as outstanding, not its bar), and no indel-rate regime boundary has been shown, so a band here would be fitted to the corpus numbers already on record.' +
              (seamNote ? ' Also ' + seamNote + '.' : '')
            : seamNote
              ? seamNote
              : status === 'FAIL'
                ? 'indel rate ' + (100 * indelRate).toFixed(2) + ' % exceeds the cited band of ' + (100 * band.maxIndelRate).toFixed(2) + ' % (' + band.source + ')'
                : null,
    producedBy,
    at: (at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('beat-correspondence produced an invalid verdict: ' + chk.errors.join('; '));
  return v;
}

const Verdict = createRequire(import.meta.url)('../verdict.js');

/* Shrike 873 S1: THE MARGINS DECIDE WHERE THEY CAN, AND PUBLISH WHERE THEY CANNOT. No brief states
   what margin is enough, and a bar taken from the two nights at :113-118 would be fitted to them.
   One case needs no bar: a TIE. Two candidates at one score give no winner, so the run refuses under
   its own name. Every other margin rides the verdict object. PURE. */
export function anchorRefusal(an) {
  if (!an || !an.ok) return 'anchor: ' + ((an && an.reason) || 'no anchor');
  if (!(an.margin > 0)) return 'anchor-ambiguous: the best and the second NCC peak tie, so no lag wins';
  return null;
}

export function pickPlane(planes) {
  const okP = planes.filter((p) => p.r.ok).sort((a, b) => a.r.distance - b.r.distance);
  if (!okP.length) return { refusal: 'all-planes-refused: no mod-RR plane produced an alignment', best: null, margin: null, scored: 0 };
  const best = okP[0];
  const margin = okP.length > 1 ? (okP[1].r.distance - best.r.distance) / best.r.distance : null;
  if (margin === 0) return { refusal: 'plane-ambiguous: two mod-RR planes tie at one VP distance, so no plane wins', best: null, margin, scored: okP.length };
  return { refusal: null, best, margin, scored: okP.length };
}

async function main() {
  const args = process.argv.slice(2);
  refuseUnknownArgvOrExit(args, ARGV_SPEC, { tool: 'beat-correspondence' });
  /* A typoed VALUE must refuse at the front door. `refuseUnknownArgvOrExit` judges the flag name
     and never its value, and the night read below absorbs a throw out of the extractor, so
     `--ecg-axis bogus` would read as a night whose ECG leg failed. */
  const ecgAxisIdx = args.indexOf('--ecg-axis');
  const ecgAxis = ecgAxisIdx >= 0 ? args[ecgAxisIdx + 1] : 'linear';
  if (!ECG_AXES.includes(ecgAxis)) {
    console.error(`--ecg-axis is ${ECG_AXES.join(', ')}, never ${ecgAxis}`);
    process.exit(2);
  }
  if (args.includes('--selftest')) return selftest();
  if (args.includes('--verdict-sample')) {
    /* What `tools/verdict-adoption.mjs --check` RUNS — above the night-directory check, so it answers
       without a corpus. Representative figures, not a measurement. */
    console.log(JSON.stringify(gateVerdict({ nA: 30000, nB: 29800, indelRate: 0.021, meanAbsDtMs: 18.4, maxAbsDtMs: 112.6, residualBarMs: 300, matched: 29100, commit: gitShort() })));
    process.exit(0);
  }
  const dir = positionalArgs(args, ARGV_SPEC)[0];
  if (!dir) {
    console.error('usage: node tools/beat-correspondence.mjs <night-dir> [--q 1/150] [--band 48] [--max-residual-ms <ms>] [--ecg-axis linear|piecewise|counter] | --selftest');
    process.exit(2);
  }
  const getOpt = (name, dflt) => {
    const i = args.indexOf(name);
    if (i < 0) return dflt;
    const v = args[i + 1];
    return v.includes('/') ? Number(v.split('/')[0]) / Number(v.split('/')[1]) : Number(v);
  };
  const q = getOpt('--q', 1 / 150),
    band = getOpt('--band', 48),
    maxResidualMs = getOpt('--max-residual-ms', NaN);
  loadDsps();
  /* THE PAIR RULE IS THE POPULATION RULE, so the lister the snapshot names is the same predicate the
     two filters below apply. A bare `readdirSync` threw the root's errno as an uncaught stack, which
     is a crash rather than a refusal — row 2026-10-28-four-single-root-enumerators-read-an-unreadable-root-as-empty-or-threw
     on the sibling tools. */
  const listPairFiles = (root) => readdirSync(String(root)).filter((f) => (/_ECG\.txt$/.test(f) && /H10/.test(f)) || (/_PPG\.txt$/.test(f) && /Sense|Verity/.test(f) && !/\(1\)/.test(f)));
  const POP = { list: listPairFiles, unit: 'pair-files' };
  const popBefore = snapshotEntries(dir, POP);
  if (!popBefore.ok) {
    console.error(`beat-correspondence: ${popBefore.reason} — ${dir}`);
    process.exit(2);
  }
  const files = popBefore.members;
  const ecgF = files.filter((f) => /_ECG\.txt$/.test(f) && /H10/.test(f)).sort();
  const ppgF = files.filter((f) => /_PPG\.txt$/.test(f) && /Sense|Verity/.test(f) && !/\(1\)/.test(f)).sort();
  if (!ecgF.length || !ppgF.length) {
    console.error(`no H10 _ECG / Verity _PPG pair in ${dir}`);
    process.exit(2);
  }
  console.log(`ECG: ${ecgF[0]}   PPG: ${ppgF[0]}   q=${q.toExponential(3)} (2/q=${(2 / q).toFixed(0)} ms)  band=±${band}`);
  /* THE PAIR IS A SELECTION OUT OF THE POPULATION, never the population itself: this reads the FIRST
     eligible ECG and the first eligible PPG, so a night holding four of each is audited on one pair.
     Print what the rule offered beside what the run read. */
  const population = populationVerdict(popBefore, snapshotEntries(dir, POP), { tool: TOOL, evidence: [TOOL] });
  console.log(
    `population: ${population.status} — reading 1 ECG and 1 PPG of ${population.population.checked} pair-eligible file(s) (${ecgF.length} ECG, ${ppgF.length} PPG)${population.reason ? `\n  ${population.reason}` : ''}`
  );
  console.log('POPULATION ' + JSON.stringify(population));
  const ePath = join(dir, ecgF[0]);
  const eRead = ecgRpeakTimes(readFileSync(ePath, 'utf8'), runsOf(ePath, 'ECG'), { axis: ecgAxis, seamsText: seamsOf(ePath, 'ECG') });
  const tA = Array.from(eRead.times);
  const pPath = join(dir, ppgF[0]);
  const pRead = ppgFootTimes(readFileSync(pPath, 'utf8'), runsOf(pPath, 'PPG'), { seamsText: seamsOf(pPath, 'PPG') });
  const tB = Array.from(pRead.times);
  const rrA = tA.slice(1).map((x, i) => x - tA[i]),
    rrB = tB.slice(1).map((x, i) => x - tB[i]);
  console.log(
    `extracted: ECG ${tA.length} R-peaks (${((tA[tA.length - 1] - tA[0]) / 60000).toFixed(0)} min)   PPG ${tB.length} feet (${((tB[tB.length - 1] - tB[0]) / 60000).toFixed(0)} min)   t0 delta ${((tB[0] - tA[0]) / 1000).toFixed(1)} s`
  );
  console.log(dissentStampLine(pRead.polarity, pRead.signs));
  console.log(refpickStampLine(pRead.refpick));
  const eb = eRead.blanking;
  console.log(
    `  ECG blanking: sidecar ${eb.sidecar}${eb.reason ? ` (${eb.reason})` : ''} · ${eb.nDropped == null ? 'dropped null — no run set reached this leg' : `${eb.nDropped} of ${eRead.nDetected} R-peaks dropped across ${eb.nRanges} run(s)`}`
  );
  /* ∅ `wouldDrop` sizes what the unconfirmed span set would refuse and `dropped` names what the
     confirmed one did. Both read `null` where no span set reached this leg, which is the one state a
     count cannot carry. */
  const pb = pRead;
  const pinnedSize =
    pb.channelsScanned == null
      ? 'null — no span set reached this leg'
      : pb.droppedAllPinned != null
        ? `${pb.droppedAllPinned} of ${pb.nDetected} feet dropped, ${pb.partialPinned} partial`
        : `${pb.wouldDropAllPinned} of ${pb.nDetected} feet WOULD drop, ${pb.wouldPartialPinned} partial`;
  console.log(`  PPG pinned: source ${pb.pinnedSource || 'unconfirmed'} · ${pinnedSize} · ${pb.channelsScanned == null ? 'no' : pb.channelsScanned} channel(s) scanned`);
  /* ── THE SEAM CHANNEL DECIDES BEFORE THE ALIGNMENT DOES ─────────────────────────────────────────
     Owner ruling 2026-09-17: a DISCONTINUITY refuses and reduced COVERAGE annotates. A seam inside
     the stretch BOTH trains cover breaks the one offset `vpAlign` removes, so the night holds no
     single correspondence to score and a rate over it would describe two clocks. A seam outside that
     stretch touches no match, so it annotates and the run scores. The bound is the OVERLAP rather
     than either train's own span, because a match pairs beats the two trains share. */
  for (const [tag, sc] of [
    ['ECG', eRead.seams],
    ['PPG', pRead.seams]
  ]) {
    console.log(
      `  ${tag} seams: sidecar ${sc.sidecar}${sc.reason ? ` (${sc.reason})` : ''} · ` +
        (sc.nSeams == null ? 'count null — seams UNKNOWN for this stream, never a clean clock' : `${sc.nSeams} recorded, ${sc.nUnplaceable} unplaceable`)
    );
  }
  const seamValidity = validityLine(SEAM_VALIDITY);
  if (seamValidity) console.log('  seam channel: ' + seamValidity);
  const covLo = Math.max(tA[0], tB[0]),
    covHi = Math.min(tA[tA.length - 1], tB[tB.length - 1]);
  const seamsInside = [...(eRead.seams.tMs || []), ...(pRead.seams.tMs || [])].filter((t) => t > covLo && t < covHi);
  if (seamsInside.length) {
    console.log(
      `REFUSED clock-seam — ${seamsInside.length} recorded seam(s) inside the ${((covHi - covLo) / 60000).toFixed(0)} min both trains cover; ` +
        'one median offset cannot place two clocks, and the band absorbs a step it never reaches the edge of'
    );
    console.log(
      'VERDICT ' +
        JSON.stringify(
          gateVerdict({
            nA: tA.length,
            nB: tB.length,
            indelRate: null,
            meanAbsDtMs: null,
            matched: null,
            refusal: 'clock-seam: ' + seamsInside.length + ' recorded seam(s) inside the stretch both trains cover',
            commit: gitShort(),
            seams: { ECG: eRead.seams.sidecar, PPG: pRead.seams.sidecar },
            pair: { ecg: ecgF[0], ppg: ppgF[0], ecgEligible: ecgF.length, ppgEligible: ppgF.length }
          })
        )
    );
    process.exit(1);
  }
  /* Shrike 873 S3: EVERY PATH PUBLISHES ITS OBJECT. The anchor and the plane refusals exited 1 with
     no object, although the header at gateVerdict says both become machine-readable. */
  const seams = { ECG: eRead.seams.sidecar, PPG: pRead.seams.sidecar };
  const pair = { ecg: ecgF[0], ppg: ppgF[0], ecgEligible: ecgF.length, ppgEligible: ppgF.length };
  const refuse = (refusal, extra = {}) => {
    console.log('VERDICT ' + JSON.stringify(gateVerdict({ nA: tA.length, nB: tB.length, indelRate: null, meanAbsDtMs: null, matched: null, refusal, commit: gitShort(), seams, pair, ...extra })));
    process.exit(1);
  };
  const an = nccAnchor(rrA, rrB, 400);
  console.log(`anchor: ${an.ok ? `lag ${an.lag} beats, ncc ${an.ncc.toFixed(4)}, margin ${an.margin.toFixed(4)}` : 'REFUSED — ' + an.reason}`);
  const anRef = anchorRefusal(an);
  if (anRef) refuse(anRef);

  /* THE MOD-RR PLANE IS AN INTEGER AMBIGUITY, RESOLVED THE §4 WAY — sweep the candidates, score each,
     and the margin between best and second-best is the ratio test. On a phone capture there is no
     shared clock ([[wearable-clocks-diverge]]): the absolute inter-train offset is unknowable, only
     its value mod one RR ([[beat-trains-align-only-mod-rr]]). A nearest-neighbour offset therefore
     lands on SOME plane — measured on 2026-07-12 it chose 44.6 ms where the physiological transit is
     ~400+, i.e. it paired each R-peak with the PREVIOUS cycle's foot; on that plane the residual
     absorbs HRV-scale variance and the audit manufactures indels. The VP distance itself is the
     principled per-plane cost: run the alignment once per candidate plane (base + k·medianRR), take
     the minimum, and report the margin so an ambiguous night REFUSES rather than picking silently. */
  const medRR = [...rrA].sort((x, y) => x - y)[rrA.length >> 1];
  const probe = vpAlign(tA, tB, { q, band, lag: an.lag });
  const baseOff = probe.ok ? probe.offsetMs : Number.isFinite(probe.offsetMs) ? probe.offsetMs : 0;
  const planes = [];
  for (let k = -2; k <= 2; k++) {
    const r = vpAlign(tA, tB, { q, band, lag: an.lag, offsetMs: baseOff + k * medRR, maxResidualMs });
    planes.push({ k, off: baseOff + k * medRR, r });
    console.log(
      `  plane k=${String(k).padStart(2)}  offset ${(baseOff + k * medRR).toFixed(1).padStart(9)} ms  ` +
        (r.ok ? `VP ${r.distance.toFixed(0).padStart(7)}  indels ${r.deletionsA + r.insertionsB}  mean|Δt| ${r.meanAbsDtMs.toFixed(0)} ms` : `REFUSED ${r.reason}`)
    );
  }
  const pick = pickPlane(planes);
  if (pick.scored === 0) {
    const p0 = planes[2].r;
    console.log(`ALL PLANES REFUSED` + (p0.kMin != null ? `  [k ${p0.kMin}..${p0.kMax} of 0..${2 * p0.band}, first contact i=${p0.firstContactI}]` : ''));
  }
  if (pick.refusal) refuse(pick.refusal, { anchorMargin: an.margin, planeMargin: pick.margin });
  const bestP = pick.best,
    marginP = pick.margin;
  console.log(`plane picked: k=${bestP.k} (margin over next: ${marginP == null ? 'none, others refused' : `${(100 * marginP).toFixed(1)} %`})`);
  const r = bestP.r;
  console.log(`beats  ECG ${r.nA}  PPG ${r.nB}   offset ${r.offsetMs.toFixed(1)} ms`);
  console.log(`matched ${r.matched}   deletions(ECG-only) ${r.deletionsA}   insertions(PPG-only) ${r.insertionsB}   indel rate ${(100 * r.indelRate).toFixed(2)} %`);
  console.log(
    `residual |Δt|: mean ${r.meanAbsDtMs.toFixed(1)} ms   max ${r.maxAbsDtMs.toFixed(1)} ms   bar ${r.residualBarMs.toFixed(1)} ms` +
      `${Number.isFinite(maxResidualMs) ? ' (stated)' : " (the cost model's 2/q)"}   VP distance ${r.distance.toFixed(1)}`
  );
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
  /* Shrike 873 S3: the measurement path publishes its object too. No cited band exists, so the
     status is UNKNOWN by the header's own rule, and that is this tool's expected measurement state:
     it exits 0 on it. A refusal above exits 1, and a FAIL under a cited band exits 1. */
  const v = gateVerdict({
    nA: r.nA,
    nB: r.nB,
    indelRate: r.indelRate,
    meanAbsDtMs: r.meanAbsDtMs,
    maxAbsDtMs: r.maxAbsDtMs,
    residualBarMs: r.residualBarMs,
    matched: r.matched,
    commit: gitShort(),
    seams,
    anchorMargin: an.margin,
    planeMargin: marginP,
    pair
  });
  console.log('VERDICT ' + JSON.stringify(v));
  process.exit(exitFor(v.status, { tolerate: ['UNKNOWN'] }));
}

if (isCliEntry(import.meta.url)) main();
