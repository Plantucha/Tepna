#!/usr/bin/env node
/*
 * tools/nsrr-ahiest-validate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DOES THE ELABORATE AHI ESTIMATE BEAT THE TRIVIAL ONE? — a POOL SCORER, not a tool.
 *
 * `computeAHIestimates` (oxydex-dsp.js) produces TWO estimates of the same quantity:
 *
 *   ahiODI4    = ODI-4 × 1.1                                    — one measured term, one constant
 *   ahiKulkas  = 0.8×ODI3 + 0.6×DesSev + 0.15×T95 − 1.2         — three measured terms, four constants
 *
 * The first has been measured against real PSG (`papers/odi4-ahi-bias.html` §3.2, SHHS1 n = 5136:
 * slope 0.134, R² 0.27 against scored AHI). That R² is the fifth-definition control: its reference is
 * the repo-local `(nApnea + nHypop) / TST` (`nsrr-adapter.js`, no desaturation or arousal rule), none of
 * the four harmonized AHI columns, so it is no baseline for a harmonized refit
 * (AHI-SURROGATE-REFIT-PAPER §1). **The second never has, by anything** — `nsrr-adapter.js`
 * surfaced only `ahiOxyEst` (= ahiODI4), and every NSRR measurement in this repo reads the adapter,
 * so what the adapter dropped was invisible to all of them. Exposing `ahiKulkas` is what makes this
 * scorer possible and is the smaller half of the change.
 *
 * Its four coefficients are hand-set. The call site records a real guardrail — *"do not tune the
 * surrogate to chase the simulator"* — which is good discipline about the SYNTHETIC cohort and says
 * nothing about whether the numbers work on real PSG.
 *
 * ── THE COMPARISON IS PAIRED, AND THAT IS THE DESIGN ──────────────────────────────────────────
 * Any desaturation-derived index under-reads SHHS's scored AHI on DEFINITION: SHHS scored hypopneas
 * without requiring a desaturation, so a large part of the gap is not detector behaviour at all
 * (§3.2 of the paper establishes this). That confound would wreck an absolute verdict on either
 * estimate — but it applies to BOTH, on the SAME records, so the paired question survives it intact:
 *
 *     does ahiKulkas track scored AHI BETTER than ahiODI4 does?
 *
 * Both are scored from one `analyzeRecord` call per record, so they see identical rows, identical
 * detector state and identical reference. A record contributes to the verdict only if BOTH produced
 * a value — comparing a 300-record ahiKulkas against a 280-record ahiODI4 would be two populations
 * wearing one name.
 *
 * ⚠️ `ahiKulkas` refuses (null) when ANY of ODI-3, DesSev or T95 is absent, while `ahiODI4` refuses
 * only on ODI-4. So the two are NOT null on the same records by construction, and `bothPresent` is
 * reported rather than assumed — a differential refusal rate is itself a finding about which
 * estimate is available when you need it.
 *
 * ── THIS IS A SCORER MODULE ───────────────────────────────────────────────────────────────────
 *     node tools/nsrr-score-pool.mjs --scorer ./nsrr-ahiest-validate.mjs --limit 300
 *
 * inheriting the pool's parallelism, checkpoint/`--resume`, SIGKILL-survivability and heartbeat
 * (§2.9 of `briefs/TOOL-BUILD-STANDARD-2026-09-13-BRIEF.md`).
 *
 * §2.6 — one `analyzeRecord` per record, which internally runs `processNight` ONCE. Scoring the two
 * estimates separately would double a 4 s/record cost to measure quantities that are computed
 * together anyway.
 * §2.11 — nothing GPU-accelerated; per-record arrays are far too small for dispatch to pay.
 */
import { readFileSync } from 'node:fs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ODI = await import('./nsrr-oxydex-odi.mjs');

export function makeRealm() {
  return ODI.makeRealm();
}

export function median(v) {
  const s = [...v].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : +((s[m - 1] + s[m]) / 2).toFixed(4);
}

/* Pearson over paired finite values. Returns null below n=3 rather than a number computed from
   two points, which is defined and carries no information. */
export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0,
    sx = 0,
    sy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx,
      b = ys[i] - my;
    sxy += a * b;
    sx += a * a;
    sy += b * b;
  }
  if (!(sx > 0) || !(sy > 0)) return null;
  return +(sxy / Math.sqrt(sx * sy)).toFixed(4);
}

