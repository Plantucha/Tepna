// Tepna — tests/trio-fold-merge-tests.mjs
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
/* `tools/trio-fold-merge.mjs` — a night's fragments merge on PARSED records, and every tool that
   folds a night owes the same merge (residue 2026-11-06-the-sigma-window-concat-joins-a-nights-parts-
   as-text).

   `trio-batch.mjs` held both merges inside its night loop, so nothing could call them: no test, and
   no second tool. `tools/derive-sigma-window.mjs` joined its parts as TEXT instead — one header, one
   `t0Ms`, and no entry for the silence between two parts, so a break reached both detectors as
   continuous signal. These are the extracted merges' plants, and the ones that matter are the
   BOUNDARY cases, because that is where a text join and a record fold differ: the silence between
   two fragments, the rate that is imposed on all of them, and the annotations that must move when the
   sample arrays move under them. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// A namespace import, so an ABSENT export reads as a failed assertion rather than a link error.
import * as Fold from '../tools/trio-fold-merge.mjs';
import { mergeEcg, mergePpg } from '../tools/trio-fold-merge.mjs';

let pass = 0;
const fails = [];
const ok = (cond, what) => {
  if (cond) pass++;
  else fails.push(what);
};
const eq = (got, want, what) => ok(got === want, `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const same = (got, want, what) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const throws = (fn, re, what) => {
  try {
    fn();
    fails.push(`${what}: it returned instead of refusing`);
  } catch (e) {
    ok(re.test(e.message), `${what}: got ${JSON.stringify(e.message)}`);
  }
};
// Every merge takes `opts.warn`, so a test reads the warnings instead of the console.
const sink = () => {
  const lines = [];
  return { warn: (m) => lines.push(String(m)), lines };
};

ok(typeof Fold.mergeEcg === 'function', 'the module exports mergeEcg');
ok(typeof Fold.mergePpg === 'function', 'the module exports mergePpg');

/* ── ECG ──────────────────────────────────────────────────────────────────────────────────────────
   130 Hz, so 1300 samples is exactly 10 s. A fragment is `{ int16, fs, t0Ms, … }` as
   `ECGDSP.parseECGLines` returns it. */
const FS = 130;
const ecg = (t0Ms, n, extra) => ({ int16: new Int16Array(n), fs: FS, t0Ms, ...(extra || {}) });

eq(mergeEcg([]), null, 'no fragment → null');
eq(mergeEcg([null, { int16: new Int16Array(0), fs: FS, t0Ms: 0 }]), null, 'an empty fragment is not a record');
const one = ecg(1000, 1300);
eq(mergeEcg([one]), one, 'one fragment is returned AS IS — a fold of one night part invents nothing');

/* THE DEFECT THIS MODULE EXISTS FOR. Two fragments 10 s long, 60 s apart: the silence is 50 s and it
   is REAL (the sensor was off-link). A text join carries no entry for it, so a detector reads 20 s of
   continuous signal; the fold writes one gap at the first sample AFTER the hole. */
/* ∅ MSX-18 — a fragment with no resync list was not scanned. */
same(mergeEcg([ecg(0, 1300, { clockResyncs: [] }), ecg(20_000, 1300, { clockResyncs: [] })], sink()).clockResyncs, [], 'two scanned clean fragments merge to a measured empty list');
eq(mergeEcg([ecg(0, 1300, { clockResyncs: [] }), ecg(20_000, 1300, { clockResyncs: null })], sink()).clockResyncs, null, 'one unscanned fragment makes "none found" unknown');
eq(
  mergeEcg([ecg(0, 1300, { clockResyncs: [{ idx: 5, atRelMs: 40 }] }), ecg(20_000, 1300, { clockResyncs: null })], sink()).clockResyncs.length,
  1,
  'a resync that was found survives an unscanned fragment'
);
const twoFrag = mergeEcg([ecg(1_000_000, 1300), ecg(1_060_000, 1300)], sink());
eq(twoFrag.int16.length, 2600, 'the samples of both fragments are kept');
same(twoFrag.gaps, [{ idx: 1300, ms: 50_000 + 1000 / 130 }], 'the inter-fragment silence is one gap at the first sample after it');
eq(twoFrag.durSec, 20, 'and `durSec` counts SAMPLES, so it does not absorb the silence');
eq(twoFrag.t0Ms, 1_000_000, 'the merged record starts at the earliest fragment');
same(twoFrag.overlaps, [], 'two fragments that do not overlap record no overlap');
eq(twoFrag.blankingSpans, undefined, 'no fragment carried a sidecar → no field, so the night keeps today’s record shape');

// Order on the command line is not the night's order: the merge sorts by t0Ms.
same(mergeEcg([ecg(1_060_000, 1300), ecg(1_000_000, 1300)], sink()).gaps, [{ idx: 1300, ms: 50_000 + 1000 / 130 }], 'fragments handed over out of order are sorted by t0Ms first');

// A gap INSIDE a fragment moves by the fragment's offset, so both kinds land on one axis.
same(
  mergeEcg([ecg(0, 1300, { gaps: [{ idx: 650, ms: 400 }] }), ecg(20_000, 1300, { gaps: [{ idx: 10, ms: 900 }] })], sink()).gaps,
  [
    { idx: 650, ms: 400 },
    { idx: 1300, ms: 20_000 - (10_000 + 400 - 1000 / 130) + 1000 / 130 }, // the first fragment ends after its own hole
    { idx: 1310, ms: 900 }
  ],
  'an in-fragment gap is rebased by the samples ahead of it'
);

