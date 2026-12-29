#!/usr/bin/env node
/*
 * tools/breathing-source-score.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * WHICH BREATHING RATE AGREES WITH THE BREATHS OF THE CPAP FLOW, one source at a time?
 * Brief: briefs/INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md §4.3, step 1. No neural network is in this step.
 *
 *   node tools/breathing-source-score.mjs --score DIR --plan FILE [--cpap DIR] [--cache DIR] [--json]
 *   node tools/breathing-source-score.mjs --tune DIR --plan FILE --cpap DIR --night YYYYMMDD --clock FILE
 *   node tools/breathing-source-score.mjs --verdict-sample | --selftest
 *
 * THREE THINGS THIS TOOL MUST NOT DO.
 *   1 · Read a night before the plan holds its stamps. `--score` runs the check of `tools/pre-statement-stamp.mjs`
 *       on the plan, so an edited plan refuses too.
 *   2 · Read a night outside the two dates of the plan. The plan holds the lines `Oldest open night: YYYY-MM-DD`
 *       and `Newest open night: YYYY-MM-DD`. Each night after the second date stays closed for a later step.
 *   3 · Take the CPAP clock from a match of chest movement against flow. Such an offset helps the chest source.
 *       The offset comes from the clock file of the night, which holds direct reads of the CPAP clock.
 *
 * ONE WINDOW is five minutes of the wall clock, as in `tools/combinator.mjs`, whose readers give each source.
 * THE REFERENCE is `RespAccAnalysis.referenceEpochs` over the raw flow: 60 over the median breath period, against
 * the count of breaths. The two must agree within 1 per minute, or the window has no reference.
 *
 * THE UNIT IS THE NIGHT. Each figure is one value for each night, then the mean over nights (the bias takes the
 * median). Each interval comes from draws of whole nights.
 *
 * WRITES: with `--cache DIR` one file for each night, in the directory that the caller names. Nothing else.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgv, isCliEntry } from './argv-guard.mjs';
import { mean, median } from './breathing-rate-study.mjs';
import { seeded } from './combinator-core.mjs';
import { WIN_MS, corpus, makeRealm, readNight } from './combinator.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { verify } from './pre-statement-stamp.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitForAll } from './verdict-exit.mjs';

const TOOL = 'tools/breathing-source-score.mjs';
/* The CPAP machine names a night folder with eight digits and no hyphen. */
const CPAP_NIGHT = { re: /^\d{8}$/ };
const BRIEF = 'briefs/INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md';
const finite = Number.isFinite;

/** Each source, and the recording that it reads. */
export const SOURCES = { 'chest-acc': 'acc', 'ecg-amplitude': 'ecg', 'ecg-rsa': 'ecg', 'verity-rsa': 'verity', 'ring-rsa': 'ring' };
export const CHEST = 'chest-acc';
const kindOf = (s) => SOURCES[s];

/** The numbers of the method. The plan states each one. */
export const REF = Object.freeze({ MAX_DIFF: 1, LO: 6, HI: 36, MIN_SHARE: 0.5 });
export const FLOOR = Object.freeze({ ANSWERS: 0.8, BIAS: 1, WITHIN2: 0.8, WITHIN2_LOW: 0.7, GAIN_LOW: 0 });
export const NIGHT_WINDOWS = 24;
export const MIN_NIGHTS = 30;
export const PART_WINDOWS = 6;
export const PART_NIGHTS = 12;
/** A part that holds less than this share of the windows does not lead the decision. */
export const PART_SHARE = 0.05;
export const BOOT = 2000;
export const SEED = 20261222;
/** A recording below this size gives no source: the floor of `readNight`. */
const SMALLEST = 200000;
const CLOCK_FILE = 'Tepna_CPAPCLOCK.json';
const CLOCK_SCHEMA = 'tepna.cpap-clock/1';

/* ── the plan ──────────────────────────────────────────────────────────────────────────────────── */
/** Pure: the two dates of the plan, as night keys, or the reason why it has none. */
export function planDates(text) {
  const at = (label) => [...text.matchAll(new RegExp('^' + label + ': (\\d{4})-(\\d{2})-(\\d{2})\\s*$', 'gm'))].map((m) => m[1] + m[2] + m[3]);
  const from = at('Oldest open night'),
    to = at('Newest open night');
  if (from.length !== 1 || to.length !== 1) return { ok: false, reason: 'the plan must state each of its two dates once' };
  if (from[0] > to[0]) return { ok: false, reason: 'the two dates of the plan are in the wrong order' };
  return { ok: true, reason: null, from: from[0], to: to[0] };
}

/** The reason why a scoring run is not allowed, or `null`. The stamps must fit the bytes of the plan. */
export function planRefusal(file, check = verify) {
  if (!existsSync(file)) return 'the plan does not exist';
  const { verdict } = check([file]);
  return verdict.status === 'PASS' ? null : 'the stamps of the plan do not verify (' + verdict.status + ': ' + verdict.reason + '), so the tool reads no night';
}

/* ── the CPAP clock ────────────────────────────────────────────────────────────────────────────── */
/**
 * Pure: how many ms to take from an SD stamp to reach the wall clock of the box, from the clock file.
 * host UTC = SD civil − deviceZone − offset, and the box writes its captures in its own civil time.
 */
export function clockShift(j) {
  if (!j || j.schema !== CLOCK_SCHEMA) return { ms: null, why: 'no-clock-file' };
  if (!finite(j.offsetSec)) return { ms: null, why: 'no-measured-offset' };
  if (!finite(j.deviceZoneMin) || !finite(j.hostZoneMin)) return { ms: null, why: 'no-zone' };
  return { ms: (j.deviceZoneMin - j.hostZoneMin) * 60000 + j.offsetSec * 1000, why: null };
}

/* ── which nights ──────────────────────────────────────────────────────────────────────────────── */
/**
 * Pure: the nights that the plan opens and that hold what the score needs. `have` gives for each night
 * `{ ecg, acc, flow, clock }`. A night before a change of the zone of the box can hold two wall clocks, so it leaves.
 */
