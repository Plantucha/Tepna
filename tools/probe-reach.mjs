#!/usr/bin/env node
/*
 * tools/probe-reach.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * WHICH FUNCTIONS DOES A BATTERY ACTUALLY EXECUTE? — the other half of `probe-coverage`.
 *
 * `probe-coverage` answers "could the prober form an opinion about this survivor" — a question about
 * which `fn` names the families NAME. This answers the different question underneath it: which
 * functions the battery's inputs actually REACH. The two come apart constantly, and each gap has a
 * completely different fix:
 *
 *   REACHED but not named   →  register the existing probe under that `fn`. One line. Free.
 *   NAMED but not reached   →  the battery does not exercise it; a family there would report BLIND
 *                              controls and void. Needs a new input SHAPE, not a new registration.
 *   neither                 →  write a family.
 *
 * Told apart, that turns a coverage hole into a sorted work list. Measured on `motiondex-dsp.js`,
 * whose battery claimed 92 of 287 survivors:
 *
 *   inferAccUnit  xyzPlausible  sampleHz  streamKindFromHeader  xyzColsFromHeader   ← already reached
 *   respWindowSpectrum  respResample  respViterbi  movavg                           ← already reached
 *   bodyPosition  classifyGravity  buildNodeExport                                  ← NOT reached
 *
 * Nine of twelve were one registration away from being classifiable, and nothing in the tooling said
 * so. `respViterbi` was being called 168 times per probe run while its 9 survivors sat unclaimed.
 *
 * HOW IT MEASURES. It injects a counter as the first statement of every function body and runs each
 * family's probe ONCE. That is exact — a function that never increments was never executed — and it
 * costs one module load per family rather than one per mutant. The first version of this used
 * mutation (perturb a line, see whether the fingerprint moves) and did not finish in ten minutes;
 * this returns in seconds and answers the question directly rather than by proxy.
 *
 * ⚠️ REACHED IS NOT KILLABLE, AND NEITHER IS CLAIMED. A function can be executed by a probe whose
 * OUTPUT never varies with it — that is what the engine's control check is for, and it is the check
 * that must still pass. This tool only rules out the cheapest explanation for a blind family:
 * "the battery never ran it at all."
 *
 * EXIT: 0 the census is complete · 2 something was not examined (a probe that threw, a file or a
 * battery that did not load, no function to count).
 *
 * USAGE
 *   node tools/probe-reach.mjs --file motiondex-dsp.js
 *   node tools/probe-reach.mjs --file ppgdex-dsp.js --min 5
 *   node tools/probe-reach.mjs --selftest
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { stripNonCode } from './probe-equivalence.mjs';
import { openRealm, runFamily } from './probe-realm.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);
if (IS_MAIN) refuseUnknownArgvOrExit(argv, { valued: ['--file', '--min'], boolean: ['--selftest'] }, { tool: 'probe-reach' });

/* The close of the bracket that opens at `at`, in stripped code, or -1. */
function closeOf(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/* Every named function of the file: `function NAME(`, `const NAME = (…) =>`, `const NAME = function`.
   `bodyAt` is the offset just after the BODY's brace, found past the closed parameter list, because the
   first brace on the line can belong to a default parameter. A concise arrow has no block, so it has no
   place for the counter: `bodyAt` is null and the census says so. Methods and unnamed functions are
   outside this census. The scan reads stripped code, whose offsets equal the source's. */
export function functionSites(src) {
  const code = stripNonCode(String(src || ''));
  const out = [];
  const decl = /(?:^|[^\w$.])(?:function\s*\*?\s*([\w$]+)\s*(?=\()|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\b\s*)?)/gm;
  for (let m = decl.exec(code); m; m = decl.exec(code)) {
    const name = m[1] || m[2];
    let at = m.index + m[0].length;
    let arrow = false;
    if (m[2]) {
      const kw = /^function\b\s*\*?\s*[\w$]*\s*/.exec(code.slice(at, at + 200));
      const bare = /^[\w$]+\s*=>/.exec(code.slice(at, at + 200));
      if (kw) at += kw[0].length;
      else if (bare) arrow = true;
      else if (code[at] !== '(') continue;
      else arrow = true;
    }
    if (code[at] === '(') {
      const close = closeOf(code, at);
      if (close < 0) continue;
      at = close + 1;
    }
    if (arrow) {
      const fat = /^\s*(?:[\w$]+\s*)?=>\s*/.exec(code.slice(at, at + 200));
      if (!fat) continue; // `const x = (a + b) * c` is a value, not a function
      at += fat[0].length;
    } else at += /^\s*/.exec(code.slice(at))[0].length;
    const line = code.slice(0, m.index + m[0].length).split('\n').length;
    out.push({ name, line, bodyAt: code[at] === '{' ? at + 1 : null });
    // The scan continues INSIDE the body, so a nested function is a site of its own.
  }
  return out;
}

/* The census by name. A name with more than one declaration has no single answer, so it is set aside
   by name, and the rest of the file keeps its census. */
export function censusOf(src) {
  const by = new Map();
  for (const s of functionSites(src)) by.set(s.name, [...(by.get(s.name) || []), s]);
  const counted = [];
  const noBlock = [];
  const ambiguous = [];
  for (const [name, sites] of by) {
    if (sites.length > 1) ambiguous.push({ name, lines: sites.map((s) => s.line) });
    else if (sites[0].bodyAt === null) noBlock.push(name);
    else counted.push(sites[0]);
  }
  return { declared: by.size, counted, noBlock, ambiguous };
}

/* Insert `__hit("name");` as the first statement of each counted function's body.
   PURE and known-answer testable: takes source, returns source. */
export function instrument(src, sites) {
  let out = String(src || '');
  for (const s of [...sites].sort((a, b) => b.bodyAt - a.bodyAt)) out = out.slice(0, s.bodyAt) + ` __hit(${JSON.stringify(s.name)});` + out.slice(s.bodyAt);
  return out;
}

/* The injected counter. A name absent from `hits` has run zero times so far, which is a count. */
const counterOver = (hits) => (n) => {
  hits[n] = n in hits ? hits[n] + 1 : 1;
};

/* Run every family's probe once. A throw is RECORDED: the hits before it are real, but a function
   without a hit was not shown to be unreached by that family. */
export async function runFamilies(families, subj, hits, ctx = null) {
  const ran = [];
  for (const fam of families) {
    for (const k in hits) delete hits[k];
    let threw = null;
    try {
      /* With a realm, each family starts from the seed, as probe-equivalence runs it. */
      await (ctx ? runFamily(ctx, fam, subj) : fam.probe(subj));
    } catch (e) {
      threw = String((e && e.message) || e).split('\n')[0] || 'threw with no message';
    }
    ran.push({ family: String(fam.name || fam.fn), fn: fam.fn, threw, hits: { ...hits } });
  }
  return ran;
}

/* One line under a list that the console cuts, so a cut list never reads as the whole list. */
export const moreLine = (shown, total) => (total > shown ? `      … ${total - shown} more of ${total}` : null);

/* Classify each counted function against the families that ran. PURE, so the whole decision is pinned
   without loading a DSP. `unexamined` holds a named function that nothing reached while a family that
   names it threw: that is a broken probe, not a battery that needs a new input. */
export function classifyReach(fnNames, ran) {
  const named = new Set(ran.map((r) => r.fn));
  const broken = new Set(ran.filter((r) => r.threw !== null).map((r) => r.fn));
  const out = { reachedNamed: [], reachedUnnamed: [], namedUnreached: [], unexamined: [], neither: [] };
  for (const fn of fnNames) {
    const by = ran.filter((r) => r.hits[fn]).map((r) => ({ family: r.family, calls: r.hits[fn] }));
    const rec = { fn, by };
    if (by.length && named.has(fn)) out.reachedNamed.push(rec);
    else if (by.length) out.reachedUnnamed.push(rec);
    else if (broken.has(fn)) out.unexamined.push(rec);
    else if (named.has(fn)) out.namedUnreached.push(rec);
    else out.neither.push(rec);
  }
  return out;
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && has('--selftest')) {
  let pass = 0,
    fail = 0;
  const ok = (n, c, d) => {
    if (c) {
      pass++;
      console.log('  ✓ ' + n + (d ? '  — ' + d : ''));
    } else {
      fail++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };

  const SRC = ['function a(x) {', '  return x;', '}', 'function b() { return 1; }'].join('\n');
  const names = (s) => functionSites(s).map((x) => x.name);
  const instAll = (s) => instrument(s, censusOf(s).counted);
  const parses = (s) => {
    try {
      new vm.Script(s);
      return true;
    } catch (_) {
      return false;
    }
  };
  ok('functionSites finds both forms', JSON.stringify(names(SRC)) === '["a","b"]', JSON.stringify(names(SRC)));

  const inst = instAll(SRC);
  ok('the counter lands INSIDE the body, right after the brace', inst.split('\n')[0] === 'function a(x) { __hit("a");', JSON.stringify(inst.split('\n')[0]));
  ok('…and a one-line function is instrumented too', inst.split('\n')[3].startsWith('function b() { __hit("b");'), JSON.stringify(inst.split('\n')[3]));
  /* The instrumented source must still PARSE — an injection that corrupts the file would report
     "nothing reached" for every function, which reads exactly like a useless battery. */
  ok('the instrumented source still parses', parses(inst));
  ok('no site ⇒ the source is untouched', instrument(SRC, []) === SRC);
  const DEF = 'function f(o = {}) { return o; }';
  ok("a default parameter's brace is not the body", instAll(DEF) === 'function f(o = {}) { __hit("f"); return o; }', instAll(DEF));
  const SPLIT = 'function c(\n  x\n) {\n  return x;\n}';
  ok('a body brace on a later line is found', instAll(SPLIT).includes(') { __hit("c");') && parses(instAll(SPLIT)), JSON.stringify(instAll(SPLIT)));
  const TWO = 'function p() {} function q() {}';
  ok('two functions on one line each get their own counter', instAll(TWO) === 'function p() { __hit("p");} function q() { __hit("q");}', instAll(TWO));
  const CONSTS = [
    'const g = (a, b = {}) => {',
    '  return a;',
    '};',
    'const h = function () { return 1; };',
    'const k = (x) => x + 1;',
    'const z = (1 + 2) * 3;',
    'const w = async v => { return v; };'
  ].join('\n');
  const cc = censusOf(CONSTS);
  ok('const arrows and const functions join the census', JSON.stringify(cc.counted.map((s) => s.name)) === '["g","h","w"]', JSON.stringify(cc));
  ok('a concise arrow has no block, and the census names it', JSON.stringify(cc.noBlock) === '["k"]', JSON.stringify(cc.noBlock));
  ok('a parenthesised value is not a function', cc.declared === 4, String(cc.declared));
  ok('…and the instrumented consts still parse', parses(instAll(CONSTS)));
  const DUP = 'function d() { return 1; }\nfunction e() { return 2; }\nconst o = () => {\n  function d() { return 3; }\n};';
  const dc = censusOf(DUP);
  ok('a name declared twice is set aside with its lines', JSON.stringify(dc.ambiguous) === '[{"name":"d","lines":[1,4]}]', JSON.stringify(dc.ambiguous));
  ok('…and the rest of the file keeps its census', JSON.stringify(dc.counted.map((s) => s.name)) === '["e","o"]', JSON.stringify(dc.counted));
  ok('a declaration inside a comment is not a function', names('// function no() {}\nfunction yes() {}').join() === 'yes');

  const R = (family, fn, hits, threw = null) => ({ family, fn, threw, hits });
  const cls = classifyReach(['a', 'b', 'c', 'd'], [R('fam1', 'a', { a: 3, b: 7 }), R('fam2', 'c', {})]);
  ok('reached AND named is already covered', cls.reachedNamed.length === 1 && cls.reachedNamed[0].fn === 'a');
  ok('reached but NOT named is the free win', cls.reachedUnnamed.length === 1 && cls.reachedUnnamed[0].fn === 'b', JSON.stringify(cls.reachedUnnamed));
  ok('…and it reports WHICH family reaches it, with the call count', cls.reachedUnnamed[0].by[0].family === 'fam1' && cls.reachedUnnamed[0].by[0].calls === 7);
  ok('named but NOT reached is a battery that does not exercise it', cls.namedUnreached.length === 1 && cls.namedUnreached[0].fn === 'c');
  ok('neither is an unwritten family', cls.neither.length === 1 && cls.neither[0].fn === 'd');
  ok('no families at all ⇒ nothing is reached', classifyReach(['a'], []).neither.length === 1);
  ok('a family with a zero count does NOT count as reached', classifyReach(['a'], [R('f', 'x', { a: 0 })]).neither.length === 1);

  /* A probe that throws reached what it reached, and showed nothing about the rest. */
  const hits = Object.create(null);
  const hit = counterOver(hits);
  const ran = await runFamilies(
    [
      {
        fn: 'c',
        probe: () => {
          hit('a');
          throw new Error('bad harness\nstack');
        }
      },
      { fn: 'd', probe: () => {} },
      { fn: 'e', probe: () => Promise.reject(new Error('late')) }
    ],
    {},
    hits
  );
  ok('a throw is recorded with its first line', ran[0].threw === 'bad harness' && ran[1].threw === null, JSON.stringify(ran));
  ok('…and the hits before it are kept, for that family only', ran[0].hits.a === 1 && ran[1].hits.a === undefined, JSON.stringify(ran));
  ok('a rejected promise is a throw too', ran[2].threw === 'late', JSON.stringify(ran[2]));
  const tc = classifyReach(['a', 'c', 'd'], ran);
  ok('a function whose family threw is UNEXAMINED, not a battery gap', tc.unexamined.map((r) => r.fn).join() === 'c' && tc.namedUnreached.map((r) => r.fn).join() === 'd', JSON.stringify(tc));
  ok('moreLine names the cut', moreLine(30, 56) === '      … 26 more of 56' && moreLine(30, 30) === null);

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && !has('--selftest')) {
  const file = opt('--file', '');
  if (!file) {
    console.error('usage: node tools/probe-reach.mjs --file <dsp.js> [--min N]');
    process.exit(2);
  }
  const min = Number(opt('--min', '1'));
  const cannot = (why) => {
    console.error(`probe-reach: ${why}`);
    process.exit(2);
  };
  if (!(Number.isInteger(min) && min >= 1)) cannot(`--min must be a positive integer, got ${JSON.stringify(opt('--min', ''))}`);
  let src;
  let battery;
  try {
    src = readFileSync(join(ROOT, file), 'utf8');
    battery = await import(join(ROOT, 'tools/probe-batteries', file.replace(/\.js$/, '') + '.mjs'));
  } catch (e) {
    cannot(`could not read ${file} and its battery — ${String(e && e.message).split('\n')[0]}`);
  }

  const census = censusOf(src);
  if (!census.counted.length) cannot(`no function of ${file} could take a counter, so nothing was examined (${census.declared} declared)`);
  if (!(battery.families && battery.families.length)) cannot(`the battery of ${file} has no family, so nothing was examined`);

  const hits = Object.create(null);
  const ctx = openRealm(battery);
  ctx.__hit = counterOver(hits);
  let subj;
  try {
    for (const d of battery.deps || []) vm.runInNewContext(readFileSync(join(ROOT, d), 'utf8').replace(/^export\s.*$/gm, ''), ctx, { timeout: 30000 });
    vm.runInNewContext(instrument(src, census.counted).replace(/^export\s.*$/gm, ''), ctx, { timeout: 30000 });
    subj = battery.subject(ctx);
  } catch (e) {
    cannot(`the instrumented ${file} did not load — ${String(e && e.message).split('\n')[0]}`);
  }
  if (!subj) cannot('battery.subject() returned nothing — the instrumented module did not publish its namespace');

  const ran = await runFamilies(battery.families, subj, hits, ctx);
  const threw = ran.filter((r) => r.threw !== null);
  const names = census.counted.map((s) => s.name);
  const cls = classifyReach(names, ran);
  const outside = [...new Set(ran.map((r) => r.fn))].filter((fn) => !names.includes(fn));
  const list = (rows, cap, text) => {
    for (const r of rows.slice(0, cap)) console.log(`      ${text(r)}`);
    const more = moreLine(cap, rows.length);
    if (more) console.log(more);
  };

  console.log(`▸ ${file} — ${names.length} of ${census.declared} named function(s) counted, ${ran.length} famil(ies), ${threw.length} threw`);
  console.log(`  ✓ reached AND named   ${cls.reachedNamed.length}   (already covered)`);
  const free = cls.reachedUnnamed.filter((r) => r.by.reduce((a, b) => a + b.calls, 0) >= min);
  const narrowed = min > 1 ? `   (${free.length} with at least ${min} calls)` : '';
  console.log(`  ★ REACHED, NOT NAMED  ${cls.reachedUnnamed.length}${narrowed}   ← register the existing probe under these; one line each`);
  list(free, 30, (r) => `${r.fn.padEnd(26)} ${r.by.map((b) => `${b.family.split(' ')[0]}(${b.calls})`).join(' ')}`);
  console.log(`  ⚠ NAMED, NOT REACHED  ${cls.namedUnreached.length}   ← the battery never runs these; needs an input SHAPE, not a registration`);
  list(cls.namedUnreached, 20, (r) => r.fn);
  console.log(`  ∘ neither             ${cls.neither.length}   (no family${threw.length ? ', and no hit before a probe threw' : ', never executed'})`);
  if (threw.length) {
    console.log(`  ⊘ NOT EXAMINED        ${threw.length} famil(ies) threw, so a missing hit there is not a battery gap`);
    list(threw, 20, (r) => `${r.family} — ${r.threw.slice(0, 140)}`);
    if (cls.unexamined.length) console.log(`      functions with no answer: ${cls.unexamined.map((r) => r.fn).join(', ')}`);
  }
  if (census.noBlock.length) console.log(`  ⊘ NO COUNTER          ${census.noBlock.length} concise arrow(s) have no block to count in`);
  if (census.ambiguous.length) {
    console.log(`  ⊘ AMBIGUOUS           ${census.ambiguous.length} name(s) have more than one declaration`);
    list(census.ambiguous, 20, (a) => `${a.name} at lines ${a.lines.join(', ')}`);
  }
  if (outside.length) console.log(`  ⊘ NAMED, NOT COUNTED  ${outside.length}   ${outside.join(', ')}`);
  process.exit(threw.length ? 2 : 0);
}