/* THE JOIN GAP HOLDS ONLY THE TIME BETWEEN THE FRAGMENTS. Three fragments, two of them with a long hole
   inside. The check walks the gaps as the beat clock does, and asks where each fragment starts. */
{
  const parts = [ecg(0, 1300, { gaps: [{ idx: 650, ms: 60_000 }] }), ecg(90_000, 1300, { gaps: [{ idx: 200, ms: 30_000 }] }), ecg(140_000, 1300)];
  const m3 = mergeEcg(parts, sink());
  const step = 1000 / m3.fs;
  const startMs = (i) => m3.t0Ms + i * step + m3.gaps.filter((g) => g.idx <= i).reduce((t, g) => t + Math.max(0, g.ms - step), 0);
  ok(Math.abs(startMs(1300) - 90_000) < 0.01, 'the second fragment starts at its own wall-clock time, after a hole in the first');
  ok(Math.abs(startMs(2600) - 140_000) < 0.01, 'and the third one also, after a hole in each fragment before it');
  same(m3.overlaps, [], 'and no overlap is reported');
}
/* ∅ A hole of unknown length moves each later sample of its own fragment, so the fragment ends there. The
   time up to the next fragment is known, and it becomes one gap at the join. */
const HOLES = [Number.NaN, null, undefined, Number.POSITIVE_INFINITY];
const step = 1000 / 130;
for (const bad of HOLES) {
  const s = sink();
  const src = ecg(0, 1300, { gaps: [{ idx: 650, ms: bad }] });
  const m = mergeEcg([src, ecg(90_000, 1300)], s);
  eq(m.int16.length, 1950, `a hole of ${bad} ms: the 650 samples after it leave, and the next fragment stays`);
  same(m.gaps, [{ idx: 650, ms: 85_000 + step }], `…and the gap at the join runs from the hole to the next start (${bad})`);
  eq(s.lines.filter((l) => l.includes('1 stretch(es) of ECG') && l.includes('unknown length')).length, 1, `…with one warning (${bad})`);
  same([src.int16.length, src.gaps.length], [1300, 1], `…and the parsed record is not edited (${bad})`);
}
/* The hole is in the SECOND of three fragments and after a measured one, so a cut on the merged index, a cut to
   the end of the night, or a start time with no measured gap in it, gives another answer. */
for (const bad of HOLES) {
  const m = mergeEcg(
    [
      ecg(0, 1300),
      ecg(20_000, 1300, {
        gaps: [
          { idx: 100, ms: 900 },
          { idx: 650, ms: bad },
          { idx: 700, ms: 400 }
        ],
        clockResyncs: [
          { idx: 200, atRelMs: 1 },
          { idx: 800, atRelMs: 2 }
        ],
        blankingSpans: [
          { first: 600, n: 100 },
          { first: 900, n: 50 }
        ]
      }),
      ecg(60_000, 1300)
    ],
    sink()
  );
  eq(m.int16.length, 3250, `three fragments: only the tail of the second one leaves (${bad})`);
  const near = (x) => x.map((g) => ({ idx: g.idx, ms: +g.ms.toFixed(6) }));
  /* The second fragment starts at 20 s and holds 5 s of samples and 900 ms less one step of silence. */
  same(
    near(m.gaps),
    near([
      { idx: 1300, ms: 10_000 + step },
      { idx: 1400, ms: 900 },
      { idx: 1950, ms: 34_100 + 2 * step }
    ]),
    `…a measured gap before the hole stays, and one after it leaves (${bad})`
  );
  same(
    (m.clockResyncs || []).map((c) => c.idx),
    [1500],
    `…a resync after the hole leaves (${bad})`
  );
  same(
    m.blankingSpans.map((b) => [b.first, b.n]),
    [[1900, 50]],
    `…and a blanking span ends at the hole (${bad})`
  );
  same(
    Fold.unmeasuredLeftOutBlock(m).unmeasuredLeftOut.stretches,
    [{ startEpochMs: 25_892, durationSec: 5, holes: 1, place: 'known' }],
    `…and the block gives the start and the length of the stretch (${bad})`
  );
}
/* A night of ONE fragment skips the merge, so its hole needs the same treatment (Lark, board #21529). */
{
  const one = mergeEcg(
    [
      ecg(0, 1300, {
        gaps: [
          { idx: 100, ms: 900 },
          { idx: 650, ms: Number.NaN }
        ]
      })
    ],
    sink()
  );
  same([one.int16.length, one.durSec, one.gaps], [650, 5, [{ idx: 100, ms: 900 }]], 'one fragment ends at its hole, and its length says so');
  const two = mergeEcg(
    [
      ecg(0, 13_000, {
        gaps: [
          { idx: 6_500, ms: null },
          { idx: 650, ms: Number.NaN }
        ]
      }),
      ecg(200_000, 1300)
    ],
    sink()
  );
  const b = Fold.unmeasuredLeftOutBlock(two).unmeasuredLeftOut;
  same(
    [b.reason, b.stretches[0].durationSec, b.stretches[0].holes, b.leftOutHours],
    ['ecg-unmeasured-hole', 95, 2, 0.03],
    'two holes in one fragment: the first one cuts, and the stretch counts once'
  );
  same(
    two.sessionsKept.map((x) => x.durSec),
    [5, 10],
    'the kept sessions carry the length that stays, so the overlap bound reads it'
  );
  const odd = mergeEcg([ecg(0, 13_000, { gaps: [{ idx: 6_500, ms: Number.NaN }] }), { ...ecg(200_000, 1300), fs: 133 }], { ...sink(), leaveOutOddRate: true });
  same([odd.int16.length, odd.sessionsLeftOut.length, odd.sessionsKept.length, odd.unmeasuredLeftOut.length], [6500, 1, 1, 1], 'a cut and a session of another rate are both named');
  const late = mergeEcg([ecg(0, 1300, { gaps: [{ idx: 1300, ms: Number.NaN }] }), ecg(60_000, 1300)], sink());
  same([late.int16.length, late.gaps.length, late.unmeasuredLeftOut], [2600, 1, undefined], 'a hole after the last sample moves nothing, so nothing leaves');
  const at = [
    { idx: 650, ms: 900 },
    { idx: 650, ms: Number.NaN }
  ];
  const edge = mergeEcg([ecg(0, 1300, { gaps: at, clockResyncs: [{ idx: 650, atRelMs: 5000 }] })], sink());
  same([edge.gaps, edge.clockResyncs], [[], []], 'a measured gap or a resync at the hole itself belongs to the samples that left');
  // the stamps of this file run at 8 ms a sample, and its nominal rate gives 7.69 ms: the stamps place the end
  const st = mergeEcg([ecg(0, 1300, { tMsAt: (i) => i * 8, endEpochMs: 10_392, gaps: [{ idx: 650, ms: Number.NaN }] })], sink());
  same([st.endEpochMs, st.unmeasuredLeftOut[0].startEpochMs], [5192, 5200], 'the stamps of the file place the end of the record and the start of the stretch');
  eq(Fold.unmeasuredLeftOutBlock(twoFrag), null, 'a night whose holes all have a length has no such block');
  eq(Fold.unmeasuredLeftOutBlock(null), null, 'nor does an absent record');
}

