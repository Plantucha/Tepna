#!/usr/bin/env node
/*
 * tools/display-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * DOES A PAGE AGREE WITH ITSELF? — six mechanical checks over what a node PRINTS.
 *
 * A DSP test holds a number against a truth. Nothing holds a page against itself: the status mark
 * against the range printed in the same row, the hero tier against the quality rows below it, a
 * dash arm against the inputs that hold its absence. Each check here reads only what the page
 * prints, so it needs no truth table and no threshold of its own.
 *
 * The six methods passed a refusal test before this file was written (board #19533 lines,
 * #19547 results, 2026-12-22). Each test had a known hit, a control and a line that refuses the
 * method. Two more ideas did not come in: the constants test was REFUSED by its own line, and the
 * closure census is a ledger rule, not a page check.
 *
 *   1 rowCensus         a value inside its printed Normal range with a poor mark, or outside with ok
 *   2 twoVerdicts       the hero prints a tier word while a quality row of the same page is bad
 *   3 absentArms        a cell that prints a value on each input that holds the absence it names
 *   4 lengthLadder      a duration that lost time with no cut named; a value from under 5 pulses
 *   5 conservation      items written, minus counted, minus named as excluded = a silent drop
 *   6 pairedContaminant a value moved, its sub-line did not, and the coverage moved
 *
 * WHAT THE LIVE RUN EXAMINES. One adapter: ECGDex, because it publishes its summary rows as data
 * (`window.__summaryRows`). The run renders synthetic records in a vm realm and applies methods 1,
 * 2 and 3. Methods 4, 5 and 6 are library functions with a selftest; no live adapter feeds them yet.
 * The realm needs one reader injected at a source anchor. An absent anchor is NOT_RUN and exit 2:
 * the tool could not look, which is not a pass.
 *
 * INPUT IS SYNTHETIC ONLY: `ECGDSP.genSynthetic` and the committed `uploads/synthetic_ecgdex_*`
 * files. The tool reads no captured recording and writes no file.
 *
 *   node tools/display-census.mjs                    # live run, one tepna.verdict/1 + a human table
 *   node tools/display-census.mjs --json             # the verdict object alone
 *   node tools/display-census.mjs --selftest         # the plants; no realm
 *   node tools/display-census.mjs --verdict-sample   # a verdict over the built-in pages; no realm
 *
 * EXIT: 0 PASS · 1 FAIL (a page contradicts itself) · 2 could not look.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { readRunsSidecar } from './trio-fold-validity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Verdict = require(join(ROOT, 'verdict.js'));
const TOOL = 'tools/display-census.mjs';

/* ── cell readers ───────────────────────────────────────────────────────────────────────────── */

/* A printed number, or null. `null` here means "not a number on the page", never zero. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/,/g, '').replace(/−/g, '-').trim();
  return /^[-+]?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/* The cells that print no range. The hyphen is a table mark here; the tool reads no stdin. */
const EMPTY_CELLS = ['', '—', '\u002d', '–'];

/* Normal cell → predicate. `null`: the row prints no range, so it is not eligible. `undefined`:
   the row prints a range this parser cannot read, so it is eligible and EXCLUDED, with the cell. */
export function parseNormal(cell) {
  const s = String(cell == null ? '' : cell)
    .replace(/−/g, '-')
    .replace(/\s+/g, '')
    .replace(/,/g, '');
  if (EMPTY_CELLS.includes(s)) return null;
  const n = '(-?\\d+(?:\\.\\d+)?)';
  const forms = [
    [new RegExp(`^(?:≥|>=)${n}$`), (m) => (x) => x >= +m[1]],
    [new RegExp(`^>${n}$`), (m) => (x) => x > +m[1]],
    [new RegExp(`^(?:≤|<=)${n}$`), (m) => (x) => x <= +m[1]],
    [new RegExp(`^<${n}$`), (m) => (x) => x < +m[1]],
    [new RegExp(`^${n}[–-]${n}$`), (m) => (x) => x >= +m[1] && x <= +m[2]],
    [/^±(\d+(?:\.\d+)?)$/, (m) => (x) => Math.abs(x) <= +m[1]]
  ];
  for (const [re, make] of forms) {
    const m = s.match(re);
    if (m) return make(m);
  }
  return undefined;
}

const GOOD = /^(ok|good)$/i;
const POOR = /^(warn|watch|bad|high|low|alert)$/i;

/* ── 1 · row census ─────────────────────────────────────────────────────────────────────────── */

