#!/usr/bin/env node
/*
 * tools/differentiator.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * WHICH NIGHTLY FIGURE CHANGED LAST NIGHT?
 *
 * Each night gets its own verdict files, and no tool watched the SERIES of them. This tool does
 * (`briefs/NIGHTLY-CHANGE-DETECTION-2026-10-04-BRIEF.md`). It opens published verdict files only, never
 * a signal file. It emits one verdict for one night: PASS when no figure moved, UNKNOWN when one did.
 * It never says FAIL, because a detector names a change and does not convict a night.
 *
 * THE RULES, with their limits. The brief holds the distribution behind each limit. Do not tune them.
 *   level    |x − median| > 5 · MAD over the last 90 values. A MAD of 0 has no level limit.
 *   run      the same value on 10 nights running, for a figure that should vary. It fires once.
 *   state    a status or a cause that the last 90 values never showed; a status that leaves a state it
 *            held for 10 nights; a status that is not PASS on 3 nights running. Each fires once.
 *   absence  a verdict file that is absent on 3 nights running. It fires once, then it stands.
 * A level or a new state needs 30 earlier values. A figure with fewer is left out, with that reason.
 *
 * A NIGHT WITHOUT A VERDICT FILE IS UNKNOWN. It is no zero, and the tool does not skip it: the series
 * runs over calendar nights, so a night without a folder counts as absent too.
 *
 * A changed judge can move a figure with no change on the body or the box. So each move says whether
 * the commit of the judge also changed.
 *
 *   node tools/differentiator.mjs --dir <captures>                     the newest night in the archive
 *   node tools/differentiator.mjs --dir <captures> --night 2026-12-18  one night, from its past only
 *   node tools/differentiator.mjs --dir <captures> --folds <folder>    also the ring axis of each fold
 *   node tools/differentiator.mjs --dir <captures> --json              the verdict alone
 *   node tools/differentiator.mjs --dir <captures> --replay            how often each rule fires, pooled
 *   node tools/differentiator.mjs --selftest
 *   node tools/differentiator.mjs --verdict-sample
 *
 * The verdict holds figures of one night. Keep it out of the public repository. `--replay` is pooled.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/differentiator.mjs';

export const K_MAD = 5;
export const RUN_NIGHTS = 10;
export const WINDOW = 90;
export const MIN_HISTORY = 30;
export const ABSENT_NIGHTS = 3;
const DAY_MS = 86400000;

const FILES = ['SOLID', 'LOSS', 'QC', 'BACKCHECK', 'ADAPTERHCI'];

/** A device by KIND. The names in the files carry serials, and a serial goes nowhere. */
const KINDS = [
  [/O2Ring/i, 'ring'],
  [/H10/i, 'h10'],
  [/Polar Sense|Verity/i, 'verity'],
  [/Muse/i, 'muse']
];
export function kindOf(name) {
  const hit = KINDS.find(([re]) => re.test(name));
  return hit ? hit[1] : null;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * The figures of one night, from its verdict objects: `key → { type, value, file, grain, varies }`.
 * `unkeyed` counts the devices that no kind names, or that share a kind with a device of the same file.
 */
export function figuresOf(verdicts, axis = null) {
  const out = new Map();
  let unkeyed = 0;
  const put = (key, fig) => {
    if (out.has(key)) {
      unkeyed++;
      out.set(key, { ...fig, value: null });
    } else out.set(key, fig);
  };
  const byKind = (map, file, each) => {
    for (const [name, v] of Object.entries(obj(map))) {
      const kind = kindOf(name);
      if (kind === null) unkeyed++;
      else each(kind, v, name, file);
    }
  };
  for (const file of FILES) {
    const v = verdicts[file];
    if (v && typeof v.status === 'string') put(`${file} status`, { type: 'status', value: v.status, file });
  }
  const res = (file) => obj(obj(verdicts[file]).result);

  byKind(res('SOLID').devices, 'SOLID', (kind, v, _n, file) => {
    put(`SOLID ${kind} status`, { type: 'status', value: typeof obj(v).status === 'string' ? v.status : null, file });
  });

  const loss = res('LOSS'),
    shape = obj(loss.journal_shape);
  put('worn time not recorded, fraction', { type: 'level', value: num(loss.worn_but_not_recorded_fraction), file: 'LOSS', grain: 1e-4, varies: false });
  put('journal lines per s', { type: 'level', value: num(shape.lines_per_s), file: 'LOSS', grain: 1e-3, varies: true });
  put('journal errors per s', { type: 'level', value: num(shape.error_per_s), file: 'LOSS', grain: 1e-4, varies: false });
  byKind(loss.by_device, 'LOSS', (kind, v, _n, file) => {
    const d = obj(v);
    /* A loss of 0 min on many nights is the good state, so it has no run limit. */
    put(`${kind} minutes lost`, { type: 'level', value: num(d.lost_min), file, grain: 0.1, varies: false });
    /* `null` here is the statement "no cause, because nothing was lost", and not an absent value. */
    if ('top_cause' in d) put(`${kind} top cause`, { type: 'cause', value: d.top_cause === null ? 'none' : String(d.top_cause), file });
  });

  /* The session basis is the newer and the better denominator. One stream has one of the two. */
  const qc = res('QC');
  byKind({ ...obj(qc.coverage), ...obj(qc.coverage_session_basis) }, 'QC', (kind, v, name, file) => {
    put(`${kind} ${name.slice(name.lastIndexOf(':') + 1)} coverage`, { type: 'level', value: num(v), file, grain: 0.01, varies: true });
  });
  put('verity clip regions', { type: 'level', value: num(res('BACKCHECK').clip_regions), file: 'BACKCHECK', grain: 1, varies: false });

  if (axis) {
    put('ring axis ppm', { type: 'level', value: num(axis.ppm), file: 'FOLD', grain: 0.01, varies: true });
    put('ring axis largest step, ms', { type: 'level', value: num(axis.maxStepMs), file: 'FOLD', grain: 1, varies: true });
  }
  return { figures: out, unkeyed };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** How many of the last values equal the last one, at the grain. */
function runLength(values, same) {
  const last = values[values.length - 1];
  let n = 0;
  for (const v of [...values].reverse()) {
    if (!same(v, last)) break;
    n++;
  }
  return n;
}

/**
 * One figure on one night. `past` holds the earlier values, oldest first, as `{ night, value, commit }`.
 * The answer lists each rule with `moved` true or false, or `skip` with the reason that it had no say.
 */
export function judgeFigure(fig, past, now) {
  const hist = past.slice(-WINDOW),
    values = hist.map((p) => p.value),
    rules = [];
  const lastIn = (inside) => {
    const p = [...hist].reverse().find((x) => inside(x.value));
    return p ? p.night : null;
  };
  const short = hist.length < MIN_HISTORY ? `fewer than ${MIN_HISTORY} earlier values` : null;

  if (fig.type === 'level') {
    if (short) rules.push({ rule: 'level', skip: short });
    else {
      const mid = median(values),
        mad = median(values.map((v) => Math.abs(v - mid))),
        limit = K_MAD * mad;
      if (mad === 0) rules.push({ rule: 'level', skip: 'the figure has a MAD of 0, so it has no level limit' });
      else {
        const moved = Math.abs(now.value - mid) > limit;
        rules.push({ rule: 'level', moved, value: now.value, median: mid, limit, from: moved ? lastIn((v) => Math.abs(v - mid) <= limit) : null });
      }
    }
    if (fig.varies) {
      const same = (a, b) => Math.round(a / fig.grain) === Math.round(b / fig.grain),
        n = runLength([...values, now.value], same);
      if (hist.length + 1 < RUN_NIGHTS) rules.push({ rule: 'run', skip: `fewer than ${RUN_NIGHTS} values` });
      else rules.push({ rule: 'run', moved: n === RUN_NIGHTS, value: now.value, nights: n, from: lastIn((v) => !same(v, now.value)) });
    }
    return rules;
  }

  const same = (a, b) => a === b;
  if (short) rules.push({ rule: 'new', skip: short });
  else rules.push({ rule: 'new', moved: !values.includes(now.value), value: now.value, from: hist[hist.length - 1].night });
  if (fig.type === 'status') {
    const held = values.length ? runLength(values, same) : 0,
      run = runLength([...values, now.value], same),
      before = held ? values[values.length - 1] : null;
    if (held < RUN_NIGHTS) rules.push({ rule: 'flip', skip: `the state before did not hold for ${RUN_NIGHTS} nights` });
    else rules.push({ rule: 'flip', moved: before !== now.value, value: now.value, before, nights: held, from: hist[hist.length - 1].night });
    if (hist.length + 1 < ABSENT_NIGHTS) rules.push({ rule: 'not-pass', skip: `fewer than ${ABSENT_NIGHTS} values` });
    else rules.push({ rule: 'not-pass', moved: now.value !== 'PASS' && run === ABSENT_NIGHTS, value: now.value, nights: run, from: lastIn((v) => v !== now.value) });
  }
  return rules;
}

const toMs = (night) => Date.UTC(Number(night.slice(0, 4)), Number(night.slice(5, 7)) - 1, Number(night.slice(8, 10)));
const toNight = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Each calendar night from the first to the last, so that a night without a folder stays in the series. */
export function calendar(first, last) {
  const out = [];
  for (let t = toMs(first); t <= toMs(last); t += DAY_MS) out.push(toNight(t));
  return out;
}

/**
 * The change report of one night. `series` is a list of `{ night, files, figures }`, oldest first:
 * `files` maps a file to the commit of its judge, and a file that is absent has no entry.
 */
export function judgeNight(series, night) {
  const at = series.findIndex((s) => s.night === night);
  if (at < 0) return null;
  const past = series.slice(0, at),
    tonight = series[at],
    moves = [],
    standing = [],
    skipped = [],
    tally = [];
  let checked = 0,
    excluded = 0;

  /* ABSENCE, per file. A file that no earlier night had is not expected yet. */
  const known = [...new Set(past.flatMap((s) => [...s.files.keys()]))];
  let absentFiles = 0;
  for (const file of known) {
    if (tonight.files.has(file)) {
      tally.push({ rule: 'absence', moved: false });
      continue;
    }
    absentFiles++;
    const back = [...past].reverse().findIndex((s) => s.files.has(file)),
      nights = back + 1,
      move = { figure: `${file} verdict file`, rule: 'absence', nights, from: past[past.length - 1 - back].night, judgeChanged: null };
    tally.push({ rule: 'absence', moved: nights === ABSENT_NIGHTS });
    if (nights === ABSENT_NIGHTS) moves.push(move);
    else if (nights > ABSENT_NIGHTS) standing.push(move);
  }

  const keys = new Set([...past.flatMap((s) => [...s.figures.keys()]), ...tonight.figures.keys()]);
  for (const key of [...keys].sort()) {
    const fig = tonight.figures.get(key);
    if (!fig || fig.value === null) {
      excluded++;
      skipped.push({ figure: key, reason: 'no value on this night' });
      continue;
    }
    const earlier = past
        .filter((s) => s.figures.has(key) && s.figures.get(key).value !== null)
        .map((s) => ({ night: s.night, value: s.figures.get(key).value, commit: s.files.has(fig.file) ? s.files.get(fig.file) : null })),
      commit = tonight.files.has(fig.file) ? tonight.files.get(fig.file) : null,
      last = earlier[earlier.length - 1],
      judgeChanged = commit && last && last.commit ? commit !== last.commit : null,
      rules = judgeFigure(fig, earlier, { value: fig.value });
    tally.push(...rules.map((r) => ({ ...r, figure: key })));
    if (rules.every((r) => r.skip)) {
      excluded++;
      skipped.push({ figure: key, reason: rules[0].skip });
      continue;
    }
    checked++;
    for (const r of rules) {
      if (r.moved) moves.push({ figure: key, ...r, moved: undefined, judgeChanged });
      else if (r.rule === 'not-pass' && r.value !== 'PASS' && r.nights > ABSENT_NIGHTS) standing.push({ figure: key, ...r, moved: undefined, judgeChanged });
    }
  }
  return { night, checked, excluded, moves, standing, skipped, tally, filesTonight: tonight.files.size, absentFiles };
}

const show = (v) => (typeof v === 'number' ? String(Number(v.toPrecision(5))) : String(v));

/** One sentence for one move. */
export function sentence(m) {
  const judge = m.judgeChanged === true ? ' The judge changed too.' : '',
    from = m.from ? ` since ${m.from}` : '';
  const text = {
    absence: () => `${m.figure}: absent on ${m.nights} nights running, last seen ${m.from}`,
    level: () => `${m.figure}: ${show(m.value)}, median ${show(m.median)}, limit ±${show(m.limit)}, outside${from || ' on each night of the window'}`,
    run: () => `${m.figure}: the same value ${show(m.value)} on ${m.nights} nights running`,
    new: () => `${m.figure}: ${m.value}, which the last ${WINDOW} values never showed`,
    flip: () => `${m.figure}: ${m.before} for ${m.nights} nights, and now ${m.value}`,
    'not-pass': () => `${m.figure}: ${m.value} on ${m.nights} nights running`
  }[m.rule]();
  return `${text}.${judge}`;
}

/** The verdict of one report. */
export function toVerdict(report, { evidence = [TOOL], at = undefined } = {}) {
  const moved = report ? report.moves.length : 0,
    looked = report ? report.checked : 0,
    total = report ? report.checked + report.excluded : 0,
    status = moved ? 'UNKNOWN' : looked ? 'PASS' : 'NOT_RUN';
  const reason = {
    UNKNOWN: () => `${moved} move(s): ${report.moves.map(sentence).join(' ')}`,
    NOT_RUN: () => (report && report.filesTonight ? 'no figure of this night has enough history' : 'this night has no verdict file, so its figures are unknown'),
    PASS: () => null
  }[status]();
  return makeVerdict({
    gate: 'differentiator',
    status,
    population: { checked: looked, eligible: total, excluded: total - looked },
    criterion: { name: 'figures_that_moved', threshold: 0, unit: 'figures', direction: 'lte' },
    result: status === 'NOT_RUN' ? null : { night: report.night, kMad: K_MAD, runNights: RUN_NIGHTS, window: WINDOW, moves: report.moves, standing: report.standing, skipped: report.skipped },
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/* ── THE ARCHIVE ── */
function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined; // the file is there and nobody can read it: the caller counts it
  }
}

export function readSeries(dir, nights, { folds = null } = {}) {
  const series = [];
  let unreadable = 0,
    unkeyed = 0;
  for (const night of nights.length ? calendar(nights[0], nights[nights.length - 1]) : []) {
    const verdicts = {},
      files = new Map();
    for (const f of FILES) {
      const v = readJson(join(dir, night, `${f}-VERDICT.json`));
      if (v === undefined) unreadable++;
      if (!v) continue;
      verdicts[f] = v;
      const commit = obj(v.producedBy).commit;
      files.set(f, typeof commit === 'string' ? commit : null);
    }
    const fold = folds ? readJson(join(folds, night, `PpgDexFinger_${night}.node-export.json`)) : null,
      axis = obj(obj(fold).recording).hostAxis;
    if (fold === undefined) unreadable++;
    const r = figuresOf(verdicts, axis && typeof axis === 'object' ? axis : null);
    unkeyed += r.unkeyed;
    series.push({ night, files, figures: r.figures });
  }
  return { series, unreadable, unkeyed };
}

/** How often each rule fired over all nights, each night read from its past only. No night name. */
export function replay(series) {
  const rows = new Map();
  let nights = 0,
    quiet = 0;
  for (const s of series) {
    const rep = judgeNight(series, s.night);
    if (rep.checked || rep.moves.length) nights++;
    if (rep.checked && !rep.moves.length) quiet++;
    for (const t of rep.tally) {
      if (t.skip) continue;
      const key = t.figure && t.rule === 'level' ? `level · ${t.figure}` : t.rule,
        row = rows.has(key) ? rows.get(key) : { fired: 0, looked: 0 };
      row.looked++;
      if (t.moved) row.fired++;
      rows.set(key, row);
    }
  }
  return { nights, quiet, rows };
}

/* ── A PLANTED SERIES: one level, one status, one cause, all with a little scatter. ── */
function planted(n, edit = () => null, { commit = () => 'aaaaaaa' } = {}) {
  const first = Date.UTC(2026, 0, 1),
    series = [];
  for (let i = 0; i < n; i++) {
    const night = toNight(first + i * DAY_MS),
      base = {
        SOLID: { status: 'PASS', result: { devices: { 'Wellue O2Ring-S X': { status: 'PASS' } } } },
        LOSS: { status: 'PASS', result: { journal_shape: { lines_per_s: 1 + ((i * 7) % 11) / 100 }, by_device: { 'Wellue O2Ring-S X': { lost_min: 0, top_cause: null } } } },
        QC: { status: 'PASS', result: { coverage: { 'Polar H10 X:ecg': 0.95 + ((i * 5) % 7) / 1000 } } }
      },
      v = edit(i, base) || base,
      files = new Map(Object.keys(v).map((f) => [f, commit(i)]));
    series.push({ night, files, figures: figuresOf(v).figures });
  }
  return series;
}
const lastOf = (series) => judgeNight(series, series[series.length - 1].night);

export function verdictSample() {
  const series = planted(40, (i, b) => {
    if (i === 39) b.QC.result.coverage['Polar H10 X:ecg'] = 0.6;
    return b;
  });
  return toVerdict(lastOf(series), { evidence: [TOOL + '#verdictSample'], at: '2026-12-19T00:00:00Z' });
}

function selftest() {
  let passed = 0;
  const bad = [];
  const ok = (c, name) => {
    if (c) passed++;
    else bad.push(name);
  };
  const fired = (rep, rule) => rep.moves.filter((m) => m.rule === rule);

  const quiet = lastOf(planted(40));
  ok(quiet.moves.length === 0 && quiet.checked > 0 && toVerdict(quiet).status === 'PASS', 'a steady series passes');
  ok(toVerdict(lastOf(planted(20))).population.excluded > 0, 'a short history leaves the level figures out');

  const step = planted(44, (i, b) => {
    if (i >= 40) b.QC.result.coverage['Polar H10 X:ecg'] = 0.6;
    return b;
  });
  const s0 = judgeNight(step, step[40].night),
    s3 = lastOf(step);
  ok(fired(s0, 'level').length === 1 && fired(s0, 'level')[0].from === step[39].night, 'a step fires on its first night and names the night before');
  ok(fired(s3, 'level')[0].from === step[39].night, 'a step that stays down still names the night it left');
  ok(fired(judgeNight(step, step[39].night), 'level').length === 0, 'the night before the step does not see the future');
  ok(toVerdict(s0).status === 'UNKNOWN', 'a move is UNKNOWN and never FAIL');

  const flat = (len) =>
    lastOf(
      planted(len, (i, b) => {
        if (i >= 40) b.LOSS.result.journal_shape.lines_per_s = 1.05;
        return b;
      })
    );
  ok(fired(flat(50), 'run').length === 1, 'ten equal values in a figure that varies fire the run rule');
  ok(fired(flat(49), 'run').length === 0 && fired(flat(51), 'run').length === 0, 'the run rule fires once, on night ten');
  ok(
    quiet.skipped.some((x) => x.figure === 'ring minutes lost'),
    'a loss of 0 on each night has no level limit, and the report says so'
  );

  const cause = lastOf(
    planted(40, (i, b) => {
      if (i === 39) b.LOSS.result.by_device['Wellue O2Ring-S X'].top_cause = 'a new cause';
      return b;
    })
  );
  ok(fired(cause, 'new').length === 1, 'a cause that never appeared fires');

  const status = (len, word) =>
    lastOf(
      planted(len, (i, b) => {
        if (i >= 40) b.SOLID.result.devices['Wellue O2Ring-S X'].status = word;
        return b;
      })
    );
  ok(fired(status(41, 'UNKNOWN'), 'flip').length === 1, 'a status that leaves a state of forty nights fires');
  ok(fired(status(42, 'UNKNOWN'), 'flip').length === 0, 'the second night of the new state is no second flip');
  ok(fired(status(43, 'UNKNOWN'), 'not-pass').length === 1, 'three nights that are not PASS fire once');
  const later = status(45, 'UNKNOWN');
  ok(fired(later, 'not-pass').length === 0 && later.standing.some((m) => m.rule === 'not-pass'), 'after that the state stands, and the report still shows it');

  const gone = (len) => lastOf(planted(len, (i, b) => (i >= 40 ? {} : b)));
  ok(toVerdict(gone(41)).status === 'NOT_RUN' && toVerdict(gone(41)).result === null, 'one night without a verdict is unknown, with no result');
  ok(fired(gone(43), 'absence').length === 3 && toVerdict(gone(43)).status === 'UNKNOWN', 'three nights without a verdict are a named change');
  ok(toVerdict(gone(45)).status === 'NOT_RUN' && gone(45).standing.length === 3, 'a longer absence never reads as a pass');
  ok(calendar('2026-02-27', '2026-03-02').join() === '2026-02-27,2026-02-28,2026-03-01,2026-03-02', 'a night without a folder stays in the calendar');

  const judged = lastOf(
    planted(
      40,
      (i, b) => {
        if (i === 39) b.QC.result.coverage['Polar H10 X:ecg'] = 0.6;
        return b;
      },
      { commit: (i) => (i === 39 ? 'bbbbbbb' : 'aaaaaaa') }
    )
  );
  ok(judged.moves[0].judgeChanged === true && sentence(judged.moves[0]).endsWith('The judge changed too.'), 'a move says when the judge changed too');
  ok(s0.moves[0].judgeChanged === false, 'and it says when the judge did not');

  const two = figuresOf({ SOLID: { status: 'PASS', result: { devices: { 'Polar H10 A': { status: 'PASS' }, 'Polar H10 B': { status: 'FAIL' }, Toaster: {} } } } });
  ok(two.figures.get('SOLID h10 status').value === null && two.unkeyed === 2, 'two devices of one kind give no value, and an unnamed device is counted');
  ok(!JSON.stringify(toVerdict(s0)).includes('O2Ring-S X'), 'no device name reaches the verdict');
  const both = figuresOf({ QC: { status: 'PASS', result: { coverage: { 'Polar H10 X:ecg': 0.1 }, coverage_session_basis: { 'Polar H10 X:ecg': 0.9 } } } });
  ok(both.figures.get('h10 ecg coverage').value === 0.9, 'the session basis wins over the span basis');
  const rep = replay(step);
  ok(rep.rows.get('level · h10 ecg coverage').fired === 4, 'the replay counts each night of the step');
  ok(verdictSample().status === 'UNKNOWN' && verdictSample().result.moves.length === 1, 'the sample fires on its planted step');

  if (bad.length) {
    for (const b of bad) console.error('  ✗ ' + b);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--night', '--folds'], boolean: ['--json', '--replay', '--selftest', '--verdict-sample'] }, { tool: 'differentiator' });
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const refuse = (why) => {
    console.error('✗ differentiator: ' + why);
    process.exit(2);
  };
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample()));
  else {
    const dir = opt('--dir'),
      folds = opt('--folds'),
      asked = opt('--night');
    if (!dir || !existsSync(dir)) refuse('--dir must name a captures folder that exists');
    if (folds && !existsSync(folds)) refuse('--folds must name a folder that exists');
    const before = snapshotNights(dir),
      nights = [...before.nights].sort();
    if (!nights.length) refuse('the captures folder holds no night');
    if (asked !== null && (toNight(toMs(asked)) !== asked || asked < nights[0])) refuse('--night must be a date such as 2026-12-18, after the first night');
    /* A night later than the newest folder is a night that the archive does not have. It stays unknown. */
    const night = asked === null ? nights[nights.length - 1] : asked,
      span = night > nights[nights.length - 1] ? [...nights, night] : nights,
      { series, unreadable, unkeyed } = readSeries(dir, span, { folds }),
      population = populationVerdict(before, snapshotNights(dir), { tool: TOOL, evidence: [TOOL] });
    if (argv.includes('--replay')) {
      const r = replay(series);
      console.log(`${r.nights} night(s) with a figure to judge, ${r.quiet} without a move; ${unreadable} unreadable file(s), ${unkeyed} device(s) without a kind`);
      for (const [k, v] of [...r.rows].sort()) console.log(`  ${String(v.fired).padStart(3)} of ${String(v.looked).padStart(4)}  ${k}`);
      console.log(ruleLine(population));
    } else {
      const report = judgeNight(series, night),
        verdict = toVerdict(report, { evidence: [TOOL, 'the published verdict files of each night'] });
      if (argv.includes('--json')) console.log(JSON.stringify(verdict));
      else {
        for (const m of report.moves) console.log('MOVED   ' + sentence(m));
        for (const m of report.standing) console.log('STANDS  ' + sentence({ ...m, judgeChanged: null }));
        console.log(`${night}: ${report.checked} figure(s) judged, ${report.excluded} left out; ${unreadable} unreadable file(s), ${unkeyed} device(s) without a kind`);
        printVerdict(verdict);
        console.log(ruleLine(population));
      }
    }
  }
}
