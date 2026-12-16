#!/usr/bin/env node
/*
 * tools/nsrr-oxstat-validate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DOES THE OXIMETER'S OWN VALIDITY FLAG CHANGE ODI-4? — a POOL SCORER, not a tool.
 *
 * §∅ says a value that was not measured is null, and — for the case where the sentinel is IN BAND —
 * that "a consumer cannot null what it cannot distinguish", so "validity must travel OUT-OF-BAND".
 * SHHS1 ships exactly that out-of-band signal and nothing in this repo reads it: an `OX stat`
 * channel, 1 Hz, sample-aligned with `SaO2`.
 *
 * `to1Hz(sig, 40, 100)` nulls out-of-RANGE samples (fixed 2026-09-12, residue
 * `2026-09-12-nsrr-spo2-holds-across-dropouts`, withdrawn by its own fix). That guard cannot see an
 * IN-RANGE sample the device itself flagged, which is the residual case and the one this measures.
 *
 * ── THE FLAG IS NOT ASSUMED TO MEAN "INVALID" — IT IS SHOWN TO SEPARATE POPULATIONS ───────────
 * NSRR's documentation is not consulted here and no meaning is imputed from the value names. What is
 * measured is distributional, which is what §∅ prescribes ("detection is distributional, not a
 * literal"). Over the first 12 records, 367,680 samples:
 *
 *     stat 0   349,554 samples   100.0 % in-range   mean SpO₂ 95.00   p5 92.19
 *     stat 1       162 samples   100.0 % in-range   mean SpO₂ 87.95   p5 74.22
 *     stat 2    14,691 samples    50.5 % in-range   mean SpO₂ 94.19   p5 88.28
 *     stat 3     3,273 samples     0.1 % in-range
 *
 * Stat 3 and half of stat 2 are ALREADY excluded by the range guard. What survives it is 2.06 % of
 * all samples: in-range, device-flagged, and accepted as valid readings. Stat 1's p5 of 74.22 against
 * stat 0's 92.19 is the concerning part — flagged samples look like deep desaturations.
 *
 * ── THE COMPARISON IS PAIRED AND USES THE SHIPPED DETECTOR TWICE ──────────────────────────────
 * One `edfToOxyRows` conversion, then `processNight` on TWO versions of those rows: as-shipped, and
 * with flagged samples set to null. Same detector, same rows, one difference — so a change in ODI-4
 * is attributable to the flag and to nothing else. Nulling (rather than deleting) a sample is what
 * the adapter already does for a dropout, so the second arm exercises an existing, gated path rather
 * than a new one.
 *
 * ⚠️ THIS MEASURES A CONSEQUENCE, NOT A REMEDY. A difference in ODI-4 shows the flag matters; it does
 * NOT establish that excluding flagged samples is correct, because `OX stat`'s semantics are not
 * established here and a flag may mark a condition under which the reading is still true. Naming the
 * remedy needs the NSRR channel documentation, which is a separate unit.
 *
 * ── THIS IS A SCORER MODULE ───────────────────────────────────────────────────────────────────
 *     node tools/nsrr-score-pool.mjs --scorer ./nsrr-oxstat-validate.mjs --limit 300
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

/* Null every row the device flagged. Returns a NEW array — the as-shipped arm must keep its own rows
   unmutated, or the two arms would share state and the comparison would measure nothing. */
/* Shrike report 808 F1: the status index was the row index. The adapter reads `Math.floor(i * statFs)`
   (nsrr-adapter.js), so at any status rate but 1 Hz the two read different seconds. `statFs` is the
   status channel's own rate, and 1 Hz is the SHHS1 shape.
   Shrike report 808 S1: a second past the end of the status channel read as 0, which is "unflagged",
   with no count. It now counts as `uncovered`, the adapter's own `uncoveredSec`, so the output can say
   how much of the night no flag examined. */
export function maskFlagged(rows, statData, statFs = 1) {
  let masked = 0,
    inRangeFlagged = 0,
    uncovered = 0;
  const out = rows.map((r, i) => {
    const si = Math.floor(i * statFs);
    if (!statData || si >= statData.length) {
      uncovered++;
      return r;
    }
    const st = statData[si];
    if (st === 0 || !(st > 0)) return r;
    if (r.spo2 != null) inRangeFlagged++;
    masked++;
    return { ...r, spo2: null };
  });
  return { rows: out, masked, inRangeFlagged, uncovered };
}

