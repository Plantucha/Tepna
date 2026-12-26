#!/usr/bin/env node
/*
 * tools/probe-equivalence.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * IS A SURVIVING MUTANT A TEST GAP, OR IS IT UNKILLABLE? — the general form.
 *
 * A survivor is not automatically a gap: `if (lo < 0) lo = 0` mutated to `<=` still assigns 0 when
 * lo IS 0, and no input will ever separate them. This loads the original and each mutant in separate
 * vm realms, runs a battery through both, and diffs the output — so the question is answered by
 * execution rather than by reading.
 *
 * WHY THIS EXISTS WHEN `probe-clock-equivalence.mjs` ALREADY DID IT. That tool hardcodes `clock.js`,
 * its battery and its callable surface, and it is the ONLY prober in the repo. Meanwhile ~83
 * classifications had been measured with a battery and written down in BRIEF PROSE — 15 for
 * `lombScargle`, 28 for `parsePPG`, 15 for `capture.run_polar` — while `tools/mutate-equivalence.json`
 * carried `clock.js` and nothing else. The batteries that produced them were never committed, so
 * those verdicts cannot be re-checked, widened, or re-run against moved code.
 *
 * That is the failure this file addresses, and transcription was NOT an option:
 * MUTATION-EQUIVALENCE §8.4 — "writing twelve entries from a prose summary would be inventing data
 * of exactly the kind this mechanism exists to replace". So the entries are re-derived by running.
 *
 * ── THE TWO RULES THAT MAKE A VERDICT WORTH ANYTHING ──────────────────────────────────────────
 *
 * 1 · A POSITIVE CONTROL MUST LIVE IN THE SAME FUNCTION AS THE MUTANT IT CLEARS.
 *     A battery that never reaches the code reports "equivalent" — about ITSELF, not about the code —
 *     and that reading is indistinguishable from a real equivalence. So every family first replays
 *     mutants the sweep actually KILLED: a test caught them, therefore a sound battery must separate
 *     them too. If any control comes back equivalent the family prints BLIND and every verdict in it
 *     is void and never emitted.
 *       Not hypothetical. `probe-clock-equivalence`'s first run (2026-08-09) came back 3-of-14 BLIND,
 *     and the sweep before it had cleared those survivors on a battery whose only control sat in a
 *     DIFFERENT function. Hence: the control must be in the family, not merely in the file.
 *
 * 2 · A BATTERY THAT PRODUCES ONE ANSWER FOR EVERY INPUT HAS MEASURED NOTHING.
 *     #1052's first `loadOwnExport` probe reported 0 of 22 distinguishable — a complete artefact. It
 *     read `PPGDSP.loadOwnExport`, which is undefined (the function hangs off `PpgDex`), so every
 *     case threw the identical "not a function" and original matched mutant BY CONSTRUCTION. A probe
 *     that never runs its subject is indistinguishable from one that finds everything equivalent.
 *       So a battery returns an ARRAY — one entry per input, not a pre-joined digest — and the engine
 *     refuses a family whose baseline has fewer than `minDistinct` distinct entries. Variety in the
 *     BASELINE is the evidence that the subject actually ran.
 *
 * A third rule is the caller's, and it cannot be automated: kill with an input that MAGNIFIES the
 * mutant, not merely one that reaches it. `f >= 0.003` → `>` costs one unit in 3910 at 0.0401 Hz and
 * 27 % at exactly 0.003 Hz (#1052). Reaching is necessary; separating is the point.
 *
 * ── WHAT A VERDICT MEANS ──────────────────────────────────────────────────────────────────────
 * DISTINGUISHABLE   an input separates original from mutant ⇒ a test CAN kill it. Real gap, debt.
 * no-distinguishing every input produced byte-identical output. STRONG EVIDENCE, NOT PROOF — a proof
 *                   needs an argument over the whole input domain. `--emit` therefore records the
 *                   battery size in each entry's `probe`, so a claim can be widened rather than
 *                   re-litigated. A wider battery can only ever find MORE, never fewer.
 * REALM-FAIL        the mutant does not parse or the subject vanished. Not a verdict; never emitted.
 *
 * A difference caused by the PROBE REALM is not evidence about the code — #1052 discarded one where
 * the mutant differed only by "DexClock is not defined", because the probe realm has no co-loaded
 * clock while the suite does. Give the realm what the suite gives it (`deps` in the battery), or
 * exclude the function.
 *
 * USAGE
 *   node tools/mutate.mjs --file ppgdex-dsp.js --limit 2000 --bail --json > /tmp/sweep.json
 *   node tools/probe-equivalence.mjs --file ppgdex-dsp.js --sweep /tmp/sweep.json
 *   node tools/probe-equivalence.mjs --file ppgdex-dsp.js --sweep /tmp/sweep.json --emit
 *   node tools/probe-equivalence.mjs --selftest        # known-answer; runs no sweep, writes nothing
 *   node tools/probe-equivalence.mjs --verdict-sample  # the emitted object, no sweep, no realms
 *
 * ── THE VERDICT (VERDICT-CONTRACT adoption, 2026-09-22) ───────────────────────────────────────────
 * Keyed on the CONTROLS, not the survivors — the survivors are what this tool exists to adjudicate,
 * so scoring one would convict the `if (lo < 0) lo = 0` -> `<=` case above, which is correct code.
 * The criterion is RULE 1 made machine-readable: every declared family's battery must be PROVEN to
 * reach its function by separating the same-function mutants a test already killed.
 *   PASS           every evaluated family separated all its controls.
 *   FAIL           >=1 family is BLIND — a control a test killed read as equivalent, so that family's
 *                  verdicts are void. It convicts the BATTERY, never the subject file.
 *   UNDERPOWERED   no family could be evaluated at all (all skipped / degenerate / uncontrolled).
 *   NOT_RUN        the baseline realm did not build; nothing was examined.
 * Population is in FAMILIES: checked = families whose controls RAN (clean or blind — both were
 * evaluated) · excluded = families withheld before that point, each counted BY REASON in `result`.
 *
 * ⚠️ A CONTROL WHOSE REALM FAILS TO LOAD USED TO VANISH IN THE PARTIAL CASE. `if (r.err) continue;`
 * skipped it before `ctlRan` counted it, and the only guard was the all-or-nothing `if (!ctlRan)`.
 * So 12 sampled controls of which 8 failed to load printed `controls: 4/4 killed mutants separated`
 * — no mention that two thirds of the reach evidence never ran. (The sibling
 * `probe-clock-equivalence.mjs` had the same line with NO floor at all; residue
 * `2026-09-22-probe-control-realm-failures-vanished`.) Now counted, printed and carried.
 *
 * --emit writes `no-distinguishing-input` entries into tools/mutate-equivalence.json, keyed
 * `(line, op, before)` exactly as `classifySurvivors` reads them. It NEVER writes a DISTINGUISHABLE
 * one: those are real gaps and stay in the denominator, because a classification file is not a place
 * to launder debt into a better number.
 *
 * The battery for a file lives in `tools/probe-batteries/<file>.mjs`. Adding a file is a battery, not
 * a fork of this engine.
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { gitShort, makeVerdict } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { exitFor } from './verdict-exit.mjs';
import { writeRootOrDie } from './write-root.mjs';
import { escapeRe } from './regex-escape-core.mjs';
import { openRealm, runFamily } from './probe-realm.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
/* Importable: the pure helpers below are known-answer tested, and a module that runs its CLI on
   import cannot be tested by anything but a subprocess. */
const IS_MAIN = isCliEntry(import.meta.url);

/* ── The enclosing-function range, read from the source ───────────────────────────────────────
   A family is a FUNCTION, not a line window a human guessed, because rule 1 is about the function —
   a control only proves reach if it lives in the code the battery claims to exercise.

   Blank out everything that is not code — strings, template literals, both comment forms, and REGEX
   LITERALS — replacing each character with a space so every offset and line number is preserved.

   Counting braces without this does not merely mis-measure, it fails in the direction that destroys
   the method: on `ppgdex-dsp.js` a naive counter ran `lombScargle` from L1865 to L2582 (588 lines
   past its end, swallowing six unrelated functions), so 9 of its 11 "same-function controls" were
   mutants of code the battery has no business reaching — and the family duly reported BLIND. An
   over-wide family manufactures blindness; an over-narrow one manufactures a clean bill. Neither is
   survivable, and the brace inside `/* … { … *\/` or `/[{]/` is enough to cause it. */
export function stripNonCode(src) {
  const out = src.split('');
  const blank = (i) => {
    if (out[i] !== '\n') out[i] = ' ';
  };
  let i = 0;
  const n = src.length;
  /* Whether a `/` here opens a regex or is division: after a value (identifier, number, `)`, `]`)
     it is division; after an operator, `(`, `,`, `{`, `;`, `return` etc. it opens a regex. */
  let prevSignificant = '';
  while (i < n) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') blank(i++);
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      blank(i++);
      blank(i++);
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) blank(i++);
      blank(i++);
      blank(i++);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      blank(i++);
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') blank(i++);
        if (i < n) blank(i++);
      }
      blank(i++);
      prevSignificant = 'x';
      continue;
    }
    if (ch === '/' && !/[\w$)\]]/.test(prevSignificant)) {
      // regex literal — consume to the unescaped closing slash, honouring a character class
      blank(i++);
      let cls = false;
      while (i < n && src[i] !== '\n') {
        const c = src[i];
        if (c === '\\') {
          blank(i++);
          blank(i++);
          continue;
        }
        if (c === '[') cls = true;
        else if (c === ']') cls = false;
        else if (c === '/' && !cls) {
          blank(i++);
          break;
        }
        blank(i++);
      }
      prevSignificant = 'x';
      continue;
    }
    if (!/\s/.test(ch)) prevSignificant = ch;
    i++;
  }
  return out.join('');
}

