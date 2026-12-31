#!/usr/bin/env node
/*
 * tools/extreme-mutate.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * PSEUDO-TESTED FUNCTIONS — delete the whole body and see whether anything notices.
 *
 * EXTREME MUTATION (Descartes, Niedermayr et al.; see the STAMP tool and the industrial study in
 * arXiv:2103.08480). Instead of ~12 operator mutants per function, ONE mutant per function: empty its
 * body. A function that survives that is PSEUDO-TESTED — the suite runs it and asserts nothing about
 * what it returns. Not "weakly tested". Not tested at all, in the only sense that matters.
 *
 * ── WHY IT FITS THIS FLEET EXACTLY ───────────────────────────────────────────────────────────
 * The JS suite has 77.3 % branch coverage and kills 38.5 % of mutants. That gap IS pseudo-testing:
 * code executed, results unchecked. Every finding in MUTATION-PROGRAM is an instance —
 * `applySessionCorrections` offsets too small to separate an operand swap, `beatRegularity` never
 * scoring below 1.0, cpapdex `selfTest` asserting `fail === 0` while its own assertion count fell.
 *
 * ── WHAT IT IS FOR, AND WHAT IT IS NOT ───────────────────────────────────────────────────────
 * It is a TRIAGE signal, not a replacement metric. The 99 % target is defined over operator mutants
 * and this does not measure that. What it does is RANK: a function whose body can be deleted outright
 * is strictly worse than one with fifty surviving operator mutants, and the survivor count cannot
 * tell you which is which. The published correlation with traditional scores is moderate — Spearman
 * ~0.6 — so it orders the queue; it does not substitute for the sweep.
 *
 * Cost: ~1 mutant per function against ~12, so a file is triaged in a fraction of a sweep.
 *
 * ⚠️ A SURVIVING EXTREME MUTANT CANNOT LOCALISE THE DEFECT, and that is not a detail — it is why the
 * papers call this a COMPLEMENT to operator mutation rather than a cheaper version of it. Replacing a
 * whole body hides WHICH PART is unguarded. A concrete case from this repo, 2026-08-11: in a `HH:MM:SS`
 * formatter, `getUTCSeconds -> getSeconds` SURVIVES almost every conceivable test, because every IANA
 * offset since 1972 is a whole number of minutes, so local and UTC seconds agree under Kolkata,
 * Kathmandu, Chatham, Eucla — anything modern. It is NOT equivalent: JS still models pre-1972 local
 * mean time, and Africa/Monrovia ran at -00:44:30 until 1972, so a 1960 instant reads :45 locally
 * against :15 UTC. One input separates them. An extreme mutant on that formatter is killed by any test
 * that checks the hour, so this tool reports it TESTED and the seconds third stays unguarded forever.
 * Rank with this; find with the operator sweep.
 *
 * ⚠️ AN EMPTIED BODY THAT BREAKS THE SUITE IS NOT A PASS. A function whose removal makes the whole
 * group throw counts as KILLED here, exactly as in a normal sweep — the tests noticed. What this
 * hunts is the silent case: everything green, function gone.
 *
 * USAGE
 *   node tools/extreme-mutate.mjs --file oxydex-dsp.js --group oxydex-dsp
 *   node tools/extreme-mutate.mjs --file glucodex-dsp.js --group glucodex-dsp --jobs 16 --json
 *   node tools/extreme-mutate.mjs --selftest
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { execFile, execFileSync } from 'node:child_process';
import { ResumeLedger, etaSeconds, fingerprint, fmtDuration, progressLine, suiteHash, codeHash } from './run-progress.mjs';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveStatePath, stateDirs } from './mutation-map.mjs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { stripNonCode } from './probe-equivalence.mjs';
import { FIXTURE as XMT_FIXTURE, groundTruthVerdict } from './xmt-ground-truth.mjs';
import { isCliEntry } from './argv-guard.mjs';

/** The resume identity: the subject, the group, the tests that give each verdict, and the code they load. */
export const resumeKeyA = ({ root, file, group, src, bodies }) => fingerprint({ tool: 'extreme-mutate@3', file, group, src, bodies, suite: suiteHash(root), code: codeHash(root) });
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';
import { verdictFromExit } from './mutate.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

/* ── THE VERDICT OBJECT — tepna.verdict/1 (VERDICT-CONTRACT §1; wave-2 adopter, same mapping as
   mutate.mjs's diff gate) ─────────────────────────────────────────────────────────────────────────
   The decision this tool makes is the `--baseline` RATCHET: no function may be NEWLY pseudo-tested
   against tools/pseudo-tested-baseline.json. The count itself is a measurement, not a gate — a file
   with N known pseudo-tested functions passes; a file with one NEW one fails. So:
     · NOT_RUN         usage / the group's baseline run is red — nothing measured
     · UNKNOWN         the canary survived (an emptied function the suite is known to notice was NOT
                       noticed) — the harness detects nothing, so "no new pseudo-tested" proves nothing
     · NOT_APPLICABLE  the file is not in the baseline — unmeasured, deliberately not gated
     · FAIL            ≥ 1 function newly pseudo-tested (named)
     · PASS            0 new, over checked > 0 scored functions
   Population = function bodies SCORED (noticed + partial + pseudo); excluded = trivial / no applicable
   operator / not reached — the bodies the run declined to score, never silently credited. Pure. */
export function gateVerdict({ file, known, now, scored, excluded, voided, fixed, commit, at, voidReason, notRun }) {
  const mk = (status, fields) => {
    const producedBy = { tool: 'tools/extreme-mutate.mjs', commit: commit == null ? null : commit };
    if (commit == null) producedBy.commitReason = fields.commitReason || 'not run inside a git checkout';
    const v = Verdict.make({
      gate: 'extreme-mutate-baseline',
      status,
      population: {
        checked: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? 0 : scored,
        eligible: scored + excluded,
        excluded: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? scored + excluded : excluded
      },
      criterion: { name: 'newly_pseudo_tested_functions_vs_baseline', threshold: 0, unit: 'functions', direction: 'lte' },
      result: status === 'NOT_RUN' || status === 'NOT_APPLICABLE' ? null : fields.result,
      evidence: ['tools/extreme-mutate.mjs', 'tools/pseudo-tested-baseline.json', file],
      reason: fields.reason == null ? null : fields.reason,
      producedBy,
      at: (at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
    });
    const chk = Verdict.validate(v);
    if (!chk.ok) throw new Error('extreme-mutate produced an invalid verdict: ' + chk.errors.join('; '));
    return v;
  };
  /* NOT_RUN and UNKNOWN both mean "nothing was measured", and they are not the same state. The run
     never started under NOT_RUN; it started and could not be believed under UNKNOWN. A void used to
     carry one hardcoded sentence — the canary one — so a void from any OTHER cause reported the
     wrong reason to its reader. `voidReason` names the real one. */
  if (notRun) return mk('NOT_RUN', { reason: notRun });
  if (voided)
    return mk('UNKNOWN', {
      result: { scored, pseudoTested: now ? now.length : null, known: known ? known.length : null },
      reason: voidReason || 'the canary survived on ' + file + ' — the harness detected nothing, so a clean ratchet would prove nothing'
    });
  if (!known) return mk('NOT_APPLICABLE', { reason: file + ' is not in tools/pseudo-tested-baseline.json — unmeasured, deliberately not gated (add it with --write-baseline)' });
  const added = now.filter((f) => !known.includes(f));
  const result = { scored, pseudoTested: now.length, known: known.length, added, fixed: fixed || known.filter((f) => !now.includes(f)) };
  if (added.length) return mk('FAIL', { result, reason: added.length + ' function(s) NEWLY pseudo-tested in ' + file + ': ' + added.join(', ') });
  return mk('PASS', { result, reason: null });
}
/* What the adoption gate runs: a synthetic ratchet through the real decision. Fixed `at`, no git. */
export function verdictSample() {
  return gateVerdict({
    file: 'glucodex-dsp.js',
    known: ['_ckParse', 'gapLabel'],
    now: ['_ckParse'],
    scored: 41,
    excluded: 6,
    voided: false,
    commit: null,
    at: '2026-09-22T00:00:00Z',
    commitReason: '--verdict-sample: synthetic result set, no code identity claimed'
  });
}
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);

/* Every `function NAME(...) { … }` with the exact character offsets of its body braces. Offsets, not
   line numbers, because the body is replaced textually and a line-based splice would corrupt a
   one-line function. Brace counting matches the rest of the toolchain, so all four tools agree on
   what a function is. */
/* Shrike 871 F1: the ratchet's population from the resume ledger's rows. PURE.
   `now` is the pseudo-tested names, `scored` the functions with a measured classification, and
   `excluded` the declined, the not-applicable and the unmeasured. */
export function ratchetPopulation(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const by = (vs) => list.filter((r) => r && vs.includes(r.verdict));
  return {
    now: [...new Set(by(['pseudo-tested']).map((r) => r.fn))],
    scored: by(['pseudo-tested', 'partially-tested', 'tested']).length,
    excluded: by(['excluded', 'not-applicable', 'invalid-run']).length
  };
}

/* Shrike 871 S2: THE BODY OPENS AFTER THE PARAMETER LIST CLOSES. The first `{` after the `(` sits
   inside the list when a parameter is destructured or defaults to an object, and the brace walk then
   closed on that object. The splice landed in the signature, the file stopped parsing, and the run
   read a parse failure as a kill. PURE: the offset of the `)` that closes the list opened just
   before `from`, on the masked copy, or -1. */
