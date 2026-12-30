<!--
  TRIO-OUT-OF-GIT-2026-11-28-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** IN-PROGRESS — 2026-11-29 (owner chose option C, local NAS only, board #10208; the copy tool and the hash manifest are on main; the owner's copy reads PASS, re-checked 2026-11-30, §9; the CI item is done and the resolver is on main, #8567, 2026-12-23; the demo night, the fold unit on the rig and the untrack item are done, 2026-12-30; the identity of a folder outside the checkout is recorded, 2026-12-30; the settle tripwire in the nightly copy stays open) · **Created:** 2026-11-28 · **Asked by:** owner ruling 3, relayed in board #9622

# Move the `uploads/trio` folds out of the main repository — a proposal

## 1 · The question

The fold timer commits every trio fold to `uploads/trio` in the public repository. A DSP edit changes
the stamp of every night, so the next fold rewrites every night. This brief measures that growth. It
then compares three places for the folds: a separate data repository, Git LFS, and exports that stay on
vigil and the NAS.

## 2 · Measurements (origin/main `c5b7fd45d`, 2026-11-28)

| quantity | value | how |
|---|---|---|
| tree at HEAD | 923 files, 632 MB, 185 night folders (127 stamped) | `git ls-tree -r -l origin/main uploads/trio` |
| share that is node-export JSON | 631 of 632 MB | the same listing, by suffix |
| one night | median 3.7 MB, max 7.8 MB (n = 186) | the same listing, by folder |
| history under the path | 4,330 blobs, 3,320 MB raw, 279 MB packed | `git rev-list --objects origin/main -- uploads/trio` + `cat-file` |
| share of main's packed blobs | 279 of about 870 MB, the largest single path class | the same, over all of main |
| commits that touch the path | 19, from 2026-07-11 to 2026-11-26 | `git log origin/main -- uploads/trio` |
| full re-folds (≥ 30 MB packed) | 6: 08-14, 09-01, 09-22, 10-03, 10-12, 11-26 | per-commit packed sum of the new blobs |
| cost of the last full re-fold | 625 blobs, 572 MB raw, 67 MB packed | commit `de705d815` |
| cost of the held 11-28 fold | about 74 MB packed | `fold/2026-11-28-1723`, measured 2026-11-28 |

Git stores a re-fold well. A re-fold changes numbers inside JSON files that keep their shape, so the
deltas are small: 572 MB raw packs to 67 MB.

The packed sums above count each commit's new blobs at their stored size. A delta base can sit in an
older commit, so each row is an estimate within the pack's own delta choices.

## 3 · Growth

Two things set the growth: the number of nights and the number of full re-folds.

- **Nights.** The vigil archive adds about 30 nights each month. Each night adds about 0.36 MB
  packed to every later full re-fold (67 MB over 185 folders).
- **Re-folds.** There were 6 in 15 weeks. My decision post of 2026-11-28 caps them at one for each
  release. `tools/release-due.mjs` cuts a release at 7 days or 100 commits.

| cadence | packed growth for each year, at today's night count | with 30 new nights each month |
|---|---|---|
| as measured (6 in 15 weeks) | about 1.4 GB | about 2.6 GB |
| one for each weekly release | about 3.5 GB | about 6.5 GB |

Every clone carries this growth. CI clones with `fetch-depth: 0`, and `tools/commit-shape.mjs` needs
that depth, so each CI job also downloads it. Today the main pack is 1.91 GiB.

**2026-12-23 (Plover):** #8563 changed one part of this. Some CI jobs now clone with `filter: blob:none`, so they do
not download the old file contents. The jobs that clone with `fetch-depth: 0` and no filter still do.

## 4 · Who reads `uploads/trio`

- **49 tools** under `tools/` read it by path (`git grep -l uploads/trio -- 'tools/*.mjs'`).
- **CI:** `verify:trio-cache` (`tools/trio-cache-audit.mjs`) audits every stamped night.
  The four `test:trio-*` suites read no file under it.
- **The Integrator demo** fetches two exports of a recorded night from `uploads/trio/2026-06-12/`
  (`integrator-app.js:486`). The gate "Demo-inputs" in `tests/dex-tests.js` requires a tracked path.
- **Published numbers:** six `analysis/published-numbers/tch-pooled-hat-*.json` files cite folds by
  path. A reader of the public repository reproduces them from the committed folds.

## 5 · Options

### A · A separate data repository, pinned from main

The fold timer commits to a new public repository, for example `Tepna-trio`, under the same licence.
Main keeps one small file, for example `uploads/trio.pin.json`, with the data commit and its tree hash.
A tool, for example `tools/trio-fetch.mjs`, clones the data repository at the pin with depth 1. It
writes into `uploads/trio`, and `.gitignore` then ignores that path again.

- **Growth in main:** stops. A fold changes one line in the pin file.
- **CI:** `verify:trio-cache` runs the fetch first, at depth 1. That download is one fold (632 MB before
  compression), and not the full history.
- **The demo:** it reads a made-up night that is already in main. The recorded 2026-06-12 night leaves
  with the other folds.
- **Published numbers:** they cite a data commit through the pin. That is stronger than a path, because
  a path changes meaning at each re-fold.
- **Cost:** one new repository (the owner creates it), one fetch tool, a change to the fold unit, and
  edits to 49 tools so that they read `$TRIO_DIR` or the fetched path.
- **History:** the 279 MB already in main stays. Only a history rewrite removes it, and that is
  irreversible and outward-facing. This brief does not propose it.

### B · Git LFS

- **Storage:** LFS keeps each version of a file whole, with no deltas. One full re-fold then stores
  572 MB in place of 67 MB, 8.5 times more.
- **Quota:** the owner's GitHub plan sets the LFS storage and bandwidth limits. Every CI checkout with
  LFS counts against bandwidth. This brief did not read the current limits.
- **Tools:** `git-lfs` is not on the rig (`git lfs version` fails). A host package install is the
  owner's call.
- **Fit:** LFS suits large binary files that change rarely. These folds are text that Git deltas well
  and that change at every re-fold.

### C · Exports kept on vigil and the NAS only

- **Growth in main:** stops, and no new repository exists.
- **CI:** `verify:trio-cache` has no data. It must become `NOT_RUN` in CI, or it must read a small
  committed subset.
- **Reproducibility:** a reader of the public repository loses the folds that the published numbers
  cite. The 49 tools need a NAS mount, so they run only on owner machines.
- **Policy:** `.gitignore` (lines 178–191) allows trio folds in the public repository. Option C keeps
  them out, so it narrows what the public repository shows.

### D · No move: the cadence cap alone

The cap already exists. It reduces growth to the "as measured" row of §3, or less. It changes no tool
and no CI step. It does not stop the growth from more nights.

## 6 · Recommendation

1. **Now:** keep the cadence cap (option D). It costs nothing.
2. **Next, after the owner's word:** option A. It stops the growth in main, keeps the folds public, and
   gives each published number an exact data commit. CI downloads one fold, not the history.
3. **Reject B.** It stores 8.5 times more for each re-fold, needs a host install and spends a quota.
4. **Reject C.** It removes public reproducibility, and the repository already allows public folds.

## 7 · What option A needs from the owner

> **Not chosen.** The owner chose option C on 2026-11-29 (§9). §7 and §8 stay as the record of the
> rejected option. Their boxes became plain text on 2026-12-22, so a count of open boxes skips them.

- **Not taken.** The word to proceed with option A.
- **Not taken.** A new public repository, with its name, on the owner's account.
- **Not taken.** Push access to it for the fold timer's login.
- **Not taken.** A new fold unit, installed by the owner, after the PR that changes it merges.

## 8 · Work for option A after the owner's word (one PR each)

- **Not taken.** `tools/trio-fetch.mjs` and `uploads/trio.pin.json`, with a selftest and a `tepna.verdict/1`
      object for "the fetched tree equals the pinned tree hash".
- **Not taken.** The demo night moves to a tracked path, and `integrator-app.js` and the "Demo-inputs" gate follow.
- **Not taken.** `verify:trio-cache` fetches at the pin in CI.
- **Not taken.** The 49 tools read one resolver (`tools/corpus-reads.mjs` already exists), not a literal path.
- **Not taken.** The fold unit commits to the data repository and opens a pin PR in main.
- **Not taken.** `.gitignore` ignores `uploads/trio/` again, and a PR removes the tracked folds from HEAD.

## 9 · Owner ruling 2026-11-29: option C, local NAS only

The owner chose "Local NAS only, no repo" (relayed by Kestrel, board #10208, item 1). The folds go to
the NAS. No second repository exists. A hash manifest stays in this repository. The owner runs the
copy; a bird does not.

**The copy.** `tools/trio-to-nas.mjs` copies `uploads/trio` at one commit (default `origin/main`) to
`/mnt/nas/tepna-corpus/trio-folds/<commit12>/`. It reads each file from the git object, not the working
tree, and checks the bytes against the object id. It reads every file back from the NAS and counts only
those re-reads. A snapshot is write-once: a file with a different hash is a FAIL, and the tool never
overwrites it. An empty NAS parent reads as an unmounted share: `NOT_RUN`, exit 2. The tool emits one
`tepna.verdict/1` object (gate `trio-to-nas`, `nas_sha256_mismatches lte 0`).

**The manifest.** `analysis/trio-nas-manifest.json` (`tepna.trio-nas-manifest/1`) holds the source
commit, the git tree id of `uploads/trio`, and the size, blob id and SHA-256 of each file. It holds no
wall-clock time, so `--manifest-only` and the owner's run write the same bytes at one commit. The first
copy covers 923 files and 632,202,070 bytes at `5d44b3b33123`.

**The owner's run** (on the rig, from the primary checkout):

```sh
git -C ~/Tepna fetch origin main
node ~/Tepna/tools/trio-to-nas.mjs            # copy, re-read, write the manifest
node ~/Tepna/tools/trio-to-nas.mjs --verify   # optional: re-hash the snapshot later
```

Exit 0 is PASS. If the fold timer moved `origin/main` past the manifest's commit, the run writes a new
manifest. A bird then lands that diff in a PR.

**What C costs (from §5).** A reader of the public repository can check a fold's identity against the
manifest, but cannot read the fold. The 49 tools need the NAS mount. `verify:trio-cache` has no data in
CI.

### Work under option C (one PR each)

- [x] `tools/trio-to-nas.mjs`, its selftest and its verdict registration, plus
      `analysis/trio-nas-manifest.json` at `5d44b3b33123` (this PR).
- [x] The owner runs the copy, and the verdict reads PASS.
      **DONE 2026-11-30.** The owner ran `tools/trio-to-nas.mjs --commit 5d44b3b33123` on the rig at
      02:29Z (Kestrel, board #10291): PASS, 923 of 923 re-read files match, 366 written, 557 already
      present from an earlier run that stopped. The repo manifest did not change. **Re-checked 03:43Z
      (Crane, rig)** with `--verify`: PASS, 923 of 923 match, 0 mismatches, 0 absent, at
      `/mnt/nas/tepna-corpus/trio-folds/5d44b3b33123`.
- [x] `verify:trio-cache` reads `NOT_RUN` in CI with a named reason, or reads a small committed subset.
      **DONE, checked 2026-12-22 (Heron).** The tool already does the first one. Over a folder with no
      fold it prints `NOT_RUN` with exit 0, and its reason names the folder.
      **CHANGED 2026-12-30 (Heron).** Since #9256 the tool exits 2 over such a folder, because it could not
      look. CI now runs its self-test. The audit of the real folds runs in `tools/trio-to-nas.mjs --folder`,
      after each nightly fold, and a bad stamp gives exit 1.
- [x] The Integrator demo reads no trio fold, and the "Demo-inputs" gate holds that.
      **DONE 2026-12-30 (Heron).** This brief called the two files of 2026-06-12 synthetic. They are the
      folds of a recorded night, so they do not move. The demo now reads the committed ECG and SpO2 pair
      of one made-up night. The gate refuses a demo input that is not a made-up file.
- [x] The study tools read one resolver that can point at the NAS snapshot.
      **DONE 2026-12-22 (Heron).** The resolver is `tools/trio-dir.mjs`, because `tools/corpus-reads.mjs`
      is a scan of the tools and gives no path. `TEPNA_TRIO_DIR` names the snapshot folder. Without it,
      `uploads/trio` stays the source. The 20 tools that had this folder as their default now ask it.

      The other tools of §4 have no such default: a person gives them the folder with a flag, or they
      only name it in a text. Four tools keep the tracked folder on purpose: `trio-cache-audit`,
      `fold-generation` and `trio-eligible-nights` judge the copy in git, and `trio-batch` writes it.
      The two items below change those four.
- [x] `tools/systemd/tepna-trio-fold.service` writes the fold to the NAS, not to a commit.
      **DONE 2026-12-30 (Heron).** Built 2026-12-22, installed on the rig 2026-12-30. The unit folds into `FOLD_OUT`, a folder outside each
      checkout. `tools/trio-to-nas.mjs --folder` then copies that folder to a write-once snapshot
      `fold-<digest>` and moves `LATEST.json`. Unchanged files become hard links. The pointer does not move
      when the folder holds fewer nights than the last snapshot.

      Before the install, `fold.env` on the rig needs `FOLD_OUT`, and the old folds go there first. The
      header of the unit gives the commands. The first run of the timer went on
      2026-12-30 and ended with exit 0. It folded 149 of 149 planned nights with one code digest. The copy
      read back 1,332 of 1,332 files of 182 nights, lost no night, and moved `LATEST.json`.
- [x] `.gitignore` ignores `uploads/trio/` again, and a PR removes the tracked folds from HEAD.
      History keeps the old blobs; a history rewrite is a separate owner decision.
      **DONE 2026-12-30 (Heron).** The PR went out after the good run of the item above.
      `analysis/trio-nas-manifest.json` now holds the text of each night stamp beside the digests.
      `tools/trio-fold-index.mjs` reads it, and `fold-generation`, `trio-eligible-nights` and the
      table gate use it when git lists no fold. Each published identity gives the same digest.

      `verify:edge-settle` read the tracked folds, so CI now runs its self-test. The tripwire of the
      settle floors needs a run over the fold folder, and no timer does that yet.
- [x] A study over a folder outside the checkout records the identity of that folder. A command writes
      the index from a snapshot folder, because no later fold has a commit.
      **DONE 2026-12-30 (Heron).** `corpusRecord` and `eraOfNights` in `tools/fold-generation.mjs` read the
      bytes of the folder that the study read. The digest equals the one from git for equal folds.
      `tools/trio-to-nas.mjs --folder <dir> --manifest-only` writes the index.
- [ ] The nightly copy runs the tripwire of the settle floors (`tools/edge-settle.mjs`). This waits for a
      decision on the ECG floors (board #32220).
