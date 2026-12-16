#!/usr/bin/env node
/*
 * tools/nsrr-aai-overlap.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DOES THE AAI MISS AROUSALS, OR COUNT A DIFFERENT EVENT? — a POOL SCORER, not a tool.
 *
 * `tools/nsrr-aai-validate.mjs` decided, on records it had never seen, that OxyDex's AAI reads
 * 0.3047 of the expert arousal index against a band frozen at [0.8, 1.25] — residue row
 * `2026-11-30-the-aai-scorer-reads-a-third-of-the-expert-arousal-index`. A RATIO ALONE CANNOT SAY
 * WHY. Two readings fit the same number and they call for opposite remedies:
 *
 *   (A) THE DETECTOR UNDER-COUNTS. The AAI's events are arousals, there are simply too few of
 *       them, and the detector owes a sensitivity fix.
 *   (B) THE REFERENCE COUNTS A DIFFERENT EVENT. The AAI's events are a real SUBSET of the expert
 *       arousals — the ones with an autonomic signature — and no sensitivity fix is owed, because
 *       a subset detector cannot reach 1.0 against its own superset.
 *
 * A ratio is identical under both. TEMPORAL ASSOCIATION SEPARATES THEM, and that is what this
 * scorer measures: do the AAI's own events land ON the expert's arousals more often than their
 * own rate would put them there by chance?
 *
 *   - Under (B) the events are real arousals, so PRECISION runs well above the chance rate: the
 *     detector finds few, and the ones it finds are the reference's.
 *   - Under (A) — specifically under the reading where the detector fires on something that is not
 *     an arousal — precision sits AT the chance rate, and the deficit is not sensitivity at all.
 *
 * ⚠️ PRECISION ALONE PROVES NOTHING WITHOUT ITS CHANCE RATE. Expert arousals cover a large share
 * of a SHHS1 night (183 arousals × ~25 s is over an hour on the first record of the cohort), so a
 * detector firing at uniformly random times already scores a high raw precision. The statistic is
 * therefore the LIFT — precision divided by the share of the recording the (tolerance-expanded)
 * arousal windows cover. Lift 1.0 is chance. A raw precision of 0.4 against a 0.4 coverage share
 * is a detector that has found nothing.
 *
 * TWO NULLS, because one null is an assumption:
 *   - ANALYTIC: the union coverage share of the expanded windows over the recording span. Exact,
 *     deterministic, no seed.
 *   - EMPIRICAL: the same spikes circularly shifted by 20 deterministic offsets (span·k/21), which
 *     keeps the spike COUNT and the window structure and destroys only the alignment. No RNG, so
 *     the figure is reproducible from the record alone.
 * They answer the same question two ways; a disagreement between them is a finding, not a detail.
 *
 * ── WHAT THE AAI'S "EVENTS" ACTUALLY ARE, and why this reads the HR spikes ──────────────────────
 * The shipped index is `oxydex-dsp.js:5972`:
 *
 *     autoArousalIdx = (spikes.length + odi4.count) / durationHr
 *
 * so its numerator SUMS a pulse-surge count and a DESATURATION count. Only the first half is an
 * arousal-like event, and only the first half carries per-event times a consumer can reach:
 * `detectODI` returns `{ count, rate }` and no event list. This scorer therefore measures the HR
 * SPIKES — which is exactly the construct `OxyDex Reference.html` names ("AAI counts autonomic
 * arousals visible in heart rate") — and reports the ODI-4 half as the composition figure it is.
 * It does NOT re-time the ODI-4 events; claiming an overlap for events whose times were never read
 * would be the kind of number this repo exists to not publish.
 *
 * ⚠️ THE TIME ORIGINS MUST COINCIDE, AND A MISMATCH WOULD READ AS ZERO OVERLAP. The annotation
 * `<Start>` is seconds from EDF start; `edfToOxyRows` sets `t0Ms = edf.clock.t0Ms` and lays rows at
 * 1 Hz from index 0 with no trimming, so a spike's second from start is `(spikeTMs − t0Ms)/1000`.
 * That identity is ASSERTED per record (`spike time outside the recording span`), because a silent
 * origin shift is indistinguishable from a detector that found nothing — the exact failure this
 * scorer exists to rule out.
 *
 * ⚠️ Spike times are the vendor string `HH:MM:SS DD/MM/YYYY` (`fmtTimeFull`). They go through
 * `DexClock.parseTimestamp` per the Clock Contract §2.4 — never `new Date(str)`.
 *
 * ⚠️ The expert index is per hour of SCORED SLEEP; the shipped AAI is per hour of RECORDING. This
 * scorer carries BOTH denominators so the asymmetry is a measured number rather than a caveat.
 *
 * Driven by the pool, which owns the parallelism, checkpointing and heartbeat:
 *
 *     node tools/nsrr-score-pool.mjs --scorer ./nsrr-aai-overlap.mjs --skip 60 --limit 500 \
 *       --edfs /mnt/nas/nsrr/nsrr-shhs1/shhs/polysomnography/edfs/shhs1 \
 *       --xml  /mnt/nas/nsrr/nsrr-shhs1/shhs/polysomnography/annotations-events-nsrr/shhs1
 *
 * ⚠️ `tools/nsrr-score-pool.mjs` HAS NO `--help`. An unrecognised flag is not an error there: the
 * run starts with every default, which means the WHOLE 5136-record cohort off the two default
 * roots. Read the flags in `main()`; do not probe for them.
 *
 * POOLED FIGURES ONLY, per the owner's NSRR ruling — no record id is printed or stored.
 */
