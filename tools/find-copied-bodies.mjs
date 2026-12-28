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
 *   1. Function extents come from `acorn`, a real parse, so comments, strings and template literals
 *      cannot be mistaken for code. A hand-rolled scanner desynchronises; measured.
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
 * COST. The extents came from `biome search` until 2026-12-26. That search took 303 s on
 * `tests/dex-tests.js` alone in 2026-09, and it did not end in 15 minutes when the file had 13 MB. With
 * `acorn` the run on the whole repository takes about 4 s and
 * 750 MB. `dex-tests.js` is the most likely place for a
 * test-local copy, so the tool never leaves it out.
 *
 * YIELD OF 2026-12-26, the first run that ends with `dex-tests.js` in it: 12,220 bodies, 50 copies and
 * 24 look-alikes. They were read on the same day: almost all are test equipment (random numbers, dates, a mean, a
 * stub of a page), and one is a real question, of low weight. So a hit is a thing to read, and never a gate.
 * The five below are of the older run without that file.
 *
 * TWO FORMS GO UNDER LOOK-ALIKES THOUGH THEY ARE COPIES: other quotes around the same text, and another name for
 * a function that is declared in a block and used after that block.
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
 * own heading, because it is not a copy. A copy has the same tokens after a rename of its LOCAL names. A
 * name that comes from outside the function keeps its text, and so do a property and a label.
 *
 * Usage:
 *   node tools/find-copied-bodies.mjs             # report
 *   node tools/find-copied-bodies.mjs --selftest
 *
 * EXIT: 0 reported (a hit is a question, not a failure) · 2 could not look (no `acorn`, or a file does not parse).
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The parser, or `null` when the devDependency is absent: a lane that installs nothing has none. */
export function jsParse(req = createRequire(import.meta.url)) {
  try {
    return req('acorn').parse;
  } catch {
    return null;
  }
}
const PARSE = jsParse();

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

const isNode = (v) => !!v && typeof v === 'object' && typeof v.type === 'string';

/* Every node below `root`, `root` first. An explicit stack: a long chain of `+` is deeper than the call stack. */
function* nodesOf(root) {
  const todo = [[root, null]];
  while (todo.length) {
    const [node, parent] = todo.pop();
    yield [node, parent];
    for (const v of Object.values(node))
      if (Array.isArray(v)) {
        for (const x of v) if (isNode(x)) todo.push([x, node]);
      } else if (isNode(v)) todo.push([v, node]);
  }
}

/** The plain and async functions of one file as `{ line, src, code }`, or `{ why }`. `src` is the text of
    the function, and `code` is the same text with its comments blank, so prose is never a token. A method,
    a generator and an arrow function are not in the list. */
export function functionsIn(text, module = false, parse = PARSE) {
  if (!parse) return { why: '`acorn` is not installed' };
  const opts = { ecmaVersion: 'latest', locations: true, allowHashBang: true, allowReturnOutsideFunction: true };
  let ast;
  let comments;
  let why;
  /* A `.js` file can be a module too, so the other kind gets a try. The first reason is the one to give. */
  for (const sourceType of module ? ['module', 'script'] : ['script', 'module']) {
    comments = [];
    try {
      ast = parse(text, { ...opts, sourceType, onComment: (_b, _t, from, to) => comments.push([from, to]) });
      break;
    } catch (e) {
      why = why || `it does not parse — ${e.message}`;
    }
  }
  if (!ast) return { why };
  let code = '';
  let at = 0;
  for (const [from, to] of comments) {
    code += text.slice(at, from) + text.slice(from, to).replace(/[^\n]/g, ' ');
    at = to;
  }
  code += text.slice(at);
  const fns = [];
  for (const [n, parent] of nodesOf(ast)) {
    if ((n.type !== 'FunctionDeclaration' && n.type !== 'FunctionExpression') || n.generator) continue;
    if (parent?.type === 'MethodDefinition' || (parent?.type === 'Property' && parent.value === n && (parent.method || parent.kind !== 'init'))) continue;
    fns.push({ line: n.loc.start.line, src: text.slice(n.start, n.end), code: code.slice(n.start, n.end) });
  }
  return { fns: fns.sort((a, b) => a.line - b.line) };
}

