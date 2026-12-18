/*
 * tools/mutation-key-core.mjs — Tepna
 * Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
 *
 * ONE HOME for reading a mutmut key against today's source.
 * Residue: 2026-11-01-the-absence-reader-has-two-homes-and-one-cannot-tell-edited-from-gone
 *
 * `tools/mutation-draft-py.mjs` has asked "does the recorded line still exist" since the drafting
 * program began, and #4214 taught `tools/mutation-survivors.mjs` to ask it again in its own words so
 * the ledger could retire an orphaned entry. Two homes for one question is the defect the suite group
 * "the regex escaper has one home in the tools tree" exists to catch, and here the second copy also
 * lost a distinction the first one had measured.
 *
 * 🔴 EDITED IS NOT GONE, AND THEY OWE DIFFERENT REMEDIES. The baseline pins a line's TEXT, so a line
 * that merely GREW no longer matches while its code is still there. Measured 2026-10-31 over the 30
 * open rows, and still true of the 27: `_span_reason = None` survives inside
 * `_span_reason = None if span else "under the minimum judgeable span"` at `capture-host/nightqc.py`.
 * A deleted line wants the entry retired. An edited line wants a re-recorded mutant id, because the
 * mutant that produced the key cannot be produced again — and telling the operator "the entry is
 * live" is the one answer that fits neither.
 */

const indentOf = (line) => /^\s*/.exec(line)[0].length;
const DEF_OR_CLASS = /^\s*(?:(?:async\s+)?def|class)\s/;

