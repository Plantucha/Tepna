/**
 * tools/argv-guard.mjs — Tepna
 * Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
 *
 * REFUSE AN ARGV TOKEN NOBODY READS. Residue
 * `2026-09-28-trio-batch-ignores-an-unknown-flag-so-a-near-miss-writes-the-corpus`.
 *
 * The idiom across `tools/` is `const flag = (n) => argv.includes(n)` and `opt(n, d)`: each looks up only
 * the names it knows, so a token nobody looks up is INDISTINGUISHABLE FROM AN ABSENT ONE. That is not a
 * cosmetic gap, because the default is not neutral — it is whatever the tool does when the flag is off,
 * and for a dry-run flag that is the WRITING branch.
 *
 * MEASURED, 2026-09-28: `node tools/trio-batch.mjs --src … --out uploads/trio --dry` (for the documented
 * `--dry-run`) printed a per-night plan, computed to `[3/92]`, and WROTE — leaving two exports of an
 * unstamped night modified — while the operator believed nothing was being written and the tool's own help
 * promised "compute nothing, write nothing". One character silently selected the opposite meaning.
 *
 * Same shape as a `--group=` or `-k` filter that matches nothing and reads as a pass (`CLAUDE.md` §4b):
 * **a token the tool cannot interpret must refuse, not default.** The cost of refusing is a retyped
 * command; the cost of defaulting is measured above.
 *
 * ⚠️ ARITY IS PART OF THE SPEC, not a detail. `--night 2026-06-20` and `--out path` pass a VALUE that is
 * not a flag, and a guard that walked tokens without knowing which flags consume one would refuse every
 * valued invocation — turning a correctness fix into a tool nobody can run. So the caller declares
 * `valued` and `boolean` separately, and a valued flag with no value after it is itself a refusal (a bare
 * `--night` is a mistake worth catching: `opt` would silently hand back its default).
 *
 * ⚠️ THE SPEC IS WHAT THE CODE READS, NOT WHAT THE HELP DOCUMENTS. trio-batch reads four flags its header
 * never mentions (`--cpap`, `--only-node`, `--allow-partial`, `--child`), and a guard built from the help
 * would refuse its own child dispatch. Enumerate from the `flag(`/`opt(`/`optAll(` call sites.
 */

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Levenshtein distance, for "did you mean". Small inputs; clarity over speed. */
function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let carry = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const next = Math.min(prev[j] + 1, prev[j - 1] + 1, carry + cost);
      carry = prev[j];
      prev[j] = next;
    }
  }
  return prev[b.length];
}

