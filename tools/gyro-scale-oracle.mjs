#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ──────────────────────────────────────────────────────────────────────────────────────────────
 * gyro-scale-oracle.mjs — WHICH publisher puts the right dps on one raw Polar gyro count?
 *
 * Our decoder (`capture-host/polar_pmd.py` `axis_scale`) applies `range / 2^(bits-1)`: 61.035 mdps
 * per LSB at range 2000, 7.629 mdps at range 250. Polar Sensor Logger exports of the same device
 * model quantize at 8.5695 mdps per LSB, which no Polar range divides into by that rule. Residue row
 * `2026-12-09-no-polar-range-over-2-to-the-15-explains-the-vendor-gyro-step` logged the disagreement
 * and named no winner, because neither publisher can referee its own scale.
 *
 * GRAVITY IS THE REFEREE. The accelerometer on the same device sees a vector of fixed magnitude and
 * known direction, so the rotation of that direction measures the same rate the gyro reports. The
 * accelerometer never sees rotation ABOUT gravity, so the comparison takes the gyro's component
 * perpendicular to the measured gravity direction — that component, and the swept angle of the unit
 * vector, are the same quantity. A publisher whose scale is wrong by a factor reads that factor back.
 * The bar this oracle judges is PRE-STATED in `briefs/GYRO-SCALE-CROSS-CALIBRATION-2026-12-11-BRIEF.md`
 * section 2, written before the first run.
 *
 * ∅ AN EMPTY CELL IS ABSENCE, NEVER ZERO. `Number('')` is 0, and 0 is a legal gyro and accelerometer
 * reading, so a blank or non-numeric cell drops its row and raises `dropped`. A zero-filled row would
 * read as a device at rest and would pull every rate it touches toward the floor.
 *
 * ∅ A SESSION DECLARES ITS OWN CLASS FROM ITS OWN BYTES. The class is the file's quantization step,
 * taken as the smallest positive difference between its distinct magnitudes — never the range our
 * own code would have guessed, and never the filename.
 *
 * usage:
 *   node tools/gyro-scale-oracle.mjs --selftest
 *   node tools/gyro-scale-oracle.mjs --verdict-sample
 *   node tools/gyro-scale-oracle.mjs --dir <corpus root> [--limit 40] [--max-rows 20000] [--json out]
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). It writes one file, at the path that
 * `--json` names, and that path resolves in the directory of the run. With no `--json` it writes no
 * file. The caller names the tree, so the tool takes no guard.
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import { closeSync, openSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { producedByOf } from './corpus-scope-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/* ── The pre-stated constants (brief section 2) ────────────────────────────────────────────────── */
export const STEPS = [
  { name: 'rule-2000dps', step: 2000 / 32768 },
  { name: 'rule-250dps', step: 250 / 32768 },
  { name: 'vendor-8.5695mdps', step: 0.0085695 }
];
export const STEP_TOL = 0.02; // a session's own step matches a class within 2 percent
export const MAG_TOL = 0.1; // accelerometer magnitude within 10 percent of the session median
export const RATE_FLOOR_DPS = 20; // the accelerometer rate a kept pair must reach
export const NOISE_CEIL_DPS = 5; // the gyro rate under which a pair feeds the noise diagnostic
export const PERIOD_SLACK = 2.5; // an interval may reach 2.5 nominal periods
export const SMOOTH = 3; // samples in the unit-vector mean
export const MIN_PAIRS = 200; // kept pairs a session needs to stay eligible
export const HI_RATE_DPS = 100; // the gyro magnitude a pair needs to enter the hard-bound test
export const BOUND_TOL = 0.05; // the tolerance on that bound, from the measured noise floor
export const MIN_HI_PAIRS = 200; // high-rate pairs a session needs before its bound ratio decides
export const PASS_DEV = 0.05; // |slope - 1| inside this band passes
export const FAIL_DEV = 0.1; // |slope - 1| outside this band fails
const STREAM_RE = /^(.*)_([A-Za-z]+[0-9]*)\.txt$/;

/* ── Small numeric helpers, all pure ───────────────────────────────────────────────────────────── */
export function median(xs) {
  if (!xs || xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function num(cell) {
  const s = String(cell === undefined || cell === null ? '' : cell).trim();
  if (s === '') return null; // §∅ — a blank cell is absence
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

export function unitVec(v) {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (!(n > 0)) return null;
  return [v[0] / n, v[1] / n, v[2] / n];
}

export function angleDeg(u, v) {
  const cx = u[1] * v[2] - u[2] * v[1];
  const cy = u[2] * v[0] - u[0] * v[2];
  const cz = u[0] * v[1] - u[1] * v[0];
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  return (Math.atan2(Math.hypot(cx, cy, cz), dot) * 180) / Math.PI;
}

export function medianDiff(ts) {
  const d = [];
  for (let i = 1; i < ts.length; i += 1) if (ts[i] > ts[i - 1]) d.push(ts[i] - ts[i - 1]);
  return median(d);
}

/** The smallest positive difference between DISTINCT magnitudes — the file's own quantization step.
 *  Rounded to 9 decimals first, because the publishers print float32 text. */
export function quantumOf(vals) {
  const s = [...new Set(vals.filter((v) => v !== 0 && Number.isFinite(v)).map((v) => Math.round(Math.abs(v) * 1e9) / 1e9))].sort((a, b) => a - b);
  let best = null;
  for (let i = 1; i < s.length; i += 1) {
    const d = s[i] - s[i - 1];
    if (d > 1e-9 && (best === null || d < best)) best = d;
  }
  return best;
}

export function classify(q) {
  if (q === null || !(q > 0)) return 'step-unknown';
  for (const { name, step } of STEPS) if (Math.abs(q - step) <= STEP_TOL * step) return name;
  return 'step-unknown';
}

/** A centered mean over `w` unit vectors, renormalized. An edge sample has no window and reads null —
 *  §∅, because a one-sided mean is a different estimator, not a shorter one. */
export function smoothUnits(units, w = SMOOTH) {
  const half = (w - 1) >> 1;
  return units.map((_, i) => {
    if (i < half || i + half >= units.length) return null;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let k = i - half; k <= i + half; k += 1) {
      const u = units[k];
      if (!u) return null;
      sx += u[0];
      sy += u[1];
      sz += u[2];
    }
    return unitVec([sx, sy, sz]);
  });
}

/** Linear interpolation of the gyro vector at `t` microseconds. Returns null outside the stream and
 *  across a bracket wider than `maxGapUs` — an interpolation over a gap is manufactured data. */
export function interpAt(g, t, maxGapUs) {
  const ts = g.t;
  if (ts.length < 2 || t < ts[0] || t > ts[ts.length - 1]) return null;
  let lo = 0;
  let hi = ts.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t) lo = m;
    else hi = m;
  }
  const span = ts[hi] - ts[lo];
  if (span > maxGapUs) return null;
  const f = span === 0 ? 0 : (t - ts[lo]) / span;
  const a = g.v[lo];
  const b = g.v[hi];
  return [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])];
}

