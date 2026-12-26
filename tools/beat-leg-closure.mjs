#!/usr/bin/env node
/*
 * tools/beat-leg-closure.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THREE-SOURCE DRIFT CLOSURE for H10 ↔ Verity ↔ capture host (WEARABLE-DRIFT-DIRECT §7.3/§7.4).
 *
 * Legs A and B are each device against the box host, measured from the two columns every Polar file
 * carries (`tools/dual-clock-rate.mjs`). Their difference PREDICTS the device↔device rate. Leg C
 * measures that rate INDEPENDENTLY, from beat times on each device's own `sensor timestamp [ns]` axis
 * — never the host column. That independence is the whole point: derived from the host, leg C would be
 * the difference of two host-referenced series and could not fail.
 *
 * ⚠ TWO SIGN CONVENTIONS, BOTH ESTABLISHED BY PLANTED TRUTH, BOTH INITIALLY ASSUMED WRONG:
 *   1. `dual-clock-rate` reports `(slope − 1)` where `slope = host ms per device ms`, so its ppm is
 *      NEGATIVE when the device runs FAST. Planted a device fast by +20 ppm → it reports −19.5.
 *      Assuming the opposite inverts the prediction and turns a closing triple into an 18 ppm failure.
 *   2. `legC` returns d(t_V − t_H)/dt, i.e. (V_rate − H_rate). Planted −20 ppm → returns −20.0.
 * Neither is documented in prose. Re-derive them by planting, never by reading the sign off an example.
 *
 * ⚠ THE MATCHER MUST TRACK, NOT BAND-FILTER. A fixed acceptance window silently adopts the adjacent
 * beat once accumulated drift pushes the true lag out of it, which INVERTS the measured trend: planted
 * −20 ppm read +17.9. Tracking the pairing from a seeded reference recovers −40…+40 ppm to 0.0 ppm
 * under realistic HRV (CV 0.0522), 2 % dropouts per side and ±20 ms PAT jitter. Safe here because the
 * block-to-block lag change is ~12 ms against an RR of ~1000 — contrast JOINT-UNWRAP-ATTEMPT, where the
 * per-block offsets were themselves imprecise to a large fraction of an RR and no unwrap could work.
 *
 * ∅ THE WINDOW IS AROUND THE TRACKED REFERENCE, NOT AROUND A FIXED LAG — the two are not the same
 * thing, and the warning above is about the fixed kind. The nearest candidate used to be taken
 * unconditionally, so an H10 beat whose Verity partner was absent took the neighbouring beat's lag
 * and read as a genuine pair (report 495). A partner must now sit within BL_MATCH_TOL_S of the lag
 * the previous block tracked to, which no accumulated drift can walk out of. The planted
 * −40…+40 ppm are still recovered to 0.0 ppm, and the matched set is now COUNTED and published:
 * `matchedBeats`, `unmatchedBeats`, `blocksFormed` and `blocksUsed` ride the record, so the printed
 * ppm never stands over a population nobody counted.
 *
 * Usage: node tools/beat-leg-closure.mjs --h10 <ECG.txt> --verity <PPG.txt> [--pred <ppm>] [--max-bound <ppm>]
 *        node tools/beat-leg-closure.mjs --selftest
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dissentStampLine, dissentStampOf, refpickOf } from './consensus-dissent-core.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/**
 * Leg C — relative rate of two beat trains, each on its OWN clock. Pure; exported for the gate.
 * @returns {{ok:true,ppm:number,blocks:number,pts:Array}|{ok:false,reason:string}}
 */
/* ── BL_MAX_BOUND_PPM — a CONTRACT constant, like CK_AXIS_MAX_PPM ───────────────────────────────
   The widest rate bound leg C may still report as a usable number. Above it the tool REFUSES.

   ⚠️ It is NOT derived from the night under test, deliberately. A usefulness threshold computed from
   the measurement selects on the measurement — the anti-selection trap. It is set from the two
   independently measured anchors this corpus provides:

     host-leg reproducibility floor   ~0.3–0.4 ppm   (host legs reproduce this well across fragments)
     leg-C failure scale              ~40 ppm        (two fragments of 2026-08-13 disagreed by this)

   Geometric mean √(0.35 × 40) ≈ 3.7 → **4 ppm**. A geometric mean because the two anchors are two
   orders of magnitude apart and the midpoint should be scale-free, not arithmetic.

   ⚠️ PROVISIONAL until a second corpus anchors it. One night set the upper anchor; a second may move
   it. Overridable with --max-bound for exactly that reason. */
export const BL_MAX_BOUND_PPM = 4;

/* THE SAME-BEAT WINDOW. `lagAt` used to take the nearest of three candidates unconditionally, so an
   H10 beat whose Verity partner is absent (a one-sided dropout) contributed a lag drawn from the
   NEIGHBOURING beat, and read exactly like a genuine pair (report 495, shape 1). A partner must now
   sit within this window of the tracked reference. 0.15 s is under half the shortest plausible RR
   (0.33 s at 180 bpm), so a neighbour cannot enter it, and far wider than beat-to-beat pulse-transit
   jitter, so no genuine pair leaves. */
export const BL_MATCH_TOL_S = 0.15;

/* A block whose H10 beats mostly found no partner is not a block this leg measured. */
export const BL_MIN_MATCH_SHARE = 0.5;

