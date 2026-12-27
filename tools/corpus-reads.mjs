#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// corpus-reads.mjs — decide, from a tool's SOURCE, whether it enumerates a corpus root it was
// handed at run time, and whether it reports the population it actually covered.
//
// ════════════════════════════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS: Residue `2026-10-21-sixty-eight-corpus-enumerators-still-measure-whatever-set-
// they-caught`. `tools/corpus-scope-core.mjs` holds the primitive — `snapshotNights` around the run,
// `populationVerdict` at the end — and `tepna-corpus-tier.service` re-tiers the corpus daily at
// 14:30 EDT, so a long run can open over one night set and close over another. ONE tool reports
// the set it covered. Nothing MAKES any other tool do it, so a new corpus consumer inherits the
// defect by default rather than by oversight.
//
// THE PREDICATE IS THE HARD PART, AND TWO OBVIOUS ONES ARE BOTH WRONG:
//
//   "names a corpus root"  over-counts. 65 files in tools/ name `/srv/data/tepna-corpus`,
//                          `$DEX_UPLOADS` or an `uploads/` path. Most name it in a usage line or a
//                          comment and never enumerate anything, so no population can move under
//                          them.
//   "names a corpus root   under-counts, and it fails on the one known-good case: the wired
//    AND enumerates"       consumer `tools/tch-firmware-reference.mjs` takes `--dir <captures
//                          root>` and names no root at all. A scan that misses the control will
//                          miss the cases nobody has looked at.
//
// So the question this asks is neither. It is: DOES THIS TOOL ENUMERATE A DIRECTORY WHOSE PATH
// ARRIVED AT RUN TIME? A directory built from the repo root is a committed tree and cannot be
// re-tiered under the run. A directory off `process.argv`, `process.env` or a function parameter
// is whatever the caller pointed at, and that is the set that moves.
//
// Every class carries a `why`, because an abstention with an empty reason reads as a clearance.
//
// Usage:
//   node tools/corpus-reads.mjs                 # classify every top-level .mjs/.js under tools/,
//                                               # and state the remainder the walk passed over
//   node tools/corpus-reads.mjs --json
//   node tools/corpus-reads.mjs --class enumerates
//   node tools/corpus-reads.mjs --selftest
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { maskNonCode } from './argv-reads.mjs';
import { escapeRe } from './regex-escape-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The six classes, closed. A seventh would be a silent re-definition of the hazard set, and the
 *  sixth is what adding one DELIBERATELY looks like: `repo-corpus` carries row
 *  2026-10-21-a-repo-rooted-path-can-still-be-corpus, whose whole content is that the previous
 *  vocabulary answered `repo-tree` — a clearance — for a walk over captured bytes. */
export const TOOL_CLASSES = ['reports', 'enumerates', 'repo-corpus', 'repo-tree', 'undecidable', 'no-enumeration'];

/* A directory read. `execFileSync('find', …)` counts: it enumerates, whatever walks it. */
/* ⚠️ `snapshotNights` IS AN ENUMERATION, and leaving it out inverted this scan. A tool that moves
   its walk behind `corpus-scope.mjs` stops calling `readdirSync` itself, so the first version of
   this list read the wired tool as "enumerates no directory" — the same bin as a tool that never
   touches a capture. Measured 2026-10-21 on `tch-fused-corpus.mjs`: wiring the population verdict
   moved it from `enumerates` to `no-enumeration`, which is a hazard set that shrinks because the
   hazard became invisible. The helper call is the enumeration, and its first argument is the root. */
const ENUM_CALL = /\b(readdirSync|opendirSync|globSync|snapshotNights)\s*\(|\breaddir\s*\(|execFileSync\(\s*['"]find['"]/g;

/* An expression that can only name a tree inside this checkout. `process.cwd()` is included on
   purpose: a tool run from the repo reads the repo, and a tool run elsewhere is already outside
   the population this gate describes. */
const REPO_DERIVED = /\b(HERE|ROOT|REPO|__dirname|import\.meta\.dirname)\b|process\.cwd\(\)|fileURLToPath/;

/* A path that arrived from outside the process. */
const RUNTIME_SUPPLIED = /process\.argv|process\.env|\bargv\b|\bopts?\.|\bflags?\./;

/* ── A CORPUS-SHAPED PATH SEGMENT ──────────────────────────────────────────────────────────────
   `repo-tree` says the walk cannot reach a path a RUN supplies. It never said the walk cannot
   reach the corpus, and `docs/CORPUS-LOCATIONS.md` names the checkout's own `uploads/` tree as one
   of the places the corpus lives — so `readdirSync(join(ROOT, 'uploads/trio'))` is a repo-rooted
   enumeration over captured bytes, and the old vocabulary cleared it.

   THE SEGMENT LIST IS QUOTED, NOT INVENTED. It is the hard line `tools/xerj-load.mjs` already
   refuses per path (`FORBIDDEN`: an `uploads/` or `captures/` segment, `.edf`, raw sample
   suffixes). Re-deriving it here would give the repo two spellings of one rule that drift apart
   silently; the raw-sample suffixes are left out only because a DIRECTORY argument never carries
   one, and a file suffix in an enumeration argument is already the `capture-suffix` rule above.

   READ OVER THE RAW ARGUMENT, NEVER THE MASK. A path literal lives inside a string and
   `maskNonCode` blanks every string body, which is why `argv-reads.mjs` tests its dash against raw
   text too. Measured 2026-10-21: a scan of the MASKED argument finds this shape 0 times in
   `tools/`, and the raw argument finds it once. A detector reading the mask here would have
   reported the hazard as absent. */
const CORPUS_SEGMENT = /(?:^|\/)(?:uploads|captures?)(?:\/|$)|tepna-corpus/i;
const STR_LITERAL = /'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g;

/** Does this RAW expression name a corpus-shaped path segment in one of its string literals? PURE.
 *
 * Only the literals are tested, not the whole expression: an identifier called `uploadsDir` names
 * nothing, and a comment is gone from the argument span by construction.
 *
 * ONE CALL COUNTS AS A LITERAL. `trioFoldDir` (`tools/trio-dir.mjs`) answers with the folder of the trio
 * folds, so a tool that asks it holds no path segment of its own. Without this line each tool that moved
 * to the resolver read as `repo-tree`, which clears a walk over captured nights. */
const FOLD_RESOLVER = /\btrioFoldDir\s*\(/;
export function corpusShapedPath(raw) {
  if (FOLD_RESOLVER.test(String(raw || ''))) return true;
  for (const m of String(raw || '').matchAll(STR_LITERAL)) {
    if (CORPUS_SEGMENT.test(m[1] ?? m[2] ?? m[3] ?? '')) return true;
  }
  return false;
}

/** The binding through which an enumeration argument reaches a corpus-shaped path, or `null`. PURE.
 *
 * THE LITERAL AT THE SITE IS NOT THE WHOLE EVIDENCE. `const dir = join(ROOT, 'uploads', 'trio')`
 * followed by `readdirSync(dir)` spells the corpus one line earlier, and the argument at the site
 * is a bare identifier. The origin axis has resolved a name through the declaration in force since
 * the scope rewrite; the corpus axis could not, because the declaration map holds MASKED text and
 * the mask blanks every string body — the same reason the site's own argument has to be taken
 * twice. `declarationSites` now carries each initialiser's span, so the raw initialiser is one
 * slice away and the two axes read the same scope.
 *
 * Two hops, and a name is visited once. A corpus path is SPELLED in a literal rather than
 * accumulated over a chain, and an unbounded walk re-enters a self-referential binding.
 */
export function corpusShapedVia(arg, text, ctx, depth = 2) {
  if (!ctx || !ctx.sites || depth <= 0) return null;
  const seen = ctx.seen || new Set();
  for (const m of String(arg || '').matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    const all = ctx.sites.get(name) || [];
    const before = all.filter((d) => d.at < ctx.at);
    const pick = before.length > 0 ? before[before.length - 1] : all[0];
    if (!pick || typeof pick.from !== 'number') continue;
    const raw = String(text).slice(pick.from, pick.to);
    if (corpusShapedPath(raw)) return { name, raw: raw.trim() };
    const next = corpusShapedVia(pick.expr, text, { ...ctx, at: pick.at, seen }, depth - 1);
    if (next) return next;
  }
  return null;
}

/** The dashed flag an unresolved call reads, or `null`. PURE.
 *
 * THE FLAG LIVES IN THE ONE TEXT THE ORIGIN AXIS NEVER READS. `opt('--dir', join(ROOT, 'docs'))`
 * reads the command line in its first argument and the repo in its second, and the mask blanks
 * every string body — so on the masked text the dashed literal is four spaces and the only word
 * left standing is `ROOT`. The shape question is answered on the MASKED expression, because a
 * call's shape must not be read out of a string body, and the flag question on the RAW slice of
 * that same expression. Two texts, one pair of offsets, for the same reason the corpus axis needs
 * both.
 *
 * It decides nothing on its own: the caller owns the rule that the callee is a helper this file
 * does not declare, which is what makes the dashed literal evidence about a run rather than about
 * a local function the scope already resolves.
 */
export function dashedFlagRead(expr, raw) {
  const e = String(expr || '').trim();
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e);
  if (!call) return null;
  const flag = /(['"`])(--[A-Za-z0-9][\w-]*)\1/.exec(String(raw || ''));
  return flag ? { callee: call[1], flag: flag[2] } : null;
}

/* THE SCAN'S OWN POPULATION RULE. A tool that enumerates a run-time path is not yet a corpus
   consumer: `wt-done.mjs` walks a worktree, `repo-map.mjs` walks the checkout, and this file walks
   `tools/`. What makes a read a CORPUS read is capture vocabulary — a night-shaped directory name,
   a capture file suffix, or a named corpus root. Without this second axis the hazard set reads 59
   and most of it is repository housekeeping. */
/** The night primitives the corpus-scope modules export, named once so the text rule below and
 *  the suite leg that reads the IMPORTS both key on the same list. They also export the
 *  code-identity pair `gitCommitOf` / `producedByOf`, which reads no night, so a rule keyed on the
 *  module's NAME counts an import that enumerates nothing (measured 2026-10-26). */
export const NIGHT_EXPORTS = ['snapshotNights', 'snapshotEntries', 'intersectSnapshots', 'digestNights', 'populationVerdict', 'censusVerdict', 'notANight', 'notCovered'];

/** Does this text IMPORT a night primitive from the corpus-scope primitive? PURE.
 *
 * BOTH SPELLINGS COUNT. The primitive moved into `corpus-scope-core.mjs` so that importing it
 * costs a caller no write, exec or fetch in its closure; `corpus-scope.mjs` re-exports every name
 * unchanged and keeps the `find` runner, the CLI and the selftest. A rule that read one spelling
 * would have declared all 50 delegating tools un-delegated the day they were repointed.
 *
 * FAILS OPEN on a namespace import, which hides every specifier: a tool whose night read we cannot
 * see stays in the population rather than leaving it unexamined. */
export function importsNightPrimitive(text) {
  const re = /import\s*(?:\{([^}]*)\}|\*\s*as\s+\w+)\s*from\s*'\.\/corpus-scope(?:-core)?\.mjs'/g;
  let m;
  while ((m = re.exec(String(text ?? '')))) {
    if (m[1] === undefined) return true; // a namespace import names nothing — fail open
    const specs = m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0]);
    if (specs.some((x) => NIGHT_EXPORTS.includes(x))) return true;
  }
  return false;
}

const CAPTURE_VOCAB = [
  /\\d\{4\}-\\d\{2\}-\\d\{2\}/, // a night-shaped name TESTED AS A REGEX. A bare 2026-10-21 is
  //                                  excluded: nearly every file header carries a date, and
  //                                  including it put 248 of 286 tools in the population.
  /_(?:ECG|PPG|PPI|RR|HR|ACC)\\?\.txt|_SPO2|\\?\.edf\b/i, // `\\?` because a tool that writes the
  //   suffix inside a REGEX writes `_PPG\.txt`, and a pattern without the optional backslash matches
  //   only the plain-string form. `pat-dip-index.mjs` carries both suffixes in regex form alone, so
  //   the strict pattern dropped it out of the population the moment its night regex was wired away.
  /\/srv\/data\/tepna-corpus|DEX_UPLOADS|CORPUS-LOCATIONS|corpusSearch/,
  new RegExp('\\b(?:' + NIGHT_EXPORTS.join('|') + ')\\b'),
  // the night primitives THEMSELVES, never the module that holds them: a tool that calls one reads
  //   nights, and delegating the walk must not delete the evidence that it does. KEYED ON THE
  //   EXPORTS because keying on the module name made the NAME the population rule, and the
  //   primitive also exports the code-identity pair `gitCommitOf` / `producedByOf`, which reads
  //   no night at all. Measured 2026-10-26: importing `producedByOf` alone moved
  //   `usage-guard.mjs` into the population and reded the enumerator gate over a tool that
  //   enumerates no corpus. The re-keying is population-neutral at `origin/main` — 135 members
  //   either way, symmetric difference empty — because the two tools the name clause carried alone
  //   (`ppg-gap-bridge-scan.mjs`, `stage-lab.mjs`) import `populationVerdict` and
  //   `snapshotEntries` from it.

  /captures? root|night(?:s)? root|per-night/i
];

/** The NAMES of the population rules: the five text rules in the order `CAPTURE_VOCAB` declares
 *  them, then `walked-path`, which is not a text rule at all — it reads the PATH THE TOOL WALKS.
 *  A member admitted by that rule alone has no capture vocabulary anywhere in its text, which is
 *  how `rho-overlap-power.mjs` sat outside this population while reading the committed trio
 *  corpus: it names `uploads/trio` in a path literal and nothing else the five rules look for. */
export const VOCAB_NAMES = ['night-regex', 'capture-suffix', 'corpus-root', 'night-primitive', 'usage-line', 'walked-path'];

/** Which population rule(s) admitted this file, and the text each one matched. PURE.
 *
 * A POPULATION CLAIM OWES ITS EVIDENCE for the same reason an abstention does: `build-docs.mjs`
 * reads no capture, and it sat in the population unexamined while its origin was undecidable. */
export function vocabHits(text) {
  const hits = [];
  CAPTURE_VOCAB.forEach((re, i) => {
    const m = re.exec(String(text));
    if (m) hits.push({ rule: VOCAB_NAMES[i], match: m[0] });
  });
  /* THE SIXTH RULE OWES ITS EVIDENCE TOO, and here the evidence is the argument of the walk. */
  const walked = enumerationSites(text).find((site) => site.corpusPath);
  if (walked) hits.push({ rule: 'walked-path', match: walked.corpusEvidence || walked.raw.slice(0, 60) });
  return hits;
}

/** Is this file a CORPUS consumer at all? The gate's population rule. PURE. */
export function isCorpusConsumer(text) {
  /* READ OVER THE RAW TEXT, NOT THE MASKED CODE. A capture suffix almost always sits inside a
     string literal (`'_ECG.txt'`), and masking blanks every string — reading the mask here cut the
     population from 50-odd tools to 16 and quietly dropped most real corpus consumers. A usage
     line that says `--dir <captures root>` is evidence too. The population rule is deliberately
     generous; the precision lives in the origin axis below, which decides what the tool ENUMERATES. */
  if (CAPTURE_VOCAB.some((re) => re.test(String(text)))) return true;
  /* AND THE PATH THE TOOL WALKS IS EVIDENCE WHEN ITS TEXT CARRIES NONE. A vocabulary rule keyed on
     the file reads every mention — a usage line, a forbidden-path list, a scrub — while this rule
     reads the one string that is unambiguously a corpus read: the argument of an enumeration.
     Deliberately NOT a text rule: measured 2026-10-21, admitting any file whose text holds an
     `uploads/` segment anywhere would have pulled in 20 more tools, 9 of them straight into the
     hazard set, and `build.mjs`, `gemini-review.mjs`, `repo-map.mjs` and `xerj-bench.mjs` among
     them name the segment in a forbidden-path list or a docs walk. Keyed on the walk it is one
     tool, and that tool reads the committed trio corpus. */
  return enumerationSites(text).some((site) => site.corpusPath);
}

/** Every DECLARATION SITE of every identifier, in source order, with its offset. PURE.
 *
 * TWO SPELLINGS THE FIRST VERSION COULD NOT SEE, AND EACH ONE COST AN ABSTENTION:
 *  · A name declared twice had ONE entry, the first in the file, so a one-letter name resolved to
 *    an unrelated variable. `ppg-bridge-hrv-validate.mjs` walks `readdirSync(d)` where `d` is the
 *    parameter of `walk`, and its abstention quoted `ivMs[i] - ivMs[i - 1]` — the `d` declared 177
 *    lines earlier, which is not a path and never reaches that call.
 *  · A `for … of` binding carries no `=`, so `for (const d of dirs)` declared nothing at all. The
 *    ITERATED expression is the origin to read: a loop over paths from `argv` is a run-time read
 *    whichever element the body opens.
 * A destructuring binding (`const { a } = obj`) is still invisible, and deliberately: the origin of
 * one field is not the origin of the object. */
export function declarationSites(masked) {
  const out = new Map();
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?:(=)|\b(of|in)\b)\s*([^;\n]*)/g;
  for (const m of masked.matchAll(re)) {
    /* A `for … of` head ends at its own close paren; an `=` initialiser runs to the line end. */
    const expr = m[2] ? m[4] : m[4].replace(/\).*$/, '');
    /* THE INITIALISER'S SPAN, FOR THE SAME REASON THE SITE'S ARGUMENT CARRIES ONE. The mask is
       length-preserving, so `[from, to)` measured here indexes the raw text exactly, and the
       corpus axis needs the RAW initialiser: a path lives in a string body, which the mask blanks. */
    const from = m.index + (m[0].length - m[4].length);
    if (!out.has(m[1])) out.set(m[1], []);
    out.get(m[1]).push({ at: m.index, expr, from, to: from + expr.length });
  }
  return out;
}

/** Name → the FIRST initialiser in the file, which is what the scope-blind rule read. PURE. */
export function declarations(masked) {
  const out = new Map();
  for (const [k, v] of declarationSites(masked)) out.set(k, v[0].expr);
  return out;
}

/** The end offset of the body a function header at `from` opens. PURE. */
function bodyEnd(masked, from) {
  let i = from;
  while (i < masked.length && /\s/.test(masked[i])) i++;
  if (masked[i] === '{') {
    let depth = 0;
    for (let j = i; j < masked.length; j++) {
      if (masked[j] === '{') depth++;
      else if (masked[j] === '}' && --depth === 0) return j;
    }
    return masked.length;
  }
  /* A concise arrow body: to the first `;`, newline or unmatched closer. */
  let depth = 0;
  for (let j = i; j < masked.length; j++) {
    const c = masked[j];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      if (depth === 0) return j;
      depth--;
    } else if ((c === ';' || c === '\n') && depth === 0) return j;
  }
  return masked.length;
}