/* ── Reading one Polar Sensor Logger stream file, bounded ──────────────────────────────────────── */
export function parseStream(text, maxRows = 20000) {
  const lines = text.split('\n');
  const head = (lines[0] || '').split(';').map((s) => s.trim());
  const tI = head.findIndex((h) => /^sensor timestamp/i.test(h));
  const xyz = ['X', 'Y', 'Z'].map((ax) => head.findIndex((h) => new RegExp(`^${ax}\\s*\\[`, 'i').test(h)));
  if (tI < 0 || xyz.some((i) => i < 0)) return { t: [], v: [], dropped: 0, reason: 'header names no sensor timestamp and X/Y/Z' };
  const need = Math.max(tI, ...xyz);
  const t = [];
  const v = [];
  let dropped = 0;
  for (let i = 1; i < lines.length && t.length < maxRows; i += 1) {
    const line = lines[i];
    if (!line || line.indexOf(';') < 0) continue; // a blank tail line is not a row
    const p = line.split(';');
    if (p.length <= need) {
      dropped += 1;
      continue;
    }
    const ns = p[tI].trim();
    const xs = xyz.map((k) => num(p[k]));
    if (!/^\d+$/.test(ns) || xs.some((x) => x === null)) {
      dropped += 1;
      continue;
    }
    /* ns-since-2000 is ~8.4e17 and past float64's exact-integer limit; microseconds are ~8.4e14 and
       inside it, so the division happens in BigInt and the Number below is exact. */
    t.push(Number(BigInt(ns) / 1000n));
    v.push(xs);
  }
  return { t, v, dropped, reason: null };
}

export function readStream(path, maxRows = 20000) {
  const size = statSync(path).size;
  const want = Math.min(size, maxRows * 96 + 4096);
  const fd = openSync(path, 'r');
  const buf = Buffer.alloc(want);
  try {
    readSync(fd, buf, 0, want, 0);
  } finally {
    closeSync(fd);
  }
  let text = buf.toString('utf8');
  if (want < size) text = text.slice(0, text.lastIndexOf('\n') + 1); // a cut file ends mid-row
  return parseStream(text, maxRows);
}

/** THE SQUARED-RATE FIT — post-hoc for the 2026-12-11 run, pre-stated for the next (brief section 4).
 *  A difference over a noisy unit vector adds angle in quadrature, so the measured accelerometer rate
 *  is `sqrt(rate^2 + bias^2)` and every ratio reads high. Squaring turns that into a straight line:
 *  `rateAcc^2 = k * ratePerp^2 + c`, where `sqrt(k)` is the scale factor the publisher is wrong by and
 *  `sqrt(c)` is the noise rate itself. The fit therefore separates the bias from the scale, which the
 *  median of ratios cannot do. Needs 3 points and a spread in x, else it refuses (§\u2205).
 */
