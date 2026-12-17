#!/usr/bin/env node
/*
 * tools/pat-ecg-axis-residual.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * H_axis P1 (PPG-FOOT-PLACEMENT-FOLLOWUPS §1, frozen pre-registration) — anchors only, no oracle.
 *
 * The oracle's ECG train rides `t0Ms + i/fs` (fs at most RATE-corrected); the DSP's own
 * host-disciplined position map `rec.tMsAt(i)` additionally carries the PIECEWISE hostAxis
 * interpolation. Their difference
 *
 *     c(i) = tMsAt(i) − (t0Ms + i/fs·1000)
 *
 * is, by construction, exactly the axis error the current train carries relative to the
 * host-disciplined one — whatever linear part `fs` already absorbed is already subtracted.
 *
 * PREDICTION DERIVED, NOT ASSUMED — and the first derivation was WRONG, caught against the frozen
 * text (kept per report-don't-absorb): R_linear = R_true − c, so the measured lag
 * f − R_linear = lag_true + c — INFLATED by c, not deflated. The halves-mode shift is therefore
 *
 *     Δmode_pred = mean_B(c) − mean_A(c)        (A = 1st scored half, B = 2nd; Δmode = modeB−modeA)
 *
 * which is exactly the frozen §1 wording ("mean over the 2nd scored half − mean over the 1st");
 * this tool's first commit computed the negation and disagreed with its own pre-registration.
 *
 * evaluated over the oracle's own overlap split (same lo/mid/hi rule as `oracleNight`,
 * re-stated here because that function does not export its split).
 *
 * P1 verdict inputs (frozen): |Δmode − Δmode_pred| ≤ 30 ms, sign included, on ≥3 of 4 signal
 * nights, against #2044's published Δmode = −80 / −120 / +100 / +150 ms
 * (2026-07-24 · 08-12 · 08-17 · 08-18). This tool prints the prediction and diagnostics
 * (tMsCorrected · independent · maxStepMs · c-range); the comparison lives in the brief.
 *
 *   node tools/pat-ecg-axis-residual.mjs --selftest
 *   node tools/pat-ecg-axis-residual.mjs --dir <captures root> --night 2026-07-24 [--night …]
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlapSplit } from './pat-window-oracle.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { coverageIdentity, notANight, populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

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

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);

/* ── pure core: halves-mean difference of a sampled correction over a split ───────────────────────
   cSamples: [{t, c}] with t ascending. Returns mean(c | t∈[mid,hi]) − mean(c | t∈[lo,mid)) —
   B minus A, the frozen §1 order. Uniform-in-time sampling stands in for beat-weighted means
   (beats are near-uniform overnight; stated in the pre-registration's collapse-floor terms). */
export function halvesMeanDiff(cSamples, lo, mid, hi) {
  const h = halvesMeans(cSamples, lo, mid, hi);
  return h.nA < MIN_PER_HALF || h.nB < MIN_PER_HALF ? null : h.sB / h.nB - h.sA / h.nA;
}

/** Under this many samples a half has no mean this tool quotes. */
const MIN_PER_HALF = 10;

/** The sums and the sample counts of the two halves. PURE. */
export function halvesMeans(cSamples, lo, mid, hi) {
  let sa = 0;
  let na = 0;
  let sb = 0;
  let nb = 0;
  for (const { t, c } of cSamples) {
    if (!(isFinite(t) && isFinite(c))) continue;
    if (t >= lo && t < mid) {
      sa += c;
      na++;
    } else if (t >= mid && t <= hi) {
      sb += c;
      nb++;
    }
  }
  return { sA: sa, nA: na, sB: sb, nB: nb };
}

/* The overlap split is IMPORTED, not re-stated. This file used to carry its own copy under the
   comment "pat-window-oracle.mjs oracleNight does not export its split" — an accurate diagnosis of an
   absent abstraction, and the reason residue `2026-09-02-oracle-split-duplicated` existed. The oracle
   now exports it, so the copy is gone and the rule has one definition.

   Kept as a thin wrapper rather than changing this file's callers: `overlapSplit` reports refusals as
   `{ refusal }` (which is what makes the oracle's message self-evidencing), while this tool's two
   call sites already branch on `null`. Mapping here preserves that contract without either tool
   pretending the other's shape is its own. */
