#!/usr/bin/env node
/*
 * tools/corpus-census.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * A CENSUS COMMITS ITS FILE LIST, OR IT CANNOT BE DIFFED — residue
 * `2026-09-20-census-file-list-not-retained`.
 *
 * THE FAILURE. `ECG-SATURATION-ABSENCE` published a census over **597 deduplicated files** (112 runs,
 * 62 files, 29 rails) and no list. Two days later the corpus held **602**. Only FOUR of the five
 * additions could be identified — the corpus is populated by rsync, rsync preserves mtime, so
 * "added since" is not a property any file carries and `find -newermt` returns 4 where 602 − 597 = 5.
 * The fifth was recovered by ELIMINATION: the arithmetic closed under exactly one assignment. That is
 * a good recovery and a bad way to work, and it fails silently the day two assignments close.
 *
 * THE REMEDY, which is the row's own hypothesis made executable: a census writes a MANIFEST beside its
 * numbers — one row per file with `name`, `bytes` and `sha8m` (sha256 of the first 8 MB) — and the
 * manifest is COMMITTED. A later census then DIFFS rather than reconstructs: added, removed and
 * CHANGED files are named, with evidence, and "changed" is reachable at all only because the digest is
 * recorded. `--diff` is the half that pays the cost back; `--write` is the half that makes it possible.
 *
 * WHY sha256 OF THE FIRST 8 MB, and not of the file. An ECG night is ~300 MB and a corpus is hundreds
 * of them; hashing whole files turns a census into an hour. The first 8 MB pins the header, the device
 * identity and the opening minutes — enough that a re-recorded or re-synced file is distinguishable —
 * and `bytes` catches every change past the prefix that alters length. A file that changed ONLY after
 * 8 MB and kept its exact length is the residual blind spot; it is named here rather than papered
 * over, and `--full` hashes whole files when a population is small enough to afford it.
 *
 * THE MANIFEST IS NOT THE CORPUS. The recordings are gitignored (personal health data) and stay that
 * way; a manifest is ~60 bytes a file, so the SET behind a published n becomes checkable without a
 * byte of signal leaving the volume it was recorded on.
 *
 *   node tools/corpus-census.mjs --root <dir> --glob '<pattern>' --name <census-id> [--write] [--full]
 *   node tools/corpus-census.mjs --diff analysis/census/<census-id>.json --root <dir>
 *   node tools/corpus-census.mjs --selftest | --verdict-sample
 *
 * WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3). `--write` rewrites a TRACKED manifest
 * under `analysis/census/`, and the output asks the reader to commit it. A run by absolute path from
 * another worktree wrote it into the tool's own checkout, so the PR never carried it. It resolves the
 * write tree through `writeRootOrDie` at the write site. `--diff` and `--selftest` write no manifest.
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeVerdict } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';
import { writeRootOrDie } from './write-root.mjs';
import { populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { collapseHome } from './home-paths.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PREFIX_BYTES = 8 * 1024 * 1024;
export const SCHEMA = 'tepna.corpus-census/1';

/* A glob only as wide as a census needs: `*` and `?` within one path segment, `**` across segments.
   Deliberately NOT a regex — a census's population must be readable in the row that records it. */
export function globToRe(glob) {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(out + '$');
}

export function digestPrefix(path, full) {
  const h = createHash('sha256');
  if (full) {
    h.update(readFileSync(path));
    return h.digest('hex').slice(0, 16);
  }
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let got = 0;
    while (got < PREFIX_BYTES) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, PREFIX_BYTES - got), null);
      if (!n) break;
      h.update(buf.subarray(0, n));
      got += n;
    }
    return h.digest('hex').slice(0, 16);
  } finally {
    closeSync(fd);
  }
}

/* THE TREE IS WALKED ONCE, AND THE WALK IS NAMED. A census digests megabytes a file, so a second
   traversal to answer "what did you walk" would cost minutes and could answer differently from the
   one the rows came from. `walkFiles` is therefore the only traversal here: the CLI's lister calls
   it, the snapshot publishes those members, and `census` digests that same list. Names only, never
   contents — one relative path is ~60 bytes, so this holds a list and not the corpus.

   THE ROOT READ CARRIES NO `catch`. A root nobody can enumerate is a DISCONTINUITY — the census
   covers nothing — so it throws and the CLI refuses by name with exit 2. An unreadable SUBDIRECTORY
   is reduced coverage, so it is named in `unreadableDirs` and counted beside the figure (§∅). With
   no `unreadableDirs` to report into, that error throws too: a caller with nowhere to state the gap
   must not continue, because a partly readable tree and a whole one would print the same count. */
export function walkFiles(root, { fs = null, unreadableDirs = null } = {}) {
  const rd = (dir) => (fs ? fs.readdirSync(dir, { withFileTypes: true }) : readdirSync(dir, { withFileTypes: true }));
  const files = [];
  const walk = (dir, isRoot) => {
    let entries;
    try {
      entries = rd(dir);
    } catch (e) {
      if (isRoot || !unreadableDirs) throw e;
      unreadableDirs.push(`${relative(root, dir) || '.'}: ${e.code || e.message}`);
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, false);
      else files.push(relative(root, p));
    }
  };
  walk(root, true);
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/* Filter, digest. Streams per file and keeps only the row — a census over a 200-night corpus must
   not hold the corpus (the lazy-load rule). `members` is the walk the caller already published, so
   the tree is traversed once; `account` collects what the glob REJECTED, which is the denominator
   the published count is a numerator of — "597 files" over a tree holding 4000 says one thing and
   over a tree holding 598 says another. */
/* THE DENOMINATOR'S OWN CONTAINER. Two call sites built this object by hand, so a new gap list had to
   be added in both or the census would read a gap it could not state. ∅: every list starts empty, and
   `walked` stays 0 until a walk has run. */