export function openNights(have, { from, to }) {
  /* A closed night gives its name and nothing else, so the zone of the last open night has no witness after it. */
  const all = Object.keys(have).sort(),
    open = [],
    out = {};
  const drop = (why) => (out[why] = (Object.hasOwn(out, why) ? out[why] : 0) + 1);
  for (const [i, d] of all.entries()) {
    if (d < from) continue;
    if (d > to) {
      drop('closed-by-the-plan');
      continue;
    }
    const h = have[d];
    if (!h.ecg || !h.acc) drop('no-chest-strap');
    else if (!h.flow) drop('no-flow');
    else if (clockShift(h.clock).ms === null) drop(clockShift(h.clock).why);
    else {
      const next = all.slice(i + 1).find((x) => x <= to && have[x].clock && finite(have[x].clock.hostZoneMin));
      if (next && have[next].clock.hostZoneMin !== h.clock.hostZoneMin) drop('zone-change');
      else open.push(d);
    }
  }
  return { open, out };
}

/* ── the reference ─────────────────────────────────────────────────────────────────────────────── */
/**
 * The breaths of the raw flow, one value for each whole window of the wall clock.
 * @returns {Map<number, {rate: number|null, why: string|null}>}
 */
export function flowWindows(A, flow, fs, startMs) {
  const first = Math.ceil(startMs / WIN_MS),
    skip = Math.round(((first * WIN_MS - startMs) / 1000) * fs),
    sec = WIN_MS / 1000,
    out = new Map();
  if (flow.length - skip < sec * fs) return out;
  const r = A.referenceEpochs(flow.subarray(skip), fs, sec, sec);
  for (let i = 0; i < r.rrMedian.length; i++) {
    const a = r.rrMedian[i],
      b = r.rrCount[i];
    let why = null;
    if (!finite(a) || !finite(b)) why = 'few-breaths';
    else if (Math.abs(a - b) > REF.MAX_DIFF) why = 'estimators-disagree';
    else if (a < REF.LO || a > REF.HI) why = 'out-of-band';
    out.set(first + i, { rate: why ? null : a, why });
  }
  return out;
}

/** Pure: one row for each flow window of a night, with the value of each source, or `null`. */
export function nightRows(table, flow) {
  const get = (s, w) => (table[s] && Object.hasOwn(table[s], w) ? table[s][w] : null);
  return [...flow].map(([w, f]) => {
    const m = get('motion', w),
      p = get('posture', w);
    return {
      w,
      ref: f.rate,
      why: f.why,
      moved: m ? m.moved : null,
      pos: p ? p.pos : null,
      v: Object.fromEntries(
        Object.keys(SOURCES).map((s) => {
          const o = get(s, w);
          return [s, o && finite(o.v) ? o.v : null];
        })
      )
    };
  });
}

/* ── the score of one source. PURE ─────────────────────────────────────────────────────────────── */
/** The middle 95 % of `stat` over draws of whole nights. */
export function interval(nights, stat, { boot = BOOT, seed = SEED } = {}) {
  if (nights.length < 2) return null;
  const rnd = seeded(seed),
    got = [];
  for (let b = 0; b < boot; b++) got.push(stat(Array.from(nights, () => nights[Math.floor(rnd() * nights.length)])));
  got.sort((a, b) => a - b);
  return [got[Math.floor(0.025 * boot)], got[Math.ceil(0.975 * boot) - 1]];
}

/**
 * One source against the reference. A night counts for the answers when it holds `minWindows` reference windows
 * and a recording of that device. It counts for the error when `minWindows` of them have a value.
 * The constant of a night is the median, over the OTHER nights, of the median reference rate of each night. In a
 * part it reads the windows of that part only, so a constant that knows the part is what a source must beat.
 */
export function scoreSource(nights, source, { keep = null, minWindows = NIGHT_WINDOWS, boot = BOOT } = {}) {
  const refs = nights.map((n) => n.rows.filter((r) => r.ref !== null && (!keep || keep(r)))),
    mid = refs.map((r) => (r.length >= minWindows ? median(r.map((x) => x.ref)) : null)),
    asked = [],
    scored = [],
    diffs = [];
  let absent = 0;
  for (const [i, n] of nights.entries()) {
    if (mid[i] === null) continue;
    if (!n.recorded[kindOf(source)]) {
      absent++;
      continue;
    }
    const pairs = refs[i].filter((r) => r.v[source] !== null);
    asked.push(pairs.length / refs[i].length);
    const others = mid.filter((m, j) => j !== i && m !== null);
    if (pairs.length < minWindows || !others.length) continue;
    const c = median(others),
      d = pairs.map((r) => r.v[source] - r.ref);
    diffs.push(...d);
    scored.push({
      n: d.length,
      bias: mean(d),
      within2: mean(d.map((x) => +(Math.abs(x) <= 2))),
      over3: mean(d.map((x) => +(Math.abs(x) > 3))),
      mae: mean(d.map(Math.abs)),
      gain: mean(pairs.map((r) => Math.abs(c - r.ref))) - mean(d.map(Math.abs))
    });
  }
  const over = (key, stat) => {
    const f = (l) => stat(l.map((x) => x[key]));
    return scored.length ? { value: f(scored), ci: interval(scored, f, { boot }) } : { value: null, ci: null };
  };
  const m = diffs.length ? mean(diffs) : null,
    sd = diffs.length > 1 ? Math.sqrt(diffs.reduce((a, x) => a + (x - m) ** 2, 0) / (diffs.length - 1)) : null;
  return {
    source,
    asked: asked.length,
    absent,
    nights: scored.length,
    windows: diffs.length,
    answers: asked.length ? mean(asked) : null,
    bias: over('bias', median),
    within2: over('within2', mean),
    over3: over('over3', mean),
    mae: over('mae', mean),
    gain: over('gain', mean),
    limits: sd === null ? null : [m - 1.96 * sd, m + 1.96 * sd]
  };
}

/** Pure: the two gates that a part also reads. */
export const meetsW = (s) => s.within2.value >= FLOOR.WITHIN2 && !!s.within2.ci && s.within2.ci[0] >= FLOOR.WITHIN2_LOW;
export const meetsC = (s) => !!s.gain.ci && s.gain.ci[0] > FLOOR.GAIN_LOW;

