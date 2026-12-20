#!/usr/bin/env node
/*
 * tools/effort-event-window.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * DOES THE CHEST EFFORT FALL DURING A CENTRAL APNEA, WHEN THE WINDOW IS THE EVENT?
 *
 * `papers/effort-typing-null.html` printed 0.99 of the night level for central apneas and said "not
 * absent, but normal". The harness of July 2026 was never committed. The stamp of an AirSense event is
 * its END (`tools/event-stamp-side.mjs`), so a harness that takes the stamp as the start measures the
 * stretch AFTER the event. This tool measures both stretches with one filter and one statistic:
 *   EVENT    [stamp − D, stamp − 0.3 D]   the first 70 % of the event
 *   AFTER    [stamp, stamp + 0.7 D]       the same length, from the stamp on
 *
 * THE STATISTIC is the one that the paper calls its best: each chest axis band-passed 0.13 to 0.50 Hz,
 * over its whole-night spread, as a 1 s RMS envelope at 5 Hz, then the maximum over the three axes. An
 * event reads as its median, over the median of the night, or over the stretch 35 to 5 s before its
 * start ("near").
 *
 * THE BAR stood in writing before the first run of 2026-12-19. At 0.7 or below in EVENT, with 0.9 or
 * above in AFTER, the printed headline is an artifact of the window. The intervals come from 1,000
 * draws of whole nights.
 *
 * THE CLOCK is the per-night companion of the card (`Tepna_CPAPCLOCK.json`), read by the aligner that
 * CPAPDex ships. It has two terms: the offset of the machine, and the difference of the two time zones,
 * because the card keeps summer time and the recorder does not. A night that states no offset or no host
 * zone is left out with that reason.
 *
 *   node tools/effort-event-window.mjs --captures <dir> [--out <record.json>]
 *   node tools/effort-event-window.mjs --selftest
 *   node tools/effort-event-window.mjs --verdict-sample
 *
 * The output and the record carry pooled figures and no night name.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { PRODUCER_COMMIT_NOTE } from './fold-generation.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';
import { writeRootOrDie } from './write-root.mjs';

const TOOL = 'tools/effort-event-window.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const HZ = 5;
const BIN_MS = 1000 / HZ;
const MIN_DUR_S = 10;
const CONTEXT_S = 90;
const TAIL_S = 30;
const SHARE = 0.7;
const MAX_GAP_SHARE = 0.2;
const FALLS = 0.7;
const NORMAL = 0.9;
const MIN_EVENTS = 30;
const MIN_NIGHTS = 10;
const DRAWS = 1000;

const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : null;
};
const round = (x, n = 3) => (x === null || !Number.isFinite(x) ? null : +x.toFixed(n));

/* ── ONE CLOCK PARSER AND ONE EDF READER, the shipped ones, in their own realm. ── */
let REALM = null;
function realm() {
  if (!REALM) {
    const ctx = vm.createContext({ console });
    ctx.window = ctx;
    const load = (f) => vm.runInContext(readFileSync(join(ROOT, f), 'utf8').replace(/^export .*$/gm, ''), ctx, { filename: f });
    ['clock.js', 'cpapdex-edf.js', 'cpapdex-dsp.js'].forEach(load);
    REALM = { edf: vm.runInContext('window.CpapEdf', ctx), cpap: vm.runInContext('window.CpapDsp', ctx), parse: vm.runInContext('DexClock.parseTimestamp', ctx) };
  }
  return REALM;
}

/**
 * The host stamp of a row: `YYYY-MM-DDTHH:MM:SS.mmm`. The shared parser reads each new minute, and the
 * seconds come from the digits, because one night holds five million rows.
 */
export function rowClock() {
  let minute = '',
    base = null;
  return (stamp) => {
    const key = stamp.slice(0, 16);
    if (key !== minute) {
      const r = realm().parse(key, {});
      minute = key;
      base = r ? r.tMs : null;
    }
    const s = Number(stamp.slice(17));
    return base === null || stamp.length < 19 || !(s >= 0 && s < 60) ? null : base + Math.round(s * 1000);
  };
}

