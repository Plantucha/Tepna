#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * ppg-foot-consensus-e1.mjs — PPGDEX-ALGORITHM-DEEP-DIVE §6 experiment E-1
 * ------------------------------------------------------------------------------------------------
 * E-1 asks: "does foot-domain consensus (feet on all three channels, de-offset, ±40 ms) recover the
 * 1-of-3 drop rate without admitting false beats? PPV@75 ms must not fall. Blocking for any consensus
 * rework."
 *
 * WHAT IS ACTUALLY ASYMMETRIC TODAY. `consensusBeats` votes in the PEAK domain — a beat survives only
 * where ≥2 of 3 channels place a systolic peak within ±50 ms — and then derives feet with
 * `refineFeet(refBp, …)` on the SINGLE best-SNR reference channel. `ppgdex-dsp.js` documents the
 * consequence at the PPI spine (a corrupted reference collapses the feet while the voted peaks stay
 * right) and arbitrates after the fact by correction rate. E-1 proposes fixing it at the root: vote in
 * the FOOT domain, which is also the domain PPI is actually built in (`buildPPI(footSec)`).
 *
 * WHY A BEAT COULD BE RECOVERED. A 1-of-3 drop is a beat where two channels failed to place a PEAK
 * within tolerance. The systolic peak is the amplitude-sensitive half of the beat — it smears under
 * perfusion loss and rides pulse-amplitude drift — while the foot is amplitude-invariant. So a beat can
 * be foot-visible on all three channels and peak-visible on one. Those are the beats E-1 is after.
 *
 * THE MEASUREMENT IS TWO-SIDED BY CONSTRUCTION. Recovering beats is trivial if false ones may be
 * admitted (drop the vote entirely and every channel's noise becomes a beat). So every variant is
 * scored on BOTH legs against paired H10 chest ECG:
 *     PPV@75 ms   of the beats this variant reports, what fraction match a real R-peak (must NOT fall)
 *     recall      of the ECG's R-peaks in the overlap, what fraction were found (should RISE)
 * plus PPI-jitter sd, which is the currency PPGDEX-JITTER-AND-REFERENCE-FOLLOWUPS §3 says any accuracy
 * proposal must be scored in. A variant that recovers beats but raises jitter has not helped: whole-
 * record RMSSD promotion is jitter-bound, not count-bound.
 *
 * DE-OFFSET, AND WHY IT IS NOT OPTIONAL. Three optical paths at different wavelengths do not place the
 * foot at the same instant; a fixed per-channel bias would widen every cluster and cost agreement for a
 * reason that has nothing to do with the beat. Each channel's median foot offset against the reference
 * is estimated and removed BEFORE clustering. The offsets are reported — if they are ~0 the correction
 * is inert and says so, which is itself worth knowing.
 *
 * SCOPE — THIS IS A VERITY EXPERIMENT. The O2Ring finger stream is a replicated single sensor:
 * `distinctChannelIdx` collapses bit-identical duplicates, `consensusBeats` takes its honest `nCh < 2`
 * path, and there is no vote to improve. The tool reports the distinct-channel count per device rather
 * than assuming it, so "E-1 does not apply to the finger" is a measurement here, not a claim.
 *
 * SHIPPED CODE ONLY. Detection, feet, PPI and HRV all come from PPGDSP/ECGDSP co-loaded in a vm realm
 * mirroring tests/run-tests.mjs. The ONLY new code is the foot-domain clustering itself — which is the
 * thing under test — and it is exercised corpus-free by `--selftest`.
 *
 * USAGE
 *   node tools/ppg-foot-consensus-e1.mjs --dir <captures> [--device verity] [--sleep-only]
 *                                         [--tol-ms 40] [--min-agree 2|3] [--offset-search-ms 150]
 *   node tools/ppg-foot-consensus-e1.mjs --selftest
 *   node tools/ppg-foot-consensus-e1.mjs --verdict-sample   # the population verdict the adoption gate reads
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { EPOCH_MS, MAX_LAG_MS, median, quantile, hrEnvelope, envelopeLagMs, refineLagByMatch, matchBeats, refinePeaks, ppiJitterMs } from './ppi-match.mjs';
import { capByNights, coverageIdentity, dedupeByIdentity, gitCommitOf, headNightKeyWith, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { rPeakTimesOnAxis } from './pat-matchrate-strict.mjs';
/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader can tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, reduced coverage annotates, and an ABSENT sidecar is validity UNKNOWN for that
   stream, never a clean one. Most of this corpus predates the writer, so most streams read `absent`
   and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d;
};
const SELFTEST = has('--selftest');
const DIR = opt('--dir', null);
const DEVICE = String(opt('--device', 'verity')).toLowerCase();
const PPG_UNIT = `${DEVICE} PPG files`;
const MAX_NIGHTS = +opt('--max-nights', 20);
const SLEEP_ONLY = has('--sleep-only');
/* E-1 names ±40 ms. The shipped PEAK vote uses ±50 ms; the foot is the sharper landmark (a tangent
   intersection, not a broad maximum), so a tighter window is the brief's own proposal and is kept as
   the default rather than silently widened to match the peak rule. Swept by --tol-ms. */
const TOL_MS = +opt('--tol-ms', 40);
/* `--min-agree 1` makes every single-LED event a "found" beat and lands it in the PPV denominator,
   and a value above the channel count refuses every cluster. Neither was reachable by accident; both
   were reachable by typing the flag, which the usage block did not name (Shrike 465, minor 2). */
const MIN_AGREE = +opt('--min-agree', 2);
if (!Number.isInteger(MIN_AGREE) || MIN_AGREE < 2 || MIN_AGREE > 3) {
  console.error(`--min-agree must be an integer in 2..3 (the ring has three LED channels); got ${opt('--min-agree', 2)}`);
  process.exit(2);
}
/* Offset-search half-width. Wider than TOL_MS on purpose (see medianFootOffset) and well under half a
   beat at the fastest plausible HR, so a foot can never pair with its neighbour. */
const OFFSET_SEARCH_MS = +opt('--offset-search-ms', 150);

const isSleepNight = (t0Ms, durSec) => {
  /* The HOUR comes from the recording's FIRST ROW (`rec.t0Ms`, the phone stamp of the first landed
     row), not from the filename. The filename stamp is the capture SESSION's start, taken before the
     link is up, and the row `2026-09-22-filename-stamp-still-wrong-for-other-consumers` measured
     captures whose name sits up to 18.7 h before their first row. This hour decides whether
     `--sleep-only` KEEPS a night, so a session stamped at 21:00 whose stream opened at 09:00 kept a
     daytime recording, and one stamped at 18:00 whose stream opened at 23:00 dropped a night. Both
     clocks are floating wall-clock ms (Clock Contract §1), so the hour reads the same either way. */
  if (!Number.isFinite(t0Ms) || !(durSec >= 4 * 3600)) return false;
  const hh = new Date(t0Ms).getUTCHours();
  return hh >= 20 || hh < 4;
};

/* ════════════════════════════════════════════════════════════════════════════════════════════════
 *  THE VARIANT UNDER TEST — foot-domain consensus
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */

/* Median offset of `other` against `ref`, both fractional sample indices, over feet that pair inside
   `tolSamp`. Median (not mean) because an unpaired stretch must not drag the estimate. Null when too
   few pair to be worth correcting — the caller then applies no shift, rather than a noisy one.

   `tolSamp` here is the OFFSET-SEARCH window and is deliberately WIDER than the clustering tolerance.
   Searching within ±40 ms would make the correction blind to any bias above 40 ms — i.e. to exactly
   the biases it exists to remove — and the step would silently no-op on the records that need it most.
   The selftest pins this: a planted +3-sample (55 ms) bias is recovered only because the search window
   is wider than the ±40 ms vote. It must stay well under half a beat (≈166 ms at 180 bpm) or it would
   start pairing a foot with its NEIGHBOUR and measure one beat interval as an offset. */
export function medianFootOffset(refFeet, otherFeet, tolSamp) {
  const d = [];
  let j = 0;
  for (let i = 0; i < otherFeet.length; i++) {
    const t = otherFeet[i];
    while (j < refFeet.length && refFeet[j] < t - tolSamp) j++;
    let bestD = null;
    for (let k = j; k < refFeet.length && refFeet[k] <= t + tolSamp; k++) {
      const dd = t - refFeet[k];
      if (bestD === null || Math.abs(dd) < Math.abs(bestD)) bestD = dd;
    }
    if (bestD !== null) d.push(bestD);
  }
  return d.length >= 8 ? median(d) : null;
}

/* Per-channel median PEAK offset against channel 0, in ms. Reported because the E-1 run found the
   thing E-1 was not looking for: on 3 of 18 Verity nights ONE channel's detected polarity (`sign`)
   is inverted relative to the other two, so its "systolic peaks" land on the opposite phase of the
   pulse — a fixed ~13 samples (~236 ms) — which is 4.7x the +/-50 ms vote tolerance. That channel then
   joins NO cluster: `kept3/3` is 0 for the whole night, the 3-LED vote silently runs as 2-of-3, and
   the drop-rate statistic reads ~51 % for what is a phase offset, not a detection failure. The output
   stays correct (the two agreeing channels carry it, PPV 100 %) — what is lost is the redundancy the
   vote exists for, silently. Surfaced here so the condition is detectable rather than inferred. */
export function peakOffsetsMs(perChannel, fs) {
  const a = perChannel[0].peaks;
  const win = 0.25 * fs;
  return perChannel.map((pc) => {
    const d = [];
    let j = 0;
    for (const t of pc.peaks) {
      while (j < a.length && a[j] < t - win) j++;
      let bd = null;
      for (let k = j; k < a.length && a[k] <= t + win; k++) {
        const dd = t - a[k];
        if (bd === null || Math.abs(dd) < Math.abs(bd)) bd = dd;
      }
      if (bd !== null) d.push(bd);
    }
    return d.length >= 8 ? (median(d) / fs) * 1000 : null;
  });
}

/* Foot-domain consensus. Same chaining/refractory discipline as `consensusBeats` so the two variants
   differ ONLY in the domain they vote in — anything else would confound the comparison.
     perChannelFeet : [[fractional sample idx, …], …]
   → { feet, agree, nDropped, kept33, kept22, offsets, nClusters, nChVoting, refused } */
export function footConsensus(perChannelFeet, refIdx, fs, tolMs, minAgree, offsetSearchMs) {
  const nCh = perChannelFeet.length;
  const tol = Math.max(1, (tolMs / 1000) * fs);
  const osTol = Math.max(tol, ((offsetSearchMs || OFFSET_SEARCH_MS) / 1000) * fs);
  const refFeet = perChannelFeet[refIdx];
  // 1 — de-offset each channel onto the reference's timebase (wide search — see medianFootOffset)
  /* ∅ `medianFootOffset` RETURNS NULL WHEN TOO FEW FEET PAIR, and `|| 0` read that null as "this
     channel has no bias" (Shrike 465.2). The channel least able to pair its feet is the channel whose
     bias matters most — a polarity-inverted or sparsely detected LED, which is the condition this
     tool exists to diagnose. A channel whose alignment was not measured CANNOT be placed on the
     reference timebase, so it does not vote, and the run says which channel and why. The null
     survives into `offsets` and is printed as such. */
  const offsets = perChannelFeet.map((f, c) => (c === refIdx ? 0 : medianFootOffset(refFeet, f, osTol)));
  const voting = offsets.map((o, c) => (o == null ? -1 : c)).filter((c) => c >= 0);
  if (voting.length < minAgree) {
    const unaligned = offsets.map((o, c) => (o == null ? c : -1)).filter((c) => c >= 0);
    return { refused: `offset-unmeasurable:${unaligned.join('+')}`, offsets, nChVoting: voting.length, nCh };
  }
  const ev = [];
  for (const c of voting) for (const s of perChannelFeet[c]) ev.push({ s: s - offsets[c], c });
  ev.sort((a, b) => a.s - b.s);
  // 2 — chain by gap, exactly as the peak vote does
  const rawFeet = [],
    rawAgree = [];
  let nDropped = 0,
    kept33 = 0,
    kept22 = 0,
    nClusters = 0;
  let i = 0;
  while (i < ev.length) {
    const chans = {};
    const ss = [];
    let j = i;
    chans[ev[j].c] = 1;
    ss.push(ev[j].s);
    j++;
    while (j < ev.length && ev[j].s - ev[j - 1].s <= tol) {
      chans[ev[j].c] = 1;
      ss.push(ev[j].s);
      j++;
    }
    const nAgree = Object.keys(chans).length;
    nClusters++;
    if (nAgree >= minAgree) {
      rawFeet.push(median(ss));
      rawAgree.push(nAgree / voting.length);
      if (nAgree >= 3) kept33++;
      else kept22++;
    } else nDropped++;
    i = j;
  }
  // 3 — refractory on the merged spine. The peak vote breaks ties by amplitude; a foot has no
  //     meaningful amplitude, so the EARLIER foot is kept (the later one is the intruder).
  const refr = fs * 0.3;
  const feet = [],
    agree = [];
  for (let k = 0; k < rawFeet.length; k++) {
    if (feet.length && rawFeet[k] - feet[feet.length - 1] < refr) continue;
    feet.push(rawFeet[k]);
    agree.push(rawAgree[k]);
  }
  return { feet, agree, nDropped, kept33, kept22, offsets, nClusters, nChVoting: voting.length, nCh, refused: null };
}

/* HOISTED ABOVE THE SELFTEST, and it reaches no further than `DEVICE`. The selftest runs before
   the realm loads, and it pins the composition this tool applies the identity rule in — filter by
   device, then dedupe — so it needs the one regex that names the device rather than a second copy
   of it written for the test. */
const PPG_RE = DEVICE === 'verity' ? /(?:VeritySense|Polar_Sense).*_PPG\.txt$/i : /O2Ring.*_PPG\.txt$/i;

/* ════════════════════════════════════════════════════════════════════════ SELFTEST ═════════════ */
/* ── E-1'S OWN DECISION AS A tepna.verdict/1 (Shrike 610 F1) ─────────────────────────────────────
   The run printed `E-1 verdict:` as prose, and the one object it emitted was the corpus-movement
   verdict, which read PASS over a run that scored nothing. The criterion: the PPV may fall by no
   more than 0.5 pp, and the 1-of-3 drop rate must fall. Each median carries its own n. */
export const E1_PPV_FLOOR_PP = -0.5;
export function exitFor(status) {
  return status === 'PASS' ? 0 : status === 'FAIL' ? 1 : 2;
}
/* The cause of one removed row: the skip text before its detail, or `jitter-null` for a row that ran
   and produced no jitter on a variant. */
export function removalCauses(rows, scored) {
  const kept = new Set(scored);
  const out = {};
  for (const r of rows) {
    if (kept.has(r)) continue;
    const c = r.skip ? String(r.skip).split(' — ')[0] : 'jitter-null';
    out[c] = c in out ? out[c] + 1 : 1;
  }
  return out;
}
export function e1Verdict(rows, scored, producedBy) {
  const col = (k) => scored.map((r) => r[k]).filter((v) => v != null);
  const ppvA = col('ppvA'),
    ppvB = col('ppvB'),
    dropA = col('dropA'),
    dropB = col('dropB');
  const n = scored.length;
  const removed = removalCauses(rows, scored);
  const base = {
    gate: 'experiment-e1-foot-consensus',
    population: { eligible: rows.length, checked: n, excluded: rows.length - n },
    criterion: { name: 'ppv_drop', threshold: E1_PPV_FLOOR_PP, unit: 'pp', direction: 'gte' },
    evidence: ['tools/ppg-foot-consensus-e1.mjs'],
    producedBy
  };
  /* NOT_RUN carries `result: null` by contract, so the causes ride in the reason. */
  const causes = Object.entries(removed)
    .map(([c, k]) => `${c} ${k}`)
    .join(', ');
  if (!n) return Verdict.make({ ...base, status: 'NOT_RUN', result: null, reason: `no file scored, so E-1 is not decided: ${rows.length} file(s) reached the loop${causes ? ` (${causes})` : ''}` });
  if (!ppvA.length || !ppvB.length || !dropA.length || !dropB.length)
    return Verdict.make({ ...base, status: 'UNKNOWN', result: { removedByCause: removed }, reason: 'a scored file set carries no PPV or no drop rate on one variant' });
  const dPpvPp = median(ppvB) - median(ppvA);
  const dDropPp = median(dropB) - median(dropA);
  const result = {
    dPpvPp: +dPpvPp.toFixed(3),
    dDropPp: +dDropPp.toFixed(3),
    nPpv: { peak: ppvA.length, foot: ppvB.length },
    nDrop: { peak: dropA.length, foot: dropB.length },
    removedByCause: removed
  };
  const pass = dPpvPp >= E1_PPV_FLOOR_PP && dDropPp < 0;
  const reason = pass ? null : dPpvPp < E1_PPV_FLOOR_PP ? 'PPV fell by more than 0.5 pp, so E-1 fails its own precondition' : 'the foot vote did not lower the drop rate';
  return Verdict.make({ ...base, status: pass ? 'PASS' : 'FAIL', result, reason });
}
/* Print the object, after `validate` passes. */
function emitE1(v) {
  const ck = Verdict.validate(v);
  if (!ck.ok) {
    console.error('E-1 verdict does not validate: ' + ck.errors.join('; '));
    process.exit(2);
  }
  console.log(JSON.stringify(v));
  return v;
}

function selftest() {
  let fail = 0;
  const ok = (c, m) => {
    console.log((c ? '  ok   ' : '  FAIL ') + m);
    if (!c) fail++;
  };
  const fs = 55;
  // three channels, a beat every 0.9 s, channel offsets of +0 / +3 / −2 samples
  const base = [];
  for (let t = 0; t < 120; t++) base.push(t * 0.9 * fs);
  const offs = [0, 3, -2];
  const ch = offs.map((o) => base.map((b) => b + o));

  const OS = (OFFSET_SEARCH_MS / 1000) * fs; // the offset-search window, in samples
  const off1 = medianFootOffset(ch[0], ch[1], OS);
  ok(Math.abs(off1 - 3) < 1e-6, 'de-offset recovers a planted +3-sample channel bias exactly');
  ok(medianFootOffset(ch[0], [1, 2], OS) === null, 'too few pairings ⇒ null, not a noisy offset');
  /* The window separation is the fix the first selftest run forced: searching within the ±40 ms VOTE
     tolerance cannot see a 55 ms bias, so the correction would no-op exactly where it is needed. */
  ok(medianFootOffset(ch[0], ch[1], (TOL_MS / 1000) * fs) === null, 'a vote-width search window is BLIND to a 55 ms bias — hence the wider one');

  const full = footConsensus(ch, 0, fs, TOL_MS, 2);
  ok(full.feet.length === base.length, `all ${base.length} beats survive when 3/3 channels agree (got ${full.feet.length})`);
  ok(full.nDropped === 0, 'nothing dropped on a clean 3-channel record');
  ok(Math.abs(full.offsets[1] - 3) < 1e-6 && Math.abs(full.offsets[2] + 2) < 1e-6, 'reported offsets match the planted ones');

  // WITHOUT de-offset the planted bias alone must cost agreement — proving the step is load-bearing.
  // ±5 samples ≈ ±91 ms: wider than the ±40 ms vote (so it breaks agreement) but well inside the
  // 150 ms offset search (so the correction can see it). That gap is the whole operating regime.
  const spread = [0, 5, -5].map((o) => base.map((b) => b + o));
  const noDeoff = (() => {
    const ev = [];
    for (let c = 0; c < 3; c++) for (const s of spread[c]) ev.push({ s, c });
    ev.sort((a, b) => a.s - b.s);
    let drop = 0,
      i = 0;
    const tol = (TOL_MS / 1000) * fs;
    while (i < ev.length) {
      const chans = {};
      let j = i;
      chans[ev[j].c] = 1;
      j++;
      while (j < ev.length && ev[j].s - ev[j - 1].s <= tol) {
        chans[ev[j].c] = 1;
        j++;
      }
      if (Object.keys(chans).length < 2) drop++;
      i = j;
    }
    return drop;
  })();
  ok(noDeoff > 100, `an un-corrected ±5-sample (91 ms) bias drops ${noDeoff} clusters — de-offset is load-bearing`);
  ok(footConsensus(spread, 0, fs, TOL_MS, 2).nDropped === 0, '…and de-offset removes that penalty entirely');

  // RECOVERY: a beat present on all 3 feet must survive even though only 1 channel would peak on it
  const partial = [ch[0].slice(), ch[1].slice(), ch[2].slice()];
  ok(footConsensus(partial, 0, fs, TOL_MS, 2).feet.length === base.length, 'a foot-visible beat survives the foot vote');

  // FALSE BEATS: noise on ONE channel only must NOT be admitted at minAgree=2
  const noisy = [ch[0].slice(), ch[1].slice(), ch[2].slice()];
  for (let t = 0; t < 100; t++) noisy[1].push(t * 0.9 * fs + 0.45 * fs); // 100 mid-beat intruders, 1 channel
  noisy[1].sort((a, b) => a - b);
  const nz = footConsensus(noisy, 0, fs, TOL_MS, 2);
  ok(nz.feet.length === base.length, `1-of-3 intruders are rejected (kept ${nz.feet.length}, expected ${base.length})`);
  ok(nz.nDropped === 100, 'and are counted as drops, not silently ignored');

  // …but noise on TWO channels at the same instant IS admitted — the vote's honest limit
  const noisy2 = [ch[0].slice(), ch[1].slice(), ch[2].slice()];
  // planted in each channel's OWN timebase (i.e. carrying that channel's offset), which is how a
  // beat-like artifact seen by two LEDs actually presents — de-offset then aligns them, as it should.
  for (let t = 0; t < 50; t++) {
    noisy2[1].push(t * 0.9 * fs + 0.45 * fs + offs[1]);
    noisy2[2].push(t * 0.9 * fs + 0.45 * fs + offs[2]);
  }
  noisy2[1].sort((a, b) => a - b);
  noisy2[2].sort((a, b) => a - b);
  ok(footConsensus(noisy2, 0, fs, TOL_MS, 2).feet.length === base.length + 50, 'a 2-of-3 correlated intruder IS admitted — the vote cannot see it');

  /* Refractory: two clusters closer than 0.3 s collapse to one. TEN pairs, not one — the offset
     estimate needs eight pairings per channel before it reports a bias, and a three-foot fixture now
     refuses the vote by name instead of reading every absent offset as zero. */
  const tight = [[], [], []];
  for (let k = 0; k < 10; k++) for (const c of tight) c.push(k * 100, k * 100 + 5);
  const tightRes = footConsensus(tight, 0, fs, TOL_MS, 2);
  ok(tightRes.feet.length === 10, `refractory collapses sub-300 ms neighbours — ${tightRes.feet.length} of 20 feet survive`);

  /* ∅ AN OFFSET THAT COULD NOT BE MEASURED IS NOT A ZERO OFFSET. Two channels with three feet each
     cannot reach the eight pairings the estimate needs, so neither can be placed on the reference
     timebase and the vote REFUSES by name. Before, `|| 0` let both vote with an assumed zero bias. */
  const unpairable = [
    [0, 5, 100],
    [0, 5, 100],
    [0, 5, 100]
  ];
  const ref = footConsensus(unpairable, 0, fs, TOL_MS, 2);
  ok(ref.refused === 'offset-unmeasurable:1+2', `an unmeasurable offset refuses the vote and names the channels — ${ref.refused}`);
  ok(ref.feet === undefined && ref.nChVoting === 1, 'and the refusal carries no feet and no drop rate, so nothing downstream can score it');
  ok(
    ref.offsets[1] === null && ref.offsets[2] === null && ref.offsets[0] === 0,
    `the reported offsets keep the null apart from the reference channel's structural zero — [${ref.offsets.map((o) => (o == null ? 'n/a' : o)).join(' ')}]`
  );
  ok(tightRes.refused === null && tightRes.nChVoting === 3, 'and a fixture that CAN pair its feet still votes on all three channels');

  /* ── THE IDENTITY RULE, AND THE COMPOSITION THIS TOOL APPLIES IT IN ───────────────────────────
     The rule itself is pinned where it lives, in `corpus-scope-core.mjs`. What belongs here is the
     composition: this tool filters by device FIRST and dedupes the result, on both the PPG leg and
     the reference leg, so a capture two trees hold earns one vote rather than one per root. */
  const nameFor = (dir, tag) => `${dir}/${DEVICE === 'verity' ? 'VeritySense' : 'O2Ring'}_2026081722${tag}_PPG.txt`;
  const twoTrees = [
    { p: nameFor('uploads/vigil-archive/captures/2026-08-17', '00'), size: 100 },
    { p: nameFor('uploads/captures/2026-08-17', '00'), size: 100 },
    { p: 'uploads/captures/2026-08-17/H10-01_2026081722_ECG.txt', size: 100 }
  ];
  ok(twoTrees.filter((f) => PPG_RE.test(f.p)).length === 2, 'ANTI-VACUITY · the device filter admitted both planted PPG paths, so the dedupe below examined something');
  const dd = dedupeByIdentity(twoTrees.filter((f) => PPG_RE.test(f.p)));
  ok(dd.kept.length === 1, 'one recording offered by two capture trees enters the pooled medians ONCE');
  ok(dd.kept.length === 1 && dd.kept[0].p.startsWith('uploads/captures/'), 'the lexicographically first path wins, so which copy scored does not depend on walk order');
  ok(dd.dropped.length === 1 && dd.dropped[0].includes('vigil-archive'), 'the dropped second copy is NAMED, not merely counted');
  const sized = dedupeByIdentity([
    { p: nameFor('uploads/captures/2026-08-17', '01'), size: 100 },
    { p: nameFor('uploads/vigil-archive/captures/2026-08-17', '01'), size: 101 }
  ]);
  ok(sized.kept.length === 2 && sized.conflicts.length === 1, 'the same basename at a DIFFERENT size is two recordings, so both are kept and the basename is reported');
  const ecgOnly = dedupeByIdentity(twoTrees.filter((f) => /H10.*_ECG\.txt$/i.test(f.p)));
  ok(ecgOnly.kept.length === 1 && ecgOnly.dropped.length === 0, 'the reference leg takes the same rule, and a single ECG copy drops nothing');

  /* E-1'S OWN VERDICT (Shrike 610 F1): decided over scored files only, NOT_RUN over none. */
  const pb = { tool: 'tools/ppg-foot-consensus-e1.mjs', commit: 'abcdef1' };
  const mk = (ppvA, ppvB, dropA, dropB) => ({ ppvA, ppvB, dropA, dropB });
  const skipRow = { skip: 'parse failed — bad header' };
  const v0 = e1Verdict([skipRow, { skip: 'parse failed — eof' }], [], pb);
  ok(v0.status === 'NOT_RUN' && v0.population.eligible === 2 && v0.population.checked === 0, `a run that scored nothing is NOT_RUN over the 2 files it reached (${v0.status})`);
  ok(Verdict.validate(v0).ok, 'and the NOT_RUN object validates');
  ok(/parse failed 2/.test(v0.reason), `and its reason names the cause of each removal (${v0.reason})`);
  const good = [mk(90, 90, 10, 8), mk(92, 92, 12, 9)];
  const noDropRows = () => [mk(90, 90, 10, 10)];
  const vp = e1Verdict([...good, skipRow], good, pb);
  ok(vp.status === 'PASS' && vp.population.checked === 2 && vp.population.excluded === 1, `a drop-rate fall with no PPV cost is PASS over 2 of 3 (${vp.status})`);
  ok(vp.result.nPpv.peak === 2 && vp.result.nDrop.foot === 2, 'and each median carries its n');
  ok(Verdict.validate(vp).ok && Verdict.validate(e1Verdict(noDropRows(), noDropRows(), pb)).ok, 'the PASS and FAIL objects validate');
  const atFloor = [mk(90, 89.5, 10, 8)];
  ok(e1Verdict(atFloor, atFloor, pb).status === 'PASS', 'a PPV fall of exactly 0.5 pp still passes');
  const ppvFell = [mk(90, 89, 10, 8)];
  ok(e1Verdict(ppvFell, ppvFell, pb).status === 'FAIL', 'a PPV fall past 0.5 pp is FAIL');
  const noDrop = [mk(90, 90, 10, 10)];
  ok(e1Verdict(noDrop, noDrop, pb).status === 'FAIL', 'an unchanged drop rate is FAIL');
  const noPpv = [mk(null, null, 10, 8)];
  ok(e1Verdict(noPpv, noPpv, pb).status === 'UNKNOWN', 'a scored set with no PPV on a variant is UNKNOWN');
  ok(removalCauses([{ jitA: null }], [])['jitter-null'] === 1, 'a row with no skip and no jitter counts as jitter-null');
  const wErrs = [];
  ok(walk(join(ROOT, 'tools/.no-such-dir-for-the-selftest'), [], wErrs).length === 0 && wErrs.length === 1 && wErrs[0].reason === 'ENOENT', 'an unreadable directory leaves a named reason');
  ok(exitFor('PASS') === 0 && exitFor('FAIL') === 1 && exitFor('NOT_RUN') === 2 && exitFor('UNKNOWN') === 2, 'the exit status follows the E-1 status');
  console.log(fail ? `\nselftest: ${fail} FAILURE(S)` : '\nselftest: all green');
  return fail;
}

if (SELFTEST) {
  process.exit(selftest() ? 1 : 0);
}

/* THE SAMPLE THE ADOPTION GATE READS (§🧾, `tools/verdict-adoption.json`): this tool's population
   verdict over ONE FABRICATED population, listed by a closure, so the object is complete, the corpus
   is never touched and the shape cannot drift from `snapshotEntries`. */
function verdictSample() {
  const at = '2026-10-30T00:00:00Z';
  const snap = snapshotEntries('uploads/sample', { list: () => ['sample-a', 'sample-b'], unit: PPG_UNIT, at });
  return populationVerdict(snap, snap, { tool: 'tools/ppg-foot-consensus-e1.mjs', at, evidence: ['tools/ppg-foot-consensus-e1.mjs'] });
}
export { verdictSample };
if (has('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
if (!DIR) {
  console.error('need --dir <captures>  (or --selftest)');
  process.exit(2);
}

/* ════════════════════════════════════════════════════════════════════ CORPUS RUN ═══════════════ */
const B = await import(join(ROOT, 'tools/build-core.js'));
const classicify = B.classicify || B.default?.classicify;
function realm(files) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    documentElement: { outerHTML: '' }
  };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}
const _ppgRealm = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']);
const P = _ppgRealm.PPGDSP;
// The Clock Contract's filename parser, out of the same realm — so this tool never hand-rolls
// a stamp regex (it did, and the one it rolled skipped the range check §2.7 requires).
const DexClock = _ppgRealm.DexClock;
const E = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ecgdex-registry.js', 'ecgdex-morph.js', 'ecgdex-dsp.js']).ECGDSP;

/* An unreadable subdirectory keeps the rest of the corpus, and its reason leaves with the caller (§∅). */
function walk(d, o = [], errs = []) {
  try {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, o, errs);
      else o.push({ p, size: st.size });
    }
  } catch (e) {
    errs.push({ dir: d, reason: (e && e.code) || (e && e.message) || 'unknown' });
  }
  return o;
}
/* THE LISTER IS THE POPULATION RULE, AND IT CARRIES A NAME ON PURPOSE. `snapshotEntries` publishes
   `rule: null` for an inline arrow (`corpus-scope.mjs:329`), which would state that nobody chose the
   rule this run applied. The unit is a FILE, not a night: `--dir` is a capture tree and not the
   `YYYY-MM-DD` root `snapshotNights` reads, so a night snapshot here would manufacture a population.
   🔴 IT MUST NOT SWALLOW AN UNREADABLE ROOT. `walk` catches every error, so a root nobody can open
   returns `[]`, and the snapshot would then publish `n: 0` — a MEASUREMENT of zero over a directory
   nothing read (§∅). The root's own readdir runs outside that catch, so the snapshot reports
   `ok: false` with the reason instead. */