export function legC(H, V, opts = {}) {
  const BLOCK = opts.block || 600;
  if (!H || !V || H.length < 100 || V.length < 100) return { ok: false, reason: 'too few beats' };
  const t0 = Math.max(H[0], V[0]),
    t1 = Math.min(H[H.length - 1], V[V.length - 1]);
  const blocks = [];
  for (let bs = t0; bs + BLOCK <= t1; bs += BLOCK) {
    const hb = [],
      vb = [];
    for (const t of H) if (t >= bs && t < bs + BLOCK) hb.push(t);
    for (const t of V) if (t >= bs - 3 && t < bs + BLOCK + 3) vb.push(t);
    if (hb.length < 200 || vb.length < 200) continue;
    blocks.push({ mid: (bs - t0) / 60, hb, vb });
  }
  if (blocks.length < 4) return { ok: false, reason: 'blocks formed ' + blocks.length + ' < 4' };

  /* Nearest Verity beat to (t + ref) — the search FOLLOWS the reference instead of sitting in a fixed
     window, which is what stops it walking to the adjacent beat as drift accumulates. */
  const TOL = opts.matchTolS != null ? opts.matchTolS : BL_MATCH_TOL_S;
  const lagAt = (blk, ref) => {
    const out = [];
    let unmatched = 0;
    for (const t of blk.hb) {
      const want = t + ref;
      let lo = 0,
        hi = blk.vb.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (blk.vb[m] < want) lo = m + 1;
        else hi = m;
      }
      let best = null;
      for (const j of [lo - 1, lo, lo + 1]) {
        if (j < 0 || j >= blk.vb.length) continue;
        const d = blk.vb[j] - t;
        if (best === null || Math.abs(d - ref) < Math.abs(best - ref)) best = d;
      }
      /* ∅ A PARTNER OUTSIDE THE WINDOW IS AN ABSENT PARTNER, not a lag. */
      if (best !== null && Math.abs(best - ref) <= TOL) out.push(best);
      else unmatched++;
    }
    out.sort((a, b) => a - b);
    return { lag: out.length ? out[out.length >> 1] : null, matched: out.length, unmatched };
  };

  /* Seed from block 0 — the ONLY place a whole-RR wrap is chosen, made where drift has not accumulated. */
  const rr = 60 / (opts.hrGuess || 60);
  let seed = null,
    bestSpread = Infinity;
  for (let k = -2; k <= 2; k++) {
    for (let base = -0.5; base <= 1.0; base += 0.05) {
      const ref = base + k * rr;
      const l = lagAt(blocks[0], ref).lag;
      if (l === null) continue;
      if (Math.abs(l - ref) < bestSpread) {
        bestSpread = Math.abs(l - ref);
        seed = l;
      }
    }
  }
  if (seed === null) return { ok: false, reason: 'no seed' };

  const pts = [];
  let ref = seed;
  let matchedBeats = 0;
  let unmatchedBeats = 0;
  let blocksUnderShare = 0;
  for (const blk of blocks) {
    const m = lagAt(blk, ref);
    /* THE MATCHED SET IS THE POPULATION OF THE PPM (report 495, shape 1): it is counted here and
       published, so the printed figure never stands over a population nobody counted. */
    if (m.lag === null) {
      unmatchedBeats += m.unmatched;
      continue;
    }
    if (m.matched < BL_MIN_MATCH_SHARE * blk.hb.length) {
      blocksUnderShare++;
      unmatchedBeats += m.unmatched;
      continue;
    }
    matchedBeats += m.matched;
    unmatchedBeats += m.unmatched;
    pts.push([blk.mid, m.lag]);
    ref = m.lag; // TRACK — this is the fix
  }
  const sl = [];
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (pts[j][0] - pts[i][0] > 60) sl.push((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]));
  if (!sl.length) return { ok: false, reason: 'no slope pairs ≥60 min apart' };
  sl.sort((a, b) => a - b);
  const ppm = (sl[sl.length >> 1] / 60) * 1e6;

  /* ── SNR GATE — leg C must refuse when it is reporting its own noise ────────────────────────
     CLOCK-LEG-SIGN-CONTRADICTION §8/§9: this tool printed a bare ppm, and on the 2026-08-13 night
     that number was not a clock measurement. The clock difference to resolve was ~102 ms while the
     observable wandered ~450 ms across the night, so the fitted slope reported the WANDER. Two
     fragments of one night then disagreed by 40 ppm while a quiet night (2026-07-20, 7 ms scatter)
     agreed with its prediction to 0.27σ on identical code.

     ⚠️ The uncertainty below is a LOWER BOUND and must not be quoted as the error bar. §8 is explicit
     that the wander is not AR(1) noise, so no fixed-order autocorrelation correction recovers the true
     interval — the pairwise-slope spread understates it whenever wander is present, which is exactly
     when it matters. It is published so a caller can see the figure is unstable, not so a caller can
     build a confidence interval out of it.

     Thresholds are computed from the night at hand. Nothing here is carried over from the diagnosis
     night: signal comes from this fit's own rate and span, wander from this series' own excursion. */
  const span = pts[pts.length - 1][0] - pts[0][0]; // minutes
  const lags = pts.map((p) => p[1]); // seconds
  const signalMs = Math.abs(ppm) * 1e-6 * span * 60 * 1000; // what the rate claims to resolve
  const wanderMs = (Math.max(...lags) - Math.min(...lags)) * 1000;

  // residual excursion after removing the fitted line — the part the slope cannot explain
  const fitT0 = pts[0][0],
    fitL0 = pts[0][1],
    fitSlope = ppm * 1e-6 * 60;
  const resid = pts.map(([t, l]) => (l - (fitL0 + fitSlope * (t - fitT0))) * 1000);
  const residualMs = Math.max(...resid) - Math.min(...resid);

  // LOWER-BOUND uncertainty: spread of the pairwise slopes this median was taken over
  const mid = sl[sl.length >> 1];
  const dev = sl.map((x) => Math.abs(x - mid)).sort((a, b) => a - b);
  const ppmUncertainty = (dev[dev.length >> 1] / 60) * 1e6 * 1.4826; // dispersion of the pairwise slopes
  /* ⚠️ THE COMPARISON IS AGAINST THE *RESIDUAL* EXCURSION, NOT THE RAW ONE — and getting this wrong
     is the obvious first cut. Raw peak-to-peak wander CONTAINS the signal: a clock that genuinely
     drifts 1320 ms produces a lag series spanning at least 1320 ms, so `rawWander > signal` is very
     nearly always true and the gate refuses clean nights. Caught by the known-answer selftest, which
     rejected planted -40/+20/+40 ppm that the estimator recovers to 0.0 ppm.
     What the fit cannot explain is the residual about the fitted line, and that is the noise the
     signal must beat. `wanderMs` is still reported because §8 quotes it (450 ms on 2026-08-13) and a
     reader comparing against the brief needs the same number. */
  const snr = residualMs > 0 ? signalMs / residualMs : Number.POSITIVE_INFINITY;

  /* THE GATE IS THE BOUND WIDTH, NOT THE SIGNAL/NOISE RATIO. The ratio form degenerates at a true
     rate of zero: signal is |rate| x span, so at 0 ppm ANY noise exceeds it and the tool would refuse
     a night on which the clocks genuinely agree — fabricating ignorance where a real answer exists
     (4 ms residual over 330 min IS 0 +/- 0.2 ppm). What §9 objects to is an unreported tens-of-ppm
     error reaching a gate, and the bound width states that objection directly.
     boundPpm is the rate half-width the unexplained excursion implies over this span. */
  const boundPpm = span > 0 ? (residualMs / (span * 60)) * 1000 : Number.POSITIVE_INFINITY;
  const maxBound = Number.isFinite(opts.maxBoundPpm) ? opts.maxBoundPpm : BL_MAX_BOUND_PPM;

  if (boundPpm > maxBound) {
    /* No `ppm` on this path, deliberately. A caller must not be able to reach a number here: a
       bare-ppm fallback is what let an unstable quantity become a gate input in the first place. */
    return {
      ok: false,
      reason:
        'rate bound +/-' +
        boundPpm.toFixed(1) +
        ' ppm exceeds BL_MAX_BOUND_PPM ' +
        maxBound +
        ' — unexplained excursion ' +
        residualMs.toFixed(0) +
        ' ms over ' +
        span.toFixed(0) +
        ' min (raw wander ' +
        wanderMs.toFixed(0) +
        ' ms, signal ' +
        signalMs.toFixed(0) +
        ' ms, SNR ' +
        snr.toFixed(2) +
        '); the slope would report the wander, not the clock',
      boundPpm,
      maxBoundPpm: maxBound,
      wanderMs,
      signalMs,
      residualMs,
      snr,
      blocks: pts.length,
      blocksFormed: blocks.length,
      blocksUsed: pts.length,
      blocksUnderMatchShare: blocksUnderShare,
      matchedBeats,
      unmatchedBeats,
      matchTolS: TOL,
      spanMin: span,
      seed,
      pts
    };
  }
  return {
    ok: true,
    ppm,
    boundPpm,
    maxBoundPpm: maxBound,
    slopeSpreadPpm: ppmUncertainty,
    wanderMs,
    signalMs,
    residualMs,
    snr,
    spanMin: span,
    blocks: pts.length,
    blocksFormed: blocks.length,
    blocksUsed: pts.length,
    blocksUnderMatchShare: blocksUnderShare,
    matchedBeats,
    unmatchedBeats,
    matchTolS: TOL,
    seed,
    pts
  };
}

