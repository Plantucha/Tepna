#!/usr/bin/env node
/*
 * brief-header-claims.mjs — the brief-header count-claim ratchet.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * A TRIAGE STAMP IS EVIDENCE-SHAPED, AND NOTHING CHECKED THAT ITS NUMBERS WERE READ. Residue row
 * `2026-09-07-drain-stamp-asserted-a-count-it-never-read`: a 2026-09-02 stamp on
 * MUTATION-COVERAGE-SELECTION asserted four nodes sit at ZERO equivalence-ledger entries and sized the
 * remainder from that. They carried 26 / 48 / 71 / 100. The stamp was not stale — it was wrong when
 * written, because the count was recalled rather than re-read, and the next session spent it as
 * measured and queued a sweep that would have regenerated 245 committed entries.
 *
 * Row `2026-09-23-sourced-claim-already-answers-the-stamp-problem` sized the fix and deliberately did
 * not build it: `tests/dex-tests.js` §8d¹ already RESOLVES `CLAIM <name> = <value> FROM <path>#<ptr>`
 * anywhere in `briefs/`, which beats naming a query because it re-reads the number instead of trusting
 * a citation. The missing half is the REQUIREMENT. This gate is that half, and nothing more: it never
 * resolves a pointer, so the repository keeps ONE resolver.
 *
 *   node tools/brief-header-claims.mjs                  # check
 *   node tools/brief-header-claims.mjs --base origin/main  # …and refuse baseline GROWTH
 *   node tools/brief-header-claims.mjs --json           # one tepna.verdict/1
 *   node tools/brief-header-claims.mjs --write-baseline # freeze today's population
 *   node tools/brief-header-claims.mjs --selftest
 *   node tools/brief-header-claims.mjs --measure        # partition the grandfathered debt (exit 0)
 *
 * ⚠️ WHY A RATCHET AND NOT A MANDATE. Measured 2026-10-17 over 563 briefs: 199 headers carry a
 * count-shaped assertion, 933 tuples. The extraction is NOT precise enough to mandate — in a 25-tuple
 * spread sample, `9 emit`, `11 name`, `0 run` and `17 now` are a number before a VERB, and no word-class
 * list separates them because `run` is a noun in this repo and a verb in that sentence. The 09-23 row's
 * "~1 false positive in 20" did not reproduce; the honest figure is nearer 1 in 6.
 *   That is §8d¹'s own measured conclusion a second time: a prose scanner's precision comes from a
 * rigid CONVENTION, not from the checking, so the marker must CREATE the convention. Hence: today's
 * tuples are FROZEN into a baseline (a false positive there costs nothing — it is a string in a JSON),
 * and a red fires only when a header GAINS a count that is neither baselined nor sourced. The baseline
 * may only SHRINK, which `--base` enforces against the ref, so appending to it is not an escape.
 *
 * ⚠️ WHAT THIS GATE DOES NOT CLAIM. A baselined count is not verified — it is GRANDFATHERED. The
 * population it reports is the debt, and the only legal way to retire a row is to source the number.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). `--write-baseline` rewrites
 * `tools/brief-header-claim-baseline.json`, a TRACKED ratchet that `verify:brief-header-claims` judges
 * against `--base`. A run launched from another worktree would freeze the baseline in a tree no PR of
 * this unit carries, so the fix is lost and the gate reds where nobody is editing. It resolves the write
 * tree through `writeRootOrDie` at the write site. Every other mode writes nothing and keeps its reach.
 *
 * THE JUDGE READING (§6 of the same brief). The gate reads `briefs/` and the baseline of the tree it
 * resolves, and it reads the same baseline at `--base`. A run launched from another worktree judged
 * the briefs of this checkout and reported PASS for that one. The CLI run now refuses with exit 2.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { escapeRe } from './regex-escape-core.mjs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { mergeBaseOf, withMadeUpHistory } from './merge-base.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
export const BASELINE_PATH = 'tools/brief-header-claim-baseline.json';

/* FIXED GRAMMARS, EXCLUDED BY CONSTRUCTION RATHER THAN BY PRECISION. Each is a shape whose digits are
   never a count of the following word: a date, a PR number, a section number, a bare year, a clock
   time, a magnitude carrying its unit, a version or decimal, a sha. The 09-23 row's two naive
   extractions read 541 and 253 of 526 headers because these were still in the population — the
   spread is the measurement of leaving them in. ORDER MATTERS: the longest shape goes first, or a
   full date is eaten as a partial one and leaves a stray day behind. */
