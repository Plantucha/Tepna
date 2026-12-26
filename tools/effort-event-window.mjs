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
 *   node tools/effort-event-window.mjs --captures <dir> [--before <YYYY-MM-DD>] [--min-nights <n>] [--min-companions <n>] [--out <record.json>]
 *   node tools/effort-event-window.mjs --captures <dir> [--before <YYYY-MM-DD>] --count
 *   node tools/effort-event-window.mjs --selftest
 *   node tools/effort-event-window.mjs --verdict-sample
 *
 * A GAP IS NOT A STILL CHEST. The filter holds the last value through a gap, so the envelope there is
 * almost zero, and it is low beside the gap too. Each bin within 2 s of a gap leaves the event and the
 * level of the night. A stretch with under half of its bins left is refused.
 *
 * `--before` offers only the night folders with an earlier date. `--count` prints how many are offered and
 * opens none of them. With `--min-nights`, a run over fewer folders stops before it opens the first one.
 *
 * `--min-companions` does the same for the offered nights whose card folder holds a clock companion.
 * With `--before`, a file whose name states a start at 12:00 of that day or later is not opened.
 *
 * An absolute `--out` names a private record outside the checkout. The tool creates it before the first
 * night, for its owner only (mode 600), and replaces no file.
 *
 * EXIT 0 the study ran to its end, and a FAIL is such a run · 2 NOT_RUN, or an argument is refused.
 *
 * The output and the record carry pooled figures and no night name.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, resolve } from 'node:path';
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
const GAP_MARGIN_S = 2;
const MIN_KEPT_SHARE = 0.5;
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

/** The bins that hold a gap or stand within `GAP_MARGIN_S` of one. The held value lowers the envelope there. */
export function nearGap(gap) {
  const out = new Uint8Array(gap.length),
    m = GAP_MARGIN_S * HZ;
  for (let i = 0; i < gap.length; i++) if (gap[i]) out.fill(1, Math.max(0, i - m), i + m + 1);
  return out;
}

/** The rows of one night. `events` carry the HOST stamp of the event end, or the reason that they have none. */
export function nightRows(events, efforts, id) {
  const all = [],
    out = new Map(efforts.map((r) => [r, nearGap(r.gap)]));
  for (const r of efforts) for (let i = 0; i < r.n; i += HZ) if (!out.get(r)[i]) all.push(r.e[i]);
  const level = median(all);
  return events.map((ev) => {
    const head = { night: id, cls: ev.cls };
    if (ev.refused) return { ...head, refused: ev.refused };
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
      const kept = [...r.e.subarray(i, j)].filter((_, k) => !out.get(r)[i + k]);
      if (g > (j - i) * MAX_GAP_SHARE) return { why: 'a gap in the chest motion' };
      return kept.length < (j - i) * MIN_KEPT_SHARE ? { why: 'under half of the stretch is clear of a gap' } : { level: median(kept) };
    };
    const event = at(-D, -(1 - SHARE) * D),
      after = at(0, SHARE * D),
      near = at(-D - 35, -D - 5);
    const short = [event, after, near].find((x) => x.why);
    if (short) return { ...head, refused: short.why };
    if (level === null) return { ...head, refused: 'under half of the stretch is clear of a gap' };
    if (!(near.level > 0) || !(level > 0)) return { ...head, refused: 'the chest motion never changes' };
    return { ...head, event: event.level / level, after: after.level / level, eventNear: event.level / near.level, afterNear: after.level / near.level };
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
  const refusedByClass = {};
  for (const { refused: why, cls } of rows) {
    if (!why) continue;
    refusedByClass[why] ||= { central: 0, obstructive: 0 };
    refusedByClass[why][cls]++;
  }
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
  return { eligible: rows.length, checked: kept.length, nights: byNight.length, refused, refusedByClass, classes, auc: { event: sep('event'), eventNear: sep('eventNear'), after: sep('after') } };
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
      ? {
          nights: p.nights,
          classes: p.classes,
          auc: p.auc,
          refused: p.refused,
          refusedByClass: p.refusedByClass,
          headlineIsAWindowArtifact: c.event.value <= FALLS && c.after.value !== null && c.after.value >= NORMAL
        }
      : null,
    evidence,
    reason,
    ...(at ? { at } : {})
  });
}