/** Keywords that wear a method's shape — `if (x) {` is not a function. */
const NOT_A_FUNCTION = new Set(['if', 'for', 'while', 'switch', 'catch', 'do', 'else', 'return', 'function', 'with']);

/** Every function in the file: its name, its parameters, and the span of its body. PURE.
 *
 * A GENERATOR'S PARAMETERS WERE INVISIBLE. The old `parameters()` reads `function` and then a name,
 * and `async function* walk(dir, base = dir)` puts a star between the two, so `corpus-tier.mjs`
 * abstained on a plain parameter. That file's walk is SYNC since 2026-11-02 and `stmt-delete.mjs`
 * carries the shape now, so the subject moved and the rule did not. The spans carry SCOPE as well,
 * which is what tells one `d` from another: a parameter of the function the call sits INSIDE is the
 * binding in force. */
export function functionSpans(masked) {
  const spans = [];
  const add = (name, raw, from, decl, kind) => {
    const params = new Set();
    for (const p of String(raw).split(',')) {
      const n = p
        .trim()
        .replace(/[={].*$/, '')
        .trim();
      if (/^[A-Za-z_$][\w$]*$/.test(n)) params.add(n);
    }
    spans.push({ name, params, at: from, end: bodyEnd(masked, from), decl, kind });
  };
  for (const m of masked.matchAll(/(?:\basync\s+)?\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(([^)]*)\)/g))
    add(m[1] || null, m[2], m.index + m[0].length, m.index, m[1] ? 'declaration' : 'anonymous');
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/g))
    add(m[1], m[2] ?? m[3] ?? '', m.index + m[0].length, m.index, 'arrow');
  /* THE DECLARATOR FORM OF A FUNCTION EXPRESSION, which the `function` pattern above sees as
     ANONYMOUS because its name is optional there. Without this line `const f = function (…) {}`
     produces a span with a null name, so `localFunctions` drops it and the local-helper rung
     cannot follow argv into the body. The keyword is what makes the name safe to register: `=
     function` binds nothing else. A named expression (`const f = function g(…) {}`) binds BOTH,
     and the pattern above already registers the inner `g`. */
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*\(([^)]*)\)/g))
    add(m[1], m[2], m.index + m[0].length, m.index, 'expression');
  for (const m of masked.matchAll(/\(([^)]*)\)\s*=>/g)) add(null, m[1], m.index + m[0].length, m.index, 'anonymous');
  for (const m of masked.matchAll(/(?:^|[^\w$)])([A-Za-z_$][\w$]*)\s*=>/gm)) add(null, m[1], m.index + m[0].length, m.index, 'anonymous');
  /* Method shorthand, which an object of walkers is written as. The keyword guard is what keeps
     `if (dir) {` from declaring a parameter called `dir`. */
  for (const m of masked.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g)) if (!NOT_A_FUNCTION.has(m[1])) add(m[1], m[2], m.index + m[0].length - 1, m.index, 'method');
  return spans;
}

/** Name → the body text of a function this file declares. PURE. */
export function localFunctions(masked) {
  const out = new Map();
  for (const s of functionSpans(masked)) if (s.name && !out.has(s.name)) out.set(s.name, masked.slice(s.at, s.end + 1));
  return out;
}

/** Does this text read a value from outside the process, directly or through one binding? PURE. */
function readsRuntime(text, sites, depth) {
  if (RUNTIME_SUPPLIED.test(String(text))) return true;
  if (depth <= 0) return false;
  for (const m of String(text).matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
    const d = sites.get(m[1]);
    if (d?.some((x) => readsRuntime(x.expr, sites, depth - 1))) return true;
  }
  return false;
}

/** Every identifier that is a function parameter somewhere in the file. PURE. */
export function parameters(masked) {
  const out = new Set();
  const re = /(?:function\s*\*?\s*[A-Za-z_$\w]*\s*\(([^)]*)\)|\(([^)]*)\)\s*=>|\b([A-Za-z_$][\w$]*)\s*=>)/g;
  for (const m of masked.matchAll(re)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    for (const p of raw.split(',')) {
      const name = p
        .trim()
        .replace(/[={].*$/, '')
        .trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) out.add(name);
    }
  }
  return out;
}

/** Trace one argument expression to an origin. PURE, and it abstains rather than guessing.
 *
 * `ctx` is optional and carries SCOPE: `{ at, sites, spans, fns }`. Without it the function keeps
 * its first, scope-blind behaviour, which resolved a name to the first declaration anywhere in the
 * file. With it a name resolves in the scope of the call. */
/** The arms of a top-level ternary, or a single-element list when there is no ternary. */
export function splitTopTernary(expr) {
  const s = String(expr);
  let depth = 0;
  const cuts = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    /* `?.` and `??` are not conditionals, and an arrow's `=>` never reaches here as a cut. */ else if (depth === 0 && ch === '?' && s[i + 1] !== '.' && s[i + 1] !== '?' && s[i - 1] !== '?')
      cuts.push(i);
    else if (depth === 0 && ch === ':' && cuts.length > 0) cuts.push(i);
  }
  if (cuts.length < 2) return [s.trim()];
  return [s.slice(cuts[0] + 1, cuts[1]).trim(), s.slice(cuts[1] + 1).trim()].filter(Boolean);
}