import { readFileSync } from 'node:fs';
import { isCliEntry } from './argv-guard.mjs';

const ODI = await import('./nsrr-oxydex-odi.mjs');

/* The match tolerance, frozen with this file. An autonomic surge FOLLOWS the cortical arousal that
   drives it, and the spike's stamp is its onset second, so the window is asymmetric: a little
   before (scorer-marked onset can trail the physiological one) and more after. These are seconds. */
export const PRE_SEC = 5;
export const POST_SEC = 15;
/* Deterministic circular-shift null. 20 offsets at span·k/21 — no RNG, so the empirical chance rate
   is reproducible from the record alone. */
export const NULL_SHIFTS = 20;

export function makeRealm() {
  return ODI.makeRealm();
}

export function oxyEntry(ctx) {
  const ns = (ctx.OxyDex && (ctx.OxyDex._bare || ctx.OxyDex)) || null;
  if (!ns || typeof ns.processNight !== 'function') throw new Error('OxyDex.processNight not reachable — a silent empty result is the failure this guard prevents');
  return ns;
}

/* ── the expert side ══════════════════════════════════════════════════════════════════════════ */

/* Every scored arousal as { sec, durSec }, read per ScoredEvent block so a Start can never be
   paired with another event's Duration. `parseNsrrXml` DISCARDS arousals (it keeps respiratory
   events and stages only), which is why this reads the XML directly. */
export function arousalWindows(xmlText) {
  const text = String(xmlText || '');
  const blocks = text.match(/<ScoredEvent[\s\S]*?<\/ScoredEvent>/g) || [];
  const out = [];
  for (const b of blocks) {
    const c = /<EventConcept>([\s\S]*?)<\/EventConcept>/.exec(b);
    if (!c || !/^Arousal/.test(c[1].trim())) continue;
    const s = /<Start>([\s\S]*?)<\/Start>/.exec(b);
    const d = /<Duration>([\s\S]*?)<\/Duration>/.exec(b);
    const sec = s ? parseFloat(s[1]) : null;
    const durSec = d ? parseFloat(d[1]) : null;
    /* §∅ an arousal with no start is not an arousal at second 0. It is an unusable annotation, and
       it is carried as such so the count can be held against the reference regex. */
    out.push({ sec: Number.isFinite(sec) ? sec : null, durSec: Number.isFinite(durSec) ? durSec : null });
  }
  return out;
}

/* The count `nsrr-aai-validate.mjs` uses for its index, so the two tools can be held against each
   other. A disagreement with `arousalWindows` means one of the two readings is wrong. */
export function arousalCountByRegex(xmlText) {
  return (String(xmlText || '').match(/<EventConcept>Arousal/g) || []).length;
}

/* ── intervals ════════════════════════════════════════════════════════════════════════════════ */

/* Merge to disjoint, ascending, clipped to [0, spanSec]. A window wholly outside the span drops. */
export function mergeClip(intervals, spanSec) {
  const a = (intervals || [])
    .filter((w) => w && Number.isFinite(w[0]) && Number.isFinite(w[1]) && w[1] > 0 && w[0] < spanSec)
    .map((w) => [Math.max(0, w[0]), Math.min(spanSec, w[1])])
    .filter((w) => w[1] > w[0])
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const w of a) {
    const last = out[out.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else out.push([w[0], w[1]]);
  }
  return out;
}

export function unionSec(merged) {
  return (merged || []).reduce((s, w) => s + (w[1] - w[0]), 0);
}

/* Is t inside any interval of a DISJOINT ASCENDING list? Binary search — the lists here run to
   hundreds of windows and the shift null calls this 20× per spike. */