/* 🔴 AND IT COUNTS A RECORDING ONCE. `uploads/captures/` and `uploads/vigil-archive/captures/` hold
   two copies of the capture tree as separate files on separate shares, so a `realpath` dedup does
   not see the twin. A lister that offers paths publishes a POPULATION of paths: measured
   2026-11-04 under the primary uploads root, 1,568 distinct Verity PPG recordings sit at 2,816
   paths. The identity rule is the shared one — (basename, byte size), lexicographically first path
   wins, every dropped twin named (`dedupeByIdentity`, with its measurement above it in
   `corpus-scope-core.mjs`). Row 2026-11-05-ppg-foot-consensus-offers-one-capture-many-times. */
function listDevicePpg(root) {
  readdirSync(root);
  return dedupeByIdentity(walk(root).filter((f) => PPG_RE.test(f.p))).kept.map((f) => relative(root, f.p));
}

const snap = snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT });
/* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Reading a night of PPG takes long
   enough for a commit to land in this worktree, and Node loaded this module at the start. */
const commitOf = gitCommitOf(ROOT);
const walkErrs = [];
const all = walk(DIR, [], walkErrs);
if (walkErrs.length)
  console.error(
    `  ∅ ${walkErrs.length} directory(ies) the walk could not read: ${walkErrs
      .slice(0, 4)
      .map((e) => `${e.dir} (${e.reason})`)
      .join(' · ')}${walkErrs.length > 4 ? ` · … (+${walkErrs.length - 4})` : ''}`
  );