export const FIXED_GRAMMARS = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{4}-\d{2}\b/g,
  /* A bare month-day (`the 09-25 triage`): a real month 01-12 and day 01-31, both zero-padded, so a
     range such as `13-20 nights` still reads as a count. A range inside that grammar (`10-12 nights`)
     is masked too; that is the cost of the mask (residue 2026-10-18-a-date-fragment…). */
  /\b(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  /#\d+/g,
  /§\s?\d+(?:\.\d+)*[a-z]?/g,
  /\b(?:19|20)\d{2}\b/g,
  /\bv?\d+\.\d+(?:\.\d+)?\b/g,
  /\b\d[\d\s,]*\s*(?:ms|s|h|min|hours?|days?|ppm|%|kB|MB|GB|bpm|Hz|px|USD)\b/gi,
  /\b[0-9a-f]{7,40}\b/g
];

/* A COUNT IS AN INTEGER BEFORE A NOUN. A number before any of these is a number before a verb, a
   conjunction or a preposition — not a count of it. This list kills the sampled false positives it
   can; the ones it cannot are why the baseline exists. */
export const TAIL_STOP = new Set(
  (
    'are is was were be been being and or of in on at to by for with from as than then but not no nor so' +
    ' does do did done would will can could should may might must that which where when who whose whom' +
    ' into over under above below either both each per via plus minus already still never always only' +
    ' now here there emit emits name names run runs give gives read reads say says show shows left' +
    ' remain remains remaining more less fewer other others same such its their this these those'
  ).split(/\s+/)
);

const COUNT = /\b(\d{1,6}|zero)\s+([A-Za-z][A-Za-z-]+)/g;
/* The marker §8d¹ resolves. This gate reads only the VALUE a header sourced — resolution stays there,
   single-sourced, so a pointer is never checked twice by two drifting implementations. */
