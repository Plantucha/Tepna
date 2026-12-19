#!/usr/bin/env node
/*
 * tools/ring-stall-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * DOES A FREEZE OF THE CAPTURE DAEMON STILL REACH THE WORN RING, AND WHAT DOES IT COST?
 *
 * `briefs/O2RING-FREEZE-SURVIVAL-2026-10-13-BRIEF.md` §3 states the trigger of its Option 3 (the ring
 * polls from its own process): a stall of 1.0 s or longer inside a worn interval. This tool counts
 * those stalls. It also counts the ring seconds that the stalls cost, because the trigger alone does
 * not say whether the build would save anything.
 *
 * THE STALLS come from `<night>/STALLS.jsonl`. The sampler thread writes one row for each stall of
 * 500 ms or longer. The journal line is not the source, because the daemon limits it to one per 300 s.
 * A night without the file gives no count: a sampler that was off and a night without a stall look
 * the same, so the night is left out with that reason.
 *
 * THE RING SECONDS come from `*_OXYFRAME.txt`, one row per reply. The ring holds at most 250 samples,
 * about 2 s, and it drops the rest without a mark. So a reply of 250 samples that comes `d` seconds
 * after the reply before it lost about `d − 250 / 125.9` seconds. The stall gets that loss if its span
 * touches the time between the two replies. All other loss belongs to the radio link or to the ring.
 *
 *   node tools/ring-stall-census.mjs --dir <captures>
 *   node tools/ring-stall-census.mjs --dir <captures> --from 2026-12-17   (nights after a deploy)
 *   node tools/ring-stall-census.mjs --dir <captures> --json
 *   node tools/ring-stall-census.mjs --selftest
 *   node tools/ring-stall-census.mjs --verdict-sample
 *
 * The output carries pooled figures and no night name.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/ring-stall-census.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The trigger of §3, in ms. */
const TRIGGER_MS = 1000;
/** The sampler opens a row when the lag passes this bar, so the stall began this much earlier. */
const SAMPLER_MS = 500;
/** The row states whole seconds. */
const STAMP_STEP_MS = 1000;
const RING_CAP = 250;
const RING_HZ = 125.9;
/** Two worn replies further apart than this stand in two worn intervals. */
const WORN_GAP_MS = 60000;

/* ── ONE PARSER: `DexClock.parseTimestamp` of `clock.js`, in its own realm. ── */
const parseStamp = (() => {
  const ctx = vm.createContext({});
  ctx.window = ctx;
  vm.runInContext(readFileSync(join(ROOT, 'clock.js'), 'utf8'), ctx);
  const parse = vm.runInContext('DexClock.parseTimestamp', ctx);
  return (raw) => {
    const r = parse(raw, {});
    return r ? r.tMs : null;
  };
})();

/** The stalls of one `STALLS.jsonl`: `{ t0, t1, lagMs }`, plus the number of rows nobody can read. */
export function readStalls(text) {
  const stalls = [];
  let unread = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let row = null;
    try {
      row = JSON.parse(line);
    } catch {
      /* A torn line is counted below, with the rows that lack a field. */
    }
    const at = row && typeof row.at === 'string' ? parseStamp(row.at) : null;
    if (at === null || typeof row.lag_ms !== 'number') {
      unread++;
      continue;
    }
    stalls.push({ t0: at - SAMPLER_MS, t1: at - SAMPLER_MS + row.lag_ms + STAMP_STEP_MS, lagMs: row.lag_ms });
  }
  return { stalls, unread };
}

/** The replies of one `OXYFRAME.txt`: `{ t, n, worn }`. A row without a stamp or a count is left out. */
export function readReplies(text) {
  const lines = String(text).split('\n'),
    cols = lines[0].trim().split(';'),
    iN = cols.indexOf('ppg_n'),
    iC = cols.indexOf('contact');
  if (iN < 0 || iC < 0 || cols[0] !== 'Phone timestamp') return null;
  const out = [];
  for (const line of lines.slice(1)) {
    const c = line.trim().split(';');
    if (c.length < cols.length || !/^\d+$/.test(c[iN])) continue;
    const t = parseStamp(c[0]);
    if (t !== null) out.push({ t, n: Number(c[iN]), worn: c[iC] === '1' });
  }
  return out;
}

