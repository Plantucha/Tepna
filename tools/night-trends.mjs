#!/usr/bin/env node
/*
 * tools/night-trends.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * DO THE NIGHTS CHANGE FROM WEEK TO WEEK?
 *
 * The Nights view of the monitor shows one row per night. This tool reads across the nights
 * (`briefs/FUSION-REPORTS-2026-10-11-BRIEF.md` §2b) and writes the small file that the Trends tab shows.
 * It opens published files only, never a signal file:
 *   solid   the nightly solid verdict          <captures>/<night>/SOLID-VERDICT.json
 *   ahi     events per hour, as the CPAP scored them   <captures>/cpap/STR.edf
 *   odi4    oxygen dips per hour               <folds>/<night>/OxyDex_<night>.node-export.json
 *   rmssd   heart-rate variability             <folds>/<night>/ECGDex_<night>.node-export.json
 *
 * THE RULES. Nobody tunes them to the archive; the simulation in the selftest measures the second one.
 *   night     A night counts with 4 h or more on record. A shorter night is left out and counted.
 *   compare   The last 28 days against the 28 days before them, with the rank-sum test. Each side needs
 *             10 nights. Nights that follow each other are alike, so the test statistic shrinks by the
 *             lag-1 correlation of the ranks. A figure moved when p < 0.05 / 4, for the 4 figures.
 *   setting   The same test around each change of a CPAP setting, up to the next change on each side.
 *   code      A fold of new code can move a figure with no change in the body. So each comparison says whether
 *             the analysis code of the two sides differs.
 *
 * A figure that moved is a fact about the nights. It names no cause, and it is no advice.
 *
 *   node tools/night-trends.mjs --captures <dir> --folds <dir>   the report as JSON, and one line on stderr
 *   node tools/night-trends.mjs --verdict-sample                  the verdict of a planted archive
 *   node tools/night-trends.mjs --selftest
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotNights } from './corpus-scope-core.mjs';
import { makeVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/night-trends.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { classicify } = createRequire(import.meta.url)('./build-core.js');
const DAY = 86400000;

export const MIN_HOURS = 4;
export const SPAN_DAYS = 28;
export const MIN_NIGHTS = 10;
export const ALPHA = 0.05;

/** `registry` + `metric` name the owner of the evidence tier. The solid share has no owner, so it says its own. */
export const FIGURES = [
  { key: 'solid', label: 'Solid nights', unit: '%', source: 'the nightly solid verdict', registry: null, metric: null, evidence: 'heuristic' },
  { key: 'ahi', label: 'Breathing events', unit: '/h', source: 'the CPAP daily summary', registry: 'CpapRegistry', metric: 'residualAHI' },
  { key: 'odi4', label: 'Oxygen dips (ODI-4)', unit: '/h', source: 'OxyDex, the ring', registry: 'OxyRegistry', metric: 'odi4' },
  { key: 'rmssd', label: 'Heart-rate variability (rMSSD)', unit: 'ms', source: 'ECGDex, the chest strap', registry: 'EcgRegistry', metric: 'rmssd' }
];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const dayOf = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY);
const dateOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const round = (v, d) => (v === null ? null : +v.toFixed(d));

export function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The solid share of a group is a mean of 0 and 100; each other figure takes the median. */
export const centre = (key, a) => (key === 'solid' ? (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null) : median(a));

/** Monday of the week that holds a day. Day 0 (1970-01-01) was a Thursday. */
export const weekOf = (day) => day - ((((day + 3) % 7) + 7) % 7);

