#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/trio-to-nas.mjs — copy the committed trio folds to the NAS, with a hash manifest

       node tools/trio-to-nas.mjs                    # THE OWNER'S RUN: copy, re-read, write manifest
       node tools/trio-to-nas.mjs --verify           # re-hash the NAS snapshot against the manifest
       node tools/trio-to-nas.mjs --manifest-only    # write the manifest from git; NAS not touched
       node tools/trio-to-nas.mjs --json             # the verdict alone (any mode)
       node tools/trio-to-nas.mjs --selftest
       node tools/trio-to-nas.mjs --verdict-sample

   Flags: --commit <rev> (default origin/main) · --dest <dir> (default
   /mnt/nas/tepna-corpus/trio-folds) · --out <file> (default analysis/trio-nas-manifest.json).

   Owner ruling 2026-11-29 (board #10208, TRIO-OUT-OF-GIT brief §9): the trio folds go to the local
   NAS only, never to a second repository. The owner runs this tool, not a bird.

   WHAT A RUN DOES
   1. Lists `uploads/trio` at ONE commit (`git ls-tree`). The source is the committed blob, never the
      working tree, so a dirty checkout cannot leak into the copy.
   2. Checks each blob's bytes against its git object id, then writes it under
      `<dest>/<commit12>/` through a `.part` file and a rename.
   3. Reads every file BACK from the NAS and hashes the bytes it read. The verdict counts those
      re-reads, never the buffer it wrote.
   4. Writes the manifest twice: `MANIFEST.json` in the snapshot, and the repo copy at `--out`.

   A SNAPSHOT IS WRITE-ONCE. A file that already exists with the right hash counts as present; one with
   a different hash is a FAIL, and the tool never overwrites it. A new commit gets a new snapshot
   folder, so a re-fold never edits an older copy.

   THE MANIFEST IS DETERMINISTIC: it holds no wall-clock time, only facts read from git. The repo copy
   that `--manifest-only` writes is byte-identical to the one the owner's run writes at the same
   commit.

   EXIT: 0 PASS (or manifest written) · 1 FAIL (a hash mismatch) · 2 could not look (NAS parent absent
   or empty, a non-blob entry, a git or I/O error). An unmounted NFS mount point reads as an EMPTY
   directory, so the parent of `--dest` must exist and hold at least one entry.
   ════════════════════════════════════════════════════════════════════════ */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
  accessSync,
  constants as FS
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { writeRootOrDie } from './write-root.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/trio-to-nas.mjs';
const GATE = 'trio-to-nas';
export const SRC_PATH = 'uploads/trio';
export const DEFAULT_DEST = '/mnt/nas/tepna-corpus/trio-folds';
export const DEFAULT_OUT = 'analysis/trio-nas-manifest.json';
export const MANIFEST_SCHEMA = 'tepna.trio-nas-manifest/1';
const CRITERION = { name: 'nas_sha256_mismatches', threshold: 0, unit: 'files', direction: 'lte' };

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const gitBlobId = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

function git(repo, args, opts = {}) {
  return execFileSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, ...opts });
}

/** `git ls-tree -r -l -z <commit> -- uploads/trio` → entries. A symlink or a submodule refuses. */
export function listTree(repo, commit) {
  const out = git(repo, ['ls-tree', '-r', '-l', '-z', commit, '--', SRC_PATH]).toString('utf8');
  const entries = [];
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40}) +(\d+|-)\t(.+)$/.exec(rec);
    if (!m) throw new Error(`unreadable ls-tree record: ${JSON.stringify(rec.slice(0, 80))}`);
    const [, mode, type, blob, size, path] = m;
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
      throw new Error(`${path}: mode ${mode} ${type} — only regular files are copied`);
    }
    entries.push({ path: path.slice(SRC_PATH.length + 1), blob, size: Number(size) });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