/* ── THE CAP IS NAMED FOR NIGHTS, SO IT SELECTS NIGHTS ────────────────────────────────────────────
   Row 2026-11-05-three-more-max-nights-caps-still-cut-files: this line sorted the matched files by
   descending SIZE and sliced `--max-nights` of them, so the flag kept the LONGEST captures, the
   subsample was biased toward long wear, and one night split across two captures spent two of the
   budget. The rule, the night shift and the head probe live in `corpus-scope-core.mjs` with the
   measurements behind them; what belongs here is the parser the head is read through.

   THE PROBE'S SIDECAR READ IS NOT TALLIED. `runsOf` at :69 is the tallied reader, and the tally
   describes the streams this run SCORED — a candidate the cap drops is not one of them (§∅). */
const headNightKey = headNightKeyWith({
  parse: (t, o) => {
    const rt = o && o.runsText;
    return rt ? P.parsePPG(t, { runsText: rt }) : P.parsePPG(t);
  },
  runsOf: (path) => readRunsSidecar(path, 'PPG').runsText
});
/* THE SCORING LEG APPLIES THE IDENTITY RULE BEFORE THE CAP, not after. The cap selects nights out
   of what it is offered, so a capture both trees hold would spend two of the budget and then carry
   two votes into the pooled medians — the pooled figure would weight a recording by how many roots
   hold it. `offer.dropped` and `offer.conflicts` go out by name in `printPopulation`, because a
   COUNT of removals names nothing to chase. */