/* rows: [label, value, unit, normal, status, note]. Eligible: a graded row that prints a range. */
export function rowCensus(rows) {
  const out = { eligible: 0, checked: 0, excluded: [], hits: [] };
  for (const r of rows || []) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const [label, value, , normal, status] = r;
    const st = String(status || '').trim();
    if (!GOOD.test(st) && !POOR.test(st)) continue;
    const inRange = parseNormal(normal);
    if (inRange === null) continue;
    out.eligible++;
    const x = num(value);
    if (inRange === undefined || x === null) {
      out.excluded.push({ label, reason: inRange === undefined ? 'normal-cell-unreadable' : 'value-not-numeric', normal, value });
      continue;
    }
    out.checked++;
    const inside = inRange(x);
    if (inside && POOR.test(st)) out.hits.push({ label, value, normal, status: st, kind: 'inside-range-marked-poor' });
    else if (!inside && GOOD.test(st)) out.hits.push({ label, value, normal, status: st, kind: 'outside-range-marked-ok' });
  }
  return out;
}

/* ── 2 · two verdicts on one page ───────────────────────────────────────────────────────────── */

const NO_TIER = /^\s*$|^—|not scored|no .*score|refused|insufficient|too (few|short)/i;

/* heroNote: the tier line of the hero. quality: the declared labels of this app's quality rows.
   `examined` is false when the page holds none of them: the census had nothing to read. */
export function twoVerdicts({ heroNote, rows, quality }) {
  const tier = !NO_TIER.test(String(heroNote || ''));
  const all = (rows || []).filter((r) => Array.isArray(r));
  const q = all.filter((r) => quality.includes(r[0]));
  const bad = q.filter((r) => /^bad$/i.test(String(r[4]))).map((r) => ({ label: r[0], value: r[1], normal: r[3] }));
  const refused = all.filter((r) => /needs ≥/.test(String(r[5] || ''))).map((r) => r[0]);
  return { examined: q.length > 0 || refused.length > 0, tier, bad, refused, hit: tier && (bad.length > 0 || refused.length > 0) };
}

/* ── 3 · dead absent arms ───────────────────────────────────────────────────────────────────── */

/* A cell "fires" when it prints a dash or a reason instead of a number. An EMPTY cell is neither. */
export function cellState(c) {
  if (c === undefined) return 'not-found';
  if (c === null || c === '') return 'empty';
  return num(String(c).replace(/\s*(ms|bpm|%|min|h)$/, '')) === null ? 'fires' : 'value';
}

/* arms: [{ label, kind: 'test'|'control', cells: { variant: cell } }]. Each variant holds the
   absence the cell names. An arm with 0 fired over N found cells is DEAD. */
export function absentArms(arms) {
  return arms.map((a) => {
    const states = Object.entries(a.cells).map(([variant, c]) => ({ variant, cell: c, state: cellState(c) }));
    const found = states.filter((s) => s.state !== 'not-found');
    const fired = found.filter((s) => s.state === 'fires').length;
    const verdict = found.length === 0 ? 'unexamined' : fired > 0 ? 'fires' : 'dead';
    return { label: a.label, kind: a.kind, fired, found: found.length, verdict, states };
  });
}

/* ── 4 · length ladder ──────────────────────────────────────────────────────────────────────── */

const CUT_WORDS = /settl|trimm|warm-?up|discard|first \d+ ?s|excluded from the duration/i;

/* rungs: [{ name, genSec, genPulses, printedMin, cells: { label: text }, pageText }].
   tol and resMin: the duration may differ by 5 % or by half the print resolution.
   minPulses: the floor is stated here, before any page is read. */
export function lengthLadder(rungs, { tol = 0.05, resMin = 0.1, minPulses = 5 } = {}) {
  return rungs.map((r) => {
    const hits = [];
    const gen = r.genSec / 60;
    if (r.printedMin == null) hits.push({ rule: 'duration', text: 'duration not found on the page' });
    else if (Math.abs(r.printedMin - gen) > Math.max(tol * gen, resMin / 2 + 1e-9) && !CUT_WORDS.test(String(r.pageText || ''))) {
      hits.push({ rule: 'duration', text: `${r.printedMin} min printed, ${gen.toFixed(2)} min generated, no cut named` });
    }
    if (r.genPulses < minPulses) {
      for (const [k, c] of Object.entries(r.cells || {})) if (cellState(c) === 'value') hits.push({ rule: 'floor', text: `${k} prints ${c} from ${r.genPulses} pulses` });
    }
    return { name: r.name, hits };
  });
}

/* ── 5 · conservation ───────────────────────────────────────────────────────────────────────── */

/* written: the generator's own total. counted: what the page counts. named: what a named reason
   excludes. tol covers a count rebuilt from printed rates. */
export function conservation({ written, counted, named, tol = 0 }) {
  const silent = written - counted - named;
  return { written, counted, named, silent, hit: Math.abs(silent) > tol };
}

/* ── 6 · paired contaminant ─────────────────────────────────────────────────────────────────── */

/* Tokens of a card, split on a declared label list → [{ label, value, sub }]. */
export function tiles(tokens, labels) {
  const out = [];
  let cur = null;
  for (const t of tokens) {
    if (labels.includes(t)) {
      cur = { label: t, value: null, sub: '' };
      out.push(cur);
    } else if (cur) {
      if (cur.value === null) cur.value = t;
      else cur.sub += (cur.sub ? ' ' : '') + t;
    }
  }
  return out;
}