/** Pure: the status of one source, with the name of each missed gate. */
export function judge(s, { refShare }) {
  const none = { missed: [] };
  if (refShare === null) return { ...none, status: 'NOT_RUN', reason: 'no window with a flow' };
  if (refShare < REF.MIN_SHARE) return { ...none, status: 'UNKNOWN', reason: 'the flow gives a reference in under half of its windows' };
  if (s.nights < MIN_NIGHTS) return { ...none, status: 'UNDERPOWERED', reason: s.nights + ' scored nights, and the plan asks for ' + MIN_NIGHTS };
  const missed = [];
  if (!(s.answers >= FLOOR.ANSWERS)) missed.push('A');
  if (!(Math.abs(s.bias.value) <= FLOOR.BIAS)) missed.push('B');
  if (!meetsW(s)) missed.push('W');
  if (!meetsC(s)) missed.push('C');
  return { missed, status: missed.length ? 'SHORTFALL' : 'PASS', reason: missed.length ? 'gates missed: ' + missed.join(', ') : null };
}

/* ── the splits and the decision. PURE ─────────────────────────────────────────────────────────── */
const POSTURES = ['supine', 'lateral', 'prone', 'upright'];
export const PARTS = [
  { name: 'still', keep: (r) => r.moved === false },
  { name: 'moved', keep: (r) => r.moved === true },
  ...POSTURES.map((p) => ({ name: p, keep: (r) => r.pos === p })),
  { name: 'rate under 8', keep: (r) => r.ref < 8 },
  { name: 'rate 8 to 12', keep: (r) => r.ref >= 8 && r.ref < 12 },
  { name: 'rate 12 to 20', keep: (r) => r.ref >= 12 && r.ref <= 20 },
  { name: 'rate over 20', keep: (r) => r.ref > 20 }
];

/**
 * Pure: is step 2 (the neural network) worth a study? The four lines of the plan, in its order.
 * `whole` is the judged score of each source. `parts` holds, for each part, its share of the reference windows
 * and the score of each source in it.
 */
export function decide(whole, parts) {
  const no = (reason) => ({ step2: 'no-decision', reason });
  const chest = whole[CHEST];
  if (!['PASS', 'SHORTFALL'].includes(chest.status)) return no('the chest acceleration has the status ' + chest.status);
  const lead = parts.filter((p) => p.share >= PART_SHARE),
    thin = lead.filter((p) => p.scores[CHEST].nights < PART_NIGHTS),
    miss = lead.filter((p) => !thin.includes(p) && !meetsW(p.scores[CHEST]));
  if (chest.status === 'PASS' && !miss.length)
    return thin.length
      ? no('too few nights in: ' + thin.map((p) => p.name).join(', '))
      : { step2: 'not-necessary', reason: 'the chest acceleration passes, and it meets gate W in each part that leads' };
  /* The windows of the miss: the parts that miss, or every window when no part does. */
  const others = Object.keys(SOURCES).filter((s) => s !== CHEST),
    places = miss.length ? miss.map((p) => ({ name: p.name, scores: p.scores, need: PART_NIGHTS })) : [{ name: 'all windows', scores: whole, need: MIN_NIGHTS }];
  const good = places.flatMap((p) => others.filter((s) => p.scores[s].nights >= p.need && meetsC(p.scores[s])).map((s) => s + ' in ' + p.name));
  if (good.length) return { step2: 'recommend', reason: 'the chest acceleration misses, and a different source beats the constant there: ' + good.join(', ') };
  const few = places.flatMap((p) => others.filter((s) => p.scores[s].nights < p.need).map((s) => s + ' in ' + p.name));
  if (few.length) return no('the chest acceleration misses, and these have too few nights: ' + few.join(', '));
  return { step2: 'do-not-recommend', reason: 'the chest acceleration misses, and no different source beats the constant there' };
}

/** Pure: everything that the plan asks for, from the rows of each night. */
export function scoreAll(nights, { boot = BOOT } = {}) {
  const rows = nights.flatMap((n) => n.rows),
    ref = rows.filter((r) => r.ref !== null),
    share = (l) => (l.length ? l.filter((r) => r.ref === null).length / l.length : null);
  const why = {};
  for (const r of rows) if (r.why) why[r.why] = (Object.hasOwn(why, r.why) ? why[r.why] : 0) + 1;
  const refShare = rows.length ? ref.length / rows.length : null;
  const whole = Object.fromEntries(
    Object.keys(SOURCES).map((s) => {
      const x = scoreSource(nights, s, { boot });
      return [s, { ...x, ...judge(x, { refShare }) }];
    })
  );
  const parts = PARTS.map((p) => ({
    name: p.name,
    share: ref.length ? ref.filter(p.keep).length / ref.length : 0,
    scores: Object.fromEntries(Object.keys(SOURCES).map((s) => [s, scoreSource(nights, s, { keep: p.keep, minWindows: PART_WINDOWS, boot })]))
  }));
  return {
    nights: nights.length,
    flowWindows: rows.length,
    referenceWindows: ref.length,
    refShare,
    refused: why,
    refusedShare: { still: share(rows.filter((r) => r.moved === false)), moved: share(rows.filter((r) => r.moved === true)), unknown: share(rows.filter((r) => r.moved === null)) },
    whole,
    parts,
    decision: decide(whole, parts)
  };
}