/* THE TWO CLI FIGURES, READ IN ONE PLACE. `Number(raw)` passed NaN into the comparison and into
   the record, where `JSON.stringify` wrote it as `null` — a malformed input then read as an absent
   one (report 495, shape 3 and extra 2). Exported so a leg pins this reader, not the call site. */
export function ppmArg(raw, { name, positive = false, use }) {
  if (raw == null) return { value: null, reason: null };
  const v = Number(raw);
  if (!Number.isFinite(v) || (positive && !(v > 0))) return { value: null, reason: `${name} ${raw} is not a ${positive ? 'positive' : 'finite'} ppm figure, so ${use}` };
  return { value: v, reason: null };
}

/* ── THE VERDICT ─ the bar is the BOUND, and FAIL is reachable from nothing ─────────────────────────
   The pre-stated bar this tool already applies is BL_MAX_BOUND_PPM (a contract constant, NOT derived
   from the night under test): `legC` refuses to return a ppm at all when the rate half-width the
   unexplained excursion implies is wider than that. So the criterion is `boundPpm <= maxBound`, and
   PASS carries `ppm` and `boundPpm` TOGETHER — the tool's own rule is never to quote one without the
   other. `--pred` prints a closure residual and declares nothing, so this tool asserts no verdict
   about whether the legs agree: FAIL is reachable from nothing, and criterion.name says so — a reader
   reads "beat-leg-closure: FAIL" as "the clocks disagree", which it never says.

   THE REFUSALS SPLIT BY WHAT THEY MEAN, not by exit code:
     too few beats · blocks < 4 · no slope pairs >= 60 min · bound above max  -> UNDERPOWERED
       (the criterion would bind; this night cannot resolve it — the bound case is a measurement that
        exists but is too imprecise to quote, which is under-powered, not failed)
     no seed                                                          -> UNKNOWN
       (the block alignment could not establish the comparison at all)
     beat extraction failed                                           -> NOT_RUN

   POPULATION UNIT = the night-pair: the tool decides ONE thing per H10+Verity pair. The bound
   refusal DOES carry the blocks and beats it formed (Shrike 890 S3), and `refusalCensus` publishes
   them in `result`, so the figure that refuses the night stands over a population a reader can see.
   The other refusals formed no census, and their `result` stays null. A blocks-unit equality is
   still not the population unit. eligible 1, checked 1 on PASS / 0 on any refusal; blocks and beat counts
   ride in `result`. Thin, and stated rather than dressed up. */