/** Why this night has no ΔmodePred. With no second clock the correction is zero by construction, and a
 *  printed +0.0 ms then reads as a measured absence of error. Null when the figure stands. PURE. */
export function noFigure({ tMsCorrected, axisReason }, h) {
  if (!tMsCorrected) return `the axis was not corrected${axisReason ? ` (${axisReason})` : ''}, so c(t) is 0 by construction`;
  if (h.nA < MIN_PER_HALF || h.nB < MIN_PER_HALF) return `fewer than ${MIN_PER_HALF} samples in a half`;
  return null;
}

export function oracleSplit(rTimes, fTimes) {
  const s = overlapSplit(rTimes, fTimes);
  return s.refusal ? null : { lo: s.lo, mid: s.mid, hi: s.hi };
}

function selftest() {
  let fail = 0;
  const ok = (name, cond, detail) => {
    console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
    if (!cond) fail++;
  };
  const T = 6 * 3600e3;
  const mk = (fn) => {
    const s = [];
    for (let t = 0; t <= T; t += 60e3) s.push({ t, c: fn(t) });
    return s;
  };
  console.log('\n### halvesMeanDiff — analytic plants');
  ok(
    'zero correction ⇒ 0',
    Math.abs(
      halvesMeanDiff(
        mk(() => 0),
        0,
        T / 2,
        T
      )
    ) < 1e-9
  );
  // step of +100 ms at mid: mean_A 0, mean_B 100 ⇒ B−A = +100 — a late-half positive c must
  // predict a POSITIVE mode shift (measured lag = true + c); the first version asserted −100
  // and its instrument disagreed with the frozen text's sign on real data.
  const st = halvesMeanDiff(
    mk((t) => (t >= T / 2 ? 100 : 0)),
    0,
    T / 2,
    T
  );
  ok('a +100 ms step at mid ⇒ +100 (sign: B minus A, the frozen order)', Math.abs(st - 100) < 1.5, `${st?.toFixed(2)}`);
  // quadratic c = k·t²: mean_A = kT²/12, mean_B = 7kT²/12 ⇒ B−A = +kT²/2
  const k = 100 / (T * T); // c(T) = 100 ms
  const q = halvesMeanDiff(
    mk((t) => k * t * t),
    0,
    T / 2,
    T
  );
  ok('quadratic reaching 100 ms ⇒ +50 analytic', Math.abs(q - 50) < 1.0, `${q?.toFixed(2)}`);
  // linear c under an axis that absorbed it is c≡0 by construction — covered by the zero plant.
  ok('under 10 samples per half refuses', halvesMeanDiff(mk(() => 0).slice(0, 15), 0, T / 2, T) === null);

  console.log('\n### an uncorrected axis has no figure');
  const full = { sA: 0, nA: 100, sB: 0, nB: 100 };
  ok('an uncorrected axis is refused by name, never printed as +0.0', /not corrected \(too few anchors\)/.test(noFigure({ tMsCorrected: false, axisReason: 'too few anchors' }, full) || ''));
  ok('a corrected axis with two full halves keeps its figure', noFigure({ tMsCorrected: true, axisReason: null }, full) === null);
  ok('a thin half is named', /fewer than 10/.test(noFigure({ tMsCorrected: true, axisReason: null }, { ...full, nB: 9 }) || ''));
  const cnt = halvesMeans(
    mk(() => 5),
    0,
    T / 2,
    T
  );
  ok('the two halves publish their sample counts', cnt.nA === 180 && cnt.nB === 181, `${cnt.nA}/${cnt.nB}`);

  console.log('\n### oracleSplit — the re-stated rule matches its own definition');
  const R = [];
  for (let i = 0; i < 1000; i++) R.push(i * 900);
  // lo = max(R[0]=0, F[0]=50) = 50; hi = min(R.last=899100, F.last=899950) = 899100 — the R train ends first
  const s = oracleSplit(R, [50, 899950]);
  ok('overlap respected', s && s.lo === 50 && s.hi === 899100, s ? `${s.lo}..${s.hi}` : 'null');
  // rIn = R[1..999] (999 beats; R[0]=0 falls below lo), so mid = rIn[499] = R[500] = 450000
  ok('mid is the median scored R', s && s.mid === 450000, s ? `${s.mid}` : 'null');

  console.log(`\n${fail === 0 ? 'PASS — analytic plants and the split rule hold' : `FAIL — ${fail} problem(s)`}`);
  return fail === 0;
}