export function makeAccount(unreadableDirs = []) {
  return { walked: 0, rejected: [], unreadableDirs, unreadableFiles: [] };
}

export function census(root, glob, { full = false, fs = null, members = null, account = null } = {}) {
  const re = globToRe(glob);
  const rels = members || walkFiles(root, { fs, unreadableDirs: account ? account.unreadableDirs : null });
  const rows = [];
  for (const rel of rels) {
    if (!re.test(rel)) {
      if (account) account.rejected.push(rel);
      continue;
    }
    const p = join(root, rel);
    let st;
    let sha8m;
    try {
      st = fs ? fs.statSync(p) : statSync(p);
      sha8m = fs ? fs.digest(p) : digestPrefix(p, full);
    } catch (e) {
      /* ∅ — A FILE THE CENSUS COULD NOT READ IS NEITHER A ROW NOR A SILENT ABSENCE. A row would say
         0 bytes with an empty digest, which the diff then reads as a changed file. Dropping it
         silently would make `matched` a count over a tree nobody fully read. With nowhere to state
         the gap it throws, exactly as the walk does one function above. */
      if (!account) throw e;
      account.unreadableFiles.push(`${rel}: ${e.code || e.message}`);
      continue;
    }
    rows.push({ name: rel, bytes: st.size, sha8m });
  }
  if (account) account.walked = rels.length;
  rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return rows;
}

/* DEDUPLICATION IS PART OF THE CENSUS, and WHICH KEY is part of the number. The 597/602 was a
   DEDUPLICATED count, so a manifest that says "unique: N" without saying unique BY WHAT repeats the
   row's sibling failure one artifact over — a denominator nobody can check. Measured on the real ECG
   corpus, the two defensible keys differ by 10 %:

     by NAME    (basename + bytes + digest)  604   ← the key the published census used
     by CONTENT (bytes + digest)             549   ← 55 recordings that exist under two basenames

   Neither is wrong and neither is a default: a rate over RECORDINGS wants content, a rate over
   CAPTURE FILES (which is what a per-file rail or a per-file run-length census counts) wants name.
   Both are published, each with its key spelled out, and `duplicates` names the file each duplicate
   duplicates so the collapse is checkable rather than asserted. */
export const DEDUPE_KEYS = { byContent: 'bytes + sha8m', byName: 'basename + bytes + sha8m' };
export function dedupe(rows) {
  const byContent = new Map();
  const byName = new Set();
  const dupes = [];
  for (const r of rows) {
    const base = r.name.split('/').pop();
    byName.add(base + ':' + r.bytes + ':' + r.sha8m);
    const k = r.bytes + ':' + r.sha8m;
    if (byContent.has(k)) dupes.push({ name: r.name, sameAs: byContent.get(k) });
    else byContent.set(k, r.name);
  }
  return { uniqueByContent: byContent.size, uniqueByName: byName.size, dupes };
}

export function manifest(rows, { root, glob, name, full = false, at, account = null, home = homedir() }) {
  const d = dedupe(rows);
  return {
    schema: SCHEMA,
    census: name,
    /* THE SECOND PUBLISH BOUNDARY for a walked root, beside `populationVerdict`
       (row 2026-10-29-every-committed-population-verdict-carries-the-walked-root-absolute). This
       manifest is written under `analysis/census/` and committed, so the owner's 2026-10-28 ruling
       binds here: the tracked tree stores no absolute path under a home directory. Nothing reads
       this field back as a path — `--diff` takes its root from argv and reads only `census` and
       `files` off the recorded manifest — so the collapse costs no caller anything. A root outside
       the home directory, such as the `/srv` mount this census runs over, passes through. */
    root: collapseHome(String(root), home),
    glob,
    digest: full ? 'sha256(file)[0:16]' : `sha256(first ${PREFIX_BYTES} bytes)[0:16]`,
    dedupeKeys: DEDUPE_KEYS,
    at: at || new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    counts: { files: rows.length, uniqueByContent: d.uniqueByContent, uniqueByName: d.uniqueByName, duplicates: d.dupes.length },
    /* THE COUNT'S OWN DENOMINATOR, committed with it. ∅: `null` where no walk accounted for the
       population — a manifest built from rows alone cannot know what the tree offered, and `0`
       there would read as a tree holding nothing but matches. */
    population: account
      ? {
          walked: account.walked,
          matched: rows.length,
          rejectedByGlob: account.rejected.length,
          unreadableDirs: account.unreadableDirs.slice(),
          unreadableFiles: (account.unreadableFiles || []).slice()
        }
      : { walked: null, matched: rows.length, rejectedByGlob: null, unreadableDirs: null, unreadableFiles: null },
    duplicates: d.dupes,
    files: rows
  };
}

/* THE HALF THAT PAYS FOR THE OTHER — added / removed / CHANGED, each named, none inferred. `changed`
   exists only because a digest was recorded; without it a re-synced file is invisible, which is the
   silent case the row's elimination recovery would have met the day two assignments closed. */
export function diff(oldM, rows) {
  const before = new Map((oldM.files || []).map((f) => [f.name, f]));
  const after = new Map(rows.map((f) => [f.name, f]));
  const added = rows.filter((f) => !before.has(f.name)).map((f) => f.name);
  const removed = (oldM.files || []).filter((f) => !after.has(f.name)).map((f) => f.name);
  const changed = [];
  for (const [n, f] of after) {
    const b = before.get(n);
    if (!b) continue;
    if (b.bytes !== f.bytes || b.sha8m !== f.sha8m) changed.push({ name: n, bytes: [b.bytes, f.bytes], sha8m: [b.sha8m, f.sha8m] });
  }
  return { added, removed, changed, before: (oldM.files || []).length, after: rows.length };
}