/* THE ERROR OF A JOIN MUST NOT ADD UP: 61 fragments of 10 s, each 5 s apart, with no hole inside. */
{
  const many = mergeEcg(
    Array.from({ length: 61 }, (_, i) => ecg(i * 15_000, 1300)),
    sink()
  );
  const step = 1000 / many.fs;
  const lastMs = many.t0Ms + 60 * 1300 * step + many.gaps.reduce((t, g) => t + Math.max(0, g.ms - step), 0);
  eq(many.gaps.length, 60, 'each join with a silence is one gap');
  ok(Math.abs(lastMs - 900_000) < 0.01, 'after 60 joins the last fragment still starts at its own stamp');
  same(mergeEcg([ecg(0, 1300), ecg(10_000, 1300)], sink()).gaps, [], 'a join with no silence adds no gap');
}
/* A start inside the last fragment's true extent is an overlap. The samples alone would call it a gap. */
{
  const hid = mergeEcg([ecg(0, 1300, { gaps: [{ idx: 650, ms: 60_000 }] }), ecg(30_000, 1300)], sink());
  eq(hid.overlaps.length, 1, 'a fragment that starts before the previous one ends is an overlap, with the hole counted');
  eq(hid.gaps.length, 1, 'and only the hole inside the first fragment is a gap');
}

/* THE RATE IS THE LONGEST FRAGMENT'S, not the first one's: a 5 s reconnect stub carries the raw
   crystal while the 7 h fragment carries the host-axis correction, and sample index → duration is
   imposed on every fragment here. */
eq(
  mergeEcg(
    [
      { int16: new Int16Array(100), fs: 130.05, t0Ms: 0 },
      { int16: new Int16Array(100_000), fs: 130.01, t0Ms: 10_000_000 }
    ],
    sink()
  ).fs,
  130.01,
  'fs comes from the fragment holding the samples, not the stub that came first'
);

/* A rate change mid-night would make one sample index mean two durations, so the merge REFUSES. An
   H10 crystal lives within ~30 ppm; 0.05 Hz is 385 ppm. */
throws(() => mergeEcg([ecg(0, 1300), { int16: new Int16Array(1300), fs: 130.2, t0Ms: 20_000 }], sink()), /disagree on fs/, 'fragments disagreeing on fs by more than 0.05 Hz refuse to merge');
eq(mergeEcg([ecg(0, 1300), { int16: new Int16Array(1300), fs: 130.04, t0Ms: 20_000 }], sink()).fs, FS, 'and 0.04 Hz apart still merges');

/* THE FOLD'S ROAD: keep the sessions on the longest one's time base, and NAME the others. The limit is the
   same one. A left-out session leaves no samples and no gap behind, so nothing stands for it in the record. */
