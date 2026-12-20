#!/usr/bin/env node
/*
 * tools/event-stamp-side.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * DOES THE STAMP OF A DEVICE-SCORED BREATHING EVENT MARK ITS START OR ITS END?
 *
 * An `_EVE.edf` annotation carries one time and one duration. The EDF+ text says that the time is the
 * onset, and several readers here took it so. The flow channel of the same machine answers the
 * question, because both files share one clock: an apnea is a stretch with almost no flow.
 *
 * For each apnea with a duration D the tool takes the spread (standard deviation) of the flow in
 *   BEFORE  [stamp − D, stamp]      the event, if the stamp is its END
 *   AFTER   [stamp, stamp + D]      the event, if the stamp is its START
 * and divides each one by the spread in a base stretch, 50 s to 10 s before BEFORE starts. An event
 * "lies before the stamp" when BEFORE is below AFTER.
 *
 * THE BAR: a share of 0.9. Chance gives 0.5, and a stamp at the start gives a share near 0. The first
 * run on the local archive came before the bar, so there the result is a description. On another
 * device or another firmware it is a test.
 *
 * WHAT IT DOES NOT READ: a hypopnea that carries no duration has no stretch to compare. It stays in
 * the population as excluded, with that reason.
 *
 *   node tools/event-stamp-side.mjs --dir <card>/DATALOG [--json]
 *   node tools/event-stamp-side.mjs --selftest
 *   node tools/event-stamp-side.mjs --verdict-sample
 *
 * The output carries pooled figures and no night name.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/event-stamp-side.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The scoring minimum of an apnea, in seconds. */
const MIN_DUR_S = 10;
const BASE_FROM_S = 50;
const BASE_TO_S = 10;
/** A base stretch below this spread (L/s) holds no breathing to compare with. */
const MIN_BASE = 0.02;
const BAR = 0.9;
const MIN_EVENTS = 30;
const MIN_NIGHTS = 5;

const median = (a) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (x, n) => (x === null ? null : +x.toFixed(n));

/** The spread of `x[from, to)`, or null when the stretch is not fully inside the record. */
export function spread(x, from, to) {
  const a = Math.round(from),
    b = Math.round(to);
  if (a < 0 || b > x.length || b - a < 2) return null;
  let s = 0,
    q = 0;
  for (let i = a; i < b; i++) {
    s += x[i];
    q += x[i] * x[i];
  }
  const n = b - a;
  return Math.sqrt(Math.max(0, q / n - (s / n) ** 2));
}

/**
 * One event against the flow records of its night. `{ before, after }` are ratios to the base
 * stretch. `{ refused }` names why the event has no answer.
 */
export function sideOf(event, flows) {
  if (!Number.isFinite(event.tMs)) return { refused: 'no stamp' };
  if (!Number.isFinite(event.durSec) || event.durSec === 0) return { refused: 'no duration' };
  if (event.durSec < MIN_DUR_S) return { refused: 'shorter than the scoring minimum' };
  const D = event.durSec;
  for (const f of flows) {
    const s = (event.tMs - f.t0Ms) / 1000;
    const base = spread(f.x, (s - D - BASE_FROM_S) * f.fs, (s - D - BASE_TO_S) * f.fs);
    const before = spread(f.x, (s - D) * f.fs, s * f.fs);
    const after = spread(f.x, s * f.fs, (s + D) * f.fs);
    if (base === null || before === null || after === null) continue;
    if (base < MIN_BASE) return { refused: 'no breathing in the base stretch' };
    return { before: before / base, after: after / base };
  }
  return { refused: 'no flow record around the event' };
}

/** One row for each scored event of a night: its class, and its two ratios or its refusal. */
export const rowsOf = (night, id) => night.events.map((e) => ({ night: id, class: e.class, ...sideOf(e, night.flows) }));

/** The pooled figures over the rows of all nights. */
export function pool(rows) {
  const byClass = new Map(),
    refused = new Map(),
    kept = rows.filter((r) => !r.refused);
  for (const r of rows) if (r.refused) refused.set(r.refused, refused.has(r.refused) ? refused.get(r.refused) + 1 : 1);
  for (const r of kept) {
    if (!byClass.has(r.class)) byClass.set(r.class, []);
    byClass.get(r.class).push(r);
  }
  const share = (v) => v.filter((r) => r.before < r.after).length / v.length;
  return {
    eligible: rows.length,
    checked: kept.length,
    nights: new Set(kept.map((r) => r.night)).size,
    lowerBeforeShare: kept.length ? share(kept) : null,
    refused: Object.fromEntries([...refused].sort()),
    classes: Object.fromEntries(
      [...byClass].sort().map(([k, v]) => [
        k,
        {
          events: v.length,
          medianBefore: round(median(v.map((r) => r.before)), 2),
          medianAfter: round(median(v.map((r) => r.after)), 2),
          lowerBeforeShare: round(share(v), 3)
        }
      ])
    )
  };
}