/* a, b: { coverage, rows: [{ label, value, sub }] } — one clean page and the same input with one
   fault. Hit: the value moved, the sub-line did not, and the coverage moved. */
export function pairedContaminant(a, b) {
  const covMoved = String(a.coverage) !== String(b.coverage);
  const res = { covMoved, compared: 0, moved: [], hits: [] };
  for (const ra of a.rows) {
    const rb = b.rows.find((r) => r.label === ra.label);
    if (!rb) continue;
    res.compared++;
    if (String(ra.value) === String(rb.value)) continue;
    res.moved.push(ra.label);
    if (covMoved && ra.sub === rb.sub) res.hits.push({ label: ra.label, from: ra.value, to: rb.value, sub: ra.sub });
  }
  return res;
}

/* ── the verdict ────────────────────────────────────────────────────────────────────────────── */

function commitStamp() {
  try {
    const sha = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (/^[0-9a-f]{7,40}$/.test(sha)) return { tool: TOOL, commit: sha };
  } catch (_e) {
    /* fall through: a tree with no git is a named reason, not a fabricated sha */
  }
  return { tool: TOOL, commit: null, commitReason: 'git rev-parse HEAD did not answer in this tree' };
}

const CRITERION = { name: 'display_self_contradictions', threshold: 0, unit: 'findings', direction: 'lte' };

/* pages: [{ name, rows, heroNote }]. arms: the declared absent arms, already filled with cells.
   The population is the rows of the row census; the other methods report in `result`. */
export function verdictOf(pages, { quality, arms = [], notRunReason = null, evidence = [TOOL] } = {}) {
  const base = { gate: 'display-census', criterion: CRITERION, evidence, producedBy: commitStamp() };
  const fin = (f) => {
    const v = Verdict.make({ ...base, ...f });
    const check = Verdict.validate(v);
    if (!check.ok) throw new Error('display-census built an invalid verdict: ' + JSON.stringify(check.errors || check));
    return v;
  };
  if (notRunReason) return fin({ status: 'NOT_RUN', population: { checked: 0, eligible: 0, excluded: 0 }, reason: notRunReason });
  const pop = { checked: 0, eligible: 0, excluded: 0 };
  const rowHits = [];
  const excludedCells = new Map();
  const two = { pages: pages.length, examined: 0, hits: [] };
  for (const p of pages) {
    const c = rowCensus(p.rows);
    pop.checked += c.checked;
    pop.eligible += c.eligible;
    pop.excluded += c.excluded.length;
    for (const h of c.hits) rowHits.push({ page: p.name, ...h });
    for (const e of c.excluded) {
      const k = `${e.label} [${e.normal}]`;
      excludedCells.set(k, excludedCells.has(k) ? excludedCells.get(k) + 1 : 1);
    }
    const t = twoVerdicts({ heroNote: p.heroNote, rows: p.rows, quality });
    if (t.examined) two.examined++;
    if (t.hit) two.hits.push({ page: p.name, hero: p.heroNote, bad: t.bad, refused: t.refused.length });
  }
  const armRes = absentArms(arms).map((a) => ({ label: a.label, kind: a.kind, fired: a.fired, found: a.found, verdict: a.verdict }));
  const dead = armRes.filter((a) => a.kind === 'test' && a.verdict === 'dead');
  const deadControls = armRes.filter((a) => a.kind === 'control' && a.verdict !== 'fires');
  const result = {
    findings: rowHits.length + two.hits.length + dead.length,
    rowCensus: { hits: rowHits, excludedCells: Object.fromEntries(excludedCells) },
    twoVerdicts: two,
    absentArms: armRes
  };
  if (pop.eligible === 0) return fin({ status: 'NOT_RUN', population: pop, result: null, reason: 'the pages hold 0 graded rows with a printed range, so the census examined nothing' });
  if (pop.checked === 0) return fin({ status: 'UNKNOWN', population: pop, result, reason: 'each eligible row was excluded; the parser read no Normal cell' });
  if (deadControls.length) {
    return fin({ status: 'UNKNOWN', population: pop, result, reason: `a control arm did not fire (${deadControls.map((a) => a.label).join(', ')}), so a dead arm cannot be told from a blind reader` });
  }
  if (result.findings > 0) {
    return fin({
      status: 'FAIL',
      population: pop,
      result,
      reason: `${rowHits.length} row(s) contradict their own Normal cell, ${two.hits.length} page(s) print a hero tier beside a bad quality row, ${dead.length} absent arm(s) are dead`
    });
  }
  return fin({ status: 'PASS', population: pop, result });
}

/* ── built-in pages (selftest + --verdict-sample) ───────────────────────────────────────────── */

const QUALITY_ECG = ['Analyzable', 'Correction', 'Mean SQI'];

