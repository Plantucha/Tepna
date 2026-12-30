#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// fold-generation.mjs — re-resolve the corpus identity a published number was cut from.
//
// ════════════════════════════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS: A PUBLISHED NUMBER RECORDS WHICH FILES IT READ AND NOT WHICH FOLD PRODUCED THEM.
// Residue `2026-09-22-corpus-consumers-have-no-staleness-stamp`: the 2026-09-22 whole-corpus re-fold
// changed 288 of 288 comparable exports, so every cross-night statistic over `uploads/trio` has a
// stale ancestor, and nothing in `analysis/published-numbers/*.json` tells a number cut before that
// re-fold from one cut after. The per-night `.trio-stamp` carries `codeDigest`, which names the
// pipeline version that folded THAT night. No consumer records it.
//
// 🔴 A DIGEST OVER EVERY TRACKED FILE MIXES DATA WITH PROVENANCE, so writing provenance invalidates
// the number. Measured 2026-10-21: `tch-pooled-hat-2026-10-12.json` carries `inputs.digest`
// `5390791458eb` over all 658 tracked files under `uploads/trio`; today the same formula reads
// `660ca80e6ab3`, and the whole difference is ONE added file, `uploads/trio/2026-08-15/.trio-stamp`.
// Over the 569 DATA files alone both commits read `f291c3a6dc99`, so the measurement inputs never
// moved. A staleness check built on the all-files digest reds on its own provenance machinery.
// This tool therefore answers two questions separately and never merges them:
//   dataDigest      did the EXPORTS move?            (the number's inputs)
//   foldGeneration  which pipeline folded them?      (the stamps, plus the nights that carry none)
//
// ∅ A NIGHT WITH NO STAMP IS NOT A NIGHT OF GENERATION "none". 57 of the 147 night folders carry no
// `.trio-stamp` at all, so a generation computed over the stamped 90 would describe a subset while
// reading like the whole. `foldGeneration` counts the unstamped nights, names them, and the digest
// covers the night set itself, so stamping a night MOVES the generation — which is the truth: the
// corpus now says something it did not say before.
//
// Usage:
//   node tools/fold-generation.mjs                       # the corpus identity, here and now
//   node tools/fold-generation.mjs --all [--json]        # re-resolve every published-number record
//   node tools/fold-generation.mjs --record <path.json>
//   node tools/fold-generation.mjs --era [--json|--write|--check]   # which exports carry a recorded era
//   node tools/fold-generation.mjs --selftest
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { INDEX_REL, parseFoldIndex, readFoldIndex } from './trio-fold-index.mjs';
import { populationVerdict, producedByOf, snapshotNights } from './corpus-scope-core.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { trackedUploadPath } from './regen-goldens-core.mjs';
import { exitFor } from './verdict-exit.mjs';
import { writeRootOrDie } from './write-root.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
export const TRIO = 'uploads/trio';
export const STAMP = '.trio-stamp';
export const RECORD_DIR = 'analysis/published-numbers';
export const SELF = 'tools/fold-generation.mjs';

/* 🔴 WHAT A `producerCommit` IS WORTH, IN THE RECORD AND NOT ONLY IN THIS MODULE. The field reads as
   the cut's address and is a weak pointer two ways, both of them recorded below at :693. Measured
   2026-11-01 over the 13 committed records that carry it: ONE said what it was worth, EIGHT promised
   reproducibility from it, and FOUR carry no content identity at all, so for those four the weak
   pointer is the only address the record has. That is why the remedy is not to drop the field —
   dropping it would leave those four with nothing — but to make every producer state its worth where
   the reader resolving it will be looking. Single-sourced here because a copied note drifts, and a
   producer that copies it reds the pin in `tests/dex-tests.js`. Residue
   2026-10-21-a-producer-commit-can-name-a-tree-it-never-held. */
export const PRODUCER_COMMIT_NOTE =
  'the branch commit HEAD sat at when this tool ran, and a weak pointer two ways: a squash merge replaces it, so resolve this record through publishedIn and the pull request that carried it rather than expecting this sha on main; and a named commit is a hypothesis about the inputs and never proof, so only a digest that reproduces over a tree identifies this cut';

export const sha12 = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);

/* The files git tracks under a root. A path is data unless its basename is the stamp — the split the
   header is about. Returns null, never [], when the tree cannot be listed (§∅). */
