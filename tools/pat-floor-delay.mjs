#!/usr/bin/env node
/*
 * tools/pat-floor-delay.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * RADIO-DELAY-FLOOR §5d: the delay from the R peak to the PPG foot, with each stream on the host clock
 * through its own radio delay floor.
 *
 * THE QUESTION. Two Polar devices carry two counters, and the difference of the counters moves by
 * seconds between nights. The radio sidecar maps each counter onto one host clock, because the
 * shortest delay from a sample to its arrival hardly moves. If that map is right, the R-to-foot delay
 * of one sleeper reads nearly the same on each night. If it is wrong, the delay moves with the error.
 *
 * WHY `pat-floor-offset --beats` COULD NOT ANSWER IT. Its floor offset is a difference of two device
 * counters. The beat offset of `pat-host-offset` starts each stream at its first HOST stamp, so the
 * counters cancel out of it. The two numbers live in two frames and have no reason to agree.
 *
 * THE UNIT is one pair of connections, one H10 and one Verity, that overlap for 30 min or more.
 *
 * THE ESTIMATOR. Pair each R peak with the foot that stands `k` beats on, for k from -6 to +6, and
 * take the spread (MAD) of foot minus R. The right k follows each beat, so its spread is small. The
 * next best k must show 1.3 times that spread. If not, the unit leaves the count by name. The delay
 * is never used to choose k, so an impossible delay stays visible.
 *
 * THE CONTROL is the axis in use today: each stream starts at the host stamp of its first row. Both
 * axes take the same rate, so only the LEVEL differs.
 *
 * THE CRITERIA were on the fleet board (work thread 7, entry 17380) before the run:
 *   1 · the median absolute difference between all pairs of units is 90 ms or less, over 4 units or more;
 *   2 · the floor axis has the smaller MAD between units, and the 95 % bootstrap interval excludes 0.
 *
 * WHAT IT DOES NOT SAY. The floor holds the shortest delay of each device, which is not zero. The
 * difference of the two floors is a constant inside every delay here. So a CHANGE between nights is a
 * reading, and the absolute level carries an offset that nobody has measured.
 *
 * PRIVACY. The default print holds pooled figures only. `--json` adds one row per unit, and those rows
 * are per-night values that stay off the public repo. No device name and no file name is printed.
 *
 * USAGE
 *   node tools/pat-floor-delay.mjs --dir uploads/vigil-archive/captures
 *   node tools/pat-floor-delay.mjs --dir <captures> --night 2026-01-01 --json
 *   node tools/pat-floor-delay.mjs --units <units.jsonl>      # judge saved units, read no capture
 *   node tools/pat-floor-delay.mjs --selftest
 *   node tools/pat-floor-delay.mjs --verdict-sample
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { nightReport } from './pat-floor-offset.mjs';
import { cellMs, ecgBeats, loadDsps, ppgFeet, runsOf } from './pat-host-offset.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pat-floor-delay.mjs';
/* The device counter's epoch (2000-01-01T00:00:00Z) in ms. */
const EPOCH2000_MS = 946684800000;
const MIN_OVERLAP_MS = 30 * 60e3;
const SHIFTS = 6;
const MARGIN_MIN = 1.3;
const MIN_BEATS = 500;
/* Six beats of a slow heart fit inside this, and a pair of streams an hour apart does not. */
const FAR_MS = 15000;
/* The pre-stated criteria. */
const SPREAD_MAX_MS = 90;
const MIN_UNITS = 4;
const BOOT_N = 4000;
/* A capture under this size holds a few minutes, so it cannot give a unit. */
const MIN_FILE_B = 3e6;