export function fitSq(points) {
  const pts = (points || []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 3) return { scale: null, noiseDps: null, n: pts.length, reason: 'under 3 points' };
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n;
  const my = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of pts) {
    sxx += (x - mx) * (x - mx);
    sxy += (x - mx) * (y - my);
  }
  if (!(sxx > 0)) return { scale: null, noiseDps: null, n, reason: 'no spread in the gyro rate' };
  const k = sxy / sxx;
  const c = my - k * mx;
  if (!(k > 0)) return { scale: null, noiseDps: null, n, reason: 'the fitted slope is not positive' };
  return { scale: Math.sqrt(k), noiseDps: c > 0 ? Math.sqrt(c) : 0, n, reason: null };
}

/* ── The session statistic ─────────────────────────────────────────────────────────────────────── */
export function sessionSlope(acc, gyr, opts = {}) {
  const { magTol = MAG_TOL, floor = RATE_FLOOR_DPS, slack = PERIOD_SLACK, smooth = SMOOTH, noiseCeil = NOISE_CEIL_DPS } = opts;
  const out = { pairs: 0, slope: null, noiseFloorDps: null, noisePairs: 0, fitScale: null, fitNoiseDps: null, fitPoints: 0, hiPairs: 0, hiRatio: null, reason: null };
  if (acc.t.length < smooth + 2 || gyr.t.length < 2) {
    out.reason = 'too few rows to pair';
    return out;
  }
  const mags = acc.v.map((a) => Math.hypot(a[0], a[1], a[2]));
  const medMag = median(mags);
  if (!(medMag > 0)) {
    out.reason = 'the accelerometer magnitude median is zero';
    return out;
  }
  const sm = smoothUnits(
    acc.v.map((a, i) => (mags[i] > 0 ? [a[0] / mags[i], a[1] / mags[i], a[2] / mags[i]] : null)),
    smooth
  );
  const accPeriod = medianDiff(acc.t);
  const gyrPeriod = medianDiff(gyr.t);
  if (!(accPeriod > 0) || !(gyrPeriod > 0)) {
    out.reason = 'a stream reports no positive sample interval';
    return out;
  }
  const ratios = [];
  const noise = [];
  const sq = [];
  /* THE HARD BOUND, axis-map free: the accelerometer only ever sees the rotation of gravity, so its
     rate can never exceed the gyro's TOTAL magnitude. A pair at 100 dps or more carries a noise bias
     under 1 percent (the run of 2026-12-11 measured noise floors of 1.9 to 11.7 dps), so a ratio
     above 1 there is a scale error and not noise. This decomposition needs no axis map, which the
     perpendicular component does. */
  const hi = [];
  for (let i = 0; i + 1 < acc.t.length; i += 1) {
    const u = sm[i];
    const w = sm[i + 1];
    if (!u || !w) continue;
    if (Math.abs(mags[i] - medMag) > magTol * medMag) continue;
    if (Math.abs(mags[i + 1] - medMag) > magTol * medMag) continue;
    const dtUs = acc.t[i + 1] - acc.t[i];
    if (!(dtUs > 0) || dtUs > slack * accPeriod) continue;
    const rateAcc = angleDeg(u, w) / (dtUs / 1e6);
    const g = interpAt(gyr, (acc.t[i] + acc.t[i + 1]) / 2, slack * gyrPeriod);
    if (!g) continue;
    const mid = unitVec([u[0] + w[0], u[1] + w[1], u[2] + w[2]]);
    if (!mid) continue;
    const along = g[0] * mid[0] + g[1] * mid[1] + g[2] * mid[2];
    const perp = Math.hypot(g[0] - along * mid[0], g[1] - along * mid[1], g[2] - along * mid[2]);
    const gm = Math.hypot(g[0], g[1], g[2]);
    if (gm >= HI_RATE_DPS) hi.push(rateAcc / gm);
    if (perp <= noiseCeil) noise.push(rateAcc);
    sq.push([perp * perp, rateAcc * rateAcc]); // every gated pair, floor included — the low rates pin the intercept
    if (rateAcc < floor || !(perp > 0)) continue;
    ratios.push(rateAcc / perp);
  }
  out.pairs = ratios.length;
  out.slope = ratios.length ? median(ratios) : null;
  out.noisePairs = noise.length;
  out.noiseFloorDps = noise.length ? median(noise) : null;
  out.hiPairs = hi.length;
  out.hiRatio = hi.length ? median(hi) : null;
  const f = fitSq(sq);
  out.fitScale = f.scale;
  out.fitNoiseDps = f.noiseDps;
  out.fitPoints = f.n;
  if (!ratios.length) out.reason = 'no pair passed the gates';
  return out;
}

/* ── Session discovery: one gyro file plus the accelerometer file of the same recording ────────── */
export function streamKey(name) {
  const m = STREAM_RE.exec(name);
  if (!m) return null;
  return { prefix: m[1], stream: m[2].toUpperCase() };
}