function cleanRows() {
  return [
    ['Source', 'Synthetic', '—', '—', 'neutral', ''],
    ['Analyzable', 100, '%', '≥90', 'ok', ''],
    ['Correction', 0.53, '%', '<3', 'ok', ''],
    ['Mean SQI', 0.999, '0–1', '≥0.7', 'ok', ''],
    ['HRV Score', 43, '0–100', '≥45', 'warn', ''],
    ['Mean HR', 56, 'bpm', '40–80', 'ok', ''],
    ['Balance', -0.2, '—', '±0.5', 'ok', ''],
    ['AF screen', 'Clear', '—', 'Clear', 'ok', ''],
    ['Expected rMSSD', '—', 'ms', '—', 'neutral', 'no age entered']
  ];
}
const withRow = (rows, label, patch) =>
  rows.map((r) => {
    const c = r.slice();
    if (c[0] === label) for (const [i, v] of Object.entries(patch)) c[+i] = v;
    return c;
  });

/* The sample holds one planted contradiction and one planted two-verdict page, so the gate that
   reads it reads a decision made by the real comparator, not a shape. */
function samplePages() {
  const noisy = withRow(withRow(cleanRows(), 'Analyzable', { 1: 68.9, 4: 'bad' }), 'Mean HR', { 1: 131.5 });
  return [
    { name: 'clean', rows: cleanRows(), heroNote: 'Moderate' },
    { name: 'noise', rows: noisy, heroNote: 'Primed' }
  ];
}

/* ── selftest: the plants of the refusal tests ──────────────────────────────────────────────── */