export function originOf(expr, decls, params, seen = new Set(), ctx = null) {
  const e = String(expr || '').trim();
  if (!e) return { origin: 'undecidable', why: 'the enumeration call has no readable argument' };
  /* THE ORDER IS THE WHOLE RULE, AND BOTH REWRITES BELOW CAME OUT OF ONE MEASUREMENT.
     (a) A RUN-TIME READ BEATS A REPO JOIN in the same expression. The repo's flag idiom is
     `opt('--dir', join(ROOT, 'uploads', 'trio'))`: under the old order `REPO_DERIVED` matched
     `ROOT` and cleared the site, while every real run passes `--dir`. A default is the fallback;
     the flag is what a run supplies.
     (b) A BARE IDENTIFIER IS RESOLVED BEFORE EITHER REGEX SEES IT. `REPO_DERIVED` matches the bare
     words `ROOT`, `REPO` and `HERE`, so `readdirSync(ROOT)` was cleared by the NAME of its
     variable and never by what the variable holds — and in `pat-dip-validate.mjs` that name holds
     a positional command-line argument (`positionalArgs(argv, ARGV_SPEC).find(…)`). A naming
     convention is not a value. The name heuristic survives only as the LAST resort, for an
     identifier this file neither declares nor takes as a parameter. */
  const id = /^([A-Za-z_$][\w$]*)$/.exec(e);
  if (!id && RUNTIME_SUPPLIED.test(e)) return { origin: 'runtime', why: null };
  if (id) {
    const name = id[1];
    if (seen.has(name)) return { origin: 'undecidable', why: `\`${name}\` resolves to itself` };
    seen.add(name);
    if (ctx) {
      /* SCOPE FIRST, INNERMOST FIRST. A parameter of an enclosing function is the binding in
         force, whatever else the file declares under that name. */
      const enclosing = ctx.spans.filter((s) => s.at <= ctx.at && ctx.at <= s.end).sort((a, b) => b.at - a.at);
      if (enclosing.some((s) => s.params.has(name))) return { origin: 'runtime', why: null };
      /* Then the NEAREST PRECEDING declaration, not the first in the file. */
      const before = (ctx.sites.get(name) || []).filter((d) => d.at < ctx.at);
      const pick = before.length > 0 ? before[before.length - 1] : (ctx.sites.get(name) || [])[0];
      if (pick) {
        /* THE RAW INITIALISER TRAVELS WITH THE MASKED ONE. `pick.expr` is masked, so a flag read
           inside it is blank; the span the declaration carries indexes the raw text exactly. */
        const raw = typeof pick.from === 'number' && ctx.text ? String(ctx.text).slice(pick.from, pick.to) : '';
        return originOf(pick.expr, decls, params, seen, { ...ctx, at: pick.at, raw });
      }
    }
    if (params.has(name) && !decls.has(name)) return { origin: 'runtime', why: null };
    if (decls.has(name)) return originOf(decls.get(name), decls, params, seen, ctx);
    /* Last resort, and only here: an identifier with no binding in this file. `HERE` imported from
       a shared module is still the repo root; `argv` is still the command line. */
    if (RUNTIME_SUPPLIED.test(name)) return { origin: 'runtime', why: null };
    if (REPO_DERIVED.test(name)) return { origin: 'repo', why: null };
    return { origin: 'undecidable', why: `\`${name}\` is neither declared nor a parameter in this file` };
  }
  /* A CALL TO A FUNCTION THIS FILE DECLARES. The repo's own argv helper wears this shape —
     `arg('--dir', null)` reads a module-level `argv` bound to `process.argv.slice(2)` — so the
     path arrived from outside the process although the call site names neither. Twelve of the 28
     abstentions were this one spelling. */
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(e);
  if (ctx && call && ctx.fns.has(call[1]) && readsRuntime(ctx.fns.get(call[1]), ctx.sites, 2)) return { origin: 'runtime', why: null };
  /* A HELPER THIS FILE DOES NOT DECLARE, WITH A DASHED FLAG IN ITS ARGUMENTS. The branch above
     resolves a LOCAL helper, and the tree is moving the other way: 58 files import
     `refuseUnknownArgvOrExit` and 13 `positionalArgs`, so an argv read that used to be declared
     beside its call site now arrives from a shared module and the branch above cannot see it. Under
     the old ladder such a call fell through to the name heuristic and `opt('--dir', join(ROOT,
     'docs'))` cleared as a repo walk on the word `ROOT`. A flag read beats a repo default here for
     the same reason it does for a local helper: the default is the fallback, the flag is what a run
     supplies. The evidence is `ctx.raw`, because the dashed literal exists in no other text. */
  if (ctx && call && !ctx.fns.has(call[1]) && dashedFlagRead(e, ctx.raw)) return { origin: 'runtime', why: null };
  /* A TERNARY HAS TWO ARMS AND A RUN IS FREE TO TAKE EITHER. `nsrr-stage-validate.mjs` guards an
     absolute path with `DIR.startsWith('/') ? DIR : join(ROOT, DIR)`, where `DIR` is `arg('--dir',
     null)`: the repo arm is the fallback, the flag arm is the path a run supplies. Decide on the
     arms, hazard first — the same ladder, applied to a shape that spells both origins at once. */
  const arms = splitTopTernary(e);
  if (arms.length > 1) {
    /* THE ARMS DROP THE RAW SLICE, DELIBERATELY. `ctx.raw` spans the WHOLE expression, so keeping
       it would let a flag in one arm decide the other — the one thing an arm-by-arm ladder exists
       to prevent. An arm that reads a flag of its own still says so on the masked text. */
    const got = arms.map((a) => originOf(a, decls, params, new Set(seen), ctx ? { ...ctx, raw: '' } : ctx).origin);
    if (got.includes('runtime')) return { origin: 'runtime', why: null };
    if (got.includes('undecidable')) {
      return { origin: 'undecidable', why: `one arm of \`${e.slice(0, 40)}\` traces to no declaration` };
    }
    if (got.includes('repo')) return { origin: 'repo', why: null };
  }
  /* A call or a join of several parts: decide on the parts. */
  const inner = e.replace(/^[A-Za-z_$][\w$]*\s*\(/, '').replace(/\)\s*$/, '');
  if (inner !== e) {
    const parts = inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const seenOrigins = parts.map((p) => originOf(p, decls, params, new Set(seen), ctx ? { ...ctx, raw: '' } : ctx).origin);
    if (seenOrigins.includes('runtime')) return { origin: 'runtime', why: null };
    if (seenOrigins.includes('repo')) return { origin: 'repo', why: null };
  }
  /* AND ONLY NOW the name heuristic. `arg('--dir', join(ROOT, 'uploads', 'trio'))` names `ROOT`
     and reads the command line; the repo rule is the last thing tried, not the first, so every
     resolution path gets its turn before a convention decides. */
  if (REPO_DERIVED.test(e)) return { origin: 'repo', why: null };
  return { origin: 'undecidable', why: `the argument \`${e.slice(0, 48)}\` traces to no declaration` };
}

/** The argument text of every enumeration call in the file, with its origin. PURE. */
export function enumerationSites(text) {
  const masked = maskNonCode(text);
  const decls = declarations(masked);
  const params = parameters(masked);
  /* SCOPE, built once per file: where every name is declared, where every function body runs, and
     the body of every function this file declares. The offset of the call is what selects among
     them, so it is the only member that moves per site. */
  const ctx = { at: 0, text, sites: declarationSites(masked), spans: functionSpans(masked), fns: localFunctions(masked) };
  const sites = [];
  for (const m of masked.matchAll(ENUM_CALL)) {
    const open = masked.indexOf('(', m.index + (m[0].endsWith('(') ? m[0].length - 1 : 0));
    if (open < 0) continue;
    let depth = 0;
    let end = -1;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '(') depth++;
      else if (masked[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) continue;
    const args = masked.slice(open + 1, end);
    const call = m[0].replace(/\s*\($/, '').replace(/\($/, '');
    const ranges = splitTopRanges(args);
    /* `find` takes its path in the SECOND argument (`execFileSync('find', [dir], …)`). */
    const span = /find/.test(call) ? ranges[1] : ranges[0];
    const arg = span ? args.slice(span[0], span[1]).trim() : '';
    /* THE SAME SPAN, TAKEN FROM THE RAW TEXT. The mask is length-preserving, so one pair of offsets
       indexes both: the masked slice decides the ORIGIN (a string body must not look like code) and
       the raw slice decides whether the path is CORPUS-SHAPED (a path literal is nothing but a
       string body). Reading one of those two questions off the wrong text is how the hazard was
       invisible: the masked argument carries the shape 0 times across `tools/`. */
    const raw = span ? text.slice(open + 1 + span[0], open + 1 + span[1]).trim() : '';
    const atSite = corpusShapedPath(raw);
    const via = atSite ? null : corpusShapedVia(arg, text, { ...ctx, at: open });
    sites.push({
      call: call.trim(),
      arg,
      raw,
      corpusPath: atSite || via !== null,
      /* THE EVIDENCE NAMES WHICH TEXT DECIDED. A site resolved through a binding quotes that
         binding, because `raw` there is a bare identifier and an identifier names no path. */
      corpusEvidence: atSite ? raw.slice(0, 60) : via ? `${via.name} = ${via.raw.slice(0, 48)}` : null,
      ...originOf(arg, decls, params, new Set(), { ...ctx, at: open, raw })
    });
  }
  return sites;
}

/** The `[start, end)` span of every top-level argument in an argument list. PURE.
 *
 * `splitTop` returns the TEXT, which is all the origin axis needs. The corpus axis needs the same
 * argument's RAW characters, and the only way to take those from the raw text is by offset: the
 * mask preserves length, so a span measured on the mask indexes the raw text exactly. Splitting
 * the RAW list instead would desync on a comma inside a string literal — the one thing the mask
 * exists to hide — so the split stays on the mask and only the slice moves. */
export function splitTopRanges(args) {
  const str = String(args);
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      out.push([start, i]);
      start = i + 1;
    }
  }
  out.push([start, str.length]);
  return out;
}

/** Split an argument list on top-level commas. PURE.
 *
 * One splitter, two readers: this is `splitTopRanges` sliced and trimmed. The equality is pinned by
 * a selftest leg over every argument list in `tools/`, because `mutate.mjs` is not the only thing
 * that would break quietly if a re-expression of a shared splitter moved one character. */
export function splitTop(args) {
  const str = String(args);
  return splitTopRanges(str).map(([a, b]) => str.slice(a, b).trim());
}

/* A SAMPLE CALL IS NOT A REPORTED POPULATION.
 *
 * `--verdict-sample` exists so the adoption gate can read one verdict object on a box with no
 * corpus mounted, so every wired tool carries a helper that calls `populationVerdict` over two
 * FABRICATED snapshots. That call cleared the tool here, and a run that reports nothing then read
 * exactly like a run that reports its offer: measured 2026-10-22 by gutting the REAL call in
 * `acc-shared-movement.mjs` while leaving its `verdictSample` intact — the class stayed `reports`
 * and this module's own ratchet group stayed green over 28 assertions. That is §4b one module
 * along: a clearance stated about something the run never examines.
 *
 * So the sample and selftest helpers are blanked before the question is asked, over the spans this
 * module already computes for the argv rung rather than a second brace walker. The names are the
 * two shapes the verdict contract asks a tool to carry (`--verdict-sample` prints one object;
 * `--selftest` asserts over fabricated input), and `verdict-adoption.mjs`'s own `selftestSpan`
 * stays as it is on purpose — it also spans Python, and its gate prints the count of files its
 * locator matches. */
const SAMPLE_HELPER = /^(?:verdictSample|sampleVerdict|sampleRun|selftest\w*)$/;

/** The masked source with every sample/selftest helper BODY blanked. Offsets and lines keep. PURE. */
export function blankSampleHelpers(masked) {
  let out = String(masked);
  for (const s of functionSpans(out)) {
    if (!s.name || !SAMPLE_HELPER.test(s.name)) continue;
    const blanked = out.slice(s.at, s.end + 1).replace(/[^\n]/g, ' ');
    out = out.slice(0, s.at) + blanked + out.slice(s.end + 1);
  }
  return out;
}

/* ── THE FLAG'S OWN BLOCK, BECAUSE A SAMPLE NEED NOT SIT IN A NAMED HELPER ─────────────────────
   `SAMPLE_HELPER` above keys the blanking on FOUR function names, so the same fabricated call
   written under a fifth name clears the tool — and a call written at top level inside
   `if (argv.includes('--verdict-sample'))` belongs to no function at all, so there is no name to
   key on. That is the clearance the blanking exists to prevent, reached by spelling.
   Row 2026-10-28-the-sample-helper-blanking-is-keyed-on-four-spellings.

   So the second rung reads the FLAG rather than a name. Measured 2026-10-31 over the 301 tools in
   `tools/`: 333 `if` blocks in 229 files test a sample flag positively and now blank — 328 of them
   through a call (`argv.includes('--selftest')`) and 5 through the equality an argv parser writes
   (`if (a === '--selftest')`) — while 31 more test one NEGATIVELY and are left alone. The negative half is the direction that matters: `IS_MAIN &&
   !process.argv.includes('--selftest')` guards the REAL run, and blanking it would gut a reporting
   tool's own population call. No tool changes class on this tree, so the rung buys soundness, not
   a re-bin — the point is that no rename or de-naming can reach the clearance any more.

   THE FLAG LITERAL IS READ OFF RAW SOURCE. `maskNonCode` empties every string body, so the masked
   text this module classifies over no longer holds the word `--verdict-sample`. Masking preserves
   offsets and lines, which is what lets one text locate a span the other blanks; the pair is
   checked for alignment rather than assumed.

   ⚠️ THE FIFTH HELPER NAME WAS THE OTHER HALF OF THAT ROW, AND THE THIRD RUNG BELOW ANSWERS IT
   by reachability rather than by a longer list of names, which is the same spelling trap one hop
   out. Row 2026-10-31-the-sample-blanking-cannot-reach-a-fifth-named-helper.

   ⚠️ TWO GUARD SHAPES STAY OUTSIDE THIS RUNG, each measured at 0 population calls today:
   `argv.includes('--selftest') && selftest();` (33 sites) and the ternary (1 site). Both are
   statement-level, so there is no block to blank; a population call written into one would clear
   its tool exactly as the nameless `if` body did. A text census has no parser, and this is where
   that limit lands. */
const SAMPLE_FLAG = /--verdict-sample|--selftest\b/;

