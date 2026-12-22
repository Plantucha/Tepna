// Tepna — tests/hypno-export-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* The shared hypnogram shape and its two files (hypno-export.js): confidence is the posterior of the
   SHOWN stage, a stager without posteriors reports null, a refused window stays null, the 30 s viewer
   raster samples each epoch at the slot midpoint, the CSV's unmeasured columns are empty (never 0), and
   a night with no anchor or no scored epoch is refused. */
import { fromEpochList, fromIndexed, summarize, toJson, toViewerCsv, VIEWER_HEADER, viewerSlots, wallClock } from '../hypno-export.js';

let pass = 0;
const fails = [];
const ok = (cond, msg) => {
  if (cond) pass++;
  else fails.push(msg);
};
const throws = (fn, re, msg) => {
  try {
    fn();
    fails.push(msg + ' (did not throw)');
  } catch (e) {
    ok(re.test(e.message), msg + ' — ' + e.message);
  }
};
const T0 = Date.UTC(2026, 10, 2, 23, 0, 0); // floating 2026-11-02 23:00:00

// ── fromIndexed: the decoded path's stage carries ITS posterior, not the arg-max's ──
{
  // epoch 1: arg-max is Light (0.6) but the decoded path shows Wake (0.4) — confidence must be 0.4
  const proba = [0.9, 0.05, 0.03, 0.02, 0.4, 0.6, 0, 0, 0.1, 0.1, 0.7, 0.1];
  const h = fromIndexed([0, 0, 2], { proba, K: 4, startMs: T0, epochSec: 30 });
  ok(h.stages.join() === 'Wake,Wake,Deep', 'indexed stages map through the stage names');
  ok(h.confidence[0] === 0.9 && h.confidence[1] === 0.4 && h.confidence[2] === 0.7, 'confidence = posterior of the shown stage');
  throws(() => fromIndexed([0, 1], { proba: [1, 0, 0, 0], K: 4 }), /shorter than T/, 'a short posterior is refused');
  ok(fromIndexed([0, 1], {}).confidence === null, 'no posterior → confidence null, never a constant');
}

// ── fromEpochList: a refused window is a null stage, never its neighbour's ──
{
  const h = fromEpochList(
    [
      { tMin: 10, stage: 'Light' },
      { tMin: 15, stage: 'Deep' },
      { tMin: 25, stage: 'REM' }
    ],
    { startMs: T0, epochSec: 300 }
  );
  ok(h.stages.length === 4 && h.stages[2] === null && h.stages[3] === 'REM', 'the missing 20-min window stays null');
  ok(h.startMs === T0 + 10 * 60000, 'the anchor moves to the first epoch');
  ok(h.confidence === null, 'an epoch list carries no confidence');
  ok(fromEpochList([], { startMs: T0 }).stages.length === 0, 'an empty list is an empty night');
}

// ── summarize: onset, awakenings (a wake bout BETWEEN sleep, not the final getting-up) ──
{
  const st = ['Wake', 'Wake', 'Light', 'Wake', 'Deep', 'REM', 'Wake', 'Light', 'Wake', 'Wake'];
  const idx = st.map((s) => ['Wake', 'Light', 'Deep', 'REM'].indexOf(s));
  const s = summarize(fromIndexed(idx, { startMs: T0, epochSec: 30 }));
  ok(s.sleepOnsetMin === 1, 'sleep onset after two wake epochs = 1 min');
  ok(s.awakenings === 2, 'two awakenings; the final wake is not one');
  ok(s.minutes.Wake === 3 && s.sleepMin === 2, 'minutes from epochs');
  ok(s.meanConfidence === null && s.lowConfidencePct === null, 'no confidence → its read is null');
  ok(s.reason === null, 'a night that scored names no refusal reason');
}

// ── §∅ summarize: a night NOTHING scored publishes no pooled figure (SNF-1) ──
{
  /* THE DEFECT. Every figure below pools the scored epochs, and the accumulators start at 0, so a
     night whose every epoch is null read `sleepMin: 0` and `awakenings: 0` — four zeros over nothing
     measured, shipped by `toJson` in `summary`. The ECGDex stager reaches this state by its own night
     rule: 30 s of beats cannot fill the ruled `ecg.` block, so it refuses all of one epoch. */
  const none = summarize({ stages: [null, null, null], epochSec: 30 });
  ok(none.minutes === null && none.sleepMin === null, '§∅ nothing scored → no stage minutes and no sleep total, never 0');
  ok(none.awakenings === null && none.sleepOnsetMin === null, '§∅ nothing scored → no awakening count and no onset, never 0');
  ok(none.reason === 'no-scored-epoch', `§∅ the refusal names the rule that left the pool empty: ${none.reason}`);
  ok(none.epochs === 3 && none.scored === 0, 'ANTI-VACUITY · the two counts that WERE measured stay numbers: 3 epochs, 0 scored');
  /* CONTROL · one scored epoch out of the same three keeps every figure, so the empty pool is the
     cause and not the night's length. A one-epoch night is NOT what this leg refuses. */
  const one = summarize({ stages: [null, 'Light', null], epochSec: 30 });
  ok(one.sleepMin === 0.5 && one.minutes.Light === 0.5 && one.awakenings === 0, `CONTROL · one scored epoch of three keeps its half minute: ${one.sleepMin}`);
  ok(summarize({ stages: ['Wake'], epochSec: 30 }).sleepMin === 0, 'CONTROL · a measured all-Wake night keeps its MEASURED zero sleep total');
  /* THE EXPORT IS THE CONSUMER THAT SHIPPED THE ZEROS. */
  const j = toJson({ stages: [null, null], epochSec: 30, startMs: T0, confidence: null });
  ok(j.summary.sleepMin === null && j.summary.reason === 'no-scored-epoch', 'the lossless file carries the refusal, not a zero');
  throws(() => toViewerCsv({ stages: [null, null], epochSec: 30, startMs: T0 }), /no scored epoch/, 'the viewer CSV refuses the same night one line before it reads minutes.Wake');
}

