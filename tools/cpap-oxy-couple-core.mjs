// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// cpap-oxy-couple-core.mjs — which ring time, which CPAP night and which event class the coupling tool
// scores. `cpap-oxy-couple.mjs` reads its inputs at import, so a test can call nothing inside it.
import EventCoupling from '../event-coupling.js';

/* A HOLE is a run of at least this many seconds with no SpO2 value. OxyDex scores no desaturation
   shorter than 10 s (`minSec`, oxydex-dsp.js detectDesatEvents), so a shorter run can hide none. */
export const HOLE_SEC = 10;
const MIN_OVERLAP_MS = 3600e3;

/* The spans in which the ring gave a value, read from the 1 Hz series of the export. Where the export
   carries no series the span is start to end, and `holesKnown: false` says that a hole would not show. */
export function ringSpans(exp) {
  const rec = (exp && exp.recording) || {};
  const t0 = rec.startEpochMs;
  if (!Number.isFinite(t0)) return { spans: [], holesKnown: false };
  const s = exp.timeseries && exp.timeseries.spo2;
  if (!s || !Array.isArray(s.values) || !(s.hz > 0)) {
    const spans = Number.isFinite(rec.durationMin) && rec.durationMin > 0 ? [[t0, t0 + rec.durationMin * 60000]] : [];
    return { spans, holesKnown: false };
  }
  const step = 1000 / s.hz;
  const spans = [];
  let last = null; // the open span as sample indices, [first, last]
  s.values.forEach((v, i) => {
    if (v == null) return;
    if (last && (i - last[1] - 1) / s.hz < HOLE_SEC) last[1] = i;
    else {
      last = [i, i];
      spans.push(last);
    }
  });
  return { spans: spans.map(([a, b]) => [t0 + a * step, t0 + (b + 1) * step]), holesKnown: true };
}

/* CPAPDex DECLARES the clock of a night and moves no stamp (`CpapDsp.compute`: "a consumer that wants the
   host axis adds `shiftMs`"). So the events of every night are on the clock of the device, which has been
   tens of minutes wrong (CROSS-DEVICE-CLOCK-SKEW-2026-07-29). A night is usable when a measured rung
   gives one finite shift for all its sessions, and `cpapShift` is what this tool adds to each stamp. */
const MEASURED_RUNGS = ['measured-disciplined', 'measured-host-relative'];
export function clockRefusal(cpap) {
  const al = cpap && cpap.recording && cpap.recording.clockAlignment;
  if (!al) return 'the export states no clock';
  if (al.mixed === true) return 'its sessions are on more than one clock';
  if (MEASURED_RUNGS.includes(al.rung)) return Number.isFinite(al.shiftMs) ? null : 'its measured clock gives no shift';
  return `no measured clock (${al.reason || al.rung || 'no reason given'})`;
}

export const cpapShift = (cpap) => (clockRefusal(cpap) ? 0 : cpap.recording.clockAlignment.shiftMs);

const overlapMs = (a, b) => a.reduce((sum, x) => sum + b.reduce((t, y) => t + Math.max(0, Math.min(x[1], y[1]) - Math.max(x[0], y[0])), 0), 0);

/* Ring files → CPAP nights. A night is scored ONE time, over all the ring files that give it new time.
   Every file gets one answer in `files`: used, or the reason why not. A file that overlaps another file of
   its night adds nothing, because a second copy of the same desaturations would count each one again. */
export function pairNights(rings, cpaps) {
  const files = [];
  const byCpap = new Map();
  // ∅ a CPAP night that states no start or no therapy time has no place, and a length of 0 would blame the ring file
  const placed = cpaps.filter((c) => Number.isFinite(c.recording.startEpochMs) && Number.isFinite(c.recording.therapyHours));
  for (const o of rings) {
    if (o.reason) {
      files.push({ file: o.file, used: false, reason: o.reason });
      continue;
    }
    if (!o.spans.length) {
      files.push({ file: o.file, used: false, reason: 'no measured SpO2 span' });
      continue;
    }
    const env = [[o.spans[0][0], o.spans[o.spans.length - 1][1]]];
    let best = null;
    for (const c of placed) {
      const t0 = c.recording.startEpochMs + cpapShift(c);
      const ov = overlapMs(env, [[t0, t0 + c.recording.therapyHours * 3600000]]);
      if (ov > MIN_OVERLAP_MS && (!best || ov > best.ov)) best = { c, ov };
    }
    if (!best) {
      files.push({ file: o.file, used: false, reason: 'no CPAP night overlaps it for more than 1 h' });
      continue;
    }
    const why = clockRefusal(best.c);
    if (why) {
      files.push({ file: o.file, used: false, reason: 'CPAP night: ' + why });
      continue;
    }
    if (!byCpap.has(best.c)) byCpap.set(best.c, []);
    byCpap.get(best.c).push({ o, ov: best.ov });
  }
  const nights = [];
  for (const [cpap, list] of byCpap) {
    const night = { cpap, files: [], spans: [], desats: [], holesKnown: true };
    // the file with the longest overlap first, then by name, so the order on disk decides nothing
    list.sort((a, b) => b.ov - a.ov || (a.o.file < b.o.file ? -1 : 1));
    for (const { o } of list) {
      if (overlapMs(o.spans, night.spans) > 0) {
        files.push({ file: o.file, used: false, reason: `overlaps ${night.files.join(' + ')} of the same night` });
        continue;
      }
      night.files.push(o.file);
      night.spans = night.spans.concat(o.spans).sort((a, b) => a[0] - b[0]);
      night.desats = night.desats.concat(o.desats);
      night.holesKnown = night.holesKnown && o.holesKnown;
      files.push({ file: o.file, used: true, reason: null });
    }
    nights.push(night);
  }
  return { nights, files, cpapUnplaced: cpaps.length - placed.length };
}