const lo = sink();
const odd3 = [ecg(0, 650, { fs: 130.2 }), ecg(20_000, 2600), ecg(60_000, 1300, { fs: 130.03 })];
const part = mergeEcg(odd3, { warn: lo.warn, leaveOutOddRate: true });
eq(part.int16.length, 3900, 'the longest session and the one that agrees with it are both kept');
eq(part.fs, FS, 'on the longest session’s rate');
eq(part.t0Ms, 20_000, 'and the record starts where the first KEPT session starts');
same(part.sessionsLeftOut, [{ t0Ms: 0, durSec: 5, fs: 130.2 }], 'the odd session is named with its start, length and rate');
eq(lo.lines.filter((l) => /1 of 3 session\(s\) left out/.test(l)).length, 1, 'and the fold says so once');
const hour = FS * 3600;
const block = Fold.sessionsLeftOutBlock(mergeEcg([ecg(0, hour * 2), ecg(8_000_000, hour, { fs: 130.2 })], { ...sink(), leaveOutOddRate: true }));
eq(block.sessionsLeftOut.coveredHours, 2, 'the export block carries the hours that were folded');
eq(block.sessionsLeftOut.leftOutHours, 1, 'and the hours that were not');
eq(block.sessionsLeftOut.reason, 'fs-disagrees', 'and the reason');
same(
  block.sessionsLeftOut.sessions.map((s) => s.sampleRateHz),
  [130.2],
  'and the rate of each session left out'
);
const agree = mergeEcg([ecg(0, 1300), ecg(20_000, 1300, { fs: 130.04 })], { ...sink(), leaveOutOddRate: true });
ok(!('sessionsLeftOut' in agree), 'sessions that agree merge as before, with no annotation');
eq(Fold.sessionsLeftOutBlock(agree), null, 'so the export gains no block');
eq(mergeEcg([], { ...sink(), leaveOutOddRate: true }), null, 'no session is still no record');

/* The floor reads the KEPT sessions against the other legs, so the arithmetic is tested by value. */
const H = 3600e3;
const kept2 = [
  { t0Ms: 0, durSec: 2 * 3600, fs: FS },
  { t0Ms: 3 * H, durSec: 3600, fs: FS }
];
eq(Fold.keptOverlapHours(kept2, [[[0, 10 * H]], [[0, 10 * H]]]), 3, 'both kept sessions count, and the hole between them does not');
eq(Fold.keptOverlapHours(kept2, [[[1.5 * H, 10 * H]], [[0, 3.25 * H]]]), 0.75, 'each leg cuts the overlap, so this night falls under a 1 h floor');
eq(Fold.keptOverlapHours(kept2, [[[H, 10 * H]], [[0, 2 * H]]]), 1, 'and an overlap of exactly 1 h is on the floor, not under it');
eq(Fold.keptOverlapHours(kept2, [[[0, H]], [[3 * H, 4 * H]]]), 0, 'legs that never meet give no hours');
eq(Fold.keptOverlapHours(kept2, [[[0, 10 * H]]]), 3, 'a leg the night does not have cuts nothing');
eq(mergeEcg(odd3, { warn: () => {}, leaveOutOddRate: true }).sessionsKept.length, 2, 'the merge names the kept sessions the floor reads');

/* A NEGATIVE boundary is a tripwire, not a repair: the merged timeline is longer than reality and
   there is no honest single-scalar fix, so it is counted and NAMED rather than dropped silently. */
const sk = sink();
const neg = mergeEcg([ecg(0, 1300), ecg(5_000, 1300)], sk);
same(neg.gaps, [], 'a fragment starting before the previous one ends is not a gap');
same(neg.overlaps, [{ idx: 1300, ms: -5000 }], 'it is counted as an overlap, with the milliseconds it over-states');
ok(
  sk.lines.some((l) => /negative session boundary/.test(l) && /OVER-stated/.test(l)),
  'and the merge says so through `opts.warn`, never only in the record'
);

/* A mid-file clock resync is a property of the NIGHT. `idx` rebases onto the merged sample index and
   `atRelMs` onto the merged relative axis — the same axis the gaps above land on. */
same(
  mergeEcg([ecg(1_000_000, 1300, { clockResyncs: [{ idx: 100, atRelMs: 770, deviceStepMs: 420 }] }), ecg(1_060_000, 1300, { clockResyncs: [{ idx: 7, atRelMs: 54, deviceStepMs: -900 }] })], sink())
    .clockResyncs,
  [
    { idx: 100, atRelMs: 770, deviceStepMs: 420 },
    { idx: 1307, atRelMs: 60_054, deviceStepMs: -900 }
  ],
  'the later fragment’s resync lands on the merged index and the merged relative axis'
);

/* The timing provenance survives the fold, because a folded night that publishes no `hostAxis` is a
   night whose export claims no timing source — and BLE reconnects fragment exactly the long nights. */
const ax = mergeEcg([ecg(0, 1300, { hostAxis: { ok: true, independent: true, ppm: 12 } }), ecg(20_000, 1300, { hostAxis: { ok: true, independent: null } })], sink()).hostAxis;
same(
  { ok: ax.ok, merged: ax.merged, fragments: ax.fragments, independent: ax.independent, timingSource: ax.timingSource },
  { ok: false, merged: true, fragments: 2, independent: true, timingSource: 'device+host' },
  'any fragment that resolved independence speaks for the night, and a merged axis is `ok:false`'
);
ok(/merged night/.test(ax.reason), 'and it carries the reason it is not ok, rather than reading as a failed axis');
eq(mergeEcg([ecg(0, 1300), ecg(20_000, 1300)], sink()).hostAxis, undefined, 'a night with no fragment axis publishes none');