const CLAIM_FROM = /CLAIM\s+[A-Za-z][A-Za-z0-9_]*\s*=\s*(-?\d+(?:\.\d+)?)\s+FROM\s+[^\s#`]+#[A-Za-z0-9_./-]+/g;

/** The `**Status:**` line of a brief, or null when it has none. */
export function statusHeader(text) {
  const m = String(text || '').match(/^[ \t]*\*\*Status:\*\*.*$/m);
  return m ? m[0] : null;
}

/** The integer values a header SOURCED, so a count may be checked against them. */
export function sourcedValues(header) {
  return [...String(header || '').matchAll(CLAIM_FROM)].map((m) => Number(m[1]));
}

/** The count-shaped assertions in a header, after the fixed grammars and the tail stops. */
/* THE MASKING STEP, FACTORED OUT so a measurement reads exactly what the extractor reads. A
   partition built on the RAW header mislocates a tuple whose number and noun the mask JOINED: the
   `§6` in `the 14 §6 claims` becomes a space, so `14 claims` exists only after masking. */
export function maskFixed(header) {
  let h = String(header || '');
  for (const re of FIXED_GRAMMARS) h = h.replace(re, ' ');
  return h;
}

export function countClaims(header) {
  const h = maskFixed(header);
  const out = [];
  for (const m of h.matchAll(COUNT)) {
    if (TAIL_STOP.has(m[2].toLowerCase())) continue;
    /* `noun` and `lead` are read by `partitionTuple` only. Both are positions in the MASKED text, so
       a consumer that wants the author's own characters must go back to the raw header. */
    out.push({
      tuple: `${m[1]} ${m[2]}`,
      value: m[1].toLowerCase() === 'zero' ? 0 : Number(m[1]),
      noun: m[2],
      lead: h.slice(Math.max(0, m.index - 2), m.index)
    });
  }
  return out;
}

/**
 * PURE CORE. `briefs` is [{ file, text }]; `baseline` is { <file>: [tuple, …] }. No fs, so the
 * selftest plants a header without touching the repository.
 */
export function classify(briefs, baseline) {
  const rows = [];
  let headersWithClaims = 0;
  for (const { file, text } of briefs) {
    const header = statusHeader(text);
    if (header == null) {
      /* A brief with no header is `docs-ledger`'s business, not this gate's — it is NOT a silent pass
         here either, because a stamp that does not exist cannot assert a count. */
      rows.push({ file, tuple: null, status: 'no-header' });
      continue;
    }
    const claims = countClaims(header);
    if (claims.length) headersWithClaims += 1;
    /* 🔴 ONE CLAIM SOURCES ONE COUNT (Shrike 492.2). The test was `srcd.includes(value)`, so a header
       that sourced `26` once marked every other count of 26 as sourced, whatever it counted. Each
       CLAIM value is now spent on the first count that matches it, and a second count of the same
       number needs its own CLAIM or a baseline entry. */
    const srcd = sourcedValues(header);
    const base = new Set(baseline[file] || []);
    for (const c of claims) {
      const at = srcd.indexOf(c.value);
      if (at !== -1) {
        srcd.splice(at, 1);
        rows.push({ file, tuple: c.tuple, status: 'sourced' });
      } else if (base.has(c.tuple)) rows.push({ file, tuple: c.tuple, status: 'baselined' });
      else rows.push({ file, tuple: c.tuple, status: 'unsourced-new-claim' });
    }
  }
  const violations = rows.filter((r) => r.status === 'unsourced-new-claim');
  /* RETIRED entries are REPORTED, never a violation: a stamp reworded or sourced is the direction this
     ratchet exists to buy, and a gate that reds on progress gets switched off. */
  const live = new Set(rows.filter((r) => r.tuple).map((r) => `${r.file}\u0000${r.tuple}`));
  const retired = [];
  for (const [file, tuples] of Object.entries(baseline)) {
    for (const t of tuples) if (!live.has(`${file}\u0000${t}`)) retired.push({ file, tuple: t });
  }
  return { rows, violations, retired, headersWithClaims, baselineSize: Object.values(baseline).reduce((a, v) => a + v.length, 0) };
}

/** Tuples the baseline GAINED against its own earlier copy. A ratchet may only shrink. */
export function baselineGrowth(before, after) {
  const added = [];
  for (const [file, tuples] of Object.entries(after || {})) {
    const was = new Set((before || {})[file] || []);
    for (const t of tuples) if (!was.has(t)) added.push({ file, tuple: t });
  }
  return added;
}

/* A NOUN THAT NAMES NO THING. `TAIL_STOP` drops the word after a number when that word is a verb or
   a function word, and these five slipped past it — measured as the WHOLE closed class of the frozen
   baseline (9 of 747 tuples). They are NOT added to `TAIL_STOP`: correcting the extractor RE-KEYS a
   grandfathered tuple, `baselineGrowth` refuses the append that re-keying needs, and the measurement
   below is what prices that unit. */
export const NON_NOUNS = new Set(['across', 'while', 'because', 'vs', 'the']);

/** The residual class `count` is a real count assertion; the other four name no countable thing. */
export const PARTITION_CLASSES = ['count', 'group-fragment', 'dash-bound', 'mask-joined', 'closed-noun'];

/**
 * WHICH OF THE FIVE SHAPES a located tuple is, by four rules stated before the measurement, each
 * decidable from the raw header and the masked match. PURE.
 *
 * ORDER IS LOAD-BEARING. `mask-joined` is tested first, because a tuple the mask invented has no
 * position in the author's text for the other three rules to read.
 */
export function partitionTuple(raw, c) {
  const n = String(c.tuple).split(' ')[0];
  const noun = String(c.noun || String(c.tuple).split(' ')[1] || '');
  /* The metacharacter class has ONE home (`tools/regex-escape-core.mjs`), and a gate reds a copy. */
  const literal = new RegExp(`(^|[^0-9])${n}\\s+${escapeRe(noun)}`);
  if (!literal.test(String(raw || ''))) return 'mask-joined';
  const lead = String(c.lead || '');
  if (/\d,$/.test(lead)) return 'group-fragment';
  if (/[-\u2013\u2014]$/.test(lead)) return 'dash-bound';
  if (NON_NOUNS.has(noun.toLowerCase())) return 'closed-noun';
  return 'count';
}

/**
 * PARTITION THE GRANDFATHERED DEBT. Population is the BASELINE, never the headers: a count the
 * baseline does not hold is `classify`'s business. `located + unlocated === baselineTuples` closes
 * the arithmetic, and `unlocated` is the discharged set — a stamp reworded or sourced since the
 * freeze. PURE, same `briefs` shape as `classify`.
 */
export function partition(briefs, baseline) {
  const classes = Object.fromEntries(PARTITION_CLASSES.map((k) => [k, 0]));
  const examples = Object.fromEntries(PARTITION_CLASSES.map((k) => [k, []]));
  const byKey = new Map();
  let mixed = 0;
  for (const { file, text } of briefs) {
    const header = statusHeader(text);
    if (header == null) continue;
    const base = new Set((baseline || {})[file] || []);
    for (const c of countClaims(header)) {
      if (!base.has(c.tuple)) continue;
      const k = partitionTuple(header, c);
      const key = `${file}\u0000${c.tuple}`;
      /* ONE TUPLE, SEVERAL OCCURRENCES. The baseline deduplicates per file, so the partition must
         too — and a tuple whose occurrences disagree is counted once and REPORTED, never averaged. */
      if (byKey.has(key)) {
        if (byKey.get(key) !== k) mixed += 1;
        continue;
      }
      byKey.set(key, k);
      classes[k] += 1;
      if (examples[k].length < 6) examples[k].push({ file, tuple: c.tuple });
    }
  }
  const baselineTuples = Object.values(baseline || {}).reduce((a, v) => a + v.length, 0);
  const artifacts = PARTITION_CLASSES.filter((k) => k !== 'count').reduce((a, k) => a + classes[k], 0);
  return { classes, examples, located: byKey.size, unlocated: baselineTuples - byKey.size, baselineTuples, artifacts, mixed };
}

/* THE MEASUREMENT'S OWN STATUS. An empty baseline is the goal state, and `PASS` over `checked: 0` is
   invalid under the contract, so it reports NOT_APPLICABLE: it examined the population and the
   criterion no longer binds. */
export function measureStatus(p) {
  if (!p || p.baselineTuples === 0) return 'NOT_APPLICABLE';
  return p.located === 0 ? 'NOT_APPLICABLE' : 'SHORTFALL';
}

function readBriefs() {
  const dir = join(ROOT, 'briefs');
  if (!existsSync(dir)) return null;
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ file: `briefs/${f}`, text: readFileSync(join(dir, f), 'utf8') }));
}

