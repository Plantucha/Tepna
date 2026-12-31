#!/usr/bin/env node
/*
 * tools/stmt-delete.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * LEVEL B — PSEUDO-TESTED STATEMENTS. Delete ONE statement and see whether anything notices.
 *
 * Level A (`tools/extreme-mutate.mjs`) empties a whole function body. That is method-level extreme
 * mutation and it is validated (audits/EXTREME-MUTATION-VALIDATION.md). Its published limitation is
 * the reason this file exists:
 *
 *   A function can be NOT pseudo-tested as a whole while containing individual statements whose
 *   effects nothing observes.
 *
 *   Maton, K., Kapfhammer, G. M. & McMinn, P. (2024). "Exploring pseudo-testedness: empirically
 *   evaluating extreme mutation testing at the statement level." ICSME 2024, Flagstaff AZ.
 *   Measured across 4 Apache Commons projects + 23 Maven Central projects: 722 pseudo-tested
 *   statements, of which **48 % lie OUTSIDE pseudo-tested methods**. Method-level XMT alone
 *   therefore cannot be a complete test-strength assessment.
 *
 * `clock.js` is the demonstration case here: Level A reports 13/13 functions TESTED, zero
 * pseudo-tested. Any pseudo-tested statement in it is invisible to Level A by construction.
 *
 * ── WHAT THIS IS NOT ────────────────────────────────────────────────────────────────────────
 * NOT a replacement for either layer. The hierarchy is coverage → Level A → Level B → traditional
 * mutation, and each asks a different question. Level A ranks whole functions and cannot localise;
 * Level B localises but says nothing about operators; the operator sweep finds wrong-boundary and
 * wrong-operator defects neither deletion layer can express. Report them separately — a file with
 * 0 pseudo-tested functions and 12 pseudo-tested statements is a MEANINGFUL result, not a
 * contradiction.
 *
 * ── HOW THIS DIFFERS FROM PseudoSweep, DELIBERATELY AND UNAVOIDABLY ──────────────────────────
 * PseudoSweep (github.com/PseudoTested/PseudoSweep) INSTRUMENTS Java source with JavaParser and
 * toggles statements at runtime; separate `-sdl` / `-xmt` passes. Two of its mechanisms exist for
 * Java's type system and have no analogue here: `FinalModifierRemover`/`TempFinalInsertion` (a
 * deleted declaration breaks `final`) and `addDefaultReturn` (a method must not fall off the end
 * after its `return` is removed). In JS a deleted `return` yields `undefined`, which is a genuine
 * behavioural change rather than a compile error, so JS SDL needs FEWER accommodations, not more.
 *
 * ⚠️ NO AST. This repository has exactly one dependency (`@biomejs/biome`) and is deliberately
 * dependency-minimal — 100 % local, no CDNs, no network in any bundle. There is no parser to reach
 * for, and adding one is an architectural change, not a tooling choice. Statement boundaries are
 * therefore found with `stripNonCode` — the repo's shared lexer, which blanks strings, comments and
 * regex literals IN PLACE so offsets are preserved — plus depth tracking. That is the same technique
 * `functionBodies` uses, so Level A and Level B cannot disagree about what a construct is.
 *   This is a real methodological difference from the paper and is recorded as one. It is NOT
 * "regular-expression deletion": nothing here matches against raw source.
 *
 * ⚠️ A DELETED DECLARATION IS NOT A DELETED STATEMENT. `var x = compute();` cannot simply be
 * removed — every later `x` becomes a ReferenceError, the suite crashes, and the mutant scores
 * KILLED while proving nothing about any assertion. PseudoSweep solves this by instrumenting the
 * initialiser; the faithful adaptation here is to delete the INITIALISER and keep the binding:
 *
 *     var x = compute();   ->   var x;
 *
 * The behaviour is gone, the binding survives, and a kill now means a test noticed the VALUE rather
 * than noticing a crash. Recorded because it changes what a kill means.
 *
 * ⚠️ ELIGIBILITY FAILS CLOSED. A construct the lexer cannot confidently classify is NOT eligible.
 * Over-restricting loses findings, which is visible and recoverable; under-restricting emits invalid
 * mutants that die on syntax and manufacture a false sense of test strength, which is neither.
 *
 * ⚠️ `tools/mutate.mjs:181` RECORDS A DECISION AGAINST STATEMENT DELETION — "exotic operators
 * (statement deletion, method swaps) produce mostly-invalid mutants and drown the signal." That
 * judgement is about mixing SDL into an OPERATOR SWEEP, where its noise buries the boundary and
 * operator findings the sweep exists for. This is a separate, separately-reported analysis over an
 * explicit allowlist. The note is answered by MEASUREMENT — `--json` reports `invalidRate`, and if
 * it is high on this fleet too, that is a finding and the note stands.
 *
 * USAGE
 *   node tools/stmt-delete.mjs --file clock.js --group clock
 *   node tools/stmt-delete.mjs --file ecgdex-dsp.js --group ecgdex-dsp --jobs 12 --json
 *   node tools/stmt-delete.mjs --selftest
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-19). Each worker
 * edits a hard-link copy of the checkout under `.stmtdel-` beside it, and it unlinks the file first, so
 * no write lands in a checkout. The copy decides which source the score describes. So the run takes the
 * judge arm instead, and `judgeRootOrDie` refuses a run from another checkout.
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import vm from 'node:vm';
import { stripNonCode } from './probe-equivalence.mjs';
import { ResumeLedger, etaSeconds, fingerprint, fmtDuration, progressLine, suiteHash, codeHash } from './run-progress.mjs';
import { createRequire } from 'node:module';
import { gitShort } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { judgeRootOrDie } from './write-root.mjs';
import { FIXTURE as XMT_FIXTURE, groundTruthVerdict } from './xmt-ground-truth.mjs';
const Verdict = createRequire(import.meta.url)('../verdict.js');

/* Files Level B may run against. An allowlist, not a glob: SDL is experimental here and its cost is
   one suite run per statement, so it is pointed deliberately rather than swept. */
export const LEVEL_B_ALLOWLIST = ['xmt-fixture.js', 'clock.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js', 'oxydex-dsp.js'];

/* The statement kinds this tool will delete, named after PseudoSweep's `Stmt.Type` enum so the two
   can be compared. The Java-only members (INNER_CLASS, LAMBDA_RETURN, SWITCH_ENTRY_ASSIGNMENT) and
   the ones whose deletion is unsound without instrumentation are absent — see `classifyStatement`. */
export const ELIGIBLE = ['EXPRESSION', 'RETURN', 'THROW', 'BREAK', 'CONTINUE', 'VARIABLE_DECLARATION'];

/* ── STATEMENT SPLITTING ─────────────────────────────────────────────────────────────────────
   Split a function body into top-level statements. `mask` is the body with strings/comments/regex
   blanked in place, so offsets in `mask` are offsets in `src`.

   TOP-LEVEL ONLY, and that is a deliberate scope limit rather than an oversight: a statement nested
   inside an `if` or a loop belongs to a control structure whose deletion semantics differ, and
   guessing at them is how an unsound mutant gets emitted. Nested bodies are reached by recursing on
   the enclosing block, not by flattening. */
/* Is this `{` opening a BLOCK or an OBJECT LITERAL? Decided by what precedes it, which is how a
   parser's expression/statement position is approximated without one. Errs toward `block`: a
   mislabelled block merely declines to split (a lost subject, visible as a smaller count), while a
   mislabelled object literal SPLITS AN EXPRESSION IN HALF and emits unparseable mutants. */
/* Does this text compile as a statement in a context that permits every legal statement form? */
export function parsesAsStatement(text) {
  try {
    new vm.Script('(async function* _x_(){ for(;;){ switch(1){ case 1: ' + text + '\n} } })');
    return true;
  } catch {
    return false;
  }
}

export function braceKind(mask, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(mask[j])) j--;
  if (j < 0) return 'block';
  const p = mask[j];
  if (p === '>' && mask[j - 1] === '=') return 'block'; /* `=> {` — an arrow body */
  if ('=(,:?[+-*/%&|^!<>~'.indexOf(p) >= 0) return 'expr';
  let k = j;
  while (k >= 0 && /[A-Za-z_$]/.test(mask[k])) k--;
  const word = mask.slice(k + 1, j + 1);
  /* `const`/`let`/`var` before a brace is a DESTRUCTURING PATTERN — neither a block nor an object
     literal, but it must not split either: `const { a, b } = f();` was emitted as `const { a, b }`
     plus `= f();`, six such fragments fleet-wide after the object-literal fix. */
  if (['return', 'typeof', 'new', 'case', 'in', 'of', 'delete', 'void', 'instanceof', 'yield', 'await', 'const', 'let', 'var'].indexOf(word) >= 0) return 'expr';
  return 'block';
}

