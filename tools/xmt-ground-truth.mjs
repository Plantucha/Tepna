#!/usr/bin/env node
/*
 * tools/xmt-ground-truth.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * THE EXPECTED VERDICTS FOR `xmt-fixture.js`, IN A FORM A RUN CAN BE COMPARED AGAINST.
 *
 * `xmt-fixture.js` is the known-answer instrument for extreme mutation testing: eight subjects
 * whose correct verdict is decided by HOW `tests/dex-tests.js` watches them, not by what they
 * compute. Its header says the expected verdicts are asserted in the gate group. They were not.
 * The group asserts the fixture's VALUES — `add(2,3) === 5` — and a value assertion establishes the
 * observation regime that makes a verdict true. It never compares a verdict to a run.
 *
 * So the instrument had the same defect the whole programme hunts: seven of the eight expected
 * verdicts lived in prose (`xmt-fixture.js`'s own comments and
 * audits/EXTREME-MUTATION-VALIDATION.md §2), where no run reads them, and one — `recordInto` —
 * was pinned by `tools/extreme-canaries.json`. A hand-run audit recorded expected == actual once,
 * on one tree, in a table nothing re-reads — and that table enumerates four subjects, not the five
 * level A decides: `summarise` must read TESTED as a whole for the Level-A/Level-B gap to be a gap
 * at all, and `coverageProblem` below found that eighth expectation missing from the first draft of
 * this table.
 *
 * ⚠️ AND ONE EXPECTATION IS SATISFIED BY A TOOL THAT ANSWERS THE SAME THING EVERY TIME.
 * Fixture G records a FALSE POSITIVE: Level B reports it pseudo-tested and is wrong to, because no
 * input distinguishes deleting it. Read alone, that expectation cannot fail — a tool that called
 * every statement pseudo-tested would satisfy it. The remedy is not to drop the expectation, which
 * is the honest negative the fixture exists to pin. It is to compare the SET: E demands KILLED in
 * the same function where F and G demand PSEUDO_TESTED_STATEMENT, so an answer that is constant in
 * either direction breaks at least one row. `refuteConstantAnswer` below measures exactly that, and
 * the selftest runs it over all five verdict values.
 *
 * Pure, and deliberately dependency-free apart from the verdict factory: the producers import the
 * table and the comparator, and nothing here runs a mutant.
 *
 *   node tools/xmt-ground-truth.mjs --selftest     the legs, including the constant-answer refutation
 *   node tools/xmt-ground-truth.mjs --table        print the expectations, one per line
 *   node tools/xmt-ground-truth.mjs --verdict-sample   the adoption gate's synthetic decision
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

/* The file both levels mutate. Named once: a rename must break one line, not six. */
export const FIXTURE = 'xmt-fixture.js';

/* ── THE TABLE ────────────────────────────────────────────────────────────────────────────────
   One row per expected verdict. `level` names the producer that decides it — A is
   `tools/extreme-mutate.mjs` (empty the function body), B is `tools/stmt-delete.mjs` (delete one
   statement). `subject` is the function for level A and the statement's own text for level B,
   matched on a SUBSTRING so a reformat of the fixture does not silently drop a row.

   `recordsAToolDefect` marks a row whose expected value is the tool's KNOWN WRONG ANSWER. It
   changes no comparison — a disagreement on such a row is still a disagreement, because the tool
   changing its answer there is news either way — and it is what lets a reader see that the table
   holds a false positive on purpose. */