const offer = dedupeByIdentity(all.filter((f) => PPG_RE.test(f.p)));
const _cap = capByNights(offer.kept, MAX_NIGHTS, headNightKey);
const ppgs = _cap.kept;
/* The reference side is held in the same two trees, so it takes the same rule. A duplicate here
   would not double a vote, because the pairing picks one — it would make WHICH copy paired depend
   on walk order. The rule's lexicographically-first path makes that deterministic. */
const ecgOffer = dedupeByIdentity(all.filter((f) => /H10.*_ECG\.txt$/i.test(f.p)));
const ecgs = ecgOffer.kept;

console.log('PPGDEX-ALGORITHM-DEEP-DIVE §6 · E-1 — foot-domain consensus vs the shipped peak vote');
console.log(`device: ${DEVICE}   foot tol: ±${TOL_MS} ms   min agree: ${MIN_AGREE}/3   ${SLEEP_ONLY ? '(only recordings inside a sleep window)' : '(all recordings)'}\n`);
console.log('file                                    nCh  drop_pk%  drop_ft%  PPV_pk%  PPV_ft%  rec_pk%  rec_ft%  jit_pk  jit_ft');

// Score one beat train (absolute ms) against the ECG, epoch by epoch.
function score(beatMs, eBeats, lo, hi) {
  const ppv = [],
    rec = [],
    jit = [];
  for (let t = lo; t + EPOCH_MS <= hi; t += EPOCH_MS) {
    const fe = beatMs.filter((x) => x >= t && x < t + EPOCH_MS);
    const eeIn = eBeats.filter((x) => x >= t && x < t + EPOCH_MS);
    const ee = eBeats.filter((x) => x >= t - MAX_LAG_MS && x < t + EPOCH_MS + MAX_LAG_MS);
    if (fe.length < 60 || ee.length < 60) continue;
    const coarse = envelopeLagMs(hrEnvelope(fe, t, t + EPOCH_MS), hrEnvelope(ee, t, t + EPOCH_MS));
    if (!coarse) continue;
    const lag = refineLagByMatch(fe, ee, coarse.lagMs);
    const pairs = matchBeats(fe, ee, lag.lagMs);
    ppv.push(pairs.length / fe.length); // of what we reported, how much was real
    if (eeIn.length) rec.push(pairs.length / eeIn.length); // of what was there, how much we found
    const j = ppiJitterMs(fe, ee, pairs);
    if (j) jit.push(j.sd);
  }
  return ppv.length ? { ppv: median(ppv), rec: rec.length ? median(rec) : null, jit: jit.length ? median(jit) : null, eps: ppv.length } : null;
}

