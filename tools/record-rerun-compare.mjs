/*
 * tools/record-rerun-compare.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * COMPARE A RE-RUN OF THE SYNTHETIC ANALYSIS PAGES WITH THE COMMITTED RECORDS.
 *
 * `tools/analysis-rerun.mjs` drives each synthetic analysis page and writes the result object of
 * each page into one report. Its header says that it produces the left side of a comparison only.
 * This tool is the right side. Each record under `analysis/published-numbers/` that names an
 * `analysis-rerun.mjs --only <page>` invocation keeps the full result of its run below `result`.
 * The pages seed their own cohorts, so a re-run on unchanged code gives the same result. A leaf
 * that differs means that the code moved the number after the record.
 *
 * WHAT IT COMPARES. For each page, the newest record. For each leaf below `result` in the record,
 * the value at the same path in the run. The compare is exact. It uses no tolerance, because the
 * producers are deterministic.
 *
 * WHAT IT DOES NOT COMPARE. The `claims` of a record are the values as the paper rounds them. The
 * gate for those is `tools/paper-claim-markers.mjs`. A leaf that only the run holds does not red
 * the compare, because a page can publish more than a record kept. A leaf that only the record
 * holds does not red it either, because a record can keep a note that its author wrote below
 * `result`. Measured 2026-12-12: the record of `rmssd-equivalence` keeps one such key. Both counts
 * are printed, and the paths of the second are named.
 *
 * A PAGE THAT DID NOT RUN IS NOT A PASS. A record with no entry in the report, or with an entry
 * that captured nothing, is excluded with its reason. A report that covers no record is NOT_RUN.
 *
 * It reads the report and the records. It writes nothing.
 *
 * Usage
 *   node tools/record-rerun-compare.mjs --run <report.json>           print one line for each record
 *   node tools/record-rerun-compare.mjs --run <report.json> --json    print the tepna.verdict/1 object
 *   node tools/record-rerun-compare.mjs --verdict-sample              print a sample verdict alone
 *   node tools/record-rerun-compare.mjs --selftest                    known answers, no file read
 *
 * Exit: 0 when no compared record differs, 1 when one differs, 2 when nothing was compared.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RECORD_DIR = 'analysis/published-numbers';
const SELF = 'tools/record-rerun-compare.mjs';
const INVOCATION_RE = /analysis-rerun\.mjs\b[^·|]*?--only\s+(?:[\w./-]*\/)?([\w.-]+\.html)/;
/** A key that holds the time of the run. It differs in each run and is not a result. */
const VOLATILE = new Set(['generated', 'generatedAt', 'at', 'ms', 'runtimeSeconds']);
const SHOWN_PATHS = 5;

/**
 * @typedef {{ name: string, page: string, generated: string, result: unknown }} Rec
 * @typedef {{ record: string, page: string, state: 'compared'|'excluded', reason: string, identical: number,
 *   different: number, absent: number, onlyInRun: number, paths: string[] }} Row
 */

/**
 * @param {string} name
 * @param {any} json
 * @returns {Rec|null} null when the record names no re-run page or keeps no result
 */
export function readRecord(name, json) {
  const inv = json && typeof json.invocation === 'string' ? json.invocation : '';
  const m = INVOCATION_RE.exec(inv);
  if (!m || !json.result || typeof json.result !== 'object') return null;
  return { name, page: m[1], generated: typeof json.generated === 'string' ? json.generated : '', result: json.result };
}

/**
 * The newest record for each page. An older record of the same page states a superseded run.
 * @param {Rec[]} recs
 * @returns {Rec[]}
 */
