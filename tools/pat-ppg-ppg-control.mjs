#!/usr/bin/env node
/*
 * tools/pat-ppg-ppg-control.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE POSITIVE CONTROL THE PAT WORK NEVER HAD — O2Ring FINGER pulse vs Verity pulse.
 *
 * ⚠️ SENSOR PLACEMENT IS PART OF THE RESULT AND MUST BE STATED. On this corpus the ring is on the
 * RIGHT INDEX FINGER and the Verity on the LEFT ANKLE (confirmed by the wearer 2026-08-04). That is
 * not a short wrist->finger hop: it is UPPER LIMB vs LOWER LIMB, ~60-80 cm of arterial path versus
 * ~100-120 cm. The pulse reaches the finger FIRST and the ankle tens of ms later, so the expected lag
 * is POSITIVE and of order 20-90 ms — which is what six nights measure (+23 +35 +43 +53 +72 +81 ms).
 * A NEGATIVE lag is anatomically impossible here and condemns the pair on sign alone, independently
 * of its coupling ratio (2026-07-18: -121 ms, ratio 0.11).
 *
 * This geometry is the basis of brachial-ankle pulse wave velocity (baPWV): with the path-length
 * difference measured, transit difference gives a velocity, an established arterial-stiffness marker.
 * Re-deriving that is out of scope here — but do not re-label these sites without re-reading the sign.
 *
 * Every PAT verdict in this repo has been ECG->pulse, and every one has been retracted or declared
 * unquotable (PAT-UNDER-PERBLOCK-ALIGNMENT §3c.5, PAT-NO-VALID-ANCHOR's ⚠). A negative there has two
 * incompatible readings and no way to choose between them: the physiology is unrecoverable, or the
 * cross-device machinery does not work. Nothing in that design can tell them apart.
 *
 * Two PPG streams can. Both sites see the SAME cardiac cycle, separated only by a peripheral transit
 * difference, so coupling must be strong and obvious. Same host, same daemon, same beat detector on both
 * sides, no ECG detector involved (which fails plausibility on half the ring corpus).
 *
 *   COUPLED   -> the machinery works; an ECG->pulse null is about the ECG leg or the physiology.
 *   NOT       -> the machinery is broken, and NO PAT verdict from this repo means anything, negative
 *                or positive. That is the more valuable outcome, and the one §3d.1 predicts when it
 *                finds ACC alignment HURTS by +23 to +53 points.
 *
 * THE WINDOW IS THE ONE THING THAT MUST CHANGE. `rawLags` accepts only [PHYS_LO=200, PHYS_HI=650] ms,
 * tuned for ECG->pulse. Wrist->finger is tens of ms, so reusing that window returns a null BY
 * CONSTRUCTION. This uses a symmetric window and lets the strict statistic's leave-one-block-out
 * centre locate the true offset — which is what it exists to do, and it absorbs the unknown constant
 * delta exactly as in the sibling tools.
 *
 * PAIR SELECTION IS STILL UNPRINCIPLED (§3c.4: longest is arbitrary, highest-scoring is circular, and
 * §3d showed there is no quality feature to select on). So this tool scores EVERY candidate pair and
 * reports the RANGE, never a single number. A control does not need an unbiased point estimate — it
 * needs to know whether coupling is detectable AT ALL, and the maximum over pairs answers that.
 *
 *   node tools/pat-ppg-ppg-control.mjs --dir <captures root> [--night 2026-08-03] [--surrogates 100]
 */
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { dissentStampOf, dissentTallyLine, refpickOf, refpickTallyLine } from './consensus-dissent-core.mjs';
import { loadDsps, getDsps, median, quantile, BIN_MIN } from './pat-matchrate-strict.mjs';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { coverageIdentity, gitCommitOf, notCovered, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const DIR = arg('--dir', null);
const ONLY = arg('--night', null);
const N_SURR = +arg('--surrogates', 100);
const WIN_MS = +arg('--window', 400); // symmetric search: wrist->finger is tens of ms, not 200-650
const STRICT_W_MS = 40;
const RATE_LO = 30,
  RATE_HI = 120;
/* AXIS — host | grid. The whole point of the A/B (this brief's Done-when 1): coupling grouped perfectly
   by the ring's axis provenance, drawn grids coupling and host-measured axes failing, which is backwards
   for a physiological result. `host` uses parsePPG's relSec (device ns, host-disciplined via hostAxis).
   `grid` forces index/fs — the drawn axis, a uniform `index x constant`. Coupling ONLY on grid means the
   agreement is an artifact of regularity; coupling on BOTH with more scatter on host means the per-frame
   re-anchor jitter is the term, and that is a capture-path finding rather than an analysis one. */
const AXIS = arg('--axis', 'host');
/* THE TWO SITES, MATCHED BY DEVICE NAME — and `RE_ANKLE` must never relax to a bare `_PPG.txt`.
   Both sites write `*_PPG.txt`, so a bare suffix match returns the RING for both legs and the tool
   silently correlates the finger with ITSELF: guaranteed coupling, zero information, and a positive
   control that can only ever pass. That is the same failure the sibling records at `RE_RING`
   ("the sibling's fallback to any `_PPG.txt` is exactly how the wrist got measured while the finger
   question was being asked"), and in a CONTROL it is worse — a control that cannot fail is not one.
   `RE_ANKLE` is named for the SITE, not the limb: the Verity is on the LEFT ANKLE on this corpus
   (#936, wearer-confirmed 2026-08-04). The identifier it replaces, `RE_WRIST`, encoded the wrong
   anatomy AND was never defined in any revision — see the §NEVER-RAN note in the header. */
const RE_RING = /o2ring.*_PPG\.txt$/i; // FINGER — Wellue_O2Ring-S_<sn>_<stamp>_PPG.txt
const RE_ANKLE = /(?:veritysense|polar_sense).*_PPG\.txt$/i; // ANKLE — Polar_VeritySense_<id>_<stamp>_PPG.txt
/* SCATTER mode — the only statistic comparable with the PAT family's 84-99 ms.
   PAT-VERDICT-CONSOLIDATED §5: strictMatchRate.residIQR is an IQR over ONLY the residuals its own
   ±40 ms window accepted, so it reads 31-44 ms regardless of signal and must never be compared to the
   60 ms bar. This computes the honest quantity instead: pair every beat inside a wide window, subtract
   the median lag WITHIN EACH WINDOW (so the unknown constant delta and any slow wander are removed by
   construction, exactly as the family's offset-free legs do), then take the IQR over ALL residuals —
   accepted and rejected alike. That number is what `pat-gate.js`'s <=60 ms bar is written against. */
const SCATTER = argv.includes('--scatter');
const WIN_MIN = +arg('--win-min', 60); // the family's 60-min windows
const BLOCK_MS = BIN_MIN * 60000;

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────────────
   Row 2026-10-17-sample-parsers-called-without-their-sidecar: this tool read a night's samples and
   none of the box's `…RUNS.txt` validity, so a blanking run the box recorded reached the detectors
   below as signal — a flat rail is a plausible diastole, and no reader could tell it from one.
   `readRunsSidecar` names which of four things happened per stream, and the tally prints beside the
   numbers: §∅, reduced coverage annotates, and an ABSENT sidecar is validity UNKNOWN for that
   stream, never a clean one. Most of this corpus predates the writer, so most streams read `absent`
   and parse exactly as they did before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* `runsText` is OPTIONAL and LAST per §🧪, the shape `ppgFootTimes` already ships in this family, so
   a caller that hands over none gets the record this helper has always returned. */
function fiducialTimes(text, runsText) {
  const { PPGDSP } = getDsps();
  const rec = runsText ? PPGDSP.parsePPG(text, { runsText }) : PPGDSP.parsePPG(text);
  if (rec.t0Ms == null) return null;
  const per = rec.ch.map((c) => PPGDSP.detectChannel(c, rec.fs));
  /* CONSENSUS POLARITY — apply BEFORE the reference pick, which is the order `analyze` ships
     (`ppgdex-dsp.js` applies, then picks): a flipped dissenter's peak count moves, so a pick made
     first would ratify a reference chosen under the polarity the device-wide majority overrules.
     The call is a no-op on a unanimous set and on a 1-1 split, so no undissenting night moves. */
  /* ∅ THE RETURN IS THE ONLY RECORD THAT THIS STREAM MOVED, and the signs are read BEFORE the pass:
     after it the dissenter carries the majority sign and every stream reads unanimous (row
     2026-11-04-pat-figures-were-published-under-the-overruled-polarity). Both sides of the control
     are PPG, so both sides carry a stamp and the pooled line counts each stream once. */
  const vote = PPGDSP.polarityVote(per, rec.fs);
  const polaritySigns = vote.signs;
  const polarity = dissentStampOf(
    polaritySigns,
    PPGDSP.applyConsensusPolarity(per, (i, sgn) => PPGDSP.detectChannel(rec.ch[i], rec.fs, sgn), rec.fs),
    vote.maj
  );
  /* The reference pick, NAMED at the site so the census reads a declaration rather than a loop
     shape, and a tie stops hiding: `consensus-dissent-core.mjs#refpickOf`. Same pick. */
  const refpick = refpickOf(per, 'peak-argmax');
  const refIdx = refpick.idx;
  /* @polarity-decision applies
     The control’s Verity pulse train now rides the device-wide majority. */
  const cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);
  const rel = rec.relSec;
  const at =
    AXIS === 'grid'
      ? (idx) => rec.t0Ms + (idx / rec.fs) * 1000 // the DRAWN axis: index x constant
      : (idx) => {
          // feet are FRACTIONAL (refineFeet interpolates sub-sample)
          const lo = Math.floor(idx),
            hi = Math.min(lo + 1, rel.length - 1),
            f = idx - lo;
          return rec.t0Ms + (rel[lo] + (rel[hi] - rel[lo]) * f) * 1000;
        };
  const t = Array.from(cons.feet, at)
    .filter(isFinite)
    .sort((a, b) => a - b);
  return { t0Ms: rec.t0Ms, durSec: rec.durSec, times: t, site: rec.site, polarity, polaritySigns, refpick };
}