const HEAD = /^\s*(async\s+)?function\b\s*(?:[A-Za-z_$][\w$]*)?/;
const NAME = /(?<![\w$])[A-Za-z_$][\w$]*/g;

const IS_FN = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;

/* The identifiers that a pattern declares. */
function patternNames(p) {
  if (!p) return [];
  if (p.type === 'Identifier') return [p.name];
  if (p.type === 'ObjectPattern') return p.properties.flatMap((q) => patternNames(q.type === 'RestElement' ? q.argument : q.value));
  if (p.type === 'ArrayPattern') return p.elements.flatMap(patternNames);
  if (p.type === 'AssignmentPattern') return patternNames(p.left);
  return p.type === 'RestElement' ? patternNames(p.argument) : [];
}

/* The `var` names of a function body: they belong to the function, from any block in it. */
function varNames(body) {
  const out = [];
  const todo = [body];
  while (todo.length) {
    const n = todo.pop();
    if (n.type === 'VariableDeclaration' && n.kind === 'var') out.push(...n.declarations.flatMap((d) => patternNames(d.id)));
    for (const v of Object.values(n)) for (const x of Array.isArray(v) ? v : [v]) if (isNode(x) && !IS_FN.test(x.type)) todo.push(x);
  }
  return out;
}

/* The names that a list of statements declares for its own block. */
const blockNames = (list) =>
  list.flatMap((s) =>
    s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration' ? [s.id.name] : s.type === 'VariableDeclaration' && s.kind !== 'var' ? s.declarations.flatMap((d) => patternNames(d.id)) : []
  );

/** `start of an identifier → its declaration`, for each name that is declared inside `root`. A name that is
    not in the map comes from outside: a helper, a constant of the file, a name of the language. */
function localNames(root) {
  const at = new Map();
  const shorthand = new Set();
  const visit = (n, scope) => {
    if (n.type === 'Identifier') {
      const s = scope.find((m) => m.has(n.name));
      if (s) at.set(n.start, s.get(n.name));
      return;
    }
    const open = (names) => [new Map(names.map((x) => [x, {}])), ...scope];
    let inner = scope;
    if (IS_FN.test(n.type)) {
      /* The own name of an expression is known only inside it. The one of a declaration is in the block. */
      if (n.id && (n === root || n.type === 'FunctionExpression')) inner = open([n.id.name]);
      if (n.id && n !== root && n.type === 'FunctionDeclaration') visit(n.id, scope);
      else if (n.id) visit(n.id, inner);
      /* A default value sees the parameters, and not the names of the body. */
      const params = new Map(n.params.flatMap(patternNames).map((x) => [x, {}]));
      inner = [params, ...inner];
      for (const p of n.params) visit(p, inner);
      const own = [...varNames(n.body), ...(n.body.type === 'BlockStatement' ? blockNames(n.body.body) : [])];
      inner = [new Map(own.filter((x) => !params.has(x)).map((x) => [x, {}])), ...inner];
      if (n.body.type === 'BlockStatement') for (const s of n.body.body) visit(s, inner);
      else visit(n.body, inner);
      return;
    }
    if (n.type === 'BlockStatement' || n.type === 'StaticBlock') inner = open(blockNames(n.body));
    else if (n.type === 'SwitchStatement') inner = open(n.cases.flatMap((c) => blockNames(c.consequent)));
    else if (n.type === 'ForStatement' && n.init) inner = open(blockNames([n.init]));
    else if (n.type === 'ForInStatement' || n.type === 'ForOfStatement') inner = open(blockNames([n.left]));
    else if (n.type === 'CatchClause') inner = open(patternNames(n.param));
    else if (n.type === 'ClassExpression' && n.id) inner = open([n.id.name]);
    for (const [k, v] of Object.entries(n)) {
      /* A property name, a key and a label are not variables. */
      if (!n.computed && ((n.type === 'MemberExpression' && k === 'property') || (/^(?:Property|MethodDefinition|PropertyDefinition)$/.test(n.type) && k === 'key'))) continue;
      if (k === 'label' || n.type === 'MetaProperty') continue;
      for (const x of Array.isArray(v) ? v : [v]) if (isNode(x)) visit(x, inner);
    }
    if (n.type === 'Property' && n.shorthand) shorthand.add(n.key.start);
  };
  visit(root, []);
  return { at, shorthand };
}