export function functionRange(src, name) {
  const code = stripNonCode(src);
  const lines = code.split('\n');
  /* §8 (MUTATION-PROGRAM-FOLLOWUPS): arrow consts were INVISIBLE — `const rmssd = (a) => {…}`
     resolved to null, so whole families claimed nothing and probe-coverage warned unresolved-fn.
     The declaration is now any of: `function NAME(` · `const/let/var NAME = (…) =>` (async ok,
     single-param-no-parens ok) · `const/let/var NAME = function`. Escaping also widened from `$`
     alone to every metacharacter — same three-character fix killcheck's copy already carries. */
  const esc = escapeRe(name);
  const decl = new RegExp('(?:^|[^\\w$.])(?:function\\s+' + esc + '\\s*\\(|(?:const|let|var)\\s+' + esc + '\\s*=\\s*(?:async\\s*)?(?:function\\b|\\(|[\\w$]+\\s*=>))');
  /* 🔴 AMBIGUITY IS A REFUSAL, NOT A COIN FLIP (MUTATION-PROGRAM-FOLLOWUPS §10.5).
     Scanning for the FIRST declaration and stopping is what §10.5 records costing a whole run: a
     harness "mutated `computeRMSSDarc` and reported the result under the name of a function it had
     never touched". Its remedy is that a locating tool must fail loudly when the pattern is absent
     or AMBIGUOUS, printing a `hits > 1` count.
     ⚠️ Live in this tree: `oxydex-dsp.js` declares `_median` TWICE (lines 1900 and 7168, different
     scopes, DIFFERENT BODIES — one returns null on empty, the other does not). Every tool scoping to
     `_median` silently took the first.
     Absent still returns null — "no such function" is actionable. Ambiguous is not: there is no
     correct single range, so returning one is the bug. Mirrors killcheck's copy, per the standing
     rule that the copies agree about what a function is. */
  const _decls = [];
  for (let i = 0; i < lines.length; i++) if (decl.test(lines[i])) _decls.push(i + 1);
  if (_decls.length > 1) {
    throw new Error(
      `functionRange: ${JSON.stringify(name)} is AMBIGUOUS — ${_decls.length} declarations at lines ` +
        `${_decls.join(', ')}. Returning the first would report a verdict about a function the caller may not mean.`
    );
  }
  let start = -1;
  for (let i = 0; i < lines.length; i++)
    if (decl.test(lines[i])) {
      start = i;
      break;
    }
  if (start < 0) return null;
  /* A CONCISE arrow (`=> expr`, no braces) has no block to count — its range is its own line. The
     brace counter below would otherwise swallow the rest of the file into a fake range. Multi-line
     concise bodies are an accepted, documented miss: rare here, and a miss returns a 1-line range
     (under-claims) rather than a wrong big one. */
  if (/=>\s*[^\s{]/.test(lines[start])) return { start: start + 1, end: start + 1 };
  let depth = 0,
    seen = false;
  for (let i = start; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{') {
        depth++;
        seen = true;
      } else if (ch === '}') {
        depth--;
        if (seen && depth === 0) return { start: start + 1, end: i + 1 };
      }
    }
  }
  return null;
}

/* Even stride INCLUDING BOTH ENDS — late lines in a long function must be represented among the
   controls, or the battery is only proven to reach the top of it. A plain `i * len/n` stride does
   not reach the tail (over 10 items picking 3 it stops at index 6 of 9), which is the half a control
   sample most needs to cover: the deepest, least-exercised code sits at the end of a long function. */
/** `functionRange`, with its ambiguity refusal as a value: { range } or { range: null, ambiguous: <text> }. */
export function locateFamily(src, fn) {
  try {
    return { range: functionRange(src, fn), ambiguous: null };
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (!/AMBIGUOUS/.test(msg)) throw e;
    return { range: null, ambiguous: msg.split('\n')[0] };
  }
}

/** Two answers of one family on the unchanged source are the same list, member by member. */
export function sameAnswers(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function sampleEvenly(arr, n) {
  if (n <= 0) return [];
  if (arr.length <= n) return arr.slice();
  if (n === 1) return [arr[0]];
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.round((i * (arr.length - 1)) / (n - 1))]);
  return out;
}

export const mutantKey = (m) => m.line + '|' + m.op + '|' + (m.after || '').trim();

/* ── CONTROLS ARE A NAMED SET, NEVER A REMAINDER ───────────────────────────────────────────────
   RULE 1 wants controls the sweep KILLED. Until 2026-10-19 this tool had no kill list to read:
   `mutate.mjs --json` shipped `killed` as a COUNT, so the pool was taken by subtraction — every
   in-range mutant that was neither a survivor nor an invalid. That identity holds only for a sweep
   that tested every mutant it enumerated. Under `--only '<glob>'` it is false, and silently: the
   untested mutants dominate the remainder, a control that never ran cannot fail, and the battery
   then reads clean by arithmetic. Measured on #3699's oxydex battery, which reported 55 of 55, 30 of
   30 and 25 of 25 controls surviving nothing over a scope that tested a fraction of the file
   (residue 2026-10-19-probe-controls-inferred-by-subtraction).

   `null` is the answer for a sweep that named no kills, and it is NOT an empty pool. An empty pool
   says the sweep killed nothing in this function; `null` says this sweep cannot say. A caller owes
   those two outcomes different words. A `killedMutants: null` from a failed canary arrives here too,
   which is right: kill detection under doubt is no evidence of reach. */
export const killedKeySet = (sweep) => (Array.isArray(sweep && sweep.killedMutants) ? new Set(sweep.killedMutants.map(mutantKey)) : null);

/* The in-range control pool, or `null` when the sweep named no kills. Never a subtraction. */
export function controlPool(dry, inRange, killedKeys) {
  if (!killedKeys) return null;
  return dry.filter((m) => inRange(m) && killedKeys.has(mutantKey(m)));
}

/* ── A SWEEP ARRIVES IN TWO FORMATS, AND THIS TOOL COULD ONLY READ ONE ────────────────────────
   `mutate.mjs --json` emits NDJSON — one dense line per file — so the original reader took the first
   line starting with `{` and parsed that. `tools/mutation-crawl.mjs:365` writes the SAME record
   `JSON.stringify(rec, null, 2)`, pretty-printed, whose first `{`-line is the bare character `{`.

   The two tools were built to feed each other and could not. MUTATION-PROGRAM §2a says the crawl
   sweeps sit on disk "each with its complete survivor list in exactly the shape `probe-equivalence`
   reads"; that was written from the record's field names, never from running it, and it is false.
   Measured 2026-08-09 on `hrvdex-dsp.js.sweep.json`: `SyntaxError: Expected property name or '}' at
   position 1`, under an error message that told the reader the file had no JSON object in it when
   the whole file IS one. 298 survivors were unreachable behind a newline.

   Whole-file first, because it is the unambiguous case: a pretty-printed record cannot be valid
   NDJSON, and a one-line NDJSON record with a single file in it parses identically either way. The
   line scan stays for the genuine multi-file NDJSON stream. */
export function parseSweep(text) {
  const t = text.trim();
  if (!t) throw new Error('empty file — a sweep that wrote nothing is not a sweep of nothing');
  try {
    return JSON.parse(t);
  } catch (_) {
    /* not whole-file JSON — fall through to the NDJSON stream */
  }
  const line = text.split('\n').find((l) => l.trim().startsWith('{'));
  if (!line) throw new Error('neither whole-file JSON nor NDJSON — no parseable JSON object found');
  try {
    return JSON.parse(line);
  } catch (e) {
    throw new Error('found a `{` line but it does not parse: ' + String(e && e.message).slice(0, 80));
  }
}

/* A baseline whose every input produced the same answer proves the subject never ran (rule 2). */
export function batteryIsDegenerate(baseline, minDistinct) {
  return new Set(baseline).size < minDistinct;
}

/* ── RE-APPLYING A MUTANT FROM JSON, WITHOUT REBUILDING IT FROM A DISPLAY FIELD ───────────────
   `mutate.mjs` records `before`/`after` TRUNCATED AT 100 CHARACTERS — they are what a terminal
   prints and what `(line, op, before)` keys on, never a copy of the line. The executable mutation is
   a closure `apply()` that JSON cannot carry. This function used to rebuild the line as
   `indent + after.trim()`, so on any source line longer than 100 chars it wrote back a line cut
   mid-expression, and the realm then failed to parse it.

   That failed CLOSED — an unparseable realm is never emitted as an equivalence — but it failed
   SILENTLY and at scale: measured 2026-08-09 on hrvdex-dsp.js, 42 of 217 probed survivors reported
   `REALM-FAIL … Unexpected token 'const'`, which reads as a fact about the mutant and was a fact
   about this line. 19 % of the file's survivors were dropped from the measurement while the run
   printed a confident count of the rest. CLAUDE.md §👥.4b, in a third tool.

   `mutate.mjs --dry-run --json` now also emits `mutated` — the same line, untruncated. Prefer it.
   Without it, REFUSE: a truncated reconstruction is indistinguishable from a mutant that genuinely
   does not parse, and guessing here is what produced the 42. */