export const XMT_EXPECTED = [
  {
    id: 'A',
    level: 'A',
    subject: 'add',
    expect: 'tested',
    regime: 'the return value is asserted at two points',
    why: 'every Descartes operator returns something that is neither 5 nor 6, so every extreme mutant dies'
  },
  {
    id: 'B',
    level: 'A',
    subject: 'calculateSomething',
    expect: 'pseudo-tested',
    regime: 'the group calls it and asserts only that the call does not throw',
    why: 'covered and unobserved is the precondition Descartes names, so every extreme mutant survives'
  },
  {
    id: 'C',
    level: 'A',
    subject: 'recordInto',
    expect: 'tested',
    regime: 'the SIDE EFFECT is asserted and the return value is unused',
    why: 'this row separates "return value unused" from "untested" — a return-value-only tool fails it'
  },
  {
    id: 'D',
    level: 'A',
    subject: 'getConstant',
    expect: 'excluded',
    matcher: 'constant',
    regime: 'a bare accessor, asserted like any other',
    why: 'a Descartes stop-matcher excludes it from the population: scoring it either way is a false precision'
  },
  {
    id: 'H',
    level: 'A',
    subject: 'summarise',
    expect: 'tested',
    regime: 'the whole return is asserted at three points, including the empty case',
    why: 'the Level-A half of the Level-A/Level-B gap: this function must read TESTED while statement F inside it reads pseudo-tested, and a tool that called it pseudo-tested would make F unremarkable'
  },
  {
    id: 'E',
    level: 'B',
    subject: 'total += readings[i]',
    fn: 'summarise',
    expect: 'KILLED',
    regime: 'the asserted return changes when this statement goes',
    why: 'the control: without it a tool that called every statement pseudo-tested would still pass the table'
  },
  {
    id: 'F',
    level: 'B',
    subject: 'stats.seen = stats.seen + 1',
    fn: 'summarise',
    expect: 'PSEUDO_TESTED_STATEMENT',
    regime: 'written on every iteration and asserted nowhere',
    why: 'the planted pseudo-tested statement, inside a function Level A correctly calls tested'
  },
  {
    id: 'G',
    level: 'B',
    subject: 'n = n || 0', // absence-ok: a quotation of the fixture's own planted statement, named so a run can be compared to it — this file measures no value
    fn: 'summarise',
    expect: 'PSEUDO_TESTED_STATEMENT',
    recordsAToolDefect: true,
    regime: 'no input distinguishes deleting it, so the statement is truly equivalent',
    why: 'the honest negative: the tool reports it pseudo-tested and is WRONG to, and the table pins that limitation instead of leaving it in prose'
  }
];

export const LEVELS = ['A', 'B'];
/* The vocabulary each level answers in. A value outside its level's set is a shape problem, not a
   disagreement, and the comparator says which. */
export const VERDICTS = {
  A: ['tested', 'pseudo-tested', 'partially-tested', 'not-reached', 'not-covered', 'excluded'],
  B: ['KILLED', 'PSEUDO_TESTED_STATEMENT', 'INCONCLUSIVE', 'NOT_RUN']
};

export const expectationsFor = (level) => XMT_EXPECTED.filter((e) => e.level === level);

/* ── THE COMPARATOR ──────────────────────────────────────────────────────────────────────────
   `observed` is what a producer saw: for level A `[{ fn, verdict, matcher? }]`, for level B
   `[{ text, verdict, fn? }]`. Pure, and it reports four disjoint outcomes:

     agreed        the row's expected verdict is what the run answered
     disagreed     the run answered something else — the finding this table exists to produce
     unobserved    the run reported nothing for the row. NEVER green: an expectation nothing
                   examined is the exact shape this instrument was built to catch
     shapeRefused  the run answered a value outside the level's vocabulary

   checked = agreed + disagreed + shapeRefused; eligible = checked + unobserved. A row at another
   level is excluded by name, so the population always closes. */
