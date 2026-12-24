#!/usr/bin/env node
/*
 * tools/pb-agreement.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * DOES OXYDEX'S PERIODIC BREATHING AGREE WITH THE DEVICE'S?
 * (MULTINIGHT-CORPUS-FINDINGS-FOLLOWUPS §1.1, re-run per CROSS-DEVICE-CLOCK-SKEW §3.4.)
 *
 * §1.1 tried to answer this EPISODE BY EPISODE — do OxyDex's PB episodes overlap the device's CSR
 * spans — and got 0 of 20. That result was void: the CPAP clock is ~38.28 min slow, so the comparison
 * was measuring the clock, not the detectors.
 *
 * THE RE-RUN CANNOT BE THE SAME COMPARISON, and that is the first thing this tool establishes rather
 * than assumes. An export written before CPAP-L5 carries **exactly one event per night** with
 * `meta.totalSec`/`meta.pct` — a NIGHTLY TOTAL, not located spans. There is nothing to overlap
 * against at episode resolution, with or without a corrected clock. So the episode question is not
 * "still open pending the offset"; it is unanswerable from that export, and saying so is the result.
 * A newer export has one event for each span: `meta.durSec` is the length of the span, and `meta.pct`
 * is the share of its whole SESSION. This tool still compares nights only.
 *
 * What IS answerable is the question §1.1 actually cared about: OxyDex tells the user "CS pattern
 * likely — review CPAP pressure" on most nights while the machine scores PB on few. That is a
 * NIGHT-LEVEL disagreement, and a night-level comparison is **immune to the clock offset entirely** —
 * which is why this re-run does not need the offset applied at all.
 *
 * OUTPUT: a 2x2 night-level agreement table (device PB yes/no x OxyDex PB yes/no), plus the burden
 * correlation on nights where both fire.
 *
 * USAGE
 *   node tools/pb-agreement.mjs --cpap /tmp/cpap-exports.json [--dir uploads/trio] [--json]
 *     --selftest   known-answer checks for the agreement math (no corpus, no I/O)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { eraCoverage, eraCoverageLine, eraOfNights } from './fold-generation.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { trioFoldDir } from './trio-dir.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const AS_JSON = argv.includes('--json');
const SELFTEST = argv.includes('--selftest');
const VERDICT_SAMPLE = argv.includes('--verdict-sample');
const DIR = opt('--dir', trioFoldDir(ROOT, { flag: '--dir' }));
const CPAP = opt('--cpap', null);

/* Cohen's kappa — agreement CORRECTED for chance. Raw percent-agreement is the wrong statistic here:
   when one rater says "yes" on 90 % of nights and the other on 10 %, they agree by accident often
   enough to look concordant. Kappa is what separates "these two see the same thing" from "these two
   are both mostly guessing in their own direction". */
/* ⚠️ κ REFUSES WHEN A RATER NEVER VARIED, because a degenerate κ and a measured κ of 0 print the
   same three characters and mean opposite things.

   Measured 2026-08-17, comparing the rewritten PB detector against the device on a 5-night overlap:
   a=0, b=0, c=1, d=4 — the device scored PB on NO night. That is not `pe === 1`, so the old guard let
   it through: pe = 0.8 and κ = (0.8 − 0.8)/(1 − 0.8) = exactly 0.000. It renders identically to "the
   two methods agree no better than chance" — a real, publishable finding — while the truth was "no
   night was scored positive by both raters, so there is nothing to agree about".

   With a zero margin, κ carries NO information about the other rater: every cell in that rater's
   row/column is forced, so agreement-beyond-chance is undefined rather than absent. The paired-night
   count is therefore not diagnostic metadata to print alongside — it is part of the verdict, which is
   why this refuses rather than returning a number and trusting the reader to check the table.
   Same family as the Clock Contract §2.6: a missing measurement must be visible, never fabricated. */