export function poolScoreRecord(ctx, rec) {
  const edf = ctx.CpapEdf.readEDF(ODI.toArrayBuffer(readFileSync(rec.edf)));
  const stat = edf.signals && edf.signals['OX stat'];
  if (!stat || !stat.data) return { id: rec.id, err: 'no OX stat channel' };

  /* ⚠️ `processNight` MUTATES ITS INPUT — deliberately (`trimSensorWarmup` + `cleanArtifactHR` run
     in place, OXYDEX-HR-ARTIFACT-RUNAWAY-FIX). Measured 2026-09-20: `trimSensorWarmup` dropped leading
     rows on records in the paired set. The first version of this tool ran `processNight` on the
     as-shipped rows and THEN masked those same rows against `OX stat[i]`, so on any record the DSP
     trimmed, the status index was misaligned with the row it described and the "paired design" was
     not paired. Each arm therefore gets its OWN rows from its own `edfToOxyRows` call, and every
     count taken for comparison is taken BEFORE a DSP call can touch the array. */
  const convA = ctx.NSRR.edfToOxyRows(edf, { ignoreOxStat: true }); // pre-fix behaviour, explicitly
  const convB = ctx.NSRR.edfToOxyRows(edf); // the adapter's own behaviour since 2026-09-20
  if (!convA || !convA.rows || !convA.rows.length) return { id: rec.id, err: 'no rows' };

  /* Independent count of what the status channel flags, on fresh rows, BEFORE any DSP call — the
     figure the adapter's `oxStat` must reproduce, or one of the two is wrong. */
  if (!(stat.fs > 0)) return { id: rec.id, err: 'OX stat channel states no rate' };
  const m = maskFlagged(convA.rows, stat.data, stat.fs);
  const totalSamples = convA.rows.length;
  const adapterAgrees = !!(
    convB &&
    convB.oxStat &&
    convB.oxStat.applied &&
    convB.oxStat.flaggedSec === m.masked &&
    convB.oxStat.inRangeFlaggedSec === m.inRangeFlagged &&
    convB.oxStat.uncoveredSec === m.uncovered
  );

  const asShipped = ctx.OxyDex._bare.processNight(convA.rows); // consumes convA.rows
  const masked = ctx.OxyDex._bare.processNight(convB.rows); // consumes convB.rows

  const rate = (n) => (n && n.odi4 && n.odi4.rate != null ? +n.odi4.rate : null);
  const a = rate(asShipped),
    b = rate(masked);
  return {
    id: rec.id,
    odi4Shipped: a,
    odi4Masked: b,
    delta: a != null && b != null ? +(b - a).toFixed(3) : null,
    flaggedSamples: m.masked,
    flaggedInRange: m.inRangeFlagged,
    totalSamples,
    flaggedPct: totalSamples ? +((100 * m.masked) / totalSamples).toFixed(3) : null,
    uncoveredSec: m.uncovered,
    adapterAgrees
  };
}

export function liveStat(rows) {
  const all = (rows || []).filter((r) => r && !r.err);
  const p = all.filter((r) => r.delta != null);
  const d = p.map((r) => r.delta);
  /* Shrike report 808 F2: this was 1.96 sd/sqrt(n), the interval of the MEAN, beside a MEDIAN. It is
     now the median's standard error by the pool's estimator (`medianHalfWidth` in
     nsrr-score-pool.mjs: 1.253 sigma/sqrt(n), sigma from the IQR). The pool is not imported: a pool
     worker loads this scorer. A zero IQR refuses rather than claim infinite precision. */
  let hw = null;
  if (d.length >= 5) {
    const v = d.slice().sort((a, b) => a - b);
    const q = (f) => v[Math.min(v.length - 1, Math.floor(f * v.length))];
    const sigma = (q(0.75) - q(0.25)) / 1.349;
    hw = sigma > 0 ? +((1.253 * sigma) / Math.sqrt(v.length)).toFixed(4) : null;
  }
  const det = [];
  if (p.length) {
    det.push('ODI-4 median — as shipped ' + median(p.map((r) => r.odi4Shipped)) + '   flag-masked ' + median(p.map((r) => r.odi4Masked)));
    const moved = p.filter((r) => Math.abs(r.delta) >= 0.1).length;
    det.push('records whose ODI-4 moves >= 0.1/h: ' + moved + '/' + p.length);
    det.push('device-flagged samples: median ' + median(p.map((r) => r.flaggedPct)) + '% of the night; in-range (accepted today) median ' + median(p.map((r) => r.flaggedInRange)));
  }
  /* Shrike report 808 S1: the seconds past the status channel's end, which no flag examined */
  const tail = p.filter((r) => r.uncoveredSec > 0);
  if (p.length)
    det.push('status channel ended early on ' + tail.length + '/' + p.length + ' record(s)' + (tail.length ? '; unexamined seconds median ' + median(tail.map((r) => r.uncoveredSec)) : ''));
  const disagree = p.filter((r) => r.adapterAgrees === false).length;
  if (p.length) det.push('adapter disagrees with the independent mask on ' + disagree + '/' + p.length + ' record(s)');
  const noStat = (rows || []).filter((r) => r && r.err === 'no OX stat channel').length;
  if (noStat) det.push(noStat + ' record(s) carry no OX stat channel at all');
  /* Shrike 2204 A6: a record refused before scoring is counted by its reason, never dropped unseen. */
  const errs = (rows || []).filter((r) => r && r.err && r.err !== 'no OX stat channel');
  if (errs.length) {
    const by = {};
    for (const r of errs) by[r.err] = r.err in by ? by[r.err] + 1 : 1;
    det.push(
      errs.length +
        ' record(s) refused before scoring: ' +
        Object.entries(by)
          .sort((a, b) => b[1] - a[1])
          .map(([w, k]) => k + ' × ' + w)
          .join(' · ')
    );
  }
  return { label: 'median ODI-4 change when device-flagged samples are nulled, events/h', value: median(d), halfWidth: hw, n: d.length, detail: det };
}