export function splitStatements(src, from, to, _mask) {
  const mask = _mask || stripNonCode(src);
  const out = [];
  let depth = 0;
  let start = from;
  const emit = (end) => {
    /* ⚠️ `start` sits where the PREVIOUS statement ended, so it points at the whitespace AND the
       COMMENTS preceding this statement's first real character — which then become its reported
       text, kind and LINE. The planted fixture surfaced this as
       `[EXPRESSION] /* ── G · TRULY EQUIVALENT …` at the comment's line, for a subject that is
       actually a RETURN eleven lines lower: a human sent to the wrong line to judge the wrong
       construct. `stripNonCode` blanks comments to whitespace in place, so advancing over
       mask-whitespace skips code-whitespace and comments alike. */
    let s = start;
    while (s < end && /\s/.test(mask[s])) s++;
    const text = src.slice(s, end);
    if (text.trim()) out.push({ start: s, end, text });
    start = end;
  };
  const kinds = [];
  for (let i = from; i < to; i++) {
    const c = mask[i];
    if (c === '{') {
      kinds.push(braceKind(mask, i));
      depth++;
    } else if (c === '(' || c === '[') {
      kinds.push('paren');
      depth++;
    } else if (c === '}' || c === ')' || c === ']') {
      const k = kinds.pop();
      depth--;
      /* 🔴 ONLY A BLOCK `}` ENDS A STATEMENT — AN OBJECT LITERAL'S DOES NOT. Without `braceKind`
         this rule fires on the `}` of a value and splits an expression in half. Measured on
         clock.js:
             return lmo >= 1 && … ? { d: ld, mo: lmo } : null;
         came back as TWO "statements", `return … ? { d: ld, mo: lmo }` and `: null;`, both of which
         classify as eligible and neither of which is a statement. Deleting either leaves source
         that does not parse — and an unparseable mutant makes the suite FAIL, which this tool would
         have recorded as KILLED. That is the worst possible direction: syntax errors inflating the
         kill count, i.e. `mutate.mjs:181`'s "invalid mutants drown the signal" arriving as a
         false GREEN rather than as noise. ~1–4 % of subjects per file, and it predates the
         recursion work.

         A BLOCK-TERMINATED STATEMENT DOES NOT END IN `;`. `for (…) { … }` and `if (…) { … }` close
         on `}`, so a splitter that only breaks on semicolons welds them to whatever follows.
         Caught by selftest: `for (var i=0;i<3;i++) { h(i); } k();` came back as ONE statement
         instead of two. It failed SAFE — the merged text starts with `for`, so eligibility declined
         it as control-flow — but the statement after the loop then became invisible rather than
         merely ineligible, which is a silent loss of subjects. */
      /* ONLY a BLOCK close ends a statement. Emitting on any closer that returns to depth 0 also
         fires on the `)` of `g(a);` and the `]` of `a[i];`, splitting an expression in half and
         stripping its semicolon — caught immediately by the two selftests above, which is why they
         assert the TEXT and not just the count. */
      if (c === '}' && depth === 0 && k === 'block') emit(i + 1);
    } else if (c === ';' && depth === 0) emit(i + 1);
  }

  /* 🔴 RECURSE INTO CONTROL-FLOW BODIES — without this, Level B tests only the TOP LEVEL of a
     function and every statement inside a loop or a branch is invisible.

     Not merely ineligible — INVISIBLE. `if (c) { … }` is emitted as ONE statement and declined as
     control-flow (correctly: deleting the guard removes everything it guards). Its body then
     appears in no subject list at all, so the run reports a smaller denominator and reads as
     complete. Measured on the planted fixture: `stats.seen = stats.seen + 1;` — a statement
     deliberately constructed to be pseudo-tested, with a KNOWN answer — was neither killed nor
     reported, because it sits one brace deep. The clock.js figure of 85 eligible subjects was an
     undercount of the same kind.

     This is the failure mode this repo keeps re-earning: a gate that ran, passed, and never
     examined the thing in question. It was found only because the fixture had a known answer —
     no selftest could have, since every one of them exercises a flat function body.

     Nested FUNCTIONS are deliberately not recursed into: `functionBodies` already enumerates each
     one as its own subject range, so descending here would double-count them under the enclosing
     function's name. */
  const nested = [];
  for (const st of out) {
    /* ⚠️ MATCH THE MASKED TEXT, NEVER THE RAW SOURCE. The first version of this guard tested
       `st.text`, which includes comments — so a loop body whose comment contained the WORD
       "function" was skipped as if it declared one, and the recursion silently did nothing. It
       cost a full re-run to see, because a skipped recursion looks exactly like a file with no
       nested statements. */
    const t = mask.slice(st.start, st.end).trim();
    if (!/^(if|for|while|do|switch|try|catch|finally|else)\b/.test(t)) continue;
    if (/\bfunction\b/.test(t) || /=>/.test(t)) continue;
    let i = st.start;
    let sawBlock = false;
    while (i < st.end) {
      if (mask[i] !== '{' || braceKind(mask, i) !== 'block') {
        i++;
        continue;
      }
      let d = 0;
      let j = i;
      for (; j < st.end; j++) {
        if (mask[j] === '{') d++;
        else if (mask[j] === '}' && --d === 0) break;
      }
      if (j >= st.end) break; /* unbalanced — fail closed, recurse nowhere */
      for (const inner of splitStatements(src, i + 1, j, mask)) nested.push(inner);
      i = j + 1;
      sawBlock = true;
    }
    /* 🔴 A BRACELESS BODY IS A BODY. `if (c) continue;` is emitted as ONE statement and declined as
       control-flow — correct for the statement, and it leaves `continue;` in NO subject list, the
       same invisibility the braced case had. Unlike a fragment this leaves no invalid text behind,
       so the parse backstop cannot see it; only counting can. Measured across the allowlist: 940
       braceless `if`/`for`/`while` bodies and 34 braceless `else`.

       Deleting such a body is a real and legal mutant — `if (c) doX();` becomes `if (c) ;`, which
       parses and means something different. */
    if (!sawBlock) {
      let bodyStart = -1;
      if (/^else\b/.test(t)) {
        bodyStart = st.start + mask.slice(st.start, st.end).indexOf('else') + 4;
      } else {
        const lp = mask.indexOf('(', st.start);
        if (lp >= 0 && lp < st.end) {
          let d = 0;
          for (let q = lp; q < st.end; q++) {
            if (mask[q] === '(') d++;
            else if (mask[q] === ')' && --d === 0) {
              bodyStart = q + 1;
              break;
            }
          }
        }
      }
      if (bodyStart > st.start && bodyStart < st.end) {
        for (const inner of splitStatements(src, bodyStart, st.end, mask)) nested.push(inner);
      }
    }
  }
  return out.concat(nested).sort((a, b) => a.start - b.start);
}

/* ── ELIGIBILITY, and the reason each exclusion exists ───────────────────────────────────────
   Returns a `Stmt.Type`-style name, or a `not-eligible:<reason>` string. Conservative: anything
   unrecognised declines. */