export function compareGroundTruth({ observed, level, expected = XMT_EXPECTED }) {
  if (!LEVELS.includes(level)) throw new Error(`level ${JSON.stringify(level)} is neither A nor B`);
  const rows = expected.filter((e) => e.level === level);
  const seen = Array.isArray(observed) ? observed : [];
  const out = { level, agreed: [], disagreed: [], unobserved: [], shapeRefused: [] };
  for (const row of rows) {
    /* ⚠️ A SUBSTRING ALONE PICKS THE WRONG STATEMENT. `calculateSomething` carries
       `if (readings[i] > 0) total += readings[i] * 2;`, which CONTAINS row E's text, and it is
       unobserved — so the first real level-B run read E's expected KILLED against the decoy's
       PSEUDO_TESTED_STATEMENT and reported a disagreement that was mine, not the tool's. A level-B
       row names its function, and the function is matched exactly. */
    const hit = seen.find((o) => (level === 'A' ? o && o.fn === row.subject : o && (row.fn === undefined || o.fn === row.fn) && typeof o.text === 'string' && o.text.includes(row.subject)));
    if (!hit) {
      out.unobserved.push({ id: row.id, subject: row.subject, expect: row.expect });
      continue;
    }
    if (!VERDICTS[level].includes(hit.verdict)) {
      out.shapeRefused.push({ id: row.id, subject: row.subject, got: hit.verdict ?? null });
      continue;
    }
    const matcherDisagrees = row.matcher !== undefined && hit.matcher !== row.matcher;
    if (hit.verdict !== row.expect || matcherDisagrees) {
      out.disagreed.push({
        id: row.id,
        subject: row.subject,
        expect: row.expect + (row.matcher ? ':' + row.matcher : ''),
        got: hit.verdict + (row.matcher ? ':' + (hit.matcher ?? 'none') : ''),
        recordsAToolDefect: row.recordsAToolDefect === true
      });
      continue;
    }
    out.agreed.push({ id: row.id, subject: row.subject, verdict: hit.verdict });
  }
  out.counts = {
    eligible: rows.length,
    checked: out.agreed.length + out.disagreed.length + out.shapeRefused.length,
    agreed: out.agreed.length,
    disagreed: out.disagreed.length,
    unobserved: out.unobserved.length,
    shapeRefused: out.shapeRefused.length,
    recordsAToolDefect: rows.filter((r) => r.recordsAToolDefect === true).length
  };
  return out;
}

/* ── THE VERDICT ─────────────────────────────────────────────────────────────────────────────
   tepna.verdict/1. The decision: does the producer's answer on the known-answer fixture match the
   table?
     · NOT_RUN   the run reported nothing at this level — nothing measured
     · FAIL      a disagreement, a refused shape, or a row the run never reported
     · PASS      every row at the level agreed, over checked > 0
   Population: eligible = the rows at this level, checked = the rows the run answered for,
   excluded = the rows it did not. */
export function groundTruthVerdict({ observed, level, expected = XMT_EXPECTED, commit, at }) {
  const c = compareGroundTruth({ observed, level, expected });
  const k = c.counts;
  const producedBy = { tool: 'tools/xmt-ground-truth.mjs', commit: commit == null ? null : commit };
  if (commit == null) producedBy.commitReason = 'not run inside a git checkout';
  const mk = (status, reason) =>
    Verdict.make({
      gate: 'xmt-ground-truth',
      status,
      population: { checked: k.checked, eligible: k.eligible, excluded: k.eligible - k.checked },
      criterion: { name: 'expected_verdicts_disagreeing', threshold: 0, unit: 'expectations', direction: 'lte' },
      result: status === 'NOT_RUN' ? null : { level, ...k, disagreed: c.disagreed, unobserved: c.unobserved, shapeRefused: c.shapeRefused },
      evidence: ['tools/xmt-ground-truth.mjs', FIXTURE, 'audits/EXTREME-MUTATION-VALIDATION.md'],
      reason: reason == null ? null : reason,
      producedBy,
      at: at || new Date().toISOString().replace(/\.\d+Z$/, 'Z')
    });
  if (k.checked === 0) return mk('NOT_RUN', `the run reported nothing for any level-${level} row of ${FIXTURE} — the table compared nothing`);
  const broke = [...c.disagreed, ...c.shapeRefused, ...c.unobserved].map((r) => r.id);
  if (broke.length)
    return mk(
      'FAIL',
      `${broke.length} of ${k.eligible} level-${level} expectation(s) did not hold (${broke.join(', ')}): ` +
        `${k.disagreed} disagreed, ${k.shapeRefused} answered outside the vocabulary, ${k.unobserved} went unreported`
    );
  return mk('PASS', null);
}

/* ── THE REFUTATION ─────────────────────────────────────────────────────────────────────────
   Fixture G's expectation alone cannot fail. The SET can, and this measures it: build the answer a
   tool gives when it answers `verdict` for every subject at `level`, and report the rows it breaks.
   A constant answer that breaks nothing would mean the table proves nothing, so the selftest below
   demands a non-empty break list for every value in the vocabulary. */
export function constantAnswer(verdict, level, expected = XMT_EXPECTED) {
  return expectationsFor(level).map((e) => (level === 'A' ? { fn: e.subject, verdict, matcher: 'constant' } : { fn: e.fn, text: e.subject, verdict }));
}