export function poolScoreRecord(ctx, rec) {
  const xmlText = readFileSync(rec.xml, 'utf8');
  /* ⚠️ the key is `edfBuffer`, not `edfBuf`. A wrong name is not a type error here — `analyzeRecord`
     reads `.byteLength` off undefined and returns `{err}`, so all 300 records "complete" and the
     verdict reports n=0, which reads as a finished run rather than a broken one. Copied from
     `ODI.scoreRecord` rather than guessed a second time. */
  const out = ctx.NSRR.analyzeRecord({
    id: rec.id,
    edfBuffer: ODI.toArrayBuffer(readFileSync(rec.edf)),
    xmlText
  });
  if (out.err) return { id: rec.id, err: out.err };
  const ref = out.scoredAHI != null ? +out.scoredAHI : null;
  const a4 = out.ahiOxyEst != null ? +out.ahiOxyEst : null;
  const ak = out.ahiKulkas != null ? +out.ahiKulkas : null;
  return {
    id: rec.id,
    scoredAHI: ref,
    ahiODI4: a4,
    ahiKulkas: ak,
    bothPresent: a4 != null && ak != null && ref != null,
    errODI4: a4 != null && ref != null ? +(a4 - ref).toFixed(3) : null,
    errKulkas: ak != null && ref != null ? +(ak - ref).toFixed(3) : null
  };
}

export function liveStat(rows) {
  const all = (rows || []).filter((r) => r && !r.err);
  /* Shrike report 803 F2: a record whose analysis failed carries `err` and left no count, so 200
     failures beside 120 good records read as a run over 120. The count travels with the statistic. */
  const offered = (rows || []).filter(Boolean).length;
  const failed = offered - all.length;
  const p = all.filter((r) => r.bothPresent);
  const ref = p.map((r) => r.scoredAHI);
  const rOdi = pearson(
    p.map((r) => r.ahiODI4),
    ref
  );
  const rKul = pearson(
    p.map((r) => r.ahiKulkas),
    ref
  );
  /* the verdict statistic is the PAIRED per-record improvement in absolute error, so the
     definitional under-read that both estimates inherit cancels */
  const gain = p.map((r) => Math.abs(r.errODI4) - Math.abs(r.errKulkas));
  /* Shrike report 803 F1: this was 1.96 sd/sqrt(n), the interval of the MEAN, published beside a
     MEDIAN. A paired error gain skews, so a few large misses widened it far past the median's own
     precision. It is now the median's standard error by the pool's estimator (`medianHalfWidth` in
     nsrr-score-pool.mjs: 1.253 sigma/sqrt(n), sigma from the IQR). The pool is not imported: a pool
     worker loads this scorer. A zero IQR refuses rather than claim infinite precision. */
  let hw = null;
  if (gain.length >= 5) {
    const v = gain.slice().sort((a, b) => a - b);
    const q = (f) => v[Math.min(v.length - 1, Math.floor(f * v.length))];
    const sigma = (q(0.75) - q(0.25)) / 1.349;
    hw = sigma > 0 ? +((1.253 * sigma) / Math.sqrt(v.length)).toFixed(4) : null;
  }
  const det = [];
  if (p.length) {
    det.push('r vs scored AHI — ahiODI4 ' + rOdi + '   ahiKulkas ' + rKul);
    det.push('median |err| — ahiODI4 ' + median(p.map((r) => Math.abs(r.errODI4))) + '   ahiKulkas ' + median(p.map((r) => Math.abs(r.errKulkas))));
    det.push('scored AHI median ' + median(ref));
  }
  const kNull = all.filter((r) => r.ahiKulkas == null).length;
  const oNull = all.filter((r) => r.ahiODI4 == null).length;
  det.push('failed — ' + failed + ' of ' + offered + ' record(s) produced no analysis');
  det.push('refused — ahiKulkas ' + kNull + '/' + all.length + '  ahiODI4 ' + oNull + '/' + all.length + ' (they refuse on DIFFERENT inputs)');
  return {
    label: 'median paired gain |err(ODI4)| − |err(Kulkas)|, events/h  (>0 ⇒ Kulkas better)',
    value: median(gain),
    halfWidth: hw,
    n: gain.length,
    nFailed: failed,
    nOffered: offered,
    detail: det
  };
}

/* ── THE PRE-STATED BAND ════════════════════════════════════════════════
   `preStated` names the commit that FROZE this band, and that commit landed before this run scored
   its first record. The order is checkable from git, which is the whole point: a band written after
   the number is a number and not a test (HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF §2.1, §2.3).
   The run also scores only records this scorer has never seen — the pool's `--skip` names that
   slice — because a band written by someone who has seen a record's number does not test it.
   THE BAND, AS FROZEN: PASS when the median paired gain is above +0.5 events/h, FAIL below -0.5,
   SHORTFALL between. ⚠ `direction` has no strict form in the contract's vocabulary (lte|gte|eq|
   within), so the declaration reads `gte` 0.5 while `verdict()` applies the band as written, which
   is STRICTLY greater. The band is the thing that was frozen; the four-field declaration is how the
   contract summarises it. */