export function judge(p, { evidence = [TOOL], at = null, unread = 0 } = {}) {
  const share = p.lowerBeforeShare;
  let status = 'PASS',
    reason = null;
  if (!p.checked) {
    status = 'NOT_RUN';
    reason = 'no scored apnea with a duration has flow around it';
  } else if (p.checked < MIN_EVENTS || p.nights < MIN_NIGHTS) {
    status = 'UNDERPOWERED';
    reason = `${p.checked} event(s) over ${p.nights} night(s); the question needs ${MIN_EVENTS} events over ${MIN_NIGHTS} nights`;
  } else if (share <= 1 - BAR) {
    status = 'FAIL';
    reason = 'the flow is low AFTER the stamp, so the stamp marks the start of the event';
  } else if (share < BAR) {
    status = 'FAIL';
    reason = 'the flow is low on neither side in a steady way, so the stamp marks neither edge';
  }
  return makeVerdict({
    gate: 'event-stamp-side',
    tool: TOOL,
    status,
    scope: 'internal',
    population: { checked: p.checked, eligible: p.eligible, excluded: p.eligible - p.checked },
    criterion: { name: 'share_of_events_with_the_flow_lower_before_the_stamp', threshold: BAR, unit: 'share', direction: 'gte' },
    result: p.checked ? { lowerBeforeShare: round(share, 3), nights: p.nights, classes: p.classes, refused: p.refused, unreadFiles: unread } : null,
    evidence,
    reason,
    ...(at ? { at } : {})
  });
}