/** The tokens of a function with each LOCAL name renamed by position and all else kept. Two bodies with one
    hash and two of these are not copies. The own name of the function, white space and comments do not
    count. `{ a }` reads as `{ a: a }`, because its key is a property and its value is a variable. */
export function exactBody(src, parse = PARSE) {
  const text = `(${src})`;
  const opts = { ecmaVersion: 'latest', checkPrivateFields: false };
  let tokens;
  const read = (sourceType) => {
    tokens = [];
    return parse(text, { ...opts, sourceType, onToken: (t) => tokens.push([t.start, t.end]) }).body[0].expression;
  };
  let fn;
  try {
    fn = read('script');
  } catch {
    fn = read('module'); // `import.meta` stands only in a module
  }
  const { at, shorthand } = localNames(fn);
  const seen = new Map();
  const out = [];
  let end = 0;
  for (const [from, to] of tokens) {
    if (from < fn.start || from >= fn.end || (fn.id && from === fn.id.start)) continue;
    const raw = text.slice(from, to);
    /* A new line after one of these words ends the statement, so `return` above `a` does not give `a`. */
    if (/^(?:return|break|continue)$/.test(out.at(-1)) && !/^[;}]/.test(raw) && text.slice(end, from).includes('\n')) out.push(';');
    end = to;
    const local = at.get(from);
    if (local && !seen.has(local)) seen.set(local, `v${seen.size}`);
    if (shorthand.has(from)) out.push(raw, ':');
    /* The number sign cannot start a name, so a local name never reads as a name from outside. */
    out.push(local ? `#${seen.get(local)}` : raw);
  }
  return JSON.stringify(out);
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
  if (!PARSE) {
    /* The selftest loop of `tests.yml` has no `acorn`. It reads exit 2 with this line as a skip, below its
       ceiling. The step `verify:copied-bodies-logic` runs these legs in a lane that installs the packages. */
    console.log('⊘ SKIP find-copied-bodies selftest: could not look — `acorn` is not installed, 0 leg(s) examined');
    return 2;
  }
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
    const { fns, why } = functionsIn(`(${text})`);
    if (why) throw new Error(`${why}: ${text}`);
    return { h: hashBody(tokenise(fns[0].code)), exact: exactBody(fns[0].src) };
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
  /* Two different names from outside are two bodies. Inside, only the declaration counts. */
  for (const [what, one, two] of [
    ['outer function', 'return clamp(a);', 'return round1(a);'],
    ['outer constant', 'return a > LIM_LO;', 'return a > LIM_HI;'],
    ['short key', 'const mean = a; return { mean };', 'const median = a; return { median };'],
    ['short key out of an object', 'const { mean } = a; return mean;', 'const { median } = a; return median;'],
    ['short key with a default', 'const { mean = 1 } = a; return mean;', 'const { median = 1 } = a; return median;'],
    ['method key', 'return { mean() { return a; } };', 'return { median() { return a; } };'],
    ['regex after a block', 'if (a) { a(); } /abc/.test(a);', 'if (a) { a(); } /xyz/.test(a);'],
    ['text of a template in a template', 'return `${a ? `low ${a}` : 1}`;', 'return `${a ? `high ${a}` : 1}`;'],
    ['name that is local in an inner block only', '{ let q = 1; a(q); } return q;', '{ let r = 1; a(r); } return r;']
  ]) {
    ok(whole(`function g(a) { ${one} }`).exact !== whole(`function g(a) { ${two} }`).exact, `another ${what} is not a copy`);
  }
  for (const [what, one, two] of [
    ['block, a loop and a catch', 'for (const x of a) { let y = x; try { y(); } catch (e) { a(e, y); } }', 'for (const p of a) { let q = p; try { q(); } catch (r) { a(r, q); } }'],
    ['loop with a counter', 'for (let i = 0; i < a; i++) a(i);', 'for (let j = 0; j < a; j++) a(j);'],
    ['`var` in a block', 'if (a) { var x = 1; } return x;', 'if (a) { var y = 1; } return y;'],
    ['switch', 'switch (a) { case 1: let x = 2; return x; }', 'switch (a) { case 1: let y = 2; return y; }'],
    ['inner function', 'function h(x) { return x ? h(x - 1) : a; } return h(1);', 'function k(y) { return y ? k(y - 1) : a; } return k(1);'],
    ['arrow function with a pattern', 'return a.map(([x, ...y], { k: z = 1 }) => x + y + z);', 'return a.map(([p, ...q], { k: r = 1 }) => p + q + r);'],
    ['class expression', 'return class Q { m() { return Q; } };', 'return class R { m() { return R; } };'],
    ['static block', 'return class { static { let x = a; a(x); } };', 'return class { static { let y = a; a(y); } };'],
    ['body beside `new.target`', 'let target = a; return [new.target, target];', 'let t = a; return [new.target, t];'],
    ['method with `super`', 'return { m(x) { return super.m(x); } };', 'return { m(y) { return super.m(y); } };'],
    ['class', 'class A { m(x) { return x; } } return new A();', 'class B { m(y) { return y; } } return new B();']
  ]) {
    ok(whole(`function g(a) { ${one} }`).exact === whole(`function g(a) { ${two} }`).exact, `CONTROL: another local name in a ${what} is a copy`);
  }
  ok(whole('function f(a) { return a ? f(a - 1) : 0; }').exact === whole('function g(a) { return a ? g(a - 1) : 0; }').exact, 'CONTROL: a function that calls itself is a copy under another name');
  ok(whole('function f(a) { return a ? f(a - 1) : 0; }').exact !== whole('function g(a) { return a ? f(a - 1) : 0; }').exact, '…and one that calls the shipped function is not');
  ok(whole('function f(a) { return a.a; }').exact !== whole('function f(b) { return b.b; }').exact, 'a property with the name of a parameter is not that parameter');
  ok(whole('function g(a) { return\na; }').exact !== whole('function g(a) { return a; }').exact, 'a new line after `return` ends the statement');
  ok(whole('function g(a) { return\na; }').exact === whole('function g(a) { return;\na; }').exact, '…so it reads as `return;`');
  ok(whole('function f(a = x) { var x; return a; }').exact !== whole('function f(a = y) { var y; return a; }').exact, 'a default value does not see a `var` of the body');
  ok(whole('function f(x) { var x; return x; }').exact !== whole('function f(x) { var y; return y; }').exact, 'a `var` with the name of a parameter is that parameter');
  ok(whole('function (a) { return a; }').exact === whole('function f(a) { return a; }').exact, 'CONTROL: a copy with no name of its own is a copy');
  ok(whole('function f(a) { a: for (;;) break a; }').exact === whole('function g(b) { a: for (;;) break a; }').exact, 'a label is not a variable, also when it has the text of one');
  ok(whole('function f(a) { return a; }').exact !== whole('function f(a) { return v0; }').exact, 'an outer name that looks like a renamed one is not a local name');

  const kinds = [
    'function a1(x) {}',
    'async function a2(x, y) {}',
    'function* no3() {}',
    'const o = { k: function () {}, no4() {}, get no5() { return 1; } }; class C { no6() {} }',
    'const no7 = (x) => { return x; };',
    '/* function no8() {} */ "function no9() {}";',
    'const b = function () { return function inner() {}; };'
  ].join('\n');
  ok(
    functionsIn(kinds)
      .fns.map((f) => f.line)
      .join() === '1,2,4,7,7',
    `plain and async functions only (lines ${functionsIn(kinds)
      .fns.map((f) => f.line)
      .join()})`
  );
  ok(functionsIn('#!/usr/bin/env node\nimport x from "y";\nfunction f() {}', false).fns?.length === 1, 'a `.js` file that is a module still parses');
  ok(functionsIn('with (a) { function f() {} }', true).fns?.length === 1, '…and so does a script under a module name');
  ok(functionsIn('class C { #p = 1; m() { return function () { return this.#p; }; } }').fns.map((f) => exactBody(f.src)).length === 1, 'a function that reads a private field has tokens');
  ok(exactBody('function f(a) { return a + import.meta.url; }') === exactBody('function g(b) { return b + import.meta.url; }'), 'a function that reads `import.meta` has tokens');
  ok(/does not parse/.test(functionsIn('function (').why || ''), 'a file that does not parse is a reason, not an empty list');
  ok(
    jsParse(() => {
      throw new Error('absent');
    }) === null && /not installed/.test(functionsIn('', false, null).why),
    '…and so is an absent parser'
  );
  const long = `function f(a) { return ${Array.from({ length: 2000 }, () => 'a').join(' + ')}; }`;
  ok(functionsIn(long).fns.length === 1, 'a long chain of operators has its function');

  /* The exit codes, from the tool itself, on a made-up tree. */
  const tree = mkdtempSync(join(tmpdir(), 'fcb-'));
  try {
    mkdirSync(join(tree, 'tools'));
    mkdirSync(join(tree, 'tests'));
    for (const f of ['find-copied-bodies.mjs', 'argv-guard.mjs']) copyFileSync(join(ROOT, 'tools', f), join(tree, 'tools', f));
    const body = (n, x) => `function ${n}(${x}, lo, hi) { const w = ${x} < lo ? lo : ${x} > hi ? hi : ${x}; return w; }\n`;
    writeFileSync(join(tree, 'ship.js'), body('clamp', 'x'));
    writeFileSync(join(tree, 'tests', 't.mjs'), `export const k = 1;\n${body('mine', 'q')}`);
    const run = () => spawnSync(process.execPath, [join(tree, 'tools', 'find-copied-bodies.mjs')], { encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
    const none = run();
    ok(none.status === 2 && /could not look — .*`acorn` is not installed/.test(none.stderr) && none.stdout === '', `a run with no parser ends with exit 2 and the reason (got ${none.status})`);
    symlinkSync(join(ROOT, 'node_modules'), join(tree, 'node_modules'));
    const good = run();
    ok(
      good.status === 0 && /tests\/t\.mjs:2\n\s+≡ ship\.js:1/.test(good.stdout) && /1 cop\(ies\), 0 look-alike/.test(good.stdout),
      `CONTROL: the copy of a made-up tree is a hit (got ${good.status})`
    );
    writeFileSync(join(tree, 'ship.js'), 'function (');
    const bad = run();
    ok(bad.status === 2 && /could not look — ship\.js: it does not parse/.test(bad.stderr) && bad.stdout === '', `a file that does not parse ends with exit 2 and its name (got ${bad.status})`);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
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
  for (const rel of all) {
    const { fns, why } = functionsIn(readFileSync(join(ROOT, rel), 'utf8'), /\.mjs$/.test(rel));
    if (why) {
      console.error(`find-copied-bodies: could not look — ${rel}: ${why}`);
      process.exit(2);
    }
    for (const f of fns) {
      const toks = tokenise(f.code);
      if (toks.length < 12) continue; // a 3-line accessor collides with everything; not evidence
      bodies++;
      const h = hashBody(toks);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push({ rel, line: f.line, src: f.src });
    }
  }
  /* Only a hash with a test body and a shipped body needs the second comparison. */
  for (const hits of byHash.values()) if (new Set(hits.map((x) => x.rel.startsWith('tests/'))).size === 2) for (const x of hits) x.exact = exactBody(x.src);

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
