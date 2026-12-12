/*
 * tools/papers-audit.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ONE ROW FOR EACH PAPER, READ FROM THE COMMITTED RECORDS.
 *
 * `papers/PAPERS-AUDIT.md` was a hand ledger with one status row for each paper. Its last
 * reconciliation was 2026-07-08 and it went stale twice: it kept a DRAFT status for papers that had
 * a committed record, and it had no row for papers that came later. This tool replaces the table.
 * It holds no status of its own. Each cell is read from a file in the tree at the time of the run.
 *
 * WHAT A ROW SAYS.
 *   records   how many files under `analysis/published-numbers/` name this paper in `publishedIn`
 *   newest    the record with the latest `generated` date, with its producer and `producerCommit`
 *   markers   how many CLAIM markers in the paper cite the newest record, how many cite an older
 *             record of this paper, and how many cite any other source
 *
 * WHAT A ROW DOES NOT SAY. It does not say that a paper is correct or complete. A paper with no
 * record prints `no record`, which is an absence and not a count of zero. The gate that decides
 * whether a marker resolves is `tools/paper-claim-markers.mjs`.
 *
 * It reads `papers/*.html` and `analysis/published-numbers/*.json`. It writes nothing.
 *
 * Usage
 *   node tools/papers-audit.mjs             print the table as Markdown
 *   node tools/papers-audit.mjs --json      print the rows as JSON
 *   node tools/papers-audit.mjs --selftest  known answers over planted inputs, no file read
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAPER_DIR = 'papers';
const RECORD_DIR = 'analysis/published-numbers';
/** The index page and the analysis pages live beside the papers and are not papers. */
const NOT_A_PAPER = /^(papers\.html|.*-analysis\.html)$/;
const MARKER_RE = /CLAIM\s+[A-Za-z_][\w.]*\s*=\s*[^<>]*?\s+FROM\s+([\w./-]+)#/g;
const HEX_RE = /^[0-9a-f]{7,40}$/;
const HEX_PREFIX_RE = /^([0-9a-f]{7,40})[^0-9a-f]/;

/**
 * @typedef {{ name: string, publishedIn: string[], generated: string|null, producer: string|null, commit: string|null }} RecordRow
 * @typedef {{ paper: string, records: number, newest: string|null, generated: string|null, producer: string|null,
 *   commit: string|null, commitNote: string, onNewest: number|null, onOlder: number|null, onOther: number }} PaperRow
 */

/**
 * `producerCommit` is free text in some records. Only a bare hash is a commit; a hash with words
 * after it is a qualified commit; anything else is not a commit and prints as its absence.
 * @param {unknown} raw
 * @returns {{ commit: string|null, note: string }}
 */
export function readCommit(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { commit: null, note: 'none recorded' };
  const s = raw.trim();
  if (HEX_RE.test(s)) return { commit: s.slice(0, 9), note: '' };
  const m = HEX_PREFIX_RE.exec(s);
  if (m) return { commit: m[1].slice(0, 9), note: 'qualified in the record' };
  return { commit: null, note: 'not a commit in the record' };
}

/**
 * @param {string} name the record's file name
 * @param {any} json the parsed record
 * @returns {RecordRow}
 */
export function readRecord(name, json) {
  const pub = json && json.publishedIn;
  const list = Array.isArray(pub) ? pub : typeof pub === 'string' ? [pub] : [];
  return {
    name,
    publishedIn: list.filter((x) => typeof x === 'string'),
    generated: json && typeof json.generated === 'string' ? json.generated.slice(0, 10) : null,
    producer: json && typeof json.producer === 'string' ? json.producer : null,
    commit: json && typeof json.producerCommit === 'string' ? json.producerCommit : null
  };
}

/**
 * A record names its paper by path somewhere in `publishedIn`. The match is on the whole file name,
 * so `papers/a.html` does not claim a record of `papers/a-b.html`.
 * @param {RecordRow} rec
 * @param {string} paper the paper's file name, for example `nights-icc.html`
 */