/* ── THE PRE-STATED BAND ════════════════════════════════════════════════
   `preStated` names the commit that FROZE this band, and that commit landed before this run scored
   its first record. The order is checkable from git, which is the whole point: a band written after
   the number is a number and not a test (HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF §2.1, §2.3).
   The run also scores only records this scorer has never seen — the pool's `--skip` names that
   slice — because a band written by someone who has seen a record's number does not test it.
   THE BAND, AS FROZEN: PASS when the median ODI-4 change from nulling device-flagged samples is
   within +/-0.5 events/h, else FAIL. The statistic is signed and the band is on its MAGNITUDE,
   because a flag that moves the index either way moves it. */
export const CRITERION = Object.freeze({
  name: 'median_abs_odi4_change_when_flagged_samples_are_nulled',
  threshold: 0.5,
  unit: 'events/h',
  direction: 'lte',
  minN: 100,
  preStated: 'de6f819bd — briefs/HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md §5a'
});

export function verdict(stat) {
  const n = stat && stat.n ? stat.n : 0;
  if (n < CRITERION.minN) return { status: 'UNDERPOWERED', reason: 'the pre-stated minimum is ' + CRITERION.minN + ' records and this run scored ' + n };
  if (stat.value == null) return { status: 'UNKNOWN', reason: 'the median change is null over ' + n + ' scored record(s) \u2014 there is no number to hold against the band' };
  const t = CRITERION.threshold;
  if (Math.abs(stat.value) <= t) return { status: 'PASS', reason: null };
  return { status: 'FAIL', reason: 'median ODI-4 change ' + stat.value + ' events/h exceeds the pre-stated +/-' + t + ' when device-flagged samples are nulled' };
}

/* --verdict-sample: synthetic rows through the REAL liveStat and the REAL band — no EDF, no corpus,
   no git. The adoption check reads this object, so it exercises the band itself and never a copy of
   it, and the row count clears the pre-stated minimum so the sample shows a DECIDED status. */