export function classifyStatement(text) {
  /* 🔴 EVERY RULE BELOW MATCHES CODE, NOT PROSE. `stripNonCode` blanks comments, strings and regex
     literals in place, and eligibility is decided on THAT view. Deciding on raw text makes a
     comment load-bearing: a statement whose comment says "function" declines as
     `contains-function`, and one that says "if" declines as control-flow — silent losses that
     shrink the denominator while the run reads as complete. The recursion guard above had exactly
     this bug and it took a known-answer fixture to expose it, so the rule is applied at both
     layers rather than patched at the one that was caught.

     It also makes `no-content` correct rather than approximate: a fragment that is ONLY a comment
     masks to whitespace and declines, where the raw text would have counted it as substance. */
  const raw = String(text || '').trim();
  if (!raw) return 'not-eligible:empty';
  const t = stripNonCode(raw).trim();

  /* ⚠️ A BARE `;` HAS NOTHING TO DELETE, and reporting it is a FREE FALSE POSITIVE — the same rule
     Level A applies to an already-empty function body ("an empty function cannot be emptied, and
     reporting it as survived would be a free false positive on every no-op stub in the file"). I
     failed to carry it over, and the first live run found out: the very first PSEUDO-TESTED
     STATEMENT reported against clock.js was `_ckNumEpoch L40 [EXPRESSION] ;` — a lone semicolon.
     Measured on that file: 14 of 85 eligible subjects (16.5 %) were bare, so one run in six would
     have been a fabricated finding.

     These arise from the splitter emitting after a block close: `}` ends a statement, and a `;`
     following it becomes a fragment of its own. Declining here rather than in the splitter keeps the
     boundary logic simple and puts the judgement where every other eligibility rule lives. */
  if (!t.replace(/[\s;]/g, '')) return 'not-eligible:no-content';

  /* A statement containing a function definition is a DECLARATION of behaviour, not an execution of
     it. Deleting it removes a binding other statements call — the same unsound shape as deleting a
     variable declaration, without the initialiser trick to rescue it. */
  /* 🔴 CATCH-ALL: A SUBJECT THAT DOES NOT PARSE IS NOT A STATEMENT — decline it, whatever produced
     it. Two distinct splitter bugs (object-literal braces, destructuring patterns) each emitted
     expression FRAGMENTS that classified as eligible, and deleting a fragment leaves source that
     does not parse. The suite then fails to LOAD, and a load failure is indistinguishable from an
     assertion failure: the mutant is recorded as KILLED. Syntax errors inflating the kill count is
     strictly worse than noise — it is a false green.

     This is a backstop, not the fix; both causes are fixed above. It exists because the bug class
     recurs (twice now, from unrelated constructs) and the failure is silent. The wrapper permits
     the constructs a statement may legally use in context — `return`, `break`/`continue`, a `case`
     label, `await`, `yield` — so a legal statement is never declined for its surroundings. */
  /* ⚠️ PARSE THE RAW TEXT, NOT THE MASKED VIEW. Every other rule here matches masked code — that
     is the point of §the masked-view fix — but a PARSE needs the real characters back: masking
     blanks string and regex literals, so `z.replace(':', '')` becomes `z.replace(   ,   )` and
     `return x ? 'high' : 'low';` loses both arms. Both are valid statements and both were declined.
     Measured before this line was corrected: 308 of oxydex-dsp.js's subjects dropped, ~30 %, and
     the count would simply have read as a smaller denominator. */
  if (!parsesAsStatement(raw)) return 'not-eligible:unparseable';

  if (/\bfunction\b/.test(t) || /=>/.test(t)) return 'not-eligible:contains-function';

  /* Control-flow headers own their bodies. Deleting `if (c) { … }` removes the guard AND everything
     it guards, which is a body-level edit wearing a statement's clothes, and its verdict would not
     mean what a statement verdict means. */
  if (/^(if|for|while|do|switch|try|catch|finally|else)\b/.test(t)) return 'not-eligible:control-flow';

  if (/^return\b/.test(t)) return 'RETURN';
  if (/^throw\b/.test(t)) return 'THROW';
  if (/^break\b/.test(t)) return 'BREAK';
  if (/^continue\b/.test(t)) return 'CONTINUE';

  /* A declaration WITHOUT an initialiser has no behaviour to delete — `var x;` already does nothing
     observable. Reporting it would be a free false positive on every hoisted binding. */
  if (/^(var|let|const)\b/.test(t)) return /=/.test(t) ? 'VARIABLE_DECLARATION' : 'not-eligible:declaration-without-initialiser';

  /* Everything else that is a complete statement is an expression statement. */
  return 'EXPRESSION';
}

/* ── THE MUTANT ──────────────────────────────────────────────────────────────────────────────
   For a declaration, strip the INITIALISER and keep the binding (see the header). For everything
   else, remove the statement outright. Whitespace of the same length is substituted rather than
   splicing the string shorter, so every other statement's offsets stay valid and a batch of mutants
   can be generated from one scan without re-scanning. */
export function deleteStatement(src, stmt, kind) {
  if (kind === 'VARIABLE_DECLARATION') {
    const mask = stripNonCode(src);
    let depth = 0;
    for (let i = stmt.start; i < stmt.end; i++) {
      const c = mask[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === '=' && depth === 0 && mask[i + 1] !== '=' && mask[i - 1] !== '=' && mask[i - 1] !== '!' && mask[i - 1] !== '<' && mask[i - 1] !== '>') {
        /* keep `var x`, drop `= …`, keep the `;` */
        return src.slice(0, i) + ' '.repeat(stmt.end - 1 - i) + src.slice(stmt.end - 1);
      }
    }
    return null; // no top-level `=` found — decline rather than guess
  }
  /* 🔴 LEAVE AN EMPTY STATEMENT, DO NOT BLANK TO NOTHING. Blanking removes the semicolon too, and
     for the ONLY statement of a brace-less body that leaves a dangling head:

         for (…) if (st > maxStep) maxStep = st;   →   for (…) if (st > maxStep)

     which does not parse, so the suite fails to LOAD. Measured on the first full clock.js run: 6
     of 179 subjects, every one the sole statement of a brace-less body — a class introduced by the
     brace-less recursion itself. They were correctly recorded INCONCLUSIVE rather than KILLED only
     because `ran` demands the TAP plan; before that guard all six would have been banked as kills.

     A trailing `;` is an EMPTY STATEMENT: a no-op wherever a statement was already legal, and
     exactly what a brace-less head requires. One character, and the class closes. */
  const gap = stmt.end - stmt.start;
  return src.slice(0, stmt.start) + ' '.repeat(Math.max(0, gap - 1)) + ';' + src.slice(stmt.end);
}

/* ── VERDICT ─────────────────────────────────────────────────────────────────────────────────
   Deliberately NOT the same vocabulary as Level A. A statement has no coverage precondition of its
   own to check here (the enclosing function's coverage is Level A's concern), and collapsing the two
   into one metric is the thing the literature warns against. */
/* Did the suite actually report? `tests/run-tests.mjs` prints `1..N` once it completes, whatever the
   verdict, and prints nothing if it dies at load. */