/* `deviceDrawn` IS A FOLDED FIELD, NOT A DROPPED ONE (§∅ on the fold's own output). `clock.js`
   publishes it per fragment; a fresh merged object that does not name it hands every consumer
   refusing on `deviceDrawn === true` an `undefined` that reads as "not drawn". A drawn counter stays
   drawn across a merge, so one drawn fragment speaks for the night. Three states, three plants —
   and the all-false plant is what proves the fold is not a constant. */
eq(
  mergeEcg([ecg(0, 1300, { hostAxis: { ok: true, deviceDrawn: false } }), ecg(20_000, 1300, { hostAxis: { ok: true, deviceDrawn: true } })], sink()).hostAxis.deviceDrawn,
  true,
  'one drawn fragment makes the folded night drawn'
);
eq(
  mergeEcg([ecg(0, 1300, { hostAxis: { ok: true, deviceDrawn: false } }), ecg(20_000, 1300, { hostAxis: { ok: true, deviceDrawn: false } })], sink()).hostAxis.deviceDrawn,
  false,
  'and a night whose every fragment carried a real counter folds to false, never to true'
);
eq(
  mergeEcg([ecg(0, 1300, { hostAxis: { ok: true, independent: true } }), ecg(20_000, 1300, { hostAxis: { ok: true } })], sink()).hostAxis.deviceDrawn,
  null,
  'an unmeasured drawn-ness folds to null — never to false, which would claim a measurement'
);
eq(
  mergeEcg([ecg(0, 1300, { hostAxis: { ok: true, independent: true, deviceDrawn: true } }), ecg(20_000, 1300, { hostAxis: { ok: true, independent: true } })], sink()).hostAxis.timingSource,
  'device+host',
  'and it is carried ADDITIVELY: it does not gate `independent`, which is clock.js’s own discipline'
);

// The device epoch is bimodal years-vs-seconds, so the published offset is the WORST fragment's.
same(
  mergeEcg([ecg(0, 1300, { deviceEpoch: { offsetMs: 12, plausible: true } }), ecg(20_000, 1300, { deviceEpoch: { offsetMs: -9e11, plausible: false } })], sink()).deviceEpoch,
  { offsetMs: -9e11, plausible: false },
  'one implausible fragment makes the night implausible, at the worst offset'
);

/* ── PPG ──────────────────────────────────────────────────────────────────────────────────────────
   A fragment is `{ ch, relSec, fs, n, t0Ms, site, … }` as `PPGDSP.parsePPG` returns it. */
const ppg = (t0Ms, n, fs, extra) => ({
  ch: [Float32Array.from({ length: n }, (_, i) => i + 1)],
  relSec: Float64Array.from({ length: n }, (_, i) => i / fs),
  fs,
  n,
  t0Ms,
  site: 'wrist',
  ...(extra || {})
});

eq(mergePpg([]), null, 'no fragment → null');
const p1 = ppg(0, 10, 55);
eq(mergePpg([p1]), p1, 'one fragment is returned AS IS');

/* The hole shows up in `relSec`, because a later fragment's samples land at their TRUE offset from
   the first fragment's t0 — the PPG twin of the ECG gap entry. */
const twoPpg = mergePpg([ppg(1_000_000, 10, 55), ppg(1_060_000, 10, 55)], sink());
eq(twoPpg.n, 20, 'both fragments’ samples are kept');
eq(twoPpg.relSec[10], 60, 'the second fragment starts 60 s along the merged axis, so the silence is visible');
eq(twoPpg.relSec[9] < 1, true, 'while the first fragment still starts at its own zero');
eq(twoPpg.durSec, twoPpg.relSec[19], 'and the duration is the last sample’s own offset');
eq(twoPpg.ch[0][10], 1, 'the second fragment’s first sample is its own first sample, not a padded zero');

/* PG-1. The rows that the parse could not place at a clock step stay marked on the merged axis. */
eq('stepAbsent' in twoPpg, false, 'no fragment has an absent row, so the merged record has no such key');
const markedPpg = mergePpg([ppg(1_000_000, 10, 55), ppg(1_060_000, 10, 55, { stepAbsent: Uint8Array.from([0, 0, 1, 1, 0, 0, 0, 0, 0, 0]) })], sink());
eq([...markedPpg.stepAbsent].flatMap((v, i) => (v ? [i] : [])).join(), '12,13', 'the marks of the second fragment move with its samples');
eq(markedPpg.stepAbsent.length, markedPpg.n, 'and the mask covers each merged sample');

/* SESSIONS AT DIFFERENT SAMPLE RATES MUST NOT SHARE A GRID. Measured 2026-08-03: a night merged
   under the first fragment's 55 Hz while most of it was 176 Hz exported 108.6 bpm against the chest
   ECG's 52.1, because beat detection derives its refractory window in SAMPLES from `fs`. The
   minority-rate fragments are DROPPED and named, rather than the night refused. */