export function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (cond, name) => {
    ran++;
    if (!cond) fails.push(name);
  };

  /* 1 · row census: plant A is found alone, plant B is excluded, the arithmetic closes. */
  const clean = rowCensus(cleanRows());
  ok(clean.hits.length === 0, 'row census: the clean page gives 0 hits');
  ok(clean.eligible === 7 && clean.checked === 6 && clean.excluded.length === 1, 'row census: 7 eligible = 6 checked + 1 excluded');
  ok(clean.excluded[0].label === 'AF screen' && clean.excluded[0].reason === 'normal-cell-unreadable', 'row census: a word in the Normal cell is excluded with its reason');
  const plantA = rowCensus(withRow(cleanRows(), 'Analyzable', { 4: 'bad' }));
  ok(plantA.hits.length === 1 && plantA.hits[0].label === 'Analyzable' && plantA.hits[0].kind === 'inside-range-marked-poor', 'row census: plant A (inside the range, marked bad) is found alone');
  const plantA2 = rowCensus(withRow(cleanRows(), 'Mean HR', { 1: 131.5 }));
  ok(plantA2.hits.length === 1 && plantA2.hits[0].kind === 'outside-range-marked-ok', 'row census: a value outside the range with an ok mark is found');
  const plantB = rowCensus(withRow(cleanRows(), 'Correction', { 3: 'see note' }));
  ok(
    plantB.eligible === clean.eligible && plantB.checked === clean.checked - 1 && plantB.excluded.length === clean.excluded.length + 1,
    'row census: plant B (unreadable Normal cell) moves from checked to excluded'
  );
  ok(plantB.hits.length === 0, 'row census: an excluded row is never a hit');
  for (const c of [clean, plantA, plantB]) ok(c.checked + c.excluded.length === c.eligible, 'row census: checked + excluded = eligible');
  ok(rowCensus([]).eligible === 0, 'row census: 0 rows give 0 eligible');
  ok(parseNormal('—') === null && parseNormal('') === null, 'parseNormal: a dash is no range');
  ok(parseNormal('<450M/460F') === undefined, 'parseNormal: a two-sex limit is unreadable, not guessed');
  ok(parseNormal('≤0')(0) === true && parseNormal('≤0')(1) === false, 'parseNormal: ≤ includes its limit');
  ok(parseNormal('±0.5')(-0.5) === true && parseNormal('12–20')(11.1) === false, 'parseNormal: ± and a–b');
  ok(num('1,272') === 1272 && num('—') === null && num(NaN) === null && num(0) === 0, 'num: a dash and NaN are null, zero is a number');

  /* 2 · two verdicts: the known shape hits, the base page does not, a page with no quality row is unexamined. */
  const base2 = twoVerdicts({ heroNote: 'Moderate', rows: cleanRows(), quality: QUALITY_ECG });
  ok(base2.examined && base2.tier && !base2.hit, 'two verdicts: the base page gives no hit');
  const noise2 = twoVerdicts({ heroNote: 'Primed', rows: samplePages()[1].rows, quality: QUALITY_ECG });
  ok(noise2.hit && noise2.bad.length === 1 && noise2.bad[0].label === 'Analyzable', 'two verdicts: a tier beside a bad quality row is a hit');
  const refused2 = twoVerdicts({ heroNote: '—', rows: samplePages()[1].rows, quality: QUALITY_ECG });
  ok(!refused2.tier && !refused2.hit, 'two verdicts: a refused hero is no hit');
  const notScored = twoVerdicts({ heroNote: 'Not scored · runs of flagged beats', rows: samplePages()[1].rows, quality: QUALITY_ECG });
  ok(!notScored.hit, 'two verdicts: "Not scored" is not a tier word');
  const short2 = twoVerdicts({ heroNote: 'Primed · Peak readiness', rows: [['rMSSD', 57.8, 'ms', '≥30', 'neutral', 'Parasympathetic HRV · needs ≥5 min']], quality: ['Coverage'] });
  ok(short2.hit && short2.refused.length === 1, 'two verdicts: a tier beside a row that says "needs ≥" is a hit');
  const none2 = twoVerdicts({ heroNote: 'Ready', rows: [['rMSSD', 45, 'ms', '≥30', 'ok', '']], quality: ['Coverage'] });
  ok(!none2.examined && !none2.hit, 'two verdicts: a page with no quality row is unexamined, not clean');
  const nonQuality = twoVerdicts({ heroNote: 'Ready', rows: withRow(cleanRows(), 'HRV Score', { 4: 'bad' }), quality: QUALITY_ECG });
  ok(!nonQuality.hit, 'two verdicts: a bad row outside the quality list is no hit');

  /* 3 · absent arms: 0 of 5 is dead, the control fires, a missing cell is unexamined. */
  const arms = absentArms([
    { label: 'Supine time', kind: 'test', cells: { zeros: '0%', wild: '0%', g4: '50%', freefall: '0%', halfZeros: '0%' } },
    { label: 'Expected rMSSD', kind: 'control', cells: { a: '—', b: '—' } },
    { label: 'Ghost', kind: 'test', cells: { a: undefined } },
    { label: 'SD1', kind: 'test', cells: { noise: null } },
    { label: 'rMSSD', kind: 'test', cells: { noise: 'low confidence', s3: '38.1ms' } }
  ]);
  ok(arms[0].verdict === 'dead' && arms[0].fired === 0 && arms[0].found === 5, 'absent arms: a value on 5 of 5 absence inputs is a dead arm');
  ok(arms[1].verdict === 'fires' && arms[1].fired === 2, 'absent arms: the control fires');
  ok(arms[2].verdict === 'unexamined', 'absent arms: a cell that is not on the page is unexamined, not dead');
  ok(arms[3].verdict === 'dead' && arms[3].states[0].state === 'empty', 'absent arms: an empty cell is neither a dash nor a reason');
  ok(arms[4].verdict === 'fires' && arms[4].fired === 1, 'absent arms: a reason fires; a value with a unit does not');
  ok(cellState('0%') === 'value' && cellState('—') === 'fires' && cellState(0) === 'value', 'cellState: zero is a value');

  /* 4 · length ladder: the floor at the short end, the cut at the long end, silent controls. */
  const cells = (score) => ({ 'HRV Score': score, rMSSD: '31.9ms' });
  const ladder = lengthLadder([
    { name: 's3', genSec: 3, genPulses: 3, printedMin: 0, cells: cells('44'), pageText: '' },
    { name: 's3-refused', genSec: 3, genPulses: 3, printedMin: 0, cells: { 'HRV Score': '—', rMSSD: '—' }, pageText: '' },
    { name: 's90', genSec: 90, genPulses: 91, printedMin: 1.5, cells: cells('35'), pageText: '' },
    { name: 'm10', genSec: 600, genPulses: 601, printedMin: 10, cells: cells('34'), pageText: '' },
    { name: 'm30', genSec: 1800, genPulses: 1800, printedMin: 21.2, cells: cells('34'), pageText: '' },
    { name: 'm30-named', genSec: 1800, genPulses: 1800, printedMin: 21.2, cells: cells('34'), pageText: 'The first 530 s settle and are excluded from the duration.' },
    { name: 'lost', genSec: 600, genPulses: 601, printedMin: null, cells: cells('34'), pageText: '' }
  ]);
  const L = Object.fromEntries(ladder.map((r) => [r.name, r.hits]));
  ok(L.s3.length === 2 && L.s3.every((h) => h.rule === 'floor'), 'ladder: two values from 3 pulses are two floor hits');
  ok(L['s3-refused'].length === 0, 'ladder: a refused short rung gives 0');
  ok(L.s90.length === 0 && L.m10.length === 0, 'ladder: the control rungs give 0');
  ok(L.m30.length === 1 && L.m30[0].rule === 'duration', 'ladder: 21.2 min printed for 30 min generated is a duration hit');
  ok(L['m30-named'].length === 0, 'ladder: a cut that the page names is no hit');
  ok(L.lost.length === 1 && L.lost[0].rule === 'duration', 'ladder: a page with no duration is a hit, not a pass');

  /* 5 · conservation. */
  ok(conservation({ written: 14, counted: 14, named: 0 }).hit === false, 'conservation: each written item counted');
  ok(conservation({ written: 14, counted: 0, named: 14 }).hit === false, 'conservation: each written item named as excluded');
  const unk = conservation({ written: 70, counted: 0, named: 0 });
  ok(unk.hit && unk.silent === 70, 'conservation: 70 written, 0 counted, 0 named = 70 silent');
  ok(
    conservation({ written: 14, counted: 13, named: 0, tol: 1 }).hit === false && conservation({ written: 14, counted: 12, named: 0, tol: 1 }).hit,
    'conservation: the tolerance covers one rounded event, not two'
  );
  ok(conservation({ written: 14, counted: 20, named: 0 }).hit, 'conservation: more counted than written is a hit too');

  /* 6 · paired contaminant. */
  const LBL = ['% Analyzable', 'TST', 'SE', 'WASO', 'REM %'];
  const pageA = tiles(['% Analyzable', '100.0 %', '960 of 960 epochs scored', 'TST', '5.33 h', 'of 960 scored', 'SE', '66.6 %', 'of 960 scored epochs', 'WASO', '60.5 min', 'REM %', '0.0 %'], LBL);
  const pageB = tiles(
    ['% Analyzable', '31.3 %', '300 of 960 epochs scored', 'TST', '2.50 h', 'of 300 scored', 'SE', '—', 'the unscored epochs outnumber the scored ones', 'WASO', '0.0 min', 'REM %', '0.0 %'],
    LBL
  );
  ok(pageA.length === 5 && pageA[3].sub === '' && pageA[1].sub === 'of 960 scored', 'tiles: label, value and sub-line are split on the declared labels');
  const pc = pairedContaminant({ coverage: '100.0 %', rows: pageA }, { coverage: '31.3 %', rows: pageB });
  ok(pc.hits.length === 1 && pc.hits[0].label === 'WASO', 'contaminant: a moved value with an unmoved sub-line is the one hit');
  ok(pc.moved.includes('TST') && pc.moved.includes('SE') && !pc.hits.some((h) => h.label === 'TST' || h.label === 'SE'), 'contaminant: a row whose sub-line moved is no hit');
  ok(!pc.moved.includes('REM %'), 'contaminant: an unmoved value is not compared further');
  const ctl = pairedContaminant({ coverage: '100.0 %', rows: pageA }, { coverage: '100.0 %', rows: pageB });
  ok(ctl.hits.length === 0 && ctl.moved.length === 4, 'contaminant: no hit when the coverage did not move');

  /* the verdict over the built-in pages */
  const v = verdictOf(samplePages(), { quality: QUALITY_ECG });
  ok(v.status === 'FAIL' && v.result.findings === 2, 'verdict: the sample is a FAIL with 1 row hit and 1 two-verdict page');
  ok(v.population.checked + v.population.excluded === v.population.eligible && v.population.eligible === 14, 'verdict: the population closes over 14 eligible rows');
  ok(verdictOf([{ name: 'clean', rows: cleanRows(), heroNote: 'Moderate' }], { quality: QUALITY_ECG }).status === 'PASS', 'verdict: the clean page alone is a PASS');
  ok(verdictOf([{ name: 'empty', rows: [], heroNote: '' }], { quality: QUALITY_ECG }).status === 'NOT_RUN', 'verdict: 0 eligible rows is NOT_RUN, never a pass');
  ok(verdictOf([], { quality: QUALITY_ECG, notRunReason: 'anchor absent' }).reason === 'anchor absent', 'verdict: a realm that could not load carries its reason');
  const blind = verdictOf([{ name: 'clean', rows: cleanRows(), heroNote: 'Moderate' }], { quality: QUALITY_ECG, arms: [{ label: 'Expected rMSSD', kind: 'control', cells: { a: '42' } }] });
  ok(blind.status === 'UNKNOWN', 'verdict: a control arm that does not fire is UNKNOWN');
  const deadArm = verdictOf([{ name: 'clean', rows: cleanRows(), heroNote: 'Moderate' }], { quality: QUALITY_ECG, arms: [{ label: 'Resp rate', kind: 'test', cells: { flatEdr: 11.1 } }] });
  ok(deadArm.status === 'FAIL' && deadArm.result.findings === 1, 'verdict: a dead arm under test is a finding');

  if (fails.length) {
    console.error(`✗ display-census selftest — ${fails.length} failed:`);
    for (const f of fails) console.error('   ' + f);
    process.exit(1);
  }
  console.log(`✓ display-census — all ${ran} selftests passed`);
}