function foldIndexAt({ cwd, commit }) {
  if (!commit) return readFoldIndex(cwd);
  let text;
  try {
    text = execFileSync('git', ['show', `${commit}:${INDEX_REL}`], { cwd, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch {
    return null; // that commit holds no index
  }
  return parseFoldIndex(text);
}

export function trackedFiles(root = TRIO, { cwd = ROOT, commit = null } = {}) {
  let out;
  try {
    out = commit ? execFileSync('git', ['ls-tree', '-r', '--name-only', commit, root], { cwd, maxBuffer: 1 << 28 }) : execFileSync('git', ['ls-files', root], { cwd, maxBuffer: 1 << 28 });
  } catch {
    return null;
  }
  const listed = out.toString().split('\n').filter(Boolean).sort();
  /* THE FOLDS CAN LEAVE GIT. Then the committed index answers with the same paths and hashes. */
  const index = !listed.length && root === TRIO ? foldIndexAt({ cwd, commit }) : null;
  const all = index ? index.paths : listed;
  return {
    index,
    all,
    data: all.filter((f) => !f.endsWith(`/${STAMP}`)),
    stamps: all.filter((f) => f.endsWith(`/${STAMP}`))
  };
}

/* `path\0sha12(bytes)` per file, newline-joined, sha12 of the whole — the spelling the published
   records document and the one this tool reproduced from `tch-pooled-hat-2026-10-12.json`. */
export function digestOf(files, readBytes) {
  if (files == null) return null;
  const parts = files.map((f) => `${f}\0${sha12(readBytes(f))}`);
  return sha12(parts.join('\n'));
}

/* `trackedFiles` lists from git and this reads from disk, so the two disagree in a checkout whose
   `uploads/` is absent: the listing holds 923 trio paths and every read throws ENOENT. A caller that
   names its OWN tree (the selftests, over a temp corpus) is read against exactly that tree; only the
   checkout's own tree resolves further, and there the copy in this checkout wins: the folds are
   tracked, so a branch that replaces them is judged on its own bytes. */
export function readerFor({ cwd = ROOT, commit = null, index = null } = {}) {
  /* An index holds stamp texts and no export, so a read of an export has no answer and throws. */
  if (index)
    return (f) => {
      const text = index.stampText(f);
      if (text == null) throw new Error(`${f} is not in git, and ${INDEX_REL} holds no text for it`);
      return Buffer.from(text);
    };
  const abs = (f) => (cwd === ROOT ? trackedUploadPath(ROOT, f) : join(cwd, f));
  return (f) => (commit ? execFileSync('git', ['show', `${commit}:${f}`], { cwd, maxBuffer: 1 << 28 }) : readFileSync(abs(f)));
}

/* A consumer names its corpus with whatever `--dir` it was given, which may be an absolute path, a
   path outside the checkout, or a tree git does not track. Return the repo-relative root or null —
   never a guess, so a corpus this tool cannot read reports that it cannot read it (§∅). */
export function repoRelative(dir, { cwd = ROOT } = {}) {
  const rel = relative(resolve(cwd), resolve(dir)).split('\\').join('/');
  if (!rel || rel.startsWith('..')) return null;
  return rel;
}

const NIGHT_DIR = /^\d{4}-\d{2}-\d{2}$/;

/** The fold files of one folder on disk, named as the index names them, so equal bytes give an equal digest.
 *  A file beside the nights counts only when `index` lists it: a run record is not a fold. Throws when the folder cannot be read. */
function foldFolder(dir, { index = null } = {}) {
  const paths = [];
  const walk = (sub) => {
    for (const name of readdirSync(join(dir, sub))) {
      const path = sub ? `${sub}/${name}` : name;
      if (statSync(join(dir, path)).isDirectory()) {
        if (sub || NIGHT_DIR.test(name)) walk(path);
      } else if (sub || index?.sha256Of(`${TRIO}/${path}`)) paths.push(`${TRIO}/${path}`);
    }
  };
  walk('');
  return { paths: paths.sort(), read: (path) => readFileSync(join(dir, path.slice(TRIO.length + 1))) };
}

/* The fold files of a folder on disk, in the shape of `trackedFiles`. → null when it cannot be read. */
function folderFiles(dir, { cwd }) {
  try {
    const { paths, read } = foldFolder(dir, { index: readFoldIndex(cwd) });
    return { index: null, read, all: paths, data: paths.filter((f) => !f.endsWith(`/${STAMP}`)), stamps: paths.filter((f) => f.endsWith(`/${STAMP}`)) };
  } catch {
    return null;
  }
}

/** Both digests over one root, plus the fold generation. Absent tree → every field null + a reason.
 *  `dir` reads a folder on disk that git does not track, such as a NAS snapshot. Its files take the names
 *  that they have under `root`, so the same folds give the same digest from git, the index or a folder. */
export function corpusIdentity(root = TRIO, { cwd = ROOT, commit = null, nights: only = null, dir = null } = {}) {
  let files = dir ? folderFiles(dir, { cwd }) : trackedFiles(root, { cwd, commit });
  const listedBy = dir ? 'folder' : files?.index ? 'index' : 'git';
  /* The UNSCOPED tracked set, kept before any scoping below: the TABLE-PROVENANCE gate recomputes a
     stamp's `inputsDigest=` over every git-tracked file under `inputs=`, stamps and root files
     included, and it knows nothing of the nights a producer read. Residue
     `2026-11-26-pooled-hat-prints-a-stamp-digest-the-gate-rejects`. */
  const tree = files;
  /* `only` scopes the identity to the nights a consumer actually READ. 🔴 A number that used 90 of
     147 folders is not described by a generation over all 147: the 57 it never opened would mask a
     hole among the 90. Scoping is the caller's claim about its own population, so it is recorded. */
  if (files != null && only != null) {
    const want = new Set(only);
    const keep = (f) => want.has(f.slice(root.length + 1).split('/')[0]);
    files = { index: files.index, all: files.all.filter(keep), data: files.data.filter(keep), stamps: files.stamps.filter(keep) };
  }
  if (files == null || files.all.length === 0) {
    const lister = dir ? 'the run' : 'git';
    const kind = dir ? 'fold' : 'tracked';
    return {
      root,
      listedBy,
      commit,
      scopedTo: only == null ? null : only.length,
      ok: false,
      reason:
        files == null
          ? `${lister} could not list ${dir ? 'the folder of the folds' : root}`
          : only == null
            ? `${dir ? 'the folder' : root} holds no ${kind} file`
            : `none of the ${only.length} named night(s) is ${dir ? 'in the folder' : `tracked under ${root}`}`,
      dataDigest: null,
      allFilesDigest: null,
      treeDigest: null,
      dataFiles: 0,
      allFiles: 0,
      generation: null,
      nights: null,
      stamped: null,
      unstamped: null,
      unstampedNights: null,
      codeDigests: null
    };
  }
  const read = dir ? tree.read : readerFor({ cwd, commit, index: tree.index });
  /* One sha12 per file, so a scoped identity that also digests the whole tree reads each file once.
     The recipe is `digestOf`'s, byte for byte. */
  const shaCache = new Map();
  const digest = (list) =>
    sha12(
      list
        .map((f) => {
          if (!shaCache.has(f)) shaCache.set(f, tree.index ? tree.index.sha256Of(f).slice(0, 12) : sha12(read(f)));
          return `${f}\0${shaCache.get(f)}`;
        })
        .join('\n')
    );
  /* 🔴 A NIGHT IS A DIRECTORY, AND A ROOT-LEVEL FILE IS NOT ONE. Measured 2026-10-21: the first
     spelling split every tracked path on `/` and took segment 0, which read
     `uploads/trio/trio-batch-verdicts.json` as a 148th night and reported it UNSTAMPED. The corpus
     holds 147 night folders. Require a segment BELOW the first one. */
  const nightsSet = new Set(
    files.all
      .map((f) => f.slice(root.length + 1).split('/'))
      .filter((p) => p.length > 1)
      .map((p) => p[0])
  );
  const nights = [...nightsSet].sort();
  const rootFiles = files.all.filter((f) => !f.slice(root.length + 1).includes('/'));
  const stampOf = new Map();
  for (const s of files.stamps) {
    const night = s.slice(root.length + 1).split('/')[0];
    let digest = null;
    try {
      digest = JSON.parse(read(s).toString()).codeDigest ?? null;
    } catch {
      digest = null; // an unreadable stamp is an UNSTAMPED night, never a generation of its own
    }
    if (digest) stampOf.set(night, digest);
  }
  const unstampedNights = nights.filter((n) => !stampOf.has(n));
  const generation = sha12(nights.map((n) => `${n}\0${stampOf.get(n) ?? ''}`).join('\n'));
  return {
    root,
    listedBy,
    commit,
    scopedTo: only == null ? null : only.length,
    ok: true,
    reason: null,
    dataDigest: digest(files.data),
    allFilesDigest: digest(files.all),
    treeDigest: digest(tree.all),
    dataFiles: files.data.length,
    allFiles: files.all.length,
    generation,
    nights: nights.length,
    stamped: stampOf.size,
    unstamped: unstampedNights.length,
    unstampedNights,
    nightNames: nights,
    rootFiles: rootFiles.length,
    codeDigests: [...new Set(stampOf.values())].sort()
  };
}

/** The corpus block a consumer writes into its record at cut time. */
export function corpusBlock(identity) {
  if (!identity.ok) return { root: identity.root, resolvable: false, reason: identity.reason, dataDigest: null, treeDigest: null, foldGeneration: null };
  return {
    root: identity.root,
    resolvable: true,
    dataDigest: identity.dataDigest,
    treeDigest: identity.treeDigest ?? null,
    dataFiles: identity.dataFiles,
    foldGeneration: identity.generation,
    scopedToNightsRead: identity.scopedTo,
    nights: identity.nights,
    stamped: identity.stamped,
    unstamped: identity.unstamped,
    codeDigests: identity.codeDigests,
    note: `dataDigest = sha256[0:12] over path\\0sha12(bytes) of every ${identity.listedBy === 'folder' ? 'fold file of the folder that the run read, named as if' : 'git-tracked file'} under ${identity.root} that is not a ${STAMP}, scoped to the nights read; treeDigest = the same recipe over EVERY ${identity.listedBy === 'folder' ? 'such' : 'git-tracked'} file under ${identity.root}, unscoped and stamps included, which is the inputsDigest the TABLE-PROVENANCE gate recomputes; foldGeneration covers the night set and each night's ${STAMP} codeDigest, so an unstamped night contributes its name and no generation. Re-resolve both with ${SELF}`
  };
}

/** The identity of the bytes that a run read in `dir`. Git answers for a folder that it tracks. Any other
 *  folder answers for itself: the committed index can describe another fold of the same nights. The result
 *  names no host path. */
function runIdentity(dir, { cwd = ROOT, commit = null, nights = null } = {}) {
  const root = repoRelative(dir, { cwd });
  if (root && commit) return corpusIdentity(root, { cwd, commit, nights });
  const tracked = root ? trackedFiles(root, { cwd }) : null;
  if (tracked && !tracked.index && tracked.all.length) return corpusIdentity(root, { cwd, nights });
  return corpusIdentity(TRIO, { cwd, nights, dir: resolve(dir) });
}

/** The corpus block that a record of one run holds. */
export const corpusRecord = (dir, opts) => corpusBlock(runIdentity(dir, opts));

/* The TABLE-PROVENANCE attributes a corpus-reading producer already knows, built in ONE place so the
   printer cannot drift from the gate. Residue `2026-09-22-corpus-consumers-have-no-staleness-stamp`:
   four published stamps record `inputs`, `inputsDigest` and `output`, and none records which fold
   produced the nights — a field that was derivable at every cut and derived at none.
   ∅ TWO ABSENCES, TWO ANSWERS. An unresolvable corpus yields no attributes at all. A resolvable one
   whose read nights are not all stamped yields the attributes WITHOUT a generation, plus the reason
   where the value would have been — never a zero, never the word null pasted into a stamp.
   `output=` is the copier's: that hash covers the table text pasted above the marker, so it is named
   as owed rather than printed as a placeholder a gate would read as a value. */
export const STAMP_OUTPUT_OWED = 'output= is yours: sha12 over the table text you paste above the marker';

/** The ` foldNights= foldStamped= foldScope=` attributes, each only when the block carries it. */
export function population(block) {
  const count = (v) => Number.isInteger(v) && v >= 0;
  const parts = [];
  if (count(block.nights)) parts.push(`foldNights=${block.nights}`);
  if (count(block.stamped)) parts.push(`foldStamped=${block.stamped}`);
  if (block.scopedToNightsRead === null) parts.push('foldScope=all');
  else if (count(block.scopedToNightsRead)) parts.push(`foldScope=only-${block.scopedToNightsRead}`);
  return parts.map((x) => ` ${x}`).join('');
}

export function stampFields(block, { producer = SELF, invocation = '', day } = {}) {
  if (!day) return { attrs: null, reason: 'no generated= day was given, and a stamp dated by the reader is not provenance' };
  if (!block || block.resolvable !== true) return { attrs: null, reason: block?.reason ?? 'the corpus block is absent' };
  /* `inputsDigest=` is the TREE digest, never `dataDigest`: the gate recomputes it over every tracked
     file under `inputs=`, so a scoped data digest pasted here reds the gate (#5975: the printer gave
     60b140964b97, the gate wanted 5e41f0632a36). ∅ A block without the tree digest yields no line. */
  if (!block.treeDigest) return { attrs: null, reason: 'the corpus block carries no treeDigest, so no inputsDigest= the gate accepts can be printed' };
  const head = `producer=${producer} invocation="${invocation}" inputs=${block.root} inputsDigest=${block.treeDigest}`;
  /* THE POPULATION BESIDE THE GENERATION (Shrike 869 S3). A bare `foldGeneration=` gave two runs over
     different night sets the same line shape, so a reader could not see how many nights the hash
     covers or whether a scope cut them. `population` prints the read and stamped night counts and
     the scope. ∅ A count the block does not carry is left out, never printed as 0 or null. */
  const tail = `${population(block)} generated=${day}`;
  if (block.foldGeneration) return { attrs: `${head} foldGeneration=${block.foldGeneration}${tail}`, reason: null };
  return {
    attrs: `${head}${tail}`,
    reason: `${block.unstamped} of the ${block.nights} night(s) read carry no fold stamp, so no generation describes this population`
  };
}

/* ═══ ERA ATTRIBUTION, PER EXPORT ═══
   Residue `2026-10-12-rejected-trio-nights-keep-exports-no-fold-rewrites`: a night the fold REJECTS
   keeps the exports of whenever it last passed, and `--force` never offers that night again, so no
   stamp records the code that wrote them. The night-level block above counts and names those
   nights. It says nothing about the EXPORTS inside them, so `git ls-files` shows two populations of
   equal standing — one whose era a stamp names, one whose era is unrecorded and unrecoverable.

   The census attributes every tracked export to a recorded era or names it unrecorded. It also
   measures the one proxy a consumer could be tempted to trust: that a night carrying all three trio
   exports is exactly a stamped night. The proxy HOLDS on the tree today, which is why the criterion
   is a DISAGREEMENT count and not an unrecorded count. A 2-of-3 night that gains its third export
   without a stamp breaks it, and that is the family row
   `2026-10-25-the-nine-unstamped-trio-nights-hold-two-of-three-exports` names. */
export const ERA_TRIO_NODES = ['ECGDex', 'OxyDex', 'PpgDex'];
export const EXPORT_SUFFIX = '.node-export.json';

/* ═══ THE LEG TEST HAS TWO SPELLINGS, AND ONLY ONE OF THEM WAS MEASURED ═══
   The block above tests the stamp against ONE triple — the three the fold itself requires. The
   repo's three-leg readers do not all require that triple. `tools/closure-tol-hac.mjs:159` and
   `tools/beat-comb-analysis.mjs:217` build their triangle over {ECGDex, PpgDex, PpgDexFinger},
   because `OxyDex` carries spo2/hr and no beat series at all, so a beat reader needs the SECOND
   optical placement in place of the ring. Measured 2026-10-28 over the tracked tree: 65 nights hold
   that triple and every one of them is stamped, while 25 STAMPED nights do not hold it. So the
   exposure claim survives for both triples and the EQUALITY the census asserts holds for one of
   them only.

   🔴 A TRIPLE THE CENSUS DOES NOT MEASURE CANNOT RAISE A DISAGREEMENT. Nine unstamped nights hold
   three exports today, and seven of them carry {OxyDex, PpgDex, PpgDexFinger}: one ECGDex export
   away from the beat triple, with no stamp. A re-fold that writes that one export without a stamp
   hands a three-leg reader an era-less night while this gate stays green, which is the failure the
   proxy exists to catch. So every triple a reader requires is named here, each with its own test.

   `equality` — the fold's own triple, where holding it and carrying a stamp are the same set today.
   `containment` — a reader triple, where stamped-and-not-holding is ordinary and the only
   violation is an UNSTAMPED night that holds the triple. Nothing infers a triple from the tree. */
export const ERA_BEAT_NODES = ['ECGDex', 'PpgDex', 'PpgDexFinger'];
export const ERA_READER_TRIPLES = [
  {
    name: 'fold',
    nodes: ERA_TRIO_NODES,
    test: 'equality',
    readers: ['tools/trio-eligible-nights.mjs', 'tools/tch-multinight.mjs', 'tools/tch-minrho-corpus.mjs', 'tools/tch-bootstrap-ci.mjs', 'tools/tch-fused-corpus.mjs']
  },
  {
    name: 'beat',
    nodes: ERA_BEAT_NODES,
    test: 'containment',
    readers: ['tools/closure-tol-hac.mjs', 'tools/beat-comb-analysis.mjs']
  }
];

/* How many nights a triple's line names before it counts the rest, as `ERA_LINE_NAMES` does below. */
export const ERA_TRIPLE_NAMES = 6;

/** PURE. One triple's exposure over a night → nodes map and the set of stamped nights.
    ∅ `oneAway` counts the nights that are one export short of the triple AND carry no stamp — the
    tripwire, never a violation: the data is absent, so no reader reaches it yet. */
export function tripleExposure(triple, byNight, stampedNights) {
  const holds = (nodes) => triple.nodes.every((n) => nodes.indexOf(n) >= 0);
  const held = [];
  const unstampedHolding = [];
  const stampedNotHolding = [];
  const oneAway = [];
  for (const night of [...byNight.keys()].sort()) {
    const nodes = byNight.get(night);
    const stamped = stampedNights.has(night);
    if (holds(nodes)) {
      held.push(night);
      if (!stamped) unstampedHolding.push(night);
      continue;
    }
    if (stamped) stampedNotHolding.push(night);
    else if (triple.nodes.filter((n) => nodes.indexOf(n) >= 0).length === triple.nodes.length - 1) oneAway.push(night);
  }
  return {
    name: triple.name,
    nodes: triple.nodes.slice(),
    test: triple.test,
    readers: triple.readers.slice(),
    tripleNights: held.length,
    unstampedHolding: unstampedHolding.length,
    unstampedHoldingNights: unstampedHolding,
    stampedNotHolding: stampedNotHolding.length,
    oneAway: oneAway.length,
    oneAwayNights: oneAway.slice(0, ERA_TRIPLE_NAMES)
  };
}

/** PURE. The violations of each triple's OWN declared test, named. An equality triple also reports a
    stamped night that does not hold it; a containment triple does not, because that is ordinary. */
export function tripleViolations(exposures, stampedCount) {
  const out = [];
  for (const e of exposures) {
    for (const night of e.unstampedHoldingNights) out.push({ triple: e.name, night, why: 'holds the triple with no stamp' });
    if (e.test === 'equality' && e.tripleNights !== stampedCount) out.push({ triple: e.name, night: null, why: `${e.tripleNights} night(s) hold the triple and ${stampedCount} carry a stamp` });
  }
  return out;
}

/* The node one tracked export belongs to. 🔴 NEVER A PREFIX MATCH: 74 nights carry a
   `PpgDexFinger_<night>` export, and a prefix test reads it as the PpgDex leg (measured under
   #4014). Strip the suffix, then take the token before the first `_`, so the corpus spelling and the
   selftest's bare `OxyDex.node-export.json` both resolve to one name. */
export function nodeOfExport(base) {
  if (!base.endsWith(EXPORT_SUFFIX)) return null;
  const stem = base.slice(0, -EXPORT_SUFFIX.length);
  const cut = stem.indexOf('_');
  return cut < 0 ? stem : stem.slice(0, cut);
}

/* ═══ WHY AN UNSTAMPED NIGHT CARRIES NO ERA ═══
   The census below names the unstamped nights and says nothing about the remedy, and the remedy is
   the whole question. `tools/trio-batch.mjs` writes a stamp only for a night it PLANS, so a night
   the fold REFUSES never reaches a stamp and re-folding it stamps nothing. The fold run ledger
   records the nights each recorded fold planned, which splits the unstamped into two populations
   that owe different remedies:

     folded-not-stamped  a recorded fold planned the night and no stamp followed — a re-fold stamps it
     no-fold-record      no recorded fold planned the night — a re-fold has no night to plan

   ∅ An absent or unreadable ledger gives every night `null` plus one named `foldLedger.reason`,
   never `no-fold-record` by default: "the ledger does not say" and "the fold never planned it" are
   different facts. Measured 2026-11-01 over `uploads/trio`, the TRACKED ledger records 89 nights
   and none of the 57 unstamped sits among them, which is why the owner's re-fold ruling reaches
   none of them (`briefs/FOLD-ERA-STAMP-CONTRACT-2026-10-28-BRIEF.md`). The rig's own unpushed
   ledger names 3 of the 57, and those three are the `exports-missing` cases the fold's own census
   already calls incurable — so the tracked split under-reports the curable population by at most
   what a relay has yet to land, and never over-reports it. */
export const FOLD_LEDGER = 'provenance/trio-fold.json';
export const ERA_UNSTAMPED_REASONS = ['folded-not-stamped', 'no-fold-record'];

/** Every night any recorded fold PLANNED, read from the fold run ledger. ∅ never a guess. */
export function foldLedgerNights(ledger = FOLD_LEDGER, { cwd = ROOT, commit = null } = {}) {
  const read = readerFor({ cwd, commit });
  let doc = null;
  try {
    doc = JSON.parse(read(ledger).toString());
  } catch {
    return { ok: false, reason: `${ledger} is absent or unreadable`, planned: null, folds: null };
  }
  if (!Array.isArray(doc.folds)) return { ok: false, reason: `${ledger} records no folds array`, planned: null, folds: null };
  const planned = new Set();
  for (const f of doc.folds) for (const n of f?.nights ?? []) if (n?.key) planned.add(String(n.key));
  return { ok: true, reason: null, planned, folds: doc.folds.length };
}

/* THE DIGEST TODAY'S CODE WOULD STAMP. `tools/trio-batch.mjs` owns the recipe: `sha16` over the text of
   its `COMPUTE_MODULES`, joined by NUL, a missing file reading as empty. That file runs a fold when it
   loads, so this reader cannot import it. It reads the array literal out of the text instead, and a test
   in `tests/dex-tests.js` pins the two digests equal, so the recipe cannot drift in silence.
   ∅ An unreadable orchestrator returns null, never a digest of nothing. */
export function currentCodeDigest(root = ROOT) {
  let tb;
  try {
    tb = readFileSync(join(root, 'tools', 'trio-batch.mjs'), 'utf8');
  } catch {
    return null;
  }
  const decl = tb.match(/const COMPUTE_MODULES = \[([^\]]*)\]/);
  if (!decl) return null;
  const mods = decl[1]
    .split(',')
    .map((x) => x.trim().replace(/^'|'$/g, ''))
    .filter(Boolean);
  if (!mods.length) return null;
  const text = mods.map((f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : '')).join('\0');
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/* ∅ An unlistable tree returns nulls and `ok:false`, never a census of zero exports. */
export function eraCensus(root = TRIO, { cwd = ROOT, commit = null, ledger = FOLD_LEDGER, currentDigest = null } = {}) {
  const files = trackedFiles(root, { cwd, commit });
  const empty = {
    root,
    commit,
    ok: false,
    reason: files == null ? `git could not list ${root}` : `${root} holds no tracked file`,
    nights: null,
    stamped: null,
    unstamped: null,
    exports: null,
    unrecordedByNode: null,
    unrecordedNights: null,
    unstampedByReason: null,
    foldLedger: null,
    proxy: null,
    proxies: null,
    currentDigest: null,
    digestCurrent: null,
    staleDigestNights: null
  };
  if (files == null || files.all.length === 0) return empty;
  const read = readerFor({ cwd, commit, index: files.index });
  const led = foldLedgerNights(ledger, { cwd, commit });
  const era = new Map();
  for (const sPath of files.stamps) {
    const night = sPath.slice(root.length + 1).split('/')[0];
    let digest = null;
    try {
      digest = JSON.parse(read(sPath).toString()).codeDigest ?? null;
    } catch {
      digest = null; // an unreadable stamp records no era, exactly as corpusIdentity reads it
    }
    if (digest) era.set(night, digest);
  }
  const byNight = new Map();
  for (const f of files.data) {
    const rel = f.slice(root.length + 1).split('/');
    if (rel.length < 2) continue; // a root-level file is not a night (#4014's 148th-night trap)
    const node = nodeOfExport(rel[1]);
    if (node == null) continue;
    if (!byNight.has(rel[0])) byNight.set(rel[0], []);
    byNight.get(rel[0]).push(node);
  }
  let recorded = 0;
  let unrecorded = 0;
  const tally = new Map();
  const reasons = new Map();
  const unrecordedNights = [];
  const disagreements = [];
  let threeLegNights = 0;
  for (const night of [...byNight.keys()].sort()) {
    const nodes = byNight.get(night).slice().sort();
    const stamped = era.has(night);
    const hasThree = ERA_TRIO_NODES.every((n) => nodes.indexOf(n) >= 0);
    if (hasThree) threeLegNights += 1;
    if (hasThree !== stamped) disagreements.push({ night, hasThree, stamped });
    if (stamped) {
      recorded += nodes.length;
      continue;
    }
    unrecorded += nodes.length;
    const reason = led.ok ? (led.planned.has(night) ? 'folded-not-stamped' : 'no-fold-record') : null;
    unrecordedNights.push({ night, nodes, reason });
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    for (const n of nodes) tally.set(n, (tally.get(n) ?? 0) + 1);
  }
  /* Sorted keys, because the artifact is committed and compared byte for byte. */
  const unrecordedByNode = {};
  for (const n of [...tally.keys()].sort()) unrecordedByNode[n] = tally.get(n);
  /* ∅ The key for "the ledger could not say" is spelled, so a null reason is countable too. */
  const unstampedByReason = {};
  for (const r of [...reasons.keys()].sort((x, y) => String(x).localeCompare(String(y)))) unstampedByReason[r == null ? 'unknown-no-ledger' : r] = reasons.get(r);
  /* A stamp names the code that folded its night. Against the digest today's code would stamp, a night
     is CURRENT when the two match and STALE when they differ. With no current digest the comparison is
     unmade, so both fields read null and never 0 (∅). */
  const staleDigestNights =
    currentDigest == null
      ? null
      : [...era.entries()]
          .filter(([, d]) => d !== currentDigest)
          .map(([night, digest]) => ({ night, digest }))
          .sort((a, b) => a.night.localeCompare(b.night));
  const digestCurrent = currentDigest == null ? null : era.size - staleDigestNights.length;
  const allNights = new Set([...byNight.keys(), ...era.keys()]);
  /* Every triple a three-leg reader requires, each under its own test. `proxy` stays the fold
     triple's own numbers, because the committed artifact and the suite read that spelling. */
  const stampedSet = new Set(era.keys());
  const proxies = ERA_READER_TRIPLES.map((tr) => tripleExposure(tr, byNight, stampedSet));
  return {
    root,
    commit,
    ok: true,
    reason: null,
    nights: allNights.size,
    stamped: era.size,
    unstamped: allNights.size - era.size,
    exports: { total: recorded + unrecorded, recorded, unrecorded },
    unrecordedByNode,
    unrecordedNights,
    unstampedByReason,
    foldLedger: { path: ledger, ok: led.ok, reason: led.reason, folds: led.folds, nights: led.planned == null ? null : led.planned.size },
    proxy: { threeLegNights, stampedNights: era.size, disagreements },
    proxies,
    currentDigest,
    digestCurrent,
    staleDigestNights
  };
}

/* ═══ THE LINE A PARTIAL-LEG CONSUMER OWES ═══
   Residue `2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era`. 80 of 415
   tracked exports carry no recorded era, and the readers that can REACH one are exactly the
   partial-leg ones: the nights carrying all three trio exports and the nights carrying a stamp have
   an empty symmetric difference, so a three-leg consumer structurally cannot read an era-less
   export while a one- or two-leg consumer can. Seven tools qualify, and each could publish a figure
   over an export whose folding code is unknown with nothing in the output saying so.

   🔴 THE ERA-RESTORING REMEDY IS NOT THIS. Restoring an era for a night the fold rejected needs a
   stamp-contract change, which is owner-shaped, and #4015 left that half open deliberately. What a
   consumer owes TODAY is the §∅ half: reduced coverage ANNOTATES. The data is present and the
   PROVENANCE is absent, so the reader reports which of its own nights carry no era and keeps its
   number.

   `corpusIdentity` already scopes to the nights a consumer read, so nothing new measures anything —
   these three functions project that identity and say it in one line. The projection and the line
   are PURE, so `--selftest` pins them with no corpus. */

/** The scoped identity for the nights a consumer read, from whatever `--dir` it was handed. */
export function eraOfNights(dir, nights, { cwd = ROOT, commit = null } = {}) {
  return runIdentity(dir, { cwd, commit, nights });
}

/** PURE. The lines a report owes about stale digests. Null census fields read as the absence they are. */
export function staleDigestLines(census, { names = ERA_LINE_NAMES } = {}) {
  if (census == null || census.staleDigestNights == null || census.digestCurrent == null) return ["  digest: not compared — no digest for today's code could be read"];
  const stale = census.staleDigestNights;
  const head = `  ${census.digestCurrent} of ${census.stamped} stamped night(s) carry today's code digest ${census.currentDigest}; ${stale.length} carry another`;
  if (!stale.length) return [head];
  const shown = stale.slice(0, names).map((x) => `${x.night} (${x.digest})`);
  return [`${head}:`, `    ${shown.join(', ')}${stale.length > names ? `, and ${stale.length - names} more` : ''}`];
}

/** PURE. The era coverage of one consumer's own population. ∅ An unresolvable identity is nulls. */
export function eraCoverage(identity) {
  if (identity == null) return { ok: false, reason: 'no corpus identity was computed', nights: null, recorded: null, unrecorded: null, unrecordedNights: null, eras: null };
  if (!identity.ok) return { ok: false, reason: identity.reason, nights: null, recorded: null, unrecorded: null, unrecordedNights: null, eras: null };
  return {
    ok: true,
    reason: null,
    nights: identity.nights,
    recorded: identity.stamped,
    unrecorded: identity.unstamped,
    unrecordedNights: identity.unstampedNights,
    eras: identity.codeDigests
  };
}

/* §∅ · A COUNT THE RUN NEVER COMPUTED IS ABSENT, NEVER 0. A refusal publishes a null `result`, so
   the two summary lines below read `0 of N` and claimed a measurement over a population nobody
   examined. The clause says UNMEASURED instead, and the verdict's own reason prints under it.
   PURE. */
export function countedClause(v, field, noun, verb) {
  const n = v == null ? undefined : v.result == null ? undefined : v.result[field];
  const scope = v && v.population ? v.population.checked : null;
  if (Number.isFinite(n)) return `${n} of ${scope} ${noun} ${verb}`;
  return `UNMEASURED — the run computed no ${field} count over the ${scope == null ? 'unknown number of' : scope} ${noun} in scope`;
}

/* How many unrecorded nights the line names before it counts the rest. A line that names all 57
   stops being read, and a line that names none cannot be acted on. */
export const ERA_LINE_NAMES = 6;

/** PURE. One line, for a console or a caption. It never reads "era: none" over an unmeasured corpus. */
export function eraCoverageLine(coverage, { label = 'fold era' } = {}) {
  const c = coverage;
  if (c == null || !c.ok) return `${label}: UNMEASURED — ${c?.reason ?? 'no corpus identity was computed'}`;
  if (c.nights === 0) return `${label}: UNMEASURED — the scoped population holds no tracked night`;
  const eras = c.eras != null && c.eras.length > 0 ? ` · era ${c.eras.join(', ')}` : '';
  if (c.unrecorded === 0) return `${label}: all ${c.nights} night(s) carry a recorded era${eras}`;
  const names = (c.unrecordedNights ?? []).map((n) => (typeof n === 'string' ? n : n.night));
  const shown = names.slice(0, ERA_LINE_NAMES).join(', ');
  const more = names.length > ERA_LINE_NAMES ? ` +${names.length - ERA_LINE_NAMES} more` : '';
  return `${label}: ${c.recorded} of ${c.nights} night(s) carry a recorded era${eras} · ${c.unrecorded} UNRECORDED (${shown}${more}) — no stamp names the code that folded those exports`;
}

/* The criterion is pre-stated and is NOT the unrecorded count: 80 unrecorded exports are the
   measured state this artifact exists to publish, while a night disagreeing with its own stamp is
   the condition that makes the stamp unreadable as a leg test. */
/** PURE. One reason line over both judged lists, or null when neither holds anything. */
export function eraReason(disagreements, violations) {
  const parts = [];
  if (disagreements != null && disagreements.length > 0)
    parts.push(`${disagreements.length} night(s) disagree between carrying three trio exports and carrying a stamp: ${disagreements.map((d) => d.night).join(', ')}`);
  for (const v of violations ?? []) parts.push(v.night == null ? `the ${v.triple} triple: ${v.why}` : `${v.night} ${v.why} (${v.triple} triple)`);
  return parts.length === 0 ? null : parts.join(' · ');
}

export function eraVerdict(census, { commit = null, at = null } = {}) {
  /* The criterion's unit is NIGHTS, so the population counts nights. It counted exports, and a
     corpus holds several exports per night, so the published population was larger than the set
     the threshold ranges over. The export totals stay in `result.exports`. */
  const total = census.ok ? census.nights : 0;
  const bad = census.ok ? census.proxy.disagreements : null;
  /* The fold triple's disagreement list and every OTHER reader triple's own violations are one
     judged quantity: a night a three-leg reader can reach while no stamp names the code that wrote
     its exports. A triple nobody measures cannot raise one, which is why the list is named. */
  const viol = census.ok ? tripleViolations(census.proxies, census.stamped) : null;
  const status = census.ok ? (bad.length === 0 && viol.length === 0 ? 'PASS' : 'FAIL') : 'NOT_RUN';
  return {
    schema: 'tepna.verdict/1',
    gate: 'trio-export-era',
    status,
    scope: 'internal',
    population: { checked: total, eligible: total, excluded: 0 },
    criterion: { name: 'stamp_three_leg_disagreements', threshold: 0, unit: 'nights', direction: 'lte' },
    result: census.ok
      ? {
          nights: census.nights,
          stamped: census.stamped,
          unstamped: census.unstamped,
          exports: census.exports,
          unrecordedByNode: census.unrecordedByNode,
          unrecordedNights: census.unrecordedNights,
          unstampedByReason: census.unstampedByReason,
          foldLedger: census.foldLedger,
          proxy: census.proxy,
          proxies: census.proxies
        }
      : null,
    evidence: [SELF, census.root],
    reason: census.ok ? eraReason(bad, viol) : census.reason,
    producedBy: producedByOf(SELF, commit),
    at: at ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
}

export const ERA_ARTIFACT = 'analysis/trio-export-era.json';

/** The committed bytes, so `--era --write` and the suite compare one spelling. */
export function eraText(verdict) {
  return `${JSON.stringify(verdict, null, 2)}\n`;
}

/* Which records this tool judges, and why the others are out. A record that names another corpus
   cannot be checked here, and a SUPERSEDED record is a historical cut whose corpus is expected to
   have moved — reporting either as a failure would bury the one live answer. */
export function classifyRecord(record, { supersededBy = null, root = TRIO } = {}) {
  const path = String(record?.inputs?.path ?? '');
  if (path !== root) return { judged: false, why: 'names another corpus', corpusPath: path || null };
  if (supersededBy) return { judged: false, why: `superseded by ${supersededBy}`, corpusPath: path };
  return { judged: true, why: null, corpusPath: path };
}

/* name → the record that supersedes it, read from each record's own `supersedes` field.
   🔴 THE FIELD IS A PATH FOLLOWED BY PROSE, not a path. Every live `supersedes` in
   `analysis/published-numbers/` reads
   `analysis/published-numbers/<name>.json (inputs <digest>, <n> files, <n> nights — …)`,
   so a bare `.split('/').pop()` returns the name WITH the whole sentence attached and every lookup
   misses. Measured 2026-10-21: the first spelling judged all five `tch-pooled-hat-*` records live
   when four are superseded. Take the first whitespace-delimited token, then the basename. */
export function supersededName(field) {
  if (typeof field !== 'string') return null;
  const token = field.trim().split(/\s+/)[0];
  const name = token.split('/').pop();
  return name && name.endsWith('.json') ? name : null;
}

export function supersessionMap(records) {
  const m = new Map();
  for (const r of records)
    for (const old of [].concat(r.record?.supersedes ?? [])) {
      const name = supersededName(old);
      if (name) m.set(name, r.name);
    }
  return m;
}

/* path → blob oid for the EXPORT files at one commit. Identical content gives an identical oid, so
   comparing two of these answers "did the measurement inputs move?" exactly, without reading 430 MB
   of bytes through this process. Returns null when the commit is not in this clone. */
export function dataOids(root = TRIO, { cwd = ROOT, commit = 'HEAD' } = {}) {
  let out;
  try {
    out = execFileSync('git', ['ls-tree', '-r', commit, '--', root], { cwd, maxBuffer: 1 << 26 });
  } catch {
    return null;
  }
  const m = new Map();
  for (const line of out.toString().split('\n')) {
    if (!line) continue;
    const [meta, path] = line.split('\t');
    if (!path || path.endsWith(`/${STAMP}`)) continue;
    m.set(path, meta.trim().split(/\s+/)[2]);
  }
  if (!m.size && root === TRIO) {
    const index = foldIndexAt({ cwd, commit });
    for (const path of index?.paths ?? []) if (!path.endsWith(`/${STAMP}`) && index.blobOf(path)) m.set(path, index.blobOf(path));
  }
  return m.size ? m : null;
}

export function oidDelta(before, after) {
  if (!before || !after) return null;
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const [path, oid] of after) {
    if (!before.has(path)) added++;
    else if (before.get(path) !== oid) changed++;
  }
  for (const path of before.keys()) if (!after.has(path)) removed++;
  return { added, removed, changed, moved: added + removed + changed };
}

/* One record against one measured identity. The record may carry the NEW block, the legacy
   `inputs.digest`, or neither — each is a different sentence about what can be known. */
export function compareRecord(record, identity, cut = null) {
  const block = record?.corpus ?? null;
  const legacy = record?.inputs?.digest ?? null;
  if (!identity.ok) return { state: 'unresolvable', detail: identity.reason };
  /* A RECOVERED block carries the tree identity and no comparable generation (see
     `recoveredBlock`). The data half is the durable one: it survives any merge policy, and it is
     the half a published number rests on. Check it, and say plainly what went unchecked. */
  if (block?.dataDigest && !block.foldGeneration) {
    if (block.dataDigest === identity.dataDigest)
      return {
        state: 'resolves',
        detail: `the exports re-resolve to the recovered cut tree ${block.dataDigest}; the fold generation is not comparable, because ${block.foldGenerationReason ?? 'the record names no nights'}`
      };
    return { state: 'moved', detail: `the exports moved: the recovered cut tree reads ${block.dataDigest} and the corpus now reads ${identity.dataDigest}`, dataMoved: true, genMoved: null };
  }
  if (block?.foldGeneration) {
    const dataMoved = block.dataDigest !== identity.dataDigest;
    const genMoved = block.foldGeneration !== identity.generation;
    if (!dataMoved && !genMoved) return { state: 'resolves', detail: null };
    return {
      state: 'moved',
      detail: dataMoved && genMoved ? 'the exports and the fold generation both moved' : dataMoved ? 'the exports moved' : 'the fold generation moved while the exports did not',
      dataMoved,
      genMoved
    };
  }
  if (legacy) {
    if (legacy === identity.allFilesDigest) return { state: 'resolves', detail: 'the legacy all-files digest still resolves' };
    /* The legacy digest covers the stamps, so a provenance write moves it while the measurement
       inputs sit still. Only the exports AT THE RECORD'S OWN CUT can tell those two apart. */
    if (!cut?.commit)
      return {
        state: 'moved',
        detail: 'the legacy all-files digest no longer resolves and the record names no producerCommit, so nothing distinguishes an export change from a provenance write',
        legacy: true
      };
    if (cut.delta == null) return { state: 'unresolvable', detail: `the record's producerCommit ${cut.commit} is not in this clone, so the exports at its cut cannot be read`, legacy: true };
    if (cut.delta.moved === 0)
      return { state: 'resolves', detail: `the exports are byte-identical to the cut at ${cut.commit}; the legacy digest moved only because it also covers ${STAMP} files`, legacy: true };
    return { state: 'moved', detail: `${cut.delta.moved} export file(s) moved since ${cut.commit} (+${cut.delta.added} / −${cut.delta.removed} / ~${cut.delta.changed})`, legacy: true };
  }
  return { state: 'unstamped', detail: 'the record carries no corpus identity at all' };
}

/* 🔴 A `producerCommit` IS NOT A DURABLE REFERENCE HERE. Kodiak squash-merges, so the commit a
   record names is an ancestor of `main` only when it happens to be the squash itself. Measured
   2026-10-21 over the five trio records: three of the five cut commits are NOT ancestors of
   `origin/main`, and they exist in the primary checkout only as unreferenced objects left by the
   branch that wrote them. A fresh clone — CI — has none of the three. So "the exports at the cut"
   is a question this gate can ask here and cannot ask there, and the two answers are not the same
   verdict: a record it CANNOT read is `UNKNOWN`, never a PASS and never a FAIL. */
export function allVerdict(rows, identity, { commit = null } = {}) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const judged = rows.filter((r) => r.judged);
  const resolving = judged.filter((r) => r.state === 'resolves');
  const undecidable = judged.filter((r) => r.state === 'unresolvable');
  const failing = judged.filter((r) => r.state !== 'resolves' && r.state !== 'unresolvable');
  const nameList = (xs) => xs.map((r) => `${r.name} (${r.detail})`).join('; ');
  let status;
  let reason = null;
  if (!identity.ok) {
    status = 'NOT_RUN';
    reason = identity.reason;
  } else if (judged.length === 0) {
    status = 'NOT_RUN';
    reason = `no live record names ${identity.root}, so nothing was re-resolved`;
  } else if (failing.length > 0) {
    status = 'SHORTFALL';
    reason = `${failing.length} live record(s) no longer re-resolve: ${nameList(failing)}`;
  } else if (undecidable.length > 0) {
    status = 'UNKNOWN';
    reason = `${undecidable.length} live record(s) cannot be decided in this clone: ${nameList(undecidable)}`;
  } else {
    status = 'PASS';
  }
  const v = Verdict.make({
    gate: 'published-number-corpus',
    status,
    scope: 'internal',
    population: { checked: judged.length, eligible: rows.length, excluded: rows.length - judged.length },
    criterion: { name: 'records_reresolving', threshold: 0, unit: 'records', direction: 'lte' },
    result: status === 'NOT_RUN' ? null : { resolving: resolving.length, undecidable: undecidable.length, failing: failing.length, rows, identity },
    evidence: [SELF, RECORD_DIR],
    reason,
    producedBy: producedByOf(SELF, commit)
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`fold-generation: verdict invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return v;
}

export function readRecords(dir = RECORD_DIR, { cwd = ROOT } = {}) {
  const abs = join(cwd, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((name) => {
      try {
        return { name, record: JSON.parse(readFileSync(join(abs, name), 'utf8')) };
      } catch {
        return { name, record: null };
      }
    });
}

export function auditRecords({ cwd = ROOT, commit = null, root = TRIO } = {}) {
  const identity = corpusIdentity(root, { cwd, commit });
  const records = readRecords(RECORD_DIR, { cwd });
  const superseded = supersessionMap(records);
  const now = dataOids(root, { cwd, commit: commit ?? 'HEAD' });
  const rows = records.map(({ name, record }) => {
    const cls = classifyRecord(record, { supersededBy: superseded.get(name) ?? null, root });
    if (!cls.judged) return { name, judged: false, why: cls.why, state: null, detail: null };
    const cutCommit = typeof record?.producerCommit === 'string' ? record.producerCommit : null;
    const cut = cutCommit ? { commit: cutCommit, delta: oidDelta(dataOids(root, { cwd, commit: cutCommit }), now) } : null;
    const cmp = compareRecord(record, identity, cut);
    return { name, judged: true, why: null, state: cmp.state, detail: cmp.detail };
  });
  return { identity, rows };
}

/* ── RECOVERY ────────────────────────────────────────────────────────────────────────────────
   🔴 A `producerCommit` IS A WEAK POINTER TWO WAYS. Kodiak squash-merges, so the commit a record
   names survives in the clone that wrote it and nowhere else (measured 2026-10-21: 5 of 13 cut
   commits are not ancestors of `origin/main`). And a record can simply name the WRONG commit —
   `tch-pooled-hat-2026-09-29.json` names `f131fe57`, a residue-docs commit whose tree holds 609
   tracked files, while the record documents 658. A TREE identity has neither failure mode: it is
   computed from content, so it survives any merge policy and cannot point at the wrong tree.

   Recovery reads the objects this checkout still holds and writes that identity into the record.
   It is self-verifying: a record gets a block only when ITS OWN documented `inputs.digest`
   reproduces over the candidate tree. ∅ No reproduction, no block — the reason is recorded and
   nothing is guessed. */

/** Commits that touched `root`, newest first, cheaply prefiltered by tracked-file COUNT.
    `git ls-tree | wc -l` answers the count without reading one byte of the 430 MB corpus. */
export function cutCandidates(root = TRIO, { cwd = ROOT, files = null, limit = 40 } = {}) {
  let log;
  try {
    log = execFileSync('git', ['log', '--format=%H', `-${limit}`, '--', root], { cwd, maxBuffer: 1 << 26 });
  } catch {
    return [];
  }
  const out = [];
  for (const sha of log.toString().split('\n').filter(Boolean)) {
    if (files != null) {
      const listed = trackedFiles(root, { cwd, commit: sha });
      if (listed == null || listed.all.length !== files) continue;
    }
    out.push(sha.slice(0, 10));
  }
  return out;
}

/** The tree a record's own digest identifies, found and PROVEN rather than assumed. */
export function recoverCut(record, { cwd = ROOT, root = TRIO, limit = 40 } = {}) {
  const want = record?.inputs?.digest ?? null;
  const named = typeof record?.producerCommit === 'string' ? record.producerCommit.split(/[\s+]/)[0] : null;
  const path = String(record?.inputs?.path ?? '');
  if (path !== root) return { ok: false, reason: `the record names ${path || 'no corpus'}, not ${root}`, named, commit: null, matchedNamed: null, tried: [] };
  if (!want) return { ok: false, reason: 'the record carries no inputs.digest, so no tree can prove itself the cut', named, commit: null, matchedNamed: null, tried: [] };
  const tried = [];
  const attempt = (commit) => {
    tried.push(commit);
    const identity = corpusIdentity(root, { cwd, commit });
    return identity.ok && identity.allFilesDigest === want ? identity : null;
  };
  if (named) {
    const hit = attempt(named);
    if (hit) return { ok: true, reason: null, named, commit: named, matchedNamed: true, identity: hit, tried };
  }
  /* The named commit did not hold the tree. Search the commits that touched the corpus, with the
     file count as the prefilter, so a wrong name costs one cheap listing per candidate. */
  for (const sha of cutCandidates(root, { cwd, files: record?.inputs?.files ?? null, limit })) {
    if (sha === named) continue;
    const hit = attempt(sha);
    if (hit) return { ok: true, reason: null, named, commit: sha, matchedNamed: false, identity: hit, tried };
  }
  return {
    ok: false,
    reason: named
      ? `the record's digest ${want} reproduces at no commit this clone holds, including the ${named} it names (${tried.length} tried)`
      : `the record's digest ${want} reproduces at no commit this clone holds (${tried.length} tried)`,
    named,
    commit: null,
    matchedNamed: named ? false : null,
    tried
  };
}

/** The block a recovery writes into a record: the cut's tree identity, plus how it proved itself. */
export function recoveredBlock(rec, { at = null, by = SELF } = {}) {
  if (!rec.ok) return null;
  const block = corpusBlock(rec.identity);
  /* ∅ THE GENERATION HALF CANNOT BE RECOVERED, AND A NUMBER IS NOT A REASON TO INVENT IT. A
     producer writes `foldGeneration` scoped to the nights it READ. A legacy record states a night
     COUNT and no names, so the only generation recoverable here covers the whole root — which
     describes a population the number never opened, and would read MOVED the moment any other
     night gains a stamp. The whole-root value is kept as a fact under its own name, and the
     comparable field is null with the reason beside it. */
  return {
    ...block,
    foldGeneration: null,
    foldGenerationAtCut: block.foldGeneration,
    foldGenerationReason: `the record names no nights, so no generation describes the population it read; foldGenerationAtCut covers all ${rec.identity.nights} night(s) under ${rec.identity.root} at the cut`,
    recovered: {
      commit: rec.commit,
      namedCommit: rec.named,
      matchedNamedCommit: rec.matchedNamed,
      verifiedBy: `the record's own inputs.digest reproduces over this tree: sha256[0:12] over path\\0sha12(bytes) of all ${rec.identity.allFiles} tracked file(s) under ${rec.identity.root} reads ${rec.identity.allFilesDigest}`,
      note:
        rec.matchedNamed === false
          ? `the record names ${rec.named}, whose tree does NOT carry this digest; the identity above comes from the commit that does. Nothing in the record was edited`
          : 'the identity above comes from the commit the record names',
      by,
      at
    }
  };
}

/** Every record under `dir`, with the block recovery would write and the reason when it writes none. */
export function recoverRecords({ cwd = ROOT, root = TRIO, dir = RECORD_DIR, at = null } = {}) {
  return readRecords(dir, { cwd }).map(({ name, record }) => {
    const already = record?.corpus?.dataDigest ? record.corpus : null;
    const rec = already ? null : recoverCut(record, { cwd, root });
    return {
      name,
      record,
      already: Boolean(already),
      recovery: rec,
      block: rec ? recoveredBlock(rec, { at }) : null,
      reason: already ? 'the record already carries a corpus block' : rec.ok ? null : rec.reason
    };
  });
}

/** The verdict over a recovery sweep: every in-root record either carries a block or states why. */
export function recoverVerdict(rows, { commit = null, root = TRIO } = {}) {
  const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
  const inRoot = rows.filter((r) => String(r.record?.inputs?.path ?? '') === root);
  const covered = inRoot.filter((r) => r.already || r.block);
  const bare = inRoot.filter((r) => !r.already && !r.block);
  return Verdict.make({
    gate: 'published-number-cut-tree',
    status: inRoot.length === 0 ? 'NOT_RUN' : bare.length === 0 ? 'PASS' : 'SHORTFALL',
    population: { checked: inRoot.length, eligible: rows.length, excluded: rows.length - inRoot.length },
    criterion: { name: 'records_without_a_tree_identity', threshold: 0, unit: 'records', direction: 'lte' },
    result: inRoot.length === 0 ? null : { covered: covered.length, bare: bare.length, renamedCut: inRoot.filter((r) => r.recovery?.matchedNamed === false && r.recovery?.ok).length },
    evidence: [SELF, RECORD_DIR],
    reason:
      inRoot.length === 0
        ? `no record under ${RECORD_DIR} names ${root}`
        : bare.length
          ? `${bare.length} record(s) carry no tree identity: ${bare.map((r) => `${r.name} (${r.reason})`).join('; ')}`
          : null,
    producedBy: { tool: SELF, commit },
    at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  });
}

function gitCommitShort(cwd = ROOT) {
  try {
    return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd }).toString().trim();
  } catch {
    return null;
  }
}

function selftest() {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, extra = '') => {
    if (cond) {
      pass++;
      console.log(`  ✓ ${name}`);
    } else {
      fail++;
      console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`);
    }
  };
  const tmp = mkdtempSync(join(tmpdir(), 'foldgen-'));
  try {
    const cwd = join(tmp, 'repo');
    const mk = (rel, text) => {
      mkdirSync(join(cwd, dirname(rel)), { recursive: true });
      writeFileSync(join(cwd, rel), text);
    };
    mkdirSync(cwd, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['config', 'user.email', 'selftest@example.invalid'], { cwd });
    execFileSync('git', ['config', 'user.name', 'selftest'], { cwd });
    mk(`${TRIO}/2026-06-10/OxyDex.node-export.json`, '{"a":1}');
    mk(`${TRIO}/2026-06-11/OxyDex.node-export.json`, '{"a":2}');
    mk(`${TRIO}/2026-06-10/${STAMP}`, JSON.stringify({ codeDigest: 'aaaa1111' }));
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-qm', 'corpus'], { cwd });

    const base = corpusIdentity(TRIO, { cwd });
    ok('the identity resolves over a tracked corpus', base.ok, base.reason ?? '');
    ok('two nights, one stamped and one not', base.nights === 2 && base.stamped === 1 && base.unstamped === 1, `${base.nights}/${base.stamped}/${base.unstamped}`);
    ok('∅ the unstamped night is NAMED, not counted away', base.unstampedNights.join() === '2026-06-11');
    ok('the data digest ignores the stamp file', base.dataFiles === 2 && base.allFiles === 3);
    ok('unscoped, the tree digest IS the all-files digest', base.treeDigest === base.allFilesDigest, `${base.treeDigest} vs ${base.allFilesDigest}`);
    /* THE GATE'S RECIPE, spelled independently: `git ls-files` order, every file, stamps included. */
    const gateDigest = (() => {
      const tracked = execFileSync('git', ['ls-files', '-z', '--', TRIO], { cwd }).toString().split('\0').filter(Boolean);
      return sha12(tracked.map((f) => `${f}\0${sha12(readFileSync(join(cwd, f)))}`).join('\n'));
    })();
    const scopedBase = corpusIdentity(TRIO, { cwd, nights: ['2026-06-11'] });
    ok('SCOPED · the tree digest still covers the whole tree, which is what the gate recomputes', scopedBase.treeDigest === gateDigest, `${scopedBase.treeDigest} vs gate ${gateDigest}`);
    ok('SCOPED · and the scoped data digest is NOT that value, which is the residue this guards', scopedBase.dataDigest !== gateDigest);
    ok(
      'the printed stamp carries the gate value',
      stampFields(corpusBlock(scopedBase), { day: '2026-11-01' }).attrs?.includes(`inputsDigest=${gateDigest}`) === true,
      stampFields(corpusBlock(scopedBase), { day: '2026-11-01' }).attrs ?? ''
    );

    /* THE MEASURED DEFECT, as a test: writing provenance must not move the data digest. */
    mk(`${TRIO}/2026-06-11/${STAMP}`, JSON.stringify({ codeDigest: 'aaaa1111' }));
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-qm', 'stamp the second night'], { cwd });
    const stamped = corpusIdentity(TRIO, { cwd });
    ok('PROVENANCE ONLY · the data digest holds when a stamp is added', stamped.dataDigest === base.dataDigest, `${base.dataDigest} → ${stamped.dataDigest}`);
    ok('PROVENANCE ONLY · the all-files digest moves, which is why no number may rest on it', stamped.allFilesDigest !== base.allFilesDigest);
    ok('the fold generation moves, because the corpus now attributes a night it could not before', stamped.generation !== base.generation);

    /* A record carrying the new block. */
    const rec = { inputs: { path: TRIO }, corpus: corpusBlock(stamped) };
    ok('a record cut now re-resolves', compareRecord(rec, stamped).state === 'resolves');
    const older = { inputs: { path: TRIO }, corpus: corpusBlock(base) };
    const moved = compareRecord(older, stamped);
    ok('a record cut before the stamp reads MOVED and names which half moved', moved.state === 'moved' && moved.genMoved === true && moved.dataMoved === false, moved.detail ?? '');
    ok('a record naming another corpus is not judged', classifyRecord({ inputs: { path: 'uploads/other' } }).judged === false);
    ok('a superseded record is not judged', classifyRecord({ inputs: { path: TRIO } }, { supersededBy: 'newer.json' }).judged === false);
    ok(
      'THE REAL SHAPE · a `supersedes` path followed by prose still yields the bare name',
      supersededName('analysis/published-numbers/tch-pooled-hat-2026-09-21.json (inputs 19c31a194ec7, 441 files, 63 nights — the whole-corpus re-fold moved the tree under it)') ===
        'tch-pooled-hat-2026-09-21.json'
    );
    ok('a `supersedes` field that names no record yields null', supersededName('nothing here') === null && supersededName(undefined) === null);
    ok('the oid map skips the stamps', dataOids(TRIO, { cwd }).size === 2 && ![...dataOids(TRIO, { cwd }).keys()].some((k) => k.endsWith(STAMP)));
    ok('an unknown commit gives no oid map, so the comparison refuses rather than passing', dataOids(TRIO, { cwd, commit: 'deadbee' }) === null);
    ok('oidDelta over a null side is null, never a zero delta', oidDelta(null, dataOids(TRIO, { cwd })) === null);
    {
      const headOids = dataOids(TRIO, { cwd });
      const atCut = dataOids(TRIO, { cwd, commit: 'HEAD~1' });
      ok('PROVENANCE ONLY · the exports did not move across the stamp commit', oidDelta(atCut, headOids)?.moved === 0, JSON.stringify(oidDelta(atCut, headOids)));
      const legacyRec = { inputs: { path: TRIO, digest: 'deadbeef0000' }, producerCommit: 'HEAD~1' };
      const noMove = compareRecord(legacyRec, stamped, { commit: 'HEAD~1', delta: { added: 0, removed: 0, changed: 0, moved: 0 } });
      ok('a legacy record whose exports held reads RESOLVES and names the stamp as the cause', noMove.state === 'resolves' && noMove.detail.includes(STAMP), noMove.detail ?? '');
      const didMove = compareRecord(legacyRec, stamped, { commit: 'HEAD~1', delta: { added: 1, removed: 0, changed: 2, moved: 3 } });
      ok('a legacy record whose exports moved reads MOVED with the counts', didMove.state === 'moved' && didMove.detail.includes('3 export file(s) moved'));
      ok('a legacy record with no producerCommit cannot tell the two apart, and says so', compareRecord({ inputs: { path: TRIO, digest: 'deadbeef0000' } }, stamped, null).state === 'moved');
      ok('a legacy record whose cut commit is gone reads UNRESOLVABLE, never a pass', compareRecord(legacyRec, stamped, { commit: 'deadbee', delta: null }).state === 'unresolvable');
    }
    ok('supersession is read from the records themselves', supersessionMap([{ name: 'new.json', record: { supersedes: 'analysis/published-numbers/old.json' } }]).get('old.json') === 'new.json');
    ok('a record with no corpus identity is UNSTAMPED, never a pass', compareRecord({ inputs: { path: TRIO } }, stamped).state === 'unstamped');

    /* An unreadable stamp is an unstamped night, not a generation of its own. */
    mk(`${TRIO}/2026-06-11/${STAMP}`, 'not json');
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-qm', 'corrupt a stamp'], { cwd });
    const broken = corpusIdentity(TRIO, { cwd });
    ok('∅ an unreadable stamp leaves its night UNSTAMPED', broken.unstamped === 1 && broken.unstampedNights.join() === '2026-06-11');

    const V = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
    const good = allVerdict([{ name: 'a.json', judged: true, state: 'resolves', detail: null }], stamped, { commit: 'abcd1234' });
    ok('the PASS verdict validates', V.validate(good).ok, V.validate(good).errors.join(' | '));
    ok('the PASS verdict counts one checked record', good.population.checked === 1 && good.population.excluded === 0);
    const bad = allVerdict(
      [
        { name: 'a.json', judged: true, state: 'moved', detail: 'the fold generation moved while the exports did not' },
        { name: 'b.json', judged: false, why: 'names another corpus', state: null, detail: null }
      ],
      stamped,
      { commit: 'abcd1234' }
    );
    ok('a moved record reads SHORTFALL with a reason', bad.status === 'SHORTFALL' && typeof bad.reason === 'string' && bad.reason.includes('a.json'));
    ok('checked + excluded = eligible', bad.population.checked + bad.population.excluded === bad.population.eligible);
    ok('the SHORTFALL verdict validates', V.validate(bad).ok, V.validate(bad).errors.join(' | '));
    const unk = allVerdict([{ name: 'a.json', judged: true, state: 'unresolvable', detail: "the record's producerCommit deadbee is not in this clone" }], stamped, { commit: 'abcd1234' });
    ok('a record this clone cannot decide reads UNKNOWN, never PASS and never FAIL', unk.status === 'UNKNOWN' && unk.reason.includes('a.json'), unk.status);
    ok('the UNKNOWN verdict validates and still counts the record as checked', V.validate(unk).ok && unk.population.checked === 1);
    const mixed = allVerdict(
      [
        { name: 'a.json', judged: true, state: 'unresolvable', detail: 'gone' },
        { name: 'b.json', judged: true, state: 'moved', detail: 'the exports moved' }
      ],
      stamped,
      { commit: 'abcd1234' }
    );
    ok('a real movement outranks an undecidable one', mixed.status === 'SHORTFALL' && mixed.reason.includes('b.json') && !mixed.reason.includes('a.json'));

    const none = allVerdict([{ name: 'b.json', judged: false, why: 'names another corpus', state: null, detail: null }], stamped, { commit: 'abcd1234' });
    ok('NOT_RUN when no live record names the corpus', none.status === 'NOT_RUN' && none.result === null);
    /* THE DEFECT MY OWN FIRST SPELLING CARRIED: a file beside the night folders is not a night. */
    mk(`${TRIO}/trio-batch-verdicts.json`, '{"v":1}');
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-qm', 'a root-level artifact beside the nights'], { cwd });
    const withRootFile = corpusIdentity(TRIO, { cwd });
    ok('a root-level file is NOT a night', withRootFile.nights === 2 && withRootFile.rootFiles === 1, `${withRootFile.nights} night(s)`);
    ok('a root-level file still counts as data', withRootFile.dataFiles === 3 && withRootFile.dataDigest !== broken.dataDigest);

    /* A FOLDER OUTSIDE THE CHECKOUT · equal bytes give the digest that git gives, and the run's own bytes
       decide. The root file counts only when the committed index lists it. */
    const away = mkdtempSync(join(tmpdir(), 'fold-folder-'));
    try {
      cpSync(join(cwd, TRIO), away, { recursive: true });
      const night1 = withRootFile.nightNames[0];
      const inGit = corpusRecord(join(cwd, TRIO), { cwd, nights: [night1] });
      const outside = corpusRecord(away, { cwd, nights: [night1] });
      ok(
        'folder · a copy outside the checkout gives the digest that git gives',
        outside.resolvable && outside.dataDigest === inGit.dataDigest && outside.foldGeneration === inGit.foldGeneration,
        `${outside.dataDigest} against ${inGit.dataDigest}`
      );
      ok('folder · the record names no host path', !JSON.stringify(outside).includes(away) && outside.root === TRIO);
      ok('folder · a run record beside the nights is no fold', corpusIdentity(TRIO, { cwd, dir: away }).rootFiles === 0);
      const listed = foldFolder(away).paths[0];
      writeFileSync(join(away, listed.slice(TRIO.length + 1)), 'changed');
      const changed = corpusIdentity(TRIO, { cwd, dir: away });
      ok('folder · a changed file moves the digest', changed.allFilesDigest !== corpusIdentity(TRIO, { cwd, nights: withRootFile.nightNames }).allFilesDigest);
      /* A folder INSIDE the checkout that git does not track: the index names other bytes. */
      const bare = mkdtempSync(join(tmpdir(), 'fold-bare-'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: bare });
        cpSync(away, join(bare, TRIO), { recursive: true });
        const files = foldFolder(join(cwd, TRIO)).paths.map((p) => ({ path: p.slice(TRIO.length + 1), bytes: readFileSync(join(cwd, p)) }));
        const stamps = Object.fromEntries(files.filter((f) => f.path.endsWith(`/${STAMP}`)).map((f) => [f.path.split('/')[0], f.bytes.toString()]));
        mkdirSync(join(bare, dirname(INDEX_REL)), { recursive: true });
        writeFileSync(join(bare, INDEX_REL), JSON.stringify({ files: files.map((f) => ({ path: f.path, sha256: createHash('sha256').update(f.bytes).digest('hex') })), stamps }));
        const byIndex = corpusIdentity(TRIO, { cwd: bare });
        ok(
          'index · with no tracked fold the committed index answers',
          byIndex.ok && byIndex.listedBy === 'index' && byIndex.allFilesDigest === corpusIdentity(TRIO, { cwd, nights: withRootFile.nightNames }).allFilesDigest
        );
        ok(
          'folder · an untracked folder in the checkout answers for its own bytes, not for the index',
          corpusRecord(join(bare, TRIO), { cwd: bare }).treeDigest === changed.treeDigest && changed.treeDigest !== byIndex.treeDigest
        );
      } finally {
        rmSync(bare, { recursive: true, force: true });
      }
    } finally {
      rmSync(away, { recursive: true, force: true });
    }

    /* SCOPING · the generation over the nights a consumer READ, not over every folder. */
    const scoped = corpusIdentity(TRIO, { cwd, nights: ['2026-06-10'] });
    ok('a scoped identity covers only the named night', scoped.nights === 1 && scoped.scopedTo === 1 && scoped.unstamped === 0);
    ok('scoping changes the generation, because it answers a different question', scoped.generation !== withRootFile.generation);
    ok('a scoped identity carries its own data digest', scoped.dataDigest !== withRootFile.dataDigest && scoped.dataFiles === 1);
    ok('∅ scoping to a night that is not there is NOT_RUN with a reason', corpusIdentity(TRIO, { cwd, nights: ['1999-01-01'] }).ok === false);
    ok('an unscoped identity says so, rather than claiming a scope of zero', withRootFile.scopedTo === null);
    ok('repoRelative returns the relative root', repoRelative(join(cwd, TRIO), { cwd }) === TRIO);
    ok('∅ repoRelative refuses a path outside the checkout', repoRelative('/etc', { cwd }) === null);

    /* ══ CUT-TREE RECOVERY ══ a record cut before the block existed, proven against its own digest.
       The planted truth is the same four-commit history above: commit 1 carries 3 tracked files
       under the root, the later ones carry 4, 4 and 5. */
    {
      const shaOf = (rev) => execFileSync('git', ['rev-parse', '--short=10', rev], { cwd }).toString().trim();
      const cut = corpusIdentity(TRIO, { cwd, commit: 'HEAD~3' });
      const head = corpusIdentity(TRIO, { cwd });
      const mkRec = (over = {}) => ({ inputs: { path: TRIO, digest: cut.allFilesDigest, files: cut.allFiles }, producerCommit: shaOf('HEAD~3'), ...over });

      const named = recoverCut(mkRec(), { cwd });
      ok('the cut tree is found at the commit the record names', named.ok && named.matchedNamed === true && named.commit === shaOf('HEAD~3'), named.reason ?? named.commit);
      ok('the recovery PROVES itself: the identity it returns carries the record’s own digest', named.identity?.allFilesDigest === cut.allFilesDigest);

      /* THE MEASURED DEFECT · a producerCommit can name a tree it never held. */
      const wrong = recoverCut(mkRec({ producerCommit: shaOf('HEAD') }), { cwd });
      ok(
        'A RECORD CAN NAME THE WRONG COMMIT · the digest still finds the tree that holds it',
        wrong.ok && wrong.matchedNamed === false && wrong.commit === shaOf('HEAD~3'),
        wrong.reason ?? wrong.commit
      );
      ok('the wrong name is kept beside the proven one, never overwritten', wrong.named === shaOf('HEAD'));

      ok(
        '∅ a digest that reproduces nowhere yields NO commit and a reason',
        (() => {
          const r = recoverCut(mkRec({ inputs: { path: TRIO, digest: 'deadbeef0000' } }), { cwd });
          return r.ok === false && r.commit === null && typeof r.reason === 'string';
        })()
      );
      ok('∅ a record with no digest cannot be proven, and is refused rather than guessed', recoverCut({ inputs: { path: TRIO }, producerCommit: shaOf('HEAD') }, { cwd }).ok === false);
      ok('∅ a record naming another corpus is refused by the recovery too', recoverCut(mkRec({ inputs: { path: 'uploads/other', digest: cut.allFilesDigest } }), { cwd }).ok === false);

      ok(
        'the file COUNT prefilters the candidates, so a wrong name costs one listing each',
        cutCandidates(TRIO, { cwd, files: cut.allFiles }).length === 1 && cutCandidates(TRIO, { cwd }).length === 4
      );
      ok('∅ a file count no commit carries leaves no candidate, rather than falling back to HEAD', cutCandidates(TRIO, { cwd, files: 999 }).length === 0);

      const block = recoveredBlock(named, { at: '2026-10-21' });
      ok('the recovered block carries the cut’s DATA identity', block.dataDigest === cut.dataDigest && block.dataFiles === cut.dataFiles);
      ok('∅ THE GENERATION HALF IS NULL, because the record names no nights', block.foldGeneration === null && typeof block.foldGenerationReason === 'string');
      ok('the whole-root generation is kept under its OWN name, never as the comparable one', block.foldGenerationAtCut === cut.generation);
      ok('the block says how it proved itself, by quoting the digest it reproduced', block.recovered.verifiedBy.includes(cut.allFilesDigest));
      ok('∅ a refused recovery yields no block at all', recoveredBlock({ ok: false }) === null);

      /* ── THE STAMP FIELDS A PUBLISHED TABLE OWES. Both branches run here, because the corpus the
         fleet reads has every read night stamped, so the ∅ branch is unreachable from a real run and
         would otherwise ship unexercised. */
      const stampedBlock = {
        root: TRIO,
        resolvable: true,
        dataDigest: 'cccccccccccc',
        treeDigest: 'aaaaaaaaaaaa',
        foldGeneration: 'bbbbbbbbbbbb',
        nights: 2,
        stamped: 2,
        unstamped: 0,
        scopedToNightsRead: null
      };
      const sf = stampFields(stampedBlock, { producer: 'tools/p.mjs', invocation: '--dir x', day: '2026-11-01' });
      ok(
        'the stamp line carries the producer, the inputs, the digest, the generation and the day',
        sf.attrs ===
          'producer=tools/p.mjs invocation="--dir x" inputs=' + TRIO + ' inputsDigest=aaaaaaaaaaaa foldGeneration=bbbbbbbbbbbb foldNights=2 foldStamped=2 foldScope=all generated=2026-11-01',
        sf.attrs
      );
      ok('a resolvable generation leaves no reason to state', sf.reason === null);
      /* Shrike 869 S3: two runs over different night sets must print different lines, so the counts
         and the scope travel with the hash. */
      const scoped = stampFields({ ...stampedBlock, nights: 1, stamped: 1, scopedToNightsRead: 1 }, { producer: 'tools/p.mjs', day: '2026-11-01' });
      ok('a scoped run names its night count and its scope beside the generation', / foldNights=1 foldStamped=1 foldScope=only-1 generated=/.test(scoped.attrs ?? ''), scoped.attrs);
      ok('two night sets give two different stamp lines', scoped.attrs !== stampFields(stampedBlock, { producer: 'tools/p.mjs', day: '2026-11-01' }).attrs);
      const bare = stampFields({ root: TRIO, resolvable: true, treeDigest: 'aaaaaaaaaaaa', foldGeneration: 'bbbbbbbbbbbb' }, { producer: 'tools/p.mjs', day: '2026-11-01' });
      ok('∅ a block with no counts prints no count attribute, never a 0 or a null', bare.attrs !== null && !/fold(Nights|Stamped|Scope)=/.test(bare.attrs), bare.attrs);
      const holey = stampFields({ ...stampedBlock, foldGeneration: null, unstamped: 5, nights: 90 }, { producer: 'tools/p.mjs', day: '2026-11-01' });
      ok('∅ an unstamped night read drops the ATTRIBUTE, never the stamp', holey.attrs !== null && !holey.attrs.includes('foldGeneration'), holey.attrs);
      ok('∅ and the line still counts the nights read and the nights stamped', / foldNights=90 foldStamped=2 /.test(holey.attrs ?? ''), holey.attrs);
      ok('∅ and the reason counts the nights that cannot be attributed', holey.reason === '5 of the 90 night(s) read carry no fold stamp, so no generation describes this population', holey.reason);
      ok(
        '∅ an unresolvable corpus yields NO attributes, and quotes the block’s own reason',
        (() => {
          const r = stampFields({ resolvable: false, reason: 'the corpus is outside this checkout' }, { day: '2026-11-01' });
          return r.attrs === null && r.reason === 'the corpus is outside this checkout';
        })()
      );
      ok('∅ a stamp dated by the reader is refused: no day, no attributes', stampFields(stampedBlock, {}).attrs === null);
      ok('∅ a block with no tree digest prints NO line, never the data digest in its place', stampFields({ ...stampedBlock, treeDigest: null }, { day: '2026-11-01' }).attrs === null);
      ok('the owed-output note names the one field the producer cannot know', STAMP_OUTPUT_OWED.includes('output=') && STAMP_OUTPUT_OWED.includes('paste'));

      /* A record carrying a recovered block is judged on the data half ALONE. */
      const atCutRec = { inputs: { path: TRIO }, corpus: block };
      const cmp = compareRecord(atCutRec, cut);
      ok('a recovered record re-resolves against the tree it was cut from', cmp.state === 'resolves' && cmp.detail.includes(cut.dataDigest), cmp.detail ?? cmp.state);
      const movedCmp = compareRecord(atCutRec, head);
      ok('the data half still reads MOVED when the exports move under it', movedCmp.state === 'moved' && movedCmp.dataMoved === true && movedCmp.genMoved === null, movedCmp.detail ?? movedCmp.state);

      const rowOk = { name: 'a.json', record: { inputs: { path: TRIO } }, already: false, recovery: named, block, reason: null };
      const rowBare = { name: 'b.json', record: { inputs: { path: TRIO } }, already: false, recovery: { ok: false }, block: null, reason: 'the record carries no inputs.digest' };
      const rowOut = { name: 'c.json', record: { inputs: { path: 'uploads/other' } }, already: false, recovery: null, block: null, reason: null };
      const vOk = recoverVerdict([rowOk, rowOut], { commit: 'abcd1234' });
      ok('a sweep where every in-root record carries an identity is PASS', vOk.status === 'PASS' && vOk.population.checked === 1 && vOk.population.excluded === 1);
      ok(
        'the recovery verdict validates',
        createRequire(import.meta.url)(join(ROOT, 'verdict.js')).validate(vOk).ok,
        createRequire(import.meta.url)(join(ROOT, 'verdict.js'))
          .validate(vOk)
          .errors.join(' | ')
      );
      const vBare = recoverVerdict([rowOk, rowBare], { commit: 'abcd1234' });
      ok('∅ a record with no identity reads SHORTFALL and is NAMED', vBare.status === 'SHORTFALL' && vBare.reason.includes('b.json'), vBare.status);
      ok('checked + excluded = eligible in the recovery verdict', vBare.population.checked + vBare.population.excluded === vBare.population.eligible);
      ok('∅ a sweep with no in-root record is NOT_RUN, never a PASS over nothing', recoverVerdict([rowOut], { commit: 'abcd1234' }).status === 'NOT_RUN');
      ok('a cut recovered at an unnamed commit is COUNTED, not hidden', vOk.result.renamedCut === 0 && recoverVerdict([{ ...rowOk, recovery: wrong }], { commit: 'abcd1234' }).result.renamedCut === 1);

      /* THE WRITER · a record is rewritten in its OWN layout, or the added block is buried. */
      ok('a one-space record keeps one space', recordIndent('{\n "a": 1\n}\n') === 1);
      ok('a two-space record keeps two', recordIndent('{\n  "a": 1\n}\n') === 2);
      ok('an unrecognised layout falls back to two, the JSON default', recordIndent('{}') === 2 && recordIndent(null) === 2);
    }

    /* ERA ATTRIBUTION · a fixture carrying all three cases: a stamped three-leg night, an unstamped
       2-of-3 night, and the night that breaks the proxy by carrying three legs with no stamp. */
    {
      const ERA = 'uploads/era';
      const exp = (night, node) => mk(`${ERA}/${night}/${node}_${night}${EXPORT_SUFFIX}`, '{"x":1}');
      for (const n of ['ECGDex', 'OxyDex', 'PpgDex']) exp('2026-07-01', n);
      mk(`${ERA}/2026-07-01/${STAMP}`, JSON.stringify({ codeDigest: 'bbbb2222' }));
      for (const n of ['OxyDex', 'PpgDex', 'PpgDexFinger']) exp('2026-07-02', n);
      for (const n of ['ECGDex', 'OxyDex', 'PpgDex']) exp('2026-07-03', n);
      mk(`${ERA}/README.md`, 'a root-level file is not a night\n');
      execFileSync('git', ['add', '-A'], { cwd });
      execFileSync('git', ['commit', '-qm', 'era fixture'], { cwd });

      ok('a suffixed export resolves to its node', nodeOfExport('OxyDex_2026-07-01.node-export.json') === 'OxyDex');
      ok('🔴 PpgDexFinger is NOT read as the PpgDex leg', nodeOfExport('PpgDexFinger_2026-07-31.node-export.json') === 'PpgDexFinger');
      ok('a bare export name resolves too', nodeOfExport(`OxyDex${EXPORT_SUFFIX}`) === 'OxyDex');
      ok('∅ a file that is not an export is no node', nodeOfExport('.trio-stamp') === null && nodeOfExport('README.md') === null);

      const c = eraCensus(ERA, { cwd });
      ok('the census reads three nights, one of them stamped', c.ok && c.nights === 3 && c.stamped === 1 && c.unstamped === 2, `${c.nights}/${c.stamped}/${c.unstamped}`);
      ok('a root-level file is not counted as a night', c.nights === 3);
      ok('every export is attributed, and the parts sum to the whole', c.exports.total === 9 && c.exports.recorded === 3 && c.exports.unrecorded === 6, JSON.stringify(c.exports));
      ok(
        'the unrecorded exports are counted per node',
        JSON.stringify(c.unrecordedByNode) === JSON.stringify({ ECGDex: 1, OxyDex: 2, PpgDex: 2, PpgDexFinger: 1 }),
        JSON.stringify(c.unrecordedByNode)
      );
      ok(
        'the unrecorded nights are named in order, each with its own nodes sorted',
        c.unrecordedNights.map((r) => r.night).join() === '2026-07-02,2026-07-03' && c.unrecordedNights[0].nodes.join() === 'OxyDex,PpgDex,PpgDexFinger'
      );

      /* ── WHY, NOT ONLY HOW MANY ────────────────────────────────────────────────
         A re-fold stamps a night the fold PLANS, so the remedy for an unstamped night turns on
         whether any recorded fold ever planned it. ∅ With no ledger the census reports that it could
         not look, and never reads an absent ledger as "no fold ever planned this night". */
      ok(
        '∅ no fold ledger ⇒ every unstamped night reads null, under one named reason',
        c.foldLedger.ok === false &&
          /absent or unreadable/.test(c.foldLedger.reason) &&
          c.unrecordedNights.every((r) => r.reason === null) &&
          JSON.stringify(c.unstampedByReason) === JSON.stringify({ 'unknown-no-ledger': 2 }),
        `${c.foldLedger.reason} · ${JSON.stringify(c.unstampedByReason)}`
      );
      mk(FOLD_LEDGER, JSON.stringify({ folds: [{ nights: [{ key: '2026-07-02' }] }] }));
      execFileSync('git', ['add', '-A'], { cwd });
      execFileSync('git', ['commit', '-qm', 'a fold ledger naming one of the two unstamped nights'], { cwd });
      const cL = eraCensus(ERA, { cwd });
      const byN = (n) => cL.unrecordedNights.find((r) => r.night === n);
      ok(
        '🔴 a night a recorded fold planned is curable by a re-fold; a night it never planned is not',
        cL.foldLedger.ok && cL.foldLedger.nights === 1 && byN('2026-07-02').reason === 'folded-not-stamped' && byN('2026-07-03').reason === 'no-fold-record',
        JSON.stringify(cL.unrecordedNights)
      );
      ok(
        'the per-reason tally sums to the unstamped count, over the stated vocabulary only',
        Object.keys(cL.unstampedByReason).every((k) => ERA_UNSTAMPED_REASONS.indexOf(k) >= 0) && Object.values(cL.unstampedByReason).reduce((a, b) => a + b, 0) === cL.unstamped,
        JSON.stringify(cL.unstampedByReason)
      );

      /* ── STALE DIGEST · a stamp names the code that folded its night, so against today's digest a night
         is current or stale. The fixture holds ONE of each, in a root of its own. */
      {
        const ER2 = 'uploads/era-digest';
        for (const [night, dg] of [
          ['2026-08-01', 'CUR00000'],
          ['2026-08-02', 'OLD11111']
        ]) {
          mk(`${ER2}/${night}/OxyDex_${night}${EXPORT_SUFFIX}`, '{"x":1}');
          mk(`${ER2}/${night}/${STAMP}`, JSON.stringify({ codeDigest: dg }));
        }
        execFileSync('git', ['add', '-A'], { cwd });
        execFileSync('git', ['commit', '-qm', 'digest fixture'], { cwd });
        const cd = eraCensus(ER2, { cwd, currentDigest: 'CUR00000' });
        ok('1 of 2 stamped nights carries the current digest', cd.stamped === 2 && cd.digestCurrent === 1, `${cd.stamped}/${cd.digestCurrent}`);
        ok(
          '🔴 the stale night is NAMED with the digest it carries',
          JSON.stringify(cd.staleDigestNights) === JSON.stringify([{ night: '2026-08-02', digest: 'OLD11111' }]),
          JSON.stringify(cd.staleDigestNights)
        );
        ok(
          'CONTROL · every stamp current ⇒ no stale night, and the count is the whole',
          (() => {
            const all = eraCensus(ER2, { cwd, currentDigest: 'OLD11111' });
            return all.digestCurrent === 1 && all.staleDigestNights.length === 1;
          })()
        );
        const none = eraCensus(ER2, { cwd });
        ok('∅ no current digest ⇒ the comparison is unmade, so null and never 0', none.digestCurrent === null && none.staleDigestNights === null && none.currentDigest === null);
        ok(
          'the report line carries the count and the name',
          staleDigestLines(cd).join('\n').includes('1 of 2 stamped night(s) carry today') && staleDigestLines(cd).join('\n').includes('2026-08-02 (OLD11111)')
        );
        ok('∅ the report line of an unmade comparison says so', /not compared/.test(staleDigestLines(none).join('')));
        ok('the committed verdict result holds no field that moves with the code', !('currentDigest' in eraVerdict(cd, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' }).result));
        const cur = currentCodeDigest();
        ok("today's digest resolves to sixteen hex digits", typeof cur === 'string' && /^[0-9a-f]{16}$/.test(cur), String(cur));
        /* THE DRIFT PIN. The orchestrator's own block is evaluated with this checkout's root, so a
           change to its recipe that this reader does not copy reds here and not in a stale report. */
        {
          const tb = readFileSync(join(ROOT, 'tools', 'trio-batch.mjs'), 'utf8');
          const mods = tb.slice(tb.indexOf('const COMPUTE_MODULES'), tb.indexOf('const inputDigest'));
          const theirs = new Function('join', 'ROOT', 'existsSync', 'readFileSync', 'createHash', `${mods}\nreturn CODE_DIGEST;`)(join, ROOT, existsSync, readFileSync, createHash);
          ok('🔴 the digest this reader computes IS the digest trio-batch stamps', cur === theirs, `${cur} vs ${theirs}`);
        }
        ok('∅ a root with no orchestrator yields null, not a digest of nothing', currentCodeDigest(join(cwd, 'no-such-root')) === null);
      }

      const v = eraVerdict(c, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' });
      ok(
        '🔴 a three-leg night with no stamp is a NAMED disagreement, not a count',
        v.status === 'FAIL' && v.reason.includes('2026-07-03') && !v.reason.includes('2026-07-02'),
        `${v.status} · ${v.reason}`
      );
      ok('the criterion is pre-stated and is the disagreement count', v.criterion.name === 'stamp_three_leg_disagreements' && v.criterion.threshold === 0 && v.criterion.direction === 'lte');
      /* The criterion's unit is nights, so the population counts nights. The fixture holds 9
         exports over 3 nights, so the leg reds the moment the count goes back to the exports. */
      ok(
        'checked + excluded = eligible over the NIGHTS the criterion counts, never the exports',
        v.population.checked + v.population.excluded === v.population.eligible && v.population.checked === c.nights && c.nights === 3 && c.exports.total === 9,
        `checked ${v.population.checked} · nights ${c.nights} · exports ${c.exports.total}`
      );
      ok(
        'the era verdict validates under verdict.js',
        createRequire(import.meta.url)(join(ROOT, 'verdict.js')).validate(v).ok,
        createRequire(import.meta.url)(join(ROOT, 'verdict.js'))
          .validate(v)
          .errors.join(' | ')
      );

      mk(`${ERA}/2026-07-03/${STAMP}`, JSON.stringify({ codeDigest: 'cccc3333' }));
      execFileSync('git', ['add', '-A'], { cwd });
      execFileSync('git', ['commit', '-qm', 'stamp the three-leg night'], { cwd });
      const c2 = eraCensus(ERA, { cwd });
      const v2 = eraVerdict(c2, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' });
      ok(
        'stamping the three-leg night clears the disagreement and moves 3 exports into a recorded era',
        v2.status === 'PASS' && v2.reason === null && c2.exports.recorded === 6 && c2.exports.unrecorded === 3,
        `${v2.status} · ${JSON.stringify(c2.exports)}`
      );
      ok('an unstamped 2-of-3 night keeps the proxy intact', c2.proxy.threeLegNights === 2 && c2.proxy.stampedNights === 2 && c2.proxy.disagreements.length === 0);

      /* ── THE SECOND READER TRIPLE · residue `2026-10-12-rejected-trio-nights-keep-exports-no-fold-rewrites`
         The fold triple's equality held on the tree while a beat reader's triple went unmeasured, so
         these legs pin the triple LIST, each triple's own test, and the night the old shape missed. */
      ok('two reader triples are named, not inferred', ERA_READER_TRIPLES.length === 2 && ERA_READER_TRIPLES.map((x) => x.name).join() === 'fold,beat');
      ok('the fold triple is the three the fold requires, under equality', ERA_READER_TRIPLES[0].nodes.join() === 'ECGDex,OxyDex,PpgDex' && ERA_READER_TRIPLES[0].test === 'equality');
      ok('🔴 the beat triple takes the second optical placement, NOT the ring', ERA_BEAT_NODES.join() === 'ECGDex,PpgDex,PpgDexFinger' && ERA_READER_TRIPLES[1].test === 'containment');
      ok(
        'every triple names the readers that require it',
        ERA_READER_TRIPLES.every((x) => x.readers.length > 0 && x.readers.every((r) => r.startsWith('tools/')))
      );

      const beatOf = (census) => census.proxies.find((x) => x.name === 'beat');
      ok('a 2-of-3 night on the beat triple is ONE AWAY, never a holder', beatOf(c2).tripleNights === 0 && beatOf(c2).oneAway === 1 && beatOf(c2).oneAwayNights.join() === '2026-07-02');
      ok('∅ one-away is a tripwire, not a violation — the third export is absent', eraVerdict(c2, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' }).status === 'PASS');
      ok('a stamped night that does not hold a containment triple is ordinary', beatOf(c2).stampedNotHolding === 2 && beatOf(c2).unstampedHolding === 0, JSON.stringify(beatOf(c2)));

      for (const n of ['ECGDex', 'PpgDex', 'PpgDexFinger']) exp('2026-07-04', n);
      execFileSync('git', ['add', '-A'], { cwd });
      execFileSync('git', ['commit', '-qm', 'a beat-triple night with no stamp'], { cwd });
      const c3 = eraCensus(ERA, { cwd });
      const v3 = eraVerdict(c3, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' });
      ok(
        '🔴 an UNSTAMPED night holding the beat triple is a violation the fold triple cannot see',
        c3.proxy.disagreements.length === 0 && v3.status === 'FAIL' && v3.reason.includes('2026-07-04') && v3.reason.includes('beat'),
        `${v3.status} · ${c3.proxy.disagreements.length} fold disagreement(s) · ${v3.reason}`
      );
      ok('…counted and named on its own triple', beatOf(c3).unstampedHolding === 1 && beatOf(c3).unstampedHoldingNights.join() === '2026-07-04');
      ok('…while the fold triple stays intact', c3.proxies[0].unstampedHolding === 0 && c3.proxies[0].tripleNights === 2 && c3.stamped === 2);
      ok(
        'the failing verdict still validates under verdict.js',
        createRequire(import.meta.url)(join(ROOT, 'verdict.js')).validate(v3).ok,
        createRequire(import.meta.url)(join(ROOT, 'verdict.js'))
          .validate(v3)
          .errors.join(' | ')
      );
      ok('the criterion did not move with the new triple', v3.criterion.name === 'stamp_three_leg_disagreements' && v3.criterion.threshold === 0);

      /* The reason builder is PURE, so both shapes are pinned with no tree at all. */
      ok('∅ two empty lists are no reason, never an empty string', eraReason([], []) === null);
      ok('a fold disagreement reads as a night', eraReason([{ night: '2026-01-01' }], []).includes('2026-01-01'));
      ok(
        'a triple violation names the triple and the night',
        eraReason([], [{ triple: 'beat', night: '2026-01-02', why: 'holds the triple with no stamp' }]) === '2026-01-02 holds the triple with no stamp (beat triple)'
      );
      ok('a triple-level violation carries no night', eraReason([], [{ triple: 'fold', night: null, why: '3 night(s) hold the triple and 2 carry a stamp' }]).startsWith('the fold triple:'));
      ok('a one-away list is capped at the names it prints', ERA_TRIPLE_NAMES === 6 && tripleExposure(ERA_READER_TRIPLES[1], new Map(), new Set()).oneAwayNights.length === 0);

      const absent = eraCensus('uploads/no-such-root', { cwd });
      const vAbsent = eraVerdict(absent, { commit: 'abcd1234', at: '2026-10-27T00:00:00Z' });
      ok(
        '∅ an unlistable root is NOT_RUN with a reason and no result, never a PASS over zero',
        absent.ok === false && absent.proxies === null && vAbsent.status === 'NOT_RUN' && vAbsent.result === null && typeof vAbsent.reason === 'string'
      );
      ok('the artifact text is one JSON object and one trailing newline', eraText(v2).endsWith('}\n') && JSON.stringify(JSON.parse(eraText(v2))) === JSON.stringify(v2));
      ok('the artifact path is under analysis/', ERA_ARTIFACT === 'analysis/trio-export-era.json');
    }

    /* ── THE PARTIAL-LEG CONSUMER'S LINE ───────────────────────────────────────────────────────
       Residue 2026-10-27-partial-leg-consumers-read-exports-with-no-recorded-code-era. The legs
       that matter are the ENDS: a fully stamped population must not read as a warning, and an
       UNMEASURED corpus must never read as "no unrecorded nights". Both halves, because one alone
       cannot tell an annotation from a silence. */
    const covFull = eraCoverage({ ok: true, nights: 3, stamped: 3, unstamped: 0, unstampedNights: [], codeDigests: ['abc123abc123'] });
    const covPart = eraCoverage({
      ok: true,
      nights: 20,
      stamped: 12,
      unstamped: 8,
      unstampedNights: [
        { night: '2026-06-10' },
        { night: '2026-06-11' },
        { night: '2026-06-12' },
        { night: '2026-06-13' },
        { night: '2026-06-14' },
        { night: '2026-06-15' },
        { night: '2026-06-16' },
        { night: '2026-06-17' }
      ],
      codeDigests: ['3c0dbdec3c0d']
    });
    ok('era · a projection of a resolvable identity carries both counts', covFull.ok === true && covFull.recorded === 3 && covFull.unrecorded === 0);
    ok(
      'era · ∅ an unresolvable identity projects to nulls, never to zero unrecorded',
      (() => {
        const c = eraCoverage({ ok: false, reason: 'git could not list it' });
        return c.ok === false && c.unrecorded === null && c.recorded === null;
      })()
    );
    ok('era · ∅ an absent identity projects to nulls too', eraCoverage(null).unrecorded === null);
    ok('era · a fully stamped population reads as a statement, not a warning', eraCoverageLine(covFull) === 'fold era: all 3 night(s) carry a recorded era · era abc123abc123');
    ok('era · a partial population names its unrecorded nights', eraCoverageLine(covPart).includes('12 of 20 night(s)') && eraCoverageLine(covPart).includes('8 UNRECORDED'));
    ok(`era · it names at most ${ERA_LINE_NAMES} nights and counts the rest`, eraCoverageLine(covPart).includes('2026-06-15 +2 more') && !eraCoverageLine(covPart).includes('2026-06-16'));
    /* §∅ · A COUNT THE RUN NEVER COMPUTED. A refusal publishes a null `result`, and the two
       summary lines read `0 of N`, which claims a measurement over a population nobody examined. */
    ok(
      'absence · a null result prints UNMEASURED, never 0 of N',
      countedClause({ status: 'NOT_RUN', result: null, population: { checked: 57 } }, 'covered', 'record(s)', 'carry a tree identity') ===
        'UNMEASURED — the run computed no covered count over the 57 record(s) in scope',
      countedClause({ status: 'NOT_RUN', result: null, population: { checked: 57 } }, 'covered', 'record(s)', 'carry a tree identity')
    );
    ok(
      'absence · a result that carries no such field is UNMEASURED too',
      countedClause({ result: { renamedCut: 2 }, population: { checked: 4 } }, 'covered', 'record(s)', 'carry a tree identity').startsWith('UNMEASURED')
    );
    ok(
      'absence · a measured count keeps the sentence it always printed',
      countedClause({ result: { covered: 3 }, population: { checked: 4 } }, 'covered', 'record(s)', 'carry a tree identity') === '3 of 4 record(s) carry a tree identity'
    );
    /* CONTROL: a MEASURED zero is a number, because the run looked. Only absence reads UNMEASURED. */
    ok(
      'CONTROL · a measured zero still prints 0 of N',
      countedClause({ result: { resolving: 0 }, population: { checked: 4 } }, 'resolving', 'live record(s)', 're-resolve') === '0 of 4 live record(s) re-resolve'
    );
    ok(
      'era · ∅ an unmeasured corpus says UNMEASURED and never a count',
      eraCoverageLine(eraCoverage(null)).startsWith('fold era: UNMEASURED') && !eraCoverageLine(eraCoverage(null)).includes('0 night')
    );
    ok(
      'era · an empty scoped population is UNMEASURED, not "all 0 nights carry an era"',
      eraCoverageLine(eraCoverage({ ok: true, nights: 0, stamped: 0, unstamped: 0, unstampedNights: [], codeDigests: [] })).includes('UNMEASURED')
    );
    ok("era · the label is the caller's, so a caption and a console line can differ", eraCoverageLine(covFull, { label: 'era' }).startsWith('era: all 3'));
    ok(
      'era · a night list of bare strings reads the same as one of objects',
      eraCoverageLine(eraCoverage({ ok: true, nights: 2, stamped: 1, unstamped: 1, unstampedNights: ['2026-06-10'], codeDigests: [] })).includes('(2026-06-10)')
    );
    ok(
      '∅ era · a folder that is not there is UNMEASURED, and the reason holds no host path',
      (() => {
        const id = eraOfNights('/nope/nope-9f3', ['2026-06-10'], { cwd });
        return id.ok === false && id.dataDigest === null && id.reason === 'the run could not list the folder of the folds';
      })()
    );
    ok('era · a scoped read of the selftest corpus names only the nights asked for', eraOfNights(join(cwd, TRIO), ['2026-06-10'], { cwd }).scopedTo === 1);

    const missing = corpusIdentity('uploads/absent', { cwd });
    ok('∅ an absent root is NOT_RUN with a reason, never a clean zero', missing.ok === false && typeof missing.reason === 'string' && missing.dataDigest === null);
    ok('an absent root makes the run NOT_RUN', allVerdict([{ name: 'a.json', judged: true, state: 'resolves', detail: null }], missing, { commit: 'abcd1234' }).status === 'NOT_RUN');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  /* THE TWO EXIT DECLARATIONS, held against the statuses each verdict publishes (Shrike report 401).
     Against main's copy these cannot run at all: it carried no named map, and both `--recover`
     paths wrote the same ternary while `--all` returned nothing. */
  ok('recover · a SHORTFALL is declared a failure, so a record with no tree identity exits 1', recoverExit({ status: 'SHORTFALL' }) === 1);
  ok('recover · its NOT_RUN names an empty set of records and exits 0', recoverExit({ status: 'NOT_RUN' }) === 0);
  ok('recover · a PASS exits 0', recoverExit({ status: 'PASS' }) === 0);
  const okId = { ok: true };
  const badId = { ok: false, reason: 'absent root' };
  ok('all · a SHORTFALL over live records exits 1', allExit({ status: 'SHORTFALL' }, okId) === 1);
  ok('all · a NOT_RUN over a READABLE corpus looked, and exits 0', allExit({ status: 'NOT_RUN' }, okId) === 0);
  ok('all · the SAME NOT_RUN over an unreadable corpus could not look, and exits 2', allExit({ status: 'NOT_RUN' }, badId) === 2);
  ok('all · an UNKNOWN this clone cannot decide exits 2', allExit({ status: 'UNKNOWN' }, okId) === 2);
  ok('all · a FAIL exits 1 whatever the corpus read', allExit({ status: 'FAIL' }, badId) === 1);
  /* CONTROL over a NAMED SET: the five statuses either map can meet, none of them undefined. */
  ok(
    'CONTROL · every status both maps can publish returns a number, so no leg above passed on undefined',
    ['PASS', 'SHORTFALL', 'NOT_RUN', 'UNKNOWN', 'FAIL'].every((st) => typeof recoverExit({ status: st }) === 'number' && typeof allExit({ status: st }, okId) === 'number')
  );
  console.log(fail ? `\n${fail} FAILURE(S)` : `\nall ${pass} selftests passed`);
  return fail ? 1 : 0;
}

/* THE POPULATION THIS RUN READ, and whether it held still while the run read it. The corpus is a
   live tree: a capture host writes nights into it, so a run that opens 147 nights and closes over
   148 has described neither. `populationVerdict` makes that an emitted statement rather than a
   silent average — the rule `tools/corpus-reads.mjs` enforces over every corpus enumerator. */
function withPopulation(root, fn) {
  const abs = trackedUploadPath(ROOT, root);
  const before = snapshotNights(abs);
  const value = fn();
  const after = snapshotNights(abs);
  return { value, population: populationVerdict(before, after, { commit: gitCommitShort(), tool: SELF, evidence: [SELF] }) };
}

/** A record's own indent width, so a rewrite adds a key without reformatting the file. */
export function recordIndent(text) {
  const m = /^\{\r?\n( +)"/.exec(String(text));
  return m ? m[1].length : 2;
}

/* `--recover` reports what a tree identity would be, and `--write` puts it in the record. The two
   are separate because the recovery reads a past tree per record and a reader deserves to see the
   evidence before a file changes. */
function recoverMain(argv, commit) {
  const at = new Date().toISOString().slice(0, 10);
  const rows = recoverRecords({ at });
  const v = recoverVerdict(rows, { commit });
  const written = [];
  if (argv.includes('--write')) {
    /* The write reading (WRITE-ROOT-ADOPTION-2026-11-03 §3): the records are tracked files. */
    writeRootOrDie(import.meta.url);
    for (const r of rows) {
      if (!r.block) continue;
      const file = join(ROOT, RECORD_DIR, r.name);
      const text = readFileSync(file, 'utf8');
      const doc = JSON.parse(text);
      /* ADDITIVE ONLY. No claim, result, digest, commit or note in the record is touched: the
         block sits beside them and says how it proved itself. 🔴 And the file is rewritten in ITS
         OWN layout — these records are hand-cut and three of the five indent with ONE space, so a
         fixed `JSON.stringify(doc, null, 2)` reformats 174 lines to add 29 and buries the change
         a reviewer is meant to read. */
      doc.corpus = r.block;
      writeFileSync(file, JSON.stringify(doc, null, recordIndent(text)) + (text.endsWith('\n') ? '\n' : ''));
      written.push(r.name);
    }
  }
  if (argv.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          verdict: v,
          written,
          rows: rows.map((r) => ({
            name: r.name,
            already: r.already,
            commit: r.recovery?.commit ?? null,
            named: r.recovery?.named ?? null,
            matchedNamed: r.recovery?.matchedNamed ?? null,
            reason: r.reason
          }))
        },
        null,
        2
      )
    );
    return recoverExit(v);
  }
  console.log(`cut-tree recovery · ${RECORD_DIR}\n`);
  for (const r of rows) {
    if (String(r.record?.inputs?.path ?? '') !== TRIO) continue;
    if (r.already) {
      console.log(`  carries     ${r.name}`);
      continue;
    }
    if (!r.block) {
      console.log(`  ∅ none      ${r.name}   (${r.reason})`);
      continue;
    }
    const tag = r.recovery.matchedNamed ? `at the named ${r.recovery.commit}` : `at ${r.recovery.commit}, NOT the named ${r.recovery.named}`;
    console.log(`  recovered   ${r.name}   data ${r.block.dataDigest} over ${r.block.dataFiles} file(s) · fold-at-cut ${r.block.foldGenerationAtCut} · ${tag}`);
  }
  console.log(
    `\n  ${v.status} — ${countedClause(v, 'covered', 'record(s)', 'carry a tree identity')}${v.result?.renamedCut ? `; ${v.result.renamedCut} record(s) prove themselves at a commit they do not name` : ''}.`
  );
  if (v.reason) console.log(`  ${v.reason}`);
  console.log(written.length ? `  wrote ${written.length} record(s): ${written.join(', ')}` : '  nothing written (pass --write to apply)');
  return recoverExit(v);
}

/* ONE DECLARATION FOR BOTH EXITS OF `--recover`, and the shared map reads it (Shrike report 401).
   Two hand-rolled ternaries said the same thing twice, and a third status would have needed both.

   SHORTFALL IS A FAILURE HERE, and it has to be declared: `recoverVerdict` publishes it when a
   record carries no tree identity, which is the defect the gate exists to catch. The shared map
   exits 0 on SHORTFALL by default, because other tools publish it over a thin but clean population.
   Its NOT_RUN names an empty set — no record under the directory names the corpus root — so the run
   read everything it could and `couldNotLook` stays false. */
function recoverExit(v) {
  return exitFor(v.status, { failOn: ['SHORTFALL'] });
}

/* `--era` · the census as a report, a written artifact, or a currency check. The artifact is
   committed, so a reader who cannot run the tool still sees which exports carry no recorded era, and
   the suite holds the committed bytes against the live tree. */
function eraMain(argv, commit) {
  /* The digest today's code would stamp rides the census for the CONSOLE only. The committed artifact
     holds `eraVerdict`'s own fields, so an edit to a compute module never makes it stale. */
  const run = withPopulation(TRIO, () => eraCensus(TRIO, { commit: null, currentDigest: currentCodeDigest() }));
  const census = run.value;
  const verdict = eraVerdict(census, { commit });
  const target = join(ROOT, ERA_ARTIFACT);
  /* 🔴 THE REFUSAL COMES FIRST (Shrike report 401). This guard sat below `--check`, `--write` and
     `--json`, so a run over a census that could not read the corpus wrote the artifact and exited 0.
     A `--write` in that state rewrote a measured file with a null result, and `--check` then held
     the live tree against it. Nothing below may read `census` before this. */
  if (!census.ok) {
    console.error(`✗ ${SELF} --era: ${census.reason}`);
    return 2;
  }
  if (argv.includes('--check')) {
    if (!existsSync(target)) {
      console.error(`✗ ${ERA_ARTIFACT} is absent — run: node ${SELF} --era --write`);
      return 1;
    }
    /* The timestamp and the producing commit move on every run, so currency is the MEASUREMENT. */
    const live = JSON.stringify(verdict.result);
    const held = JSON.stringify(JSON.parse(readFileSync(target, 'utf8')).result);
    if (live !== held) {
      console.error(`✗ ${ERA_ARTIFACT} is STALE against the tracked corpus — run: node ${SELF} --era --write`);
      return 1;
    }
    console.log(
      `✓ ${ERA_ARTIFACT} is current against the tracked corpus — ${verdict.status} — ${census.exports.unrecorded} of ${census.exports.total} tracked export(s) carry no recorded code era, over ${census.unstamped} unstamped night(s)`
    );
    return 0;
  }
  if (argv.includes('--write')) {
    writeRootOrDie(import.meta.url);
    writeFileSync(target, eraText(verdict));
    console.log(`✓ wrote ${ERA_ARTIFACT} — ${verdict.status} — ${census.exports.unrecorded} of ${census.exports.total} export(s) with no recorded era`);
    return 0;
  }
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ verdict, population: run.population }, null, 2));
    return exitFor(verdict.status);
  }
  console.log(`export era · ${census.root}\n`);
  console.log(`  ${census.exports.recorded} of ${census.exports.total} tracked export(s) sit in a stamped night, so a code digest names the fold that wrote them.`);
  console.log(`  ${census.exports.unrecorded} sit in ${census.unstamped} unstamped night(s), where no stamp records the code, and --force never offers the night again.`);
  for (const [node, n] of Object.entries(census.unrecordedByNode)) console.log(`    ${node.padEnd(14)} ${n}`);
  for (const l of staleDigestLines(census)) console.log(l);
  console.log(`\n  the stamp as a leg test: ${census.proxy.threeLegNights} three-leg night(s), ${census.proxy.stampedNights} stamped, ${census.proxy.disagreements.length} disagreement(s)`);
  for (const e of census.proxies ?? []) {
    const away = e.oneAway === 0 ? '' : ` · ${e.oneAway} unstamped night(s) one export short (${e.oneAwayNights.join(', ')})`;
    console.log(
      `    ${e.name.padEnd(6)} {${e.nodes.join(', ')}} ${e.test} · ${e.tripleNights} night(s) hold it, ${e.unstampedHolding} UNSTAMPED, ${e.stampedNotHolding} stamped night(s) do not${away}`
    );
    console.log(`           read by ${e.readers.join(', ')}`);
  }
  console.log(`  ${verdict.status}${verdict.reason ? ` — ${verdict.reason}` : ''}`);
  console.log(`  corpus-population ${run.population.status} over ${run.population.population.checked} night(s)${run.population.reason ? ` — ${run.population.reason}` : ''}`);
  return verdict.status === 'PASS' ? 0 : 1;
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--json', '--all', '--recover', '--write', '--era', '--check'], string: ['--record'], positional: false }, { tool: 'fold-generation' });
  if (argv.includes('--selftest')) process.exit(selftest());
  const commit = gitCommitShort();
  if (argv.includes('--recover')) return recoverMain(argv, commit);
  if (argv.includes('--era')) return eraMain(argv, commit);
  if (argv.includes('--all') || argv.includes('--record')) {
    const run = withPopulation(TRIO, () => auditRecords({ commit: null }));
    const { identity, rows } = run.value;
    const want = argv.includes('--record') ? argv[argv.indexOf('--record') + 1]?.split('/').pop() : null;
    const picked = want ? rows.filter((r) => r.name === want) : rows;
    const v = allVerdict(picked, identity, { commit });
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ verdict: v, population: run.population }, null, 2));
      return allExit(v, identity);
    }
    console.log(`published-number corpus identity · ${identity.root} at the working tree\n`);
    for (const r of picked) console.log(`  ${(r.judged ? r.state : 'not judged').padEnd(12)}  ${r.name}${r.judged ? (r.detail ? `   (${r.detail})` : '') : `   (${r.why})`}`);
    console.log(`\n  ${v.status} — ${countedClause(v, 'resolving', 'live record(s)', 're-resolve')}; ${v.population.excluded} of ${v.population.eligible} are out of scope.`);
    if (v.reason) console.log(`  ${v.reason}`);
    console.log(`  corpus-population ${run.population.status} over ${run.population.population.checked} night(s)${run.population.reason ? ` — ${run.population.reason}` : ''}`);
    return allExit(v, identity);
  }
  const run = withPopulation(TRIO, () => corpusIdentity(TRIO, { commit: null }));
  const identity = run.value;
  /* THE REFUSAL COMES FIRST HERE TOO. The `--json` branch sat above it, so a clone that cannot read
     the corpus printed a null identity block and exited 0. */
  if (!identity.ok) {
    console.error(`✗ ${SELF}: ${identity.reason}`);
    return 2;
  }
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ corpus: corpusBlock(identity), population: run.population }, null, 2));
    return 0;
  }
  console.log(`corpus identity · ${identity.root}\n`);
  console.log(`  dataDigest      ${identity.dataDigest}   over ${identity.dataFiles} export file(s)`);
  console.log(`  allFilesDigest  ${identity.allFilesDigest}   over ${identity.allFiles} tracked file(s) — moves when provenance is written`);
  console.log(
    `  foldGeneration  ${identity.generation}   ${identity.nights} night(s): ${identity.stamped} stamped under ${identity.codeDigests.length} code digest(s), ${identity.unstamped} unstamped`
  );
  console.log(`\n  Unstamped nights carry no generation and are named, never counted as one: ${identity.unstamped ? `${identity.unstampedNights.slice(0, 3).join(', ')}…` : 'none'}`);
  console.log(`  corpus-population ${run.population.status} over ${run.population.population.checked} night(s)${run.population.reason ? ` — ${run.population.reason}` : ''}`);
  return 0;
}

/* 🔴 THE `--all` VERDICT NOW REACHES THE CALLER (Shrike report 401). Both of its paths returned
   undefined, so `main` exited 0 over a published SHORTFALL, and an unattended caller read the code
   alone.

   `allVerdict` PUBLISHES NOT_RUN OVER TWO DIFFERENT FACTS, and only one of them is a refusal: an
   unreadable corpus, where `identity.ok` is false, against a readable corpus holding no live record
   that names it. The first could not look and earns 2; the second looked and found an empty set.
   Its UNKNOWN needs no entry: records that this clone cannot decide are a failure to look, and the
   shared map already exits 2 on UNKNOWN. */
function allExit(v, identity) {
  return exitFor(v.status, { couldNotLook: !identity.ok, failOn: ['SHORTFALL'] });
}

/* `process.exitCode` RATHER THAN `process.exit`, because every path above prints first. A write to
   a piped stdout is asynchronous, and an immediate exit can cut the verdict out of the pipe it was
   written to. Setting the code lets node drain the stream and leave with it. */
if (isCliEntry(import.meta.url)) process.exitCode = main();