const median = (a) => {
  if (!a.length) return null;
  const s = Float64Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mad = (a) => {
  const m = median(a);
  return m === null ? null : median(Array.from(a, (x) => Math.abs(x - m)));
};

/* ── ONE PAIR OF BEAT TRAINS ─────────────────────────────────────────────────────────────────────
   Both trains are ascending ms on one axis. The answer is the delay at the beat shift whose spread is
   smallest, or a named refusal. */
export function beatDelay(r, f) {
  const first = new Int32Array(r.length);
  for (let i = 0, j = 0; i < r.length; i++) {
    while (j < f.length && f[j] < r[i]) j++;
    first[i] = j;
  }
  const scan = [];
  for (let k = -SHIFTS; k <= SHIFTS; k++) {
    const d = [];
    for (let i = 0; i < r.length; i++) {
      const at = first[i] + k;
      if (at < 0 || at >= f.length) continue;
      const v = f[at] - r[i];
      if (Math.abs(v) < FAR_MS) d.push(v);
    }
    if (d.length >= MIN_BEATS) scan.push({ shift: k, delayMs: median(d), madMs: mad(d), n: d.length });
  }
  if (scan.length < 2) return { ok: false, reason: 'the two beat trains do not overlap on this axis' };
  scan.sort((a, b) => a.madMs - b.madMs);
  const margin = scan[1].madMs / scan[0].madMs;
  if (!(margin >= MARGIN_MIN)) return { ok: false, reason: 'no beat shift stands clear of the next one' };
  return { ok: true, reason: null, ...scan[0], margin };
}

/* ── THE AXIS ────────────────────────────────────────────────────────────────────────────────────
   A floor line gives the delay at a HOST second, and a beat carries a DEVICE time. Three steps settle
   the pair, because the line moves by parts in 1e5. */
export function onFloor(line, devMs) {
  let host = devMs + EPOCH2000_MS;
  for (let i = 0; i < 3; i++) host = devMs + EPOCH2000_MS + line.at(host / 1000);
  return host;
}
/* The same rate, with the level taken from the host stamp of the first row. */
export const onFirstStamp = (line, devMs, dev0, t0Ms) => t0Ms + onFloor(line, devMs) - onFloor(line, dev0);

/* ── THE JUDGE ───────────────────────────────────────────────────────────────────────────────────
   `units` is [{ floor, first }], each a `beatDelay` answer. */
export function judgeUnits(units, { refused = 0, evidence = [TOOL], at = undefined } = {}) {
  const good = units.filter((u) => u.floor && u.floor.ok);
  const both = good.filter((u) => u.first && u.first.ok);
  const d = good.map((u) => u.floor.delayMs);
  const pairs = [];
  for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) pairs.push(Math.abs(d[i] - d[j]));
  const spread = median(pairs);
  const boot = both.length >= MIN_UNITS ? bootstrapMadGain(both) : null;
  const excluded = units.length - good.length + refused;
  let status, reason;
  if (!good.length) {
    status = 'NOT_RUN';
    reason = 'no unit gave a delay, so nothing was examined';
  } else if (good.length < MIN_UNITS || !boot) {
    status = 'UNDERPOWERED';
    reason = `${good.length} unit(s), ${both.length} of them with both axes, against a floor of ${MIN_UNITS}`;
  } else if (spread > SPREAD_MAX_MS) {
    status = 'FAIL';
    reason = `the delay moves by ${spread.toFixed(1)} ms between units, over the ${SPREAD_MAX_MS} ms limit`;
  } else if (!(boot.loMs > 0)) {
    status = 'FAIL';
    reason = `the floor axis is not steadier than the first stamp: the gain reads ${boot.gainMs.toFixed(1)} ms with a lower bound of ${boot.loMs.toFixed(1)} ms`;
  } else {
    status = 'PASS';
    reason = null;
  }
  return makeVerdict({
    gate: 'pat-floor-delay',
    status,
    population: { checked: good.length, eligible: good.length + excluded, excluded },
    criterion: { name: 'between_unit_delay_median_abs_difference', threshold: SPREAD_MAX_MS, unit: 'ms', direction: 'lte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            units: good.length,
            medianAbsDifferenceMs: spread,
            delayMedianMs: median(d),
            delayMadMs: mad(d),
            withinUnitMadMs: median(good.map((u) => u.floor.madMs)),
            control: { units: both.length, floorMadMs: mad(both.map((u) => u.floor.delayMs)), firstStampMadMs: mad(both.map((u) => u.first.delayMs)), gain: boot }
          },
    evidence,
    reason,
    tool: TOOL,
    ...(at ? { at } : {})
  });
}

/* How much the floor axis narrows the spread, resampled over UNITS. The seed is fixed, so one set of
   units always gives one interval. */
export function bootstrapMadGain(units, n = BOOT_N) {
  const gain = (s) => mad(s.map((u) => u.first.delayMs)) - mad(s.map((u) => u.floor.delayMs));
  let a = 0x9e3779b9;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [];
  for (let b = 0; b < n; b++) out.push(gain(units.map(() => units[Math.floor(rnd() * units.length)])));
  out.sort((x, y) => x - y);
  return { gainMs: gain(units), loMs: out[Math.floor(0.025 * n)], hiMs: out[Math.ceil(0.975 * n) - 1], resamples: n };
}