/* ── verdicts ──────────────────────────────────────────────────────────────────────────────────── */
export function sourceVerdict(s, eligible, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'breathing-source-' + s.source,
    status: s.status,
    scope: 'internal',
    population: { eligible, checked: s.nights, excluded: eligible - s.nights },
    criterion: { name: 'gates of the plan that the source misses (A, B, W, C)', threshold: 0, unit: 'gates', direction: 'lte' },
    result: s.status === 'NOT_RUN' ? null : { missed: s.missed },
    evidence: [TOOL, BRIEF],
    reason: s.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

/* ── made-up nights ────────────────────────────────────────────────────────────────────────────── */
/** Nights with a slow walk of the rate. `of` gives the value of each source from the rate and a random number. */
export function madeUpNights(n, of, { seed = 3, windows = 80, absent = () => false, state = () => ({}) } = {}) {
  const rnd = seeded(seed),
    g = () => rnd() + rnd() + rnd() + rnd() - 2;
  return Array.from({ length: n }, (_, k) => {
    let rate = 14 + 3 * g();
    const rows = Array.from({ length: windows }, (_x, w) => {
      rate = Math.min(26, Math.max(7, rate + 0.8 * g()));
      const row = { w, ref: rate, why: null, moved: w % 4 === 0, pos: w < windows / 2 ? 'lateral' : 'supine', ...state(w, k) };
      row.v = Object.fromEntries(Object.keys(SOURCES).map((s) => [s, Object.hasOwn(of, s) ? of[s](rate, g, row) : 15 + 6 * g()]));
      return row;
    });
    return { night: 'n' + k, rows, recorded: Object.fromEntries(['acc', 'ecg', 'verity', 'ring'].map((kind) => [kind, !absent(kind, k)])) };
  });
}

/** The made-up night of the rehearsal: the box writes in UTC−5, and the CPAP clock is on UTC−4 and 1300 s ahead. */
const REHEARSAL = { night: '20260110', start: Date.UTC(2026, 0, 10, 23, 2, 30), sec: 2400, step: Date.UTC(2026, 0, 10, 23, 25), slow: 12, fast: 18, aheadMs: 4900000 };

/** An EDF file with one flow signal, in the 60 s records of the CPAP machine. */
function flowEdf(flow, fs, startMs) {
  const spr = 60 * fs,
    records = Math.floor(flow.length / spr),
    at = new Date(startMs).toISOString(),
    pad = (v, n) => String(v).padEnd(n),
    head = [
      pad('0', 8) + pad('X X X X', 80) + pad('Startdate X X X X', 80),
      pad(at.slice(8, 10) + '.' + at.slice(5, 7) + '.' + at.slice(2, 4), 8) + pad(at.slice(11, 19).replaceAll(':', '.'), 8),
      pad(512, 8) + pad('', 44) + pad(records, 8) + pad(60, 8) + pad(1, 4),
      pad('Flow.40ms', 16) + pad('', 80) + pad('L/s', 8) + pad(-2, 8) + pad(3, 8) + pad(-1000, 8) + pad(1500, 8) + pad('', 80) + pad(spr, 8) + pad('', 32)
    ].join(''),
    out = Buffer.alloc(512 + records * spr * 2);
  out.write(head, 'latin1');
  for (let i = 0; i < records * spr; i++) out.writeInt16LE(Math.round(flow[i] * 500), 512 + i * 2);
  return out;
}

/**
 * Write one made-up night as the files that the box and the CPAP machine write: the ECG and the acceleration of a
 * chest strap, the pulse of an armband and of a ring, the raw flow, and the clock file. One breath moves all of
 * them, so each window has a known rate.
 */
export function writeRehearsal(dir) {
  const { night, start, sec, step, slow, fast, aheadMs } = REHEARSAL,
    captures = join(dir, 'captures'),
    cpap = join(dir, 'cpap'),
    breath = (s) => {
      const before = (step - start) / 1000;
      return (2 * Math.PI * (Math.min(s, before) * slow + Math.max(0, s - before) * fast)) / 60;
    },
    stamp = (s) => new Date(start + Math.round(s * 1000)).toISOString().slice(0, 23),
    name = (kind) => join(captures, 'Polar_H10_MADEUP_20260110_230230_' + kind + '.txt');
  mkdirSync(captures, { recursive: true });
  mkdirSync(join(cpap, night), { recursive: true });

  /* 75 beats a minute. At 60, the amplitude rate of ECGDex gives 6 for 18 breaths: a defect of the node, not of the reader. */
  const beats = [];
  for (let s = 0.5; s < sec; s += 0.8 + 0.04 * Math.sin(breath(s))) beats.push(s);
  const ecg = ['Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]'];
  for (let i = 0, b = 0; i < sec * 130; i++) {
    const s = i / 130;
    while (b < beats.length - 1 && beats[b + 1] - s < s - beats[b]) b++;
    const d = s - beats[b],
      r = 1000 * (1 + 0.15 * Math.sin(breath(beats[b]))) * Math.exp(-((d / 0.012) ** 2)),
      t = 200 * Math.exp(-(((d - 0.25) / 0.04) ** 2));
    ecg.push(stamp(s) + ';' + Math.round(s * 1e9) + ';' + (s * 1000).toFixed(3) + ';' + Math.round(r + t));
  }
  writeFileSync(name('ECG'), ecg.join('\n') + '\n');

  const acc = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'];
  for (let i = 0; i < sec * 50; i++) {
    const s = i / 50,
      tilt = 0.03 * Math.sin(breath(s));
    acc.push(stamp(s) + ';' + Math.round(s * 1e9) + ';' + Math.round(1000 * Math.sin(tilt)) + ';' + (i % 3) + ';' + Math.round(1000 * Math.cos(tilt)));
  }
  writeFileSync(name('ACC'), acc.join('\n') + '\n');

  /* One pulse follows each beat. The armband gives three channels and the ambient light, and the ring gives one channel. */
  const pulse = (file, fs, delay, header, row) => {
    const out = [header];
    for (let i = 0, b = 0; i < sec * fs; i++) {
      const s = i / fs;
      while (b < beats.length - 1 && beats[b + 1] + delay <= s) b++;
      const d = s - beats[b] - delay;
      out.push(stamp(s) + ';' + Math.round(s * 1e9) + ';' + row(d < 0 ? 0 : (d / 0.12) * Math.exp(1 - d / 0.12)));
    }
    writeFileSync(join(captures, file), out.join('\n') + '\n');
  };
  const optical = (p) => [0, 9000, 17000].map((dc) => Math.round(-500000 - dc + 2000 * p)).join(';') + ';-650690;';
  pulse('Polar_VeritySense_MADEUP_20260110_230230_PPG.txt', 55, 0.25, 'Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient', optical);
  pulse('O2Ring-S_MADEUP_20260110_230230_PPG.txt', 125, 0.3, 'Phone timestamp;sensor timestamp [ns];channel 0', (p) => Math.round(100 + 60 * p));

  const flow = Float64Array.from({ length: sec * 25 }, (_, i) => 0.4 * Math.sin(breath(i / 25)));
  writeFileSync(join(cpap, night, night + '_230230_BRP.edf'), flowEdf(flow, 25, start + aheadMs));
  writeFileSync(join(cpap, night, CLOCK_FILE), JSON.stringify({ schema: CLOCK_SCHEMA, offsetSec: 1300, deviceZoneMin: -240, hostZoneMin: -300 }));
  return { captures, cpap };
}

export function verdictSample() {
  const s = scoreSource(madeUpNights(40, { [CHEST]: (r, g) => r + 0.5 * g() }), CHEST, { boot: 200 });
  return sourceVerdict({ ...s, ...judge(s, { refShare: 1 }) }, 40, {
    commit: null,
    commitReason: '--verdict-sample: made-up nights, no code identity claimed',
    at: '2026-12-22T00:00:00Z'
  });
}

/* ── the files ─────────────────────────────────────────────────────────────────────────────────── */
const flowFiles = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /_BRP\.edf$/.test(f))
        .sort()
        .map((f) => join(dir, f))
    : [];