export function applyMutant(lines, m) {
  const L = lines.slice();
  if (typeof m.mutated === 'string') {
    L[m.line - 1] = m.mutated;
    return L.join('\n');
  }
  const after = (m.after || '').trim();
  const src = L[m.line - 1];
  if (after.length >= 100 && src.trim().length > after.length)
    throw new Error(`mutant L${m.line} [${m.op}] has no \`mutated\` field and its \`after\` is truncated at ${after.length} chars — re-enumerate with a current mutate.mjs`);
  L[m.line - 1] = src.match(/^\s*/)[0] + after;
  return L.join('\n');
}

/** Which of `emit` are not already in `existing`. PURE, and exported so the asymmetry below is
    testable rather than buried in the emit branch.

    ⚠️ `line|op|before` IS NOT UNIQUE. Two mutations of the same operator on one line collapse to one
    key — measured on pulsedex-dsp.js:197, which carries two `num → 0` mutants (the `<= 1500`
    threshold and the `Math.max(0.55, …)` floor) with identical `before` text. In `mutate.mjs` that
    collision mis-paired a draft (#1793). HERE it would be worse: marking one mutant equivalent would
    silently excuse the OTHER, suppressing a real killable mutant from the queue — the direction this
    ledger's rules call unrecoverable.

    THE FALLBACK IS DELIBERATELY ASYMMETRIC, because the two errors are not symmetric. A false
    "already recorded" SUPPRESSES a needed entry; a false "new" writes a duplicate. So a legacy entry
    (no `after`) still dedups by its 3-field key ONLY where that key is unambiguous across both sides;
    where it collides, the candidate is treated as NEW. Noise is recoverable, a silently excused
    mutant is not. */
export function newEntries(existing, emit) {
  const ekey = (e) => e.line + '|' + e.op + '|' + e.before + '|' + (e.after ?? '');
  const k3 = (e) => e.line + '|' + e.op + '|' + e.before;
  /* A key COLLIDES when two DISTINCT mutants share it — which shows up as two entries with that key
     on ONE side. Counting `existing.concat(emit)` instead would call every legacy dedup a collision,
     because a recorded entry and its own re-emitted candidate share the key by construction; that is
     one mutant seen twice, not two mutants. (Caught by the legacy-dedup selftest below on the first
     run, which is the whole reason this is an exported function rather than an inline filter.) */
  const collides = new Set();
  for (const side of [existing || [], emit || []]) {
    const counts = new Map();
    for (const e of side) {
      const k = k3(e);
      counts.set(k, (counts.get(k) || 0) + 1);
      if (counts.get(k) > 1) collides.add(k);
    }
  }
  const seen = new Set((existing || []).map(ekey));
  const seen3 = new Set((existing || []).filter((e) => e.after == null).map(k3));
  return (emit || []).filter((e) => !seen.has(ekey(e)) && !(seen3.has(k3(e)) && !collides.has(k3(e))));
}

/* THE LEDGER'S INDENT IS READ FROM THE LEDGER, NEVER ASSUMED.
   `--emit` serialised with a hardcoded 2-space indent while the committed
   `tools/mutate-equivalence.json` carries 1 space, so adding 7 entries rewrote all 3918 lines and
   the review surface became the whole file rather than the 7 entries (measured 2026-10-19 on the
   oxydex-dsp battery: 3981 insertions, 3918 deletions for a 64-line addition). A reviewer who
   cannot see the entries cannot check them, and this ledger EXCUSES mutants from the gate's
   denominator — the one place a diff must stay legible. Neither indent is canonical; whatever the
   file already carries is. A ledger with no indented line falls back to one space, which is what
   every committed entry uses. */
