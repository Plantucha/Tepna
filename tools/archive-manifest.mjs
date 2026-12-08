#!/usr/bin/env node
/* Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ════════════════════════════════════════════════════════════════════════
 * archive-manifest — a hash manifest for every archived capture night, written
 * at copy time on the rig.
 *
 *   node tools/archive-manifest.mjs write --night 2026-10-30   # hash source + copy, compare, write manifest
 *   node tools/archive-manifest.mjs verify --night 2026-10-30  # re-hash the copy against its manifest
 *   node tools/archive-manifest.mjs sync-manifests             # manifest every archived night that lacks one
 *   node tools/archive-manifest.mjs --json                     # (with a mode) one tepna.verdict/1 on stdout
 *   node tools/archive-manifest.mjs --selftest                 # temp-dir tests of the rules below
 *
 * WHY (owner infra item 3a, Kestrel ruling #2507, brief INFRA-STATE-2026-10-31).
 * The archive pull (capture-host/deploy/archive-pull.sh) copies vigil nights to
 * the Synology with rsync and verifies nothing: the copy's goodness was a
 * count, and counts lie quietly — on 2026-10-31 the archive held 53 of vigil's
 * 54 files for 2026-10-29 and nobody knew. This tool is step zero of the
 * replication item, split by Kestrel: 3a writes a per-file sha256 manifest at
 * copy time, from the SOURCE (vigil, read-only over ssh), and only writes it
 * when the copy matches the source exactly. 3b, the seal check, waits for
 * capture-host seal phase B and is not claimed here.
 *
 * Rules:
 *   - A manifest certifies exact equality. A file absent from the copy, a
 *     file that differs, and a file the copy holds beyond the source each
 *     fail. On any of them, write nothing, name the paths, exit 1.
 *   - Manifests live in the rig's state dir,
 *     ~/.local/state/tepna-archive-manifests/<night>.json (override:
 *     TEPNA_ARCHIVE_MANIFEST_DIR). The archive tree on the Synology is
 *     read-only to the pull user, and a manifest is the rig's own record of
 *     what it verified. A night directory stays byte-identical to its source.
 *   - sync-manifests is idempotent and resumable. It skips nights that have a
 *     manifest, skips the current date (the night is not settled), and labels
 *     every manifest with its basis: copy-time-source, or copy-only-backfill
 *     when the source no longer holds the night and the copy itself is the
 *     baseline of record. A backfill proves future integrity, never copy-time
 *     correctness, and says so in the manifest.
 *   - Exclusions match the pull: *.part and *.tmp are never hashed.
 *   - A dest under /mnt/ that is not a mountpoint is NOT_RUN (exit 2), never a
 *     silent write to the wrong disk — the same guard the pull's drop-in uses.
 *
 * Exit codes: 0 ok · 1 mismatch or failure · 2 NOT_RUN (prerequisite absent).
 * RSS stays flat: files are hashed as streams, one at a time.
 *
 * JUDGE-ROOT READING (2026-11-15, brief WRITE-ROOT-ADOPTION §6.4): THIS TOOL JUDGES NO TREE. The one
 * child it spawns asks `git rev-parse` for a commit stamp at the tool root, and that stamp names the code
 * which produced the verdict, so it is right in the checkout of the tool itself. The judge-root wrapper is
 * not owed here, and `tools/write-root-adoption.json` carries the row under `arms.judge.exempt`.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotNights } from './corpus-scope-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

const argv = process.argv.slice(2);
const ARGV_SPEC = { boolean: ['--selftest', '--json'], valued: ['--night'], positional: true };
const NIGHT_RE = /^\d{4}-\d{2}-\d{2}$/;
const EXCLUDED = (name) => name.endsWith('.part') || name.endsWith('.tmp');

function gitHead() {
  try {
    return createRequire(import.meta.url)('node:child_process')
      .execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
      .trim();
  } catch {
    return 'unknown';
  }
}

/* The low of report 429, verified on `origin/main` 2026-12-08: `excluded` was the literal 0 and
   `eligible` was a copy of `checked`, so the population could not move whatever the run left out.
   `excluded` is now a PARAMETER, and the equality `checked + excluded = eligible` holds over the real
   two sets. A1 of the same report asked a second question of this object: a PASS counted nights whose
   bytes the run never read. So the result names the KIND of each check — `hashed`, `certificateAccepted`
   and `selfCertified` — and a reader can no longer take `checked` for a count of hashed nights. */
export function verdictOf({
  status,
  findings,
  checked,
  reason,
  tolerated = [],
  classes = null,
  newlyManifested = null,
  excluded = 0,
  hashed = null,
  certificateAccepted = null,
  selfCertified = null
}) {
  const v = Verdict.make({
    gate: 'archive-manifest',
    status,
    population: { checked, eligible: checked + excluded, excluded },
    criterion: { name: 'blocking-findings', threshold: 0, unit: 'findings', direction: 'eq' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            findings,
            tolerated,
            classes: classes ?? emptyClasses(),
            failedTransientScopes: [],
            ...(Number.isInteger(newlyManifested) ? { newlyManifested } : {}),
            ...(Number.isInteger(hashed) ? { hashed } : {}),
            ...(Number.isInteger(certificateAccepted) ? { certificateAccepted } : {}),
            ...(Number.isInteger(selfCertified) ? { selfCertified } : {})
          },
    evidence: ['tools/archive-manifest.mjs'],
    reason: reason ?? (status === 'FAIL' ? findings.join('; ') : null),
    producedBy: { tool: 'tools/archive-manifest.mjs', commit: gitHead() },
    at: new Date().toISOString()
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`archive-manifest produced an invalid verdict: ${check.errors.join('; ')}`);
  return v;
}

/* ── hashing ──────────────────────────────────────────────────────────── */

export async function hashFile(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

/* A2 of report 429, verified on `origin/main` 2026-12-08. The size came from `stat` and the digest
   from a SECOND read of the same path. A file still growing between the two yields a record whose
   `bytes` and `sha256` describe different byte strings, and neither describes the settled file.
   So the pair now comes from ONE settled observation: stat, hash, stat again, and compare.
   A moving file RETRIES once, then REFUSES BY NAME. `bytes: null` is the wrong answer here, because
   a null would travel into the manifest as a measured absence and a reader cannot certify bytes it
   never saw settle (§∅). A refusal names the path, and the caller decides what to do with the night. */
export async function hashSettledFile(path, rel, attempts = 2, io = null) {
  /* `io` is a seam for the selftest ALONE: a growing file cannot be planted on a real disk without a
     race, so the two stats and the digest arrive through one injectable pair. Every caller uses the
     default, and a leg below asserts the real pair reads a real file. */
  const rd = io || { stat, hashFile };
  let moved = null;
  for (let i = 0; i < attempts; i++) {
    const before = await rd.stat(path);
    const sha256 = await rd.hashFile(path);
    const after = await rd.stat(path);
    if (before.size === after.size && before.mtimeMs === after.mtimeMs) return { path: rel, bytes: after.size, sha256 };
    moved = `${rel}: ${before.size} → ${after.size} bytes while it was hashed, so the size and the digest describe different bytes`;
  }
  throw new Error(`refusing to certify a file in motion after ${attempts} read(s) — ${moved}`);
}

export async function hashLocalTree(root) {
  const out = [];
  async function walk(dir, rel) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (EXCLUDED(e.name)) continue;
      const p = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(p, r);
      else if (e.isFile()) out.push(await hashSettledFile(p, r));
    }
  }
  await walk(root, '');
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const REMOTE_WALKER = `
import hashlib, json, os, sys
root = sys.argv[1]
if not os.path.isdir(root):
    sys.exit('not a directory: ' + root)
for dirpath, dirnames, filenames in os.walk(root):
    dirnames.sort()
    for name in sorted(filenames):
        if name.endswith('.part') or name.endswith('.tmp'):
            continue
        p = os.path.join(dirpath, name)
        rel = os.path.relpath(p, root).replace(os.sep, '/')
        # A2 of report 429: the size read AFTER the hash describes other bytes when the file grew.
        # One settled observation, a retry, then a refusal that names the path.
        for attempt in (1, 2):
            before = os.stat(p)
            h = hashlib.sha256()
            with open(p, 'rb') as f:
                for chunk in iter(lambda: f.read(1 << 20), b''):
                    h.update(chunk)
            after = os.stat(p)
            if (before.st_size, before.st_mtime_ns) == (after.st_size, after.st_mtime_ns):
                print(json.dumps({'path': rel, 'bytes': after.st_size, 'sha256': h.hexdigest()}))
                break
        else:
            sys.exit('refusing to certify a file in motion after 2 read(s): ' + rel)
`;

export function hashRemoteTree(host, root) {
  if (!/^[\w./-]+$/.test(root)) throw new Error(`refusing shell-unsafe source root: ${root}`);
  // The walker travels base64-encoded through a plain pipeline. Two plainer
  // routes failed in the field: a multi-line -c argument is mangled when ssh
  // flattens argv into one remote shell line, and a script streamed on the
  // ssh channel's stdin stalled sessions past every timeout (2026-10-31).
  const b64 = Buffer.from(REMOTE_WALKER).toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'ssh',
      ['-F', join(homedir(), '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, `echo ${b64} | base64 -d | python3 - ${root}`],
      { timeout: 240000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || '').trim() || err.message;
          return reject(new Error(`ssh hash of ${host}:${root} failed [exit ${err.code ?? '?'}]: ${detail.slice(0, 300)}`));
        }
        const out = stdout
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
        resolve(out.sort((a, b) => (a.path < b.path ? -1 : 1)));
      }
    );
  });
}