/* ── the ECGDex adapter: a vm realm over the page's own scripts ─────────────────────────────── */

const ECG_ANCHOR = '  function renderAll(r) {';
const ECG_READER = '  window.__displayCensus = { runPipeline: (a, b) => runPipeline(a, b) };\n';

function makeRealm() {
  const els = new Map();
  const log = [];
  const noop = () => {};
  const loose = (base, fallback) => new Proxy(base, { get: (t, k) => (k in t ? t[k] : fallback(k)), set: (t, k, v) => Reflect.set(t, k, v) });
  const mkEl = (id) => {
    const base = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: loose({}, (k) => (k === 'setProperty' || k === 'removeProperty' ? noop : '')),
      dataset: {},
      children: [],
      width: 800,
      height: 200,
      clientWidth: 800,
      clientHeight: 200,
      checked: false,
      files: [],
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      getContext: () => loose({}, (k) => (k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' ? () => ({ addColorStop: noop }) : noop)),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 200, right: 800, bottom: 200 }),
      querySelector: () => mkEl('q'),
      querySelectorAll: () => [],
      closest: () => mkEl('c'),
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      insertAdjacentHTML(_p, h) {
        this.innerHTML += h;
      }
    };
    return loose(base, (k) => (typeof k === 'symbol' ? undefined : noop));
  };
  const byId = (id) => {
    if (!els.has(id)) els.set(id, mkEl(id));
    return els.get(id);
  };
  const store = new Map();
  const sb = {
    document: {
      getElementById: byId,
      createElement: (t) => mkEl('<' + t + '>'),
      createTextNode: () => ({}),
      querySelector: (s) => byId('qs:' + s),
      querySelectorAll: () => [],
      head: mkEl('head'),
      body: mkEl('body'),
      documentElement: mkEl('html'),
      addEventListener: noop,
      readyState: 'complete'
    },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k), clear: () => store.clear() },
    console: { log: noop, info: noop, debug: noop, warn: (...a) => log.push(a.join(' ')), error: (...a) => log.push('ERR ' + a.join(' ')) },
    setTimeout: (f) => {
      try {
        f();
      } catch (e) {
        log.push('TIMER THROW ' + String(e && e.message));
      }
      return 0;
    },
    clearTimeout: noop,
    requestAnimationFrame: () => 0,
    addEventListener: noop,
    removeEventListener: noop,
    devicePixelRatio: 1,
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    navigator: { userAgent: 'node' },
    location: { search: '', hash: '', href: 'file:///x' },
    URL,
    Blob,
    TextDecoder,
    TextEncoder,
    performance,
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  return { ctx, els, log };
}