/* The name a `def` or `class` line declares at indentation `indent`, or `null`. */
function declares(line, kind) {
  const m = (kind === 'class' ? /^\s*class\s+([^\s(:[]+)/ : /^\s*(?:async\s+)?def\s+([^\s(:[]+)/).exec(line);
  return m ? m[1] : null;
}

/**
 * EVERY `[start, end)` span that a recorded function name owns, in source order. `[]` when none does.
 *
 * 🔴 A NAME THIS CANNOT FIND READS AS `no-function`, AND `no-function` RETIRES THE ENTRY. The search
 * once accepted a column-0 `def ` only, so a coroutine (`async def`) and a method, which the ledgers
 * record as `Class.method`, both read as deleted while the code was there.
 *
 * More than one span is an ordinary answer: a property and its setter share one name.
 */
export function functionSpans(lines, fn) {
  const path = String(fn || '').split('.');
  if (path.some((p) => !p)) return [];
  let scopes = [[0, lines.length]];
  path.forEach((name, depth) => {
    const kind = depth < path.length - 1 ? 'class' : 'def';
    const next = [];
    for (const [from, to] of scopes) {
      /* The members of a class sit at the smallest indentation of any `def` or `class` inside it. The
         first step reads column 0 and nothing else, which is what "top-level" means here. */
      const decl = [];
      for (let i = from; i < to; i++) if (DEF_OR_CLASS.test(lines[i])) decl.push(i);
      const level = depth === 0 ? 0 : Math.min(...decl.map((i) => indentOf(lines[i])));
      const members = decl.filter((i) => indentOf(lines[i]) === level);
      members.forEach((start, k) => {
        if (declares(lines[start], kind) !== name) return;
        const end = k + 1 < members.length ? members[k + 1] : to;
        next.push(kind === 'class' ? [start + 1, end] : [start, end]);
      });
    }
    scopes = next;
  });
  return scopes;
}

/** The FIRST span of `functionSpans`, or `null` when the source defines no such function. */
export function functionSpan(lines, fn) {
  return functionSpans(lines, fn)[0] || null;
}

/**
 * The mutmut key `- <before> | + <after>` split into its two halves. `null` when the key does not name
 * exactly one removed and one added line.
 *
 * `capture-host/mutation_diff.py` writes the key and this reads it the same way `entry_before_in_source`
 * does: walk the ` | ` segments, and put a segment that opens with no marker back onto the one before
 * it, because a source line may hold ` | ` itself. The marker carries no space of its own, so a line at
 * zero indentation reads `-def f():`.
 *
 * ∅ IT REFUSES WHAT IT CANNOT DELIMIT. Two removed lines, or a string that holds `| + `, once returned a
 * `before` that no source line carries, and that reads `gone`, which retires the entry.
 */
export function splitKey(key) {
  const segments = [];
  for (const part of String(key || '').split(' | ')) {
    if (/^[-+]/.test(part)) segments.push(part);
    else if (segments.length) segments[segments.length - 1] += ' | ' + part;
    else return null;
  }
  if (segments.length !== 2 || segments[0][0] !== '-' || segments[1][0] !== '+') return null;
  const text = (seg) => seg.slice(1).replace(/^ /, '');
  return { before: text(segments[0]), after: text(segments[1]) };
}

/* A key is WHITESPACE-NORMALISED when it is written, so the source line is compared the same way. The
   formatter puts two spaces before an inline comment and the key holds one. */
const squash = (s) => String(s).trim().replace(/\s+/g, ' ');

/** Every line index inside `[start,end)` whose text equals `before`, compared without indentation. */
export function locate(lines, span, before) {
  const want = squash(before);
  if (!span || !want) return [];
  const out = [];
  for (let i = span[0]; i < span[1]; i++) if (squash(lines[i]) === want) out.push(i);
  return out;
}

/**
 * Why a recorded line does not match: `'edited'`, `'gone'`, or one of two refusals, `'no-function'` when
 * there is no span to read and `'no-line'` when the key names no line. Neither refusal is `'gone'`:
 * nothing was read, so nothing was seen to be missing.
 *
 * The baseline pins the line's TEXT, so `locate` compares whole trimmed lines and misses a line that
 * merely GREW. Reporting that as deleted code would be a false claim about the repo, and the two
 * states owe different remedies — an edited line wants a re-recorded mutant id, a deleted one wants
 * the row withdrawn.
 */
export function whyAbsent(lines, span, before) {
  const want = squash(before ?? '');
  if (!want) return 'no-line';
  if (!span) return 'no-function';
  for (let i = span[0]; i < span[1]; i++) if (squash(lines[i]).includes(want)) return 'edited';
  return 'gone';
}

/**
 * The state of one recorded line inside one named function, as six named answers. The name is a
 * top-level function (`def` or `async def`) or a method spelled `Class.method`:
 *
 *   `present`       — the line is there, at `at` (line indices, 0-based)
 *   `edited`        — its text survives inside a LONGER line, so the mutant id needs re-recording;
 *                     `at` and `text` carry the containing line, which is what a re-record reads
 *   `gone`          — no line in the function carries the text at all
 *   `no-function`   — the module no longer defines that function
 *   `indented-only` — a bare `fname` appears only indented (a method or a closure), and the bare name
 *                     does not say which one
 *   `no-line`       — the key's original half is empty, so it names no line at all
 *
 * ∅ Each non-`present` answer carries its own `reason`. A caller that collapses these into one
 * boolean loses the remedy with the distinction, which is how #4214 came to report an edited line as
 * a live entry.
 *
 * A hit at the indentation of the `def` is NOT inside the body: a span ends at the next `def`/`class`,
 * so a module-level statement with identical text sits inside it. `present` requires a deeper line, or
 * the `def` line itself, which a mutated default value names.
 */
export function recordedLineState(src, fname, before) {
  /* mutmut renames the function it mutates, so a signature it changed is recorded under the mangled
     name. The source holds the plain one. */
  const want = squash(before || '').replace(/(\bdef )(?:x_|xǁ[^ǁ]+ǁ)(\w+?)__mutmut_\w+\(/, '$1$2(');
  /* ∅ FAIL CLOSED: an empty original half names no line, which is NOT the same as a line that is
     gone. `no-line` stays out of RETIRABLE_STATES so an unreadable key can never retire an entry. */
  if (!want) return { state: 'no-line', reason: 'the key records an empty original line, so it names no line to look for' };
  const lines = String(src).split('\n');
  const spans = functionSpans(lines, fname);
  if (!spans.length) {
    const indented = lines.some((l) => /^\s/.test(l) && declares(l, 'def') === fname);
    return indented
      ? { state: 'indented-only', reason: `\`${fname}\` appears only indented, and a bare name does not say which class or function holds it` }
      : { state: 'no-function', reason: `no \`def ${fname}(\` is defined any more` };
  }
  const at = spans.flatMap((span) => locate(lines, span, want).filter((i) => i === span[0] || indentOf(lines[i]) > indentOf(lines[span[0]])));
  if (at.length) return { state: 'present', at, reason: null };
  /* THE CONTAINING LINE TRAVELS WITH THE STATE. Re-recording the mutant id reads today's text, and a
     caller told only `edited` has to find that line again by hand — which is the same losing-the-remedy
     shape the six states exist to prevent. `text` is the line the recorded half now lives inside. */
  const grew = [];
  for (const span of spans) for (let i = span[0]; i < span[1]; i++) if (squash(lines[i]).includes(want)) grew.push(i);
  if (!grew.length) return { state: 'gone', reason: `no line in \`${fname}\` carries the recorded text` };
  return {
    state: 'edited',
    at: grew,
    text: lines[grew[0]].trim(),
    reason: `the recorded line survives inside a longer line in \`${fname}\`, so the mutant id needs re-recording rather than a retirement`
  };
}

/** The states that mean no invocation can produce the recorded mutant again. */
export const RETIRABLE_STATES = ['gone', 'no-function'];

/* ── THE MUTATED LINE'S SHAPE ──────────────────────────────────────────────────────────────────────
   Residue: 2026-11-01-the-drafted-population-is-mostly-not-initialisers-at-all

   🔴 A MODEL AIMED AT A POPULATION THAT DOES NOT EXIST READS AS A CRITERION THAT IS TOO STRONG.
   The drafting program asks a fixture to make a mutated INITIALISER observable in a published field.
   Measured over the 27 open python survivors (#4229's census): 17 mutate an argument inside a call, so
   no assigned name exists for a fixture to observe at all. A drafted fixture over one of those
   discriminates nothing, and `0 of 1 kept` reads as a model failure rather than as the wrong
   population.

   The reader lives HERE, beside `recordedLineState`, because two tools asked the same question of one
   line and a second copy is how they come to disagree — the defect this file's header already names.
*/

export function parseAssignment(line) {
  const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*(:[^=]+)?=(?!=)\s*(.+?)\s*$/.exec(String(line));
  if (!m) return null;
  return { indent: m[1], name: m[2], annotation: (m[3] || '').trim() || null, value: m[4] };
}

const PY_KEYWORDS = new Set(['and', 'or', 'not', 'if', 'else', 'elif', 'while', 'return', 'in', 'is', 'for', 'yield', 'assert', 'lambda', 'del', 'raise', 'with', 'await', 'from', 'import']);

/** What shape a line IS, when it is not a plain assignment — so the census names it. */
export function lineShape(before, after) {
  const asgB = parseAssignment(before);
  const asgA = parseAssignment(after);
  const b = asgB ? asgB.value : String(before);
  const a = asgA ? asgA.value : String(after);
  const pair = `${b}\n${a}`;
  if (/^\s*(if|elif|while|assert)\b/.test(b)) return 'condition';
  if (/^\s*(return|yield)\b/.test(b)) return 'return-expression';
  /* A KEYWORD BEFORE A PAREN IS NOT A CALL. `is not None and (earliest + off) - prev < GAP` read as
     `call`, because `and (` matches "identifier, then an open paren" — so a boolean sub-expression
     was reported under the one shape name that means "the callee's contract decides it". Measured on
     an open survivor of `nightqc.summarize`. */
  const callish = [...String(b).matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].some((m) => !PY_KEYWORDS.has(m[1]));
  if (callish) return 'call';
  if (/\b(and|or|not)\b/.test(pair)) return 'boolean-expression';
  if (/(<=|>=|==|!=|<|>)/.test(pair)) return 'comparison';
  if (/^\s*(for|with|try|except|else|elif)\b/.test(b)) return 'statement';
  return 'expression';
}

/** The published field a line names by its own dict key, or `null`.
 *
 * `"session_end": (round(_cur_end) if … else None)` publishes `session_end` directly: there is no
 * assigned NAME, and a fixture can still read the value back out of the summary. Measured over the
 * open python survivors — 1 of the 3 keys that assign no name is one of these. */
export function publishedFieldOnLine(line) {
  const m = /^\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*:/.exec(String(line));
  return m ? m[1] : null;
}

/** Does the drafting program's model apply to this mutant, and what would a fixture READ?
 *
 * 🔴 MEASURED 2026-11-02 over the 26 open python survivors, and it corrects the row that asked for
 * this: `not-an-initialiser` in #4229's census counts TWO populations with opposite remedies.
 *
 * | population | n | a fixture can read |
 * |---|---|---|
 * | a name assigned a literal | 9 | the name |
 * | a name assigned an EXPRESSION whose argument or operator moved | 14 | the name, once the call's result differs |
 * | a line publishing its own dict key | 1 | that field |
 * | a condition or a bare sub-expression | 2 | nothing — no name, no field |
 *
 * The census calls the middle 14 `not-an-initialiser` because its TRUTH model cannot decide an
 * expression, which is the right answer to "is this provably equivalent" and the wrong one to "can a
 * fixture observe it". Only the last two rows have nothing to observe, and only they are refused. */
export function draftableShape(before, after) {
  const b = parseAssignment(before);
  const a = parseAssignment(after);
  const shape = lineShape(before, after);
  if (squash(before) === squash(after)) return { draftable: false, shape, observe: null, reason: 'the two halves are the same line, so no fixture can tell them apart' };
  if (b && a && b.name === a.name) return { draftable: true, shape: 'initialiser', observe: b.name, reason: null };
  if (b && a) {
    return {
      draftable: false,
      shape,
      observe: null,
      reason: `the two halves assign different names (\`${b.name}\` and \`${a.name}\`), so the key names no single thing to observe`
    };
  }
  const field = publishedFieldOnLine(before);
  if (field) return { draftable: true, shape: 'dict-entry', observe: field, reason: null };
  return {
    draftable: false,
    shape,
    observe: null,
    reason: `the mutated line is a ${shape}: it assigns no name and publishes no field, so nothing a fixture reads carries the mutated value`
  };
}
