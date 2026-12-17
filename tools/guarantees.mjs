#!/usr/bin/env node
/*
 * tools/guarantees.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * GUARANTEE CENSUS — find the promises the comments make, and ask which of them nothing checks.
 *
 * This repo writes its invariants into prose: "never fabricate on miss", "the bound is a REFUSAL,
 * not a clamp", "a refusal is a RESULT". Those sentences are load-bearing — they are what a reader
 * relies on and what a reviewer checks a change against — and nothing has ever enumerated them.
 *
 * `CPAP-AUTOHARVEST-FOLLOWUPS` ran this by hand over `capture-host/*.py` and turned "grep the daemon"
 * into 124 named sites. `CPAP-AUTOHARVEST-FOLLOWUPS-II` §3 records which half of that method is worth
 * keeping, and this tool is that half.
 *
 * ── THE HALF THAT IS **NOT** REUSED, deliberately ────────────────────────────────────────────────
 * The Python sweep then cross-referenced each guarantee's NAME against the test tree. It reported the
 * daemon 121/124 clean and was blind to both real gaps, because *named in a test* and *gated by a
 * test* are different properties — and in the other direction it would have condemned five guarantees
 * that are gated perfectly well TRANSITIVELY, through helpers that never mention them. A name match is
 * evidence of neither.
 *
 * So this tool does not grep the tests. It cross-references against SURVIVING MUTANTS, which is the
 * only signal that answers the question directly: a survivor is a line the suite cannot see change.
 * A surviving mutant sitting under a documented promise is a promise nothing checks — and that is a
 * far sharper prioritiser than raw survival count, because it separates "untested line" from
 * "untested line we have told the reader is guaranteed".
 *
 * USAGE
 *   node tools/guarantees.mjs --file clock.js [--file X …]     # census one or more files
 *   node tools/guarantees.mjs --spine                          # the JS spine (clock + DSPs)
 *   node tools/guarantees.mjs --spine --json                   # machine-readable
 *   node tools/guarantees.mjs --file clock.js --survivors s.json
 *        # cross-reference an NDJSON/JSON emitted by `mutate.mjs --json`; reports which surviving
 *        # mutants fall inside a guarantee's comment block, i.e. the UNGATED PROMISES.
 *   node tools/guarantees.mjs --selftest
 *
 * EXIT 0 the census covers every file asked for · 2 a file is not there, or `--survivors` holds no
 * record for it. Such a file prints "NO mutation data", never "0 with a SURVIVING mutant".
 *
 * SCOPE: comments only, and only real ones — the mask comes from `js-lex.mjs`, the ONE regex-aware lexer, so
 * a `/…/` containing quotes cannot desynchronise it and a keyword inside a string literal is not a
 * guarantee. JS only; the Python side was already swept by hand.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { codeMask } from './js-lex.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const optAll = (f) => argv.reduce((a, v, i) => (argv[i - 1] === f ? a.concat(v) : a), []);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const AS_JSON = has('--json');

/* The vocabulary, taken verbatim from the Python sweep so the two censuses are comparable. These are
   the words this codebase uses when it is making a promise rather than describing mechanics. */
const GUARANTEE_RE = /\b(never|always|must not|must never|must|cannot|guarantees?|refuses?|refusal|invariant|is an ALERT|not a silent)\b/i;

/* The JS spine: the modules whose comments carry contracts other modules inherit. */
const SPINE = [
  'clock.js',
  'integrator-dsp.js',
  'oxydex-dsp.js',
  'ecgdex-dsp.js',
  'ppgdex-dsp.js',
  'pulsedex-dsp.js',
  'hrvdex-dsp.js',
  'glucodex-dsp.js',
  'cpapdex-dsp.js',
  'motiondex-dsp.js',
  'dex-export.js',
  'metric-registry.js'
];

/* Comment RUNS, not lines. A guarantee is usually a sentence spread over a wrapped block comment, so
   the unit that matters is the contiguous commented region: it gives the promise a line RANGE, which
   is what a mutant line can then be tested against. */
function commentRuns(src) {
  const mask = codeMask(src); // 1 = code, 0 = comment/string
  const runs = [];
  let start = -1;
  // Line index for every offset, computed once.
  const lineOf = new Int32Array(src.length);
  let ln = 1;
  for (let i = 0; i < src.length; i++) {
    lineOf[i] = ln;
    if (src.charCodeAt(i) === 10) ln++;
  }
  for (let i = 0; i < src.length; i++) {
    const isComment = mask[i] === 0;
    if (isComment && start < 0) start = i;
    else if (!isComment && start >= 0) {
      runs.push({ a: start, b: i, from: lineOf[start], to: lineOf[i - 1] });
      start = -1;
    }
  }
  if (start >= 0) runs.push({ a: start, b: src.length, from: lineOf[start], to: lineOf[src.length - 1] });
  return runs.map((r) => ({ ...r, text: src.slice(r.a, r.b) }));
}

