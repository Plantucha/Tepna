#!/usr/bin/env node
/*
 * tools/pat-movement-level.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE ABSOLUTE LEVEL OF THE PULSE DELAY, FROM MOVEMENT THAT BOTH DEVICES RECORD.
 *
 * `pat-floor-delay.mjs` puts the R peaks and the pulse feet on the host clock, each through the radio
 * delay floor of its own device. That delay is steady between nights, but it holds one unknown constant:
 * the difference K of the two floors. This tool measures K without a beat and without a radio assumption.
 *
 * THE METHOD. Each device stamps its accelerometer, its ECG and its PPG on one counter. So the floor line
 * of the ECG also carries the chest movement, and the floor line of the PPG carries the arm movement. The
 * body moves the chest and the arm together, so the lag between the two movements is K.
 *   1 · Each 3-axis stream goes on a 10 ms grid through its floor line. A gap over 100 ms stays NaN.
 *   2 · The envelope is the 3-axis distance between a short mean and a long mean, with a smooth.
 *   3 · Each movement gives one correlation curve: a 3 s window, lags from -2 s to +2 s. No curve is
 *       dropped for its lag or for its height.
 *   4 · The mean curve over all movements of all nights has one peak, and its lag is K.
 *
 * THE CRITERIA stood on the fleet board (work thread 7, entry 17451). Three nights tuned the method, and
 * they are not in the judged set:
 *   1 · the 95 % interval of K, from a bootstrap over nights, has a half width of 25 ms or less;
 *   2 · with the arm moved by 60 s, no peak inside 500 ms is as high;
 *   3 · the run with the arm as the anchor agrees within 25 ms;
 *   4 · a wider and a narrower envelope agree within 25 ms;
 *   5 · the pulse delay minus K is between 100 ms and 400 ms over the full interval, at one beat shift.
 * When one of 1 to 4 fails, K stays unknown.
 *
 * WHAT IT DOES NOT SAY. A movement that starts in the chest each time and reaches the arm later would
 * move K by that travel time. A filter delay that differs between two sensors of ONE device is invisible
 * here. And the foot is the foot that `PPGDSP` marks, so its own marking delay is inside the level.
 *
 * PRIVACY. The default print holds pooled figures only. `--json` adds one row per unit, and those rows
 * are per-night values that stay off the public repo. No device name and no file name is printed.
 *
 * USAGE
 *   node tools/pat-movement-level.mjs --dir uploads/vigil-archive/captures
 *   node tools/pat-movement-level.mjs --dir <captures> --night 2026-01-01 --json
 *   node tools/pat-movement-level.mjs --units <units.jsonl>      # judge saved units, read no capture
 *   node tools/pat-movement-level.mjs --selftest
 *   node tools/pat-movement-level.mjs --verdict-sample
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { nightUnits, onFloor } from './pat-floor-delay.mjs';
import { nightReport } from './pat-floor-offset.mjs';
import { cellMs, loadDsps } from './pat-host-offset.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pat-movement-level.mjs';

const GRID_MS = 10;
const MAX_GAP_MS = 100;
const WINDOW = 300; // 3 s
const REACH = 200; // ±2 s
const SCAN = 100; // one candidate per second
const SHORT_HALF = 3; // a 70 ms mean
const FLOOR_MG = 15;
const FLOOR_GAIN = 5;
const CONTROL_SHIFT = 6000; // 60 s
const MIN_OVERLAP_MS = 30 * 60e3;
const MIN_COVER_MS = 0.4 * 3600e3;
const MIN_FILE_B = 3e6;
const MIN_MOVES = 10;
/* [half width of the long mean, half width of the smooth], in grid steps. `w100` is the judged one. */
const BANDS = { w500: [100, 25], w100: [50, 5], w30: [12, 1] };
const MAIN = 'w100';

const HALF_WIDTH_MAX_MS = 25;
const AGREE_MAX_MS = 25;
const CONTROL_REACH = 50; // 500 ms
const LEVEL_LO_MS = 100;
const LEVEL_HI_MS = 400;
const MIN_NIGHTS = 20;
const BOOT_N = 2000;
/* The three nights that tuned the method. A judged run leaves them out. */
const TUNED = ['2026-12-15', '2026-12-16', '2026-12-17'];

const median = (a) => {
  const b = Float64Array.from(a).sort(),
    m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
};
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── THE SIGNAL ──────────────────────────────────────────────────────────────────────────────────
   One stream on the grid [lo, hi). A grid point between two samples takes their line; a point with no
   sample pair within the gap limit is NaN, and a window that holds one gives no curve. */