export function refuteConstantAnswer(verdict, level, expected = XMT_EXPECTED) {
  const v = groundTruthVerdict({ observed: constantAnswer(verdict, level, expected), level, expected, commit: null, at: '2026-12-07T00:00:00Z' });
  const r = v.result || {};
  return { verdict, level, status: v.status, broke: [...(r.disagreed || []), ...(r.shapeRefused || []), ...(r.unobserved || [])].map((x) => x.id) };
}

/* ── THE TABLE COVERS THE FIXTURE ───────────────────────────────────────────────────────────
   A subject added to `xmt-fixture.js` with no row here would leave the instrument reporting about
   something the table never examined. These two read the fixture's own source: the export list for
   level A, the lettered statement markers for level B. Impure by necessity, so they take the source
   as an argument and the selftest hands them the real file. */
export function fixtureSubjects(src) {
  const m = /root\.XmtFixture\s*=\s*\{([^}]*)\}/.exec(src);
  const fns = m ? [...m[1].matchAll(/([A-Za-z_$][\w$]*)\s*:/g)].map((x) => x[1]) : [];
  const markers = [...src.matchAll(/\/\*\s*←\s*([A-Z])\b/g)].map((x) => x[1]);
  return { fns, markers };
}

export function coverageProblem(src, expected = XMT_EXPECTED) {
  const { fns, markers } = fixtureSubjects(src);
  if (!fns.length) return `${FIXTURE} exports no function list — the table cannot be checked against it`;
  const named = expectationsFor('A').map((e) => e.subject);
  const missing = fns.filter((f) => !named.includes(f));
  if (missing.length) return `${FIXTURE} exports ${missing.join(', ')} with no level-A expectation`;
  const stale = named.filter((f) => !fns.includes(f));
  if (stale.length) return `the table names ${stale.join(', ')}, which ${FIXTURE} no longer exports`;
  /* A marker comment names a level-B row by letter. The fixture carries one for G today; E and F
     are named in their own block comments, so a missing marker is not a defect — a marker whose
     letter has no row IS. */
  const ids = expectationsFor('B').map((e) => e.id);
  const orphan = markers.filter((x) => !ids.includes(x));
  if (orphan.length) return `${FIXTURE} marks statement(s) ${orphan.join(', ')} with no level-B expectation`;
  for (const row of expectationsFor('B')) if (!src.includes(row.subject)) return `the table's level-B row ${row.id} names \`${row.subject}\`, which is not in ${FIXTURE}`;
  return null;
}