const stripTags = (h) =>
  String(h)
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<[^>]+>/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

/* Loads each script of ECGDex.src.html into one realm. Returns { error } when it could not. */
async function ecgRealm() {
  const DexBuild = require(join(ROOT, 'tools', 'build-core.js'));
  const R = makeRealm();
  const html = fs.readFileSync(join(ROOT, 'ECGDex.src.html'), 'utf8');
  const files = [...html.matchAll(/<script[^>]*\ssrc="([^"]+\.js)"/g)].map((m) => m[1]);
  if (!files.includes('ecgdex-app.js')) return { error: 'ECGDex.src.html names no ecgdex-app.js script' };
  const { makeStageNight } = await import(pathToFileURL(join(ROOT, 'ecgdex-stager.js')).href);
  const netFile = fs
    .readdirSync(ROOT)
    .filter((f) => /^ecg-klimbat-feature-net-.*\.json$/.test(f))
    .sort()
    .pop();
  if (!netFile) return { error: 'no ecg-klimbat-feature-net-*.json in the repo root' };
  R.ctx.ECGDexStager = { stageNight: makeStageNight(JSON.parse(fs.readFileSync(join(ROOT, netFile), 'utf8'))) };
  for (const f of files) {
    if (f === 'ecgdex-stager.js') continue;
    let src = DexBuild.classicify(fs.readFileSync(join(ROOT, f), 'utf8'));
    if (f === 'ecgdex-app.js') {
      if (!src.includes(ECG_ANCHOR)) return { error: 'ecgdex-app.js no longer holds the anchor line `function renderAll(r) {`, so the reader cannot be injected' };
      src = src.replace(ECG_ANCHOR, ECG_READER + ECG_ANCHOR);
    }
    /* a block keeps one module's top-level const out of the next module's scope */
    if (/^ecgdex-(dsp|render|app)\.js$|hypno-export|seqnet/.test(f)) src = '{' + src + '\n}';
    try {
      vm.runInContext(src, R.ctx, { filename: f });
    } catch (e) {
      return { error: `${f} threw at load in the realm: ${String(e && e.message).slice(0, 200)}` };
    }
  }
  if (!R.ctx.__displayCensus || !R.ctx.ECGDSP) return { error: 'the realm loaded and published no reader or no ECGDSP' };
  return R;
}

/* The synthetic records. Each builder gets the realm's own ECGDSP. */
const bare = (r) => {
  delete r.deviceRR;
  delete r.deviceHR;
  delete r.deviceACC;
  delete r.accFs;
  return r;
};
/* A tracked made-up recording, parsed with the validity sidecar that sits beside it. No box wrote
   one for these two files, so `runsText` is `null` and the parser reads validity as unknown. */