/** The upper tail of the normal distribution, both sides (Abramowitz and Stegun 26.2.17). */
function twoSided(z) {
  const x = Math.abs(z),
    t = 1 / (1 + 0.2316419 * x);
  const tail = (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return Math.min(1, 2 * tail);
}

/**
 * The rank-sum test of two runs of nights, `[{ day, value }]`. Ties share a rank.
 * `r` is the lag-1 correlation of the ranks inside each run, over nights one day apart, with the small-sample
 * bias of that estimate put back. A negative `r` counts as 0, so the correction only ever widens the test.
 */
export function rankSum(before, after) {
  const all = [...before.map((p) => ({ ...p, side: 0 })), ...after.map((p) => ({ ...p, side: 1 }))];
  const n = all.length,
    n0 = before.length,
    n1 = after.length;
  const order = [...all].sort((a, b) => a.value - b.value);
  let ties = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && order[j + 1].value === order[i].value) j++;
    const t = j - i + 1;
    ties += t * t * t - t;
    for (let k = i; k <= j; k++) order[k].rank = (i + j) / 2 + 1;
    i = j + 1;
  }
  const varU = ((n0 * n1) / 12) * (n + 1 - ties / (n * (n - 1)));
  if (!(varU > 0)) return { p: null, r: null, reason: 'every night holds the same value' };
  const sum1 = all.filter((p) => p.side === 1).reduce((s, p) => s + p.rank, 0);
  const d = sum1 - (n1 * (n + 1)) / 2;
  const mean = [0, 1].map((s) =>
    centre(
      'solid',
      all.filter((p) => p.side === s).map((p) => p.rank)
    )
  );
  const res = all.map((p) => ({ side: p.side, day: p.day, e: p.rank - mean[p.side] }));
  let cross = 0,
    pairs = 0;
  const square = res.reduce((s, p) => s + p.e * p.e, 0) / n;
  for (let i = 1; i < res.length; i++) {
    if (res[i].side !== res[i - 1].side || res[i].day - res[i - 1].day !== 1) continue;
    cross += res[i].e * res[i - 1].e;
    pairs++;
  }
  const raw = pairs && square > 0 ? cross / pairs / square : 0;
  const r = Math.min(0.9, Math.max(0, raw + (1 + 3 * Math.max(0, raw)) / (n / 2)));
  const z = (Math.sign(d) * Math.max(0, Math.abs(d) - 0.5)) / Math.sqrt(varU * ((1 + r) / (1 - r)));
  return { p: twoSided(z), r, reason: null };
}

/** One comparison of two runs of nights. Too few nights keep their figures and count, and give no answer. */
export function compare(key, before, after) {
  const codes = [before, after].map((side) => [...new Set(side.map((p) => p.code))].sort().join());
  const mid = (side) =>
    round(
      centre(
        key,
        side.map((p) => p.value)
      ),
      2
    );
  const base = { nBefore: before.length, nAfter: after.length, before: mid(before), after: mid(after), p: null, moved: null, codeChanged: null };
  if (before.length < MIN_NIGHTS || after.length < MIN_NIGHTS) return { ...base, reason: `${before.length} and ${after.length} nights, and each side needs ${MIN_NIGHTS}` };
  const t = rankSum(before, after);
  const got = { ...base, codeChanged: codes[0] !== codes[1] };
  /* The same value on every night is a measured answer: the two runs are equal. */
  if (t.p === null) return { ...got, moved: false, reason: t.reason };
  return { ...got, p: +t.p.toPrecision(3), moved: t.p < ALPHA / FIGURES.length, reason: null };
}