/** The closest known flag to `tok`, or null when nothing is close enough to be worth suggesting. */
export function nearestFlag(tok, known) {
  /* PREFIX BEATS EDIT DISTANCE, and the measured case is why. `--dry` is edit-distance 2 from `--src`
     (two substitutions) and 4 from `--dry-run` (a four-character suffix), so a pure-distance suggestion
     answers "did you mean --src?" for the one slip this module exists to catch. A token that is a PREFIX of
     a real flag is an abbreviation, which is a different and much likelier mistake than a typo, so it is
     tried first; the shortest such flag wins, since that is the least the caller left off. */
  const prefixed = known.filter((k) => k.startsWith(tok)).sort((a, b) => a.length - b.length);
  if (prefixed.length) return prefixed[0];
  let best = null;
  let bestD = Infinity;
  for (const k of known) {
    const d = editDistance(tok, k);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  /* Otherwise a suggestion is only worth making if it is plausibly what was typed — within half the
     token's length, floored at 2 so a short token cannot match anything by accident. */
  return bestD <= Math.max(2, Math.floor(tok.length / 2)) ? best : null;
}

/**
 * `{ ok: true }` when every token is interpretable, else `{ ok: false, reason }`.
 *
 * Pure: it neither prints nor exits, so a test can assert the REASON rather than a process code, and the
 * caller decides the exit. `refuseUnknownArgvOrExit` is the two-line adoption for a tool's main path.
 */
export function checkArgv(argv, { valued = [], boolean: bools = [], positional = false, stdin = false, stdinValues = [] } = {}) {
  /* A CALL THAT LEAVES OUT `argv` puts the spec in its place. A spec has no `length`, so the loop ran
     zero times and the guard accepted every command line. Three tools called it that way. */
  if (!Array.isArray(argv)) return { ok: false, reason: 'the call to the guard gives no list of arguments, so no flag was checked' };
  const known = [...valued, ...bools];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    /* A BARE `-` IS THE POSIX NAME FOR STDIN, NOT A FLAG — and only the tool knows whether it reads
       stdin, so the spec says. Accepting it everywhere would turn a clean refusal into an `ENOENT` on
       a path called `-` in the 49 adopters that read no stdin; refusing it everywhere is what #3818
       did, and it broke `ste-lint - < body.md`, the form the writing skill documents and every board
       post in the fleet uses. The suite derives the population that must declare it. */
    if (tok === '-') {
      if (stdin) continue;
      return { ok: false, reason: '`-` names stdin, and this tool reads none — pass a path instead' };
    }
    if (!tok.startsWith('-')) {
      if (positional) continue;
      return { ok: false, reason: `unexpected argument ${JSON.stringify(tok)} — this tool takes flags only` };
    }
    /* `--flag=value` is not this codebase's idiom (`opt` reads the NEXT token), so accepting it would let a
       caller write a form the tool then ignores — the very failure being fixed, one layer along. */
    if (tok.includes('=')) {
      const bare = tok.slice(0, tok.indexOf('='));
      return {
        ok: false,
        reason: known.includes(bare) ? `${tok} — this tool reads a value as the NEXT argument, so write \`${bare} <value>\`` : `unknown flag ${tok}`
      };
    }
    if (bools.includes(tok)) continue;
    if (valued.includes(tok)) {
      const val = argv[i + 1];
      /* `stdinValues` names the flags whose VALUE can be `-`. `stdin` alone speaks for a bare token: the
         timing table of the box asked for `--journal -` each day, and this line refused it each day. */
      if (val === '-' && stdinValues.includes(tok)) {
        i++;
        continue;
      }
      if (val === undefined || val.startsWith('-')) {
        return { ok: false, reason: `${tok} needs a value, and none followed${val === undefined ? '' : ` (got ${val})`}` };
      }
      i++; // consume the value, so it is never mistaken for a token of its own
      continue;
    }
    const near = nearestFlag(tok, known);
    return { ok: false, reason: `unknown flag ${tok}${near ? ` — did you mean ${near}?` : ''}` };
  }
  return { ok: true };
}

/**
 * Adoption in two lines: refuse before the tool does anything. EXIT 2, not 1 — a usage error is not a
 * failed run, and a caller that greps for a red must be able to tell "I typed it wrong" from "the thing
 * you asked about is broken".
 */
export function refuseUnknownArgvOrExit(argv, spec, { tool = 'this tool', modes = null } = {}) {
  const v = checkArgv(argv, spec);
  if (v.ok) return;
  console.error(`✗ ${tool}: ${v.reason}`);
  console.error(`  accepted: ${[...(spec.valued || []), ...(spec.boolean || [])].sort().join(' ')}`);
  /* THE OTHER MODES, WHEN THE SPEC DEPENDS ON THE FIRST TOKEN (board #9707). `accepted:` names only
     the flags of the mode that this argv selected. A tool whose mode flag must come first passes
     `modes`, so a refusal also says that the mode exists and where it goes. */
  if (modes) console.error(`  modes (the mode flag comes FIRST): ${modes}`);
  console.error('  nothing was read and nothing was written.');
  process.exit(2);
}