const clockOf = (dir) => (existsSync(join(dir, CLOCK_FILE)) ? JSON.parse(readFileSync(join(dir, CLOCK_FILE), 'utf8')) : null);
const large = (files) => files.some((f) => statSync(f).size >= SMALLEST);

/** What each night holds. The tool looks into no folder of a closed night. */
export function inventory(groups, cpapDir, { from, to }) {
  return Object.fromEntries(
    Object.keys(groups).map((d) => {
      if (d < from || d > to) return [d, {}];
      const g = groups[d],
        dir = join(cpapDir, d);
      return [d, { ecg: large(g.ecg), acc: large(g.acc), flow: flowFiles(dir).length > 0, clock: clockOf(dir) }];
    })
  );
}

/** One night: the sources from the readers of the Combinator, and the breaths of each flow file. */
function oneNight(R, files, cpapDir, night, shiftMs) {
  const A = R.RespAccAnalysis,
    flow = new Map(),
    n = readNight(R, files, { night, smallest: SMALLEST });
  for (const f of flowFiles(join(cpapDir, night))) {
    const e = A.readEDF(new Uint8Array(readFileSync(f)), ['Flow.40ms']),
      s = e && e.signals && e.signals['Flow.40ms'];
    if (!s || !finite(e.startMs)) continue;
    for (const [w, o] of flowWindows(A, Float64Array.from(s.data), s.fs, e.startMs - shiftMs)) flow.set(w, o);
  }
  return { night, rows: nightRows(n.table, flow), recorded: Object.fromEntries(['acc', 'ecg', 'verity', 'ring'].map((k) => [k, large(files[k])])) };
}

/* ── print ─────────────────────────────────────────────────────────────────────────────────────── */
const f2 = (v) => (v === null || v === undefined ? 'none' : v.toFixed(2));
const withCi = (o) => f2(o.value) + (o.ci ? ' (' + f2(o.ci[0]) + ' to ' + f2(o.ci[1]) + ')' : '');
function printScore(r) {
  console.log(r.nights + ' nights · ' + r.flowWindows + ' flow windows · ' + r.referenceWindows + ' with a reference (' + f2(r.refShare) + ')');
  console.log('no reference: ' + JSON.stringify(r.refused) + ' · share still ' + f2(r.refusedShare.still) + ', moved ' + f2(r.refusedShare.moved) + ', state unknown ' + f2(r.refusedShare.unknown));
  const line = (s) =>
    s.nights +
    ' nights, ' +
    s.windows +
    ' windows · answers ' +
    f2(s.answers) +
    ' · bias ' +
    withCi(s.bias) +
    ' · within 2 ' +
    withCi(s.within2) +
    ' · over 3 ' +
    withCi(s.over3) +
    ' · error ' +
    withCi(s.mae) +
    ' · gain ' +
    withCi(s.gain);
  for (const s of Object.values(r.whole)) {
    console.log('\n' + s.source + ': ' + s.status + (s.reason ? ' · ' + s.reason : '') + (s.absent ? ' · device absent on ' + s.absent + ' nights' : ''));
    console.log('  ' + line(s) + ' · limits ' + (s.limits ? s.limits.map(f2).join(' to ') : 'none'));
  }
  for (const p of r.parts) {
    console.log('\npart ' + p.name + ' · share ' + f2(p.share));
    for (const s of Object.values(p.scores)) console.log('  ' + s.source + ': ' + (s.nights < PART_NIGHTS ? 'does not count · ' : '') + line(s));
  }
  console.log('\nA split by the reference rate also moves the bias by selection. The parts have no correction for their number.');
  console.log('step 2: ' + r.decision.step2 + ' · ' + r.decision.reason);
}