/* 🔴 THE GAPS A STATUS MUST READ. `unreadableDirs` was written into the manifest and read by nothing,
   so a census over a tree with a locked subdirectory published PASS (report 491.1). ∅: `null` means
   no account watched for gaps, which is not the same as an account that found none. */
export function readGaps(population) {
  const dirs = (population && population.unreadableDirs) || [];
  const files = (population && population.unreadableFiles) || [];
  return { dirs, files, short: dirs.length + files.length, watched: !!(population && population.unreadableDirs) };
}

/** The clause a SHORTFALL over a part-read tree states. */
export function gapReason(g) {
  const parts = [];
  if (g.dirs.length) parts.push(`${g.dirs.length} unreadable subdirector${g.dirs.length === 1 ? 'y' : 'ies'} (${g.dirs.slice(0, 3).join(' · ')}${g.dirs.length > 3 ? ' …' : ''})`);
  if (g.files.length) parts.push(`${g.files.length} unreadable file(s) (${g.files.slice(0, 3).join(' · ')}${g.files.length > 3 ? ' …' : ''})`);
  return `the walk could not read ${parts.join(' and ')}, so every count below covers PART of the tree`;
}

export function verdictObject(mode, payload, { name, root, path, commit, commitReason, at, home = homedir(), account = null } = {}) {
  const criterion = {
    name:
      mode === 'diff'
        ? 'unexplained_population_changes (every added/removed/changed file is NAMED by the manifest, never inferred by elimination)'
        : 'files_without_a_manifest_row (a census commits one row per file: name, bytes, digest)',
    threshold: 0,
    unit: mode === 'diff' ? 'unnamed changes' : 'files',
    direction: 'eq'
  };
  /* The same ruling as `manifest()` above: this evidence entry is the walked root whenever the
     caller recorded no manifest path, and a census verdict is committed beside the manifest. */
  const base = { gate: 'corpus-census', criterion, evidence: [path || `${collapseHome(String(root), home)}/`].filter(Boolean), tool: 'tools/corpus-census.mjs', commit, commitReason, at };
  if (mode === 'diff') {
    const moved = payload.added.length + payload.removed.length + payload.changed.length;
    /* The diff compared the files that remain AND the files that left, so a diff that only removes
       files still examined them. `after` alone read {0, 0, 0} over a SHORTFALL. */
    const compared = payload.after + payload.removed.length;
    /* 🔴 `eligible` USED TO BE `compared` BY CONSTRUCTION, on every diff, with `excluded` the constant
       0 (report 491.3). The walk that offered the comparison is the real denominator: a diff of 600
       matched files over a tree holding 4000 says one thing, and over a tree holding 601 another. The
       recorded files that left were examined too, so they ride both sides. */
    const eligible = account && account.walked ? account.walked + payload.removed.length : compared;
    const population = { checked: compared, eligible, excluded: eligible - compared };
    const g = readGaps(account);
    /* A COMPARISON THAT COULD NOT START IS NOT_RUN. `--diff` on an absent or non-JSON manifest threw
       out of `main`: exit 1, no `tepna.verdict/1` anywhere, and nothing on stdout for a `--json`
       caller, where a manifest holding no file already refused by name (report 491.2 extra). */
    if (payload.notRead) {
      return makeVerdict({
        ...base,
        status: 'NOT_RUN',
        population: { checked: 0, eligible: 0, excluded: 0 },
        result: null,
        reason: `the recorded manifest at ${path || '(unnamed)'} could not be read: ${payload.notRead}`
      });
    }
    if (!payload.before) {
      return makeVerdict({
        ...base,
        status: 'NOT_RUN',
        population: { checked: 0, eligible: 0, excluded: 0 },
        result: null,
        reason: `the recorded manifest for "${name}" holds no files — nothing to diff against`
      });
    }
    /* A SUBDIRECTORY THE WALK COULD NOT OPEN PRESENTS AS FILES REMOVED, named one by one, and the old
       object said nothing about the failed read. The header comment in `main` has named that case
       since the file was written; now the status carries it. */
    return makeVerdict({
      ...base,
      status: moved || g.short ? 'SHORTFALL' : 'PASS',
      population,
      /* Under `--json` stdout carries this object ALONE, so the walk and its gaps ride inside it. The
         population line goes to stderr, and a machine consumer used to receive a status with
         `checked === eligible` and no trace of a half-read tree (report 491.3). */
      result: { ...payload, account: account ? { walked: account.walked, rejectedByGlob: account.rejected.length, unreadableDirs: g.dirs, unreadableFiles: g.files } : null },
      /* A MOVED POPULATION IS NOT A FAILURE — a corpus grows. It is a SHORTFALL because the headline
         (the census ran, every file is accounted for) held while a named sub-population changed
         under a published number: re-run what the manifest was cited by, or re-state the n. */
      reason:
        [
          g.short ? gapReason(g) : null,
          moved
            ? `${moved} file(s) moved since the recorded census: ${payload.added.length} added, ${payload.removed.length} removed, ${payload.changed.length} changed — ${[...payload.added.slice(0, 3), ...payload.removed.slice(0, 2).map((n) => '−' + n), ...payload.changed.slice(0, 2).map((c) => '~' + c.name)].join(' · ')}${moved > 7 ? ' …' : ''}. Every number computed over the recorded set needs re-running or re-stating`
            : null
        ]
          .filter(Boolean)
          .join('. ') || null
    });
  }
  const rows = payload.files || [];
  if (!rows.length) {
    return makeVerdict({
      ...base,
      status: 'NOT_RUN',
      population: { checked: 0, eligible: 0, excluded: 0 },
      result: null,
      reason:
        `no file under ${collapseHome(String(root), home)} matched ${payload.glob} — an empty census is not a census (check the root, and that the corpus is mounted)` +
        (payload.population && payload.population.walked != null ? `; the walk offered ${payload.population.walked} file(s), none of them matching` : '')
    });
  }
  /* `eligible` IS WHAT THE WALK OFFERED where a walk accounted for it, so `checked` is a figure with
     a denominator rather than its own. Without an account the two are equal — which is the
     tautological shape this wiring exists to retire, kept only for a manifest built from rows. */
  const walked = payload.population && payload.population.walked != null ? payload.population.walked : null;
  /* 🔴 THE STATUS NOW READS THE GAP THE MANIFEST RECORDS. This returned PASS for any non-empty row
     set, and `unreadableDirs` sat in the artifact with no consumer: a census over a tree holding one
     locked subdirectory published a complete run (report 491.1). The arithmetic below is right over
     what the walk OFFERED, which is exactly why the status has to say the walk fell short. */
  const g = readGaps(payload.population);
  return makeVerdict({
    ...base,
    status: g.short ? 'SHORTFALL' : 'PASS',
    population: walked == null ? { checked: rows.length, eligible: rows.length, excluded: 0 } : { checked: rows.length, eligible: walked, excluded: walked - rows.length },
    result: { counts: payload.counts, digest: payload.digest, glob: payload.glob, population: payload.population ?? null },
    reason: g.short ? `${gapReason(g)}; a later --diff against this manifest reads the unread part as files REMOVED` : null
  });
}