/**
 * THE SAME REFUSAL FOR A LOOSE FLAG GRAMMAR — one dash or two, `=` or a space, case-insensitive.
 *
 * `checkArgv` above cannot serve `tests/run-tests.mjs`: it refuses the joined `--flag=value` form
 * outright, and that form IS the harness's idiom (`--shard=1/6` is what CI's matrix passes, `--group=`
 * holds 96 call sites in this repo). So the harness read its flags by hand-rolled regex and nothing
 * refused a token no regex matched — row 2026-11-08-release-and-run-tests-never-call-the-argv-guard,
 * whose second half is `tests/run-tests.mjs --help` RUNNING THE FULL SUITE, 20 minutes of work for a
 * caller who asked what the flags are.
 *
 * Each entry is `{ names, value, valuePattern }`: every accepted spelling of one flag, whether it takes
 * a value, and for an optional value the shape that is one.
 *
 * ARITY IS NOT POLICED HERE, and that is deliberate rather than lax. The harness lets an ENV VAR supply
 * what a flag omits — `DEX_SHARD`, `DEX_GROUP`, `DEX_JOBS` — and `npm run test:shard` is literally
 * `node tests/run-tests.mjs --shard` with the value arriving from the environment. A guard that
 * demanded a value for every valued flag would refuse a documented invocation, which is a worse defect
 * than the one it fixes. This decides ONE question: is every token something the tool reads?
 *
 * A value is consumed only when it does NOT start with a dash, so `--group --json` leaves `--json` a
 * flag rather than swallowing it as a group name.
 *
 * @param {string[]} argv the tokens after the script path
 * @param {{names: string[], value?: 'none'|'required'|'optional', valuePattern?: RegExp}[]} flags
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkLooseArgv(argv, flags) {
  const canonical = flags.map((f) => '--' + f.names[0]);
  const find = (bare) => flags.find((f) => f.names.some((n) => n.toLowerCase() === bare.toLowerCase()));
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('-')) {
      return { ok: false, reason: `unexpected argument ${JSON.stringify(tok)} — this tool takes flags only` };
    }
    /* A BARE `-` NAMES STDIN, and it is answered here in the same words `checkArgv` uses rather than
       falling through to the prefix suggester, which answers "did you mean --jobs?" because every
       canonical flag starts with the two characters a lone dash shares with them. */
    if (tok === '-') {
      return { ok: false, reason: '`-` names stdin, and this tool reads none — pass a flag instead' };
    }
    const bare = tok.replace(/^--?/, '').split('=')[0];
    const f = find(bare);
    if (!f) {
      const near = nearestFlag('--' + bare.toLowerCase(), canonical);
      return { ok: false, reason: `unknown flag ${tok}${near ? ` — did you mean ${near}?` : ''}` };
    }
    const value = f.value || 'none';
    if (tok.includes('=')) {
      if (value === 'none') return { ok: false, reason: `${tok} — --${f.names[0]} takes no value` };
      continue;
    }
    if (value === 'none') continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('-')) continue; // an env var may carry it (see above)
    if (value === 'optional' && f.valuePattern && !f.valuePattern.test(next)) continue;
    i++; // consume the value, so it is never read as a token of its own
  }
  return { ok: true };
}

/**
 * THE POSITIONAL ARGUMENTS, with each valued flag's value left out.
 *
 * `argv.find((a) => !a.startsWith('--'))` is the tree's idiom for "my one positional", and it is
 * ORDER-DEPENDENT in a way the flags are not: `--every 60 <corpus>` hands it `60`, because a flag's
 * value is not a flag. The usage lines all document the positional FIRST, so the failure needs only a
 * caller who types the flags first — and nothing refuses it, since every token is legal.
 *
 * MEASURED 2026-10-21 over the tools that had both a dash-test picker and a valued flag:
 *   • `device-stability.mjs --every 60 <dir>` → `ENOENT … path: '60'`
 *   • `beat-correspondence.mjs --q 1/150 <dir>` → `ENOENT … path: '1/150'`
 *   • `oxydex-export-staleness.mjs --raw <other> <exports>` → `0 night(s) checked`, exit 0, where the
 *     documented order reads the same files and reports `1 skipped`. Same exit code, same disk, a
 *     population of zero: `CLAUDE.md` §4b's examined-nothing, reported as a clean run.
 *
 * Arity is already this module's property (`checkArgv` consumes a valued flag's value), so the skip
 * belongs here rather than in each tool, where it appeared as three different hand-rolled mitigations:
 * an `indexOf` on the token before (wrong for a repeated value), an index comparison against one flag,
 * and an equality test against one flag's value.
 *
 * A single-dash token `-x` is a FLAG here, as it is in `checkArgv`, so it never reaches a caller as
 * data. A BARE `-` is the exception: it names stdin, and it is a positional for a tool that declares
 * `stdin: true` (measured 2026-10-21: one of 50 adopters reads stdin, and #3818 refused it). `--flag=value` consumes nothing, because this
 * codebase reads a value as the next token and `checkArgv` refuses the joined form outright.
 */