/* Nearest counterpart within +-WIN_MS, signed. Symmetric because neither device is known to lead. */
function signedLags(A, B) {
  const out = [];
  let j = 0;
  for (const a of A) {
    while (j < B.length && B[j] < a - WIN_MS) j++;
    let bestIdx = -1,
      bestAbs = Infinity;
    for (let k = j; k < B.length && B[k] <= a + WIN_MS; k++) {
      const d = Math.abs(B[k] - a);
      if (d < bestAbs) {
        bestAbs = d;
        bestIdx = k;
      }
    }
    if (bestIdx >= 0) out.push({ t: a, lag: B[bestIdx] - a });
  }
  return out;
}

/* Leave-one-block-out acceptance, identical in spirit to strictMatchRate: a block's centre is the
   median lag of every OTHER block, so a stream pair with no real relationship has no centre that
   generalises and cannot self-confirm. */
function strictRate(lags, nA) {
  if (!lags.length) return { rate: NaN, resid: NaN, blocks: 0 };
  const t0 = lags[0].t;
  const by = new Map();
  for (const e of lags) {
    const b = Math.floor((e.t - t0) / BLOCK_MS);
    if (!by.has(b)) by.set(b, []);
    by.get(b).push(e.lag);
  }
  const keys = [...by.keys()];
  if (keys.length < 2) return { rate: NaN, resid: NaN, blocks: keys.length };
  let kept = 0;
  const resid = [];
  for (const e of lags) {
    const b = Math.floor((e.t - t0) / BLOCK_MS);
    const others = [];
    for (const k of keys) if (k !== b) others.push(...by.get(k));
    const c = median(others);
    const d = e.lag - c;
    if (Math.abs(d) <= STRICT_W_MS) {
      kept++;
      resid.push(d);
    }
  }
  return {
    rate: nA ? kept / nA : NaN,
    resid: resid.length ? quantile(resid, 0.75) - quantile(resid, 0.25) : NaN,
    blocks: keys.length
  };
}