/** The run of one figure: its weeks and the comparison of its last 28 days. */
export function runOf(figure, points) {
  const kept = points.filter((p) => p.value !== null).sort((a, b) => a.day - b.day);
  const left = {};
  for (const p of points) if (p.value === null) left[p.reason] = (Object.hasOwn(left, p.reason) ? left[p.reason] : 0) + 1;
  const head = { ...figure, nights: kept.length, leftOut: left };
  if (!kept.length) return { ...head, first: null, last: null, weeks: [], recent: compare(figure.key, [], []) };
  const last = kept[kept.length - 1].day;
  const weeks = [];
  for (let w = weekOf(kept[0].day); w <= weekOf(last); w += 7) {
    const v = kept.filter((p) => p.day >= w && p.day < w + 7).map((p) => p.value);
    weeks.push({ week: dateOf(w), n: v.length, value: round(centre(figure.key, v), 2), low: v.length ? Math.min(...v) : null, high: v.length ? Math.max(...v) : null });
  }
  const after = kept.filter((p) => p.day > last - SPAN_DAYS),
    before = kept.filter((p) => p.day <= last - SPAN_DAYS && p.day > last - 2 * SPAN_DAYS);
  return { ...head, first: dateOf(kept[0].day), last: dateOf(last), weeks, recent: compare(figure.key, before, after) };
}

/** Each day on which a CPAP setting differs from the used day before it: `[{ day, keys }]`. */
export function settingChanges(days) {
  const out = [];
  for (let i = 1; i < days.length; i++) {
    const a = days[i - 1].settings,
      b = days[i].settings;
    const keys = Object.keys(b).filter((k) => a[k] !== null && a[k] !== undefined && b[k] !== null && a[k] !== b[k]);
    if (keys.length) out.push({ day: days[i].day, keys });
  }
  return out;
}

/** The figures on each side of each setting change. A window stops at the next change on its side. */
export function aroundChanges(changes, series) {
  return changes.map((c, i) => {
    const from = Math.max(c.day - SPAN_DAYS, i ? changes[i - 1].day : -Infinity),
      to = Math.min(c.day + SPAN_DAYS, i + 1 < changes.length ? changes[i + 1].day : Infinity);
    const figures = {};
    for (const f of FIGURES) {
      const kept = series[f.key].filter((p) => p.value !== null).sort((a, b) => a.day - b.day);
      figures[f.key] = compare(
        f.key,
        kept.filter((p) => p.day >= from && p.day < c.day),
        kept.filter((p) => p.day >= c.day && p.day < to)
      );
    }
    return { date: dateOf(c.day), keys: c.keys, figures };
  });
}

/** The whole report, from the points of each figure and the CPAP days. */
export function reportOf({ series, cpapDays, at }) {
  const figures = FIGURES.map((f) => runOf(f, series[f.key]));
  const changes = cpapDays === null ? null : aroundChanges(settingChanges(cpapDays), series);
  const done = figures.filter((f) => f.recent.moved !== null),
    none = figures.filter((f) => f.recent.moved === null);
  const nights = figures.reduce((s, f) => s + f.nights, 0);
  const status = !nights ? 'NOT_RUN' : !none.length ? 'PASS' : 'SHORTFALL';
  const why = none.map((f) => `${f.key}: ${f.recent.reason}`).join('; ');
  const verdict = makeVerdict({
    tool: TOOL,
    gate: 'night-trends',
    status,
    population: { eligible: FIGURES.length, checked: nights ? done.length : 0, excluded: nights ? none.length : FIGURES.length },
    criterion: {
      name: 'nights on each side of the comparison of the last 28 days with the 28 days before, for each figure',
      direction: 'gte',
      threshold: MIN_NIGHTS,
      unit: 'nights'
    },
    result: nights ? { moved: done.filter((f) => f.recent.moved).map((f) => f.key), settingChanges: changes === null ? null : changes.length } : null,
    evidence: nights ? [TOOL] : [],
    ...(status === 'PASS' ? {} : { reason: nights ? why : 'no night holds a figure' }),
    ...(at ? { at } : {})
  });
  return {
    schema: 'tepna.night-trends/1',
    verdict,
    rules: { minHours: MIN_HOURS, spanDays: SPAN_DAYS, minNights: MIN_NIGHTS, alpha: ALPHA / FIGURES.length },
    figures,
    cpap: {
      days: cpapDays === null ? null : cpapDays.length,
      reason: cpapDays === null ? 'no daily summary of the CPAP on this box' : null,
      changes
    }
  };
}