/** The worn intervals of one file, as `[t0, t1]`. */
export function wornIntervals(replies) {
  const out = [];
  for (const r of replies) {
    if (!r.worn) continue;
    const last = out[out.length - 1];
    if (last && r.t - last[1] <= WORN_GAP_MS) last[1] = r.t;
    else out.push([r.t, r.t]);
  }
  return out;
}

/** The worn replies at the ring cap, with the time that each one lost. The first reply after a connect
 *  empties a full ring, so a file's first reply has no loss to state. */
export function lossesOf(replies) {
  const out = [];
  for (const [i, r] of replies.entries()) {
    if (i === 0 || r.n < RING_CAP || !r.worn || !replies[i - 1].worn) continue;
    const lostS = (r.t - replies[i - 1].t) / 1000 - RING_CAP / RING_HZ;
    if (lostS > 0) out.push({ t0: replies[i - 1].t, t1: r.t, lostS });
  }
  return out;
}

const touches = (a, b) => a.t0 <= b.t1 && b.t0 <= a.t1;

/** One night: `{ stalls, files }` in, its counts out. `files` is a list of reply lists. */
export function nightCounts({ stalls, files }) {
  const worn = files.flatMap(wornIntervals).map(([t0, t1]) => ({ t0, t1 })),
    losses = files.flatMap(lossesOf),
    inside = stalls.filter((s) => worn.some((w) => touches(s, w))),
    held = (minMs) => losses.filter((l) => inside.some((s) => s.lagMs >= minMs && touches(l, s)));
  const sum = (list) => list.reduce((a, l) => a + l.lostS, 0);
  return {
    wornH: worn.reduce((a, w) => a + (w.t1 - w.t0), 0) / 3600e3,
    stalls: inside.length,
    longLags: inside.filter((s) => s.lagMs >= TRIGGER_MS).map((s) => s.lagMs),
    stallLosses: held(0).length,
    stallLostS: sum(held(0)),
    longStallLostS: sum(held(TRIGGER_MS)),
    losses: losses.length,
    lostS: sum(losses)
  };
}

const add = (rows, k) => rows.reduce((a, r) => a + r[k], 0);