function circShift(t, span, frac) {
  const d = span * frac;
  const lo = t[0];
  return t.map((x) => lo + ((x - lo + d) % span)).sort((a, b) => a - b);
}

function biggest(dir, re, n) {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .map((f) => ({ f: join(dir, f), size: statSync(join(dir, f)).size }))
    .sort((a, b) => b.size - a.size)
    .slice(0, n);
}

/* Offset-free scatter: per WIN_MIN window, remove that window's own median lag, pool the residuals. */
function scatterOf(lags) {
  if (!lags.length) return { iqr: NaN, n: 0, windows: 0, med: NaN };
  const t0 = lags[0].t;
  const W = WIN_MIN * 60000;
  const by = new Map();
  for (const e of lags) {
    const w = Math.floor((e.t - t0) / W);
    if (!by.has(w)) by.set(w, []);
    by.get(w).push(e);
  }
  const resid = [];
  const perWin = [];
  for (const [, es] of by) {
    if (es.length < 30) continue; // a window too sparse to have a stable centre
    const c = median(es.map((e) => e.lag));
    perWin.push(
      quantile(
        es.map((e) => e.lag - c),
        0.75
      ) -
        quantile(
          es.map((e) => e.lag - c),
          0.25
        )
    );
    for (const e of es) resid.push(e.lag - c);
  }
  return {
    iqr: resid.length ? quantile(resid, 0.75) - quantile(resid, 0.25) : NaN,
    perWindowIQR: perWin.length ? median(perWin) : NaN,
    n: resid.length,
    windows: perWin.length,
    med: median(lags.map((e) => e.lag))
  };
}