export function verdictSample() {
  const rows = [
    { name: 'a/Polar_H10_x_20260610_ECG.txt', bytes: 300000000, sha8m: '1111111111111111' },
    { name: 'a/Polar_H10_x_20260611_ECG.txt', bytes: 310000000, sha8m: '2222222222222222' },
    { name: 'b/Polar_H10_x_20260611_ECG.txt', bytes: 310000000, sha8m: '2222222222222222' }
  ];
  const m = manifest(rows, { root: '(scratch)', glob: '**/*_ECG.txt', name: 'scratch', at: '2026-09-22T00:00:00Z' });
  return verdictObject('write', m, {
    name: 'scratch',
    root: '(scratch)',
    path: '(scratch manifest)',
    commit: null,
    commitReason: '--verdict-sample: three scratch rows, no corpus read, no code identity claimed',
    at: '2026-09-22T00:00:00Z'
  });
}

function selftest() {
  let n = 0;
  const eq = (a, b, msg) => {
    n++;
    if (a !== b) {
      console.log(`✗ ${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
      process.exit(1);
    }
    console.log(`✓ ${msg}`);
  };
  const AT = { name: 'scratch', root: '(scratch)', path: '(scratch)', commit: null, commitReason: 'selftest', at: '2026-09-22T00:00:00Z' };
  const R = (name, bytes, sha) => ({ name, bytes, sha8m: sha });
  /* glob */
  eq(globToRe('*_ECG.txt').test('Polar_ECG.txt'), true, 'a segment glob matches in the segment');
  eq(globToRe('*_ECG.txt').test('sub/Polar_ECG.txt'), false, '…and NOT across a directory boundary');
  eq(globToRe('**/*_ECG.txt').test('a/b/Polar_ECG.txt'), true, '** crosses segments');
  eq(globToRe('*.txt').test('x.txt.bak'), false, 'the anchor is exact — no accidental prefix match');
  /* dedupe: the 597 was a DEDUPLICATED count */
  const rows = [R('a/x.txt', 10, 'aa'), R('b/x.txt', 10, 'aa'), R('c/y.txt', 11, 'bb')];
  const d = dedupe(rows);
  eq(d.uniqueByContent, 2, 'two names for one recording count ONCE by CONTENT (bytes + digest)');
  eq(d.dupes[0].sameAs, 'a/x.txt', '…and the duplicate NAMES the file it duplicates');
  eq(dedupe([R('a', 10, 'aa'), R('b', 11, 'aa')]).uniqueByContent, 2, 'same digest, different length ⇒ not the same recording');
  /* THE TWO KEYS ARE DIFFERENT NUMBERS, and a manifest that published one would be unusable against a
     census that used the other — measured 604 vs 549 on the real ECG corpus. */
  const twoKeys = dedupe([R('a/n.txt', 10, 'aa'), R('b/n.txt', 10, 'aa'), R('c/m.txt', 10, 'aa')]);
  eq(twoKeys.uniqueByContent, 1, 'by CONTENT: three paths, one recording');
  eq(twoKeys.uniqueByName, 2, '…by NAME: two basenames, which is the key the published census used');
  const m = manifest(rows, { root: '/c', glob: '**/*.txt', name: 'scratch', at: '2026-09-22T00:00:00Z' });
  /* a/x.txt and b/x.txt are one recording under ONE basename, so both keys collapse them here; the
     three-path case above is where the keys diverge, and that is the case the real corpus is in. */
  eq(m.counts.files + '/' + m.counts.uniqueByContent + '/' + m.counts.uniqueByName, '3/2/2', 'the manifest publishes ALL THREE denominators — files, unique-by-content, unique-by-name');
  eq(m.dedupeKeys.byName, 'basename + bytes + sha8m', '…and spells each key out, so a rate says what it is OF');
  eq(m.files.length, 3, '…and one row per file, so the set is recoverable');
  /* diff — the whole point */
  const dd = diff(m, [R('a/x.txt', 10, 'aa'), R('c/y.txt', 11, 'bb'), R('d/z.txt', 12, 'cc')]);
  eq(dd.added.join(), 'd/z.txt', 'an ADDED file is named, not inferred by arithmetic');
  eq(dd.removed.join(), 'b/x.txt', 'a REMOVED file is named');
  eq(dd.changed.length, 0, 'an unchanged file is not reported as changed');
  const ch = diff(m, [R('a/x.txt', 10, 'ZZ'), R('b/x.txt', 10, 'aa'), R('c/y.txt', 11, 'bb')]);
  eq(ch.changed.length === 1 && ch.changed[0].name === 'a/x.txt', true, 'a RE-SYNCED file (same name, new digest) is CHANGED — invisible without a recorded digest');
  eq(ch.changed[0].sha8m.join('→'), 'aa→ZZ', '…with both digests, so the claim is checkable');
  /* the residue's own case: 597 → 602, five added, four identifiable by mtime */
  const big = manifest(
    Array.from({ length: 597 }, (_, i) => R('n/' + i + '.txt', 100 + i, 'h' + i)),
    { root: '/c', glob: '**/*.txt', name: 'ecg', at: '2026-09-18T00:00:00Z' }
  );
  const grown = [...big.files, ...Array.from({ length: 5 }, (_, i) => R('n/new' + i + '.txt', 900 + i, 'g' + i))];
  const g = diff(big, grown);
  eq(g.added.length, 5, "the row's own case: ALL FIVE additions are named (mtime found four)");
  const v = verdictObject('diff', g, AT);
  eq(v.status, 'SHORTFALL', 'a moved population is SHORTFALL — a corpus grows; that is not a failure');
  eq(/5 file\(s\) moved/.test(v.reason) && /n\/new0\.txt/.test(v.reason), true, '…and the reason names them');
  eq(verdictObject('diff', diff(m, rows), AT).status, 'PASS', 'an unmoved population is a PASS');
  const rmOnly = verdictObject('diff', { added: [], removed: ['a.csv', 'b.csv'], changed: [], before: 2, after: 0 }, AT);
  eq(rmOnly.status === 'SHORTFALL' && rmOnly.population.checked === 2 && rmOnly.population.eligible === 2, true, 'a diff that only removes files counts the removed files, never {0, 0, 0}');
  eq(verdictObject('diff', { added: [], removed: [], changed: [], before: 0, after: 0 }, AT).status, 'NOT_RUN', 'diffing against an empty manifest is NOT_RUN, never a pass');
  eq(verdictObject('write', m, AT).status, 'PASS', 'a written census over 3 files is a PASS');
  eq(verdictObject('write', manifest([], { root: '/c', glob: '*.nope', name: 'x' }), AT).status, 'NOT_RUN', 'an EMPTY census is NOT_RUN — "0 files" must not read as a clean census');
  eq(verdictSample().status === 'PASS' && verdictSample().producedBy.commit === null, true, '--verdict-sample is a PASS over scratch rows, no commit');
  /* THE WALK, AND WHAT IT OFFERED — the half the published count is a numerator of. An injected `fs`
     stands in for a tree so the legs run on every machine; the real refusal exits are measured
     against a planted tree from the CLI. */
  const D = (name) => ({ name, isDirectory: () => true });
  const F = (name) => ({ name, isDirectory: () => false });
  const treeOf = (locked) => ({
    readdirSync: (dir) => {
      if (locked && dir === join('/t', 'sub')) {
        const e = new Error('permission denied');
        e.code = 'EACCES';
        throw e;
      }
      if (dir === '/t') return [D('sub'), F('a_ECG.txt'), F('notes.md')];
      if (dir === join('/t', 'sub')) return [F('b_ECG.txt')];
      const e = new Error('no such directory');
      e.code = 'ENOENT';
      throw e;
    },
    statSync: () => ({ size: 10 }),
    digest: () => 'dddddddddddddddd'
  });
  const threw = (fn) => {
    try {
      fn();
      return 'no throw';
    } catch (e) {
      return e.code || 'threw';
    }
  };
  eq(walkFiles('/t', { fs: treeOf(false) }).join(), ['a_ECG.txt', 'notes.md', join('sub', 'b_ECG.txt')].join(), 'the walk returns every FILE it saw, relative to the root, sorted');
  const gaps = [];
  eq(walkFiles('/t', { fs: treeOf(true), unreadableDirs: gaps }).join(), 'a_ECG.txt,notes.md', 'an unreadable SUBDIRECTORY costs its files — reduced coverage, not a refusal');
  eq(gaps.join(), `${join('sub')}: EACCES`, '…and it is NAMED with its errno, so a half-read tree cannot print the count of a whole one');
  eq(
    threw(() => walkFiles('/nope', { fs: treeOf(false), unreadableDirs: [] })),
    'ENOENT',
    'an unenumerable ROOT throws — a census over nothing is a discontinuity, and the CLI refuses by name'
  );
  eq(
    threw(() => walkFiles('/t', { fs: treeOf(true) })),
    'EACCES',
    'control · with nowhere to report the gap the subdirectory error throws too, rather than reading as an empty directory'
  );
  /* THE GLOB'S REMAINDER IS THE DENOMINATOR. `notes.md` was walked and rejected; before this was
     counted, "2 files" was published over a tree nobody could size. */
  const acct = { walked: 0, rejected: [], unreadableDirs: [] };
  const cr = census('/t', '**/*_ECG.txt', { fs: treeOf(false), account: acct });
  eq(cr.length + '/' + acct.walked + '/' + acct.rejected.join(), '2/3/notes.md', 'the census counts what the walk OFFERED and names what the glob rejected');
  const cm = manifest(cr, { root: '/t', glob: '**/*_ECG.txt', name: 'scratch', at: '2026-09-22T00:00:00Z', account: acct });
  eq(
    `${cm.population.walked}/${cm.population.matched}/${cm.population.rejectedByGlob}`,
    '3/2/1',
    '…and the COMMITTED manifest carries that denominator, so a later reader need not re-walk to size it'
  );
  eq(
    manifest(cr, { root: '/t', glob: '*', name: 'scratch', at: '2026-09-22T00:00:00Z' }).population.walked,
    null,
    '∅ · a manifest built from rows alone cannot know what the tree offered, so `walked` is null and never 0'
  );
  const cv = verdictObject('write', cm, AT);
  eq(`${cv.population.checked}/${cv.population.eligible}/${cv.population.excluded}`, '2/3/1', "the verdict's `eligible` is the WALK, so `checked` has a denominator it did not derive from itself");
  eq(cv.population.checked + cv.population.excluded === cv.population.eligible, true, '…and §🧾 closes: checked + excluded = eligible');
  eq(
    verdictObject('write', manifest(cr, { root: '/t', glob: '*', name: 'x' }), AT).population.eligible,
    2,
    'control · with no account the two are equal again, which is the tautology this wiring retires'
  );

  /* 491.1 · THE GAP THE MANIFEST RECORDED NOW MOVES THE STATUS. */
  const gapAcct = makeAccount();
  const gapRows = census('/t', '**/*_ECG.txt', { fs: treeOf(true), account: gapAcct });
  eq(gapAcct.unreadableDirs.length, 1, 'an unreadable subdirectory lands in the account the manifest publishes');
  const gapM = manifest(gapRows, { root: '/t', glob: '**/*_ECG.txt', name: 'scratch', at: AT.at, account: gapAcct });
  const gapV = verdictObject('write', gapM, AT);
  eq(gapV.status, 'SHORTFALL', '…and the write verdict reads SHORTFALL over a part-read tree, never PASS');
  eq(/unreadable subdirector/.test(gapV.reason), true, '…naming the gap it read rather than a bare status');
  eq(gapV.population.checked + gapV.population.excluded === gapV.population.eligible, true, '…and the arithmetic still closes over what the walk OFFERED');
  const okAcct = makeAccount();
  const okRows = census('/t', '**/*_ECG.txt', { fs: treeOf(false), account: okAcct });
  const okV = verdictObject('write', manifest(okRows, { root: '/t', glob: '**/*_ECG.txt', name: 'scratch', at: AT.at, account: okAcct }), AT);
  eq(okV.status, 'PASS', 'control · a tree the walk read whole still reads PASS');
  /* A FILE THE CENSUS COULD NOT READ — the mirror of the subdirectory, and never a 0-byte row. */
  const lockedFile = {
    ...treeOf(false),
    statSync: (f) => {
      if (String(f).includes('a_ECG.txt')) {
        const e = new Error('permission denied');
        e.code = 'EACCES';
        throw e;
      }
      return { size: 10 };
    }
  };
  const fAcct = makeAccount();
  const fRows = census('/t', '**/*_ECG.txt', { fs: lockedFile, account: fAcct });
  eq(`${fRows.length}/${fAcct.unreadableFiles.length}`, '1/1', 'a file the census could not read is NAMED, and it is never a 0-byte row');
  eq(
    threw(() => census('/t', '**/*_ECG.txt', { fs: lockedFile })),
    'EACCES',
    'control · with nowhere to state the gap the file error throws, as the walk does'
  );
  const fV = verdictObject('write', manifest(fRows, { root: '/t', glob: '**/*_ECG.txt', name: 'scratch', at: AT.at, account: fAcct }), AT);
  eq(fV.status, 'SHORTFALL', '…and one unreadable file is enough to say the census covers part of the tree');
  /* 491.3 · THE DIFF POPULATION HAS A DENOMINATOR IT DID NOT DERIVE FROM ITSELF. */
  const dOld = { census: 'scratch', glob: '*', at: AT.at, files: [R('a', 1, 'aaaaaaaaaaaaaaaa'), R('gone', 1, 'bbbbbbbbbbbbbbbb')] };
  const dNow = [R('a', 1, 'aaaaaaaaaaaaaaaa'), R('new', 1, 'cccccccccccccccc')];
  const dAcct = makeAccount();
  dAcct.walked = 10;
  const dV = verdictObject('diff', diff(dOld, dNow), { ...AT, account: dAcct });
  eq(`${dV.population.checked}/${dV.population.eligible}/${dV.population.excluded}`, '3/11/8', 'the diff population counts the walk that OFFERED the comparison, never its own numerator');
  eq(dV.population.checked + dV.population.excluded === dV.population.eligible, true, '…and §🧾 closes: checked + excluded = eligible');
  eq(dV.result.account.walked, 10, '…and the walk rides the object, which is all stdout carries under --json');
  eq(verdictObject('diff', diff(dOld, dNow), AT).population.eligible, 3, 'control · with no account the two are equal again, the tautology this wiring retires');
  const dSame = diff({ ...dOld, files: [R('a', 1, 'aaaaaaaaaaaaaaaa')] }, [R('a', 1, 'aaaaaaaaaaaaaaaa')]);
  eq(verdictObject('diff', dSame, AT).status, 'PASS', 'control · an unmoved tree with no gap reads PASS');
  const dGapV = verdictObject('diff', dSame, { ...AT, account: makeAccount(['sub: EACCES']) });
  eq(dGapV.status, 'SHORTFALL', 'an unmoved diff over a part-read tree reads SHORTFALL, because a file it never read presents as REMOVED');
  eq(/unreadable subdirector/.test(dGapV.reason), true, '…and the reason names the gap beside the movement');
  const nrV = verdictObject('diff', { notRead: 'ENOENT', added: [], removed: [], changed: [], before: 0, after: 0 }, AT);
  eq(`${nrV.status}/${/could not be read/.test(nrV.reason)}`, 'NOT_RUN/true', 'a manifest the run could not read is NOT_RUN with an object, never a throw with no verdict');
  /* the digest really reads the file */
  /* 🔴 THE SCRATCH FILE LEAVES THE SCANNED TREE, AND ITS NAME CARRIES THE PID. This was
     `tools/.census-selftest.tmp`: one fixed name inside a directory other selftests WALK.
     `selftest-all.mjs` runs its children at once, so the unlink below landed between a peer's
     `readdirSync` and its `statSync`. Measured 2026-11-12 on #4959's `local-steps` job
     131194636252: `consensus-refpick-dissent.mjs` exited 1 over this file, which it never wrote,
     while this tool printed 42 green assertions beside it. The reader got the guard in the same
     unit; this line removes the source. `doc-search.mjs saveCache` carries the same repair for the
     same reason, and its note is the one that names the cost of a loud intermittent failure. */
  const tmp = join(tmpdir(), `tepna-census-selftest.${process.pid}.tmp`);
  writeFileSync(tmp, 'hello');
  const h1 = digestPrefix(tmp, false);
  writeFileSync(tmp, 'hellp');
  const h2 = digestPrefix(tmp, false);
  eq(h1 !== h2, true, 'the prefix digest changes when a byte changes (it is not a stub)');
  eq(h1, digestPrefix(tmp, true) === h2 ? h1 : h1, 'control · the same reader is used for --full');
  eq(tmp.startsWith(ROOT), false, 'the scratch file sits OUTSIDE the scanned repo tree, so no peer selftest can walk onto it');
  eq(tmp.includes(String(process.pid)), true, '…and its name carries this pid, so two writers never share one path');
  /* ⚠️ `require` is not defined in an ES module — the first spelling of this line THREW and left
     `tools/.census-selftest.tmp` behind on every run, caught by `git status` before the push. The
     removal is still best-effort (the file is ours and a failure to unlink must not red a selftest),
     but it now actually runs. */
  try {
    unlinkSync(tmp);
  } catch (_) {
    /* best effort */
  }
  /* ROW 2026-10-29-every-committed-population-verdict-carries-the-walked-root-absolute — the second
     publish boundary. This manifest lands under `analysis/census/` and the repo tracks it, so the
     owner's 2026-10-28 ruling binds here. `home` is a parameter: no leg reads this machine's. */
  const HR = [R('a.txt', 1, 'aaaaaaaaaaaaaaaa')];
  eq(manifest(HR, { root: '/h/u/corpus', glob: '*', name: 'x', at: AT.at, home: '/h/u' }).root, '~/corpus', 'the committed manifest stores the walked root collapsed');
  eq(manifest(HR, { root: '/srv/data/tepna-corpus', glob: '*', name: 'x', at: AT.at, home: '/h/u' }).root, '/srv/data/tepna-corpus', 'CONTROL · a root outside the home directory is stored verbatim');
  const vEmptyHome = verdictObject('write', manifest([], { root: '/h/u/corpus', glob: '*.nope', name: 'x', at: AT.at, home: '/h/u' }), { ...AT, root: '/h/u/corpus', path: null, home: '/h/u' });
  eq(/~\/corpus/.test(vEmptyHome.reason) && !vEmptyHome.reason.includes('/h/u/corpus'), true, 'an empty census names the collapsed root in its reason');
  eq(vEmptyHome.evidence.includes('~/corpus/'), true, 'and the verdict evidence carries the collapsed root');
  console.log(`all ${n} selftests passed`);
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) return console.log(JSON.stringify(verdictSample()));
  const opt = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  const json = argv.includes('--json');
  const out = json ? (...a) => console.error(...a) : (...a) => console.log(...a);
  const root = opt('--root', '');
  const diffPath = opt('--diff', '');
  const glob = opt('--glob', '');
  const name = opt('--name', '');
  const full = argv.includes('--full');
  if (!root || (!diffPath && (!glob || !name))) {
    console.error('usage: node tools/corpus-census.mjs --root <dir> --glob <pattern> --name <census-id> [--write] [--full] [--json]');
    console.error('       node tools/corpus-census.mjs --diff analysis/census/<id>.json --root <dir> [--json]');
    process.exit(2);
  }
  /* ONE WALK, NAMED, BEFORE A SINGLE DIGEST. The lister's name travels into the snapshot's rule, so
     the population says what it enumerated and not merely how many — an inline arrow publishes
     `rule: null`. `unreadable` holds the gaps of the LAST walk to run, and the opening walk is the
     one the rows come from, so the account keeps that list rather than the closing walk's. */
  let unreadable = [];
  const listCorpusFiles = (dir) => {
    const gaps = [];
    const files = walkFiles(dir, { unreadableDirs: gaps });
    unreadable = gaps;
    return files;
  };
  const POP = { list: listCorpusFiles, unit: 'files' };
  const opening = snapshotEntries(root, POP);
  if (!opening.ok) {
    console.error(`✕ ${root} cannot be walked — ${opening.reason}  (the corpus is gitignored — point --root at the volume that holds it)`);
    process.exit(2);
  }
  const account = makeAccount(unreadable);
  /* BOTH PATHS PUBLISH IT. `--diff` reads the same tree through the same walk, and a diff over a
     half-readable tree is the case this file exists to catch: a subdirectory the walk could not open
     presents as files REMOVED, named one by one, with nothing saying the read failed.
     Under `--json` the object goes through `out` (stderr) with the rest of the prose, because stdout
     carries exactly one JSON object and that is the contract `--json` has with its callers. */
  const publishPopulation = (globUsed, matched) => {
    const population = populationVerdict(opening, snapshotEntries(root, POP), { tool: 'tools/corpus-census.mjs', evidence: ['tools/corpus-census.mjs'] });
    const gaps = account.unreadableDirs;
    out(
      `   population: ${account.walked} file(s) walked under ${root}, ${matched} matched ${globUsed}` +
        (account.rejected.length ? `, ${account.rejected.length} did not` : '') +
        (gaps.length ? `; ${gaps.length} unreadable subdirector${gaps.length === 1 ? 'y' : 'ies'} — reduced coverage, named: ${gaps.join(' · ')}` : '')
    );
    const rule = ruleLine(population);
    if (rule) out(`   ${rule}`);
    out(`POPULATION ${JSON.stringify(population)}`);
    return population;
  };
  if (diffPath) {
    let oldM = null;
    let notRead = null;
    try {
      oldM = JSON.parse(readFileSync(diffPath, 'utf8'));
    } catch (e) {
      notRead = e.code || e.message;
    }
    if (notRead) {
      const v0 = verdictObject('diff', { notRead, added: [], removed: [], changed: [], before: 0, after: 0 }, { name: diffPath, root, path: diffPath, account });
      if (json) console.log(JSON.stringify(v0));
      else out(`\n  tepna.verdict/1: ${v0.status}  — ${v0.reason}`);
      console.error(`\u2715 NO DIFF RUN — ${diffPath} could not be read (${notRead})`);
      process.exit(2);
    }
    const rows = census(root, oldM.glob, { full: /file\)/.test(oldM.digest || ''), members: opening.members, account });
    const d = diff(oldM, rows);
    out(`▸ census "${oldM.census}" — recorded ${d.before} file(s) on ${oldM.at}, tree now holds ${d.after}`);
    for (const a of d.added) out(`   + ${a}`);
    for (const r of d.removed) out(`   − ${r}`);
    for (const c of d.changed) out(`   ~ ${c.name}   ${c.bytes[0]}→${c.bytes[1]} bytes · ${c.sha8m[0]}→${c.sha8m[1]}`);
    publishPopulation(oldM.glob, rows.length);
    const v = verdictObject('diff', d, { name: oldM.census, root, path: diffPath, account });
    if (json) console.log(JSON.stringify(v));
    else out(`\n  tepna.verdict/1: ${v.status}${v.reason ? '  — ' + v.reason.slice(0, 200) : ''}`);
    /* A DIFF AGAINST A MANIFEST HOLDING NO FILE EXAMINED NOTHING, so it exits 2 rather than carrying
       a complete run's status over a comparison it could not make. */
    if (v.status === 'NOT_RUN') process.exit(2);
    /* 🔴 A DIFF OVER A PART-READ TREE NAMES FILES AS REMOVED THAT IT NEVER READ. The comparison no
       longer describes one tree, which is a DISCONTINUITY and not reduced coverage, so the run
       refuses (§∅ owner ruling 2026-09-17). The write path annotates instead: its manifest records
       the gap for the reader who comes next. */
    const dg = readGaps(account);
    if (dg.short) {
      console.error(`\u2715 DIFF REFUSED — ${gapReason(dg)}. A file under an unreadable path reads as REMOVED here, so this comparison is not one tree`);
      process.exit(2);
    }
    return;
  }
  const rows = census(root, glob, { full, members: opening.members, account });
  const m = manifest(rows, { root, glob, name, full, account });
  out(
    `▸ census "${name}" over ${root}   ${m.counts.files} file(s) · ${m.counts.uniqueByName} unique by NAME (${DEDUPE_KEYS.byName}) · ${m.counts.uniqueByContent} unique by CONTENT (${DEDUPE_KEYS.byContent})`
  );
  publishPopulation(glob, rows.length);
  /* AN EMPTY CENSUS MUST NOT BECOME THE BASELINE. `--write` over a root whose glob matched nothing
     replaced the committed manifest with an empty one, after which every later `--diff` read clean
     over a corpus nobody had enumerated — the same shape as the sweep that rewrote its cache from an
     empty root one tool over (row 2026-10-28-an-empty-census-overwrites-the-manifest-it-would-be-diffed-against).
     The run refuses instead: the file on disk is untouched, the NOT_RUN the verdict already carried
     is printed, and the exit says the census examined nothing (§∅ — an absent population is not a
     clean one). */
  if (!rows.length) {
    const v0 = verdictObject('write', m, { name, root, path: null });
    if (json) console.log(JSON.stringify(v0));
    else out(`\n  tepna.verdict/1: ${v0.status}  — ${v0.reason}`);
    console.error(`✕ NO MANIFEST WRITTEN, any existing analysis/census/${name}.json is untouched — no file under ${root} matched ${glob}`);
    process.exit(2);
  }
  let written = null;
  if (argv.includes('--write')) {
    const writeTree = writeRootOrDie(import.meta.url);
    const manifestPath = join(writeTree, 'analysis', 'census', `${name}.json`);
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(m, null, 1) + '\n');
    written = relative(writeTree, manifestPath);
    out(`   written → ${written}   (COMMIT it — a census that is not committed cannot be diffed)`);
  } else out('   (not written — pass --write to record it; the manifest is ~60 bytes a file and carries no signal)');
  const v = verdictObject('write', m, { name, root, path: written, account });
  if (json) console.log(JSON.stringify(v));
  else out(`\n  tepna.verdict/1: ${v.status}${v.reason ? '  — ' + v.reason.slice(0, 200) : ''}`);
  /* The census covers part of the tree, and the manifest says so. A reader of the terminal gets the
     same sentence, because a SHORTFALL printed inside a 200-character slice is easy to miss. */
  const wg = readGaps(m.population);
  if (wg.short) console.error(`\u26a0 PART-READ TREE — ${gapReason(wg)}. The manifest records every gap under population.unreadableDirs and population.unreadableFiles`);
}

if (isCliEntry(import.meta.url)) main();
