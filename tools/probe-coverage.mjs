#!/usr/bin/env node
/*
 * tools/probe-coverage.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════
 * A BATTERY CAN ONLY CLASSIFY SURVIVORS INSIDE ITS FAMILIES' FUNCTIONS — AND NOTHING SAID SO.
 *
 * `probe-equivalence` scores each family against the mutants in its `fn`'s LINE RANGE. A survivor in
 * a function no family names is not "unclassified"; it is INVISIBLE. It is not counted, not reported,
 * and not missed. The run ends "✓ all controls separated" and looks complete.
 *
 * MEASURED 2026-08-10, and the spread is not subtle:
 *
 *   ppgdex-dsp.js     736 survivors    57 claimable    679 INVISIBLE  (92 %)
 *   cpapdex-dsp.js    488             133             355            (73 %)
 *   motiondex-dsp.js  287              92             195            (68 %)
 *   hrvdex-dsp.js     298             217              81            (27 %)
 *
 * ppgdex had three families for a 46-function module. Its probe reported clean runs throughout.
 *
 * This is the same failure this repo keeps meeting — a gate that passes without examining the thing
 * it names (`ui-export-paths-broken`, CLAUDE.md §👥.4b). The fix is not a better battery; it is a
 * number that makes the omission visible, so a battery's REACH is reported next to its verdicts.
 *
 * WHAT IT DOES NOT CLAIM. Claimable ≠ classified: a family still has to separate its controls, and a
 * distinguishable survivor is debt rather than a win. This measures only whether the prober could
 * form an opinion at all — the difference between "we looked and found a real gap" and "we never
 * looked". Those two were previously indistinguishable in the output.
 *
 * EXIT: 0 reported · 1 most survivors are invisible · 2 could not look (a sweep with no survivor list,
 * a sweep of another file, an input that did not read, a battery with no family in the file).
 *
 * USAGE
 *   node tools/probe-coverage.mjs --sweep <file.json> [--file <dsp.js>]
 *   node tools/probe-coverage.mjs --selftest
 * ══════════════════════════════════════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { functionRange, parseSweep, stripNonCode } from './probe-equivalence.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const IS_MAIN = isCliEntry(import.meta.url);
if (IS_MAIN) refuseUnknownArgvOrExit(argv, { valued: ['--sweep', '--file'], boolean: ['--selftest'] }, { tool: 'probe-coverage' });

/* The whole decision, pure so it can be known-answer tested without a sweep or a battery on disk.
   `ranges` is [{fn, start, end}]; `survivors` is [{line}]. A survivor is CLAIMABLE when some family's
   range contains its line. Ranges may overlap (a nested function inside a claimed one) — a survivor
   is claimed once, not once per containing range. */
export function coverage(survivors, ranges) {
  const claimed = [];
  const invisible = [];
  for (const m of survivors || []) {
    const hit = (ranges || []).some((r) => r && m.line >= r.start && m.line <= r.end);
    (hit ? claimed : invisible).push(m);
  }
  const total = claimed.length + invisible.length;
  return {
    total,
    claimed: claimed.length,
    invisible: invisible.length,
    pct: total ? (100 * claimed.length) / total : null, // no survivor ⇒ no share, and full precision
    invisibleMutants: invisible
  };
}

/* The share for the console. A share above 0 never prints as 0, and one below 100 never as 100. */
export function showPct(pct) {
  if (pct === null) return 'no share, 0 survivors';
  if (pct > 0 && pct < 0.1) return '<0.1 %';
  if (pct < 100 && pct > 99.9) return '>99.9 %';
  return `${Math.round(10 * pct) / 10} %`;
}

/* The survivor list of a sweep, or the reason there is none. A sweep that carries no list was not read
   as a sweep of nothing. `file` picks the record when the sweep holds several files. */