export function onGrid(s, line, lo, hi) {
  const n = Math.floor((hi - lo) / GRID_MS),
    g = [0, 1, 2].map(() => new Float32Array(n).fill(NaN));
  let pt = null;
  for (let i = 0; i < s.dev.length; i++) {
    const t = onFloor(line, s.dev[i]);
    if (pt !== null && t > pt && t - pt < MAX_GAP_MS && t >= lo && pt < hi)
      for (let k = Math.max(0, Math.ceil((pt - lo) / GRID_MS)); k < n && lo + k * GRID_MS < t; k++) {
        const f = (lo + k * GRID_MS - pt) / (t - pt);
        for (let c = 0; c < 3; c++) g[c][k] = s.xyz[c][i - 1] + f * (s.xyz[c][i] - s.xyz[c][i - 1]);
      }
    pt = t;
  }
  return g;
}

/* A centred mean over 2h+1 points. It has no delay, and a NaN inside the span gives NaN. */
export function centredMean(x, h) {
  const n = x.length,
    out = new Float32Array(n).fill(NaN);
  let sum = 0,
    holes = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(x[i])) holes++;
    else sum += x[i];
    const gone = i - 2 * h - 1;
    if (gone >= 0) {
      if (Number.isNaN(x[gone])) holes--;
      else sum -= x[gone];
    }
    if (i >= 2 * h && holes === 0) out[i - h] = sum / (2 * h + 1);
  }
  return out;
}

export function envelope(grid, [long, smooth]) {
  const n = grid[0].length,
    e = new Float32Array(n);
  for (const axis of grid) {
    const a = centredMean(axis, SHORT_HALF),
      b = centredMean(axis, long);
    for (let i = 0; i < n; i++) e[i] += (a[i] - b[i]) ** 2;
  }
  for (let i = 0; i < n; i++) e[i] = Math.sqrt(e[i]);
  return centredMean(e, smooth);
}

function correlation(a, b, from, k) {
  let sa = 0,
    sb = 0,
    saa = 0,
    sbb = 0,
    sab = 0;
  for (let i = from; i < from + WINDOW; i++) {
    const x = a[i],
      y = b[i + k];
    sa += x;
    sb += y;
    saa += x * x;
    sbb += y * y;
    sab += x * y;
  }
  const va = saa - (sa * sa) / WINDOW,
    vb = sbb - (sb * sb) / WINDOW;
  return va > 0 && vb > 0 ? (sab - (sa * sb) / WINDOW) / Math.sqrt(va * vb) : NaN;
}

const threshold = (e) => {
  const v = e.filter((x) => !Number.isNaN(x));
  return v.length ? Math.max(FLOOR_GAIN * median(v), FLOOR_MG) : null;
};

/* One curve per movement that both envelopes show in the same second. `a` leads: its peak centres the
   window, and a positive lag says that `b` shows the movement later. */
export function movementCurves(a, b) {
  const ta = threshold(a),
    tb = threshold(b),
    n = Math.min(a.length, b.length),
    out = [];
  if (ta === null || tb === null) return out;
  let next = 0;
  for (const i of Array.from({ length: Math.max(0, Math.ceil((n - 2 * WINDOW - 2 * REACH) / SCAN)) }, (_, j) => REACH + WINDOW + j * SCAN)) {
    if (i < next) continue;
    let pa = 0,
      at = i,
      pb = 0;
    for (let j = i; j < i + SCAN; j++) {
      if (a[j] > pa) {
        pa = a[j];
        at = j;
      }
      if (b[j] > pb) pb = b[j];
    }
    if (pa < ta || pb < tb) continue;
    const curve = new Float32Array(2 * REACH + 1);
    for (let k = -REACH; k <= REACH; k++) curve[k + REACH] = correlation(a, b, at - (WINDOW >> 1), k);
    if (curve.some((r) => Number.isNaN(r))) continue;
    out.push(curve);
    next = at + WINDOW;
  }
  return out;
}

export function meanCurve(curves) {
  const m = new Float64Array(2 * REACH + 1);
  for (const c of curves) for (let k = 0; k < m.length; k++) m[k] += c[k] / curves.length;
  return m;
}

/* The peak of a curve, with a parabola through its three top points. `reach` limits the search. */
export function peakOf(m, reach = REACH - 1) {
  let b = REACH - reach;
  for (let k = REACH - reach; k <= REACH + reach; k++) if (m[k] > m[b]) b = k;
  const den = m[b - 1] - 2 * m[b] + m[b + 1];
  return { lagMs: (b - REACH + (den < 0 ? (0.5 * (m[b - 1] - m[b + 1])) / den : 0)) * GRID_MS, r: m[b] };
}