/* Cheap filename pre-filter: an ECG whose name stamp sits further than OVERLAP_MAX_GAP_MS from the
   PPG start cannot overlap it. A file without a parseable stamp is NOT rejected — it falls through to
   the full parse, so the filter can only save work there, never silently drop a pair.

   THE BOUND HAS TO EXCEED THE MEASURED NAME ERROR, and a 12 h bound did not. §4 ranks the filename
   as anchor source (2), and the row `2026-09-22-filename-stamp-still-wrong-for-other-consumers`
   measured captures whose name sits up to 18.7 h from their own first data row. A name that wrong
   read as a different night here, so the pair was dropped — which is the one case the old comment
   promised could not happen. 24 h is the bound `dex-ingest.js` already applies to the same question
   (`PICK_MAX_GAP_MS`), and over the 591 ECG files that carry a name stamp in this corpus the worst
   error measures 2.41 h (median 36.7 s, 2 files over 5 min, none at 12 h). So the widening costs no
   work today and removes the case the promise could not cover. */
const OVERLAP_MAX_GAP_MS = 24 * 3600 * 1000;
const stampOf = (p) => {
  /* Both stamp layouts, and the validation this used to skip, come from `DexClock.fileStamp` — §4's
     anchor source (2), with one owner. The `Date.UTC` over digit slices that stood here built an
     instant out of components nothing had range-checked, which §2.7 forbids: a filename run of
     `20261332999999` rolls to 2027-02-01 rather than refusing. */
  const r = DexClock.fileStamp(p);
  return r ? r.tMs : null;
};
const plausiblyOverlaps = (p, t0) => {
  const t = stampOf(p);
  return t == null || Math.abs(t - t0) < OVERLAP_MAX_GAP_MS;
};
const _ecgMemo = new Map();
function ecgCache(p) {
  if (_ecgMemo.has(p)) return _ecgMemo.get(p);
  let v = null;
  try {
    const eTxt = readFileSync(p, 'utf8');
    const eRuns = runsOf(p, 'ECG');
    const er = eRuns ? E.parseECG(eTxt, { runsText: eRuns }) : E.parseECG(eTxt);
    const eres = E.analyze(er);
    if (er.t0Ms != null && eres.peaks) {
      const bp = E.bandpass(er.int16, er.fs);
      /* The R-peak times come from the one shared function, and the axis stays `linear`, which is
     byte-identical to the private index form this tool held. The module reserves each
     tool's DEFAULT for an owner and PAT-program decision, because a flip moves every number that
     tool published, and the deep-dive brief quotes these. So the route lands and the flip waits for
     that word, with the axis now requestable through the one copy. */
      v = {
        lo: er.t0Ms,
        hi: er.t0Ms + (er.durSec || 0) * 1000,
        /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
           This consensus run pins the axis at the call site and offers no `--ecg-axis` front door.
           The axis is `linear`, pinned here, so a flip of the program default leaves every number
              this tool published where it is. */
        beats: Array.from(rPeakTimesOnAxis(er, Float64Array.from(refinePeaks(bp, eres.peaks)), { axis: 'linear' }))
      };
    }
  } catch (_x) {
    v = null;
  }
  _ecgMemo.set(p, v);
  return v;
}

