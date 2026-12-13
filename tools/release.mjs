#!/usr/bin/env node
/*
 * tools/release.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * CONTROLLED-RELEASES-2026-07-05 — cut a controlled Tepna release.
 * Reads pending changes/*.md, computes the aggregate SemVer bump, and (from a GREEN tree):
 *   1. stamps suite.manifest.json.version
 *   2. prepends a Keep-a-Changelog section to CHANGELOG.md + maintains its reference compare-links (F6)
 *   3. appends a RELEASE-MANIFEST.json record (with the current per-app manifestHash snapshot)
 *   4. prunes the consumed changesets
 *   5. prints the git tag to create
 * The version is computed ONCE, here, at the end — parallel coders only ever drop changesets, so
 * they never collide on a number. NEVER hand-edit a version or a manifestHash snapshot.
 *
 *     node tools/release.mjs --full     # ← THE release command: stamp → build → gate → PR → merge →
 *                                       #   tag → GitHub Release → cleanup, detached (tools/release-land.mjs)
 *     node tools/release.mjs            # the STAMP step alone (what --full runs inside its worktree)
 *     node tools/release.mjs --dry-run  # preview; write nothing
 *     node tools/release.mjs --skip-gates   # dev only: skip the pre-flight gate run
 *     node tools/release.mjs --status   # where a --full chain stands (release-land.mjs reports)
 *     node tools/release.mjs --resume   # continue a chain that stopped (release-land.mjs runs it)
 *
 * `--full` exists because the eleven steps AFTER the stamp were done by hand on every release and
 * on v2.10.0 four of them went wrong (bare `build.mjs` builds nothing; staging deleted changesets;
 * the GitHub Release object was never created so "Latest" read the old version; the worktree was
 * left behind). The chain is a program now — see release-land.mjs's header. Progress:
 * `node tools/release-land.mjs --status`.
 */
import { readdirSync, readFileSync, writeFileSync, unlinkSync, existsSync, openSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { escapeRe } from './regex-escape-core.mjs';
import { gateFailure } from './release-land.mjs';
import { writeRootOrDie } from './write-root.mjs';

/* THIS tool's own checkout, which is NOT necessarily the one a run was asked to stamp. A READ of a
   sibling module is legitimate from anywhere, so the `require` below keeps this root; the five
   TRACKED writes below use the root resolved from the directory the run was launched in. See
   `tools/write-root.mjs` and residue
   2026-11-02-a-tool-run-by-absolute-path-writes-into-its-own-checkout. */
const SELF_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/* The checkout this run stamps. The dispatch at the foot of this file calls `writeRootOrDie` on the
   two branches that WRITE, so from there on this equals the tree the caller stands in and every `p()`
   write lands in it. A `--status` report reads a state file and writes no tracked artifact, so it runs
   from anywhere, including a directory in no checkout. `release-land.mjs` runs the stamp step as a
   RELATIVE path under the worktree's own cwd, so both legitimate call sites already agree. */
let ROOT = SELF_ROOT;
const require = createRequire(import.meta.url);
// P3 — the per-app manifestHash snapshot comes from the reassembled provenance/ fragments.
const ProvenanceLedger = require(join(SELF_ROOT, 'provenance-ledger.js'));
const args = process.argv.slice(2);
/* REFUSE AN UNKNOWN TOKEN BEFORE THE STAMP RUNS. This tool imported `isCliEntry` alone and read its
   flags with `args.includes`, so a token nobody looks up was indistinguishable from an absent one and
   the default branch is THE ONE THAT WRITES: it bumps `suite.manifest.json`, appends
   `RELEASE-MANIFEST.json`, rewrites `CHANGELOG.md` and `README.md`, and UNLINKS every consumed
   changeset. Muse typed `node tools/release.mjs --status` on 2026-11-08, which stamped v2.29.1 and
   consumed 21 `changes/*.md` files before the tree was reverted by hand (row
   2026-11-08-release-and-run-tests-never-call-the-argv-guard). Exit 2 says the caller typed it wrong;
   exit 1 stays what a failed release means. */
if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(args, { boolean: ['--dry-run', '--skip-gates', '--full', '--status', '--resume'] }, { tool: 'tools/release.mjs' });
}
const DRY = args.includes('--dry-run');
const SKIP_GATES = args.includes('--skip-gates');
const FULL = args.includes('--full');
/* `--status` and `--resume` are documented on THIS tool (`CLAUDE.md` §📦) and read only by
   release-land.mjs, so they are forwarded rather than refused: the front door answers for the whole
   chain, exactly as `--full` does. ATTACHED, unlike `--full` — a status report and a resumed chain are
   both things the caller waits for, and the child's exit code is the answer. */
