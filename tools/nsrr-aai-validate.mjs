#!/usr/bin/env node
/*
 * tools/nsrr-aai-validate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DOES OXYDEX'S AUTONOMIC AROUSAL INDEX TRACK EXPERT-SCORED AROUSALS? — a POOL SCORER, not a tool.
 *
 * `aai` is user-visible and graded `heuristic`, and its own registry citation says why: "internal.
 * HEURISTIC per the OxyDex Reference guide's pre-existing grade" — graded heuristic because nothing
 * external has ever checked it. SHHS1 carries the reference it lacks: expert-scored arousals, the
 * most frequent annotation in the corpus, on 5136 records.
 *
 * ── THIS IS A SCORER MODULE, AND THAT IS THE WHOLE DESIGN DECISION ────────────────────────────
 * It exports `makeRealm` / `poolScoreRecord` / `liveStat` and is driven by `tools/nsrr-score-pool.mjs`:
 *
 *     node tools/nsrr-score-pool.mjs --scorer ./nsrr-aai-validate.mjs --limit 200
 *
 * So it inherits the pool's worker parallelism, checkpoint/`--resume`, SIGKILL-survivability and
 * heartbeat rather than reimplementing any of them. That is §2.9 of the tool-build standard
 * (`briefs/TOOL-BUILD-STANDARD-2026-09-13-BRIEF.md`) applied to its own author: a first attempt at
 * this measurement WAS a standalone single-threaded script with no progress output, and it cost half
 * an hour of looking hung — the pool existed the whole time and was made scorer-generic precisely so
 * this would not happen.
 *
 * §2.6 — parallelism measured, not assumed: profiled per record, `processNight` is 4040 ms of a
 * 4112 ms total (98 %), with the EDF read 42 ms and row-building 22 ms. Serial scalar work over
 * 32 520 rows, so the parallelism that pays is ACROSS records, which is exactly what the pool does.
 * §2.11 — nothing here is GPU-accelerated and nothing should be; the per-record arrays are far too
 * small for dispatch to pay, the same finding as the SpO₂ scorer.
 *
 * ── THE MEASUREMENT ──────────────────────────────────────────────────────────────────────────
 * AAI is defined at `oxydex-dsp.js:4400` as `(spikes.length + odi4.count) / durationHr`. It is
 * reached through the SHIPPED path — `NSRR.edfToOxyRows` then `OxyDex._bare.processNight` — never a
 * reimplementation, because a hand-rolled row builder would measure this file's idea of the adapter
 * rather than the adapter.
 *
 * ⚠️ `edfToOxyRows` returns `{ rows, t0Ms, durSec, … }`, NOT an array. Reading `.length` on it is
 * `undefined`, and a guard written as `if (!conv.length) continue` therefore skips EVERY record while
 * looking like a validity check — which is how the first attempt ran the entire 5136-record corpus,
 * discarding all of it, and reported a fabricated "146 s/record". The real cost is 4.1 s.
 *
 * ⚠️ The reference is arousals per hour of SCORED SLEEP, not per hour of recording. Using wall time
 * inflates the denominator by whatever the subject spent awake, which on this cohort is substantial.
 *
 * ⚠️ AND THE TWO HALVES OF THE RATIO DO NOT SHARE ONE DENOMINATOR (Shrike ABS-gate 585 F1). The AAI
 * half divides by the RECORDED span (`conv.durSec`, the SpO2 series length), because that is the
 * metric OxyDex ships: OxyDex holds no hypnogram on this input, so it cannot measure a sleep hour.
 * The published ratio is therefore (TST / recording span) × the matched-denominator ratio. Shrike
 * measured that factor at a median of 0.679 over 60 SHHS1 records, and the adoption note records the
 * matched figure beside the published one (`verdict-adoption.json`, 0.3047 vs 0.4485).
 * `AAI-REFERENCE-DECISION-2026-12-02-BRIEF.md` decides what follows: this tool keeps reproducing the
 * shipped metric, the 2026-11-30 band and its FAIL stay frozen, and no band holds the AAI against the
 * expert arousal index again. A future band pre-states the construct AND the denominator it compares.
 * So do not "fix" the denominator here: a re-based ratio would quietly re-decide a frozen result.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry } from './argv-guard.mjs';

const ODI = await import('./nsrr-oxydex-odi.mjs');

/* the pool builds one realm per worker and reuses it; the ODI module already co-loads exactly the
   modules this needs (clock, kernel constants, the EDF reader, OxyDex, the NSRR adapter) */