const rows = [];
for (const f of ppgs) {
  let rec0;
  try {
    const pTxt = readFileSync(f.p, 'utf8');
    const pRuns = runsOf(f.p, 'PPG');
    rec0 = pRuns ? P.parsePPG(pTxt, { runsText: pRuns }) : P.parsePPG(pTxt);
  } catch (e) {
    /* A file that did not parse is a removal with a cause, never a silent gap (Shrike 610 S3). */
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: 0, skip: `parse failed — ${(e && e.message) || e}` });
    continue;
  }
  if (rec0.t0Ms == null || !rec0.ch || !rec0.ch.length) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: 0, skip: 'no start stamp or no channel' });
    continue;
  }
  /* `isSleepNight` refuses a non-finite duration itself, so an absent one never reads as 0 s. */
  if (SLEEP_ONLY && !isSleepNight(rec0.t0Ms, rec0.durSec)) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: 0, skip: 'outside the sleep window (--sleep-only)' });
    continue;
  }

  const keepIdx = P.distinctChannelIdx(rec0.ch);
  const nChDistinct = keepIdx.length;
  if (nChDistinct < 2) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: nChDistinct, skip: 'single-channel — no vote to improve' });
    continue;
  }
  // rec.gap is a finger-site sentinel concept; a record carrying one needs analyze()'s hold-over,
  // which is not exported. Rather than approximate it, such a record is reported and skipped.
  if (rec0.gap) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: nChDistinct, skip: 'sentinel gaps — needs analyze() hold-over' });
    continue;
  }
  const perChannel = keepIdx.map((c) => P.detectChannel(rec0.ch[c], rec0.fs));
  const sel = P.pickChannel(rec0);
  /* ∅ `Math.max(0, -1)` MADE CHANNEL 0 THE REFERENCE whenever `pickChannel` named a channel that
     `distinctChannelIdx` had dropped, and the row then claimed a reference it did not use (Shrike
     465, minor 1). Both variants shift together, so the comparison survives; the disclosure did not. */
  /* The binding stays spelled `Math.max(0, keepIdx.indexOf(sel.idx))`, with the fallback read a
     second time beside it: `tools/consensus-refpick-dissent.mjs` names each call site's reference
     rule by reading this line, and a `refRaw` indirection reads as a rule that scan cannot name. */
  const refIdx = Math.max(0, keepIdx.indexOf(sel.idx));
  const refFellBack = keepIdx.indexOf(sel.idx) < 0;

  // ── variant A: the shipped peak vote (feet re-derived on the reference channel)
  const signs = perChannel.map((pc) => pc.sign);
  const pkOff = peakOffsetsMs(perChannel, rec0.fs);
  /* Apply the SHIPPED consensus-polarity pass (E-5) before scoring, mirroring analyze(). Without this
     the tool measures the RAW per-channel detection and reports a split that the pipeline already
     resolves — which is exactly how it read after E-5 landed, until this line was added. `signs`/`pkOff`
     above are captured BEFORE the pass on purpose: they are the diagnosis, and `polarityCorrected`
     records whether the shipped code fixed it. */
  const polarityCorrected = typeof P.applyConsensusPolarity === 'function' ? P.applyConsensusPolarity(perChannel, (i, sgn) => P.detectChannel(rec0.ch[keepIdx[i]], rec0.fs, sgn), rec0.fs) : 0;
  const pkOffAfter = peakOffsetsMs(perChannel, rec0.fs);
  const consA = P.consensusBeats(perChannel, refIdx, rec0.fs);
  /* The operative defect is a peak DISPLACEMENT, not a sign difference per se: one night in this
     corpus has divergent signs with peaks still aligned (kept3/3 > 0). So flag on the offset and
     report the sign beside it, rather than treating the two as the same condition. */
  const offsetSplit = pkOff.some((o) => o != null && Math.abs(o) > TOL_MS);
  // ── variant B: E-1 foot-domain vote
  const consB = footConsensus(
    perChannel.map((pc) => pc.feet),
    refIdx,
    rec0.fs,
    TOL_MS,
    MIN_AGREE
  );

  if (consB.refused) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: nChDistinct, skip: `foot vote refused — ${consB.refused}` });
    continue;
  }

  const toMs = (fi) => {
    const i0 = Math.floor(fi),
      i1 = Math.min(rec0.n - 1, i0 + 1),
      fr = fi - i0;
    if (!(i0 >= 0 && i0 < rec0.n)) return null;
    return rec0.t0Ms + (rec0.relSec[i0] * (1 - fr) + rec0.relSec[i1] * fr) * 1000;
  };
  const beatsA = consA.feet.map(toMs).filter((x) => x != null);
  const beatsB = consB.feet.map(toMs).filter((x) => x != null);
  /* A SILENT `continue` LEAVES THE FILE OUT OF BOTH THE SCORED SET AND THE SKIP LIST, so the run
     reports neither the night nor a reason for its absence (Shrike 465, the uniform-treatment
     minor). Each removal below now names itself in the same ⊘ list as the two above. */
  if (beatsA.length < 100 || beatsB.length < 100) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: nChDistinct, skip: `under 100 beats on a variant — peak ${beatsA.length}, foot ${beatsB.length}` });
    continue;
  }

  // pair the best-overlapping H10 ECG.
  //   Two costs are avoided here, and they matter: the corpus holds 419 ECG files, so parsing every
  //   one for every PPG night is O(nights x files) and dominated everything else. (1) The filename
  //   stamp gives a cheap pre-filter — an ECG that starts >12 h from the PPG cannot overlap it, and
  //   rejecting those costs a regex instead of a parse. (2) Survivors are parsed ONCE and cached by
  //   path, keeping only what scoring needs (refined beat times + window), not the int16 waveform.
  const fw = [rec0.t0Ms, rec0.t0Ms + (rec0.durSec || 0) * 1000];
  let best = null;
  for (const e of ecgs) {
    if (!plausiblyOverlaps(e.p, fw[0])) continue;
    const c = ecgCache(e.p);
    if (!c) continue;
    const ov = Math.min(fw[1], c.hi) - Math.max(fw[0], c.lo);
    if (ov > EPOCH_MS && (!best || ov > best.ov)) best = { ov, c };
  }
  if (!best) {
    rows.push({ rec: relative(DIR, f.p), name: f.p.split('/').pop().slice(0, 38), nCh: nChDistinct, skip: 'no H10 ECG overlaps this recording by more than one epoch' });
    continue;
  }
  const eBeats = best.c.beats;
  const lo = Math.max(fw[0], best.c.lo),
    hi = Math.min(fw[1], best.c.hi);

  const sA = score(beatsA, eBeats, lo, hi);
  const sB = score(beatsB, eBeats, lo, hi);
  if (!sA || !sB) {
    rows.push({
      rec: relative(DIR, f.p),
      name: f.p.split('/').pop().slice(0, 38),
      nCh: nChDistinct,
      skip: `scoring returned nothing on a variant — peak ${sA ? 'scored' : 'null'}, foot ${sB ? 'scored' : 'null'}`
    });
    continue;
  }

  const dropA = consA.nDropped + consA.kept22 + consA.kept33 ? (100 * consA.nDropped) / (consA.nDropped + consA.kept22 + consA.kept33) : null;
  const dropB = consB.nClusters ? (100 * consB.nDropped) / consB.nClusters : null;
  const row = {
    rec: relative(DIR, f.p),
    name: f.p.split('/').pop().slice(0, 38),
    nCh: nChDistinct,
    dropA,
    dropB,
    ppvA: sA.ppv * 100,
    ppvB: sB.ppv * 100,
    recA: sA.rec == null ? null : sA.rec * 100,
    recB: sB.rec == null ? null : sB.rec * 100,
    jitA: sA.jit,
    jitB: sB.jit,
    offs: consB.offsets,
    refFellBack,
    signs,
    pkOff,
    pkOffAfter,
    polarityCorrected,
    kept33after: 0,
    offsetSplit,
    signSplit: new Set(signs).size > 1,
    kept33: consA.kept33
  };
  rows.push(row);
  const n = (v, d = 2) => (v == null ? '  n/a' : v.toFixed(d));
  console.log(
    `${row.name.padEnd(40)} ${String(nChDistinct).padStart(2)}  ${n(dropA).padStart(7)}  ${n(dropB).padStart(8)}  ${n(row.ppvA).padStart(6)}  ${n(row.ppvB).padStart(7)}  ${n(row.recA).padStart(6)}  ${n(row.recB).padStart(7)}  ${n(row.jitA).padStart(6)}  ${n(row.jitB).padStart(6)}`
  );
}

