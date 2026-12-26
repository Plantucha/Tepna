#!/usr/bin/env node
/*
 * tools/find-copied-bodies.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * FIND TESTS THAT EXERCISE A PRIVATE COPY INSTEAD OF THE SHIPPED SYMBOL.
 *
 * THE CLASS, and it was proven on a sibling project rather than imagined here: a v2.0 shipped
 * "37 property tests, host-executable" that included only two headers and then DEFINED ITS OWN COPIES
 * of five shipped functions. Byte-identical to the originals, which is exactly why nobody noticed.
 * Mutation, with a control:
 *     revert a real bug into the shipped file   SURVIVED   37/37 green
 *     change a shipped constant                SURVIVED   37/37 green
 *     break a function the tests DO import      KILLED     34/3
 * The third is what makes the first two mean anything. The surviving mutant reintroduced a truncation
 * bug the maintainer had fixed and been credited for.
 *
 * 🔴 WHY NAME-MATCHING CANNOT FIND THIS, and why this hashes instead. A name scan of capture-host
 * returned 2 hits, both false positives. Had that author named the copy `spool_to_edf_local`, every
 * name scan sees nothing and the suite still tests a copy. "A copy under a different name" is not an
 * edge case — it is the MATURE FORM. So the key is the normalised BODY, not the name.
 *
 * THE NORMALISATION, and each step was probed on a plant before this file existed:
 *   1. Function extents come from `biome search` — a real parse, so comments, strings and template
 *      literals cannot be mistaken for code. A hand-rolled scanner desynchronises; measured.
 *   2. Identifiers are renamed POSITIONALLY, by first appearance. Probed against the case designed to
 *      break it — two functions identical but for parameter names AND a local shadowing a parameter:
 *      positional hashes them EQUAL (the copy is detected), by-name hashes them UNEQUAL (missed).
 *   3. The function's own name is dropped, so `shippedFn` and `testLocalCopy` collide by construction.
 *
 * ⚠️ EXACT-MATCH-AFTER-NORMALISATION ONLY, deliberately. A copy that reorders two independent
 * statements defeats this, and chasing that turns a check into a research project. Out of scope until
 * something demands it.
 *
 * ⚠️ NEAR-MISSES ARE THE INTERESTING OUTPUT AND THIS TOOL CANNOT SEE THEM. A body that WAS a copy and
 * has since drifted by one line is STRICTLY WORSE than one still identical — the test is green while
 * asserting different behaviour from the shipped code — and an exact-match detector ranks it as clean.
 * Stated here because a limit a reader has to discover is a trap.
 *
 * 🔴 RUNTIME: ~5 MINUTES, AND ONE FILE IS ALL OF IT. Measured, after two wrong guesses:
 *     biome search over the 112 shipped .js        8.4 s
 *     tests/dex-tests.js alone (53 942 lines)    303   s
 *     everything else                              ~3   s
 * Grit's cost is superlinear in FILE SIZE, not in corpus size, and one outlier dominates entirely.
 * I first blamed process spawning (batching to a single invocation changed nothing) and then my own
 * line-slicing (offset slicing changed nothing) — both guesses, neither measured. Instrumenting the
 * call took one command and settled it.
 * CONSEQUENCE: NOT GATEABLE as-is. And excluding the expensive file is not the fix — `dex-tests.js` is
 * the main suite and therefore the single most likely place for a test-local copy to hide, so dropping
 * it would remove exactly the coverage the tool exists for. Run it on demand; treat 5 minutes as the
 * price of scanning the file that matters.
 * 2026-12-26: `dex-tests.js` is now 13 MB, and a run on the whole repository did not end in 15 minutes.
 * All the other files together take about one minute.
 *
 * 🔴 MEASURED YIELD ON THIS REPO, 2026-09-05: FIVE collisions, ZERO of them this tool's defect.
 * Recorded here so the next reader does not re-derive an evening — they will run it, see five hits,
 * and need this paragraph rather than the list.
 *
 *   NULL FIRST, on the population that matches the finding (test↔shipped, not shipped↔shipped —
 *   a null drawn from the wrong pair is how a rate gets quoted for a comparison it never measured):
 *       3 unrelated test↔shipped pairs · 356 bodies · 0 cross-file collisions
 *   So at the 12-token floor chance collisions are ~0 and the hits are signal, not volume.
 *
 *   THE FIVE, sized (tokens after normalisation) and read:
 *     136  tests/oxy-hang.worker.js:20   ≡ 3 worker files   `installDomShim`
 *      40  tests/oxy-hang.worker.js:46   ≡ 2 worker files
 *      23  tests/tch-golden-inputs.js:38 ≡ cohort-gen.js:43
 *      21  tests/apnea-null-twins.js:35  ≡ motiondex-dsp.js:1297   `mulberry32`
 *      18  tests/oxy-hang.worker.js:22   ≡ 2 worker files
 *
 *   ALL FIVE ARE REAL DUPLICATES — the hashing is correct — and NONE is "a test exercising a private
 *   copy of the thing under test". `installDomShim` is a DOM stub, and these workers are blob-URL
 *   minted so they cannot share imports; `mulberry32` is the public-domain seeded PRNG, `a` in the
 *   test and `s` in the DSP, which positional renaming caught precisely because only the variable
 *   differs. Duplicating a PRNG is how deterministic fixtures are made.
 *
 * ⚠️ SO: A DUPLICATED BODY IS NECESSARY BUT NOT SUFFICIENT. The missing predicate is whether the local
 * copy is the SUBJECT OF AN ASSERTION — a test that defines a duplicate and merely calls it is
 * scaffolding; one that asserts on its result is testing its own copy. Not implemented, and not
 * speculatively worth implementing at a zero yield. NO residue rows were filed for the five: both
 * duplications are deliberate, and filing them would send a later session to "fix" correct code.
 *
 * THE HASH READS NAMES AND KEYWORDS ONLY, so a body with another operator or number still matches. That
 * match is useful: it shows a copy that moved away from the shipped body. The report prints it under its
 * own heading, because it is not a copy.
 *
 * Usage:
 *   node tools/find-copied-bodies.mjs             # report
 *   node tools/find-copied-bodies.mjs --selftest
 *
 * EXIT: 0 reported (a hit is a question, not a failure) · 2 could not look (`biome` gave no result).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
import { CLS_COMMENT, CLS_STRING, classify } from './js-lex.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIOME = join(ROOT, 'node_modules', '.bin', 'biome');

/** Positional rename by first appearance, then hash. The function's own name is EXCLUDED by the
    caller so that a copy under another name collides. */