async function main() {
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  /* The sample sits above the usage refusal: the adoption gate reads one object on a box holding no
     nights. */
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample(), null, 2));
    return;
  }
  const DIR = argv[argv.indexOf('--dir') + 1];
  const nights = argv.flatMap((a, i) => (a === '--night' ? [argv[i + 1]] : []));
  if (nights.some((n) => n == null || n.startsWith('--'))) {
    console.error('pat-ecg-axis-residual: a --night carries no date, so the run would score a night nobody named.');
    process.exit(2);
  }
  if (!DIR || !existsSync(DIR) || !nights.length) {
    console.error('usage: node tools/pat-ecg-axis-residual.mjs --selftest | --dir <captures root> --night YYYY-MM-DD [--night …]');
    process.exit(2);
  }
  const { getDsps, ecgRpeakTimes, ppgFootTimes } = await import(join(HERE, 'pat-matchrate-strict.mjs'));
  const { pickPair } = await import(join(HERE, 'pat-window-oracle.mjs'));
  getDsps();
  /* THIS TOOL IS NAMED-NIGHT, NOT A WALK, AND THAT IS STILL A POPULATION. The run scores the nights
     the caller typed, so there is no offer to narrow — but a reader cannot tell a deliberate
     three-night run from a root that has lost the other 94 unless the offer is stated beside it.
     The snapshot is the OFFER; `--night` is the selection, named by the count it left unread; and a
     named night the offer does not hold is reported as such rather than counted as a skip, because
     "the root has no such night" and "the night had no usable pair" are different statements. */
  const popBefore = snapshotNights(DIR);
  const absentFromOffer = popBefore.ok ? nights.filter((n) => !popBefore.nights.includes(n)) : [];
  const covered = [];
  console.log('night        ΔmodePred   tMsCorrected  independent  anchors  maxStep   c range        samples A/B   overlap (h)');
  for (const n of nights) {
    const dir = join(DIR, n);
    let files;
    try {
      files = readdirSync(dir);
    } catch {
      console.log(`${n}  ⊘ no directory`);
      continue;
    }
    /* The oracle's picker, imported — this was the FOURTH copy of the pre-#2082 version. Note it
       reports its own reason below: that is exactly why `pickPair` RETURNS `missing` instead of
       printing, since the three call sites each report differently. */
    const paired = pickPair(dir, files);
    if (paired.missing) {
      console.log(`${n}  ⊘ ${paired.missing}`);
      continue;
    }
    const { eF, pF } = paired;
    let E;
    let P;
    try {
      /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
         This tool's own derivation at the head assumes the LINEAR axis. It reports
         `R_linear = R_true − c`, so the residual it measures is defined against that axis alone.
         The call passed no axis and inherited the program default, so a flip of that default would
         have changed the quantity while the header kept claiming the linear decomposition. The
         axis is pinned here now, which is the value the default carries today, so no number this
         tool published moves. */
      E = ecgRpeakTimes(readFileSync(eF, 'utf8'), runsOf(eF, 'ECG'), { axis: 'linear' });
      P = ppgFootTimes(readFileSync(pF, 'utf8'), runsOf(pF, 'PPG'));
    } catch (e) {
      console.log(`${n}  ⊘ parse failed (${String(e.message).slice(0, 50)})`);
      continue;
    }
    const split = oracleSplit(Array.from(E.times), Array.from(P.times));
    if (!split) {
      console.log(`${n}  ⊘ no usable split`);
      continue;
    }
    /* c(t) sampled once per minute across the scored span: index i for linear time t is
       (t − t0)·fs/1000, and c = tMsAt(i) − t. */
    const cSamples = [];
    let cMin = Infinity;
    let cMax = -Infinity;
    for (let t = split.lo; t <= split.hi; t += 60e3) {
      const i = ((t - E.t0Ms) * E.fs) / 1000;
      if (!(i >= 0)) continue;
      const c = E.tMsAt(i) - t;
      cSamples.push({ t, c });
      if (c < cMin) cMin = c;
      if (c > cMax) cMax = c;
    }
    const h = halvesMeans(cSamples, split.lo, split.mid, split.hi);
    const why = noFigure(E, h);
    const d = why ? null : halvesMeanDiff(cSamples, split.lo, split.mid, split.hi);
    const spanH = ((split.hi - split.lo) / 3600e3).toFixed(1);
    covered.push({ night: n, ok: d != null });
    console.log(
      `${n}  ${d == null ? '   n/a  ' : (d >= 0 ? '+' : '') + d.toFixed(1).padStart(7) + ' ms'}   ${String(E.tMsCorrected).padEnd(12)}  ${String(E.independent).padEnd(11)}  ${String(E.axisAnchors == null ? 'n/a' : E.axisAnchors).padStart(7)}  ${E.maxStepMs == null ? '  n/a' : E.maxStepMs.toFixed(0).padStart(5)}   ${cSamples.length ? `${cMin.toFixed(0)}..${cMax.toFixed(0)} ms` : 'n/a'}   ${h.nA}/${h.nB}   ${spanH}${why ? `   ⊘ ${why}` : ''}`
    );
  }
  /* The status labels MOVEMENT, not coverage: `checked` is the intersection of the two snapshots,
     and reading it as a scored count would publish the whole offer as scored. */
  const population = populationVerdict(popBefore, snapshotNights(DIR), {
    tool: 'tools/pat-ecg-axis-residual.mjs',
    evidence: ['tools/pat-ecg-axis-residual.mjs']
  });
  const unscored = notANight({ n: nights.length, nights }, covered);
  /* THE PRINTED FIGURE ANSWERS TO THE ARITHMETIC (#4506). The identity holds the scored count to the
     members this run actually read: a short difference, a duplicate night or a member the offer never
     held stops the run, where before the line printed and said nothing. */
  coverageIdentity({ n: nights.length, nights }, covered, unscored, { printedScored: covered.filter((r) => r.ok).length });
  console.log(
    `\npopulation: ${popBefore.n} offered under ${DIR} · ${nights.length} named · ${covered.filter((r) => r.ok).length} scored · movement ${population.status} · --night left ${Math.max(0, popBefore.n - nights.length + absentFromOffer.length)} offered night(s) unread${population.reason ? ' — ' + population.reason : ''}`
  );
  console.log(`named but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  console.log(`named but absent from the offer: ${absentFromOffer.length ? absentFromOffer.join(', ') : 'none'}`);
  console.log('POPULATION ' + JSON.stringify(population));
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* The sample the adoption gate reads: two identical fabricated snapshots, so the object is complete
   and no corpus is touched. */
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-07-24', '2026-07-25'];
  const snap = {
    ok: true,
    root: 'uploads/trio',
    reason: null,
    n: nights.length,
    nights,
    digest: null,
    maxCtimeMs: null,
    at,
    rule: String(/^\d{4}-\d{2}-\d{2}$/),
    ruleIsDefault: true,
    rejectedNightShaped: [],
    admittedNonNight: []
  };
  return populationVerdict(snap, snap, { tool: 'tools/pat-ecg-axis-residual.mjs', at, evidence: ['tools/pat-ecg-axis-residual.mjs'] });
}

if (isCliEntry(import.meta.url)) await main();
export { verdictSample };
