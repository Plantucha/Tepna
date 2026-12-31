#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/trio-to-nas.mjs — copy the committed trio folds to the NAS, with a hash manifest

       node tools/trio-to-nas.mjs                    # THE OWNER'S RUN: copy, re-read, write manifest
       node tools/trio-to-nas.mjs --verify           # re-hash the NAS snapshot against the manifest
       node tools/trio-to-nas.mjs --manifest-only    # write the manifest from git; NAS not touched
       node tools/trio-to-nas.mjs --folder <dir>     # THE FOLD TIMER: copy a fold folder, move LATEST
       node tools/trio-to-nas.mjs --folder <dir> --manifest-only   # write the index from a fold folder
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

   THE FOLDER MODE (`--folder`, brief §9). When the folds leave git there is no commit to read, so the
   fold timer copies its own fold folder. The snapshot name is `fold-<digest12>`, a digest of the path,
   size and SHA-256 of each file of a night: the same folds give the same name, and a run with no new
   fold writes nothing. A run record beside the nights (`trio-batch-verdicts.json`) holds a time, so it
   is copied with a new snapshot and does not make one. A file that the last snapshot also holds becomes a hard link to it, so one new night costs
   one night on the disk. `LATEST.json` at `--dest` names the newest complete snapshot. It does not move
   when the folder holds fewer nights than that snapshot: a fold folder that lost nights reads as
   SHORTFALL, exit 1. `--allow-fewer-nights` accepts the loss. This mode writes no file in a checkout.

   THE INDEX FROM A FOLDER (`--folder <dir> --manifest-only`). It writes the repo copy at `--out` and not
   the NAS. It lists the night files only, and `--verify` then checks the NAS snapshot of those folds.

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
  linkSync,
  lstatSync,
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
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { auditTree, verdictFor } from './trio-cache-audit.mjs';
import { parseFoldIndex } from './trio-fold-index.mjs';
import { writeRootOrDie } from './write-root.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/trio-to-nas.mjs';
const GATE = 'trio-to-nas';
export const SRC_PATH = 'uploads/trio';
export const DEFAULT_DEST = '/mnt/nas/tepna-corpus/trio-folds';
export const DEFAULT_OUT = 'analysis/trio-nas-manifest.json';
export const MANIFEST_SCHEMA = 'tepna.trio-nas-manifest/1';
export const LATEST_SCHEMA = 'tepna.trio-nas-latest/1';
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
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
/** The text of each night's stamp. `tools/trio-fold-index.mjs` reads it when git holds no fold. */
const stampsOf = (pairs) => Object.fromEntries(pairs.filter(([p]) => /^\d{4}-\d{2}-\d{2}\/\.trio-stamp$/.test(p)).map(([p, buf]) => [p.split('/')[0], buf.toString('utf8')]));

