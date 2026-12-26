/*
 * tools/regen-goldens-core.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Shared scaffolding for the per-node golden regenerators (CPAP-REAL-CORPUS-FOLLOWUPS-III §3).
 * The three per-node tools (regen-cpap/glucodex/pulsedex-goldens.mjs) had BYTE-IDENTICAL diff() and
 * merge() and near-identical rerecord()/loop copy-pasted three times. This is the ONE copy; each tool
 * now supplies only the node-specific realm + fixture builders and calls runRegen(). Unified entry:
 * `node tools/regen-goldens.mjs --node <Name>`.
 *
 * Nothing here hashes or writes a value by hand: outputHash/inputHashes come from ManifestGate.fixtureSha16
 * (the exact function the gates hash with), the merge preserves the equivalence gate's VOLATILE keys
 * verbatim, and the diff reports only what physiologically MOVED. build.mjs re-stamps manifestHash but
 * never outputHash, so a pure output regeneration under new code needs this to close GATE B.
 *
 * THE WRITE AND JUDGE READINGS (§3 and §6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). A run rewrites
 * tracked fixtures and provenance fragments, and `--check` says whether they moved. Both act on the
 * checkout that holds the recipe. Launched from another worktree, a run rewrote the fixtures of a tree
 * the caller never named, and a check called that tree current. `runRegen` now refuses both with exit 2,
 * so each recipe inherits the guard. `--list-owned` builds nothing and keeps its reach.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import { execFileSync } from 'node:child_process';
import { fmtDuration, progressLine } from './run-progress.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* This file lives at <repo>/tools/, so the repo root is one level up. Derived from the MODULE's own
   location rather than from `fixturesDir` or `process.cwd()`: `--list-owned` prints repo-relative
   paths that another tool classifies, and a path that silently re-roots when the caller's cwd moves
   is a classifier input nobody can check. */
const CORE_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ── WHICH FIXTURES DOES THIS RECIPE OWN — the answer `tools/rebase-safe.mjs` asks for ──
   The classifier called every `uploads/*.node-export.json` SOURCE, so a PpgDex PR that fell behind
   main stopped on six fixtures no human edits, and the sanctioned way through was blocked: deleting
   them and regenerating does not work either, because `isNew` skips an absent fixture that carries no
   `newRecord` and the merge below needs the committed bytes as its base. Measured by Magpie on #3765;
   logged as `2026-10-20-rebase-safe-calls-a-regen-owned-fixture-source`.

   The set is READ FROM THE RECIPE, never globbed: `uploads/` is 653 files of which the goldens are a
   named handful, and a `uploads/*.json` glob would be the second version of the `docs/` prefix bug
   that `tools/build-docs.mjs --list-owned` exists to prevent.

   Each row is `<repo-relative path>\t<corpus|committed>\t<input,input>`:
     · `corpus`    the input is a real recording, gitignored — a caller MUST NOT auto-resolve it.
     · `committed` the input ships in the checkout, so a re-run reproduces the bytes anywhere.
     · the inputs a recipe DECLARES, which is only the ones carrying a `newRecord`. An older fixture
       declares none here, and the caller reads them from the fixture ledger instead. Printing an
       empty field rather than guessing is what lets the caller fail closed on it.
     · `builtFrom` — the repo-relative SOURCE files that build a fixture's input IN CODE. A fixture
       whose input is a function, not a file in `uploads/`, has no input name to declare, so seven
       fixtures listed an empty field and every rebase held them (residue
       2026-10-20-seven-reproducible-fixtures-name-no-input). Each is printed as `src:<path>`, and the
       prefix is how the caller tells it from an `uploads/` basename.

   Returns `null` on anything it cannot state exactly — no fixtures, a nameless fixture, a path that
   lands outside the repo. The caller treats `null` as "this builder could not be asked", which is
   what keeps an unreadable recipe from being read as an empty set. ── */