/* ── THE READERS. Each file that nobody can read gives a point with a null value and its reason. ── */
const readJson = (path) => {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

/** A figure with its length on record, after the 4 h rule. */
export function pointOf(day, value, hours, code = null) {
  if (value === null) return { day, value: null, reason: 'no figure in the file' };
  if (hours === null) return { day, value: null, reason: 'no length on record' };
  if (hours < MIN_HOURS) return { day, value: null, reason: `under ${MIN_HOURS} h on record` };
  return { day, value, code };
}

export function solidPoint(day, v) {
  if (v === null) return { day, value: null, reason: 'no verdict that can be read' };
  if (v.status === 'PASS') return { day, value: 100, code: null };
  if (v.status === 'FAIL') return { day, value: 0, code: null };
  return { day, value: null, reason: v.status === 'NOT_APPLICABLE' ? 'a declared test night' : 'the verdict does not know' };
}

export function oxyPoint(day, x, code) {
  if (x === null) return { day, value: null, reason: 'no export that can be read' };
  const n = Array.isArray(x.nights) && x.nights.length === 1 ? x.nights[0] : null;
  const min = num(n?.stats?.durationMin);
  return pointOf(day, num(n?.odi4?.rate), min === null ? null : min / 60, code);
}

export function ecgPoint(day, x, code) {
  if (x === null) return { day, value: null, reason: 'no export that can be read' };
  const m = x.measurement?.rmssd,
    min = num(m?.quality?.durationMin);
  return pointOf(day, num(m?.value), min === null ? null : min / 60, code);
}

/** `STR.edf` → the CPAP days: `[{ day, ahi, hours, settings }]`. `dsp` is CpapDsp and `edf` a parsed file. */
export function cpapDaysOf(dsp, edf) {
  const one = (label, r) => {
    const s = edf.signals[label];
    return s && r < s.data.length ? num(s.data[r]) : null;
  };
  const byDay = new Map();
  const dates = edf.signals.Date ? [...edf.signals.Date.data] : [];
  dates.forEach((d, r) => byDay.set(Math.round(d), r));
  return dsp.parseStrSummary(edf).map((s) => {
    const day = Math.round(s.dateMs / DAY),
      r = byDay.has(day) ? byDay.get(day) : null;
    const ahi = r === null ? null : one('AHI', r),
      min = r === null ? null : one('Duration', r);
    return {
      day,
      ahi: ahi !== null && ahi >= 0 ? ahi : null,
      hours: min !== null && min > 0 ? min / 60 : null,
      settings: { mode: s.deviceModeCode, ...s.prescription }
    };
  });
}

/** One realm for the CPAP reader and the three registries, which own the evidence tiers. */
export function loadRealm() {
  const ctx = vm.createContext({ console });
  ctx.window = ctx;
  for (const f of ['kernel-constants.js', 'clock.js', 'metric-registry.js', 'cpapdex-edf.js', 'cpapdex-dsp.js', 'cpapdex-registry.js', 'oxydex-registry.js', 'ecgdex-registry.js'])
    vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

export function readArchive({ captures, folds, realm }) {
  const series = { solid: [], ahi: [], odi4: [], rmssd: [] };
  const roots = [captures, folds],
    before = roots.map((d) => snapshotNights(d));
  for (const night of before[0].nights) {
    const path = join(captures, night, 'SOLID-VERDICT.json');
    if (existsSync(path)) series.solid.push(solidPoint(dayOf(night), readJson(path)));
  }
  for (const night of before[1].nights) {
    const dir = join(folds, night),
      stamp = readJson(join(dir, '.trio-stamp')),
      code = typeof stamp?.codeDigest === 'string' ? stamp.codeDigest : 'no stamp';
    const oxy = join(dir, `OxyDex_${night}.node-export.json`),
      ecg = join(dir, `ECGDex_${night}.node-export.json`);
    if (existsSync(oxy)) series.odi4.push(oxyPoint(dayOf(night), readJson(oxy), code));
    if (existsSync(ecg)) series.rmssd.push(ecgPoint(dayOf(night), readJson(ecg), code));
  }
  const str = join(captures, 'cpap', 'STR.edf');
  let cpapDays = null;
  if (existsSync(str)) {
    const b = readFileSync(str);
    try {
      cpapDays = cpapDaysOf(realm.CpapDsp, realm.CpapEdf.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    } catch {
      cpapDays = null;
    }
  }
  if (cpapDays) series.ahi = cpapDays.map((d) => pointOf(d.day, d.ahi, d.hours));
  /* The second look at both roots names a night that came or went while this ran. */
  const population = roots.map((d, i) => populationVerdict(before[i], snapshotNights(d), { tool: TOOL, evidence: [TOOL] }));
  return { series, cpapDays, population };
}

/** The evidence tier of each figure, from the registry that owns the metric. */
export function withTiers(realm) {
  return (f) => ({ ...f, evidence: f.registry ? realm[f.registry].REGISTRY[f.metric].evidence : f.evidence });
}

/* ── THE PLANTED ARCHIVE AND THE SIMULATION ────────────────────────────────────────────────────── */
function rng(seed) {
  let s = seed >>> 0;
  const u = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** Nights that follow each other with correlation `phi`, and a step of `shift` SD at night `at`. */
export function plantedRun({ n, phi = 0, shift = 0, at = 0, seed = 1, first = 20000, code = 'a' }) {
  const g = rng(seed),
    out = [];
  let x = g();
  for (let i = 0; i < n; i++) {
    if (i) x = phi * x + Math.sqrt(1 - phi * phi) * g();
    out.push({ day: first + i, value: 10 + x + (i >= at ? shift : 0), code });
  }
  return out;
}

/** How often the comparison of 28 with 28 nights says "moved" over `runs` planted archives. */
export function movedShare({ phi, shift, runs }) {
  let hit = 0;
  for (let k = 0; k < runs; k++) {
    const p = plantedRun({ n: 2 * SPAN_DAYS, phi, shift, at: SPAN_DAYS, seed: 7919 * (k + 1) });
    if (compare('ahi', p.slice(0, SPAN_DAYS), p.slice(SPAN_DAYS)).moved) hit++;
  }
  return hit / runs;
}

function plantedReport() {
  const days = plantedRun({ n: 70, seed: 5 }).map((p) => ({ day: p.day, settings: { pressMax: p.day < 20040 ? 10 : 12 } }));
  return reportOf({
    series: {
      solid: plantedRun({ n: 70, seed: 1 }).map((p) => ({ ...p, value: p.value > 9 ? 100 : 0 })),
      ahi: plantedRun({ n: 70, seed: 2, shift: 3, at: 42 }),
      odi4: plantedRun({ n: 70, seed: 3 }),
      rmssd: plantedRun({ n: 5, seed: 4 })
    },
    cpapDays: days
  });
}

function selftest() {
  let n = 0;
  const ok = (cond, what) => {
    n++;
    if (!cond) throw new Error(`selftest: ${what}`);
  };
  ok(dateOf(weekOf(dayOf('2026-12-20'))) === '2026-12-14' && dateOf(weekOf(dayOf('2026-12-21'))) === '2026-12-21', 'a week starts on Monday');
  ok(median([]) === null && median([3, 1, 2]) === 2 && median([4, 1, 2, 3]) === 2.5, 'the median of nothing is null');
  ok(Math.abs(twoSided(1.959964) - 0.05) < 1e-5 && Math.abs(twoSided(-2.575829) - 0.01) < 1e-5, 'the two-sided tail meets its table');

  /* Two runs of 10 nights with no overlap and no gap: U = 0, so z = (50 − 0.5) / sqrt(175 · (1 + r) / (1 − r)). */
  const ten = (from, v) => Array.from({ length: 10 }, (_, i) => ({ day: from + i, value: v + [3, 8, 1, 9, 2, 7, 4, 6, 5, 0][i], code: 'a' }));
  const t = rankSum(ten(100, 0), ten(110, 50));
  ok(Math.abs(t.p - twoSided(49.5 / Math.sqrt((175 * (1 + t.r)) / (1 - t.r)))) < 1e-12 && t.r < 0.2, 'the rank-sum statistic of two runs without overlap');
  ok(rankSum(ten(100, 0), ten(110, 0)).p > 0.999, 'two equal runs have p near 1');
  const flat = (from, len, v) => Array.from({ length: len }, (_, i) => ({ day: from + i, value: v, code: 'a' }));
  const same = compare('ahi', flat(0, 12, 4), flat(12, 12, 4));
  ok(same.moved === false && same.p === null && same.reason === 'every night holds the same value', 'equal nights are a measured answer');
  const few = compare('ahi', flat(0, 9, 4), flat(9, 12, 5));
  ok(few.moved === null && few.before === 4 && few.p === null && few.reason === '9 and 12 nights, and each side needs 10', 'nine nights give no answer, with the count');
  const newCode = compare(
    'ahi',
    ten(0, 0),
    ten(10, 50).map((p) => ({ ...p, code: 'b' }))
  );
  ok(newCode.moved === true && newCode.codeChanged === true && compare('ahi', ten(0, 0), ten(10, 50)).codeChanged === false, 'a change of the analysis code is named');

  /* The share of false alarms and of found steps, over planted nights. */
  const quiet = [0, 0.3, 0.5].map((phi) => movedShare({ phi, shift: 0, runs: 2000 }));
  ok(
    quiet.every((s) => s <= 0.03),
    `false alarms over quiet nights: ${quiet.join(' ')}`
  );
  const step = movedShare({ phi: 0.3, shift: 1.5, runs: 500 });
  ok(step >= 0.8, `a step of 1.5 SD is found: ${step}`);

  ok(pointOf(1, 2, 3.9).value === null && pointOf(1, 2, 3.9).reason === 'under 4 h on record' && pointOf(1, 2, 4).value === 2, 'a night under 4 h is left out by name');
  ok(pointOf(1, null, 8).reason === 'no figure in the file' && pointOf(1, 2, null).reason === 'no length on record', 'an absent figure and an absent length each have a name');
  ok(solidPoint(1, { status: 'PASS' }).value === 100 && solidPoint(1, { status: 'FAIL' }).value === 0, 'a verdict is 100 or 0');
  ok(solidPoint(1, { status: 'UNKNOWN' }).value === null && solidPoint(1, null).value === null, 'a verdict that does not know is no failure');
  ok(oxyPoint(1, { nights: [{ odi4: { rate: 0 }, stats: { durationMin: 400 } }] }, 'c').value === 0, 'a night without dips is a measured zero');
  ok(oxyPoint(1, { nights: [{}, {}] }, 'c').value === null && oxyPoint(1, null, 'c').value === null, 'an export without one night has no figure');
  ok(ecgPoint(1, { measurement: { rmssd: { value: 40, quality: { durationMin: 300 } } } }, 'c').value === 40 && ecgPoint(1, {}, 'c').value === null, 'the heart-rate variability of one export');

  const day = (d, pressMax) => ({ day: d, settings: { mode: 1, pressMax } });
  ok(settingChanges([day(1, 10), day(2, 10), day(3, 12), day(4, null), day(5, 12)]).length === 1, 'a setting that the card does not hold is no change');
  const two = aroundChanges(
    [
      { day: 20020, keys: ['pressMax'] },
      { day: 20035, keys: ['pressMax'] }
    ],
    { solid: [], ahi: plantedRun({ n: 70 }), odi4: [], rmssd: [] }
  );
  ok(two[0].figures.ahi.nBefore === 20 && two[0].figures.ahi.nAfter === 15 && two[1].figures.ahi.nBefore === 15 && two[1].figures.ahi.nAfter === 28, 'a window stops at the next change');

  const realm = loadRealm(),
    sig = (...data) => ({ data });
  const card = cpapDaysOf(realm.CpapDsp, {
    signals: { Date: sig(20000, 20001), MaskOn: sig(600, 600), MaskOff: sig(1000, 1000), Mode: sig(1, 1), AHI: sig(2.5, -1), Duration: sig(390, 0), 'S.A.MaxPress': sig(12, 14) }
  });
  ok(card.length === 2 && card[0].day === 20000 && card[0].ahi === 2.5 && card[0].hours === 6.5, 'a day of the card gives its events per hour and its length');
  ok(
    card[1].ahi === null &&
      card[1].hours === null &&
      settingChanges(card)
        .map((c) => c.keys.join())
        .join() === 'pressMax',
    'a negative index and no length are absent, and a new pressure limit is a change'
  );
  ok(
    FIGURES.map(withTiers(realm)).every((f) => ['measured', 'validated', 'emerging', 'experimental', 'heuristic'].includes(f.evidence)),
    'each figure holds a tier of its registry'
  );

  const rep = plantedReport(),
    by = Object.fromEntries(rep.figures.map((f) => [f.key, f]));
  ok(rep.verdict.status === 'SHORTFALL' && rep.verdict.reason === 'rmssd: 0 and 5 nights, and each side needs 10', 'one figure without a comparison is a shortfall by name');
  ok(by.ahi.recent.moved === true && by.odi4.recent.moved === false && rep.verdict.result.moved.join() === 'ahi', 'the planted step is found and the quiet figure is not');
  ok(
    by.ahi.weeks.reduce((s, w) => s + w.n, 0) === 70 && rep.cpap.changes.length === 1 && rep.cpap.changes[0].keys.join() === 'pressMax',
    'each night sits in one week, and the planted setting is found'
  );
  const gap = runOf(FIGURES[1], [...flat(19999, 2, 4), ...flat(20020, 2, 5), { day: 20021, value: null, reason: 'x' }]);
  ok(gap.weeks.some((w) => w.n === 0 && w.value === null && w.low === null) && gap.leftOut.x === 1, 'a week without a night is null');
  const none = reportOf({ series: { solid: [], ahi: [], odi4: [], rmssd: [] }, cpapDays: null });
  ok(
    none.figures[0].recent.before === null && none.verdict.status === 'NOT_RUN' && none.verdict.result === null && none.cpap.changes === null && none.cpap.reason !== null,
    'an empty archive is not run'
  );
  const gone = readArchive({ captures: join(ROOT, 'no-such-captures'), folds: ROOT, realm: null });
  ok(
    gone.population.map((v) => v.status).join() === 'NOT_RUN,NOT_RUN' && gone.population.every((v) => v.reason) && gone.series.solid.length === 0 && gone.cpapDays === null,
    'an absent root and a root without nights each report that nothing was covered'
  );
  console.log(`night-trends: all ${n} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample'], valued: ['--captures', '--folds'] }, { tool: 'night-trends' });
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(plantedReport().verdict));
  else {
    const captures = arg('--captures'),
      folds = arg('--folds');
    if (!captures || !folds) {
      console.error('night-trends: give --captures <dir> and --folds <dir>');
      process.exit(2);
    }
    const realm = loadRealm();
    const { population, ...archive } = readArchive({ captures, folds, realm });
    const report = { ...reportOf({ ...archive, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') }), population };
    report.figures = report.figures.map(withTiers(realm));
    console.error(`night-trends: ${report.verdict.status}, ${report.figures.map((f) => `${f.key} ${f.nights} night(s)`).join(', ')}`);
    console.log(JSON.stringify(report));
  }
}