/** Collects rows into 5 Hz means. A bin without a row stays null. */
export function binner() {
  const sum = [[], [], []],
    n = [],
    clock = rowClock();
  let t0 = null;
  return {
    row(line) {
      const p = line.split(';');
      if (p.length < 5) return;
      const t = clock(p[0]),
        v = [p[2], p[3], p[4]].map((x) => (x.trim() === '' ? Number.NaN : Number(x)));
      if (t === null || !v.every(Number.isFinite)) return;
      if (t0 === null) t0 = t;
      const q = Math.floor((t - t0) / BIN_MS);
      if (q < 0 || q > 24 * 3600 * HZ) return;
      if (n[q] === undefined) {
        n[q] = 0;
        for (const s of sum) s[q] = 0;
      }
      n[q]++;
      for (let a = 0; a < 3; a++) sum[a][q] += v[a];
    },
    record() {
      return t0 === null ? null : { t0, x: sum.map((s) => Array.from({ length: n.length }, (_, q) => (n[q] ? s[q] / n[q] : null))) };
    }
  };
}

/** One ACC file, read in blocks: a whole night does not fit in a string at a low cost. */
function reduceFile(path) {
  const b = binner(),
    fd = openSync(path, 'r'),
    buf = Buffer.alloc(1 << 22);
  let rest = '';
  for (let got = readSync(fd, buf, 0, buf.length, null); got > 0; got = readSync(fd, buf, 0, buf.length, null)) {
    const lines = (rest + buf.latin1Slice(0, got)).split('\n');
    rest = lines.pop();
    for (const l of lines) b.row(l);
  }
  closeSync(fd);
  b.row(rest);
  return b.record();
}

/** A second-order Butterworth section, forward and then backward, so the phase is zero. */
function section(x, hz, high) {
  const w = (2 * Math.PI * hz) / HZ,
    c = Math.cos(w),
    al = Math.sin(w) / Math.SQRT2,
    a0 = 1 + al,
    b0 = (high ? 1 + c : 1 - c) / 2 / a0,
    b1 = (high ? -(1 + c) : 1 - c) / a0,
    a1 = (-2 * c) / a0,
    a2 = (1 - al) / a0;
  const pass = (v) => {
    const y = new Float64Array(v.length);
    let x1 = v[0],
      x2 = v[0],
      y1 = high ? 0 : v[0],
      y2 = y1;
    for (let i = 0; i < v.length; i++) {
      y[i] = b0 * v[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = v[i];
      y2 = y1;
      y1 = y[i];
    }
    return y;
  };
  return pass(pass(x).reverse()).reverse();
}

/** The effort envelope of one record, and the bins that held no row. */
export function effortOf(rec) {
  const n = rec.x[0].length,
    gap = new Uint8Array(n);
  const env = rec.x.map((s) => {
    const x = new Float64Array(n);
    let last = s.find((v) => v !== null);
    for (let i = 0; i < n; i++) {
      if (s[i] === null) gap[i] = 1;
      else last = s[i];
      x[i] = last;
    }
    const z = section(section(x, 0.13, true), 0.5, false);
    let q = 0;
    for (const v of z) q += v * v;
    const sd = Math.sqrt(q / n);
    const e = new Float64Array(n);
    if (!(sd > 0)) return e;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2),
        b = Math.min(n - 1, i + 2);
      let p = 0;
      for (let j = a; j <= b; j++) p += z[j] * z[j];
      e[i] = Math.sqrt(p / (b - a + 1)) / sd;
    }
    return e;
  });
  return { t0: rec.t0, n, gap, e: Float64Array.from({ length: n }, (_, i) => Math.max(env[0][i], env[1][i], env[2][i])) };
}