export function ownedListing(fixtures, fixturesDir, repo) {
  if (!Array.isArray(fixtures) || !fixtures.length) return null;
  if (typeof fixturesDir !== 'string' || !fixturesDir || typeof repo !== 'string' || !repo) return null;
  const rows = [];
  for (const F of fixtures) {
    if (!F || typeof F.name !== 'string' || !F.name || F.name.includes('\t') || F.name.includes('\n')) return null;
    const rel = path.relative(repo, path.join(fixturesDir, F.name)).split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const declared = F.newRecord && Array.isArray(F.newRecord.inputs) ? F.newRecord.inputs.filter((s) => typeof s === 'string' && s && !s.includes(',') && !s.includes('\t')) : [];
    if (F.builtFrom != null) {
      /* A malformed source path is not dropped: dropping it could leave a fixture that LOOKS declared
         with one of its builders missing, so the whole listing becomes unreadable instead. */
      if (!Array.isArray(F.builtFrom) || !F.builtFrom.length) return null;
      for (const p of F.builtFrom) {
        if (typeof p !== 'string' || !p || p.startsWith('/') || p.split('/').includes('..') || /[,\t\n]/.test(p)) return null;
        declared.push('src:' + p);
      }
    }
    rows.push(rel + '\t' + (F.real ? 'corpus' : 'committed') + '\t' + declared.join(','));
  }
  return rows;
}

/* The volatile keys the equivalence gate EXCLUDES — preserved verbatim from the committed file. */
export const VOLATILE = new Set(['file', 'provenance', 'kernel', 'generated', 'vo2est', 'karv']);

/* Recursively rebuild `fresh` but keep the COMMITTED value for every VOLATILE key. */
export function merge(fresh, old) {
  if (Array.isArray(fresh)) {
    return fresh.map((v, i) => merge(v, Array.isArray(old) ? old[i] : undefined));
  }
  if (fresh && typeof fresh === 'object') {
    const out = {};
    for (const k of Object.keys(fresh)) {
      const oldHas = old && typeof old === 'object' && Object.prototype.hasOwnProperty.call(old, k);
      out[k] = VOLATILE.has(k) && oldHas ? old[k] : merge(fresh[k], oldHas ? old[k] : undefined);
    }
    return out;
  }
  return fresh;
}

/* physiological diff (volatile excluded) — what actually MOVED. The list stops one entry after
   DIFF_LIMIT, so a longer list is a floor and `movedCount` says so. */