export const CRITERION = Object.freeze({
  name: 'median_paired_gain_abs_err_odi4_minus_abs_err_kulkas',
  threshold: 0.5,
  unit: 'events/h',
  direction: 'gte',
  minN: 100,
  preStated: 'de6f819bd — briefs/HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md §5a'
});

/* THREE outcomes, because the frozen band has three arms: the middle one is a real answer and not
   a near-miss of PASS. SHORTFALL says the elaborate estimate neither beat the trivial one by the
   pre-stated margin nor lost to it by that margin. */
export function verdict(stat) {
  const n = stat && stat.n ? stat.n : 0;
  if (n < CRITERION.minN) return { status: 'UNDERPOWERED', reason: 'the pre-stated minimum is ' + CRITERION.minN + ' paired records and this run scored ' + n };
  /* Shrike report 803 F2, pre-stated here before any run: when more records failed analysis than
     reached the paired statistic, the band describes the survivors and not the run. */
  if (Number.isFinite(stat.nFailed) && stat.nFailed > n)
    return { status: 'UNKNOWN', reason: stat.nFailed + ' of ' + (stat.nOffered ?? '?') + ' record(s) failed analysis, more than the ' + n + ' paired, so the band cannot speak for the run' };
  if (stat.value == null) return { status: 'UNKNOWN', reason: 'the median paired gain is null over ' + n + ' scored record(s) \u2014 there is no number to hold against the band' };
  const t = CRITERION.threshold;
  if (stat.value > t) return { status: 'PASS', reason: null };
  if (stat.value < -t) return { status: 'FAIL', reason: 'median paired gain ' + stat.value + ' events/h is below the pre-stated -' + t + ': ahiKulkas is the WORSE estimate by more than the margin' };
  return { status: 'SHORTFALL', reason: 'median paired gain ' + stat.value + ' events/h is inside +/-' + t + ' \u2014 neither estimate beats the other by the pre-stated margin' };
}

/* --verdict-sample: synthetic rows through the REAL liveStat and the REAL band — no EDF, no corpus,
   no git. The adoption check reads this object, so it exercises the band itself and never a copy of
   it. The reference varies record to record, because a constant reference makes pearson's r 0/0. */
export function sampleRows(n) {
  return Array.from({ length: n }, (_, i) => {
    const scoredAHI = 10 + (i % 7);
    return { bothPresent: true, scoredAHI, ahiODI4: scoredAHI + 2, ahiKulkas: scoredAHI + 1, errODI4: 2, errKulkas: 1 };
  });
}

async function printVerdictSample() {
  /* dynamic, CLI-only: a pool worker importing this scorer must never pull the pool in again */
  const pool = await import('./nsrr-score-pool.mjs');
  const rows = sampleRows(120);
  console.log(
    JSON.stringify(
      pool.poolVerdict(
        { CRITERION, verdict, liveStat },
        liveStat(rows),
        rows,
        { total: 120 },
        { scorerSpec: './nsrr-ahiest-validate.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-09-22T00:00:00Z' }
      ),
      null,
      1
    )
  );
}