export function buildManifest(repo, commitRev) {
  const commit = git(repo, ['rev-parse', '--verify', `${commitRev}^{commit}`])
    .toString()
    .trim();
  const committed = git(repo, ['show', '-s', '--format=%cI', commit]).toString().trim();
  const tree = git(repo, ['rev-parse', `${commit}:${SRC_PATH}`])
    .toString()
    .trim();
  const entries = listTree(repo, commit);
  const stamps = [];
  const files = entries.map((e) => {
    const buf = readBlob(repo, e);
    if (e.path.endsWith('/.trio-stamp')) stamps.push([e.path, buf]);
    return { path: e.path, size: e.size, blob: e.blob, sha256: sha256(buf) };
  });
  return {
    schema: MANIFEST_SCHEMA,
    ruling: 'owner 2026-11-29, board #10208: trio folds on the local NAS only (briefs/TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md §9)',
    source: { path: SRC_PATH, commit, committed, tree },
    snapshot: commit.slice(0, 12),
    totals: { files: files.length, bytes: files.reduce((s, f) => s + f.size, 0) },
    files,
    stamps: stampsOf(stamps)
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
  const byPath = new Map(copy ? listTree(repo, manifest.source.commit).map((e) => [e.path, e]) : []);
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
  /* The hashes decide. A snapshot from before the index held stamps lists the same files. */
  if (existsSync(mf)) {
    const held = new Map(JSON.parse(readFileSync(mf, 'utf8')).files.map((f) => [f.path, f.sha256]));
    if (manifest.files.some((f) => held.get(f.path) !== f.sha256)) res.mismatches.push('MANIFEST.json');
  }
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

function verdictOf({ status, eligible = 0, checked = 0, result = null, reason = null, manifestAt = DEFAULT_OUT }) {
  const v = Verdict.make({
    gate: GATE,
    status,
    population: { checked, eligible, excluded: eligible - checked },
    criterion: CRITERION,
    result,
    reason,
    evidence: [TOOL, manifestAt],
    producedBy: { tool: TOOL, ...toolCommit() }
  });
  const ok = Verdict.validate(v);
  if (ok && ok.ok === false) throw new Error(`invalid verdict: ${ok.errors || ok.reason}`);
  return v;
}

/** Each regular file under a fold folder, as `{ path, size }`. A symlink or a device refuses. */
export function listFolder(dir, sub = '') {
  const out = [];
  for (const name of readdirSync(join(dir, sub)).sort()) {
    const path = sub ? `${sub}/${name}` : name;
    const st = lstatSync(join(dir, path));
    if (st.isDirectory()) out.push(...listFolder(dir, path));
    else if (st.isFile()) out.push({ path, size: st.size });
    else throw new Error(`${path}: only regular files are copied`);
  }
  return out;
}

/** A file of one night, and not a run record beside the nights. */
const ofNight = (f) => f.path.includes('/') && NIGHT.test(f.path.split('/')[0]);

/** The manifest of a fold folder. It names no host path, and the same folds give the same bytes. */
export function buildFolderManifest(dir) {
  const files = listFolder(dir).map((e) => {
    const buf = readFileSync(join(dir, e.path));
    return { path: e.path, size: buf.length, sha256: sha256(buf) };
  });
  /* A night counts when its stamp is there: `trio-batch` writes the stamp last. */
  const nights = files
    .map((f) => f.path.split('/'))
    .filter((p) => p.length === 2 && NIGHT.test(p[0]) && p[1] === '.trio-stamp')
    .map((p) => p[0]);
  const digest = sha256(
    files
      .filter(ofNight)
      .map((f) => `${f.path}\0${f.size}\0${f.sha256}\n`)
      .join('')
  );
  return {
    schema: MANIFEST_SCHEMA,
    ruling: 'owner 2026-11-29, board #10208: trio folds on the local NAS only (briefs/TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md §9)',
    source: { kind: 'fold-folder', digest, nights },
    snapshot: `fold-${digest.slice(0, 12)}`,
    totals: { files: files.length, bytes: files.reduce((a, f) => a + f.size, 0) },
    files
  };
}

/** Write the committed index from a fold folder, so that a published digest of a later fold re-resolves.
 *  A folder with fewer nights than the index that is there writes nothing, unless the caller accepts it. */
export function writeFolderIndex({ folder, repo, out = DEFAULT_OUT, allowFewer = false }) {
  const outPath = resolve(repo, out);
  const stop = (reason, eligible = 0) => ({ exit: 2, lines: [], verdict: verdictOf({ status: 'NOT_RUN', eligible, reason, manifestAt: out }) });
  let m;
  try {
    m = buildFolderManifest(folder);
    const files = m.files.filter(ofNight);
    const buf = (f) => readFileSync(join(folder, f.path));
    m = {
      ...m,
      totals: { files: files.length, bytes: files.reduce((a, f) => a + f.size, 0) },
      files: files.map((f) => ({ path: f.path, size: f.size, blob: gitBlobId(buf(f)), sha256: f.sha256 })),
      stamps: stampsOf(files.filter((f) => f.path.endsWith('/.trio-stamp')).map((f) => [f.path, buf(f)]))
    };
  } catch (err) {
    return stop(`could not read the folder: ${err.message}`);
  }
  const nights = m.source.nights;
  if (!nights.length) return stop('the folder holds no stamped night');
  const held = existsSync(outPath) ? Object.keys(JSON.parse(readFileSync(outPath, 'utf8')).stamps ?? {}) : [];
  const lost = held.filter((n) => !nights.includes(n));
  if (lost.length && !allowFewer) return stop(`${lost.length} stamped night(s) of the present index are not in the folder; nothing was written`, m.files.length);
  parseFoldIndex(manifestText(m)); // the reader must accept what this writes
  writeFileSync(outPath, manifestText(m));
  return {
    exit: 0,
    lines: [`✓ wrote ${out}: ${m.files.length} files, ${nights.length} stamped nights, snapshot ${m.snapshot}. The NAS was not touched.`],
    verdict: verdictOf({ status: 'NOT_RUN', eligible: m.files.length, reason: `index only for ${m.snapshot}; the NAS was not examined`, manifestAt: out })
  };
}

/** `LATEST.json` and the manifest it names. → null when no snapshot is named yet; throws on a bad one. */
export function readLatest(dest) {
  const p = join(dest, 'LATEST.json');
  if (!existsSync(p)) return null;
  const latest = JSON.parse(readFileSync(p, 'utf8'));
  if (latest.schema !== LATEST_SCHEMA || !/^fold-[0-9a-f]{12}$/.test(latest.snapshot)) throw new Error('LATEST.json names no fold snapshot');
  const text = readFileSync(join(dest, latest.snapshot, 'MANIFEST.json'), 'utf8');
  if (sha256(text) !== latest.manifestSha256) throw new Error(`the manifest of ${latest.snapshot} differs from the one LATEST.json names`);
  return { snapshot: latest.snapshot, manifest: JSON.parse(text) };
}

/** Copy one fold folder to its snapshot. A file the last snapshot holds becomes a hard link. */
function syncFolder(dir, fresh, dest, last) {
  const snap = join(dest, fresh.snapshot);
  /* A complete snapshot of these folds keeps its own run records: judge it by its own manifest. */
  const done = join(snap, 'MANIFEST.json');
  const manifest = existsSync(done) ? JSON.parse(readFileSync(done, 'utf8')) : fresh;
  if (JSON.stringify(manifest.files.filter(ofNight)) !== JSON.stringify(fresh.files.filter(ofNight))) throw new Error(`the manifest of ${fresh.snapshot} does not hold these folds`);
  const res = { checked: 0, mismatches: [], missing: [], written: 0, linked: 0, present: 0 };
  const held = new Map(last ? last.manifest.files.map((f) => [f.path, f.sha256]) : []);
  for (const row of manifest.files) {
    const file = join(snap, row.path);
    let state = checkFile(file, row);
    if (state === 'ok') res.present++;
    if (state === 'missing' && held.get(row.path) === row.sha256) {
      mkdirSync(dirname(file), { recursive: true });
      try {
        linkSync(join(dest, last.snapshot, row.path), file);
        state = checkFile(file, row);
        if (state === 'ok') res.linked++;
        else state = 'missing'; /* the old copy is damaged: the write below replaces this name only */
      } catch {
        state = 'missing'; /* the share gives no hard link, so the copy below writes the file */
      }
    }
    if (state === 'missing') {
      const buf = readFileSync(join(dir, row.path));
      if (sha256(buf) !== row.sha256) throw new Error(`${row.path} is not the file that the manifest names`);
      writeOnce(file, buf);
      res.written++;
      state = checkFile(file, row); // the re-read IS the measurement
    }
    if (state === 'ok') res.checked++;
    else if (state === 'missing') res.missing.push(row.path);
    else res.mismatches.push(row.path);
  }
  /* THE MANIFEST GOES LAST, and only over a complete copy: a snapshot without one is an unfinished run. */
  if (!res.missing.length && !res.mismatches.length && !existsSync(done)) writeOnce(done, Buffer.from(manifestText(manifest)));
  return { ...res, manifest };
}

/** One folder run. Prints nothing and writes under `dest` only. → { verdict, exit, lines } */
export function runFolder({ folder, dest = DEFAULT_DEST, allowFewer = false }) {
  const lines = [];
  const stop = (status, reason, eligible = 0) => ({ exit: 2, lines, verdict: verdictOf({ status, eligible, reason, manifestAt: join(dest, 'LATEST.json') }) });
  let manifest;
  try {
    manifest = buildFolderManifest(folder);
  } catch (err) {
    return stop('NOT_RUN', `could not read the fold folder: ${err.message}`);
  }
  let eligible = manifest.files.length;
  const nights = manifest.source.nights;
  const before = snapshotNights(folder);
  if (!nights.length) return stop('NOT_RUN', 'the fold folder holds no stamped night, so there is nothing to copy', eligible);
  const why = nasReady(dest);
  if (why) return stop('NOT_RUN', why, eligible);
  let last;
  let r;
  try {
    last = readLatest(dest);
    r = syncFolder(folder, manifest, dest, last);
    manifest = r.manifest;
    eligible = manifest.files.length;
  } catch (err) {
    return stop('UNKNOWN', `the copy stopped: ${err.message}`, eligible);
  }
  const now = new Set(nights);
  const lost = last ? last.manifest.source.nights.filter((n) => !now.has(n)) : [];
  const bad = r.mismatches.length + r.missing.length;
  const moves = !bad && (!lost.length || allowFewer);
  if (moves && (!last || last.snapshot !== manifest.snapshot)) {
    const latest = { schema: LATEST_SCHEMA, snapshot: manifest.snapshot, nights: nights.length, files: eligible, manifestSha256: sha256(manifestText(manifest)) };
    writeOnce(join(dest, 'LATEST.json'), Buffer.from(JSON.stringify(latest, null, 1) + '\n'));
  }
  /* The nights this run walked, held against the folder as it is now: a fold that runs during the copy shows here. */
  const population = populationVerdict(before, snapshotNights(folder), { tool: 'tools/trio-to-nas.mjs', evidence: ['tools/trio-to-nas.mjs'] });
  const rule = ruleLine(population);
  if (rule) lines.push(rule);
  lines.push(`POPULATION ${JSON.stringify(population)}`);
  const result = {
    snapshot: join(dest, manifest.snapshot),
    nights: nights.length,
    nightsLost: lost.length,
    written: r.written,
    linked: r.linked,
    present: r.present,
    mismatches: r.mismatches.length,
    missing: r.missing.length,
    latestMoved: moves
  };
  for (const p of r.mismatches.slice(0, 10)) lines.push(`✗ hash differs: ${p}`);
  for (const p of r.missing.slice(0, 10)) lines.push(`✗ absent on the NAS: ${p}`);
  let status = 'PASS';
  let reason = null;
  if (bad) {
    status = 'FAIL';
    reason = `${bad} NAS file(s) differ from the fold folder or are absent; none was overwritten`;
  } else if (!moves) {
    status = 'SHORTFALL';
    reason = `the fold folder holds ${lost.length} night(s) fewer than ${last.snapshot}, so LATEST.json did not move`;
  }
  lines.push(
    `${status === 'PASS' ? '✓' : '✗'} ${status}: ${r.checked}/${eligible} files of ${nights.length} nights re-read from ${result.snapshot} match` +
      ` (written ${r.written}, linked ${r.linked}, already present ${r.present})`
  );
  /* THE STAMP AUDIT RUNS HERE, where the folds are. Git tracks no fold, so CI has none to audit. The copy
     stays and LATEST.json moves: the audit judges the fold and not the copy. A bad stamp gives exit 1. */
  const audit = verdictFor(auditTree(folder), { dir: 'the fold folder', commit: toolCommit().commit });
  lines.push(JSON.stringify(audit));
  if (audit.status === 'FAIL') lines.push(`✗ stamps: ${audit.reason}`);
  return {
    exit: status === 'PASS' && audit.status === 'PASS' ? 0 : 1,
    lines,
    verdict: verdictOf({ status, eligible, checked: r.checked, result, reason, manifestAt: join(result.snapshot, 'MANIFEST.json') })
  };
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
  const short = manifest.source.commit?.slice(0, 12) ?? manifest.snapshot;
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
  const result = {
    source: manifest.source.commit ?? manifest.source.digest,
    snapshot: join(dest, manifest.snapshot),
    written: r.written,
    present: r.present,
    mismatches: r.mismatches.length,
    missing: r.missing.length
  };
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

    /* ── the folder mode ── */
    const fold = join(base, 'fold');
    const night = (n, body) => {
      mkdirSync(join(fold, n), { recursive: true });
      writeFileSync(join(fold, n, `ECGDex_${n}.node-export.json`), body);
      writeFileSync(join(fold, n, '.trio-stamp'), JSON.stringify({ nodes: ['ECGDex'], exports: { [`ECGDex_${n}.node-export.json`]: sha256(Buffer.from(body)) } }));
    };
    const fdest = join(nas, 'fold-copies');
    const go = (extra) => runFolder({ folder: fold, dest: fdest, ...extra });
    const latest = () => JSON.parse(readFileSync(join(fdest, 'LATEST.json'), 'utf8'));
    mkdirSync(join(fold, '2026-06-12'), { recursive: true });
    writeFileSync(join(fold, '2026-06-12', 'ECGDex_2026-06-12.node-export.json'), 'x');
    const f0 = go();
    ok(f0.exit === 2 && f0.verdict.status === 'NOT_RUN' && !existsSync(fdest), 'folder: no stamped night → NOT_RUN, nothing written');
    night('2026-06-12', 'one');
    night('2026-06-13', 'two');
    const f1 = go();
    ok(f1.exit === 0 && f1.verdict.result.written === 4 && f1.verdict.result.nights === 2, 'folder: first copy writes each file');
    const snap1 = latest().snapshot;
    const pop1 = JSON.parse(f1.lines.find((l) => l.startsWith('POPULATION ')).slice(11));
    ok(pop1.status === 'PASS' && pop1.population.eligible === 2, 'folder: the run reports the nights that it walked');
    ok(f1.verdict.evidence[1] === join(fdest, snap1, 'MANIFEST.json') && latest().nights === 2 && existsSync(join(fdest, snap1, 'MANIFEST.json')), 'folder: LATEST.json names the snapshot');
    ok(!readFileSync(join(fdest, snap1, 'MANIFEST.json'), 'utf8').includes(base), 'folder: the manifest names no host path');
    const f2 = go();
    ok(f2.exit === 0 && f2.verdict.result.present === 4 && f2.verdict.result.written + f2.verdict.result.linked === 0, 'folder: no change → nothing written');
    writeFileSync(join(fold, 'trio-batch-verdicts.json'), 'run 2');
    const f2b = go();
    ok(f2b.exit === 0 && f2b.verdict.population.checked === 4 && latest().snapshot === snap1, 'folder: a new run record alone makes no snapshot');
    night('2026-06-14', 'three');
    const f3 = go();
    const snap2 = latest().snapshot;
    ok(f3.exit === 0 && f3.verdict.result.linked === 4 && f3.verdict.result.written === 3, 'folder: a new night costs only its own files');
    ok(snap2 !== snap1 && existsSync(join(fdest, snap1, '2026-06-12', '.trio-stamp')), 'folder: a new snapshot, and the old one stays');

    // PLANT 3: a damaged file in the last snapshot must not reach the next one through a link.
    writeFileSync(join(fdest, snap2, '2026-06-12', '.trio-stamp'), 'damaged');
    night('2026-06-15', 'four');
    const f4 = go();
    ok(f4.exit === 0 && f4.verdict.result.written === 3, 'plant: a damaged old file is copied again, not linked');
    ok(readFileSync(join(fdest, snap2, '2026-06-12', '.trio-stamp'), 'utf8') === 'damaged', 'plant: the old snapshot is not edited');

    // PLANT 4: a fold folder that lost a night does not become LATEST, unless the caller accepts it.
    const snap3 = latest().snapshot;
    rmSync(join(fold, '2026-06-13'), { recursive: true });
    const f5 = go();
    ok(f5.exit === 1 && f5.verdict.status === 'SHORTFALL' && f5.verdict.result.nightsLost === 1 && latest().snapshot === snap3, 'plant: a lost night → SHORTFALL, LATEST stays');
    ok(go({ allowFewer: true }).exit === 0 && latest().nights === 3, '--allow-fewer-nights moves LATEST');

    // PLANT 5: a manifest that no longer matches LATEST.json stops the run before a copy.
    const cur = join(fdest, latest().snapshot, 'MANIFEST.json');
    writeFileSync(cur, readFileSync(cur, 'utf8') + ' ');
    const f6 = go();
    ok(f6.exit === 2 && f6.verdict.status === 'UNKNOWN' && /differs from the one/.test(f6.verdict.reason), 'plant: an edited manifest → exit 2');
    writeFileSync(cur, readFileSync(cur, 'utf8').trimEnd() + '\n');
    ok(go().exit === 0, 'control: the manifest put back → PASS');

    // PLANT 6: an export that moved under its stamp. The copy passes and the run still exits 1.
    const moved = join(fold, '2026-06-12', 'ECGDex_2026-06-12.node-export.json');
    const movedBytes = readFileSync(moved);
    writeFileSync(moved, 'moved after the stamp');
    const f7 = go();
    ok(f7.exit === 1 && f7.verdict.status === 'PASS' && f7.lines.some((l) => /^✗ stamps: .*export-bytes-moved/.test(l)), 'plant: a byte moved under its stamp → exit 1');
    ok(
      f7.lines.filter((l) => l.startsWith('{')).every((l) => Verdict.validate(JSON.parse(l)).ok !== false),
      'the stamp verdict validates'
    );
    writeFileSync(moved, movedBytes);
    ok(go().exit === 0, 'control: the byte put back → exit 0');

    /* ── the index from a folder ── */
    const index = (extra) => writeFolderIndex({ folder: fold, repo, out: 'index.json', ...extra });
    const indexText = () => readFileSync(join(repo, 'index.json'), 'utf8');
    const i1 = index();
    const read1 = parseFoldIndex(indexText());
    ok(i1.exit === 0 && read1.paths.length === JSON.parse(indexText()).files.length && read1.paths.every((p) => /\/\d{4}-\d{2}-\d{2}\//.test(p)), 'index: it lists the night files and no run record');
    const one = '2026-06-12/ECGDex_2026-06-12.node-export.json';
    ok(read1.blobOf(`${SRC_PATH}/${one}`) === g('hash-object', join(fold, one)).toString().trim(), 'index: the blob id is the one that git gives');
    ok(!indexText().includes(base), 'index: it names no host path');
    ok(run({ repo, dest: fdest, out: 'index.json', mode: 'verify' }).exit === 0, 'index: --verify checks the snapshot of those folds');
    const kept = join(fdest, latest().snapshot, one);
    const bytes = readFileSync(kept);
    rmSync(kept);
    writeFileSync(kept, 'damaged');
    ok(run({ repo, dest: fdest, out: 'index.json', mode: 'verify' }).exit === 1, 'plant: a damaged snapshot file → --verify FAIL');
    writeFileSync(kept, bytes);
    const before = indexText();
    renameSync(join(fold, '2026-06-12'), join(base, 'away'));
    const i2 = index();
    ok(i2.exit === 2 && /1 stamped night/.test(i2.verdict.reason) && indexText() === before, 'plant: a lost night writes no index');
    ok(index({ allowFewer: true }).exit === 0 && indexText() !== before, 'index: the caller can accept the loss');
    renameSync(join(base, 'away'), join(fold, '2026-06-12'));
    ok(index({ folder: join(base, 'nowhere') }).exit === 2 && index({ folder: empty }).verdict.reason === 'the folder holds no stamped night', 'index: no folder or no night → exit 2');

    ok(/not mounted/.test(runFolder({ folder: fold, dest: join(empty, 'x') }).verdict.reason), 'folder: an unmounted share → NOT_RUN by name');
    execFileSync('ln', ['-s', '.trio-stamp', join(fold, '2026-06-12', 'link')]);
    ok(go().verdict.status === 'NOT_RUN', 'folder: a symlink → NOT_RUN');
    ok(runFolder({ folder: join(base, 'nowhere'), dest: fdest }).exit === 2, 'folder: an absent folder → exit 2');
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
      valued: ['--commit', '--dest', '--out', '--folder'],
      boolean: ['--allow-fewer-nights', '--verify', '--manifest-only', '--json', '--selftest', '--verdict-sample']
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
  /* Each mode refuses the flags of the other, so a flag that does nothing never reads as obeyed. */
  const folderIndex = has('--folder') && has('--manifest-only');
  const folderOnly = ['--allow-fewer-nights'].filter(has);
  const commitOnly = ['--verify', '--commit', ...(folderIndex ? ['--dest'] : ['--manifest-only', '--out'])].filter(has);
  if (has('--folder') ? commitOnly.length : folderOnly.length) {
    console.error(has('--folder') ? `✗ ${TOOL}: --folder does not take ${commitOnly.join(', ')}` : `✗ ${TOOL}: ${folderOnly[0]} needs --folder`);
    process.exit(2);
  }
  const mode = has('--verify') ? 'verify' : has('--manifest-only') ? 'manifest-only' : 'copy';
  /* The manifest lands in the checkout this run stands in, never in the tree the tool file came from. */
  const commitRun = () =>
    run({
      repo: mode === 'verify' ? ROOT : writeRootOrDie(import.meta.url),
      commit: val('--commit', 'origin/main'),
      dest: val('--dest', DEFAULT_DEST),
      out: val('--out', DEFAULT_OUT),
      mode
    });
  const folderRun = () =>
    folderIndex
      ? writeFolderIndex({ folder: resolve(val('--folder')), repo: writeRootOrDie(import.meta.url), out: val('--out', DEFAULT_OUT), allowFewer: has('--allow-fewer-nights') })
      : runFolder({ folder: resolve(val('--folder')), dest: val('--dest', DEFAULT_DEST), allowFewer: has('--allow-fewer-nights') });
  const r = has('--folder') ? folderRun() : commitRun();
  if (has('--json')) console.log(JSON.stringify(r.verdict));
  else {
    for (const l of r.lines) console.log(l);
    if (r.verdict.reason) console.log(`  ${r.verdict.status}: ${r.verdict.reason}`);
    console.log(JSON.stringify(r.verdict));
  }
  process.exit(r.exit);
}