/* ── ONE READER: `CpapEdf.readEDF` of `cpapdex-edf.js`, in its own realm. ── */
let EDF = null;
function readEdf(path) {
  if (!EDF) {
    const ctx = vm.createContext({ console });
    ctx.window = ctx;
    for (const f of ['clock.js', 'cpapdex-edf.js']) vm.runInContext(readFileSync(join(ROOT, f), 'utf8'), ctx, { filename: f });
    EDF = vm.runInContext('window.CpapEdf', ctx);
  }
  const b = readFileSync(path);
  return EDF.readEDF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

/** The day folders of a card: `YYYYMMDD`. */
const cardFolders = (dir) => readdirSync(dir).filter((n) => /^\d{8}$/.test(n));

/** One card folder. A file that nobody can read counts in `unread`. */
export function readNight(dir, read = readEdf) {
  const files = readdirSync(dir).sort();
  const events = [],
    flows = [];
  let unread = 0;
  const each = (re, use) => {
    for (const f of files.filter((x) => re.test(x))) {
      try {
        use(read(join(dir, f)));
      } catch {
        unread++;
      }
    }
  };
  each(/_EVE\.edf$/, (r) => {
    for (const a of r.annotations || []) if (/apnea|hypopnea/i.test(a.class || '')) events.push({ class: a.class, tMs: a.tMs, durSec: a.durSec });
  });
  if (events.some((e) => e.durSec >= MIN_DUR_S))
    each(/_BRP\.edf$/, (r) => {
      const key = Object.keys(r.signals || {}).find((k) => /^flow/i.test(k));
      const s = key ? r.signals[key] : null;
      if (s && r.clock && Number.isFinite(r.clock.t0Ms)) flows.push({ t0Ms: r.clock.t0Ms, fs: s.fs, x: s.data });
      else unread++;
    });
  return { events, flows, unread };
}

/* ── A PLANTED NIGHT: steady breathing, and one flat stretch for each event. ── */
const T0 = Date.UTC(2026, 0, 1, 23);
function plant({ events = 10, dur = 15, stampAt = 'end', flat = true, durSec = dur }) {
  const fs = 25,
    gap = 120,
    x = new Float64Array((events + 2) * gap * fs);
  for (let i = 0; i < x.length; i++) x[i] = 0.4 * Math.sin((2 * Math.PI * i) / fs / 4);
  const out = [];
  for (let k = 1; k <= events; k++) {
    const s = k * gap;
    if (flat) for (let i = s * fs; i < (s + dur) * fs; i++) x[i] *= 0.1;
    const at = stampAt === 'end' ? s + dur : s;
    out.push({ class: 'Central Apnea', tMs: T0 + at * 1000, durSec });
  }
  return { events: out, flows: [{ t0Ms: T0, fs, x }] };
}

const planted = (n, o) => Array.from({ length: n }, (_, k) => rowsOf(plant(o), k)).flat();

export function verdictSample() {
  return judge(pool(planted(5, {})), { evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

function selftest() {
  const bad = [];
  let passed = 0;
  const ok = (c, m) => {
    if (c) passed++;
    else bad.push(m);
  };
  const end = pool(planted(5, {})),
    start = pool(planted(5, { stampAt: 'start' }));
  ok(end.checked === 50 && end.lowerBeforeShare === 1, 'a stamp at the end puts the flat stretch before it');
  ok(start.checked === 50 && start.lowerBeforeShare === 0, 'a stamp at the start puts the flat stretch after it');
  ok(judge(end).status === 'PASS', 'a stamp at the end passes');
  ok(judge(start).status === 'FAIL' && /marks the start/.test(judge(start).reason), 'a stamp at the start fails and says so');
  const half = judge({ ...end, lowerBeforeShare: 0.5 });
  ok(half.status === 'FAIL' && /neither edge/.test(half.reason), 'a share at chance names neither edge');
  ok(judge({ ...end, lowerBeforeShare: 0.9 }).status === 'PASS' && judge({ ...end, lowerBeforeShare: 0.89 }).status === 'FAIL', 'the bar itself passes and the value below it does not');
  ok(judge(pool(planted(1, { events: 40 }))).status === 'UNDERPOWERED', 'one night is too few');
  ok(judge(pool(planted(5, { events: 5 }))).status === 'UNDERPOWERED', '25 events are too few');
  const none = judge(pool([]));
  ok(none.status === 'NOT_RUN' && none.result === null, 'no event gives no verdict and no figure');

  const why = (e, flows) => sideOf(e, flows).refused;
  const one = plant({ events: 1 }),
    e0 = one.events[0];
  ok(why({ ...e0, durSec: null }, one.flows) === 'no duration', 'an absent duration is named');
  ok(why({ ...e0, durSec: 0 }, one.flows) === 'no duration', 'a written 0 has no stretch to compare');
  ok(why({ ...e0, durSec: 9 }, one.flows) === 'shorter than the scoring minimum', 'a short event is named');
  ok(why({ ...e0, tMs: null }, one.flows) === 'no stamp', 'an absent stamp is named');
  ok(why(e0, []) === 'no flow record around the event', 'a night without flow is named');
  ok(why({ ...e0, tMs: T0 + 20000 }, one.flows) === 'no flow record around the event', 'an event at the edge of the record has no base stretch');
  ok(why(e0, [{ ...one.flows[0], x: one.flows[0].x.map(() => 0) }]) === 'no breathing in the base stretch', 'a dead flow channel is no evidence');
  const mixed = pool(rowsOf({ events: [e0, { ...e0, durSec: null }], flows: one.flows }, 0));
  const mv = judge(mixed).population;
  ok(mv.checked === 1 && mv.excluded === 1 && mv.eligible === 2, 'an event without an answer stays in the population');
  const second = sideOf(e0, [{ t0Ms: T0 - 9e7, fs: 25, x: new Float64Array(100) }, one.flows[0]]);
  ok(second.before < 0.2 && second.after > 0.8, 'the event finds its own flow record among several');
  ok(spread([1, 3, 1, 3], 0, 4) === 1 && spread([1, 3], 0, 3) === null && spread([1, 3], -1, 2) === null, 'a stretch that leaves the record has no spread');
  ok(verdictSample().status === 'PASS', 'the sample passes on its planted nights');

  if (bad.length) {
    for (const b of bad) console.error('  ✗ ' + b);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

function main(argv) {
  refuseUnknownArgvOrExit(argv, { valued: ['--dir'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'event-stamp-side' });
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) return console.log(JSON.stringify(verdictSample()));
  const i = argv.indexOf('--dir'),
    dir = i >= 0 ? argv[i + 1] : null;
  if (!dir || !existsSync(dir)) {
    console.error('✗ event-stamp-side: --dir must name a DATALOG folder that exists');
    process.exit(2);
  }
  const before = snapshotEntries(dir, { list: cardFolders, unit: 'card folders' }),
    rows = [];
  let unread = 0;
  /* One night at a time: the flow of a whole archive does not fit in memory. */
  for (const n of before.ok ? before.members : []) {
    const night = readNight(join(dir, n));
    unread += night.unread;
    rows.push(...rowsOf(night, n));
  }
  const population = populationVerdict(before, snapshotEntries(dir, { list: cardFolders, unit: 'card folders' }), { tool: TOOL, evidence: [TOOL] }),
    verdict = judge(pool(rows), { evidence: [TOOL, 'the EVE and BRP files of each card folder'], unread });
  if (argv.includes('--json')) return console.log(JSON.stringify({ population, verdict }));
  console.log(`${verdict.population.checked} of ${verdict.population.eligible} scored event(s) have an answer; ${unread} file(s) unread`);
  if (verdict.result) {
    for (const [k, c] of Object.entries(verdict.result.refused)) console.log(`  ${c} × ${k}`);
    for (const [k, c] of Object.entries(verdict.result.classes))
      console.log(`${k}: ${c.events} event(s); flow before the stamp ${c.medianBefore} of the base, after it ${c.medianAfter}; lower before in ${(c.lowerBeforeShare * 100).toFixed(1)} %`);
  }
  printVerdict(verdict);
  console.log(ruleLine(population));
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2));