/** The rows of one night. `events` carry the HOST stamp of the event end. */
export function nightRows(events, efforts, id) {
  const all = [];
  for (const r of efforts) for (let i = 0; i < r.n; i += HZ) if (!r.gap[i]) all.push(r.e[i]);
  const level = median(all);
  return events.map((ev) => {
    const head = { night: id, cls: ev.cls };
    if (!Number.isFinite(ev.durSec)) return { ...head, refused: 'no duration' };
    if (ev.durSec < MIN_DUR_S) return { ...head, refused: 'shorter than the scoring minimum' };
    if (ev.blanked) return { ...head, refused: 'the sidecar marks a blanked stretch' };
    const D = ev.durSec;
    const r = efforts.find((x) => ev.tMs - (D + CONTEXT_S) * 1000 >= x.t0 && ev.tMs + (D + TAIL_S) * 1000 <= x.t0 + x.n * BIN_MS);
    if (!r) return { ...head, refused: 'no chest motion around the event' };
    const at = (from, to) => {
      const i = Math.round((ev.tMs + from * 1000 - r.t0) / BIN_MS),
        j = Math.round((ev.tMs + to * 1000 - r.t0) / BIN_MS);
      let g = 0;
      for (let q = i; q < j; q++) g += r.gap[q];
      return g > (j - i) * MAX_GAP_SHARE ? null : median([...r.e.subarray(i, j)]);
    };
    const event = at(-D, -(1 - SHARE) * D),
      after = at(0, SHARE * D),
      near = at(-D - 35, -D - 5);
    if (event === null || after === null || !(near > 0) || !(level > 0)) return { ...head, refused: 'a gap in the chest motion' };
    return { ...head, event: event / level, after: after / level, eventNear: event / near, afterNear: after / near };
  });
}

const auc = (a, b) => {
  if (!a.length || !b.length) return null;
  let s = 0;
  for (const x of a) for (const y of b) s += y > x ? 1 : y === x ? 0.5 : 0;
  return s / a.length / b.length;
};

/** Each pooled figure with its 95 % interval over draws of whole nights. */
export function pool(rows, { draws = DRAWS } = {}) {
  const kept = rows.filter((r) => !r.refused),
    refused = {};
  for (const r of rows) if (r.refused) refused[r.refused] = Object.hasOwn(refused, r.refused) ? refused[r.refused] + 1 : 1;
  // A loop and not `Map.groupBy`: CI runs Node 20, and that method came with Node 21.
  const nights = new Map();
  for (const r of kept) {
    if (!nights.has(r.night)) nights.set(r.night, []);
    nights.get(r.night).push(r);
  }
  const byNight = [...nights.values()];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const samples = Array.from({ length: kept.length ? draws : 0 }, () => Array.from({ length: byNight.length }, () => byNight[Math.floor(rnd() * byNight.length)]).flat());
  const withInterval = (f) => {
    const v = samples
      .map(f)
      .filter((x) => x !== null && Number.isFinite(x))
      .sort((a, b) => a - b);
    return { value: round(f(kept)), low: v.length ? round(v[Math.floor(0.025 * v.length)]) : null, high: v.length ? round(v[Math.floor(0.975 * v.length)]) : null };
  };
  const of = (s, cls) => s.filter((r) => r.cls === cls);
  const classes = {};
  for (const cls of ['central', 'obstructive']) {
    const mine = of(kept, cls);
    const med = (k) => withInterval((s) => median(of(s, cls).map((r) => r[k])));
    const half = (k) =>
      withInterval((s) => {
        const c = of(s, cls);
        return c.length ? c.filter((r) => r[k] < 0.5).length / c.length : null;
      });
    classes[cls] = {
      events: mine.length,
      nights: new Set(mine.map((r) => r.night)).size,
      event: med('event'),
      after: med('after'),
      eventNear: med('eventNear'),
      belowHalfEvent: half('event'),
      belowHalfAfter: half('after')
    };
  }
  const sep = (k) =>
    withInterval((s) =>
      auc(
        of(s, 'central').map((r) => r[k]),
        of(s, 'obstructive').map((r) => r[k])
      )
    );
  return { eligible: rows.length, checked: kept.length, nights: byNight.length, refused, classes, auc: { event: sep('event'), eventNear: sep('eventNear'), after: sep('after') } };
}