const scored = rows.filter((r) => !r.skip && r.jitA != null && r.jitB != null);
const skipped = rows.filter((r) => r.skip);
console.log('');
for (const s of skipped) console.log(`  ⊘ ${s.name}  (${s.nCh} distinct ch) — ${s.skip}`);
/* THE SET MAY HAVE MOVED WHILE THIS RAN, and the closing walk is what says so. Without it a result
   that moved because the tree gained a capture is indistinguishable from one that moved because a
   file changed. */
const population = populationVerdict(snap, snapshotEntries(DIR, { list: listDevicePpg, unit: PPG_UNIT }), {
  commit: commitOf.commit,
  commitReason: commitOf.reason,
  tool: 'tools/ppg-foot-consensus-e1.mjs',
  evidence: ['tools/ppg-foot-consensus-e1.mjs', 'tools/corpus-scope.mjs']
});

/* THE OTHER HALF OF THE POPULATION. The verdict above is about MOVEMENT — what arrived or left while
   the run read. It says nothing about the offered files this run did not score, and a COUNT of them
   names nothing to chase, so the removals go out by name. Both causes land here: the `--max-nights`
   cap and the per-file skips. */
function printPopulation() {
  console.log(
    `\n  population: ${population.status} — ${population.population.checked} offered ${snap.unit} the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(
    `  identity rule (basename, size): ${offer.kept.length} distinct recording(s) over ${offer.kept.length + offer.dropped.length} offered path(s), ${offer.dropped.length} second copy/copies dropped${
      offer.dropped.length
        ? `, by name: ${offer.dropped
            .slice(0, 4)
            .map((q) => relative(DIR, q))
            .join(' · ')}${offer.dropped.length > 4 ? ` · … (+${offer.dropped.length - 4})` : ''}`
        : ''
    }${offer.conflicts.length ? ` · ${offer.conflicts.length} basename(s) kept twice because the sizes differ: ${offer.conflicts.slice(0, 4).join(' · ')}` : ''}`
  );
  console.log(`  reference side: ${ecgOffer.kept.length} distinct ECG recording(s), ${ecgOffer.dropped.length} second copy/copies dropped`);
  console.log(`  the read scored ${scored.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  const missed = notCovered(snap, scored, { key: 'rec' });
  if (missed.length) console.log(`  it removed ${missed.length}, by name: ${missed.slice(0, 8).join(' · ')}${missed.length > 8 ? ` · … (+${missed.length - 8})` : ''}`);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The unit here is a RECORDING, not a night,
     and the printed count is what a reader takes away, so it is handed over. A second path keyed to
     one recording would make that length exceed the distinct count, and this is where it says so. */
  coverageIdentity(snap, scored, missed, { key: 'rec', printedScored: scored.length });
  /* THE CAP'S OWN UNIT, STATED. The old line said `largest first` over a count of files under a flag
     named for nights, which describes two different selections at once. */
  if (ppgs.length < snap.n)
    console.log(
      `  the --max-nights ${MAX_NIGHTS} cap kept ${_cap.keptNights.length} of ${_cap.nights.length} dated night(s), earliest first, whole nights only · ${snap.n - ppgs.length} offered file(s) left` +
        (_cap.droppedNights.length ? ` · nights left by name: ${_cap.droppedNights.slice(0, 8).join(' · ')}${_cap.droppedNights.length > 8 ? ` · … (+${_cap.droppedNights.length - 8})` : ''}` : '') +
        (_cap.undated.length ? ` · ∅ ${_cap.undated.length} candidate head(s) carried no clock, offered after every dated night, ${_cap.keptUndated.length} read` : '')
    );
  /* PASSING THE SIDECAR IS NOT REPORTING ITS ABSENCE (§∅). `null` over an empty tally, because four
     zeros read exactly like a sweep where every sidecar was there. */
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* 🔴 A RUN THAT SCORED NOTHING STILL OWES ITS POPULATION. The early exit below used to be the only
   line such a run printed, so the one case where the population is the whole story was the one case
   that reported none. */
if (!scored.length) {
  console.log(`\nno ${PPG_UNIT} scored — E-1 cannot be adjudicated on this corpus.`);
  printPopulation();
  const e1 = emitE1(e1Verdict(rows, scored, { tool: 'tools/ppg-foot-consensus-e1.mjs', commit: commitOf.commit, ...(commitOf.commit ? {} : { commitReason: commitOf.reason }) }));
  process.exit(exitFor(e1.status));
}
const col = (k) => scored.map((r) => r[k]).filter((v) => v != null);
/* Each median carries its own n: a null column drops a file on one variant only (Shrike 610 F2). */
const fmt = (a, d = 2) => (a.length ? `median ${median(a).toFixed(d)}  IQR ${quantile(a, 0.25).toFixed(d)}–${quantile(a, 0.75).toFixed(d)}  n=${a.length}` : 'n/a  n=0');
console.log(`\n${scored.length} ${PPG_UNIT} scored\n`);
console.log(`  1-of-3 drop rate   peak vote  ${fmt(col('dropA'))} %`);
console.log(`                     FOOT vote  ${fmt(col('dropB'))} %`);
console.log(`  PPV @75 ms         peak vote  ${fmt(col('ppvA'))} %`);
console.log(`                     FOOT vote  ${fmt(col('ppvB'))} %   <- must NOT fall`);
console.log(`  recall of R-peaks  peak vote  ${fmt(col('recA'))} %`);
console.log(`                     FOOT vote  ${fmt(col('recB'))} %`);
console.log(`  PPI-jitter sd      peak vote  ${fmt(col('jitA'))} ms`);
console.log(`                     FOOT vote  ${fmt(col('jitB'))} ms   <- the currency (§3)`);

const dPPV = median(col('ppvB')) - median(col('ppvA'));
const dJit = median(col('jitB')) - median(col('jitA'));
const dDrop = median(col('dropB')) - median(col('dropA'));
console.log(`\n  Δ median   drop ${dDrop >= 0 ? '+' : ''}${dDrop.toFixed(2)} pp   PPV ${dPPV >= 0 ? '+' : ''}${dPPV.toFixed(2)} pp   jitter ${dJit >= 0 ? '+' : ''}${dJit.toFixed(2)} ms`);
console.log(`\n  E-1 verdict: ${dPPV >= -0.5 && dDrop < 0 ? 'drop rate recovered without a PPV cost' : dPPV < -0.5 ? 'PPV FELL — E-1 fails its own precondition' : 'no drop-rate recovery'}`);
const split = scored.filter((r) => r.offsetSplit);
const signOnly = scored.filter((r) => r.signSplit && !r.offsetSplit);
console.log(`\n  CHANNEL PEAK-OFFSET SPLIT: ${split.length} of ${scored.length} ${PPG_UNIT} — one LED lands off the vote window`);
for (const r of split) {
  console.log(`    ${r.name.padEnd(40)} sign ${r.signs.join('/')}  peak offset vs ch0 (ms) ${r.pkOff.map((o) => (o == null ? 'n/a' : o.toFixed(1))).join('/')}  kept3/3=${r.kept33}`);
}
if (split.length) {
  const fixed = split.filter((r) => r.polarityCorrected > 0 && r.kept33 > 0).length;
  console.log(`    ^ diagnosed BEFORE the shipped consensus-polarity pass (E-5); ${fixed} of ${split.length} resolved by it`);
  console.log('      (kept3/3 > 0 after correction). A row still reading kept3/3 = 0 here would be a');
  console.log('      REGRESSION — the pass exists precisely to make that impossible.');
  console.log(`    A further ${signOnly.length} ${PPG_UNIT} differ in SIGN with peaks still aligned — so an inverted`);
  console.log('    sign is correlated with, but not sufficient for, the failure.');
}
console.log(
  `  Per-file median inter-channel foot offsets (samples): ${scored
    .map((r) => (r.offs || []).map((o) => (o == null ? 'n/a' : o.toFixed(1))).join('/'))
    .slice(0, 6)
    .join('  ')}`
);
console.log('\n  Reminder: a variant that recovers beats but raises jitter has NOT helped — RMSSD promotion');
console.log('  is jitter-bound (§3: finger 8.16 ms / wrist 8.36 ms against a 4.98 ms bar for 2 % bias).');

printPopulation();
const e1 = emitE1(e1Verdict(rows, scored, { tool: 'tools/ppg-foot-consensus-e1.mjs', commit: commitOf.commit, ...(commitOf.commit ? {} : { commitReason: commitOf.reason }) }));
process.exitCode = exitFor(e1.status);
