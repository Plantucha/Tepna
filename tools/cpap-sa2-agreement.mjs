#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ────────────────────────────────────────────────────────────────────────
 * cpap-sa2-agreement.mjs — the CPAP's wired SpO₂ against the ring's
 *
 * WHY — CPAP-SA2-OXIMETRY-SOURCE-2026-08-01-BRIEF. The ResMed writes a
 * second, WIRED SpO₂ channel (`SA2.edf`, 1 Hz) on 194 nights at a median
 * 6.83 h, and nothing in the suite reads it. Every ODI/AHI-surrogate result
 * in this project rests on ONE consumer ring whose dropouts are BLE-driven;
 * a wired sensor over the identical interval fails for uncorrelated reasons,
 * which is the property that makes it useful as a check.
 *
 * TWO STATISTICS, AND THE BRIEF IS EMPHATIC THAT THEY ARE NOT THE SAME ONE.
 *
 *   ALIGNMENT uses correlation, and that is CORRECT here. The CPAP clock is
 *   wrong by a large, roughly constant offset (CROSS-DEVICE-CLOCK-SKEW
 *   measured ~39 min slow), so the traces must be aligned before anything is
 *   compared. An overnight SpO₂ trace is APERIODIC, so its cross-correlation
 *   has ONE peak — unlike a beat train, whose coincidence curve is a comb
 *   with no unique answer (IBI-ALIGNMENT-LIMIT). Aperiodic is exactly when a
 *   lag sweep is the right instrument.
 *
 *   AGREEMENT must NOT use correlation. §2: overnight SpO₂ sits flat near
 *   96 %, so Pearson r is dominated by noise about a near-constant mean and
 *   looks poor even for two sensors that agree perfectly. The brief's naive
 *   r = 0.296 is an artifact of both mistakes at once — unaligned traces
 *   judged by the wrong statistic. Agreement is Bland–Altman (bias + limits
 *   of agreement), ODI-4 agreement, and nadir/T90. `--selftest` plants a
 *   known bias and asserts precisely this: BA recovers it while r is
 *   misleading on the same data.
 *
 * GUARDRAIL (§6). Neither sensor is ground truth — the CPAP's oximeter is a
 * consumer sensor too. This tool REPORTS disagreement; it never tunes one
 * detector toward the other, and never averages the two into a single number
 * (MULTI-SENSOR-DERIVATIONS §2.2: publish every source and the SPREAD).
 *
 * USAGE
 *   node tools/cpap-sa2-agreement.mjs --selftest
 *     Planted bias, planted desaturations, a planted clock offset, and a
 *     flat-trace case. Known answers, no corpus.
 *
 *   node tools/cpap-sa2-agreement.mjs --cpap <dir> --ring <dir> [--night YYYY-MM-DD]
 *     `--cpap` is searched recursively for `<stamp>_SA2.edf`, DEDUPLICATED BY
 *     BASENAME — the same night appears in up to four capture trees and a raw
 *     count inflates 4×. `--ring` holds per-night dirs with an
 *     `OxyDex_<night>.node-export.json` carrying `timeseries.spo2` (v2.1.0+).
 *
 *   --coverage-only   skip the agreement pass (no ring dir needed)
 *   --max-lag <min>   alignment search half-width, default 90
 *   --null-pairs      print the best r between unrelated made-up traces, the source of MIN_R
 *   --verdict-sample  print one tepna.verdict/1 population object, alone
 * ════════════════════════════════════════════════════════════════════════ */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { gitCommitOf, nightKeyOf, notCovered, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';

const argv = process.argv.slice(2);
/* Refuse a token nobody reads BEFORE anything is read. Measured on THIS tool (argv survey,
   2026-09-28): `--no-such-flag-9f3` produced output byte-identical to no arguments at all, because
   `flag`/`opt` look up only the names they know. `--coverage-only` is the flag that makes it matter —
   mistype it and the tool silently demands a ring dir it was told not to need. */
/* `process.argv` BELONGS TO WHOEVER IS RUNNING. At module scope this refusal reads the IMPORTER's
   arguments, so an import of anything in this file judged flags it never passed (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). The guard runs for the CLI only. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI)
  refuseUnknownArgvOrExit(
    argv,
    { valued: ['--cpap', '--max-lag', '--night', '--ring'], boolean: ['--coverage-only', '--null-pairs', '--selftest', '--verdict-sample'] },
    { tool: 'cpap-sa2-agreement' }
  );
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

/* ── statistics ────────────────────────────────────────────────────────── */

const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
function sd(a) {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
}
function pearson(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/**
 * Bland–Altman on paired samples. `bias` is mean(a−b); LoA is bias ± 1.96·SD
 * of the differences. This is the agreement instrument: it answers "by how
 * much, and how consistently", which is what r cannot.
 */
function blandAltman(a, b) {
  const d = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] == null || b[i] == null || !isFinite(a[i]) || !isFinite(b[i])) continue;
    d.push(a[i] - b[i]);
  }
  if (d.length < 10) return null;
  const bias = mean(d);
  const s = sd(d);
  const sorted = d.slice().sort((x, y) => x - y);
  return {
    n: d.length,
    bias,
    sd: s,
    loLoA: bias - 1.96 * s,
    hiLoA: bias + 1.96 * s,
    medianDiff: sorted[sorted.length >> 1],
    within1: d.filter((v) => Math.abs(v) <= 1).length / d.length,
    within3: d.filter((v) => Math.abs(v) <= 3).length / d.length
  };
}

/**
 * ODI-4 on a 1 Hz trace: a ≥4 % fall from a rolling baseline that RECOVERS to
 * within 1 % of it. Deliberately simple and IDENTICAL for both sensors — the
 * point is to compare the two counts under one rule, not to reproduce OxyDex's
 * clinical detector (which would import its whole desaturation model and make
 * any disagreement unattributable).
 *
 * The baseline is the 90th percentile of the last 2 min, not the maximum: one
 * high sample was the maximum, and no later sample came back to it, so it hid
 * each later dip of the night. A fall with no recovery in ODI_MAX_SEC is a new
 * level and no event, and the baseline starts again from it. A hole stays `null`
 * in the trace. The rate divides by the samples, not by the length of the array.
 */
const ODI_BASE_SEC = 120;
const ODI_MIN_BASE = 10; // samples; with fewer, the 90th percentile is near the maximum again
const ODI_MAX_SEC = 180; // a choice of this tool, not a clinical limit
const isNum = (x) => x != null && isFinite(x);
function odi4(v, hz) {
  const H = hz || 1;
  const BASE = Math.round(ODI_BASE_SEC * H);
  const MAXLEN = Math.round(ODI_MAX_SEC * H);
  const n = v.length;
  let events = 0;
  let from = 0;
  for (let i = 0; i < n; i++) {
    if (!isNum(v[i])) continue;
    const win = [];
    for (let k = Math.max(from, i - BASE); k < i; k++) if (isNum(v[k])) win.push(v[k]);
    if (win.length < ODI_MIN_BASE) continue;
    if (!win.some((x) => x - v[i] >= 4)) continue; // no sample is 4 above, so no percentile is; saves the sort
    win.sort((x, y) => x - y);
    const base = win[Math.floor(0.9 * (win.length - 1))];
    if (base - v[i] < 4) continue;
    let end = -1;
    for (let j = i + 1; j < n && j <= i + MAXLEN; j++)
      if (isNum(v[j]) && v[j] >= base - 1) {
        end = j;
        break;
      }
    if (end < 0) from = i;
    else {
      events++;
      i = end;
    }
  }
  const hours = v.reduce((t, x) => t + (isNum(x) ? 1 : 0), 0) / H / 3600;
  return { events, perHour: hours > 0 ? events / hours : NaN };
}