/* A device that scored an apnea without its kind says `unclassified`. That is no obstructive apnea. */
export function classOf(ev) {
  if (!ev) return null;
  if (ev.impulse === 'hypopnea') return 'hypopnea';
  if (ev.impulse !== 'apnea') return null;
  const c = ev.meta && ev.meta.class;
  return c === 'central' || c === 'obstructive' ? c : 'unclassified';
}

export function classifyEvents(nights) {
  const classes = { central: [], obstructive: [], unclassified: [], hypopnea: [] };
  let unplaced = 0; // events with no stamp: CPAPDex could not place them, so no window can hold them
  for (const n of nights) {
    const shift = cpapShift(n.cpap);
    for (const ev of n.cpap.ganglior_events || []) {
      const k = classOf(ev);
      if (!k) continue;
      if (!Number.isFinite(ev.tMs)) unplaced++;
      else classes[k].push({ tMs: ev.tMs + shift, durSec: ev.meta ? ev.meta.durSec : null, _d: n.desats, _cov: n.spans });
    }
  }
  return { classes, unplaced };
}

export const DURATION_ROWS = [
  { label: '≤15 s', has: (d) => d < 15 },
  { label: '15–25 s', has: (d) => d >= 15 && d < 25 },
  { label: '>25 s', has: (d) => d >= 25 },
  { label: 'no dur.', has: null }
];
/* ∅ `null >= 0` is true, so an absent duration once read as a short apnea. It has its own row. */
export function durationRow(durSec) {
  if (!Number.isFinite(durSec) || durSec < 0) return 'no dur.';
  return DURATION_ROWS.find((r) => r.has && r.has(durSec)).label;
}

/* ── couplingPerNight — now a CONSUMER of the real primitive (FOLLOWUPS §2) ──────────────────
   The prototype that used to live here is GONE. It had three defects, all of which biased toward
   BELIEVING (see event-coupling.js's header), and the one that matters most here is that its null
   shift did NOT WRAP: surrogates displaced off the end of a night could never match a desat, which
   deflates `chance` and therefore INFLATES `lift`. Every magnitude §M1 reported came from that.

   The wrap is only meaningful WITHIN a night, so we run the primitive PER NIGHT (each event carries
   its own night's desats + that night's span) and then POOL — summing hits and n across nights
   rather than averaging per-night percentages, so a 20-event night cannot outvote a 200-event one. */
export function couplingPerNight(evs, window) {
  if (!evs.length) return { n: 0, excluded: 0, expectedHits: NaN, underpowered: true, observedPct: NaN, chancePct: NaN, lift: NaN, maxLift: NaN, saturated: false };

  // group by night (each event carries a reference to its own night's desat array)
  const byNight = new Map();
  for (const e of evs) {
    if (!byNight.has(e._d)) byNight.set(e._d, []);
    byNight.get(e._d).push(e);
  }

  let nTot = 0,
    hitsTot = 0,
    chanceWeighted = 0,
    satNights = 0,
    exclTot = 0; // events the oximeter was NOT observing — excluded, never scored as misses
  for (const [desats, nightEvs] of byNight) {
    /* The spans in which the RING gave a value. An event outside them is unobserved, not a miss, and that
       holds for a night with no desaturation too: `coupling` over an empty list gives 0 hits, a chance of
       0 and the same exclusions. A night with no span observed nothing, and `coupling` would read an
       empty list as "coverage unknown", so it is answered here. */
    const spans = nightEvs[0]._cov;
    if (!spans.length) {
      exclTot += nightEvs.length;
      continue;
    }
    const r = EventCoupling.coupling(nightEvs, desats, { window, coverage: spans });
    nTot += r.n;
    exclTot += r.excluded;
    hitsTot += r.hits;
    if (isFinite(r.chancePct)) chanceWeighted += r.chancePct * r.n;
    if (r.saturated) satNights++;
  }
  const observedPct = nTot ? (hitsTot / nTot) * 100 : NaN;
  const chancePct = nTot ? chanceWeighted / nTot : NaN;
  // ∅ no chance rate → no bound. `Infinity` would read as "no limit" (the same rule as event-coupling.js).
  const maxLift = Number.isFinite(chancePct) ? (chancePct > 0 ? 100 / chancePct : Infinity) : NaN;
  // how many hits chance ALONE would have produced. Below ~3, a low lift (even ×0.0) says nothing
  // about coupling — only about sample size. The parent brief's "provably no signal" was this.
  const expectedHits = (nTot * chancePct) / 100;
  return {
    n: nTot,
    excluded: exclTot,
    expectedHits,
    underpowered: !(expectedHits >= 3), // an unknown expected count is no power either
    observedPct,
    chancePct,
    lift: chancePct > 0 ? observedPct / chancePct : NaN,
    maxLift,
    // a window this wide is uninformative BY ARITHMETIC — lift cannot exceed maxLift
    saturated: isFinite(maxLift) && maxLift < 1.5,
    satNights
  };
}