/* ── the finding taxonomy ─────────────────────────────────────────────── */

// A night-level derived artifact is a verdict or a summary the capture-host
// writes beside the raw streams, and rewrites whenever it re-judges the night.
// The rule is declared, never inferred from the stream name: a path at the
// night root whose basename carries no underscore, spells its stem in
// capitals, digits and hyphens, and ends in .json or .jsonl. Every raw
// capture file carries a device prefix and an underscore, so no raw name
// reaches this set. An unrecognised name reads RAW, which fails closed: a new
// artifact turns benign only when someone declares it here.
export function isDerivedNightArtifact(path) {
  if (path.includes('/') || path.includes('_')) return false;
  return /^[A-Z0-9][A-Z0-9-]*\.(json|jsonl)$/.test(path);
}

// Six classes, and two of them break a certificate. The archive is
// append-only by contract (capture-host/deploy/archive-pull.sh states no
// --delete, ever), while the source prunes an empty stream, retires a copied
// night and re-judges a night after the copy. So a copy that holds more than
// the source, and a derived verdict the box rewrote, are both the pair
// working as designed. A raw byte that differs, and a source file the copy
// never took, are not.
export const BLOCKING_CLASSES = ['missing-in-copy', 'differs-raw'];
export const TOLERATED_CLASSES = ['extra-renamed', 'extra-empty', 'extra-bytes', 'differs-derived'];
export const ALL_CLASSES = [...BLOCKING_CLASSES, ...TOLERATED_CLASSES];

export function findingClasses(cmp) {
  return {
    'missing-in-copy': cmp.missing.length,
    'differs-raw': cmp.differRaw.length,
    'extra-renamed': cmp.extraRenamed.length,
    'extra-empty': cmp.extraEmpty.length,
    'extra-bytes': cmp.extraBytes.length,
    'differs-derived': cmp.differDerived.length
  };
}

export function emptyClasses() {
  return Object.fromEntries(ALL_CLASSES.map((c) => [c, 0]));
}

export function blockingFindings(night, cmp) {
  return [...cmp.missing.map((p) => `${night}: missing in copy: ${p}`), ...cmp.differRaw.map((p) => `${night}: differs: ${p}`)];
}

export function toleratedFindings(night, cmp) {
  return [
    ...cmp.extraRenamed.map((e) => `${night}: extra in copy, the source holds these bytes at another path: ${e.path} was renamed to ${e.sourcePath}`),
    ...cmp.extraEmpty.map((p) => `${night}: extra in copy, zero bytes: ${p}`),
    ...cmp.extraBytes.map((p) =>
      cmp.extraBytesContentMatch.includes(p) ? `${night}: extra in copy, carries bytes the source also holds, and no rename is provable: ${p}` : `${night}: extra in copy, carries bytes: ${p}`
    ),
    ...cmp.differDerived.map((p) => `${night}: differs, derived verdict: ${p}`)
  ];
}

// A capture file whose stream never wrote a sample is a header and nothing
// else, so the same 33 to 243 bytes repeat across sessions and across streams.
// A re-stamp, by contrast, moves the 14-digit stamp and holds the rest of the
// name. This rule blanks every 14-digit run so a caller can ask whether two
// paths are one name under two stamps.
export function stampBlankedPath(path) {
  return path.replace(/\d{14}/g, '<stamp>');
}

/* ── the pure comparison ──────────────────────────────────────────────── */