export function pairSessions(root, { depth = 4, includeSynthetic = false } = {}) {
  const byKey = new Map();
  let skippedSynthetic = 0;
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!includeSynthetic && /^synthetic$/i.test(e.name)) {
          skippedSynthetic += 1;
          continue;
        }
        if (left > 0) walk(p, left - 1);
        continue;
      }
      const k = streamKey(e.name);
      if (!k || (k.stream !== 'GYRO' && k.stream !== 'GYR' && k.stream !== 'ACC')) continue;
      const id = join(dir, k.prefix);
      const slot = byKey.get(id) || {};
      slot[k.stream === 'ACC' ? 'acc' : 'gyr'] = p;
      byKey.set(id, slot);
    }
  };
  walk(root, depth);
  const paired = [];
  let gyrOnly = 0;
  for (const slot of byKey.values()) {
    if (slot.gyr && slot.acc) paired.push(slot);
    else if (slot.gyr) gyrOnly += 1;
  }
  return { paired, gyrOnly, skippedSynthetic };
}

/* ── The verdict ───────────────────────────────────────────────────────────────────────────────── */
export function classTable(sessions) {
  const table = {};
  for (const s of sessions) {
    if (!table[s.class]) {
      table[s.class] = { eligible: 0, underpowered: 0, slopes: [], noise: [], fits: [], hiRatios: [], hiPairs: 0 };
    }
    const row = table[s.class];
    row.eligible += 1;
    /* ∅ A session that never counted high-rate pairs reads null, never zero: it adds nothing to
       the class total and it clears no bound. */
    const hi = typeof s.hiPairs === 'number' ? s.hiPairs : null;
    if (hi !== null) row.hiPairs += hi;
    if (hi !== null && hi >= MIN_HI_PAIRS && s.hiRatio !== null && s.hiRatio !== undefined) row.hiRatios.push(s.hiRatio);
    if (s.pairs >= MIN_PAIRS && s.slope !== null) {
      row.slopes.push(s.slope);
      if (s.noiseFloorDps !== null) row.noise.push(s.noiseFloorDps);
      if (s.fitScale !== null && s.fitScale !== undefined) row.fits.push(s.fitScale);
    } else row.underpowered += 1;
  }
  for (const row of Object.values(table)) {
    row.scored = row.slopes.length;
    row.medianSlope = median(row.slopes);
    row.medianNoiseFloorDps = median(row.noise);
    row.medianFitScale = median(row.fits); // POST-HOC for this run — the grade below never reads it
    row.boundSessions = row.hiRatios.length;
    row.medianBoundRatio = median(row.hiRatios); // the next bar (brief section 4), never this grade
    row.fitSessions = row.fits.length;
    row.grade = row.medianSlope === null ? 'NOT_RUN' : Math.abs(row.medianSlope - 1) <= PASS_DEV ? 'PASS' : Math.abs(row.medianSlope - 1) > FAIL_DEV ? 'FAIL' : 'SHORTFALL';
    delete row.slopes;
    delete row.noise;
    delete row.fits;
    delete row.hiRatios;
  }
  return table;
}

export function decide(table) {
  const graded = Object.entries(table).filter(([name, r]) => r.grade !== 'NOT_RUN' && name !== 'step-unknown');
  const winners = graded.filter(([, r]) => r.grade === 'PASS').map(([n]) => n);
  const losers = graded.filter(([, r]) => r.grade === 'FAIL').map(([n]) => n);
  if (graded.length === 0) return { winner: null, reason: 'no class scored a session' };
  if (winners.length === 1 && losers.length === graded.length - 1) return { winner: winners[0], reason: null };
  if (winners.length === 0) return { winner: null, reason: `no class median lands within ${PASS_DEV} of 1` };
  if (winners.length > 1) return { winner: null, reason: `${winners.length} classes land within ${PASS_DEV} of 1` };
  return { winner: null, reason: 'a class landed between the pass and fail bands' };
}