function kappaOrRefusal(a, b, c, d) {
  const n = a + b + c + d;
  if (!n) return { k: null, why: 'no paired nights' };
  const margins = [
    [a + b, 'the device scored PB on NO night'],
    [c + d, 'the device scored PB on EVERY night'],
    [a + c, 'OxyDex flagged PB on NO night'],
    [b + d, 'OxyDex flagged PB on EVERY night']
  ];
  for (const [m, why] of margins) if (m === 0) return { k: null, why: `${why} (n=${n}) — one rater never varied, so κ is UNDEFINED, not 0` };
  const po = (a + d) / n;
  const pe = (((a + b) * (a + c)) / n + ((c + d) * (b + d)) / n) / n;
  if (pe === 1) return { k: null, why: 'expected agreement is 1 — κ undefined' };
  return { k: (po - pe) / (1 - pe), why: null };
}
/* Thin wrapper so existing callers and the JSON field keep their shape. */
function kappa(a, b, c, d) {
  return kappaOrRefusal(a, b, c, d).k;
}
const mean = (x) => x.reduce((s, v) => s + v, 0) / x.length;
function pearson(x, y) {
  const n = x.length;
  if (n < 3) return null;
  const mx = mean(x),
    my = mean(y);
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx,
      dy = y[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/* PRESENCE AND BURDEN ARE TWO FACTS (Shrike ABS-gate 602 S1, F2). The 2x2 read presence off `totalSec > 0`,
   so a device night with a PB event and no `meta.totalSec` became `totalSec: 0` and sat in the
   OxyDex-only cell as a disagreement. Presence is now the event; burden is the SUM over every span the
   night carries, and ∅ `null` when any span lacks it. A scored night with no PB event is the device's
   own zero. */
export function deviceNight(events) {
  const pb = (events || []).filter((e) => e && e.impulse === 'periodic_breathing');
  if (!pb.length) return { present: false, spans: 0, totalSec: 0, pct: 0 };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const sum = (xs) => (xs.every((v) => v !== null) ? xs.reduce((t, v) => t + v, 0) : null);
  const dur = pb.map((e) => num(e.meta?.durSec));
  const pcts = pb.map((e) => num(e.meta?.pct));
  const totalSec = sum(pb.map((e, i) => dur[i] ?? num(e.meta?.totalSec)));
  /* A span event repeats the share of its session, so the shares never add. Equal shares are the one
     session's share. Different shares are two sessions, and an event does not name its session: null. */
  const pct = dur.some((v) => v !== null) ? (pcts.every((v) => v === pcts[0]) ? pcts[0] : null) : sum(pcts);
  return { present: true, spans: pb.length, totalSec, pct };
}

/* The OxyDex burden is the sum of the episode lengths. An episode with no `windowSec` has no known length:
   it stays out of the sum and is counted, never read as 300 s. With no known length at all it is null. */
export function oxyBurden(pb) {
  const known = pb.map((e) => e.meta?.windowSec).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return { sec: known.length || !pb.length ? known.reduce((t, v) => t + v, 0) : null, noLength: pb.length - known.length };
}

/* The 2x2 on PRESENCE. The burden correlation reads only nights where both fire AND the two burdens
   are present; a both-fire night with no burden is named, never scored as a burden of 0. */
export function pbTable(rows) {
  const t = { a: 0, b: 0, c: 0, d: 0 };
  for (const r of rows) {
    if (r.devPresent) r.oxyN > 0 ? t.a++ : t.b++;
    else r.oxyN > 0 ? t.c++ : t.d++;
  }
  const fire = rows.filter((r) => r.devPresent && r.oxyN > 0);
  return { ...t, both: fire.filter((r) => r.devSec != null && r.oxySec !== null), burdenAbsent: fire.filter((r) => r.devSec == null || r.oxySec === null).map((r) => r.night) };
}

if (SELFTEST) {
  let bad = 0;
  const near = (l, got, want, tol) => {
    const ok = got != null && Math.abs(got - want) <= tol;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${l}: got ${got}, want ${want} ±${tol}`);
  };
  const ep = (w) => ({ meta: { windowSec: w } });
  const eq = (l, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${l}: got ${JSON.stringify(got)}`);
  };
  eq('an episode with no length is out of the sum and counted', oxyBurden([ep(200), ep(null), {}]), { sec: 200, noLength: 2 });
  eq('no known length gives no burden, not 0 and not 300', oxyBurden([ep(null)]), { sec: null, noLength: 1 });
  eq('no episode is a burden of 0', oxyBurden([]), { sec: 0, noLength: 0 });
  const noOxy = pbTable([{ night: 'n1', devPresent: true, oxyN: 1, oxySec: null, devSec: 500 }]);
  eq('a night with no OxyDex burden leaves the correlation by name', [noOxy.a, noOxy.both.length, noOxy.burdenAbsent], [1, 0, ['n1']]);
  near('kappa perfect agreement', kappa(10, 0, 0, 10), 1, 1e-12);
  near('kappa chance-level', kappa(25, 25, 25, 25), 0, 1e-12);
  // the case this exists for: both raters mostly-yes, high raw agreement, NO real concordance
  near('kappa ~0 despite 82% raw agreement', kappa(90, 5, 5, 0), 0, 0.06);
  near('pearson perfect', pearson([1, 2, 3], [2, 4, 6]), 1, 1e-12);

  /* THE DEGENERATE CASES — each of these used to print a confident 0.000. */
  const refuses = (l, a, b, c, d) => {
    const r = kappaOrRefusal(a, b, c, d);
    const ok = r.k === null && typeof r.why === 'string' && r.why.length > 0;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${l}: k=${r.k}, why=${JSON.stringify(r.why)}`);
  };
  // the exact table measured 2026-08-17 on the 5-night overlap — device never positive
  refuses('REFUSES the real 2026-08-17 table (0,0,1,4) rather than printing 0.000', 0, 0, 1, 4);
  refuses('REFUSES when the device scored PB on every night', 3, 0, 0, 0);
  refuses('REFUSES when OxyDex flagged PB on no night', 0, 4, 0, 6);
  refuses('REFUSES when OxyDex flagged PB on every night', 4, 0, 6, 0);
  refuses('REFUSES an empty table', 0, 0, 0, 0);
  /* ANTI-VACUITY: a function that refused everything would pass all five above. The three
     non-degenerate cases at the top must still return numbers — they are asserted by `near`. */
  const live = kappaOrRefusal(90, 5, 5, 0);
  const okLive = live.k != null && live.why === null;
  if (!okLive) bad++;
  console.log(`${okLive ? 'ok  ' : 'FAIL'} and a NON-degenerate table still returns a number (guard is not blanket): k=${live.k == null ? null : live.k.toFixed(3)}`);

  /* ── the verdict, all three reachable statuses ─────────────────────────────────── */
  const AT = { at: '2026-09-22T00:00:00Z', commit: null, commitReason: 'selftest' };
  const T = { both: 4, deviceOnly: 1, oxyOnly: 32, neither: 2 };
  const vPass = pbVerdict({ n: 39, table: T, kr: { k: -0.039, why: null }, burdenR: null, bothN: 4, multiSpanNights: 0, ...AT });
  const vNA = pbVerdict({ n: 39, table: { both: 0, deviceOnly: 0, oxyOnly: 30, neither: 9 }, kr: kappaOrRefusal(0, 0, 30, 9), burdenR: null, bothN: 0, multiSpanNights: 0, ...AT });
  const vNR = pbVerdict({ n: 0, table: { both: 0, deviceOnly: 0, oxyOnly: 0, neither: 0 }, kr: kappaOrRefusal(0, 0, 0, 0), burdenR: null, bothN: 0, multiSpanNights: 0, ...AT });
  const vck = (l, cond, d) => {
    if (cond) console.log(`ok   ${l}`);
    else {
      bad++;
      console.log(`FAIL ${l}${d ? ' — ' + d : ''}`);
    }
  };
  /* κ = -0.039 is WORSE than chance and still PASSES: the criterion is definedness, not agreement.
     A measurement of "no agreement" is a valid measurement, and that is the whole design. */
  vck('verdict: a NEGATIVE κ still PASSES — the criterion is definedness, not a quality bar', vPass.status === 'PASS' && vPass.result.kappa === -0.039, vPass.status);
  vck('verdict: population is an equality (39 = 39 + 0)', vPass.population.eligible === vPass.population.checked + vPass.population.excluded, JSON.stringify(vPass.population));
  /* The degenerate table: κ UNDEFINED, not 0. NOT_APPLICABLE rather than FAIL — it is a property of
     the data, and the criterion cannot bind. `result` must be null or the refusal is not a refusal. */
  vck('verdict: a zero margin is NOT_APPLICABLE, not FAIL', vNA.status === 'NOT_APPLICABLE', vNA.status);
  vck('verdict: …with result null and the refusal reason carried', vNA.result === null && /never varied/.test(vNA.reason || ''), JSON.stringify(vNA.reason));
  vck('verdict: …and every one of its 39 nights is EXCLUDED, not silently dropped', vNA.population.excluded === 39 && vNA.population.checked === 0, JSON.stringify(vNA.population));
  vck('verdict: no paired nights is NOT_RUN with result null', vNR.status === 'NOT_RUN' && vNR.result === null, vNR.status);
  /* The caveat must be IN the object, not beside it: criterion.name travels with every status, so a
     reader cannot take PASS as "κ is trustworthy" without deleting the sentence that says otherwise. */
  for (const [l, v] of [
    ['PASS', vPass],
    ['NOT_APPLICABLE', vNA],
    ['NOT_RUN', vNR]
  ])
    vck(`verdict: ${l} carries "power is NOT assessed" in criterion.name`, /power is NOT assessed/.test(v.criterion.name));
  vck('verdict: scope is internal — n = 1 subject does not clear the P5 bar', vPass.scope === 'internal');

  /* ── 602 S1 · F1 · F2 ── */
  const ev = (meta) => ({ impulse: 'periodic_breathing', meta });
  const dn = deviceNight([ev({ pct: 7.5 })]);
  vck('602: a PB event with no totalSec is PRESENT with a null burden, never 0', dn.present === true && dn.totalSec === null && dn.pct === 7.5, JSON.stringify(dn));
  const two = deviceNight([ev({ totalSec: 600, pct: 5 }), ev({ totalSec: 300, pct: 2.5 })]);
  vck('602: a two-span night sums both spans', two.totalSec === 900 && two.pct === 7.5 && two.spans === 2, JSON.stringify(two));
  vck('602: one span without a burden nulls the night sum', deviceNight([ev({ totalSec: 600 }), ev({})]).totalSec === null);
  const one = deviceNight([ev({ durSec: 120, pct: 4.2 }), ev({ durSec: 60, pct: 4.2 }), ev({ durSec: 30, pct: 4.2 })]);
  vck('L5: three spans of one session add their lengths and keep the one share', one.totalSec === 210 && one.pct === 4.2 && one.spans === 3, JSON.stringify(one));
  const sess = deviceNight([ev({ durSec: 120, pct: 4.2 }), ev({ durSec: 60, pct: 1.5 })]);
  vck('L5: two sessions with different shares give a length and a null share', sess.totalSec === 180 && sess.pct === null, JSON.stringify(sess));
  const old = deviceNight([ev({ totalSec: 900, pct: 3.1 })]);
  vck('L5: one old event keeps its total and its share', old.totalSec === 900 && old.pct === 3.1, JSON.stringify(old));
  const bare = deviceNight([ev({ durSec: 120, pct: 4.2 }), ev({ pct: 4.2 })]);
  vck('L5: one span with no length nulls the night length', bare.totalSec === null && bare.pct === 4.2, JSON.stringify(bare));
  vck('602: CONTROL · a scored night with no PB event is the device zero', deviceNight([{ impulse: 'desat' }]).present === false && deviceNight([]).totalSec === 0);
  const pt = pbTable([
    { night: 'n1', oxyN: 2, devPresent: true, devSec: 600 },
    { night: 'n2', oxyN: 1, devPresent: true, devSec: null },
    { night: 'n3', oxyN: 1, devPresent: false, devSec: 0 },
    { night: 'n4', oxyN: 0, devPresent: false, devSec: 0 },
    { night: 'n5', oxyN: 0, devPresent: true, devSec: 0 }
  ]);
  vck('602: the 2x2 reads presence, so the burden-less night sits in BOTH', pt.a === 2 && pt.b === 1 && pt.c === 1 && pt.d === 1, JSON.stringify(pt));
  vck('602: the burden correlation names the burden-less night instead of scoring it', pt.both.length === 1 && pt.burdenAbsent.join() === 'n2');
  const vOff = pbVerdict({ n: 39, table: T, kr: { k: -0.039, why: null }, burdenR: null, bothN: 4, multiSpanNights: 0, removed: 108, ...AT });
  vck(
    '602: the offer is the population, 147 = 39 checked + 108 excluded',
    vOff.population.eligible === 147 && vOff.population.checked === 39 && vOff.population.excluded === 108 && vOff.result.removedBeforePairing === 108,
    JSON.stringify(vOff.population)
  );
  const vOffNR = pbVerdict({ n: 0, table: { both: 0, deviceOnly: 0, oxyOnly: 0, neither: 0 }, kr: kappaOrRefusal(0, 0, 0, 0), burdenR: null, bothN: 0, multiSpanNights: 0, removed: 5, ...AT });
  vck(
    '602: a run that paired nothing still counts its offer',
    vOffNR.status === 'NOT_RUN' && vOffNR.population.eligible === 5 && vOffNR.population.excluded === 5 && /5 offered/.test(vOffNR.reason),
    JSON.stringify(vOffNR.population)
  );
  console.log(bad ? `\n${bad} FAILED` : '\nall selftests pass');
  process.exit(bad ? 1 : 0);
}

/* ── THE VERDICT ─ what this tool DECIDES, and deliberately what it does NOT ───────────────
   ⚠ AN ADOPTION MUST NOT CHANGE WHAT A TOOL DECIDES. This is a MEASUREMENT, not a gate, and the
   brief that commissioned it — `OXYDEX-PB-OVERCALL-2026-07-31` — forbids the obvious adoption:

     · *"Disagreement means they do not measure the same thing — NOT that OxyDex is wrong."*
     · *"A threshold chosen to make κ look better on 39 nights of one [subject]"* — named there as
       the error to avoid.
     · *"n = 1 subject. Same bar as everywhere else in this suite: nothing here supports a
       population claim."*

   So the criterion binds on whether κ is DEFINED, never on its magnitude. A κ band would treat the
   device as ground truth, which that brief refuses in terms, and would be the tuned-to-κ move it
   exists to prevent. The measured κ travels as RESULT, never as a pass/fail input.

   ⚠ AND PASS DOES NOT MEAN κ IS TRUSTWORTHY — `defined-is-not-informative`. Every margin non-zero
   makes κ computable; it does not make it meaningful, and κ over two paired nights satisfies this
   criterion exactly while carrying nothing. The brief states n = 1 SUBJECT and no supported night
   count, so there is no honest `UNDERPOWERED` threshold to apply and inventing one would be the same
   error one field over. Power is therefore NOT ASSESSED, and that is said in `criterion.name` — which
   travels with every status — rather than in a caveat a reader can drop. `population.checked` carries
   n; a reader who wants power must look at it. */
/* THE OFFER IS THE POPULATION (602 F1). `eligible` is every night offered; a night removed before pairing
   is `excluded` beside the paired ones, so "147 offered, 39 paired" fits in the object. */
export function pbVerdict({ n, table, kr, burdenR, bothN, multiSpanNights, removed = 0, burdenAbsentNights = 0, at, commit, commitReason }) {
  const offered = n + removed;
  const base = {
    tool: 'tools/pb-agreement.mjs',
    gate: 'pb-agreement',
    scope: 'internal', // n = 1 subject, and the device is not ground truth — P5 bar not cleared
    criterion: {
      name: 'κ is DEFINED for the paired-night table: no zero margin. NOT a quality bar — PASS means κ was computable and is reported, never that it is trustworthy; power is NOT assessed (n = 1 subject, see OXYDEX-PB-OVERCALL-2026-07-31)',
      direction: 'eq',
      threshold: 0,
      unit: 'degenerate margins'
    },
    evidence: ['tools/pb-agreement.mjs', 'briefs/OXYDEX-PB-OVERCALL-2026-07-31-BRIEF.md'],
    at,
    commit,
    commitReason
  };
  if (!n) {
    return makeVerdict({
      ...base,
      status: 'NOT_RUN',
      population: { eligible: offered, checked: 0, excluded: offered },
      result: null,
      reason: `no paired nights: no night has both an OxyDex export and a device PB record (${removed} offered night(s) removed before pairing)`
    });
  }
  if (kr.k == null) {
    // A degenerate table is a property of the DATA, not a failure: the criterion cannot bind, so the
    // honest status is NOT_APPLICABLE. Returning κ = 0 here is the fabrication the refusal prevents.
    return makeVerdict({
      ...base,
      status: 'NOT_APPLICABLE',
      population: { eligible: offered, checked: 0, excluded: offered },
      result: null,
      reason: `${kr.why} (${removed} more offered night(s) removed before pairing)`
    });
  }
  return makeVerdict({
    ...base,
    status: 'PASS',
    population: { eligible: offered, checked: n, excluded: removed },
    result: { kappa: kr.k, pairedNights: n, removedBeforePairing: removed, table, burdenR, burdenN: bothN, burdenAbsentNights, multiSpanNights, degenerateMargins: 0 }
  });
}

if (VERDICT_SAMPLE) {
  /* The shape, from a table that is deliberately NON-degenerate so the PASS path is the one shown.
     Numbers are illustrative; the real run needs the corpus, which this checkout may not hold. */
  console.log(
    JSON.stringify(
      pbVerdict({
        n: 39,
        table: { both: 4, deviceOnly: 1, oxyOnly: 32, neither: 2 },
        kr: { k: -0.039, why: null },
        burdenR: null,
        bothN: 4,
        multiSpanNights: 0,
        at: '2026-09-22T00:00:00Z',
        commit: null,
        commitReason: '--verdict-sample: illustrative table, no corpus read, no measurement claimed'
      }),
      null,
      2
    )
  );
  process.exit(0);
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    /* not a checkout → commit null, and the verdict's own commitReason is then the true one */
    return null;
  }
}

if (!CPAP || !existsSync(CPAP)) {
  console.error('pb-agreement: --cpap <exports.json> required.\n  node tools/cpap-corpus.mjs --root <SD>/DATALOG --out /tmp/cpap-exports.json\n');
  process.exit(2);
}
if (!existsSync(DIR)) {
  console.error(`pb-agreement: ${DIR} does not exist (run tools/trio-batch.mjs first).\n`);
  process.exit(2);
}

const raw = JSON.parse(readFileSync(CPAP, 'utf8'));
const cpapNights = Array.isArray(raw) ? raw : raw.nights || raw.exports || [];
const dev = new Map(); // 'YYYY-MM-DD' → { totalSec, pct } | { totalSec: 0 }
let multiSpan = 0;
for (const n of cpapNights) {
  const day = n._day || (n.recording && n.recording._day);
  if (!day) continue;
  const key = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
  const pb = (n.ganglior_events || []).filter((e) => e.impulse === 'periodic_breathing');
  if (pb.length > 1) multiSpan++;
  dev.set(key, deviceNight(pb));
}

/* THE OFFER, UNDER THE DEFAULT NIGHT RULE — `trio-batch.mjs` writes `YYYY-MM-DD` folders and this
   tool declares no rule of its own. A directory the rule refuses could only have been dropped one
   line below by the export-and-pairing test anyway, so the paired set does not move (measured on the
   real root, where the rule and the hand walk offered the same nights). */
const snap = snapshotNights(DIR);
/* 🔴 STAMP THE CODE THAT RAN, not the code at the end of the run. */
const commit = gitCommit();
const rows = [];
/* EVERY REMOVAL CARRIES ITS REASON. These three `continue`s used to spend a night in silence, which
   is how 108 of 147 offered nights left no trace in a κ over 39 (row
   2026-10-21-forty-one-corpus-enumerators-report-no-population). */
const dropped = [];
for (const night of snap.nights) {
  const f = join(DIR, night, `OxyDex_${night}.node-export.json`);
  if (!existsSync(f)) {
    dropped.push(`${night}: no OxyDex export`);
    continue;
  }
  if (!dev.has(night)) {
    dropped.push(`${night}: no device-scored CPAP night`);
    continue;
  }
  let j;
  try {
    j = JSON.parse(readFileSync(f, 'utf8'));
  } catch (e) {
    dropped.push(`${night}: unparseable OxyDex export (${e.message})`);
    continue;
  }
  const pb = (j.ganglior_events || []).filter((e) => e.impulse === 'periodic_breathing');
  const { sec: oxySec, noLength: oxyNoLength } = oxyBurden(pb);
  const D = dev.get(night);
  rows.push({ night, oxyN: pb.length, oxySec, oxyNoLength, devPresent: D.present, devSpans: D.spans, devSec: D.totalSec, devPct: D.pct });
}

const PT = pbTable(rows);
const { a, b, c, d } = PT; // both · device only · OxyDex only · neither
const kr = kappaOrRefusal(a, b, c, d);
const k = kr.k;
const both = PT.both;
const r =
  both.length >= 3
    ? pearson(
        both.map((x) => x.oxySec),
        both.map((x) => x.devSec)
      )
    : null;

/* THE SET MAY HAVE MOVED WHILE THIS RAN; the closing walk is what says so. */
const population = populationVerdict(snap, snapshotNights(DIR), {
  commit,
  tool: 'tools/pb-agreement.mjs',
  evidence: ['tools/pb-agreement.mjs', 'tools/corpus-scope.mjs']
});

/* A PARTIAL-LEG READ CANNOT REACH THE THREE-LEG STAMP RULE, so it owes the era of ITS OWN nights
   (row 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era). §∅: the data is
   present and the PROVENANCE is absent, so the number stands and the line names what is unrecorded. */
const ERA = eraCoverage(
  eraOfNights(
    DIR,
    rows.map((x) => x.night),
    { cwd: ROOT, commit }
  )
);

function printPopulation() {
  console.log(
    `  population: ${population.status} — ${population.population.checked} offered night(s) the run can report over, of ${population.population.eligible} it saw${population.reason ? ` · ${population.reason}` : ''}`
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`  the read paired ${rows.length} of the ${snap.n} offered under ${DIR}${snap.ok ? '' : ` · ${snap.reason}`}`);
  console.log(`  ${eraCoverageLine(ERA)}`);
  const noLength = rows.reduce((t, x) => t + x.oxyNoLength, 0);
  if (noLength) console.log(`  ${noLength} OxyDex episode(s) had no length and are not in the burden`);
  if (dropped.length) console.log(`  it removed ${dropped.length}, by name: ${dropped.slice(0, 8).join(' · ')}${dropped.length > 8 ? ` · … (+${dropped.length - 8})` : ''}`);
}

const VERDICT = pbVerdict({
  n: rows.length,
  table: { both: a, deviceOnly: b, oxyOnly: c, neither: d },
  kr,
  burdenR: r,
  bothN: both.length,
  multiSpanNights: multiSpan,
  removed: dropped.length,
  burdenAbsentNights: PT.burdenAbsent.length
});

if (AS_JSON) {
  console.log(
    JSON.stringify(
      {
        dir: DIR,
        cpap: CPAP,
        nights: rows.length,
        table: { both: a, deviceOnly: b, oxyOnly: c, neither: d },
        kappa: k,
        burdenR: r,
        multiSpanNights: multiSpan,
        burdenAbsent: PT.burdenAbsent,
        dropped,
        rows,
        verdict: VERDICT,
        corpusPopulation: population,
        era: ERA
      },
      null,
      2
    )
  );
  /* A RUN THAT PAIRED NOTHING IS NOT A SUCCESSFUL RUN. The verdict already said NOT_RUN and the
     exit code said 0, which is the half an unattended caller reads. */
  process.exit(rows.length ? 0 : 2);
}

console.log(`\npb-agreement — ${rows.length} paired night(s)`);
printPopulation();
console.log(`\nAn older device export has ONE PB event per night with meta.totalSec, a nightly TOTAL and not a`);
console.log(`located span. A newer one has an event for each span, with meta.durSec. ${multiSpan} night(s) carried more`);
console.log(`than one event. This is the night-level comparison, which the clock offset cannot affect.\n`);
console.log('                    OxyDex PB   OxyDex none');
console.log(`  device PB          ${String(a).padEnd(11)} ${b}`);
console.log(`  device none        ${String(c).padEnd(11)} ${d}`);
console.log(`\n  Cohen's kappa (chance-corrected agreement, n=${rows.length}): ${k == null ? `— REFUSED: ${kr.why}` : k.toFixed(3)}`);
console.log(`  OxyDex flags PB on ${a + c}/${rows.length} nights; the device on ${a + b}/${rows.length}.`);
if (r != null) console.log(`  burden correlation where BOTH fire (n=${both.length}): r = ${r.toFixed(3)}`);
else console.log(`  burden correlation: n=${both.length} nights where both fire — too few to report`);
if (PT.burdenAbsent.length) console.log(`  ${PT.burdenAbsent.length} night(s) where both fire lack a burden on one side and leave the correlation: ${PT.burdenAbsent.join(' · ')}`);
if (dropped.length) {
  console.log(`\n  the ${dropped.length} offered night(s) this run removed, with the reason each one carries:`);
  for (const line of dropped) console.log(`    ⊘ ${line}`);
}
console.log('');
/* THE OBJECT IS THE API (§🧾). This run DECIDES whether κ is defined, and until now it printed that
   decision only under `--json` — the prose went out and the object stayed in the process
   (row 2026-10-22-the-pb-agreement-verdict-is-printed-only-under-json). */
console.log(JSON.stringify({ verdict: VERDICT, corpusPopulation: population }, null, 2));
process.exit(rows.length ? 0 : 2);