export function names(rec, paper) {
  const needle = `${PAPER_DIR}/${paper}`;
  return rec.publishedIn.some((p) => {
    const at = p.indexOf(needle);
    return at >= 0 && (at === 0 || !/[\w-]/.test(p[at - 1]));
  });
}

/**
 * @param {{ name: string, html: string }[]} papers
 * @param {RecordRow[]} records
 * @returns {PaperRow[]}
 */
export function audit(papers, records) {
  return papers
    .filter((p) => !NOT_A_PAPER.test(p.name))
    .map((p) => {
      const mine = records.filter((r) => names(r, p.name)).sort((a, b) => `${a.generated}|${a.name}`.localeCompare(`${b.generated}|${b.name}`));
      const newest = mine.length ? mine[mine.length - 1] : null;
      const older = new Set(mine.slice(0, -1).map((r) => `${RECORD_DIR}/${r.name}`));
      let onNewest = 0;
      let onOlder = 0;
      let onOther = 0;
      for (const m of p.html.matchAll(MARKER_RE)) {
        if (newest && m[1] === `${RECORD_DIR}/${newest.name}`) onNewest += 1;
        else if (older.has(m[1])) onOlder += 1;
        else onOther += 1;
      }
      const c = readCommit(newest ? newest.commit : null);
      return {
        paper: p.name.replace(/\.html$/, ''),
        records: mine.length,
        newest: newest ? newest.name : null,
        generated: newest ? newest.generated : null,
        producer: newest ? newest.producer : null,
        commit: c.commit,
        commitNote: newest ? c.note : '',
        /* With no record there is no newest record to count against, so the cell is absent. */
        onNewest: newest ? onNewest : null,
        onOlder: newest ? onOlder : null,
        onOther
      };
    })
    .sort((a, b) => a.paper.localeCompare(b.paper));
}

/** @param {string|null} s */
function cell(s) {
  return s === null || s === '' ? 'none' : s.replace(/\|/g, '/').replace(/\s+/g, ' ');
}

/**
 * @param {PaperRow[]} rows
 * @param {number} strays records that name no paper
 */
export function toMarkdown(rows, strays) {
  const out = [
    '| Paper | Records | Newest record | Generated | Producer commit | Producer | Markers on the newest record | Markers on an older record | Markers on another source |',
    '|---|---|---|---|---|---|---|---|---|'
  ];
  for (const r of rows) {
    if (r.newest === null) {
      out.push(`| ${r.paper} | no record | no record | no record | no record | no record | not applicable | not applicable | ${r.onOther} |`);
      continue;
    }
    const commit = r.commit === null ? r.commitNote : r.commitNote ? `${r.commit} (${r.commitNote})` : r.commit;
    const producer = cell(r.producer);
    out.push(
      `| ${r.paper} | ${r.records} | ${r.newest.replace(/\.json$/, '')} | ${cell(r.generated)} | ${commit} | ${producer.length > 70 ? `${producer.slice(0, 67)}...` : producer} | ${r.onNewest} | ${r.onOlder} | ${r.onOther} |`
    );
  }
  const withRecord = rows.filter((r) => r.newest !== null).length;
  out.push('');
  out.push(`Papers: ${rows.length}. With a committed record: ${withRecord}. With no record: ${rows.length - withRecord}.`);
  out.push(`Records under \`${RECORD_DIR}/\` that name no paper: ${strays}.`);
  return out.join('\n');
}