export function paramListClose(mask, from) {
  let d = 1;
  for (let j = from; j < mask.length; j++) {
    const ch = mask[j];
    if (ch === '(') d++;
    else if (ch === ')') {
      d--;
      if (d === 0) return j;
    }
  }
  return -1;
}

export function functionBodies(src) {
  const s = String(src || '');
  /* ⚠️ BRACE-COUNT ON THE MASKED COPY, SPLICE THE ORIGINAL. Counting braces in raw source is wrong
     and produces CORRUPT output: a `}` inside a string, comment or regex ends the body early. Proven
     on `function f(a) { var s = "}"; return a + 1; }` — the first version cut at the quoted brace and
     emitted source that does not parse.

     That failure is quiet in the worst way: a file that will not parse fails the suite, which this
     tool reads as "the tests noticed", so a mis-bounded function is silently recorded as TESTED. It
     under-reports rather than over-reports, which is why the earlier fleet numbers were sound but
     incomplete.

     `stripNonCode` (probe-equivalence) blanks strings/comments/regexes IN PLACE, preserving every
     offset and newline — so positions found in the mask address the original exactly. Reused rather
     than reimplemented; it is already selftested there, and this file had no business owning a third
     copy of that logic. */
  const mask = stripNonCode(s);
  const out = [];
  const re = /(?:^|[^\w$.])function\s+(\w+)\s*\(/g;
  /* Assignment lifted out of the condition: biome's lint floor rejects `while ((m = re.exec(...)))`,
     and it is right that the idiom hides a mutation inside a test. Same iteration, stated. */
  let m = re.exec(mask);
  for (; m !== null; m = re.exec(mask)) {
    const shut = paramListClose(mask, re.lastIndex);
    if (shut < 0) continue;
    const open = mask.indexOf('{', shut);
    if (open < 0) continue;
    let d = 0;
    for (let j = open; j < mask.length; j++) {
      const ch = mask[j];
      if (ch === '{') d++;
      else if (ch === '}') {
        d--;
        if (d === 0) {
          /* Params come from the mask too, and only the plain identifiers — a destructured or
             defaulted parameter is not something `return_param` can reason about, so it is simply
             absent from the list and the matcher declines rather than guesses. */
          const params = mask
            .slice(re.lastIndex, shut)
            .split(',')
            .map((p) => p.trim())
            .filter((p) => /^\w+$/.test(p));
          out.push({ fn: m[1], open, close: j, params, line: s.slice(0, m.index).split('\n').length });
          break;
        }
      }
    }
  }
  return out;
}

/* Replace ONE function's body with an empty one. Returns null when the body is already empty — an
   empty function cannot be emptied, and reporting it as "survived" would be a free false positive on
   every no-op stub in the file. */
/* ── THE DESCARTES OPERATOR SET ──────────────────────────────────────────────────────────────
   Descartes' DEFAULT_MUTATION_OPERATORS: void, null, empty, true, false, 0, 1, "" plus typed
   variants. JS has no static types, so every operator is APPLICABLE to every function and the tests
   decide — a `return []` on a function whose caller does arithmetic simply gets noticed.

   ⚠️ THE VERDICT RULE IS NOT "the empty body survived". Descartes' MethodClassification: a function is
   PSEUDO-TESTED iff EVERY applicable extreme mutant survives; if some survive and some are killed it
   is PARTIALLY-TESTED. The first version of this tool used the empty body alone and called that
   pseudo-tested, which OVER-REPORTS — a function whose body can be emptied unnoticed but whose
   `return 1` is caught does have some assertion behind it. */
export const EXTREME_OPS = [
  { name: 'empty', body: '' },
  { name: 'return null', body: ' return null; ' },
  { name: 'return 0', body: ' return 0; ' },
  { name: 'return 1', body: ' return 1; ' },
  { name: "return ''", body: " return ''; " },
  { name: 'return true', body: ' return true; ' },
  { name: 'return false', body: ' return false; ' },
  { name: 'return []', body: ' return []; ' }
];

/* Replace a function's body with an arbitrary replacement. */
export function replaceBody(src, b, replacement) {
  const inner = stripNonCode(src).slice(b.open + 1, b.close);
  if (!inner.trim()) return null; // nothing to replace — see emptyBody
  return src.slice(0, b.open + 1) + replacement + src.slice(b.close);
}

/* Descartes' classification from a set of per-operator verdicts.
   PURE, because it is the whole point of the change and must be pinned. */
/* ── THE COVERAGE LEG, which this tool was missing entirely ──────────────────────────────────
   Descartes' rule has TWO conditions: a function is pseudo-tested iff it is COVERED **and** every
   applicable extreme mutant survives. A function no test ever calls has all its mutants survive
   TRIVIALLY — that is NOT-COVERED, a different and much cheaper finding.

   Measured on hrvdex-dsp.js, 2026-08-11: of 18 functions this tool called pseudo-tested, SIXTEEN were
   never executed at all. The honest rate was 2/37 = 5.4 %, not 48.6 %. Every "outlier" the earlier
   runs reported was mostly this.

   It also dissolves an apparent corroboration. c8 reporting hrvdex as the fleet's least-executed file
   looked like a second instrument confirming pseudo-testedness. It was the SAME FACT — "these
   functions are not executed" — read twice, and counting it as independent support was wrong.

   Coverage is per-function from c8's Istanbul-shaped report, and it is scoped to THE GROUP UNDER
   TEST: a function covered only by some other group is not reachable by this run's mutants either, so
   the two must use the same filter or the classification is incoherent. */
export function classifyDescartes(verdicts, executions) {
  if (!(executions > 0)) return 'not-covered';
  return classifyExtreme(verdicts);
}

/* ── DESCARTES' STOP-MATCHERS, ported rather than rediscovered one crash at a time ───────────
   Descartes ships 16 matchers naming method shapes it refuses to mutate. This tool met the first of
   them by accident: `function f() { return null; }` under the `return null` operator splices to
   BYTE-IDENTICAL source, the suite passes because nothing was mutated, and that vacuous pass scores
   as "survived". That is Descartes' `constant` matcher, and the reason it exists is exactly the
   reason the byte-identical guard was needed — the mutant of a trivial accessor is equivalent to it.

   ⚠️ THE SCOPE DIFFERS FROM THE BYTE-IDENTICAL GUARD, and the difference is the whole point of
   porting the list. The guard SKIPS one operator; Descartes EXCLUDES THE FUNCTION. Those come apart
   when the skipped operator is the only applicable one: skipping leaves the function with an EMPTY
   outcome set, and an empty outcome set is not a verdict. This file used to score that case as
   `noticed` — crediting a function as TESTED on the strength of an experiment that never ran. A
   function with nothing to mutate must produce NO REPORT ENTRY at all, in either direction.

   A trivial function's pseudo-testedness carries no information: `return this._x;` survives every
   extreme mutant that happens to return the same shape, and no assertion you could add would change
   what the mutation means. Reporting them buries the real findings under accessors.

   Returns the matcher name (for the report) or null. Conservative by construction — anything it
   cannot recognise is NOT trivial, so the failure mode is running mutants that were not needed
   rather than silently dropping a real finding. */
export function trivialMatcher(src, b) {
  /* EMPTINESS is judged on the MASK — a body of nothing but comments has no behaviour to delete.
     Everything else is judged on the RAW text, because the mask blanks string literals outright:
     `return "x";` masks to `return    ;`, which is indistinguishable from a bare `return;` and made
     the string case decline. Reading raw is safe here only because every pattern below is fully
     anchored, so a trailing comment or any extra token declines rather than matching — the
     conservative direction. */
  const masked = stripNonCode(src)
    .slice(b.open + 1, b.close)
    .trim();
  if (!masked) return 'empty';
  const inner = src.slice(b.open + 1, b.close).trim();
  const params = b.params || [];
  const one = inner.replace(/;$/, '').trim();
  if (/^return\s+this$/.test(one)) return 'return_this';
  if (/^return(\s+(null|undefined|true|false|-?\d+(\.\d+)?|'[^']*'|"[^"]*"|`[^`]*`|\[\s*\]|\{\s*\}))?$/.test(one)) return 'constant';
  const mRet = /^return\s+(\w+)$/.exec(one);
  if (mRet && params.includes(mRet[1])) return 'return_param';
  const mSet = /^this\.\w+\s*=\s*(\w+)$/.exec(one);
  if (mSet && params.includes(mSet[1])) return 'setter';
  const mGet = /^return\s+this\.\w+$/.exec(one);
  if (mGet) return 'getter';
  return null;
}

export function classifyExtreme(verdicts) {
  const v = verdicts.filter((x) => x !== undefined);
  if (!v.length) return 'not-applicable';
  /* AN INVALID RUN CAN NEITHER SURVIVE NOR BE KILLED. It is checked before the two `every` tests
     because those read it as the opposite of what it is: `every(survived)` would drop it silently
     and `every(killed)` would count it as an assertion that fired. One invalid run leaves the
     function UNMEASURED — the other operators cannot say whether the body matters, since the
     operator that would have decided it never ran. */
  if (v.includes('invalid')) return 'invalid-run';
  if (v.every((x) => x === 'survived')) return 'pseudo-tested';
  if (v.every((x) => x === 'killed')) return 'tested';
  return 'partially-tested';
}

/* ⚠️ THE PREDICATE IS EXPORTED BECAUSE THE EXPRESSION IT REPLACES WAS UNPINNABLE. `ok: !err` lived
   inside the promise, so no selftest could reach it, and the bug Shrike 440 names at A1 survived 30
   selftests for that reason alone. Pure: it reads one `execFile` error object and one stdout string.

   `execFile` reports an EXIT STATUS as a NUMBER and a SPAWN FAILURE as a STRING errno (`ENOENT`,
   `EACCES`). `verdictFromExit` reads a number or null, and its `no-exit` arm is written for exactly
   the child that never started — so a string errno normalises to null and the errno rides in the
   reason, rather than the run borrowing the timeout story for a missing binary. */
export function outcomeOf(err, stdout) {
  const out = String(stdout || '');
  const signal = err && err.signal ? err.signal : null;
  const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
  const errno = err && typeof err.code === 'string' ? err.code : null;
  const cls = verdictFromExit(code, signal, out);
  const invalid = cls.verdict === 'INVALID';
  return {
    ok: cls.verdict === 'SURVIVED',
    invalid,
    reason: invalid ? cls.reason + (errno ? ':' + errno : '') : null,
    out,
    code,
    signal
  };
}

export function emptyBody(src, b) {
  /* Emptiness is judged on the masked text: a body containing only comments has no behaviour to
     delete, so emptying it is a guaranteed survivor and a free false positive. */
  const inner = stripNonCode(src).slice(b.open + 1, b.close);
  if (!inner.trim()) return null;
  return src.slice(0, b.open + 1) + src.slice(b.close);
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && has('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
if (IS_MAIN && has('--selftest')) {
  let pass = 0,
    fail = 0;
  /* TWO helpers, deliberately. The first version had only a boolean `ok(name, cond, detail)` and I
     called it as `ok(name, actual, expected)` — so `ok('…', 'a,b,noop', 'a,b,noop')` passed for ANY
     non-empty string, and two real assertions ("returns null", "length 0") FAILED because null and 0
     are falsy. Three vacuous passes and two false failures from one overloaded helper. */
  const ok = (n, c, d) => {
    if (c) {
      pass++;
      console.log('  ✓ ' + n + (d ? '  — ' + d : ''));
    } else {
      fail++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };
  const eq = (n, actual, expected) => {
    const a = typeof actual === 'object' ? JSON.stringify(actual) : String(actual);
    const e = typeof expected === 'object' ? JSON.stringify(expected) : String(expected);
    if (a === e) {
      pass++;
      console.log('  ✓ ' + n);
    } else {
      fail++;
      console.log('  ✗ ' + n + '  — got ' + a + ' · want ' + e);
    }
  };
  const SRC = ['function a(x) {', '  if (x) { return 1; }', '  return 2;', '}', 'function b() { return 3; }', 'function noop() {}'].join('\n');
  const B = functionBodies(SRC);
  eq('every declaration is found', B.map((x) => x.fn).join(','), 'a,b,noop');
  eq('…with its line number', B[0].line, 1);
  const ea = emptyBody(SRC, B[0]);
  // ── the verdict object: every status pinned through the REAL decision, and validated ──
  const gv = (f) => gateVerdict({ file: 'x.js', known: ['p'], now: ['p'], scored: 10, excluded: 2, voided: false, commit: null, at: '2026-09-22T00:00:00Z', ...f });
  ok(
    'verdict · no new pseudo-tested ⇒ PASS, reason null, population an equality',
    gv({}).status === 'PASS' && gv({}).reason === null && gv({}).population.checked + gv({}).population.excluded === gv({}).population.eligible
  );
  ok('verdict · a NEW pseudo-tested function ⇒ FAIL naming it', gv({ now: ['p', 'q'] }).status === 'FAIL' && /q/.test(gv({ now: ['p', 'q'] }).reason));
  ok('verdict · a file absent from the baseline ⇒ NOT_APPLICABLE (unmeasured, not a pass), result null', gv({ known: null }).status === 'NOT_APPLICABLE' && gv({ known: null }).result === null);
  ok('verdict · a surviving canary ⇒ UNKNOWN, never PASS', gv({ voided: true }).status === 'UNKNOWN');
  ok('verdict · a fixed function is reported, not counted against', gv({ known: ['p', 'r'] }).status === 'PASS' && gv({ known: ['p', 'r'] }).result.fixed.join(',') === 'r');
  ok('verdict · the sample the adoption gate reads validates under verdict.js', Verdict.validate(verdictSample()).ok);
  ok('a multi-line body is emptied', ea.includes('function a(x) {}'), JSON.stringify(ea.split('\n')[0]));
  ok('…and the REST of the file is untouched', ea.includes('function b() { return 3; }'));
  ok('a one-line body is emptied without corrupting the line', emptyBody(SRC, B[1]).includes('function b() {}'));
  /* An already-empty body must be SKIPPED, not reported. Emptying it changes nothing, so it would
     survive every run and read as a pseudo-tested function that is merely a stub. */
  eq('an ALREADY-EMPTY body returns null rather than a free false positive', emptyBody(SRC, B[2]), null);
  ok('a nested brace does not end the body early', functionBodies(SRC)[0].close > SRC.indexOf('return 2;'));
  ok(
    'the emptied source still parses',
    (function () {
      try {
        new Function(ea);
        return true;
      } catch (_) {
        return false;
      }
    })()
  );
  /* Shrike 871 S2 */
  const DS = 'function g({ a, b } = {}, c = { d: 1 }) { return a + c.d; }';
  const dsB = functionBodies(DS)[0];
  eq('871 S2 · a destructured parameter does not open the body', DS.slice(dsB.open, dsB.close + 1), '{ return a + c.d; }');
  eq('871 S2 · …so the splice lands in the body, not the signature', replaceBody(DS, dsB, ' return null; '), 'function g({ a, b } = {}, c = { d: 1 }) { return null; }');
  eq('871 S2 CONTROL · plain parameters still read as before', functionBodies('function h(x, y) { return x; }')[0].params.join(','), 'x,y');
  eq('871 S2 · a parenthesised default does not close the list early', functionBodies('function k(a = (1), b) { return b; }')[0].params.join(','), 'b');
  /* Shrike 871 F1 */
  const RP = ratchetPopulation([
    { fn: 'a', verdict: 'pseudo-tested' },
    { fn: 'b', verdict: 'tested' },
    { fn: 'c', verdict: 'partially-tested' },
    { fn: 'd', verdict: 'excluded' },
    { fn: 'e', verdict: 'invalid-run' },
    { fn: 'f', verdict: 'not-reached' }
  ]);
  eq('871 F1 · the ratchet population comes from every ledger row', JSON.stringify(RP), JSON.stringify({ now: ['a'], scored: 3, excluded: 2 }));
  eq(
    '871 F1 · the ratchet reads the ledger, never the buckets of this pass',
    /const R = ratchetPopulation\(ledgerA\.values\(\)\);/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')) &&
      !/const now = pseudo\.map/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')),
    true
  );
  eq('no functions in an empty source', functionBodies('').length, 0);
  eq('…nor in a source with no function declarations', functionBodies('const f = (a) => a + 1;').length, 0);
  /* The arrow-const limitation, stated as a test so it cannot be forgotten: `const f = () => {}` is
     invisible to this tool. It is THIS tool's limitation alone: probe-equivalence's functionRange
     resolves arrow consts since §8 (MUTATION-PROGRAM-FOLLOWUPS). Any population this tool surveys
     (§11's 543 functions, and the 24 pseudo-tested among them) therefore excludes every arrow const. */
  eq('an ARROW CONST is not found — a known limitation of this tool', functionBodies('const rmssd = (a) => { return a; };').length, 0);

  /* ── DESCARTES' STOP-MATCHERS ─────────────────────────────────────────────────────────────── */
  const TRIV = [
    'function c() { return null; }',
    'function s() { return "x"; }',
    'function z() { return 0; }',
    'function arr() { return []; }',
    'function self() { return this; }',
    'function idp(v) { return v; }',
    'function setx(v) { this.x = v; }',
    'function getx() { return this.x; }',
    'function real(a) { return a * 2 + 1; }'
  ].join('\n');
  const TB = functionBodies(TRIV);
  const mat = (n) =>
    trivialMatcher(
      TRIV,
      TB.find((b) => b.fn === n)
    );
  eq('a constant-returning function is EXCLUDED (Descartes `constant`)', mat('c'), 'constant');
  eq('…string literal too', mat('s'), 'constant');
  eq('…and 0, which a truthiness check would have missed', mat('z'), 'constant');
  eq('…and the empty array', mat('arr'), 'constant');
  eq('`return this` is excluded', mat('self'), 'return_this');
  eq('a function returning its own parameter unchanged is excluded', mat('idp'), 'return_param');
  eq('a setter is excluded', mat('setx'), 'setter');
  eq('a getter is excluded', mat('getx'), 'getter');
  /* The matcher must DECLINE on anything with real behaviour, or the tool silently stops looking at
     the code it exists to examine. Over-running mutants is the acceptable failure; under-reporting a
     pseudo-tested function is not. */
  eq('a function with actual behaviour is NOT excluded', mat('real'), null);
  eq('…nor is one that merely mentions a parameter it does not return', trivialMatcher('function f(v) { return v.length; }', functionBodies('function f(v) { return v.length; }')[0]), null);
  eq('…nor is `return notAParam` — the identifier must be in the signature', trivialMatcher('function f(a) { return glob; }', functionBodies('function f(a) { return glob; }')[0]), null);

  /* ── THE EMPTY OUTCOME SET ────────────────────────────────────────────────────────────────── */
  eq('a covered function with NO applicable operator is not-applicable', classifyDescartes([], 5), 'not-applicable');
  eq('…and not-applicable is NOT one of the three verdicts, so it cannot be filed as tested', ['pseudo-tested', 'partially-tested', 'tested'].includes(classifyDescartes([], 5)), false);
  eq('an uncovered function is not-covered whatever its verdicts say', classifyDescartes(['survived', 'survived'], 0), 'not-covered');
  eq('…even when every mutant was killed — coverage is checked FIRST', classifyDescartes(['killed'], 0), 'not-covered');
  eq('covered + all survived is pseudo-tested', classifyDescartes(['survived', 'survived'], 1), 'pseudo-tested');
  eq('covered + mixed is partially-tested', classifyDescartes(['survived', 'killed'], 1), 'partially-tested');
  eq('covered + all killed is tested', classifyDescartes(['killed', 'killed'], 1), 'tested');

  /* The byte-identical splice, which is the same fact as the `constant` matcher seen from the other
     side: the operator and the body coincide, so the "mutant" is the original. */
  const IDENT = 'function c() { return null; }';
  eq(
    'splicing `return null` into a body that IS `return null` yields identical source',
    replaceBody(IDENT, functionBodies(IDENT)[0], ' return null; ').replace(/\s+/g, ' '),
    IDENT.replace(/\s+/g, ' ')
  );

  ok(
    '§1: the resume default resolves within a declared state candidate',
    stateDirs(ROOT).some((d) => resolveStatePath(ROOT, 'levela-x.jsonl').startsWith(d)),
    resolveStatePath(ROOT, 'levela-x.jsonl')
  );

  /* ── Shrike 440 · A RUN THE HARNESS COULD NOT PERFORM IS NOT A KILL ────────────────────────────
     Every leg below is a real comparison through `eq`, never a truthy condition: the helper note
     twelve screens up records what an `ok(name, actual, expected)` call cost this file once. */
  /* `Array.prototype.join` renders null as an EMPTY STRING, so a key built with a bare join reads
     "no reason" and "reason absent" the same way. `String(null)` is the whole fix. */
  const K = (o) => [o.ok, o.invalid, String(o.reason)].join('|');
  /* A plain green suite. The only arm that may read `ok`. */
  eq('440 · exit 0 is a SURVIVOR and nothing else', K(outcomeOf(null, 'group x\n  ✓ a\n')), 'true|false|null');
  /* A1 · the four failures `ok: !err` used to fold into one. */
  eq('440 A1 · a non-zero exit WITH assertion output is a kill', K(outcomeOf({ code: 1 }, '  ✕ [oxydex-dsp] a\n')), 'false|false|null');
  eq('440 A1 · a non-zero exit with NO assertion output is INVALID, not a kill', K(outcomeOf({ code: 2 }, '')), 'false|true|no-output');
  {
    /* A new test must refuse the old verdicts: it can kill a mutant that the ledger calls a survivor. */
    const root = mkdtempSync(join(tmpdir(), 'xmt-key-'));
    mkdirSync(join(root, 'tests'));
    mkdirSync(join(root, 'tools'));
    writeFileSync(join(root, 'tests', 'a.js'), 'one');
    writeFileSync(join(root, 'clock.js'), 'one');
    const key = (over) => resumeKeyA({ root, file: 'f.js', group: 'g', src: 's', bodies: 2, ...over });
    const k0 = key();
    eq('CONTROL: the same inputs give the same resume identity', key(), k0);
    eq('a changed source moves the resume identity', key({ src: 't' }) !== k0, true);
    writeFileSync(join(root, 'tests', 'a.js'), 'two');
    const k1 = key();
    eq('a changed test moves the resume identity', k1 !== k0, true);
    writeFileSync(join(root, 'clock.js'), 'two');
    eq('a changed second module moves the resume identity', key() !== k1, true);
    rmSync(root, { recursive: true, force: true });
  }
  eq('440 A1 · a spawn that produced no child names its errno', K(outcomeOf({ code: 'ENOENT' }, '')), 'false|true|no-exit:ENOENT');
  eq('440 A1 · an EACCES spawn carries ITS errno, not a borrowed one', K(outcomeOf({ code: 'EACCES' }, '')), 'false|true|no-exit:EACCES');
  /* A2 · the timeout. The harness kills with SIGTERM, and a run with assertion output already
     flushed is still not a measurement — the signal decides before the output test. */
  eq('440 A2 · a SIGTERM timeout is INVALID', K(outcomeOf({ code: null, signal: 'SIGTERM' }, '')), 'false|true|timeout');
  eq('440 A2 · …even when the dying run had already printed a mark', K(outcomeOf({ code: null, signal: 'SIGTERM' }, '  ✓ a\n')), 'false|true|timeout');
  eq('440 A2 · a SIGKILL watchdog kill is INVALID too', K(outcomeOf({ code: null, signal: 'SIGKILL' }, '  ✓ a\n')), 'false|true|timeout');
  /* The classifier. An invalid run is checked BEFORE both `every` tests, which read it as its own
     opposite in each direction. */
  eq('440 · one invalid run leaves the function UNMEASURED', classifyExtreme(['invalid']), 'invalid-run');
  eq('440 · an invalid beside a kill is unmeasured, never tested', classifyExtreme(['killed', 'invalid']), 'invalid-run');
  eq('440 · an invalid beside a survivor is unmeasured, never pseudo-tested', classifyExtreme(['survived', 'invalid']), 'invalid-run');
  eq('440 CONTROL · every killed is still tested', classifyExtreme(['killed', 'killed']), 'tested');
  eq('440 CONTROL · every survived is still pseudo-tested', classifyExtreme(['survived', 'survived']), 'pseudo-tested');
  eq('440 CONTROL · an empty outcome set is still not-applicable', classifyExtreme([]), 'not-applicable');
  eq('440 · coverage is still read FIRST: an uncovered function is not-covered', classifyDescartes(['invalid'], 0), 'not-covered');
  eq('440 · a covered function with an invalid run is unmeasured', classifyDescartes(['invalid'], 3), 'invalid-run');
  /* A3 · a void names its own cause, and NOT_RUN is not UNKNOWN. */
  const vd = (f) => gateVerdict({ file: 'x.js', known: ['p'], now: ['p'], scored: 10, excluded: 2, voided: false, commit: null, at: '2026-09-22T00:00:00Z', ...f });
  eq('440 A3 · a void carries the reason it was given', vd({ voided: true, voidReason: 'the canary could not run (timeout)' }).reason, 'the canary could not run (timeout)');
  eq('440 A3 · …and that void is UNKNOWN', vd({ voided: true, voidReason: 'x' }).status, 'UNKNOWN');
  eq('440 A3 CONTROL · a void with no reason keeps the canary sentence', /the canary survived/.test(vd({ voided: true }).reason), 'true');
  eq('440 A3 · a baseline that never ran is NOT_RUN', vd({ notRun: 'the baseline run could not be performed (no-exit:ENOENT)' }).status, 'NOT_RUN');
  eq('440 A3 · NOT_RUN examined nothing, so checked is 0', vd({ notRun: 'y' }).population.checked, '0');
  eq('440 A3 · NOT_RUN keeps every eligible body in excluded', vd({ notRun: 'y' }).population.excluded, '12');
  eq('440 A3 · NOT_RUN outranks a void: the run never started', vd({ notRun: 'y', voided: true, voidReason: 'z' }).status, 'NOT_RUN');
  ok('440 A3 · every void verdict validates under verdict.js', Verdict.validate(vd({ voided: true, voidReason: 'x' })).ok, 'UNKNOWN');
  ok('440 A3 · every NOT_RUN verdict validates under verdict.js', Verdict.validate(vd({ notRun: 'y' })).ok, 'NOT_RUN');
  /* A3 · the exits. The lane carried its own status→exit map and answered 3 where every other
     adopter answers 2, so the map is now `verdict-exit.mjs` and this leg holds it there. */
  /* ⚠️ A LEG THAT SEARCHES THIS FILE FOR A STRING IT SPELLS MATCHES ITSELF — it then passes while
     the code it guards is unchanged. The CLI lane lives BELOW this block, so narrowing the read is
     not the fix either (it made the first of these legs vacuous in the other direction). The needle
     is BUILT from pieces, so this line does not contain the text it looks for. */
  const cliSrc = readFileSync(join(ROOT, 'tools/extreme-mutate.mjs'), 'utf8');
  eq('440 A3 · every refusal in the CLI lane exits through the shared map', String((cliSrc.match(/process\.exit\(exitFor\(/g) || []).length >= 6), 'true');
  eq('440 A3 · no refusal answers the old hand-rolled 3', cliSrc.includes('process.exit(' + '3)'), 'false');
  eq('440 A3 · ONE place links node_modules, and it records the errno', String((cliSrc.match(/symlinkSync\(/g) || []).length), '1');
  eq('440 A3 · both worker trees are prepared through it', String((cliSrc.match(/linkModules\(d\)/g) || []).length), '2');
  eq('440 A3 · UNKNOWN and NOT_RUN both exit 2 — the run could not look', [exitFor('UNKNOWN', { couldNotLook: true }), exitFor('NOT_RUN', { couldNotLook: true })].join(','), '2,2');
  eq('440 A3 CONTROL · a FAIL still exits 1 and a PASS still exits 0', [exitFor('FAIL'), exitFor('PASS'), exitFor('NOT_APPLICABLE')].join(','), '1,0,0');
  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && !has('--selftest')) {
  /* THE TWO ROOT READINGS (§3 and §6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). A run scores the
     source and the baseline of one checkout, and it writes the tracked canary and baseline files there.
     A run launched from another worktree would pass or move a tree nobody asked about, so it refuses
     with exit 2. `--selftest` and `--verdict-sample` judge no tree and keep their reach. */
  judgeRootOrDie(import.meta.url);
  const file = opt('--file', '');
  const group = opt('--group', '');
  const resumePathA = process.argv.includes('--resume')
    ? opt('--resume-file', '') || resolveStatePath(ROOT, 'levela-' + String(opt('--file', 'x')).replace(/[^A-Za-z0-9]+/g, '-') + '.jsonl') /* §1 */
    : null;
  const jobsWanted = Math.max(1, Number(opt('--jobs', String((await import('node:os')).cpus().length))) || 1);
  if (!file || !group) {
    console.error('usage: node tools/extreme-mutate.mjs --file <dsp.js> --group <test group filter> [--jobs N] [--json]');
    process.exit(2);
  }
  const src = readFileSync(join(ROOT, file), 'utf8');
  let bodies = functionBodies(src).filter((b) => emptyBody(src, b) !== null);
  if (!bodies.length) {
    console.error('no non-empty function bodies found in ' + file);
    process.exit(2);
  }

  /* A REFUSAL NAMES THE CODE IT REFUSED UNDER. The hash was read inside the `--baseline` lane, after
     every refusal above it had already published `commit: null` — and `gateVerdict` then explains a
     null hash as "not run inside a git checkout", which was false for each of them. One definition,
     read before the first refusal. */
  const gitShort = (() => {
    try {
      return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    } catch (_) {
      return null;
    }
  })();

  /* ⚠️ SEVEN REFUSALS, ONE MAP. Each site below and five more downstream answered a hand-rolled 3,
     which no other adopter in the repo uses, so a caller reading exit codes across tools met a
     status vocabulary of its own here. They all mean ONE thing — the run could not look — and
     `tools/verdict-exit.mjs` already names it: UNKNOWN and NOT_RUN both exit 2.

     🔴 ONE EXPRESSION USED TO DECIDE EVERY KILL (Shrike 440, A1 high and A2 medium).
     `ok: !err` read a non-zero exit, a 600 s timeout, a spawn that produced no child and a stdout
     overflow as the same thing, and the only consumer asked `res.ok ? 'survived' : 'killed'`. So a
     worker whose `node_modules` symlink failed reported every function in the file as TESTED, and
     the run exited 0. A RUN THE HARNESS COULD NOT PERFORM MEASURED NOTHING (∅): it is INVALID,
     never a kill. The discriminator is the one `mutate.mjs` already owns and pins in its own
     selftest, so this tool reads it rather than growing a second copy that can disagree. */
  const run = (dir) =>
    new Promise((res) => {
      execFile(process.execPath, [join(dir, 'tests/run-tests.mjs'), '--group=' + group], { cwd: dir, timeout: 600000, maxBuffer: 1 << 24 }, (err, stdout) => res(outcomeOf(err, stdout)));
    });

  /* The baseline first: a red suite makes every emptied body look "noticed" and the whole run reads
     as a clean bill of health. Same refusal as killcheck. A baseline that could not RUN is a third
     state, and it used to print the red-suite sentence — sending its reader to fix a suite that
     may be perfectly green. */
  const base = await run(ROOT);
  if (base.invalid) {
    console.error('✗ BASELINE COULD NOT RUN (' + base.reason + ') — nothing was measured. This is not a red suite.');
    if (has('--json'))
      console.log(
        JSON.stringify(
          gateVerdict({
            file,
            known: null,
            now: [],
            scored: 0,
            excluded: 0,
            voided: false,
            commit: gitShort,
            notRun: 'the baseline run of group ' + group + ' could not be performed (' + base.reason + ') — nothing was measured'
          })
        )
      );
    process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
  }
  if (!base.ok) {
    console.error('✗ BASELINE IS RED — every function would read as tested. Fix the suite first.');
    if (has('--json'))
      console.log(
        JSON.stringify(
          gateVerdict({
            file,
            known: null,
            now: [],
            scored: 0,
            excluded: 0,
            voided: false,
            commit: gitShort,
            notRun: 'the baseline run of group ' + group + ' is RED — every emptied body would read as noticed'
          })
        )
      );
    process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
  }

  /* ── THE CANARY ──────────────────────────────────────────────────────────────────────────────
     A green baseline proves the suite PASSES. It does not prove a mutation is DETECTED, and those are
     different claims. The failure this guards is specific and has already happened twice in this
     toolchain: a worker that resolves back to the real repo runs the UNMUTATED file, every mutant
     "survives", and the tool reports EVERY FUNCTION PSEUDO-TESTED — which reads as a dramatic finding
     rather than as a broken instrument.

     So one function known to be NOTICED is emptied first and must still be noticed. It is learned on
     the first run (the first noticed function) and re-verified on every run after, exactly as
     mutate.mjs's canary works. A canary that survives VOIDS the run rather than degrading it: a
     number produced under that doubt is not evidence. */
  /* A WORKER TREE THAT COULD NOT BE PREPARED IS NOT A WORKER TREE. The `node_modules` symlink was
     made inside `catch (_) {}` at both sites, so a failed link left a tree in which `run-tests.mjs`
     cannot resolve a dependency — every mutant then "failed", every failure read as a kill, and the
     file reported clean (Shrike 440, A3). EEXIST is the benign case and the only one: the link is
     already there. Every other errno is recorded by name, and the run voids rather than reporting a
     number measured in a tree that cannot run the suite. */
  const prepFailures = [];
  /* ONE ERRNO PER KIND, WITH ITS COUNT. The first form joined 25 identical `ENOENT`s into a line a
     reader had to count by eye. */
  const prepSummary = () => {
    const by = {};
    for (const f of prepFailures) by[f.code] = (by[f.code] ?? 0) + 1;
    return Object.keys(by)
      .sort()
      .map((k) => k + ' ×' + by[k])
      .join(', ');
  };
  const linkModules = (d) => {
    try {
      symlinkSync(join(ROOT, 'node_modules'), join(d, 'node_modules'));
    } catch (e) {
      const code = (e && e.code) || 'UNKNOWN';
      if (code !== 'EEXIST') prepFailures.push({ dir: d, code });
    }
  };
  const CANARY_FILE = join(ROOT, 'tools/extreme-canaries.json');
  let canaries = {};
  try {
    canaries = JSON.parse(readFileSync(CANARY_FILE, 'utf8'));
  } catch (_) {
    /* absent on the first ever run — it is learned below */
  }
  const canaryName = canaries[file];
  let canaryState = 'NONE';
  if (canaryName) {
    const cb = bodies.find((b) => b.fn === canaryName);
    if (!cb) {
      console.error(`✗ CANARY GONE — ${canaryName} is no longer a function in ${file}. Delete its entry from tools/extreme-canaries.json deliberately, or fix the name.`);
      process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
    }
    const d = mkdtempSync(join(dirname(ROOT), '.extreme-canary-'));
    execFileSync('cp', [
      '-al',
      '--',
      ...readdirSync(ROOT)
        .filter((e) => !['.git', 'node_modules', 'coverage', '.nyc_output'].includes(e))
        .map((e) => join(ROOT, e)),
      d
    ]);
    linkModules(d);
    rmSync(join(d, file), { force: true });
    writeFileSync(join(d, file), replaceBody(src, cb, EXTREME_OPS[0].body));
    const cr = await run(d);
    rmSync(d, { recursive: true, force: true });
    /* THREE OUTCOMES, NOT TWO. `cr.ok ? 'FAILED' : 'PASSED'` read a canary that never ran as
       PASSED — the one state in which the canary proves nothing at all, and the state a broken
       worker tree produces. A canary that could not run voids the run exactly as a surviving one
       does, and says which of the two happened. */
    canaryState = cr.invalid ? 'INVALID' : cr.ok ? 'FAILED' : 'PASSED';
    if (canaryState === 'INVALID') {
      console.error(`✗ THE CANARY COULD NOT RUN (${cr.reason}) — emptying ${canaryName} was neither noticed nor missed.`);
      console.error('  The harness answered nothing, so every verdict this run would produce rests on an');
      console.error('  experiment that did not happen. Refusing to report a number.');
      if (has('--json'))
        console.log(
          JSON.stringify(
            gateVerdict({
              file,
              known: null,
              now: [],
              scored: 0,
              excluded: 0,
              voided: true,
              commit: gitShort,
              voidReason: 'the canary run on ' + file + ' could not be performed (' + cr.reason + ') — the harness answered nothing, so a clean ratchet would prove nothing'
            })
          )
        );
      process.exit(exitFor('UNKNOWN', { couldNotLook: true }));
    }
    if (canaryState === 'FAILED') {
      console.error(`✗ CANARY FAILED — emptying ${canaryName} was NOT noticed by the suite.`);
      console.error('  The harness is not detecting mutations, so every "pseudo-tested" verdict this run');
      console.error('  would produce is meaningless. Refusing to report a number. (Check that workers run');
      console.error('  their OWN tests/run-tests.mjs — resolving back to the repo is how this breaks.)');
      if (has('--json')) console.log(JSON.stringify(gateVerdict({ file, known: null, now: [], scored: 0, excluded: 0, voided: true, commit: gitShort })));
      process.exit(exitFor('UNKNOWN', { couldNotLook: true }));
    }
    process.stderr.write(`  canary PASSED — emptying ${canaryName} is noticed, so the harness detects mutations\n`);
  }

  /* ── PER-FUNCTION COVERAGE, same group filter as the mutants ────────────────────────────────
     Without this the tool cannot tell "nothing asserts on it" from "nothing calls it", and the second
     is both far more common and a different problem. Collected once, from c8's Istanbul-shaped
     report, before any mutant runs. */
  const covDir = join(dirname(ROOT), '.extreme-cov-' + process.pid);
  const executions = new Map();
  let coverageOK = false;
  try {
    /* ⚠️ `npx -y c8@10.1.2`, NOT node_modules/.bin/c8. c8 is deliberately NOT a devDependency here
       (#1163: adding it desynced package-lock.json and broke `npm ci`), so the repo runs it through npx
       exactly as `typecheck` runs tsc. Hardcoding the .bin path worked only on the machine where an
       earlier `--no-save` install had left it, and silently refused everywhere else. */
    execFileSync(
      'npx',
      /* 🔴 A TOOL BEING MUTATED MUST BE MEASURABLE. This c8 call hard-coded `--exclude=tools/**`,
         so Level A REFUSED on every file in that tree — correctly, since without per-function
         coverage "nothing calls this" is indistinguishable from "nothing asserts on this". The
         effect was that every guard there lived on hand-written cases only and could never be
         mutation-assessed: commit-shape (guards main), rebase-safe (prevents work loss), land-pr
         (merges PRs), and this programme's own stmt-delete.

         The exclusion is lifted ONLY when the subject is itself under tools/, and `--include` is
         set alongside because the repo's .c8rc.json restricts include to root `*.js` and c8 merges
         its config with these flags. Verified: the report goes from 0 tools files to 117, with
         commit-shape.mjs carrying 4 functions.

         ⚠️ `.c8rc.json` IS DELIBERATELY NOT TOUCHED. Its stated job is measuring the Dex SUITE as
         the baseline for a future floor ("NO THRESHOLD YET"), and folding 117 dev tools into that
         number would corrupt the baseline it exists to establish. This report is ephemeral — a
         temp dir, removed a few lines below — so it changes no shared measurement. */
      (/^tools[\\/]/.test(file)
        ? ['-y', 'c8@10.1.2', '--reporter=json', '--report-dir=' + covDir, '--exclude=tests/**', '--include=tools/*.mjs', '--all']
        : ['-y', 'c8@10.1.2', '--reporter=json', '--report-dir=' + covDir, '--exclude=tests/**', '--exclude=tools/**']
      ).concat([process.execPath, join(ROOT, 'tests/run-tests.mjs'), '--group=' + group]),
      { cwd: ROOT, stdio: 'ignore', timeout: 600000 }
    );
  } catch (_) {
    /* fall through — handled below */
  }
  try {
    const rep = JSON.parse(readFileSync(join(covDir, 'coverage-final.json'), 'utf8'));
    const key = Object.keys(rep).find((k) => k.endsWith('/' + file) || k.endsWith('\\' + file));
    if (key) {
      const e = rep[key];
      for (const [fid, meta] of Object.entries(e.fnMap || {})) executions.set(meta.name, e.f[fid] || 0);
      coverageOK = executions.size > 0;
    }
    rmSync(covDir, { recursive: true, force: true });
  } catch (_) {
    rmSync(covDir, { recursive: true, force: true });
  }
  if (!coverageOK) {
    /* FAIL CLOSED. Without coverage every uncovered function would be reported as pseudo-tested — the
       exact conflation this leg exists to prevent, and it inflated hrvdex from 5.4 % to 48.6 %. */
    console.error('✗ NO PER-FUNCTION COVERAGE for ' + file + ' — refusing to classify.');
    console.error('  Without it, "nothing calls this" is indistinguishable from "nothing asserts on this",');
    console.error('  and the first is far more common. Check that npx c8 runs and that the group filter is right.');
    process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
  }
  const reached = [...executions.values()].filter((n) => n > 0).length;
  process.stderr.write('  coverage: ' + reached + '/' + executions.size + ' functions executed by --group=' + group + '\n');
  /* ⚠️ THE SCOPE IS PART OF THE FINDING, and it is easy to read past. "0 executions" means "no test in
     THIS GROUP calls it" — never "dead code", and not even "the suite does not cover it". Measured
     2026-08-11: hrvdex fmtClock/fmtDate/fmtDateTime read 0 under --group=hrvdex-dsp and are in fact
     executed 2/2/1 times, by a group named `Clock Contract §5 …` that the filter does not select. The
     filter scopes by the FILE's name; the tests that reach a file are named after the CONTRACT they
     pin. So a not-reached count is an upper bound on what the suite leaves unguarded, and the sweep's
     kill verdicts inherit the same bound — a mutant is only ever offered to this group's tests.

     Scoping coverage and mutants to the SAME group is still right: classifying against tests that were
     never run would be worse. But the number must be reported with its scope attached.

     ⚠️ AND THE LANE IS THE SECOND HALF OF THE SCOPE. c8 instruments the NODE lane. The browser
     render-coverage rigs boot real bundles in iframes, which c8 cannot see at all, so a function
     exercised only there reads 0 here. MEASURED by the tests/ session, 2026-08-11, by hooking the
     assignment inside the rigs: hrvdex `getFilteredRows` 25 calls, `_hrvUpdateExportHint` 5,
     `restoreHRVRows` 1 — all three reported 0 executions by c8. They are covered; the instrument is
     blind. So NOT-REACHED means "no node-lane test in this group calls it" and NEVER "dead code":
     for those three the action is a browser-lane assertion, not deletion. */
  /* NON-VACUITY, and it FAILS CLOSED. If the selected group reaches NOTHING in this file, every
     function would report 0 executions and the honest answer is NOT MEASURED, not "nothing is
     covered". A filter that matches no relevant test reads exactly like a suite that asserts nothing —
     the same shape as `pytest` without `--cov` printing `N passed` and never evaluating the floor.

     ⚠️ THE CANARY USUALLY FIRES FIRST, and this guard exists for the case where it cannot. A learned
     canary is a function IN THIS FILE, so a group that reaches nothing here also fails to notice the
     canary and the run already refuses — I tried to demonstrate this guard with --group=docs-ledger
     and got the canary refusal instead. But a canary is LEARNED on the first successful run, so the
     first run of any new file has none, and that is exactly when a filter typo is most likely. */
  if (reached === 0) {
    console.error('✗ --group=' + group + ' REACHES NOTHING in ' + file + ' — refusing to classify.');
    console.error('  Zero of ' + executions.size + ' functions were executed, which is indistinguishable from a filter typo.');
    console.error('  "not measured" is the honest answer here; "0 covered" would be a fabricated one.');
    process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
  }
  if (reached < executions.size) {
    process.stderr.write('  ⚠ ' + (executions.size - reached) + ' function(s) are NOT REACHED BY THIS NODE-LANE GROUP — an UPPER BOUND on what\n');
    process.stderr.write('    the suite leaves unguarded, twice over: another GROUP may reach them under a name this\n');
    process.stderr.write('    filter does not match, and the browser render LANE is invisible to c8 entirely.\n');
    process.stderr.write('    Measured: hrvdex getFilteredRows/_hrvUpdateExportHint/restoreHRVRows run 25/5/1 times\n');
    process.stderr.write('    in the render rigs and read 0 here. NOT-REACHED never means dead code.\n');
  }

  const jobs = Math.min(jobsWanted, bodies.length);
  const dirs = [];
  for (let w = 0; w < jobs; w++) {
    /* Hard links, beside the repo, invoking the worker's OWN runner — `run-tests.mjs` derives its
       root from import.meta.url, so a symlinked tree or the repo's own runner silently tests the
       UNMUTATED file. That cost two false clean runs while killcheck was being built. */
    const d = mkdtempSync(join(dirname(ROOT), '.extreme-'));
    execFileSync('cp', [
      '-al',
      '--',
      ...readdirSync(ROOT)
        .filter((e) => !['.git', 'node_modules', 'coverage', '.nyc_output'].includes(e))
        .map((e) => join(ROOT, e)),
      d
    ]);
    linkModules(d);
    dirs.push(d);
  }
  /* REFUSE BEFORE THE FIRST MUTANT, not in the baseline lane's tail: the plain measurement run never
     reaches that tail, and it is the run a reader trusts for the pseudo-tested list. */
  if (prepFailures.length) {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    console.error('✗ ' + prepFailures.length + ' worker tree(s) could not be prepared (' + prepSummary() + ') — they do not carry the repo node_modules.');
    console.error('  What the suite resolves there is not what this run intended, so nothing would be measured. Refusing to report a number.');
    if (has('--json'))
      console.log(
        JSON.stringify(
          gateVerdict({
            file,
            known: null,
            now: [],
            scored: 0,
            excluded: 0,
            voided: false,
            commit: gitShort,
            notRun:
              prepFailures.length + ' worker tree(s) could not be prepared (' + prepSummary() + ') — they do not carry the repo node_modules, so no mutant was tested under the tree this run intended'
          })
        )
      );
    process.exit(exitFor('NOT_RUN', { couldNotLook: true }));
  }

  const pseudo = [];
  const partial = [];
  const uncovered = [];
  const trivial = [];
  const noticedBodies = [];
  /* THE UNMEASURED POPULATION. A function whose mutants could not be run is neither scored nor
     trivially excluded: it is eligible and unmeasured, and it carries the reason why. Keeping it out
     of `noticed` is the whole repair; keeping it out of `trivial` is what lets a reader see that the
     coverage of this run was REDUCED rather than that the file is simpler than it is. */
  const unmeasured = [];
  const invalidByReason = {};
  let noticed = 0,
    next = 0,
    mutantsRun = 0;
  const FULL = has('--classify');
  /* ── PROGRESS AND RESUME. Level A runs for minutes to hours over a DSP and, until now, said
     nothing between its coverage header and its verdicts — so "is it working or wedged?" had no
     answer, and an interruption discarded every function it had already classified.

     The fingerprint covers the source, the group and the tests, so a ledger written against other code
     or an older suite is refused rather than merged. Unlike Level B this loop was ALREADY genuinely parallel (it
     awaits an async `run`), so the ETA divides by a job count that exists. */
  const keyOf = (b) => b.fn + '|' + b.line;
  const fpA = resumeKeyA({ root: ROOT, file, group, src, bodies: bodies.length });
  const ledgerA = new ResumeLedger(resumePathA || null, fpA).load();
  if (resumePathA && ledgerA.stale) process.stderr.write('  ⚠ resume ledger describes DIFFERENT inputs (source, group, tests, tools or a root module changed) — starting from zero\n');
  ledgerA.begin();
  const allBodies = bodies;
  bodies = bodies.filter((b) => !ledgerA.has(keyOf(b)));
  if (resumePathA && ledgerA.size) process.stderr.write('  ↻ resuming: ' + ledgerA.size + ' function(s) already classified, ' + bodies.length + ' to go\n');
  const jobsA = Math.max(1, Math.min(dirs.length, Math.max(1, bodies.length)));
  process.stderr.write('  ' + bodies.length + ' function(s) to classify across ' + jobsA + ' job(s)\n');
  let doneA = ledgerA.size;
  let ranA = 0;
  let secA = 0;
  const t0 = Date.now();
  const worker = async (w) => {
    const d = dirs[w];
    for (;;) {
      const i = next++;
      if (i >= bodies.length) return;
      const b = bodies[i];
      const bT0 = Date.now();
      /* EVERY operator, per Descartes — but SHORT-CIRCUIT on the first kill unless --classify.
         One killed operator already proves the function is not pseudo-tested, and most functions are
         killed by the first, so the average cost stays near 1 mutant rather than 8. The price: a
         short-circuited function reports as "noticed" without separating PARTIALLY-tested from fully
         tested. --classify runs the whole set and splits them. */
      /* TRIVIAL first, before coverage: an accessor is uninformative whether or not a test calls it,
         and Descartes excludes it from the population rather than filing it under a bucket. */
      const triv = trivialMatcher(src, b);
      if (triv) {
        trivial.push({ ...b, matcher: triv });
        if (!has('--json')) process.stderr.write('  · excluded      ' + b.fn.padEnd(28) + ' L' + String(b.line).padEnd(6) + ' Descartes stop-matcher: ' + triv + '\n');
        /* THE MATCHER IS PART OF THE ANSWER. `excluded` alone does not say which stop-matcher
           refused the function, and the known-answer fixture's expectation names one — so a resumed
           ledger that dropped it would turn a real comparison into an unobserved row. */
        ledgerA.record(keyOf(b), { fn: b.fn, line: b.line, verdict: 'excluded', matcher: triv });
        continue;
      }
      /* An UNCOVERED function needs no mutants at all: every one of them would survive trivially, so
         running eight is pure cost for a verdict already determined. */
      if (!(executions.get(b.fn) > 0)) {
        uncovered.push(b);
        if (!has('--json')) process.stderr.write('  ∅ not-reached   ' + b.fn.padEnd(28) + ' L' + b.line + '  — no test in this group calls it\n');
        ledgerA.record(keyOf(b), { fn: b.fn, line: b.line, verdict: 'not-reached' });
        continue;
      }
      const verdicts = [];
      const survivedOps = [];
      const invalidReasons = [];
      for (const op of EXTREME_OPS) {
        const mutated = replaceBody(src, b, op.body);
        if (mutated === null) continue;
        /* ⚠️ A SPLICE THAT CHANGED NOTHING MUST NEVER BE SCORED. A function whose body already IS the
           replacement — `function f() { return null; }` under the `return null` operator — produces
           byte-identical source, the suite passes because nothing was mutated, and that vacuous pass
           counts as "survived" and pushes the function toward PSEUDO-TESTED. A fabricated finding,
           failing silently and in the same direction as the brace bug did. */
        if (mutated === src) continue;
        rmSync(join(d, file), { force: true });
        writeFileSync(join(d, file), mutated);
        mutantsRun++;
        const res = await run(d);
        /* The three outcomes the classifier separates. `res.ok ? 'survived' : 'killed'` was the
           expression Shrike 440 names at A1: it scored a timeout, a spawn with no child and a
           stdout overflow as an assertion that fired. */
        const outcome = res.invalid ? 'invalid' : res.ok ? 'survived' : 'killed';
        verdicts.push(outcome);
        if (outcome === 'invalid') invalidReasons.push(op.name + ':' + res.reason);
        if (res.ok) survivedOps.push(op.name);
        /* BREAK ON A KILL, NEVER ON AN INVALID RUN. The old `!res.ok` ended the loop on a timeout
           and then classified the function on the one outcome that was not a measurement. */
        if (outcome === 'killed' && !FULL) break;
      }
      const verdict = classifyDescartes(verdicts, executions.get(b.fn) || 0);
      ledgerA.record(keyOf(b), { fn: b.fn, line: b.line, verdict });
      doneA++;
      secA += (Date.now() - bT0) / 1000;
      if (!has('--json')) {
        /* The mean is over the runs THIS process performed — a resumed ledger contributes
           verdicts but no timings, and folding its count into the denominator would report a
           per-run cost far below the real one. */
        ranA++;
        process.stderr.write(progressLine(doneA, allBodies.length, jobsA, secA / Math.max(1, ranA), verdict) + '\n');
      }
      if (verdict === 'pseudo-tested') {
        pseudo.push({ ...b, ops: survivedOps });
        if (!has('--json')) process.stderr.write('  ● PSEUDO-TESTED ' + b.fn.padEnd(28) + ' L' + String(b.line).padEnd(6) + ' all ' + verdicts.length + ' extreme mutants survived\n');
      } else if (verdict === 'partially-tested') {
        partial.push({ ...b, ops: survivedOps });
        if (!has('--json'))
          process.stderr.write('  ◐ partially     ' + b.fn.padEnd(28) + ' L' + String(b.line).padEnd(6) + survivedOps.length + '/' + verdicts.length + ' survived: ' + survivedOps.join(', ') + '\n');
      } else if (verdict === 'invalid-run') {
        /* NOT a pass, and not an exclusion either: the experiment was attempted and the harness
           could not answer. The reason travels with the row, because `unmeasured: 1` tells a reader
           nothing about whether to re-run on an idle box or to fix a worker tree. */
        unmeasured.push({ ...b, reasons: invalidReasons });
        for (const r of invalidReasons) {
          const why = r.slice(r.indexOf(':') + 1);
          /* A tally seed is a legal zero, so `?? 0` and never `|| 0`. */
          invalidByReason[why] = (invalidByReason[why] ?? 0) + 1;
        }
        ledgerA.record(keyOf(b), { fn: b.fn, line: b.line, verdict: 'invalid-run', reasons: invalidReasons });
        if (!has('--json')) process.stderr.write('  ⊘ unmeasured    ' + b.fn.padEnd(28) + ' L' + String(b.line).padEnd(6) + ' the harness could not answer: ' + invalidReasons.join(', ') + '\n');
      } else if (verdict === 'not-applicable') {
        /* Every operator was skipped, so nothing was ever run. NOT a pass — the previous code fell
           through to `noticed++` here and credited the function as tested on an experiment that did
           not happen. No report entry, and no denominator entry either. */
        trivial.push({ ...b, matcher: 'no-applicable-operator' });
        if (!has('--json')) process.stderr.write('  · excluded      ' + b.fn.padEnd(28) + ' L' + String(b.line).padEnd(6) + ' no applicable operator — not scored\n');
      } else {
        noticed++;
        noticedBodies.push(b);
        if (!has('--json')) process.stderr.write('  ○ noticed       ' + b.fn.padEnd(28) + ' L' + b.line + '\n');
      }
    }
  };
  await Promise.all(dirs.map((_, w) => worker(w)));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  const secs = (Date.now() - t0) / 1000;

  /* LEARN a canary from this run so the next one is guarded. The first NOTICED function is used —
     it is by definition one whose removal the suite detects. */
  if (!canaryName && noticed > 0) {
    /* From a function the suite ACTUALLY noticed. The old `bodies.find(b => !pseudo.includes(b))`
       would happily elect an uncovered or excluded function — one whose mutant was never run — as
       the canary, and a canary that cannot fail guards nothing. */
    const firstNoticed = noticedBodies[0];
    if (firstNoticed) {
      canaries[file] = firstNoticed.fn;
      try {
        writeFileSync(join(writeRootOrDie(import.meta.url), 'tools/extreme-canaries.json'), JSON.stringify(canaries, null, 2) + '\n');
        process.stderr.write(`  learned canary for ${file}: ${firstNoticed.fn} — the next run is guarded\n`);
      } catch (_) {}
    }
  }
  /* ZERO noticed is the signature of a broken harness, not of a catastrophically untested file. Say
     so rather than printing a spectacular and false result. */
  if (noticed === 0) {
    console.error('\n✗ NOT ONE function was noticed — every body could be deleted with the suite green.');
    console.error('  That is far more likely to be a broken harness than a real finding. Refusing to report.');
    process.exit(exitFor('UNKNOWN', { couldNotLook: true }));
  }

  pseudo.sort((a, b) => a.line - b.line);

  /* ── THE KNOWN-ANSWER CHECK — the fixture's expected verdicts, compared to this run ──────────
     `xmt-fixture.js` exists to give this tool one file whose correct answer is decided before the
     run. Its expected verdicts lived in its own comments and in audits/EXTREME-MUTATION-VALIDATION
     §2, where no run reads them, so a run could disagree with every one of them and still exit 0 —
     the same shape this whole programme hunts, inside the instrument built to validate it. The
     table is data now (`tools/xmt-ground-truth.mjs`) and the comparison runs here, BEFORE the
     ratchet branch that returns early on a file the baseline does not carry. A disagreement is a
     finding about THIS TOOL, so it exits non-zero in every mode.

     The observation comes from the resume ledger, not from the buckets: a resumed run contributes
     verdicts it did not compute this time, and reading the buckets would report those rows as
     unobserved and fail a run that measured everything. */
  if (file === XMT_FIXTURE) {
    const head = (() => {
      try {
        return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
      } catch (_) {
        return null;
      }
    })();
    const gt = groundTruthVerdict({ observed: ledgerA.values(), level: 'A', commit: head });
    if (has('--json')) console.log(JSON.stringify(gt));
    else process.stderr.write('  ground truth (tepna.verdict/1): ' + gt.status + (gt.reason ? ' — ' + gt.reason : '') + '\n');
    if (gt.status !== 'PASS') {
      console.error(`\n\u2717 ${file} is the KNOWN-ANSWER fixture, and this run disagrees with its table.`);
      for (const d of gt.result?.disagreed || []) console.error(`    ${d.id}  ${d.subject}: the table expects ${d.expect} and this run says ${d.got}`);
      for (const u of gt.result?.unobserved || []) console.error(`    ${u.id}  ${u.subject}: the table expects ${u.expect} and this run reported nothing`);
      for (const r of gt.result?.shapeRefused || []) console.error(`    ${r.id}  ${r.subject}: this run answered ${JSON.stringify(r.got)}, which is outside the level-A vocabulary`);
      console.error('  The fixture and its gate group in tests/dex-tests.js decide each verdict TOGETHER.');
      console.error('  Read tools/xmt-ground-truth.mjs before you change either half: editing one alone');
      console.error('  invalidates the experiment, and the table is where the expectation is written down.');
      process.exit(4);
    }
  }

  /* ── THE RATCHET ─────────────────────────────────────────────────────────────────────────────
     A full fleet run is ~8-10 min, which would roughly DOUBLE the merge critical path CLAUDE.md §👥.5
     already fights — to re-report a number that moves only when someone writes a test. So CI does not
     gate on the COUNT; it gates on GROWTH. `--baseline` compares against the committed list and fails
     only on a function that is NEWLY pseudo-tested.

     A file ABSENT from the baseline is not gated at all, deliberately. Recording an unmeasured file as
     `[]` would assert "nothing here is pseudo-tested" — a claim nobody has checked — and every real
     finding in it would then read as a regression introduced by whoever next touched it. Absent means
     unmeasured, and unmeasured means silent. */
  /* Shrike 871 F1: THE RATCHET READS THE WHOLE FILE, NEVER THIS PASS. A resumed run drops every
     function the ledger already holds, and the buckets above start empty, so a bucket-built `now`
     read each pseudo-tested function from before the resume as FIXED. The known-answer check reads
     the ledger for the same reason. In an unresumed run the two agree row for row. */
  const R = ratchetPopulation(ledgerA.values());
  if (has('--baseline')) {
    const BFILE = join(ROOT, 'tools/pseudo-tested-baseline.json');
    let baseline = {};
    try {
      baseline = JSON.parse(readFileSync(BFILE, 'utf8'));
    } catch (_) {}
    const known = baseline[file];
    const scoredN = R.scored;
    /* A RATCHET OVER NOTHING IS NOT A CLEAN RATCHET (§4b). With every body unmeasured or declined,
       `added.length` is 0 for the one reason that proves nothing, and the lane used to exit 0 on it.
       A prepared-tree failure is the same shape one step earlier, so both void here. */
    const voidWhy =
      scoredN === 0 ? 'no function in ' + file + ' was scored: ' + unmeasured.length + ' unmeasured, ' + trivial.length + ' declined, ' + uncovered.length + ' not reached by group ' + group : null;
    const emitGate = (v) => {
      if (has('--json')) console.log(JSON.stringify(v));
      else process.stderr.write('  verdict (tepna.verdict/1): ' + v.status + (v.reason ? ' — ' + v.reason : '') + '\n');
    };
    if (voidWhy) {
      emitGate(
        gateVerdict({
          file,
          known: known || null,
          now: R.now,
          scored: scoredN,
          excluded: R.excluded,
          voided: true,
          commit: gitShort,
          voidReason: voidWhy
        })
      );
      console.error('✗ VOID — ' + voidWhy);
      process.exit(exitFor('UNKNOWN', { couldNotLook: true }));
    }
    if (!known) {
      emitGate(gateVerdict({ file, known: null, now: R.now, scored: scoredN, excluded: R.excluded, voided: false, commit: gitShort }));
      (has('--json') ? console.error : console.log)(`  ${file} is not in the baseline — not gated. Add it deliberately with --write-baseline.`);
      process.exit(exitFor('NOT_APPLICABLE'));
    }
    const now = R.now;
    const added = now.filter((f) => !known.includes(f));
    const fixed = known.filter((f) => !now.includes(f));
    emitGate(gateVerdict({ file, known, now, scored: scoredN, excluded: R.excluded, voided: false, fixed, commit: gitShort }));
    if (fixed.length) console.log(`  ✓ ${fixed.length} function(s) NO LONGER pseudo-tested: ${fixed.join(', ')}\n    …update the baseline so the ratchet tightens: --write-baseline`);
    if (added.length) {
      console.error(`\n✗ ${added.length} NEWLY pseudo-tested function(s) in ${file}:`);
      for (const f of added) console.error(`    ${f}  — its entire body can be deleted with the suite green`);
      console.error('  Either assert on it, or record it deliberately with --write-baseline.');
      process.exit(exitFor('FAIL'));
    }
    console.log(`  ✓ no new pseudo-tested functions in ${file} (${known.length} known)`);
    if (unmeasured.length) console.log(`  ⊘ ${unmeasured.length} function(s) were UNMEASURED in this run — the ratchet held over ${scoredN} scored, not over the whole file`);
    /* ONE SHARED STATUS→EXIT MAP (`tools/verdict-exit.mjs`), never a ternary here: this lane carried
       its own, and its void arm answered 3 where every other adopter answers 2. */
    process.exit(exitFor('PASS'));
  }
  if (has('--write-baseline')) {
    const BFILE = join(ROOT, 'tools/pseudo-tested-baseline.json');
    let baseline = {};
    try {
      baseline = JSON.parse(readFileSync(BFILE, 'utf8'));
    } catch (_) {}
    baseline[file] = R.now;
    writeFileSync(join(writeRootOrDie(import.meta.url), 'tools/pseudo-tested-baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
    console.log(`  baseline written for ${file}: ${pseudo.length} pseudo-tested function(s)`);
    process.exit(0);
  }

  if (has('--json')) {
    console.log(
      JSON.stringify(
        {
          file,
          group,
          functions: bodies.length,
          pseudoTested: pseudo.map((p) => ({ fn: p.fn, line: p.line, survived: p.ops })),
          scope: '--group=' + group,
          lane: 'node (c8 cannot see the browser render rigs)',
          notReachedByGroup: uncovered.map((p) => ({ fn: p.fn, line: p.line })),
          unmeasured: unmeasured.map((p) => ({ fn: p.fn, line: p.line, reasons: p.reasons })),
          invalidByReason,
          workerTreesNotPrepared: prepFailures.map((f) => f.code),
          excluded: trivial.map((p) => ({ fn: p.fn, line: p.line, matcher: p.matcher })),
          partiallyTested: partial.map((p) => ({ fn: p.fn, line: p.line, survived: p.ops })),
          noticed,
          mutantsRun,
          secs
        },
        null,
        2
      )
    );
  } else {
    console.log(`\n▸ ${file} · ${bodies.length} function(s) · ${secs.toFixed(0)}s at ${jobs}-way`);
    console.log(
      `  PSEUDO-TESTED ${pseudo.length}   partially ${partial.length}   not-reached ${uncovered.length}   excluded ${trivial.length}   unmeasured ${unmeasured.length}   tested ${noticed}` +
        /* DENOMINATOR = THE CLASSIFIED POPULATION, not every function in the file. An uncovered or
           Descartes-excluded function was never put to the question, so counting it below the line
           states a rate over experiments that did not run. */
        (pseudo.length + partial.length + noticed
          ? `\n  ${((100 * noticed) / (pseudo.length + partial.length + noticed)).toFixed(0)}% of the ${pseudo.length + partial.length + noticed} CLASSIFIED function(s) have an assertion that depends on them`
          : '\n  nothing classified — every function was excluded or uncovered')
    );
    if (pseudo.length) {
      console.log('\n  Each of these can have its ENTIRE BODY DELETED with the suite still green:');
      for (const p of pseudo) console.log(`    L${String(p.line).padEnd(6)} ${p.fn}`);
      console.log('\n  These outrank raw survivor counts: a function nothing asserts on is worse than');
      console.log('  one with fifty surviving operator mutants.');
    }
  }
  process.exit(0);
}