export function makeRealm() {
  return ODI.makeRealm();
}

export function oxyEntry(ctx) {
  const ns = (ctx.OxyDex && (ctx.OxyDex._bare || ctx.OxyDex)) || null;
  if (!ns || typeof ns.processNight !== 'function') throw new Error('OxyDex.processNight not reachable — a silent empty result is the failure this guard prevents');
  return ns;
}

/* Arousals per hour of scored sleep, from the expert annotation. */
export function expertArousalIndex(xmlText, ann) {
  /* `\s*` because the DOM walk that supplies the denominator reads through whitespace, and the
     numerator must read the same file the same way (Shrike ABS-gate 585 F2). A re-indented export
     with a newline inside the tag counted 0 arousals before. The real corpus writes one tag per line,
     so no figure on record moves. */
  const n = (String(xmlText || '').match(/<EventConcept>\s*Arousal/g) || []).length;
  const sleepHr = ann && ann.nSleepEpochs ? (ann.nSleepEpochs * 30) / 3600 : null;
  /* §∅ — no scored sleep means no denominator, so no index. Never 0, which would read as a night
     with no arousals rather than a night that was never staged. */
  if (!(sleepHr > 0)) return null;
  return +(n / sleepHr).toFixed(3);
}

export function poolScoreRecord(ctx, rec) {
  const ns = oxyEntry(ctx);
  const xmlText = readFileSync(rec.xml, 'utf8');
  const edf = ctx.CpapEdf.readEDF(ODI.toArrayBuffer(readFileSync(rec.edf)));
  const conv = ctx.NSRR.edfToOxyRows(edf);
  /* ⚠️ `.rows`, not the object itself — see the header. */
  const rows = conv && conv.rows;
  if (!rows || !rows.length) return { id: rec.id, err: 'no SpO2 rows' };
  const night = ns.processNight(rows, 'nsrr');
  if (!night || !night.spikes || !night.odi4) return { id: rec.id, err: 'processNight produced no spikes/odi4' };
  const hrs = conv.durSec ? conv.durSec / 3600 : null;
  if (!(hrs > 0)) return { id: rec.id, err: 'no duration' };
  const ann = ctx.NSRR.parseNsrrXml(xmlText, conv.t0Ms || 0);
  const expAI = expertArousalIndex(xmlText, ann);
  return {
    id: rec.id,
    aai: +((night.spikes.length + night.odi4.count) / hrs).toFixed(3),
    expAI,
    spikes: night.spikes.length,
    odi4Count: night.odi4.count,
    hours: +hrs.toFixed(3),
    coveragePct: conv.spo2CoveragePct != null ? conv.spo2CoveragePct : null
  };
}

/* The UPPER of the two middle values for an even n — `median([1,2,3,4])` is 3. `nsrr-score-pool.median`
   uses the same rule, so this is a suite convention; it is stated here because it moves the headline. */
export function median(v) {
  const a = v.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
}

/* The pool's live statistic: the running AAI/expert ratio, so a partial run carries a real answer.
   Half-width is the between-record spread of the ratio — records are the unit of independence. */
export function liveStat(rows) {
  const p = (rows || []).filter((r) => r && !r.err && r.aai != null && r.expAI > 0);
  const ratio = p.map((r) => r.aai / r.expAI);
  let hw = null;
  if (ratio.length >= 5) {
    const mu = ratio.reduce((a, b) => a + b, 0) / ratio.length;
    const sd = Math.sqrt(ratio.reduce((a, b) => a + (b - mu) * (b - mu), 0) / (ratio.length - 1));
    hw = +((1.96 * sd) / Math.sqrt(ratio.length)).toFixed(4);
  }
  const det = [];
  /* n in the line itself (Shrike ABS-gate 585 S3): the pool prints `detail` verbatim, apart from the
     headline that carries its own n. Both medians read the same `p`, so one n covers both. */
  if (p.length) det.push('expert median ' + median(p.map((r) => r.expAI)) + '/h  ·  AAI median ' + median(p.map((r) => r.aai)) + '/h  ·  over ' + p.length + ' record(s)');
  return { label: 'median AAI / expert arousal index', value: median(ratio), halfWidth: hw, n: ratio.length, detail: det };
}