export function judge(p, { evidence = [TOOL], at = null } = {}) {
  const c = p.classes.central;
  let status = 'PASS',
    reason = null;
  if (!c.events) {
    status = 'NOT_RUN';
    reason = 'no central apnea has chest motion around it on a known clock';
  } else if (c.events < MIN_EVENTS || c.nights < MIN_NIGHTS) {
    status = 'UNDERPOWERED';
    reason = `${c.events} central apnea(s) over ${c.nights} night(s); the question needs ${MIN_EVENTS} over ${MIN_NIGHTS}`;
  } else if (c.event.value > FALLS) {
    status = 'FAIL';
    reason = c.event.value >= NORMAL ? 'the effort inside a central apnea stays at the night level' : 'the effort inside a central apnea falls by less than the bar';
  }
  return makeVerdict({
    gate: 'effort-event-window',
    tool: TOOL,
    status,
    scope: 'internal',
    population: { checked: p.checked, eligible: p.eligible, excluded: p.eligible - p.checked },
    criterion: { name: 'median_effort_inside_a_central_apnea_over_the_night_level', threshold: FALLS, unit: 'share', direction: 'lte' },
    result: c.events
      ? { nights: p.nights, classes: p.classes, auc: p.auc, refused: p.refused, headlineIsAWindowArtifact: c.event.value <= FALLS && c.after.value !== null && c.after.value >= NORMAL }
      : null,
    evidence,
    reason,
    ...(at ? { at } : {})
  });
}

/** The committed record. Its `claims` are what the paper cites. */
export function recordOf(verdict, population) {
  const { classes: k, auc: a, nights } = verdict.result;
  const pct = (x) => round(x * 100, 0);
  return {
    schema: 'tepna.published-number-record/1',
    producer: TOOL,
    producerCommit: verdict.producedBy.commit,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    invocation: 'node tools/effort-event-window.mjs --captures <the capture archive, which this record does not publish> --out <this file>',
    generated: verdict.at.slice(0, 10),
    inputs: {
      nightsInTheArchive: population.population.eligible,
      committed: false,
      note: 'the CPAP card, its clock companions and the H10 motion files are real overnight recordings, never committed; this record publishes pooled figures and names no night (owner ruling 2026-09-24)'
    },
    publishedIn: 'papers/effort-typing-null.html (the correction of 2026-12-19)',
    deterministic: 'one archive gives one table: the draws of the intervals start from a fixed seed',
    population: verdict.population,
    refusals: Object.entries(verdict.result.refused).map(([reason, events]) => ({ reason, events })),
    claims: {
      nights,
      centralApneas: k.central.events,
      obstructiveApneas: k.obstructive.events,
      centralEvent: k.central.event.value,
      centralEventLow: k.central.event.low,
      centralEventHigh: k.central.event.high,
      centralAfter: k.central.after.value,
      centralAfterLow: k.central.after.low,
      centralAfterHigh: k.central.after.high,
      centralBelowHalfPct: pct(k.central.belowHalfEvent.value),
      centralBelowHalfAfterPct: pct(k.central.belowHalfAfter.value),
      obstructiveEvent: k.obstructive.event.value,
      obstructiveEventLow: k.obstructive.event.low,
      obstructiveEventHigh: k.obstructive.event.high,
      obstructiveAfter: k.obstructive.after.value,
      centralNear: k.central.eventNear.value,
      centralNearLow: k.central.eventNear.low,
      centralNearHigh: k.central.eventNear.high,
      obstructiveNear: k.obstructive.eventNear.value,
      obstructiveNearLow: k.obstructive.eventNear.low,
      obstructiveNearHigh: k.obstructive.eventNear.high,
      aucEvent: a.event.value,
      aucEventLow: a.event.low,
      aucEventHigh: a.event.high,
      aucNear: a.eventNear.value,
      aucNearLow: a.eventNear.low,
      aucNearHigh: a.eventNear.high
    },
    result: { verdict }
  };
}

/**
 * The scored apneas of one card folder, on the host clock. `{ refused }` when the clock is unknown.
 *
 * The shift is `CpapDsp.clockAlignment`, the reader that CPAPDex ships. It carries TWO terms, the offset
 * of the machine and the zone of the host. The card keeps one zone all year and the host does not, so a
 * reader that subtracts the offset alone puts each event of the winter one hour off.
 */