export function ledgerIndent(text) {
  const m = /^\{\r?\n([ \t]+)"/.exec(String(text || ''));
  return m ? m[1] : ' ';
}

// ── selftest ────────────────────────────────────────────────────────────────────────────────
/* ── THE VERDICT, PURE ─────────────────────────────────────────────────────────────────────────
   `families` is one `{ name, outcome }` per DECLARED family. `outcome` is the reason it ended:
   'clean' | 'blind' (both EVALUATED — the controls ran) or one of the withheld reasons
   'fn-not-found' | 'baseline-threw' | 'probe-not-array' | 'degenerate-battery' | 'no-controls' |
   'no-control-ran' | 'kill-list-absent' | 'fn-ambiguous' | 'not-repeatable' (excluded — the criterion
   never bound). */
export const EVALUATED = new Set(['clean', 'blind']);

/* THE EMITTED PROBE STRING MUST BE ABLE TO EXPRESS A PARTIAL CONTROL DROP.
   #2910 taught the CONSOLE to say "N of M sampled did not load"; the string that lands permanently in
   tools/mutate-equivalence.json still read `${ctlRan}/${ctlRan}`, whose denominator is the count that
   RAN. A sample of 12 with 8 load failures therefore recorded `4/4 same-function controls separated`
   — full marks, with two thirds of the reach evidence silently absent. Measured 2026-09-25 over the
   414 committed no-distinguishing-input entries: 254 carry a denominator BELOW the sampling cap, and
   from the record alone a small family is indistinguishable from a silent drop. The ledger is the
   artifact that outlives the run, so it is the one that has to carry the limitation. */
export function controlEvidence({ separated = 0, sampled = 0, loadFail = 0 } = {}) {
  const denom = sampled || separated;
  const base = `${separated}/${denom} same-function controls separated`;
  return loadFail ? `${base} (${loadFail} of ${sampled} sampled did not load \u2014 excluded, not scored)` : base;
}

export function probeEquivalenceVerdict({ file, families = [], controlRealmFailures = 0, survivors, baseErr = null, commit, at } = {}) {
  const evaluated = families.filter((f) => EVALUATED.has(f.outcome));
  const blind = families.filter((f) => f.outcome === 'blind');
  const excludedBy = {};
  for (const f of families) if (!EVALUATED.has(f.outcome)) excludedBy[f.outcome] = (excludedBy[f.outcome] || 0) + 1;
  const base = {
    gate: 'probe-equivalence',
    tool: 'tools/probe-equivalence.mjs',
    criterion: {
      name: 'every_declared_family_separates_the_same_function_mutants_a_test_already_killed (RULE 1; the SURVIVORS are the population under adjudication and are NOT scored)',
      threshold: 0,
      unit: 'blind families',
      direction: 'lte'
    },
    evidence: [file || '<file>', 'tools/probe-batteries/'],
    commit,
    at
  };
  if (baseErr) {
    return makeVerdict({
      ...base,
      status: 'NOT_RUN',
      population: { eligible: families.length, checked: 0, excluded: families.length },
      result: null,
      reason: `the BASELINE realm did not build (${String(baseErr).slice(0, 80)}) — every verdict would be an artefact, so nothing was examined`
    });
  }
  if (!evaluated.length) {
    return makeVerdict({
      ...base,
      status: 'UNDERPOWERED',
      population: { eligible: families.length, checked: 0, excluded: families.length },
      result: { blindFamilies: [], excludedBy, controlRealmFailures, survivors },
      reason: `no declared family could be evaluated (${JSON.stringify(excludedBy)}) — with no proven reach anywhere, an unreached mutant is indistinguishable from an unkillable one`
    });
  }
  const ok = blind.length === 0;
  return makeVerdict({
    ...base,
    status: ok ? 'PASS' : 'FAIL',
    population: { eligible: families.length, checked: evaluated.length, excluded: families.length - evaluated.length },
    result: { blindFamilies: blind.map((f) => f.name), excludedBy, controlRealmFailures, survivors },
    reason: ok
      ? null
      : `${blind.length} famil${blind.length === 1 ? 'y' : 'ies'} BLIND (${blind.map((f) => f.name).join(', ')}): a control mutant a test already killed read as equivalent, so every verdict there is void and nothing is emitted from it. This convicts the BATTERY, not ${file || 'the subject'}.`
  });
}

if (IS_MAIN && has('--verdict-sample')) {
  /* The measured SHAPE of a real run rather than a green one: one family blind (the #1052 case this
     tool was built for), one withheld for a degenerate battery, two clean. A PASS sample would
     exercise neither the blind reason nor the exclusion census. */
  console.log(
    JSON.stringify(
      probeEquivalenceVerdict({
        file: 'ppgdex-dsp.js',
        families: [
          { name: 'parsePPG', outcome: 'clean' },
          { name: 'detectChannel', outcome: 'clean' },
          { name: 'loadOwnExport', outcome: 'degenerate-battery' },
          { name: 'buildPPI', outcome: 'blind' }
        ],
        controlRealmFailures: 2,
        survivors: { distinguishable: 11, noDistinguishing: 28, realmFail: 1, hung: 0 },
        commit: gitShort()
      }),
      null,
      2
    )
  );
  process.exit(0);
}

if (IS_MAIN && has('--selftest')) {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log('  ✓ ' + name + (detail ? '  — ' + detail : ''));
    } else {
      fail++;
      console.log('  ✗ ' + name + (detail ? '  — ' + detail : ''));
    }
  };
  const SRC = ['function a() {', '  return 1;', '}', 'function b(x) {', '  function inner() {', '    return 2;', '  }', '  return inner() + x;', '}', 'const z = 3;'].join('\n');
  const ra = functionRange(SRC, 'a');
  ok('functionRange finds a simple function', ra && ra.start === 1 && ra.end === 3, JSON.stringify(ra));
  const rb = functionRange(SRC, 'b');
  ok('functionRange spans a NESTED function rather than stopping at it', rb && rb.start === 4 && rb.end === 9, JSON.stringify(rb));
  ok('functionRange returns null for an absent name', functionRange(SRC, 'nope') === null);
  const rbr = functionRange('function c() {\n  var s = "}";\n  return s;\n}', 'c');
  ok('functionRange ignores a brace inside a STRING', rbr && rbr.end === 4, JSON.stringify(rbr));
  const rcm = functionRange('function d() {\n  // }\n  return 1;\n}', 'd');
  ok('functionRange ignores a brace inside a LINE COMMENT', rcm && rcm.end === 4, JSON.stringify(rcm));
  const rbc = functionRange('function e() {\n  /* } } } */\n  return 1;\n}', 'e');
  ok('functionRange ignores braces inside a BLOCK COMMENT', rbc && rbc.end === 4, JSON.stringify(rbc));
  const rrx = functionRange('function f() {\n  var r = /[{]/;\n  return r;\n}', 'f');
  ok('functionRange ignores a brace inside a REGEX LITERAL', rrx && rrx.end === 4, JSON.stringify(rrx));
  const rdiv = functionRange('function g(a, b) {\n  var q = a / b;\n  var w = b / a;\n  return q + w;\n}', 'g');
  ok('functionRange does not mistake DIVISION for a regex (which would eat the rest of the file)', rdiv && rdiv.end === 5, JSON.stringify(rdiv));
  ok(
    'stripNonCode preserves line count and offsets',
    (() => {
      const src = 'a\n/* x */\n"y"\n/z/\n';
      const s = stripNonCode(src);
      return s.length === src.length && s.split('\n').length === src.split('\n').length;
    })()
  );
  ok('stripNonCode blanks a regex but keeps real code', stripNonCode('var r = /[{]/; var n = 1;').includes('var n = 1;') && !stripNonCode('var r = /[{]/; var n = 1;').includes('{'));
  ok('stripNonCode keeps a brace that IS code', stripNonCode('if (a) { b(); }').includes('{'));
  const wide = functionRange('function h() {\n  /* } */\n  return 1;\n}\nfunction i() {\n  return 2;\n}', 'h');
  ok('a block comment does not let one function SWALLOW the next (the ppgdex L1865–2582 failure)', wide && wide.end === 4, JSON.stringify(wide));

  ok('sampleEvenly returns everything when it fits', sampleEvenly([1, 2, 3], 5).length === 3);
  ok(
    'sampleEvenly REACHES THE LAST element — the deepest code in a long function',
    JSON.stringify(sampleEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3)) === '[1,6,10]',
    JSON.stringify(sampleEvenly([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3))
  );
  ok(
    'sampleEvenly is strictly ordered and unique on a large draw',
    (() => {
      const s = sampleEvenly(
        Array.from({ length: 200 }, (_, i) => i),
        12
      );
      return s.length === 12 && s[0] === 0 && s[11] === 199 && new Set(s).size === 12;
    })()
  );

  ok('batteryIsDegenerate CATCHES a one-answer baseline (the #1052 artefact)', batteryIsDegenerate(['x', 'x', 'x', 'x'], 2) === true);
  ok('batteryIsDegenerate accepts a varied baseline', batteryIsDegenerate(['x', 'y', 'z'], 2) === false);
  ok('batteryIsDegenerate counts DISTINCT, not length', batteryIsDegenerate(new Array(500).fill('same'), 2) === true, '500 identical inputs is still one answer');

  ok('ledgerIndent reads the committed ledger\u2019s own 1-space indent', ledgerIndent('{\n "a": 1\n}') === ' ');
  ok('ledgerIndent reads a 2-space ledger as 2 spaces', ledgerIndent('{\n  "a": 1\n}') === '  ');
  ok('ledgerIndent reads a tab-indented ledger as a tab', ledgerIndent('{\n\t"a": 1\n}') === '\t');
  ok('ledgerIndent falls back to one space when nothing is indented', ledgerIndent('{}') === ' ', 'an empty ledger must not reflow the next one');
  ok(
    'serialising with the read indent REPRODUCES the file, so an emit of nothing diffs nothing',
    (() => {
      const src = '{\n "x.js": [\n  {\n   "line": 1\n  }\n ]\n}\n';
      return JSON.stringify(JSON.parse(src), null, ledgerIndent(src)) + '\n' === src;
    })(),
    'the hardcoded 2-space writer reflowed all 3918 lines of a 1-space ledger'
  );

  const REC = { file: 'x.js', killed: 2, survivors: [{ line: 9, op: 'cmp', after: 'a >= b' }], invalids: [] };
  ok('parseSweep reads NDJSON — one dense line, the mutate.mjs --json shape', parseSweep(JSON.stringify(REC) + '\n').survivors[0].line === 9);
  ok(
    'parseSweep reads a PRETTY-PRINTED whole file — the mutation-crawl shape the old reader could not',
    parseSweep(JSON.stringify(REC, null, 2) + '\n').survivors[0].line === 9,
    'its first `{`-line is the bare character `{`'
  );
  ok('parseSweep takes the FIRST record of a multi-file NDJSON stream', parseSweep([JSON.stringify(REC), JSON.stringify({ file: 'y.js', survivors: [] })].join('\n')).file === 'x.js');
  ok('parseSweep tolerates a leading progress/banner line before the NDJSON', parseSweep('sweeping x.js …\n' + JSON.stringify(REC) + '\n').survivors[0].line === 9);
  ok(
    'parseSweep REFUSES an empty file rather than reading it as an empty sweep',
    (() => {
      try {
        parseSweep('   \n');
        return false;
      } catch (e) {
        return /empty file/.test(e.message);
      }
    })(),
    'a sweep that wrote nothing must not read as a sweep with no survivors'
  );
  ok(
    'parseSweep REFUSES a truncated record instead of silently probing a prefix',
    (() => {
      try {
        parseSweep(JSON.stringify(REC).slice(0, 40));
        return false;
      } catch (e) {
        return /does not parse|no parseable/.test(e.message);
      }
    })()
  );

  ok('applyMutant preserves indentation', applyMutant(['    if (a > b) x();'], { line: 1, after: 'if (a >= b) x();' })[0] === ' ', 'leading run kept');
  ok(
    'applyMutant uses `mutated` VERBATIM when present — the untruncated line',
    (() => {
      const long = '      const x = ' + 'a'.repeat(120) + ' > 0 ? 1 : 2;';
      const mut = long.replace('> 0', '>= 0');
      return applyMutant([long], { line: 1, op: 'cmp > → >=', after: mut.trim().slice(0, 100), mutated: mut }) === mut;
    })(),
    'a 100-char `after` would have cut it mid-expression'
  );
  ok(
    'applyMutant REFUSES a truncated `after` with no `mutated` rather than writing invalid code',
    (() => {
      const long = '      const x = ' + 'a'.repeat(120) + ' > 0 ? 1 : 2;';
      try {
        applyMutant([long], { line: 1, op: 'cmp > → >=', after: long.replace('> 0', '>= 0').trim().slice(0, 100) });
        return false;
      } catch (e) {
        return /truncated/.test(e.message);
      }
    })(),
    'the 42-of-217 hrvdex failure, caught at the source'
  );
  ok(
    'applyMutant still accepts a SHORT `after` with no `mutated` — an older sweep is not broken',
    applyMutant(['  if (a > b) x();'], { line: 1, op: 'cmp > → >=', after: 'if (a >= b) x();' }).trim() === 'if (a >= b) x();'
  );
  ok('mutantKey ignores surrounding whitespace in `after`', mutantKey({ line: 5, op: 'cmp', after: '  x  ' }) === mutantKey({ line: 5, op: 'cmp', after: 'x' }));

  /* ── CONTROLS COME FROM A NAMED SET (residue 2026-10-19-probe-controls-inferred-by-subtraction) ──
     The decoy below is the whole row: a mutant the sweep NEVER TESTED is neither a survivor nor an
     invalid, so the retired subtraction form counted it KILLED and offered it as a control. */
  const _dry = [
    { line: 2, op: 'num', after: '0' }, // recorded killed, in range
    { line: 3, op: 'num', after: '1' }, // NEVER TESTED — an `--only` sweep leaves hundreds of these
    { line: 4, op: 'cmp', after: '<=' }, // survivor
    { line: 5, op: 'num', after: '9' }, // invalid (non-terminating)
    { line: 90, op: 'num', after: '0' } // recorded killed, OUT of this function
  ];
  const _inR = (m) => m.line >= 1 && m.line <= 10;
  const _swp = { killed: 2, killedMutants: [_dry[0], _dry[4]], survivors: [_dry[2]], invalids: [_dry[3]] };
  ok('killedKeySet names the sweep’s kills', killedKeySet(_swp).size === 2);
  ok('killedKeySet returns null for a COUNT-ONLY sweep, which is not an empty pool', killedKeySet({ killed: 2, survivors: [], invalids: [] }) === null);
  ok('killedKeySet returns null when a FAILED canary nulls the list', killedKeySet({ killed: null, killedMutants: null }) === null, 'kill detection in doubt is no evidence of reach');
  const _pool = controlPool(_dry, _inR, killedKeySet(_swp));
  ok('controlPool takes the named kills IN RANGE only', _pool.length === 1 && _pool[0].line === 2, JSON.stringify(_pool.map((m) => m.line)));
  ok('DECOY · a mutant the sweep NEVER TESTED is not a control — the subtraction form made it one', !_pool.some((m) => m.line === 3), 'line 3 is neither survivor, invalid nor killed');
  ok(
    'controlPool returns null rather than [] when the sweep named no kills',
    controlPool(_dry, _inR, null) === null,
    'an empty pool says the sweep killed nothing here; null says this sweep cannot say'
  );
  ok(
    'the LEDGER key is `line op before` UNTRIMMED — a 100-char cut landing on a space must still match',
    (() => {
      /* mutate.mjs: before = L.trim().slice(0, 100). On a long line that can end in a space, and
         classifySurvivors keys on it verbatim. Trimming when emitting orphaned 6 real entries. */
      /* 99 chars then a space at index 99 — the real case was hrvdex-dsp.js L735, a 154-char
         `const hrmax_tanaka = …` whose 100th character is the space before `_hrRestR`. */
      const line = '  const hrmax_tanaka = ' + 'p'.repeat(76) + ' > _hrRestR + 45 ? x : y;';
      const before = line.trim().slice(0, 100);
      const ledgerKey = (e) => e.line + ' ' + e.op + ' ' + e.before;
      return before.endsWith(' ') && ledgerKey({ line: 735, op: 'num → 0', before }) !== ledgerKey({ line: 735, op: 'num → 0', before: before.trim() });
    })(),
    'so the emitter must write `before` verbatim, never re-trim it'
  );

  // §8 — arrow consts are now first-class declarations
  const ARROWSRC = [
    'const rmssd = (a) => {',
    '  return a + 1;',
    '};',
    'let f2 = async (x) => {',
    '  return x;',
    '};',
    'var pi2 = () => 3.14;',
    'const g = x => {',
    '  return x * 2;',
    '};',
    'const h = function (q) {',
    '  return q;',
    '};'
  ].join('\n');
  ok('a block-body arrow const resolves', JSON.stringify(functionRange(ARROWSRC, 'rmssd')) === JSON.stringify({ start: 1, end: 3 }), JSON.stringify(functionRange(ARROWSRC, 'rmssd')));
  ok('an async arrow resolves', functionRange(ARROWSRC, 'f2') !== null && functionRange(ARROWSRC, 'f2').start === 4);
  ok(
    'a CONCISE arrow is its own line — never a fake file-long range',
    JSON.stringify(functionRange(ARROWSRC, 'pi2')) === JSON.stringify({ start: 7, end: 7 }),
    JSON.stringify(functionRange(ARROWSRC, 'pi2'))
  );
  ok('a single-param no-parens arrow resolves', functionRange(ARROWSRC, 'g') !== null && functionRange(ARROWSRC, 'g').start === 8);
  ok('a const function-expression resolves', functionRange(ARROWSRC, 'h') !== null && functionRange(ARROWSRC, 'h').start === 11);
  ok('…and a name that is only a SUFFIX of another does not match it', functionRange(ARROWSRC, 'i2') === null, JSON.stringify(functionRange(ARROWSRC, 'i2')));

  // §10.5 AMBIGUITY IS A REFUSAL — and it shipped with no control. Disabling the `_decls.length > 1`
  // throw left every other selftest passing, which is precisely how a loud-failure guard rots back into
  // a silent first-match. The whole point of §10.5 is that a locating tool must not GUESS which
  // definition you meant; a guard nothing exercises is a comment.
  const DUPSRC = ['function dup(a) {', '  return a;', '}', 'function other() {}', 'function dup(a, b) {', '  return a + b;', '}'].join('\n');
  let threw = null;
  try {
    functionRange(DUPSRC, 'dup');
  } catch (e) {
    threw = e.message;
  }
  ok('a DUPLICATED function name REFUSES rather than silently taking the first', threw !== null && /AMBIGUOUS/.test(threw), String(threw));
  ok('…and the refusal names how many it found, so the caller can see the collision', threw !== null && /2 declarations|2 definitions/.test(threw), String(threw));
  ok('an UNambiguous name is unaffected by the duplicate guard', functionRange(DUPSRC, 'other') !== null, JSON.stringify(functionRange(DUPSRC, 'other')));

  /* LEDGER DEDUP KEY — the collision that would silently excuse a mutant. Both entries are the same
     operator on one line with identical `before`: pulsedex-dsp.js:197's `<= 1500` threshold and its
     `Math.max(0.55, …)` floor. */
  const _A = { line: 197, op: 'num → 0', before: 'elevM <= 1500 ? 1 : Math.max(0.55', after: 'elevM <= 0 ? 1 : Math.max(0.55' };
  const _B = { line: 197, op: 'num → 0', before: 'elevM <= 1500 ? 1 : Math.max(0.55', after: 'elevM <= 1500 ? 1 : Math.max(0' };
  ok('ledger · recording ONE mutant equivalent does not silently excuse its twin on the same line', newEntries([_A], [_B]).length === 1, 'B must still be emittable after A is recorded');
  ok('ledger · a genuine duplicate is still deduped', newEntries([_A], [_A]).length === 0, 'A twice');
  ok(
    'ledger · a LEGACY entry (no `after`) still dedups where its key does NOT collide',
    newEntries([{ line: 10, op: 'cmp < → <=', before: 'x < y' }], [{ line: 10, op: 'cmp < → <=', before: 'x < y', after: 'x <= y' }]).length === 0,
    'unambiguous legacy key'
  );
  ok(
    'ledger · …but a legacy entry on a COLLIDED key emits rather than suppressing',
    newEntries([{ line: 197, op: 'num → 0', before: _A.before }], [_A, _B]).length === 2,
    'suppression is the unrecoverable direction; duplication is not'
  );

  // ── a family that cannot be located, or that does not repeat, is excluded by name ─────────────
  const _two = 'function f(a) {\n  return a;\n}\nfunction g() {\n  function f(b) {\n    return b;\n  }\n  return f;\n}\n';
  ok(
    'locate · an ambiguous name is a value, not a throw',
    (() => {
      const l = locateFamily(_two, 'f');
      return l.range === null && /AMBIGUOUS — 2 declarations/.test(l.ambiguous);
    })(),
    JSON.stringify(locateFamily(_two, 'f'))
  );
  ok(
    'locate · a single name gives its range',
    (() => {
      const l = locateFamily(_two, 'g');
      return l.ambiguous === null && l.range && l.range.start === 4;
    })(),
    JSON.stringify(locateFamily(_two, 'g'))
  );
  ok(
    'locate · an absent name gives a null range and no ambiguity',
    (() => {
      const l = locateFamily(_two, 'nope');
      return l.range === null && l.ambiguous === null;
    })()
  );
  ok('repeat · equal answer lists are the same', sameAnswers(['a', 'b'], ['a', 'b']) && sameAnswers([], []));
  ok('repeat · one changed member is not the same', !sameAnswers(['a', 'b'], ['a', 'c']));
  ok('repeat · a shorter second answer is not the same', !sameAnswers(['a', 'b'], ['a']) && !sameAnswers(['a'], ['a', 'b']));
  ok('repeat · a second run that gave no answer is not the same', !sameAnswers(['a'], null) && !sameAnswers(null, null));

  // ── the verdict: every reachable status, the population equality, and what FAIL convicts ──────
  const _F = (o) => ({ name: 'f_' + o, outcome: o });
  const _sv = { distinguishable: 3, noDistinguishing: 5, realmFail: 0, hung: 0 };
  const _eq = (v) => v.population.checked + v.population.excluded === v.population.eligible;
  const _clean = probeEquivalenceVerdict({ file: 'x.js', families: [_F('clean'), _F('clean')], survivors: _sv, commit: 'abc1234' });
  ok('verdict · all families clean ⇒ PASS carrying reason null', _clean.status === 'PASS' && _clean.reason === null, _clean.status);
  ok('verdict · population is an equality', _eq(_clean) && _clean.population.checked === 2, JSON.stringify(_clean.population));
  const _blind = probeEquivalenceVerdict({ file: 'x.js', families: [_F('clean'), _F('blind'), _F('degenerate-battery')], survivors: _sv, commit: 'abc1234' });
  ok('verdict · one blind family ⇒ FAIL, naming it and convicting the BATTERY', _blind.status === 'FAIL' && /f_blind/.test(_blind.reason) && /convicts the BATTERY/.test(_blind.reason), _blind.status);
  ok(
    'verdict · a BLIND family is CHECKED (its controls ran); a degenerate one is EXCLUDED',
    _blind.population.checked === 2 && _blind.population.excluded === 1 && _eq(_blind),
    JSON.stringify(_blind.population)
  );
  ok('verdict · the withheld families are counted BY REASON, not lumped', _blind.result.excludedBy['degenerate-battery'] === 1, JSON.stringify(_blind.result.excludedBy));
  const _none = probeEquivalenceVerdict({ file: 'x.js', families: [_F('no-controls'), _F('fn-not-found')], survivors: _sv, commit: 'abc1234' });
  ok('verdict · nothing evaluable ⇒ UNDERPOWERED, never PASS', _none.status === 'UNDERPOWERED' && _eq(_none) && _none.population.checked === 0, _none.status);
  const _kla = probeEquivalenceVerdict({ file: 'x.js', families: [_F('kill-list-absent'), _F('kill-list-absent')], survivors: _sv, commit: 'abc1234' });
  ok(
    'verdict · a sweep that named no kills is UNDERPOWERED and counted by its own reason',
    _kla.status === 'UNDERPOWERED' && _kla.result.excludedBy['kill-list-absent'] === 2 && _eq(_kla),
    _kla.status
  );
  const _nr = probeEquivalenceVerdict({ file: 'x.js', families: [_F('clean')], survivors: _sv, baseErr: 'SyntaxError', commit: 'abc1234' });
  ok('verdict · baseline realm failed ⇒ NOT_RUN with result null', _nr.status === 'NOT_RUN' && _nr.result === null, _nr.status);
  /* ── THE EXIT CODE THIS TOOL'S OWN VERDICTS EARN (report 410, the medium) ─────────────────────
     Every leg reads the real builder's status through the real map, with the declaration `main`
     passes. A caller that reads the code alone is the reader these legs stand for. */
  const _code = (v) => exitFor(v && v.status, { failOn: ['UNDERPOWERED'] });
  ok('exit · a BLIND battery earns 1 — it looked and a rule failed', _code(_blind) === 1, String(_code(_blind)));
  ok('exit · every family clean earns 0', _code(_clean) === 0, String(_code(_clean)));
  ok('exit · nothing evaluable earns 1, because no mutant was adjudicated at all', _code(_none) === 1, String(_code(_none)));
  ok('exit · a sweep that named no kills earns 1 for the same reason', _code(_kla) === 1, String(_code(_kla)));
  ok('exit · a verdict this tool never produced earns 2, never 0', _code(undefined) === 2 && _code({ status: 'GREEN' }) === 2);
  ok('exit · CONTROL · a NOT_RUN verdict earns 0 here, and the baseline-fail path exits 1 before one exists', _code(_nr) === 0, String(_code(_nr)));
  ok('verdict · the survivor findings ride in result, never as a status', _clean.result.survivors.noDistinguishing === 5);
  ok(
    'verdict · controls that failed to LOAD are carried, so a partial drop is visible',
    probeEquivalenceVerdict({ file: 'x.js', families: [_F('clean')], controlRealmFailures: 8, survivors: _sv, commit: 'abc1234' }).result.controlRealmFailures === 8
  );
  /* THE LEDGER STRING, not just the console. The defect these pin is that a partial drop was
     INEXPRESSIBLE in the emitted probe: `4/4` with 8 of 12 controls absent read as full marks. */
  ok(
    'probe string · a FULL sample reads separated/sampled with both numbers equal',
    controlEvidence({ separated: 12, sampled: 12, loadFail: 0 }) === '12/12 same-function controls separated',
    controlEvidence({ separated: 12, sampled: 12, loadFail: 0 })
  );
  ok(
    'probe string · a PARTIAL drop is VISIBLE — the denominator is what was SAMPLED, not what ran',
    controlEvidence({ separated: 4, sampled: 12, loadFail: 8 }) === '4/12 same-function controls separated (8 of 12 sampled did not load \u2014 excluded, not scored)',
    controlEvidence({ separated: 4, sampled: 12, loadFail: 8 })
  );
  ok('probe string · DECOY — the retired ran/ran form cannot satisfy the partial-drop leg', controlEvidence({ separated: 4, sampled: 12, loadFail: 8 }) !== '4/4 same-function controls separated');
  ok('verdict · criterion.name says the survivors are NOT scored', /NOT scored/.test(_clean.criterion.name));

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

