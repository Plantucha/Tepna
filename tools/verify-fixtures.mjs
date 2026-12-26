#!/usr/bin/env node
/*
 * tools/verify-fixtures.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE ONLY TOOL ALLOWED TO WRITE `verifiedUnder` (FIXTURE-VERIFICATION-GATE-2026-07-14 §2).
 *
 * WHY IT EXISTS. `build.mjs` re-stamps a fixture's `manifestHash` whenever the bundle moves. That
 * re-stamp silently upgrades "this output CAME FROM code X" into "this output IS REPRODUCIBLE under
 * code Y" — an assertion nobody tested. On 2026-07-14 that fabricated claim shipped a pre-fix GlucoDex
 * DSP to real users: the leg that would have caught it (the real-recording equiv leg) SKIPS wherever
 * uploads/ is absent, GATE B is static and never re-runs the app, and every gate stayed green.
 *
 * So the reproducibility claim moves OUT of `manifestHash` and into `verifiedUnder`, which only a tool
 * that ACTUALLY RE-RAN THE APP may write. That tool is this one. `build.mjs` must never touch it
 * (gate-asserted: a source scan proves the string does not appear in build.mjs).
 *
 * WHAT IT VERIFIES. A fixture is VERIFIED iff `verifiedUnder === computeHash(its bundle)` —
 * computeHash being manifestHash's projection over the export's COMPUTE CLOSURE (manifest-gate.js §1),
 * so a render/CSS edit does NOT expire a verification and a DSP edit DOES.
 *
 * HOW IT VERIFIES — no per-leg plumbing, no re-implemented parsers:
 *   1. every corpus INPUT the ledger names must be present (else we cannot verify — ABORT, never stamp);
 *   2. run the REAL suite (`tests/run-tests.mjs`), which already re-runs every code-gated fixture
 *      through its own dynamic leg — a fact the `fixture-reproducibility` group itself gates
 *      ("every code-gated fixture has a dynamic leg that re-runs it");
 *   3. no equivalence leg of an owing fixture may be in the suite's list of SKIPPED legs. A file that
 *      is present and empty, or a golden that does not parse, makes the leg skip and the suite stays
 *      green, so step 1 and a green summary do not prove that the leg ran;
 *   4. a fully GREEN run ⇒ every leg reproduced its fixture under the current code ⇒ stamp.
 *      A single failure ⇒ stamp NOTHING and say which. Partial credit is how false claims are born.
 *
 *   node tools/verify-fixtures.mjs            # verify + stamp verifiedUnder
 *   node tools/verify-fixtures.mjs --jobs=3   # the same, with the suite in 3 shards (or --jobs=auto)
 *   node tools/verify-fixtures.mjs --check    # report UNVERIFIED fixtures, write nothing (CI-safe)
 *
 * THERE IS NO PER-NODE MODE. Verification runs the whole suite because that is what re-runs the
 * fixtures; selecting one node would report a green over fixtures nobody re-ran. Any other token is
 * refused before anything runs (`argv-guard.mjs`).
 *
 * WHERE IT LOOKS. The corpus is 435 gitignored recordings; a worktree gets the tracked fifth and none
 * of them, so this searches $DEX_UPLOADS → the PRIMARY checkout's uploads/ → this checkout's, and
 * prints the search on refusal. docs/CORPUS-LOCATIONS.md lists the four places the data actually is.
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 *
 * THE JUDGE READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §6). The run reads the ledger and the
 * bundles of the tree it resolves, and after a green suite it stamps the ledger there. A run launched
 * from another worktree stamped this checkout and reported the fixtures of that one as current. Both
 * modes now refuse with exit 2.
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The
 * judge refusal stands before the one write to the ledger, so the stamp lands in the checkout of the
 * run. The other writes sit in the selftest, in a `mkdtemp` directory. */
import fs from 'node:fs';
import { corpusSearch, formatCorpusSearch } from './regen-goldens-core.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { exitFor } from './verdict-exit.mjs';
import { judgeRootOrDie } from './write-root.mjs';

/* REFUSE AN UNREAD TOKEN BEFORE THE EIGHT-MINUTE RUN, not after it. The whole argv surface below is
   three `process.argv.includes` lookups, so a token nobody looks up was indistinguishable from an
   absent one — and the default for this tool is the STAMP path: a mistyped flag did not fail, it ran
   the full 746-group suite and wrote `verifiedUnder`. Measured 2026-10-12: the re-bundle skill itself
   published `--node <node>`, a flag that has never existed here, so the one documented way to verify a
   single node's fixtures silently verified all of them (residue
   `2026-10-12-verify-fixtures-swallows-the-node-flag-its-own-skill-tells-you-to-pass`).
   Placed above every other statement because the guard's value is what it refuses to START; a refusal
   printed after the corpus line and the suite banner costs the caller the same eight minutes.
   `--help` is deliberately NOT in the accepted set: declaring a flag this tool does not implement would
   run a full verification for someone asking what the flags are, and the refusal already prints them. */
/* `process.argv` BELONGS TO WHOEVER IS RUNNING. At module scope this refusal reads the IMPORTER's
   arguments, so an import of anything in this file judged flags it never passed (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). The guard runs for the CLI only. */
const IS_CLI = isCliEntry(import.meta.url);
/* `--jobs=N|auto` goes to the suite as given. The shards partition the groups, so the run stays the full suite.
   With no flag the suite gets no `--jobs`. The guard reads a value as the next token, so the joined form is
   split for it, and a value that the suite would not read is refused here, before the run. */
const ARGV = process.argv.slice(2).flatMap((a) => (a.startsWith('--jobs=') ? ['--jobs', a.slice('--jobs='.length)] : [a]));
const JOBS = ARGV.includes('--jobs') ? ARGV[ARGV.indexOf('--jobs') + 1] : null;
if (IS_CLI) {
  refuseUnknownArgvOrExit(ARGV, { boolean: ['--check', '--json', '--selftest'], valued: ['--jobs'] }, { tool: 'tools/verify-fixtures.mjs' });
  if (JOBS !== null && !/^([1-9]\d*|auto)$/.test(JOBS)) {
    console.error(`✗ tools/verify-fixtures.mjs: --jobs=${JOBS} — want a shard count of 1 or more, or auto`);
    console.error('  nothing was read and nothing was written.');
    process.exit(2);
  }
}

let REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ManifestGate = createRequire(import.meta.url)(path.join(REPO, 'manifest-gate.js'));
const CHECK = process.argv.includes('--check');
const SUITE_MAX_BUFFER = 64 * 1024 * 1024;
const JSON_OUT = process.argv.includes('--json');
/* ── tepna.verdict/1 (VERDICT-CONTRACT §1; wave-2 adopter) ───────────────────────────────────────
   `--json` prints ONE object on stdout and moves every human line to stderr. The decision this tool
   makes is whether every corpus-backed fixture is verified under the current compute closure:
   PASS = all verifiedUnder ≡ computeHash (in --check) or all stamped after a green run; FAIL names the
   UNVERIFIED fixtures, or "the suite is RED"; NOT_RUN when the corpus is absent (a verification you did
   not run is the false claim this gate abolishes — it is not a pass). Population = the corpus-backed
   fixtures owing a stamp, as an equality. */
const Verdict = createRequire(import.meta.url)(path.join(REPO, 'verdict.js'));
function emitVerdict({ status, owing, unverified, stamped, reason }) {
  let commit = null;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  } catch {
    /* no git */
  }
  const n = (owing || []).length;
  const unread = status === 'NOT_RUN' || status === 'UNKNOWN'; // no fixture was examined on either arm
  const v = Verdict.make({
    gate: 'verify-fixtures',
    status,
    population: { checked: unread ? 0 : n, eligible: n, excluded: unread ? n : 0 },
    criterion: { name: 'every-corpus-backed-fixture-verified-under-the-current-compute-closure', threshold: 0, unit: 'unverified fixtures', direction: 'eq' },
    result: unread || status === 'NOT_APPLICABLE' ? null : { owing: n, unverified: (unverified || []).slice(), stamped: stamped == null ? null : stamped, mode: CHECK ? 'check' : 'stamp' },
    evidence: ['tools/verify-fixtures.mjs', 'provenance/*.json'].concat(CHECK ? [] : ['tests/run-tests.mjs']),
    reason: reason === undefined ? null : reason,
    producedBy: commit ? { tool: 'tools/verify-fixtures.mjs', commit } : { tool: 'tools/verify-fixtures.mjs', commit: null, commitReason: 'git rev-parse unavailable' }
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`verify-fixtures produced an invalid verdict: ${check.errors.join('; ')}`);
  process.stdout.write(JSON.stringify(v, null, 1) + '\n');
}
// under --json the human report goes to stderr so stdout is one parseable document
const out = (line) => (JSON_OUT ? console.error(line) : console.log(line));
// P3 — fixtures live as per-app provenance/<App>.json fragments; verify-fixtures reads them directly
// (keeping the fragment objects as write targets) and only rewrites the fragment(s) it stamps.
const PROV_DIR = path.join(REPO, 'provenance');
// ONE resolver, shared with the regen family so the two halves of the fixture workflow cannot look
// in different places again (REGEN-CORPUS-PATH-FOLLOWUPS §3.1). It SEARCHES rather than assuming —
// the worktree CLAUDE.md §👥.1 mandates holds only the tracked fifth of `uploads/`, so the corpus this
// tool needs lives in the primary checkout (FIXTURE-CORPUS-REACHABILITY §1). Every candidate and its
// verdict is kept so a refusal can SHOW the search instead of asserting an absence.
const SEARCH = corpusSearch(REPO);
const UPLOADS = SEARCH.dir;

const C = { red: '\x1b[31m', green: '\x1b[32m', dim: '\x1b[2m', yellow: '\x1b[33m', reset: '\x1b[0m' };
const paint = (s, c) => (process.stdout.isTTY ? c + s + C.reset : s);

/* ── which fixtures owe a `verifiedUnder` ───────────────────────────────────────────────────
   A fixture whose inputs are ALL git-tracked is re-run from committed bytes on every CI push, so it
   cannot go stale unnoticed — exempt. Everything else (a gitignored recording, or a fixture generated
   from code with no input file) is only ever re-run where the corpus lives, so its claim needs a
   recorded verification. Fail CLOSED: anything we cannot prove is CI-re-runnable owes a stamp. */