export function survivorsOf(sweep, file) {
  if (!sweep || typeof sweep !== 'object') return { why: 'the sweep is not an object' };
  let rec = sweep;
  if (!Array.isArray(sweep.survivors) && Array.isArray(sweep.files)) {
    if (!file && sweep.files.length > 1) {
      const names = sweep.files.map((f) => (f && f.file) || '(no name)');
      return { why: `the sweep holds ${names.length} files, so pass --file with one of: ${names.join(', ')}` };
    }
    rec = file ? sweep.files.find((f) => f && f.file === file) : sweep.files[0];
    if (!rec && sweep.files.length === 1 && sweep.files[0] && !sweep.files[0].file) rec = sweep.files[0];
    if (!rec) return { why: `the sweep holds no record of ${file || 'any file'}` };
  }
  const of = rec.file || sweep.file || null;
  if (file && of && of !== file) return { why: `the sweep is of ${of}, not of ${file}` };
  const list = Array.isArray(rec.survivors) ? rec.survivors : Array.isArray(rec.mutants) ? rec.mutants.filter((m) => m && m.status === 'survived') : null;
  if (!list) {
    const said = rec.error || sweep.error;
    return { why: `the sweep holds no survivor list (no \`survivors\`, no \`files[].mutants\`)${said ? ` — it says: ${String(said).split('\n')[0].slice(0, 160)}` : ''}` };
  }
  const noLine = list.filter((m) => !(m && Number.isInteger(m.line) && m.line >= 1));
  return { file: of, survivors: list.filter((m) => !noLine.includes(m)), noLine: noLine.length };
}

/* The range of each name, and the names that have none. An ambiguous name makes `functionRange` throw;
   one such name must not end the report for the file. */
export function resolveRanges(src, names) {
  const ranges = [];
  const unresolved = [];
  for (const fn of names) {
    let r = null;
    let why = 'no such function';
    try {
      r = functionRange(src, fn);
    } catch (e) {
      why = /AMBIGUOUS/.test(String(e && e.message)) ? 'ambiguous' : String(e && e.message).slice(0, 80);
    }
    if (r) ranges.push({ fn, start: r.start, end: r.end });
    else unresolved.push({ fn, why });
  }
  return { ranges, unresolved };
}

/* What the report says when no survivor is invisible. A survivor with no line is in neither count, so
   with one of those the coverage is not known to be complete. */
export function closing(c, noLine) {
  if (!c.total) return 'the sweep lists no survivor with a line, so this run says nothing about the battery.';
  if (noLine) return `every survivor with a line is inside some family. ${noLine} survivor(s) have no line, so the coverage is not known to be complete.`;
  return 'every survivor is inside some family — coverage is complete for this sweep.';
}

/* A survivor outside every range is not proven to be at the top level: a method has no declaration this
   file reads, and an ambiguous name has no single range. */
export const NO_PLACE = '(in no function this report can place)';

/* Attribute the invisible survivors to their INNERMOST enclosing function, so the report names what
   to write a family for rather than just counting the hole. */
export function attribute(src, mutants, fnNames) {
  const { ranges } = resolveRanges(src, fnNames);
  const out = new Map();
  for (const m of mutants) {
    const inside = ranges.filter((r) => m.line >= r.start && m.line <= r.end).sort((a, b) => a.end - a.start - (b.end - b.start));
    const k = inside.length ? inside[0].fn : NO_PLACE;
    out.set(k, (out.get(k) || 0) + 1);
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]);
}

/* Every name with a declaration that `functionRange` reads: `function NAME(` and `const NAME = ` before
   an arrow or a function. A value in brackets, `const t = (a + b) * 2`, has the start of an arrow, and
   `functionRange` would give it the next block of its function. So a bracket needs its `=>`. */