/* The adoption gate's synthetic decision: the real comparator over a hand-written disagreement. */
export function verdictSample() {
  return groundTruthVerdict({
    observed: [
      { fn: 'add', verdict: 'tested' },
      { fn: 'calculateSomething', verdict: 'tested' },
      { fn: 'recordInto', verdict: 'tested' },
      { fn: 'getConstant', verdict: 'excluded', matcher: 'constant' },
      { fn: 'summarise', verdict: 'tested' }
    ],
    level: 'A',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
}
/* ── entry ─────────────────────────────────────────────────────────────────────────────────────────
   🔴 THE WHOLE CLI SITS IN `main()` BEHIND THE ENTRY GUARD, and that is not style. Written at column
   0 — `if (DIRECT && process.argv.includes('--selftest')) { … readFileSync(FIXTURE) … }` — this file
   joined the `tools/flag-exit-scan.mjs` census on its first gate run: a module-scope argv branch that
   exits, with a file read below it that the exit skips. `flag-exit-scan.mjs` itself took this same
   fix for this same reason. The guard also keeps every argv read out of module scope, which the
   `tests/dex-tests.js` group "no tool reads an unguarded argv flag at module scope" pins by digest. */
function selftest() {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      return;
    }
    fail++;
    console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
  };

  /* The true answer, both levels. */
  const trueA = [
    { fn: 'add', verdict: 'tested' },
    { fn: 'calculateSomething', verdict: 'pseudo-tested' },
    { fn: 'recordInto', verdict: 'tested' },
    { fn: 'getConstant', verdict: 'excluded', matcher: 'constant' },
    { fn: 'summarise', verdict: 'tested' }
  ];
  const trueB = [
    { fn: 'summarise', text: '      total += readings[i];', verdict: 'KILLED' },
    { fn: 'summarise', text: '      stats.seen = stats.seen + 1;', verdict: 'PSEUDO_TESTED_STATEMENT' },
    { fn: 'summarise', text: '    n = n || 0;', verdict: 'PSEUDO_TESTED_STATEMENT' } // absence-ok: a quotation of the fixture's own planted statement, named so a run can be compared to it — this file measures no value
  ];

  const vA = groundTruthVerdict({ observed: trueA, level: 'A', commit: null, at: '2026-12-07T00:00:00Z' });
  const vB = groundTruthVerdict({ observed: trueB, level: 'B', commit: null, at: '2026-12-07T00:00:00Z' });
  ok('the audited answer PASSES at level A', vA.status === 'PASS' && vA.reason === null, vA.status + ' ' + vA.reason);
  ok('the audited answer PASSES at level B', vB.status === 'PASS' && vB.reason === null, vB.status + ' ' + vB.reason);
  ok('level A checks 5 rows and level B checks 3', vA.population.checked === 5 && vB.population.checked === 3);
  ok('the population closes at both levels', vA.population.checked + vA.population.excluded === vA.population.eligible && vB.population.checked + vB.population.excluded === vB.population.eligible);
  ok('the table holds 8 rows over 2 levels, and 1 records a tool defect', XMT_EXPECTED.length === 8 && XMT_EXPECTED.filter((e) => e.recordsAToolDefect).length === 1);

  /* ── THE CONSTANT-ANSWER REFUTATION — the second medium of report 382 ───────────────────── */
  for (const level of LEVELS) {
    for (const value of VERDICTS[level]) {
      const r = refuteConstantAnswer(value, level);
      ok(`a tool that answers "${value}" for every level-${level} subject FAILS the table`, r.status === 'FAIL' && r.broke.length > 0, r.status + ' broke ' + JSON.stringify(r.broke));
    }
  }
  const everything = refuteConstantAnswer('PSEUDO_TESTED_STATEMENT', 'B');
  ok('and the row that refutes "everything is pseudo-tested" is E, the observed control', everything.broke.length === 1 && everything.broke[0] === 'E', JSON.stringify(everything.broke));
  const nothing = refuteConstantAnswer('KILLED', 'B');
  ok('while "nothing is pseudo-tested" breaks F and G, so neither direction is satisfiable', nothing.broke.join(',') === 'F,G', JSON.stringify(nothing.broke));
  ok(
    'G alone cannot fail — which is WHY the set is compared, and the selftest says so out loud',
    refuteConstantAnswer(
      'PSEUDO_TESTED_STATEMENT',
      'B',
      XMT_EXPECTED.filter((e) => e.id === 'G')
    ).broke.length === 0
  );

  /* ── A ROW NOTHING REPORTED IS NEVER GREEN ─────────────────────────────────────────────── */
  const partial = groundTruthVerdict({ observed: trueA.slice(0, 2), level: 'A', commit: null, at: '2026-12-07T00:00:00Z' });
  ok('a run that reported 2 of 5 rows FAILS and names the 3 it skipped', partial.status === 'FAIL' && (partial.result?.unobserved || []).map((u) => u.id).join(',') === 'C,D,H');
  ok('…and its population still closes, with the unreported rows excluded', partial.population.checked === 2 && partial.population.excluded === 3);
  const empty = groundTruthVerdict({ observed: [], level: 'A', commit: null, at: '2026-12-07T00:00:00Z' });
  ok('a run that reported nothing is NOT_RUN, never PASS', empty.status === 'NOT_RUN' && empty.result === null);

  /* ── SHAPE, NOT DISAGREEMENT ───────────────────────────────────────────────────────────── */
  const weird = groundTruthVerdict({
    observed: [{ fn: 'add', verdict: 'probably-fine' }, ...trueA.slice(1)],
    level: 'A',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
  ok('a verdict outside the level vocabulary is a REFUSED SHAPE, not a disagreement', weird.status === 'FAIL' && weird.result?.shapeRefused?.length === 1 && weird.result?.disagreed?.length === 0);

  /* ── THE MATCHER IS PART OF D's ANSWER ─────────────────────────────────────────────────── */
  const wrongMatcher = groundTruthVerdict({
    observed: [...trueA.slice(0, 3), { fn: 'getConstant', verdict: 'excluded', matcher: 'getter' }, { fn: 'summarise', verdict: 'tested' }],
    level: 'A',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
  ok('excluding getConstant under the WRONG stop-matcher disagrees', wrongMatcher.status === 'FAIL' && wrongMatcher.result?.disagreed?.[0]?.id === 'D');

  /* ── B's STATEMENTS ARE MATCHED ON TEXT, SO INDENTATION CANNOT DROP A ROW ──────────────── */
  const reindented = groundTruthVerdict({
    observed: trueB.map((o) => ({ ...o, text: o.text.trim() })),
    level: 'B',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
  ok('a level-B row matches on a substring, so a reindent still compares', reindented.status === 'PASS');

  /* ── A DECOY STATEMENT IN ANOTHER FUNCTION DOES NOT ANSWER A ROW ───────────────────────── */
  const decoyFirst = groundTruthVerdict({
    observed: [{ fn: 'calculateSomething', text: '      if (readings[i] > 0) total += readings[i] * 2;', verdict: 'PSEUDO_TESTED_STATEMENT' }, ...trueB],
    level: 'B',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
  ok("a statement in another function whose text contains row E's does not answer row E", decoyFirst.status === 'PASS', decoyFirst.reason);
  const decoyOnly = groundTruthVerdict({
    observed: [{ fn: 'calculateSomething', text: '      if (readings[i] > 0) total += readings[i] * 2;', verdict: 'PSEUDO_TESTED_STATEMENT' }],
    level: 'B',
    commit: null,
    at: '2026-12-07T00:00:00Z'
  });
  ok('…and with the decoy alone, row E reads UNREPORTED rather than satisfied', decoyOnly.status === 'NOT_RUN' && decoyOnly.result === null);

  /* ── THE TABLE COVERS THE FIXTURE AS IT IS ON DISK ─────────────────────────────────────── */
  let src = '';
  try {
    src = readFileSync(join(ROOT, FIXTURE), 'utf8');
  } catch (_e) {
    src = '';
  }
  ok(`${FIXTURE} is readable from the checkout`, src.length > 0);
  ok('every exported subject and every marked statement has a row', coverageProblem(src) === null, coverageProblem(src));
  ok('a fixture that exports an unnamed function is refused', /no level-A expectation/.test(String(coverageProblem(src.replace('recordInto: recordInto', 'recordInto: recordInto, mystery: add')))));
  const LOST = 'n = n || 0;'; // absence-ok: a quotation of the fixture's own planted statement, used as a search string — this file publishes no value
  ok('a table row naming a statement the fixture lost is refused', /is not in xmt-fixture\.js/.test(String(coverageProblem(src.replace(LOST, 'n = Math.max(0, n);')))));
  ok(
    'a level that is neither A nor B throws rather than comparing nothing',
    (() => {
      try {
        compareGroundTruth({ observed: [], level: 'C' });
        return false;
      } catch (_e) {
        return true;
      }
    })()
  );
  ok('the verdict sample is a FAIL over the real comparator, so the adoption gate reads a decision', verdictSample().status === 'FAIL' && verdictSample().result.disagreed[0].id === 'B');

  console.error(`\n${fail ? '✗' : '✓'} xmt-ground-truth: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  if (argv.includes('--table')) {
    for (const e of XMT_EXPECTED) console.log(`${e.id}  level ${e.level}  ${e.expect}${e.matcher ? ':' + e.matcher : ''}${e.recordsAToolDefect ? '  (records a tool defect)' : ''}  ${e.subject}`);
    process.exit(0);
  }
  if (argv.includes('--selftest')) selftest();
  console.error('usage: node tools/xmt-ground-truth.mjs [--selftest | --table | --verdict-sample]');
  console.error('  the table is DATA — the producers import it: extreme-mutate.mjs (level A), stmt-delete.mjs (level B)');
  process.exit(2);
}

if (isCliEntry(import.meta.url)) main();