export const DIFF_LIMIT = 30;
export function movedCount(n) {
  return n > DIFF_LIMIT ? `more than ${DIFF_LIMIT}` : String(n);
}
export function diff(a, b, p, out) {
  if (out.length > DIFF_LIMIT) return;
  if (a === b) return;
  const ta = typeof a,
    tb = typeof b;
  if (ta === 'number' && tb === 'number') {
    if (!(Number.isNaN(a) && Number.isNaN(b)) && Math.abs(a - b) > 1e-9 * (1 + Math.abs(a))) out.push(`${p}: ${b} → ${a}`);
    return;
  }
  if (a == null || b == null || ta !== 'object' || tb !== 'object') {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${p}: ${JSON.stringify(b)} → ${JSON.stringify(a)}`);
    return;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (VOLATILE.has(k)) continue;
    diff(a[k], b[k], p ? `${p}.${k}` : k, out);
  }
}

/* ── WHERE THE CORPUS IS — the ONE resolver, shared with `tools/verify-fixtures.mjs`
   (REGEN-CORPUS-PATH-FOLLOWUPS §3.1). These two tools are the two halves of the sanctioned fixture
   workflow, and they used to disagree: verify-fixtures honored `DEX_UPLOADS` and the regen family
   hardcoded `<repo>/uploads`, so a regen run from a worktree reported `INPUT ABSENT` for a recording
   that was sitting in the main checkout with `DEX_UPLOADS` pointed straight at it. Importing this from
   both files is what stops them drifting apart a third time (gated by a source scan in dex-tests.js).

   ⚠ CORPUS ≠ FIXTURES, and conflating them is a WORSE bug than the one this fixes. `uploads/` holds
   two different kinds of file: gitignored raw recordings (what DEX_UPLOADS redirects) and 133
   git-TRACKED committed artifacts, including every `*_equiv.node-export.json` a regen WRITES. Routing
   the write side through DEX_UPLOADS would make a worktree regen silently rewrite a tracked file in
   ANOTHER checkout — invisible to the worktree's git, and the shared-tree failure CLAUDE.md §👥 exists
   to prevent. So: raw inputs resolve through `resolveCorpus`; fixture outputs are always written to the
   `uploads/` of the checkout you are running in. Callers pass both, named. ── */
export function resolveCorpus(repo) {
  if (process.env.DEX_UPLOADS) return path.resolve(process.env.DEX_UPLOADS);
  return corpusSearch(repo).dir;
}

/* ── A REPO-RELATIVE `uploads/<x>` PATH, RESOLVED WHERE THE CORPUS ACTUALLY IS ──────────────────
   Four `npm run check` steps used to red in a checkout whose `uploads/` is absent — measured by
   Osprey on 2026-11-29 in a sparse worktree, and reproduced here on 2026-11-30: `verify:residue-
   citations` (exit 2), `verify:flag-drive`, `test:build-core` and `verify:verdict-adoption` all
   reported a verdict having read no corpus byte, because each one spelled its own `join(repo,
   'uploads', …)` and so saw the corpus as ABSENT rather than ELSEWHERE. Those four enumerate from
   git (or from a ledger) and then read from disk, which is why the enumeration still succeeds and
   only the read fails — the §4b family, a verdict about something nobody looked at.

   This is the one mapping they all need: the path STAYS repo-relative for every git call, and only
   the DISK READ moves to `resolveCorpus`. A path outside `uploads/` is returned untouched, so a
   caller may pass it any repo-relative path.

   ⚠ READ SIDE ONLY, for the same reason `resolveCorpus` is read-only (see the note above it): a
   fixture OUTPUT written through this helper would land in another checkout's tracked tree.
   ⚠ `resolveCorpus` is EXCLUSIVE when `DEX_UPLOADS` is set — it RETURNS the override and never
   appends a live root behind it (row 2026-11-19-the-empty-corpus-control-cannot-isolate-the-lomb-
   profile, PR 5352). So `DEX_UPLOADS=<an empty dir>` is a sound absence control over every caller
   here, and this helper must never gain a `fs.existsSync` fallback to `<repo>/uploads`: that one
   line would make the override leak and every control built on it unsound AND silent. ── */
export function corpusPath(repo, rel) {
  const m = /^uploads[/\\](.+)$/.exec(String(rel));
  if (!m) return path.join(repo, rel);
  return path.join(resolveCorpus(repo), m[1]);
}

/* ── THE OTHER HALF, AND IT IS NOT THE SAME RULE ────────────────────────────────────────────────
   `uploads/` holds two kinds of file and a gate that conflates them loses its teeth. A gitignored
   RECORDING is somebody's data and resolves through `corpusPath` above. A git-TRACKED ARTIFACT (a
   golden, a synthetic input, a committed trio export) is a REPO artifact: the bytes a gate judges
   are THIS checkout's, because the diff under test may have changed them. `tests/run-tests.mjs`
   states that rule at its `pairCommitted` (:1488, :1610) — resolve a committed input against ROOT
   "so DEX_UPLOADS — which points at a REAL corpus — cannot make it absent and turn a gate with
   teeth into an (undeclared, and now fail-closed) skip."

   So this helper answers a NARROWER question: the file is absent from the tree I am standing in, so
   which tree still holds a copy? The local path WINS whenever it exists, and `corpusPath` is
   consulted only for a file this checkout does not hold at all. An absent file is not a
   measurement, so no absence control is weakened by looking — but a PRESENT one is never
   second-guessed, and `corpusSearch`'s preference for the primary checkout can never redirect a
   judgment away from the worktree's own edited bytes.

   Returns null when NEITHER tree holds it: the caller owes the §∅ report, and this helper must
   never invent a path for it. ── */
export function committedUploadPath(repo, rel) {
  const here = path.join(repo, rel);
  if (fs.existsSync(here)) return here;
  const there = corpusPath(repo, rel);
  return there !== here && fs.existsSync(there) ? there : null;
}

/* ── A TRACKED TREE, AND ALWAYS A PATH ─────────────────────────────────────────────────────────
   Git tracks every file of `uploads/trio`, so a gate over the folds judges the copy of THIS checkout.
   `corpusPath` sent it to the primary checkout: #8259 replaced the folds of 127 nights, the local gate
   read the old ones and passed, and the same step failed in CI on the same commit.

   The rule is `committedUploadPath`, and one thing differs. When no tree holds the path, this returns
   the place where the corpus search looked, so the refusal of the caller can name it.
   ⚠ NOT FOR A RAW RECORDING, and `DEX_UPLOADS` does not hide a local copy from it. To point a tool at
   another tree, use the root flag of that tool. ── */
export function trackedUploadPath(repo, rel) {
  return committedUploadPath(repo, rel) ?? corpusPath(repo, rel);
}

/* ── THE INPUT OF A RECIPE ─────────────────────────────────────────────────────────────────────
   Each `regen-*-goldens.mjs` builds from the file that this names, and `makeRerecord` hashes the same
   file. The copy of THIS checkout wins, and a recording that only the corpus holds is still found.
   Before (board #27179, R1) the recipes read the corpus first. In a worktree that is the primary
   checkout, so a branch that changed a committed input built from the OLD rows, printed "content
   unchanged", and recorded the hash of the NEW input beside the old output.
   ⚠ `DEX_UPLOADS` does not hide a local copy: it says where to look for a file this checkout does not
   hold. Returns a path in the corpus when no tree holds the file, so the recipe finds it absent. ── */
export function recipeInputPath(repo, file) {
  return trackedUploadPath(repo, path.join('uploads', file));
}

/* ── THE CHECKOUT YOU ARE STANDING IN IS NOT THE CHECKOUT THE CORPUS IS IN
   (FIXTURE-CORPUS-REACHABILITY-2026-08-09 §1/§2). CLAUDE.md §👥.1 mandates a worktree for any DSP
   change; CLAUDE.md §🔏 mandates a `verify-fixtures` re-run for that same change. Those two mandates
   were mutually exclusive, because `uploads/` is 653 files of which 435 are GITIGNORED — a fresh
   worktree off origin/main gets the 134 tracked ones, and every corpus-backed fixture input is in the
   other 80 %. The failure presented as "the corpus is absent", which reads like a fact about the
   MACHINE while being a fact about the CHECKOUT, and that is the reading that stops you looking.

   `git rev-parse --git-common-dir` names the PRIMARY checkout's `.git` from inside any linked
   worktree, so its parent is where the corpus actually is. It degrades correctly: in a normal checkout
   it returns that checkout's own `.git`, making the candidate identical to `<repo>/uploads` rather
   than wrong, and outside git it throws and the candidate is simply skipped.

   Ordering is DEX_UPLOADS → primary checkout → this checkout, per the brief. Reading a git-TRACKED
   input from the primary checkout when the two differ is a real behaviour change, and it FAILS CLOSED:
   the input is hashed by GATE B and re-run by the equiv leg, so a mismatch reds the suite and
   `verify-fixtures` refuses to stamp. The alternative was not running at all.

   Returns every candidate WITH its verdict so a caller can SHOW the search — "absent" must be a
   conclusion the reader can check, not a guess they have to trust. ── */
export function corpusSearch(repo) {
  const cands = [];
  const push = (label, dir) => {
    if (!dir || cands.some((c) => c.dir === dir)) return;
    let exists = false;
    try {
      exists = fs.statSync(dir).isDirectory();
    } catch {
      exists = false;
    }
    cands.push({ label, dir, exists });
  };
  if (process.env.DEX_UPLOADS) push('$DEX_UPLOADS', path.resolve(process.env.DEX_UPLOADS));
  let common = null;
  try {
    common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    common = null; // no git, or not a checkout — this candidate simply does not exist
  }
  if (common) push('primary checkout (git --git-common-dir)', path.join(path.dirname(common), 'uploads'));
  push('this checkout', path.join(repo, 'uploads'));
  const hit = cands.find((c) => c.exists);
  const dir = hit ? hit.dir : path.join(repo, 'uploads');
  for (const c of cands) c.chosen = c.dir === dir;
  return { dir, candidates: cands };
}

/* Render the search as lines a reader can act on. Printed on REFUSAL, where the old message said only
   `DEX_UPLOADS=/path/to/uploads` — a placeholder, read by someone standing in a checkout that HAS an
   `uploads/`. See docs/CORPUS-LOCATIONS.md for where the four real corpora live. */
export function formatCorpusSearch(search) {
  return search.candidates.map((c) => '    ' + (c.chosen ? '→ ' : '  ') + c.label + ': ' + c.dir + (c.exists ? '' : '  (absent)')).join('\n');
}

/* ── ledger re-record: outputHash (+ inputHashes) hashed with the gates' OWN fixtureSha16, never hand-typed.
   `node`/`bundle` scope it to provenance/<Node>.json; a fixture carrying `newRecord` may be MINTED if
   its ledger record is absent (a first generation), rather than skipped. ── */
export function makeRerecord({ repo, node, bundle, fixturesDir, corpusDir, ManifestGate }) {
  const fragPath = path.join(repo, 'provenance', node + '.json');
  // The OUTPUT is a tracked artifact of this checkout; the INPUTS may live in a redirected corpus.
  const sha16Out = (file) => ManifestGate.fixtureSha16(new Uint8Array(fs.readFileSync(path.join(fixturesDir, file))));
  /* THE BUILD AND THE HASH READ ONE FILE. The recipes find an input with `recipeInputPath` too, so the
     ledger cannot join the hash of one copy to the output of another copy (board #27179, R1). */
  const inPath = (file) => recipeInputPath(repo, file);
  const sha16In = (file) => ManifestGate.fixtureSha16(new Uint8Array(fs.readFileSync(inPath(file))));
  /* `--check` READS THE LEDGER TOO (board #27179, R2). An input can change and leave the output equal,
     and a write run would then change the record. Returns the inputs whose hash is not the recorded
     one, or `why` when there was nothing to compare: that is a report of no look, not of equality. */
  async function inputDrift(fixtureName) {
    const rec = (JSON.parse(fs.readFileSync(fragPath, 'utf8')).fixtures || {})[fixtureName];
    if (!rec) return { drift: [], why: 'the ledger has no record of this fixture' };
    if (rec.historical) return { drift: [], why: 'the record is historical' };
    const inputs = rec.inputs || [];
    if (!inputs.length) return { drift: [], why: 'the record lists no input' };
    const was = rec.inputHashes || {};
    const drift = [];
    for (const f of inputs) if ((await sha16In(f)) !== was[f]) drift.push(f);
    for (const f of Object.keys(was)) if (!inputs.includes(f)) drift.push(f);
    return { drift, why: null };
  }
  async function rerecord(fixtureName, fixture) {
    const frag = JSON.parse(fs.readFileSync(fragPath, 'utf8'));
    frag.fixtures = frag.fixtures || {};
    let rec = frag.fixtures[fixtureName];
    // A BRAND-NEW fixture gets its record MINTED here, not hand-typed — reading the bundle's committed
    // code identity (manifestHash) from the fragment and hashing the bytes just written.
    if (!rec && fixture && fixture.newRecord) {
      const mh = frag.manifestHash;
      if (!mh) return console.log(`      ⚠ provenance/${node}.json has no manifestHash — record NOT minted`);
      rec = { bundle, manifestHash: mh, added: fixture.newRecord.added, note: fixture.newRecord.note, inputs: fixture.newRecord.inputs, outputHash: '', inputHashes: {} };
      frag.fixtures[fixtureName] = rec;
      console.log(`      + minted provenance/${node}.json record (manifestHash ${mh})`);
    }
    if (!rec) return console.log(`      ⚠ no provenance/${node}.json record for ${fixtureName} — ledger NOT re-recorded`);
    if (rec.historical) return console.log(`      ∘ ${fixtureName} is historical (byte-pinned, not code-gated) — ledger left alone`);
    const outputHash = await sha16Out(fixtureName);
    const inputHashes = {};
    for (const f of rec.inputs || []) inputHashes[f] = await sha16In(f);
    const wasOut = rec.outputHash;
    // Already-true ledger ⇒ write nothing and say nothing. This makes rerecord() safe to call on
    // EVERY fixture each run (including ones whose output did not move), which is what lets an
    // INPUT-ONLY change reach the ledger — see the caller in runRegen().
    const inputsSame = !Object.keys(inputHashes).length || JSON.stringify(rec.inputHashes || {}) === JSON.stringify(inputHashes);
    /* CODE IDENTITY IS REFRESHED HERE TOO, and it has to be. `build.mjs` owns manifestHash but writes
       it only when the BUNDLE MOVES (`if (oldHash === newHash) return`), so a fixture minted against
       an already-stale hash can never be repaired by a rebuild — the bundle is not going to move
       again on its own. That is not hypothetical: PR #616 minted the PpgDex rich golden recording
       dc938e0c20d2 while the shipped bundle was already 60d6dbf38dcb (#615 had re-bundled it), and
       GATE B read code-drift on a green tree with a correct fixture.
       This function has just RE-RUN the real modules under the CURRENT bundle, so the current
       manifestHash is the honest answer to "which code produced these bytes" — the one thing a
       regeneration is actually entitled to assert. */
    const mhNow = frag.manifestHash || null;
    const mhSame = !mhNow || rec.manifestHash === mhNow;
    if (wasOut === outputHash && inputsSame && mhSame) return;
    const wasMh = rec.manifestHash;
    rec.outputHash = outputHash;
    if (Object.keys(inputHashes).length) rec.inputHashes = inputHashes;
    if (mhNow) rec.manifestHash = mhNow;
    fs.writeFileSync(fragPath, JSON.stringify(frag, null, 2) + '\n');
    console.log(
      `      ↻ ledger re-recorded — outputHash ${wasOut}${wasOut === outputHash ? ' (unchanged)' : ' → ' + outputHash}${inputsSame ? '' : ' · inputHashes updated'}${mhSame ? '' : ` · manifestHash ${wasMh} → ${mhNow}`}`
    );
  }
  return Object.assign(rerecord, { inputDrift });
}

/* ∅ AN EXIT CODE THAT NEVER LEARNED THE ABSENCE (row
   `2026-11-19-a-regen-check-over-an-all-absent-corpus-exits-zero`). `--check` raised 1 for a moved or a
   minted fixture and 0 for everything else, so a run that reached NO fixture at all — every input
   absent, the ordinary state of a worktree and of CI — exited 0 and a caller read a pass over a
   population of zero. Measured 2026-11-21 at `beaca43d4`: `DEX_UPLOADS` at an empty directory printed
   `6 NOT REACHED (input absent)` and exited 0, byte-identical in exit terms to a clean run.

   CLAUDE.md §4c sets the vocabulary this returns: **exit 1 means it LOOKED and something is wrong with
   the fixtures; exit 2 means it COULD NOT LOOK.** 1 outranks 2, because a drift it did find is the
   actionable thing and the summary still names the hole beside it.

   THREE PATHS NEVER REACH A COMPARISON, and the old counter conflated two of them. `absent` is a
   gitignored recording. `threw` is this code crashing while it built the fixture, which §3.3 split from
   the exemption in prose and never in a count — a thrown build still read as a skip and exited 0.
   `skipped` is the declared exemption: no committed fixture and no mint spec. A run whose whole
   population sits in those three examined nothing, whatever the reason, so `examined === 0` refuses too.

   Pure over counts on purpose, so `tools/regen-goldens.mjs --selftest` proves every branch with no
   corpus, no fixture and no build. `check: false` returns 0: a regeneration WRITES, and its contract is
   not this row's subject. Say so here rather than leave the reader to infer it. */
/* The combined `--all` run reads each child's summary line out of its stdout, and it must read every
   TRAILING CLAUSE ON ITS OWN. One positional optional group makes the clause ORDER load-bearing: a
   `, N build threw` clause inserted ahead of `NOT REACHED` stopped the group matching and zeroed
   `absent` for every node — silencing the hole in the tool whose whole purpose is to surface it.
   Returns null when the node printed no summary, which is never folded into a zero. */
export function parseRegenSummary(out) {
  const text = String(out == null ? '' : out);
  const m = /^(?:regen|check): (\d+) fixture\(s\) moved, (\d+) minted, (\d+) skipped/m.exec(text);
  if (!m) return null;
  const clause = (label) => {
    const hit = new RegExp(`^(?:regen|check): .*?, (\\d+) ${label}`, 'm').exec(text);
    return hit ? +hit[1] : 0;
  };
  return {
    moved: +m[1],
    minted: +m[2],
    skipped: +m[3],
    absent: clause('NOT REACHED'),
    threw: clause('build threw'),
    ledgerMoved: clause('with an input hash')
  };
}

/** The exit of `regen-goldens.mjs --all`, PURE. Drift under `--check` (1) outranks a hole (2), and a node
 * that did not report is 1 in either mode. A hole is 2 in WRITE mode too: the run regenerated nothing
 * for that node, so a 0 there reads as a fleet whose goldens are current. Shrike 1781. */
export function fleetExitCode({ failed, unexamined, check, drift }) {
  if (failed || (check && drift)) return 1;
  return unexamined ? 2 : 0;
}

export function regenExitCode({ check, moved, minted, unchanged, absent, threw, skipped, ledgerMoved = 0 }) {
  /* A COUNT THAT IS NOT A NUMBER WAS NOT MEASURED, and §∅ forbids reading that as a zero — a zero here
     is the difference between "nothing drifted" and "nobody counted". An ABSENT field is zero, because
     a caller that passes no `threw` key ran a loop that cannot throw; a field that arrived holding
     `null` or a string is a broken producer, and this mapping refuses rather than reporting a clean
     set over it. `isFinite(null)` is TRUE, so the test is on the type first. */
  const bad = [];
  const _n = (v, k) => {
    if (v === undefined) return 0;
    if (typeof v === 'number' && isFinite(v)) return v;
    bad.push(k);
    return 0;
  };
  const mv = _n(moved, 'moved'),
    mn = _n(minted, 'minted'),
    un = _n(unchanged, 'unchanged'),
    ab = _n(absent, 'absent'),
    th = _n(threw, 'threw'),
    sk = _n(skipped, 'skipped'),
    lm = _n(ledgerMoved, 'ledgerMoved');
  if (bad.length)
    return {
      code: 2,
      note: `\u23f1 UNEXAMINED — the count(s) ${bad.join(', ')} did not arrive as numbers, so this run ` + 'cannot report any fixture current'
    };
  /* ∅ WRITE MODE REPORTS THE FIXTURE IT COULD NOT WRITE. A regen exists to WRITE, so drift and a
     mint are its ordinary success and stay 0. A BUILD THAT THREW is not: that fixture still carries
     its stale output, and a run that crashed on it cannot report it regenerated. §4c asks for exit 2
     where a run could not look, and a chain step reads an exit 0 as a pass.

     An ABSENT input is deliberately NOT one of these. A worktree holds no corpus, so an absent input
     is an environment fact the summary already names, and reding it would red every worktree regen.
     Row 2026-11-25-a-write-mode-regen-exits-zero-after-its-own-build-threw. */
  if (!check) {
    if (!th) return { code: 0, note: null };
    const wrote = un + mv + mn;
    return {
      code: 2,
      note: `\u23f1 UNEXAMINED — ${th} of ${wrote + th} fixture(s) never reached a rebuild (${th} build threw); ` + `this run rebuilt ${wrote} and cannot report those ${th} regenerated`
    };
  }
  const examined = un + mv + mn;
  if (mv || mn || lm) return { code: 1, note: null };
  const unreached = ab + th + sk;
  if (examined === 0 || ab || th) {
    const why = [];
    if (ab) why.push(`${ab} input absent`);
    if (th) why.push(`${th} build threw`);
    if (sk) why.push(`${sk} no committed fixture`);
    return {
      code: 2,
      note:
        `\u23f1 UNEXAMINED — ${unreached} of ${examined + unreached} fixture(s) never reached a comparison` +
        (why.length ? ` (${why.join(', ')})` : '') +
        `; this run examined ${examined} and cannot report the set current`
    };
  }
  return { code: 0, note: null };
}

/* The regenerate/check loop shared by every node. `fixtures`: [{ name, real?, build:()=>export|null,
   newRecord? }]. Absent committed file + no newRecord ⇒ skip; + newRecord ⇒ mint. build()→null ⇒ input
   absent (gitignored recording). Preserves the exact read→build→diff→merge→write→rerecord flow. */
export async function runRegen({ fixtures, fixturesDir, corpusDir, check, rerecord, absentInputHint }) {
  /* `--list-owned` ANSWERS AND RETURNS, before a single fixture is built or written. Asking a builder
     what it owns must never be able to move a byte — the same contract `build-docs.mjs --list-owned`
     carries, where the flag implies `--check`. */
  if (process.argv.includes('--list-owned')) {
    const rows = ownedListing(fixtures, fixturesDir, CORE_REPO);
    if (!rows) {
      console.error('✕ --list-owned: this recipe does not declare a readable fixture set');
      process.exitCode = 2;
      return;
    }
    rows.forEach((r) => console.log(r));
    return;
  }
  if (check) judgeRootOrDie(import.meta.url);
  else writeRootOrDie(import.meta.url);
  let moved = 0,
    minted = 0,
    skipped = 0,
    /* §3.3 — an ABSENT INPUT IS A HOLE, a missing committed fixture is a known exemption, and one
       `skipped` count conflated them. That conflation is what let a run which regenerated only the
       synthetic fixtures read as a normal, complete pass. Counted and reported apart. */
    absent = 0,
    /* A BUILD THAT THREW IS NOT AN EXEMPTION. It rode `skipped` too, so this code crashing on a
       fixture read as a declared skip and exited 0. `regenExitCode` refuses on it. */
    threw = 0,
    /* The examined population: a fixture this run actually compared and found current. Without it a
       run whose every item was exempt could not be told from a clean one. */
    unchanged = 0;
  /* ── PROGRESS. Regenerating a golden re-runs the real modules over a real corpus, so this loop is
     minutes of silence per node and the operator cannot tell a slow fixture from a wedged one.

     ⚠️ RESUME IS DELIBERATELY NOT ADDED HERE, unlike the mutation tools. A mutation verdict is a
     read-only observation, so resuming one is free; a regeneration WRITES the fixture set, and a
     resumed regeneration would leave that set half-updated — some files from this code, some from
     whatever ran before. That is exactly the mixed-provenance state the resume fingerprint exists
     to prevent, and these runs are minutes rather than hours, so the trade is not worth taking. */
  let ledgerMoved = 0;
  const checkLedger = async (name) => {
    const { drift, why } = await rerecord.inputDrift(name);
    if (why) console.log(`      ∘ ledger input hashes NOT compared — ${why}`);
    if (!drift.length) return;
    ledgerMoved++;
    console.log(`  ! ${name} — the ledger holds another input hash for ${drift.join(', ')}`);
  };
  const regenT0 = Date.now();
  let regenDone = 0;
  for (const F of fixtures) {
    /* Reported at the START of each item, not the end: the loop leaves via several `continue`
       paths (absent fixture, build threw, historical record) and an end-of-body report would
       silently skip exactly the items a reader most wants to see counted. */
    const perItem = regenDone > 0 ? (Date.now() - regenT0) / 1000 / regenDone : 0;
    console.log(progressLine(regenDone, fixtures.length, 1, perItem, F.name.slice(0, 22)));
    regenDone++;
    const p = path.join(fixturesDir, F.name);
    const isNew = !fs.existsSync(p);
    if (isNew && !F.newRecord) {
      console.log(`  ⊘ ${F.name} — committed fixture absent`);
      skipped++;
      continue;
    }
    let fresh;
    try {
      fresh = F.build();
    } catch (e) {
      console.log(`  ✗ ${F.name} — build threw: ${e.message}`);
      threw++;
      continue;
    }
    if (!fresh) {
      // §3.2 — "does not exist" and "is not at this path" license opposite next actions. Say which.
      console.log(
        `  ⊘ ${F.name} — INPUT ABSENT${F.real ? ' (real recording, gitignored' + (absentInputHint ? ' — ' + absentInputHint : '') + ')' : ''}` +
          `\n      looked in ${fixturesDir}, then in ${corpusDir}${process.env.DEX_UPLOADS ? ' (from DEX_UPLOADS)' : ' — set DEX_UPLOADS=<corpus> if yours is elsewhere'}`
      );
      absent++;
      continue;
    }
    fresh = JSON.parse(JSON.stringify(fresh));

    if (isNew) {
      // MINT — a first generation of a fixture that carries a newRecord spec.
      if (check) {
        console.log(`  ! ${F.name} — ABSENT (would be minted) — run without --check`);
      } else {
        fs.writeFileSync(p, JSON.stringify(fresh, null, 2) + '\n');
        console.log(`  + ${F.name} — minted`);
        await rerecord(F.name, F);
      }
      minted++;
      continue;
    }

    const old = JSON.parse(fs.readFileSync(p, 'utf8'));
    const d = [];
    diff(fresh, old, '', d);
    if (!d.length) {
      console.log(`  = ${F.name} — content unchanged`);
      unchanged++;
      // An UNCHANGED OUTPUT DOES NOT MEAN AN UNCHANGED RECORD. The ledger triple is
      // {manifestHash, inputHashes, outputHash}, so a fixture whose INPUT moved while its output
      // stayed byte-identical still owes a re-record — and this branch used to `continue` straight
      // past it, leaving GATE B reading a stale inputHash and failing with `input-drift`.
      // Hit for real on 2026-07-20: flipping the MotionDex twin's Z sign AND the classifier cancels
      // exactly, so the golden held while its input changed. rerecord() no-ops when already true.
      if (check) await checkLedger(F.name);
      else await rerecord(F.name, F);
      continue;
    }
    const out = merge(fresh, old);
    if (!check) fs.writeFileSync(p, JSON.stringify(out, null, 2) + '\n');
    moved++;
    console.log(`  ${check ? '!' : '✓'} ${F.name} — ${movedCount(d.length)} field(s) moved`);
    for (const line of d.slice(0, 8)) console.log(`      ${line}`);
    if (d.length > 8) console.log(d.length > DIFF_LIMIT ? '      … and more' : `      … +${d.length - 8} more`);
    if (check) await checkLedger(F.name);
    else await rerecord(F.name, F);
  }
  console.log(
    `\n${check ? 'check' : 'regen'}: ${moved} fixture(s) moved, ${minted} minted, ${skipped} skipped` +
      (ledgerMoved ? `, ${ledgerMoved} with an input hash that is not the ledger's` : '') +
      (threw ? `, ${threw} build threw` : '') +
      (absent ? `, ${absent} NOT REACHED (input absent — this run did not cover them)` : '')
  );
  const verdict = regenExitCode({ check, moved, minted, unchanged, absent, threw, skipped, ledgerMoved });
  if (verdict.note) console.log(verdict.note);
  if (verdict.code) process.exitCode = verdict.code;
}