/** The verdict: PASS when no stall of the trigger length touches a worn interval. */
export function judge(nights, { refused = 0, evidence = [TOOL], at = undefined } = {}) {
  const long = nights.flatMap((n) => n.longLags),
    hit = nights.filter((n) => n.longLags.length).length,
    result = nights.length
      ? {
          nights: nights.length,
          wornHours: add(nights, 'wornH'),
          stallsInWorn: add(nights, 'stalls'),
          stallsOverTrigger: long.length,
          nightsOverTrigger: hit,
          worstMs: long.length ? Math.max(...long) : null,
          ringSecondsLostAtStalls: add(nights, 'stallLostS'),
          ringSecondsLostAtLongStalls: add(nights, 'longStallLostS'),
          ringSecondsLost: add(nights, 'lostS'),
          lossesAtStalls: add(nights, 'stallLosses'),
          losses: add(nights, 'losses')
        }
      : null;
  const status = !nights.length ? 'NOT_RUN' : long.length ? 'FAIL' : nights.length < 3 ? 'UNDERPOWERED' : 'PASS';
  const reason = {
    NOT_RUN: 'no night holds a stall file and a worn ring file',
    FAIL: `${long.length} stall(s) of ${TRIGGER_MS} ms or longer touch a worn interval, on ${hit} of ${nights.length} night(s)`,
    UNDERPOWERED: `${nights.length} night(s), and the brief asks for three`,
    PASS: null
  }[status];
  return makeVerdict({
    gate: 'ring-stall-census',
    status,
    population: { checked: nights.length, eligible: nights.length + refused, excluded: refused },
    criterion: { name: 'stalls_over_the_trigger_in_worn_intervals', threshold: 0, unit: 'stalls', direction: 'lte' },
    result,
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/** One night folder. A refusal names its reason. */
export function readNight(dir) {
  const path = join(dir, 'STALLS.jsonl');
  if (!existsSync(path)) return { refused: 'no STALLS.jsonl, so the stalls are unknown' };
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('_OXYFRAME.txt'))
    .map((f) => readReplies(readFileSync(join(dir, f), 'utf8')))
    .filter((r) => r !== null && r.some((x) => x.worn));
  if (!files.length) return { refused: 'no worn ring reply' };
  const { stalls, unread } = readStalls(readFileSync(path, 'utf8'));
  return { unread, counts: nightCounts({ stalls, files }) };
}

/* ── A PLANTED NIGHT: one reply each second, 126 samples, and stalls at chosen seconds. ── */
const T0 = Date.UTC(2026, 0, 1, 23);
function plant({ seconds = 7200, stalls = [], radio = [], worn = () => true }) {
  const replies = [];
  let hold = 0;
  for (let s = 0; s < seconds; s++) {
    const gap = [...stalls, ...radio].find((x) => x.s === s);
    if (gap) hold = gap.ms / 1000;
    if (hold >= 1) {
      hold--;
      continue;
    }
    const t = T0 + s * 1000 + Math.round(hold * 1000),
      last = replies[replies.length - 1],
      due = last ? Math.round(((t - last.t) / 1000) * RING_HZ) : RING_CAP;
    hold = 0;
    replies.push({ t, n: Math.min(RING_CAP, due), worn: worn(s) });
  }
  return { files: [replies], stalls: stalls.map((x) => ({ t0: T0 + x.s * 1000, t1: T0 + x.s * 1000 + x.ms + STAMP_STEP_MS, lagMs: x.ms })) };
}

export function verdictSample() {
  const nights = [plant({ stalls: [{ s: 600, ms: 4000 }] }), plant({ radio: [{ s: 900, ms: 12000 }] }), plant({})].map(nightCounts);
  return judge(nights, { refused: 1, evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

function selftest() {
  let passed = 0;
  const bad = [];
  const ok = (c, name) => {
    if (c) passed++;
    else bad.push(name);
  };
  const near = (a, b, tol) => Math.abs(a - b) <= tol;

  const st = readStalls('{"at":"2026-01-01T23:10:00","lag_ms":1500}\n{"at":"2026-01-01T23:\n{"at":null,"lag_ms":9}\n');
  ok(st.stalls.length === 1 && st.unread === 2, 'a torn row and a row without a stamp are counted, not guessed');
  ok(st.stalls[0].t0 === Date.UTC(2026, 0, 1, 23, 9, 59, 500), 'a stall begins before the row that states it');
  const head = 'Phone timestamp;contact;ppg_n';
  const rows = readReplies([head, '2026-01-01T23:00:00.000;1;126', '2026-01-01T23:00:01.000;1;', '2026-01-01T23:00:02.500;0;0'].join('\n'));
  ok(rows.length === 2 && rows[1].n === 0 && rows[1].worn === false, 'a blank count drops its row, and a true zero stays');
  ok(readReplies('a;b\n1;2') === null, 'a file without the columns is refused');
  ok(wornIntervals([0, 1, 2, 100, 101].map((s) => ({ t: s * 1000, worn: true }))).length === 2, 'a gap over 60 s splits a worn interval');
  ok(lossesOf([{ t: 0, n: 250, worn: true }]).length === 0, 'the first reply after a connect states no loss');
  ok(lossesOf([0, 5000].map((t) => ({ t, n: 250, worn: true }))).length === 1, 'a full reply after 5 s states one loss');
  ok(lossesOf([0, 5000].map((t) => ({ t, n: 240, worn: true }))).length === 0, 'a reply under the cap lost nothing');

  const one = nightCounts(plant({ stalls: [{ s: 600, ms: 6000 }] }));
  ok(one.longLags.length === 1 && near(one.stallLostS, 7 - RING_CAP / RING_HZ, 0.01), 'a stall of 6 s costs the time past the 2 s that the ring holds');
  ok(one.losses === one.stallLosses, 'all loss of that night belongs to the stall');
  const link = nightCounts(plant({ stalls: [{ s: 100, ms: 1200 }], radio: [{ s: 3000, ms: 20000 }] }));
  ok(link.losses > link.stallLosses && link.lostS - link.stallLostS > 15, 'a radio gap far from each stall is not charged to a stall');
  const off = nightCounts(plant({ stalls: [{ s: 600, ms: 6000 }], worn: (s) => s > 3000 }));
  ok(off.stalls === 0 && off.longLags.length === 0, 'a stall before the ring is worn does not count');
  const short = nightCounts(plant({ stalls: [{ s: 600, ms: 800 }] }));
  ok(short.stalls === 1 && short.longLags.length === 0, 'a stall under the trigger is counted apart');

  const clean = nightCounts(plant({}));
  ok(judge([clean, clean, clean]).status === 'PASS', 'three nights without a long stall pass');
  ok(judge([clean, clean]).status === 'UNDERPOWERED', 'two nights are too few to clear the trigger');
  ok(judge([one]).status === 'FAIL', 'one long stall in a worn interval is enough to fire the trigger');
  ok(judge([], { refused: 4 }).status === 'NOT_RUN', 'no night is no verdict');
  ok(judge([one, clean], { refused: 3 }).population.eligible === 5, 'a refused night stays in the population');
  ok(verdictSample().status === 'FAIL' && verdictSample().result.stallsOverTrigger === 1, 'the sample fires on its planted stall');

  if (bad.length) {
    for (const b of bad) console.error('  ✗ ' + b);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--from'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'ring-stall-census' });
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample()));
  else {
    const i = argv.indexOf('--dir'),
      base = i >= 0 ? argv[i + 1] : null;
    if (!base || !existsSync(base)) {
      console.error('✗ ring-stall-census: --dir must name a captures folder that exists');
      process.exit(2);
    }
    const before = snapshotNights(base),
      nights = [],
      why = new Map();
    const j = argv.indexOf('--from'),
      from = j >= 0 ? argv[j + 1] : '';
    if (j >= 0 && !/^\d{4}-\d\d-\d\d$/.test(from || '')) {
      console.error('✗ ring-stall-census: --from must be a date such as 2026-12-17');
      process.exit(2);
    }
    let unread = 0;
    for (const night of before.nights) {
      const r = night < from ? { refused: 'before --from' } : readNight(join(base, night));
      if (r.refused) why.set(r.refused, why.has(r.refused) ? why.get(r.refused) + 1 : 1);
      else {
        nights.push(r.counts);
        unread += r.unread;
      }
    }
    const population = populationVerdict(before, snapshotNights(base), { tool: TOOL, evidence: [TOOL] }),
      refused = [...why.values()].reduce((a, b) => a + b, 0),
      verdict = judge(nights, { refused, evidence: [TOOL, 'STALLS.jsonl and OXYFRAME.txt of each night'] });
    if (argv.includes('--json')) console.log(JSON.stringify({ population, verdict, unreadStallRows: unread }));
    else {
      console.log(`${nights.length} night(s) read; ${refused} left out; ${unread} stall row(s) unread`);
      for (const [k, c] of why) console.log(`  ${c} × ${k}`);
      const r = verdict.result;
      if (r) {
        console.log(
          `${r.wornHours.toFixed(1)} worn h: ${r.stallsInWorn} stall(s) of ${SAMPLER_MS} ms or longer, ${r.stallsOverTrigger} of ${TRIGGER_MS} ms or longer on ${r.nightsOverTrigger} night(s), worst ${r.worstMs === null ? 'none' : r.worstMs + ' ms'}`
        );
        console.log(
          `ring loss: ${r.ringSecondsLost.toFixed(1)} s in ${r.losses} full replies; ${r.ringSecondsLostAtStalls.toFixed(1)} s in ${r.lossesAtStalls} at a stall, ${r.ringSecondsLostAtLongStalls.toFixed(1)} s at a stall over the trigger`
        );
      }
      printVerdict(verdict);
      console.log(ruleLine(population));
    }
  }
}