/* ── child mode ───────────────────────────────────────────────────────────────────────────────
   One mutant, one realm, one fingerprint, then exit. The parent bounds it with a timeout, so this
   half deliberately has no error handling for non-termination: it is allowed to hang, and being
   killed IS the verdict it reports. Communicates by FILE, never a pipe — a fingerprint is one entry
   per battery input and runs to hundreds of KB. */
async function probeOne(base) {
  const req = JSON.parse(readFileSync(base + '.in.json', 'utf8'));
  const write = (o) => writeFileSync(base + '.out.json', JSON.stringify(o));
  const bPath = join(ROOT, 'tools/probe-batteries', req.file.replace(/\.js$/, '') + '.mjs');
  const battery = await import(bPath);
  const src = readFileSync(join(ROOT, req.file), 'utf8');
  const deps = (battery.deps || []).map((f) => readFileSync(join(ROOT, f), 'utf8'));
  /* The seeded realm of probe-realm.mjs: a host `Math.random` or a host clock in the realm made each
     mutant of such a family look different (#26969, B5). */
  const ctx = openRealm(battery);
  try {
    for (const d of deps) vm.runInNewContext(d.replace(/^export\s.*$/gm, ''), ctx, { timeout: 15000 });
    vm.runInNewContext(applyMutant(src.split('\n'), req.mutant).replace(/^export\s.*$/gm, ''), ctx, { timeout: 15000 });
  } catch (e) {
    return write({ err: String(e && e.message).slice(0, 70) });
  }
  let subj;
  try {
    subj = battery.subject(ctx);
  } catch (e) {
    return write({ err: 'subject: ' + String(e && e.message).slice(0, 60) });
  }
  if (!subj) return write({ err: 'battery.subject() returned nothing' });
  try {
    write({ fp: runFamily(ctx, battery.families[req.family], subj) });
  } catch (e) {
    write({ fp: ['THREW:' + String(e && e.message).slice(0, 60)] });
  }
}
if (IS_MAIN && has('--probe-one')) {
  await probeOne(argv[argv.indexOf('--probe-one') + 1]);
  process.exit(0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const FILE = opt('--file', '');
  const SWEEP = opt('--sweep', '');
  const EMIT = has('--emit');
  const NCTL = +opt('--controls', 12);
  if (!FILE || !SWEEP) {
    console.error('usage: node tools/probe-equivalence.mjs --file <src.js> --sweep <mutate --json output> [--emit]');
    console.error('       node tools/probe-equivalence.mjs --selftest');
    process.exit(2);
  }
  /* `--emit` writes the tracked equivalence ledger beside this tool, so a run from another checkout
     would edit the ledger of a tree that the caller never named. It refuses here, before the probe. */
  if (EMIT) writeRootOrDie(import.meta.url);

  const batteryPath = join(ROOT, 'tools/probe-batteries', FILE.replace(/\.js$/, '') + '.mjs');
  if (!existsSync(batteryPath)) {
    console.error(`no battery for ${FILE} — expected ${batteryPath}`);
    console.error('A battery declares the realm and, per family, the inputs. See tools/probe-batteries/README.md');
    process.exit(2);
  }
  const battery = await import(batteryPath);

  const SRC = readFileSync(join(ROOT, FILE), 'utf8');

  /* Enumerate fresh rather than trusting the sweep's list — a stale enumeration would silently probe
     mutants that no longer exist on this file.

     VIA A FILE, NEVER A PIPE. `ppgdex-dsp.js`'s enumeration is ~1.5 MB of JSON and a child's stdout
     truncates through a pipe at ~146 KB — silently, mid-token, and the truncation lands in the MIDDLE
     of the mutant list, so a naive reader would probe a prefix of the file and report the rest as
     nothing to do. Here it happened to throw on unterminated JSON; that was luck, not a guard. */
  const dryPath = join(tmpdir(), `probe-enum-${process.pid}.json`);
  const fd = openSync(dryPath, 'w');
  try {
    execFileSync(process.execPath, [join(ROOT, 'tools/mutate.mjs'), '--file', FILE, '--dry-run', '--limit', '100000', '--json'], { cwd: ROOT, stdio: ['ignore', fd, 'ignore'] });
  } finally {
    closeSync(fd);
  }
  const dry = JSON.parse(readFileSync(dryPath, 'utf8')).files[0].mutants;
  unlinkSync(dryPath);

  let sweep;
  try {
    sweep = parseSweep(readFileSync(SWEEP, 'utf8'));
  } catch (e) {
    console.error(`${SWEEP}: ${e.message}`);
    process.exit(2);
  }
  const survKeys = new Set((sweep.survivors || []).map(mutantKey));
  /* ⚠ INVALID IS A THIRD STATE, AND TREATING IT AS "KILLED" HANGS THE RUN.
     A sweep partitions mutants into killed / survived / INVALID (non-terminating, or producing no
     output). Selecting controls as "everything that is not a survivor" therefore sweeps the invalids
     into the control pool — and an invalid mutant is, by definition, one that does not terminate.
     Measured 2026-08-09: `ppgdex-dsp.js:1889 [num → 0] df = 0` is inside `lombScargle`, is one of the
     sweep's 15 invalids, and was picked as a control on the first real run. The probe span 43 minutes
     of CPU at 99.9 % with its log untouched, which is indistinguishable from a slow battery.
     The sweep already knows which ones these are. Use that. */
  const invalidKeys = new Set((sweep.invalids || []).map(mutantKey));
  // the sweep's own kill list, or null when it recorded only a count (see killedKeySet)
  const killedKeys = killedKeySet(sweep);

  /* `deps` are the files the SUITE co-loads before this one (dex-coload.js `shared:`). Loading them is
     not a convenience — omitting one manufactures differences that belong to the probe rather than to
     the code. #1052 discarded a `parsePPG` verdict whose mutant differed only by "DexClock is not
     defined", because that realm had no clock while the suite does. Loaded UNMUTATED, always: a dep is
     context, never a subject. */
  const DEPS = (battery.deps || []).map((f) => readFileSync(join(ROOT, f), 'utf8'));

  /* EVERY MUTANT RUNS IN A CHILD, UNDER A TIMEOUT — a hang is its own verdict, never a kill and never
     an equivalence. `vm`'s own `timeout` bounds only the module LOAD; the battery call afterwards is
     ordinary synchronous JS and cannot be interrupted in-process, so a non-terminating mutant spins
     the whole run forever. Excluding the sweep's `invalids` (above) removes the KNOWN offenders, but
     a mutant that terminates under the test suite can still hang under a battery the suite never ran,
     so the exclusion is necessary and not sufficient. The extra cost is one process spawn per mutant;
     the realm load was being paid either way. */
  const PROBE_MS = +opt('--probe-timeout', 60000);
  function probeInChild(m, famIdx) {
    const base = join(tmpdir(), `probe-one-${process.pid}-${famIdx}-${m.line}`);
    writeFileSync(base + '.in.json', JSON.stringify({ file: FILE, mutant: m, family: famIdx }));
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--probe-one', base], { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'], timeout: PROBE_MS });
    } catch (e) {
      try {
        unlinkSync(base + '.in.json');
      } catch (_) {}
      if (e && (e.killed || e.signal === 'SIGTERM')) return { hang: true };
      return { err: 'child exit ' + (e && e.status) };
    }
    let out = null;
    try {
      out = JSON.parse(readFileSync(base + '.out.json', 'utf8'));
    } catch (_) {
      out = { err: 'child wrote nothing' };
    }
    try {
      unlinkSync(base + '.in.json');
      unlinkSync(base + '.out.json');
    } catch (_) {}
    return out;
  }

  function makeRealm(src) {
    const ctx = openRealm(battery);
    try {
      for (const d of DEPS) vm.runInNewContext(d.replace(/^export\s.*$/gm, ''), ctx, { timeout: 15000 });
    } catch (e) {
      return { err: 'dep: ' + String(e && e.message).slice(0, 60) };
    }
    try {
      vm.runInNewContext(src.replace(/^export\s.*$/gm, ''), ctx, { timeout: 15000 });
    } catch (e) {
      return { err: String(e && e.message).slice(0, 70) };
    }
    try {
      const s = battery.subject(ctx);
      return s ? { s, ctx } : { err: 'battery.subject() returned nothing' };
    } catch (e) {
      return { err: 'subject: ' + String(e && e.message).slice(0, 60) };
    }
  }

  const base = makeRealm(SRC);
  if (base.err) {
    console.error('BASELINE REALM FAILED — every verdict would be an artefact. ' + base.err);
    process.exit(1);
  }

  console.log(`probe-equivalence · ${FILE}`);
  console.log(`  sweep: ${sweep.killed ?? '?'} killed, ${(sweep.survivors || []).length} survivors, ${(sweep.invalids || []).length} invalid`);
  console.log(`  kill list: ${killedKeys ? killedKeys.size + ' mutants named' : 'ABSENT — this sweep states no kills, so no family can be controlled'}`);
  console.log(`  ${dry.length} mutants enumerated · ${battery.families.length} famil${battery.families.length === 1 ? 'y' : 'ies'} declared\n`);

  const emit = [];
  const blindFamilies = [];
  /* One row per DECLARED family, for the verdict's population. A family that ends before its controls
     run is EXCLUDED by a named reason; only 'clean' and 'blind' were actually evaluated. */
  const famRows = [];
  let ctlLoadFailTotal = 0;
  const svTotal = { distinguishable: 0, noDistinguishing: 0, realmFail: 0, hung: 0 };

  for (const [famIdx, fam] of battery.families.entries()) {
    /* An AMBIGUOUS name is a refusal of THIS family, by name. Uncaught, the throw of `functionRange`
       ended the whole run at that family: `glucodex-dsp.js` declares `perDay` two times, so no family
       after it ran and `--emit` wrote nothing (found 2026-12-26). */
    const located = locateFamily(SRC, fam.fn);
    if (located.ambiguous) {
      console.log(`▸ ${fam.name}\n  ✗ SKIPPED — ${located.ambiguous}\n`);
      famRows.push({ name: fam.name, outcome: 'fn-ambiguous' });
      continue;
    }
    const range = located.range;
    if (!range) {
      console.log(`▸ ${fam.name}\n  ✗ SKIPPED — function \`${fam.fn}\` not found in ${FILE}\n`);
      famRows.push({ name: fam.name, outcome: 'fn-not-found' });
      continue;
    }
    const inRange = (m) => m.line >= range.start && m.line <= range.end;
    const survivors = dry.filter((m) => inRange(m) && survKeys.has(mutantKey(m)) && !invalidKeys.has(mutantKey(m)));
    /* Controls are the mutants the sweep RECORDED killed, narrowed to this function — see
       `controlPool`. The old form took the remainder, which hands a scoped sweep its untested mutants
       as controls; the invalidKeys note below is the earlier half of the same mistake. */
    const controlsAll = controlPool(dry, inRange, killedKeys);

    let baseFp;
    try {
      /* `runFamily` starts the seed again, so this answer is the answer of the child's fresh realm. */
      baseFp = runFamily(base.ctx, fam, base.s);
    } catch (e) {
      console.log(`▸ ${fam.name}\n  ✗ SKIPPED — baseline battery threw: ${String(e && e.message).slice(0, 70)}\n`);
      famRows.push({ name: fam.name, outcome: 'baseline-threw' });
      continue;
    }
    if (!Array.isArray(baseFp)) {
      console.log(`▸ ${fam.name}\n  ✗ SKIPPED — probe() must return an ARRAY (one entry per input) so variety can be checked\n`);
      famRows.push({ name: fam.name, outcome: 'probe-not-array' });
      continue;
    }
    /* THE UNCHANGED SOURCE MUST REPEAT ITS OWN ANSWER (#26969, B5). A second, fresh realm runs the
       family again. If the two answers differ, each mutant of the family looks different, each
       control "separates" for no reason, and no equivalent mutant can be found. */
    const again = makeRealm(SRC);
    let againFp = null;
    try {
      againFp = again.err ? null : runFamily(again.ctx, fam, again.s);
    } catch {
      againFp = null;
    }
    if (!sameAnswers(baseFp, againFp)) {
      console.log(`▸ ${fam.name}\n  ✗ SKIPPED — the unchanged source gave two different answers to this battery, so a difference of a mutant proves nothing\n`);
      famRows.push({ name: fam.name, outcome: 'not-repeatable' });
      continue;
    }
    const minDistinct = fam.minDistinct || 2;
    console.log(`▸ ${fam.name}  (L${range.start}–${range.end}) · battery ${baseFp.length} inputs, ${new Set(baseFp).size} distinct answers`);

    /* RULE 2 — variety in the BASELINE is the evidence the subject ran at all. */
    if (batteryIsDegenerate(baseFp, minDistinct)) {
      blindFamilies.push(fam.name);
      console.log(`  ⚠ DEGENERATE BATTERY — ${new Set(baseFp).size} distinct answer(s) over ${baseFp.length} inputs.`);
      console.log('    The subject almost certainly never ran (cf. #1052: PPGDSP.loadOwnExport is undefined).');
      console.log('    Every verdict in this family is void and nothing is emitted.\n');
      famRows.push({ name: fam.name, outcome: 'degenerate-battery' });
      continue;
    }

    /* RULE 1 — controls FROM THIS FUNCTION. No controls means no evidence of reach, which is not the
       same as a clean bill and must not read like one. */
    if (!controlsAll) {
      blindFamilies.push(fam.name);
      console.log('  ⚠ NO KILL LIST — this sweep records a killed COUNT and no killed mutants, so its');
      console.log('    controls cannot be named and reach is UNPROVEN. Verdicts withheld: re-run the sweep');
      console.log('    under a `mutate.mjs` that emits `killedMutants` (2026-10-19 onward).\n');
      famRows.push({ name: fam.name, outcome: 'kill-list-absent' });
      continue;
    }
    const controls = sampleEvenly(controlsAll, NCTL);
    if (!controls.length) {
      blindFamilies.push(fam.name);
      console.log(`  ⚠ NO CONTROLS — the sweep killed nothing in ${fam.fn}, so the battery's reach is UNPROVEN.`);
      console.log('    Verdicts withheld: an unreached mutant is indistinguishable from an unkillable one.\n');
      famRows.push({ name: fam.name, outcome: 'no-controls' });
      continue;
    }
    const joined = (a) => a.join('');
    const B = joined(baseFp);
    let blind = 0,
      ctlRan = 0;
    let ctlHang = 0;
    let ctlLoadFail = 0;
    for (const m of controls) {
      const r = probeInChild(m, famIdx);
      if (r.hang) {
        /* Not a control failure and not evidence about the battery — it is a mutant that does not
           terminate, which the sweep should have recorded as invalid. Skipped, and SAID. */
        ctlHang++;
        console.log(`  ⊘ control HUNG (>${PROBE_MS} ms, skipped)  L${m.line} [${m.op}]`);
        continue;
      }
      if (r.err) {
        /* NAMED, NOT DROPPED. A control that does not LOAD is one the battery never proved reach
           with. Skipping it silently shrank the evidence: 12 sampled, 8 dead, 4 run printed
           `4/4 separated` with no sign that two thirds never ran. The `!ctlRan` guard below only
           ever caught the all-or-nothing case. See the header. */
        ctlLoadFail++;
        console.log(`  ⊘ control REALM-FAIL (skipped)  L${m.line} [${m.op}] ${r.err}`);
        continue;
      }
      ctlRan++;
      if (joined(r.fp) === B) {
        blind++;
        console.log(`  ⚠ BLIND control  L${m.line} [${m.op}]  ${(m.after || '').trim().slice(0, 52)}`);
      }
    }
    if (!ctlRan) {
      blindFamilies.push(fam.name);
      console.log(`  ⚠ NO CONTROL RAN — every sampled control failed to load. Reach UNPROVEN; verdicts withheld.\n`);
      famRows.push({ name: fam.name, outcome: 'no-control-ran' });
      ctlLoadFailTotal += ctlLoadFail;
      continue;
    }
    console.log(
      `  controls: ${ctlRan - blind}/${ctlRan} killed mutants separated${ctlLoadFail ? ` (${ctlLoadFail} of ${controls.length} sampled did not load — excluded, not scored)` : ''}${ctlHang ? ` (${ctlHang} hung, skipped)` : ''}${blind ? '  ← BATTERY IS PARTIALLY BLIND' : ''}`
    );
    if (blind) {
      blindFamilies.push(fam.name);
      console.log(`  ⚠ ${blind} control(s) read as equivalent. Every verdict in ${fam.name} is VOID and nothing is emitted.`);
      console.log('    Widen the battery until all controls separate, then re-run.\n');
      famRows.push({ name: fam.name, outcome: 'blind' });
      ctlLoadFailTotal += ctlLoadFail;
      continue;
    }

    let dist = 0,
      same = 0,
      dead = 0;
    let hung = 0;
    for (const m of survivors) {
      const r = probeInChild(m, famIdx);
      if (r.hang) {
        /* A HANG IS ITS OWN VERDICT. Never a kill, and above all never an equivalence — a mutant that
           does not terminate produced no output to compare, so "byte-identical" would be vacuously
           true and would emit a classification excusing a mutant nobody measured. */
        hung++;
        console.log(`  ⊘ HUNG            L${String(m.line).padEnd(5)} [${m.op.padEnd(14)}] non-terminating under this battery (>${PROBE_MS} ms)`);
        continue;
      }
      if (r.err) {
        dead++;
        console.log(`  REALM-FAIL        L${String(m.line).padEnd(5)} ${r.err}`);
        continue;
      }
      const f = joined(r.fp);
      if (f !== B) {
        dist++;
        console.log(`  DISTINGUISHABLE   L${String(m.line).padEnd(5)} [${m.op.padEnd(14)}] ${(m.after || '').trim().slice(0, 48)}`);
      } else {
        same++;
        console.log(`  no-distinguishing L${String(m.line).padEnd(5)} [${m.op.padEnd(14)}] ${(m.after || '').trim().slice(0, 48)}`);
        emit.push({
          line: m.line,
          op: m.op,
          /* ⚠ VERBATIM, NOT RE-TRIMMED. `classifySurvivors` and `findCanary` key on
             `line + ' ' + op + ' ' + before` with NO normalisation, and `mutate.mjs` builds `before`
             as `L.trim().slice(0, 100)` — a 100-char cut that can land ON A SPACE. Re-trimming it
             here produced a 99-char key that matched nothing, and the entry then read as ORPHANED:
             "excluded from every count until re-verified", i.e. silently dropped. Measured
             2026-08-09 — 6 of hrvdex's 69 entries, all on one long line (L735). The emitted key must
             be byte-identical to the one the matcher builds. */
          before: m.before,
          after: m.after,
          class: 'no-distinguishing-input',
          why: `In ${fam.fn}. Original and mutant produced byte-identical output on every input.`,
          probe: `${fam.name}: ${baseFp.length} inputs, ${new Set(baseFp).size} distinct baseline answers; ${controlEvidence({ separated: ctlRan, sampled: controls.length, loadFail: ctlLoadFail })}. tools/probe-equivalence.mjs --file ${FILE}`
        });
      }
    }
    console.log(`  → ${dist} distinguishable (real gaps), ${same} no-distinguishing-input${dead ? `, ${dead} realm-fail` : ''}${hung ? `, ${hung} HUNG` : ''} of ${survivors.length} survivor(s)\n`);
    famRows.push({ name: fam.name, outcome: 'clean' });
    ctlLoadFailTotal += ctlLoadFail;
    svTotal.distinguishable += dist;
    svTotal.noDistinguishing += same;
    svTotal.realmFail += dead;
    svTotal.hung += hung;
  }

  if (EMIT) {
    /* REFUSAL IS PER-FAMILY, NOT PER-RUN, and that is not a weakening. A blind, degenerate or
       uncontrolled family `continue`s before its survivor loop, so its verdicts never enter `emit` in
       the first place — the guard is structural. Refusing the WHOLE run on top of that would only
       withhold verdicts from families whose controls all separated, which is not a safety property,
       just a slower one. What must never happen is silence: the skipped families are named here, and
       their survivors stay UNCLASSIFIED, which is exactly how the sweep will keep reporting them. */
    if (blindFamilies.length) {
      console.log(`⚠ ${blindFamilies.length} famil${blindFamilies.length === 1 ? 'y' : 'ies'} contributed NOTHING (blind / degenerate / uncontrolled): ${blindFamilies.join(', ')}`);
      console.log('  Their survivors remain UNCLASSIFIED by design. Widen the battery and re-run; do not lower the bar.');
    }
    if (!emit.length) {
      console.error('✗ nothing to emit — no family produced a sound no-distinguishing verdict.');
      process.exit(1);
    }
    const path = join(ROOT, 'tools/mutate-equivalence.json');
    const raw = readFileSync(path, 'utf8');
    const doc = JSON.parse(raw);
    const existing = doc[FILE] || [];
    /* Both sides of the dedup must build the key the SAME way, and the way `classifySurvivors` does:
       no trim. The two halves disagreed (`(e.before||'').trim()` here against a raw `e.before`
       there), so an entry whose `before` ended in a space could be re-emitted as a duplicate.

       ⚠️ `line|op|before` IS NOT UNIQUE, and here that is the DANGEROUS direction. Two mutations of
       the same operator on one line collapse to one key (measured: pulsedex-dsp.js:197 carries two
       `num → 0` mutants, the `<= 1500` threshold and the `Math.max(0.55, …)` floor). In `mutate.mjs`
       the collision mis-paired a draft (#1793); HERE it would mark one mutant equivalent and thereby
       silently excuse the OTHER — suppressing a real killable mutant from the queue, which this
       ledger's own rules call the unrecoverable direction.

       `after` disambiguates. The fallback is deliberately asymmetric, because the two errors are not:
       a false "already recorded" SUPPRESSES a needed entry, while a false "new" merely writes a
       duplicate. So a legacy entry (no `after`) still dedups by its 3-field key ONLY where that key
       is unambiguous across both sides; where it collides, the candidate is treated as NEW. Noise is
       recoverable; a silently excused mutant is not. */
    const added = newEntries(existing, emit);
    doc[FILE] = existing.concat(added);
    writeFileSync(path, JSON.stringify(doc, null, ledgerIndent(raw)) + '\n');
    console.log(`emitted ${added.length} new entr${added.length === 1 ? 'y' : 'ies'} for ${FILE} (${emit.length - added.length} already recorded)`);
    console.log('DISTINGUISHABLE survivors are deliberately NOT emitted — they are debt, and they stay in the denominator.');
  } else if (emit.length) {
    console.log(`${emit.length} classifiable survivor(s). Re-run with --emit to record them.`);
  }

  /* One object beside the prose — the reader above is a human, this one is a machine. A family that
     never reached its controls is EXCLUDED by name; only a BLIND one is a failure, and it is a
     failure of the battery. */
  const verdict = probeEquivalenceVerdict({
    file: FILE,
    families: famRows,
    controlRealmFailures: ctlLoadFailTotal,
    survivors: svTotal,
    commit: gitShort()
  });
  console.log('\nVERDICT ' + JSON.stringify(verdict));
  return verdict;
}