const sk2 = sink();
const mixed = mergePpg([ppg(0, 10, 55), ppg(1_000_000, 1000, 176), ppg(2_000_000, 500, 176)], sk2);
eq(mixed.fs, 176, 'the dominant rate is the one that keeps the samples, not the one that came first');
eq(mixed.n, 1500, 'and the off-rate fragment’s samples are not on the merged grid');
ok(
  sk2.lines.some((l) => /different sample rate/.test(l) && /55\.0/.test(l) && /176\.0/.test(l)),
  'the drop is NAMED with both rates, because a silent drop is a night reported over less data than it says'
);
eq(mergePpg([ppg(0, 1000, 55), ppg(1_000_000, 10, 176)], sink()).n, 1000, 'and the rule is by samples, so the stray fragment is dropped whichever end it sits at');

throws(() => mergePpg([ppg(0, 10, 55), { ...ppg(1_000_000, 10, 55), site: 'finger' }], sink()), /channel count or site/, 'two different sites refuse to merge');
throws(
  () => mergePpg([ppg(0, 10, 55), { ...ppg(1_000_000, 10, 55), ch: [new Float32Array(10), new Float32Array(10)] }], sink()),
  /channel count or site/,
  'two different channel counts refuse to merge'
);

// The clock annotations ride the same axis as the samples (`tools/trio-fold-clock.mjs` owns the rule).
same(mergePpg([ppg(0, 10, 55, { clockResyncs: [{ idx: 3, deviceStepMs: 7 }] }), ppg(1_000_000, 10, 55)], sink()).clockResyncs, [{ idx: 3, deviceStepMs: 7 }], 'a fragment resync survives the fold');
eq(mergePpg([ppg(0, 10, 55), ppg(1_000_000, 10, 55)], sink()).clockResyncs, undefined, 'and a night with none publishes none');

/* ∅ A SUM OVER FRAGMENTS THAT REPORTED NOTHING IS NOT 0 (row
   `2026-12-01-three-ppgdex-and-ecgdex-sites-publish-a-floor-for-an-unmeasured-input`). The sentinel
   pass runs on the O2Ring marker class only, so a wrist night's fragments carry NO counter, and
   `(r.sentinelRejected || 0)` folded that absence in as a measured zero: the merged night read
   "0 rejected, 0 kept" over a judgement nobody made. */
eq(mergePpg([ppg(0, 10, 55), ppg(1_000_000, 10, 55)], sink()).sentinelRejected, null, 'no fragment reported a sentinel count, so the night reports none');
eq(mergePpg([ppg(0, 10, 55), ppg(1_000_000, 10, 55)], sink()).sentinelKept, null, '…and the same for the kept counter');
eq(
  mergePpg([ppg(0, 10, 55, { sentinelRejected: 4, sentinelKept: 7 }), ppg(1_000_000, 10, 55, { sentinelRejected: 2, sentinelKept: 1 })], sink()).sentinelRejected,
  6,
  'control · two reporting fragments still sum'
);
eq(mergePpg([ppg(0, 10, 55, { sentinelRejected: 4, sentinelKept: 7 }), ppg(1_000_000, 10, 55, { sentinelRejected: 2, sentinelKept: 1 })], sink()).sentinelKept, 8, 'control · both counters sum');
eq(
  mergePpg([ppg(0, 10, 55, { sentinelRejected: 0, sentinelKept: 0 }), ppg(1_000_000, 10, 55, { sentinelRejected: 0, sentinelKept: 0 })], sink()).sentinelRejected,
  0,
  'control · a MEASURED zero is still published as 0, which is the distinction the row asked for'
);
eq(
  mergePpg([ppg(0, 10, 55, { sentinelRejected: 3, sentinelKept: 5 }), ppg(1_000_000, 10, 55)], sink()).sentinelRejected,
  3,
  'one fragment reporting and one not is reduced coverage, so the reported sum stands'
);