/* The movements of one unit in one band: [chest-led, arm-led on the same sign, control]. */
export function unitBand(chest, arm) {
  const moved = new Float32Array(arm.length).fill(NaN);
  moved.set(arm.subarray(CONTROL_SHIFT));
  const pack = (curves, flip) => {
    if (!curves.length) return null;
    const m = [...meanCurve(curves)].map((x) => +x.toFixed(5));
    return { n: curves.length, m: flip ? m.reverse() : m };
  };
  const lead = movementCurves(chest, arm),
    half = (p) => peakOf(meanCurve(lead.filter((_, i) => i % 2 === p))).lagMs;
  return { lead: pack(lead), swap: pack(movementCurves(arm, chest), true), control: pack(movementCurves(chest, moved)), halves: lead.length >= MIN_MOVES ? [half(0), half(1)] : null };
}

/* ── THE VERDICT ─────────────────────────────────────────────────────────────────────────────────
   The pooled curve weights each unit by its movements, so each movement counts once. */
export function pooled(bands) {
  const held = bands.filter(Boolean),
    n = held.reduce((s, b) => s + b.n, 0);
  if (!n) return null;
  const m = new Float64Array(2 * REACH + 1);
  for (const b of held) for (let k = 0; k < m.length; k++) m[k] += (b.n * b.m[k]) / n;
  return { n, m };
}