export function hostEvents(raw, recordings) {
  const { cpap } = realm();
  const companion = cpap.parseClockCompanion(raw);
  if (!companion) return { refused: 'the clock companion is malformed' };
  if (companion.offsetSec === null) return { refused: 'the clock companion states no offset' };
  const events = [],
    why = [];
  for (const { startMs, annotations } of recordings) {
    const apneas = annotations.map((a) => ({ a, m: /^(central|obstructive) apnea/i.exec(a.class || '') })).filter(({ a, m }) => m && Number.isFinite(a.tMs));
    if (!apneas.length) continue;
    const { shiftMs, reason } = cpap.clockAlignment([companion], startMs);
    if (shiftMs === null) why.push(reason);
    else for (const { a, m } of apneas) events.push({ cls: m[1].toLowerCase(), tMs: a.tMs + shiftMs, durSec: a.durSec });
  }
  return !events.length && why.length ? { refused: 'the clock companion places no event: ' + why[0] } : { events };
}

function cardEvents(dir) {
  const path = join(dir, 'Tepna_CPAPCLOCK.json');
  if (!existsSync(path)) return { refused: 'no clock companion' };
  const eve = readdirSync(dir).filter((x) => /_EVE\.edf$/.test(x));
  return hostEvents(
    JSON.parse(readFileSync(path, 'utf8')),
    eve.map((f) => readEve(join(dir, f)))
  );
}

const readEve = (path) => {
  const b = readFileSync(path);
  try {
    const rec = realm().edf.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    return { startMs: rec.clock ? rec.clock.t0Ms : null, annotations: rec.annotations || [] };
  } catch {
    return { startMs: null, annotations: [] }; // an EVE file that nobody can read holds no event; the card keeps a header-only file for some nights
  }
};

/** The blanked stretches that the validity sidecars of the night name, as `[from, to]` in host ms. */
export function blankedSpans(text) {
  const clock = rowClock(),
    out = [];
  for (const line of text.split('\n')) {
    const p = line.split(';');
    const from = p.length > 5 && /^\d{4}-/.test(p[0]) ? clock(p[0]) : null;
    if (from !== null && Number.isFinite(Number(p[5]))) out.push([from, from + Number(p[5])]);
  }
  return out;
}

/* ── A PLANTED NIGHT: a chest that breathes, and stops or keeps on in each event. ── */
const T0 = Date.UTC(2026, 0, 1, 23);
function plant({ events = 5, dur = 15, cls = 'central', still = 0.1, stampAt = 'end' }) {
  const gap = 150,
    n = (events + 2) * gap * HZ,
    amp = new Float64Array(n).fill(1),
    out = [];
  for (let k = 1; k <= events; k++) {
    const s = k * gap;
    for (let i = s * HZ; i < (s + dur) * HZ; i++) amp[i] = still;
    out.push({ cls, tMs: T0 + (s + (stampAt === 'end' ? dur : 0)) * 1000, durSec: dur });
  }
  const x = [1, 0.5, 0.2].map((g) => Array.from({ length: n }, (_, i) => 1000 + 20 * g * amp[i] * Math.sin((2 * Math.PI * i) / HZ / 4)));
  return { events: out, efforts: [effortOf({ t0: T0, x })] };
}
const planted = (nights, o) => Array.from({ length: nights }, (_, k) => nightRows(plant(o).events, plant(o).efforts, k)).flat();