/* ── THE WIRING, so neither merge can be un-called without a red ────────────────────────────────── */
const here = dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(join(here, '..', 'tools', f), 'utf8');
const tb = src('trio-batch.mjs');
const dsw = src('derive-sigma-window.mjs');
const imports = (s, k) => new RegExp(`import\\s*\\{[^}]*\\b${k}\\b[^}]*\\}\\s*from\\s*'\\./trio-fold-merge\\.mjs'`).test(s);
const localDef = (s, k) => new RegExp(`(^|\\n)\\s*(export\\s+)?(const\\s+${k}\\s*=|function\\s+${k}\\s*\\()`).test(s);
for (const [name, s] of [
  ['trio-batch.mjs', tb],
  ['derive-sigma-window.mjs', dsw]
]) {
  for (const k of ['mergeEcg', 'mergePpg']) {
    ok(imports(s, k), `${name} imports ${k} from ./trio-fold-merge.mjs`);
    ok(!localDef(s, k), `${name} does not re-derive ${k} locally`);
  }
}
ok(/mergeEcg\(\s*p\.ecg\.map\(/.test(tb), 'the fold still merges its ECG fragments');
ok(/\{ leaveOutOddRate: true \}/.test(tb) && /sessionsLeftOutBlock\(rec\)/.test(tb), 'it keeps the longest time base, and the export names what was left out');
ok(/const keptH = keptOverlapHours\(rec\.sessionsKept, legs\)/.test(tb), 'the fold reads the floor off that function');
ok(/keptH < MIN_OVERLAP\) throw new Error\(`ecg-kept-overlap-short/.test(tb), 'and it refuses with a named reason when the kept sessions miss the overlap floor');
ok(
  imports(tb, 'unmeasuredLeftOutBlock') && /if \(leftOut \|\| cutBlock\) \{/.test(tb) && /if \(cutBlock\) ex\.recording\.timing = \{ \.\.\.ex\.recording\.timing, \.\.\.cutBlock \};/.test(tb),
  'the fold holds a night with a cut to the overlap floor, and its export names the cut'
);
ok(imports(dsw, 'unmeasuredLeftOutBlock') && /const cut = unmeasuredLeftOutBlock\(rec\);\s*if \(cut\)\s*console\.log\(/.test(dsw), 'and the sigma-window tool says what it left out');
ok(/mergePpg\(p\.ppg\.map\(/.test(tb), 'the fold still merges its PPG fragments');
for (const [call, leg] of [
  ['annotateNoStart(ex, rec, `${p.key}: ECG`)', 'ECG'],
  ['annotateNoStart(ex, rec, `${p.key}: PPG`)', 'PPG'],
  ['annotateNoStart(fex, frec, `${p.key}: O2Ring PPG`)', 'O2Ring PPG'],
  ['annotateNoStart(mex, mrec, `${p.key}: forehead PPG`)', 'forehead PPG']
])
  ok(imports(tb, 'annotateNoStart') && tb.includes(call), `the ${leg} export names a fragment with no start`);
/* The forehead leg had the merge and not the call (Wren, board #28100). A fifth merge owes a call too. */
const callsOf = (re) => (tb.match(re) || []).length;
eq(callsOf(/\bannotateNoStart\(/g), callsOf(/\bmerge(?:Ecg|Ppg)\(/g), 'each merge of the fold has its call that names a fragment with no start');

/* The sigma-window tool's own two rows: no text join of a night's parts, and no parser of its own.
   Both are stated as an ABSENCE, which is the half a positive assertion cannot cover — the join and
   the local reader each passed every test this tool had while they were there. */
ok(!/function concatParts|const concatParts/.test(dsw), 'derive-sigma-window.mjs no longer joins a night’s parts as text');
ok(!/function parseECG\s*\(/.test(dsw), 'and no longer carries a parser of its own');
ok(/ECGDSP\.parseECGLines\(/.test(dsw), 'it runs the DSP’s own ECG parse');
ok(/PPGDSP\.parsePPG\(/.test(dsw), 'and the DSP’s own PPG parse');
ok(/readLinesBounded/.test(dsw) && /from '\.\/read-lines-bounded\.mjs'/.test(dsw), 'over the bounded line reader, so a 350 MB part is never one string');
ok(/readRunsSidecar\(path, stream/.test(dsw), 'each part’s validity sidecar is read for that part, so no index needs rebasing');
/* A seam is a change of clock, so the weight over it is OMITTED rather than defaulted to 1 (§∅). The
   local parser could not see a seam, which is why this leg wrote a weight over a changed clock. */
ok(/const ecgSeam = !!\(rec\.clockResyncs && rec\.clockResyncs\.length\)/.test(dsw), 'the ECG leg reads the seams the production parse reports');
ok(/ecgSeam\s*\? null\s*: ECGDSP\.beatConfidence\(/.test(dsw), 'and omits the `c` column across one, as the PPG leg beside it already did');
/* The map's seconds must come from the beat times. An index over the rate is early after a hole. */
for (const d of ['PPGDSP', 'ECGDSP']) {
  const at = dsw.indexOf(`: ${d}.beatConfidence(`);
  const call = at < 0 ? '' : dsw.slice(at, dsw.indexOf(');', at));
  ok(/\(s\) => t0 \+ s \* 1000\)\s*$/.test(call), `derive-sigma-window hands \`${d}.beatConfidence\` the beat times (${call.length} characters read)`);
}

/* ── A FRAGMENT WITH NO FINITE START, AND A HOLE WITH NO VALID PLACE ───────────────────────────────
   Residue 2026-12-24-the-ecg-merge-accepts-a-fragment-with-a-start-of-nan. Two good fragments of 10 s,
   60 s apart, with the bad one between them: the 50 s of silence must stay in the record. */
const goodPair = mergeEcg([ecg(0, 1300), ecg(60_000, 1300)], sink());
ok(goodPair.gaps.length === 1 && Math.abs(goodPair.gaps[0].ms - 50_000) < 10, 'the merge of the two good fragments holds the 50 s of silence');
for (const bad of [Number.NaN, null, undefined, Number.POSITIVE_INFINITY]) {
  const s = sink();
  const m = mergeEcg([ecg(0, 1300), ecg(bad, 260), ecg(60_000, 1300)], s);
  eq(m.int16.length, 2600, `ECG start ${bad}: the samples with no start are left out`);
  same(m.gaps, goodPair.gaps, `ECG start ${bad}: the 50 s of silence stay`);
  eq(s.lines.filter((l) => l.includes('1 of 3 fragment(s) left out, 260 samples')).length, 1, `ECG start ${bad}: one warning names what is left out`);
  const sp = sink();
  const p = mergePpg([ppg(0, 10, 55), ppg(bad, 4, 55), ppg(60_000, 10, 55)], sp);
  eq(p.n, 20, `PPG start ${bad}: the samples with no start are left out`);
  ok(p.relSec.every(Number.isFinite), `PPG start ${bad}: each sample keeps a finite time`);
  eq(sp.lines.filter((l) => l.includes('1 of 3 fragment(s) left out, 4 samples')).length, 1, `PPG start ${bad}: one warning names what is left out`);
}
{
  /* Residue 2026-12-26-the-export-does-not-name-a-fragment-left-out-for-no-start. */
  const named = (reason, fragments) => ({ noStartLeftOut: { reason, samples: fragments.reduce((t, f) => t + f.samples, 0), fragments } });
  const two = Fold.noStartLeftOutBlock(mergeEcg([ecg(0, 1300), ecg(Number.NaN, 260), ecg(null, 130)], sink()));
  same(
    two,
    named('no-start-time', [
      { samples: 260, sampleRateHz: 130, durationSec: 2 },
      { samples: 130, sampleRateHz: 130, durationSec: 1 }
    ]),
    'the ECG block names each fragment with no start, and their samples'
  );
  const p = mergePpg([ppg(0, 10, 55), ppg(Number.NaN, 11, 55), ppg(60_000, 10, 55)], sink());
  same(Fold.noStartLeftOutBlock(p), named('no-start-time', [{ samples: 11, sampleRateHz: 55, durationSec: 0.2 }]), 'and so does the PPG block');
  same([p.n, p.relSec.length], [20, 20], '…and the merged PPG record keeps its good samples');
  const both = sink();
  mergePpg([ppg(0, 10, 55), ppg(Number.NaN, 11, 55), ppg(60_000, 4, 176)], both);
  same([both.lines.length, both.lines.filter((l) => l.includes('different sample rate')).length], [2, 1], 'the PPG merge gives each of its warnings to the caller');
  for (const fs of [Number.NaN, null, 0]) {
    const m = mergeEcg([ecg(0, 1300), { ...ecg(Number.NaN, 260), fs }], sink());
    same(Fold.noStartLeftOutBlock(m).noStartLeftOut.fragments, [{ samples: 260, sampleRateHz: null, durationSec: null }], `a fragment with a rate of ${fs} has no known length`);
  }
  const all = mergeEcg([ecg(0, 6500), ecg(8_000_000, 1300, { fs: 130.2 }), ecg(Number.NaN, 260)], { ...sink(), leaveOutOddRate: true });
  same([all.sessionsLeftOut.length, all.noStartLeftOut.length], [1, 1], 'a session of another rate and a fragment with no start are both named');
  eq(Fold.noStartLeftOutBlock(goodPair), null, 'a night whose fragments all have a start has no such block');
  eq(Fold.noStartLeftOutBlock(null), null, 'nor does an absent record');
  const said = [];
  const ex = Fold.annotateNoStart({ recording: { timing: { a: 1 } } }, p, 'night: PPG', (l) => said.push(l));
  same(ex.recording.timing, { a: 1, ...Fold.noStartLeftOutBlock(p) }, 'the export keeps its timing block and gains the count');
  same([said.length, /night: PPG — 1 fragment\(s\) LEFT OUT \(no-start-time\), 11 samples/.test(said[0])], [1, true], 'and the fold prints one result line');
  const clean = Fold.annotateNoStart({ recording: {} }, goodPair, 'night: ECG', (l) => said.push(l));
  same([clean, said.length], [{ recording: {} }, 1], 'a clean night gains no block and no line');
}
eq(mergeEcg([ecg(Number.NaN, 1300)], sink()), null, 'one ECG fragment with no start is not a record');
eq(mergePpg([ppg(Number.NaN, 10, 55)], sink()), null, 'and one PPG fragment with no start is not one either');
{
  const s = sink();
  mergeEcg([ecg(0, 1300), ecg(60_000, 1300)], s);
  same(s.lines, [], 'fragments that all have a start give no warning');
  /* A hole with no valid place can stand anywhere, so its whole fragment leaves, with no made-up start. */
  for (const [name, g] of [
    ['past the end', { idx: 5000, ms: Number.NaN }],
    ['with no index', { ms: Number.NaN }],
    ['before the start', { idx: -3, ms: Number.NaN }]
  ]) {
    const m = mergeEcg([ecg(0, 1300, { gaps: [{ idx: 650, ms: Number.NaN }, g] }), ecg(60_000, 1300)], sink());
    same([m.int16.length, m.t0Ms], [1300, 60_000], `a hole ${name} takes its whole fragment out`);
    same(Fold.unmeasuredLeftOutBlock(m).unmeasuredLeftOut.stretches, [{ startEpochMs: null, durationSec: 10, holes: 2, place: 'unknown' }], `…and the block says that its place is unknown (${name})`);
  }
  let why = null;
  try {
    mergeEcg([ecg(0, 1300, { gaps: [{ ms: Number.NaN }] })], sink());
  } catch (e) {
    why = e.message;
  }
  ok(String(why).startsWith('ecg-unmeasured-hole: ') && String(why).includes('no sample stays'), `a night with no sample left refuses by name: ${why}`);
}

if (fails.length) {
  console.error(`trio-fold-merge: ${fails.length} FAILED of ${pass + fails.length}`);
  for (const f of fails) console.error('  ✗ ' + f);
  process.exit(1);
}
console.log(`trio-fold-merge: ✓ ${pass} assertions — a night folds on parsed records, and the silence between two parts stays visible`);