function trackedUploads() {
  try {
    return new Set(
      execFileSync('git', ['ls-files', 'uploads'], { cwd: REPO, encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .map((p) => p.replace(/^uploads\//, ''))
    );
  } catch {
    return null; // no git (tarball) — cannot classify; treat every fixture as owing a stamp
  }
}

function needsVerification(rec, tracked) {
  if (!rec || rec.historical || !rec.manifestHash) return false; // not a code claim
  const ins = rec.inputs || [];
  if (!tracked) return true;
  return !(ins.length > 0 && ins.every((f) => tracked.has(f)));
}

/* The §3.1 assertion label this tool matches on. It is asserted EQUAL to dex-tests.js's own label by
   the `fixture-verification` gate: a rename there would otherwise silently widen this exemption (or,
   worse, quietly re-close the deadlock) with nobody seeing why. */
const S31_LABEL = '§3.1 · every corpus-backed fixture carries a verifiedUnder';

/* The exemption as a PURE function of (failing lines, first-generation set) — extracted so the
   decision can be driven by `--selftest` over adversarial inputs instead of only by a >10-min corpus
   lap that reaches it once. Returns true ONLY when every failing assertion is §3.1 and every fixture
   it names is one this run would be minting a first stamp for. */
/* ⚠️ AN OVERFLOWED CAPTURE IS NOT A RED SUITE, AND EQUATING THEM WAS THE DEFECT.
   `execFileSync` throws `ENOBUFS` when the child's stdout passes `maxBuffer`. The catch below then
   read a TRUNCATED `e.stdout`, found no `✕` lines in it, and announced "the suite is RED" — over a
   suite that had just passed 11300 assertions. Measured 2026-10-06: the suite wrote 1,049,551 bytes
   against Node's 1,048,576-byte default, so it refused on being 975 bytes too talkative, and nothing
   in the message said so.
   The two cases must never share a sentence: a red suite is a FAIL about the code, while an
   overflowed capture is an UNKNOWN about this tool's own plumbing — the verdict was never read. */
export function suiteFailureKind(err) {
  if (!err) return 'red';
  const code = err.code;
  const msg = String(err.message || '');
  if (code === 'ENOBUFS' || /maxBuffer|ENOBUFS/i.test(msg)) return 'buffer';
  /* The suite exits 1 for a failing assertion, and for nothing else it decides. A signal, or any other
     status, is a run that ended without a verdict: its `✕` lines are the part that got out before it died. */
  if (err.signal || err.status !== 1) return 'unfinished';
  return 'red';
}

/** PURE. How a run that gave no verdict ended, in words. */
export function suiteEndText(err) {
  if (err && err.signal) return `signal ${err.signal}`;
  if (err && Number.isInteger(err.status)) return `exit ${err.status}`;
  return `no exit status (${String((err && (err.code || err.message)) || 'unknown').slice(0, 80)})`;
}

/* The refusal an overflowed capture gets. It names the BUFFER, the size, and the fact that the
   suite's verdict is unknown — never "RED". */
export function captureOverflowMessage(bytes, cap) {
  return (
    '✕ THE CAPTURE BUFFER OVERFLOWED — this is NOT a red suite. The suite\'s own verdict was never ' +
    'read, so it is UNKNOWN: it may have passed. Captured ' + (bytes == null ? 'an unknown number of' : bytes) +
    ' byte(s) against a ' + cap + '-byte maxBuffer. Nothing was stamped. Raise maxBuffer in ' +
    'tools/verify-fixtures.mjs; do not go looking for a failing assertion.'
  );
}

/** PURE. What the suite's own summary line says it ran. An exit code of 0 says the child ended, never
   that it examined a fixture: a child that printed nothing exits 0 too, and this tool would stamp
   every owing fixture on it. → `{ ok, assertions, groups, reason }`; `ok` needs a whole, unfiltered run. */
export function suiteSummary(stdout) {
  const no = (reason) => ({ ok: false, assertions: null, failing: null, groups: null, skipped: null, reason });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the suite colours its summary on a terminal
  const lines = String(stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => l.startsWith('Tepna test suite  '));
  if (lines.length !== 1) return no(`the suite printed ${lines.length} summary lines, and a whole run prints 1`);
  const m = lines[0].match(/^Tepna test suite {2}(?:✓ all (\d+) assertions passed|✕ (\d+) failing {2}· {2}(\d+) passing).*\((\d+) groups\)(.*)$/);
  if (!m) return no('the suite summary line does not read as a count of assertions');
  if (/FILTERED|SCOPED/.test(m[5])) return no('the suite ran a part of its groups, so it did not re-run every fixture');
  const assertions = Number(m[1] ?? m[3]);
  if (!(assertions > 0)) return no('the suite passed 0 assertions');
  const sk = lines[0].match(/ (\d+) skipped\b/);
  return { ok: true, assertions, failing: m[2] === undefined ? 0 : Number(m[2]), groups: Number(m[4]), skipped: sk ? Number(sk[1]) : 0, reason: null };
}

/** PURE. Why the suite's skipped legs stop a stamp, or null when they do not. A skip that belongs to a
   fixture outside `owing`, or to no fixture, stops nothing: the corpus of a different app may be absent.
   Three things stop it:
     · the summary counts skips that the output does not list, so nobody can name them;
     · an equivalence leg skipped and names no fixture;
     · the skipped leg is the leg of an owing fixture. */
export function skippedLegRefusal(stdout, skipped, owing) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the suite colours its marks on a terminal
  const lines = String(stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => l.startsWith('  ⊘ '));
  if (lines.length !== skipped) return `the suite counted ${skipped} skipped leg(s) and listed ${lines.length}, so the skipped fixtures cannot be named`;
  const hit = [];
  for (const l of lines) {
    const m = l.match(/\[fixture ([^\]]+)\]/);
    if (m ? m[1] === 'unnamed' : l.includes('compute() ≡ committed export')) return `an equivalence leg skipped and named no fixture: ${l.trim().slice(0, 160)}`;
    if (m && owing.includes(m[1])) hit.push(m[1]);
  }
  if (!hit.length) return null;
  return `${hit.length} owing fixture(s) were not re-run, because the leg skipped (an input or the golden is empty or does not parse): ${hit.join(', ')}`;
}

/* `failing` is the count in the suite's own summary. §3.1 is ONE assertion, so the exemption holds only
   when the suite counted one failure. The `✕` lines alone cannot say that: a failure worded without the
   mark is in the count and not in the lines. */
export function bootstrapExempt(failLines, firstStamp, failing) {
  const only31 = failing === 1 && failLines.length > 0 && failLines.every((l) => l.includes(S31_LABEL));
  const named = [];
  for (const l of failLines) {
    const m = l.match(/got \[([^\]]*)\]/);
    if (m) for (const q of m[1].split(',')) { const n = q.trim().replace(/^["']|["']$/g, ''); if (n) named.push(n); }
  }
  const allFirst = named.length > 0 && named.every((n) => firstStamp.includes(n));
  /* DEDUPE. The §3.1 assertion appears TWICE in the suite's stdout — once in its group's body and
     once in the `▸ FAILURES` summary — and both lines carry `got [...]`, so every name is parsed
     twice. The decision is indifferent (a subset test does not care about duplicates), but the
     operator-facing line is not: the first real run of this exemption printed "named exactly 2
     first-generation fixture(s)" and listed ONE fixture twice. That line exists so an exemption can
     be AUDITED, and a false count in it is exactly the unchecked claim this tool exists to prevent. */
  return { exempt: only31 && allFirst, named: [...new Set(named)] };
}

/* A BUNDLE BEHIND ITS LEDGER IS NOT A STALE FIXTURE (Tern #27782 §4). A regeneration PR carries the
   bundles of the commit it built, so a source PR that merges after it leaves a new ledger beside an old
   bundle. The remedy is then a build, not a run over the corpus. `pairs` holds one row for each app. */
export function bundlesBehind(pairs) {
  return pairs.filter((p) => p.ledger && p.live && p.ledger !== p.live).map((p) => p.bundle);
}
export function behindHint(behind) {
  if (!behind.length) return '';
  return `\n  ${behind.length} bundle(s) do not match the code identity in their ledger: ${behind.join(', ')}.\n  Build first, then check again:\n    node tools/build.mjs --all`;
}

/* SELFTEST — runs under `npm run check` via tools/selftest-all.mjs, so the refusal is exercised on
   every gate rather than on the rare day someone adds a fixture. Placed before any corpus work so it
   needs neither the corpus nor the ledger. */
if (process.argv.includes('--selftest') && isCliEntry(import.meta.url)) {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  const L = (names) => `  ✕ ${S31_LABEL} (a claim nothing in CI can re-run must record what DID)  — got [${names.map((n) => '"' + n + '"').join(',')}] · want []`;
  const OTHER = '  ✕ [GlucoDex equiv] compute() ≡ committed export  — 3 fields differ';
  const NEW = ['integrator_apnea_null_twins.node-export.json'];
  const cases = [
    ['§3.1 alone, naming a first-generation fixture → the real bootstrap', [L(NEW)], NEW, true],
    ['a SECOND failing assertion beside §3.1', [L(NEW), OTHER], NEW, false],
    ['§3.1 naming a fixture that ALREADY carried a stamp', [L(['glucodex_clean_golden.node-export.json'])], NEW, false],
    ['§3.1 naming one new AND one already-stamped', [L([NEW[0], 'oxydex_1056.node-export.json'])], NEW, false],
    ['a moved fixture and no §3.1 at all', [OTHER], NEW, false],
    ['an EMPTY failure set must not stamp', [], NEW, false],
    /* The real suite emits §3.1 TWICE (group body + FAILURES summary). Every case above uses ONE
       occurrence, so none of them could have caught the duplicate-count bug this case pins. */
    ['§3.1 emitted twice, as the real suite does → still ONE fixture', [L(NEW), '  ✕ [Fixture verification] ' + L(NEW).trim()], NEW, true]
  ];
  let bad = 0;
  /* ⚠️ `ran`, not `cases.length`. The summary reported the TABLE's size, so the three assertions
     below the loop were never counted and adding one more kept printing the old number — the same
     under-report a hardcoded count gives (residue 2026-10-05-browser-lane-selftest-count-is-hardcoded).
     A selftest that miscounts itself is the first thing that should not. */
  let ran = 0;
  for (const [name, lines, fs2, want] of cases) {
    ran++;
    const r = bootstrapExempt(lines, fs2, new Set(lines.map((l) => l.replace('[Fixture verification] ', '').replace(/✕\s+✕/, '✕').trim())).size);
    const got = r.exempt;
    if (got !== want) bad++;
    console.log(`  ${got === want ? '✓' : '✗'} ${String(got).padEnd(5)} (want ${String(want).padEnd(5)})  ${name}`);
  }
  /* The COUNT and the LIST are the audit trail, so assert them, not just the verdict: a case that
     duplicates the assertion but checks only `exempt` passes on the buggy code. */
  const dup = bootstrapExempt([L(NEW), '  ✕ [Fixture verification] ' + L(NEW).trim()], NEW, 1);
  const dupOk = dup.named.length === 1 && dup.named[0] === NEW[0];
  ran++;
  if (!dupOk) bad++;
  console.log(`  ${dupOk ? '✓' : '✗'} the Excused list names it ONCE and the count reads ${dup.named.length} (want 1)`);
  /* ⚠️ A REAL OVERFLOW, not a hand-made error object. The whole defect was that an ENOBUFS looked
     like a red suite, so the case has to PRODUCE one: a child that writes past a deliberately tiny
     maxBuffer, through the same `execFileSync` shape the tool uses (stdout piped, stderr inherited).
     A fabricated `{ code: 'ENOBUFS' }` would pass against code that never classified anything. */
  const TINY = 1024;
  let overflowErr = null;
  try {
    execFileSync(process.execPath, ['-e', 'process.stdout.write("x".repeat(4096))'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: TINY
    });
  } catch (e2) {
    overflowErr = e2;
  }
  const kind = overflowErr && suiteFailureKind(overflowErr);
  const okKind = kind === 'buffer';
  ran++;
  if (!okKind) bad++;
  console.log(`  ${okKind ? '✓' : '✗'} a REAL over-buffer stdout classifies as 'buffer' (got ${kind})`);

  /* And the refusal must NAME THE BUFFER and must NOT say the suite is red — the sentence is the
     fix, not just the branch. */
  const msg = captureOverflowMessage(overflowErr && overflowErr.stdout ? overflowErr.stdout.length : null, TINY);
  const namesBuffer = /CAPTURE BUFFER OVERFLOWED/.test(msg) && /maxBuffer/.test(msg) && msg.includes(String(TINY));
  const callsItRed = /the suite is RED/i.test(msg);
  const saysUnknown = /UNKNOWN/.test(msg);
  ran++;
  if (!namesBuffer || callsItRed || !saysUnknown) bad++;
  console.log(
    `  ${namesBuffer && !callsItRed && saysUnknown ? '✓' : '✗'} the refusal names the BUFFER (and the size), says the verdict is UNKNOWN, and never says the suite is RED`
  );

  /* The mirror: an ordinary non-zero exit must still classify as a red suite, or the fix would
     silence real failures — the opposite error, and the worse one. */
  let plainErr = null;
  try {
    execFileSync(process.execPath, ['-e', 'process.stdout.write("  \u2715 [x] boom"); process.exit(1)'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 1024 * 1024
    });
  } catch (e3) {
    plainErr = e3;
  }
  const plainKind = plainErr && suiteFailureKind(plainErr);
  const okPlain = plainKind === 'red';
  ran++;
  if (!okPlain) bad++;
  console.log(`  ${okPlain ? '✓' : '✗'} CONTROL · an ordinary failing run still classifies as 'red' (got ${plainKind})`);

  for (const [js, want] of [
    ['process.exit(3)', 'exit 3'],
    ["process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000)", 'signal SIGTERM']
  ]) {
    let e4 = null;
    try {
      execFileSync(process.execPath, ['-e', js], { stdio: ['ignore', 'pipe', 'inherit'] });
    } catch (e5) {
      e4 = e5;
    }
    const k = e4 && suiteFailureKind(e4);
    ran++;
    if (k !== 'unfinished' || suiteEndText(e4) !== want) bad++;
    console.log(`  ${k === 'unfinished' && suiteEndText(e4) === want ? '✓' : '✗'} a suite that ends by ${want} gave no verdict (got ${k}, ${suiteEndText(e4)})`);
  }

  /* THE SUMMARY LINE. Exit 0 is not the verification; a child that printed nothing exits 0 too. */
  const leg = (cond, what) => {
    ran++;
    if (!cond) bad++;
    console.log(`  ${cond ? '✓' : '✗'} ${what}`);
  };
  const whole = 'Tepna test suite  ✓ all 21000 assertions passed  ·  12 skipped  (1582 groups)';
  leg(suiteSummary(whole).ok && suiteSummary(whole).assertions === 21000 && suiteSummary(whole).groups === 1582, 'CONTROL · a whole green summary reads, with its counts');
  leg(suiteSummary(`\x1b[36mTepna test suite\x1b[0m  \x1b[32m✓ all 5 assertions passed\x1b[0m\x1b[2m  (2 groups)\x1b[0m`).ok, 'a coloured summary reads the same');
  const redSum = suiteSummary('Tepna test suite  ✕ 2 failing  ·  20998 passing  (1582 groups)');
  leg(redSum.ok && redSum.failing === 2 && redSum.assertions === 20998 && redSum.groups === 1582, 'a red summary is still a run, and it carries its failing count');
  leg(suiteSummary(whole).failing === 0, 'a green summary counts 0 failing');
  leg(bootstrapExempt([L(NEW)], NEW, 2).exempt === false, 'two counted failures with one ✕ line is not the bootstrap');
  leg(bootstrapExempt([L(NEW)], NEW, null).exempt === false, 'an unread failing count is not the bootstrap');
  /* A BUNDLE BEHIND ITS LEDGER asks for a build, and an unread hash accuses nobody. */
  const behind = bundlesBehind([
    { bundle: 'Old.html', ledger: 'aaa', live: 'bbb' },
    { bundle: 'Same.html', ledger: 'aaa', live: 'aaa' },
    { bundle: 'Unread.html', ledger: 'aaa', live: null },
    { bundle: 'Unlisted.html', ledger: undefined, live: 'bbb' }
  ]);
  leg(behind.join() === 'Old.html', `only the bundle that differs from its ledger is behind (${behind.join()})`);
  leg(/^\n  1 bundle\(s\).*Old\.html/.test(behindHint(behind)) && /build\.mjs --all/.test(behindHint(behind)), 'the hint names the bundle and the build command');
  leg(behindHint([]) === '', 'CONTROL · no bundle behind gives no hint');
  for (const [text, why] of [
    ['', 'a silent child'],
    ['Tepna test suite  ✓ all 0 assertions passed  (0 groups)', 'a suite that passed 0 assertions'],
    [`${whole}  [FILTERED — not the full gate]`, 'a filtered run'],
    [`${whole}  [SCOPED — not the full gate]`, 'a scoped run'],
    [`${whole}\n${whole}`, 'two summary lines'],
    ['Tepna test suite  done', 'a line that holds no count']
  ])
    leg(suiteSummary(text).ok === false && !!suiteSummary(text).reason, `${why} is not a verification`);

  /* THE SKIPPED LEGS. A green summary counts them, and only their names say if an owing fixture ran. */
  leg(suiteSummary(whole).skipped === 12 && suiteSummary('Tepna test suite  ✓ all 5 assertions passed  (2 groups)').skipped === 0, 'the summary carries its skipped count, and no count reads 0');
  const eqSkip = (fx) => `  ⊘ X compute() ≡ committed export  — committed input absent${fx ? ` [fixture ${fx}]` : ''}`;
  const other = '  ⊘ a leg of the browser lane  — Node-lane only';
  leg(skippedLegRefusal(`${other}\n${eqSkip('z.json')}`, 2, ['f.json']) === null, 'CONTROL · a skipped leg of a fixture that owes nothing stops nothing');
  leg(/f\.json/.test(skippedLegRefusal(`${other}\n${eqSkip('f.json')}`, 2, ['f.json']) || ''), 'the skipped leg of an owing fixture refuses and names it');
  leg(/f\.json/.test(skippedLegRefusal(`\x1b[33m  ⊘\x1b[0m X  — absent [fixture f.json]`, 1, ['f.json']) || ''), 'a coloured skip line reads the same');
  leg(!!skippedLegRefusal(eqSkip(''), 1, ['f.json']) && !!skippedLegRefusal(eqSkip('unnamed'), 1, ['f.json']), 'an equivalence leg that skips and names no fixture refuses');
  leg(!!skippedLegRefusal(other, 12, ['f.json']), 'skips that are counted and not listed refuse');

  /* THE CALL SITE. The legs above pin the reader; only a run of the program pins that it is asked.
     A copy of the tool runs over a one-fixture ledger in a temporary tree, with a stand-in suite. */
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-fixtures-'));
  try {
    for (const d of ['tools', 'tests', 'provenance', 'uploads']) fs.mkdirSync(path.join(tree, d));
    // the judge reading asks git for the checkout, so the stand-in tree is one
    execFileSync('git', ['init', '-q', tree]);
    for (const f of ['tools/verify-fixtures.mjs', 'tools/git-env.mjs', 'tools/regen-goldens-core.mjs', 'tools/write-root.mjs', 'tools/run-progress.mjs', 'tools/argv-guard.mjs', 'tools/verdict-exit.mjs', 'verdict.js', 'manifest-gate.js', 'MotionDex.html'])
      fs.copyFileSync(path.join(REPO, f), path.join(tree, f));
    const frag = path.join(tree, 'provenance', 'A.json');
    const runWith = (suite, fixtures, flags = []) => {
      fs.writeFileSync(path.join(tree, 'provenance', 'index.json'), JSON.stringify({ apps: ['A'] }));
      fs.writeFileSync(frag, JSON.stringify({ fixtures }));
      fs.writeFileSync(path.join(tree, 'tests', 'run-tests.mjs'), suite);
      const r = spawnSync(process.execPath, [path.join(tree, 'tools', 'verify-fixtures.mjs'), '--json', ...flags], { cwd: tree, encoding: 'utf8', env: { ...process.env, DEX_UPLOADS: path.join(tree, 'uploads') } });
      const at = r.stdout.indexOf('{\n "schema"');
      return { code: r.status, verdict: at < 0 ? null : JSON.parse(r.stdout.slice(at)).status, stamped: /verifiedUnder/.test(fs.readFileSync(frag, 'utf8')), err: r.stderr };
    };
    const one = { 'f.json': { bundle: 'MotionDex.html', manifestHash: 'x', inputs: [] } };
    const green = (skips) => `console.log(${JSON.stringify([...skips, `Tepna test suite  ✓ all 21000 assertions passed${skips.length ? `  ·  ${skips.length} skipped` : ''}  (1582 groups)`].join('\n'))})`;
    const good = runWith(green([other, eqSkip('z.json')]), one);
    leg(good.code === 0 && good.verdict === 'PASS' && good.stamped, `CONTROL · a whole green suite stamps (exit ${good.code}, ${good.verdict}) ${good.code === 0 ? '' : good.err.slice(0, 300)}`);
    const quietSuite = green([other, eqSkip('z.json')]).replace('console.log(', "((s) => console.log(process.argv.includes('--verbose') ? s : s.split('\\n').pop()))(");
    const named = runWith(quietSuite, one);
    leg(named.code === 0 && named.stamped, `a suite that names its skips only with --verbose, as under CI, still names them (exit ${named.code}, ${named.verdict})`);
    /* the stand-in suite is green only for the exact arguments, so a lost or added flag stamps nothing */
    const wants = (args) => `if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(JSON.stringify(args))}) process.exit(3); ${green([other])}`;
    for (const [why, flags, args] of [
      ['no --jobs: the suite gets no --jobs', [], ['--verbose']],
      ['--jobs=3 goes to the suite', ['--jobs=3'], ['--verbose', '--jobs=3']],
      ['--jobs auto, as two tokens, goes to the suite', ['--jobs', 'auto'], ['--verbose', '--jobs=auto']]
    ]) {
      const r = runWith(wants(args), one, flags);
      leg(r.code === 0 && r.stamped, `${why} (exit ${r.code}, ${r.verdict})`);
    }
    for (const flags of [['--jobs=0'], ['--jobs='], ['--jobs=two'], ['--jobs'], ['--job=3']]) {
      const r = runWith(green([other]), one, flags);
      leg(r.code === 2 && r.verdict === null && !r.stamped && /nothing was read/.test(r.err), `${flags[0]} is refused before the run (exit ${r.code})`);
    }
    const skippedLeg = runWith(green([other, eqSkip('f.json')]), one);
    leg(skippedLeg.code === 2 && skippedLeg.verdict === 'UNKNOWN' && !skippedLeg.stamped, `a green suite that skipped the leg of the owing fixture stamps nothing (exit ${skippedLeg.code}, ${skippedLeg.verdict})`);
    const unlisted = runWith(`console.log(${JSON.stringify(whole)})`, one);
    leg(unlisted.code === 2 && unlisted.verdict === 'UNKNOWN' && !unlisted.stamped, `a green suite that counts 12 skips and lists none stamps nothing (exit ${unlisted.code}, ${unlisted.verdict})`);
    const silent = runWith('', one);
    leg(silent.code === 2 && silent.verdict === 'UNKNOWN' && !silent.stamped, `a silent suite that exits 0 stamps nothing and exits 2 (exit ${silent.code}, ${silent.verdict})`);
    const s31 = L(['f.json']);
    const red = (n) => `Tepna test suite  ✕ ${n} failing  ·  20999 passing  (1582 groups)`;
    const say = (lines, end) => `console.log(${JSON.stringify(lines.join('\n'))}); ${end}`;
    const boot = runWith(say([s31, red(1)], 'process.exitCode = 1'), one);
    leg(boot.code === 0 && boot.verdict === 'PASS' && boot.stamped, `CONTROL · a whole run that fails only §3.1 stamps its first generation (exit ${boot.code}, ${boot.verdict})`);
    for (const [why, suite, code, verdict] of [
      ['a suite that exits 3 after a §3.1 line', say([s31, red(1)], 'process.exitCode = 3'), 2, 'UNKNOWN'],
      ['a suite killed after a §3.1 line', say([s31, red(1)], "process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000)"), 2, 'UNKNOWN'],
      ['a suite that exits 1 and printed no summary', say([s31], 'process.exitCode = 1'), 2, 'UNKNOWN'],
      ['a second failure worded without the mark', say([s31, 'a second failure', red(2)], 'process.exitCode = 1'), 1, 'FAIL'],
      ['a suite that exits 0 and counts a failure', say([red(1)], ''), 2, 'UNKNOWN']
    ]) {
      const r = runWith(suite, one);
      leg(r.code === code && r.verdict === verdict && !r.stamped, `${why} stamps nothing (exit ${r.code}, ${r.verdict}; want ${code}, ${verdict})`);
    }
    const flood = runWith('process.stdout.write("x".repeat(65 * 1024 * 1024))', one);
    leg(flood.code === 2 && flood.verdict === 'UNKNOWN' && !flood.stamped, `a suite that overflows the buffer publishes UNKNOWN, not a ReferenceError (exit ${flood.code}, ${flood.verdict})`);
    const none = runWith(`console.log(${JSON.stringify(whole)})`, {});
    leg(none.code === 0 && none.verdict === 'NOT_APPLICABLE' && !/every corpus-backed fixture is verified/.test(none.err), `0 owing fixtures is NOT_APPLICABLE, never "every fixture is verified" (exit ${none.code}, ${none.verdict})`);
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }

  console.log(bad ? `selftest: ${ran - bad} ok, ${bad} failed` : `selftest: ${ran} ok, 0 failed`);
  process.exit(bad ? 1 : 0);
}


/* ── THE PROGRAM, HELD BEHIND THE ENTRY GUARD ───────────────────────────────────────────────
   Everything above is a declaration, an export or the `--selftest` block, which names the entry
   itself. Everything below RUNS: it reads every provenance fragment, re-runs the full suite
   against the real corpus, and writes `provenance/<App>.json`. At module scope that is what a
   bare `import` of this file does — and `IS_CLI` guarded only the argv refusal, so an importer
   paid a >10-minute corpus lap and could have its ledger stamped by a tool it only meant to read
   a helper from. Measured by `tools/importer-flag-probe.mjs`, which binned this tool
   UNDECIDED-timeout: the probe imports each tool and requires silence, and this one never
   returned. No importer exists today, which is why the hazard was latent rather than a defect
   anybody had been bitten by; `release.mjs` and `selftest-all.mjs` both SPAWN it as a CLI. */
async function main() {
  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  REPO = judgeRootOrDie(import.meta.url);

  const _apps = JSON.parse(fs.readFileSync(path.join(PROV_DIR, 'index.json'), 'utf8')).apps;
  const _frags = {}; // app -> fragment object (the write target)
  const _fixtureApp = {}; // fixture name -> owning app (for targeted write-back)
  const fixtures = {}; // fixture name -> record (a live reference into _frags[app].fixtures)
  for (const app of _apps) {
    const fr = JSON.parse(fs.readFileSync(path.join(PROV_DIR, app + '.json'), 'utf8'));
    _frags[app] = fr;
    for (const name of Object.keys(fr.fixtures || {})) {
      fixtures[name] = fr.fixtures[name];
      _fixtureApp[name] = app;
    }
  }
  const tracked = trackedUploads();
  const owing = Object.keys(fixtures).filter((k) => k[0] !== '_' && needsVerification(fixtures[k], tracked));

  /* ── computeHash per bundle (the code identity a verification is pinned to) ── */
  const computeHashes = {};
  for (const k of owing) {
    const b = fixtures[k].bundle;
    if (b && !(b in computeHashes)) {
      const p = path.join(REPO, b);
      computeHashes[b] = fs.existsSync(p) ? await ManifestGate.computeHashFromText(fs.readFileSync(p, 'utf8')) : null;
    }
  }

  /* ── FIRST-GENERATION SET (the bootstrap exemption's ONLY input) ──────────────────────────────
     A brand-new code-gated fixture is unstamped by definition, and dex-tests' §3.1 fails closed on
     exactly that. But this tool refuses to stamp anything while the suite is red — so the stamp needs
     a green suite and the suite needs the stamp. Measured 2026-09-02 standing up the apnea-null twins
     (DEEP-AUDIT-VI-FOLLOWUPS §4.3): 8995 assertions, ONE failing, and it named the very fixture the
     run existed to stamp. No new `inputs: []` fixture had been added since §3.1 landed 2026-07-14, so
     the path had never been walked. Same class as the gap `newRecord` closed for the ledger RECORD.

     WHY NOT A `--bootstrap <fixture>` FLAG (considered and rejected): a flag is an OPERATOR CLAIM —
     it asserts "this one is new, trust me" — and the failure mode of this whole tool is exactly a
     claim nobody checked. The run already holds the evidence: which fixtures owe a stamp and have
     none is derivable here, before the suite runs. So the exemption is DERIVED, never asserted, and
     it cannot be pointed at a fixture that already had a stamp. */
  const firstStamp = owing.filter((k) => !fixtures[k].verifiedUnder);

  const stale = owing.filter((k) => {
    const ch = computeHashes[fixtures[k].bundle];
    return !ch || fixtures[k].verifiedUnder !== ch;
  });

  /* An empty set has nothing to verify. "Every fixture is verified" over 0 fixtures is a sentence about
     nothing, so both modes say so, and the stamp mode does not run the suite for it. */
  if (!owing.length) {
    const reason = 'no fixture on the ledger owes a verifiedUnder, so nothing was checked';
    out(paint(`▸ ${reason}`, C.yellow));
    if (JSON_OUT) emitVerdict({ status: 'NOT_APPLICABLE', owing, reason });
    process.exit(exitFor('NOT_APPLICABLE'));
  }

  if (CHECK) {
    out(`▸ fixture verification — ${owing.length} corpus-backed fixture(s) owe a verifiedUnder`);
    for (const k of owing) {
      const ch = computeHashes[fixtures[k].bundle];
      const ok = ch && fixtures[k].verifiedUnder === ch;
      out(
        ok
          ? paint('  ✓', C.green) + ' ' + k + paint('  verified under ' + ch, C.dim)
          : paint('  ✕', C.red) + ' ' + k + paint('  UNVERIFIED — verifiedUnder=' + (fixtures[k].verifiedUnder || '(none)') + ' but the compute closure is now ' + ch, C.yellow)
      );
    }
    if (stale.length) {
      const pairs = [];
      for (const b of new Set(stale.map((k) => fixtures[k].bundle))) {
        const p = b ? path.join(REPO, b) : null;
        const fr = Object.values(_frags).find((f) => f.bundle === b);
        if (p && fr && fs.existsSync(p)) pairs.push({ bundle: b, ledger: fr.manifestHash, live: await ManifestGate.manifestHashFromText(fs.readFileSync(p, 'utf8')) });
      }
      const hint = behindHint(bundlesBehind(pairs));
      if (hint) console.error(paint(hint, C.yellow));
      console.error(
        paint(`\n✕ ${stale.length} fixture(s) UNVERIFIED under the current compute closure.`, C.red) +
          '\n  Their producing code changed and NOTHING has re-run them since. Fix:\n' +
          '    node tools/verify-fixtures.mjs\n' +
          '  (it searches for the corpus itself, including the primary checkout when you are in a worktree;\n' +
          '   DEX_UPLOADS=<corpus> overrides — see docs/CORPUS-LOCATIONS.md)\n' +
          '  (or, if the change genuinely moved an export, regenerate first: tools/regen-<node>-goldens.mjs)'
      );
      if (JSON_OUT) emitVerdict({ status: 'FAIL', owing, unverified: stale, reason: `${stale.length} fixture(s) UNVERIFIED under the current compute closure: ${stale.join(', ')}` });
      process.exit(1);
    }
    out(paint('✓ every corpus-backed fixture is verified under the current compute closure', C.green));
    if (JSON_OUT) emitVerdict({ status: 'PASS', owing, unverified: [] });
    process.exit(0);
  }

  /* ── STAMP MODE — verify for real, then record ────────────────────────────────────────────── */

  // 0 · say WHERE the corpus was found before reading a byte of it — an unstated path is how a
  //     worktree run's "absent" got read as a fact about the machine (FIXTURE-CORPUS-REACHABILITY §2).
  console.log('▸ corpus: ' + UPLOADS + paint(' (' + (SEARCH.candidates.find((c) => c.chosen) || {}).label + ')', C.dim));

  // 1 · every named corpus input must be PRESENT. Absent ⇒ we cannot verify ⇒ we do not stamp.
  const missing = [];
  for (const k of owing) for (const f of fixtures[k].inputs || []) if (!fs.existsSync(path.join(UPLOADS, f))) missing.push(f);
  if (missing.length) {
    console.error(
      paint('✕ cannot verify — ' + [...new Set(missing)].length + ' corpus input(s) absent:', C.red) +
        '\n  ' + [...new Set(missing)].slice(0, 6).join('\n  ') +
        '\n\n  These are gitignored personal recordings, so they are NOT in a fresh worktree: a worktree off\n' +
        '  origin/main gets only the tracked fifth of uploads/, and the corpus lives in the PRIMARY checkout.\n' +
        '  Searched, in order:\n' +
        formatCorpusSearch(SEARCH) +
        '\n\n  If none of those is your corpus, name it (docs/CORPUS-LOCATIONS.md lists the four it may be in):\n' +
        '    DEX_UPLOADS=<corpus> node tools/verify-fixtures.mjs\n' +
        '  Refusing to stamp: a verification you did not run is exactly the false claim this gate exists to abolish.'
    );
    if (JSON_OUT) emitVerdict({ status: 'NOT_RUN', owing, reason: `${[...new Set(missing)].length} corpus input(s) absent — nothing was verified` });
    process.exit(2);
  }

  // 2 · run the REAL suite. It re-runs every code-gated fixture through its own dynamic leg (the
  //     `fixture-reproducibility` group gates that fact), so a green run IS the verification.
  console.log('▸ re-running every fixture through the real suite (this is the verification) …');
  let suiteOut = '';
  let excused = false;
  const refuseUnread = (reason) => {
    console.error(paint(`✕ cannot verify — ${reason}`, C.red));
    if (JSON_OUT) emitVerdict({ status: 'UNKNOWN', owing, unverified: owing, reason });
    process.exit(exitFor('UNKNOWN'));
  };
  try {
    /* `--verbose` wins over `CI` in the environment. The quiet form counts a skipped leg and does not name
       it, and this tool then refuses every stamp, also for a skip that owes nothing. */
    suiteOut = execFileSync(process.execPath, [path.join(REPO, 'tests', 'run-tests.mjs'), '--verbose', ...(JOBS === null ? [] : [`--jobs=${JOBS}`])], {
      cwd: REPO,
      env: { ...process.env, DEX_UPLOADS: UPLOADS },
      /* stderr is INHERITED so the suite's progress reaches the operator. This tool runs the FULL
         suite — >10 min — against the real corpus, and it is what `release.mjs` refuses to cut
         without; capturing both streams meant it printed one line and then went silent for the whole
         run, which is precisely the blind wait the progress line exists to end. Only stdout is piped,
         and that is where the `✕` lines the failure parse reads are written. */
      stdio: ['ignore', 'pipe', 'inherit'],
      /* 64 MiB. The suite's stdout crossed Node's 1 MiB default in October 2026 and will keep growing;
         a capture limit that the thing being captured outgrows is a timer, not a safeguard. */
      maxBuffer: SUITE_MAX_BUFFER
    });
  } catch (e) {
    suiteOut = String((e.stdout || '') + (e.stderr || ''));
    /* EVERY failing line, not a printed sample. The old code sliced to 8 for display and would have
       decided on that slice — the §4b family: a verdict read off a truncated view. Display is capped
       below; the DECISION reads all of them. */
    if (suiteFailureKind(e) === 'buffer') {
      console.error(paint(captureOverflowMessage(e.stdout ? e.stdout.length : null, SUITE_MAX_BUFFER), C.red));
      if (JSON_OUT) emitVerdict({ status: 'UNKNOWN', owing, unverified: owing, reason: 'the suite output exceeded the capture buffer — its verdict was never read' });
      process.exit(exitFor('UNKNOWN'));
    }
    if (suiteFailureKind(e) === 'unfinished') refuseUnread(`the suite ended by ${suiteEndText(e)} and gave no verdict — nothing stamped`);
    const redRun = suiteSummary(suiteOut);
    if (!redRun.ok) refuseUnread(`${redRun.reason} — nothing stamped`);
    const failLines = suiteOut.split('\n').filter((l) => /^\s*✕/.test(l));
    /* The bootstrap exemption, derived. It applies ONLY when both hold:
         (a) the suite counted ONE failing assertion and it is §3.1 itself, and
         (b) the fixtures §3.1 names are a SUBSET of the first-generation set computed above.
       A second failing assertion, a moved fixture, or a name that already carried a stamp all fail
       one of these and refuse exactly as before. */
    const { exempt, named } = bootstrapExempt(failLines, firstStamp, redRun.failing);
    if (exempt) {
      excused = true;
      /* LOUD, because an exemption invisible in the log is indistinguishable from a gate that did not
         run. The operator must be able to see what was excused and why, without reading this file. */
      console.log(
        paint('\n▸ BOOTSTRAP EXEMPTION APPLIED — §3.1 named exactly ' + named.length + ' first-generation fixture(s) this run stamps;', C.yellow) +
          paint('\n  every other assertion in the suite is GREEN. Excused: ' + named.join(', '), C.yellow) +
          paint('\n  (a first stamp cannot exist before the stamp — the exemption is derived from the ledger, never claimed by a flag.)', C.dim)
      );
    } else {
      console.error(paint('✕ the suite is RED — stamping NOTHING.', C.red));
      for (const l of failLines.slice(0, 8)) console.error('  ' + l.trim());
      if (failLines.length > 8) console.error(paint('  … and ' + (failLines.length - 8) + ' more (all were read; only the first 8 are shown)', C.dim));
      console.error(
        '\n  A fixture that does not reproduce is a live stale-fixture finding, not a stamping problem:\n' +
          '  regenerate it (tools/regen-<node>-goldens.mjs) and re-run this. Partial credit is how false claims are born.'
      );
      if (JSON_OUT) emitVerdict({ status: 'FAIL', owing, unverified: owing, reason: 'the suite is RED under the current compute closure — nothing stamped' });
      process.exit(1);
    }
  }

  /* The exit code alone is not the verification. The summary line is what says the suite ran, and how much. */
  const ran = suiteSummary(suiteOut);
  if (!ran.ok) refuseUnread(`${ran.reason} — nothing stamped`);
  if (ran.failing > 0 && !excused) refuseUnread(`the suite exited 0 and counted ${ran.failing} failing — nothing stamped`);

  const notRun = skippedLegRefusal(suiteOut, ran.skipped, owing);
  if (notRun) refuseUnread(`${notRun} — nothing stamped`);

  // 3 · green, and no owing leg skipped ⇒ every leg reproduced its fixture under this exact code ⇒ record it.
  let stamped = 0;
  const _touchedApps = new Set();
  for (const k of owing) {
    const ch = computeHashes[fixtures[k].bundle];
    if (!ch) {
      console.log(paint('  ⚠ ', C.yellow) + k + ' — bundle has no computeHash (not plain-inline?); NOT stamped');
      continue;
    }
    if (fixtures[k].verifiedUnder === ch) continue;
    fixtures[k].verifiedUnder = ch; // mutates the live fragment record
    _touchedApps.add(_fixtureApp[k]);
    stamped++;
    console.log(paint('  ↻ ', C.green) + k + paint('  verifiedUnder → ' + ch, C.dim));
  }
  if (stamped) for (const app of _touchedApps) fs.writeFileSync(path.join(PROV_DIR, app + '.json'), JSON.stringify(_frags[app], null, 2) + '\n');
  out(paint(`\n✓ suite green — ${stamped} fixture(s) stamped, ${owing.length - stamped} already current`, C.green));
  if (JSON_OUT) emitVerdict({ status: 'PASS', owing, unverified: [], stamped });
}

if (IS_CLI) await main();