export function verdictSample() {
  return judge(pool(planted(10, {}), { draws: 20 }), { evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

function selftest() {
  const bad = [];
  let passed = 0;
  const ok = (c, m) => {
    if (c) passed++;
    else bad.push(m);
  };
  const few = { draws: 20 };
  const stop = pool(planted(10, {}), few),
    c = stop.classes.central;
  ok(c.events === 50 && c.event.value < 0.5, 'a chest that stops reads low inside the event');
  ok(c.after.value > 0.9, '...and at the night level after the stamp');
  ok(judge(stop).status === 'PASS' && judge(stop).result.headlineIsAWindowArtifact === true, 'both readings together name the window artifact');
  const keeps = judge(pool(planted(10, { still: 1 }), few));
  ok(keeps.status === 'FAIL' && /night level/.test(keeps.reason) && keeps.result.headlineIsAWindowArtifact === false, 'CONTROL · a chest that keeps on breathing fails the bar');
  const wrong = pool(planted(10, { stampAt: 'start' }), few).classes.central;
  ok(wrong.event.value > 0.9 && wrong.after.value < 0.5, 'CONTROL · a stamp at the start swaps the two readings');
  ok(judge(pool(planted(9, { events: 5 }), few)).status === 'UNDERPOWERED', 'nine nights are too few');
  ok(judge(pool(planted(10, { events: 2 }), few)).status === 'UNDERPOWERED', 'twenty events are too few');
  const none = judge(pool([], few));
  ok(none.status === 'NOT_RUN' && none.result === null, 'no event gives no verdict and no figure');
  const both = pool([...planted(10, {}), ...planted(10, { cls: 'obstructive', still: 0.8 })], few);
  ok(both.auc.event.value === 1 && both.classes.obstructive.events === 50, 'an effort that persists separates the classes');
  ok(both.classes.central.event.low !== null && both.classes.central.event.low <= both.classes.central.event.high, 'each figure carries an interval');
  ok(stop.auc.event.value === null, 'one class alone gives no separation figure');

  const one = plant({ events: 1 }),
    e0 = one.events[0],
    why = (e, eff = one.efforts) => nightRows([e], eff, 0)[0].refused;
  ok(why({ ...e0, durSec: null }) === 'no duration', 'an absent duration is named');
  ok(why({ ...e0, durSec: 8 }) === 'shorter than the scoring minimum', 'a short event is named');
  ok(why({ ...e0, tMs: T0 + 20000 }) === 'no chest motion around the event', 'an event without its context is named');
  ok(why({ ...e0, blanked: true }) === 'the sidecar marks a blanked stretch', 'a blanked stretch refuses the event');
  const holes = { ...one.efforts[0], gap: new Uint8Array(one.efforts[0].n).fill(1, 150 * HZ, 160 * HZ) };
  ok(why(e0, [holes]) === 'a gap in the chest motion', 'a gap inside the event refuses it');
  const mix = judge(pool(nightRows([e0, { ...e0, durSec: null }], one.efforts, 0), few)).population;
  ok(mix.checked === 1 && mix.excluded === 1 && mix.eligible === 2, 'a refused event stays in the population');

  const start = Date.UTC(2026, 10, 20, 23),
    apnea = { class: 'Central Apnea', tMs: start + 3600000, durSec: 12 },
    note = (o) => ({ schema: 'tepna.cpap-clock/1', windowDeviceEpochS: [start / 1000 + 14400 - 600, start / 1000 + 14400 + 600], deviceZoneMin: -240, hostZoneMin: -240, offsetSec: 1200, ...o }),
    place = (o, recs = [{ startMs: start, annotations: [apnea] }]) => hostEvents(note(o), recs);
  ok(place({}).events[0].tMs === start + 3600000 - 1200000, 'the offset of the machine moves an event back');
  ok(place({ hostZoneMin: -300 }).events[0].tMs === start - 1200000, 'the zone of the host moves it one hour more');
  ok(/host-zone-unstated/.test(place({ hostZoneMin: null, hostZoneReason: 'host-zone-unstated' }).refused), 'a host zone that nobody stated refuses the night by name');
  ok(/states no offset/.test(place({ offsetSec: null }).refused) && /malformed/.test(place({ deviceZoneMin: null }).refused), 'an absent offset and a broken companion have their own reasons');
  ok(place({}, [{ startMs: null, annotations: [] }]).events.length === 0, 'a file without an event refuses nothing');

  const clock = rowClock();
  ok(clock('2026-01-01T23:00:01.250') === T0 + 1250 && clock('2026-01-01T23:00:59.999') === T0 + 59999, 'a row stamp reads to the millisecond');
  ok(clock('2026-01-02T00:00:00.000') === T0 + 3600000, 'the clock follows the day');
  ok(clock('Phone timestamp') === null && clock('2026-01-01T23:00') === null && clock('2026-01-01T23:00:61.000') === null, 'a header and a broken stamp are no clock');
  const b = binner();
  for (const l of [
    'Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]',
    '2026-01-01T23:00:00.000;1;10;20;30',
    '2026-01-01T23:00:00.100;2;20;20;30',
    '2026-01-01T23:00:00.650;3;7;;9',
    '2026-01-01T23:00:00.600;3;7;8;9'
  ])
    b.row(l);
  const r = b.record();
  ok(r.t0 === T0 && r.x[0][0] === 15 && r.x[0][1] === null && r.x[0][3] === 7 && r.x[0].length === 4, 'rows fold into 5 Hz means, and an empty bin stays null');
  ok(binner().record() === null, 'a file without a row gives no record');
  const sp = blankedSpans('# stream=acc\nPhone timestamp;stream;value;first_index;n_samples;dur_ms;closed\n2026-01-01T23:00:00.000;acc;0;1;300;1500;1\n');
  ok(sp.length === 1 && sp[0][0] === T0 && sp[0][1] === T0 + 1500, 'the sidecar names a blanked stretch');
  const rec = recordOf(judge(both), { population: { eligible: 12 }, result: null });
  ok(rec.claims.centralApneas === 50 && rec.claims.centralEvent === both.classes.central.event.value && rec.inputs.nightsInTheArchive === 12, 'the record repeats the verdict');
  ok(verdictSample().status === 'PASS', 'the sample passes on its planted nights');

  if (bad.length) {
    for (const x of bad) console.error('  ✗ ' + x);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

function main(argv) {
  refuseUnknownArgvOrExit(argv, { valued: ['--captures', '--out'], boolean: ['--selftest', '--verdict-sample'] }, { tool: 'effort-event-window' });
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) return console.log(JSON.stringify(verdictSample()));
  const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
  const root = opt('--captures');
  if (!root || !existsSync(join(root, 'cpap', 'DATALOG'))) {
    console.error('✗ effort-event-window: --captures must name a folder that holds the nights and cpap/DATALOG');
    process.exit(2);
  }
  const before = snapshotNights(root),
    rows = [],
    why = {};
  const leave = (k) => {
    why[k] = Object.hasOwn(why, k) ? why[k] + 1 : 1;
  };
  for (const night of before.nights) {
    const dir = join(root, night),
      card = join(root, 'cpap', 'DATALOG', night.replaceAll('-', ''));
    const names = readdirSync(dir).sort(),
      acc = names.filter((f) => /H10.*_ACC\.txt$/.test(f));
    if (!acc.length) {
      leave('no chest motion file');
      continue;
    }
    const got = existsSync(card) ? cardEvents(card) : { refused: 'no card folder' };
    if (got.refused) {
      leave(got.refused);
      continue;
    }
    const spans = names.filter((f) => /H10.*_ACCRUNS\.txt$/.test(f)).flatMap((f) => blankedSpans(readFileSync(join(dir, f), 'utf8')));
    for (const e of got.events) e.blanked = spans.some(([a, b]) => a < e.tMs + e.durSec * 1000 && b > e.tMs - (e.durSec + 35) * 1000);
    const efforts = got.events.length
      ? acc
          .map((f) => reduceFile(join(dir, f)))
          .filter((r) => r && r.x[0].length > 600 * HZ)
          .map(effortOf)
      : [];
    rows.push(...nightRows(got.events, efforts, night));
  }
  const population = populationVerdict(before, snapshotNights(root), { tool: TOOL, evidence: [TOOL] }),
    verdict = judge(pool(rows), { evidence: [TOOL, 'cpapdex-edf.js', 'tools/event-stamp-side.mjs'] });
  for (const [k, n] of Object.entries(why)) console.log(`  ${n} night(s) left out: ${k}`);
  printVerdict(verdict);
  console.log(ruleLine(population));
  const out = opt('--out');
  if (out && verdict.result) {
    writeFileSync(join(writeRootOrDie(import.meta.url), out), JSON.stringify(recordOf(verdict, population), null, 2) + '\n');
    console.log('record written: ' + out);
  }
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2));