/** The block and beat census a refusal formed, or null when it formed none. ∅ A field the refusal
    did not carry stays out, never 0. */
export function refusalCensus(r) {
  if (!r || !Number.isFinite(r.blocksFormed)) return null;
  const keep = ['blocksFormed', 'blocksUsed', 'blocksUnderMatchShare', 'matchedBeats', 'unmatchedBeats', 'spanMin', 'residualMs', 'boundPpm', 'matchTolS'];
  const out = {};
  for (const k of keep) if (Number.isFinite(r[k])) out[k] = r[k];
  return out;
}

export function blcVerdict({ h10Beats: hb, verityBeats: vb, r, pred, validity = null, at, commit, commitReason }) {
  const maxBound = r && Number.isFinite(r.maxBoundPpm) ? r.maxBoundPpm : BL_MAX_BOUND_PPM;
  const base = {
    tool: 'tools/beat-leg-closure.mjs',
    gate: 'beat-leg-closure',
    scope: 'internal',
    criterion: {
      name: 'leg C (V−H, device axes) is reportable: the rate half-width implied by the unexplained excursion is <= BL_MAX_BOUND_PPM (a contract constant, not derived from the night). PASS carries ppm AND boundPpm together, never one without the other. FAIL is reachable from nothing — --pred prints a closure residual and declares no agreement verdict; a bound too wide to quote is UNDERPOWERED, not failed',
      direction: 'lte',
      threshold: maxBound,
      unit: 'ppm'
    },
    evidence: ['tools/beat-leg-closure.mjs'],
    at,
    commit,
    commitReason
  };
  if (!hb || !vb)
    return makeVerdict({
      ...base,
      status: 'NOT_RUN',
      population: { eligible: 1, checked: 0, excluded: 1 },
      result: null,
      reason: 'beat extraction failed on ' + (!hb && !vb ? 'both files' : !hb ? 'the H10 ECG' : 'the Verity PPG') + ' — nothing was measured'
    });
  if (!r || !r.ok) {
    const reason = (r && r.reason) || 'refused';
    const status = /no seed/.test(reason) ? 'UNKNOWN' : 'UNDERPOWERED';
    const detail = /too few beats/.test(reason) ? ` (H10 ${hb} beats, Verity ${vb} beats; minimum 100 each)` : '';
    const census = refusalCensus(r);
    return makeVerdict({
      ...base,
      status,
      population: { eligible: 1, checked: 0, excluded: 1 },
      result: census ? { refusalCensus: census, h10Beats: hb, verityBeats: vb } : null,
      reason:
        'leg C REFUSED: ' + reason + detail + (status === 'UNDERPOWERED' ? ' — the criterion would bind; this night cannot resolve it' : ' — the block alignment could not establish the comparison')
    });
  }
  const result = {
    ppm: r.ppm,
    boundPpm: r.boundPpm,
    maxBoundPpm: maxBound,
    slopeSpreadPpm: r.slopeSpreadPpm,
    blocks: r.blocks,
    blocksFormed: r.blocksFormed,
    blocksUsed: r.blocksUsed,
    blocksUnderMatchShare: r.blocksUnderMatchShare,
    /* THE POPULATION OF THE PPM, published beside it: the matched H10 beats, and the ones whose
       Verity partner was absent (report 495, shape 1). */
    matchedBeats: r.matchedBeats,
    unmatchedBeats: r.unmatchedBeats,
    matchTolS: r.matchTolS,
    h10Beats: hb,
    verityBeats: vb,
    residualMs: r.residualMs,
    wanderMs: r.wanderMs,
    signalMs: r.signalMs,
    snr: r.snr,
    spanMin: r.spanMin,
    predictedPpm: pred == null ? null : pred,
    closureResidualPpm: pred == null ? null : r.ppm - pred,
    /* THE SIDECAR TALLY WENT TO STDERR ONLY (report 495, extra 3), so the record a consumer keeps
       said nothing about validity coverage. `null` when no sidecar was read — never an empty
       string, which reads as a tally that found nothing wrong. */
    sidecarValidity: validity || null
  };
  return makeVerdict({ ...base, status: 'PASS', population: { eligible: 1, checked: 1, excluded: 0 }, result });
}

