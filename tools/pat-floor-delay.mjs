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
 * THE HEART, in the same run. Three more criteria stood on the board (entry 17382) before their run.
 * Each unit is cut in 5-min bins, and a bin holds the median delay and the median RR:
 *   A · the delay of the second half of a unit differs from the first half by a median of 10 ms or less;
 *   B · inside a unit the delay follows RR: a two-sided sign test over the rank correlations, p < 0.01
 *       over 20 units or more, against a control that moves RR in a circle;
 *   C · between units the median delay follows the median RR: rank correlation, p < 0.01 by permutation.
 *
 * THE HOURS (board entry 17389) apply the rule of `PAT-NO-VALID-ANCHOR` §10: a night passes when most
 * of its hours hold an IQR of 60 ms or less. A foot 37 beats later is the control, and it must fail.
 *
 * THE ECG AXIS (board entry 17428). Five PAT tools still time an R peak as `t0 + i/fs`. This run puts that
 * time beside the counter time, on the same floor, over the same peaks and feet. Two criteria stood on
 * the board before the run, over 20 nights or more:
 *   1 · paired by night, the index axis widens the median hour IQR, with a 95 % interval above 0;
 *   2 · the counter axis passes the hour rule on at least as many nights.
 *
 * WHAT IT DOES NOT SAY. The floor holds the shortest delay of each device, which is not zero. The
 * difference of the two floors is a constant inside every delay here. So a CHANGE between nights is a
 * reading, and the absolute level is not. `tools/pat-movement-level.mjs` measures that constant.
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
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { nightReport } from './pat-floor-offset.mjs';
import { cellMs, ecgBeats, loadDsps, ppgFeet, runsOf } from './pat-host-offset.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/pat-floor-delay.mjs';
/* The band rule has one implementation, beside the band that `radioAxis` publishes. */
const RADIO = createRequire(import.meta.url)(join(ROOT, 'radio-clock.js'));
/* The first night that the band rule may judge. The archive that set the rule ends before it. */
const BAND_FROM = '2026-12-20';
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

/* The pre-stated criteria of the heart half. */
const BIN_MS = 300e3;
const BIN_MIN_BEATS = 100;
const HALF_MAX_MS = 10;
const P_MAX = 0.01;
const MIN_HEART_UNITS = 20;
const MIN_BINS = 12;
/* The hour rule of `PAT-NO-VALID-ANCHOR` §10, and its own population bar (board entry 17389). */
const HOUR_MS = 3600e3;
const HOUR_MIN_BEATS = 600;
const HOUR_MAX_IQR_MS = 60;
const MIN_HOUR_NIGHTS = 20;
const CONTROL_BEATS = 37;
/* A beat pair far from the delay of its unit is a missed or an extra beat, not a delay. */
const PAIR_BAND_MS = 150;
const RR_LO_MS = 400;
const RR_HI_MS = 2000;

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

/* A fixed seed, so one set of units always gives one interval and one p. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

/* The clock hours of one unit: [hour, beats, IQR of the delay, the same IQR against a foot 37 beats
   later]. No beat is dropped for its value, so a missed foot widens the spread as it must. */
export function hourSpreads(r, f, unit) {
  const hours = new Map();
  for (let i = 0, j = 0; i < r.length; i++) {
    while (j < f.length && f[j] < r[i]) j++;
    const at = j + unit.shift;
    if (at < 0 || at >= f.length) continue;
    const h = Math.floor(r[i] / HOUR_MS);
    if (!hours.has(h)) hours.set(h, { d: [], c: [] });
    hours.get(h).d.push(f[at] - r[i]);
    if (at + CONTROL_BEATS < f.length) hours.get(h).c.push(f[at + CONTROL_BEATS] - r[i]);
  }
  return [...hours].filter(([, b]) => b.d.length >= HOUR_MIN_BEATS).map(([h, b]) => [h, b.d.length, iqr(b.d), b.c.length >= HOUR_MIN_BEATS ? iqr(b.c) : null]);
}