/* A run counts once even if it makes several promises — the unit is the promise SITE. The quoted
   sentence is the first matching one, so a reader can judge it without opening the file. */
function guaranteesIn(file) {
  const p = join(ROOT, file);
  if (!existsSync(p)) return null;
  return censusOf(file, readFileSync(p, 'utf8'));
}

/* PURE. `comments` is the population the sites were found in, so a file whose prose the vocabulary
   misses reads differently from a file with few comments. */
function censusOf(file, src) {
  const out = [];
  let comments = 0;
  for (const run of commentRuns(src)) {
    // Strings are masked too; only keep runs that actually look like comments.
    if (!/^\s*(\/\/|\/\*|\*)/.test(run.text)) continue;
    comments++;
    const flat = run.text
      .replace(/^[\s*/]+|[\s*/]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!GUARANTEE_RE.test(flat)) continue;
    const sentence = (flat.split(/(?<=[.!?])\s+/).find((s) => GUARANTEE_RE.test(s)) || flat).slice(0, 160);
    out.push({ file, from: run.from, to: run.to, sentence });
  }
  return { comments, sites: out };
}

/* PURE. One report row. `survivors` is null when no mutation data was asked for. A map with no entry
   for the file is a different fact from an entry with an empty list: the first was never mutated, so
   its count is null and `mutationData` says why. */
function rowFor(file, census, survivors) {
  if (census === null) return { file, missing: true, comments: null, guarantees: null, ungated: null, mutationData: null, sites: [] };
  const surv = survivors ? (survivors.get(file) ?? null) : null;
  const sites = census.sites.map((site) => {
    const hits = surv ? surv.filter((s) => s.line >= site.from && s.line <= site.to + NEAR) : null;
    return { ...site, ungated: hits ? hits.length : null, mutants: hits ? hits.map((h) => `${h.line} ${h.op ?? '(operator not recorded)'}`) : null };
  });
  return {
    file,
    missing: false,
    comments: census.comments,
    guarantees: sites.length,
    ungated: surv ? sites.filter((s) => s.ungated > 0).length : null,
    mutationData: survivors ? surv !== null : null,
    sites
  };
}

/* PURE. The closing line and the exit code, over every file ASKED FOR. */
function summaryOf(report) {
  const read = report.filter((r) => !r.missing);
  const noData = read.filter((r) => r.mutationData === false);
  const judged = read.filter((r) => r.mutationData);
  const sum = (a, k) => a.reduce((t, r) => t + r[k], 0);
  const asked = read.some((r) => r.mutationData !== null);
  const line =
    `${read.length} of ${report.length} file(s), ${sum(read, 'guarantees')} guarantee site(s) in ${sum(read, 'comments')} comment run(s)` +
    (asked ? `, ${judged.length ? sum(judged, 'ungated') : 'no count'} carrying a surviving mutant over ${judged.length} file(s) with mutation data` : '') +
    (noData.length ? ` · NO mutation data: ${noData.map((r) => r.file).join(', ')}` : '') +
    (read.length < report.length
      ? ` · not found: ${report
          .filter((r) => r.missing)
          .map((r) => r.file)
          .join(', ')}`
      : '');
  return { line, code: noData.length || read.length < report.length ? 2 : 0 };
}

/* Survivors from `mutate.mjs --json` (NDJSON, one object per file). A survivor is attributed to a
   guarantee when its line falls inside the comment run OR within `NEAR` lines after it — a promise
   documents the code that FOLLOWS it, and that code is where the mutant lands. */
const NEAR = 25;
function loadSurvivors(path) {
  const raw = readFileSync(path, 'utf8').trim();
  const byFile = new Map();
  /* 🔴 WHOLE-FILE JSON FIRST, THEN NDJSON — and REFUSE on an empty result.
     This read NDJSON only: split on newlines, `JSON.parse` each, `catch { continue }`. Handed a
     pretty-printed `.sweep.json` — which is what `tools/mutation-crawl.mjs` writes to
     `.mutation-crawl/<file>.sweep.json`, i.e. the survivor data this repo actually has on disk —
     EVERY line throws, every throw is swallowed, and the map comes back EMPTY. The caller then did
     `survivors.get(f) || []`, found no hits, and printed "0 with a SURVIVING mutant".
     A total parse failure, rendered as a clean all-clear, by the tool whose entire job is finding
     promises that nothing checks. Measured on cpapdex-dsp.js: reported 0, actual 3 — three guards
     whose trailing comments say "never fabricate", "never a raw", "never guessed into a night",
     each carrying an unkilled mutant on the guard line itself. */
  const whole = (() => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  })();
  const records = whole ? (Array.isArray(whole) ? whole : [whole]) : [];
  for (const d of records) {
    if (d && d.file && Array.isArray(d.survivors)) byFile.set(d.file, d.survivors);
  }
  if (!byFile.size) {
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (d && d.file && Array.isArray(d.survivors)) byFile.set(d.file, d.survivors);
    }
  }
  /* An empty map is never a legitimate answer here. The caller cannot tell "this file has no
     survivors" from "nothing parsed", and only one of those is a result — `empty-result-is-not-a-
     negative`, applied to the input rather than the output. Refuse rather than report a clean sweep
     over nothing. */
  if (!byFile.size) {
    console.error(
      '  ⚠ REFUSING: --survivors parsed 0 records from ' +
        path +
        '\n' +
        '    Neither whole-file JSON nor NDJSON yielded an object with { file, survivors[] }.\n' +
        '    Reporting "0 ungated" from this would be a clean all-clear over data that never loaded.'
    );
    process.exit(2);
  }
  return byFile;
}