/* ── self-test: made-up signals only ───────────────────────────────────────────────────────────── */
function selftest() {
  let n = 0,
    bad = 0;
  const ok = (why, cond, detail) => {
    n++;
    if (cond) return;
    bad++;
    console.log('  ✗ ' + why + (detail === undefined ? '' : ' · ' + JSON.stringify(detail).slice(0, 400)));
  };
  const boot = 300;

  /* the plan */
  const text = 'x\nOldest open night: 2026-02-01\nNewest open night: 2026-02-10\n';
  ok('the plan gives its two dates', planDates(text).from === '20260201' && planDates(text).to === '20260210');
  ok('a plan with no date, two dates or a wrong order refuses', !planDates('x').ok && !planDates(text + text).ok && !planDates(text.replace('02-01', '03-01')).ok);
  const tmp = mkdtempSync(join(tmpdir(), 'bss-'));
  try {
    const f = join(tmp, 'plan.md');
    ok('no plan, no data', planRefusal(f) !== null);
    writeFileSync(f, text);
    ok('a plan without a stamp refuses, through the real check', planRefusal(f) !== null, planRefusal(f));
    ok('a plan whose stamps verify opens the data', planRefusal(f, () => ({ verdict: { status: 'PASS' } })) === null);
    ok('a check that could not look is not a pass', planRefusal(f, () => ({ verdict: { status: 'NOT_RUN' } })) !== null);
  } finally {
    rmSync(tmp, { recursive: true });
  }

  /* the clock */
  const clock = { schema: CLOCK_SCHEMA, offsetSec: 1300, deviceZoneMin: -240, hostZoneMin: -300 };
  ok('the shift holds the offset and the zone step', clockShift(clock).ms === 3600000 + 1300000);
  ok(
    'each absent part of the clock has its own name',
    clockShift(null).why === 'no-clock-file' && clockShift({ ...clock, offsetSec: null }).why === 'no-measured-offset' && clockShift({ ...clock, hostZoneMin: null }).why === 'no-zone'
  );

  /* the nights */
  const full = { ecg: true, acc: true, flow: true, clock };
  const summer = { ...full, clock: { ...clock, hostZoneMin: -240 } };
  const got = openNights(
    {
      20260131: full,
      20260201: summer,
      20260202: summer,
      20260203: full,
      20260204: { ...full, clock: null },
      20260205: { ...full, flow: false },
      20260206: { ...full, ecg: false },
      20260210: full,
      20260211: {},
      20260212: full
    },
    { from: '20260201', to: '20260210' }
  );
  ok('the plan opens its nights only, and a night before a zone change leaves', got.open.join() === '20260201,20260203,20260210', got);
  ok('each excluded night has a name', JSON.stringify(got.out) === JSON.stringify({ 'zone-change': 1, 'no-clock-file': 1, 'no-flow': 1, 'no-chest-strap': 1, 'closed-by-the-plan': 2 }), got.out);
  ok('the tool looks into no folder of a closed night', JSON.stringify(inventory({ 20260301: null }, '/absent', { from: '20260201', to: '20260210' })) === '{"20260301":{}}');

  /* the reference, through the shipped detector: the rate steps at a wall-clock boundary, and the file starts between two */
  const A = makeRealm().RespAccAnalysis,
    fs = 25,
    start = 1000 * WIN_MS + 77000,
    breath = (sec, rateAt) => {
      const x = new Float64Array(sec * fs);
      let ph = 0;
      for (let i = 0; i < x.length; i++) {
        ph += (2 * Math.PI * rateAt(start + (i / fs) * 1000, i / fs)) / 60 / fs;
        x[i] = 0.4 * Math.sin(ph);
      }
      return x;
    };
  const fw = flowWindows(
    A,
    breath(3600, (ms) => (ms < 1006 * WIN_MS ? 12 : 18)),
    fs,
    start
  );
  ok('whole windows only, on the wall clock', Math.min(...fw.keys()) === 1001 && fw.size === 11, [...fw.keys()]);
  ok('the rate steps in the window where the breaths step', Math.abs(fw.get(1005).rate - 12) < 0.3 && Math.abs(fw.get(1006).rate - 18) < 0.3, [...fw]);
  const uneven = flowWindows(
    A,
    breath(1500, (_ms, s) => (s % 60 < 40 ? 10 : 30)),
    fs,
    0
  );
  ok(
    'a window where the two estimators disagree has no reference, by name',
    [...uneven.values()].every((o) => o.rate === null && o.why === 'estimators-disagree'),
    [...uneven]
  );
  ok(
    'a fast artefact is out of the band',
    [
      ...flowWindows(
        A,
        breath(900, () => 45),
        fs,
        0
      ).values()
    ].every((o) => o.why === 'out-of-band')
  );
  ok(
    'a flat flow has few breaths, and never a rate of 0',
    [...flowWindows(A, new Float64Array(900 * fs), fs, 0).values()].every((o) => o.rate === null && o.why === 'few-breaths')
  );
  ok(
    'a file shorter than one window gives none',
    flowWindows(
      A,
      breath(200, () => 12),
      fs,
      start
    ).size === 0
  );

  /* the rehearsal: one made-up night, from its files to its rows */
  const home = mkdtempSync(join(tmpdir(), 'bss-night-'));
  try {
    const { captures, cpap } = writeRehearsal(home),
      { night, step, slow, fast } = REHEARSAL,
      { groups } = corpus(captures),
      dates = { from: '20260101', to: '20260131' },
      have = inventory(groups, cpap, dates),
      { open } = openNights(have, dates),
      R = makeRealm(),
      read = (shiftMs, files) => oneNight(R, files, cpap, night, shiftMs),
      flowAt = (shiftMs) => read(shiftMs, { ecg: [], acc: [], verity: [], ring: [] }),
      shift = clockShift(have[night].clock).ms,
      n = read(shift, groups[night]),
      bare = flowAt(shift),
      want = (r) => (r.w * WIN_MS < step ? slow : fast),
      wrong = (got, of) => got.rows.filter((r) => !(Math.abs(of(r) - want(r)) < 1)).length;
    ok('the files of the night open it', open.join() === night, have);
    ok('seven whole windows, each with a reference at the known rate', n.rows.length === 7 && wrong(n, (r) => r.ref) === 0, n.rows);
    for (const s of Object.keys(SOURCES))
      ok(
        s + ' gives the known rate in each window',
        n.rows.every((r) => r.v[s] !== null) && wrong(n, (r) => r.v[s]) === 0,
        n.rows.map((r) => r.v[s])
      );
    ok(
      'a source with no recording gives null, and the night says so',
      bare.rows.length === 7 && bare.rows.every((r) => r.moved === null && Object.keys(SOURCES).every((s) => r.v[s] === null)) && Object.values(bare.recorded).every((x) => x === false),
      bare
    );
    /* The armband and the ring give the same rate here, so a mixed-up file shows only when one is absent. */
    const noRing = read(shift, { ecg: [], acc: [], verity: groups[night].verity, ring: [] });
    ok(
      'a night with the armband alone gives the armband rate, and null for each other source',
      noRing.rows.length === 7 &&
        noRing.rows.every((r) => Object.keys(SOURCES).every((s) => (r.v[s] !== null) === (s === 'verity-rsa'))) &&
        noRing.recorded.verity === true &&
        noRing.recorded.ring === false,
      noRing
    );
    const counts = Object.keys(SOURCES).map((s) => scoreSource([noRing], s, { boot, minWindows: 5 }));
    ok(
      'the score counts that night as asked for the armband, and as absent for each other source',
      counts.every((c) => (c.source === 'verity-rsa' ? c.asked === 1 && c.absent === 0 : c.asked === 0 && c.absent === 1)),
      counts
    );
    const scored = scoreAll([n], { boot });
    ok(
      'the rows of the files go through the score, and one night gives no decision',
      scored.referenceWindows === 7 && scored.decision.step2 === 'no-decision' && Object.values(scored.whole).every((s) => s.status === 'UNDERPOWERED'),
      scored.decision
    );
    ok(
      'a still night has a motion state and a posture',
      n.rows.every((r) => r.moved === false && r.pos !== null),
      n.rows
    );
    ok('a clock step with the wrong sign shares no window with the strap', flowAt(-shift).rows.length > 0 && !flowAt(-shift).rows.some((r) => n.rows.some((x) => x.w === r.w)));
    ok('a clock step without the zone misses the known rate', wrong(flowAt(shift - 3600000), (r) => r.ref) > 0);
    ok('a clock step without the offset misses the known rate', wrong(flowAt(3600000), (r) => r.ref) > 0);
  } finally {
    rmSync(home, { recursive: true });
  }

  /* the rows */
  const rows = nightRows(
    { 'chest-acc': { 5: { v: 14, cover: 1 }, 6: { v: null, cover: 0.2 } }, motion: { 5: { moved: true, cover: 1 } }, posture: { 5: { pos: 'lateral', cover: 1 } } },
    new Map([5, 6].map((w) => [w, { rate: 13, why: null }]))
  );
  ok(
    'a row holds each source, and an absent value is null',
    rows[0].v[CHEST] === 14 && rows[0].v['ecg-rsa'] === null && rows[1].v[CHEST] === null && rows[1].moved === null && rows[0].pos === 'lateral',
    rows
  );

  /* the gates */
  const made = (f, o) => {
    const s = scoreSource(madeUpNights(40, { [CHEST]: f }, o), CHEST, { boot });
    return { ...s, ...judge(s, { refShare: 1 }) };
  };
  ok('a good source passes', made((r, g) => r + 0.5 * g()).status === 'PASS');
  ok(
    'a bias of 1.5 misses gate B alone',
    made((r, g) => r + 1.5 + 0.1 * g()).missed.join() === 'B',
    made((r, g) => r + 1.5 + 0.1 * g())
  );
  ok('a source that answers half of the windows misses gate A alone', made((r, _g, row) => (row.w % 2 ? r : null)).missed.join() === 'A');
  ok('a constant misses gate C', made(() => 14).missed.includes('C'));
  ok('a wide spread misses gate W', made((r, g) => r + 5 * g()).missed.includes('W'));
  const few = scoreSource(madeUpNights(40, { [CHEST]: (r) => r }, { absent: (_k, i) => i > 28 }), CHEST, { boot });
  ok('29 nights are too few, and a night without the device is not a miss', judge(few, { refShare: 1 }).status === 'UNDERPOWERED' && few.absent === 11 && few.answers === 1, few);
  ok('a poor reference gives UNKNOWN before any gate', judge(few, { refShare: 0.49 }).status === 'UNKNOWN' && judge(few, { refShare: null }).status === 'NOT_RUN');
  const flat = (rate, k) => ({ night: 'c' + k, recorded: { acc: true }, rows: Array.from({ length: 30 }, (_, w) => ({ w, ref: rate, v: { [CHEST]: rate } })) });
  ok('the constant of a night comes from the other nights', scoreSource([flat(10, 0), flat(20, 1), flat(20, 2)], CHEST, { boot }).gain.value === (10 + 5 + 5) / 3);
  ok('one night alone has no constant, so it has no score', scoreSource([flat(10, 0)], CHEST, { boot }).nights === 0);

  /* the decision */
  const run = (of, o) => scoreAll(madeUpNights(40, of, o), { boot }).decision;
  const clean = (r, g) => r + 0.4 * g(),
    lost = (r, g, row) => (row.moved ? 15 + 7 * g() : clean(r, g)),
    d1 = run({ [CHEST]: clean }),
    d2 = run({ [CHEST]: lost, 'ecg-rsa': clean }),
    d3 = run({ [CHEST]: lost });
  ok('line 1: the chest passes in each part, so step 2 is not necessary', d1.step2 === 'not-necessary', d1);
  ok('line 2: the chest fails in moved windows and the ECG holds the rate there', d2.step2 === 'recommend' && d2.reason.includes('ecg-rsa in moved'), d2);
  ok('line 3: the chest fails there and nothing else holds the rate', d3.step2 === 'do-not-recommend', d3);
  ok('line 4: too few nights give no decision', scoreAll(madeUpNights(20, { [CHEST]: clean }), { boot }).decision.step2 === 'no-decision');
  const thin = run({ [CHEST]: clean }, { state: (w, k) => ({ pos: k < 6 && w < 60 ? 'prone' : 'lateral' }) });
  ok('line 4: a part that leads with too few nights gives no decision', thin.step2 === 'no-decision' && thin.reason.includes('prone'), thin);
  const noise = scoreAll(madeUpNights(40, {}), { boot }).parts.find((p) => p.name === 'rate under 8' || p.name === 'rate 8 to 12');
  ok(
    'noise does not beat a constant that knows the rate part',
    Object.values(noise.scores).every((s) => !meetsC(s)),
    noise.scores[CHEST].gain
  );
  const one = scoreAll([{ night: 'n', recorded: {}, rows: [{ w: 0, ref: null, why: 'few-breaths', moved: false, pos: null, v: {} }] }], { boot });
  ok('the share of windows that the flow refuses is in the result', one.refusedShare.still === 1 && one.refusedShare.moved === null && one.refused['few-breaths'] === 1, one.refusedShare);

  /* the verdicts */
  const v = verdictSample();
  ok('the verdict sample passes with closed counts', v.status === 'PASS' && v.population.checked + v.population.excluded === v.population.eligible, v);
  ok('no window with a flow gives NOT_RUN', sourceVerdict({ source: CHEST, nights: 0, ...judge(few, { refShare: null }) }, 3, { commitReason: 'selftest' }).status === 'NOT_RUN');

  /* THE EXIT CODE, THROUGH THE REAL CLI: a run that examined nothing exits 2 and says so. */
  const cli = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { encoding: 'utf8', timeout: 60000 });
  ok('no directory could not look, and exits 2', cli.status === 2 && /could not look/.test(cli.stderr), { code: cli.status });
  /* THE EXIT CODE OF A SCORE, through the function that `main` returns: no night, and nights with no flow. */
  const noFlow = madeUpNights(14, { [CHEST]: (r) => r }, { windows: 0 });
  for (const [name, set] of [
    ['no night', []],
    ['14 nights with no flow', noFlow]
  ]) {
    const vs = Object.values(scoreAll(set).whole).map((s) => sourceVerdict(s, set.length, { commitReason: 'selftest' })),
      said = [],
      code = endOfScore(vs, (line) => said.push(line));
    ok(
      'a score over ' + name + ' could not look, and exits 2',
      vs.length > 0 && vs.every((x) => x.status === 'NOT_RUN') && code === 2 && said.length === vs.length && said.every((x) => /could not look/.test(x)),
      { code, statuses: vs.map((x) => x.status), said }
    );
  }
  ok('CONTROL: a score that passes exits 0 and says nothing', endOfScore([verdictSample()], () => ok('no line for a pass', false)) === 0);

  console.log(bad ? '✗ breathing-source-score selftest — ' + bad + ' of ' + n + ' assertions failed' : '✓ breathing-source-score selftest — all ' + n + ' assertions passed');
  return bad ? 1 : 0;
}