/* ── THE PRE-STATED BAND ════════════════════════════════════════════════
   `preStated` names the commit that FROZE this band, and that commit landed before this run scored
   its first record. The order is checkable from git, which is the whole point: a band written after
   the number is a number and not a test (HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF §2.1, §2.3).
   The run also scores only records this scorer has never seen — the pool's `--skip` names that
   slice — because a band written by someone who has seen a record's number does not test it.
   THE BAND, AS FROZEN: PASS when the median ratio is inside [0.8, 1.25], else FAIL. */
export const CRITERION = Object.freeze({
  name: 'median_aai_over_expert_arousal_index',
  threshold: Object.freeze([0.8, 1.25]),
  unit: 'ratio',
  direction: 'within',
  minN: 100,
  preStated: 'de6f819bd — briefs/HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md §5a'
});

/* Below the pre-stated minimum the run decides NOTHING and says so with both numbers: a band
   applied to 11 records is a band applied to noise, and reporting PASS there would be the failure
   this whole campaign exists to avoid. */
export function verdict(stat) {
  const n = stat && stat.n ? stat.n : 0;
  if (n < CRITERION.minN) return { status: 'UNDERPOWERED', reason: 'the pre-stated minimum is ' + CRITERION.minN + ' records and this run scored ' + n };
  if (stat.value == null) return { status: 'UNKNOWN', reason: 'the median ratio is null over ' + n + ' scored record(s) \u2014 there is no number to hold against the band' };
  const lo = CRITERION.threshold[0],
    hi = CRITERION.threshold[1];
  if (stat.value >= lo && stat.value <= hi) return { status: 'PASS', reason: null };
  return { status: 'FAIL', reason: 'median AAI/expert ratio ' + stat.value + ' over ' + n + ' record(s) is outside the pre-stated band [' + lo + ', ' + hi + ']' };
}

/* --verdict-sample: synthetic rows through the REAL liveStat and the REAL band — no EDF, no corpus,
   no git. The adoption check reads this object, so it exercises the band itself and never a copy of
   it, and the row count clears the pre-stated minimum so the sample shows a DECIDED status. */