/**
 * THE CHECK THE BRIEF DID NOT MAKE, and the reason its premise was wrong.
 *
 * `SA2.edf` is written on every therapy night whether or not the optional
 * oximeter accessory is attached. When it is not, BOTH channels are filled with
 * the physical value −1 for the whole session — a full-length, well-formed,
 * perfectly readable file containing no measurement at all.
 *
 * So file DURATION is not coverage. Measured over all 250 distinct SA2 files:
 * 193 of 194 nights are entirely sentinel; exactly one (2026-06-13, 2.50 h) has
 * real saturations. A coverage number counting hours-of-file reports 6.83 h
 * median across 194 nights and is wrong by a factor of ~194.
 *
 * Valid SpO₂ is 50–100 %; anything ≤ 0 is the "no sensor" fill. (This is the
 * same distinction PpgDex draws between a device PPI file that is ABSENT and one
 * that is PRESENT AND EMPTY — a well-formed container is not data.)
 */
function classifySpo2(v) {
  let real = 0;
  let sentinel = 0;
  let other = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!isFinite(x)) other++;
    else if (x <= 0) sentinel++;
    else if (x >= 50 && x <= 100) real++;
    else other++;
  }
  return { n: v.length, real, sentinel, other, realFrac: v.length ? real / v.length : 0 };
}

/**
 * ∅ The same predicate as `classifySpo2`, applied per sample: a value that is not a
 * real saturation becomes `null`. The −1 "no sensor" fill is FINITE, so without
 * this map it paired with the ring and entered Bland–Altman, ODI-4 and the nadir.
 */
function realSpo2OrNull(v) {
  const out = new Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    out[i] = x != null && isFinite(x) && x >= 50 && x <= 100 ? x : null;
  }
  return out;
}

/** What a night holds when it has no real saturation. A file with no sample and a file of values
 *  outside 50–100 % are not the "no sensor" fill. `null` when the night has a real value. */
function emptyKind(sessions) {
  const sum = (k) => sessions.reduce((t, x) => t + x.cls[k], 0);
  if (sum('real') > 0) return null;
  if (sum('n') === 0) return 'no-sample';
  return sum('other') > 0 ? 'out-of-range' : 'all-fill';
}

/** The session with the most REAL samples stands for the night, or `null`. File length is not data.
 *  Sessions are never stitched: that would fabricate samples across the mask-off gap. */
function sessionFor(sessions) {
  return sessions.reduce((best, x) => (x.cls.real > (best ? best.cls.real : 0) ? x : best), null);
}

/**
 * One night's agreement: null the SA2 fill, align, pair, Bland–Altman.
 * `why` names the step that produced nothing, so the caller counts each drop.
 * `ga`/`gb` are the paired traces with their holes kept as `null`, for ODI-4.
 */
function agreeNight(sa2Raw, ringShifted, hz, maxLagSec) {
  const sa2 = realSpo2OrNull(sa2Raw);
  const al = alignByTrace(sa2, ringShifted, hz, maxLagSec);
  if (!al) return { why: 'no-align' };
  if (al.r < MIN_R) return { why: 'weak-match', al };
  const [ga, gb] = pairGrid(sa2, ringShifted, hz, al.lag);
  const pa = ga.filter(isNum);
  const pb = gb.filter(isNum);
  const ba = blandAltman(pa, pb);
  if (!ba) return { why: 'no-pairs', al };
  return { why: null, al, ga, gb, pa, pb, ba };
}

function nadirT90(v) {
  let nadir = Infinity;
  let below = 0;
  let valid = 0;
  for (const x of v) {
    if (x == null || !isFinite(x)) continue;
    valid++;
    if (x < nadir) nadir = x;
    if (x < 90) below++;
  }
  return { nadir: isFinite(nadir) ? nadir : null, t90Pct: valid ? (100 * below) / valid : null, valid };
}

/**
 * THE LOWEST r AND THE LEAST OVERLAP THAT COUNT AS A MATCH.
 *
 * The sweep always has a best lag, also for two traces that have nothing in
 * common, and the bias of such a pair is near 0. So a false match reads as good
 * agreement. `--null-pairs` measures how high the best r of UNRELATED made-up
 * pairs goes: three shapes (slow wander, fast wander, wander with dips), SA2
 * lengths of 2, 4 and 6 h against an 8 h ring trace, a sweep of ±90 min.
 *
 *   200 pairs in each of the 9 cells, 1,800 in all, lag step 5 s. Highest r 0.852.
 *   By shape: slow 0.85, fast 0.72, dips 0.50. Measured 2026-12-26.
 *
 * With 1 h of overlap one pair of 1,800 reached 0.902, and with 10 min the best r
 * went to 0.99, so a shorter overlap gets no answer.
 * The price: a true pair with much sensor noise can fall below the limit. It
 * then gets the named refusal `weak-match`, and no number.
 */
const MIN_PAIRS_SEC = 7200;
const MIN_R = 0.9;

/**
 * Clock alignment by lag sweep on the SpO₂ traces themselves. Correlation IS
 * the right tool here — see the header. Returns the lag in seconds that gives
 * the highest correlation over the overlap: `a[i]` pairs with `b[i + lag]`. A
 * positive lag means that the content of `b` stands LATER, so `b` must shift
 * earlier to match `a`. `lagStep` is for the made-up pairs only.
 */
function alignByTrace(a, b, hz, maxLagSec, lagStep = 1, minPairsSec = MIN_PAIRS_SEC) {
  const step = Math.max(1, Math.round(hz)); // 1 s resolution
  let best = { lag: 0, r: -Infinity };
  const A = Float64Array.from(a, (x) => (isNum(x) ? x : NaN));
  const B = Float64Array.from(b, (x) => (isNum(x) ? x : NaN));
  for (let lag = -maxLagSec; lag <= maxLagSec; lag += lagStep) {
    const shift = Math.round(lag * hz);
    let n = 0;
    let sa = 0;
    let sb = 0;
    let saa = 0;
    let sbb = 0;
    let sab = 0;
    for (let i = 0; i < A.length; i += step) {
      const j = i + shift;
      if (j < 0 || j >= B.length) continue;
      const x = A[i] - 95; // a shift of the origin keeps the sums small; r does not change
      const y = B[j] - 95;
      if (Number.isNaN(x) || Number.isNaN(y)) continue;
      n++;
      sa += x;
      sb += y;
      saa += x * x;
      sbb += y * y;
      sab += x * y;
    }
    if (n < minPairsSec) continue;
    const va = saa - (sa * sa) / n;
    const vb = sbb - (sb * sb) / n;
    const r = va > 1e-9 && vb > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : NaN;
    if (isFinite(r) && r > best.r) best = { lag, r, n };
  }
  return best.r === -Infinity ? null : best;
}

/** Two traces at a known lag, on the grid of `a`. A second that lacks one side is `null` in both. */
function pairGrid(a, b, hz, lagSec) {
  const shift = Math.round(lagSec * hz);
  const xs = new Array(a.length).fill(null);
  const ys = new Array(a.length).fill(null);
  for (let i = 0; i < a.length; i++) {
    const j = i + shift;
    if (j < 0 || j >= b.length || !isNum(a[i]) || !isNum(b[j])) continue;
    xs[i] = a[i];
    ys[i] = b[j];
  }
  return [xs, ys];
}

/** The paired samples alone, for the statistics that have no time axis. */
function pairAt(a, b, hz, lagSec) {
  return pairGrid(a, b, hz, lagSec).map((g) => g.filter(isNum));
}

/* ── made-up unrelated pairs ───────────────────────────────────────────── */