export function normaliseTokens(tokens) {
  const m = new Map();
  return tokens
    .map((t) => {
      if (KEYWORD.has(t)) return t;
      if (!m.has(t)) m.set(t, `v${m.size}`);
      return m.get(t);
    })
    .join(' ');
}

export function hashBody(tokens) {
  return createHash('sha256').update(normaliseTokens(tokens)).digest('hex').slice(0, 12);
}

/* 🔴 COUNT `diagnostics`, NEVER THE SUMMARY LINE. biome's human output says "Found 1 match" where the
   JSON reports 2 — measured three times. A summary is a rendering, not a count. */
/* ⚠️ ONE INVOCATION FOR THE WHOLE CORPUS, not one per file. Per-file spawning cost 5 m 31 s over 131
   files — the search itself is microseconds; the process launch is everything. Batching took it to
   seconds. Diagnostics carry their own path, so grouping after the fact loses nothing. */
/* A run that gave no result is a REASON, never an empty list: no span and no search are two facts. */
export function functionSpans(files, biome = BIOME) {
  let out;
  try {
    out = execFileSync(biome, ['search', '`function $n($a) { $b }`', ...files, '--reporter=json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (e) {
    const said = String((e && e.stderr) || (e && e.message) || e)
      .split('\n')
      .find((l) => l.trim());
    return { why: `biome search failed — ${String(said).trim().slice(0, 200)}` };
  }
  return parseSpans(out);
}

/** The spans of a `biome search --reporter=json` output by file, or the reason there are none. */
export function parseSpans(out) {
  const i = String(out).indexOf('{');
  if (i < 0) return { why: 'biome search printed no JSON' };
  let doc;
  try {
    doc = JSON.parse(out.slice(i));
  } catch (e) {
    return { why: `biome search printed JSON that does not parse — ${e.message}` };
  }
  if (!Array.isArray(doc.diagnostics)) return { why: 'biome search printed no list of matches' };
  const byFile = new Map();
  for (const d of doc.diagnostics) {
    const raw = d.location?.path?.file || d.location?.path || '';
    if (!d.location?.start || !d.location?.end) continue;
    if (!byFile.has(raw)) byFile.set(raw, []);
    byFile.get(raw).push(d.location);
  }
  return { byFile };
}

/** Slice a span, drop the function's own name, and tokenise the identifiers. Safe because the span
    came from a parse — the risk was always in FINDING the extent, never in reading a known one. */
/* ⚠️ SLICE THE RAW TEXT BY OFFSET — do NOT rebuild the body from a line array. The first version did
   `lines.slice(...).join('\n')` per body, which is O(body length) allocation 4729 times over a 105k-line
   corpus: the whole run took 5 m 6 s. `biome search` alone over the same corpus takes 8.4 s, so I was
   one measurement away from reporting "Grit is too slow to gate" about my own string handling.
   Precomputing line-start offsets once per file makes each body an O(1) slice. */
export function lineOffsets(text) {
  const offs = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') offs.push(i + 1);
  return offs;
}

/* One lexer pass per FILE, before the slice: a comment is found from the start of the file. Comments go
   blank with the offsets kept, so prose is never a token. */
export function lexFile(text) {
  const cls = classify(text);
  const code = text.split('');
  for (let i = 0; i < code.length; i++) if (cls[i] === CLS_COMMENT && code[i] !== '\n') code[i] = ' ';
  return { code: code.join(''), cls, offs: lineOffsets(text) };
}

function span(lexed, loc) {
  return [lexed.offs[loc.start.line - 1] + (loc.start.column - 1), lexed.offs[loc.end.line - 1] + (loc.end.column - 1)];
}

export function bodyTokens(lexed, loc) {
  return tokenise(lexed.code.slice(...span(lexed, loc)));
}

const HEAD = /^\s*(async\s+)?function\b\s*(?:[A-Za-z_$][\w$]*)?/;
const NAME = /(?<![\w$])[A-Za-z_$][\w$]*/g;

/* The names of the language itself, such as `Math`, `parseInt` and `NaN`. Another one is another body. */
const BUILTIN = new Set(runInNewContext('Object.getOwnPropertyNames(globalThis)'));
/* A regex literal stands where a value starts: after an operator, an open bracket or `return`. */
const REGEX = /((?<=(?:[=(,:[!&|?;{+*%<>~^-]|\breturn|\btypeof)\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*)/;
const QUOTED = /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/;

/** The body with each LOCAL name renamed by position and all else kept: operators, numbers, quoted text,
    template text, regex literals, the names of the language, and the name of a property. Two bodies with
    one hash and two of these are not copies. White space in code does not count. */
export function exactBody(lexed, loc) {
  const [a, b] = span(lexed, loc);
  const m = new Map();
  const names = (code) =>
    code
      .replace(NAME, (t, at, all) => {
        const before = all.slice(Math.max(0, at - 60), at);
        const property = /(?:^|[^.])\.\s*$/.test(before) || (/[{,]\s*$/.test(before) && /^\s*:/.test(all.slice(at + t.length, at + t.length + 20)));
        if (property || KEYWORD.has(t) || BUILTIN.has(t)) return t;
        if (!m.has(t)) m.set(t, `v${m.size}`);
        return m.get(t);
      })
      .replace(/\s+/g, '');
  const outside = (raw, rest) => (text) =>
    text
      .split(raw)
      .map((part, k) => (k % 2 ? part : rest(part)))
      .join('');
  const code = outside(REGEX, names);
  const inTemplate = outside(QUOTED, code);
  const template = (text) => text.replace(/\$\{([^{}]*)\}/g, (_, expr) => '${' + inTemplate(expr) + '}');
  const head = lexed.code.slice(a, b).match(HEAD);
  let i = a + (head ? head[0].length : 0);
  let out = head?.[1] ? 'async ' : '';
  while (i < b) {
    const text = lexed.cls[i] === CLS_STRING;
    let j = i + 1;
    while (j < b && (lexed.cls[j] === CLS_STRING) === text) j++;
    const part = lexed.code.slice(i, j);
    out += !text ? code(part) : part[0] === '`' ? template(part) : part;
    i = j;
  }
  return out;
}

/** The hits of one hash that cross from a test to the shipped code, as copies and as look-alikes. A test
    body is a copy when at least one shipped body is the same after the rename. */
export function crossingsOf(byHash) {
  const copies = [];
  const alike = [];
  for (const [h, hits] of byHash) {
    const inShipped = hits.filter((x) => !x.rel.startsWith('tests/'));
    if (!inShipped.length) continue;
    for (const t of hits.filter((x) => x.rel.startsWith('tests/'))) {
      const same = inShipped.filter((x) => x.exact === t.exact);
      (same.length ? copies : alike).push({ h, test: t, shipped: same.length ? same : inShipped });
    }
  }
  return { copies, alike };
}

/* JS keywords are NOT renamed. Positional renaming maps by first appearance, so without this a `const`
   and a `let` in the same slot would map to the same symbol and two structurally different bodies would
   collide. Keeping keywords literal preserves the shape the hash is supposed to compare. */
const KEYWORD = new Set([
  'function',
  'return',
  'const',
  'let',
  'var',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'new',
  'delete',
  'typeof',
  'instanceof',
  'in',
  'of',
  'this',
  'null',
  'undefined',
  'true',
  'false',
  'try',
  'catch',
  'finally',
  'throw',
  'await',
  'async',
  'yield',
  'class',
  'extends'
]);

function tokenise(text) {
  /* ⚠️ DROP THE FUNCTION'S OWN NAME, and only that. With the name left in the token stream a copy under a
     different name could never collide, which is the entire failure this tool detects. A function with
     no name loses only the keyword: its first parameter is not a name to drop. */
  const head = text.match(HEAD);
  const toks = text.slice(head ? head[0].length : 0).match(NAME) || [];
  return head?.[1] ? ['async', ...toks] : toks;
}

function selfTest() {
  let fail = 0;
  const ok = (c, n) => {
    console.log((c ? '  ✓ ' : '  ✗ ') + n);
    if (!c) fail++;
  };
  ok(normaliseTokens(['a', 'b', 'a']) === 'v0 v1 v0', 'positional rename by first appearance');
  ok(normaliseTokens(['x', 'y', 'x']) === normaliseTokens(['a', 'b', 'a']), 'two bodies differing only in identifier NAMES normalise identically');
  ok(normaliseTokens(['a', 'b', 'b']) !== normaliseTokens(['a', 'b', 'a']), '…and a different STRUCTURE does not');
  /* The case designed to break a positional scheme: a local shadowing a parameter. */
  ok(
    hashBody(['a', 'b', 't', 'a', 'b', 'a', 't', 'a']) === hashBody(['x', 'y', 't', 'x', 'y', 'x', 't', 'x']),
    'a local SHADOWING a parameter still hashes equal (the case positional renaming exists for)'
  );
  ok(tokenise('function shippedFn(a){return a;}')[0] === 'a', "the function's OWN name is dropped");
  ok(!tokenise('function shippedFn(a){return a;}').includes('shippedFn'), '…so a copy under another NAME still collides');
  ok(normaliseTokens(['const', 'a']) !== normaliseTokens(['let', 'a']), 'keywords are NOT renamed — const and let must not collide in the same slot');

  const whole = (text) => {
    const lexed = lexFile(text);
    const lines = text.split('\n');
    const loc = { start: { line: 1, column: 1 }, end: { line: lines.length, column: lines[lines.length - 1].length + 1 } };
    return { h: hashBody(bodyTokens(lexed, loc)), exact: exactBody(lexed, loc) };
  };
  const base = whole("function f(xs) { let n = 0; for (const x of xs) n += x; return n > 5 ? n : 'none'; }");
  const prose = whole("function g(ys) {\n  // the sum of the finite values\n  let k = 0; /* never null */\n  for (const y of ys) k += y;\n  return k > 5 ? k : 'none';\n}");
  ok(prose.h === base.h && prose.exact === base.exact, 'a copy without the comments of the shipped body is a copy');
  ok(whole("function g(xs) { return '// not prose' + xs; }").exact.includes("'// not prose'"), 'CONTROL: a comment marker inside quotes is not a comment');
  const cross = (test) =>
    crossingsOf(
      new Map([
        [
          base.h,
          [
            { rel: 'ship.js', ...base },
            { rel: 'tests/t.js', ...test }
          ]
        ]
      ])
    );
  ok(cross(prose).copies.length === 1 && cross(prose).alike.length === 0, 'CONTROL: the copy goes under COPIES');
  for (const [what, src] of [
    ['operator', "function g(xs) { let n = 0; for (const x of xs) n -= x; return n > 5 ? n : 'none'; }"],
    ['number', "function g(xs) { let n = 0; for (const x of xs) n += x; return n > 2 ? n : 'none'; }"],
    ['number with an exponent', "function g(xs) { let n = 0; for (const x of xs) n += x; return n > 5e3 ? n : 'none'; }"]
  ]) {
    const o = whole(src);
    ok(o.h === base.h && cross(o).copies.length === 0 && cross(o).alike.length === 1, `another ${what} is a hit, and not a copy`);
  }
  ok(whole("function g(a) { return a + 'x y'; }").exact !== whole("function g(a) { return a + 'p q'; }").exact, 'other text in quotes is not a copy');
  for (const [what, one, two] of [
    ['regex', '/abc/.test(a)', '/xyz/.test(a)'],
    ['regex flag', 'a.match(/abc/g)', 'a.match(/abc/i)'],
    ['template text', '`low ${a}`', '`high ${a}`'],
    ['quoted text in a template', "`${a ? 'x' : 'y'}`", "`${a ? 'p' : 'q'}`"],
    ['method', 'Math.min(a, 1)', 'Math.max(a, 1)'],
    ['property', 'a.mean', 'a.median'],
    ['key', '({ mean: a })', '({ median: a })'],
    ['name of the language', 'parseInt(a)', 'parseFloat(a)'],
    ['constant', 'a || NaN', 'a || Infinity']
  ]) {
    ok(whole(`function g(a) { return ${one}; }`).exact !== whole(`function g(a) { return ${two}; }`).exact, `another ${what} is not a copy`);
  }
  const all9 = (n, k) => `function ${n}(${k}) { const w = [...${k}]; return w.map((${k}q) => /a b/.test(${k}q) ? \`n = \${${k}q}\` : ${k}q / 2 / w.length); }`;
  ok(whole(all9('f', 'x')).exact === whole(all9('g', 'yy')).exact, 'CONTROL: other local names only, also in a template, after `...` and beside a regex, are a copy');
  ok(whole('function (a, b) { return a; }').h === whole('function f(a, b) { return a; }').h, 'a function with no name keeps its first parameter');
  ok(whole('async function f(a) { return a; }').h !== whole('function f(a) { return a; }').h, 'an async body and a plain body do not collide');
  ok(/biome search failed/.test(functionSpans(['x.js'], join(ROOT, 'no-such-biome')).why || ''), 'a biome that does not start is a reason, not an empty list');
  ok(!!parseSpans('no output').why && !!parseSpans('{"diagnostics":').why && !!parseSpans('{"error":1}').why, '…and so is an output with no list of matches');
  ok(parseSpans('note\n{"diagnostics":[]}').byFile?.size === 0, 'CONTROL: a search with no match is a result');
  /* The exit code, from the tool itself: a tree with no `biome` is a tree that nobody searched. */
  const tree = mkdtempSync(join(tmpdir(), 'fcb-'));
  mkdirSync(join(tree, 'tools'));
  for (const f of ['find-copied-bodies.mjs', 'argv-guard.mjs', 'js-lex.mjs']) copyFileSync(join(ROOT, 'tools', f), join(tree, 'tools', f));
  writeFileSync(join(tree, 'ship.js'), 'function f(a) { return a; }');
  const run = spawnSync(process.execPath, [join(tree, 'tools', 'find-copied-bodies.mjs')], { encoding: 'utf8' });
  rmSync(tree, { recursive: true, force: true });
  ok(run.status === 2 && /could not look — biome search failed/.test(run.stderr) && run.stdout === '', `a run with no biome ends with exit 2 and the reason (got ${run.status})`);
  console.log(fail ? `\nfind-copied-bodies selftest: ${fail} FAILED` : '\nfind-copied-bodies selftest: all passed');
  return fail ? 1 : 0;
}

const IS_MAIN = isCliEntry(import.meta.url);
const argv = process.argv.slice(2);
if (IS_MAIN && (argv.includes('--selftest') || argv.includes('--self-test'))) process.exit(selfTest());

if (IS_MAIN) {
  const shipped = readdirSync(ROOT)
    .filter((f) => /\.js$/.test(f))
    .sort();
  let testFiles = [];
  try {
    testFiles = readdirSync(join(ROOT, 'tests'))
      .filter((f) => /\.(js|mjs)$/.test(f))
      .map((f) => join('tests', f));
  } catch {
    /* no tests dir */
  }

  const byHash = new Map();
  let bodies = 0;
  const all = [...shipped, ...testFiles];
  const found = functionSpans(all.map((f) => join(ROOT, f)));
  if (found.why) {
    console.error(`find-copied-bodies: could not look — ${found.why}`);
    process.exit(2);
  }
  const spansByFile = found.byFile;
  for (const rel of all) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    const lexed = lexFile(text);
    const abs = join(ROOT, rel);
    for (const loc of spansByFile.get(abs) || spansByFile.get(rel) || []) {
      const toks = bodyTokens(lexed, loc);
      if (toks.length < 12) continue; // a 3-line accessor collides with everything; not evidence
      bodies++;
      const h = hashBody(toks);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push({ rel, line: loc.start.line, exact: exactBody(lexed, loc) });
    }
  }

  const { copies, alike } = crossingsOf(byHash);
  const at = (x) => `${x.rel}:${x.line}`;
  const list = (rows, sign) => {
    for (const c of rows) {
      console.log(`   ${c.h}  ${at(c.test)}`);
      console.log(`             ${sign} ${c.shipped.map(at).join(', ')}`);
    }
    if (!rows.length) console.log('   none');
  };

  console.log('\n== test bodies that match a shipped body (normalised, name-blind) ==\n');
  console.log(`   SCANNED   ${shipped.length} root .js + ${testFiles.length} tests/*  →  ${bodies} function bodies`);
  console.log('   EXCLUDED  bodies under 12 identifier tokens — a short accessor collides with everything');
  console.log('   NOT READ  arrow functions, class and object methods, generators, and the subfolders of tests/.');
  console.log('             A copy in one of these forms gives no hit.');
  console.log('   METHOD    exact match after positional renaming. A copy that REORDERS statements is');
  console.log('             invisible here, and a copy that has since DRIFTED is worse and also invisible.\n');
  console.log('-- COPIES: the same body after the rename --');
  list(copies, '≡');
  console.log('\n-- the same shape, with other operators, numbers, text, properties or language names --');
  list(alike, '≈');
  console.log(`\n   ${copies.length} cop(ies), ${alike.length} look-alike(s).`);
  console.log('   ADVISORY — a hit is a QUESTION; read both bodies. A hit does not change the exit code.');
  process.exit(0);
}