/** The committed record. Its `claims` are what the paper cites. */
export function recordOf(verdict, population, scope = null) {
  const { classes: k, auc: a, nights } = verdict.result;
  const pct = (x) => round(x * 100, 0);
  return {
    schema: 'tepna.published-number-record/1',
    producer: TOOL,
    producerCommit: verdict.producedBy.commit,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    invocation: 'node tools/effort-event-window.mjs --captures <the capture archive, which this record does not publish>' + (scope ? ' --before ' + scope.before : '') + ' --out <this file>',
    generated: verdict.at.slice(0, 10),
    inputs: {
      nightsInTheArchive: population.population.eligible,
      ...(scope ? { nightsOffered: scope.offered, nightsBefore: scope.before } : {}),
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
 *
 * An apnea that the companion cannot place, or whose file states no start, stays in `events` with its reason, so it counts as refused.
 */
export function hostEvents(raw, recordings) {
  const { cpap } = realm();
  const companion = cpap.parseClockCompanion(raw);
  if (!companion) return { refused: 'the clock companion is malformed' };
  if (companion.offsetSec === null) return { refused: 'the clock companion states no offset' };
  const events = [];
  for (const { startMs, annotations } of recordings) {
    const apneas = annotations.map((a) => ({ a, m: /^(central|obstructive) apnea/i.exec(a.class || '') })).filter(({ m }) => m);
    if (!apneas.length) continue;
    const { shiftMs, reason } = cpap.clockAlignment([companion], startMs);
    const placed = shiftMs === null ? { tMs: null, refused: 'the clock companion does not place the event: ' + reason } : null;
    for (const { a, m } of apneas) events.push({ cls: m[1].toLowerCase(), durSec: a.durSec, ...(placed || { tMs: a.tMs + shiftMs }) });
  }
  return { events };
}

function cardEvents(dir, admits) {
  const path = join(dir, 'Tepna_CPAPCLOCK.json');
  if (!existsSync(path)) return { refused: 'no clock companion' };
  const eve = readdirSync(dir)
    .filter((x) => /_EVE\.edf$/.test(x) && admits(x))
    .map((f) => readEve(join(dir, f)));
  const text = readFileSync(path, 'utf8');
  let companion;
  try {
    companion = JSON.parse(text);
  } catch {
    return { refused: 'the clock companion is not JSON' };
  }
  return { ...hostEvents(companion, eve), unread: eve.filter((r) => r.unread).length };
}

const readEve = (path) => {
  const b = readFileSync(path);
  try {
    const rec = realm().edf.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    return { startMs: rec.clock ? rec.clock.t0Ms : null, annotations: rec.annotations || [] };
  } catch {
    return { startMs: null, annotations: [], unread: true }; // the card keeps a header-only file for some nights, so the run goes on and `main` prints the count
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
  const breath = plant({ events: 1, still: 1, dur: 30 }),
    b0 = breath.events[0],
    reads = (from, bins) => {
      const x = [1, 0.5, 0.2].map((g) => Array.from({ length: 450 * HZ }, (_, i) => (i >= from && i < from + bins ? null : 1000 + 20 * g * Math.sin((2 * Math.PI * i) / HZ / 4.3))));
      return nightRows([b0], [effortOf({ t0: T0, x })], 0)[0];
    };
  ok(Math.abs(reads(155 * HZ, 18).event - 1) < 0.07, 'a chest that breathes through a gap of 17 % still reads the level of the night');
  ok(Math.abs(reads(155 * HZ, 0).event - 1) < 0.07, 'CONTROL · and so it does with no gap');
  ok(reads(155 * HZ, 30).refused === 'a gap in the chest motion', 'a gap over the share refuses the event');
  const broken = [1, 0.5, 0.2].map((g) =>
    Array.from({ length: 450 * HZ }, (_, i) => ((i < 100 * HZ || i > 220 * HZ) && i % (8 * HZ) < 3 * HZ ? null : 1000 + 20 * g * Math.sin((2 * Math.PI * i) / HZ / 4.3)))
  );
  ok(Math.abs(nightRows([b0], [effortOf({ t0: T0, x: broken })], 0)[0].event - 1) < 0.1, 'gaps in the rest of the night do not lower its level');
  const spread = { ...breath.efforts[0], gap: new Uint8Array(breath.efforts[0].n) };
  for (const s of [153, 158, 163, 168]) spread.gap[s * HZ] = 1;
  ok(nightRows([b0], [spread], 0)[0].refused === 'under half of the stretch is clear of a gap', 'small gaps that leave under half of the bins refuse the event');
  ok(String(nearGap(Uint8Array.from({ length: 30 }, (_, i) => +(i === 15)))) === String(Array.from({ length: 30 }, (_, i) => +(i >= 5 && i <= 25))), 'the margin is 2 s on each side');
  const flat = effortOf({ t0: T0, x: [5, 5, 5].map((v) => new Array(450 * HZ).fill(v)) });
  ok(why(e0, [flat]) === 'the chest motion never changes', 'a chest record that never moves has its own reason');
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
  ok(/host-zone-unstated/.test(place({ hostZoneMin: null, hostZoneReason: 'host-zone-unstated' }).events[0].refused), 'a host zone that nobody stated refuses the event by name');
  const later = start + 9 * 3600000,
    two = place({}, [
      { startMs: start, annotations: [apnea] },
      { startMs: later, annotations: [apnea, apnea] }
    ]).events;
  ok(
    two.length === 3 && !two[0].refused && two.slice(1).every((e) => /no-companion-covers-session/.test(e.refused) && e.tMs === null),
    'an apnea that the companion does not cover stays, with its reason'
  );
  const noStart = place({}, [
    {
      startMs: null,
      annotations: [
        { ...apnea, tMs: null },
        { ...apnea, tMs: null }
      ]
    }
  ]).events;
  ok(noStart.length === 2 && noStart.every((e) => /no-device-start/.test(e.refused)), 'an apnea in a file with no start stays, with its reason');
  const split = pool([...nightRows([{ ...e0, durSec: null }], one.efforts, 0), ...nightRows([{ ...e0, cls: 'obstructive', durSec: null }], one.efforts, 0)], few);
  ok(split.refusedByClass['no duration'].central === 1 && split.refusedByClass['no duration'].obstructive === 1, 'each reason is counted for each class');
  ok(judge(pool(nightRows([e0, { ...e0, durSec: null }], one.efforts, 0), few)).result.refusedByClass['no duration']?.central === 1, '...and the verdict carries that count');
  const lost = pool(nightRows(two.slice(1), [], 0), few);
  ok(/does not place the event/.test(nightRows(two.slice(1), one.efforts, 0)[0].refused), '...the reason stays on its row');
  ok(lost.eligible === 2 && lost.checked === 0, '...and it counts in the population');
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
  const cut = recordOf(judge(both), { population: { eligible: 12 }, result: null }, { before: '2026-01-05', offered: 4 });
  ok(cut.inputs.nightsOffered === 4 && cut.inputs.nightsBefore === '2026-01-05' && / --before 2026-01-05 /.test(cut.invocation), 'the record names the limit of its nights');
  ok(!('nightsOffered' in rec.inputs) && !/--before/.test(rec.invocation), 'a record with no limit names none');
  ok(verdictSample().status === 'PASS', 'the sample passes on its planted nights');

  /* THE COMMAND: a run that measured nothing exits 2, and it tells which event file nobody could read. */
  const dir = mkdtempSync(join(tmpdir(), 'effort-event-'));
  try {
    const card = join(dir, 'cpap', 'DATALOG', '20260101');
    mkdirSync(card, { recursive: true });
    mkdirSync(join(dir, '2026-01-01'));
    writeFileSync(join(dir, '2026-01-01', 'H10_ACC.txt'), '');
    writeFileSync(join(card, 'Tepna_CPAPCLOCK.json'), JSON.stringify(note({})));
    writeFileSync(join(card, '20260101_230000_EVE.edf'), 'no EDF');
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--captures', dir], { encoding: 'utf8' });
    ok(run.status === 2 && /"status":"NOT_RUN"/.test(run.stdout), 'a run with no event exits 2');
    ok(/1 event file\(s\) could not be read/.test(run.stdout), 'an event file that nobody can read is counted');

    /* THE ONE RUN ON REAL NIGHTS. Three nights: a good one, one whose companion is no JSON, and one whose
       motion file is a folder, so no reader can read it. The good night has one central apnea and 110 min of motion. */
    const arch = join(dir, 'archive'),
      at0 = Date.UTC(2026, 10, 20, 23);
    const night = (day, companion) => {
      const c = join(arch, 'cpap', 'DATALOG', day.replaceAll('-', ''));
      mkdirSync(c, { recursive: true });
      mkdirSync(join(arch, day));
      writeFileSync(join(c, 'Tepna_CPAPCLOCK.json'), companion);
      return c;
    };
    const eve = () => {
      const f = (v, n) => String(v).padEnd(n);
      const head = f(0, 8) + f('X', 80) + f('Startdate 20-NOV-2026 X X X', 80) + '20.11.26' + '23.00.00' + f(512, 8) + f('EDF+C', 44) + f(1, 8) + f(1, 8) + f(1, 4);
      const sig = f('EDF Annotations', 16) + f('', 80) + f('', 8) + f(-1, 8) + f(1, 8) + f(-32768, 8) + f(32767, 8) + f('', 80) + f(60, 8) + f('', 32);
      return Buffer.from((head + sig + '+0\x14\x14\0+1200\x1530\x14Central Apnea\x14\0').padEnd(632, '\0'), 'latin1');
    };
    const motion = () => {
      const lines = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'];
      for (let t = at0 - 3600000; t < at0 + 3000000; t += 200) lines.push(new Date(t).toISOString().slice(0, 23) + ';1;' + Math.round(100 * Math.sin(t / 640)) + ';20;30');
      return lines.join('\n') + '\n';
    };
    const good = night('2026-11-20', JSON.stringify(note({})));
    writeFileSync(join(good, '20261120_230000_EVE.edf'), eve());
    writeFileSync(join(good, '20261121_120000_EVE.edf'), 'no EDF'); // a later start in an earlier folder
    writeFileSync(join(arch, '2026-11-20', 'H10_20261120220000_ACC.txt'), motion());
    night('2026-11-19', 'no JSON');
    writeFileSync(join(arch, '2026-11-19', 'H10_ACC.txt'), '');
    writeFileSync(join(night('2026-11-18', JSON.stringify(note({}))), '20261120_230000_EVE.edf'), eve());
    mkdirSync(join(arch, '2026-11-18', 'H10_ACC.txt'));
    night('2026-11-21', JSON.stringify(note({})));
    mkdirSync(join(arch, '2026-11-17'));

    const go = (...more) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--captures', arch, ...more], { encoding: 'utf8' });
    const limit = ['--before', '2026-11-21'];
    const kept = join(dir, 'private.json');
    const full = go(...limit, '--min-nights', '4', '--min-companions', '3', '--out', kept);
    ok(full.status === 0 && /"status":"UNDERPOWERED"/.test(full.stdout) && /"checked":1,"eligible":1/.test(full.stdout), 'two bad nights do not stop the run, and the good night stays in');
    ok(/1 night\(s\) left out: the clock companion is not JSON/.test(full.stdout), 'a companion that is not JSON has its own reason');
    ok(/1 night\(s\) left out: a file of the night could not be read/.test(full.stdout), 'a read error has its own reason');
    ok(/4 of 5 night folder\(s\) offered, each one before 2026-11-21/.test(full.stdout), 'the folder of the limit day is not offered');
    ok(/1 file\(s\) not opened/.test(full.stdout) && !/could not be read, so no event/.test(full.stdout), 'a file that starts after the limit is not opened');
    ok(/2 event file|1 event file/.test(go().stdout), 'CONTROL: with no limit, that file is opened');
    const rec1 = existsSync(kept) ? readFileSync(kept, 'utf8') : '';
    ok(rec1 !== '' && JSON.parse(rec1).inputs.nightsOffered === 4 && (statSync(kept).mode & 0o777) === 0o600, 'an absolute path gets the record, for its owner only');
    ok(!existsSync(join(ROOT, kept)), '...and nothing lands below the checkout');

    const stopped = (r, why) => r.status === 2 && why.test(r.stderr) && !/tepna\.verdict/.test(r.stdout) && !/left out/.test(r.stdout);
    ok(stopped(go(...limit, '--out', kept), /EEXIST/) && readFileSync(kept, 'utf8') === rec1, 'a record that exists stays, and no night opens');
    ok(stopped(go('--out', join(dir, 'absent', 'r.json')), /ENOENT/), 'a folder that is absent stops the run before a night');
    ok(stopped(go('--out', join('absent-folder', 'r.json')), /ENOENT/), '...also below the checkout');
    ok(stopped(go('--min-nights', '6'), /needs 6 night folders, so it opened none/), 'a run over too few folders opens none');
    ok(stopped(go(...limit, '--min-companions', '4'), /needs 4 nights with a clock companion/), 'a run over too few companions opens none');
    const empty = join(dir, 'empty.json');
    ok(go('--before', '2026-11-20', '--out', empty).status === 2 && !existsSync(empty), 'a run with no result leaves no empty record');
    const count = go(...limit, '--count');
    ok(count.status === 0 && /4 of 5 night folder/.test(count.stdout) && /3 of them have a clock companion/.test(count.stdout) && !/tepna\.verdict/.test(count.stdout), 'a count opens no night');
    ok(
      [['--before', '2026-1-5'], ['--before', '2026-02-30'], ['--before'], ['--min-nights', '0'], ['--min-companions', 'ten']].every((a) => go(...a).status === 2),
      'a limit that is no day or no number is refused'
    );
    const noon = Date.UTC(2026, 10, 21, 12);
    ok(nameStart('H10_X_20261121120000_ACC.txt') === noon && nameStart('20261121_120000_EVE.edf') === noon && nameStart('H10_ACC.txt') === null, 'a file name gives its start in both forms');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (bad.length) {
    for (const x of bad) console.error('  ✗ ' + x);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

/** The night folders of the archive that a run may open. A folder name starts with its date. */
export function offeredNights(nights, before) {
  return before === null ? nights : nights.filter((n) => n.slice(0, 10) < before);
}

/** A real day as `YYYY-MM-DD`, because a text such as `2026-1-5` sorts wrong against a folder name. */
export function isDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!m) return false;
  return new Date(Date.UTC(+m[1], m[2] - 1, +m[3])).getUTCMonth() === m[2] - 1; // a day too large rolls into the next month
}

const cardOf = (root, night) => join(root, 'cpap', 'DATALOG', night.replaceAll('-', ''));

/** The start that a file name states, as wall-clock ms, or null. */
export function nameStart(name) {
  const m = /(?<!\d)(20\d{2})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})(?!\d)/.exec(name);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

/** Opens a private record for its owner only, before a night is read. It throws on a file that exists. */
export function openRecord(path) {
  const fd = openSync(path, 'wx', 0o600);
  chmodSync(path, 0o600);
  return fd;
}

/** One night: `{ rows, unread }`, or `{ refused, unread }`. No bad file of one night ends the study. */
export function readNight(root, night, admits = () => true) {
  let unread = 0;
  try {
    const dir = join(root, night),
      card = cardOf(root, night);
    const names = readdirSync(dir).sort().filter(admits),
      acc = names.filter((f) => /H10.*_ACC\.txt$/.test(f));
    if (!acc.length) return { refused: 'no chest motion file', unread };
    const got = existsSync(card) ? cardEvents(card, admits) : { refused: 'no card folder' };
    unread = got.unread || 0; // absence-ok: a card that was refused opened no event file
    if (got.refused) return { refused: got.refused, unread };
    const spans = names.filter((f) => /H10.*_ACCRUNS\.txt$/.test(f)).flatMap((f) => blankedSpans(readFileSync(join(dir, f), 'utf8')));
    for (const e of got.events) e.blanked = spans.some(([a, b]) => a < e.tMs + e.durSec * 1000 && b > e.tMs - (e.durSec + 35) * 1000);
    const efforts = got.events.some((e) => !e.refused)
      ? acc
          .map((f) => reduceFile(join(dir, f)))
          .filter((r) => r && r.x[0].length > 600 * HZ)
          .map(effortOf)
      : [];
    return { rows: nightRows(got.events, efforts, night), unread };
  } catch (e) {
    return { refused: e && e.syscall ? 'a file of the night could not be read' : 'the analysis of the night stopped with an error', unread };
  }
}

function main(argv) {
  refuseUnknownArgvOrExit(
    argv,
    { valued: ['--captures', '--out', '--before', '--min-nights', '--min-companions'], boolean: ['--selftest', '--verdict-sample', '--count'] },
    { tool: 'effort-event-window' }
  );
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) return console.log(JSON.stringify(verdictSample()));
  const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
  const root = opt('--captures');
  if (!root || !existsSync(join(root, 'cpap', 'DATALOG'))) {
    console.error('✗ effort-event-window: --captures must name a folder that holds the nights and cpap/DATALOG');
    process.exit(2);
  }
  const day = opt('--before'),
    least = opt('--min-nights'),
    leastCards = opt('--min-companions'),
    whole = (k, v) => !argv.includes(k) || /^[1-9]\d*$/.test(String(v));
  if ((argv.includes('--before') && !isDay(day)) || !whole('--min-nights', least) || !whole('--min-companions', leastCards)) {
    console.error('✗ effort-event-window: --before takes a day as YYYY-MM-DD, and each minimum takes a whole number above zero');
    process.exit(2);
  }
  const before = snapshotNights(root),
    offered = offeredNights(before.nights, day),
    rows = [],
    why = {};
  console.log(`  ${offered.length} of ${before.nights.length} night folder(s) offered${day === null ? '' : ', each one before ' + day}`);
  const cards = offered.filter((n) => existsSync(join(cardOf(root, n), 'Tepna_CPAPCLOCK.json'))).length;
  console.log(`  ${cards} of them have a clock companion on the card`);
  if (argv.includes('--count')) return;
  if (least !== null && offered.length < Number(least)) {
    console.error(`✗ effort-event-window: the run needs ${least} night folders, so it opened none`);
    process.exit(2);
  }
  if (leastCards !== null && cards < Number(leastCards)) {
    console.error(`✗ effort-event-window: the run needs ${leastCards} nights with a clock companion, so it opened none`);
    process.exit(2);
  }
  realm(); // a fault of the readers themselves stops the run here, and not inside a night
  const out = opt('--out'),
    path = out === null ? null : resolve(writeRootOrDie(import.meta.url), out);
  let record = null;
  try {
    if (path !== null && isAbsolute(out)) record = openRecord(path);
    else if (path !== null) accessSync(dirname(path), constants.W_OK);
  } catch (e) {
    console.error(`✗ effort-event-window: --out cannot take the record (${e.code}), so the run opened no night`);
    process.exit(2);
  }
  let unread = 0;
  const later = new Set(),
    noon = day === null ? null : Date.parse(day + 'T12:00:00Z');
  const admits = (name) => {
    const t = noon === null ? null : nameStart(name);
    if (t === null || t < noon) return true;
    later.add(name);
    return false;
  };
  for (const night of offered) {
    const got = readNight(root, night, admits);
    unread += got.unread;
    if (got.refused) why[got.refused] = Object.hasOwn(why, got.refused) ? why[got.refused] + 1 : 1;
    else rows.push(...got.rows);
  }
  const population = populationVerdict(before, snapshotNights(root), { tool: TOOL, evidence: [TOOL] }),
    verdict = judge(pool(rows), { evidence: [TOOL, 'cpapdex-edf.js', 'tools/event-stamp-side.mjs'] });
  for (const [k, n] of Object.entries(why)) console.log(`  ${n} night(s) left out: ${k}`);
  if (day !== null) console.log(`  ${later.size} file(s) not opened: the name states a start at 12:00 of ${day} or later`);
  if (unread) console.log(`  ${unread} event file(s) could not be read, so no event of them is in the population`);
  printVerdict(verdict);
  console.log(ruleLine(population));
  if (path !== null && verdict.result) {
    writeFileSync(record === null ? path : record, JSON.stringify(recordOf(verdict, population, day === null ? null : { before: day, offered: offered.length }), null, 2) + '\n');
    console.log('record written: ' + out);
  }
  if (record !== null) {
    closeSync(record);
    if (!verdict.result) rmSync(path); // an empty record says nothing
  }
  if (verdict.status === 'NOT_RUN') process.exitCode = 2;
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2));