/* ── selftest ═════════════════════════════════════════════════════════════════════════════════ */
function selftest() {
  let bad = 0,
    good = 0;
  const A = (n, c, d) => {
    if (c) {
      good++;
      console.log('  ✓ ' + n);
    } else {
      bad++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };

  A('pearson: recovers a perfect positive relation', pearson([1, 2, 3, 4], [2, 4, 6, 8]) === 1);
  A('pearson: recovers a perfect negative relation', pearson([1, 2, 3, 4], [-2, -4, -6, -8]) === -1);
  A('pearson: n<3 is null, not a number from two points', pearson([1, 2], [1, 2]) === null);
  A('pearson: a constant column is null, not 0/0', pearson([1, 1, 1, 1], [1, 2, 3, 4]) === null);

  const mk = (ref, a4, ak) => ({
    scoredAHI: ref,
    ahiODI4: a4,
    ahiKulkas: ak,
    bothPresent: a4 != null && ak != null && ref != null,
    errODI4: a4 != null ? +(a4 - ref).toFixed(3) : null,
    errKulkas: ak != null ? +(ak - ref).toFixed(3) : null
  });

  /* Kulkas nearer the reference on every record ⇒ positive gain */
  const better = [mk(20, 10, 18), mk(30, 15, 27), mk(40, 20, 36), mk(25, 12, 23), mk(35, 17, 33)];
  const st = liveStat(better);
  A('liveStat: positive gain when Kulkas is nearer on every record', st.value > 0);
  A('liveStat: publishes a paired half-width once n>=5', st.halfWidth != null);

  /* and the mirror — a gate that only ever reports "better" is not measuring anything */
  const worse = better.map((r) => mk(r.scoredAHI, r.ahiKulkas, r.ahiODI4));
  A('liveStat: NEGATIVE gain when the two are swapped (the statistic has a sign)', liveStat(worse).value < 0);
  A('liveStat: exactly zero gain when both estimates are identical', liveStat(better.map((r) => mk(r.scoredAHI, r.ahiODI4, r.ahiODI4))).value === 0);

  /* differential refusal is REPORTED, not silently dropped — the two refuse on different inputs */
  const mixed = better.concat([mk(20, 10, null), mk(22, null, 19)]);
  const sm = liveStat(mixed);
  A('liveStat: a record missing either estimate is excluded from the paired verdict', sm.n === 5);
  A(
    'liveStat: reports each estimate’s refusal count separately',
    sm.detail.some((d) => /refused .*ahiKulkas 1\/7.*ahiODI4 1\/7/.test(d))
  );
  A('liveStat: refuses a half-width below the floor', liveStat(better.slice(0, 2)).halfWidth === null);
  /* Shrike report 803 F1: one large miss among small gains. The mean interval read about 18; the
     median's own precision is under 1. */
  const skew = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 100].map((g) => mk(50, 50 + g, 50));
  const sk = liveStat(skew);
  A('liveStat: the half-width belongs to the median, not the mean (803 F1)', sk.value === 0 && sk.halfWidth > 0 && sk.halfWidth < 1, String(sk.halfWidth));
  A('liveStat: a zero-spread gain refuses a half-width', liveStat(better.map((r) => mk(r.scoredAHI, r.ahiODI4, r.ahiODI4))).halfWidth === null);
  /* Shrike report 803 F2: the failed records keep a count. */
  const withErr = better.concat([{ err: 'x' }, { err: 'y' }, null]);
  const se = liveStat(withErr);
  A(
    'liveStat: failed records are counted beside the scored ones (803 F2)',
    se.nFailed === 2 && se.nOffered === 7 && se.detail.some((d) => /failed — 2 of 7/.test(d)),
    JSON.stringify([se.nFailed, se.nOffered])
  );
  A(
    'band: more failed records than paired is UNKNOWN, never a PASS',
    verdict({ value: 0.6, n: 120, nFailed: 200, nOffered: 320 }).status === 'UNKNOWN' && /200 of 320/.test(verdict({ value: 0.6, n: 120, nFailed: 200, nOffered: 320 }).reason)
  );
  A('band: CONTROL · failures up to the paired count still decide', verdict({ value: 0.6, n: 120, nFailed: 120, nOffered: 240 }).status === 'PASS');

  /* ── the pre-stated band ────────────────────────────────────────────────────────────────── */
  const vs = (value, n) => verdict({ value, n }).status;
  A('band: the frozen margin is 0.5 events/h and names the commit that froze it', CRITERION.threshold === 0.5 && CRITERION.unit === 'events/h' && /de6f819bd/.test(CRITERION.preStated));
  A('band: a gain above the margin PASSES', vs(0.6, 200) === 'PASS');
  A('band: a loss beyond the margin FAILS', vs(-0.6, 200) === 'FAIL');
  A('band: between the two is SHORTFALL, which is an ANSWER and not a soft PASS', vs(0.1, 200) === 'SHORTFALL' && vs(-0.1, 200) === 'SHORTFALL');
  A('band: the edges are STRICT, as frozen — exactly +0.5 is not a PASS', vs(0.5, 200) === 'SHORTFALL' && vs(-0.5, 200) === 'SHORTFALL');
  A('band: under the pre-stated minimum n it is UNDERPOWERED, never PASS', vs(0.6, 99) === 'UNDERPOWERED');
  A('band: the UNDERPOWERED reason names the minimum AND the count as numbers', /100/.test(verdict({ value: 1, n: 99 }).reason) && /99/.test(verdict({ value: 1, n: 99 }).reason));
  A('band: §∅ a null statistic is UNKNOWN with a reason, never 0 and never a SHORTFALL', vs(null, 200) === 'UNKNOWN' && verdict({ value: null, n: 200 }).reason != null);
  console.log('\n' + (bad ? '✗ ' + bad + ' failed' : '✓ all ' + good + ' assertions passed'));
  return bad ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  /* THIS TOOL IS ITS SELFTEST: the whole CLI is the planted-truth run, so the flag is accepted and
     anything else is refused rather than ignored. The read is also the DISCOVERY the gates key on —
     the CI loop finds a tool by grepping the literal `--selftest` out of `tools/*.mjs`, and this file
     carried it ZERO times, so these assertions ran in neither gate until 2026-10-21. */
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--selftest', '--verdict-sample'] }, { tool: 'nsrr-ahiest-validate' });
  if (process.argv.includes('--verdict-sample')) {
    await printVerdictSample();
    process.exit(0);
  }
  process.exit(selftest());
}