export function judgeLevel(units, { tuned = TUNED, refused = 0, evidence = [TOOL], at = undefined } = {}) {
  const nights = new Map();
  let left = 0;
  for (const u of units) {
    if (tuned.includes(u.night) || !u.bands[MAIN].lead) {
      left++;
      continue;
    }
    if (!nights.has(u.night)) nights.set(u.night, []);
    nights.get(u.night).push(u);
  }
  const groups = [...nights.values()],
    used = groups.flat();
  let status,
    reason = null,
    result = null;
  if (!used.length) {
    status = 'NOT_RUN';
    reason = 'no unit holds a movement that both devices show';
  } else {
    const level = (list, band, arm) => {
      const p = pooled(list.map((u) => u.bands[band][arm]));
      return p ? { moves: p.n, ...peakOf(p.m) } : null;
    };
    const K = level(used, MAIN, 'lead'),
      rnd = seeded(0x2f6e2b1),
      draws = Array.from({ length: BOOT_N }, () => level(groups.map(() => groups[Math.floor(rnd() * groups.length)]).flat(), MAIN, 'lead').lagMs).sort((x, y) => x - y),
      ci = [draws[Math.floor(0.025 * BOOT_N)], draws[Math.floor(0.975 * BOOT_N)]],
      swap = level(used, MAIN, 'swap'),
      others = Object.keys(BANDS)
        .filter((b) => b !== MAIN)
        .map((b) => ({ band: b, ...level(used, b, 'lead') })),
      c = pooled(used.map((u) => u.bands[MAIN].control)),
      control = c ? { moves: c.n, ...peakOf(c.m, CONTROL_REACH) } : null;
    const perUnit = used.filter((u) => u.bands[MAIN].halves),
      unitLag = perUnit.map((u) => peakOf(u.bands[MAIN].lead.m).lagMs),
      mid = unitLag.length ? median(unitLag) : null;
    const delays = used.filter((u) => Number.isFinite(u.delayMs)).map((u) => u.delayMs),
      delay = delays.length ? median(delays) : null,
      rrs = used.filter((u) => Number.isFinite(u.rrMs)).map((u) => u.rrMs),
      rr = rrs.length ? median(rrs) : null,
      span = delay === null ? null : [delay - ci[1], delay - ci[0]],
      fits = (s) => s[0] >= LEVEL_LO_MS && s[1] <= LEVEL_HI_MS,
      shifts = span === null || rr === null ? null : [-2, -1, 0, 1, 2].filter((k) => fits(span.map((x) => x + k * rr)));
    const halfWidth = (ci[1] - ci[0]) / 2,
      near = (x) => x !== null && Number.isFinite(x.lagMs) && Math.abs(x.lagMs - K.lagMs) <= AGREE_MAX_MS;
    const legs = {
      narrow: halfWidth <= HALF_WIDTH_MAX_MS,
      controlFails: control !== null && control.r < K.r,
      armLedAgrees: near(swap),
      bandsAgree: others.every(near),
      delayPossible: shifts !== null && shifts.length === 1 && shifts[0] === 0
    };
    result = {
      halfWidthMs: halfWidth,
      floorDifferenceMs: K.lagMs,
      ci95Ms: ci,
      peakR: K.r,
      moves: K.moves,
      units: used.length,
      nights: groups.length,
      armLedMs: swap ? swap.lagMs : null,
      bands: others,
      control,
      perUnit:
        mid === null
          ? null
          : { medianMs: mid, madMs: median(unitLag.map((x) => Math.abs(x - mid))), medianHalfDifferenceMs: median(perUnit.map((u) => Math.abs(u.bands[MAIN].halves[0] - u.bands[MAIN].halves[1]))) },
      floorDelayMs: delay,
      delayUnits: delays.length,
      levelMs: delay === null ? null : delay - K.lagMs,
      levelCi95Ms: span,
      legs
    };
    const lost = Object.entries(legs)
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    status = groups.length < MIN_NIGHTS ? 'UNDERPOWERED' : delay === null || rr === null || control === null ? 'UNKNOWN' : lost.length ? 'FAIL' : 'PASS';
    if (status === 'UNDERPOWERED') reason = `${groups.length} night(s) against a floor of ${MIN_NIGHTS}`;
    else if (status === 'UNKNOWN')
      reason = control === null ? 'the control holds no movement, so nothing separates a shared movement from chance' : 'no unit carries a pulse delay with its RR interval';
    else if (status === 'FAIL') reason = `these legs do not hold: ${lost.join(', ')}`;
  }
  return makeVerdict({
    gate: 'pat-movement-level',
    status,
    population: { checked: used.length, eligible: units.length + refused, excluded: left + refused },
    criterion: { name: 'half_width_of_the_floor_difference_ci95', threshold: HALF_WIDTH_MAX_MS, unit: 'ms', direction: 'lte' },
    result,
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/* ── THE CAPTURE ─────────────────────────────────────────────────────────────────────────────────
   The file is read in blocks, because a night of the chest stream passes 200 MB. A row that lacks its
   counter or one axis is left out, so the grid holds a gap there and never a zero. */
export function accelReader() {
  let cols = null;
  const dev = [],
    xyz = [[], [], []];
  return {
    feed(line) {
      const c = line.trim().split(';');
      if (cols === null) {
        cols = ['sensor timestamp [ns]', 'X [mg]', 'Y [mg]', 'Z [mg]'].map((h) => c.indexOf(h));
        return;
      }
      if (cols.includes(-1)) return;
      const v = cols.map((i) => (c[i] === undefined ? null : cellMs(c[i])));
      if (v.some((x) => x === null || !Number.isFinite(x))) return;
      dev.push(v[0] / 1e6);
      for (let k = 0; k < 3; k++) xyz[k].push(v[k + 1]);
    },
    done: () => ({ ok: cols !== null && !cols.includes(-1) && dev.length > 0, dev: Float64Array.from(dev), xyz: xyz.map((a) => Float32Array.from(a)) })
  };
}

function readAccel(path) {
  const reader = accelReader(),
    fd = openSync(path, 'r'),
    block = Buffer.alloc(1 << 24);
  try {
    let rest = '';
    for (let n = readSync(fd, block, 0, block.length, null); n > 0; n = readSync(fd, block, 0, block.length, null)) {
      const rows = (rest + block.toString('latin1', 0, n)).split('\n');
      rest = rows.pop();
      for (const l of rows) reader.feed(l);
    }
    if (rest) reader.feed(rest);
  } finally {
    closeSync(fd);
  }
  return reader.done();
}

const nextDay = (night) => new Date(Date.UTC(+night.slice(0, 4), +night.slice(5, 7) - 1, +night.slice(8, 10) + 1)).toISOString().slice(0, 10);
const covered = (g) => g[0].reduce((s, x) => s + (Number.isNaN(x) ? 0 : 1), 0) * GRID_MS;

export function movementUnits(base, night) {
  const dir = join(base, night),
    pick = (re) =>
      readdirSync(dir)
        .filter((f) => re.test(f) && statSync(join(dir, f)).size > MIN_FILE_B)
        .map((f) => join(dir, f)),
    paths = { chest: pick(/Polar_H10.*_ACC\.txt$/), arm: pick(/Polar_Verity.*_ACC\.txt$/) };
  if (!paths.chest.length || !paths.arm.length) return { units: [], refused: ['no pair of accelerometer captures'] };
  const lines = nightReport([dir, join(base, nextDay(night))].filter((d) => existsSync(d))).lines.filter((l) => l.ok),
    E = lines.filter((l) => l.role === 'ecg'),
    P = lines.filter((l) => l.role === 'ppg');
  if (!E.length || !P.length) return { units: [], refused: ['no floor line for both devices'] };
  const chest = paths.chest.map(readAccel).filter((s) => s.ok),
    arm = paths.arm.map(readAccel).filter((s) => s.ok),
    beats = nightUnits(base, night).units.filter((u) => u.floor.ok),
    units = [];
  for (const e of E)
    for (const p of P) {
      const lo = Math.max(e.t0S, p.t0S) * 1000,
        hi = Math.min(e.t1S, p.t1S) * 1000;
      if (hi - lo < MIN_OVERLAP_MS) continue;
      for (const c of chest)
        for (const a of arm) {
          const gc = onGrid(c, e, lo, hi),
            ga = onGrid(a, p, lo, hi);
          if (covered(gc) < MIN_COVER_MS || covered(ga) < MIN_COVER_MS) continue;
          /* The unit of the beats that stands on the same two lines, by its counter difference. */
          const counterMs = p.at(lo / 1000) - e.at(lo / 1000),
            same = beats.filter((u) => u.counterMs === counterMs);
          const rr = same.flatMap((u) => u.bins.map((b) => b[2]));
          units.push({
            night,
            overlapH: (hi - lo) / 3600e3,
            delayMs: same.length ? same[0].floor.delayMs : null,
            rrMs: rr.length ? median(rr) : null,
            bands: Object.fromEntries(Object.entries(BANDS).map(([k, b]) => [k, unitBand(envelope(gc, b), envelope(ga, b))]))
          });
        }
    }
  return { units, refused: units.length ? [] : ['no pair of connections overlaps for 30 min with both accelerometers'] };
}

/* ── TWO DEVICES THAT ONE BODY MOVES ─────────────────────────────────────────────────────────────
   Each planted movement is a burst with its own shape on both devices, and the arm adds its own. */
function plantStreams({ kMs, moves = 60, stepE = 5, stepP = 19, shared = true, seed = 1 }) {
  const rnd = seeded(seed),
    span = (moves + 2) * 10000,
    burst = () => ({ w: 20 + 40 * rnd(), a: 150 + 300 * rnd(), f: 2 + 4 * rnd(), q: 6.28 * rnd() }),
    list = Array.from({ length: moves }, (_, i) => ({ t: 10000 * (i + 1) + 3000 * rnd(), parts: Array.from({ length: 4 }, () => ({ d: 1200 * rnd(), ...burst() })) })),
    arm = shared ? list : Array.from({ length: moves }, (_, i) => ({ t: 10000 * (i + 1) + 3000 * rnd(), parts: Array.from({ length: 4 }, () => ({ d: 1200 * rnd(), ...burst() })) }));
  const stream = (src, step, shiftMs, gain) => {
    const dev = [],
      xyz = [[], [], []];
    let j = 0;
    for (let t = 0; t < span; t += step) {
      while (j + 1 < src.length && src[j + 1].t - 500 < t) j++;
      let v = 0;
      for (const p of src[j].parts) {
        const u = t - src[j].t - p.d;
        v += gain * p.a * Math.exp(-((u / (3 * p.w)) ** 2)) * Math.cos((p.f * 6.28 * u) / 1000 + (gain === 1 ? 0 : p.q));
      }
      dev.push(t + shiftMs);
      xyz[0].push(v + 6 * (rnd() - 0.5));
      xyz[1].push(0.4 * v + 6 * (rnd() - 0.5));
      xyz[2].push(1000 + 6 * (rnd() - 0.5));
    }
    return { dev: Float64Array.from(dev), xyz: xyz.map((a) => Float32Array.from(a)) };
  };
  return { chest: stream(list, stepE, 0, 1), arm: stream(arm, stepP, kMs, 0.6), span };
}
const FLAT = { at: () => -946684800000 }; // a line that returns the planted time itself
export function plantUnit(o) {
  const s = plantStreams(o),
    gc = onGrid(s.chest, FLAT, 0, s.span),
    ga = onGrid(s.arm, FLAT, 0, s.span);
  return {
    night: o.night ?? '2026-01-01',
    overlapH: s.span / 3600e3,
    delayMs: o.delayMs === undefined ? 300 + o.kMs : o.delayMs,
    rrMs: 1000,
    bands: Object.fromEntries(Object.entries(BANDS).map(([k, b]) => [k, unitBand(envelope(gc, b), envelope(ga, b))]))
  };
}
const day = (k) => `2026-01-${String(k + 1).padStart(2, '0')}`;
const plantNights = (n, o = {}) => Array.from({ length: n }, (_, k) => plantUnit({ kMs: -15, moves: 25, seed: k + 1, night: day(k), ...o }));

export function verdictSample() {
  return judgeLevel(plantNights(3), { evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

/* ── ONE NIGHT ON DISK ───────────────────────────────────────────────────────────────────────────
   A made-up 45 min capture with a planted pulse delay and a planted beat interval. `movementUnits`
   reads files, so only a night on disk shows what it puts in a unit. */
export function plantNight(base, { night = '2026-01-01', delayMs = 300, rrMs = 860, secs = 2700 } = {}) {
  let a = 7;
  const rnd = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const dir = join(base, night),
    t0 = Date.parse(`${night}T22:00:00Z`),
    stamp = `${night.replaceAll('-', '')}_220000`;
  mkdirSync(dir, { recursive: true });
  const beats = [];
  for (let t = 0.5; t < secs; t += (rrMs / 1000) * (1 + 0.08 * Math.sin(beats.length / 7) + 0.05 * rnd())) beats.push(t);
  const moves = [];
  for (let t = 60; t < secs; t += 90 + 30 * rnd()) moves.push(t);
  const iso = (t) => new Date(t0 + t * 1000).toISOString().slice(0, 23),
    ns = (t, offMs) => String(BigInt(t0 - 946684800000 - offMs) * 1000000n + BigInt(Math.round(t * 1e9))),
    bump = (d, m, w, h) => h * Math.exp(-((d - m) ** 2) / (2 * w * w));
  const beatSum = (f) => {
    let i = 0;
    return (t) => {
      while (i + 1 < beats.length && beats[i + 1] <= t) i++;
      let v = 0;
      for (let k = Math.max(0, i - 1); k <= Math.min(beats.length - 1, i + 1); k++) v += f(t - beats[k]);
      return v;
    };
  };
  const write = (name, head, hz, row) => {
    const out = [head];
    for (let i = 0; i < secs * hz; i++) out.push(row(i / hz, i));
    writeFileSync(join(dir, name), out.join('\n') + '\n');
  };
  const ecg = beatSum((d) => bump(d, -0.16, 0.03, 120) + bump(d, -0.025, 0.01, -140) + bump(d, 0, 0.01, 1150) + bump(d, 0.025, 0.011, -230) + bump(d, 0.27, 0.05, 280)),
    pulse = beatSum((d) => {
      const x = (d - delayMs / 1000) / 0.12;
      return x < 0 ? 0 : 2200 * x * Math.exp(1 - x);
    }),
    move = (t) => moves.reduce((v, m) => (Math.abs(t - m) < 6 ? v + bump(t, m, 1, 300) * Math.sin(t * 9) : v), 0);
  /* Each device counter has its own offset against the host clock, in ms. */
  for (const [file, radio, meas, offMs, gain] of [
    [`Polar_H10_MADEUP01_${stamp}`, `${stamp}_H10`, 0, 100, 1],
    [`Polar_Verity_Sense_MADEUP02_${stamp}`, `${stamp}_VERITY`, 1, -900, 1.4]
  ]) {
    write(`${file}_ACC.txt`, 'Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]', 52, (t) => {
      const v = gain * move(t);
      return `${iso(t)};${ns(t, offMs)};${Math.round(v + 5 * rnd())};${Math.round(0.6 * v + 5 * rnd())};${Math.round(980 + 5 * rnd())}`;
    });
    write(`${radio}_RADIOCLOCK.csv`, 'Phone timestamp;device;meas;last_sensor_ns;conn_handle;event_counter;anchor_us;vs_rx_ns;acl_rx_ns;anchor_epoch', 2, (t, i) => {
      const rx = BigInt(t0) * 1000000n + BigInt(Math.round(t * 1e9 + 1e6 * (3 + 12 * Math.abs(rnd()))));
      return `${iso(t)};DEV${meas};${meas};${ns(t, offMs)};${64 + meas};${i};${Math.round(t * 1e6)};${rx};${rx};1`;
    });
  }
  write(
    `Polar_H10_MADEUP01_${stamp}_ECG.txt`,
    'Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]',
    130,
    (t) => `${iso(t)};${ns(t, 100)};${(t * 1000).toFixed(6)};${Math.round(ecg(t) + 8 * rnd())}`
  );
  write(`Polar_Verity_Sense_MADEUP02_${stamp}_PPG.txt`, 'Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient', 55, (t) => {
    const b = pulse(t) + 15 * rnd() - 499500;
    return `${iso(t)};${ns(t, -900)};${Math.round(b)};${Math.round(b - 9340)};${Math.round(b - 17140)};-650690`;
  });
  return { rrMs: median(beats.slice(1).map((t, i) => (t - beats[i]) * 1000)), delayMs };
}

export function selftest() {
  let n = 0;
  const ok = (c, name) => {
    if (!c) throw new Error('selftest: ' + name);
    n++;
    console.log('  ✓ ' + name);
  };
  const near = (a, b, tol) => Math.abs(a - b) <= tol,
    lagOf = (u, band = MAIN, arm = 'lead') => peakOf(u.bands[band][arm].m).lagMs,
    judge = (list, o = {}) => judgeLevel(list, { at: '2026-12-19T00:00:00Z', ...o });

  /* the signal */
  const hole = centredMean(Float32Array.from([1, 1, 1, NaN, 1, 1, 1, 1]), 1);
  ok(hole[1] === 1 && [2, 3, 4].every((i) => Number.isNaN(hole[i])) && hole[5] === 1, 'a hole voids the means that hold it and no other');
  ok(Number.isNaN(hole[0]) && Number.isNaN(hole[7]), 'an edge without a full span gives no mean');
  const ramp = { dev: Float64Array.from([0, 50, 300, 350]), xyz: [0, 1, 2].map(() => Float32Array.from([0, 50, 300, 350])) },
    g = onGrid(ramp, FLAT, 0, 360)[0];
  ok(near(g[2], 20, 1e-3) && near(g[32], 320, 1e-3), 'the grid reads the line between two samples');
  ok(Number.isNaN(g[10]) && Number.isNaN(g[29]), 'a gap of 250 ms stays a hole');
  const bump = new Float64Array(2 * REACH + 1).map((_, i) => -((i - REACH - 3.4) ** 2));
  ok(near(peakOf(bump).lagMs, 34, 1e-6), 'the parabola places a peak between two grid steps');

  /* the reader */
  const read = (rows) => {
    const r = accelReader();
    for (const l of rows) r.feed(l);
    return r.done();
  };
  const head = 'Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]';
  const parsed = read([head, 'a;1000000;1;2;3', 'a;;1;2;3', 'a;3000000;;2;3', 'a;4000000;0;2;3']);
  ok(parsed.ok && parsed.dev.length === 2 && parsed.dev[1] === 4 && parsed.xyz[0][1] === 0, 'a blank cell drops its row, and a true zero stays');
  ok(read(['a;b;c', '1;2;3']).ok === false, 'a file without the columns is refused');

  /* the lag */
  for (const kMs of [-180, 0, 95]) ok(near(lagOf(plantUnit({ kMs, seed: 5 })), kMs, 8), `a planted difference of ${kMs} ms returns within 8 ms`);
  const u = plantUnit({ kMs: 95, seed: 5 });
  ok(near(lagOf(u, MAIN, 'swap'), 95, 8), 'the arm-led run returns the same sign and the same size');

  /* the verdict */
  const good = plantNights(MIN_NIGHTS),
    v = judge(good);
  ok(v.status === 'PASS' && near(v.result.floorDifferenceMs, -15, 6) && near(v.result.levelMs, 300, 6), 'twenty nights with one difference give the true level');
  ok(judge(good.slice(0, 5)).status === 'UNDERPOWERED', 'five nights are too few');
  ok(judge([]).status === 'NOT_RUN', 'no unit is no verdict');
  const tuned = judge([...good, ...good.slice(0, 2).map((x) => ({ ...x, night: TUNED[0] }))]);
  ok(
    tuned.population.checked === MIN_NIGHTS && tuned.population.excluded === 2 && tuned.result.floorDifferenceMs === v.result.floorDifferenceMs,
    'a night that tuned the method is left out and counted'
  );
  const alone = judge(plantNights(MIN_NIGHTS, { shared: false }));
  ok(alone.status !== 'PASS', 'two bodies that move apart do not pass');
  const far = judge(good.map((x) => ({ ...x, delayMs: 700 })));
  ok(far.status === 'FAIL' && far.result.legs.delayPossible === false && far.result.legs.narrow, 'a delay outside the possible range fails on its own leg');
  ok(judge(good.map((x) => ({ ...x, delayMs: 300 - 1000 }))).status === 'FAIL', 'a delay that is right one beat away fails, because the beat shift is wrong');
  ok(judge(good.map((x) => ({ ...x, delayMs: null }))).status === 'UNKNOWN', 'no pulse delay leaves the level unknown');
  const copy = (over) => good.map((x) => ({ ...x, bands: { ...x.bands, [MAIN]: { ...x.bands[MAIN], ...over(x.bands[MAIN]) } } }));
  ok(judge(copy((b) => ({ control: b.lead }))).result.legs.controlFails === false, 'a control as high as the run fails its leg');
  ok(judge(copy((b) => ({ swap: { n: b.swap.n, m: b.swap.m.slice(10).concat(Array(10).fill(0)) } }))).result.legs.armLedAgrees === false, 'an arm-led lag 100 ms away fails its leg');

  /* one night on disk, through the file reader */
  loadDsps();
  const disk = mkdtempSync(join(tmpdir(), 'pat-movement-level-'));
  try {
    const made = plantNight(disk),
      got = movementUnits(disk, '2026-01-01');
    ok(got.units.length === 1 && near(got.units[0].delayMs, made.delayMs, 30), 'a night on disk gives one unit with the planted pulse delay');
    ok(near(got.units[0].rrMs, made.rrMs, 20), 'the beat interval of the unit is the interval of the planted beats, not the pulse delay');
  } finally {
    rmSync(disk, { recursive: true, force: true });
  }
  console.log(`all ${n} selftests passed`);
  return n;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--night', '--units'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'pat-movement-level' });
  const value = (flag, d) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : d);
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample()));
  else {
    const DIR = value('--dir', 'uploads/vigil-archive/captures'),
      ONLY = value('--night', null),
      SAVED = value('--units', null),
      units = [],
      refused = [];
    let population = null;
    if (SAVED) {
      for (const l of readFileSync(SAVED, 'utf8').split('\n')) if (l.trim()) units.push(JSON.parse(l));
    } else {
      const base = DIR.startsWith('/') ? DIR : join(ROOT, DIR);
      if (!existsSync(base)) {
        console.error(`pat-movement-level: ${DIR} not found. The raw corpus is gitignored, so pass --dir.`);
        process.exit(2);
      }
      loadDsps();
      const before = snapshotNights(base);
      for (const night of before.nights.filter((d) => !ONLY || d === ONLY)) {
        const r = movementUnits(base, night);
        units.push(...r.units);
        if (!r.units.length) refused.push({ night, reason: r.refused.join('; ') });
      }
      population = populationVerdict(before, snapshotNights(base), { tool: TOOL, evidence: [TOOL] });
    }
    const verdict = judgeLevel(units, { refused: refused.length, evidence: [TOOL, SAVED || DIR] });
    if (argv.includes('--json')) console.log(JSON.stringify({ units, refused, population, verdict }));
    else {
      console.log(`${units.length} unit(s); ${refused.length} night(s) gave none`);
      const why = new Map();
      for (const x of refused) why.set(x.reason, why.has(x.reason) ? why.get(x.reason) + 1 : 1);
      for (const [k, c] of why) console.log(`  ${c} × ${k}`);
      const r = verdict.result,
        ms = (x) => (x === null ? 'none' : `${x.toFixed(1)} ms`);
      if (r) {
        console.log(`floor difference ${ms(r.floorDifferenceMs)}, 95 % ${r.ci95Ms.map((x) => x.toFixed(1)).join(' to ')}, over ${r.moves} movements of ${r.nights} nights`);
        console.log(`  arm-led ${ms(r.armLedMs)}; ${r.bands.map((b) => `${b.band} ${ms(b.lagMs)}`).join('; ')}`);
        console.log(`  peak r ${r.peakR.toFixed(3)}; control ${r.control ? r.control.r.toFixed(3) : 'none'}`);
        if (r.perUnit) console.log(`  per unit: MAD ${ms(r.perUnit.madMs)}; two halves of one unit differ by ${ms(r.perUnit.medianHalfDifferenceMs)}`);
        console.log(`pulse delay on the floor axis ${ms(r.floorDelayMs)}; level ${ms(r.levelMs)}${r.levelCi95Ms ? `, 95 % ${r.levelCi95Ms.map((x) => x.toFixed(1)).join(' to ')}` : ''}`);
      }
      printVerdict(verdict);
      if (population) console.log(ruleLine(population));
    }
  }
}