export function positionalArgs(argv, { valued = [], stdin = false } = {}) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('-') || (stdin && tok === '-')) {
      out.push(tok);
      continue;
    }
    if (valued.includes(tok)) i++; // skip its value: it is the flag's, not the tool's data
  }
  return out;
}

/**
 * IS THIS MODULE THE PROGRAM? The house predicate was
 * `process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href`, and that spelling alone
 * held 88 sites across 86 files. Six more spellings held 47 sites across 45 more: `resolve()`d strings,
 * `join()`, `new URL(import.meta.url).pathname`, a realpath on BOTH sides, and two fallbacks that
 * compared a `basename`. Every one of them goes SILENT when a symlink leads to the tool — except the
 * realpath-on-both-sides form, which goes silent under `--preserve-symlinks-main` instead, and the
 * basename fallbacks, which answer "any program with my name" and let an import ACT. The tree decides
 * in one place now: 140 call sites across 135 files, measured 2026-10-21.
 *
 * MEASURED 2026-10-21 (Heron, board #685): `node <dir>/tools/hook-contract.mjs --probe-bytes` printed
 * NOTHING and exited 0 where `<dir>/tools` was a symlink to the real directory; the real path prints
 * `4194304`. Node resolves the ENTRY through the link, so `import.meta.url` is the real path while
 * `process.argv[1]` stays as written. The two disagree, the tool decides it was imported, runs no main
 * and exits 0 — an examined-nothing pass in the §4b family, and the direction of the error is what makes
 * it worth a guard: a tool invoked through `~/.local/bin` or `node_modules/.bin` reads as success.
 *
 * So compare BOTH forms and accept either:
 *   • as written — the common case, and the ONLY correct one under `--preserve-symlinks-main`, where
 *     node leaves `import.meta.url` on the link and realpath would disagree in the other direction;
 *   • realpath'd — the symlink case above.
 * An argv[1] that cannot be resolved (absent, a directory, a broken link) is not this module, so the
 * answer is `false` rather than a throw: the predicate decides a branch and must never be the crash.
 *
 * @param {string} moduleUrl the caller's own `import.meta.url`
 * @returns {boolean} true when node was launched on this module
 */
export function isCliEntry(moduleUrl) {
  return isEntryUrl(process.argv[1], moduleUrl);
}

/**
 * The same question with the entry passed in, for a caller that already holds one and for a test that
 * must ask about a path it did not launch. `doc-search.mjs` carried exactly this signature as
 * `isEntryPoint`, with its own selftests, and compared `resolve()`d strings — symlink-blind in the way
 * above. It delegates here now, so the repair is in one place and its selftests still ask the question
 * in their own words.
 *
 * @param {string|undefined} entry the launched path, normally `process.argv[1]`
 * @param {string} moduleUrl a module's own `import.meta.url`
 * @returns {boolean} true when node was launched on that module
 */
export function isEntryUrl(entry, moduleUrl) {
  if (!entry || !moduleUrl) return false;
  let asWritten;
  try {
    asWritten = pathToFileURL(entry).href;
  } catch {
    return false;
  }
  if (moduleUrl === asWritten) return true;
  try {
    return moduleUrl === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}