function selftest() {
  let pass = 0;
  const fails = [];
  /** @param {string} label @param {unknown} got @param {unknown} want */
  const eq = (label, got, want) => {
    if (JSON.stringify(got) === JSON.stringify(want)) pass += 1;
    else fails.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  };
  const recs = [
    readRecord('a-2026-01-01.json', { publishedIn: 'papers/a.html §3', generated: '2026-01-01', producer: 'tools/x.mjs', producerCommit: 'abcdef1' }),
    readRecord('a-2026-02-01.json', { publishedIn: ['papers/a.html'], generated: '2026-02-01T10:00:00Z', producer: 'tools/x.mjs', producerCommit: 'abcdef1234567 plus a flag' }),
    readRecord('ab-2026-03-01.json', { publishedIn: 'papers/a-b.html', generated: '2026-03-01', producerCommit: null }),
    readRecord('z-2026-03-01.json', { publishedIn: 'briefs/Z.md', generated: '2026-03-01', producerCommit: 'not applicable: outside' })
  ];
  const F = `${RECORD_DIR}/`;
  const rows = audit(
    [
      {
        name: 'a.html',
        html: `<p>CLAIM n = 4 FROM ${F}a-2026-02-01.json#claims/n</p><!-- CLAIM m = 2 FROM ${F}a-2026-01-01.json#claims/m --><p>CLAIM k = 1 FROM analysis/other.json#k</p>`
      },
      { name: 'a-b.html', html: '<p>no marker</p>' },
      { name: 'c.html', html: `<p>CLAIM k = 1 FROM ${F}z-2026-03-01.json#claims/k</p>` },
      { name: 'papers.html', html: '' },
      { name: 'c-analysis.html', html: '' }
    ],
    recs
  );
  eq(
    'the index and the analysis page are not papers',
    rows.map((r) => r.paper),
    ['a', 'a-b', 'c']
  );
  eq('two records name paper a', rows[0].records, 2);
  eq('the newest record is the later date', rows[0].newest, 'a-2026-02-01.json');
  eq('the generated date is cut to the day', rows[0].generated, '2026-02-01');
  eq('markers split by the record they cite', [rows[0].onNewest, rows[0].onOlder, rows[0].onOther], [1, 1, 1]);
  eq('a hash with words after it is a qualified commit', [rows[0].commit, rows[0].commitNote], ['abcdef123', 'qualified in the record']);
  eq('a record of a-b is not a record of a', rows[1].records, 1);
  eq('a null commit is an absence', [rows[1].commit, rows[1].commitNote], [null, 'none recorded']);
  eq('a paper with no record has no marker count against a record', [rows[2].records, rows[2].newest, rows[2].onNewest, rows[2].onOther], [0, null, null, 1]);
  eq('free text is not a commit', readCommit('not applicable: outside'), { commit: null, note: 'not a commit in the record' });
  eq('a bare hash is a commit', readCommit('f9e6a3e9968ee63571ceedca95a7836ce14e005e'), { commit: 'f9e6a3e99', note: '' });
  const md = toMarkdown(rows, 1);
  eq('a paper with no record prints the absence', md.includes('| c | no record | no record |'), true);
  eq('the table has one line for each paper', md.split('\n').filter((l) => l.startsWith('| ')).length, 4);
  eq('the totals line counts both groups', md.includes('Papers: 3. With a committed record: 2. With no record: 1.'), true);
  for (const f of fails) console.log(`  differs: ${f}`);
  console.log(`papers-audit selftest: ${pass} passed, ${fails.length} failed`);
  return fails.length === 0;
}

function main() {
  const argv = process.argv.slice(2);
  const known = new Set(['--json', '--selftest']);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) {
    console.error(`papers-audit: unknown argument ${unknown.join(' ')}. Usage: node tools/papers-audit.mjs [--json | --selftest]`);
    process.exit(2);
  }
  if (argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);
  const papers = readdirSync(join(ROOT, PAPER_DIR))
    .filter((f) => f.endsWith('.html'))
    .sort()
    .map((name) => ({ name, html: readFileSync(join(ROOT, PAPER_DIR, name), 'utf8') }));
  const records = readdirSync(join(ROOT, RECORD_DIR))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((name) => readRecord(name, JSON.parse(readFileSync(join(ROOT, RECORD_DIR, name), 'utf8'))));
  if (papers.length === 0 || records.length === 0) {
    console.error(`papers-audit: read ${papers.length} papers and ${records.length} records. An empty read is not an audit.`);
    process.exit(2);
  }
  const rows = audit(papers, records);
  const strays = records.filter((r) => !papers.some((p) => !NOT_A_PAPER.test(p.name) && names(r, p.name))).length;
  if (argv.includes('--json')) console.log(JSON.stringify({ papers: rows, recordsRead: records.length, recordsThatNameNoPaper: strays }, null, 2));
  else console.log(toMarkdown(rows, strays));
}

if (isCliEntry(import.meta.url)) main();