function scorePair(A, B) {
  const t0 = Math.max(A.times[0], B.times[0]);
  const t1 = Math.min(A.times[A.times.length - 1], B.times[B.times.length - 1]);
  const ovl = (t1 - t0) / 60000;
  if (ovl < 10) return null;
  const a = A.times.filter((x) => x >= t0 && x <= t1);
  const b = B.times.filter((x) => x >= t0 && x <= t1);
  const rA = a.length / ovl,
    rB = b.length / ovl;
  if (rA < RATE_LO || rA > RATE_HI || rB < RATE_LO || rB > RATE_HI) return { ovl, skip: `rate ${rA.toFixed(0)}/${rB.toFixed(0)}` };
  const obs = signedLags(a, b);
  if (SCATTER) {
    const sc = scatterOf(obs);
    return { ovl, beatsA: a.length, beatsB: b.length, scatter: sc, medLag: sc.med, ratio: NaN, p: NaN, rate: NaN, chance: NaN };
  }
  const o = strictRate(obs, a.length);
  const span = t1 - t0;
  const ch = [];
  for (let i = 0; i < N_SURR; i++) ch.push(strictRate(signedLags(a, circShift(b, span, (i + 1) / (N_SURR + 1))), a.length).rate);
  const clean = ch.filter(isFinite);
  const m = clean.length ? median(clean) : NaN;
  const p = (clean.filter((x) => x >= o.rate).length + 1) / (clean.length + 1);
  return {
    ovl,
    beatsA: a.length,
    beatsB: b.length,
    medLag: obs.length ? median(obs.map((e) => e.lag)) : null,
    rate: o.rate,
    resid: o.resid,
    blocks: o.blocks,
    chance: m,
    ratio: m > 0 ? o.rate / m : NaN,
    p
  };
}