export function compareTrees(source, dest) {
  const sMap = new Map(source.map((f) => [f.path, f]));
  const dMap = new Map(dest.map((f) => [f.path, f]));
  const missing = [];
  const differ = [];
  const extra = [];
  for (const [p, sf] of sMap) {
    const df = dMap.get(p);
    if (!df) missing.push(p);
    else if (df.sha256 !== sf.sha256 || df.bytes !== sf.bytes) differ.push(p);
  }
  for (const p of dMap.keys()) if (!sMap.has(p)) extra.push(p);
  // A re-stamp is a rename, and a rename is not a file the copy gained. The
  // source's own hashes already say so, so this costs no second read: an extra
  // path whose bytes sit in the source under a different name was renamed
  // there after the copy. Measured 2026-11-06 on one night: a ring session's
  // 11 files carried a device-clock correction of 15:10:00, so the box holds
  // the corrected stamp and the append-only copy keeps the first one.
  // The byte count must be non-zero. Every empty file shares one sha256, so a
  // zero-byte extra would match any zero-byte source file and read as a
  // rename it never was.
  // A content match alone proves no rename either. Measured 2026-11-07 over
  // the rig's 92 manifests: 62 nights hold a content-identical group whose
  // names differ only in the 14-digit stamp, 1588 files in all, and every such
  // group's largest member reads 33 to 243 bytes. So a rename must pass two
  // tests. The paths agree once stampBlankedPath blanks their stamps, and the
  // source match is unique — two stamps of one name carrying one byte string
  // name no single origin. A content match that fails either test keeps its
  // own tolerated line, which names no source path.
  const srcByBytes = new Map();
  for (const f of source) {
    if (f.bytes === 0) continue;
    const k = `${f.sha256}:${f.bytes}`;
    const held = srcByBytes.get(k);
    if (held) held.push(f.path);
    else srcByBytes.set(k, [f.path]);
  }
  const srcByContent = (p) => {
    const df = dMap.get(p);
    if (df.bytes === 0) return [];
    return srcByBytes.get(`${df.sha256}:${df.bytes}`) ?? [];
  };
  const renamedSource = (p) => {
    const blanked = stampBlankedPath(p);
    const named = srcByContent(p).filter((q) => stampBlankedPath(q) === blanked);
    return named.length === 1 ? named[0] : null;
  };
  const extraRenamed = extra
    .filter((p) => renamedSource(p) !== null)
    .map((p) => ({ path: p, sourcePath: renamedSource(p) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const extraEmpty = extra.filter((p) => dMap.get(p).bytes === 0);
  const extraBytes = extra.filter((p) => dMap.get(p).bytes !== 0 && renamedSource(p) === null);
  const extraBytesContentMatch = extraBytes.filter((p) => srcByContent(p).length > 0);
  const differDerived = differ.filter((p) => isDerivedNightArtifact(p));
  const differRaw = differ.filter((p) => !isDerivedNightArtifact(p));
  return {
    missing: missing.sort(),
    differ: differ.sort(),
    extra: extra.sort(),
    extraRenamed,
    extraEmpty: extraEmpty.sort(),
    extraBytes: extraBytes.sort(),
    extraBytesContentMatch: extraBytesContentMatch.sort(),
    differDerived: differDerived.sort(),
    differRaw: differRaw.sort()
  };
}

// The strict reading, kept for a caller that wants exact equality in both
// directions. The modes below bind FAIL to `blockingFindings` instead, because
// an append-only archive against a pruning source can never read exactly
// equal. See BLOCKING_CLASSES above.
export function treeFindings(night, cmp) {
  return [...cmp.missing.map((p) => `${night}: missing in copy: ${p}`), ...cmp.differ.map((p) => `${night}: differs: ${p}`), ...cmp.extra.map((p) => `${night}: extra in copy: ${p}`)];
}

export function buildManifest({ night, basis, source, files, tolerated = null }) {
  return {
    kind: 'tepna.archive-manifest/1',
    night,
    basis,
    written_at: new Date().toISOString(),
    source,
    file_count: files.length,
    total_bytes: files.reduce((a, f) => a + f.bytes, 0),
    tolerated,
    files
  };
}

// The tolerated block is provenance, never a licence. A verify classifies the
// copy again by the same rule, so a path listed here earns nothing by sitting
// here.
export function toleratedBlock(cmp) {
  return {
    'extra-renamed': cmp.extraRenamed,
    'extra-empty': cmp.extraEmpty,
    'extra-bytes': cmp.extraBytes,
    'extra-bytes-content-match': cmp.extraBytesContentMatch,
    'differs-derived': cmp.differDerived
  };
}

// A manifest certifies the files it lists, so a manifest that lists none
// certifies nothing. Measured 2026-11-08 on the rig: the 2026-10-31 night
// carried a `copy-only-backfill` manifest with `file_count: 0`, written while
// the pull's destination refused every write, and that night now holds 93
// files in the copy. A `verify` against such a manifest holds 0 baseline files
// against 93 in the copy, reads all 93 as extras, and returns PASS — success
// reported about a copy it never examined. So a zero-file manifest is an
// ABSENT baseline (§∅), never a clean one, and all three modes below read it
// as absent.
export function certifiesNothing(manifest) {
  return !manifest || !Array.isArray(manifest.files) || manifest.files.length === 0;
}

/* ── environment ──────────────────────────────────────────────────────── */

function parseSrc() {
  const src = process.env.TEPNA_ARCHIVE_SRC || 'vigil:/srv/tepna/captures/';
  const m = src.match(/^([A-Za-z0-9_.-]+):(.+?)\/?$/);
  if (m && !src.startsWith('/')) return { host: m[1], root: m[2] };
  return { host: null, root: src.replace(/\/?$/, '') };
}

function destRoot() {
  return (process.env.TEPNA_ARCHIVE_DEST || join(homedir(), 'Tepna', 'uploads', 'vigil-archive', 'captures')).replace(/\/?$/, '');
}

async function isMountpoint(path) {
  return new Promise((resolve) => {
    execFile('mountpoint', ['-q', path], (err) => resolve(!err));
  });
}

async function destUsable(dest) {
  try {
    await access(dest);
  } catch {
    return `archive dest does not exist: ${dest}`;
  }
  if (dest.startsWith('/mnt/') && !(await isMountpoint(dest.split('/').slice(0, 3).join('/')))) {
    return `archive dest is not a mountpoint: ${dest}`;
  }
  return null;
}

// 'yes' | 'no' | 'error' — an ssh transport failure is not evidence that the
// night is absent, and the two are never reported as one.
async function probeSourceNight(src, night) {
  if (src.host) {
    return new Promise((resolve) => {
      execFile('ssh', ['-F', join(homedir(), '.ssh', 'config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', src.host, 'test', '-d', `${src.root}/${night}`], (err) => {
        if (!err) return resolve('yes');
        // ssh returns the remote exit status: 1 is the remote test saying
        // the directory is absent; 255 is ssh itself failing (route, auth).
        resolve(err.code === 1 ? 'no' : 'error');
      });
    });
  }
  try {
    await access(join(src.root, night));
    return 'yes';
  } catch {
    return 'no';
  }
}

async function hashSourceNight(src, night) {
  return src.host ? hashRemoteTree(src.host, `${src.root}/${night}`) : hashLocalTree(join(src.root, night));
}

/* ── modes ────────────────────────────────────────────────────────────── */

function manifestDir() {
  return process.env.TEPNA_ARCHIVE_MANIFEST_DIR || join(homedir(), '.local', 'state', 'tepna-archive-manifests');
}

async function writeManifest(manifest) {
  const dir = manifestDir();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${manifest.night}.json`), JSON.stringify(manifest, null, 1) + '\n');
}

async function readManifest(night) {
  try {
    return JSON.parse(await readFile(join(manifestDir(), `${night}.json`), 'utf8'));
  } catch {
    return null;
  }
}

async function doWrite(night, { quiet = false } = {}) {
  const dest = destRoot();
  const unusable = await destUsable(dest);
  if (unusable) return { status: 'NOT_RUN', reason: unusable, findings: [], checked: 0 };
  const src = parseSrc();
  const probe = await probeSourceNight(src, night);
  if (probe === 'error') {
    return { status: 'NOT_RUN', reason: `source unreachable over ssh: ${src.host}`, findings: [], checked: 0 };
  }
  if (probe === 'no') {
    return { status: 'FAIL', reason: `source night not found: ${night}`, findings: [`${night}: source missing`] };
  }
  const sourceFiles = await hashSourceNight(src, night);
  // An existing source night that holds no file gives nothing to certify. It
  // reads NOT_RUN rather than a manifest of zero files, so a later sync revisits
  // the night instead of trusting an empty certificate.
  if (!sourceFiles.length) {
    return { status: 'NOT_RUN', reason: `source night holds no file: ${night}`, findings: [], checked: 0 };
  }
  const destFiles = await hashLocalTree(join(dest, night));
  const cmp = compareTrees(sourceFiles, destFiles);
  const bad = blockingFindings(night, cmp);
  const tolerated = toleratedFindings(night, cmp);
  const classes = findingClasses(cmp);
  if (bad.length) return { status: 'FAIL', findings: bad, tolerated, classes, checked: 1 };
  const manifest = buildManifest({
    night,
    basis: 'copy-time-source',
    source: src.host ? `${src.host}:${src.root}` : src.root,
    files: sourceFiles,
    tolerated: toleratedBlock(cmp)
  });
  await writeManifest(manifest);
  if (!quiet) {
    console.log(`${night}: manifest written · ${manifest.file_count} files · ${manifest.total_bytes} bytes · basis copy-time-source`);
    for (const line of tolerated) console.log(`  tolerated · ${line}`);
  }
  return { status: 'PASS', findings: [], tolerated, classes, checked: 1, manifest };
}

async function doVerify(night, { quiet = false } = {}) {
  const dest = destRoot();
  const unusable = await destUsable(dest);
  if (unusable) return { status: 'NOT_RUN', reason: unusable, findings: [], checked: 0 };
  const manifest = await readManifest(night);
  if (!manifest) return { status: 'FAIL', findings: [`${night}: no manifest`], checked: 1 };
  if (certifiesNothing(manifest)) {
    return { status: 'NOT_RUN', reason: `the manifest for ${night} lists no file, so it certifies nothing`, findings: [], checked: 0 };
  }
  const destFiles = await hashLocalTree(join(dest, night));
  const cmp = compareTrees(manifest.files, destFiles);
  const bad = blockingFindings(night, cmp);
  const tolerated = toleratedFindings(night, cmp);
  const classes = findingClasses(cmp);
  if (bad.length) return { status: 'FAIL', findings: bad, tolerated, classes, checked: 1 };
  if (!quiet) {
    console.log(`${night}: verified · ${manifest.file_count} files match the manifest`);
    for (const line of tolerated) console.log(`  tolerated · ${line}`);
  }
  return { status: 'PASS', findings: [], tolerated, classes, checked: 1 };
}

/* The mapping A3 of report 429 asked for, as a pure rule so a leg can pin all four arms. A blocking
   finding outranks a moved population, because a finding names a certificate that missed. */
export function syncStatus(findingCount, populationStatus) {
  if (findingCount) return 'FAIL';
  if (populationStatus === 'PASS') return 'PASS';
  return populationStatus === 'NOT_RUN' ? 'UNKNOWN' : 'SHORTFALL';
}

async function doSync() {
  const dest = destRoot();
  const unusable = await destUsable(dest);
  if (unusable) return { status: 'NOT_RUN', reason: unusable, findings: [], checked: 0 };
  const src = parseSrc();
  const popBefore = snapshotNights(dest);
  /* LOCAL getters on purpose: a night directory name is a floating local date, so "today" is the
     local civil date of the host that captures and syncs it (Clock Contract §4). */
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const entries = await readdir(dest, { withFileTypes: true });
  const allNights = entries
    .filter((e) => e.isDirectory() && NIGHT_RE.test(e.name))
    .map((e) => e.name)
    .sort();
  const nights = allNights.filter((n) => n < today);
  /* The sweep DOES leave nights out: every night that has not settled, today's among them. Those are
     the exclusion this verdict owes a reader, and they are why `excluded` is no longer a literal 0. */
  const unsettled = allNights.filter((n) => n >= today);
  /* An archive with no settled night gives the run nothing to examine: NOT_RUN with the reason, never a
     PASS over zero (Tern batch 21 F2). */
  if (!nights.length)
    return {
      status: 'NOT_RUN',
      reason: `the archive at ${dest} holds no settled night, so there is nothing to certify (${unsettled.length} night(s) have not settled)`,
      findings: [],
      checked: 0,
      excluded: unsettled.length
    };
  const findings = [];
  const tolerated = [];
  const classes = emptyClasses();
  /* `checked` is the archive this run examined: every settled night, whether its manifest already stood
     or this run wrote it. The nights written now are `newlyManifested`. Before, `checked` counted only the
     new manifests, so the steady state (all nights manifested) was a PASS over 0 and `verdictOf` threw. */
  const checked = nights.length;
  let newlyManifested = 0;
  /* A1 of report 429: a night that already holds a manifest leaves the loop before any copy is read,
     and the archive-wide PASS still counted it. The count stays, because a run that reads a standing
     certificate and accepts it HAS examined that night. What was absent is the KIND of examination, so
     the three tallies below travel into the verdict and the PASS no longer reads as "every night
     hashed". `certificateAccepted` is the set whose bytes this run never read. */
  let hashed = 0;
  let certificateAccepted = 0;
  let selfCertified = 0;
  for (const night of nights) {
    const have = await readManifest(night);
    if (have && !certifiesNothing(have)) {
      certificateAccepted++;
      continue;
    }
    const probe = await probeSourceNight(src, night);
    if (probe === 'error') {
      findings.push(`${night}: source unreachable over ssh; manifest deferred`);
    } else if (probe === 'yes') {
      const r = await doWrite(night);
      hashed++;
      if (r.status === 'PASS') newlyManifested++;
      tolerated.push(...(r.tolerated || []));
      for (const c of ALL_CLASSES) classes[c] += r.classes?.[c] || 0;
      if (r.status !== 'PASS') findings.push(...(r.findings || [`${night}: ${r.reason || r.status}`]));
    } else {
      const destFiles = await hashLocalTree(join(dest, night));
      if (!destFiles.length) {
        findings.push(`${night}: the copy holds no file and the source no longer holds the night, so there is no baseline to certify`);
        continue;
      }
      /* The second medium of report 429 A1: this manifest certifies the copy AGAINST ITSELF, because
         the source no longer holds the night. The provenance already says so in `basis`, and the
         verdict said nothing, so the night read as certified. A source that is gone is reduced
         COVERAGE and not a discontinuity, so this ANNOTATES and the run still scores (owner ruling
         2026-09-17). `selfCertified` carries the count, and `tolerated` names the night. */
      const manifest = buildManifest({ night, basis: 'copy-only-backfill', source: null, files: destFiles });
      await writeManifest(manifest);
      hashed++;
      selfCertified++;
      tolerated.push(`${night}: certified against the copy alone, because the source no longer holds the night`);
      newlyManifested++;
      console.log(`${night}: manifest written · ${manifest.file_count} files · basis copy-only-backfill · self-certified`);
    }
  }
  const population = populationVerdict(popBefore, snapshotNights(dest), { tool: 'tools/archive-manifest.mjs', evidence: ['tools/archive-manifest.mjs'] });
  console.error(`population: ${popBefore.n} archived night(s) · movement ${population.status}${population.reason ? ` — ${population.reason}` : ''}`);
  console.log(`sync-manifests: ${nights.length} settled nights · ${newlyManifested} newly manifested · ${findings.length} blocking finding(s) · ${tolerated.length} tolerated`);
  // Print every class, including the ones that hold zero, so a reader sees
  // which classes this run examined rather than which ones it happened to hit.
  console.log(`classes: ${ALL_CLASSES.map((c) => `${c}=${classes[c]}`).join(' · ')}`);
  console.log(`checks: hashed=${hashed} · certificate-accepted=${certificateAccepted} · self-certified=${selfCertified} · excluded-unsettled=${unsettled.length}`);
  /* A3 of report 429: the movement printed to stderr and the status read `findings.length` alone, so a
     night added or removed mid-run left the tool at PASS and the CLI exited 0. The movement now
     DECIDES. A blocking finding still outranks it, because a finding names a certificate that missed
     and the movement names a population this run could not hold still. A failed snapshot is UNKNOWN
     rather than SHORTFALL: the run cannot tell a stable population from a moved one. */
  const status = syncStatus(findings.length, population.status);
  const moved = population.status !== 'PASS';
  const movedReason = moved ? `the archived night population moved while this run certified it: ${population.reason || population.status}` : null;
  return {
    status,
    reason: findings.length ? null : movedReason,
    findings,
    tolerated,
    classes,
    checked,
    excluded: unsettled.length,
    hashed,
    certificateAccepted,
    selfCertified,
    newlyManifested,
    population
  };
}

/* ── selftest ─────────────────────────────────────────────────────────── */

export async function selftest() {
  const { chmod, mkdtemp, writeFile: wf, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  let ran = 0;
  const fail = [];
  const t = (name, cond) => {
    ran++;
    if (!cond) fail.push(name);
  };
  const base = await mkdtemp(join(tmpdir(), 'archman-'));
  try {
    const srcRoot = join(base, 'src');
    const dest = join(base, 'dest');
    const night = '2026-01-02';
    await mkdir(join(srcRoot, night, 'sub'), { recursive: true });
    await mkdir(join(dest, night, 'sub'), { recursive: true });
    await wf(join(srcRoot, night, 'a.bin'), Buffer.alloc(1000, 7));
    await wf(join(srcRoot, night, 'sub', 'b.bin'), Buffer.alloc(50, 9));
    await wf(join(srcRoot, night, 'growing.part'), Buffer.alloc(10, 1));
    for (const f of ['a.bin', 'sub/b.bin']) {
      const data = await readFile(join(srcRoot, night, f));
      await wf(join(dest, night, f), data);
    }
    process.env.TEPNA_ARCHIVE_SRC = srcRoot;
    process.env.TEPNA_ARCHIVE_DEST = dest;
    process.env.TEPNA_ARCHIVE_MANIFEST_DIR = join(base, 'manifests');

    const r1 = await doWrite(night, { quiet: true });
    t('write passes on identical trees', r1.status === 'PASS');
    const man = await readManifest(night);
    t('manifest exists with source basis', !!man && man.basis === 'copy-time-source');
    t('manifest excludes .part files', !!man && man.file_count === 2);
    t('manifest hashes match sha256 of content', !!man && man.files.find((f) => f.path === 'a.bin')?.sha256 === (await hashFile(join(srcRoot, night, 'a.bin'))));

    const v1 = await doVerify(night, { quiet: true });
    t('verify passes on untouched copy', v1.status === 'PASS');

    await wf(join(dest, night, 'a.bin'), Buffer.alloc(1000, 8));
    const v2 = await doVerify(night, { quiet: true });
    t('verify fails on a corrupted copy file', v2.status === 'FAIL' && v2.findings.some((f) => f.includes('a.bin')));

    const night2 = '2026-01-03';
    await mkdir(join(srcRoot, night2), { recursive: true });
    await mkdir(join(dest, night2), { recursive: true });
    await wf(join(srcRoot, night2, 'only-source.bin'), Buffer.alloc(10, 3));
    const r2 = await doWrite(night2, { quiet: true });
    t('write refuses when the copy is missing a file', r2.status === 'FAIL' && (await readManifest(night2)) === null);

    const cmp = compareTrees(
      [{ path: 'x', bytes: 1, sha256: 'a' }],
      [
        { path: 'x', bytes: 1, sha256: 'a' },
        { path: 'y', bytes: 2, sha256: 'b' }
      ]
    );
    t('compareTrees reports an extra file', cmp.extra.length === 1 && cmp.missing.length === 0 && cmp.differ.length === 0);
    t('an extra file fails exact equality', treeFindings('n', cmp).length === 1 && treeFindings('n', cmp)[0] === 'n: extra in copy: y');
    t('compareTrees splits an extra file by its byte count', cmp.extraBytes.length === 1 && cmp.extraEmpty.length === 0);
    const cmpE = compareTrees(
      [{ path: 'x', bytes: 1, sha256: 'a' }],
      [
        { path: 'x', bytes: 1, sha256: 'a' },
        { path: 'z', bytes: 0, sha256: 'e' }
      ]
    );
    t('a zero-byte extra reads as extra-empty', cmpE.extraEmpty.length === 1 && cmpE.extraBytes.length === 0);
    t('an extra file is no blocking finding', blockingFindings('n', cmp).length === 0 && toleratedFindings('n', cmp).length === 1);

    // The derived-name rule, with a control for every clause it tests.
    t('a night-root verdict reads derived', isDerivedNightArtifact('QC-SUMMARY.json') && isDerivedNightArtifact('LOSS-VERDICT-WITHDRAWN.jsonl'));
    t('a device stream carries an underscore and reads raw', !isDerivedNightArtifact('Polar_H10_AABB_ECG.txt.meta.json'));
    t('a verdict below the night root reads raw', !isDerivedNightArtifact('sub/QC-SUMMARY.json'));
    t('a lower-case name reads raw', !isDerivedNightArtifact('status.json'));
    t('an unrecognised extension reads raw', !isDerivedNightArtifact('QC-SUMMARY.bin'));
    t(
      'a differing derived name leaves the raw class empty',
      findingClasses(compareTrees([{ path: 'QC-SUMMARY.json', bytes: 2, sha256: 'a' }], [{ path: 'QC-SUMMARY.json', bytes: 2, sha256: 'b' }]))['differs-derived'] === 1
    );
    t('every class is published, including the empty ones', Object.keys(emptyClasses()).length === 6 && ALL_CLASSES.every((c) => emptyClasses()[c] === 0));

    // A re-stamp: the copy holds the source's bytes under the earlier stamp,
    // and the two paths are one name once a rule blanks their stamps.
    const cmpR = compareTrees(
      [{ path: 'AAAA_20261014151000_PPG.txt', bytes: 9, sha256: 'aa' }],
      [
        { path: 'AAAA_20261014151000_PPG.txt', bytes: 9, sha256: 'aa' },
        { path: 'AAAA_20261014063118_PPG.txt', bytes: 9, sha256: 'aa' }
      ]
    );
    const clsR = findingClasses(cmpR);
    t('an extra whose bytes sit in the source under another stamp reads as a rename', clsR['extra-renamed'] === 1 && clsR['extra-bytes'] === 0);
    t('the rename finding names the path it was renamed to', toleratedFindings('n', cmpR)[0].includes('AAAA_20261014063118_PPG.txt was renamed to AAAA_20261014151000_PPG.txt'));
    t('a rename is no blocking finding', blockingFindings('n', cmpR).length === 0);
    t('the stamp rule reads two stamps of one name as one path', stampBlankedPath('AAAA_20261014151000_PPG.txt') === stampBlankedPath('AAAA_20261014063118_PPG.txt'));
    t('the stamp rule keeps two stream names apart', stampBlankedPath('AAAA_20261014063118_PPG.txt') !== stampBlankedPath('AAAA_20261014063118_ACC.txt'));
    t('the stamp rule leaves a stampless name alone', stampBlankedPath('a.bin') === 'a.bin');
    // The control: every empty file shares one sha256, so a zero-byte extra
    // must never borrow a zero-byte source file's identity.
    const cmpZ = compareTrees(
      [{ path: 'kept.txt', bytes: 0, sha256: 'e3' }],
      [
        { path: 'kept.txt', bytes: 0, sha256: 'e3' },
        { path: 'dropped.txt', bytes: 0, sha256: 'e3' }
      ]
    );
    t('a zero-byte extra never reads as a rename', findingClasses(cmpZ)['extra-renamed'] === 0 && findingClasses(cmpZ)['extra-empty'] === 1);
    // The control the content test never had: a header repeats across streams,
    // so one byte string under two stream names proves no rename.
    const cmpX = compareTrees(
      [{ path: 'AAAA_20261014063118_PPG.txt', bytes: 33, sha256: 'hh' }],
      [
        { path: 'AAAA_20261014063118_PPG.txt', bytes: 33, sha256: 'hh' },
        { path: 'CCCC_20261101221500_HR.txt', bytes: 33, sha256: 'hh' }
      ]
    );
    const clsX = findingClasses(cmpX);
    t('a content match under two stream names reads as no rename', clsX['extra-renamed'] === 0 && clsX['extra-bytes'] === 1);
    t('the unprovable match says so and names no source path', toleratedFindings('n', cmpX)[0].includes('no rename is provable') && !toleratedFindings('n', cmpX)[0].includes('renamed to'));
    t('the manifest holds the unprovable match apart', toleratedBlock(cmpX)['extra-bytes-content-match'].join() === 'CCCC_20261101221500_HR.txt');
    // Two stamps of one name carrying one byte string name no single origin.
    const cmpA = compareTrees(
      [
        { path: 'AAAA_20261014063118_PPG.txt', bytes: 33, sha256: 'hh' },
        { path: 'AAAA_20261014151000_PPG.txt', bytes: 33, sha256: 'hh' }
      ],
      [
        { path: 'AAAA_20261014063118_PPG.txt', bytes: 33, sha256: 'hh' },
        { path: 'AAAA_20261014151000_PPG.txt', bytes: 33, sha256: 'hh' },
        { path: 'AAAA_20261014221500_PPG.txt', bytes: 33, sha256: 'hh' }
      ]
    );
    t('an ambiguous source match reads as no rename', findingClasses(cmpA)['extra-renamed'] === 0 && findingClasses(cmpA)['extra-bytes'] === 1);
    // An extra the source never held keeps the line that claims nothing.
    const cmpP = compareTrees(
      [{ path: 'kept.bin', bytes: 20, sha256: 'k1' }],
      [
        { path: 'kept.bin', bytes: 20, sha256: 'k1' },
        { path: 'gained.bin', bytes: 5, sha256: 'g1' }
      ]
    );
    t(
      'an extra the source never held keeps the plain line',
      toleratedFindings('n', cmpP)[0] === 'n: extra in copy, carries bytes: gained.bin' && toleratedBlock(cmpP)['extra-bytes-content-match'].length === 0
    );

    // night3 held night2's date until 2026-11-06, so its source still carried
    // night2's missing file and the extra never decided the verdict.
    const night3 = '2026-01-04';
    await mkdir(join(srcRoot, night3), { recursive: true });
    await mkdir(join(dest, night3), { recursive: true });
    await wf(join(srcRoot, night3, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night3, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night3, 'stray.bin'), Buffer.alloc(5, 5));
    const r3 = await doWrite(night3, { quiet: true });
    t('write accepts a copy holding an extra file that carries bytes', r3.status === 'PASS' && r3.classes['extra-bytes'] === 1);
    t('the extra file is named rather than counted alone', r3.tolerated.length === 1 && r3.tolerated[0].includes('stray.bin'));
    const man3 = await readManifest(night3);
    t('the manifest records what it tolerated', !!man3 && man3.tolerated['extra-bytes'].join() === 'stray.bin' && man3.tolerated['extra-empty'].length === 0);
    const v3 = await doVerify(night3, { quiet: true });
    t('verify repeats the same reading over the copy', v3.status === 'PASS' && v3.classes['extra-bytes'] === 1);

    const night4 = '2026-01-05';
    await mkdir(join(srcRoot, night4), { recursive: true });
    await mkdir(join(dest, night4), { recursive: true });
    await wf(join(srcRoot, night4, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night4, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night4, 'emptied.txt'), Buffer.alloc(0));
    const r4 = await doWrite(night4, { quiet: true });
    t('write accepts a copy holding a zero-byte stream the source dropped', r4.status === 'PASS' && r4.classes['extra-empty'] === 1 && r4.classes['extra-bytes'] === 0);

    const night5 = '2026-01-06';
    await mkdir(join(srcRoot, night5), { recursive: true });
    await mkdir(join(dest, night5), { recursive: true });
    await wf(join(srcRoot, night5, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night5, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(srcRoot, night5, 'QC-SUMMARY.json'), '{"v":2}');
    await wf(join(dest, night5, 'QC-SUMMARY.json'), '{"v":1}');
    const r5 = await doWrite(night5, { quiet: true });
    t('write accepts a derived verdict the box re-judged after the copy', r5.status === 'PASS' && r5.classes['differs-derived'] === 1 && r5.classes['differs-raw'] === 0);

    // The control for the clause above: one raw byte differs and nothing else.
    const night6 = '2026-01-07';
    await mkdir(join(srcRoot, night6), { recursive: true });
    await mkdir(join(dest, night6), { recursive: true });
    await wf(join(srcRoot, night6, 'a.bin'), Buffer.alloc(20, 4));
    await wf(join(dest, night6, 'a.bin'), Buffer.alloc(20, 6));
    const r6 = await doWrite(night6, { quiet: true });
    t('write refuses a raw stream whose bytes differ', r6.status === 'FAIL' && r6.classes['differs-raw'] === 1 && (await readManifest(night6)) === null);

    // The real transport: hashRemoteTree spawns `ssh` from PATH. A stand-in
    // ssh runs its last argument as the remote shell line, so the base64 and
    // python3 pipeline executes for real; only the network is replaced.
    const bin = join(base, 'bin');
    await mkdir(bin);
    await wf(join(bin, 'ssh'), '#!/bin/sh\nfor a; do last="$a"; done\nexec sh -c "$last"\n');
    await chmod(join(bin, 'ssh'), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const remote = await hashRemoteTree('stand-in', join(srcRoot, night));
      const local = await hashLocalTree(join(srcRoot, night));
      t('the ssh transport runs the walker and returns the local hashes', remote.length === 2 && JSON.stringify(remote) === JSON.stringify(local));
      let refused = false;
      try {
        await hashRemoteTree('stand-in', join(base, 'no-such-night'));
      } catch {
        refused = true;
      }
      t('the ssh transport refuses an absent root instead of returning no files', refused);
    } finally {
      process.env.PATH = savedPath;
    }

    // ── a manifest over zero files certifies nothing ───────────────────
    // These run in their own src, dest and manifest dir, because doSync walks
    // every night in a dest, and the nights above hold deliberate failures.
    const src2 = join(base, 'src2');
    const dest2 = join(base, 'dest2');
    const man2 = join(base, 'man2');
    await mkdir(src2, { recursive: true });
    await mkdir(man2, { recursive: true });
    for (const n of ['2026-02-01', '2026-02-02', '2026-02-03']) await mkdir(join(dest2, n), { recursive: true });
    await wf(join(dest2, '2026-02-02', 'a.bin'), Buffer.alloc(9, 7));
    await wf(join(dest2, '2026-02-03', 'a.bin'), Buffer.alloc(9, 7));
    await wf(
      join(man2, '2026-02-03.json'),
      JSON.stringify({ kind: 'tepna.archive-manifest/1', night: '2026-02-03', basis: 'copy-only-backfill', source: null, file_count: 0, total_bytes: 0, tolerated: null, files: [] })
    );
    process.env.TEPNA_ARCHIVE_SRC = src2;
    process.env.TEPNA_ARCHIVE_DEST = dest2;
    process.env.TEPNA_ARCHIVE_MANIFEST_DIR = man2;

    t('a manifest listing no file certifies nothing', certifiesNothing({ files: [] }) && certifiesNothing(null) && !certifiesNothing({ files: [{ path: 'a' }] }));
    const vz = await doVerify('2026-02-03', { quiet: true });
    t('verify reads a zero-file manifest as an absent baseline, never a pass', vz.status === 'NOT_RUN' && vz.reason.includes('certifies nothing'));

    const rs = await doSync();
    t('sync writes no manifest for a night whose copy holds no file', (await readManifest('2026-02-01')) === null);
    t('sync names that night rather than passing over it', rs.status === 'FAIL' && rs.findings.some((f) => f.startsWith('2026-02-01: ')));
    const man02 = await readManifest('2026-02-02');
    t('sync still backfills a night whose copy holds files', !!man02 && man02.basis === 'copy-only-backfill' && man02.file_count === 1);
    const man03 = await readManifest('2026-02-03');
    t('sync replaces a manifest that certified nothing once the copy holds files', !!man03 && man03.file_count === 1);

    await mkdir(join(src2, '2026-02-04'), { recursive: true });
    await mkdir(join(dest2, '2026-02-04'), { recursive: true });
    const rw0 = await doWrite('2026-02-04', { quiet: true });
    t('write refuses to certify a source night that holds no file', rw0.status === 'NOT_RUN' && (await readManifest('2026-02-04')) === null);

    t('sync counts every settled night it examined as checked, and the new ones as newlyManifested', rs.checked === 3 && rs.newlyManifested === 2);
    t('A1 · sync names the kind of each check, so a reader sees which nights it hashed', rs.hashed === 2 && rs.certificateAccepted === 0 && rs.selfCertified === 2);
    t(
      'A1 · and a self-certified night is NAMED in tolerated, not only in its own basis field',
      rs.tolerated.some((x) => x.startsWith('2026-02-02: certified against the copy alone'))
    );

    // ── the steady state: every settled night already manifested (Tern batch 21 F2) ──
    const srcS = join(base, 'srcS');
    const destS = join(base, 'destS');
    const manS = join(base, 'manS');
    await mkdir(srcS, { recursive: true });
    await mkdir(manS, { recursive: true });
    for (const n of ['2026-03-01', '2026-03-02']) {
      await mkdir(join(destS, n), { recursive: true });
      await wf(join(destS, n, 'a.bin'), Buffer.alloc(5, 3));
    }
    process.env.TEPNA_ARCHIVE_SRC = srcS;
    process.env.TEPNA_ARCHIVE_DEST = destS;
    process.env.TEPNA_ARCHIVE_MANIFEST_DIR = manS;
    const first = await doSync();
    t('a first sync manifests both settled nights', first.status === 'PASS' && first.checked === 2 && first.newlyManifested === 2);
    const steady = await doSync();
    t('a second sync with zero new nights still checks the whole archive', steady.status === 'PASS' && steady.checked === 2 && steady.newlyManifested === 0);
    t('A1 · and the steady-state PASS says it hashed NOTHING, which is the claim it used to hide', steady.hashed === 0 && steady.certificateAccepted === 2 && steady.selfCertified === 0);
    let vs = null;
    try {
      vs = verdictOf(steady);
    } catch {}
    t('the steady state is a valid PASS verdict over the archive, never a throw', vs !== null && vs.status === 'PASS' && vs.population.checked === 2 && vs.result.newlyManifested === 0);
    const cli = await new Promise((res) =>
      execFile(process.execPath, [fileURLToPath(import.meta.url), 'sync-manifests', '--json'], { env: process.env, encoding: 'utf8' }, (err, stdout) => res({ code: err ? err.code : 0, stdout }))
    );
    let cliV = null;
    try {
      cliV = JSON.parse(cli.stdout.slice(cli.stdout.indexOf('{')));
    } catch {}
    t('sync-manifests --json on a settled archive prints a PASS verdict and exits 0', cli.code === 0 && cliV !== null && cliV.status === 'PASS' && cliV.population.checked === 2);

    /* The low — a night that has not settled is a real exclusion, so the population can move. */
    const nowS = new Date();
    const todayS = `${nowS.getFullYear()}-${String(nowS.getMonth() + 1).padStart(2, '0')}-${String(nowS.getDate()).padStart(2, '0')}`;
    await mkdir(join(destS, todayS), { recursive: true });
    await wf(join(destS, todayS, 'a.bin'), Buffer.alloc(5, 4));
    const withToday = await doSync();
    t('low · an unsettled night is EXCLUDED and never checked', withToday.checked === 2 && withToday.excluded === 1);
    let vw = null;
    try {
      vw = verdictOf(withToday);
    } catch {}
    t('low · and the verdict holds the equality over both sets', vw !== null && vw.population.eligible === 3 && vw.population.excluded === 1);

    const destE = join(base, 'destE');
    await mkdir(destE, { recursive: true });
    process.env.TEPNA_ARCHIVE_DEST = destE;
    const empty = await doSync();
    let ve = null;
    try {
      ve = verdictOf(empty);
    } catch {}
    t('an archive with no settled night is a NOT_RUN that names why', empty.status === 'NOT_RUN' && /no settled night/.test(empty.reason) && ve !== null && ve.population.checked === 0);

    const v = verdictOf({ status: 'PASS', findings: [], checked: 1 });
    t('verdict validates as tepna.verdict/1', v && v.gate === 'archive-manifest');
    t('a verdict publishes a count for every class', ALL_CLASSES.length === 6 && ALL_CLASSES.every((c) => v.result.classes[c] === 0));
    const vt = verdictOf(r3);
    t('a PASS verdict carries what it tolerated', vt.status === 'PASS' && vt.result.classes['extra-bytes'] === 1 && vt.result.tolerated.length === 1);
    const vf = verdictOf({ status: 'FAIL', findings: ['2026-01-02: missing in copy: a.bin'], checked: 1 });
    t('FAIL verdict validates and carries its reason', vf.status === 'FAIL' && typeof vf.reason === 'string' && vf.reason.includes('a.bin'));
    const vn = verdictOf({ status: 'NOT_RUN', findings: [], checked: 0, reason: 'archive dest does not exist' });
    t('NOT_RUN verdict validates', vn.status === 'NOT_RUN' && vn.result === null);

    process.env.TEPNA_ARCHIVE_DEST = join(base, 'absent-dest');
    const rv = await doVerify('2000-01-01', { quiet: true });
    let vr = null;
    try {
      vr = verdictOf(rv);
    } catch {}
    t('verify over an absent dest yields a valid NOT_RUN verdict', rv.status === 'NOT_RUN' && vr !== null && vr.population.checked === 0);

    /* ── REPORT 429, verified on `origin/main` 2026-12-08 ──────────────────────────────────────── */

    /* A2 — the size and the digest must come from ONE settled observation. */
    const settled = await hashSettledFile(join(srcRoot, night, 'a.bin'), 'a.bin');
    t('A2 · a settled file yields its own size and digest', settled.bytes === 1000 && settled.sha256.length === 64 && settled.path === 'a.bin');
    const growStub = (sizes) => {
      let i = 0;
      return { stat: async () => ({ size: sizes[Math.min(i++, sizes.length - 1)], mtimeMs: 10 }), hashFile: async () => 'f'.repeat(64) };
    };
    let refused = null;
    try {
      await hashSettledFile('x', 'growing.bin', 2, growStub([10, 20, 30, 40]));
    } catch (e) {
      refused = String(e.message);
    }
    t('A2 · a file that keeps growing REFUSES by name', refused !== null && refused.includes('growing.bin') && refused.includes('in motion'));
    t('A2 · and the refusal names both sizes it read', refused !== null && refused.includes('30') && refused.includes('40'));
    const retried = await hashSettledFile('x', 'late.bin', 2, growStub([10, 20, 55, 55]));
    t('A2 · a file that settles on the retry is certified from the settled read', retried.bytes === 55 && retried.path === 'late.bin');
    let mtimeRefused = null;
    try {
      let n = 0;
      await hashSettledFile('x', 'touched.bin', 2, { stat: async () => ({ size: 7, mtimeMs: n++ }), hashFile: async () => 'a'.repeat(64) });
    } catch (e) {
      mtimeRefused = String(e.message);
    }
    t('A2 · a file whose mtime alone moved also refuses, so the guard is not size-only', mtimeRefused !== null && mtimeRefused.includes('touched.bin'));
    t('A2 · the remote walker reads its size from a settled observation too', /before = os\.stat\(p\)[\s\S]*after = os\.stat\(p\)/.test(REMOTE_WALKER) && /in motion/.test(REMOTE_WALKER));
    t('A2 · and no caller still reads the size from a second, separate stat', !/bytes': os\.path\.getsize/.test(REMOTE_WALKER));

    /* The low — `excluded` is a parameter, and the population is an equality over two real sets. */
    const vx = verdictOf({ status: 'PASS', findings: [], checked: 4, tolerated: [], excluded: 2 });
    t('low · the verdict publishes a real exclusion', vx.population.checked === 4 && vx.population.excluded === 2 && vx.population.eligible === 6);
    t('low · and an omitted exclusion still validates at zero', verdictOf({ status: 'PASS', findings: [], checked: 1 }).population.eligible === 1);

    /* A1 — the verdict names the KIND of each check, so a PASS cannot read as "every night hashed". */
    const vk = verdictOf({ status: 'PASS', findings: [], checked: 3, hashed: 1, certificateAccepted: 2, selfCertified: 1 });
    t('A1 · the result names the kind of each check', vk.result.hashed === 1 && vk.result.certificateAccepted === 2 && vk.result.selfCertified === 1);
    t('A1 · and a caller that counts no kinds publishes none of the three', verdictOf({ status: 'PASS', findings: [], checked: 1 }).result.hashed === undefined);

    /* A3 — the population movement DECIDES the status, and a finding outranks it. */
    t('A3 · a stable population with no finding passes', syncStatus(0, 'PASS') === 'PASS');
    t('A3 · a moved population alone yields SHORTFALL, never PASS', syncStatus(0, 'SHORTFALL') === 'SHORTFALL');
    t('A3 · a population that could not be enumerated is UNKNOWN', syncStatus(0, 'NOT_RUN') === 'UNKNOWN');
    t('A3 · a blocking finding outranks a moved population', syncStatus(1, 'SHORTFALL') === 'FAIL');
  } finally {
    await rm(base, { recursive: true, force: true });
    delete process.env.TEPNA_ARCHIVE_SRC;
    delete process.env.TEPNA_ARCHIVE_DEST;
    delete process.env.TEPNA_ARCHIVE_MANIFEST_DIR;
  }
  const line = fail.length ? `archive-manifest selftest · ${fail.length} of ${ran} FAILED` : `all ${ran} selftests passed`;
  return { ran, fail, line };
}

/* ── main ─────────────────────────────────────────────────────────────── */

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'archive-manifest' });
  if (argv.includes('--selftest')) {
    const r = await selftest();
    console.log(r.line);
    if (r.fail.length) console.log('FAILED:', r.fail.join(' · '));
    process.exit(r.fail.length ? 1 : 0);
  }
  const mode = positionalArgs(argv, ARGV_SPEC)[0];
  const nightAt = argv.indexOf('--night');
  const night = nightAt >= 0 ? argv[nightAt + 1] : null;
  const asJson = argv.includes('--json');
  let result;
  let verdict = null;
  try {
    if (mode === 'write') {
      if (!night || !NIGHT_RE.test(night)) throw new Error('write needs --night YYYY-MM-DD');
      result = await doWrite(night);
    } else if (mode === 'verify') {
      if (!night || !NIGHT_RE.test(night)) throw new Error('verify needs --night YYYY-MM-DD');
      result = await doVerify(night);
    } else if (mode === 'sync-manifests') {
      result = await doSync();
    } else {
      console.error('usage: archive-manifest.mjs write|verify --night YYYY-MM-DD | sync-manifests | --selftest');
      process.exit(2);
    }
    /* Inside the try: an invalid verdict becomes a FAIL verdict naming why, never a stack trace. */
    if (asJson) verdict = verdictOf(result);
  } catch (e) {
    result = { status: 'FAIL', findings: [String(e.message || e)], checked: 0 };
    if (asJson) verdict = verdictOf(result);
  }
  if (asJson) {
    console.log(JSON.stringify(verdict, null, 1));
  } else {
    for (const f of result.findings || []) console.log(`FINDING ${f}`);
    if (result.reason) console.log(`reason: ${result.reason}`);
    console.log(`archive-manifest: ${result.status}`);
  }
  process.exit(result.status === 'PASS' ? 0 : result.status === 'NOT_RUN' ? 2 : 1);
}