export function declaredFunctions(src) {
  const code = stripNonCode(String(src || ''));
  const names = [];
  const decl = /(?<![\w$.])(?:function\s+([\w$]+)\s*\(|(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|[\w$]+\s*=>|(\()))/g;
  for (const m of code.matchAll(decl)) {
    const name = m[1] || m[2];
    if (m[3] && !arrowAt(code, m.index + m[0].length - 1)) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/* Does `=>` follow the bracket that opens at `open`? */
function arrowAt(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return /^\s*=>/.test(code.slice(i + 1, i + 200));
  }
  return false;
}

/* The report and its exit code, with no input or output of its own, so each line has a leg. */
export function reportOf({ file, src, read, families }) {
  const { ranges, unresolved } = resolveRanges(src, families);
  if (!ranges.length) return { why: `none of the ${families.length} famil(ies) resolves to a function of ${file}, so nothing was examined` };
  const c = coverage(read.survivors, ranges);
  const lines = [`▸ ${file}  ${c.total} survivor(s) · ${families.length} famil(ies), ${ranges.length} resolved`, `  CLAIMABLE ${c.claimed} (${showPct(c.pct)})   INVISIBLE ${c.invisible}`];
  if (read.noLine) lines.push(`  ⊘ ${read.noLine} survivor(s) name no line, so no range can hold them and they are in neither count`);
  if (unresolved.length) lines.push(`  ⚠ ${unresolved.length} family fn(s) have no single range in this file, so CLAIMABLE is a floor: ${unresolved.map((u) => `${u.fn} (${u.why})`).join(', ')}`);
  if (c.invisible) {
    lines.push('  the invisible survivors, by enclosing function — each one is a family nobody wrote:');
    const names = declaredFunctions(src);
    const rows = attribute(src, c.invisibleMutants, names);
    for (const [fn, n] of rows.slice(0, 20)) lines.push(`    ${String(n).padStart(4)}  ${fn}`);
    if (rows.length > 20) lines.push(`    … ${rows.length - 20} more function(s) of ${rows.length}`);
    const twice = resolveRanges(src, names).unresolved.filter((u) => u.why === 'ambiguous');
    if (twice.length && rows.some(([fn]) => fn === NO_PLACE)) lines.push(`  ⚠ declared more than once, so not placed: ${twice.map((u) => u.fn).join(', ')}`);
  } else {
    lines.push('  ' + closing(c, read.noLine));
  }
  /* Non-zero exit when a MAJORITY is invisible: that is not a report, it is a defect in the battery,
     and it should be able to fail something. */
  return { lines, exit: c.invisible > c.claimed ? 1 : 0 };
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
  const S = (...ls) => ls.map((l) => ({ line: l }));

  let c = coverage(S(5, 15, 25), [{ fn: 'a', start: 1, end: 10 }]);
  ok('a survivor inside a family range is claimed', c.claimed === 1, JSON.stringify({ claimed: c.claimed, invisible: c.invisible }));
  ok('…and the ones outside every range are INVISIBLE, not "unclassified"', c.invisible === 2);
  ok('the percentage is of the whole survivor set', c.pct === 100 / 3 && showPct(c.pct) === '33.3 %', String(c.pct));

  ok('NO ranges ⇒ nothing is claimable, and that is the headline case', coverage(S(1, 2, 3), []).invisible === 3);
  ok('a range covering everything claims everything', coverage(S(1, 2, 3), [{ fn: 'a', start: 1, end: 99 }]).invisible === 0);
  /* Overlapping ranges are normal — `analyze` contains helpers that are themselves named families.
     A survivor in both must be counted ONCE, or coverage exceeds 100 %. */
  const ov = coverage(S(5), [
    { fn: 'outer', start: 1, end: 50 },
    { fn: 'inner', start: 3, end: 8 }
  ]);
  ok('overlapping ranges do not double-count a survivor', ov.claimed === 1 && ov.total === 1, JSON.stringify({ claimed: ov.claimed, total: ov.total }));
  ok('boundaries are INCLUSIVE at both ends', coverage(S(1, 10), [{ fn: 'a', start: 1, end: 10 }]).invisible === 0);
  ok('one past the end is outside', coverage(S(11), [{ fn: 'a', start: 1, end: 10 }]).invisible === 1);
  ok('an empty survivor list has NO share — neither 0 % nor NaN', coverage([], [{ fn: 'a', start: 1, end: 3 }]).pct === null && showPct(null).startsWith('no share'));
  ok('1 claimable of 3000 does not print as 0 %', showPct(100 / 3000) === '<0.1 %' && showPct(0) === '0 %', showPct(100 / 3000));
  ok('2999 of 3000 does not print as 100 %', showPct((100 * 2999) / 3000) === '>99.9 %' && showPct(100) === '100 %', showPct((100 * 2999) / 3000));
  ok('null inputs do not throw', coverage(null, null).total === 0);
  /* A range that could not be resolved (functionRange returned null) must not silently claim
     everything — it is dropped by the caller, and a null entry here is inert. */
  ok('a null range entry claims nothing', coverage(S(5), [null]).invisible === 1);

  const SRC = ['function outer(a) {', '  var x = 1;', '  function inner(b) {', '    return b;', '  }', '  return x;', '}', 'function other() { return 2; }'].join('\n');
  ok('declaredFunctions finds every declaration', JSON.stringify(declaredFunctions(SRC)) === '["outer","inner","other"]', JSON.stringify(declaredFunctions(SRC)));
  const att = attribute(SRC, S(4), declaredFunctions(SRC));
  ok('attribution picks the INNERMOST enclosing function', att.length === 1 && att[0][0] === 'inner', JSON.stringify(att));
  const att2 = attribute(SRC, S(2, 4), declaredFunctions(SRC));
  ok(
    '…and separates a sibling line in the outer one',
    JSON.stringify(att2.sort()) ===
      JSON.stringify(
        [
          ['inner', 1],
          ['outer', 1]
        ].sort()
      ),
    JSON.stringify(att2)
  );
  ok('a line in no function is not given to one', attribute(SRC, S(99), declaredFunctions(SRC))[0][0] === NO_PLACE);
  const ARROWS = ['const f = (a) => {', '  const y = a;', '  return y;', '};', 'let g = async function (a) {', '  return a;', '};', 'const h = a => a + 1;'].join('\n');
  ok(
    'a survivor in an arrow or a function expression gets its name',
    JSON.stringify(attribute(ARROWS, S(2, 6, 8), declaredFunctions(ARROWS)).sort()) === '[["f",1],["g",1],["h",1]]',
    JSON.stringify(attribute(ARROWS, S(2, 6, 8), declaredFunctions(ARROWS)))
  );
  const VALUE = [
    'function host(a, b) {',
    '  const t = (a + b) * 2;',
    '  if (t) {',
    '    a = t;',
    '  }',
    '  return a;',
    '}',
    'const wide = (',
    '  a,',
    '  b = (1 + 2)',
    ') => {',
    '  return a;',
    '};'
  ].join('\n');
  ok(
    'a value in brackets is not a function, and its block stays with the function around it',
    attribute(VALUE, S(4), declaredFunctions(VALUE))[0][0] === 'host',
    JSON.stringify(declaredFunctions(VALUE))
  );
  ok('CONTROL: an arrow with its parameters on several lines is one', attribute(VALUE, S(12), declaredFunctions(VALUE))[0][0] === 'wide');
  const TWICE = 'function d() {\n  return 1;\n}\nfunction d() {\n  return 2;\n}';
  ok('a survivor in an ambiguous function is not called top level', attribute(TWICE, S(2), declaredFunctions(TWICE))[0][0] === NO_PLACE && !/top level/.test(NO_PLACE));

  const full = coverage(S(5), [{ fn: 'a', start: 1, end: 10 }]);
  ok('coverage is not complete while a survivor has no line', !/is complete/.test(closing(full, 1)) && /1 survivor\(s\) have no line/.test(closing(full, 1)), closing(full, 1));
  ok('CONTROL: with a line on each survivor it is complete', /is complete/.test(closing(full, 0)));
  ok('no survivor with a line ⇒ nothing about the battery', /says nothing/.test(closing(coverage([], []), 2)));

  const say = (survivors, noLine, families = ['e']) => reportOf({ file: 'x.js', src: TWICE + '\nfunction e() {\n  return 3;\n}', read: { survivors, noLine }, families });
  ok('the report gives the count of survivors with no line to its last sentence', /not known to be complete/.test(say(S(8), 2).lines.at(-1)) && /is complete/.test(say(S(8), 0).lines.at(-1)));
  ok('the report names a function with two declarations when a survivor has no place', /declared more than once, so not placed: d$/.test(say(S(2, 8), 0).lines.at(-1)), say(S(2, 8), 0).lines.at(-1));
  ok('exit 1 only when most survivors are invisible', say(S(2, 2, 8), 0).exit === 1 && say(S(2, 8), 0).exit === 0);
  ok('no family in the file ⇒ a reason and no report', /nothing was examined/.test(say(S(8), 0, ['zz']).why || '') && !say(S(8), 0, ['zz']).lines);

  /* The sweep reader: a list that is absent and a list that is empty are two facts. */
  ok('no survivor list ⇒ a reason, never an empty list', /no survivor list/.test(survivorsOf({ file: 'x.js' }).why || ''), JSON.stringify(survivorsOf({ file: 'x.js' })));
  ok('…and a sweep that refused its baseline gives its own reason', /it says: baseline FAILED$/.test(survivorsOf({ file: 'x.js', error: 'baseline FAILED\nmore' }).why || ''));
  ok('CONTROL: an empty list is a list', survivorsOf({ file: 'x.js', survivors: [] }, 'x.js').survivors.length === 0);
  ok('a survivors field that is a count is not a list', !!survivorsOf({ file: 'x.js', survivors: 4 }).why);
  ok('a sweep of another file is refused by name', /of y\.js, not of x\.js/.test(survivorsOf({ file: 'y.js', survivors: [] }, 'x.js').why || ''));
  const multi = {
    files: [
      { file: 'a.js', mutants: [{ line: 1, status: 'survived' }] },
      {
        file: 'b.js',
        mutants: [
          { line: 2, status: 'survived' },
          { line: 3, status: 'killed' }
        ]
      }
    ]
  };
  ok('several files and no --file ⇒ a refusal that names them', /holds 2 files.*a\.js, b\.js/.test(survivorsOf(multi, '').why || ''), JSON.stringify(survivorsOf(multi, '')));
  ok('CONTROL: one file needs no --file', survivorsOf({ files: [multi.files[1]] }, '').file === 'b.js');
  ok('--file picks its own record, and only its survivors', JSON.stringify(survivorsOf(multi, 'b.js').survivors.map((m) => m.line)) === '[2]', JSON.stringify(survivorsOf(multi, 'b.js')));
  ok('…and a file the sweep does not hold is refused', /no record of c\.js/.test(survivorsOf(multi, 'c.js').why || ''));
  const nl = survivorsOf({ survivors: [{ line: 5 }, { op: 'x' }] });
  ok('a survivor with no line is counted apart, never as invisible', nl.survivors.length === 1 && nl.noLine === 1, JSON.stringify(nl));
  const amb = resolveRanges('function d() { return 1; }\nfunction e() { return 2; }\nfunction d() { return 3; }', ['d', 'e', 'zz']);
  ok('an ambiguous name is set aside and the rest resolve', amb.ranges.length === 1 && amb.unresolved.map((u) => u.why).join() === 'ambiguous,no such function', JSON.stringify(amb));

  /* Three lines that the report owes its reader, each from a made-up source. */
  const prose = '/* function inNote() {} */\nconst s = "function inText() {}";\nfunction real() { return 1; }';
  ok('a function that only a comment or a text names is not declared', [...declaredFunctions(prose)].join() === 'real', JSON.stringify([...declaredFunctions(prose)]));
  const owed = reportOf({ file: 'x.js', src: prose, read: { survivors: [{ line: 3 }], noLine: 2 }, families: ['real', 'gone'] }).lines.join('\n');
  ok('the report counts the survivors that name no line', /⊘ 2 survivor\(s\) name no line/.test(owed), owed);
  ok('the report names a family with no range', /1 family fn\(s\) have no single range .*gone \(no such function\)/.test(owed), owed);
  const none = reportOf({ file: 'x.js', src: prose, read: { survivors: [{ line: 3 }], noLine: 0 }, families: ['real'] }).lines.join('\n');
  ok('CONTROL: neither line stands when nothing is missing', !/⊘|⚠/.test(none), none);

  console.log('\n' + (fail ? `✗ ${fail} failed, ${pass} passed` : `✓ all ${pass} selftests passed`));
  process.exit(fail ? 1 : 0);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────
if (IS_MAIN && !has('--selftest')) {
  const sweepPath = opt('--sweep', '');
  if (!sweepPath) {
    console.error('usage: node tools/probe-coverage.mjs --sweep <file.json> [--file <dsp.js>]');
    process.exit(2);
  }
  const cannot = (why) => {
    console.error(`probe-coverage: ${why}`);
    process.exit(2);
  };
  const first = (e) => String(e && e.message).split('\n')[0];
  let sweep;
  try {
    sweep = parseSweep(readFileSync(sweepPath, 'utf8'));
  } catch (e) {
    cannot(`could not read the sweep ${sweepPath} — ${first(e)}`);
  }
  const read = survivorsOf(sweep, opt('--file', ''));
  if (read.why) cannot(`${sweepPath}: ${read.why}`);
  const file = opt('--file', read.file || '');
  if (!file) cannot('could not determine the DSP file — pass --file');
  let src;
  let battery;
  try {
    src = readFileSync(join(ROOT, file), 'utf8');
    battery = await import(join(ROOT, 'tools/probe-batteries', file.replace(/\.js$/, '') + '.mjs'));
  } catch (e) {
    cannot(`could not read ${file} and its battery — ${first(e)}`);
  }
  const said = reportOf({ file, src, read, families: battery.families.map((f) => f.fn) });
  if (said.why) cannot(said.why);
  console.log(said.lines.join('\n'));
  process.exit(said.exit);
}