const ecgFile = (D, name) => {
  const path = join(ROOT, 'uploads', name);
  return D.parseECG(fs.readFileSync(path, 'utf8'), { runsText: readRunsSidecar(path, 'ECG').runsText });
};
const ECG_VARIANTS = {
  spot: (D) => D.genSynthetic({ durSec: 330, scenario: 'spot' }),
  hour: (D) => D.genSynthetic({ durSec: 3600, scenario: 'hour' }),
  night3h: (D) => D.genSynthetic({ durSec: 3 * 3600, scenario: 'overnight' }),
  hourNoise: (D) => {
    const r = bare(D.genSynthetic({ durSec: 3600, scenario: 'hour' }));
    let s = 7;
    for (let i = 0; i < r.int16.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      r.int16[i] = (s % 4000) - 2000;
    }
    return r;
  },
  gapped: (D) => ecgFile(D, 'synthetic_ecgdex_h10_gapped.txt'),
  flatEdr: (D) => ecgFile(D, 'synthetic_ecgdex_flat_edr.txt')
};
/* Declared before any run: the cell, and the variants whose input holds the absence it names. */
const ECG_ARMS = [
  { label: 'Resp rate', kind: 'test', variants: ['flatEdr'] },
  { label: 'Expected rMSSD', kind: 'control', variants: Object.keys(ECG_VARIANTS) }
];

async function ecgPages() {
  const pages = [];
  for (const name of Object.keys(ECG_VARIANTS)) {
    const R = await ecgRealm();
    if (R.error) return { error: R.error };
    try {
      R.ctx.__displayCensus.runPipeline(ECG_VARIANTS[name](R.ctx.ECGDSP), name + '_ECG.txt');
    } catch (e) {
      return { error: `the pipeline threw on the synthetic record ${name}: ${String(e && e.message).slice(0, 200)}` };
    }
    const rows = R.ctx.__summaryRows;
    if (!Array.isArray(rows)) return { error: `the page published no window.__summaryRows for ${name}` };
    const note = R.els.has('srbNote') ? stripTags(R.els.get('srbNote').innerHTML || R.els.get('srbNote').textContent)[0] || '' : '';
    pages.push({ name, rows: JSON.parse(JSON.stringify(rows)), heroNote: note });
  }
  return { pages };
}

/* ── CLI ────────────────────────────────────────────────────────────────────────────────────── */

function human(v) {
  const r = v.result || {};
  const L = [`display-census: ${v.status} — ${v.population.checked} rows checked + ${v.population.excluded} excluded = ${v.population.eligible} eligible`];
  if (v.reason) L.push('  reason: ' + v.reason);
  for (const h of (r.rowCensus && r.rowCensus.hits) || []) L.push(`  row     ${h.page}: ${h.label} = ${h.value}, Normal ${h.normal}, mark ${h.status} (${h.kind})`);
  for (const h of (r.twoVerdicts && r.twoVerdicts.hits) || [])
    L.push(`  hero    ${h.page}: tier "${h.hero}" beside ${h.bad.map((b) => `${b.label} ${b.value} bad`).join(', ') || h.refused + ' refused rows'}`);
  for (const a of r.absentArms || []) L.push(`  arm     ${a.label} (${a.kind}): dash or reason on ${a.fired} of ${a.found} — ${a.verdict}`);
  if (r.twoVerdicts) L.push(`  two-verdict pages examined: ${r.twoVerdicts.examined} of ${r.twoVerdicts.pages}`);
  const ex = (r.rowCensus && r.rowCensus.excludedCells) || {};
  if (Object.keys(ex).length)
    L.push(
      '  excluded cells: ' +
        Object.entries(ex)
          .map(([k, n]) => `${k} ×${n}`)
          .join(' · ')
    );
  return L.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  /* Read in `main`, never at module scope: an import of this module must not see the importer's flags. */
  const has = (f) => argv.includes(f);
  refuseUnknownArgvOrExit(argv, { valued: [], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'display-census' });
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictOf(samplePages(), { quality: QUALITY_ECG }), null, 2));
    return;
  }
  let v;
  const got = await ecgPages();
  if (got.error) v = verdictOf([], { quality: QUALITY_ECG, notRunReason: got.error });
  else {
    const cellOf = (variant, label) => {
      const p = got.pages.find((x) => x.name === variant);
      const r = p && p.rows.find((x) => Array.isArray(x) && x[0] === label);
      return r ? r[1] : undefined;
    };
    const arms = ECG_ARMS.map((a) => ({ label: a.label, kind: a.kind, cells: Object.fromEntries(a.variants.map((x) => [x, cellOf(x, a.label)])) }));
    v = verdictOf(got.pages, { quality: QUALITY_ECG, arms, evidence: [TOOL, 'ECGDex.src.html', 'ecgdex-app.js', 'uploads/synthetic_ecgdex_h10_gapped.txt', 'uploads/synthetic_ecgdex_flat_edr.txt'] });
  }
  console.log(JSON.stringify(v, null, 2));
  if (!has('--json')) console.error(human(v));
  process.exitCode = v.status === 'PASS' ? 0 : v.status === 'FAIL' ? 1 : 2;
}

if (isCliEntry(import.meta.url)) main();