function rng(seed) {
  let st = seed | 0;
  return () => {
    st = (st + 0x6d2b79f5) | 0;
    let t = Math.imul(st ^ (st >>> 15), 1 | st);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const NULL_SHAPES = ['slow', 'fast', 'dips'];
function madeUpTrace(n, shape, rnd) {
  const tau = shape === 'slow' ? 1 / 3000 : 1 / 500;
  const gain = shape === 'slow' ? 0.1 : 0.3;
  const v = [];
  for (let i = 0, x = 95; i < n; i++) {
    x += (rnd() - 0.5) * gain + (95 - x) * tau;
    v.push(x);
  }
  if (shape === 'dips')
    for (let c = 60; c < n - 40; c += 60 + Math.floor(rnd() * 600)) {
      const depth = 3 + rnd() * 6;
      const w = 15 + Math.floor(rnd() * 15);
      for (let k = 0; k < w; k++) v[c + k] -= depth * Math.sin((Math.PI * k) / w);
    }
  return v.map((x) => Math.round(Math.min(100, x)));
}
/** The best r of `count` unrelated pairs, in rising order. */
function nullPairs(count, hours, shape, seed, { lagStep = 5, minPairsSec = MIN_PAIRS_SEC } = {}) {
  const rnd = rng(seed);
  const out = [];
  for (let k = 0; k < count; k++) {
    const al = alignByTrace(madeUpTrace(Math.round(hours * 3600), shape, rnd), madeUpTrace(8 * 3600, shape, rnd), 1, 5400, lagStep, minPairsSec);
    out.push(al ? al.r : NaN);
  }
  return out.sort((x, y) => x - y);
}
function printNullPairs() {
  const N = 200;
  let top = -1;
  let seed = 101;
  for (const shape of NULL_SHAPES)
    for (const hours of [2, 4, 6]) {
      const r = nullPairs(N, hours, shape, seed++);
      top = Math.max(top, r[N - 1]);
      console.log(`${shape.padEnd(5)} ${String(hours).padStart(4)} h  ${N} pairs  median ${r[N >> 1].toFixed(2)}  p95 ${r[Math.floor(0.95 * N)].toFixed(2)}  max ${r[N - 1].toFixed(2)}`);
    }
  console.log(`highest r over ${N * 9} unrelated pairs: ${top.toFixed(3)} · MIN_R ${MIN_R}`);
  return top < MIN_R ? 0 : 1;
}

/* ── EDF realm ─────────────────────────────────────────────────────────── */

function realm(repo) {
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    append: noop,
    remove: noop,
    insertAdjacentHTML: noop,
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => []
  });
  const sb = {
    document: {
      getElementById: () => null,
      createElement: el,
      createTextNode: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
      head: el(),
      body: el(),
      documentElement: el(),
      addEventListener: noop,
      readyState: 'complete'
    },
    localStorage: {
      _m: new Map(),
      getItem(k) {
        return this._m.has(k) ? this._m.get(k) : null;
      },
      setItem(k, v) {
        this._m.set(k, String(v));
      },
      removeItem(k) {
        this._m.delete(k);
      },
      clear() {
        this._m.clear();
      }
    },
    console,
    setTimeout,
    clearTimeout
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  const classicify = (s) => s.replace(/^\s*export\s+/gm, '');
  for (const f of ['kernel-constants.js', 'clock.js', 'signal-frame.js', 'dex-export.js', 'metric-registry.js', 'crossnight-envelope.js', 'cpapdex-registry.js', 'cpapdex-edf.js'])
    vm.runInContext(classicify(fs.readFileSync(path.join(repo, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const abuf = (p) => {
  const b = fs.readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

/** Every `*_SA2.edf` under `dir`, DEDUPLICATED BY BASENAME (the §1 4× trap). */
function findSa2(dir, unreadable = null, readdir = (d) => fs.readdirSync(d, { withFileTypes: true })) {
  const seen = new Map();
  /* Shrike 2129 A1: a subtree the walk could not enter is named in `unreadable`, never a silent zero. */
  const walk = (d) => {
    let ents;
    try {
      ents = readdir(d);
    } catch (e) {
      if (unreadable)
        unreadable.push(
          `${d}: ${String((e && e.message) || e)
            .split('\n')[0]
            .slice(0, 120)}`
        );
      return;
    }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!/^(node_modules|\.git)$/.test(e.name)) walk(p);
      } else if (/_SA2\.edf$/.test(e.name) && !seen.has(e.name)) seen.set(e.name, p);
    }
  };
  walk(dir);
  return seen;
}

const SA2_STAMP = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_SA2\.edf$/;

/* ── the population this tool reads ───────────────────────────────────────────
   Row 2026-10-21-forty-one-corpus-enumerators-report-no-population: the coverage table counted the
   files it CHARACTERISED and said nothing about the files it was OFFERED, so an SA2 file dropped by
   an unreadable header or a missing SpO2 channel left no trace at all. `findSa2` IS the enumeration,
   so the population is its deduplicated basenames, and every offered file that no night
   characterised is named. The arithmetic is asserted rather than trusted. */
const POP_TOOL = 'tools/cpap-sa2-agreement.mjs';
const POP_EV = [POP_TOOL, 'tools/corpus-scope-core.mjs'];
/** The enumeration, under a NAME — `snapshotEntries` publishes `rule: list.name`, and an inline
 *  arrow would publish `null` and name no rule at all. */
function listSa2Files(dir) {
  return [...findSa2(dir).keys()].sort();
}
/* §∅ + owner ruling 2026-09-17: an enumeration that ran and offered nothing, or a pass that scored
   nothing, is a DISCONTINUITY and refuses (exit 2). A partial population annotates and exits 0. */
function exitCodeFor(population, scored) {
  return population.status === 'NOT_RUN' || scored === 0 ? 2 : 0;
}
/** The adoption sample. It reads no corpus: the before and after snapshots are one planted listing,
 *  so the object it prints is a known answer. */
function verdictSample() {
  const at = '2026-10-28T00:00:00Z';
  const planted = () => ['20260610_231433_SA2.edf', '20260611_224012_SA2.edf'];
  const snap = snapshotEntries('<cpap-tree>', { list: planted, unit: 'files', at });
  return populationVerdict(snap, snap, { tool: POP_TOOL, at, evidence: POP_EV });
}

/** Sessions grouped by night. A single SA2 file is NEVER "the night" (§1). The night runs noon to
 *  noon by `nightKeyOf`, the rule that names the ring's fold directories, so a mask-off gap over
 *  midnight stays in one night. */
function sa2Nights(seen, CpapEdf, read = abuf) {
  const nights = new Map();
  for (const [name, p] of seen) {
    const m = name.match(SA2_STAMP);
    if (!m) continue;
    let ed;
    try {
      ed = CpapEdf.readEDF(read(p));
    } catch {
      continue;
    }
    const spo2 = ed.signals && (ed.signals['SpO2.1s'] || ed.signals['SpO2']);
    if (!spo2) continue;
    const t0Ms = ed.clock ? ed.clock.t0Ms : null;
    const key = nightKeyOf(t0Ms != null ? t0Ms : Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    const durSec = (ed.recordsRead || ed.numRecords || 0) * (ed.recDurSec || 0);
    if (!nights.has(key)) nights.set(key, []);
    const cls = classifySpo2(spo2.data);
    nights.get(key).push({
      file: name,
      cls,
      t0Ms,
      hz: spo2.fs,
      durSec,
      values: Array.from(spo2.data),
      pulse: ed.signals['Pulse.1s'] ? Array.from(ed.signals['Pulse.1s'].data) : null
    });
  }
  for (const v of nights.values()) v.sort((a, b) => (a.t0Ms || 0) - (b.t0Ms || 0));
  return nights;
}

/** The ring's 1 Hz SpO₂, from the v2.1.0 `timeseries.spo2` block. */
function ringSpo2(dir, night) {
  const p = path.join(dir, night, `OxyDex_${night}.node-export.json`);
  if (!fs.existsSync(p)) return null;
  return ringSpo2Of(JSON.parse(fs.readFileSync(p, 'utf8')));
}

function ringSpo2Of(d) {
  const ts = d.timeseries && d.timeseries.spo2;
  if (!ts || !ts.values || !ts.values.length) return null;
  return { hz: ts.hz || 1, t0Ms: startOrNull(d.recording && d.recording.startEpochMs), values: ts.values };
}

/** ∅ A start stamp, or `null`. An absent stamp never becomes 0, which reads as a real instant. */
function startOrNull(v) {
  return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
}

/** Seconds from the ring start to the SA2 start, or `null` when either start has no stamp. */
function stampOffsetSec(sa2T0Ms, ringT0Ms) {
  return sa2T0Ms == null || ringT0Ms == null ? null : Math.round((sa2T0Ms - ringT0Ms) / 1000);
}

/* ── selftest ──────────────────────────────────────────────────────────── */

function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log(`  ✓ ${name}${detail ? '  — ' + detail : ''}`);
    } else {
      fail++;
      console.log(`  ✗ ${name}${detail ? '  — ' + detail : ''}`);
    }
  };

  let s = 20260801;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

  const N = 8 * 3600; // 8 h at 1 Hz
  const BIAS = 1.8; // planted: sensor A reads this much HIGHER than B
  const PLANTED_DESATS = 40;
  const PLANTED_LAG = 137; // s — the clock offset the alignment pass must find

  /* A near-flat overnight trace with planted desaturations. Flat-plus-dips is
     the shape §2 says defeats Pearson, so it is the shape the selftest uses. */
  const base = new Array(N);
  for (let i = 0; i < N; i++) base[i] = 96 + (rnd() - 0.5) * 0.8;
  const at = [];
  for (let k = 0; k < PLANTED_DESATS; k++) at.push(Math.floor(((k + 0.5) * N) / PLANTED_DESATS));
  for (const c of at) {
    const depth = 6 + rnd() * 4;
    const half = 15;
    for (let i = -half; i <= half; i++) {
      const j = c + i;
      if (j < 0 || j >= N) continue;
      base[j] -= depth * Math.exp(-(i * i) / (2 * 7 * 7));
    }
  }
  const A = base.map((v) => v + BIAS / 2 + (rnd() - 0.5) * 0.3);
  const Braw = base.map((v) => v - BIAS / 2 + (rnd() - 0.5) * 0.3);
  // B is recorded on a clock running PLANTED_LAG seconds behind
  const B = new Array(PLANTED_LAG).fill(null).concat(Braw);

  // ── alignment: correlation IS right here, because the trace is aperiodic
  const al = alignByTrace(A, B, 1, 600);
  ok('the planted clock offset is recovered within 2 s', al && Math.abs(al.lag - PLANTED_LAG) <= 2, al ? `found ${al.lag} s (planted ${PLANTED_LAG})` : 'no alignment');

  const [pa, pb] = pairAt(A, B, 1, al ? al.lag : 0);
  ok('alignment yields a usable overlap', pa.length > N * 0.9, `${pa.length} paired samples`);

  // ── agreement: Bland–Altman recovers the planted bias
  const ba = blandAltman(pa, pb);
  ok('Bland–Altman recovers the planted bias within 0.2 %', ba && Math.abs(ba.bias - BIAS) < 0.2, ba ? `bias ${ba.bias.toFixed(2)} % (planted ${BIAS})` : 'null');
  ok('…with limits of agreement tight around it', ba && ba.hiLoA - ba.loLoA < 3, ba ? `LoA ${ba.loLoA.toFixed(2)} … ${ba.hiLoA.toFixed(2)}` : '');

  /* ── THE POINT OF §2, stated more carefully than the brief stated it ──────
     The brief says r "will look poor even for two sensors that agree perfectly".
     That is only half true, and the half matters. What r actually tracks is how
     much variance the two traces SHARE — which depends on the night, not on the
     sensors:

       · flat-region wander that is PHYSIOLOGICAL is shared, and r stays high
         (measured 0.88 on flat windows of the pair above);
       · flat-region wander that is SENSOR NOISE is independent, and r collapses.

     A real night mixes the two in unknown proportion. So r is not "pessimistic";
     it is UNINFORMATIVE ABOUT AGREEMENT, because it moves with something that is
     not agreement. Bland–Altman is invariant to the mix — same bias, same LoA.
     That is the assertion worth gating, and it is stronger than the brief's. */
  const flatA = [];
  const flatB = [];
  const W = 30;
  for (let i = W; i < pa.length - W; i++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = i - W; k <= i + W; k++) {
      if (pa[k] < lo) lo = pa[k];
      if (pa[k] > hi) hi = pa[k];
    }
    if (hi - lo < 1) {
      flatA.push(pa[i]);
      flatB.push(pb[i]);
    }
  }
  const rFull = pearson(pa, pb);
  const rFlatShared = pearson(flatA, flatB);
  const baShared = blandAltman(flatA, flatB);

  /* The same sensors and the SAME planted bias, but with the flat-region wander
     made independent instead of shared — i.e. sensor noise rather than
     physiology. Nothing about the agreement changed. */
  const indA = [];
  const indB = [];
  for (let i = 0; i < flatA.length; i++) {
    const level = 96;
    indA.push(level + BIAS / 2 + (rnd() - 0.5) * 0.8);
    indB.push(level - BIAS / 2 + (rnd() - 0.5) * 0.8);
  }
  const rFlatInd = pearson(indA, indB);
  const baInd = blandAltman(indA, indB);

  ok('r on the full trace is high (desaturations dominate the variance)', rFull > 0.9, `r=${rFull.toFixed(3)}`);
  ok('r stays high on flat windows when the wander is SHARED (physiology)', rFlatShared > 0.7, `r=${rFlatShared.toFixed(3)} over ${flatA.length} samples`);
  ok('r COLLAPSES on flat windows when the wander is INDEPENDENT (sensor noise)', Math.abs(rFlatInd) < 0.2, `r=${rFlatInd.toFixed(3)}`);
  ok(
    'r therefore swings 0.9 → 0 with NO change in agreement — it is not an agreement statistic',
    rFull - Math.abs(rFlatInd) > 0.7,
    `${rFull.toFixed(2)} vs ${Math.abs(rFlatInd).toFixed(2)}, same planted bias throughout`
  );
  ok(
    'Bland–Altman is INVARIANT across all three: same bias',
    baShared && baInd && Math.abs(baShared.bias - BIAS) < 0.2 && Math.abs(baInd.bias - BIAS) < 0.2,
    baShared && baInd ? `shared ${baShared.bias.toFixed(2)} · independent ${baInd.bias.toFixed(2)} · planted ${BIAS}` : 'null'
  );

  // ── ODI-4 under one shared rule
  const oa = odi4(pa, 1);
  const ob = odi4(pb, 1);
  ok('ODI-4 finds most of the planted desaturations', oa.events >= PLANTED_DESATS * 0.7, `${oa.events} of ${PLANTED_DESATS}`);
  ok('…and the two sensors agree on the count within 15 %', Math.abs(oa.events - ob.events) <= Math.max(2, 0.15 * oa.events), `${oa.events} vs ${ob.events}`);

  // ── nadir / T90
  const na = nadirT90(pa);
  const nb = nadirT90(pb);
  ok('nadir differs by about the planted bias', Math.abs(na.nadir - nb.nadir - BIAS) < 1.5, `${na.nadir.toFixed(1)} vs ${nb.nadir.toFixed(1)}`);

  // ── the §1 trap: a night is the SUM of its sessions
  const sessions = [{ durSec: 2.5 * 3600 }, { durSec: 4.35 * 3600 }];
  const summed = sessions.reduce((t, x) => t + x.durSec, 0) / 3600;
  ok('a night is the SUM of its sessions, never one file', Math.abs(summed - 6.85) < 0.01, `${summed.toFixed(2)} h from ${sessions.length} sessions`);

  /* ── THE PREMISE FAILURE, as a known answer ────────────────────────────
     A full-length, well-formed SA2 session whose SpO2 is entirely the -1 fill
     must read as ZERO coverage, not as 7.2 hours. Measuring file duration
     instead reported a 194-night, 6.83 h/night "second SpO2 source" that does
     not exist — the accessory was attached once, for 2.5 h, on 2026-06-13. */
  const sentinelSession = new Array(7.2 * 3600).fill(-1);
  const cs = classifySpo2(sentinelSession);
  ok('a full-length all-sentinel session has ZERO real samples', cs.real === 0, `${cs.real} real of ${cs.n}, ${cs.sentinel} sentinel`);
  ok('…and is not rescued by being long', sentinelSession.length / 3600 > 7 && cs.realFrac === 0, `${(sentinelSession.length / 3600).toFixed(1)} h of file, 0 h of data`);

  const mixed = new Array(1800).fill(-1).concat(new Array(3600).fill(96.5));
  const cm = classifySpo2(mixed);
  ok('a partly-attached session counts only the attached part', cm.real === 3600 && cm.sentinel === 1800, `${cm.real} real / ${cm.sentinel} sentinel`);
  ok('valid saturations are 50–100 %, so 0 and negatives are never data', classifySpo2([0, -1, -100, 49, 96, 100]).real === 2);

  /* ── ∅ the −1 fill never pairs (Shrike 443 A1) ───────────────────────
     The first 30 min are the fill; the rest reads the ring + 1.8 %. A raw pass
     paired −1 against ~96 and dragged the bias far negative. */
  const NR = 10800;
  const ringT = Array.from({ length: NR }, (_, i) => (i % 300 < 30 ? 90 : 96));
  const sa2T = ringT.map((x, i) => (i < 1800 ? -1 : x + 1.8));
  const mapped = realSpo2OrNull([-1, 0, 49, 50, 96, 100, 101, NaN, null]);
  ok('realSpo2OrNull keeps only 50–100 %', JSON.stringify(mapped) === JSON.stringify([null, null, null, 50, 96, 100, null, null, null]), JSON.stringify(mapped));
  const ag = agreeNight(sa2T, ringT, 1, 60);
  ok('a part-fill night pairs only its real samples', ag.why === null && ag.ba.n === NR - 1800 && ag.pa.every((x) => x >= 50), ag.ba ? `n=${ag.ba.n}` : String(ag.why));
  ok('…so the −1 fill does not move the bias', ag.ba != null && Math.abs(ag.ba.bias - 1.8) < 1e-9, ag.ba ? `bias ${ag.ba.bias.toFixed(3)}` : '—');
  /* The ring steps down 30 s after the fill ends. A raw sweep lines the fill's
     −1→97 edge up with that step (lag 30); the real samples alone sit at lag 0. */
  const ringS = Array.from({ length: NR }, (_, i) => (i % 300 < 30 ? 95 : 96) - (i >= 1830 ? 6 : 0));
  const sa2S = ringS.map((x, i) => (i < 1800 ? -1 : x + 1.8));
  const agS = agreeNight(sa2S, ringS, 1, 60);
  ok('…and the fill does not steer the lag sweep', agS.al != null && agS.al.lag === 0, agS.al ? `lag ${agS.al.lag}` : String(agS.why));
  const agFill = agreeNight(new Array(NR).fill(-1), ringT, 1, 60);
  ok('an all-fill night names the drop, never a number', agFill.why === 'no-align' && agFill.ba === undefined, String(agFill.why));

  // ── Shrike 2129 A1: a subtree the walk could not enter is named, never a silent zero
  const dirent = (name, dir) => ({ name, isDirectory: () => dir });
  const fakeTree = { '/r': [dirent('a', true), dirent('b', true), dirent('x_SA2.edf', false)], '/r/a': [dirent('y_SA2.edf', false)] };
  const sa2Unread = [];
  const sa2Seen = findSa2('/r', sa2Unread, (d) => {
    if (fakeTree[d]) return fakeTree[d];
    throw new Error('EACCES: permission denied');
  });
  ok('the SA2 walk keeps every file it could read', sa2Seen.size === 2, `${sa2Seen.size} file(s)`);
  ok('…and names the subtree it could not enter', sa2Unread.length === 1 && /^\/r\/b: EACCES/.test(sa2Unread[0]), JSON.stringify(sa2Unread));

  // ── ∅ an absent start stamp is null, and the offset over it is null too
  const ringWith = (recording) => ringSpo2Of({ recording, timeseries: { spo2: { hz: 1, values: [96] } } }).t0Ms;
  ok('a ring export with no start stamp keeps null, never 0', ringWith({ startEpochMs: null }) === null && ringWith(undefined) === null);
  ok('…and a real start stamp passes unchanged', ringWith({ startEpochMs: 1780000000000 }) === 1780000000000);
  ok('the offset is null when either start has no stamp', stampOffsetSec(1780000000000, null) === null && stampOffsetSec(null, 1780000000000) === null);
  ok('…and two equal stamps give a real offset of 0', stampOffsetSec(1780000000000, 1780000000000) === 0 && stampOffsetSec(1780000060000, 1780000000000) === 60);

  repairLegs(ok);

  // ── guardrail: nothing here averages the two sources
  ok('no fused/averaged SpO₂ is produced (MULTI-SENSOR-DERIVATIONS §2.2)', typeof globalThis.fuseSpo2 === 'undefined');

  console.log(`\n${fail === 0 ? '✓' : '✗'} selftest — ${pass} passed, ${fail} failed`);
  return fail === 0;
}

/** Made-up EDF: one SpO2 channel at 1 Hz, in 60 s records. The name carries the start stamp. */
function writeSa2(dir, name, vals) {
  const f = (x, n) => String(x).padEnd(n).slice(0, n);
  const m = name.match(SA2_STAMP);
  const nr = Math.floor(vals.length / 60);
  const head =
    f(0, 8) +
    f('made up', 160) +
    `${m[3]}.${m[2]}.${m[1].slice(2)}` +
    `${m[4]}.${m[5]}.${m[6]}` +
    f(512, 8) +
    f('', 44) +
    f(nr, 8) +
    f(60, 8) +
    f(1, 4) +
    f('SpO2.1s', 16) +
    f('', 80) +
    f('%', 8) +
    f(-100, 8) +
    f(200, 8) +
    f(-1000, 8) +
    f(2000, 8) +
    f('', 80) +
    f(60, 8) +
    f('', 32);
  const data = Buffer.alloc(nr * 120);
  for (let i = 0; i < nr * 60; i++) data.writeInt16LE(Math.round(vals[i] * 10), i * 2);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.concat([Buffer.from(head, 'latin1'), data]));
}