function selftest() {
  let bad = 0;
  let n = 0;
  const ck = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  };
  const src = ['// This never guesses.', 'const a = 1;', '// Adds two numbers.', "const b = 'it must not count';", ''].join('\n');
  const c = censusOf('a.js', src);
  ck('one promise in two comments; a string is neither', [c.sites.length, c.comments], [1, 2]);
  const plain = rowFor('a.js', c, null);
  ck('CONTROL: with no mutation data asked for, nothing is claimed', [plain.ungated, plain.mutationData, summaryOf([plain]).code], [null, null, 0]);
  const clean = rowFor('a.js', c, new Map([['a.js', []]]));
  ck('a mutated file with no survivor is a measured 0', [clean.ungated, clean.mutationData, summaryOf([clean]).code], [0, true, 0]);
  const other = rowFor('a.js', c, new Map([['b.js', [{ line: 2, op: 'x' }]]]));
  ck('a file the mutation run never covered has no count', [other.ungated, other.mutationData], [null, false]);
  ck('and its sites carry none', [other.sites[0].ungated, other.sites[0].mutants], [null, null]);
  ck('and the run exits 2 and names it', [summaryOf([other]).code, summaryOf([other]).line.includes('NO mutation data: a.js')], [2, true]);
  ck('a run with no mutation data at all prints no count', summaryOf([other]).line.includes(', no count carrying a surviving mutant over 0 file(s)'), true);
  const hit = rowFor('a.js', c, new Map([['a.js', [{ line: 2, op: 'num' }, { line: 2 }, { line: 900, op: 'far' }]]]));
  ck('a survivor below the promise counts, a far one does not', [hit.ungated, hit.sites[0].ungated], [1, 2]);
  ck('a survivor with no operator says so', hit.sites[0].mutants, ['2 num', '2 (operator not recorded)']);
  const gone = rowFor('gone.js', null, null);
  ck('a missing file stays in the report with null counts', [gone.missing, gone.guarantees, gone.comments], [true, null, null]);
  ck('and the summary counts it against the files asked for', [summaryOf([plain, gone]).code, summaryOf([plain, gone]).line.startsWith('1 of 2 file(s), 1 guarantee site(s) in 2 ')], [2, true]);
  ck('and names it', summaryOf([plain, gone]).line.endsWith('not found: gone.js'), true);
  console.log(bad ? `guarantees selftest: ${bad} FAILED` : `all ${n} selftests passed`);
  return bad ? 1 : 0;
}

function main() {
  const files = optAll('--file').concat(has('--spine') ? SPINE : []);
  if (!files.length) {
    console.error('nothing to census — pass --file <path> or --spine');
    return 2;
  }
  const survPath = opt('--survivors', null);
  if (survPath && !existsSync(survPath)) {
    console.error('survivors file not found: ' + survPath);
    return 2;
  }
  const survivors = survPath ? loadSurvivors(survPath) : null;
  const report = files.map((f) => rowFor(f, guaranteesIn(f), survivors));
  for (const r of report) if (r.missing) console.error('  ⚠ not found: ' + r.file);
  const { line, code } = summaryOf(report);
  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
    return code;
  }
  for (const r of report) {
    if (r.missing) continue;
    const mut = r.mutationData === null ? '' : r.mutationData ? `, ${r.ungated} with a SURVIVING mutant` : ', NO mutation data for this file';
    console.log(`\n${r.file}  —  ${r.guarantees} guarantee site(s) in ${r.comments} comment run(s)${mut}`);
    for (const s of r.sites) {
      if (survivors && !s.ungated) continue; // with survivor data, show only the ungated ones
      console.log('  L' + s.from + '-' + s.to + (s.ungated ? '  ⚠ ' + s.ungated + ' survivor(s): ' + s.mutants.join(' · ') : ''));
      console.log('      ' + s.sentence);
    }
  }
  console.log(`\n── ${line} ──`);
  if (survivors) console.log('   A survivor under a documented promise is a promise nothing checks.');
  return code;
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(argv, { valued: ['--file', '--survivors'], boolean: ['--spine', '--json', '--selftest'] }, { tool: 'guarantees' });
  /* The code is SET, not passed to `process.exit`, which can cut a long `--json` report on a pipe. */
  process.exitCode = has('--selftest') ? selftest() : main();
}