function iqr(a) {
  const v = a.slice().sort((x, y) => x - y),
    q = (p) => {
      const k = p * (v.length - 1),
        lo = Math.floor(k);
      return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (k - lo);
    };
  return q(0.75) - q(0.25);
}

/* The 5-min bins of one unit: [bin, median delay, median RR, beats, MAD of the delay over those beats].
   The fifth field came last, so a reader of the first four reads the same bins. */
export function delayBins(r, f, unit, t0 = r[0]) {
  const bins = new Map();
  for (let i = 1, j = 0; i < r.length; i++) {
    while (j < f.length && f[j] < r[i]) j++;
    const at = j + unit.shift;
    if (at < 0 || at >= f.length) continue;
    const d = f[at] - r[i],
      rr = r[i] - r[i - 1];
    if (Math.abs(d - unit.delayMs) > PAIR_BAND_MS || rr < RR_LO_MS || rr > RR_HI_MS) continue;
    const w = Math.floor((r[i] - t0) / BIN_MS);
    if (!bins.has(w)) bins.set(w, { d: [], rr: [] });
    bins.get(w).d.push(d);
    bins.get(w).rr.push(rr);
  }
  return [...bins].filter(([, b]) => b.d.length >= BIN_MIN_BEATS).map(([w, b]) => [w, median(b.d), median(b.rr), b.d.length, mad(b.d)]);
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
  const rnd = seeded(0x9e3779b9);
  const out = [];
  for (let b = 0; b < n; b++) out.push(gain(units.map(() => units[Math.floor(rnd() * units.length)])));
  out.sort((x, y) => x - y);
  return { gainMs: gain(units), loMs: out[Math.floor(0.025 * n)], hiMs: out[Math.ceil(0.975 * n) - 1], resamples: n };
}

/* ── THE HOURS ───────────────────────────────────────────────────────────────────────────────────
   A night passes when more than half of its hours hold a spread of 60 ms or less. The corpus passes
   when the lower 95 % Wilson bound of the share of passing nights is above one half. */