/** Read one blob and check it against its object id, so a git read error cannot pass as data. */
function readBlob(repo, e) {
  const r = spawnSync('git', ['-C', repo, 'cat-file', 'blob', e.blob], { maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git cat-file ${e.blob} (${e.path}) exit ${r.status}`);
  const buf = r.stdout;
  if (buf.length !== e.size || gitBlobId(buf) !== e.blob) throw new Error(`${e.path}: blob bytes differ from object ${e.blob}`);
  return buf;
}

/** The manifest from git alone. No wall-clock field, so two runs at one commit give the same bytes. */
export function buildManifest(repo, commitRev) {
  const commit = git(repo, ['rev-parse', '--verify', `${commitRev}^{commit}`])
    .toString()
    .trim();
  const committed = git(repo, ['show', '-s', '--format=%cI', commit]).toString().trim();
  const tree = git(repo, ['rev-parse', `${commit}:${SRC_PATH}`])
    .toString()
    .trim();
  const entries = listTree(repo, commit);
  const files = entries.map((e) => ({ path: e.path, size: e.size, blob: e.blob, sha256: sha256(readBlob(repo, e)) }));
  return {
    schema: MANIFEST_SCHEMA,
    ruling: 'owner 2026-11-29, board #10208: trio folds on the local NAS only (briefs/TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md §9)',
    source: { path: SRC_PATH, commit, committed, tree },
    snapshot: commit.slice(0, 12),
    totals: { files: files.length, bytes: files.reduce((s, f) => s + f.size, 0) },
    files
  };
}

export const manifestText = (m) => JSON.stringify(m, null, 1) + '\n';

/** The NAS must be there: the parent of `dest` exists, is a directory, holds an entry, and is writable. */
export function nasReady(dest, { write = true } = {}) {
  const parent = dirname(resolve(dest));
  try {
    if (!statSync(parent).isDirectory()) return `${parent} is not a directory`;
    if (readdirSync(parent).length === 0) return `${parent} is empty — the NAS share is probably not mounted`;
    if (write) accessSync(existsSync(dest) ? dest : parent, FS.W_OK);
  } catch (err) {
    return `${parent}: ${err.code || err.message}`;
  }
  return null;
}

function writeOnce(file, buf) {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.part`;
  const fd = openSync(part, 'w');
  try {
    writeSync(fd, buf);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(part, file);
}

/** Compare one NAS file to its manifest row by re-reading it. → 'ok' | 'missing' | 'mismatch'. */
function checkFile(file, row) {
  if (!existsSync(file)) return 'missing';
  const buf = readFileSync(file);
  return buf.length === row.size && sha256(buf) === row.sha256 ? 'ok' : 'mismatch';
}

/**
 * Copy (or only verify) one snapshot. Never overwrites a file that differs.
 * @returns {{ checked:number, mismatches:string[], missing:string[], written:number, present:number }}
 */
export function syncSnapshot(repo, manifest, dest, { copy }) {
  const snap = join(dest, manifest.snapshot);
  const res = { checked: 0, mismatches: [], missing: [], written: 0, present: 0 };
  const byPath = new Map(listTree(repo, manifest.source.commit).map((e) => [e.path, e]));
  for (const row of manifest.files) {
    const file = join(snap, row.path);
    let state = checkFile(file, row);
    if (state === 'ok') res.present++;
    if (state === 'missing' && copy) {
      writeOnce(file, readBlob(repo, byPath.get(row.path)));
      res.written++;
      state = checkFile(file, row); // the re-read IS the measurement
    }
    if (state === 'ok') res.checked++;
    else if (state === 'missing') res.missing.push(row.path);
    else res.mismatches.push(row.path);
  }
  const mf = join(snap, 'MANIFEST.json');
  const text = manifestText(manifest);
  if (copy && !existsSync(mf)) writeOnce(mf, Buffer.from(text));
  if (existsSync(mf) && readFileSync(mf, 'utf8') !== text) res.mismatches.push('MANIFEST.json');
  return res;
}

/** The commit of the code that ran (the checkout's HEAD), never the source commit it copied. */
function toolCommit() {
  try {
    return {
      commit: git(ROOT, ['rev-parse', '--short=12', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim()
    };
  } catch {
    return { commit: null, commitReason: 'the tool did not run from a git checkout' };
  }
}

function verdictOf({ status, eligible = 0, checked = 0, result = null, reason = null }) {
  const v = Verdict.make({
    gate: GATE,
    status,
    population: { checked, eligible, excluded: eligible - checked },
    criterion: CRITERION,
    result,
    reason,
    evidence: [TOOL, DEFAULT_OUT],
    producedBy: { tool: TOOL, ...toolCommit() }
  });
  const ok = Verdict.validate(v);
  if (ok && ok.ok === false) throw new Error(`invalid verdict: ${ok.errors || ok.reason}`);
  return v;
}

/** One run. Pure over its arguments; prints nothing. → { verdict, exit, lines } */
export function run({ repo = ROOT, commit = 'origin/main', dest = DEFAULT_DEST, out = DEFAULT_OUT, mode = 'copy' } = {}) {
  const lines = [];
  const outPath = resolve(repo, out);
  let manifest;
  try {
    if (mode === 'verify') {
      manifest = JSON.parse(readFileSync(outPath, 'utf8'));
      if (manifest.schema !== MANIFEST_SCHEMA) throw new Error(`${out}: schema ${manifest.schema}`);
    } else {
      manifest = buildManifest(repo, commit);
    }
  } catch (err) {
    return { exit: 2, lines, verdict: verdictOf({ status: 'NOT_RUN', reason: `could not read the source: ${err.message}` }) };
  }
  const eligible = manifest.files.length;
  const short = manifest.source.commit.slice(0, 12);
  if (mode === 'manifest-only') {
    writeFileSync(outPath, manifestText(manifest));
    lines.push(`✓ wrote ${out}: ${eligible} files, ${manifest.totals.bytes} bytes, commit ${short}. The NAS was not touched.`);
    return { exit: 0, lines, verdict: verdictOf({ status: 'NOT_RUN', eligible, reason: `manifest only for source ${short}; the NAS was not examined` }) };
  }
  const why = nasReady(dest, { write: mode === 'copy' });
  if (why) {
    return { exit: 2, lines, verdict: verdictOf({ status: 'NOT_RUN', eligible, reason: `${why} (source ${short})` }) };
  }
  let r;
  try {
    r = syncSnapshot(repo, manifest, dest, { copy: mode === 'copy' });
  } catch (err) {
    return { exit: 2, lines, verdict: verdictOf({ status: 'UNKNOWN', eligible, reason: `I/O stopped the run (source ${short}): ${err.message}` }) };
  }
  const result = { source: manifest.source.commit, snapshot: join(dest, manifest.snapshot), written: r.written, present: r.present, mismatches: r.mismatches.length, missing: r.missing.length };
  for (const p of r.mismatches.slice(0, 10)) lines.push(`✗ hash differs: ${p}`);
  for (const p of r.missing.slice(0, 10)) lines.push(`✗ absent on the NAS: ${p}`);
  let status;
  let exit;
  let reason = null;
  if (r.mismatches.length) {
    status = 'FAIL';
    exit = 1;
    reason = `${r.mismatches.length} NAS file(s) differ from the manifest; none was overwritten`;
  } else if (r.missing.length) {
    status = 'FAIL';
    exit = 1;
    reason = `${r.missing.length} manifest file(s) are absent from the NAS snapshot`;
  } else {
    status = 'PASS';
    exit = 0;
  }
  if (mode === 'copy' && status === 'PASS') writeFileSync(outPath, manifestText(manifest));
  lines.push(
    `${status === 'PASS' ? '✓' : '✗'} ${status}: ${r.checked}/${eligible} files re-read from ${result.snapshot} match` +
      ` (written ${r.written}, already present ${r.present})${mode === 'copy' && status === 'PASS' ? `; wrote ${out}` : ''}`
  );
  return { exit, lines, verdict: verdictOf({ status, eligible, checked: r.checked, result, reason }) };
}

/* ── selftest: a scratch repo and a scratch "NAS"; control, plants and a refusal ─────────── */
function selftest() {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  let pass = 0;
  let fail = 0;
  const ok = (cond, msg) => {
    if (cond) pass++;
    else {
      fail++;
      console.error(`  ✗ ${msg}`);
    }
  };
  const base = mkdtempSync(join(tmpdir(), 'trio-to-nas-'));
  try {
    const repo = join(base, 'repo');
    mkdirSync(join(repo, SRC_PATH, '2026-06-12'), { recursive: true });
    mkdirSync(join(repo, 'analysis'));
    writeFileSync(join(repo, SRC_PATH, '2026-06-12', 'a.node-export.json'), '{"a":1}\n');
    writeFileSync(join(repo, SRC_PATH, '2026-06-12', 'b.node-export.json'), Buffer.alloc(70000, 7));
    writeFileSync(join(repo, SRC_PATH, 'trio-batch-verdicts.json'), '[]\n');
    const g = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'pipe' });
    g('init', '-q');
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'seed');
    const nas = join(base, 'nas');
    mkdirSync(nas);
    writeFileSync(join(nas, '.mounted'), '');
    const dest = join(nas, 'trio-folds');
    const opts = { repo, commit: 'HEAD', dest, out: 'analysis/m.json' };

    const m1 = run({ ...opts, mode: 'manifest-only' });
    const text1 = readFileSync(join(repo, 'analysis/m.json'), 'utf8');
    ok(m1.exit === 0 && m1.verdict.status === 'NOT_RUN', 'manifest-only: exit 0, NOT_RUN');
    ok(!existsSync(dest), 'manifest-only does not touch the NAS');
    const man = JSON.parse(text1);
    ok(man.totals.files === 3 && man.files[0].path === '2026-06-12/a.node-export.json', 'manifest lists 3 files, sorted');
    ok(man.files[0].sha256 === sha256(Buffer.from('{"a":1}\n')), 'manifest sha256 is the content hash');

    const c1 = run({ ...opts, mode: 'copy' });
    ok(c1.exit === 0 && c1.verdict.status === 'PASS', `copy: PASS (got ${c1.verdict.status}: ${c1.verdict.reason})`);
    ok(c1.verdict.population.checked === 3 && c1.verdict.result.written === 3, 'copy: 3 written, 3 re-read');
    ok(readFileSync(join(repo, 'analysis/m.json'), 'utf8') === text1, 'manifest is deterministic across modes');
    const snap = join(dest, man.snapshot);
    ok(readFileSync(join(snap, 'MANIFEST.json'), 'utf8') === text1, 'snapshot carries MANIFEST.json');

    const c2 = run({ ...opts, mode: 'copy' });
    ok(c2.exit === 0 && c2.verdict.result.written === 0 && c2.verdict.result.present === 3, 'second copy writes nothing');

    const v1 = run({ ...opts, mode: 'verify' });
    ok(v1.exit === 0 && v1.verdict.status === 'PASS', 'verify on a clean snapshot: PASS');

    // PLANT 1: one NAS file corrupted → verify FAILs and copy refuses to overwrite it.
    const victim = join(snap, '2026-06-12', 'a.node-export.json');
    writeFileSync(victim, '{"a":2}\n');
    const v2 = run({ ...opts, mode: 'verify' });
    ok(v2.exit === 1 && v2.verdict.status === 'FAIL' && v2.verdict.result.mismatches === 1, 'plant: corrupted file → FAIL');
    const c3 = run({ ...opts, mode: 'copy' });
    ok(c3.exit === 1 && readFileSync(victim, 'utf8') === '{"a":2}\n', 'plant: copy never overwrites a differing file');

    // PLANT 2: one NAS file deleted → verify FAILs as missing; copy restores it.
    writeFileSync(victim, '{"a":1}\n');
    rmSync(join(snap, 'trio-batch-verdicts.json'));
    const v3 = run({ ...opts, mode: 'verify' });
    ok(v3.exit === 1 && v3.verdict.result.missing === 1, 'plant: deleted file → FAIL missing');
    const c4 = run({ ...opts, mode: 'copy' });
    ok(c4.exit === 0 && c4.verdict.result.written === 1, 'copy restores the one absent file');

    // REFUSAL: an empty parent reads as an unmounted share.
    const empty = join(base, 'unmounted');
    mkdirSync(empty);
    const n1 = run({ ...opts, dest: join(empty, 'trio-folds'), mode: 'copy' });
    ok(n1.exit === 2 && n1.verdict.status === 'NOT_RUN' && /not mounted/.test(n1.verdict.reason), 'empty NAS parent → exit 2 NOT_RUN');
    ok(!existsSync(join(empty, 'trio-folds')), 'nothing written under an unmounted parent');

    // REFUSAL: a symlink in the tree is not a file to copy.
    execFileSync('ln', ['-s', 'a.node-export.json', join(repo, SRC_PATH, '2026-06-12', 'link.json')]);
    g('add', '.');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'link');
    const s1 = run({ ...opts, mode: 'copy' });
    ok(s1.exit === 2 && /only regular files/.test(s1.verdict.reason), 'symlink in the tree → exit 2');

    ok(Verdict.validate(c1.verdict).ok !== false, 'the PASS verdict validates');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  console.log(`trio-to-nas selftest: ${pass} passed, ${fail} failed`);
  return fail === 0 ? 0 : 1;
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(
    argv,
    {
      valued: ['--commit', '--dest', '--out'],
      boolean: ['--verify', '--manifest-only', '--json', '--selftest', '--verdict-sample']
    },
    { tool: TOOL }
  );
  const has = (f) => argv.includes(f);
  const val = (f, d) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : d;
  };
  if (has('--selftest')) process.exit(selftest());
  if (has('--verdict-sample')) {
    console.log(
      JSON.stringify(verdictOf({ status: 'PASS', eligible: 3, checked: 3, result: { source: 'sample', snapshot: `${DEFAULT_DEST}/sample`, written: 3, present: 0, mismatches: 0, missing: 0 } }))
    );
    process.exit(0);
  }
  if (has('--verify') && has('--manifest-only')) {
    console.error(`✗ ${TOOL}: --verify and --manifest-only exclude each other`);
    process.exit(2);
  }
  const mode = has('--verify') ? 'verify' : has('--manifest-only') ? 'manifest-only' : 'copy';
  /* The manifest lands in the checkout this run stands in, never in the tree the tool file came from. */
  const repo = mode === 'verify' ? ROOT : writeRootOrDie(import.meta.url);
  const r = run({
    repo,
    commit: val('--commit', 'origin/main'),
    dest: val('--dest', DEFAULT_DEST),
    out: val('--out', DEFAULT_OUT),
    mode
  });
  if (has('--json')) console.log(JSON.stringify(r.verdict));
  else {
    for (const l of r.lines) console.log(l);
    if (r.verdict.reason) console.log(`  ${r.verdict.status}: ${r.verdict.reason}`);
    console.log(JSON.stringify(r.verdict));
  }
  process.exit(r.exit);
}