export function runVerdict(sessions, { commit = null, evidence = [], table = null } = {}) {
  const Verdict = createRequire(import.meta.url)(join(HERE, '..', 'verdict.js'));
  const tbl = table || classTable(sessions);
  const eligible = sessions.length;
  const checked = Object.entries(tbl)
    .filter(([name]) => name !== 'step-unknown')
    .reduce((a, [, r]) => a + r.scored, 0);
  const excluded = eligible - checked;
  const call = decide(tbl);
  let status;
  let reason;
  if (eligible === 0) {
    status = 'NOT_RUN';
    reason = 'no session paired a gyro file with an accelerometer file';
  } else if (checked === 0) {
    status = 'UNDERPOWERED';
    reason = `all ${eligible} paired session(s) fell under ${MIN_PAIRS} kept pairs or named no known step`;
  } else if (call.winner) {
    status = 'PASS';
    reason = null;
  } else {
    status = 'UNKNOWN';
    reason = `${call.reason} — the scale rule stays as it is`;
  }
  const v = Verdict.make({
    gate: 'gyro-scale-oracle',
    status,
    scope: 'internal',
    population: { checked, eligible, excluded },
    criterion: { name: 'acc_cross_cal_slope_abs_dev', threshold: PASS_DEV, unit: 'ratio', direction: 'lte' },
    result: status === 'NOT_RUN' ? null : { winner: call.winner, classes: tbl, minPairs: MIN_PAIRS, failDev: FAIL_DEV },
    evidence: ['tools/gyro-scale-oracle.mjs', 'briefs/GYRO-SCALE-CROSS-CALIBRATION-2026-12-11-BRIEF.md', ...evidence],
    reason,
    producedBy: producedByOf('tools/gyro-scale-oracle.mjs', commit)
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`gyro-scale-oracle: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}

/** The corpus-free sample the adoption gate runs: one class right, one class wrong by the measured
 *  7.12 factor between our rule at range 2000 and the vendor step. */
export function sampleSessions() {
  const mk = (cls, slope, n) => ({ class: cls, slope, pairs: n, noiseFloorDps: 3.1, fitScale: slope, fitNoiseDps: 3.1, hiPairs: n, hiRatio: slope });
  return [mk('vendor-8.5695mdps', 1.01, 900), mk('vendor-8.5695mdps', 0.99, 850), mk('rule-2000dps', 7.12, 700)];
}

function gitCommitShort() {
  try {
    return (
      execSync('git rev-parse --short HEAD', { cwd: join(HERE, '..'), stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || null
    );
  } catch {
    return null; // §∅: outside a git tree the commit is ABSENT, and commitReason says so
  }
}

/* ── Selftest ──────────────────────────────────────────────────────────────────────────────────── */
/** A body spinning at `W` dps about its own z axis, with gravity `tilt` degrees off that axis. The
 *  accelerometer unit vector then sweeps a cone at `W*sin(tilt)`, which is exactly the gyro's
 *  perpendicular component — so a correct publisher reads slope 1 whatever the tilt. */
export function synthSession({ W = 90, W1 = null, tilt = 45, seconds = 20, fs = 52, gyroGain = 1, accNoise = 0, mg = 1000 } = {}) {
  const wEnd = W1 === null ? W : W1; // a RAMP, because a constant rate leaves the squared fit no spread in x
  const acc = { t: [], v: [], dropped: 0, reason: null };
  const gyr = { t: [], v: [], dropped: 0, reason: null };
  const th = (tilt * Math.PI) / 180;
  let seed = 11;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff - 0.5) * 2;
  };
  const n = Math.round(seconds * fs);
  for (let i = 0; i < n; i += 1) {
    const sec = i / fs;
    const tUs = 1e6 * sec;
    const rate = W + ((wEnd - W) * sec) / seconds;
    const a = (-(W * sec + ((wEnd - W) * sec * sec) / (2 * seconds)) * Math.PI) / 180;
    acc.t.push(tUs);
    acc.v.push([mg * Math.sin(th) * Math.cos(a) + accNoise * rnd(), mg * Math.sin(th) * Math.sin(a) + accNoise * rnd(), mg * Math.cos(th) + accNoise * rnd()]);
    gyr.t.push(tUs);
    gyr.v.push([0, 0, rate * gyroGain]);
  }
  return { acc, gyr };
}

export function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (c, m) => {
    ran += 1;
    if (!c) fails.push(m);
  };
  const near = (a, b, tol) => a !== null && Math.abs(a - b) <= tol;

  ok(median([3, 1, 2]) === 2, `median of three is the middle — got ${median([3, 1, 2])}`);
  ok(median([]) === null, 'median of nothing is null, never zero');
  ok(num('') === null, '§∅ a blank cell is null, never 0');
  ok(num('abc') === null, 'a non-numeric cell is null');
  ok(num('-0.5') === -0.5, `a signed decimal parses — got ${num('-0.5')}`);
  ok(num('0') === 0, 'a real zero parses as zero');
  ok(near(angleDeg([1, 0, 0], [0, 1, 0]), 90, 1e-9), `perpendicular unit vectors are 90 degrees apart — got ${angleDeg([1, 0, 0], [0, 1, 0])}`);
  ok(near(angleDeg([1, 0, 0], [1, 0, 0]), 0, 1e-9), 'a vector is zero degrees from itself');
  ok(unitVec([0, 0, 0]) === null, 'a zero vector has no direction');
  ok(near(quantumOf([0.0085695, 0.017139, 0.025709]), 0.0085695, 1e-6), `quantumOf reads the step — got ${quantumOf([0.0085695, 0.017139, 0.025709])}`);
  ok(quantumOf([0, 0, 0]) === null, 'an all-zero column names no step');
  ok(classify(2000 / 32768) === 'rule-2000dps', `classify names our rule at range 2000 — got ${classify(2000 / 32768)}`);
  ok(classify(0.0085695) === 'vendor-8.5695mdps', `classify names the vendor step — got ${classify(0.0085695)}`);
  ok(classify(0.004) === 'step-unknown', 'an unknown step is never forced onto a class');
  ok(classify(null) === 'step-unknown', '§∅ an absent step is step-unknown');
  ok(streamKey('Polar_X_1_2_GYRO.txt').stream === 'GYRO', 'streamKey reads the stream token');
  ok(streamKey('Polar_X_1_2_GYRO.txt').prefix === 'Polar_X_1_2', 'streamKey reads the recording prefix');
  ok(streamKey('notes.md') === null, 'a non-stream filename yields no key');
  ok(
    interpAt(
      {
        t: [0, 1000],
        v: [
          [0, 0, 0],
          [0, 0, 10]
        ]
      },
      500,
      2000
    )[2] === 5,
    'interpAt interpolates the midpoint'
  );
  ok(
    interpAt(
      {
        t: [0, 1000],
        v: [
          [0, 0, 0],
          [0, 0, 10]
        ]
      },
      500,
      100
    ) === null,
    'interpAt refuses across a gap wider than the slack'
  );
  ok(
    interpAt(
      {
        t: [0, 1000],
        v: [
          [0, 0, 0],
          [0, 0, 10]
        ]
      },
      5000,
      2000
    ) === null,
    'interpAt refuses outside the stream'
  );
  ok(
    smoothUnits(
      [
        [1, 0, 0],
        [1, 0, 0],
        [1, 0, 0]
      ],
      3
    )[0] === null,
    'an edge sample has no centered window'
  );

  /* A CORRECT PUBLISHER READS SLOPE 1 — the planted rate is 90 dps at a 45 degree tilt. */
  const clean = synthSession({});
  const r1 = sessionSlope(clean.acc, clean.gyr);
  ok(r1.pairs > 500, `the clean session keeps its pairs — got ${r1.pairs}`);
  ok(near(r1.slope, 1, 0.01), `a correct scale reads slope 1 — got ${r1.slope}`);

  /* A GYRO PUBLISHED TOO LARGE BY 1.1233 READS BACK 1/1.1233. This is the discriminating case: the
     two rules under test differ by exactly that ratio at range 250. */
  const big = synthSession({ gyroGain: 1.1233 });
  const r2 = sessionSlope(big.acc, big.gyr);
  ok(near(r2.slope, 1 / 1.1233, 0.01), `an inflated gyro reads back its own factor — got ${r2.slope}`);

  /* THE 7.12 FACTOR between our rule at range 2000 and the vendor step must read back too. */
  const huge = synthSession({ gyroGain: 7.12 });
  ok(near(sessionSlope(huge.acc, huge.gyr).slope, 1 / 7.12, 0.01), 'the 7.12 factor reads back');

  /* A STILL BODY KEEPS NO PAIR — the accelerometer rate never reaches the floor. */
  const still = synthSession({ W: 0.5 });
  const r3 = sessionSlope(still.acc, still.gyr);
  ok(r3.pairs === 0, `a still body keeps no pair — got ${r3.pairs}`);
  ok(r3.slope === null, '§∅ a session with no kept pair reports null, never 1');
  ok(r3.noisePairs > 0, `the noise diagnostic still counts those pairs — got ${r3.noisePairs}`);

  /* THE GATES MUST BITE. A linear-acceleration burst leaves the magnitude band. */
  const burst = synthSession({});
  burst.acc.v = burst.acc.v.map((a, i) => (i % 2 ? [a[0] * 4, a[1] * 4, a[2] * 4] : a));
  ok(sessionSlope(burst.acc, burst.gyr).pairs === 0, 'the magnitude gate drops a pair outside the band');

  /* THE CLASS TABLE AND THE DECISION ARMS. */
  const t1 = classTable(sampleSessions());
  ok(t1['vendor-8.5695mdps'].scored === 2, `the sample scores two vendor sessions — got ${t1['vendor-8.5695mdps'].scored}`);
  ok(t1['rule-2000dps'].grade === 'FAIL', `a 7.12 slope fails — got ${t1['rule-2000dps'].grade}`);
  ok(t1['vendor-8.5695mdps'].grade === 'PASS', `a slope of 1 passes — got ${t1['vendor-8.5695mdps'].grade}`);
  ok(decide(t1).winner === 'vendor-8.5695mdps', `one passing class with every other failing wins — got ${decide(t1).winner}`);
  const t2 = classTable([
    { class: 'rule-250dps', slope: 1.01, pairs: 900, noiseFloorDps: 1 },
    { class: 'vendor-8.5695mdps', slope: 0.99, pairs: 900, noiseFloorDps: 1 }
  ]);
  ok(decide(t2).winner === null, 'two passing classes name no winner');
  const t3 = classTable([{ class: 'rule-250dps', slope: 1.07, pairs: 900, noiseFloorDps: 1 }]);
  ok(t3['rule-250dps'].grade === 'SHORTFALL', `a slope between the bands is SHORTFALL — got ${t3['rule-250dps'].grade}`);
  ok(decide(t3).winner === null, 'a SHORTFALL class names no winner');
  const t4 = classTable([{ class: 'rule-250dps', slope: null, pairs: 3, noiseFloorDps: null }]);
  ok(t4['rule-250dps'].grade === 'NOT_RUN', `an underpowered class reads NOT_RUN — got ${t4['rule-250dps'].grade}`);
  ok(t4['rule-250dps'].underpowered === 1, 'an underpowered session is counted, never dropped');

  /* THE VERDICT ARMS. */
  ok(runVerdict(sampleSessions()).status === 'PASS', `the sample decides — got ${runVerdict(sampleSessions()).status}`);
  ok(runVerdict([]).status === 'NOT_RUN', 'an empty corpus examined nothing');
  ok(runVerdict([]).result === null, '§∅ NOT_RUN carries result null');
  ok(runVerdict([{ class: 'rule-250dps', slope: null, pairs: 3, noiseFloorDps: null }]).status === 'UNDERPOWERED', 'a corpus of underpowered sessions is UNDERPOWERED, never PASS');
  const vU = runVerdict([
    { class: 'rule-250dps', slope: 1.01, pairs: 900, noiseFloorDps: 1 },
    { class: 'vendor-8.5695mdps', slope: 0.99, pairs: 900, noiseFloorDps: 1 }
  ]);
  ok(vU.status === 'UNKNOWN', `two passing classes leave the rule undecided — got ${vU.status}`);
  ok(vU.population.checked + vU.population.excluded === vU.population.eligible, 'checked plus excluded equals eligible');

  /* A HEADER THAT NAMES NO COLUMNS REFUSES, and a blank cell drops its row. */
  const bad = parseStream('a;b;c\n1;2;3\n');
  ok(bad.t.length === 0 && bad.reason !== null, 'an unknown header refuses and says why');
  const one = parseStream('Phone timestamp;sensor timestamp [ns];X [dps];Y [dps];Z [dps]\np;800000000000000000;1;2;3\np;800000000020000;;2;3\n');
  ok(one.t.length === 1 && one.dropped === 1, `a blank cell drops its row — got ${one.t.length}/${one.dropped}`);
  ok(one.t[0] === 800000000000000, `the microsecond axis is exact — got ${one.t[0]}`);

  /* THE FIT SEPARATES NOISE FROM SCALE where the ratio median cannot. */
  ok(fitSq([]).scale === null, '\u2205 a fit over nothing is null, never 1');
  ok(
    fitSq([
      [1, 1],
      [1, 1],
      [1, 1]
    ]).scale === null,
    'a fit with no spread in x refuses'
  );
  ok(
    near(
      fitSq([
        [1, 4],
        [4, 16],
        [9, 36]
      ]).scale,
      2,
      1e-9
    ),
    `a clean line reads its own scale \u2014 got ${
      fitSq([
        [1, 4],
        [4, 16],
        [9, 36]
      ]).scale
    }`
  );
  ok(
    near(
      fitSq([
        [0, 25],
        [100, 125],
        [400, 425]
      ]).noiseDps,
      5,
      1e-9
    ),
    `the intercept reads the noise rate \u2014 got ${
      fitSq([
        [0, 25],
        [100, 125],
        [400, 425]
      ]).noiseDps
    }`
  );
  const noisy = synthSession({ W: 10, W1: 200, seconds: 60, accNoise: 12 });
  const rN = sessionSlope(noisy.acc, noisy.gyr);
  ok(rN.slope !== null && rN.slope > 1, `unit-vector noise inflates the ratio median \u2014 got ${rN.slope}`);
  ok(near(rN.fitScale, 1, 0.03), `the fit recovers the true scale under that noise \u2014 got ${rN.fitScale}`);
  ok(Math.abs(rN.fitScale - 1) < Math.abs(rN.slope - 1), `the fit sits closer to the truth than the ratio median \u2014 got ${rN.fitScale} against ${rN.slope}`);
  ok(rN.fitNoiseDps > 0, `the fit reports the noise it removed \u2014 got ${rN.fitNoiseDps}`);
  const noisyBig = synthSession({ W: 10, W1: 200, seconds: 60, accNoise: 12, gyroGain: 1.1233 });
  ok(near(sessionSlope(noisyBig.acc, noisyBig.gyr).fitScale, 1 / 1.1233, 0.03), 'the fit recovers a planted factor under noise');
  /* THE HARD BOUND IS ONE-SIDED. The accelerometer sees only the rotation of gravity, so the ratio
     reads `sin(tilt)` and reaches 1 only when the rotation axis stands perpendicular to gravity. A
     ratio ABOVE 1 therefore proves a scale error; a ratio below 1 proves nothing about the scale. */
  const perp90 = synthSession({ W: 10, W1: 200, seconds: 60, tilt: 90 });
  const rampB = sessionSlope(perp90.acc, perp90.gyr);
  ok(rampB.hiPairs > 100, `a ramp to 200 dps offers high-rate pairs \u2014 got ${rampB.hiPairs}`);
  ok(near(rampB.hiRatio, 1, 0.02), `an axis perpendicular to gravity reaches the bound \u2014 got ${rampB.hiRatio}`);
  const tilt45 = synthSession({ W: 10, W1: 200, seconds: 60, tilt: 45 });
  ok(
    near(sessionSlope(tilt45.acc, tilt45.gyr).hiRatio, Math.sin(Math.PI / 4), 0.02),
    `a tilted axis reads sin(tilt), which is why the bound is one-sided \u2014 got ${sessionSlope(tilt45.acc, tilt45.gyr).hiRatio}`
  );
  const bigB = synthSession({ W: 10, W1: 200, seconds: 60, tilt: 90, gyroGain: 1.1233 });
  ok(near(sessionSlope(bigB.acc, bigB.gyr).hiRatio, 1 / 1.1233, 0.02), 'the bound reads back a planted factor');
  const smallB = synthSession({ W: 10, W1: 200, seconds: 60, tilt: 90, gyroGain: 1 / 1.1233 });
  ok(sessionSlope(smallB.acc, smallB.gyr).hiRatio > 1 + BOUND_TOL, 'a gyro published too small breaks the bound');
  ok(sessionSlope(still.acc, still.gyr).hiPairs === 0, '\u2205 a still body offers the bound no pair, and the ratio stays null');
  ok(classTable(sampleSessions())['rule-2000dps'].boundSessions === 1, 'the class table counts the bound sessions it holds');

  const ramp = synthSession({ W: 10, W1: 200, seconds: 60 });
  ok(near(sessionSlope(ramp.acc, ramp.gyr).fitScale, 1, 0.01), `a clean ramp fits scale 1 \u2014 got ${sessionSlope(ramp.acc, ramp.gyr).fitScale}`);
  ok(classTable(sampleSessions())['rule-2000dps'].fitSessions === 1, 'the class table counts the fits it holds');

  console.log(fails.length ? `SELFTEST FAIL (${fails.length}/${ran})\n  ${fails.join('\n  ')}` : `SELFTEST PASS (${ran}/${ran})`);
  return fails.length === 0;
}

/* ── CLI ───────────────────────────────────────────────────────────────────────────────────────── */
async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(runVerdict(sampleSessions(), { commit: gitCommitShort(), evidence: ['<sample>'] }), null, 2));
    process.exit(0);
  }
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d;
  };
  const dir = arg('--dir', null);
  if (!dir) {
    console.error('usage: node tools/gyro-scale-oracle.mjs --selftest | --verdict-sample | --dir <corpus root> [--limit 40] [--max-rows 20000] [--json out]');
    process.exit(2);
  }
  const limitRaw = arg('--limit', null);
  const limit = limitRaw === null ? null : Number(limitRaw); // ∅ an absent cap reads null, not zero
  const maxRows = Number(arg('--max-rows', '20000')) || 20000;
  const outPath = arg('--json', null);
  const { paired, gyrOnly, skippedSynthetic } = pairSessions(dir);
  console.log(`paired ${paired.length} session(s); ${gyrOnly} gyro file(s) with no accelerometer; ${skippedSynthetic} synthetic dir(s) skipped`);
  const perClass = new Map();
  const sessions = [];
  for (const s of paired) {
    let gyr;
    let acc;
    try {
      gyr = readStream(s.gyr, maxRows);
      acc = readStream(s.acc, maxRows);
    } catch {
      sessions.push({ class: 'step-unknown', slope: null, pairs: 0, noiseFloorDps: null, reason: 'unreadable' });
      continue;
    }
    const cls = classify(quantumOf(gyr.v.flat()));
    const seen = perClass.get(cls) ?? 0; // absence-ok: a class this run has not reached was seen zero times
    if (limit !== null && seen >= limit) continue; // a bounded run, declared in the report
    perClass.set(cls, seen + 1);
    const r = cls === 'step-unknown' ? { pairs: 0, slope: null, noiseFloorDps: null, reason: 'step-unknown' } : sessionSlope(acc, gyr);
    sessions.push({
      class: cls,
      slope: r.slope,
      pairs: r.pairs,
      noiseFloorDps: r.noiseFloorDps,
      hiPairs: r.hiPairs === undefined ? 0 : r.hiPairs,
      hiRatio: r.hiRatio === undefined ? null : r.hiRatio,
      fitScale: r.fitScale === undefined ? null : r.fitScale,
      fitNoiseDps: r.fitNoiseDps === undefined ? null : r.fitNoiseDps,
      reason: r.reason
    });
    if (sessions.length % 50 === 0) console.log(`  … ${sessions.length} session(s) read`);
  }
  const table = classTable(sessions);
  for (const [name, row] of Object.entries(table)) {
    console.log(
      `${name}: eligible=${row.eligible} scored=${row.scored} underpowered=${row.underpowered} medianSlope=${row.medianSlope} noiseFloorDps=${row.medianNoiseFloorDps} fitScale=${row.medianFitScale} hiPairs=${row.hiPairs} boundRatio=${row.medianBoundRatio} ${row.grade}`
    );
  }
  const v = runVerdict(sessions, { commit: gitCommitShort(), evidence: [dir], table });
  console.log('VERDICT ' + JSON.stringify(v));
  if (outPath) {
    writeFileSync(outPath, JSON.stringify({ root: dir, limit, maxRows, sessions: sessions.length, table, verdict: v }, null, 2) + '\n');
    console.log(`wrote ${outPath}`);
  }
  process.exit(v.status === 'PASS' ? 0 : 1);
}

if (isCliEntry(import.meta.url)) await main();