/* ── main ──────────────────────────────────────────────────────────────────────────────────────── */
const SPEC = { valued: ['--score', '--tune', '--plan', '--cpap', '--cache', '--night', '--clock'], boolean: ['--selftest', '--verdict-sample', '--json'] };

function main(argv) {
  const given = checkArgv(argv, SPEC);
  const refuse = (why) => {
    console.error(TOOL + ': ' + why);
    return 2;
  };
  if (!given.ok) return refuse(given.reason);
  const has = (f) => argv.includes(f),
    val = (f) => (has(f) ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const dir = val('--score') || val('--tune');
  if (!dir) {
    console.log('⊘ NOT RUN: no directory named. Give --score DIR --plan FILE. A skip is not a pass.');
    return refuse('could not look: no directory named');
  }
  const plan = val('--plan');
  if (!plan || !existsSync(plan)) return refuse('--plan must name the text of the plan');
  const dates = planDates(readFileSync(plan, 'utf8'));
  if (!dates.ok) return refuse(dates.reason);
  const cpapDir = val('--cpap') || join(dir, 'cpap', 'DATALOG');
  if (!existsSync(dir) || !existsSync(cpapDir)) return refuse('the captures or the CPAP directory do not exist');

  if (has('--tune')) {
    const night = val('--night'),
      clock = val('--clock');
    if (!night || !clock || !existsSync(clock)) return refuse('--tune needs --night, and --clock with a clock file');
    const shift = clockShift(JSON.parse(readFileSync(clock, 'utf8')));
    if (shift.ms === null) return refuse('the clock file gives no offset: ' + shift.why);
    if (!(night < dates.from)) return refuse('the tuning night must be older than each night of the plan');
    const { groups } = corpus(dir);
    if (!Object.hasOwn(groups, night)) return refuse('no recording of the tuning night');
    const got = oneNight(makeRealm(), groups[night], cpapDir, night, shift.ms);
    if (has('--json')) console.log(JSON.stringify(got));
    else {
      const ref = got.rows.filter((r) => r.ref !== null);
      console.log('tuning night · ' + got.rows.length + ' flow windows · ' + ref.length + ' with a reference. One night has no score, because the constant needs the other nights.');
      for (const s of Object.keys(SOURCES)) {
        const d = ref.filter((r) => r.v[s] !== null).map((r) => r.v[s] - r.ref);
        console.log('  ' + s + ': ' + d.length + ' windows · bias ' + f2(mean(d)) + ' · error ' + f2(mean(d.map(Math.abs))) + ' · within 2 ' + f2(mean(d.map((x) => +(Math.abs(x) <= 2)))));
      }
    }
    return 0;
  }

  const no = planRefusal(plan);
  if (no) return refuse(no);
  const { groups, close } = corpus(dir),
    flowBefore = snapshotNights(cpapDir, CPAP_NIGHT),
    have = inventory(groups, cpapDir, dates),
    { open, out } = openNights(have, dates),
    cache = val('--cache');
  if (cache) mkdirSync(cache, { recursive: true });
  const R = makeRealm(),
    nights = open.map((d, i) => {
      const c = cache ? join(cache, d + '.json') : null;
      if (c && existsSync(c)) return JSON.parse(readFileSync(c, 'utf8'));
      const n = oneNight(R, groups[d], cpapDir, d, clockShift(have[d].clock).ms);
      if (c) writeFileSync(c, JSON.stringify(n));
      console.error(i + 1 + ' of ' + open.length);
      return n;
    });
  const r = scoreAll(nights),
    verdicts = Object.values(r.whole).map((s) => sourceVerdict(s, open.length));
  /* The run takes about an hour, so both directories are listed again after it. A file that arrived in
     between changes the population that each number describes. */
  const say = has('--json') ? console.error : console.log,
    population = {
      captures: close(say),
      flow: populationVerdict(flowBefore, snapshotNights(cpapDir, CPAP_NIGHT), { tool: TOOL, evidence: [TOOL] })
    };
  say('population: ' + flowBefore.n + ' CPAP nights listed · ' + population.flow.status);
  const rule = ruleLine(population.flow);
  if (rule) say(rule);
  if (has('--json')) console.log(JSON.stringify({ excluded: out, ...r, verdicts, population }, null, 1));
  else {
    console.log('nights excluded: ' + JSON.stringify(out));
    printScore(r);
    for (const v of verdicts) console.log(JSON.stringify(v));
  }
  return endOfScore(verdicts);
}

/* The exit code of a score. Each NOT_RUN of this tool means that the run scored no window of that source:
   no night was open, or no window had a flow. So each one is a run that could not look. */
export function endOfScore(verdicts, say = console.error) {
  for (const v of verdicts) if (v.status === 'NOT_RUN') say(TOOL + ': could not look: ' + v.gate + ': ' + (v.reason || 'no window was scored'));
  return exitForAll(verdicts, { couldNotLook: true });
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