export function sampleRows(n) {
  return Array.from({ length: n }, (_, i) => ({ aai: 10 + (i % 5) * 0.1, expAI: 10 }));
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
        { scorerSpec: './nsrr-aai-validate.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-09-22T00:00:00Z' }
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
      console.log('  ✕ ' + n + (d ? '  — ' + d : ''));
    }
  };
  console.log('▸ nsrr-aai-validate --selftest\n');

  const xml = '<EventConcept>Arousal|Arousal ()</EventConcept><EventConcept>Arousal|Arousal ()</EventConcept><EventConcept>Hypopnea|Hypopnea</EventConcept>';
  A('expert index: counts arousals per hour of SCORED SLEEP', expertArousalIndex(xml, { nSleepEpochs: 240 }) === 1, String(expertArousalIndex(xml, { nSleepEpochs: 240 })));
  A('expert index: ignores non-arousal events', expertArousalIndex(xml, { nSleepEpochs: 120 }) === 2);
  A('§∅: no scored sleep → null, never 0', expertArousalIndex(xml, { nSleepEpochs: 0 }) === null && expertArousalIndex(xml, null) === null);
  A('§∅: a night with sleep but no arousals is 0, which IS a measurement', expertArousalIndex('', { nSleepEpochs: 120 }) === 0);
  /* 585 F2 — the numerator reads through whitespace inside the tag, the way the DOM denominator does */
  const xmlWs = '<EventConcept>\n        Arousal|Arousal ()\n      </EventConcept><EventConcept>Hypopnea|Hypopnea</EventConcept>';
  A('expert index: a newline inside the tag still counts the arousal (585 F2)', expertArousalIndex(xmlWs, { nSleepEpochs: 120 }) === 1, String(expertArousalIndex(xmlWs, { nSleepEpochs: 120 })));
  A('expert index: …and a newline does not turn a hypopnea into one', expertArousalIndex('<EventConcept>\n Hypopnea</EventConcept>', { nSleepEpochs: 120 }) === 0);

  const rows = [
    { aai: 5, expAI: 20 },
    { aai: 6, expAI: 20 },
    { aai: 4, expAI: 20 },
    { aai: 5, expAI: 20 },
    { aai: 5, expAI: 20 },
    { aai: 5, expAI: 20 }
  ];
  const st = liveStat(rows);
  A('liveStat: reports the median ratio', Math.abs(st.value - 0.25) < 0.01, String(st.value));
  A('liveStat: publishes a between-record half-width once n>=5', st.halfWidth != null);
  A('liveStat: refuses a half-width below the floor', liveStat(rows.slice(0, 3)).halfWidth === null);
  A('liveStat: excludes errored rows rather than scoring them 0', liveStat([{ err: 'x' }, ...rows]).n === rows.length);
  A('liveStat: excludes a zero expert index (undefined ratio), never divides by it', liveStat([{ aai: 5, expAI: 0 }, ...rows]).n === rows.length);
  A('liveStat: an empty set yields a null value, not 0', liveStat([]).value === null);
  A('liveStat: carries the label the pool prints', /AAI/.test(liveStat([]).label));
  /* 585 S3 — the two medians name the records they read; the zero-index row is not one of them */
  const det3 = liveStat([
    { aai: 5, expAI: 0 },
    { aai: 5, expAI: 10 },
    { aai: 5, expAI: 10 }
  ]).detail[0];
  A('liveStat: the median line names its population (585 S3)', /over 2 record\(s\)/.test(det3), det3);

  let ctx = null;
  try {
    ctx = makeRealm();
  } catch (e) {
    console.log('    (realm: ' + String(e.message).slice(0, 60) + ')');
  }
  A('realm: loads and exposes the shipped path', !!(ctx && ctx.NSRR && typeof ctx.NSRR.edfToOxyRows === 'function'));
  if (ctx)
    A(
      'realm: OxyDex.processNight reachable from the namespace',
      (() => {
        try {
          oxyEntry(ctx);
          return true;
        } catch {
          return false;
        }
      })()
    );

  /* ── the pre-stated band ────────────────────────────────────────────────────────────────── */
  const vs = (value, n) => verdict({ value, n }).status;
  A('band: the frozen band is [0.8, 1.25] and names the commit that froze it', CRITERION.threshold[0] === 0.8 && CRITERION.threshold[1] === 1.25 && /de6f819bd/.test(CRITERION.preStated));
  A('band: a ratio inside the band PASSES', vs(1.0, 200) === 'PASS');
  A('band: BOTH edges are inside — the band is closed, as written', vs(0.8, 200) === 'PASS' && vs(1.25, 200) === 'PASS');
  A('band: just outside either edge FAILS', vs(0.79, 200) === 'FAIL' && vs(1.26, 200) === 'FAIL');
  A('band: under the pre-stated minimum n it is UNDERPOWERED, never PASS', vs(1.0, 99) === 'UNDERPOWERED');
  A('band: the UNDERPOWERED reason names the minimum AND the count as numbers', /100/.test(verdict({ value: 1, n: 99 }).reason) && /99/.test(verdict({ value: 1, n: 99 }).reason));
  A('band: §∅ a null statistic is UNKNOWN with a reason, never 0 and never a FAIL', vs(null, 200) === 'UNKNOWN' && verdict({ value: null, n: 200 }).reason != null);
  A('band: a FAIL names the number and the band', /0\.5/.test(verdict({ value: 0.5, n: 200 }).reason) && /0\.8/.test(verdict({ value: 0.5, n: 200 }).reason));
  A('band: a FAIL names the record count in the sentence that decides (585 S3)', /over 200 record\(s\)/.test(verdict({ value: 0.5, n: 200 }).reason), verdict({ value: 0.5, n: 200 }).reason);
  console.log('\n' + (bad ? '✕ ' + bad + ' failed, ' : '✓ ') + good + ' assertions passed');
  return bad ? 1 : 0;
}

/* §2.9/entry-point guard: importing this module must NOT run anything — the pool imports it in every
   worker, and a module with side effects on import would run its selftest N times. */
if (isCliEntry(import.meta.url) && process.argv.includes('--verdict-sample')) {
  await printVerdictSample();
  process.exit(0);
}
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) process.exit(selftest());