export function suiteReported(stdout) {
  return /^\s*(\u001b\[[0-9;]*m)?1\.\.\d+/m.test(String(stdout || ''));
}

/* ── PROGRESS AND ETA ────────────────────────────────────────────────────────────────────────
   A run here is measured in HOURS and reported only at the end, so "is it working or wedged?" had
   no answer but `ps`. Worse, it made a wrong estimate durable: this run was called "10–15 min" from
   a guess, while one `--group=clock` invocation takes 295 s and the true figure was 78 min. The
   baseline already MEASURES that number before any mutant runs — it was simply never used.

   Pure so it can be tested. `perRun` comes from the baseline, then from the observed mean once
   subjects start completing, so the estimate self-corrects instead of trusting the first sample. */
/* Progress, ETA and the resume ledger are SHARED — `tools/run-progress.mjs`. They were written
   here first and every other multi-hour tool needed the same thing, so they moved rather than
   being copied: a second implementation of an ETA is a second thing to get wrong, and this one
   was already wrong once (it divided by a `jobs` count that bought no parallelism). */
export { etaSeconds, fmtDuration, progressLine } from './run-progress.mjs';

/* ── ONE tepna.verdict/1, AND THE MEASURED STATUS IS UNKNOWN (CLAUDE.md §🧾) ────────────────────────────
   PRE-STATED CRITERION, with its source — and the honest answer is that there is none yet for the COUNT:
     · `classifyStatementVerdict` is exact per statement (ran+passed ⇒ PSEUDO_TESTED_STATEMENT, ran+failed
       ⇒ KILLED, not-ran ⇒ INCONCLUSIVE) and stays the tool's real decision.
     · The pseudo-tested STATEMENT COUNT has no threshold anywhere in the tree. Level B is documented as
       "REPORTED SEPARATELY from Level A" — a measurement, deliberately — and wrapping it as PASS/FAIL
       would fabricate a criterion.

   🔴 WHY NOT THE RATCHET THE ROW PROPOSES, measured rather than assumed. The remedy shape in residue
   2026-09-22-stmt-delete-has-no-ratchet is extreme-mutate's: a committed per-file baseline, failing only
   on GROWTH. Three things say the population is not stable enough to pin today:
     1. no committed statement baseline exists — `tools/pseudo-tested-baseline.json` is extreme-mutate's
        FUNCTION-level record (names like `_ckZoneMin`, `fmtClock`) for three files, not statements;
     2. this tool has no fixed population at all — the caller supplies `--file`, so there is no set to
        ratchet over;
     3. the candidate targets churn hard — 90 days to 2026-09-27: ppgdex-dsp.js 107 commits, ecgdex-dsp.js
        100, oxydex-dsp.js 75, cpapdex-dsp.js 29, motiondex-dsp.js 24, glucodex-dsp.js 23. A per-file
        statement baseline would be stale within days, and each refresh costs a statement-by-statement
        suite run measured in hours.
   A two-sided count ratchet needs a stable population; this has none. So the count is UNKNOWN with the
   reason, and `baseline` below is the SEAM for the day one is committed — never a default, and never
   derived from the run it judges.

   The refusals become machine-readable, which is what this tool genuinely does decide:
     · suite baseline RED  ⇒ NOT_RUN        (nothing was examined; every statement would read as killed)
     · no eligible statement ⇒ NOT_APPLICABLE (eligibility fails closed, so this can mean all control flow)
   Pure and exported so the plants drive it without an hours-long run. */
export function gateVerdict({ file, subjects, pseudoTested, inconclusive, baselineRed, commit, at, baseline }) {
  const producedBy = { tool: 'tools/stmt-delete.mjs', commit: commit == null ? null : commit };
  if (commit == null) producedBy.commitReason = 'not run inside a git checkout';
  const known = baseline && typeof baseline.pseudoTestedStatements === 'number' ? baseline.pseudoTestedStatements : null;
  const status = baselineRed ? 'NOT_RUN' : !subjects ? 'NOT_APPLICABLE' : known === null ? 'UNKNOWN' : pseudoTested > known ? 'FAIL' : 'PASS';
  const inert = status === 'NOT_RUN' || status === 'NOT_APPLICABLE';
  const v = Verdict.make({
    gate: 'stmt-delete-level-b',
    status,
    population: { checked: inert ? 0 : subjects, eligible: subjects, excluded: inert ? subjects : 0 },
    criterion:
      known === null
        ? { name: 'newly_pseudo_tested_statements_vs_baseline', threshold: null, thresholdReason: 'no baseline count is committed', unit: 'statements', direction: 'lte' }
        : { name: 'newly_pseudo_tested_statements_vs_baseline', threshold: known, unit: 'statements', direction: 'lte' },
    result: inert ? null : { pseudoTestedStatements: pseudoTested, inconclusive: inconclusive, subjects: subjects, invalidRate: subjects ? Number((inconclusive / subjects).toFixed(4)) : null },
    evidence: ['tools/stmt-delete.mjs', file || 'no file named'],
    reason: baselineRed
      ? 'the group’s baseline suite is RED, so every deleted statement would read as KILLED — nothing was measured'
      : !subjects
        ? 'no eligible statement in ' + (file || 'the named file') + ' — eligibility fails closed, so this can mean the file is all control flow'
        : known === null
          ? 'no pre-stated criterion — the per-statement rule is exact, but the pseudo-tested COUNT has no committed baseline and no fixed population to ratchet over, and the candidate targets churn 23–107 commits per 90 days. A threshold taken from this run would be derived from the data it judges.'
          : status === 'FAIL'
            ? pseudoTested + ' pseudo-tested statement(s) against a committed baseline of ' + known + ' — ' + (pseudoTested - known) + ' newly pseudo-tested'
            : null,
    producedBy,
    at: (at || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z')
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error('stmt-delete produced an invalid verdict: ' + chk.errors.join('; '));
  return v;
}

export function classifyStatementVerdict(ran, suitePassed) {
  if (!ran) return 'INCONCLUSIVE'; // the mutant never executed — harness, timeout, or syntax
  return suitePassed ? 'PSEUDO_TESTED_STATEMENT' : 'KILLED';
}

/* ── RUNNER ──────────────────────────────────────────────────────────────────────────────────
   One suite run per statement, in an isolated copy of the tree so parallel workers cannot see each
   other's mutation. `node_modules` is symlinked rather than copied; everything else is hard-linked
   via `cp -al`, then the ONE mutated file is unlinked and rewritten so the repo's own copy is never
   touched (the same inode hazard `mutate.mjs` and `killcheck.mjs` both document).

   BASELINE FIRST, ALWAYS. If the suite is already red, every mutant "fails" and every statement
   reads KILLED — a green report built on a broken harness. Level A refuses in that state and so does
   this. */
/** The resume identity: the subject, the group, the tests that give each verdict, and the code they load. */
export const resumeKeyB = ({ root, file, group, src, subjects }) => fingerprint({ tool: 'stmt-delete@4', file, group, src, subjects, suite: suiteHash(root), code: codeHash(root) });

async function runLevelB(file, group, jobs, covPath, resumePath) {
  const { execFileSync, execFile } = await import('node:child_process');
  const { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, readdirSync, existsSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const abs = join(ROOT, file);
  const src = readFileSync(abs, 'utf8');

  /* 🔴 `execFileSync` BLOCKS THE EVENT LOOP, so `--jobs N` BOUGHT NOTHING. The worker loop contains
     no `await`, so `trees.map(worker)` invoked worker #1, which ran the ENTIRE subject list
     synchronously and never yielded — workers 2..N were not invoked until it was done, by which
     point every index was claimed and they returned immediately. Measured on the clock.js run:
     ONE child process at any moment, 285 s per subject, 8 hours for 101 of 179 subjects.

     ⚠️ It hid behind a plausible ETA. The estimate divided by `jobs`, so it under-reported by
     exactly the factor that did not exist — "1h05m left" for ~6h of work — and two separate
     diagnoses of the slowness (I/O contention on the volume, then over-subscription) were both
     wrong: there was never any parallelism to contend for. `execFile` was already imported here and
     simply never used, which is the tell that the async path was intended from the start.

     `ran` still demands the TAP plan: a load failure exits non-zero with no plan, and that is
     inconclusive, not a kill. */
  const runSuiteAsync = (cwd) =>
    new Promise((resolve) => {
      execFile(process.execPath, [join(cwd, 'tests/run-tests.mjs'), '--group=' + group], { cwd, encoding: 'utf8', timeout: 900000, maxBuffer: 1 << 24 }, (err, stdout) => {
        if (!err) return resolve({ ran: true, passed: true });
        resolve({ ran: typeof err.code === 'number' && suiteReported(stdout), passed: false });
      });
    });

  const runSuite = (cwd) => {
    try {
      execFileSync(process.execPath, [join(cwd, 'tests/run-tests.mjs'), '--group=' + group], { cwd, encoding: 'utf8', timeout: 900000, maxBuffer: 1 << 24 });
      return { ran: true, passed: true };
    } catch (e) {
      /* 🔴 A NON-ZERO EXIT IS NOT EVIDENCE THAT THE SUITE RAN. The original rule here — `ran =
         e.status !== undefined` — treats every non-zero exit as a verdict, and a module that fails
         to PARSE exits 1 with empty stdout exactly like a suite whose assertions failed. So a
         mutant that produced unparseable source was banked as KILLED: the check reported success
         about something it never examined (CLAUDE.md §4b's family), and it did so in the direction
         that INFLATES test strength.

         The splitter bugs that produced such mutants are fixed and fragmentation is now 0, but the
         two failures are independent — this one is about how a result is READ, and it would return
         with the next unparseable construct. So `ran` now requires POSITIVE EVIDENCE: the runner
         prints its TAP plan `1..N` unconditionally once it completes, and prints nothing at all if
         it dies at load. No plan ⇒ the suite never reported ⇒ INCONCLUSIVE.

         ⚠️ This deliberately keeps RUNTIME throws as real kills. A deletion that makes the code
         throw inside a test still lets the suite finish and print its plan — the test DID detect
         the change, which is a kill. Only a failure to run at all is inconclusive. */
      return { ran: e.status !== undefined && suiteReported(e.stdout), passed: false };
    }
  };

  const mkTree = () => {
    const d = mkdtempSync(join(dirname(ROOT), '.stmtdel-'));
    const entries = readdirSync(ROOT).filter((e) => e !== 'node_modules' && e !== '.git' && !e.startsWith('.stmtdel-'));
    execFileSync('cp', ['-al', '--', ...entries.map((e) => join(ROOT, e)), d], { stdio: 'ignore' });
    try {
      symlinkSync(join(ROOT, 'node_modules'), join(d, 'node_modules'));
    } catch {}
    return d;
  };

  process.stderr.write('  baseline: one clean run of --group=' + group + '\n');
  const base = mkTree();
  const tBase = Date.now();
  const b = runSuite(base);
  const baseSec = (Date.now() - tBase) / 1000;
  rmSync(base, { recursive: true, force: true });
  process.stderr.write('  baseline took ' + fmtDuration(baseSec) + ' — that is the per-mutant cost\n');
  if (!b.passed) {
    console.error('✗ BASELINE IS RED — every statement would read as KILLED. Fix the suite first.');
    console.log('VERDICT (tepna.verdict/1) ' + JSON.stringify(gateVerdict({ file, subjects: 0, pseudoTested: 0, inconclusive: 0, baselineRed: true, commit: gitShort() })));
    process.exit(2);
  }

  /* 🔴 COVERAGE IS A PRECONDITION AT STATEMENT LEVEL TOO — and it was NOT, which was defensible
     exactly until statements stopped being top-level.

     The original reasoning (kept at the verdict vocabulary below) was that a statement has no
     coverage precondition of its own, because the enclosing function's coverage is Level A's
     concern. That holds when every subject sits at a covered function's top level. It stopped
     holding the moment the splitter began recursing into `if` and loop bodies: those are precisely
     the statements a test can skip while still covering the function. Delete one, the suite passes
     BECAUSE IT NEVER RAN, and it is reported as pseudo-tested — which is Betka & Wagner's
     precondition violated at a lower level, the same error whose Level-A fix cut a claimed 48.6 %
     to an honest 5.4 %.

     Measured on the current allowlist: 3–7 % of subjects sit on never-executed lines — 4 on
     clock.js, 69 on ppgdex-dsp.js. Small, but every one is a false finding in a list whose whole
     value is that it is short enough to triage by hand. Skipping them also SAVES a full suite run
     each: ~1.7 h on ppgdex alone.

     ⚠️ FAILS OPEN TOWARD TESTING, deliberately, which is the opposite of a skip-list's usual rule.
     Absent coverage data we cannot prove a statement is unreached, and the two errors are not
     symmetric: testing a statement we could have skipped costs time and is visible in the count,
     while skipping one we should have tested is an invisible hole in the denominator. So a subject
     is dropped ONLY when a coverage record for this file exists AND its line is definitively
     unexecuted. */
  const { functionBodies } = await import('./extreme-mutate.mjs');
  let covered = null;
  if (covPath && existsSync(covPath)) {
    try {
      const { executedLines } = await import('./mutation-reach.mjs');
      const cov = JSON.parse(readFileSync(covPath, 'utf8'));
      const key = Object.keys(cov).find((k) => k === file || k.endsWith('/' + file));
      if (key) covered = executedLines(cov[key]);
    } catch {
      covered = null; /* unreadable → test everything */
    }
  }
  const subjects = [];
  let skippedUncovered = 0;
  let skippedUnparseableMutant = 0;
  for (const fb of functionBodies(src)) {
    for (const st of splitStatements(src, fb.open + 1, fb.close)) {
      const kind = classifyStatement(st.text);
      if (ELIGIBLE.indexOf(kind) < 0) continue;
      const mutant = deleteStatement(src, st, kind);
      if (mutant == null || mutant === src) continue; // declined, or a no-op splice
      /* 🔴 THE MUTANT MUST PARSE, AND FOR `const` IT DOES NOT. A declaration is mutated by dropping
         its INITIALISER and keeping the binding — sound for `var x;` and `let x;`, and a SyntaxError
         for `const x;`, which requires one. Measured: 482 of 691 declarations on ecgdex-dsp.js and
         423 of 568 on ppgdex-dsp.js. Under the exit-code-only verdict rule every one of those 905
         would have been banked as KILLED.

         Deleting the whole statement instead is NOT the alternative — that removes the binding and
         every later reference becomes a ReferenceError, which is the unsound shape the initialiser
         trick exists to avoid. So the subject is DECLINED: unmeasurable, and saying so costs one
         parse instead of a full suite run. */
      if (!parsesAsStatement(mutant.slice(st.start, st.end).trim())) {
        skippedUnparseableMutant++;
        continue;
      }
      const line = src.slice(0, st.start).split('\n').length;
      if (covered && !covered.has(line)) {
        skippedUncovered++;
        continue;
      }
      subjects.push({ fn: fb.fn, kind, text: st.text.trim().slice(0, 68), line, mutant });
    }
  }
  if (skippedUnparseableMutant)
    process.stderr.write('  ' + skippedUnparseableMutant + ' declaration(s) declined — deleting the initialiser would not parse (`const` needs one); they are unmeasurable, not killed\n');
  if (covered) process.stderr.write('  coverage precondition: ' + skippedUncovered + ' statement(s) on never-executed lines skipped (they would read as pseudo-tested)\n');
  else process.stderr.write('  ⚠ NO COVERAGE RECORD for ' + file + ' — every statement will be tested, and an unreached one will read as PSEUDO-TESTED. Pass --cov <coverage-final.json>.\n');
  process.stderr.write('  ' + subjects.length + ' eligible statement(s) across ' + functionBodies(src).length + ' function(s)\n');
  if (!subjects.length) {
    console.error('✗ NO ELIGIBLE STATEMENTS — nothing to measure. Eligibility fails closed, so this may mean the file is all control flow.');
    console.log('VERDICT (tepna.verdict/1) ' + JSON.stringify(gateVerdict({ file, subjects: 0, pseudoTested: 0, inconclusive: 0, baselineRed: false, commit: gitShort() })));
    process.exit(2);
  }

  /* ── RESUME ────────────────────────────────────────────────────────────────────────────
     A run here is measured in hours, and twice now one has been killed partway — at 78/126 and
     again at 102/179 — discarding every verdict it had computed. The verdicts are independent
     per subject, so there was never a reason to lose them.

     The fingerprint covers the SUBJECT SOURCE, the group, the TESTS and the modules they can load, so a
     ledger written against other code or an older suite is refused rather than merged: a resumed run that mixes two codebases reports a score
     for neither. A refusal costs a restart; the alternative costs the truth. */
  const keyOf = (x) => x.line + '|' + x.kind + '|' + x.text;
  const fp = resumeKeyB({ root: ROOT, file, group, src, subjects: subjects.length });
  const ledger = new ResumeLedger(resumePath || null, fp).load();
  if (resumePath && ledger.stale) {
    process.stderr.write('  ⚠ resume ledger describes DIFFERENT inputs (source, group, tests, tools or a root module changed) — starting from zero\n');
  }
  ledger.begin();
  const pending = subjects.filter((x) => !ledger.has(keyOf(x)));
  if (resumePath && ledger.size) {
    process.stderr.write('  ↻ resuming: ' + ledger.size + ' subject(s) already recorded, ' + pending.length + ' to go\n');
  }
  const jobsUsed = Math.min(jobs, Math.max(1, pending.length));
  process.stderr.write(
    '  ESTIMATE: ' + pending.length + ' subjects × ' + fmtDuration(baseSec) + ' ÷ ' + jobsUsed + ' jobs  ≈  ' + fmtDuration(etaSeconds(0, pending.length, jobsUsed, baseSec)) + '\n'
  );
  const trees = [];
  for (let i = 0; i < jobsUsed; i++) trees.push(mkTree());
  const results = ledger.values().map((r) => ({ fn: r.fn, kind: r.kind, text: r.text, line: r.line, verdict: r.verdict }));
  const resumedCount = results.length;
  const runT0 = Date.now();
  let runSecTotal = 0;
  let next = 0;
  const worker = async (dir) => {
    for (;;) {
      const i = next++;
      if (i >= pending.length) return;
      const s = pending[i];
      const wAbs = join(dir, file);
      rmSync(wAbs, { force: true }); // UNLINK FIRST — hard-linked to the repo's own inode
      writeFileSync(wAbs, s.mutant);
      const t0 = Date.now();
      const r = await runSuiteAsync(dir);
      runSecTotal += (Date.now() - t0) / 1000;
      const verdict = classifyStatementVerdict(r.ran, r.passed);
      results.push({ ...s, verdict });
      ledger.record(keyOf(s), { fn: s.fn, kind: s.kind, text: s.text, line: s.line, verdict });
      /* The estimate rides the OBSERVED mean once there is one — the baseline is a single sample and
         a cold one, so trusting it for the whole run repeats the error this exists to fix. */
      const ran = results.length - resumedCount;
      const perRun = ran ? runSecTotal / ran : baseSec;
      process.stderr.write(progressLine(results.length, subjects.length, jobsUsed, perRun, verdict, (Date.now() - runT0) / 1000) + '\n');
      if (verdict === 'PSEUDO_TESTED_STATEMENT') process.stderr.write('  ● PSEUDO-TESTED STMT  ' + s.fn.padEnd(22) + ' L' + String(s.line).padEnd(6) + ' [' + s.kind + '] ' + s.text + '\n');
      rmSync(wAbs, { force: true });
      writeFileSync(wAbs, src);
    }
  };
  await Promise.all(trees.map(worker));
  for (const d of trees) rmSync(d, { recursive: true, force: true });
  return { file, group, subjects: subjects.length, results };
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
const IS_MAIN = isCliEntry(import.meta.url);
if (IS_MAIN && process.argv.includes('--verdict-sample')) {
  /* What `tools/verdict-adoption.mjs --check` RUNS to read this tool's object. Representative, not a
     measurement: a real Level B shape (126 eligible, 12 pseudo-tested — the counts this file's header
     cites) so a reader meets the UNKNOWN in its natural setting without an hours-long run. */
  console.log(JSON.stringify(gateVerdict({ file: 'ecgdex-dsp.js', subjects: 126, pseudoTested: 12, inconclusive: 3, baselineRed: false, commit: gitShort() })));
  process.exit(0);
}
if (IS_MAIN && process.argv.includes('--selftest')) {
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

  const B = 'function f(){ var a = 1; g(a); return a; }';
  const open = B.indexOf('{');
  const st = splitStatements(B, open + 1, B.length - 1);
  ok('a body splits into its top-level statements', st.length === 3, String(st.length));
  ok('…and each carries its own source text', st[1].text.trim() === 'g(a);', st[1].text.trim());

  /* Depth tracking is what separates this from splitting on `;`. */
  const L = 'function f(){ for (var i=0;i<3;i++) { h(i); } k(); }';
  const lo = L.indexOf('{');
  const ls = splitStatements(L, lo + 1, L.length - 1);
  ok('a for-header semicolon does NOT split a statement', ls.filter((x) => x.text.trim().startsWith('for')).length === 1, String(ls.length));
  /* ⚠️ THIS EXPECTATION WAS CHANGED DELIBERATELY, from `ls.length === 2` to 3. The loop, `k();` —
     AND `h(i);` from inside the loop body, which the pre-recursion splitter never emitted. The old
     count was not wrong about the for-header; it was asserting the ABSENCE of the body as though
     that were correct, so it locked in the invisibility bug the planted fixture later exposed.
     The header property is now asserted directly (exactly one statement begins with `for`) rather
     than inferred from a total, so it cannot be satisfied by a body going missing again. */
  ok('…and the loop BODY is now a subject in its own right', ls.length === 3 && ls.some((x) => x.text.trim() === 'h(i);'), String(ls.length) + ' — ' + ls.map((x) => x.text.trim()).join(' | '));
  ok('nested statements are ordered by position, not appended after their parent', ls[0].text.trim().startsWith('for') && ls[1].text.trim() === 'h(i);', ls.map((x) => x.text.trim()).join(' | '));

  /* Both blocks of an if/else are recursed, and a comment before a statement is not mistaken for it. */
  const IE = 'function f(){ if (c) { p(); } else { q(); } /* note */ r(); }';
  const ieo = IE.indexOf('{');
  const es = splitStatements(IE, ieo + 1, IE.length - 1);
  ok('if AND else bodies are both recursed', es.some((x) => x.text.trim() === 'p();') && es.some((x) => x.text.trim() === 'q();'), es.map((x) => x.text.trim()).join(' | '));
  ok(
    'a leading comment is not reported as the statement',
    es.some((x) => x.text.trim() === 'r();'),
    es.map((x) => x.text.trim()).join(' | ')
  );

  /* ── PROSE IS NOT CODE. Each of these declined for the wrong reason before the masked-view fix,
     and each loss was SILENT — a smaller denominator, no warning. */
  ok(
    'a comment mentioning "function" does not make a statement ineligible',
    classifyStatement('g(a); /* inside a function we test */') === 'EXPRESSION',
    classifyStatement('g(a); /* inside a function we test */')
  );
  ok('a comment mentioning "if" does not read as control flow', classifyStatement('/* if it fails */ g(a);') === 'EXPRESSION', classifyStatement('/* if it fails */ g(a);'));
  ok('a string containing "function" is still just an expression', classifyStatement('log("function");') === 'EXPRESSION', classifyStatement('log("function");'));
  ok('a comment-only fragment has no content to delete', classifyStatement('/* just a note */').startsWith('not-eligible'), classifyStatement('/* just a note */'));
  ok('…but a real nested function still declines', classifyStatement('var h = function () { return 1; };').startsWith('not-eligible'), classifyStatement('var h = function () { return 1; };'));

  /* The recursion guard reads the same masked view — asserted through the public splitter, since
     that is the layer where the loss actually happened. */
  const CM = 'function f(){ for (var i=0;i<3;i++) { /* calls a function */ h(i); } }';
  const cmo = CM.indexOf('{');
  const cms = splitStatements(CM, cmo + 1, CM.length - 1);
  ok(
    'a loop whose COMMENT says "function" is still recursed into',
    cms.some((x) => x.text.trim() === 'h(i);'),
    cms.map((x) => x.text.trim()).join(' | ')
  );

  /* ── AN OBJECT LITERAL IS NOT A BLOCK. Each of these came back as TWO fragments before
     `braceKind`, and each fragment produced source that does not parse. */
  const OB = 'function f(){ return c ? { d: a } : null; }';
  const obo = OB.indexOf('{');
  const obs = splitStatements(OB, obo + 1, OB.length - 1);
  ok(
    'a ternary returning an object literal stays ONE statement',
    obs.length === 1 && obs[0].text.trim() === 'return c ? { d: a } : null;',
    String(obs.length) + ' — ' + obs.map((x) => x.text.trim()).join(' | ')
  );
  const AS = 'function f(){ var o = { a: 1 }; g(o); }';
  const aso = AS.indexOf('{');
  const ass = splitStatements(AS, aso + 1, AS.length - 1);
  ok('an assigned object literal does not split its statement', ass.length === 2 && ass[0].text.trim() === 'var o = { a: 1 };', ass.map((x) => x.text.trim()).join(' | '));
  ok('`= {` is an expression brace', braceKind('x = {', 4) === 'expr');
  ok('`return {` is an expression brace', braceKind('return {', 7) === 'expr');
  ok('`) {` is a block brace', braceKind('if (c) {', 7) === 'block');
  ok('`; {` is a block brace', braceKind('a; {', 3) === 'block');
  ok('`=> {` is a block brace, not an object', braceKind('() => {', 6) === 'block');
  ok('an unknown predecessor errs toward block — a lost subject beats an unparseable mutant', braceKind('@ {', 2) === 'block');

  /* Every emitted subject must be a STATEMENT. A fragment is not merely useless: deleting it leaves
     source that does not parse, the suite fails to load, and a crash reads as KILLED. */
  const FRAG = 'function f(){ var d = p ? { x: 1 } : { x: 2 }; if (d) { q(d); } return d; }';
  const frago = FRAG.indexOf('{');
  const frags = splitStatements(FRAG, frago + 1, FRAG.length - 1);
  ok(
    'no emitted subject begins mid-expression',
    frags.every((x) => !/^[:?,]/.test(x.text.trim())),
    frags.map((x) => x.text.trim()).join(' | ')
  );

  ok(
    'a destructuring declaration is not split from its initialiser',
    (() => {
      const D = 'function f(){ const { a, b } = g(); h(a); }';
      const o = D.indexOf('{');
      const r = splitStatements(D, o + 1, D.length - 1);
      return r.length === 2 && r[0].text.trim() === 'const { a, b } = g();';
    })(),
    'see braceKind declarators'
  );
  ok('an expression FRAGMENT is declined, whatever produced it', classifyStatement('= f();') === 'not-eligible:unparseable', classifyStatement('= f();'));
  ok('…and so is a dangling ternary arm', classifyStatement(': null;') === 'not-eligible:unparseable', classifyStatement(': null;'));
  ok('a legal `break` is NOT declined by the parse backstop', classifyStatement('break;') === 'BREAK', classifyStatement('break;'));
  ok('a legal `return` is NOT declined by the parse backstop', classifyStatement('return a;') === 'RETURN');
  ok('an `await` statement is NOT declined by the parse backstop', classifyStatement('await g();') === 'EXPRESSION', classifyStatement('await g();'));

  /* A load failure and an assertion failure both exit 1. Only one of them is a kill. */
  ok('a completed suite reports its TAP plan', suiteReported('ok 1\n\n1..7\n✓ all 7 assertions passed') === true);
  ok('…even when it is failing', suiteReported('not ok 3\n\n1..54\n✕ 1 failing') === true);
  ok("…and through the runner's colour codes", suiteReported('\u001b[2m1..12\u001b[0m') === true);
  ok('a load failure reports NOTHING — not a kill', suiteReported('') === false);
  ok('…nor does a stack trace alone count', suiteReported('SyntaxError: Unexpected token\n  at foo') === false);
  ok('an unreported suite is INCONCLUSIVE even with a non-zero exit', classifyStatementVerdict(false, false) === 'INCONCLUSIVE');

  ok('deleting a `var` initialiser still parses', parsesAsStatement('var x ;') === true);
  ok('deleting a `let` initialiser still parses', parsesAsStatement('let x ;') === true);
  ok('deleting a `const` initialiser does NOT parse — unmeasurable, not killed', parsesAsStatement('const x ;') === false);

  /* ── RESUME. A new test must refuse the old verdicts: it can kill what the ledger calls a survivor. */
  {
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'sd-key-'));
    mkdirSync(join(root, 'tests'));
    mkdirSync(join(root, 'tools'));
    writeFileSync(join(root, 'tests', 'a.js'), 'one');
    writeFileSync(join(root, 'clock.js'), 'one');
    const key = (over) => resumeKeyB({ root, file: 'f.js', group: 'g', src: 's', subjects: 2, ...over });
    const k0 = key();
    ok('CONTROL: the same inputs give the same resume identity', key() === k0);
    ok('a changed source moves the resume identity', key({ src: 't' }) !== k0);
    writeFileSync(join(root, 'tests', 'a.js'), 'two');
    const k1 = key();
    ok('a changed test moves the resume identity', k1 !== k0);
    writeFileSync(join(root, 'clock.js'), 'two');
    ok('a changed second module moves the resume identity', key() !== k1);
    rmSync(root, { recursive: true, force: true });
  }

  /* ── ETA. The estimate is arithmetic a reader can check, so it is tested like any other output. */
  ok('ETA is rounds-remaining × per-run, not subjects × per-run', etaSeconds(0, 126, 8, 295) === 16 * 295, String(etaSeconds(0, 126, 8, 295)));
  ok('…and it shrinks as subjects complete', etaSeconds(120, 126, 8, 295) === 295, String(etaSeconds(120, 126, 8, 295)));
  ok('a finished run has zero left, never negative', etaSeconds(126, 126, 8, 295) === 0 && etaSeconds(200, 126, 8, 295) === 0);
  ok('one job is not divided away', etaSeconds(0, 5, 1, 10) === 50, String(etaSeconds(0, 5, 1, 10)));
  ok('jobs greater than subjects still needs one round', etaSeconds(0, 3, 8, 10) === 10, String(etaSeconds(0, 3, 8, 10)));
  ok(
    'durations read in the units a human waits in',
    fmtDuration(4720) === '1h18m' && fmtDuration(295) === '4m55s' && fmtDuration(9) === '9s',
    fmtDuration(4720) + ' ' + fmtDuration(295) + ' ' + fmtDuration(9)
  );
  ok('a nonsense duration says so rather than printing NaN', fmtDuration(Number.NaN) === '?' && fmtDuration(-1) === '?');
  ok(
    'the progress line states the cost the estimate rests on',
    /\[ 42\/126  33%\].*KILLED.*4m55s\/run × 8 jobs.*54m05s left/.test(progressLine(42, 126, 8, 295, 'KILLED')),
    progressLine(42, 126, 8, 295, 'KILLED')
  );

  /* ── BRACELESS BODIES. A miss here leaves no invalid text, so only a count can see it. */
  const BL = 'function f(){ if (c) continue; k(); }';
  const blo = BL.indexOf('{');
  const bls = splitStatements(BL, blo + 1, BL.length - 1);
  ok(
    'a braceless if BODY is a subject in its own right',
    bls.some((x) => x.text.trim() === 'continue;'),
    bls.map((x) => x.text.trim()).join(' | ')
  );
  ok(
    '…and the if statement itself is still emitted (and will decline)',
    bls.some((x) => x.text.trim().startsWith('if (c)')),
    bls.map((x) => x.text.trim()).join(' | ')
  );
  const EB = 'function f(){ if (c) a(); else b(); }';
  const ebo = EB.indexOf('{');
  const ebs = splitStatements(EB, ebo + 1, EB.length - 1);
  ok(
    'a braceless else body is a subject',
    ebs.some((x) => x.text.trim() === 'b();'),
    ebs.map((x) => x.text.trim()).join(' | ')
  );
  const NP = 'function f(){ for (var i = 0; i < n(x); i++) g(i); }';
  const npo = NP.indexOf('{');
  const nps = splitStatements(NP, npo + 1, NP.length - 1);
  ok(
    'a header with nested parens does not swallow the body',
    nps.some((x) => x.text.trim() === 'g(i);'),
    nps.map((x) => x.text.trim()).join(' | ')
  );
  const BR = 'function f(){ if (c) { a(); } k(); }';
  const bro = BR.indexOf('{');
  const brs = splitStatements(BR, bro + 1, BR.length - 1);
  ok('a BRACED body is not double-counted by the braceless path', brs.filter((x) => x.text.trim() === 'a();').length === 1, brs.map((x) => x.text.trim()).join(' | '));

  /* The six INCONCLUSIVE subjects of the first full run were all this shape. */
  ok(
    'deleting a brace-less body leaves a parseable head',
    (() => {
      const B = 'function f(){ for (var i=0;i<2;i++) if (a > m) m = a; }';
      const o = B.indexOf('{');
      const st = splitStatements(B, o + 1, B.length - 1).find((x) => x.text.trim() === 'm = a;');
      if (!st) return false;
      const mut = deleteStatement(B, st, 'EXPRESSION');
      return parsesAsStatement(mut.slice(mut.indexOf('for'), mut.lastIndexOf('}'))) || /if \(a > m\)\s*;/.test(mut);
    })()
  );
  ok(
    'the deletion keeps the source length',
    (() => {
      const B = 'function f(){ x = 1; y = 2; }';
      const o = B.indexOf('{');
      const st = splitStatements(B, o + 1, B.length - 1)[0];
      return deleteStatement(B, st, 'EXPRESSION').length === B.length;
    })()
  );
  ok('a return is eligible', classifyStatement('return a;') === 'RETURN');
  ok('a throw is eligible', classifyStatement('throw new Error("x");') === 'THROW');
  ok('a call is an expression statement', classifyStatement('g(a);') === 'EXPRESSION');
  ok('a declaration WITH an initialiser is eligible', classifyStatement('var a = 1;') === 'VARIABLE_DECLARATION');
  ok('…WITHOUT one is not — nothing to delete', classifyStatement('var a;').startsWith('not-eligible'), classifyStatement('var a;'));
  ok('a control-flow header declines — it owns a body', classifyStatement('if (x) { y(); }').startsWith('not-eligible'));
  ok('a nested function declines — deleting it removes a binding', classifyStatement('var f = function(){};').startsWith('not-eligible'));
  ok('an arrow declines for the same reason', classifyStatement('var f = () => 1;').startsWith('not-eligible'));
  ok('an unrecognised construct declines rather than guessing', classifyStatement('').startsWith('not-eligible'));
  /* The bare-`;` rule. Found by RUNNING it: the first live pseudo-tested statement reported against
     clock.js was a lone semicolon, and 14 of 85 subjects on that file were the same shape. */
  ok('a bare `;` has nothing to delete', classifyStatement(';').startsWith('not-eligible'), classifyStatement(';'));
  ok('…and so does `;;`', classifyStatement(';;').startsWith('not-eligible'));
  ok('…and whitespace around one', classifyStatement('  ;  ').startsWith('not-eligible'));
  ok('but a real statement is still eligible', classifyStatement('g(a);') === 'EXPRESSION');

  /* The declaration adaptation — the binding must survive. */
  const D = 'var x = compute();';
  const dm = deleteStatement(D, { start: 0, end: D.length }, 'VARIABLE_DECLARATION');
  ok('deleting a declaration keeps the BINDING', /^var x\s*;?\s*$/.test(dm.replace(/\s+/g, ' ').trim().replace(/\s*;$/, ';').replace(/ ;/, ';')), JSON.stringify(dm));
  ok('…and the mutant is the same LENGTH, so other offsets stay valid', dm.length === D.length, `${dm.length} vs ${D.length}`);

  const E = 'g(a);';
  const em = deleteStatement(E, { start: 0, end: E.length }, 'EXPRESSION');
  /* ⚠️ EXPECTATION CHANGED DELIBERATELY, from "blanks to nothing" to "leaves an empty statement".
     The old form removed the semicolon with the statement, which is fine inside a block and fatal
     for the sole statement of a brace-less body — `if (a > m) m = a;` became `if (a > m)` and did
     not parse. Six of 179 subjects on the first full clock.js run were that shape. The assertion
     was not wrong about blanking; it pinned a behaviour that the brace-less recursion later made
     unsafe, which is why it is edited rather than deleted. */
  ok('deleting an expression statement leaves an empty statement', em.trim() === ';', JSON.stringify(em));
  ok('…also length-preserving', em.length === E.length);

  ok('a suite that still passes ⇒ PSEUDO_TESTED_STATEMENT', classifyStatementVerdict(true, true) === 'PSEUDO_TESTED_STATEMENT');
  ok('a suite that fails ⇒ KILLED', classifyStatementVerdict(true, false) === 'KILLED');

  /* ── THE VERDICT: what this tool may and may not claim about the COUNT ──────────────────────────── */
  const vMeasured = gateVerdict({ file: 'ecgdex-dsp.js', subjects: 126, pseudoTested: 12, inconclusive: 3, baselineRed: false, commit: null });
  ok('a measured Level B run is UNKNOWN, never PASS — the count has no pre-stated threshold', vMeasured.status === 'UNKNOWN', 'got ' + vMeasured.status);
  ok('…and it says WHY, naming the absent baseline rather than the counts', /no pre-stated criterion/.test(vMeasured.reason || '') && /no committed baseline/.test(vMeasured.reason || ''));
  ok(
    'a 0-pseudo-tested run is ALSO UNKNOWN — a clean count is not a pass either',
    gateVerdict({ file: 'x.js', subjects: 40, pseudoTested: 0, inconclusive: 0, baselineRed: false, commit: null }).status === 'UNKNOWN'
  );
  /* PLANT · the ratchet seam. Given a committed baseline, one EXTRA pseudo-tested statement reds — which is
     the row's remedy shape, proven to work so that UNKNOWN is a statement about the missing baseline and
     not about this code. */
  const grown = gateVerdict({ file: 'x.js', subjects: 40, pseudoTested: 5, inconclusive: 0, baselineRed: false, commit: null, baseline: { pseudoTestedStatements: 4 } });
  ok('PLANT · one newly pseudo-tested statement against a baseline ⇒ FAIL', grown.status === 'FAIL', 'got ' + grown.status);
  ok('PLANT · …and the reason names how many are new', /1 newly pseudo-tested/.test(grown.reason || ''), grown.reason || 'no reason');
  ok(
    'CONTROL · the same count AT the baseline ⇒ PASS',
    gateVerdict({ file: 'x.js', subjects: 40, pseudoTested: 4, inconclusive: 0, baselineRed: false, commit: null, baseline: { pseudoTestedStatements: 4 } }).status === 'PASS'
  );
  ok(
    'CONTROL · a baseline is never inferred — the same counts without one are UNKNOWN',
    gateVerdict({ file: 'x.js', subjects: 40, pseudoTested: 5, inconclusive: 0, baselineRed: false, commit: null }).status === 'UNKNOWN'
  );
  /* The two refusals, which ARE decisions and were exit codes only. */
  const red = gateVerdict({ file: 'x.js', subjects: 0, pseudoTested: 0, inconclusive: 0, baselineRed: true, commit: null });
  ok('a RED baseline suite ⇒ NOT_RUN with checked:0 — nothing was examined', red.status === 'NOT_RUN' && red.population.checked === 0, red.status + ' checked=' + red.population.checked);
  const none = gateVerdict({ file: 'x.js', subjects: 0, pseudoTested: 0, inconclusive: 0, baselineRed: false, commit: null });
  ok('no eligible statement ⇒ NOT_APPLICABLE, not PASS — eligibility fails closed', none.status === 'NOT_APPLICABLE', 'got ' + none.status);
  ok(
    'every emitted object validates under verdict.js',
    [vMeasured, grown, red, none].every((v) => Verdict.validate(v).ok)
  );
  ok('a mutant that never ran ⇒ INCONCLUSIVE, never KILLED', classifyStatementVerdict(false, false) === 'INCONCLUSIVE');
  ok('…and never PSEUDO_TESTED either — an absent run is not evidence', classifyStatementVerdict(false, true) === 'INCONCLUSIVE');

  ok('the allowlist is explicit, not a glob', LEVEL_B_ALLOWLIST.length === 5 && LEVEL_B_ALLOWLIST.indexOf('clock.js') >= 0);
  ok('eligible kinds are named after PseudoSweep Stmt.Type', ELIGIBLE.indexOf('VARIABLE_DECLARATION') >= 0 && ELIGIBLE.indexOf('RETURN') >= 0);

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

if (IS_MAIN && !process.argv.includes('--selftest')) {
  /* §1's covPath/resumePath defaults resolve through the shared-state helper — imported HERE, the
     scope that uses it. The first version imported it inside runLevelB (which never touches it), so
     every REAL invocation threw ReferenceError at covPath while the selftest — which cannot reach
     this block — stayed green. CI's biome unused-variable red caught a latent crash. */
  const { join: _j, dirname: _d } = await import('node:path');
  const { fileURLToPath: _f } = await import('node:url');
  const { resolveStatePath } = await import('./mutation-map.mjs');
  const ROOT = _j(_d(_f(import.meta.url)), '..');
  const argv = process.argv.slice(2);
  const opt = (f, d) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
  };
  const file = opt('--file', '');
  const group = opt('--group', '');
  /* Default to the sweep programme's own coverage artefact, so the precondition is ON unless the
     file genuinely has no record. An absent default would make the safe path the one nobody types. */
  const covPath = opt('--cov', resolveStatePath(ROOT, 'cov/coverage-final.json')); /* §1: shared-first */
  /* Resume is OPT-IN: a stale ledger silently reused would be worse than a slow restart, so the
     operator asks for it and the fingerprint decides whether it is honoured. */
  const resumePath = argv.includes('--resume')
    ? opt('--resume-file', resolveStatePath(ROOT, 'levelb-' + file.replace(/[^A-Za-z0-9]+/g, '-') + '-' + group.replace(/[^A-Za-z0-9]+/g, '-') + '.jsonl')) /* §1 */
    : null;
  if (!file || !group) {
    console.error('usage: node tools/stmt-delete.mjs --file <f> --group <g> [--jobs N] [--json] [--cov <f>] [--resume [--resume-file <f>]]');
    process.exit(2);
  }
  if (LEVEL_B_ALLOWLIST.indexOf(file) < 0) {
    console.error('✗ ' + file + ' is not on the Level-B allowlist: ' + LEVEL_B_ALLOWLIST.join(', '));
    console.error('  SDL is experimental and costs one suite run per statement, so it is pointed deliberately.');
    process.exit(2);
  }
  /* The copies that the workers score come from the checkout this tool lives in. A run by full path
     from another checkout would score a source that the caller never changed, so it refuses here. */
  judgeRootOrDie(import.meta.url);
  const os = await import('node:os');
  const jobs = Math.max(1, Number(opt('--jobs', String(Math.max(1, os.cpus().length - 2)))) || 1);
  const out = await runLevelB(file, group, jobs, covPath, resumePath);
  const ps = out.results.filter((r) => r.verdict === 'PSEUDO_TESTED_STATEMENT');
  const inc = out.results.filter((r) => r.verdict === 'INCONCLUSIVE');
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...out, pseudoTestedStatements: ps.length, inconclusive: inc.length, invalidRate: out.subjects ? inc.length / out.subjects : 0 }, null, 2));
  } else {
    console.log('\n▸ LEVEL B · ' + out.file + ' · ' + out.subjects + ' eligible statement(s)');
    console.log('  PSEUDO-TESTED STATEMENTS ' + ps.length + '   killed ' + (out.results.length - ps.length - inc.length) + '   inconclusive ' + inc.length);
    console.log('  invalid/inconclusive rate ' + ((100 * inc.length) / Math.max(1, out.subjects)).toFixed(1) + '%  — mutate.mjs:181 predicted this would be high; measure, do not assume');
    console.log('\n  Level B is REPORTED SEPARATELY from Level A. A file with 0 pseudo-tested');
    console.log('  FUNCTIONS and N pseudo-tested STATEMENTS is the expected shape, not a contradiction.');
  }
  /* ONE object, on both output forms — the count it reports is UNKNOWN until a baseline is committed. */
  console.log('VERDICT (tepna.verdict/1) ' + JSON.stringify(gateVerdict({ file, subjects: out.subjects, pseudoTested: ps.length, inconclusive: inc.length, baselineRed: false, commit: gitShort() })));

  /* ── THE KNOWN-ANSWER CHECK — three statements whose verdict is decided before the run ───────
     `xmt-fixture.js` plants E (observed, must be KILLED), F (executed and observed by nothing, must
     be PSEUDO_TESTED_STATEMENT) and G (truly equivalent, which this tool reports pseudo-tested and
     is WRONG to). All three expectations lived in the fixture's own comments, so a run could
     disagree with each of them and still exit 0.

     G alone is satisfied by a tool that answers PSEUDO_TESTED_STATEMENT for everything, which is why
     the comparison reads the SET: E demands the opposite answer in the same function, so a constant
     answer in either direction breaks a row. `refuteConstantAnswer` in tools/xmt-ground-truth.mjs
     measures that, and its selftest runs it over the whole vocabulary. */
  if (file === XMT_FIXTURE) {
    const gt = groundTruthVerdict({ observed: out.results, level: 'B', commit: gitShort() });
    console.log('GROUND TRUTH (tepna.verdict/1) ' + JSON.stringify(gt));
    if (gt.status !== 'PASS') {
      console.error('\n\u2717 ' + file + ' is the KNOWN-ANSWER fixture, and this run disagrees with its table.');
      for (const d of gt.result?.disagreed || []) console.error('    ' + d.id + '  ' + d.subject + ': the table expects ' + d.expect + ' and this run says ' + d.got);
      for (const u of gt.result?.unobserved || []) console.error('    ' + u.id + '  ' + u.subject + ': the table expects ' + u.expect + ' and this run reported nothing');
      for (const r of gt.result?.shapeRefused || []) console.error('    ' + r.id + '  ' + r.subject + ': this run answered ' + JSON.stringify(r.got) + ', outside the level-B vocabulary');
      console.error('  The fixture and its gate group in tests/dex-tests.js decide each verdict TOGETHER.');
      console.error('  Read tools/xmt-ground-truth.mjs before you change either half.');
      process.exit(4);
    }
  }
}