function main() {
  /* VERDICT-CONTRACT §3b — the ≥50 %-of-nights rule below lives in this code and was never pre-stated in a
     brief before the numbers were on record (PAT-VERDICT-CONSOLIDATED), so the object is UNKNOWN by design
     with the control statistics in `result`; `--verdict-sample` is what the adoption gate reads. */
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample('tools/pat-ppg-ppg-control.mjs'), null, 1));
    process.exit(0);
  }
  if (!DIR || !existsSync(DIR)) {
    console.error('--dir <captures root> required');
    process.exit(2);
  }
  loadDsps();
  /* THE NIGHT RULE IS THE POPULATION RULE, and this control had the one population shape that
     flatters itself: `eligible` below read `nights.length`, which is the list AFTER `--only` cut it.
     So a single-night run reported `1 of 1` and a population that cannot see the set move. The
     snapshot is taken BEFORE the cap, and the cap's cost is named beside it.
     🔴 AN UNREADABLE ROOT REFUSES, IT DOES NOT REPORT ZERO (§∅). `existsSync` above passes a
     directory this process cannot open, and the old `readdirSync` threw on it. The snapshot returns
     `ok: false` with the reason instead, so the refusal is taken here rather than published as
     `0 night(s) offered`. */
  const snap = snapshotNights(DIR);
  if (!snap.ok) {
    console.error(`refused: ${snap.reason} — ${DIR}`);
    process.exit(2);
  }
  const nights = snap.nights.filter((d) => !ONLY || d === ONLY);
  /* 🔴 STAMP THE CODE THAT RAN, NOT THE CODE AT THE END OF THE RUN. Surrogate scoring over a corpus
     takes long enough for a commit to land in this worktree, and Node loaded this module at the
     start. */
  const commitOf = gitCommitOf();
  /* 🔴 A RUN THAT SCORED NOTHING STILL OWES ITS POPULATION. Every line below, the verdict object
     included, sat inside `if (bests.length)`, so the one case where the population is the whole
     story was the one case that reported none. */
  const printPopulation = () => {
    const population = populationVerdict(snap, snapshotNights(DIR), {
      commit: commitOf.commit,
      commitReason: commitOf.reason,
      tool: 'tools/pat-ppg-ppg-control.mjs',
      evidence: ['tools/pat-ppg-ppg-control.mjs', 'tools/corpus-scope-core.mjs']
    });
    console.log(
      `\npopulation: ${snap.n} night(s) offered under the root · ${nights.length} after the --only cap · ${bests.length} scored · movement ${population.status}` +
        (population.reason ? ` — ${population.reason}` : '')
    );
    const populationRule = ruleLine(population);
    if (populationRule) console.log(populationRule);
    console.log(dissentTallyLine(polStamps));
    console.log(refpickTallyLine(pickStamps));
    /* THE OTHER HALF OF THE POPULATION. The verdict is about MOVEMENT; it says nothing about the
       offered nights this run never scored, and a COUNT names nothing to chase. Both causes land
       here: the `--only` cap and the nights holding no ring/ankle pair. */
    const missed = notCovered(snap, bests, { key: 'night' });
    /* THE PRINTED FIGURE ANSWERS TO THE ARITHMETIC (#4506). `bests.length` is the scored count this
       line publishes, so the identity holds it to the members read and stops a run whose offer, scored
       count and missed list cannot all be true at once. */
    coverageIdentity(snap, bests, missed, { printedScored: bests.length });
    if (missed.length) console.log(`  it scored ${missed.length} offered night(s) not at all, by name: ${missed.slice(0, 8).join(' · ')}${missed.length > 8 ? ` · … (+${missed.length - 8})` : ''}`);
    console.log('POPULATION ' + JSON.stringify(population));
  };
  console.log(`FINGER (O2Ring, right index) <-> ANKLE (Verity, left) — axis=${AXIS}`);
  console.log(`symmetric window +-${WIN_MS} ms - strict +-${STRICT_W_MS} ms - ${N_SURR} surrogates - EVERY pair scored\n`);
  if (SCATTER) console.log(`night        pairs  best: ovl  resid  wins  medLag  IQRall  IQRperWin   vs pat-gate 60 ms`);
  else console.log('night        pairs  best: ovl  beatsF  beatsA  medLag  strict chance ratio     p   residIQR');
  console.log('  (medLag = ankle minus finger; POSITIVE is the only anatomically possible sign)');
  console.log('-'.repeat(100));
  const bests = [];
  const allPairs = [];
  /* Every PPG stream this run READ, finger and ankle alike — the tally's population is the streams
     scored, never the nights. */
  const polStamps = [];
  const pickStamps = [];
  const OUT = arg('--json-out', '/tmp/ppg-ppg-control.json');
  for (const n of nights) {
    const dir = join(DIR, n);
    const fs_ = biggest(dir, RE_RING, 3);
    const ws = biggest(dir, RE_ANKLE, 3);
    if (!fs_.length || !ws.length) continue;
    const F = fs_
      .map((c) => {
        try {
          return fiducialTimes(readFileSync(c.f, 'utf8'), runsOf(c.f, 'PPG'));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const W = ws
      .map((c) => {
        try {
          return fiducialTimes(readFileSync(c.f, 'utf8'), runsOf(c.f, 'PPG'));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    for (const r of F) polStamps.push(r.polarity);
    for (const r of W) polStamps.push(r.polarity);
    for (const r of F) pickStamps.push(r.refpick);
    for (const r of W) pickStamps.push(r.refpick);
    let best = null,
      nPairs = 0;
    for (const a of F)
      for (const b of W) {
        const r = scorePair(a, b);
        if (!r || r.skip) continue;
        nPairs++;
        if (SCATTER) {
          /* ENUMERATE, never select. Picking the pair with the LOWEST IQR and then reporting that IQR is
           selection on the outcome — PAT-VERDICT-CONSOLIDATED §5, one level up. Every pair is kept and
           the summary reports the distribution; `best` survives only to anchor the per-night row. */
          if (isFinite(r.scatter?.iqr)) allPairs.push({ night: n, ovl: r.ovl, ...r.scatter });
          if (!best || (isFinite(r.scatter?.iqr) && (!isFinite(best.scatter?.iqr) || r.scatter.iqr < best.scatter.iqr))) best = r;
        } else if (!best || (isFinite(r.ratio) && r.ratio > best.ratio)) best = r;
      }
    if (!best) {
      console.log(`${n}  no scorable pair`);
      continue;
    }
    bests.push({ ...best, night: n });
    writeFileSync(OUT, JSON.stringify(bests, null, 1));
    if (SCATTER) {
      const sc = best.scatter || {};
      console.log(
        `${n}  ${String(nPairs).padStart(5)}  ${best.ovl.toFixed(0).padStart(9)} ${String(sc.n ?? 0).padStart(6)} ` +
          `${String(sc.windows ?? 0).padStart(5)} ${(sc.med ?? NaN).toFixed(0).padStart(7)} ` +
          `${(sc.iqr ?? NaN).toFixed(0).padStart(7)} ${(sc.perWindowIQR ?? NaN).toFixed(0).padStart(10)}   ` +
          `${isFinite(sc.iqr) ? (sc.iqr <= 60 ? 'PASSES <=60 ms' : 'over the 60 ms bar') : 'no usable window'}`
      );
      continue;
    }
    console.log(
      `${n}  ${String(nPairs).padStart(5)}  ${best.ovl.toFixed(0).padStart(9)} ${String(best.beatsA).padStart(7)} ` +
        `${String(best.beatsB).padStart(7)} ${(best.medLag ?? NaN).toFixed(0).padStart(7)} ` +
        `${(best.rate * 100).toFixed(0).padStart(5)}% ${(best.chance * 100).toFixed(0).padStart(5)}% ` +
        `${best.ratio.toFixed(2).padStart(5)} ${best.p.toFixed(3)} ${(best.resid ?? NaN).toFixed(0).padStart(8)}`
    );
  }
  if (bests.length && SCATTER) {
    console.log('-'.repeat(100));
    const iq = allPairs.map((b) => b.iqr).filter(isFinite);
    const pass = iq.filter((x) => x <= 60);
    const weighted = allPairs.filter((b) => b.n >= 1000).map((b) => b.iqr);
    console.log(
      `ALL ${iq.length} PAIRS (enumerated, not selected) - offset-free IQR median ` +
        `${median(iq).toFixed(0)} ms (min ${Math.min(...iq).toFixed(0)}, max ${Math.max(...iq).toFixed(0)}) - ` +
        `${pass.length}/${iq.length} at or under 60 ms`
    );
    if (weighted.length)
      console.log(
        `pairs with >=1000 residuals only (n=${weighted.length}): median ${median(weighted).toFixed(0)} ms - ` + `${weighted.filter((x) => x <= 60).length}/${weighted.length} at or under 60 ms`
      );
    console.log('Comparable with PAT-VERDICT-CONSOLIDATED §3 (84-99 ms, ECG->pulse). This is offset-free by');
    console.log('construction (per-window median removed) and pools ALL residuals, accepted and rejected.');
    printPopulation();
    return;
  }
  if (bests.length) {
    console.log('-'.repeat(100));
    const sig = bests.filter((b) => b.p < 0.05 && b.ratio > 1);
    const validity = validityLine(VALIDITY);
    if (validity) console.log(validity);
    console.log(`${bests.length} night(s) - best-pair ratio median ${median(bests.map((b) => b.ratio)).toFixed(2)} - ` + `${sig.length}/${bests.length} with p<0.05 and ratio>1`);
    console.log(
      sig.length >= bests.length * 0.5
        ? 'CONTROL PASSES: two PPG streams on one host DO couple -> the machinery works.'
        : 'CONTROL FAILS: even two PPG streams on one host do not couple -> the machinery, not the physiology, is the term. NO PAT verdict from this repo is meaningful.'
    );
    console.log('NOTE: best-of-pairs is an UPPER bound (§3c.4) — valid for "is it detectable at all", not for a level.');
    /* The object — UNKNOWN, the control statistics carried verbatim; the in-code ≥50 % rule is reported
       as a field and named in the reason, never promoted to a status. Population = nights with a best pair. */
    printVerdict(
      undeclaredVerdict({
        tool: 'tools/pat-ppg-ppg-control.mjs',
        stat: {
          label: 'finger↔ankle PPG coupling control — best-pair strict-match ratio vs surrogates',
          nights: bests.length,
          medianRatio: +median(bests.map((b) => b.ratio)).toFixed(3),
          significant: sig.length,
          inCodeRulePasses: sig.length >= bests.length * 0.5
        },
        /* `eligible` is what the run OFFERED, read from the snapshot, never the list `--only` left. */
        population: { checked: bests.length, eligible: snap.n },
        evidence: [DIR],
        note: 'the in-code rule (≥ 50 % of nights with p < 0.05 and ratio > 1) is reported as `result.inCodeRulePasses`; it was not pre-stated in a brief'
      })
    );
  }
  printPopulation();
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) main();
export { signedLags, strictRate, scorePair };