/** Does `cond` test the sample flag at offset `at` POSITIVELY? PURE. */
export function positiveFlagTest(cond, at) {
  const c = String(cond);
  if (!(at >= 0)) return false;
  const left = c.slice(0, at);
  const right = c.slice(at);
  const callee = left.match(/([A-Za-z_$][\w$.]*)\s*\(\s*['"]?\s*$/);
  if (callee) {
    const before = left.slice(0, left.length - callee[0].length).replace(/\s+$/, '');
    if (before.endsWith('!')) return false;
    /* `indexOf(flag) === -1` and `< 0` are the same guard spelled by position. */
    if (/^[^)]*\)\s*(?:===?)\s*(?:-1|false)/.test(right)) return false;
    if (/^[^)]*\)\s*<\s*0/.test(right)) return false;
    return true;
  }
  /* The equality shape, which an argv parser writes: `if (a === '--selftest')`. The character
     before the operator is what separates it from `!==`. */
  if (/(?:[^!=<>]|^)(?:===?)\s*['"]?\s*$/.test(left)) return true;
  if (/^[^'"]*['"]\s*(?:===?)(?!=)/.test(right)) return true;
  return false;
}

/** Spans of every `if` body whose condition positively tests a sample flag. PURE. */
export function sampleFlagSpans(masked, raw) {
  const m = String(masked);
  const r = String(raw);
  /* OFFSETS ONLY ALIGN WHILE THE TWO TEXTS ARE THE SAME LENGTH. A caller that masked, trimmed and
     then handed over the untrimmed original would blank a span computed from the wrong text, so
     this refuses instead of blanking somewhere plausible. */
  if (m.length !== r.length) throw new Error('sampleFlagSpans: masked and raw source must align (same length)');
  const out = [];
  for (const k of m.matchAll(/\bif\s*\(/g)) {
    const open = k.index + k[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let j = open; j < m.length; j++) {
      if (m[j] === '(') depth++;
      else if (m[j] === ')' && --depth === 0) {
        close = j;
        break;
      }
    }
    if (close < 0) continue;
    const cond = r.slice(open, close + 1);
    if (!positiveFlagTest(cond, cond.search(SAMPLE_FLAG))) continue;
    out.push({ at: close + 1, end: bodyEnd(m, close + 1) });
  }
  return out;
}

/** The masked source with every sample-FLAG block body blanked. Offsets and lines keep. PURE. */
export function blankFlagSampleBlocks(masked, raw) {
  let out = String(masked);
  for (const s of sampleFlagSpans(out, raw).reverse()) {
    const blanked = out.slice(s.at, s.end + 1).replace(/[^\n]/g, ' ');
    out = out.slice(0, s.at) + blanked + out.slice(s.end + 1);
  }
  return out;
}

/* ── THE THIRD RUNG: REACHABILITY, BECAUSE A FIFTH NAME IS THE SAME TRAP ONE HOP OUT ──────────
   The two rungs above are both keyed on SPELLING: four helper names, then two flag literals. A
   fabricated call inside `function showOffer()` that only the flag block calls survives both — the
   body sits outside the block, and the name is not one of the four. A longer list of names answers
   that with the same instrument that failed, one hop out, so this rung asks a different question.

   THE QUESTION IS WHETHER ANY LIVE TEXT STILL NAMES THE FUNCTION. After the first two rungs the
   sample regions are whitespace, so a local function nothing outside them mentions cannot be called
   on the real path at all. Its body is blanked, and the walk repeats to a fixpoint, which is what
   reaches a chain: a helper called only by a sample-only helper reads unreferenced on the next pass.

   WHAT IS NEVER BLANKED. An exported name is reachable by definition — a selftest or a sibling tool
   imports it — so `exportedNames` holds every rung off it. A name mentioned anywhere outside its own
   declaration is live, including a mention through a property (`S.showOffer`) or an object shorthand,
   because presence is the conservative direction here: this rung REMOVES a clearance, and
   over-blanking would state a finding about a tool that reports.

   THE SPANS COME FROM UNBLANKED TEXT, AND THAT IS NOT A DETAIL. `bodyEnd` skips whitespace from the
   header it is handed, so over an already-blanked body it walks past the blank and returns the NEXT
   function's closing brace. A first measurement of this shape read 14 occurrences that way; the
   re-measurement from unblanked text reads 0. So the rung takes its span list from the masked source
   before any blanking and holds it against the progressively blanked copy, and the pair is checked
   for alignment rather than assumed.

   MEASURED 2026-10-31 over the 305 tracked `.mjs`/`.js` files in `tools/`: 202 of them hold at
   least one local nothing live names, 493 names blank in all, and 351 of those are a BODY this rung
   removes rather than a header whose body the first rung had already taken. It removes 0 population
   calls and moves 0 tools between classes. The suite's own leg reads 200 of the 301 files its
   source map carries, which is the same figure over a population four files smaller — two
   instruments, and each prints the population it counted. So the shape the row names is unreached today and the rung
   buys soundness, not a re-bin — which is why the selftest and the suite carry the shape itself: a
   rename that used to clear a tool now reds nothing anywhere else.
   Row 2026-10-31-the-sample-blanking-cannot-reach-a-fifth-named-helper. */

/** Every name the subject EXPORTS, which no reachability rung may blank. PURE. */
export function exportedNames(masked) {
  const out = new Set();
  const m = String(masked);
  for (const k of m.matchAll(/\bexport\s+(?:async\s+)?function\b\s*\*?\s*([A-Za-z_$][\w$]*)/g)) out.add(k[1]);
  for (const k of m.matchAll(/\bexport\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(k[1]);
  for (const k of m.matchAll(/\bexport\s+default\s+(?:async\s+)?(?:function\b\s*\*?\s*)?([A-Za-z_$][\w$]*)/g)) out.add(k[1]);
  /* The list form, where a name is bound at the bottom of the file rather than at its declaration. */
  for (const k of m.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const part of k[1].split(',')) {
      const n = part
        .trim()
        .split(/\s+as\s+/)[0]
        .trim();
      if (/^[A-Za-z_$][\w$]*$/.test(n)) out.add(n);
    }
  }
  return out;
}

/** The kinds of span a reachability rung may blank — a NAMED local, never an anonymous callback. */
const REACHABLE_KINDS = new Set(['declaration', 'arrow', 'expression', 'method']);

/** Is `name` mentioned in `text` outside every region `own` covers? PURE. */
export function namedOutside(text, name, own) {
  const t = String(text);
  /* `\b` IS THE WRONG BOUNDARY FOR AN IDENTIFIER, because `$` is not a word character: a helper
     called `$fmt` bounds at the wrong place under it. The lookarounds spell the alphabet out.
     The escaper has ONE home in this tree, so the name goes through `escapeRe`. An identifier
     carries no metacharacter, so a local copy would read as correct and state a rule a caller
     elsewhere may break. */
  const re = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`, 'g');
  for (const k of t.matchAll(re)) {
    if (own.some((s) => k.index >= s.decl && k.index <= s.end)) continue;
    return true;
  }
  return false;
}

/** `blanked` with every local function no live text names blanked too. `spanSource` is the masked
 *  source BEFORE any blanking, because `bodyEnd` cannot read a blanked body. Offsets and lines
 *  keep. PURE. */
export function blankSampleOnlyLocals(blanked, spanSource) {
  let out = String(blanked);
  const src = String(spanSource);
  /* The two texts are one instrument, exactly as the masked/raw pair above is. */
  if (out.length !== src.length) throw new Error('blankSampleOnlyLocals: the blanked and span-source texts must align (same length)');
  const exported = exportedNames(src);
  const byName = new Map();
  for (const s of functionSpans(src)) {
    if (!s.name || !REACHABLE_KINDS.has(s.kind) || exported.has(s.name)) continue;
    if (!byName.has(s.name)) byName.set(s.name, []);
    byName.get(s.name).push(s);
  }
  const blankedNames = new Set();
  /* The pass cap is the candidate count, so a chain of any length in this file reaches its fixpoint
     and a cycle cannot spin: every pass either blanks one name or ends the walk. */
  for (let pass = 0; pass <= byName.size; pass++) {
    let moved = false;
    for (const [name, spans] of byName) {
      if (blankedNames.has(name) || namedOutside(out, name, spans)) continue;
      for (const s of spans) {
        const blank = out.slice(s.decl, s.end + 1).replace(/[^\n]/g, ' ');
        out = out.slice(0, s.decl) + blank + out.slice(s.end + 1);
      }
      blankedNames.add(name);
      moved = true;
    }
    if (!moved) break;
  }
  return out;
}

/** Decide one tool from its source. PURE. */
export function classifyTool(text) {
  const sites = enumerationSites(text);
  if (sites.length === 0) return { cls: 'no-enumeration', why: 'the file enumerates no directory', sites };
  /* THREE RUNGS: the helper NAMES, then the sample FLAG's own block, then every local function no
     live text names. The second reads raw source for the flag literal, because the first text has
     had every string emptied; the third reads the UNBLANKED masked copy for its spans, because
     `bodyEnd` walks past a blanked body into the next function. */
  const masked0 = maskNonCode(text);
  const masked = blankSampleOnlyLocals(blankFlagSampleBlocks(blankSampleHelpers(masked0), text), masked0);
  /* EITHER VERDICT BUILDER COUNTS. `populationVerdict` answers "which nights did this run cover";
     `censusVerdict` answers "which roots did this count search, and which are not on this box" —
     the same question one rung out, and the shape `corpus-scope.mjs`'s own CLI prints. Keying on
     `populationVerdict` alone read that CLI as un-reporting the day the builders moved into
     `corpus-scope-core.mjs` and only the selftest's calls stayed behind, where `blankSampleHelpers`
     blanks them. Measured at this ref the second name moves exactly that one tool. */
  if (/\b(?:populationVerdict|censusVerdict)\s*\(/.test(masked)) {
    return { cls: 'reports', why: null, sites };
  }
  const runtime = sites.filter((s) => s.origin === 'runtime');
  if (runtime.length > 0) {
    return { cls: 'enumerates', why: `${runtime.length} enumeration(s) over a path supplied at run time, with no population verdict`, sites };
  }
  /* THE LADDER IS runtime > undecidable > repo, AND THE MIDDLE RUNG WAS MISSING. The first
     version abstained only when EVERY site abstained, so a file holding one repo-derived walk and
     one unresolved walk read as a clean `repo-tree` — a clearance stated over a site nobody had
     examined, which is the §4b family one layer down. Seven corpus consumers sat in that bin, and
     each one of them turns out to enumerate a run-time path. An abstention anywhere now blocks the
     clearance, because a tree built from the repo root cannot be claimed for a path nothing read. */
  const undec = sites.filter((s) => s.origin === 'undecidable');
  if (undec.length > 0) {
    return { cls: 'undecidable', why: `${undec.length} of ${sites.length} enumeration(s) unresolved — ${undec[0].why}`, sites };
  }
  /* THE RUNG THE ROW ADDED, AND IT SITS BELOW THE ABSTENTION ON PURPOSE. A walk whose path cannot
     be resolved is the stronger finding: `undecidable` says nobody has read this path, while
     `repo-corpus` says the path HAS been read and it reaches captured bytes inside the checkout.
     Above a clearance, though — `repo-tree` is the only verdict in this vocabulary that says a run
     cannot steer the walk, and it was being handed to a tool walking the committed trio corpus
     (row 2026-10-21-a-repo-rooted-path-can-still-be-corpus). The class is a HAZARD class: the
     suite group requires a population verdict or a named backlog row from it, exactly as it does
     from `enumerates`. */
  const inCorpus = sites.filter((site) => site.corpusPath);
  if (inCorpus.length > 0) {
    return {
      cls: 'repo-corpus',
      why: `${inCorpus.length} repo-rooted enumeration(s) under a corpus-shaped path — \`${inCorpus[0].corpusEvidence || inCorpus[0].raw.slice(0, 48)}\``,
      sites
    };
  }
  return { cls: 'repo-tree', why: null, sites };
}

/* THE SCANNER IS NOT ITS OWN SUBJECT. This file carries every corpus root and capture suffix the
   population rule looks for, and it enumerates `tools/` off a parameter, so it classifies itself as
   a corpus consumer that enumerates a run-time path. That is the §4 self-match: a scan whose own
   text is its pattern reports about itself. Named here rather than filtered silently. */
export const SELF = 'tools/corpus-reads.mjs';

/* ── THE POPULATION RULE'S OTHER DIRECTION ─────────────────────────────────────────────────────
   `isCorpusConsumer` is deliberately generous and reads capture vocabulary out of the RAW text,
   so it admits six tools that enumerate no capture at all. Each is named here with the text that
   admitted it, because a generous rule plus a silent filter is a population nobody can audit:

     argv-survey.mjs        `DEX_UPLOADS`, inside `delete env.DEX_UPLOADS;` — the mention is the
                            SCRUB that keeps a probe away from the corpus. Presence is
                            ANTI-evidence here, and no rule keyed on presence can tell.
     importer-flag-probe.mjs  the same scrub, one word of prose away from it: the probe strips
                            `DEX_UPLOADS` from every child it imports a tool into, and the only
                            directory it enumerates is the `tools/` tree its `--tools-dir` names.
     build-docs.mjs         the night regex `\d{4}-\d{2}-\d{2}`, which validates a release date
                            in the docs builder. It enumerates `docs/`.
     board-corpus.mjs       the same night regex, matching the DATE IN A RESIDUE ROW KEY inside
                            the board's claim protocol (`CLAIM 2026-10-28-some-row`). It
                            enumerates the output folder its own `--out` flag names.
   A row excluded here keeps its CLASS — the scan still reports what it enumerates — and only
   leaves the corpus population, so nothing is hidden.

   🔴 A MOUNT IS NOT A REASON, and two rows left this table on 2026-10-31 for saying it was (row
   2026-10-28-two-nsrr-readers-are-excluded-where-three-were-debt). `nsrr-effort-typing.mjs` and
   `nsrr-score-pool.mjs` were excused because the NSRR mount is a different filesystem from the
   capture corpus — and three siblings reading the SAME two trees published a population anyway, so
   one of the two readings had to be wrong. A population is about the enumeration a run scores over,
   not about the filesystem the bytes came off: both are wired now and neither name belongs here
   again. Every excuse that remains is about what the tool ENUMERATES, which is the only thing that
   decides whether it owes one. */
export const POPULATION_EXCLUSIONS = {
  'argv-survey.mjs': 'names DEX_UPLOADS only to delete it from a probe environment',
  'importer-flag-probe.mjs': 'names DEX_UPLOADS only to scrub it from each probe child; it enumerates the tools/ tree',
  'build-docs.mjs': 'the night-shaped regex validates a release date; it enumerates docs/',
  'board-corpus.mjs': 'the night-shaped regex matches the date in a residue row key; it enumerates the folder --out names',
  'record-privacy.mjs':
    'the night-shaped regex IS its detector: the tool looks for a capture stamp inside a committed JSON record, and it enumerates analysis/published-numbers/, which holds no captured bytes. Its verdict population is records read, never nights covered',
  'paper-claim-markers.mjs':
    'the night-shaped regex masks an ISO date in paper PROSE, so a published year is not read as a published number; it enumerates papers/ and the analysis/published-numbers/ artifact names',
  'codex-export.mjs':
    'it walks a git-archive export built to EXCLUDE the corpus, and it already publishes its own offer-vs-read population over that export; a second verdict there would name a repo-path unit as a corpus one',
  'oxydex-psga-control.mjs':
    'it walks five open sets that its flags name, against the file lists of a stamped text, and no captured night. Its tepna.verdict/1 population is nights used of nights found in those sets',
  'prist-score.mjs':
    'it walks one open set, the unpacked DREAMS spindle archive that --set names, and no captured night; the night-shaped string is the date of the download folder in a self-test path. Its tepna.verdict/1 population is excerpts checked of excerpts found, never nights covered',
  'spindle-round2-score.mjs':
    'it walks one open set, the unpacked prefSLEEP-8 archive that --set names, and refuses a folder whose files differ from the list of that archive; no captured night is read. Its tepna.verdict/1 population is nights with a score of the eight nights of that set'
};

/* ── THE FOUR THE TRACER STILL WILL NOT DECIDE ─────────────────────────────────────────────────
   Named, with the shape that defeats the tracer, so a FIFTH is a red rather than a shrug. The
   abstention is the honest answer in each: neither shape can be decided from the masked
   expression alone, and a guess in either direction would be a verdict over an unexamined path.
   They group into two kinds, not four special cases. (`release.mjs` left on 2026-10-31: it entered
   the population only through a `\d{4}-\d{2}-\d{2}` header regex in its README audit, and the
   generated release paragraph retired that regex. It reads no corpus. `r5-hr-reference.mjs` left on
   2026-12-22: it asks `trioFoldDir` for its root, so the scan reads it, and it states its population.)

     board.mjs            a HOME-DIRECTORY store (`path.join(homedir(), '.npm', '_npx')`,
     fleet-turns.mjs      `join(homedir(), …)` for the transcripts) — neither the repo tree nor a
                          path any flag supplies, and the ladder has no rung for it.
     sigma-corpus-headless.mjs  a WORKLIST walk — `readdirSync(stack.pop())`, whose origin is
     corpus-archive-parity.mjs  whatever was pushed. Both are real corpus reads that the scan
                                cannot prove. */
export const UNDECIDED_CORPUS = {
  'board.mjs': 'a home-directory store under homedir(), neither repo tree nor a flag-supplied path',
  'corpus-archive-parity.mjs': 'a worklist walk over stack.pop() from --corpus and --archive; stat only, and its own verdict reports the file set it saw (paired, unpaired, excluded)',
  'fleet-turns.mjs': 'a home-directory transcript store under homedir()',
  'sigma-corpus-headless.mjs': 'a worklist walk over stack.pop(), whose origin is whatever was pushed'
};

/* ── THE NAMED SET: corpus enumerators that report no population ───────────────────────────────
   DEBT, NOT APPROVAL. Each value is the number of enumerations that put the tool in the HAZARD
   set — run-time reads for an `enumerates` row, and repo-rooted reads under a corpus-shaped path
   for a `repo-corpus` row. The two classes carry the same obligation, so they share one list; the
   class is on the scan's row, where it is measured rather than transcribed. A ratchet on the COUNT would pass a new consumer arriving as another one left, so the
   suite group pins the NAMES and reds in both directions: an unlisted enumerator, and a listed
   tool the scan has stopped reading as one.

   It lives here rather than in the suite because `verdict-adoption.mjs` reads a tool stem named
   under `tests/` as evidence that a test covers it. A hazard list is not that, and the mention
   alone reded its ratchet. */
export const UNWIRED_BACKLOG = {
  /* FOUR RECURSIVE WALKERS LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `acc-acc-control.mjs`,
     `h10-session-rate.mjs`, `pletha-marker-oracle.mjs` and `edge-settle.mjs` each walk ONE root
     recursively, so the three file-unit walkers take `snapshotEntries` with a lister the caller
     names — `listCaptureFragments`, `listEcgStreams`, `listPlethaFiles` — and `edge-settle.mjs`,
     whose unit is a NIGHT, takes `snapshotNights`. Each publishes the comparison, so the scan reads
     them as `reports` and this list must not name them.
     THREE OF THE FOUR SWALLOWED A DIRECTORY ERROR AT EVERY LEVEL. `catch { return o }`,
     `catch { return }` and a bare walk read an unreadable root as an empty one, so a mount this
     machine does not hold scored zero and said nothing. The root read now carries no `catch` and
     the tool exits 2 naming the errno; an unreadable SUBDIRECTORY is a reduced-coverage case, so it
     is named and counted beside the figure instead (§∅ — a discontinuity refuses, a reduced
     coverage annotates).
     `edge-settle.mjs` HAD THE TAUTOLOGICAL DENOMINATOR, row
     2026-10-28-edge-settle-divides-by-the-nights-that-survived-the-read: it kept only nights that
     gave a row and then divided every figure by that count, so a night directory the read could not
     score left the population and the tool could report 12 of 12 over a tree holding 40. It now
     counts every night directory the walk offers and names the rowless ones beside the survivors.
     `codex-export.mjs` LEFT AS AN EXCLUSION, NOT A WIRING — it walks a git-archive export built to
     exclude the corpus and already publishes its own offer-vs-read figure; see
     `POPULATION_EXCLUSIONS` above. */
  /* THE SEVEN THE BINDING HOP ADMITTED, 2026-10-21, row
     2026-10-21-the-corpus-axis-reads-the-site-only. Each one binds the trio root to a variable and
     walks the variable, so the population rule read no corpus path at the site and the tool sat
     outside this list. The debt is not new — only visible.
     `closure-tol-hac.mjs` was the seventh and abstained, so it was named in `UNDECIDED_CORPUS`
     instead. Its walk is `path.resolve(ROOT, arg('--trio', 'uploads/trio'))`, which the name
     heuristic used to clear on the word `ROOT` before the parts were decided, and the ladder
     below it now resolves to the flag. Row
     2026-10-21-the-repo-name-heuristic-decides-before-the-parts-recursion.
     THE COUNTS WERE RE-MEASURED in that row, because four of them moved with the ladder and two
     had drifted under the rung that landed in #3862. Nothing reads the number; a wrong one is
     still a wrong statement.
     THREE OF THOSE SEVEN LEFT THIS LIST ON 2026-10-21 — `ecg-apnea-correlate.mjs`,
     `deep-vlf-probe.mjs` and `pb-agreement.mjs` now snapshot the trio root before the walk and
     publish the comparison, so the scan reads them as `reports` and this list must not name them
     (row 2026-10-21-forty-one-corpus-enumerators-report-no-population). `closure-tol-hac.mjs` and
     `pb-fusion-blast.mjs` left on 2026-10-28, in the paragraph below. */
  /* FOUR TRIO-NIGHT READERS LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `closure-tol-hac.mjs`,
     `pb-fusion-blast.mjs`, `rho-overlap-power.mjs` and `tch-pooled-hat.mjs` all walk the SAME
     population — the trio night tree — and each now takes `snapshotNights` over it before the read
     and publishes the comparison, so the scan reads them as `reports` and this list must not name
     them. Their unit is a NIGHT, so they take `snapshotNights` rather than `snapshotEntries`.
     THE OFFERED COUNT IS NOT THE SCORED COUNT IN ANY OF THE FOUR, and the gap is the point: 147
     nights offered against 104 pairs, 90 solved hats, 24 three-legged closures and 0 fusion rows
     without `--cpap`. Each names the unscored nights beside the figure and carries an arithmetic
     control (offered − scored === unscored) so a coverage line can never contradict its own
     headline.
     THE EXITS MOVED WITH THE POPULATIONS: a tree nobody can enumerate, and a run that scored
     nothing over a root that offered something, now exit 2 where all four exited 0. */
  /* FIVE SINGLE-ROOT FILE READERS LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `beat-correspondence.mjs`,
     `dual-clock-rate.mjs`, `ecg-rate-transfer.mjs`, `resp-acc-headless.mjs` and
     `wearable-sync.mjs` each walk ONE capture directory for FILES, so each takes `snapshotEntries`
     with a lister the caller names — `listPairFiles`, `listCaptureFiles`, `listEcgRecords`,
     `listAccFiles` — and publishes the comparison, so the scan reads them as `reports` and this
     list must not name them. A night rule over a file unit would publish a rule nobody wrote.
     THE OFFERED COUNT IS NOT THE READ COUNT IN ANY OF THEM, measured on one real night
     2026-10-28: 9 pair-eligible files for one ECG/PPG pair, 187 capture files for the six largest
     over a 3 MB floor, 4 ECG records for 2 under `--limit`, and 577 files walked for one paired
     night. Each names its remainder beside the figure.
     FOUR OF THE FIVE READ AN UNREADABLE ROOT AS EMPTY OR THREW WITH NO NAMED REASON, which is the
     ∅ swallow the wiring exposes: `wearable-sync.mjs`'s recursive walk also caught an unreadable
     SUBDIRECTORY and returned the accumulator, so a partly readable tree and a whole one printed
     the same line. The walk now names the directories it could not read and the population line
     carries the count. `dual-clock-rate.mjs` already refused by name and keeps that refusal. */
  /* FOUR NAMES LEFT TOGETHER, 2026-10-28, row 2026-10-21-forty-one-corpus-enumerators-report-no-population.
     `cvhr-fold-rescore.mjs`, `o2ring-finger-validate-batch.mjs`, `seqnet-eval.mjs` and
     `corpus-census.mjs` each reach the corpus through a DIFFERENT hop, and each now snapshots that
     hop before the read and publishes the comparison after it, so the scan reads them as `reports`
     and this list must not name them. The fold rescore's unit is a NIGHT, so it takes
     `snapshotNights`; the other three take `snapshotEntries` through a named lister —
     `listRingCaptureFiles`, `listFeatureCaches` and `listCorpusFiles` — because a night rule over a
     capture tree, a feature cache or a census glob would publish a rule nobody wrote.
     THREE REMOVALS WENT UNPUBLISHED IN THE FOLD RESCORE ALONE: it never enumerated the tree at all,
     so its offer was the control file's night list; `--limit` cut that offer while the published
     figure counted survivors; and `--resume` mixed nights carried from a prior run with nights this
     one scored. The offer is now stated BEFORE the control phase, so a run that refuses to score
     still says what it was offered.
     THE CENSUS WALKED ITS TREE WITHOUT SIZING IT, which is the residue row's own failure one layer
     down: `census()` matched a glob and published the matches, so a count carried no denominator and
     the files the glob rejected were never counted. The walk now accounts for them, the manifest
     commits the figure, and the verdict's `eligible` is the walk rather than the match. That walk is
     also the ONE traversal in the file — a second pass to answer "what did you walk" would re-digest
     megabytes a file and could answer differently from the pass the rows came out of.
     THE EXITS MOVED WITH THE POPULATIONS: a tree nobody can enumerate, a cohort cache pointed at
     nothing, a run invoked with no arguments at all, and an argument that is not a directory, now
     exit 2 naming the errno where three of the four either threw an uncaught stack trace or read an
     unreadable root as an empty one. */
  /* `corpus-tier.mjs` WAS THE LAST NAME AND IT IS WIRED, 2026-11-02, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. The 2026-11-01 note held it here
     on a cost: wiring it meant "a second, synchronous walk of a 174 GB tree" written to a rule that
     could drift from its async one. BOTH HALVES WERE ANSWERABLE, and the figure was the thing
     nobody had measured.
     THE RULE CANNOT DRIFT, because there is now one of it. `entriesOf` is the traversal and
     `listTierEntries` yields its `rel` names for `snapshotEntries`, so the lister IS the walk the
     run acts on rather than a copy of it.
     THE COST IS 1.1 SECONDS, NOT 174 GB. A walk reads directory ENTRIES, never file bytes.
     Measured 2026-11-02 over `/srv/data/tepna-corpus`: 66 230 entries, one cold pass 2 870 ms, the
     snapshot pass 1 134 ms warm, 106 MiB RSS — beside a run that stats all 66 230 and sha256s every
     file it tiers. The daily timer carries one extra readdir pass.
     THE SYMLINK ARM IS LOAD-BEARING. The population unit is the ENTRY, and the lister yields
     symlinks as members, so a file this run replaces with a symlink stays the same member: the
     comparison reads the tree MOVING UNDER the run and never the run's own work. The selftest pins
     that — it tiers one file and the population still reads PASS with nothing added or removed. */
  /* THE THREE CPAP-CORPUS READERS LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `cpap-corpus.mjs`,
     `cpap-oxy-couple.mjs` and `cpap-sa2-agreement.mjs` read the SAME ResMed card from three
     angles, and each now snapshots its own enumeration before the read and publishes the
     comparison, so the scan reads them as `reports` and this list must not name them.
     EACH ONE'S UNIT IS DIFFERENT, AND THAT IS WHY THEY TAKE `snapshotEntries` RATHER THAN
     `snapshotNights`: the card's `YYYYMMDD` day folder, the `*.csv` file under `--oxy`, and the
     deduplicated `*_SA2.edf` basename. A night rule over any of the three would publish a rule
     nobody wrote, so each passes a NAMED lister and the snapshot publishes that name.
     THE OFFERED COUNT IS NOT THE SCORED COUNT, measured on the real card 2026-10-28: 192 day
     folders offered against 189 night exports, 65 `*.csv` files offered against 49 paired nights,
     and 236 SA2 files offered against 183 nights built. Each names the dropped members beside the
     figure and carries an arithmetic control (offered − scored === named).
     THE EXITS MOVED WITH THE POPULATIONS: a tree nobody can enumerate, a root that offered
     nothing, and an agreement pass that compared nothing, now exit 2 where all three exited 0. */
  /* TWO SELECTION-OVER-THE-OFFER READERS LEFT TOGETHER, 2026-11-01, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `geometry-scan.mjs` and
     `hostaxis-estimator-bakeoff.mjs` both enumerate a directory in order to TAKE ONE FILE out of it
     — the largest match per probed pattern, and the first PSL export by name — so each now snapshots
     that directory before the read and publishes the comparison after it. The scan reads both as
     `reports` and this list must not name them.
     THEIR UNIT IS A FILE, which is why both take `snapshotEntries` through a NAMED lister,
     `listNightFiles` and `listPslEcg`: a night rule over a night directory's CONTENTS, or over a
     Polar Sensor Logger export directory, would publish a rule nobody wrote.
     THE SELECTION WAS THE WHOLE DEFECT. The bakeoff scores ONE geometry and `hits.sort()[0]` said
     nothing about the rest, so a width sweep standing on one arbitrary night out of a corpus printed
     the same geometry line as one standing on the only file there. Each run now names the file it
     took, the count it was taken from, and the remainder it passed over — and `geometry-scan.mjs`'s
     three selection patterns are ONE definition, read by the probe and by the population line, so
     the figure cannot drift from the files that were read.
     BOTH PICKS NOW READ THE SNAPSHOT'S OWN MEMBERS instead of walking the directory a second time:
     two walks can offer two different sets, and a file scored must be one the published offer names.
     THE REFUSALS SPLIT IN TWO. `fs.existsSync(dir) ? … : []` read an absent root as a root holding
     no export, and `geometry-scan.mjs` met an unopenable directory as a caught ENOENT out of `pick`
     with no population published at all. Both now publish a NOT_RUN population naming the errno and
     keep the exit 2 they had (§∅ — an absent root is not a zero). */
  /* THE THREE NSRR COHORT READERS LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `nsrr-criterion-sweep.mjs`,
     `nsrr-oxydex-odi.mjs` and `nsrr-stage-validate.mjs` read ONE population from three angles —
     the EDF paired with its `-nsrr.xml` annotation — and each now snapshots that enumeration
     before the read and publishes the comparison, so the scan reads them as `reports` and this
     list must not name them. Their unit is a RECORD, so they take `snapshotEntries` with a named
     lister rather than `snapshotNights`: an NSRR stem is no date and a night rule over it would
     publish a rule nobody wrote.
     THE SWEEP CARRIES TWO POPULATIONS, because it reads the corpus through two hops: `--cache`
     walks the PSG tree and keeps what it could parse, and the sweep then walks THE CACHE. Either
     hop can lose most of the corpus while the other reports a clean pass, so each publishes its
     own offer and the cache hop's root names the tree it was built from.
     THE OFFERED COUNT IS NOT THE SCORED COUNT, measured 2026-10-28 over real SHHS records: 8
     records offered against 6 scored in `nsrr-stage-validate.mjs` and 6 paired in
     `nsrr-oxydex-odi.mjs`, with the unpaired members named in both. Each carries an arithmetic
     control (offered − scored === named).
     THE EXITS MOVED WITH THE POPULATIONS: a tree nobody can enumerate, a `--cache` build pointed
     at nothing, a sweep with no cache, and a run that scored no record now exit 2 where all of
     them exited 0.
     AND THE TWO SIBLINGS ON THE SAME MOUNT FOLLOWED, 2026-10-31, row
     2026-10-28-two-nsrr-readers-are-excluded-where-three-were-debt. `nsrr-effort-typing.mjs` and
     `nsrr-score-pool.mjs` sat in `POPULATION_EXCLUSIONS` for reading the NSRR mount while these
     three sat here as debt for reading the same two trees, and one of the two readings had to be
     wrong. The exclusions went: the effort tool is offered the ANNOTATED records and the pool is
     offered the PAIRING, each snapshotted before the read and published after it, so the scan reads
     both as `reports` and this list must not name them either. The pool's queue is now rebuilt from
     the offer's member names rather than from a second walk, and a leg pins it against the paths the
     pairing itself built. AND THE REFUSALS CHANGED SHAPE RATHER THAN COUNT: the effort tool answered an
     unenumerable annotation tree with an uncaught ENOENT, and the pool RETURNED 0 with every worker
     erroring. Both now publish a NOT_RUN population and exit 2, and the rule is one pure function a
     leg reads, so reduced coverage still annotates and exits 0. */
  /* FIVE SINGLE-ROOT NAMES LEFT TOGETHER, 2026-10-28, row
     2026-10-21-forty-one-corpus-enumerators-report-no-population. `beat-error-recovery.mjs`,
     `deep-desat-falsifier.mjs`, `ppg-autogain-e2.mjs`, `ppg-bridge-hrv-validate.mjs` and
     `stuck-run-lengths.mjs` each read ONE root a flag hands them, so each now snapshots that root
     before the read and publishes the comparison after it. The scan reads all five as `reports` and
     this list must not name them.
     THE PRIMITIVE IS THE ONE THAT MATCHES THE UNIT, not the one the slice was ordered under. Only
     `deep-desat-falsifier.mjs` is keyed on nights, and its walk admits EVERY directory, so it
     DECLARES that wider rule and `admittedNonNight` names each non-night directory it counted in —
     the default `NIGHT_RE` would have published a population narrower than the set it read. The
     other four are keyed on FILES — a `_RR.txt` one level down, a per-stream glob, a device PPG
     pattern — so they take `snapshotEntries` through a NAMED lister, because a night snapshot over a
     capture tree answers `n: 0` over a full corpus.
     `--limit`, `--top` and `--max-nights` are SELECTIONS over that offer and never rules, so each
     printed line now names how many offered members the selection left unread. `ppg-autogain-e2.mjs`
     described the offer and printed the selection's count in the same line, so a run that cut 40
     files out of 112 published 40 as everything its rule matched.
     FOUR ROOT FAILURES BECAME REFUSALS. `ppg-autogain-e2.mjs` recursed through a `catch` that reads
     an unreadable directory as an empty one, so an unreadable root scored zero files and said
     nothing; the other three threw the errno out of the walk as an uncaught stack trace. All four now
     exit 2 naming the root and the errno (§∅ — an absent root is not a zero).
     THE MULTI-ROOT AND PROBE-SAFE NAMES STAYED, under rows
     2026-10-28-the-multi-root-enumerators-need-a-census-not-a-night-snapshot and
     2026-10-26-wiring-a-population-verdict-costs-the-probe-safety-that-made-it-cheap. */
  /* FOUR NAMES LEFT TOGETHER, 2026-10-28, row 2026-10-21-forty-one-corpus-enumerators-report-no-population.
     `deep-flow-join.mjs`, `device-stability.mjs`, `pat-ppg-ppg-control.mjs` and `ppg2w-spo2-fit.mjs`
     were ONE walker written four times: `readdirSync(<root>)` filtered by the literal `YYYY-MM-DD`
     text that `NIGHT_RE` already spells. Each now takes `snapshotNights` over that root before and
     after the read and publishes the comparison, so the scan reads them as `reports` and this list
     must not name them. Their unit is a NIGHT, which is why they take `snapshotNights` where the
     four names above took `snapshotEntries`.
     TWO OF THE SIX NIGHT WALKERS STAYED. `pin-coverage.mjs` walks SEVERAL roots in one run, which is
     the census question and not this one, and `oxy-hr-bias.mjs` holds two populations at once — a
     CSV file set and a night tree — where one snapshot would publish one count over the other. Rows
     2026-10-28-the-multi-root-enumerators-need-a-census-not-a-night-snapshot and
     2026-10-28-oxy-hr-bias-holds-a-file-population-and-a-night-population-at-once. */
  /* AND `pin-coverage.mjs` LEFT THE LIST THE SAME DAY, row
     2026-10-28-the-multi-root-enumerators-need-a-census-not-a-night-snapshot. Its unit is a FILE, so
     it takes `snapshotEntries` through a named lister per root, once before the read and once after.
     Its multi-root half is NOT `dedupeRoots`: that rule's `nested-in` arm assumes a RECURSIVE
     enumeration, and this walk is one level deep, so a root nested by path can hold files the parent
     never reaches. The summation rule is stated over the FILE SET instead and the path rule is
     printed beside it as the reason two roots overlap. */
  /* AND `oxy-hr-bias.mjs` LEFT WITH IT LATER THE SAME DAY, row
     2026-10-28-oxy-hr-bias-holds-a-file-population-and-a-night-population-at-once, which closes the
     last of the six night walkers. It is the first name here to publish TWO populations: the FILE
     set a named lister takes over the uploads root for leg 1, and the NIGHT tree `snapshotNights`
     takes over `uploads/trio` for legs 3 and 2. The two sets share no member and no arithmetic
     relates them, so one object per unit is the only honest shape, and each printed headline names
     the leg it belongs to. Leg 1's own headline said `night(s)` over a count of files, which is how
     one population came to wear the other's unit where a reader looks.
     THE EXITS MOVED WITH THE POPULATIONS. A trio tree nobody can enumerate, and a leg that scored
     nothing over a root that offered something, now exit 2 where this tool exited 0 — a run that
     read one half used to carry a complete run's status. */
  /* FOUR NAMES LEFT TOGETHER, 2026-10-26, row 2026-10-21-forty-one-corpus-enumerators-report-no-population.
     `ppg-foot-consensus-e1.mjs`, `ppg-fusion-e3.mjs`, `ppi-jitter-vs-ecg.mjs` and
     `resp-cardiac-suppression-e8.mjs` were ONE walker written four times: the same recursive
     `readdirSync` collector over a `--dir` capture tree, filtered by a stream pattern. Each now
     snapshots that tree through a NAMED lister before and after the read, so the scan reads them as
     `reports` and this list must not name them. Their unit is a FILE, not a night, so they take
     `snapshotEntries` rather than `snapshotNights` — a night snapshot over a capture tree would
     manufacture a population out of directories nobody keyed by date. */
  /* `stage-lab.mjs` WAS THE HEAVIEST KEY HERE, at weight 12, and has LEFT: its twelve enumerations
     walk external PSG archives, so it reports a RECORD population through `snapshotEntries` rather
     than a night one. A night snapshot there answers `ok: true, n: 0` over a full dataset, which is
     why the weight sat unspent through four wiring units — the unit was the blocker, not the wiring
     (row 2026-10-21-forty-one-corpus-enumerators-report-no-population). */
};

const listDir = (d) => readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));

/** Classify every tool under one directory. Returns rows sorted by name. A tool it cannot read or
    classify THROWS here, because this signature has no place to name it. */
export function scanDir(dir) {
  const { rows, unreadable } = scanDirEx(dir);
  if (unreadable.length) throw new Error(`${unreadable.length} tool(s) under ${dir} could not be read: ${unreadable.map((u) => `${u.tool} (${u.why})`).join(', ')}`);
  return rows;
}

/** The same scan over a listing the caller may hand in, with each tool it could not read named
    beside the rows (Shrike report 910, F1). `entries` is one `listDir` offer, so the rows and the
    census can read the SAME set. */
export function scanDirEx(dir, { entries = listDir(dir), read = (f) => readFileSync(f, 'utf8') } = {}) {
  const rows = [];
  const unreadable = [];
  for (const f of entries
    .filter((e) => !e.dir && /\.(mjs|js)$/.test(e.name))
    .map((e) => e.name)
    .sort()) {
    let text, r;
    try {
      text = read(join(dir, f));
      r = classifyTool(text);
    } catch (e) {
      unreadable.push({ tool: `tools/${f}`, why: String((e && (e.code || e.message)) || e) });
      continue;
    }
    const runtime = r.sites.filter((x) => x.origin === 'runtime').length;
    const excluded = POPULATION_EXCLUSIONS[f] || null;
    rows.push({
      tool: `tools/${f}`,
      cls: r.cls,
      why: r.why,
      sites: r.sites.length,
      runtime,
      /* The EXCLUSION carries its reason on the row, so a narrowed population can be read back
         from the scan itself rather than taken on trust. */
      corpus: isCorpusConsumer(text) && `tools/${f}` !== SELF && !excluded,
      excluded
    });
  }
  return { rows, unreadable };
}

/* ── THE REMAINDER OF ONE WALK (Shrike report 391, medium) ─────────────────────────────────────
   `scanDir` walks ONE level and TWO extensions, and the usage line above says "every tool under
   `tools/`". The difference was unstated: 85 of 481 tracked paths, the Python tools among them.
   A population a reader cannot see is the shape this module exists to refuse, so the scan now
   publishes what it passed over, by shape. The lister is injectable, so the selftest reads a
   synthetic directory and no disk. */
export function censusDir(dir, lister = listDir, entries = lister(dir)) {
  /* A subdirectory is counted to ITS FULL DEPTH. `tools/systemd` holds a nested directory, and a
     count of one level left its files in no bucket at all (Shrike report 910, S3). */
  const deep = (d) => lister(d).reduce((n, x) => n + (x.dir ? deep(join(d, x.name)) : 1), 0);
  const classified = entries.filter((e) => !e.dir && /\.(mjs|js)$/.test(e.name));
  const otherExtension = entries.filter((e) => !e.dir && !/\.(mjs|js)$/.test(e.name)).map((e) => e.name);
  const subdirs = entries
    .filter((e) => e.dir)
    .map((e) => ({ name: e.name, files: deep(join(dir, e.name)) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const inSubdirs = subdirs.reduce((n, d) => n + d.files, 0);
  return {
    classified: classified.length,
    entries: entries.length,
    otherExtension,
    subdirs,
    passedOver: otherExtension.length + inSubdirs,
    inSubdirs
  };
}

/** One sentence for the census above. Every number carries its population. */
export function censusLine(dir, c) {
  const subs = c.subdirs.length ? c.subdirs.map((d) => `${d.name} ${d.files}`).join(', ') : 'none';
  return `${dir}/ · ${c.classified} of ${c.entries} entr${c.entries === 1 ? 'y' : 'ies'} one level deep classified · passed over ${c.passedOver}: ${c.otherExtension.length} of another extension · ${c.inSubdirs} file(s) at every depth of ${c.subdirs.length} subdirector${c.subdirs.length === 1 ? 'y' : 'ies'} (${subs})`;
}

const ARGV_SPEC = { valued: ['--class'], boolean: ['--json', '--selftest'] };

function selftest() {
  const cases = [
    ['a run-time directory with no verdict', 'const dir = process.argv[2];\nreaddirSync(dir);', 'enumerates'],
    ['a parameter is run-time too', 'function walk(root) { return readdirSync(root); }', 'enumerates'],
    ['the repo tree is not a corpus', "const ROOT = join(HERE, '..');\nreaddirSync(join(ROOT, 'tools'));", 'repo-tree'],
    ['a wired consumer reports', 'const dir = process.argv[2];\nconst b = snapshotNights(dir);\nreaddirSync(dir);\npopulationVerdict(b, a);', 'reports'],
    /* THE SECOND BUILDER, and the two ways it must NOT clear a file. */
    ['a census verdict reports too, because it names the roots the count searched', 'const dir = process.argv[2];\nreaddirSync(dir);\nconsole.log(censusVerdict(rows));', 'reports'],
    [
      'CONTROL · a census verdict called ONLY from a sample helper clears nothing',
      'const dir = process.argv[2];\nreaddirSync(dir);\nfunction verdictSample() {\n  return censusVerdict(fake);\n}\n',
      'enumerates'
    ],
    ['CONTROL · and the NAME alone, in prose, clears nothing either', 'const dir = process.argv[2];\nreaddirSync(dir);\n// censusVerdict(rows) would go here\n', 'enumerates'],
    /* THE SAMPLE FLAG'S OWN BLOCK, both directions. The first case is the shape row
       2026-10-28-the-sample-helper-blanking-is-keyed-on-four-spellings names: the fabricated call
       sits at top level under the flag, so there is no enclosing function to key a name on. The
       second is the same call on the real path, because a rung that blanked both would clear
       nothing and still pass the negative half. */
    [
      'CONTROL · a population call at top level under the sample flag clears nothing',
      "const dir = process.argv[2];\nreaddirSync(dir);\nif (process.argv.includes('--verdict-sample')) {\n  console.log(populationVerdict(fakeA, fakeB));\n}\n",
      'enumerates'
    ],
    [
      '…and the same call outside that block still reports',
      "const dir = process.argv[2];\nreaddirSync(dir);\nconsole.log(populationVerdict(a, b));\nif (process.argv.includes('--verdict-sample')) {\n  console.log('sample');\n}\n",
      'reports'
    ],
    /* THE NEGATED GUARD IS THE REAL RUN. 31 conditions in `tools/` spell `IS_MAIN &&
       !process.argv.includes('--selftest')`, and blanking one would gut a reporting tool's own
       population call — the loud direction, but wrong either way. */
    [
      'CONTROL · a NEGATED flag test guards the real run, so its block is not blanked',
      "const dir = process.argv[2];\nreaddirSync(dir);\nif (IS_MAIN && !process.argv.includes('--selftest')) {\n  console.log(populationVerdict(a, b));\n}\n",
      'reports'
    ],
    [
      'the equality shape an argv parser writes is a flag test too',
      "const dir = process.argv[2];\nreaddirSync(dir);\nfor (const a of argv) {\n  if (a === '--verdict-sample') {\n    console.log(populationVerdict(fakeA, fakeB));\n  }\n}\n",
      'enumerates'
    ],
    [
      'a brace-less flag body is one statement, and it ends at the semicolon',
      "const dir = process.argv[2];\nreaddirSync(dir);\nif (process.argv.includes('--verdict-sample')) console.log(populationVerdict(fakeA, fakeB));\nconst after = 1;\n",
      'enumerates'
    ],
    /* THE THIRD RUNG, which answers the fifth-named helper by reachability. The first case is the
       shape row 2026-10-31-the-sample-blanking-cannot-reach-a-fifth-named-helper names, and the
       four after it are the directions a rung keyed on reachability must not take: a live caller,
       an export, a call on both paths, and a chain one hop longer than the first case. */
    [
      'a population call in a fifth-named helper only the flag block calls clears nothing',
      "const dir = process.argv[2];\nreaddirSync(dir);\nfunction showOffer() {\n  return populationVerdict(fakeA, fakeB);\n}\nif (process.argv.includes('--verdict-sample')) showOffer();\n",
      'enumerates'
    ],
    [
      'CONTROL · the same helper with a caller on the real path still reports',
      'const dir = process.argv[2];\nreaddirSync(dir);\nfunction showOffer() {\n  return populationVerdict(a, b);\n}\nconsole.log(showOffer());\n',
      'reports'
    ],
    [
      'CONTROL · an EXPORTED helper is reachable by definition, whatever this file calls',
      'const dir = process.argv[2];\nreaddirSync(dir);\nexport function showOffer() {\n  return populationVerdict(a, b);\n}\n',
      'reports'
    ],
    [
      'CONTROL · a helper called from BOTH paths is live, and the sample call does not condemn it',
      "const dir = process.argv[2];\nreaddirSync(dir);\nfunction showOffer() {\n  return populationVerdict(a, b);\n}\nconsole.log(showOffer());\nif (process.argv.includes('--verdict-sample')) showOffer();\n",
      'reports'
    ],
    [
      'a CHAIN of sample-only helpers clears nothing either, because the walk runs to a fixpoint',
      "const dir = process.argv[2];\nreaddirSync(dir);\nfunction inner() {\n  return populationVerdict(f, g);\n}\nfunction showOffer() {\n  return inner();\n}\nif (process.argv.includes('--selftest')) showOffer();\n",
      'enumerates'
    ],
    ['no enumeration at all', "const p = '/srv/data/tepna-corpus';\nconsole.log(p);", 'no-enumeration'],
    ['a root named in a COMMENT does not enumerate', '// walks /srv/data/tepna-corpus nightly\nconst x = 1;', 'no-enumeration'],
    ['an unresolvable argument abstains, it does not clear', 'readdirSync(someGlobal);', 'undecidable'],
    /* THE FOUR RULES THIS UNIT ADDED, each with the shape that defeated the old one. */
    [
      'a flag whose DEFAULT is a repo path is still a flag read',
      "const argv = process.argv.slice(2);\nconst arg = (k, d) => {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst DIR = arg('--dir', join(ROOT, 'uploads', 'trio'));\nreaddirSync(DIR);",
      'enumerates'
    ],
    ['a variable NAMED ROOT is resolved, never assumed', 'const ROOT = positionalArgs(argv, SPEC).find(existsSync);\nreaddirSync(ROOT);', 'enumerates'],
    ['ONE abstention blocks a repo clearance for the whole file', "const ROOT = join(HERE, '..');\nreaddirSync(join(ROOT, 'tools'));\nreaddirSync(mystery);", 'undecidable'],
    ['the helper hop is followed through one binding', "const argv = process.argv.slice(2);\nconst flag = (k) => argv.indexOf(k);\nconst d = flag('--dir');\nreaddirSync(d);", 'enumerates'],
    [
      'a ternary is decided on its arms, hazard first',
      "const argv = process.argv.slice(2);\nconst arg = (k, d) => {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst DIR = arg('--dir', null);\nconst base = DIR.startsWith('/') ? DIR : join(ROOT, DIR);\nreaddirSync(base);",
      'enumerates'
    ],
    /* THE RUNG THIS UNIT ADDED, in the two spellings the corpus wears in a join. */
    ['a repo-rooted path under a corpus directory is not a clearance', "const ROOT = join(HERE, '..');\nreaddirSync(path.join(ROOT, 'uploads/trio'));", 'repo-corpus'],
    ['the resolver of the folds is a corpus path without a literal', "const ROOT = join(HERE, '..');\nreaddirSync(trioFoldDir(ROOT));", 'repo-corpus'],
    ['one segment per literal reads the same', "const ROOT = join(HERE, '..');\nreaddirSync(join(ROOT, 'uploads', 'trio'));", 'repo-corpus'],
    ['a run-time read still outranks the corpus rung', "const DIR = process.argv[2];\nreaddirSync(join(DIR, 'uploads'));", 'enumerates'],
    ['and so does an abstention', "readdirSync(join(ROOT, 'uploads/trio'));\nreaddirSync(mystery);", 'undecidable'],
    /* THE GAP PINNED HERE IS CLOSED, AND THIS LEG NOW ASSERTS THE RIGHT ANSWER. It read `repo-tree`
       until 2026-10-21: the callee is declared in a shared module, so the local-helper branch could
       not see it, and the dashed literal that gives the run away is blank on the masked text. The
       leg keeps the path it was moved to — a directory no corpus vocabulary matches — so a flag read
       is still the only thing it can be measuring. Row
       2026-10-21-an-imported-flag-helper-beside-a-repo-join-still-clears. */
    ['an imported flag helper beside a repo join is a run-time read', "const DIR = opt('--dir', join(ROOT, 'docs'));\nreaddirSync(DIR);", 'enumerates'],
    /* THE SECOND SPELLING, AND IT REACHES THE RUNG BY A DIFFERENT ROUTE. Here the call IS the
       enumeration argument, so the raw slice comes from the site; above it comes from the
       declaration in force. Both had to be measured, because the two routes carry the raw text
       through different code. */
    ['the same helper called inside the walk reads the same', "readdirSync(opt('--dir', join(ROOT, 'docs')));", 'enumerates'],
    /* THE NEGATIVE HALF, in the two shapes that would make the rung clear everything. A call with
       no dashed literal anywhere is not a flag read, and a dashed STRING is not a flag: a date
       literal wears the dash and reads the repo. */
    ['a helper with no dashed literal stays a repo walk', "const DIR = opt(cfg, join(ROOT, 'docs'));\nreaddirSync(DIR);", 'repo-tree'],
    ['a dash inside a date literal is not a flag', "const DIR = opt('2026-10-21', join(ROOT, 'docs'));\nreaddirSync(DIR);", 'repo-tree'],
    /* THE LADDER THIS UNIT FIXED: the name heuristic used to run BEFORE the parts recursion, so an
       expression whose CALLEE carries a dot never reached its own arguments. `path.resolve(ROOT,
       arg('--trio', 'uploads/trio'))` is the trio family's spelling — four tools write that exact
       line — and `REPO_DERIVED` matched the word `ROOT` and cleared it, although `arg` is the
       file's own argv helper and every run is free to pass `--trio`. The flag rung above cannot
       reach it: its call regex needs a bare `name(`, which `path.resolve(` is not. Measured
       2026-10-21, both engines over the 287 files in `tools/`: NINE tools move, two across classes.
       Row 2026-10-21-the-repo-name-heuristic-decides-before-the-parts-recursion. */
    [
      'a dotted callee is decided on its parts, not on a word in them',
      "const argv = process.argv.slice(2);\nconst arg = (k, d) => {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst TRIO = path.resolve(ROOT, arg('--trio', 'uploads/trio'));\nreaddirSync(TRIO);",
      'enumerates'
    ],
    /* THE SAME DEFECT ONE LEVEL DEEPER, and it is the other half of the nine. A PARAMETER inside
       the join is supplied by whoever calls, and `mutate-recover.mjs` exports `recoverStale(ROOT)`
       and walks `join(ROOT, '..')` — the parameter wearing the repo's own conventional name. The
       bare form (`readdirSync(param)`) already read run-time; only the wrapped form was cleared. */
    ['a parameter inside a join is supplied by the caller', "const ROOT = join(HERE, '..');\nfunction scan(sub) {\n  return readdirSync(join(ROOT, sub));\n}", 'enumerates'],
    /* THE NEGATIVE HALF, in the two shapes that would make the move clear or condemn everything. A
       dotted call whose parts decide nothing run-time stays a repo walk, and the heuristic still
       fires from its new position at the bottom of the ladder — `process.cwd()` has no parts to
       decide, and it is the whole reason the rule exists. */
    ['a dotted callee with no run-time part stays a repo walk', "const DIR = path.resolve(ROOT, 'docs');\nreaddirSync(DIR);", 'repo-tree'],
    ['the name heuristic still decides what nothing else can', 'readdirSync(process.cwd());', 'repo-tree'],
    /* THE GAP THIS LEG PINNED IS CLOSED, AND THE THREE SPELLINGS OF ONE HELPER NOW AGREE. The
       `function` pattern in `functionSpans` takes its name as OPTIONAL, so a declarator form
       produced a span with a null name and `localFunctions` dropped it — the name was lost there
       and not in the rung that reads the map. A fourth pattern registers the declarator, and these
       three legs are the same helper written as a declaration, an arrow and an expression: all
       three must read `enumerates`, because the flag-supplied path is what the call resolves to.
       Row 2026-10-21-a-helper-declared-as-a-function-expression-is-invisible-to-the-local-rung. */
    [
      'a helper declared as a function expression is seen as local',
      "const argv = process.argv.slice(2);\nconst arg = function (k, d) {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst TRIO = path.resolve(ROOT, arg('--trio', 'uploads/trio'));\nreaddirSync(TRIO);",
      'enumerates'
    ],
    [
      '…a NAMED function expression too, whose inner name binds as well',
      "const argv = process.argv.slice(2);\nconst arg = function pick(k, d) {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst TRIO = path.resolve(ROOT, arg('--trio', 'uploads/trio'));\nreaddirSync(TRIO);",
      'enumerates'
    ],
    [
      '…and an async one, where the keyword sits between the `=` and the `function`',
      "const argv = process.argv.slice(2);\nconst arg = async function (k, d) {\n  const i = argv.indexOf(k);\n  return i >= 0 ? argv[i + 1] : d;\n};\nconst TRIO = path.resolve(ROOT, arg('--trio', 'uploads/trio'));\nreaddirSync(TRIO);",
      'enumerates'
    ],
    /* THE GAP THAT WAS PINNED HERE IS CLOSED, AND THE LEG NOW ASSERTS THE RIGHT ANSWER. The corpus
       axis resolves the argument through the declaration in force and reads that initialiser's RAW
       text, so the path one line earlier is evidence. Measured 2026-10-21 over the 291 files in
       `tools/`, base engine against patched: SEVEN tools enter the corpus population and NOT ONE
       class changes — the earlier probe read zero because it tested the MASKED initialiser, where
       every path literal is blank. Row 2026-10-21-the-corpus-axis-reads-the-site-only. */
    ['a corpus path bound to a variable is a corpus read', "const ROOT = join(HERE, '..');\nconst dir = join(ROOT, 'uploads', 'trio');\nreaddirSync(dir);", 'repo-corpus'],
    /* THE NEGATIVE HALF, because a hop that answers `repo-corpus` for every binding would pass the
       leg above while destroying the distinction. A repo path bound the same way stays a clearance. */
    ['a repo path bound to a variable is still a repo walk', "const ROOT = join(HERE, '..');\nconst dir = join(ROOT, 'tools');\nreaddirSync(dir);", 'repo-tree'],
    /* AND THE SCOPE HALF: the binding in force at the call decides, not the first in the file. */
    [
      'the nearest preceding binding decides, not the first in the file',
      "const ROOT = join(HERE, '..');\nconst dir = join(ROOT, 'uploads', 'trio');\nfunction later() {\n  const dir = join(ROOT, 'tools');\n  return readdirSync(dir);\n}",
      'repo-tree'
    ]
  ];
  let bad = 0;
  for (const [name, src, want] of cases) {
    const got = classifyTool(src).cls;
    const ok = got === want;
    if (!ok) bad++;
    console.log(`  ${ok ? '✓' : '✗'} ${name} → ${got}${ok ? '' : ` (wanted ${want})`}`);
  }
  /* THE REGISTRY, ASSERTED DIRECTLY, because the classification legs above cannot discriminate
     here: an unknown callee already reads run-time-supplied, so `const a = helper(1)` reads
     `enumerates` on either side of this change and says nothing about what was registered. The
     risk the row named is exactly that — a declarator the file assigns a NON-function must stay
     out of the map, or the rung follows argv into a body that does not exist. */
  const reg = localFunctions(
    'const a = helper(1);\nconst b = function (x) {\n  return x;\n};\nconst c = function inner(x) {\n  return x;\n};\nconst d = async function (x) {\n  return x;\n};\nconst e = (x) => x;\nfunction f(x) {\n  return x;\n}\n'
  );
  const wanted = ['b', 'c', 'd', 'e', 'f'];
  const regOk = wanted.every((n) => reg.has(n)) && !reg.has('a') && reg.has('inner');
  if (!regOk) bad++;
  console.log(`  ${regOk ? '✓' : '✗'} the local registry holds every function form and no plain call (${wanted.filter((n) => reg.has(n)).join(' ')}${reg.has('a') ? ' + a' : ''})`);

  /* THE CONTROL THE NAIVE PREDICATE FAILS. It names no corpus root and it is the one wired
     consumer, so a scan that does not read it as `reports` is measuring the wrong thing. */
  const ctl = classifyTool(readFileSync(join(HERE, 'tch-firmware-reference.mjs'), 'utf8'));
  const ctlOk = ctl.cls === 'reports';
  if (!ctlOk) bad++;
  console.log(`  ${ctlOk ? '✓' : '✗'} CONTROL tools/tch-firmware-reference.mjs → ${ctl.cls} (names no corpus root)`);
  const every = TOOL_CLASSES.every((c) => typeof c === 'string');
  if (!every) bad++;
  console.log(`  ${every ? '✓' : '✗'} the class vocabulary is ${TOOL_CLASSES.length} closed names`);
  /* THE TWO NARROWING SETS CARRY A REASON EACH, or the narrowing is unauditable. */
  const reasoned = [POPULATION_EXCLUSIONS, UNDECIDED_CORPUS].every((set) => Object.values(set).every((r) => typeof r === 'string' && r.length > 20));
  if (!reasoned) bad++;
  console.log(`  ${reasoned ? '✓' : '✗'} every exclusion (${Object.keys(POPULATION_EXCLUSIONS).length}) and abstention (${Object.keys(UNDECIDED_CORPUS).length}) names a reason`);
  /* AND THE ABSTENTION SET IS MEASURED, not declared: a sixth abstaining corpus consumer reds
     here, and a listed one the tracer has learned to decide reds too. */
  const scanned = scanDir(HERE).filter((r) => r.corpus && r.cls === 'undecidable');
  const listed = Object.keys(UNDECIDED_CORPUS).sort().join(' ');
  const measured = scanned
    .map((r) => r.tool.replace('tools/', ''))
    .sort()
    .join(' ');
  const same = listed === measured;
  if (!same) bad++;
  console.log(`  ${same ? '✓' : '✗'} the abstaining corpus consumers are the ${scanned.length} named${same ? '' : ` (measured: ${measured})`}`);
  /* THE CORPUS RULE, TESTED BOTH WAYS AND INDEPENDENTLY OF ANY TOOL'S STATE. The leg above goes
     quiet the day `rho-overlap-power.mjs` is wired; this one asks whether the instrument can still
     tell the two apart, which is the question a repair must not erase. The third case is the one a
     text rule gets wrong: an identifier is not a path. */
  const shapes = corpusShapedPath("join(ROOT, 'uploads/trio')") && !corpusShapedPath("join(ROOT, 'tools')") && !corpusShapedPath('uploadsDir') && corpusShapedPath('"captures/box"');
  if (!shapes) bad++;
  console.log(`  ${shapes ? '✓' : '✗'} the corpus-segment rule separates uploads/ and captures/ from tools/ and from an identifier`);
  /* THE SPANS PARTITION THE LIST, which is what lets one pair of offsets index both texts. Stated
     as a reconstruction rather than a second splitter: a reference implementation beside the real
     one is two things to keep in step. */
  const sample = "a, join(b, 'c, d'), { e: 1 }";
  const parts = splitTopRanges(sample).map(([x, y]) => sample.slice(x, y));
  const partition = parts.join(',') === sample && parts.length === 3;
  if (!partition) bad++;
  console.log(`  ${partition ? '✓' : '✗'} the argument spans partition the list exactly (${parts.length} span(s), reconstructed)`);
  /* THE FLAG RUNG KEEPS THE GEOMETRY. Every other rung reports a position, and the blanking is the
     only step that rewrites the text the positions index. Measured over all 301 tools in `tools/`:
     length and line count moved in none. */
  const flagSrc = "const dir = process.argv[2];\nreaddirSync(dir);\nif (process.argv.includes('--verdict-sample')) {\n  console.log(populationVerdict(a, b));\n}\nconst after = 1;\n";
  const flagMasked = maskNonCode(flagSrc);
  const flagBlanked = blankFlagSampleBlocks(flagMasked, flagSrc);
  const geometry =
    flagBlanked.length === flagMasked.length &&
    flagBlanked.split('\n').length === flagMasked.split('\n').length &&
    !/populationVerdict/.test(flagBlanked) &&
    /readdirSync/.test(flagBlanked) &&
    /const after/.test(flagBlanked);
  if (!geometry) bad++;
  console.log(`  ${geometry ? '✓' : '✗'} the flag-block blanking removes the body and keeps every offset and line around it`);
  /* AND IT REFUSES A PAIR THAT CANNOT ALIGN rather than blanking a span computed from the wrong
     text. The flag literal lives in raw source and the span in the masked copy, so the two texts
     are one instrument. */
  let refused = false;
  try {
    sampleFlagSpans(flagMasked, flagSrc.slice(1));
  } catch {
    refused = true;
  }
  if (!refused) bad++;
  console.log(`  ${refused ? '✓' : '✗'} a masked/raw pair of different lengths is refused, not blanked`);
  /* ── THE CENSUS OF A WALK (report 391) ───────────────────────────────────────────────────────
     A synthetic directory, so the legs read the arithmetic and no disk. The listing holds two
     classified files, two of another extension, and one subdirectory of three files. */
  const fakeTree = {
    '/t': [
      { name: 'a.mjs', dir: false },
      { name: 'b.js', dir: false },
      { name: 'c.py', dir: false },
      { name: 'README.md', dir: false },
      { name: 'sub', dir: true }
    ],
    '/t/sub': [
      { name: 'x.mjs', dir: false },
      { name: 'y.py', dir: false },
      { name: 'z.txt', dir: false },
      { name: 'deep', dir: true }
    ],
    '/t/sub/deep': [{ name: 'w.conf', dir: false }]
  };
  const fakeLister = (d) => fakeTree[d] || [];
  const c = censusDir('/t', fakeLister);
  const counted = c.classified === 2 && c.entries === 5 && c.passedOver === 6 && c.inSubdirs === 4 && c.otherExtension.length === 2;
  if (!counted) bad++;
  console.log(`  ${counted ? '✓' : '✗'} the census counts the classified files and the remainder (${c.classified} classified, ${c.passedOver} passed over of ${c.entries} entries)`);
  /* ONE OFFER, TWO READERS, AND A TOOL THAT CANNOT BE READ (Shrike report 910). The scan and the
     census take the same listing, so the scored rows plus the unreadable names are exactly the
     classified population. A file that will not open is named and the rest are still scored. */
  const offer = fakeLister('/t');
  const ex = scanDirEx('/t', {
    entries: offer,
    read: (f) => {
      if (f.endsWith('a.mjs')) throw Object.assign(new Error('no'), { code: 'EACCES' });
      return 'const x = 1;';
    }
  });
  const oneOffer = ex.rows.length + ex.unreadable.length === censusDir('/t', fakeLister, offer).classified && ex.rows.length === 1;
  if (!oneOffer) bad++;
  console.log(`  ${oneOffer ? '✓' : '✗'} the rows and the census read one listing (${ex.rows.length} scored + ${ex.unreadable.length} unreadable)`);
  const namedBad = ex.unreadable.length === 1 && ex.unreadable[0].tool === 'tools/a.mjs' && ex.unreadable[0].why === 'EACCES';
  if (!namedBad) bad++;
  console.log(`  ${namedBad ? '✓' : '✗'} a tool the scan cannot open is named with its reason, and the scan goes on`);
  /* THE SENTENCE NAMES THE SUBDIRECTORIES, because a remainder a reader cannot locate is a number
     with no population behind it. */
  const line = censusLine('t', c);
  const named = /sub 4/.test(line) && /passed over 6/.test(line) && /2 of 5 entries/.test(line);
  if (!named) bad++;
  console.log(`  ${named ? '✓' : '✗'} the census line names the subdirectory and both populations — ${line}`);
  /* A MEASURED ZERO IS NOT AN ABSENCE: an empty directory passed over nothing, and the line says so. */
  const empty = censusDir('/none', fakeLister);
  const zeroed = empty.entries === 0 && empty.classified === 0 && empty.passedOver === 0 && /passed over 0:/.test(censusLine('none', empty));
  if (!zeroed) bad++;
  console.log(`  ${zeroed ? '✓' : '✗'} an empty directory reports a measured zero, never an absence`);
  /* THE SIX CLASS NAMES ARE THE GUARD'S SET. The CLI refuses a value outside it with exit 2, and
     this leg holds the set the refusal reads. */
  const classes = TOOL_CLASSES.length === 6 && TOOL_CLASSES.every((n) => typeof n === 'string' && n.length > 0) && new Set(TOOL_CLASSES).size === 6;
  if (!classes) bad++;
  console.log(`  ${classes ? '✓' : '✗'} the six class names the --class guard reads are distinct — ${TOOL_CLASSES.join(', ')}`);
  /* The count is the point: `tools/selftest-all.mjs` reads PASS either way, and a suite quietly
     shrinking from nine legs to three is visible only in this number. */
  const total = cases.length + 14;
  console.log(bad === 0 ? `all ${total} selftests passed` : `corpus-reads selftest: FAIL (${bad} of ${total})`);
  return bad === 0 ? 0 : 1;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'tools/corpus-reads.mjs' });
  if (argv.includes('--selftest')) process.exit(selftest());
  const only = argv.includes('--class') ? argv[argv.indexOf('--class') + 1] : null;
  /* AN UNKNOWN CLASS NAME PRINTED NO ROW AND EXITED 0 — an empty answer that examined every tool
     and matched none of them reads exactly like a clean population (report 391). */
  if (only !== null && !TOOL_CLASSES.includes(only)) {
    console.error(`✗ unknown --class ${JSON.stringify(only)} — the six classes are: ${TOOL_CLASSES.join(', ')}`);
    process.exit(2);
  }
  /* ONE WALK FEEDS THE ROWS AND THE COUNTS. Two walks of one directory can offer two sets, and a
     scored file must be one the published offer names — the rule this module holds other walkers
     to (report 391). */
  const offer = listDir(HERE);
  const { rows: all, unreadable } = scanDirEx(HERE, { entries: offer });
  const rows = only ? all.filter((r) => r.cls === only) : all;
  const by = {};
  for (const r of all) by[r.cls] = (by[r.cls] || 0) + 1; // absence-ok: a tally seeded at zero for a class not yet counted, never a measured value
  const census = censusDir(HERE, listDir, offer);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ dir: 'tools', classes: by, census, unreadable, selected: rows.length, rows }, null, 2));
  } else {
    for (const r of rows) console.log(`${r.cls.padEnd(15)} ${r.tool}${r.why ? `  — ${r.why}` : ''}`);
    console.log(`\n${TOOL_CLASSES.map((c) => `${c} ${by[c] || 0}`).join(' · ')} · ${all.length} classified${only ? ` · ${rows.length} shown for --class ${only}` : ''}`); // absence-ok: a class the one walk counted zero times IS a measured zero, and every class name sits in the population above
    console.log(censusLine('tools', census));
  }
  /* A tool the scan could not read has no class, so the run did not examine the whole offer. */
  if (unreadable.length) {
    console.error(`✗ ${unreadable.length} of ${census.classified} tool(s) could not be read and have no class: ${unreadable.map((u) => `${u.tool} (${u.why})`).join(', ')}`);
    process.exitCode = 2;
  }
}