/* ── THE CAPTURE ─────────────────────────────────────────────────────────────────────────────────
   The device counter of each row, in ms. A blank cell is NaN and never zero. */
export function deviceColumn(txt) {
  const nl = txt.indexOf('\n');
  const ci = txt.slice(0, nl).trim().split(';').indexOf('sensor timestamp [ns]');
  if (ci < 0) return null;
  const out = [];
  for (let i = nl + 1; i < txt.length; ) {
    let e = txt.indexOf('\n', i);
    if (e < 0) e = txt.length;
    if (txt.slice(i, e).trim()) {
      let a = i;
      for (let c = 0; c < ci && a > 0; c++) a = txt.indexOf(';', a) + 1;
      let b = txt.indexOf(';', a);
      if (b < 0 || b > e) b = e;
      const ns = a > 0 && a <= e ? cellMs(txt.slice(a, b)) : null;
      out.push(ns === null ? NaN : ns / 1e6);
    }
    i = e + 1;
  }
  return Float64Array.from(out);
}

/* A beat falls between two samples, so its device time is interpolated between their stamps. */
export function deviceTimes(idx, dev) {
  const out = [];
  for (const x of idx) {
    const i = Math.floor(x);
    const v = i + 1 < dev.length ? dev[i] + (x - i) * (dev[i + 1] - dev[i]) : dev[i];
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

function loadStream(path, role) {
  const txt = readFileSync(path, 'utf8');
  const dev = deviceColumn(txt);
  if (!dev || !dev.length) return { ok: false, reason: 'no device counter column' };
  const rec = role === 'ecg' ? ecgBeats(txt, runsOf(path, 'ecg')) : ppgFeet(txt, runsOf(path, 'ppg'));
  /* The beat index counts parsed samples and the stamp counts rows. A parser that dropped a row
     breaks the pair, and every later beat would carry the stamp of another sample. */
  if (rec.n !== dev.length) return { ok: false, reason: `the parser kept ${rec.n} samples of ${dev.length} rows` };
  if (!Number.isFinite(dev[0])) return { ok: false, reason: 'the first row carries no device counter' };
  return { ok: true, t0Ms: rec.t0Ms, dev0: dev[0], beats: deviceTimes(rec.idx, dev) };
}

const nextDay = (night) => new Date(Date.UTC(+night.slice(0, 4), +night.slice(5, 7) - 1, +night.slice(8, 10) + 1)).toISOString().slice(0, 10);

export function nightUnits(base, night) {
  const dir = join(base, night);
  const pick = (re) =>
    readdirSync(dir)
      .filter((f) => re.test(f) && statSync(join(dir, f)).size > MIN_FILE_B)
      .map((f) => join(dir, f));
  const paths = { ecg: pick(/Polar_H10.*_ECG\.txt$/), ppg: pick(/Polar_Verity.*_PPG\.txt$/) };
  if (!paths.ecg.length || !paths.ppg.length) return { units: [], refused: ['no pair of ECG and PPG captures'] };
  const rep = nightReport([dir, join(base, nextDay(night))].filter((d) => existsSync(d)));
  const lines = rep.lines.filter((l) => l.ok);
  if (!lines.some((l) => l.role === 'ecg') || !lines.some((l) => l.role === 'ppg')) return { units: [], refused: ['no floor line for both devices'] };
  const refused = [];
  const load = (role) =>
    paths[role].flatMap((p) => {
      const s = loadStream(p, role);
      if (s.ok) return [s];
      refused.push(`${role}: ${s.reason}`);
      return [];
    });
  const E = load('ecg'),
    P = load('ppg');
  const units = [];
  for (const e of lines.filter((l) => l.role === 'ecg'))
    for (const p of lines.filter((l) => l.role === 'ppg')) {
      const lo = Math.max(e.t0S, p.t0S) * 1000,
        hi = Math.min(e.t1S, p.t1S) * 1000;
      if (hi - lo < MIN_OVERLAP_MS) continue;
      const inside = (line, s) => s.beats.map((d) => [onFloor(line, d), d]).filter((x) => x[0] >= lo && x[0] < hi);
      for (const es of E)
        for (const ps of P) {
          const r = inside(e, es),
            f = inside(p, ps);
          if (r.length < MIN_BEATS || f.length < MIN_BEATS) continue;
          const first = (line, s, b) => b.map((x) => onFirstStamp(line, x[1], s.dev0, s.t0Ms));
          units.push({
            night,
            overlapH: (hi - lo) / 3600e3,
            counterMs: p.at(lo / 1000) - e.at(lo / 1000),
            floor: beatDelay(
              r.map((x) => x[0]),
              f.map((x) => x[0])
            ),
            first: beatDelay(first(e, es, r), first(p, ps, f))
          });
        }
    }
  return { units, refused: units.length ? refused : refused.concat('no pair of connections overlaps for 30 min with both captures') };
}

/* ── A CAPTURE OF KNOWN DELAY ────────────────────────────────────────────────────────────────────
   One heart with a moving rhythm, two counters with their own level, and a fixed true delay. */
function plant({ delayMs, counterE, counterP, stampE, stampP, noise = 0, beats = 1500, seed = 1 }) {
  const r = [],
    f = [];
  let t = 1.8e12,
    a = seed;
  const rnd = () => {
    a = (a * 48271) % 2147483647;
    return a / 2147483647 - 0.5;
  };
  const t0 = t;
  for (let i = 0; i < beats; i++) {
    t += 1000 + 120 * Math.sin(i / 7) + 80 * rnd();
    r.push(t);
    f.push(t + delayMs + noise * rnd());
  }
  const le = { at: () => counterE },
    lp = { at: () => counterP };
  const de = r.map((x) => x - EPOCH2000_MS - counterE),
    dp = f.map((x) => x - EPOCH2000_MS - counterP);
  const e0 = t0 - EPOCH2000_MS - counterE,
    p0 = t0 - EPOCH2000_MS - counterP;
  return {
    floor: beatDelay(
      de.map((d) => onFloor(le, d)),
      dp.map((d) => onFloor(lp, d))
    ),
    first: beatDelay(
      de.map((d) => onFirstStamp(le, d, e0, t0 + stampE)),
      dp.map((d) => onFirstStamp(lp, d, p0, t0 + stampP))
    )
  };
}
const sampleUnits = (n = 8) => Array.from({ length: n }, (_, k) => plant({ delayMs: 300 + k, counterE: 100 * k, counterP: 900 - 250 * k, stampE: 20, stampP: 60 + 45 * k, noise: 20, seed: k + 1 }));

export function verdictSample() {
  return judgeUnits(sampleUnits(), { evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

export function selftest() {
  let n = 0;
  const ok = (c, name) => {
    if (!c) throw new Error('selftest: ' + name);
    n++;
    console.log('  ✓ ' + name);
  };
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const u = plant({ delayMs: 300, counterE: 500, counterP: -1300, stampE: 10, stampP: 170, noise: 20 });
  ok(u.floor.ok && near(u.floor.delayMs, 300, 2), 'the floor axis returns the true delay under two counters 1800 ms apart');
  ok(u.first.ok && near(u.first.delayMs, 460, 2), 'the first-stamp axis carries the difference of the two first stamps');
  const late = plant({ delayMs: 2350, counterE: 0, counterP: 0, stampE: 0, stampP: 0 });
  ok(late.floor.ok && near(late.floor.delayMs, 2350, 2) && late.floor.shift > 0, 'a delay over two beats is returned as it is, not folded into one beat');
  const early = plant({ delayMs: -700, counterE: 0, counterP: 0, stampE: 0, stampP: 0 });
  ok(early.floor.ok && near(early.floor.delayMs, -700, 2), 'a foot before its own R peak stays negative');
  const metronome = Array.from({ length: 1500 }, (_, i) => i * 1000);
  ok(
    !beatDelay(
      metronome,
      metronome.map((x) => x + 300)
    ).ok,
    'a heart with no variation refuses, because each shift fits alike'
  );
  ok(
    beatDelay(
      metronome,
      metronome.map((x) => x + 1e9)
    ).reason.includes('do not overlap'),
    'two trains that never meet refuse by name'
  );
  const v = judgeUnits(sampleUnits());
  ok(v.status === 'PASS' && v.population.checked === 8, 'eight steady units pass');
  ok(judgeUnits(sampleUnits(3)).status === 'UNDERPOWERED', 'three units decide nothing');
  ok(judgeUnits([]).status === 'NOT_RUN' && judgeUnits([]).result === null, 'no unit is not a measured zero');
  const wide = Array.from({ length: 6 }, (_, k) => plant({ delayMs: 200 * k, counterE: 0, counterP: 0, stampE: 0, stampP: 400 * k }));
  ok(judgeUnits(wide).status === 'FAIL', 'a delay that moves by 200 ms per unit fails');
  const same = Array.from({ length: 6 }, (_, k) => plant({ delayMs: 300 + 5 * k, counterE: 0, counterP: 0, stampE: 0, stampP: 0 }));
  ok(judgeUnits(same).status === 'FAIL' && judgeUnits(same).reason.includes('not steadier'), 'a floor axis no steadier than the control fails criterion 2');
  ok(judgeUnits(sampleUnits(), { refused: 2 }).population.eligible === 10, 'a refused night stays in the population');
  const col = deviceColumn('Phone timestamp;sensor timestamp [ns];x\na;1000000;1\na;;1\na;3000000;1\n');
  ok(col.length === 3 && col[0] === 1 && Number.isNaN(col[1]) && col[2] === 3, 'a blank device cell is absent and keeps its row');
  ok(deviceTimes([0.5, 2], col).length === 1, 'a beat beside a blank stamp leaves the train');
  ok(deviceColumn('a;b\n1;2\n') === null, 'a file without the counter column refuses');
  ok(nextDay('2026-12-31') === '2027-01-01', 'the next folder crosses a year');
  console.log(`all ${n} selftests passed`);
  return n;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--night', '--units'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'pat-floor-delay' });
  const value = (flag, d) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : d);
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample()));
  else {
    const DIR = value('--dir', 'uploads/vigil-archive/captures');
    const ONLY = value('--night', null);
    const SAVED = value('--units', null);
    const JSON_OUT = argv.includes('--json');
    const units = [],
      refused = [];
    let population = null;
    if (SAVED) {
      for (const l of readFileSync(SAVED, 'utf8').split('\n')) if (l.trim()) units.push(JSON.parse(l));
    } else {
      const base = DIR.startsWith('/') ? DIR : join(ROOT, DIR);
      if (!existsSync(base)) {
        console.error(`pat-floor-delay: ${DIR} not found. The raw corpus is gitignored, so pass --dir.`);
        process.exit(2);
      }
      loadDsps();
      const before = snapshotNights(base);
      for (const night of before.nights.filter((d) => !ONLY || d === ONLY)) {
        const r = nightUnits(base, night);
        units.push(...r.units);
        if (!r.units.length) refused.push({ night, reason: r.refused.join('; ') });
      }
      population = populationVerdict(before, snapshotNights(base), { tool: TOOL, evidence: [TOOL] });
    }
    const verdict = judgeUnits(units, { refused: refused.length, evidence: [TOOL, SAVED || DIR] });
    if (JSON_OUT) console.log(JSON.stringify({ units, refused, population, verdict }));
    else {
      const r = verdict.result;
      console.log(`${units.length} unit(s); ${refused.length} night(s) gave none`);
      const why = new Map();
      for (const x of refused) why.set(x.reason, (why.get(x.reason) || 0) + 1);
      for (const [k, c] of why) console.log(`  ${c} × ${k}`);
      if (r) {
        console.log(`delay on the floor axis: median ${r.delayMedianMs.toFixed(1)} ms, MAD between units ${r.delayMadMs.toFixed(1)} ms, MAD inside a unit ${r.withinUnitMadMs.toFixed(1)} ms`);
        if (r.control.gain)
          console.log(
            `MAD between the same ${r.control.units} units: floor ${r.control.floorMadMs.toFixed(1)} ms, first stamp ${r.control.firstStampMadMs.toFixed(1)} ms; gain ${r.control.gain.gainMs.toFixed(1)} ms (95 % ${r.control.gain.loMs.toFixed(1)} to ${r.control.gain.hiMs.toFixed(1)})`
          );
      }
      if (population) console.log(ruleLine(population));
      printVerdict(verdict);
    }
    process.exitCode = verdict.status === 'PASS' ? 0 : verdict.status === 'FAIL' ? 1 : 2;
  }
}