export function newestForEachPage(recs) {
  /** @type {Map<string, Rec>} */
  const by = new Map();
  for (const r of recs) {
    const have = by.get(r.page);
    if (!have || `${r.generated}|${r.name}` > `${have.generated}|${have.name}`) by.set(r.page, r);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {unknown} v
 * @param {string} path
 * @param {Map<string, unknown>} out
 */
function leaves(v, path, out) {
  if (v !== null && typeof v === 'object') {
    const entries = Array.isArray(v) ? v.map((x, i) => /** @type {[string, unknown]} */ ([String(i), x])) : Object.entries(v);
    if (entries.length === 0) out.set(path, Array.isArray(v) ? '[]' : '{}');
    for (const [k, x] of entries) if (!VOLATILE.has(k)) leaves(x, path ? `${path}/${k}` : k, out);
  } else out.set(path, v);
}

/**
 * @param {unknown} recorded
 * @param {unknown} ran
 * @returns {{ identical: number, different: number, absent: number, onlyInRun: number, paths: string[] }}
 */
export function compareResult(recorded, ran) {
  /** @type {Map<string, unknown>} */
  const a = new Map();
  /** @type {Map<string, unknown>} */
  const b = new Map();
  leaves(recorded, '', a);
  leaves(ran, '', b);
  let identical = 0;
  let different = 0;
  let absent = 0;
  /** @type {string[]} */
  const paths = [];
  for (const [p, v] of a) {
    if (!b.has(p)) {
      absent += 1;
      paths.push(`${p} (absent from the run)`);
    } else if (Object.is(v, b.get(p))) identical += 1;
    else {
      different += 1;
      paths.push(p);
    }
  }
  let onlyInRun = 0;
  for (const p of b.keys()) if (!a.has(p)) onlyInRun += 1;
  return { identical, different, absent, onlyInRun, paths };
}

/**
 * @param {Rec[]} recs the newest record for each page
 * @param {any} report the parsed report of `analysis-rerun.mjs`
 * @returns {Row[]}
 */
export function compareAll(recs, report) {
  const tools = report && report.tools && typeof report.tools === 'object' ? report.tools : {};
  return recs.map((r) => {
    /** @type {Row} */
    const row = { record: r.name, page: r.page, state: 'excluded', reason: '', identical: 0, different: 0, absent: 0, onlyInRun: 0, paths: [] };
    const entry = tools[r.page];
    if (!entry) return { ...row, reason: 'the report has no entry for the page' };
    if (entry.err || entry.result === null || entry.result === undefined) return { ...row, reason: 'the page captured no result in the run' };
    const c = compareResult(r.result, entry.result);
    if (c.identical + c.different === 0) return { ...row, ...c, paths: [], reason: 'the record and the run share no leaf' };
    return { ...row, ...c, state: 'compared' };
  });
}

/**
 * @param {Row[]} rows
 * @param {{ commit: string|null, at?: string }} by
 */
export function verdictFor(rows, by) {
  const compared = rows.filter((r) => r.state === 'compared');
  const excluded = rows.filter((r) => r.state === 'excluded');
  const moved = compared.filter((r) => r.different > 0);
  /** @type {string} */
  let status = 'PASS';
  /** @type {string|null} */
  let reason = null;
  if (compared.length === 0) {
    status = 'NOT_RUN';
    reason = rows.length === 0 ? 'no record names a re-run page' : `none of ${rows.length} records was compared: ${excluded[0].reason}`;
  } else if (moved.length > 0) {
    status = 'FAIL';
    reason = `${moved.length} of ${compared.length} compared records differ from the run: ${moved.map((r) => r.record).join(', ')}`;
  } else if (excluded.length > 0) {
    status = 'SHORTFALL';
    reason = `${excluded.length} of ${rows.length} records were not compared: ${excluded.map((r) => `${r.record} (${r.reason})`).join('; ')}`;
  }
  const v = Verdict.make({
    gate: 'record-rerun-compare',
    status,
    population: { checked: compared.length, eligible: rows.length, excluded: excluded.length },
    criterion: { name: 'records_that_differ_from_the_run', threshold: 0, unit: 'records', direction: 'lte' },
    /* NOT_RUN examined nothing, so it carries no measurement. `verdict.js` refuses a number there. */
    result:
      status === 'NOT_RUN'
        ? null
        : {
            differing: moved.length,
            leavesIdentical: compared.reduce((s, r) => s + r.identical, 0),
            leavesDifferent: compared.reduce((s, r) => s + r.different, 0),
            leavesAbsentFromRun: compared.reduce((s, r) => s + r.absent, 0)
          },
    evidence: [SELF, 'tools/analysis-rerun.mjs', RECORD_DIR],
    reason,
    producedBy: by.commit ? { tool: SELF, commit: by.commit } : { tool: SELF, commit: null, commitReason: 'the tree is not a git checkout, or git did not answer' },
    at: by.at
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`record-rerun-compare: the verdict is invalid under verdict.js: ${chk.errors.join(' | ')}`);
  return v;
}

function headCommit() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** @param {Row[]} rows */
function toText(rows) {
  const out = [];
  for (const r of rows) {
    if (r.state === 'excluded') {
      out.push(`⊘ ${r.record} (${r.page}): not compared. ${r.reason}.`);
      continue;
    }
    const bad = r.different;
    out.push(`${bad ? '✗' : '✓'} ${r.record} (${r.page}): ${r.identical} leaves identical, ${r.different} different, ${r.absent} absent from the run, ${r.onlyInRun} only in the run.`);
    for (const p of r.paths.slice(0, SHOWN_PATHS)) out.push(`    ${p}`);
    if (r.paths.length > SHOWN_PATHS) out.push(`    and ${r.paths.length - SHOWN_PATHS} more`);
  }
  return out.join('\n');
}

const SAMPLE_RECS = [
  { name: 'a-2026-01-02.json', page: 'a-analysis.html', generated: '2026-01-02', result: { n: 240, m: { icc: 0.91, list: [1, 2] }, generated: 'then' } },
  { name: 'b-2026-01-02.json', page: 'b-analysis.html', generated: '2026-01-02', result: { k: 1 } }
];
const SAMPLE_REPORT = {
  tools: {
    'a-analysis.html': { err: null, result: { n: 240, m: { icc: 0.91, list: [1, 2] }, generated: 'now', extra: 5 } },
    'b-analysis.html': { err: null, result: { k: 1 } }
  }
};

function selftest() {
  let pass = 0;
  const fails = [];
  /** @param {string} label @param {unknown} got @param {unknown} want */
  const eq = (label, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) pass += 1;
    else fails.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  const BY = { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' };
  eq(
    'a record with a re-run invocation names its page',
    readRecord('x.json', { invocation: 'node tools/analysis-rerun.mjs --only papers/q-analysis.html --paper-scale', result: { k: 1 } })?.page,
    'q-analysis.html'
  );
  eq('a record of another producer is not a re-run record', readRecord('x.json', { invocation: 'node tools/other.mjs --only q.html', result: { k: 1 } }), null);
  eq('a record with no result is not compared', readRecord('x.json', { invocation: 'node tools/analysis-rerun.mjs --only q.html' }), null);
  eq(
    'the newest record of a page wins',
    newestForEachPage([
      { name: 'a-1.json', page: 'a.html', generated: '2026-01-01', result: {} },
      { name: 'a-2.json', page: 'a.html', generated: '2026-02-01', result: {} }
    ]).map((r) => r.name),
    ['a-2.json']
  );
  const same = compareResult(SAMPLE_RECS[0].result, SAMPLE_REPORT.tools['a-analysis.html'].result);
  eq('the time of the run is not a leaf, and a leaf only in the run does not differ', same, { identical: 4, different: 0, absent: 0, onlyInRun: 1, paths: [] });
  const moved = compareResult({ n: 240, m: { icc: 0.91 }, gone: 3 }, { n: 240, m: { icc: 0.92 } });
  eq('a moved leaf and a leaf absent from the run are both named', moved, { identical: 1, different: 1, absent: 1, onlyInRun: 0, paths: ['m/icc', 'gone (absent from the run)'] });
  eq('a number and its string are different leaves', compareResult({ k: 1 }, { k: '1' }).different, 1);
  eq('NaN equals NaN, so an absent statistic does not red itself', compareResult({ k: Number.NaN }, { k: Number.NaN }).identical, 1);
  eq('null is a leaf, and null against a number differs', compareResult({ k: null }, { k: 0 }).different, 1);
  const vPass = verdictFor(compareAll(SAMPLE_RECS, SAMPLE_REPORT), BY);
  eq('all records identical is PASS over the count compared', [vPass.status, vPass.population.checked, vPass.population.excluded], ['PASS', 2, 0]);
  const partial = { tools: { 'a-analysis.html': SAMPLE_REPORT.tools['a-analysis.html'], 'b-analysis.html': { err: 'timeout', result: null } } };
  const vShort = verdictFor(compareAll(SAMPLE_RECS, partial), BY);
  eq('a page that captured nothing is excluded, and the verdict is SHORTFALL', [vShort.status, vShort.population.checked, vShort.population.excluded], ['SHORTFALL', 1, 1]);
  const vNone = verdictFor(compareAll(SAMPLE_RECS, { tools: {} }), BY);
  eq('a report that covers no record is NOT_RUN, never PASS', [vNone.status, vNone.population.checked], ['NOT_RUN', 0]);
  const vEmpty = verdictFor(compareAll(SAMPLE_RECS, {}), BY);
  eq('a report with no tools block is NOT_RUN', vEmpty.status, 'NOT_RUN');
  const bad = { tools: { 'a-analysis.html': { err: null, result: { n: 241, m: { icc: 0.91, list: [1, 2] } } }, 'b-analysis.html': SAMPLE_REPORT.tools['b-analysis.html'] } };
  const vFail = verdictFor(compareAll(SAMPLE_RECS, bad), BY);
  eq('one moved leaf is FAIL and the reason names the record', [vFail.status, vFail.result.differing, /a-2026-01-02\.json/.test(String(vFail.reason))], ['FAIL', 1, true]);
  const noteOnly = { tools: { 'a-analysis.html': SAMPLE_REPORT.tools['a-analysis.html'], 'b-analysis.html': { err: null, result: { k: 1 } } } };
  const withNote = [SAMPLE_RECS[0], { ...SAMPLE_RECS[1], result: { k: 1, note: 'written by hand' } }];
  const vNote = verdictFor(compareAll(withNote, noteOnly), BY);
  eq('a leaf that only the record holds is counted and does not red the record', [vNote.status, vNote.result.leavesAbsentFromRun], ['PASS', 1]);
  const other = compareAll([{ name: 'c.json', page: 'c.html', generated: '', result: { k: 1 } }], { tools: { 'c.html': { err: null, result: { other: 1 } } } });
  eq('a record that shares no leaf with the run is excluded, not red', [other[0].state, other[0].reason], ['excluded', 'the record and the run share no leaf']);
  eq('a null commit carries its reason and still validates', verdictFor(compareAll(SAMPLE_RECS, SAMPLE_REPORT), { commit: null, at: BY.at }).producedBy.commit, null);
  for (const f of fails) console.log(`  differs: ${f}`);
  console.log(`record-rerun-compare selftest: ${pass} passed, ${fails.length} failed`);
  return fails.length === 0;
}

function main() {
  const argv = process.argv.slice(2);
  /** @type {string|null} */
  let run = null;
  /** @type {Set<string>} */
  const on = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--run' && i + 1 < argv.length) {
      run = argv[i + 1];
      i += 1;
    } else if (a === '--json' || a === '--selftest' || a === '--verdict-sample') on.add(a);
    else {
      console.error(`record-rerun-compare: cannot read the argument ${a}. Usage: --run <report.json> [--json] | --verdict-sample | --selftest`);
      process.exit(2);
    }
  }
  if (on.has('--selftest')) process.exit(selftest() ? 0 : 1);
  if (on.has('--verdict-sample')) {
    console.log(JSON.stringify(verdictFor(compareAll(SAMPLE_RECS, SAMPLE_REPORT), { commit: headCommit() })));
    return;
  }
  if (!run) {
    console.error('record-rerun-compare: give --run <report.json>, the file that tools/analysis-rerun.mjs wrote with --out.');
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(resolve(run), 'utf8'));
  /** @type {Rec[]} */
  const recs = [];
  for (const name of readdirSync(join(ROOT, RECORD_DIR))
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    const r = readRecord(name, JSON.parse(readFileSync(join(ROOT, RECORD_DIR, name), 'utf8')));
    if (r) recs.push(r);
  }
  const rows = compareAll(newestForEachPage(recs), report);
  const v = verdictFor(rows, { commit: headCommit() });
  if (on.has('--json')) console.log(JSON.stringify(v));
  else {
    console.log(toText(rows));
    console.log(
      `record-rerun-compare: ${v.status}. ${v.population.checked} of ${v.population.eligible} records compared, ${v.result ? v.result.differing : 'none'} differ.${v.reason ? ` ${v.reason}.` : ''}`
    );
    console.log(JSON.stringify(v));
  }
  process.exit(v.status === 'FAIL' ? 1 : v.status === 'NOT_RUN' ? 2 : 0);
}

if (isCliEntry(import.meta.url)) main();