export function inAny(merged, t) {
  let lo = 0,
    hi = (merged || []).length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < merged[mid][0]) hi = mid - 1;
    else if (t > merged[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/* ── the detector side ════════════════════════════════════════════════════════════════════════ */

/* Each HR spike's second from recording start, via the ONE parser. Returns null when any spike's
   stamp will not parse or lands off the span — see the origin warning in the header. */
export function spikeSecs(ctx, spikes, t0Ms, spanSec) {
  const parse = ctx && ctx.DexClock && ctx.DexClock.parseTimestamp;
  if (typeof parse !== 'function') return { secs: null, err: 'DexClock.parseTimestamp not in the realm' };
  const secs = [];
  for (const sp of spikes || []) {
    const p = parse(sp && sp.time);
    if (!p || p.tMs == null) return { secs: null, err: 'a spike stamp did not parse' };
    const sec = (p.tMs - t0Ms) / 1000;
    /* The origin assertion. A shifted origin would read as a detector that found nothing. */
    if (!(sec >= -1 && sec <= spanSec + 1)) return { secs: null, err: 'spike time outside the recording span' };
    secs.push(sec);
  }
  return { secs, err: null };
}

/* ── the measurement ══════════════════════════════════════════════════════════════════════════ */

/* precision, its two chance rates, the lift over each, and recall.
   §∅ every quantity is null when its own input is absent — never 0, which would read as a measured
   disagreement rather than as nothing to measure.

   `pre` / `post` are LAST and OPTIONAL, defaulting to the frozen tolerance, so the run's own values
   stay frozen in the file while the selftest can vary them. WHY THAT MATTERS: the first question a
   reader asks of a window-matching figure is whether the window width chose the answer. It cannot
   choose this one, because the lift divides by the coverage share — widening the window raises
   precision AND the chance rate together — and the assertions below hold a chance detector at
   lift ≈ 1 across a 20× range of tolerances while a real detector stays far above it. */
export function overlapStats(secs, windows, spanSec, pre, post) {
  const PRE = Number.isFinite(pre) ? pre : PRE_SEC;
  const POST = Number.isFinite(post) ? post : POST_SEC;
  const usable = (windows || []).filter((w) => w && Number.isFinite(w.sec));
  const expanded = usable.map((w) => [w.sec - PRE, w.sec + (Number.isFinite(w.durSec) ? w.durSec : 0) + POST]);
  const merged = mergeClip(expanded, spanSec);
  const covered = unionSec(merged);
  const chance = spanSec > 0 ? covered / spanSec : null;
  const n = (secs || []).length;

  let hits = null,
    precision = null;
  if (n > 0 && merged.length) {
    hits = 0;
    for (const t of secs) if (inAny(merged, t)) hits++;
    precision = hits / n;
  }

  /* The empirical null: the same spikes, the same windows, only the alignment destroyed. */
  let nullPrecision = null;
  if (n > 0 && merged.length && spanSec > 0) {
    let acc = 0;
    for (let k = 1; k <= NULL_SHIFTS; k++) {
      const off = (spanSec * k) / (NULL_SHIFTS + 1);
      let h = 0;
      for (const t of secs) {
        let s = (t + off) % spanSec;
        if (s < 0) s += spanSec;
        if (inAny(merged, s)) h++;
      }
      acc += h / n;
    }
    nullPrecision = acc / NULL_SHIFTS;
  }

  /* Recall over the arousals that have a usable start, matched one window at a time (NOT the merged
     list — merging would let one spike claim every arousal it touched). */
  let recall = null;
  if (usable.length && n > 0) {
    let matched = 0;
    for (const w of usable) {
      const lo = w.sec - PRE,
        hi = w.sec + (Number.isFinite(w.durSec) ? w.durSec : 0) + POST;
      for (const t of secs) {
        if (t >= lo && t <= hi) {
          matched++;
          break;
        }
      }
    }
    recall = matched / usable.length;
  }

  return {
    nSpikes: n,
    nArousalUsable: usable.length,
    hits,
    precision: precision == null ? null : +precision.toFixed(4),
    chance: chance == null ? null : +chance.toFixed(4),
    nullPrecision: nullPrecision == null ? null : +nullPrecision.toFixed(4),
    lift: precision != null && chance > 0 ? +(precision / chance).toFixed(4) : null,
    /* precision cannot exceed 1, so the lift cannot exceed 1/chance. A record whose expanded arousal
       windows already cover most of the night CANNOT evidence a lift, whatever its detector does —
       and that is a limit of the record, not a result about the detector. Published so a reader can
       see whether the measurement had room to look (§4c's "could not look" is not a verdict). */
    liftCeiling: chance > 0 ? +(1 / chance).toFixed(4) : null,
    liftEmpirical: precision != null && nullPrecision > 0 ? +(precision / nullPrecision).toFixed(4) : null,
    recall: recall == null ? null : +recall.toFixed(4)
  };
}

export function poolScoreRecord(ctx, rec) {
  const ns = oxyEntry(ctx);
  const xmlText = readFileSync(rec.xml, 'utf8');
  const edf = ctx.CpapEdf.readEDF(ODI.toArrayBuffer(readFileSync(rec.edf)));
  const conv = ctx.NSRR.edfToOxyRows(edf);
  /* ⚠️ `.rows`, not the object itself — `edfToOxyRows` returns a record, and `.length` on it is
     `undefined`, which a truthiness guard reads as "no rows" for EVERY record. */
  const rows = conv && conv.rows;
  if (!rows || !rows.length) return { id: rec.id, err: 'no SpO2 rows' };
  const night = ns.processNight(rows, 'nsrr');
  if (!night || !night.spikes || !night.odi4) return { id: rec.id, err: 'processNight produced no spikes/odi4' };
  const recHr = conv.durSec ? conv.durSec / 3600 : null;
  if (!(recHr > 0)) return { id: rec.id, err: 'no duration' };
  const t0Ms = conv.t0Ms;
  if (t0Ms == null) return { id: rec.id, err: 'no t0Ms' };
  const spanSec = conv.durSec;

  const ann = ctx.NSRR.parseNsrrXml(xmlText, t0Ms);
  const sleepHr = ann && ann.nSleepEpochs ? (ann.nSleepEpochs * 30) / 3600 : null;
  const windows = arousalWindows(xmlText);
  const byRegex = arousalCountByRegex(xmlText);
  /* The two readings of the same annotation must agree, or one of them is wrong and every figure
     below inherits it. */
  if (windows.length !== byRegex) return { id: rec.id, err: 'arousal count disagrees between the block read and the reference regex' };
  if (!windows.length) return { id: rec.id, err: 'no scored arousals' };

  const sp = spikeSecs(ctx, night.spikes, t0Ms, spanSec);
  if (sp.err) return { id: rec.id, err: sp.err };
  const ov = overlapStats(sp.secs, windows, spanSec);

  const nArousal = windows.length;
  /* §∅ Shrike report 801 F1: the expert index divides by the arousals a reader can place in time.
     The file's own rule says a block with no start is no arousal, so it leaves the index too. */
  const nPlaced = ov.nArousalUsable;
  const odi4Count = night.odi4.count;
  /* The shipped index, reproduced — NOT recomputed on a denominator of this file's choosing. */
  const aai = odi4Count != null ? +((night.spikes.length + odi4Count) / recHr).toFixed(3) : null;
  return {
    /* the pool keys its population accounting on `id`, so the ROW carries it; the owner's NSRR
       ruling governs what is PUBLISHED, and every figure this tool reports is pooled. */
    id: rec.id,
    ...ov,
    aai,
    /* the expert index on BOTH denominators, so the asymmetry is a number */
    expAISleep: sleepHr > 0 ? +(nPlaced / sleepHr).toFixed(3) : null,
    expAIRec: +(nPlaced / recHr).toFixed(3),
    /* the AAI on the expert's own denominator — what the ratio reads once the normalisation matches */
    aaiSleep: sleepHr > 0 && odi4Count != null ? +((night.spikes.length + odi4Count) / sleepHr).toFixed(3) : null,
    /* the arousal-like half alone, on the expert's denominator */
    spikeIdxSleep: sleepHr > 0 ? +(night.spikes.length / sleepHr).toFixed(3) : null,
    nArousal,
    nArousalNoStart: nArousal - nPlaced,
    odi4Count,
    recHr: +recHr.toFixed(3),
    sleepHr: sleepHr > 0 ? +sleepHr.toFixed(3) : null,
    coveragePct: conv.spo2CoveragePct != null ? conv.spo2CoveragePct : null
  };
}

export function median(v) {
  const a = (v || []).filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
}

/* The pool's live statistic: the running median LIFT, so a partial run already carries the answer
   to the diagnostic question. Records are the unit of independence, so the half-width is the
   between-record spread of the lift. */
export function liveStat(rows) {
  const p = (rows || []).filter((r) => r && !r.err && r.lift != null);
  const lift = p.map((r) => r.lift);
  let hw = null;
  if (lift.length >= 5) {
    const mu = lift.reduce((a, b) => a + b, 0) / lift.length;
    const sd = Math.sqrt(lift.reduce((a, b) => a + (b - mu) * (b - mu), 0) / (lift.length - 1));
    hw = +((1.96 * sd) / Math.sqrt(lift.length)).toFixed(4);
  }
  const det = [];
  /* Shrike report 801 S2: each pooled median names the records behind it, of the records that
     produced a lift. A ratio leaves a record with no sleep-hour index or a null AAI, and says so. */
  const medN = (xs) => {
    const a = xs.filter((x) => x != null && Number.isFinite(x));
    return `${median(a)} (n ${a.length} of ${p.length})`;
  };
  const ratio = (num) => p.map((r) => (r.expAISleep > 0 && Number.isFinite(r[num]) ? r[num] / r.expAISleep : null));
  if (p.length) {
    det.push('precision ' + medN(p.map((r) => r.precision)) + '  ·  chance ' + medN(p.map((r) => r.chance)) + '  ·  empirical null ' + medN(p.map((r) => r.nullPrecision)));
    det.push('recall ' + medN(p.map((r) => r.recall)) + '  ·  empirical lift ' + medN(p.map((r) => r.liftEmpirical)));
    det.push('AAI/expert per-sleep-hour ' + medN(ratio('aaiSleep')) + '  ·  per the shipped denominators ' + medN(ratio('aai')));
  }
  /* Shrike 2204 A6: a record refused before scoring is counted by its reason, never dropped unseen. */
  const errs = (rows || []).filter((r) => r && r.err);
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
  const noLift = (rows || []).filter((r) => r && !r.err && r.lift == null).length;
  if (noLift) det.push(noLift + ' record(s) scored no lift');
  return { label: 'median per-record precision lift over the analytic chance rate', value: median(lift), halfWidth: hw, n: lift.length, detail: det };
}

/* ── THE PRE-STATED DISCRIMINATOR ══════════════════════════════════════════════════════════════
   Frozen with this file, which is the whole point: `git log --diff-filter=A --
   tools/nsrr-aai-overlap.mjs` names the commit that introduced it, and that commit precedes every
   run — so git shows the threshold was written before any number existed.

   THE READING, AS FROZEN:
     PASS  — median lift ≥ 1.5. The AAI's HR spikes land on expert arousals half again as often as
             their own rate puts them there by chance, so they ARE arousals and the AAI is a SUBSET
             detector. Reading (B): the ratio is a construct difference, and no sensitivity fix is
             owed by this evidence.
     FAIL  — median lift < 1.5. The spikes are not where the expert arousals are, so the deficit is
             not subset-ness and the detector itself is in question. Reading (A).
   1.5 is a deliberately LOW bar for "better than chance", chosen so that a PASS is hard to argue
   with rather than tuned to a number nobody had yet. */
export const CRITERION = Object.freeze({
  name: 'median_spike_precision_lift_over_chance',
  threshold: 1.5,
  unit: 'ratio',
  direction: 'gte',
  minN: 100,
  preStated: 'frozen with this file — `git log --diff-filter=A -- tools/nsrr-aai-overlap.mjs` names the commit, which precedes every run'
});

export function verdict(stat) {
  const n = stat && stat.n ? stat.n : 0;
  if (n < CRITERION.minN) return { status: 'UNDERPOWERED', reason: 'the pre-stated minimum is ' + CRITERION.minN + ' records and this run scored ' + n };
  /* §∅ a median over no usable lift is absence. Reporting it as a FAIL would say the spikes were
     measured and found unaligned, which is the one thing this run did not do. */
  if (stat.value == null) return { status: 'UNKNOWN', reason: 'the median lift is null over ' + n + ' scored record(s) — there is no number to hold against the threshold' };
  if (stat.value >= CRITERION.threshold)
    /* `reason: null` is REQUIRED of a PASS — `verdict-emit.mjs` refuses to print one that explains
       itself, because "a PASS that needs explaining is not a PASS". A first draft of this function
       put the SUBSET reading in here and the print step rejected the object, which was the contract
       working: an interpretation of the number is not part of the number. The reading this PASS
       supports is argued where a reader can weigh it, in the brief that cites the run. */
    return { status: 'PASS', reason: null };
  return {
    status: 'FAIL',
    reason: 'median lift ' + stat.value + ' is below the pre-stated ' + CRITERION.threshold + ' — the spikes are no better aligned with expert arousals than chance, so the deficit is not subset-ness'
  };
}

/* --verdict-sample: synthetic rows through the REAL liveStat and the REAL threshold — no EDF, no
   corpus, no git. The adoption check reads this object, so it exercises the criterion itself. */
export function sampleRows(n) {
  return Array.from({ length: n }, (_, i) => ({
    lift: 3 + (i % 5) * 0.1,
    precision: 0.6,
    chance: 0.2,
    nullPrecision: 0.2,
    liftEmpirical: 3,
    recall: 0.3,
    aai: 5,
    aaiSleep: 6,
    expAISleep: 20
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
        { scorerSpec: './nsrr-aai-overlap.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-12-01T00:00:00Z' }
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
  const block = (concept, start, dur) => '<ScoredEvent><EventConcept>' + concept + '</EventConcept><Start>' + start + '</Start><Duration>' + dur + '</Duration></ScoredEvent>';

  /* ── the expert read ── */
  const xml = '<x>' + block('Arousal|Arousal ()', 100, 20) + block('Obstructive apnea|Obstructive Apnea', 300, 15) + block('Arousal|Arousal ()', 500, 10) + '</x>';
  A('arousals: only Arousal blocks are read, and a respiratory block is not one', arousalWindows(xml).length === 2);
  A('arousals: start and duration come from the SAME block', arousalWindows(xml)[1].sec === 500 && arousalWindows(xml)[1].durSec === 10);
  A('arousals: the block read agrees with the reference regex count', arousalWindows(xml).length === arousalCountByRegex(xml));
  A('arousals: a stage block named Arousal-like is not matched by the regex either', arousalCountByRegex('<x>' + block('Wake|0', 0, 30) + '</x>') === 0);
  A(
    '§∅ arousals: a block with no Start is carried as a null second, never as second 0',
    arousalWindows('<x><ScoredEvent><EventConcept>Arousal|Arousal ()</EventConcept><Duration>5</Duration></ScoredEvent></x>')[0].sec === null
  );

  /* ── intervals ── */
  A(
    'merge: overlapping windows become one',
    mergeClip(
      [
        [0, 10],
        [5, 20]
      ],
      100
    ).length === 1
  );
  A(
    'merge: touching windows become one',
    mergeClip(
      [
        [0, 10],
        [10, 20]
      ],
      100
    ).length === 1
  );
  A('merge: a negative start clips to 0', mergeClip([[-5, 10]], 100)[0][0] === 0);
  A('merge: a window past the span clips to the span', mergeClip([[90, 200]], 100)[0][1] === 100);
  A('merge: a window wholly past the span drops', mergeClip([[200, 300]], 100).length === 0);
  A(
    'union: disjoint windows sum',
    unionSec(
      mergeClip(
        [
          [0, 10],
          [20, 30]
        ],
        100
      )
    ) === 20
  );
  A(
    'union: overlapping windows are NOT double-counted',
    unionSec(
      mergeClip(
        [
          [0, 10],
          [5, 20]
        ],
        100
      )
    ) === 20
  );
  const m = mergeClip(
    [
      [10, 20],
      [40, 50]
    ],
    100
  );
  A('inAny: a point inside is found', inAny(m, 15) && inAny(m, 45));
  A('inAny: an edge counts as inside, as the window is written closed', inAny(m, 10) && inAny(m, 50));
  A('inAny: a point in the gap is not found', !inAny(m, 30));
  A('inAny: a point before the first and after the last is not found', !inAny(m, 0) && !inAny(m, 99));
  A('inAny: an empty list finds nothing and does not throw', !inAny([], 5));

  /* ── the discriminator itself: a PERFECT detector and a CHANCE detector must read apart ── */
  const span = 10000;
  const win = [];
  for (let i = 0; i < 100; i++) win.push({ sec: i * 100, durSec: 10 });
  /* chance share: each window spans 10 + PRE + POST = 30 s of every 100, EXCEPT the first, whose
     pre-roll clips at second 0 and so contributes 25 ⇒ (99·30 + 25)/10000. The clip is the point:
     a chance rate that counted the 5 s before the recording began would be a share of time the
     detector could never have fired in. */
  const chanceShare = overlapStats([50], win, span).chance;
  A('lift: the analytic chance rate is the coverage share of the expanded windows', Math.abs(chanceShare - (99 * 30 + 25) / span) < 1e-9, 'got ' + chanceShare);
  A('lift: and that share is clipped at second 0, not extended before the recording', chanceShare < 0.3);
  const onArousal = win.map((w) => w.sec + 2);
  const perfect = overlapStats(onArousal, win, span);
  A('lift: a detector firing ON every arousal reads precision 1', perfect.precision === 1);
  A('lift: and its lift is 1/chance, well above the threshold', perfect.lift > CRITERION.threshold, 'got ' + perfect.lift);
  A('lift: its recall is 1 — every arousal is matched', perfect.recall === 1);
  /* a detector that fires in the gaps: precision 0, which must NOT be read as absence */
  const inGaps = win.map((w) => w.sec + 60);
  const anti = overlapStats(inGaps, win, span);
  A('lift: a detector firing only in the gaps reads precision 0 as a MEASURED 0, not null', anti.precision === 0 && anti.hits === 0);
  A('lift: and its lift is 0, below the threshold', anti.lift === 0);
  /* The empirical null must land on the analytic one for a detector with no alignment.
     ⚠️ A REGULAR GRID IS NOT AN UNALIGNED DETECTOR. Spikes every span/400 = 25 s against windows
     every 100 s share a period, so half of them land in the window by construction and the lift
     reads 1.67 — an aliasing artifact of the test, which is exactly the way a null can be built
     wrong and then believed. The stride below is coprime with both the span and the window period,
     so the spike's phase within the window cycle is uniform. */
  const uniform = Array.from({ length: 400 }, (_, i) => (i * 7919) % span);
  const uni = overlapStats(uniform, win, span);
  A('null: a uniformly spread detector reads a lift near 1 — chance, by construction', Math.abs(uni.lift - 1) < 0.1, 'got ' + uni.lift);
  A('null: the empirical null agrees with the analytic chance rate on it', Math.abs(uni.nullPrecision - uni.chance) < 0.05, 'analytic ' + uni.chance + ' empirical ' + uni.nullPrecision);
  A('null: the shift null keeps the spike count — it reports a precision, never a count', uni.nullPrecision <= 1 && uni.nullPrecision >= 0);
  A('null: a perfect detector is NOT perfect once shifted, which is what makes the lift mean something', perfect.nullPrecision < perfect.precision);
  A('null: the empirical lift separates the perfect detector from chance too', perfect.liftEmpirical > CRITERION.threshold && Math.abs(uni.liftEmpirical - 1) < 0.2);

  /* ── THE TOLERANCE MUST NOT CHOOSE THE ANSWER ──
     The lift divides precision by the coverage share, so widening the window raises both. Across a
     20× range the chance detector stays at chance and the real one stays far above it. If this
     property failed, every figure this tool reports would be a function of a constant somebody
     picked, which is the objection a window-matching measurement has to answer before it is read. */
  for (const [pre, post] of [
    [0, 0],
    [1, 3],
    [5, 15],
    [10, 50],
    [20, 100]
  ]) {
    const u = overlapStats(uniform, win, span, pre, post);
    const pf = overlapStats(onArousal, win, span, pre, post);
    A('tolerance ' + pre + '/' + post + 's: a chance detector reads lift ≈ 1', u.lift != null && Math.abs(u.lift - 1) < 0.25, 'got ' + u.lift);
    /* THE CEILING IS 1/chance — a lift cannot exceed it, because precision cannot exceed 1. So the
       real detector is held to the threshold only where the window has left room for one. */
    if (pf.liftCeiling >= CRITERION.threshold) A('tolerance ' + pre + '/' + post + 's: a real detector stays above the threshold', pf.lift > CRITERION.threshold, 'got ' + pf.lift);
    else
      A(
        'tolerance ' + pre + '/' + post + 's: SATURATED — the ceiling ' + pf.liftCeiling + ' is under the threshold, so NO detector could pass and the figure is reported as unable to look',
        pf.lift <= pf.liftCeiling + 1e-9
      );
  }
  /* both fields are published rounded to 4 decimals, so the identity holds to that rounding */
  A(
    'ceiling: it is 1/chance, so a reader can see when a window left no room for a lift',
    Math.abs(overlapStats(onArousal, win, span).liftCeiling - 1 / overlapStats(onArousal, win, span).chance) < 1e-3
  );
  A('ceiling: a tolerance near the inter-event interval saturates coverage and the ceiling falls to 1', Math.abs(overlapStats(onArousal, win, span, 20, 100).liftCeiling - 1) < 1e-9);
  A('ceiling: the FROZEN tolerance leaves ample room on this construction', overlapStats(onArousal, win, span).liftCeiling > 3);
  A(
    'tolerance: the default is the FROZEN pair, so an omitted argument cannot quietly change the run',
    overlapStats(onArousal, win, span).lift === overlapStats(onArousal, win, span, PRE_SEC, POST_SEC).lift
  );
  A(
    'tolerance: a wider window DOES raise raw precision — which is why precision alone is not the statistic',
    overlapStats(uniform, win, span, 20, 100).precision > overlapStats(uniform, win, span, 0, 0).precision
  );

  /* ── recall is not precision: a SUBSET detector must read high precision and LOW recall ── */
  const subset = win.slice(0, 30).map((w) => w.sec + 2);
  const sub = overlapStats(subset, win, span);
  A('subset: a detector finding 30 of 100 arousals reads precision 1', sub.precision === 1);
  A('subset: and recall 0.3 — the two are not the same number', sub.recall === 0.3);
  A('subset: its lift is the same as the perfect detector’s, because lift reads PRECISION', sub.lift === perfect.lift);
  A('recall: one spike cannot claim two arousals', overlapStats([0], win, span).recall === 0.01);

  /* ── §∅ ── */
  A('§∅ no spikes: precision is null, never 0', overlapStats([], win, span).precision === null);
  A('§∅ no spikes: the lift is null too, and the record cannot vote', overlapStats([], win, span).lift === null);
  A('§∅ no arousals: precision is null, never 0', overlapStats([50], [], span).precision === null);
  A('§∅ no arousals: the chance rate is a measured 0 and the lift refuses rather than dividing by it', overlapStats([50], [], span).chance === 0 && overlapStats([50], [], span).lift === null);
  A('§∅ a zero span yields a null chance rate, not a division', overlapStats([0], win, 0).chance === null);
  A('§∅ arousals with no usable start do not become second 0', overlapStats([5], [{ sec: null, durSec: 10 }], span).precision === null);

  /* ── the spike-time origin assertion ── */
  const realm = { DexClock: { parseTimestamp: (s) => (s === 'bad' ? null : { tMs: Date.UTC(2026, 0, 1, 22, 0, 0) + (s === 'far' ? 99999000 : 60000) }) } };
  const t0 = Date.UTC(2026, 0, 1, 22, 0, 0);
  A('origin: a spike resolves to its second from recording start', spikeSecs(realm, [{ time: 'ok' }], t0, 3600).secs[0] === 60);
  A('origin: an unparseable stamp REFUSES — it does not become second 0', spikeSecs(realm, [{ time: 'bad' }], t0, 3600).secs === null);
  A('origin: a spike off the span REFUSES, because a shifted origin reads as zero overlap', spikeSecs(realm, [{ time: 'far' }], t0, 3600).err === 'spike time outside the recording span');
  A('origin: a realm with no DexClock refuses rather than hand-rolling a parse', spikeSecs({}, [{ time: 'ok' }], t0, 3600).err != null);

  /* ── the frozen threshold and the verdict vocabulary ── */
  const vs = (value, n) => verdict({ value, n }).status;
  A('criterion: the threshold is 1.5, read as a lift over chance', CRITERION.threshold === 1.5 && CRITERION.direction === 'gte');
  A('criterion: preStated names how git shows the freeze preceded the run', /diff-filter=A/.test(CRITERION.preStated));
  A('criterion: the tolerance is frozen in the file, not passed in at run time', PRE_SEC === 5 && POST_SEC === 15);
  A('verdict: a lift at the threshold PASSES — the bar is written closed', vs(1.5, 200) === 'PASS');
  A('verdict: a lift above it PASSES', vs(4.2, 200) === 'PASS');
  A('verdict: just below it FAILS', vs(1.49, 200) === 'FAIL');
  A('verdict: chance FAILS', vs(1.0, 200) === 'FAIL');
  A('verdict: a PASS carries reason null — the contract refuses a PASS that explains itself', verdict({ value: 4, n: 200 }).reason === null);
  A('verdict: a FAIL says the deficit is not subset-ness', /not subset-ness/.test(verdict({ value: 1, n: 200 }).reason));
  A('verdict: a FAIL names the number and the threshold', /1\.2/.test(verdict({ value: 1.2, n: 200 }).reason) && /1\.5/.test(verdict({ value: 1.2, n: 200 }).reason));
  A('verdict: under the pre-stated minimum it is UNDERPOWERED, never PASS', vs(4, 99) === 'UNDERPOWERED');
  A('verdict: the UNDERPOWERED reason names the minimum AND the count as numbers', /100/.test(verdict({ value: 4, n: 99 }).reason) && /99/.test(verdict({ value: 4, n: 99 }).reason));
  A('verdict: §∅ a null statistic is UNKNOWN with a reason, never a FAIL', vs(null, 200) === 'UNKNOWN' && verdict({ value: null, n: 200 }).reason != null);

  /* ── liveStat ── */
  const ls = liveStat(sampleRows(120));
  A('liveStat: the statistic is the median lift and the label says so', ls.value != null && /lift/.test(ls.label));
  A('liveStat: n counts the records that produced a lift', ls.n === 120);
  A('liveStat: a half-width is reported over 5+ records', ls.halfWidth != null);
  const thin = liveStat([
    { lift: 1, expAISleep: 10, aaiSleep: 5, aai: 4 },
    { lift: 2, expAISleep: 0, aaiSleep: 5, aai: 4 },
    { lift: 3, expAISleep: 10, aaiSleep: null, aai: 6 }
  ]);
  A(
    'liveStat: the ratio line names the records behind each median (801 S2)',
    /per-sleep-hour 0\.5 \(n 1 of 3\)/.test(thin.detail[2]) && /denominators 0\.6 \(n 2 of 3\)/.test(thin.detail[2]),
    thin.detail[2]
  );
  A('liveStat: an errored record does not vote', liveStat([{ err: 'x' }, ...sampleRows(10)]).n === 10);
  A('liveStat: a record with a null lift does not vote', liveStat([{ lift: null }, ...sampleRows(10)]).n === 10);
  A(
    'liveStat: an errored record is counted by its reason (2204 A6)',
    liveStat([{ err: 'x' }, { err: 'x' }, ...sampleRows(10)]).detail.some((d) => /^2 record\(s\) refused before scoring: 2 × x$/.test(d))
  );
  A(
    'liveStat: a record with a null lift is counted (2204 A6)',
    liveStat([{ lift: null }, ...sampleRows(10)]).detail.some((d) => /^1 record\(s\) scored no lift$/.test(d))
  );
  A('liveStat: the detail carries precision beside its chance rate, so neither is read alone', /chance/.test(ls.detail.join(' ')) && /precision/.test(ls.detail.join(' ')));
  A('liveStat: the detail carries BOTH denominators of the AAI/expert ratio', /per-sleep-hour/.test(ls.detail.join(' ')) && /shipped denominators/.test(ls.detail.join(' ')));
  A(
    'liveStat: the statistic needs no record id — every published figure is pooled, per the owner’s NSRR ruling',
    liveStat(sampleRows(120)).detail.every((d) => !/shhs1-/.test(d))
  );

  console.log('\n' + (bad ? '✕ ' + bad + ' failed, ' : '✓ ') + good + ' assertions passed');
  return bad ? 1 : 0;
}

/* §2.9/entry-point guard: importing this module must NOT run anything — the pool imports it in
   every worker, and a module with side effects on import would run its selftest N times. */
if (isCliEntry(import.meta.url) && process.argv.includes('--verdict-sample')) {
  await printVerdictSample();
  process.exit(0);
}
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) process.exit(selftest());