// ── EVX-1 (Shrike 350 B1) · a null epoch inside a wake bout never starts a second awakening ──
{
  const h = { startMs: T0, epochSec: 30, stages: ['Light', 'Wake', 'Wake', null, 'Wake', 'Wake', 'Deep'], confidence: null };
  const s = summarize(h);
  ok(s.awakenings === 1, 'EVX-1 · Wake, Wake, null, Wake, Wake is one bout, not two — got ' + s.awakenings);
  ok(s.awakeningsUnscoredEpochs === 1, 'EVX-1 · …and the count states the one unscored epoch it spans — got ' + s.awakeningsUnscoredEpochs);
  ok(summarize({ ...h, stages: ['Light', null, 'Wake', 'Deep'] }).awakenings === 1, 'EVX-1 · control · sleep, null, Wake still counts one awakening');
  ok(summarize({ ...h, stages: ['Light', 'Wake', 'Deep', 'Wake', 'Deep'] }).awakenings === 2, 'EVX-1 · control · two scored bouts stay two');
  ok(summarize({ ...h, stages: ['Light', 'Wake', 'Deep', 'Wake', 'Deep'] }).awakeningsUnscoredEpochs === 0, 'EVX-1 · control · a fully scored span states 0 unscored epochs');
  ok(summarize({ ...h, stages: ['Wake', null, 'Wake'] }).awakeningsUnscoredEpochs === null, 'EVX-1 · no sleep onset ⇒ the span is null, never 0');
}

// ── the viewer raster: 5-min epochs → ten 30 s slots each, null → 0 ──
{
  const h = fromEpochList(
    [
      { tMin: 0, stage: 'Light' },
      { tMin: 10, stage: 'REM' }
    ],
    { startMs: T0, epochSec: 300 }
  );
  const sl = viewerSlots(h);
  ok(sl.length === 30, '15 min → 30 slots');
  ok(sl.slice(0, 10).every((c) => c === 3) && sl.slice(10, 20).every((c) => c === 0) && sl.slice(20).every((c) => c === 2), 'Light=3, gap=0, REM=2 by midpoint');
}

// ── the viewer CSV: header, wall clock via getUTC*, empty unmeasured columns ──
{
  const idx = [0, 1, 1, 2, 3, 0, 1];
  const h = fromIndexed(idx, { startMs: T0, epochSec: 30 });
  const csv = toViewerCsv(h);
  const [hdr, row] = csv.trim().split('\n');
  ok(hdr === VIEWER_HEADER, 'the header is the importer layout');
  const f = row.split(',');
  ok(f[0] === '2026-11-02 23:00:00' && f[1] === '2026-11-02 23:03:30', 'start/end as floating wall clock');
  ok(f[3] === '' && f[10] === '', 'quality score and morning feel are EMPTY, never 0');
  ok(f[4] === '1' || f[4] === '0', 'time to sleep in whole minutes');
  ok(/^"1 3 3 4 2 1 3"$/.test(f[11]), 'detailed graph codes 1 Wake · 3 Light · 4 Deep · 2 REM');
  ok(f[12] === '"3"', 'the 5-min column is the majority code');
  ok(wallClock(Date.UTC(2026, 0, 1, 0, 0, 0)) === '2026-01-01 00:00:00', 'wallClock pads');
  throws(() => toViewerCsv({ ...h, startMs: null }), /no start time/, 'no anchor → refused');
  throws(() => toViewerCsv(fromIndexed([], { startMs: T0 })), /no scored epoch/, 'nothing scored → refused');
}

// ── the 5 min column: the majority of the SCORED slots; no data wins only an empty group ──
{
  const five = (stages) => toViewerCsv({ stages, epochSec: 30, startMs: T0 }).trim().split(',').pop();
  const of = (n, stage) => Array(n).fill(stage);
  ok(five([...of(8, null), 'REM', 'REM']) === '"2"', 'two scored slots outvote eight unscored ones');
  ok(five([...of(5, null), 'Light', 'Light', 'Light', 'Deep', 'Deep']) === '"3"', 'the largest scored stage wins beside unscored slots');
  ok(five([...of(10, null), ...of(10, 'Deep')]) === '"0 4"', 'a group with no scored slot stays 0');
}

// ── the JSON: lossless, schema-stamped ──
{
  const h = fromIndexed([0, 3], { proba: [0.8, 0.1, 0.05, 0.05, 0.1, 0.1, 0.1, 0.7], K: 4, startMs: T0, epochSec: 30, source: { node: 'OxyDex' } });
  const j = toJson(h);
  ok(j.schema === 'tepna.hypnogram/1' && j.start === '2026-11-02T23:00:00', 'schema and floating start');
  ok(j.stages.join() === 'Wake,REM' && j.confidence.join() === '0.8,0.7', 'stages and confidence verbatim');
  ok(j.summary.meanConfidence === 0.75 && j.summary.lowConfidencePct === 0, 'confidence read in the summary');
  ok(toJson({ ...h, startMs: null }).start === null, 'no anchor → start null');
}

if (fails.length) {
  for (const f of fails) console.error('  ✗ ' + f);
  console.error(`hypno-export: ${fails.length} failed, ${pass} ok`);
  process.exit(1);
}
console.log(`hypno-export: all ${pass} checks ok`);