/* ── THE DECISION REACHES A CALLER THAT READS THE CODE ALONE (Shrike report 410, the medium) ─────
   `main` printed `VERDICT {"status":"FAIL"}` and left status 0, so an unattended caller — a CI step,
   `run-check.mjs`, a systemd unit — read green over a battery that convicted itself. The map is
   `tools/verdict-exit.mjs`, never a ternary here: the audit measured four hand-rolled maps that
   disagree, and an author who copies a neighbour inherits its answer.

   TWO DECLARATIONS, BOTH THIS TOOL'S OWN, and both stated rather than inherited:

   · `couldNotLook` is false. This tool publishes NOT_RUN only over a baseline realm that did not
     build, and that path already exits 1 above, before any verdict exists. No NOT_RUN verdict
     reaches this line, so the flag would decide nothing either way.
   · UNDERPOWERED rides `failOn`. In this tool it means every declared family was EXCLUDED, so no
     mutant was adjudicated at all (`checked: 0`). That is the same class of failure as BLIND, which
     already earns FAIL: the battery convicts itself, not the subject. `verdict-exit` keeps
     UNDERPOWERED at 0 for a tool whose thin stratum is an expected measurement state, and it asks a
     tool that reads it otherwise to say so here.

   A verdict this tool never produced is still a 2, because `exitFor` reads an unknown status as one.
   `main` returns nothing only on a path that already exited, so `undefined` earns 2 as well. */
if (IS_MAIN) {
  const v = await main();
  process.exitCode = exitFor(v && v.status, { failOn: ['UNDERPOWERED'] });
}