function wilsonLower(k, n) {
  const z = 1.959964,
    p = k / n,
    c = 1 + (z * z) / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / c;
}
export function judgeHours(units, { evidence = [TOOL], at = undefined } = {}) {
  const nights = new Map();
  for (const u of units) {
    if (!nights.has(u.night)) nights.set(u.night, []);
    if (u.floor && u.floor.ok && Array.isArray(u.hours)) nights.get(u.night).push(...u.hours);
  }
  const used = [...nights.values()].filter((h) => h.length);
  const count = (col) => {
    const held = used.map((h) => h.map((x) => x[col]).filter((x) => x !== null)).filter((h) => h.length);
    const all = held.flat();
    return {
      nights: held.length,
      passing: held.filter((h) => h.filter((x) => x <= HOUR_MAX_IQR_MS).length > h.length / 2).length,
      hours: all.length,
      passingHours: all.filter((x) => x <= HOUR_MAX_IQR_MS).length,
      medianIqrMs: all.length ? median(all) : null
    };
  };
  let status, reason, result;
  if (!used.length) {
    status = 'NOT_RUN';
    reason = `no unit holds an hour of ${HOUR_MIN_BEATS} beats`;
    result = null;
  } else {
    const floor = count(2),
      control = count(3),
      lower = wilsonLower(floor.passing, floor.nights);
    result = { shareLower95: lower, ...floor, control };
    const controlFails = control.nights > 0 && wilsonLower(control.passing, control.nights) <= 0.5;
    status = used.length < MIN_HOUR_NIGHTS ? 'UNDERPOWERED' : !controlFails ? 'UNKNOWN' : lower > 0.5 ? 'PASS' : 'FAIL';
    reason =
      status === 'PASS'
        ? null
        : status === 'UNDERPOWERED'
          ? `${used.length} night(s) against a floor of ${MIN_HOUR_NIGHTS}`
          : status === 'UNKNOWN'
            ? `the control pairing passes the rule too (${control.passing} of ${control.nights} nights), so the rule separates nothing here`
            : `${floor.passing} of ${floor.nights} nights pass, so the lower 95 % bound of the share is ${lower.toFixed(2)}`;
  }
  return makeVerdict({
    gate: 'pat-floor-delay-hours',
    status,
    population: { checked: used.length, eligible: nights.size, excluded: nights.size - used.length },
    criterion: { name: 'share_of_nights_passing_lower95', threshold: 0.5, unit: 'share', direction: 'gte' },
    result,
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/* ── THE ECG AXIS ────────────────────────────────────────────────────────────────────────────────
   One night gives one pair: the median hour IQR on the index axis and on the counter axis. An arm that
   finds no beat shift fails criterion 2 on that night. Criterion 1 then reads the index axis at the shift
   of the counter axis, which names the same beat (board entry 17428 and its amendment). */
/* ── THE FLOOR BAND ON NIGHTS THAT IT HAS NOT SEEN ───────────────────────────────────────────────
   The fleet board holds this criterion from 2026-12-19, before the first of these nights. A unit is
   fit when both of its lines are fit. A fit unit that gives no delay counts against the band: when
   such units outnumber the others, the spread of the rest decides nothing. */
export function judgeBand(units, { from = BAND_FROM, evidence = [TOOL], at = undefined } = {}) {
  const scope = units.filter((u) => u.night >= from && u.lines);
  const isFit = (u) => ['ecg', 'ppg'].every((r) => u.lines[r] && RADIO.bandReason(u.lines[r].spanMin, u.lines[r].madMs) === null);
  const fit = scope.filter(isFit),
    unfit = scope.filter((u) => !isFit(u)),
    good = fit.filter((u) => u.floor?.ok),
    silent = fit.length - good.length,
    unfitGood = unfit.filter((u) => u.floor?.ok);
  const spreadOf = (list) => {
    const pairs = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) pairs.push(Math.abs(list[i].floor.delayMs - list[j].floor.delayMs));
    return median(pairs);
  };
  const spread = spreadOf(good);
  let status, reason;
  if (!good.length) {
    status = 'NOT_RUN';
    reason = `no fit unit from ${from} on gave a delay, so nothing was examined (${scope.length} unit(s) in that range)`;
  } else if (silent > good.length) {
    status = 'UNKNOWN';
    reason = `${silent} fit unit(s) gave no delay against ${good.length} that did, so the rest do not speak for the band`;
  } else if (good.length < MIN_UNITS) {
    status = 'UNDERPOWERED';
    reason = `${good.length} fit unit(s) with a delay against a floor of ${MIN_UNITS}`;
  } else if (spread > SPREAD_MAX_MS) {
    status = 'FAIL';
    reason = `the delay moves by ${spread.toFixed(1)} ms between fit units, over the ${SPREAD_MAX_MS} ms limit`;
  } else {
    status = 'PASS';
    reason = null;
  }
  return makeVerdict({
    gate: 'pat-floor-band',
    status,
    population: { checked: good.length, eligible: scope.length, excluded: scope.length - good.length },
    criterion: { name: 'between_fit_unit_delay_median_abs_difference', threshold: SPREAD_MAX_MS, unit: 'ms', direction: 'lte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            from,
            medianAbsDifferenceMs: spread,
            fitUnits: fit.length,
            fitUnitsWithoutDelay: silent,
            unfitUnits: unfit.length,
            unfitUnitsWithDelay: unfitGood.length,
            /* Printed and never judged: what an unfit line does to the delay has no criterion yet. */
            unfitMedianAbsDifferenceMs: unfitGood.length >= MIN_UNITS ? spreadOf(unfitGood) : null
          },
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

export function judgeAxis(units, { evidence = [TOOL], at = undefined } = {}) {
  const nights = new Map();
  for (const u of units) {
    if (!u.index || !u.floor) continue;
    if (!nights.has(u.night)) nights.set(u.night, { counter: [], index: [], gap: [] });
    const n = nights.get(u.night);
    if (u.floor.ok) n.counter.push(...u.hours.map((h) => h[2]));
    n.index.push(...u.indexHours.map((h) => h[2]));
    if (!u.index.ok) n.indexSilent = true;
    if (!u.floor.ok) n.counterSilent = true;
    n.gap.push(u.gapMs[1] - u.gapMs[0]);
  }
  const all = [...nights.values()],
    used = all.filter((n) => n.counter.length || n.index.length),
    passes = (h) => h.length > 0 && h.filter((x) => x <= HOUR_MAX_IQR_MS).length > h.length / 2,
    paired = used.filter((n) => n.counter.length && n.index.length);
  let status, reason, result;
  if (!used.length) {
    status = 'NOT_RUN';
    reason = 'no night holds an hour on either axis';
    result = null;
  } else {
    const diff = paired.map((n) => median(n.index) - median(n.counter)),
      rnd = seeded(0x51ed270b),
      draws = diff.length ? Array.from({ length: BOOT_N }, () => median(diff.map(() => diff[Math.floor(rnd() * diff.length)]))).sort((a, b) => a - b) : [];
    const gain = draws.length ? { medianMs: median(diff), loMs: draws[Math.floor(0.025 * BOOT_N)], hiMs: draws[Math.floor(0.975 * BOOT_N)] } : null;
    const of = (arm) => {
      const hours = used.flatMap((n) => n[arm]);
      return { passing: used.filter((n) => !n[arm + 'Silent'] && passes(n[arm])).length, silent: used.filter((n) => n[arm + 'Silent']).length, hours: hours.length, medianIqrMs: median(hours) };
    };
    result = {
      nights: used.length,
      paired: paired.length,
      gain,
      counter: of('counter'),
      index: of('index'),
      medianGapSpanMs: median(used.flatMap((n) => n.gap)),
      maxGapSpanMs: Math.max(...used.flatMap((n) => n.gap))
    };
    const wider = gain !== null && gain.loMs > 0,
      holds = result.counter.passing >= result.index.passing;
    status = paired.length < MIN_HOUR_NIGHTS ? 'UNDERPOWERED' : wider && holds ? 'PASS' : 'FAIL';
    reason =
      status === 'PASS'
        ? null
        : status === 'UNDERPOWERED'
          ? `${paired.length} paired night(s) against a floor of ${MIN_HOUR_NIGHTS}`
          : !wider
            ? `the index axis does not widen the hour: the lower bound reads ${gain.loMs.toFixed(1)} ms`
            : `the counter axis passes ${result.counter.passing} nights and the index axis ${result.index.passing}`;
  }
  return makeVerdict({
    gate: 'pat-floor-delay-ecg-axis',
    status,
    population: { checked: used.length, eligible: all.length, excluded: all.length - used.length },
    criterion: { name: 'index_minus_counter_hour_iqr_lower95', threshold: 0, unit: 'ms', direction: 'gte' },
    result,
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/* ── THE HEART ───────────────────────────────────────────────────────────────────────────────────
   `units` carry `bins` from `delayBins`. Each of the three claims gets its own verdict. */
function rankOf(a) {
  const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const r = new Array(a.length);
  for (let i = 0; i < o.length; ) {
    let j = i;
    while (j < o.length && o[j][0] === o[i][0]) j++;
    for (let k = i; k < j; k++) r[o[k][1]] = (i + j - 1) / 2;
    i = j;
  }
  return r;
}
export function rankCorrelation(x, y) {
  const a = rankOf(x),
    b = rankOf(y),
    m = (a.length - 1) / 2;
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - m) * (b[i] - m);
    aa += (a[i] - m) ** 2;
    bb += (b[i] - m) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null;
}
/* The exact two-sided binomial p of k heads in n fair tosses. */
export function signP(k, n) {
  let c = Math.exp(-n * Math.LN2),
    p = 0;
  for (let i = 0; i <= n; i++) {
    if (Math.abs(i - n / 2) >= Math.abs(k - n / 2) - 1e-9) p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return Math.min(1, p);
}
export function judgeHeart(units, { evidence = [TOOL], at = undefined } = {}) {
  const held = units.filter((u) => u.floor && u.floor.ok && Array.isArray(u.bins));
  const build = (gate, criterion, used, decide) => {
    let status, reason, result;
    if (!used.length) {
      status = 'NOT_RUN';
      reason = 'no unit holds enough 5-min bins';
      result = null;
    } else {
      result = decide();
      status = used.length < MIN_HEART_UNITS ? 'UNDERPOWERED' : result.pass ? 'PASS' : 'FAIL';
      reason = status === 'PASS' ? null : status === 'FAIL' ? 'the statistic misses the pre-stated limit' : `${used.length} unit(s) against a floor of ${MIN_HEART_UNITS}`;
      delete result.pass;
    }
    return makeVerdict({
      gate,
      status,
      population: { checked: used.length, eligible: units.length, excluded: units.length - used.length },
      criterion,
      result,
      evidence,
      reason,
      tool: TOOL,
      ...(at ? { at } : {})
    });
  };
  const halves = held.filter((u) => u.bins.length >= MIN_BINS / 2);
  const A = build('pat-floor-delay-halves', { name: 'half_to_half_median_abs_difference', threshold: HALF_MAX_MS, unit: 'ms', direction: 'lte' }, halves, () => {
    const d = halves.map((u) => {
      const v = u.bins.map((b) => b[1]),
        m = v.length >> 1;
      return median(v.slice(m)) - median(v.slice(0, m));
    });
    const med = median(d.map(Math.abs));
    return { medianAbsMs: med, medianSignedMs: median(d), pass: med <= HALF_MAX_MS };
  });
  const long = held
    .filter((u) => u.bins.length >= MIN_BINS)
    .map((u) => ({ d: u.bins.map((b) => b[1]), rr: u.bins.map((b) => b[2]) }))
    .map((u) => ({ ...u, rho: rankCorrelation(u.d, u.rr) }))
    .filter((u) => u.rho !== null);
  const B = build('pat-floor-delay-follows-rr-inside', { name: 'sign_test_p', threshold: P_MAX, unit: 'p', direction: 'lte' }, long, () => {
    const positive = long.filter((u) => u.rho > 0).length;
    const med = median(long.map((u) => u.rho));
    const rnd = seeded(12345);
    const null_ = [];
    for (let k = 0; k < 200; k++)
      null_.push(
        median(
          long.map((u) => {
            const n = u.rr.length,
              lag = 3 + Math.floor(rnd() * (n - 6));
            return rankCorrelation(
              u.d,
              u.rr.map((_, i) => u.rr[(i + lag) % n])
            );
          })
        )
      );
    null_.sort((x, y) => x - y);
    const slopes = long.flatMap((u) => {
      const q = [];
      for (let i = 0; i < u.d.length; i++) for (let j = i + 1; j < u.d.length; j++) if (Math.abs(u.rr[j] - u.rr[i]) > 20) q.push(((u.d[j] - u.d[i]) / (u.rr[j] - u.rr[i])) * 100);
      return q.length ? [median(q)] : [];
    });
    const p = signP(positive, long.length);
    const beyond = null_.filter((x) => Math.abs(x) >= Math.abs(med)).length;
    return {
      p,
      positive,
      medianRho: med,
      controlLo: null_[4],
      controlHi: null_[195],
      controlBeyond: beyond,
      controlDraws: null_.length,
      msPer100msRr: median(slopes),
      pass: p <= P_MAX && beyond / null_.length <= P_MAX
    };
  });
  const level = held.filter((u) => u.bins.length);
  const C = build('pat-floor-delay-follows-rr-between', { name: 'permutation_p', threshold: P_MAX, unit: 'p', direction: 'lte' }, level, () => {
    const x = level.map((u) => median(u.bins.map((b) => b[2]))),
      y = level.map((u) => u.floor.delayMs),
      rho = rankCorrelation(x, y),
      rnd = seeded(54321);
    let c = 0;
    for (let k = 0; k < 10000; k++) {
      for (let i = y.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [y[i], y[j]] = [y[j], y[i]];
      }
      if (Math.abs(rankCorrelation(x, y)) >= Math.abs(rho)) c++;
    }
    const p = (c + 1) / 10001;
    return { p, rho, permutations: 10000, pass: rho !== null && p <= P_MAX };
  });
  return { halves: A, inside: B, between: C };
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
const deviceAt = (x, dev) => {
  const i = Math.floor(x);
  return i + 1 < dev.length ? dev[i] + (x - i) * (dev[i + 1] - dev[i]) : dev[i];
};
export function deviceTimes(idx, dev) {
  return Array.from(idx, (x) => deviceAt(x, dev)).filter(Number.isFinite);
}

function loadStream(path, role) {
  const txt = readFileSync(path, 'utf8');
  const dev = deviceColumn(txt);
  if (!dev || !dev.length) return { ok: false, reason: 'no device counter column' };
  const rec = role === 'ecg' ? ecgBeats(txt, runsOf(path, 'ecg'), { axisGap: true }) : ppgFeet(txt, runsOf(path, 'ppg'));
  /* The beat index counts parsed samples and the stamp counts rows. A parser that dropped a row
     breaks the pair, and every later beat would carry the stamp of another sample. */
  if (rec.n !== dev.length) return { ok: false, reason: `the parser kept ${rec.n} samples of ${dev.length} rows` };
  if (!Number.isFinite(dev[0])) return { ok: false, reason: 'the first row carries no device counter' };
  return { ok: true, t0Ms: rec.t0Ms, dev0: dev[0], beats: deviceTimes(rec.idx, dev), gap: rec.axisGap ? rec.axisGap.filter((_, i) => Number.isFinite(deviceAt(rec.idx[i], dev))) : null };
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
      const inside = (line, s) => s.beats.map((d, i) => [onFloor(line, d), d, s.gap ? s.gap[i] : null]).filter((x) => x[0] >= lo && x[0] < hi);
      for (const es of E)
        for (const ps of P) {
          const r = inside(e, es),
            f = inside(p, ps);
          if (r.length < MIN_BEATS || f.length < MIN_BEATS) continue;
          const first = (line, s, b) => b.map((x) => onFirstStamp(line, x[1], s.dev0, s.t0Ms));
          const rf = r.map((x) => x[0]),
            ff = f.map((x) => x[0]),
            floor = beatDelay(rf, ff);
          const ri = r.map((x) => x[0] + x[2]),
            index = beatDelay(ri, ff);
          units.push({
            night,
            overlapH: (hi - lo) / 3600e3,
            lines: { ecg: { spanMin: e.spanH * 60, madMs: e.madMs }, ppg: { spanMin: p.spanH * 60, madMs: p.madMs } },
            counterMs: p.at(lo / 1000) - e.at(lo / 1000),
            floor,
            first: beatDelay(first(e, es, r), first(p, ps, f)),
            hours: floor.ok ? hourSpreads(rf, ff, floor) : [],
            index,
            indexHours: index.ok || floor.ok ? hourSpreads(ri, ff, index.ok ? index : floor) : [],
            gapMs: r.reduce((a, x) => [Math.min(a[0], x[2]), Math.max(a[1], x[2])], [Infinity, -Infinity]),
            bins: floor.ok ? delayBins(rf, ff, floor, lo) : []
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
  /* The heart half: a delay that follows RR, and one that does not. */
  const heartUnit = (k, gain) => {
    const bins = Array.from({ length: 40 }, (_, i) => {
      const rr = 1000 + 90 * Math.sin(i / 3 + k) + 40 * Math.sin(i * i + k);
      return [i, 300 + gain * (rr - 1000) + 6 * Math.sin(i * 7.3 + k * 1.7), rr, 250];
    });
    return { floor: { ok: true, delayMs: median(bins.map((b) => b[1])) + gain * 400 * Math.sin(k) }, bins: bins.map((b) => [b[0], b[1], b[2] + 400 * Math.sin(k), b[3]]) };
  };
  const follows = judgeHeart(Array.from({ length: 24 }, (_, k) => heartUnit(k, 0.07)));
  ok(follows.inside.status === 'PASS' && near(follows.inside.result.msPer100msRr, 7, 1), 'a delay that follows RR passes, and its slope returns');
  ok(follows.between.status === 'PASS' && follows.halves.status === 'PASS', 'the level between units follows RR, and the halves agree');
  const flat = judgeHeart(Array.from({ length: 24 }, (_, k) => heartUnit(k, 0)));
  ok(flat.inside.status === 'FAIL' && flat.between.status === 'FAIL', 'a delay that ignores RR fails both claims');
  ok(judgeHeart(Array.from({ length: 5 }, (_, k) => heartUnit(k, 0.07))).inside.status === 'UNDERPOWERED', 'five units decide nothing about the heart');
  ok(judgeHeart([{ floor: { ok: true, delayMs: 1 } }]).inside.status === 'NOT_RUN', 'a unit without bins is not examined');
  ok(near(signP(5, 5), 0.0625, 1e-12) && near(signP(2, 4), 1, 1e-12), 'the sign test is exact');
  const beats = Array.from({ length: 900 }, (_, i) => i * 1000 + 100 * Math.sin(i / 5));
  const bin = delayBins(
    beats,
    beats.map((x, i) => x + 300 + (i === 10 ? 400 : 0)),
    { shift: 0, delayMs: 300 }
  );
  ok(bin.length === 3 && near(bin[0][1], 300, 1e-6) && bin.reduce((a, b) => a + b[3], 0) === 898, 'the bins hold the delay, and one false foot leaves them');
  ok(
    bin.every((b) => b.length === 5 && near(b[4], 0, 1e-6)),
    'a bin of one fixed delay holds a MAD of zero'
  );
  const rnd = seeded(7);
  let clock = 0;
  const heart = Array.from({ length: 9000 }, () => (clock += 900 + 200 * rnd()));
  const spread = hourSpreads(
    heart,
    heart.map((x) => x + 300 + 20 * rnd()),
    { shift: 0, delayMs: 310 }
  );
  ok(spread.length === 3 && spread.every((h) => h[2] < 15 && h[3] > 60), 'an hour reads the spread of the delay, and a foot 37 beats later spreads past the limit');
  const nightsOf = (n, iqrMs, controlMs) => Array.from({ length: n }, (_, k) => ({ night: `n${k}`, floor: { ok: true }, hours: [0, 1, 2].map((h) => [h, 900, iqrMs, controlMs]) }));
  ok(judgeHours(nightsOf(24, 15, 400)).status === 'PASS', 'nights of tight hours pass the hour rule');
  ok(judgeHours(nightsOf(24, 90, 400)).status === 'FAIL', 'nights of wide hours fail it');
  ok(judgeHours(nightsOf(24, 15, 20)).status === 'UNKNOWN', 'a control that passes too leaves no verdict');
  ok(judgeHours(nightsOf(5, 15, 400)).status === 'UNDERPOWERED' && judgeHours([]).status === 'NOT_RUN', 'five nights decide nothing, and no night is not a pass');
  /* One heart, one steady delay, and an index axis that walks `walkMs` each hour. */
  const axisNight = (k, walkMs) => {
    const index = heart.map((x) => x + (walkMs * x) / HOUR_MS),
      feet = heart.map((x) => x + 300 + 20 * rnd()),
      a = beatDelay(heart, feet),
      b = beatDelay(index, feet);
    return { night: `n${k}`, floor: a, hours: a.ok ? hourSpreads(heart, feet, a) : [], index: b, indexHours: hourSpreads(index, feet, b.ok ? b : a), gapMs: [0, walkMs] };
  };
  const walked = judgeAxis(Array.from({ length: 22 }, (_, k) => axisNight(k, 90)));
  ok(walked.status === 'PASS' && near(walked.result.gain.medianMs, 35, 8) && walked.result.index.silent === 22, 'an index axis that walks 90 ms an hour widens the hour, and no shift stands clear');
  ok(walked.result.counter.passing === 22, 'the counter axis holds on every planted night');
  const still = judgeAxis(Array.from({ length: 22 }, (_, k) => axisNight(k, 0)));
  ok(still.status === 'FAIL' && still.reason.includes('does not widen'), 'two equal axes give no reason to prefer one');
  const lost = judgeAxis([...Array.from({ length: 21 }, (_, k) => axisNight(k, 90)), { ...axisNight(21, 90), index: { ok: false }, indexHours: [] }]);
  ok(lost.result.paired === 21 && lost.result.index.silent === 22 && lost.population.checked === 22, 'a night without an index hour stays in the count and leaves the pair');
  ok(judgeAxis([]).status === 'NOT_RUN' && judgeAxis([axisNight(0, 90)]).status === 'UNDERPOWERED', 'one night decides nothing about the axis');
  const col = deviceColumn('Phone timestamp;sensor timestamp [ns];x\na;1000000;1\na;;1\na;3000000;1\n');
  ok(col.length === 3 && col[0] === 1 && Number.isNaN(col[1]) && col[2] === 3, 'a blank device cell is absent and keeps its row');
  ok(deviceTimes([0.5, 2], col).length === 1, 'a beat beside a blank stamp leaves the train');
  ok(deviceColumn('a;b\n1;2\n') === null, 'a file without the counter column refuses');
  ok(nextDay('2026-12-31') === '2027-01-01', 'the next folder crosses a year');
  /* the floor band on nights after the rule */
  const bandUnit = (k, o = {}) => ({
    night: o.night ?? `2026-12-${20 + k}`,
    floor: o.silent ? { ok: false } : { ok: true, delayMs: o.delayMs ?? 300 + k },
    lines: { ecg: { spanMin: 400, madMs: 1 }, ppg: { spanMin: o.spanMin ?? 400, madMs: o.madMs ?? 3 } }
  });
  const bandOf = (list) => judgeBand(list, { at: '2026-12-19T00:00:00Z' });
  const six = (o) => Array.from({ length: 6 }, (_, k) => bandUnit(k, typeof o === 'function' ? o(k) : o));
  ok(bandOf(six()).status === 'PASS', 'six fit units with one delay pass the band');
  ok(bandOf(six((k) => ({ delayMs: 300 + 200 * k }))).status === 'FAIL', 'a delay that moves by 200 ms from unit to unit fails the band');
  ok(bandOf(six({ night: '2026-12-19' })).status === 'NOT_RUN', 'a night from before the rule is not judged');
  ok(bandOf(six().slice(0, 3)).status === 'UNDERPOWERED', 'three fit units are too few');
  const mixed = bandOf([...six(), ...six((k) => ({ madMs: 40, delayMs: 300 + 200 * k }))]);
  ok(
    mixed.status === 'PASS' && mixed.result.unfitUnits === 6 && mixed.result.unfitMedianAbsDifferenceMs > 90 && mixed.population.excluded === 6,
    'an unfit unit leaves the spread of the fit ones alone, and the verdict counts it'
  );
  ok(bandOf(six({ spanMin: 20 })).status === 'NOT_RUN', 'a line of 20 min makes its unit unfit');
  ok(bandOf([...six().slice(0, 4), ...six({ silent: true })]).status === 'UNKNOWN', 'a band whose fit units mostly refuse a delay is not passed on the rest');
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
    const heart = judgeHeart(units, { evidence: [TOOL, SAVED || DIR] });
    const hours = judgeHours(units, { evidence: [TOOL, SAVED || DIR] });
    const axis = judgeAxis(units, { evidence: [TOOL, SAVED || DIR] });
    const band = judgeBand(units, { evidence: [TOOL, SAVED || DIR] });
    if (JSON_OUT) console.log(JSON.stringify({ units, refused, population, verdict, heart, hours, axis, band }));
    else {
      const r = verdict.result;
      console.log(`${units.length} unit(s); ${refused.length} night(s) gave none`);
      const why = new Map();
      for (const x of refused) why.set(x.reason, why.has(x.reason) ? why.get(x.reason) + 1 : 1);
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
      for (const v of Object.values(heart)) printVerdict(v);
      printVerdict(hours);
      printVerdict(axis);
      printVerdict(band);
    }
    process.exitCode = verdict.status === 'PASS' ? 0 : verdict.status === 'FAIL' ? 1 : 2;
  }
}