export function sampleRows(n) {
  return Array.from({ length: n }, (_, i) => ({
    delta: ((i % 3) - 1) * 0.1,
    odi4Shipped: 12,
    odi4Masked: 12 + ((i % 3) - 1) * 0.1,
    flaggedPct: 2,
    flaggedInRange: 1
  }));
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
        { scorerSpec: './nsrr-oxstat-validate.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-09-22T00:00:00Z' }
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

  const rows = [
    { tMs: 0, spo2: 97, hr: 60 },
    { tMs: 1000, spo2: 74, hr: 61 },
    { tMs: 2000, spo2: 96, hr: 60 },
    { tMs: 3000, spo2: null, hr: 60 }
  ];
  const r = maskFlagged(rows, [0, 1, 0, 2]);
  A('maskFlagged: nulls the flagged sample', r.rows[1].spo2 === null);
  A('maskFlagged: leaves unflagged samples untouched', r.rows[0].spo2 === 97 && r.rows[2].spo2 === 96);
  A('maskFlagged: counts flagged samples', r.masked === 2);
  A('maskFlagged: counts only those that WERE in-range (the ones accepted today)', r.inRangeFlagged === 1);
  A('maskFlagged: does NOT mutate the caller’s rows — the two arms must not share state', rows[1].spo2 === 74);
  A('maskFlagged: an all-clean night masks nothing', maskFlagged(rows, [0, 0, 0, 0]).masked === 0);
  A('maskFlagged: an absent stat channel masks nothing rather than everything', maskFlagged(rows, null).masked === 0);
  /* Shrike report 808 S1 and F1 */
  const short = maskFlagged(rows, [0, 1]);
  A('maskFlagged: seconds past the status end are COUNTED as uncovered (808 S1)', short.uncovered === 2 && short.masked === 1, JSON.stringify([short.uncovered, short.masked]));
  A('maskFlagged: CONTROL · a full status channel leaves nothing uncovered', r.uncovered === 0);
  const twoHz = maskFlagged(rows, [0, 0, 1, 0, 0, 0, 0, 0], 2);
  A(
    'maskFlagged: a 2 Hz status channel reads sample floor(i * fs) (808 F1)',
    twoHz.masked === 1 && twoHz.rows[1].spo2 === null && twoHz.uncovered === 0,
    JSON.stringify([twoHz.masked, twoHz.uncovered])
  );

  const mk = (a, b, pct) => ({ odi4Shipped: a, odi4Masked: b, delta: +(b - a).toFixed(3), flaggedPct: pct, flaggedInRange: 5 });
  const st = liveStat([mk(10, 8, 2), mk(12, 9, 2), mk(14, 11, 2), mk(11, 9, 2), mk(13, 10, 2)]);
  A(
    'liveStat: a refused record is counted by its reason (2204 A6)',
    liveStat([{ err: 'OX stat channel states no rate' }, mk(10, 8, 2)]).detail.some((d) => /^1 record\(s\) refused before scoring: 1 × OX stat channel states no rate$/.test(d))
  );
  A('liveStat: negative when masking REMOVES events', st.value < 0);
  A('liveStat: publishes a half-width once n>=5', st.halfWidth != null);
  /* Shrike report 808 F2: one large change among small ones. The mean interval read about 18. */
  const sk = liveStat([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 100].map((g) => mk(10, 10 + g, 1)));
  A('liveStat: the half-width belongs to the median, not the mean (808 F2)', sk.value === 0 && sk.halfWidth > 0 && sk.halfWidth < 1, String(sk.halfWidth));
  const tl = liveStat([
    { ...mk(10, 9, 1), uncoveredSec: 30 },
    { ...mk(10, 9, 1), uncoveredSec: 0 }
  ]);
  A(
    'liveStat: names the records whose status channel ended early (808 S1)',
    tl.detail.some((x) => /ended early on 1\/2 .*median 30/.test(x)),
    JSON.stringify(tl.detail)
  );
  A('liveStat: positive when masking ADDS events (the statistic has a sign)', liveStat([mk(8, 10, 2), mk(9, 12, 2), mk(11, 14, 2), mk(9, 11, 2), mk(10, 13, 2)]).value > 0);
  A('liveStat: exactly zero when the flag changes nothing', liveStat([mk(10, 10, 0), mk(12, 12, 0), mk(9, 9, 0), mk(8, 8, 0), mk(7, 7, 0)]).value === 0);
  A(
    'liveStat: reports records with no OX stat rather than dropping them silently',
    liveStat([mk(10, 10, 0), { err: 'no OX stat channel' }]).detail.some((x) => /no OX stat/.test(x))
  );

  /* ── the pre-stated band ────────────────────────────────────────────────────────────────── */
  const vs = (value, n) => verdict({ value, n }).status;
  A('band: the frozen band is +/-0.5 events/h and names the commit that froze it', CRITERION.threshold === 0.5 && CRITERION.direction === 'lte' && /de6f819bd/.test(CRITERION.preStated));
  A('band: a change inside the band PASSES', vs(0.2, 200) === 'PASS' && vs(-0.2, 200) === 'PASS');
  A('band: the edge is INSIDE, as frozen', vs(0.5, 200) === 'PASS' && vs(-0.5, 200) === 'PASS');
  A('band: the band is on the MAGNITUDE — a big change either way FAILS', vs(0.9, 200) === 'FAIL' && vs(-0.9, 200) === 'FAIL');
  A('band: under the pre-stated minimum n it is UNDERPOWERED, never PASS', vs(0.1, 99) === 'UNDERPOWERED');
  A('band: the UNDERPOWERED reason names the minimum AND the count as numbers', /100/.test(verdict({ value: 0, n: 99 }).reason) && /99/.test(verdict({ value: 0, n: 99 }).reason));
  A('band: §∅ a null statistic is UNKNOWN with a reason, never a PASS at 0', vs(null, 200) === 'UNKNOWN' && verdict({ value: null, n: 200 }).reason != null);
  console.log('\n' + (bad ? '✗ ' + bad + ' failed' : '✓ all ' + good + ' assertions passed'));
  return bad ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  /* THIS TOOL IS ITS SELFTEST: the whole CLI is the planted-truth run, so the flag is accepted and
     anything else is refused rather than ignored. The read is also the DISCOVERY the gates key on —
     the CI loop finds a tool by grepping the literal `--selftest` out of `tools/*.mjs`, and this file
     carried it ZERO times, so these assertions ran in neither gate until 2026-10-21. */
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--selftest', '--verdict-sample'] }, { tool: 'nsrr-oxstat-validate' });
  if (process.argv.includes('--verdict-sample')) {
    await printVerdictSample();
    process.exit(0);
  }
  process.exit(selftest());
}