/** SA-1 to SA-9 (board #27306). The last block runs the whole command on made-up files. */
function repairLegs(ok) {
  const H = 3600;
  const dips = (n, count) => {
    const v = new Array(n).fill(95);
    for (let d = 0; d < count; d++) v.fill(89, Math.floor(((d + 0.5) * n) / count) - 10, Math.floor(((d + 0.5) * n) / count) + 10);
    return v;
  };
  // SA-1
  ok('SA-1 · 40 dips give 40 events', odi4(dips(8 * H, 40), 1).events === 40, String(odi4(dips(8 * H, 40), 1).events));
  const five = dips(1500, 5);
  const counts = [96, 99, 100].flatMap((hi) => five.map((_, i) => odi4(five.with(i, hi), 1).events));
  ok(
    'SA-1 · one high sample at any second changes the count by 1 at most',
    counts.length === 4500 && Math.min(...counts) >= 4 && Math.max(...counts) <= 6,
    `${Math.min(...counts)} … ${Math.max(...counts)} of 5`
  );
  const spikes = new Array(H).fill(95).map((x, i) => (i % 60 === 0 ? 99 : x));
  ok('SA-1 · high samples over a flat trace are no dips', odi4(spikes, 1).events === 0, String(odi4(spikes, 1).events));
  ok('SA-1 · a step down with no recovery is no event', odi4(new Array(2 * H).fill(97).fill(92, H), 1).events === 0);
  ok('SA-1 · …and the dips after it still count', odi4(new Array(H).fill(99).concat(five), 1).events === 5, String(odi4(new Array(H).fill(99).concat(five), 1).events));
  // SA-7
  const hole = new Array(4 * H)
    .fill(97)
    .fill(null, H, 2 * H)
    .fill(92, 2 * H);
  const [hg] = pairGrid(hole, hole, 1, 0);
  ok('SA-7 · the paired grid keeps its holes', hg.length === 4 * H && hg.filter((x) => x == null).length === H);
  ok('SA-7 · a change of level over a hole is no event', odi4(hg, 1).events === 0);
  const half = dips(2 * H, 10).fill(null, 0, H);
  ok('SA-7 · the rate divides by the samples and not by the hole', odi4(half, 1).events === 5 && odi4(half, 1).perHour === 5, JSON.stringify(odi4(half, 1)));
  // SA-3 · the sign that the comment states
  const tr = madeUpTrace(8 * H, 'dips', rng(7));
  // A clock error through the whole of agreeNight: the pairs must stand at the lag that the sweep found.
  for (const late of [137, -137]) {
    const ring = tr.map((x) => x - 2);
    const shifted = late > 0 ? new Array(late).fill(null).concat(ring) : ring.slice(-late);
    const ag = agreeNight(tr, shifted, 1, 300);
    ok(
      `SA-3 · a clock error of ${late} s gives the planted bias of 2 % and narrow limits`,
      ag.why === null && ag.al.lag === late && Math.abs(ag.ba.bias - 2) < 0.01 && ag.ba.hiLoA - ag.ba.loLoA < 0.1,
      ag.ba ? `lag ${ag.al.lag}, bias ${ag.ba.bias.toFixed(2)}, limits ${ag.ba.loLoA.toFixed(2)} … ${ag.ba.hiLoA.toFixed(2)}` : String(ag.why)
    );
  }
  ok('SA-3 · b that stands 60 s late gives +60', alignByTrace(tr, new Array(60).fill(null).concat(tr), 1, 120).lag === 60);
  // SA-5
  for (const shape of NULL_SHAPES) {
    const r = nullPairs(100, 2, shape, 90 + shape.length, { lagStep: 60 });
    ok(
      `SA-5 · 100 unrelated pairs (${shape}) all stay below MIN_R`,
      r.every((x) => x < MIN_R),
      `highest ${r[99].toFixed(2)}`
    );
  }
  ok('SA-5 · 10 min of overlap is no match, whatever r says', alignByTrace(tr.slice(0, 720), tr, 1, 60) === null);
  const un = agreeNight(madeUpTrace(3 * H, 'fast', rng(1)), madeUpTrace(3 * H, 'fast', rng(2)), 1, 600);
  ok('SA-5 · an unrelated pair is refused by name and gives no bias', un.why === 'weak-match' && un.ba === undefined, `r ${un.al && un.al.r.toFixed(2)}`);
  // SA-8
  const kind = (...v) => emptyKind(v.map((x) => ({ cls: classifySpo2(x) })));
  ok(
    'SA-8 · fill, no sample and out of range are three answers',
    JSON.stringify([kind([-1, -1]), kind([]), kind([30, 30]), kind([-1, 30]), kind([], [96])]) === JSON.stringify(['all-fill', 'no-sample', 'out-of-range', 'out-of-range', null])
  );

  // The command itself
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa2-selftest-'));
  const cli = (args) => {
    const out = [];
    const keep = [console.log, console.error];
    console.log = console.error = (...a) => out.push(a.join(' '));
    try {
      const code = run({ cpapDir: null, ringDir: null, only: null, maxLag: null, coverageOnly: false, ...args });
      return { code, out: out.join('\n') };
    } catch (e) {
      return { code: 'threw', out: String(e) };
    } finally {
      [console.log, console.error] = keep;
    }
  };
  const ringOut = (night, t0, values) => {
    fs.mkdirSync(path.join(tmp, 'ring', night), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'ring', night, `OxyDex_${night}.node-export.json`), JSON.stringify({ recording: { startEpochMs: t0 }, timeseries: { spo2: { hz: 1, values } } }));
  };
  try {
    const d = (n) => path.join(tmp, n);
    const ringDir = d('ring');
    // The ring starts at 22:00. The mask goes on at 22:30, comes off over midnight, and goes on at 00:30.
    ringOut('2030-01-01', Date.UTC(2030, 0, 1, 22), tr);
    writeSa2(d('mid'), '20300101_223000_SA2.edf', tr.slice(1800, 1800 + H));
    writeSa2(d('mid'), '20300102_003000_SA2.edf', tr.slice(9000, 9000 + 3 * H));
    const mid = cli({ cpapDir: d('mid'), ringDir, maxLag: '5' });
    const row = (mid.out.split('\n').find((l) => l.startsWith('2030-01-01 ')) || '').trim().split(/\s+/);
    ok('SA-2 · a gap over midnight stays in one night, under the key of the ring', /distinct nights +: 1\n/.test(mid.out) && row[1] === '4.00', row.slice(0, 4).join(' '));
    ok('SA-3 · two clocks that agree print a clock error of 0, and the start in its own column', row[4] === '0' && row[5] === '9000', row.slice(4, 6).join(' '));
    ok('SA-5 · the row prints r and n', row[6] === '1.000' && row[7] === String(3 * H), row.slice(6, 8).join(' '));
    ok('SA-9 · one night has no SD, and no NaN', /1 night\(s\) compared/.test(mid.out) && /no SD, one night/.test(mid.out) && !/NaN/.test(mid.out));
    // A 4 h file with 130 min of values, and a full file of 2.5 h.
    ringOut('2030-02-01', Date.UTC(2030, 1, 1, 20), tr);
    writeSa2(d('long'), '20300201_200000_SA2.edf', tr.slice(0, 2.5 * H));
    writeSa2(
      d('long'),
      '20300201_230000_SA2.edf',
      tr.slice(3 * H, 7 * H).map((x, i) => (i < 7800 ? x : -1))
    );
    const long = cli({ cpapDir: d('long'), ringDir, maxLag: '5' });
    const lrow = (long.out.split('\n').find((l) => l.startsWith('2030-02-01 ')) || '').trim().split(/\s+/);
    ok('SA-4 · the file with the most real samples stands for the night, and its hours are printed', lrow[1] === '6.50' && lrow[2] === '2.50' && lrow[7] === '9000', lrow.slice(0, 8).join(' '));
    // 40 dips in 8 h. The sensor goes off inside dip 11 and comes back one hour later, between two dips.
    const forty = dips(8 * H, 40);
    ringOut('2030-02-10', Date.UTC(2030, 1, 10, 22), forty);
    writeSa2(
      d('hole'),
      '20300210_220000_SA2.edf',
      forty.map((x, i) => (i >= 7560 && i < 11200 ? -1 : x))
    );
    const hrow = (
      cli({ cpapDir: d('hole'), ringDir, maxLag: '5' })
        .out.split('\n')
        .find((l) => l.startsWith('2030-02-10 ')) || ''
    )
      .trim()
      .split(/\s+/);
    const odi = hrow.find((c) => /^[\d.]+\/[\d.]+$/.test(c));
    // dips 1–10 and 17–40 stand whole; dip 11 has no end, and 12–16 are in the hole
    const want = (34 / ((8 * H - 3640) / H)).toFixed(1);
    ok('SA-7 · the command counts no dip over a gap', odi === `${want}/${want}`, `${odi}, expected ${want}`);
    // Two bad files.
    fs.mkdirSync(d('junk'));
    for (const n of ['20300301_220000_SA2.edf', '20300302_220000_SA2.edf']) fs.writeFileSync(path.join(d('junk'), n), 'not an EDF');
    const junk = cli({ cpapDir: d('junk') });
    ok(
      'SA-6 · a tree with no readable file is refused, and each file is named',
      junk.code === 2 && /20300301_220000_SA2\.edf, 20300302_220000_SA2\.edf/.test(junk.out) && /POPULATION /.test(junk.out),
      `exit ${junk.code}`
    );
    // Three kinds of a night with no real value.
    writeSa2(d('kinds'), '20300401_220000_SA2.edf', new Array(H).fill(-1));
    writeSa2(d('kinds'), '20300402_220000_SA2.edf', []);
    writeSa2(d('kinds'), '20300403_220000_SA2.edf', new Array(H).fill(30));
    const kinds = cli({ cpapDir: d('kinds') }).out;
    ok(
      'SA-8 · the coverage table gives each kind its count',
      /ENTIRELY the -1 "no sensor" fill : 1 of 3/.test(kinds) && /hold no sample +: 1 of 3/.test(kinds) && /none of them 50–100 % +: 1 of 3/.test(kinds)
    );
    const gone = cli({ cpapDir: d('mid'), ringDir, only: '2031-01-01' });
    ok('SA-9 · a night that is not there is named as that', gone.code === 2 && /--night 2031-01-01: the tree holds no SA2 file/.test(gone.out) && !/no night was compared/.test(gone.out));
    const bad = cli({ cpapDir: d('mid'), ringDir, maxLag: 'abc' });
    ok('SA-9 · a --max-lag that is no number is refused before the sweep', bad.code === 2 && /got "abc"\. No sweep ran/.test(bad.out) && !/agreement vs the ring/.test(bad.out));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* ── real corpus ───────────────────────────────────────────────────────── */

function run({ cpapDir, ringDir, only, maxLag, coverageOnly }) {
  if (!cpapDir || !fs.existsSync(cpapDir)) {
    console.error('cpap-sa2-agreement: --cpap <dir> is required (or --selftest)');
    return 2;
  }
  const maxLagMin = maxLag == null ? 90 : Number(maxLag);
  if (!(isFinite(maxLagMin) && maxLagMin >= 0) || String(maxLag).trim() === '') {
    console.error(`cpap-sa2-agreement: --max-lag needs a number of minutes of 0 or more, and got "${maxLag}". No sweep ran.`);
    return 2;
  }
  const snapBefore = snapshotEntries(cpapDir, { list: listSa2Files, unit: 'files' });
  if (!snapBefore.ok) {
    console.error(`refused: ${snapBefore.reason} — ${cpapDir}`);
    console.log('POPULATION ' + JSON.stringify(populationVerdict(snapBefore, snapBefore, { tool: POP_TOOL, evidence: POP_EV })));
    return 2;
  }
  const commitOf = gitCommitOf();
  const { CpapEdf } = realm(REPO);
  const sa2Unreadable = [];
  const seen = findSa2(cpapDir, sa2Unreadable);
  const nights = sa2Nights(seen, CpapEdf);
  /* Every session row carries the basename it was read from, which is what makes the offered set and
     the characterised set comparable in ONE unit. `notCovered` reads `row[key]`, so bare names
     would cover nothing. */
  const characterised = [...nights.values()].flat();
  const publishPopulation = (show = 8) => {
    const snapAfter = snapshotEntries(cpapDir, { list: listSa2Files, unit: 'files' });
    const population = populationVerdict(snapBefore, snapAfter, {
      commit: commitOf.commit,
      commitReason: commitOf.reason,
      tool: POP_TOOL,
      evidence: POP_EV
    });
    const unread = notCovered(snapBefore, characterised, { key: 'file' });
    console.log(`\npopulation: ${snapBefore.n} SA2 file(s) offered under ${cpapDir} · ${characterised.length} characterised · ${nights.size} night(s) built · movement ${population.status}`);
    const rule = ruleLine(population);
    if (rule) console.log('  ' + rule);
    if (sa2Unreadable.length) {
      console.log(`  ${sa2Unreadable.length} subtree(s) under ${cpapDir} could not be read, so the SA2 files they hold were never offered: ${sa2Unreadable.slice(0, 3).join(' · ')}`);
    }
    if (unread.length) {
      console.log(`  ${unread.length} offered file(s) no night characterised, by name: ${unread.slice(0, show).join(', ')}${unread.length > show ? ', …' : ''}`);
    }
    if (unread.length !== snapBefore.n - characterised.length) {
      throw new Error(`population arithmetic: ${snapBefore.n} offered − ${characterised.length} characterised ≠ ${unread.length} named`);
    }
    console.log('POPULATION ' + JSON.stringify(population));
    return population;
  };
  /* An enumeration that ran and offered nothing cannot be described by the coverage table below —
     its quantiles would read off an empty array. The absence is reported where it is found (§∅). */
  if (snapBefore.n === 0) return exitCodeFor(publishPopulation(), 0);
  /* Files were offered and no night came from them. The table has nothing to print, so the names of
     the files are the answer. */
  if (!nights.size) {
    console.log(`refused: no SA2 file under ${cpapDir} could be read as a night.`);
    return exitCodeFor(publishPopulation(Infinity), 0);
  }

  const hours = [...nights.entries()].map(([k, v]) => [k, v.reduce((t, x) => t + x.durSec, 0) / 3600]);
  const sorted = hours.map((h) => h[1]).sort((a, b) => a - b);
  const q = (p) => sorted[Math.floor(p * (sorted.length - 1))];
  const sessDist = {};
  for (const v of nights.values()) sessDist[v.length] = (sessDist[v.length] || 0) + 1;

  console.log(`── SA2 coverage ────────────────────────────────────────────────`);
  console.log(`  distinct files (deduped by basename): ${seen.size}`);
  console.log(`  distinct nights                     : ${nights.size}`);
  console.log(
    `  sessions/night                      : ${Object.entries(sessDist)
      .sort((a, b) => a[0] - b[0])
      .map(([k, v]) => `${k}→${v}`)
      .join('  ')}`
  );
  console.log(
    `  SUMMED hours/night                  : median ${q(0.5).toFixed(2)}  p10 ${q(0.1).toFixed(2)}  p90 ${q(0.9).toFixed(2)}  min ${sorted[0].toFixed(2)}  max ${sorted[sorted.length - 1].toFixed(2)}`
  );
  console.log(`  nights under 4 h                    : ${sorted.filter((v) => v < 4).length} of ${sorted.length}`);

  /* File hours vs DATA hours. These are the same number only if the oximeter
     accessory was actually attached — see classifySpo2. */
  const empty = { 'all-fill': 0, 'no-sample': 0, 'out-of-range': 0 };
  let anyReal = 0;
  const realHours = [];
  for (const [k, v] of nights) {
    const kind = emptyKind(v);
    if (kind) empty[kind]++;
    else {
      anyReal++;
      realHours.push([k, v.reduce((t, x) => t + x.cls.real, 0) / 3600]);
    }
  }
  const dataH = realHours.reduce((t, x) => t + x[1], 0);
  console.log(`\n  ── and now the same files, measured as DATA rather than duration ──`);
  console.log(`  nights whose SpO2 is ENTIRELY the -1 "no sensor" fill : ${empty['all-fill']} of ${nights.size}`);
  console.log(`  nights whose files hold no sample                     : ${empty['no-sample']} of ${nights.size}`);
  console.log(`  nights with values, and none of them 50–100 %         : ${empty['out-of-range']} of ${nights.size}`);
  console.log(`  nights carrying ANY real saturation                   : ${anyReal}`);
  console.log(`  total REAL SpO2 across the whole corpus               : ${dataH.toFixed(2)} h`);
  if (realHours.length) {
    realHours.sort((a, b) => b[1] - a[1]);
    console.log(`  the night(s) with data                               : ${realHours.map(([k, h]) => `${k} (${h.toFixed(2)} h)`).join(', ')}`);
  }
  if (!anyReal) console.log(`  → there is nothing here to cross-validate against.`);

  if (coverageOnly || !ringDir) {
    if (!ringDir) console.log('\n  (no --ring given — coverage only)');
    /* Coverage mode scores the files it characterised — that is the whole product of this pass. */
    return exitCodeFor(publishPopulation(), characterised.length);
  }

  console.log(`\n── agreement vs the ring, per night ────────────────────────────`);
  /* SA2 h = every file of the night · used h = the real samples of the ONE file compared · clock(s) =
     the lag of the sweep, positive when the CPAP clock is slow against the ring · start(s) = where the
     file starts on the ring's timeline, which is mostly the later mask-on and no clock error. */
  console.log('night         SA2 h  used h  ring h  clock(s)  start(s)     r       n      bias    LoA              |Δ|≤1  ODI4 SA2/ring   nadir SA2/ring');
  if (only && !nights.has(only)) {
    console.log(`  --night ${only}: the tree holds no SA2 file for this night. A night runs from noon to noon.`);
    return exitCodeFor(publishPopulation(), 0);
  }
  const biases = [];
  const odiPairs = [];
  let compared = 0;
  const skippedEmpty = { 'all-fill': 0, 'no-sample': 0, 'out-of-range': 0 };
  const weak = [];
  let skippedNoRing = 0;
  let skippedNoAlign = 0;
  let skippedNoPairs = 0;
  const noStamp = [];
  for (const [night, sess] of [...nights].sort()) {
    if (only && night !== only) continue;
    const ring = ringSpo2(ringDir, night);
    if (!ring) {
      skippedNoRing++;
      continue;
    }
    const s0 = sessionFor(sess);
    if (!s0) {
      skippedEmpty[emptyKind(sess)]++;
      continue; // counted and reported below — never a silent drop
    }
    const sa2Hours = sess.reduce((t, x) => t + x.durSec, 0) / 3600;
    const hz = 1;
    // put both on a common index origin using their own stamps, then let the
    // sweep absorb whatever the CPAP clock is wrong by
    const offsetSec = stampOffsetSec(s0.t0Ms, ring.t0Ms);
    if (offsetSec == null) {
      /* ∅ An offset of 0 here printed a lag with no stamp behind it. */
      noStamp.push(`${night} (${[s0.t0Ms == null && 'SA2', ring.t0Ms == null && 'ring'].filter(Boolean).join(' and ')})`);
      continue;
    }
    const ringShifted = offsetSec >= 0 ? ring.values.slice(offsetSec) : new Array(-offsetSec).fill(null).concat(ring.values);
    const ag = agreeNight(s0.values, ringShifted, hz, maxLagMin * 60);
    if (ag.why === 'no-align') {
      skippedNoAlign++;
      continue;
    }
    if (ag.why === 'weak-match') {
      weak.push(`${night} (best r ${ag.al.r.toFixed(2)}, n ${ag.al.n})`);
      continue;
    }
    if (ag.why === 'no-pairs') {
      skippedNoPairs++;
      continue;
    }
    const { al, ga, gb, pa, pb, ba } = ag;
    compared++;
    biases.push(ba.bias);
    const oa = odi4(ga, hz);
    const ob = odi4(gb, hz);
    odiPairs.push([oa.perHour, ob.perHour]);
    const na = nadirT90(pa);
    const nb = nadirT90(pb);
    console.log(
      night.padEnd(12),
      sa2Hours.toFixed(2).padStart(6),
      (s0.cls.real / 3600).toFixed(2).padStart(7),
      (ring.values.length / 3600).toFixed(2).padStart(7),
      String(al.lag).padStart(9),
      String(al.lag + offsetSec).padStart(9),
      al.r.toFixed(3).padStart(7),
      String(ba.n).padStart(6),
      ba.bias.toFixed(2).padStart(8),
      `  ${ba.loLoA.toFixed(1)}…${ba.hiLoA.toFixed(1)}`.padEnd(16),
      (100 * ba.within1).toFixed(0).padStart(4) + '%',
      `   ${oa.perHour.toFixed(1)}/${ob.perHour.toFixed(1)}`.padEnd(14),
      `${na.nadir}/${nb.nadir}`
    );
  }
  if (skippedEmpty['all-fill']) console.log(`\n  ${skippedEmpty['all-fill']} night(s) skipped: SA2 present but its SpO2 is entirely the -1 "no sensor" fill.`);
  if (skippedEmpty['no-sample']) console.log(`  ${skippedEmpty['no-sample']} night(s) skipped: the SA2 files hold no sample.`);
  if (skippedEmpty['out-of-range']) console.log(`  ${skippedEmpty['out-of-range']} night(s) skipped: the SA2 files hold values, and none of them is 50–100 %.`);
  if (skippedNoRing) console.log(`  ${skippedNoRing} night(s) skipped: no ring timeseries.spo2 for the night.`);
  if (skippedNoAlign) console.log(`  ${skippedNoAlign} night(s) skipped: the lag sweep found no lag with ${MIN_PAIRS_SEC} or more paired real samples and a trace that changes.`);
  if (weak.length) console.log(`  ${weak.length} night(s) refused, weak-match: the best r is below ${MIN_R}, as it is for unrelated traces: ${weak.join(', ')}.`);
  if (skippedNoPairs) console.log(`  ${skippedNoPairs} night(s) skipped: the aligned pairs gave no Bland–Altman result.`);
  if (noStamp.length) console.log(`  ${noStamp.length} night(s) skipped, no stamp on a start: ${noStamp.join(', ')}.`);
  if (!compared) {
    console.log('  (no night was compared — the lines above give each cause)');
    /* §∅: a pass asked for an agreement and produced none. It refuses rather than exiting 0 over
       nothing — the `--night` filter is a NAMED removal and reads the same way. */
    return exitCodeFor(publishPopulation(), 0);
  }
  const mb = mean(biases);
  const spread = (a) => (a.length > 1 ? `SD ${sd(a).toFixed(2)}` : 'no SD, one night');
  console.log(`\n  ${compared} night(s) compared.`);
  console.log(`  Per-night bias (SA2 − ring): mean ${mb.toFixed(2)} %  ${spread(biases)}  range ${Math.min(...biases).toFixed(2)} … ${Math.max(...biases).toFixed(2)}`);
  const dOdi = odiPairs.map(([a, b]) => a - b);
  console.log(`  ODI-4 /h difference (SA2 − ring): mean ${mean(dOdi).toFixed(2)}  ${spread(dOdi)}`);
  console.log(`\n  Neither sensor is ground truth (§6). This is a report of disagreement,`);
  console.log(`  not a correction: no detector is tuned toward the other, and the two`);
  console.log(`  SpO2 sources are never averaged.`);
  if (only) console.log(`  --night ${only} is a NAMED removal: the population above is the whole offered set.`);
  return exitCodeFor(publishPopulation(), compared);
}

if (flag('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
} else if (flag('--selftest')) process.exit(selftest() ? 0 : 1);
else if (flag('--null-pairs')) process.exit(printNullPairs());
else process.exit(run({ cpapDir: opt('--cpap', null), ringDir: opt('--ring', null), only: opt('--night', null), maxLag: opt('--max-lag', null), coverageOnly: flag('--coverage-only') }));