const DELEGATED = args.includes('--status') || args.includes('--resume');

/* --full: hand the whole chain to release-land.mjs as a DETACHED process and return at once. The
   chain outlives any operator tool-loop timeout (measured cap: 10 min; the chain: 45–90 min), so it
   must not be a child of this shell. Its log + state file are printed here; nothing runs hidden. */
function launchFull() {
  const dir = join(tmpdir(), 'tepna-release-land');
  mkdirSync(dir, { recursive: true });
  const logFile = join(dir, 'launch-' + new Date().toISOString().replace(/[:.]/g, '-') + '.log');
  const fd = openSync(logFile, 'a');
  const pass = args.filter((a) => a !== '--full');
  const child = spawn(process.execPath, [join(ROOT, 'tools', 'release-land.mjs'), '--foreground', ...pass], { cwd: ROOT, detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  console.log('release-land launched, pid ' + child.pid + '\n  log:    ' + logFile + '\n  status: node tools/release-land.mjs --status');
}
function delegateToLand() {
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'release-land.mjs'), ...args], { cwd: ROOT, stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}
const p = (...a) => join(ROOT, ...a);
const readJSON = (f) => JSON.parse(readFileSync(p(f), 'utf8'));

const CHANGE_DIR = p('changes');
const isChangeset = (f) => f.endsWith('.md') && f !== 'README.md' && !/^[._]/.test(f);
const RANK = { patch: 1, minor: 2, major: 3 };

function readChangesets() {
  if (!existsSync(CHANGE_DIR)) return [];
  return readdirSync(CHANGE_DIR)
    .filter(isChangeset)
    .sort()
    .map((name) => {
      const text = readFileSync(join(CHANGE_DIR, name), 'utf8');
      const bump = (text.match(/^bump:\s*(patch|minor|major)\s*$/im) || [])[1];
      const type = (text.match(/^type:\s*(added|changed|fixed|removed|deprecated|security)\s*$/im) || [])[1];
      const brief = (text.match(/^brief:\s*(\S+)\s*$/im) || [])[1] || 'none';
      const body = text.replace(/^[\s\S]*?---[\s\S]*?---\s*/, '').trim() || text.trim();
      return { name, bump: (bump || '').toLowerCase(), type: (type || 'changed').toLowerCase(), brief, body };
    });
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/* The capture lane's test count, by COLLECTION only (no run — check.sh owns the run). Reported as
   "N,N00+" the way the README states it: a floor, so it stays true while the count grows. null when
   the venv is absent — "not measured" is printed, never a number. */
function countPyTests() {
  const py = p('capture-host', '.venv', 'bin', 'python');
  if (!existsSync(py)) return null;
  const r = spawnSync(py, ['-m', 'pytest', '--co', '-q'], { cwd: p('capture-host'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const m = (r.stdout || '').match(/(\d+) tests? collected/);
  return m ? +m[1] : null;
}

/* ── README ACCURACY — the front page's ledger-derivable numbers are checked and stamped AT THE CUT ──
   The version, badge and release count are build-docs' (its stampRules; do not copy them here). What
   nothing projected until 2026-09-07 was everything ELSE the front page counts: pending changesets and
   their split, assertions/groups, Python tests, and the "Since vX (dates, commits, changesets)" header of
   the release narrative — five numbers that had each drifted by the time the 2.10.0 cut was previewed
   (142→159 · 9,124→9,217 · 583→586 · 6,500+→6,800+ · 296→350). The rows below carry the README's
   current text beside the measured value; --dry-run prints them, the cut writes them. Prose claims
   inside the narrative are authored and are NOT checkable here — the last line says so every time. */
export function readmeAudit(txt, ctx) {
  const rows = [];
  // readme = what the front page says · now = what is true as this runs · cut = what the cut writes
  const row = (what, readme, now, cut, apply) => rows.push({ what, readme, now, cut, apply: cut != null && apply ? apply : null });

  const split = ctx.pendingSplit; // { n, minor, patch, major, level } of the changesets being consumed
  const pend = txt.match(/with \*\*(\d+|no) changesets?\*\* pending since(?: \(([^)]*)\))?/);
  row(
    'pending changesets',
    pend ? pend[1] + (pend[2] ? ' (' + pend[2] + ')' : '') : '(marker missing)',
    split.n + ' (' + split.minor + ' minor · ' + split.patch + ' patch · ' + split.major + ' major — the next cut is a ' + split.level.toUpperCase() + ')',
    '0 (the tree is exactly the release)',
    pend ? (t) => t.replace(pend[0], 'with **0 changesets** pending since (the tree is exactly the release)') : null
  );
  const asr = txt.match(/\*\*([\d,]+) assertions\*\* across \*\*([\d,]+) groups\*\*/);
  const asrNow = ctx.assertions != null ? fmtInt(ctx.assertions) + ' / ' + ctx.groups : null;
  row(
    'assertions / groups',
    asr ? asr[1] + ' / ' + asr[2] : '(marker missing)',
    asrNow,
    asrNow,
    asr ? (t) => t.replace(asr[0], '**' + fmtInt(ctx.assertions) + ' assertions** across **' + ctx.groups + ' groups**') : null
  );
  const pyt = txt.match(/\*\*([\d,]+)\+ Python tests\*\*/);
  const pyFloor = ctx.pyTests != null ? fmtInt(Math.floor(ctx.pyTests / 100) * 100) + '+' : null;
  row('Python tests', pyt ? pyt[1] + '+' : '(marker missing)', pyFloor, pyFloor, pyt ? (t) => t.replace(pyt[0], '**' + pyFloor + ' Python tests**') : null);
  // The release narrative. Until 2026-10-31 its body was authored prose and the cut stamped only a
  // "Since `X`" header; an "In `Y`" header meant nobody had rewritten the body. Nobody did after
  // 2.17.0, so the front page described a release seven cuts old. The cut now writes the whole
  // paragraph from the changesets it consumes (releaseNarrative), so no clause in it is authored.
  const narr = txt.match(/\*\*(Since|In) `(\d+\.\d+\.\d+)` \(([^)]*)\)\.\*\*[\s\S]*?Full history in the \*\*\[changelog\]\(CHANGELOG\.md\)\*\*\./);
  const span = ctx.fromDate + ' → ' + ctx.date + ', ' + (ctx.commits == null ? '?' : ctx.commits) + ' commits, ' + split.n + ' changesets';
  row(
    'release narrative',
    narr ? narr[1] + ' `' + narr[2] + '` (' + narr[3] + ')' : '(marker missing)',
    narr ? (narr[2] === ctx.from ? 'In `' + ctx.from + '` — the last cut' : 'STALE — describes ' + narr[2] + ', the last cut is ' + ctx.from) : null,
    narr ? 'In `' + ctx.to + '` (' + span + ')' : null,
    narr ? (t) => t.replace(narr[0], releaseNarrative(ctx.to, span, ctx.typeCounts || [])) : null
  );
  // The sync stamp. Until 2026-12-12 a person moved it by hand, and it read 2026-11-18 while 1,560
  // commits landed after it. The cut now writes it with the commit it was cut from, so the stamp
  // names the last tree whose counts the cut measured. A null head (no git) leaves the stamp alone.
  const stamp = txt.match(SYNC_STAMP_RE);
  const stampCut = ctx.head ? ctx.head + ' ' + ctx.date : null;
  row(
    'sync stamp',
    stamp ? stamp[1] + ' ' + stamp[2] : '(marker missing)',
    stamp && ctx.head ? (stamp[1] === ctx.head ? 'at HEAD' : 'behind HEAD ' + ctx.head) : null,
    stamp ? stampCut : null,
    stamp && ctx.head ? (t) => t.replace(stamp[0], syncStamp(ctx.head, ctx.date)) : null
  );
  return rows;
}

/* The README sync stamp: a machine-read comment and the line a reader sees. The cut writes both
   through syncStamp(); SYNC_STAMP_RE reads them back, so the two must change together. The date
   group is spelled (?:-\d{2}){2}: the night-shaped form reads as a corpus path to corpus-reads.mjs. */
export const SYNC_STAMP_RE = /<!-- readme-synced: ([0-9a-f]{7,40}) (\d{4}(?:-\d{2}){2}) -->\n<sub>[\s\S]*?<\/sub>/;
export function syncStamp(head, date) {
  const tick = '`';
  return [
    `<!-- readme-synced: ${head} ${date} -->`,
    `<sub>Counts on this page last stamped at commit ${tick}${head}${tick} (${date}) by the release cut, ` +
      'which rewrites this line each release. The rest of the page is authored. ' +
      `${tick}git log --oneline ${head}..origin/main${tick} lists what landed since.</sub>`
  ].join('\n');
}

/* The release paragraph the cut writes into README.md. Every clause is counted from the changesets
   the cut consumes, so none of it can go stale. typeCounts is [[label, n], …] in Keep-a-Changelog
   order with the zero counts dropped. */
/* The citation file states the version AND the day of the release. The cut stamped the version only
   until 2026-12-13, and the file read 2026-06-18 for a release of 2026-12-12. Each value is updated
   in place. A file without the field gets none, so the cut never invents a field. */
export function stampCitation(cff, to, date) {
  return cff.replace(/^(version:\s*)["']?\d+\.\d+\.\d+["']?/m, `$1${to}`).replace(/^(date-released:\s*)["']?\d{4}(?:-\d{2}){2}["']?/m, `$1"${date}"`);
}

export function releaseNarrative(version, span, typeCounts) {
  const body = typeCounts.length ? typeCounts.map(([label, n]) => n + ' ' + label).join(' · ') + '.' : 'No changesets.';
  return '**In `' + version + '` (' + span + ').** ' + body + ' Full history in the **[changelog](CHANGELOG.md)**.';
}

function printReadmeAudit(rows, dry) {
  console.log('\nREADME.md accuracy (ledger-derivable numbers; version · badge · release count are build-docs’):');
  for (const r of rows) {
    const ok = r.now != null && r.readme === r.now;
    let line = '  ' + (r.now == null ? '?' : ok ? '=' : '≠') + ' ' + r.what.padEnd(25) + ' README: ' + r.readme;
    if (r.now == null) line += '   (not measured)';
    else if (!ok) line += '   → now: ' + r.now;
    if (r.cut != null && r.cut !== r.now) line += (dry ? '   → cut writes: ' : '   → written: ') + r.cut;
    console.log(line);
  }
  console.log('  ! the release narrative is generated from the changesets; any other README sentence is authored — re-read it.');
}

function bumpVersion(v, level) {
  const [maj, min, pat] = v.split('.').map(Number);
  if (level === 'major') return maj + 1 + '.0.0';
  if (level === 'minor') return maj + '.' + (min + 1) + '.0';
  return maj + '.' + min + '.' + (pat + 1);
}

function main() {
  const changesets = readChangesets();
  if (!changesets.length) {
    console.error('No pending changesets in changes/ — nothing to release.');
    process.exit(1);
  }
  const bad = changesets.filter((c) => !RANK[c.bump]);
  if (bad.length) {
    console.error('Malformed changesets (bad/missing bump): ' + bad.map((c) => c.name).join(', '));
    process.exit(2);
  }

  // Pre-flight — a controlled release is only cut from a green tree (IEC 62304 §5.8).
  //
  // `verify-fixtures --check` is THE WALL (FIXTURE-VERIFICATION-GATE §3.2). A corpus-backed fixture
  // whose producing code moved but which nothing has re-run since is an UNVERIFIED reproducibility
  // claim — and a release is the moment such a claim reaches real users. This is deliberately the
  // choke point rather than CI: harm materialises on SHIP, and the person cutting the release is the
  // one party who HAS the corpus and can discharge the obligation. It needs no corpus to FAIL (it
  // compares the ledger against computeHash, both committed) — only to be fixed.
  //
  // This exact gate would have blocked v1.10.1, which shipped a GlucoDex fixture that current code no
  // longer reproduced, and with it a pre-fix DSP that reached real users' CGM data.
  // The suite's own summary line is captured (and echoed) so the README's assertion count below is read
  // off THE run that gated this cut — not typed from memory, which is how it sat at 9,124 for a week.
  const measured = { assertions: null, groups: null, pyTests: null };
  if (!SKIP_GATES) {
    for (const cmd of [
      ['node', 'tests/run-tests.mjs'],
      ['node', 'tests/verify-manifest.mjs'],
      ['node', 'tools/verify-fixtures.mjs', '--check']
    ]) {
      const r = spawnSync(cmd[0], cmd.slice(1), { cwd: ROOT, stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      process.stdout.write(r.stdout || '');
      if (r.status !== 0) {
        console.error('\n' + gateFailure(cmd, r));
        /* exitCode and return, never process.exit(): a pipe is written asynchronously, and the exit would
           drop the tail that holds the suite's summary. */
        process.exitCode = 3;
        return;
      }
      if (cmd[1] === 'tests/run-tests.mjs') {
        const m = stripAnsi(r.stdout || '').match(/✓ all (\d+) assertions passed.*?\((\d+) groups\)/);
        if (m) {
          measured.assertions = +m[1];
          measured.groups = +m[2];
        }
      }
    }
    measured.pyTests = countPyTests();
  }

  const level = ['major', 'minor', 'patch'].find((l) => changesets.some((c) => c.bump === l));
  const manifest = readJSON('suite.manifest.json');
  const from = manifest.version,
    to = bumpVersion(from, level);
  const date = new Date().toISOString().slice(0, 10);

  // Build the new CHANGELOG section, grouped by Keep-a-Changelog category.
  const CATS = [
    ['added', 'Added'],
    ['changed', 'Changed'],
    ['deprecated', 'Deprecated'],
    ['removed', 'Removed'],
    ['fixed', 'Fixed'],
    ['security', 'Security']
  ];
  let section = '## [' + to + '] — ' + date + '\n\n';
  for (const [cat, head] of CATS) {
    const rows = changesets.filter((c) => c.type === cat);
    if (!rows.length) continue;
    section += '### ' + head + '\n';
    for (const c of rows) {
      const ref = c.brief && c.brief !== 'none' ? ' (`' + c.brief + '`)' : '';
      section += '- ' + c.body.split('\n')[0] + ref + '\n';
    }
    section += '\n';
  }

  // Per-app manifestHash snapshot (the check-7 anchor — "unreleased code needs an unreleased entry").
  const build = ProvenanceLedger.loadNode({ readFileSync }, { join }, ROOT).buildManifest;
  const manifestHashes = {};
  for (const [k, v] of Object.entries(build.bundles || {})) manifestHashes[k.replace(/\.html$/, '')] = v.manifestHash;

  const record = { version: to, date, bump: level, name: '', manifestHashes, briefs: [...new Set(changesets.map((c) => c.brief).filter((b) => b && b !== 'none'))], notes: '' };

  // README accuracy rows — computed once, printed in both modes, written only on the cut.
  const releasesSoFar = readJSON('RELEASE-MANIFEST.json').releases;
  const prev = releasesSoFar.find((r) => r.version === from) || releasesSoFar[releasesSoFar.length - 1];
  const rl = spawnSync('git', ['rev-list', '--count', 'v' + from + '..HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const commits = rl.status === 0 && /^\d+\s*$/.test(rl.stdout) ? +rl.stdout : null;
  const hd = spawnSync('git', ['rev-parse', '--short=9', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const head = hd.status === 0 && /^[0-9a-f]{7,40}\s*$/.test(hd.stdout) ? hd.stdout.trim() : null;
  const count = (b) => changesets.filter((c) => c.bump === b).length;
  const readmeText = existsSync(p('README.md')) ? readFileSync(p('README.md'), 'utf8') : null;
  const readmeRows = readmeText
    ? readmeAudit(readmeText, {
        from,
        to,
        date,
        fromDate: prev ? prev.date : '?',
        commits,
        head,
        pendingSplit: { n: changesets.length, minor: count('minor'), patch: count('patch'), major: count('major'), level },
        typeCounts: CATS.map(([cat, head]) => [head.toLowerCase(), changesets.filter((c) => c.type === cat).length]).filter(([, n]) => n > 0),
        assertions: measured.assertions,
        groups: measured.groups,
        pyTests: measured.pyTests
      })
    : [];

  if (DRY) {
    console.log('DRY RUN: ' + from + ' \u2192 ' + to + ' (' + level + ')\n\n' + section);
    console.log('Would consume: ' + changesets.map((c) => c.name).join(', '));
    if (readmeRows.length) printReadmeAudit(readmeRows, true);
    return;
  }

  // 1 · stamp the canonical version
  manifest.version = to;
  writeFileSync(p('suite.manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  // 1b · F4 — stamp CITATION.cff (a release-identity surface an academic citation pins; release-ledger
  //      check-6 asserts it == canonical). UPDATE the number and the release day in place; never touch any other field.
  const cffP = p('CITATION.cff');
  if (existsSync(cffP)) {
    const cff = readFileSync(cffP, 'utf8');
    const stamped = stampCitation(cff, to, date);
    if (stamped !== cff) writeFileSync(cffP, stamped);
  }
  // 2 · append the release record
  const release = readJSON('RELEASE-MANIFEST.json');
  release.releases.push(record);
  writeFileSync(p('RELEASE-MANIFEST.json'), JSON.stringify(release, null, 2) + '\n');
  // 3 · prepend the CHANGELOG section right after the [Unreleased] block
  let cl = readFileSync(p('CHANGELOG.md'), 'utf8');
  const anchor = /(##\s*\[Unreleased\][\s\S]*?\n---\n)/;
  cl = anchor.test(cl) ? cl.replace(anchor, '$1\n' + section + '---\n') : cl.replace(/(# Changelog\n)/, '$1\n' + section);
  // 3b · F6 — maintain the reference-style compare links at the file foot (Keep-a-Changelog convention):
  //      [Unreleased] compares from the new tag; the new version compares against its predecessor.
  //      Derive the repo base from the existing [Unreleased] link so no URL is hard-coded here.
  const unrel = cl.match(/^\[Unreleased\]:\s*(https?:\/\/\S+?)\/compare\/\S+\.\.\.HEAD\s*$/im);
  if (unrel) {
    const base = unrel[1]; // e.g. https://github.com/Plantucha/Tepna
    cl = cl.replace(/^\[Unreleased\]:.*$/im, '[Unreleased]: ' + base + '/compare/v' + to + '...HEAD');
    /* `escapeRe`, never a dot-only escape — see `regex-escape-core.mjs` (alert 48, open from 2026-07-14). */
    if (!new RegExp('^\\[' + escapeRe(to) + '\\]:', 'm').test(cl)) {
      // idempotent — never double-add
      const newLink = '[' + to + ']: ' + base + '/compare/v' + from + '...v' + to;
      cl = cl.replace(/^(\[Unreleased\]:.*\n)/im, '$1' + newLink + '\n'); // insert directly under [Unreleased]
    }
  }
  writeFileSync(p('CHANGELOG.md'), cl);
  // 3c · README — stamp the ledger-derivable counts (see readmeAudit); build-docs stamps the version.
  if (readmeRows.length) {
    let rd = readmeText;
    for (const r of readmeRows) if (r.apply) rd = r.apply(rd);
    if (rd !== readmeText) writeFileSync(p('README.md'), rd);
    printReadmeAudit(readmeRows, false);
  }
  // 4 · prune the consumed changesets. There are no committed list mirrors to regenerate: the
  //     docs-ledger / release-ledger gates read briefs/ + changes/ straight from the filesystem in
  //     the Node lane (the lane CI runs), so pruning changes/ needs no follow-up list write
  //     (CPAP-REAL-CORPUS-FOLLOWUPS-II §4).
  for (const c of changesets) unlinkSync(join(CHANGE_DIR, c.name));

  console.log(
    '\nStamped v' +
      to +
      '. This was the STAMP step only. The rest of the chain is `node tools/release.mjs --full`\n' +
      '(tools/release-land.mjs) — if you are running the steps by hand, they are, in order:\n\n' +
      '    node tools/build.mjs --all  # §📦 re-stamps the fleet displayed version (manifestHash-INVARIANT: zero fixtures move);\n' +
      '                                #   build:check reds until run. ⚠ a BARE build.mjs builds NOTHING (measured, v2.10.0)\n' +
      '    node tools/build-docs.mjs   # projects v' +
      to +
      ' into the served copies (docs/)\n' +
      '    npm run timings:refresh     # price every test group, so the untimed share starts the next cycle at 0\n' +
      '    npm run check               # the FULL gate, once, on the final tree\n' +
      '    git add -- <every modified path in git status --porcelain>       # stage by explicit path, never -A / -u;\n' +
      '                                                                    #   the deploy surfaces are the paths build-docs just printed\n' +
      '    git rm -q --cached -- $(git ls-files -d -- changes)               # the consumed changesets\n' +
      '    git commit -m "release: v' +
      to +
      '" && git push -u origin <branch> && gh pr create --title "release: v' +
      to +
      '"\n' +
      '    # after the PR MERGES, at the MERGE sha (a squash rewrites the branch tip):\n' +
      '    git tag -a v' +
      to +
      ' -m "v' +
      to +
      '" <merge sha> && git push origin v' +
      to +
      '   # -s instead of -a when user.signingkey is configured\n' +
      '    gh release create v' +
      to +
      ' --title "Tepna v' +
      to +
      '" --notes-file <the CHANGELOG [' +
      to +
      '] section> --verify-tag   # the object "Latest" reads; a tag alone is NOT a release\n' +
      '    node tools/wt-done.mjs <worktree>\n'
  );
}
/* ⚠️ ENTRY GUARD — WITHOUT IT THIS FILE RUNS ITS CLI THE MOMENT ANYTHING IMPORTS IT.
   Compared by RESOLVED PATH so it survives a symlink, a rename or a wrapper (the same reason
   `doc-search.mjs`'s `isEntryPoint` resolves rather than string-compares). Swept 2026-08-19 after
   `device-stability.mjs` was found unimportable for the sibling reason: of 143 `tools/*.mjs`, 48
   guarded, 90 have no entry point at all, and a handful executed on import. */
if (isCliEntry(import.meta.url)) {
  /* REFUSE A CHECKOUT NOBODY ASKED FOR, on the two branches that write. The stamp bumps
     `suite.manifest.json`, appends `RELEASE-MANIFEST.json`, rewrites `CHANGELOG.md` and `README.md`
     and UNLINKS every consumed changeset, and `--full` hands that same chain to `release-land.mjs`
     under this `ROOT`. A run launched by absolute path from a worktree wrote all of it into the tool's
     own checkout — row 2026-11-02-a-tool-run-by-absolute-path-writes-into-its-own-checkout.
     `--status` and `--resume` forward to `release-land.mjs`, which guards its own writes. */
  if (DELEGATED) delegateToLand();
  else if (FULL) {
    ROOT = writeRootOrDie(import.meta.url);
    launchFull();
  } else {
    ROOT = writeRootOrDie(import.meta.url);
    main();
  }
}
