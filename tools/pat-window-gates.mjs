#!/usr/bin/env node
/*
 * tools/pat-window-gates.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * THE TWO WINDOW GATES THE PAT TOOLS SHARE: the artefact share of a beat train, and the clock steps
 * that a window must not cross.
 *
 * WHY ONE MODULE. `pat-hrv-windows.mjs` and `pat-three-corner.mjs` each held a private copy of the
 * artefact test, and both copies read `clean.length / rr.length`. The cleaner CORRECTS a beat in place
 * and drops none, so that share was 0 on every window and neither tool ever rejected one on artefact.
 * A copy of a gate is a second place for the same mistake.
 *
 *   node tools/pat-window-gates.mjs --selftest
 */
import { isCliEntry } from './argv-guard.mjs';

/* The share of a train's intervals that the RR cleaner flagged, 0 to 1. `cleaner` is PulseDex's
   `artifactClean`, or null when that module did not load; the physiologic range is then the test.
   A train too short to judge, or a cleaner that returns no flags, has NO share: `null`, never 0 and
   never 1 (§∅). The caller refuses the window on a null. */
export function artifactShare(times, cleaner) {
  const rr = [];
  for (let i = 1; i < times.length; i++) rr.push(times[i] - times[i - 1]);
  if (rr.length < 10) return null;
  if (!cleaner) return rr.filter((v) => !(v >= 300 && v <= 2000)).length / rr.length;
  const flags = cleaner(rr)?.flags;
  if (!flags || flags.length !== rr.length) return null;
  let flagged = 0;
  for (const f of flags) if (f) flagged++;
  return flagged / rr.length;
}

/* The clock steps of one parsed stream, on the axis the caller timed its beats on.
   `at(idx)` maps a sample index to that axis. `stepAtGaps` is true for an axis that counts samples
   (`linear`): a dropout then adds no time, so every later beat moves by the dead time, which makes
   the dropout a step on THAT axis and on no other.
   `recorded` says what the seam sidecar said: a number of seams, or null with a reason. A null is
   UNKNOWN, never a clean clock. The parser's own resyncs are counted whatever the sidecar says.
   `unplaced` counts the steps with no time. The parser drops a seam row with an unparsed stamp and
   counts it in `seamsSidecar.rejected`, so that count joins here. For a sidecar of another stream
   `rejected` counts the foreign rows, which are no steps of this stream. */
export function clockSteps(rec, { at, stepAtGaps = false } = {}) {
  const steps = [];
  const add = (tMs, kind) => {
    if (Number.isFinite(tMs)) steps.push({ tMs, kind });
    else unplaced++;
  };
  let unplaced = 0;
  const seams = Array.isArray(rec.recordedSeams) ? rec.recordedSeams : null;
  const sidecar = rec.seamsSidecar;
  if (sidecar && sidecar.streamKnown !== false && Number.isFinite(sidecar.rejected)) unplaced += sidecar.rejected;
  for (const s of seams || []) add(s?.tMs, 'seam');
  for (const c of rec.clockResyncs || []) add(at(c.idx), 'resync');
  if (stepAtGaps) for (const g of rec.gaps || []) add(at(g.idx), 'dead-time');
  return { steps, unplaced, recorded: seams ? seams.length : null, reason: seams ? null : rec.recordedSeamsReason || 'no seam sidecar' };
}

/* The line a tool prints for the steps with no time, at zero also. */
export const unplacedLine = (n) => `${n} clock step(s) carry no time and refuse nothing`;

/* The steps strictly inside (lo, hi). A step ON an edge leaves one continuous stretch on each side. */
export const stepsInside = (steps, lo, hi) => steps.filter((s) => s.tMs > lo && s.tMs < hi);

function selftest() {
  let ran = 0;
  let bad = 0;
  const ok = (c, m) => {
    ran++;
    if (!c) {
      bad++;
      console.log('  ✗ ' + m);
    }
  };
  const train = (rr) => rr.reduce((t, v) => [...t, t[t.length - 1] + v], [0]);
  /* The shape of the real cleaner: it returns as many values as it got, with the bad ones corrected. */
  const cleaner = (rr) => ({ clean: rr.map((v) => (v > 2000 ? 1000 : v)), flags: Uint8Array.from(rr, (v) => (v > 2000 ? 1 : 0)) });
  const rr = Array.from({ length: 20 }, (_, i) => (i % 4 === 0 ? 2500 : 1000));
  ok(artifactShare(train(rr), cleaner) === 0.25, 'a cleaner that corrects in place still gives the flagged share');
  ok(artifactShare(train(Array(20).fill(1000)), cleaner) === 0, 'a clean train has a measured share of 0');
  ok(artifactShare(train(rr), null) === 0.25, 'the range test stands in when no cleaner loaded');
  ok(artifactShare(train(Array(5).fill(1000)), cleaner) === null, 'a train too short to judge has no share');
  ok(artifactShare(train(rr), () => null) === null, 'a cleaner that returns nothing gives no share');
  ok(artifactShare(train(rr), () => ({ clean: rr })) === null, 'a cleaner with no flags gives no share, never 0');
  const at = (i) => 1000 + i * 10;
  const rec = { recordedSeams: [{ tMs: 5000 }], clockResyncs: [{ idx: 50 }], gaps: [{ idx: 70 }] };
  const s = clockSteps(rec, { at });
  ok(s.steps.map((x) => x.tMs).join() === '5000,1500' && s.recorded === 1 && s.reason === null, 'a recorded seam and a resync are both steps');
  ok(
    clockSteps(rec, { at, stepAtGaps: true }).steps.some((x) => x.kind === 'dead-time' && x.tMs === 1700),
    'a dropout is a step on an axis that counts samples'
  );
  const none = clockSteps({}, { at });
  ok(none.recorded === null && none.reason === 'no seam sidecar' && none.steps.length === 0, 'no sidecar reads as unknown, never as 0 seams');
  ok(clockSteps({ recordedSeams: [] }, { at }).recorded === 0, 'an empty sidecar reads as a measured 0');
  ok(clockSteps({ recordedSeams: [{}] }, { at }).unplaced === 1, 'a seam with no time is counted, never dropped');
  const lost = clockSteps({ recordedSeams: [{ tMs: 5000 }], seamsSidecar: { rejected: 2, streamKnown: true } }, { at });
  ok(lost.unplaced === 2 && lost.recorded === 1 && lost.steps.length === 1, 'a seam row the parser rejected is an unplaced step, and the good row stays');
  ok(clockSteps({ recordedSeams: null, seamsSidecar: { rejected: 2, streamKnown: false } }, { at }).unplaced === 0, 'the rows of another stream are no steps of this one');
  ok(clockSteps({ recordedSeams: [], seamsSidecar: { rejected: 0, streamKnown: true } }, { at }).unplaced === 0, 'a clean sidecar has no unplaced step');
  ok(/^0 clock step/.test(unplacedLine(0)) && /^3 clock step/.test(unplacedLine(3)), 'the line prints a zero');
  ok(stepsInside(s.steps, 1500, 5001).length === 1 && stepsInside(s.steps, 1500, 5000).length === 0, 'a step on the edge is outside the window');
  console.log(bad ? `pat-window-gates: ${bad} of ${ran} FAILED` : `✓ all ${ran} selftests passed`);
  return bad === 0;
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  console.error('usage: node tools/pat-window-gates.mjs --selftest');
  process.exit(2);
}