function readBaseline() {
  try {
    const j = JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'));
    return j.headers || {};
  } catch {
    return null;
  }
}

/**
 * The tuples appended to the baseline since HEAD left `ref`, or `null` when git names no merge base. The old
 * side is the MERGE BASE: at the tip, a tuple the base dropped later reads as one this branch appended.
 *
 * 🔴 AN UNRESOLVABLE REF IS NOT AN ABSENT FILE (Shrike 492.3): `--base origin/mian` once dropped this half
 * and printed PASS. `null` is the first, and the caller exits 2. An empty list is the second, which is how
 * the gate's own first commit passes.
 */
export function growthSince(root, ref, baseline) {
  const from = mergeBaseOf(root, ref);
  if (!from) return null;
  try {
    const prior = JSON.parse(execFileSync('git', ['show', `${from}:${BASELINE_PATH}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    return baselineGrowth(prior.headers || {}, baseline);
  } catch {
    return [];
  }
}

export function selftest() {
  const fail = [];
  let ran = 0;
  const ok = (c, w) => {
    ran += 1;
    if (!c) fail.push(w);
  };
  const brief = (status) => [{ file: 'briefs/X-BRIEF.md', text: `<!-- c -->\n**Status:** ${status}\n\nbody\n` }];

  // THE INCIDENT ITSELF, in miniature: the stamp that asserted a count it never read.
  const stamp = 'PROPOSED (core BUILT, remainder X-blocked — verified 2026-09-02: four nodes sit at zero entries)';
  ok(
    countClaims(`**Status:** ${stamp}`).some((c) => c.tuple === 'zero entries'),
    'the 2026-09-02 stamp shape is detected'
  );
  ok(classify(brief(stamp), {}).violations.length === 1, 'an unbaselined, unsourced count is a violation');
  ok(classify(brief(stamp), { 'briefs/X-BRIEF.md': ['zero entries'] }).violations.length === 0, 'the same count, baselined, is grandfathered');

  // THE WAY OUT IS THE GRAMMAR, and it is matched by VALUE, not by the presence of a marker.
  const sourced = '**Status:** DONE — 2026-10-17 · CLAIM nodeEntries = 26 FROM tools/mutate-equivalence.json#cpapdex, so 26 nodes stand';
  ok(classify([{ file: 'briefs/X-BRIEF.md', text: sourced }], {}).violations.length === 0, 'a count whose value a sourced CLAIM states needs no baseline');
  const mixed = '**Status:** DONE — CLAIM a = 26 FROM f.json#k · and 48 nights';
  ok(classify([{ file: 'briefs/X-BRIEF.md', text: mixed }], {}).violations.length === 1, 'a SECOND, different count in a sourced header is still a violation');
  /* Shrike 492.2 — one CLAIM sources one count, so the same number counted twice needs two. */
  const twice = '**Status:** DONE — CLAIM a = 26 FROM f.json#k · 26 nights and 26 nodes';
  ok(classify([{ file: 'briefs/X-BRIEF.md', text: twice }], {}).violations.length === 1, 'a SECOND count of the SAME number in a sourced header is still a violation');
  const twiceSourced = '**Status:** DONE — CLAIM a = 26 FROM f.json#k · CLAIM b = 26 FROM g.json#k · 26 nights and 26 nodes';
  ok(classify([{ file: 'briefs/X-BRIEF.md', text: twiceSourced }], {}).violations.length === 0, 'CONTROL · two CLAIMs of the same number source two counts');
  /* Shrike 492.1 — a headerless brief is excluded from the population, by count. */
  const pop = verdictOf({
    status: 'PASS',
    res: classify(
      [
        { file: 'briefs/A-BRIEF.md', text: 'no stamp here' },
        { file: 'briefs/B-BRIEF.md', text: sourced }
      ],
      {}
    ),
    growth: [],
    scanned: 2,
    reason: ''
  });
  ok(pop.population.checked === 1 && pop.population.excluded === 1 && pop.result.briefsWithoutHeader === 1, 'a brief with no Status header is excluded, never checked');
  /* Shrike 492.3 — a --base that git cannot resolve exits 2, never a PASS with the growth half off.
     The refusal lives in main(), behind the CLI, so these legs spawn a child. A caller can hold `GIT_DIR` or
     another `GIT_*` variable, and git then answers for that repository and not for `cwd`. The child runs
     without them, and the planted `GIT_DIR` keeps that true on every run. A normal run keeps them (residue
     `2026-12-23-two-brief-gate-selftests-fail-when-git-dir-is-set`). */
  const env = Object.fromEntries(Object.entries({ ...process.env, GIT_DIR: join(ROOT, 'no-such-git-dir') }).filter(([k]) => !k.startsWith('GIT_')));
  const typo = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--base', 'refs/heads/no-such-base-492'], { cwd: ROOT, env, encoding: 'utf8' });
  ok(typo.status === 2 && /does not resolve to a commit/.test(typo.stderr), `an unresolvable --base exits 2 (got ${typo.status})`);

  const blank = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--base', ''], { cwd: ROOT, env, encoding: 'utf8' });
  ok(blank.status === 2 && /names no ref/.test(blank.stderr), `an empty --base exits 2, never a PASS with the growth half off (got ${blank.status})`);

  /* THE FIXED GRAMMARS. Each digit shape below is never a count of the word after it, and the 09-23
     row's inflated 541-of-526 extraction is what leaving them in measures. */
  for (const [h, why] of [
    ['**Status:** DONE — 2026-10-17 · **Created:** 2026-09-02', 'a date is not a count'],
    ['**Status:** DONE — fixed #3575 and #3580', 'a PR number is not a count'],
    ['**Status:** REFERENCE (living — see §4.4 and §2c)', 'a section number is not a count'],
    ['**Status:** DONE — the 2026 sweep', 'a bare year is not a count'],
    ['**Status:** DONE — a 21 min run at 49.7 ms', 'a magnitude carries its unit and is not a count'],
    ['**Status:** DONE — v2.19.0 shipped', 'a version is not a count'],
    ['**Status:** DONE — at 3c0dbdec', 'a sha is not a count'],
    ['**Status:** DONE — the 18:40 poll', 'a clock time is not a count'],
    ['**Status:** DONE — the 09-25 triage', 'a bare month-day is not a count']
  ])
    ok(countClaims(h).length === 0, why);

  // …but a range outside the month-day grammar still counts.
  ok(
    countClaims('**Status:** DONE — 13-20 nights scored').some((x) => x.value === 20),
    'a range that is no month-day still counts'
  );
  // A NUMBER BEFORE A VERB is not a count, which is the measured false-positive class.
  ok(countClaims('**Status:** DONE — 11 name the defect, 0 run clean, 17 now pending').length === 0, 'a number before a verb or adverb is excluded');
  // …and a real count survives all of it.
  ok(
    countClaims('**Status:** DONE — 26 nights scored').some((c) => c.value === 26),
    'a plain count is still detected'
  );

  // THE RATCHET. Growth is refused; shrinkage is the point.
  ok(baselineGrowth({ a: ['1 x'] }, { a: ['1 x', '2 y'] }).length === 1, 'an appended baseline tuple is GROWTH and is refused');
  ok(baselineGrowth({ a: ['1 x', '2 y'] }, { a: ['1 x'] }).length === 0, 'a removed tuple is shrinkage and is legal');
  ok(baselineGrowth({}, { b: ['3 z'] }).length === 1, 'a whole new baselined file is growth too');

  // RETIREMENT IS REPORTED, NOT RED.
  const ret = classify(brief('DONE — nothing numeric'), { 'briefs/X-BRIEF.md': ['zero entries'] });
  ok(ret.violations.length === 0 && ret.retired.length === 1, 'a baselined tuple that is gone is reported as retired, never as a failure');

  // A HEADERLESS BRIEF IS NAMED, NOT SILENTLY SKIPPED.
  ok(classify([{ file: 'briefs/Y.md', text: 'no header here' }], {}).rows[0].status === 'no-header', 'a brief with no Status header is reported');

  // ANTI-VACUITY: the population must be real, or a green says nothing.
  ok(classify([], {}).rows.length === 0, 'an empty corpus produces no rows, which main() treats as a failure rather than a pass');

  /* THE PARTITION. Each class is pinned by a planted header AND a control of the same shape that
     must stay a real `count` — a classifier with no control reports its own appetite. */
  const part = (text, tuples) => partition([{ file: 'briefs/X-BRIEF.md', text: `**Status:** ${text}` }], { 'briefs/X-BRIEF.md': tuples });
  for (const [text, tuples, want, ctl, ctlTuple, why] of [
    [
      'DONE — 8 survivors, not the 14 §6 claims',
      ['14 claims'],
      'mask-joined',
      'DONE — the 14 claims stand',
      '14 claims',
      'a §-reference the mask removes JOINS a number to a noun the author never wrote beside it'
    ],
    ['DONE — `DETECT.csv` lives at 40,263 rows', ['263 rows'], 'group-fragment', 'DONE — 263 rows live', '263 rows', 'a thousands separator makes the tail of one number look like a count'],
    ['IN-PROGRESS — (items 1–3 met)', ['3 met'], 'dash-bound', 'DONE — 3 met', '3 met', 'a range endpoint is not a count of the word after it'],
    ['DONE — 0 across three nodes', ['0 across'], 'closed-noun', 'DONE — 0 nodes', '0 nodes', 'a function word TAIL_STOP misses names no countable thing']
  ]) {
    ok(part(text, tuples).classes[want] === 1, why);
    const c = countClaims(`**Status:** ${ctl}`).find((x) => x.tuple === ctlTuple);
    ok(c != null && partitionTuple(`**Status:** ${ctl}`, c) === 'count', `CONTROL · the same tuple written plainly stays a count (${want})`);
  }
  // THE ARITHMETIC CLOSES, and a baselined tuple that no longer appears is the DISCHARGED set.
  const pm = part('DONE — 26 nights scored', ['26 nights', '99 ghosts']);
  ok(pm.located === 1 && pm.unlocated === 1 && pm.baselineTuples === 2, 'located + unlocated === the baseline, and a vanished tuple is unlocated');
  ok(pm.classes.count === 1 && pm.artifacts === 0, 'a plain count partitions as a count and adds nothing to the artifact total');
  // A COUNT THE BASELINE DOES NOT HOLD IS OUT OF THIS POPULATION — it is the gate's violation, not debt.
  ok(part('DONE — 26 nights scored', []).located === 0, 'an unbaselined count is outside the measured population');
  ok(measureStatus(part('DONE — 26 nights scored', ['26 nights'])) === 'SHORTFALL', 'grandfathered debt that remains is a SHORTFALL');
  ok(measureStatus(part('DONE — nothing numeric', [])) === 'NOT_APPLICABLE', 'an empty baseline is NOT_APPLICABLE, never a PASS over checked: 0');
  // THE DEBT VERDICT: every grandfathered tuple was read, so `checked` is the baseline and nothing is `excluded`.
  const mv = measureVerdictOf(pm, 1);
  ok(mv.population.checked === 2 && mv.population.excluded === 0 && mv.population.eligible === 2, 'the debt verdict checks every baselined tuple and excludes none');
  ok(mv.result.undischarged === 1 && mv.result.discharged === 1, 'the undischarged debt rides in the result beside the discharged count');

  /* THE OLD SIDE IS THE BRANCH POINT. */
  const heads = (...tuples) => ({ 'briefs/A.md': tuples });
  const baselineOf = (h) => JSON.stringify({ headers: h });
  withMadeUpHistory(
    { point: { [BASELINE_PATH]: baselineOf(heads('1 night', '2 rows')) }, main: { [BASELINE_PATH]: baselineOf(heads('1 night')) }, branch: { 'x.txt': 'x' } },
    (dir, { tip, unrelated }) => {
      ok(growthSince(dir, tip, heads('1 night', '2 rows'))?.length === 0, 'a tuple main dropped is not growth of an older branch');
      ok(growthSince(dir, tip, heads('1 night', '2 rows', '3 files'))?.length === 1, 'CONTROL: a tuple the branch appends is still growth');
      ok(growthSince(dir, unrelated, heads('1 night', '2 rows')) === null, 'no merge base is null, never a read of the tip');
    }
  );

  const line = fail.length ? `brief-header-claims selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ok: fail.length === 0, ran, fail, line };
}

function headSha() {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim() || null;
  } catch {
    return null;
  }
}

/* Shrike 492, extra — a null commit needs its reason, or `Verdict.validate` refuses the object. */
function producedBy() {
  const commit = headSha();
  return { tool: 'tools/brief-header-claims.mjs', commit, ...(commit ? {} : { commitReason: 'not a git checkout, or git is unavailable here' }) };
}

/* 🔴 A BRIEF WITH NO STATUS HEADER WAS NEVER EXAMINED (Shrike 492.1). It stays out of the violations
   by policy (`docs-ledger` owns it), and it was counted in `checked` all the same, with no count of its
   own. It is now excluded, by count, so the object tells a full read from a partial one. */
export function verdictOf({ status, res, growth, scanned, reason }) {
  const noHeader = res.rows.filter((r) => r.status === 'no-header').length;
  const v = Verdict.make({
    gate: 'brief-header-claims',
    status,
    population: { checked: scanned - noHeader, eligible: scanned, excluded: noHeader },
    criterion: {
      name: 'no_unbaselined_unsourced_count_in_a_brief_status_header',
      threshold: 0,
      unit: 'unsourced new claims',
      direction: 'eq'
    },
    result: {
      briefsScanned: scanned,
      briefsWithoutHeader: noHeader,
      headersWithACount: res.headersWithClaims,
      baselinedTuples: res.baselineSize,
      sourcedTuples: res.rows.filter((r) => r.status === 'sourced').length,
      retiredTuples: res.retired.length,
      unsourcedNewClaims: res.violations.map((r) => `${r.file}: ${r.tuple}`),
      baselineGrowth: (growth || []).map((r) => `${r.file}: ${r.tuple}`)
    },
    evidence: ['tools/brief-header-claims.mjs', BASELINE_PATH, 'briefs/RESIDUE.md'],
    reason: status === 'PASS' ? null : reason,
    producedBy: producedBy(),
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`brief-header-claims produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

function measureVerdictOf(p, scanned) {
  const status = measureStatus(p);
  const v = Verdict.make({
    gate: 'brief-header-claim-debt',
    status,
    /* Every grandfathered tuple was read; a discharged one is a finding about the debt, not an unread row. */
    population: { checked: p.baselineTuples, eligible: p.baselineTuples, excluded: 0 },
    criterion: {
      name: 'every_grandfathered_header_count_is_discharged',
      threshold: 0,
      unit: 'grandfathered tuples',
      direction: 'eq'
    },
    result: {
      briefsScanned: scanned,
      grandfathered: p.baselineTuples,
      discharged: p.unlocated,
      undischarged: p.located,
      realCounts: p.classes.count,
      extractionArtifacts: p.artifacts,
      byClass: p.classes,
      occurrencesDisagreeing: p.mixed
    },
    evidence: ['tools/brief-header-claims.mjs', BASELINE_PATH],
    reason:
      status === 'NOT_APPLICABLE'
        ? 'the baseline holds no located tuple, so there is no grandfathered debt to partition'
        : `${p.classes.count} of ${p.baselineTuples} grandfathered tuple(s) are real count assertions that no artifact re-resolves; ${p.artifacts} name no countable thing`,
    producedBy: { tool: 'tools/brief-header-claims.mjs', commit: headSha() },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`brief-header-claim-debt produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    const r = selftest();
    process.stdout.write(`${r.line}\n`);
    for (const f of r.fail) process.stdout.write(`  ✕ ${f}\n`);
    process.exit(r.ok ? 0 : 1);
  }
  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  ROOT = judgeRootOrDie(import.meta.url);

  const briefs = readBriefs();
  if (!briefs || briefs.length === 0) {
    process.stderr.write('✕ brief-header-claims: briefs/ is unreadable or empty — a gate that examined nothing is not a pass\n');
    process.exit(1);
  }

  if (argv.includes('--write-baseline')) {
    const headers = {};
    for (const { file, text } of briefs) {
      const h = statusHeader(text);
      if (h == null) continue;
      const srcd = sourcedValues(h);
      const bare = countClaims(h).filter((c) => !srcd.includes(c.value));
      if (bare.length) headers[file] = [...new Set(bare.map((c) => c.tuple))];
    }
    const n = Object.values(headers).reduce((a, v) => a + v.length, 0);
    writeFileSync(
      join(writeRootOrDie(import.meta.url), BASELINE_PATH),
      `${JSON.stringify(
        {
          schema: 'tepna.brief-header-claim-baseline/1',
          frozen: new Date().toISOString().slice(0, 10),
          note: 'Count-shaped assertions standing in brief **Status:** headers when the ratchet was frozen. GRANDFATHERED, never verified: an entry here is a number a stamp asserts and no artifact re-resolves. The only legal edit is REMOVAL — source the number as `CLAIM <name> = <value> FROM <path>#<pointer>` (resolved by tests/dex-tests.js §8d¹) or reword the header. Growth is refused by `--base`. Some entries are extraction false positives; they cost nothing here, which is why the ratchet is frozen rather than mandated.',
          residue: '2026-09-07-drain-stamp-asserted-a-count-it-never-read',
          /* THE DEBT AS TWO SCALARS, so a brief may SOURCE it and §8d¹ re-resolves the number. This is
             the escape path exercised in the tree rather than only in the selftest: shrink the baseline
             and the brief that quotes it reds until the quote moves. */
          tupleCount: n,
          headerCount: Object.keys(headers).length,
          headers
        },
        null,
        1
      )}\n`
    );
    process.stdout.write(`frozen ${n} tuple(s) across ${Object.keys(headers).length} header(s) into ${BASELINE_PATH}\n`);
    process.exit(0);
  }

  const baseline = readBaseline();
  if (baseline == null) {
    process.stderr.write(`✕ brief-header-claims: ${BASELINE_PATH} is missing or invalid — the ratchet has no floor, which is not a pass\n`);
    process.exit(1);
  }
  /* MEASURE, NEVER DECIDE. The row this answers asked how much the frozen 747 is worth, and an
     extractor change cannot answer it: the ratchet refuses the baseline append that re-keying a
     corrected tuple needs. So this mode reports and exits 0 — it is an instrument, and `npm run
     check` keeps running the PASS/FAIL gate above. */
  if (argv.includes('--measure')) {
    const p = partition(briefs, baseline);
    const v = measureVerdictOf(p, briefs.length);
    if (!argv.includes('--json')) {
      process.stdout.write(`brief-header-claim-debt · ${p.baselineTuples} grandfathered tuple(s), ${p.located} located, ${p.unlocated} discharged since the freeze\n`);
      for (const k of PARTITION_CLASSES) {
        const ex = p.examples[k].map((e) => `${e.tuple} (${e.file.replace('briefs/', '')})`).join(', ');
        process.stdout.write(`  ${String(p.classes[k]).padStart(4)}  ${k.padEnd(15)}${ex ? ` e.g. ${ex}` : ''}\n`);
      }
      process.stdout.write(`  ${String(p.artifacts).padStart(4)}  name no countable thing; ${p.classes.count} are real count assertions\n`);
      if (p.mixed) process.stdout.write(`  · ${p.mixed} tuple(s) have occurrences that disagree on their class\n`);
    }
    process.stdout.write(`${JSON.stringify(v, null, 1)}\n`);
    process.exit(0);
  }

  const res = classify(briefs, baseline);

  /* THE RATCHET'S OTHER HALF. Without this, appending to the baseline is the escape, and the gate
     measures nothing but a session's willingness to edit a JSON. */
  let growth = [];
  const bi = argv.indexOf('--base');
  if (bi !== -1 && !argv[bi + 1]) {
    process.stderr.write('✕ brief-header-claims: --base names no ref, so the baseline growth was not measured\n');
    process.exitCode = 2;
    return;
  }
  if (bi !== -1) {
    const ref = argv[bi + 1];
    const since = growthSince(ROOT, ref, baseline);
    if (since === null) {
      process.stderr.write(`✕ brief-header-claims: --base ${ref} does not resolve to a commit with a merge base here, so the baseline growth was not measured\n`);
      process.exitCode = 2;
      return;
    }
    growth = since;
  }

  const reasons = [];
  if (res.violations.length) reasons.push(`${res.violations.length} unsourced new count(s) in a Status header`);
  if (growth.length) reasons.push(`${growth.length} tuple(s) APPENDED to the baseline — a ratchet may only shrink`);
  const status = reasons.length ? 'FAIL' : 'PASS';

  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(verdictOf({ status, res, growth, scanned: briefs.length, reason: reasons.join('; ') }), null, 1)}\n`);
  } else {
    for (const r of res.violations)
      process.stderr.write(
        `✕ ${r.file}: the Status header asserts "${r.tuple}" and nothing re-reads it — source it as \`CLAIM <name> = ${r.tuple.split(' ')[0]} FROM <path>#<pointer>\`, or reword the header\n`
      );
    for (const g of growth) process.stderr.write(`✕ ${BASELINE_PATH} gained "${g.tuple}" for ${g.file} — the baseline may only shrink\n`);
    if (res.retired.length) process.stdout.write(`· ${res.retired.length} baselined tuple(s) no longer appear — remove them from the baseline when convenient\n`);
    if (status === 'PASS')
      process.stdout.write(
        `brief-header-claims: ✓ PASS — ${briefs.length} briefs (${res.rows.filter((r) => r.status === 'no-header').length} with no Status header, not examined), ${res.headersWithClaims} header(s) carry a count, ${res.baselineSize} grandfathered, ${res.rows.filter((r) => r.status === 'sourced').length} sourced\n`
      );
    else process.stderr.write(`\nbrief-header-claims: FAIL — ${reasons.join('; ')}\n`);
  }
  process.exit(status === 'PASS' ? 0 : 1);
}

/* Shrike 492, extra — the run sits behind the shared entry test, so importing a pure export never runs
   the gate against the importer's argv or rewrites the baseline (residue
   2026-11-21-update-watch-runs-its-whole-main-on-import). */
if (isCliEntry(import.meta.url)) main();