function realm() {
  const DB = require(join(ROOT, 'tools', 'build-core.js'));
  const noop = () => {};
  const ctx = { console: { log: noop, warn: noop, error: noop }, setTimeout, clearTimeout };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ['kernel-constants.js', 'clock.js', 'dex-export.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js']) vm.runInContext(DB.classicify(fs.readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

/* §∅: the `_PPGRUNS.txt` sidecar beside the Verity stream carries the blanking the samples cannot
   state. An absent one is validity UNKNOWN for that stream, never a clean stream, so the tally prints
   on stderr — stdout here carries the verdict object alone. The sidecar adds span metadata and drops
   no sample, so leg C's row-index identity (`rec.ch[0].length === dev.length`, below) is untouched. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

export function h10Beats(path, ctx) {
  const L = fs.readFileSync(path, 'utf8').split('\n');
  const ns = [],
    uv = [];
  for (let i = 1; i < L.length; i++) {
    const p = L[i].split(';');
    if (p.length < 4) continue;
    const t = Number(p[1]),
      v = Number(p[3]);
    if (Number.isFinite(t) && Number.isFinite(v)) {
      ns.push(t);
      uv.push(v);
    }
  }
  if (ns.length < 1000) return null;
  const f = (ns.length - 1) / ((ns[ns.length - 1] - ns[0]) / 1e9);
  const i16 = Int16Array.from(uv.map((v) => Math.max(-32768, Math.min(32767, Math.round(v)))));
  const pk = ctx.ECGDSP.detectPeaks(i16, ctx.ECGDSP.bandpass(i16, f), f);
  const idx = pk && pk.peaks ? pk.peaks : pk;
  if (!idx || !idx.length) return null;
  return stampsAt(idx, ns, 1e9, 'H10 R-peak');
}

/* ∅ AN INDEX OFF THE END OF THE SAMPLE AXIS IS NOT THE LAST SAMPLE (report 495, extra 4). Both
   extractors clamped an out-of-range detected peak to the final stamp, which manufactures a beat at
   a time nothing was detected at — and a clamped run of them collapses onto one instant. The index
   is dropped instead, and the count of dropped indices is named on stderr. */
export function stampsAt(idx, axis, scale, what) {
  const out = [];
  let dropped = 0;
  for (const i of idx) {
    const k = Math.round(i);
    if (!Number.isFinite(k) || k < 0 || k >= axis.length) {
      dropped++;
      continue;
    }
    out.push(axis[k] / scale);
  }
  if (dropped > 0) console.error(`  ⚠ ${dropped} ${what} index/indices fell outside the sample axis and were dropped, never clamped to the last stamp`);
  return out.length ? out : null;
}

/* `polOut` is LAST and OPTIONAL, because `tools/tch-third-corner.mjs` imports this function and
   consumes the array directly — a richer return would have moved a caller this leg does not own
   (CLAUDE.md §🧪). A caller that passes an object gets the dissent stamp written into it; one that
   does not is unchanged. */
export function verityBeats(path, ctx, polOut) {
  const raw = fs.readFileSync(path, 'utf8');
  const L = raw.split('\n');
  const dev = [];
  for (let i = 1; i < L.length; i++) {
    const p = L[i].split(';');
    if (p.length > 2) {
      const t = Number(p[1]);
      if (Number.isFinite(t)) dev.push(t / 1e9);
    }
  }
  const runsText = runsOf(path, 'PPG');
  const rec = runsText ? ctx.PPGDSP.parsePPG(raw, { runsText }) : ctx.PPGDSP.parsePPG(raw);
  if (!rec || !rec.ch || !rec.ch.length) return null;
  /* The device axis is read from the COLUMN, not from rec.relSec — relSec is host-disciplined via
     hostAxis, and using it would make leg C the difference of two host-referenced series. Verified:
     the parser neither resamples nor gap-fills here, so peak index i is raw row i. */
  if (rec.ch[0].length !== dev.length) return null;
  const per = rec.ch.map((c) => ctx.PPGDSP.detectChannel(c, rec.fs));
  /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
     (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
     first would ratify a reference chosen under the polarity the device-wide majority overrules.
     The call is a no-op on a unanimous set and on a 1-1 split, so no undissenting night moves. */
  /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS STREAM MOVED, and the signs are read BEFORE the pass:
     after it the dissenter carries the majority sign and every stream reads unanimous (row
     2026-11-04-pat-figures-were-published-under-the-overruled-polarity). */
  const vote = ctx.PPGDSP.polarityVote(per, rec.fs);
  const signsBefore = vote.signs;
  const corrected = ctx.PPGDSP.applyConsensusPolarity(per, (i, sgn) => ctx.PPGDSP.detectChannel(rec.ch[i], rec.fs, sgn), rec.fs);
  if (polOut) Object.assign(polOut, dissentStampOf(signsBefore, corrected, vote.maj), { signs: signsBefore });
  /* The reference pick, NAMED at the site so the census reads a declaration rather than a loop
     shape, and a tie stops hiding: `consensus-dissent-core.mjs#refpickOf`. Same pick. */
  const ri = refpickOf(per, 'peak-argmax').idx;
  /* @polarity-decision applies
     Leg C’s device-axis beat times now come from the whole channel set. */
  const cons = ctx.PPGDSP.consensusBeats(per, ri, rec.fs);
  const idx = cons && (cons.feet && cons.feet.length ? cons.feet : cons.peaks);
  if (!idx || !idx.length) return null;
  return stampsAt(idx, dev, 1, 'Verity beat');
}

function selftest() {
  let s = 12345;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const norm = () => {
    let u = 0,
      v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  let pass = 0,
    fail = 0;
  console.log('leg-C known-answer — realistic HRV (CV 0.0522), 2 % dropouts/side, ±20 ms PAT jitter\n');
  console.log('  planted   reported     err');
  for (const P of [-40e-6, -20e-6, -8e-6, 0, 8e-6, 20e-6, 40e-6]) {
    const H = [],
      V = [];
    let t = 0;
    while (t < 563 * 60) {
      t += Math.max(0.4, 1.0 * (1 + 0.0522 * norm()));
      if (rnd() > 0.02) H.push(t);
      if (rnd() > 0.02) V.push((t + 0.25 + 0.02 * norm()) * (1 + P));
    }
    const r = legC(H, V, { hrGuess: 60 });
    const truth = P * 1e6;
    const err = r.ok ? r.ppm - truth : NaN;
    const ok = r.ok && Math.abs(err) < 1.0;
    ok ? pass++ : fail++;
    console.log(`  ${truth.toFixed(1).padStart(7)}   ${(r.ok ? r.ppm.toFixed(1) : r.reason).padStart(8)}   ${(r.ok ? err.toFixed(1) : '—').padStart(5)}  ${ok ? '✓' : '✗'}`);
  }

  /* ── THE REFUSAL MUST BE SHOWN TO FIRE ──────────────────────────────────────────────────────
     A gate that never triggers is indistinguishable from no gate, and the clean cases above all
     PASS the bound — so on their evidence alone the refusal could be dead code. Plant the failure
     the brief describes: a real 6 ppm rate buried under a slow offset wander of the 2026-08-13
     scale (~450 ms peak-to-peak), which is what makes the fitted slope report the wander.
     Also assert the SHAPE: no `ppm` may appear on a refusal, or a caller could reach a number. */
  console.log('\n  refusal control — 6 ppm under ~450 ms of slow wander (the 2026-08-13 shape)');
  {
    const H = [],
      V = [];
    let t = 0;
    const P = 6.3e-6;
    while (t < 285 * 60) {
      t += Math.max(0.4, 1.0 * (1 + 0.0522 * norm()));
      if (rnd() > 0.02) H.push(t);
      // slow, non-white excursion: half a sine across the night, +/-225 ms
      const wander = 0.225 * Math.sin((Math.PI * t) / (285 * 60));
      if (rnd() > 0.02) V.push((t + 0.25 + wander + 0.02 * norm()) * (1 + P));
    }
    const r = legC(H, V, { hrGuess: 60 });
    const refused = r.ok === false;
    const noPpm = !('ppm' in r);
    const hasBound = typeof r.boundPpm === 'number';
    const good = refused && noPpm && hasBound;
    good ? pass++ : fail++;
    console.log(
      '  ' + (refused ? 'REFUSED' : 'reported ' + r.ppm.toFixed(1) + ' ppm') + '   no-ppm-field=' + noPpm + '  boundPpm=' + (hasBound ? r.boundPpm.toFixed(1) : 'MISSING') + '  ' + (good ? '✓' : '✗')
    );
    if (refused) console.log('    reason: ' + r.reason);
  }

  /* ── the verdict ──────────────────────────────────────────────────────────── */
  const VAT = { at: '2026-09-22T00:00:00Z', commit: null, commitReason: 'selftest' };
  const okR = { ok: true, ppm: -20.3, boundPpm: 1.9, maxBoundPpm: BL_MAX_BOUND_PPM, slopeSpreadPpm: 0.8, blocks: 9, residualMs: 42, wanderMs: 310, signalMs: 8, snr: 38, spanMin: 373 };
  const vPass = blcVerdict({ h10Beats: 21000, verityBeats: 20800, r: okR, pred: -20.1, ...VAT });
  const vWide = blcVerdict({
    h10Beats: 21000,
    verityBeats: 20800,
    r: { ok: false, reason: 'rate bound +/-6.2 ppm exceeds BL_MAX_BOUND_PPM 4 — unexplained excursion 450 ms over 120 min' },
    pred: null,
    ...VAT
  });
  /* Shrike 890 S3: the bound refusal publishes the census it formed. */
  const vWideC = blcVerdict({
    h10Beats: 21000,
    verityBeats: 20800,
    r: { ok: false, reason: 'rate bound +/-6.2 ppm exceeds BL_MAX_BOUND_PPM 4', blocksFormed: 12, blocksUsed: 9, matchedBeats: 18000, unmatchedBeats: 400, spanMin: 120, residualMs: 450 },
    pred: null,
    ...VAT
  });
  const vFew = blcVerdict({ h10Beats: 80, verityBeats: 90, r: { ok: false, reason: 'too few beats' }, pred: null, ...VAT });
  const vSeed = blcVerdict({ h10Beats: 21000, verityBeats: 20800, r: { ok: false, reason: 'no seed' }, pred: null, ...VAT });
  const vNR = blcVerdict({ h10Beats: 0, verityBeats: 20800, r: null, pred: null, ...VAT });
  const vk = (c, m) => {
    c ? pass++ : fail++;
    console.log(`  ${c ? 'ok  ' : 'FAIL'} ${m}`);
  };
  vk(vPass.status === 'PASS' && vPass.result.ppm === -20.3 && vPass.result.boundPpm === 1.9, 'verdict: inside the bound is PASS with ppm AND boundPpm together');
  vk(Math.abs(vPass.result.closureResidualPpm - -0.2) < 1e-9, 'verdict: --pred yields a closure RESIDUAL in result, not a verdict');
  vk(
    vPass.criterion.threshold === BL_MAX_BOUND_PPM && vPass.criterion.direction === 'lte' && vPass.criterion.unit === 'ppm',
    "verdict: the criterion IS BL_MAX_BOUND_PPM — the tool's own contract constant, not a new bar"
  );
  vk(
    vWide.status === 'UNDERPOWERED' && vWide.result === null && /exceeds BL_MAX_BOUND_PPM/.test(vWide.reason),
    'verdict: a bound above max is UNDERPOWERED with no ppm — too imprecise to quote, not failed'
  );
  vk(vFew.status === 'UNDERPOWERED', 'verdict: too few beats is UNDERPOWERED');
  vk(vSeed.status === 'UNKNOWN', 'verdict: no seed is UNKNOWN — the comparison could not be established');
  vk(vNR.status === 'NOT_RUN' && /H10 ECG/.test(vNR.reason), 'verdict: extraction failure is NOT_RUN naming the file');
  vk(/FAIL is reachable from nothing/.test(vPass.criterion.name), 'verdict: FAIL-unreachable is stated IN the object');
  vk(
    vWideC.status === 'UNDERPOWERED' &&
      vWideC.result &&
      vWideC.result.refusalCensus.blocksFormed === 12 &&
      vWideC.result.refusalCensus.matchedBeats === 18000 &&
      vWideC.result.refusalCensus.unmatchedBeats === 400,
    '890 S3 · the bound refusal publishes the blocks and beats it formed'
  );
  vk(
    refusalCensus({ ok: false, reason: 'no seed' }) === null && refusalCensus({ blocksFormed: 3 }).matchedBeats === undefined,
    '890 S3 · a refusal with no census gives null, and an absent count stays out'
  );
  for (const v of [vPass, vWide, vWideC, vFew, vSeed, vNR]) vk(v.population.eligible === v.population.checked + v.population.excluded, `verdict: ${v.status} population is an equality`);

  /* ── ∅ THE MATCHED SET, THE ARGUMENTS AND THE CLAMP (report 495) ───────────────────────────── */
  {
    /* A ONE-SIDED DROPOUT: every fourth Verity beat is absent. The ppm must still be recovered,
       and the beats with no partner must be counted rather than given a neighbour's lag. */
    const H = [],
      V = [];
    let t = 0;
    let k = 0;
    const P = 20e-6;
    while (t < 400 * 60) {
      t += Math.max(0.4, 1.0 * (1 + 0.0522 * norm()));
      H.push(t);
      if (k++ % 4 !== 0) V.push((t + 0.25 + 0.02 * norm()) * (1 + P));
    }
    const r = legC(H, V, { hrGuess: 60 });
    vk(r.ok && Math.abs(r.ppm - 20) < 1.5, 'a quarter of the partners absent still recovers the planted 20 ppm');
    vk(r.ok && r.unmatchedBeats > 0, 'and the beats with no partner are COUNTED, never given a neighbour lag');
    vk(r.ok && r.matchedBeats > 0 && r.matchedBeats + r.unmatchedBeats >= H.length * 0.5, 'the matched and unmatched counts account for the H10 beats offered');
    vk(r.ok && r.blocksUsed <= r.blocksFormed, 'blocks formed and blocks used are two named populations');
    const vm = blcVerdict({ h10Beats: H.length, verityBeats: V.length, r, pred: null, ...VAT });
    vk(vm.result.matchedBeats === r.matchedBeats && vm.result.unmatchedBeats === r.unmatchedBeats, 'the record publishes the population the ppm stands over');
    vk(vm.result.sidecarValidity === null, 'an unread sidecar tally is null in the record, never an empty string');
    const vv = blcVerdict({ h10Beats: H.length, verityBeats: V.length, r, pred: null, validity: 'runs sidecar: 2 of 2 present', ...VAT });
    vk(vv.result.sidecarValidity === 'runs sidecar: 2 of 2 present', 'and a read tally rides the record, not stderr alone');
  }
  vk(ppmArg(null, { name: '--pred', use: 'x' }).value === null && ppmArg(null, { name: '--pred', use: 'x' }).reason === null, 'an absent argument is absent, with no reason');
  vk(ppmArg('-20.1', { name: '--pred', use: 'x' }).value === -20.1, 'a finite prediction reads as itself');
  const bad = ppmArg('abc', { name: '--pred', use: 'no closure residual exists' });
  vk(bad.value === null && /--pred abc is not a finite ppm figure/.test(bad.reason), 'a malformed prediction is refused BY NAME, never NaN in the record');
  vk(ppmArg('0', { name: '--max-bound', positive: true, use: 'this run has no bar to apply' }).reason !== null, 'a non-positive bar is refused');
  vk(ppmArg('4', { name: '--max-bound', positive: true, use: 'x' }).value === 4, 'a positive bar reads as itself');
  vk(stampsAt([0, 1, 2], [10e9, 20e9, 30e9], 1e9, 'test').length === 3, 'every in-range index becomes a stamp');
  vk(stampsAt([0, 9], [10e9, 20e9], 1e9, 'test').length === 1, 'an index off the end is DROPPED, not clamped to the last stamp');
  vk(stampsAt([5, 6], [10e9, 20e9], 1e9, 'test') === null, 'and a set with no in-range index is null, never an empty series');

  console.log(`\n${fail === 0 ? '✓' : '✗'} selftest — ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

/* ⚠️ THE ABSENT-argv GUARD IS LOAD-BEARING, and it now lives in `isCliEntry` (`tools/argv-guard.mjs`):
   `pathToFileURL(undefined)` throws ERR_INVALID_ARG_TYPE, so a predicate without the guard leaves this
   module unimportable (node -e, --eval, a REPL, any embedding host).
   `tools/tch-third-corner.mjs:246` imports it dynamically, and `tests/run-tests.mjs` wraps tool
   imports in `try { … } catch { return null }` — so the throw would surface as a SILENT SKIP rather
   than a red. Same defect and same consequence as `device-stability.mjs` (#1530). */
if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : null;
  };
  if (argv.includes('--selftest')) selftest();
  if (argv.includes('--verdict-sample')) {
    /* The PASS shape from illustrative figures inside the bound. No file is read and no rate is claimed. */
    console.log(
      JSON.stringify(
        blcVerdict({
          h10Beats: 21000,
          verityBeats: 20800,
          r: { ok: true, ppm: -20.3, boundPpm: 1.9, maxBoundPpm: BL_MAX_BOUND_PPM, slopeSpreadPpm: 0.8, blocks: 9, residualMs: 42, wanderMs: 310, signalMs: 8, snr: 38, spanMin: 373 },
          pred: -20.1,
          at: '2026-09-22T00:00:00Z',
          commit: null,
          commitReason: '--verdict-sample: illustrative figures, no file read'
        }),
        null,
        2
      )
    );
    process.exit(0);
  }
  const hp = arg('--h10'),
    vp = arg('--verity');
  if (!hp || !vp) {
    console.error('usage: node tools/beat-leg-closure.mjs --h10 <ECG.txt> --verity <PPG.txt> [--pred <ppm>] [--max-bound <ppm>]');
    process.exit(2);
  }
  const ctx = realm();
  const vPol = {};
  const H = h10Beats(hp, ctx),
    V = verityBeats(vp, ctx, vPol);
  const validity = validityLine(VALIDITY);
  if (validity) console.error('  ' + validity);
  if (!H || !V) {
    console.error('beat extraction failed');
    console.log(JSON.stringify(blcVerdict({ h10Beats: H ? H.length : 0, verityBeats: V ? V.length : 0, r: null, pred: null })));
    process.exit(1);
  }
  const hr = 60 / ((H[H.length - 1] - H[0]) / H.length);
  /* ⚠ AN UNREADABLE BAR IS NOT A BAR (report 495, extra 2): `Number(mb)` used to pass NaN into the
     comparison, where every bound test reads false and the night refuses for the wrong reason. */
  const mbArg = ppmArg(arg('--max-bound'), { name: '--max-bound', positive: true, use: 'this run has no bar to apply' });
  if (mbArg.reason) {
    console.error(mbArg.reason);
    process.exit(2);
  }
  const mb = mbArg.value;
  /* ⚠ AND A MALFORMED PREDICTION IS NOT A PREDICTION (report 495, shape 3): `Number('abc')` printed
     `CLOSURE RESIDUAL = NaN ppm`, and JSON wrote that NaN as `null`, so the record read "no
     prediction was given" for a run that was given a malformed one. */
  const predArg = ppmArg(arg('--pred'), { name: '--pred', use: 'no closure residual exists' });
  if (predArg.reason) {
    console.error(predArg.reason);
    process.exit(2);
  }
  const pred = predArg.value;
  const r = legC(H, V, { hrGuess: hr, maxBoundPpm: mb != null ? mb : undefined });
  if (!r.ok) {
    /* Exit 1 with the figures on stderr. A refusal must be unmistakable at the CLI too — there is
       deliberately no ppm printed and no fallback path to one. */
    const c = refusalCensus(r);
    console.error(
      'leg C REFUSED: ' + r.reason + (c ? ` — over ${c.blocksUsed ?? '?'} of ${c.blocksFormed} block(s), ${c.matchedBeats ?? '?'} matched and ${c.unmatchedBeats ?? '?'} unmatched beat(s)` : '')
    );
    console.log(JSON.stringify(blcVerdict({ h10Beats: H.length, verityBeats: V.length, r, pred })));
    process.exit(1);
  }
  console.log(
    `H10 ${H.length} beats · Verity ${V.length} beats · ${r.blocksUsed} of ${r.blocksFormed} block(s) used${r.blocksUnderMatchShare ? ` (${r.blocksUnderMatchShare} under the ${BL_MIN_MATCH_SHARE} matched share)` : ''}`
  );
  console.log(`  the ppm stands over ${r.matchedBeats} matched beat(s); ${r.unmatchedBeats} H10 beat(s) found no Verity partner within ${(r.matchTolS * 1000).toFixed(0)} ms of the tracked lag`);
  console.log(dissentStampLine(vPol, vPol.signs));
  console.log(`leg C (V−H, device axes, host-independent) = ${r.ppm.toFixed(1)} ± ${r.boundPpm.toFixed(1)} ppm`);
  console.log(
    `  unexplained excursion ${r.residualMs.toFixed(0)} ms over ${r.spanMin.toFixed(0)} min · raw wander ${r.wanderMs.toFixed(0)} ms · signal ${r.signalMs.toFixed(0)} ms · SNR ${r.snr.toFixed(2)}`
  );
  console.log(`  bound is within BL_MAX_BOUND_PPM ${r.maxBoundPpm}; never quote the ppm without it`);
  if (pred != null) {
    console.log(`predicted from host legs                   = ${pred.toFixed(1)} ppm`);
    /* THE RESIDUAL CARRIES THE POPULATION AND THE WIDTH IT WAS MEASURED WITH (report 495, shape 3):
       the bare figure to 0.1 ppm read as a precise number over nothing. */
    console.log(`CLOSURE RESIDUAL                           = ${(r.ppm - pred).toFixed(1)} ppm`);
    console.log(`  over ${r.matchedBeats} matched beat(s) in ${r.blocksUsed} block(s) · leg C bound ±${r.boundPpm.toFixed(1)} ppm · never quote the residual without the bound`);
  }
  console.log(JSON.stringify(blcVerdict({ h10Beats: H.length, verityBeats: V.length, r, pred, validity })));
}
