<!--
  CORPUS-LOCATIONS.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** REFERENCE (living) · **last-verified:** 2026-12-25 · **Serves:**
`FIXTURE-CORPUS-REACHABILITY-2026-08-09-BRIEF.md` §3

# Where the raw recordings actually are

The suite's real data is **gitignored** — personal overnight recordings, never committed. So "the
corpus" is not a property of the repository, it is a property of the machine **and of the network** —
four local locations plus **two NAS boxes** (added 2026-09-20; the count read "four places" until
then, while the Synology already held a 189 GB cohort five tools consume). The **CPAP corpus is a
subdirectory of row 3** (`Ecg nightly/CPAP`) rather than a fifth location — see below, including how a
wrong search term produced a false "it isn't here". None of them is discoverable from a checkout,
which is why this file exists.

> **The one fact that costs the most time:** a fresh `git worktree` off `origin/main` contains the
> **tracked** part of `uploads/` and none of the recordings. `CLAUDE.md` §👥.1 mandates that worktree
> for any DSP change and §🔏 mandates a `verify-fixtures` re-run for that same change, so the failure
> lands on exactly the workflow the project tells you to use. It presents as *"the corpus is absent"*,
> which reads like a fact about the machine while being a fact about the **checkout**.
>
> `tools/verify-fixtures.mjs` and the `tools/regen-*-goldens.mjs` family now resolve this themselves
> (`corpusSearch` in `tools/regen-goldens-core.mjs`: `$DEX_UPLOADS` → the **primary checkout**'s
> `uploads/` → this checkout's), and print the search when they refuse. You should not need
> `DEX_UPLOADS` by hand for the primary-checkout case.
>
> **`DEX_UPLOADS` does not keep `tests/run-tests.mjs` off the network.** An input that is absent there
> comes from the next folder, and the links of the primary checkout lead to the TrueNAS. For a run that
> stays in one folder, use a worktree, leave `DEX_UPLOADS` unset and add `--first-folder-only`. The run
> then reads the committed inputs of that worktree. It prints how many inputs were absent, and it is not
> the full gate. An empty `DEX_UPLOADS` hides the committed inputs too, so some checks fail.

## 🟢 CONSOLIDATED 2026-08-28 — `/srv/data/tepna-corpus/` is THE canonical corpus (owner-ordered)

> **Since 2026-10-21 the canonical root is on the TrueNAS, not on a local disk.**
> `/srv/data/tepna-corpus` is a symlink to `/mnt/nas/tepna-corpus` (NFSv4.2, `soft` mount). Every
> path below still resolves, but a read goes over the network, and a NAS outage makes the corpus
> absent. The "second disk" in the paragraph below describes 2026-08-28 to 2026-10-21.
> Compare the corpus with the vigil archive by path and size with
> `node tools/corpus-archive-parity.mjs`. On 2026-11-26 it found 30 corpus stream files shorter
> than their archive twins, on 5 nights (board #9165).

> **Byte baseline (2026-09-21).** After the NAS migration and the first `corpus-tier` run, a second
> instrument hashed every local regular file against its NAS twin and produced a SHA-256 manifest of
> every NAS file: `/srv/data/tepna-corpus/.manifests/nas-sha256-2026-09-21.txt` (60,383 lines, SHA-256
> `a274d619…ef2671`) and `local-vs-nas-2026-09-21.tsv` (14,091 lines). Numbers and limits in
> [`audits/CORPUS-BYTE-AUDIT-2026-09-21.md`](../audits/CORPUS-BYTE-AUDIT-2026-09-21.md). The `.manifests/`
> directory is undated by both of the tool's rules and is never tiered.


We merged every local tree into **one corpus root on the second disk**, each source verified
contained before deletion, and every old path replaced by a **symlink** so existing tools and
habits keep working unchanged:

| canonical subtree | contents |
|---|---|
| `/srv/data/tepna-corpus/uploads/` | the merged uploads superset — `captures/` (27 phone/box nights), `vigil-captures/`, `Ecg nightly/` (incl. `CPAP/`, 192+ nights), `trio/`, `synthetic/`, loose EDFs |
| `/srv/data/tepna-corpus/smoketest-captures/` | the capture-host tree, 42 nights at the consolidation and more since (was `/srv/data/tepna-smoketest-captures`) |
| `/srv/data/tepna-corpus/workshop-imports/` | data rescued from the `~/tepna-smoketest` workshop (`cpap-card/`, `ecg-corpus-nights/`, dex exports) |

**The trio folds have their own variable.** `TEPNA_TRIO_DIR` names a folder that holds the night folders
of the folds, such as one snapshot of `tools/trio-to-nas.mjs`. It must be an absolute path. The study
tools ask `tools/trio-dir.mjs` for it. A tool that has a folder argument (`--dir`, `--trio` or `--root`)
reads that argument first, and five of the 20 tools have none. Without the variable the tools read
`uploads/trio` of the checkout. Git tracks no fold. `analysis/trio-nas-manifest.json` lists the path, the
digests and the stamp of each one, and `tools/trio-fold-index.mjs` reads it.

**Symlinks left at the old places** (all resolve into the corpus): the primary checkout's
`uploads/<untracked paths>` (391 paths — the ~136 git-**tracked** files remain real files, so git
sees no change), `/srv/data/Tepna/uploads`, `/srv/data/tepna-smoketest-captures`,
`~/tepna-fold/captures/2026-07-27`, `~/tepna/captures/2026-07-19`, `~/Downloads/tepna-night-20260726`,
and the workshop's `night-2026-07-26/*`. `corpusSearch` and `DEX_UPLOADS` need no change — the
primary checkout's `uploads/` still satisfies them, through the links.

**vigil feeds it daily:** `tepna-archive-pull.timer` (13:30, after the box's 13:00 SD harvest)
pulls `vigil:/srv/tepna/captures/` → `$TEPNA_ARCHIVE_DEST`. The owner's drop-in
`tepna-archive-pull.service.d/synology.conf` (2026-10-18) sets that to
`/mnt/synology/tepna-backup/vigil-archive/captures`, because the script's default destination
(`capture-host/deploy/archive-pull.sh:58`, the checkout's own `uploads/vigil-archive/captures/`)
filled the rig disk from 2026-10-07. Eleven runs in a row then exited 11 on `No space left on
device (28)`, which is why the old target's newest night reads 2026-10-07 — eleven days before the
drop-in.

A file that changed on the box replaces the archive copy. The pull keeps the old copy in
`<destination>-replaced/<run>/`, and its log names the file with both sizes. A file that only grew gets no
old copy, because the new file holds each old byte.

🟢 **`uploads/vigil-archive` → `/mnt/nas/vigil-archive` since 2026-11-01 (Heron, §7 decision).**
Three copies of the box archive exist. The old target froze eleven days before that drop-in, so the
redirect kept it frozen rather than causing it. Measured 2026-11-01 on rig:

| copy | nights | apparent | newest | writer |
|---|---|---|---|---|
| `/mnt/nas/vigil-archive/captures` — **canonical for a rig reader** | 100 | 92 G | 2026-11-01 | the box writes it, by rsync over SSH to this very export (below) |
| `/mnt/synology/tepna-backup/vigil-archive/captures` | 98 | 91 G | 2026-10-30 | the pull targets it and cannot write it (below); its nights appeared at 04:44–13:11 on 2026-10-30 and at 14:01 on 2026-10-31, as uid 1027, when no logged run ran |
| `/mnt/nas/tepna-corpus/uploads/vigil-archive/captures` — the link's old target, frozen | 75 | 68 G | 2026-10-07 | none since 2026-10-07, when the disk behind it filled |

So a rig reader of `uploads/` saw 25 fewer nights, and the newest night it could reach was 25 days
old. The two NAS paths sit on different mounts (device 137 and 136), so the frozen tree is a separate
dataset rather than a view of the live one. Both are NFSv4.2 exports of ONE TrueNAS pool
(`/mnt/Storage10TB` on the NAS host), so the pair buys no second disk — 92 G and 68 G share one pool. I deleted nothing on the NAS — a deletion there is the owner's
call, sent as a script.

🟢 **The box writes the canonical copy itself.** `tepna-capture.service` pushes each settled night
to the NAS by rsync over SSH. It needs no mount for that. The live vigil config reads
`archive.enabled: true`, `protocol: rsync`, the NAS host and
`share: /mnt/Storage10TB/vigil-archive/captures`, which is the export rig mounts at
`/mnt/nas/vigil-archive`. Its journal carries 79 `archive: pushed … (copied and verified
byte-for-byte)` lines over three days, from `capture-host/capture.py:10213`.

⚠️ `capture-host/deploy/archive-pull.sh`'s header still says this machinery stays off, because
`archive.dest` would land on the same disk. That claim is stale. It also costs a reader the writer:
measure the box for a MOUNT and you find none, because the box pushes over the network. I made that
error first, and residue row `2026-11-01-the-pull-script-header-denies-the-box-archive-push` holds
the script side of it.

⚠️ **The 2026-10-31 17:50 EDT pull exited 23 on DESTINATION permissions, never on the source.** All
59 path-bearing error lines name paths under `/mnt/synology`, and none names the source: 47 `mkstemp`
refusals, 7 `failed to set times`, 3 `recv_generator: mkdir`, 2 `failed to open`. The destination
tree carries uid 1027 and gid 100, with 755 directories and 644 files, and the pull runs as uid 1000
over NFSv3 `sec=sys`. So it holds no write bit anywhere in that tree.

It cannot replace a file: 33 of the 35 night-directory errors name one per-night marker,
`.archived`. It cannot add a night either —
`mkdir "…/2026-10-31" failed: Permission denied`. **34 night directories appear in the errors, so the
failure reaches the whole tree rather than one subtree.** The remedy needs no chown. uid 1000 already
sits in gid 100, so `g+w` on the tree and `g+s` on its directories admit the pull and leave the uid
1027 writer intact. Only the owner runs it, from a script this fleet sends.

⚠️ **The pull fails far more often than its last run suggests.** Over 67 logged runs it exited 0 just
32 times: 16 runs timed out at code 30 on a Tailscale SSH re-auth prompt, 16 exited 11 on the full
rig disk, 2 exited 255, and 1 exited 23. The timer skipped 2026-10-30 altogether, and the 10-31 run
fired at 17:50 as a catch-up rather than at 13:30. Read the run census, never the last line.

**Backups:** the sdb NTFS disk (`/run/media/michal/data/tepna-archive/` — checksum-verified
contained, plus a full `corpus/` mirror refreshed from the canonical root) and the Windows volume
`<647A>` (`Ecg nightly` + `Tepna/uploads`, presence+size-verified contained 2026-08-28, left
untouched as a cold copy — it is a Windows system disk and gets no symlink surgery).

Verification levels, stated per source: home `uploads/` and all small trees — **checksum** (zero
diffs before deletion); sdb archive — **checksum** clean (2 unique `.trio-stamp` files imported);
`<647A>` — **presence+size** only. The historical sections below are kept: every lesson in them
still applies, and several paths they name are now symlinks into the corpus.

## 🔴 TWO NAS BOXES EXIST AND THIS FILE DID NOT NAME EITHER (added 2026-09-20)

The section above was the whole backup story until today, and **both of its entries are degraded**:
the sdb NTFS disk is the volume §"THE `data` VOLUME (sdb1) IS FAILING" says must not be remounted,
and `<647A>` is a cold Windows volume verified by presence+size only. Meanwhile two network stores
were carrying real data and appeared nowhere in the file whose stated purpose is that the corpus
*"lives in four places … none of them is discoverable from a checkout, which is why this file
exists."*

| store | address | mount | holds | measured |
|---|---|---|---|---|
| **Synology** | `192.168.0.35:/volume1/MEDIA` | `/mnt/synology` (NFSv3, fstab) | **`nsrr-shhs1/` — 189 GB** | 11 TB vol, 7.1 TB free |
| **TrueNAS** | the TrueNAS host, `/mnt/Storage10TB/{tepna-corpus,vigil-archive,nsrr}` | `/mnt/nas/<dataset>` (NFSv4.2, fstab) | **the canonical corpus since 2026-10-21** (a full copy before that, verified 2026-09-20) — 60,380 files, path+size parity both directions, 0 missing | **7.5 TB free** |

⚠️ **`nsrr-shhs1` is not incidental media — it is a consumed corpus.** Five tools read it
(`tools/nsrr-score-pool.mjs`, `nsrr-stage-validate.mjs`, `nsrr-effort-typing.mjs`,
`nsrr-oxydex-odi.mjs`) plus `docs/ODI-BIAS-ANALYSIS-README.md`, and the ODI-4 paper's replication on
5136 real PSG rests on it. A 189 GB cohort behind a published number sat outside the corpus map.

**A FOURTH CONSUMED TIER LANDED ON THE TrueNAS 2026-09-26 — `/mnt/nas/nsrr/open-datasets/` (84 GB).**
Five public sleep datasets under attribution-only / public-domain licences (ODC-By 1.0, CC BY 4.0),
fetched by the rig-side scripts named in its `README.md`, which also carries every required citation
and a third-party model's note (its published *source list* prompted the shortlist; nothing from that model is
present or may be used with this data). Unlike `nsrr-shhs1/` there is **no data-use gate**: derived
results may go public with attribution. Read `.fetch.done` before trusting a set — it is the
per-dataset verification verdict, and on 2026-09-27 two of five had NOT passed:

| dir | what it is | size | verified |
|---|---|---|---|
| `challenge-2018/` | PhysioNet/CinC 2018 training half — 994 clinical PSG nights, EEG/EOG/EMG, ECG, SaO₂ at 200 Hz, AASM stages + arousals | 73 GB | **no** — 1 of 3,981 files failed its checksum (`tr07-0231-arousal.mat`) |
| `bidsleep-dataset/` | BIDSleep — 253 nights / 47 adults, Apple Watch instantaneous HR + 3-axis ACC, Dreem EEG stages | 5.4 GB | **no** — verification did not complete (empty `verify.out`, no `.verified`) |
| `aauwss/` | Aalborg Wearable Sleep Study — 13 subjects, Empatica E4 PPG 64 Hz + ACC + EDA + temp, PSG with ECG 200 Hz, AASM stages | 6.0 GB | yes |
| `respiratory-oximetry-apnoea/` | SpO₂ + pleth waveforms around controlled breath-holds (Hill 2026) | 48 MB | yes |
| `hugcdn2014-oxi/` | HRV + SpO₂ from apnoea patients (HuGCDN2014-OXI) | 88 MB | yes |

Why it matters here: two of the five are **wearable-domain** (wrist HR + ACC; 64 Hz wrist PPG + ACC
beside PSG ECG), the gap SHHS structurally cannot fill (`SHHS-EXTERNAL-VALIDATION` §1). They validate
PPG-derived beats and HRV, motion and sleep-wake logic, and the PPG-vs-ECG timing family on other
people's bodies — not our devices' BLE timing, which still needs these sensors worn by more people.
The owner's NSRR ruling carries over: aggregate derived values only, never corpus bytes in the repo.

**THE RESTRICTED COHORTS ARE ON THE TrueNAS TOO (from 2026-10-19) — `/mnt/nas/nsrr/<cohort>/`.**
A second data-use agreement (approved 2026-10-19) covers four more sleep cohorts. This file named
none of them. Measured 2026-12-12 on rig, by folder listing and `df` only:

| path | holds | rule |
|---|---|---|
| `/mnt/nas/nsrr/mesa/`, `cfs/`, `mros/`, `stages/` | the four cohorts of the second agreement: signal files, annotation files and the cohort tables | data-use gate. `cfs/` is non-commercial: no value derived from it ships |
| `/mnt/nas/nsrr/shhs/` | the second-visit files of the first cohort, with their id list | data-use gate |
| `/mnt/synology/nsrr-shhs1/shhs/polysomnography/edfs/shhs1/` | the first-visit signal files, 5,136 files. A second complete copy is in `/mnt/nas/nsrr/nsrr-shhs1/`: the same 5,136 names and sizes, 201.9 GB, compared 2026-12-25 with no hash check. The lab cache holds derived sidecars, not the signals | data-use gate |
| `/mnt/nas/nsrr/open-datasets/` | 68 dataset folders on 2026-12-25. Its `README.md` gives the licence and the source for each of them (31 rows were added on 2026-12-25). Read the row of a set, and the exceptions paragraph above the table, before you use the set | attribution only for most sets. `dreamt/` needs a signed data use agreement. `dcsm/` and `isruc/` have no open licence on record and stay internal. More exceptions are in the section "The study sets that moved from the rig" |

The export `/mnt/nas/nsrr` read 11 T, 4.8 T used and 5.7 T free on 2026-12-12. Sizes stated when the
agreement was approved, not measured again: 413 GB, 161 GB, 1,297 GB and 857 GB for the four cohorts.
The rule for every gated row is the owner's: aggregate derived values only, never the bytes and never
a record name in the repo. Some of these cohorts are held back as blind test sets for the staging
work, so a session reads their label folders only when its brief says it may.

### The study sets that moved from the rig (2026-12-25)

The owner ordered on 2026-12-25 that all corpora live on the NAS. A download for a study goes at once
into a new folder below `/mnt/nas/nsrr/open-datasets/`, and never onto a local disk. Kestrel alone
moves a set (board #25660). The steps are: copy, compare the hash lists, check for open files, and put
a link at the old path. **Each old path below `/srv/data` still works, because a link stands there.**
A stamped plan or a tool thus keeps its path.

The first cell of each row is a folder name and not a full path, on purpose: `tools/corpus-scope.mjs`
reads a row that opens with a full path as a corpus root and walks it.

| folder, the same name in both places | what it is | licence | link in place |
|---|---|---|---|
| `tenhz-af/` | code and model of an AF detector, no recordings | MIT | 2026-12-25 |
| `prist-dreams-2026-12-23/` | DREAMS Sleep Spindles, as downloaded. A stamped plan names this path | CC BY-NC-ND 3.0 | 2026-12-25 |
| `prist-dreams-set-2026-12-23/` | the same set, unpacked | CC BY-NC-ND 3.0 | 2026-12-25 |
| `prefsleep8-set-2026-12-25/` | prefSLEEP-8 v1.3, the archive | CC BY 4.0 | 2026-12-25 |
| `prefsleep8-unpacked-2026-12-25/` | the EDF files and the spindle marks of it | CC BY 4.0 | 2026-12-25 |
| `starnout-fantasia-1.0.0/` | Fantasia Database: ECG and respiration of 40 healthy subjects at rest | ODC-By 1.0 | 2026-12-25 |
| `starnout-autonomic-aging-1.0.0/` | Autonomic Aging: ECG and blood pressure of healthy volunteers at rest | ODbL 1.0 | 2026-12-25 |
| `swift-bidmc-1.0.0/` | BIDMC PPG and Respiration, the zip | ODC-By 1.0 | 2026-12-25 |
| `finch-af/` | a second copy of `afdb/`, and one study result of ours | ODC-By 1.0 | 2026-12-25 |
| `cinc2017-mgp/` | CinC Challenge 2017, training half: 8,528 short ECG records and the labels | ODC-By 1.0 | 2026-12-25 |
| `sladit-bigideas/` | BIG IDEAs 1.1.3: 16 glucose files and the table of subjects only | ODC-By 1.0 | 2026-12-25 |

Three sets went directly to the NAS and have no old path on the rig: `nsr2db/`, `chf2db/` (both
ODC-By 1.0) and `rr-interval-healthy-subjects/` (CC BY 4.0). Sources, checksums and what each row
could not check are in the `README.md` of that folder.

⚠️ **Some folders are not attribution-only.** DREAMS (two folders) permits no commercial use and no
derivatives. Autonomic Aging asks for the same licence on a derived database. Icentia11k (`icentia11k/`
and its index folder) is CC BY-NC-SA 4.0: no commercial use, and the same licence on derived work. Read
the licence file before a result goes public.

⚠️ **The rig SHHS folder is a subset, and it keeps its own folder on the NAS.** `/srv/data/shhs` holds 99
signal files beside 5,136 annotation files, and it links to `/mnt/nas/nsrr/shhs-rig-local-subset`
(since 2026-12-25). Do not point the old path at the full copy. Five tools use it as the default path.
`tools/nsrr-oxydex-odi.mjs` pairs signals with annotations, so its default population would change from
99 records to 5,136. All 99 files have the name and the size of their twin in the full copy.

**Other rig folders that moved in the same work** (each old path is a link, checked 2026-12-25):

- `icentia11k` → `open-datasets/icentia11k-rig-fetch-2026-12-22`. The name on the NAS is different.
  ⚠️ This folder holds the index files only (6 files). The signals are in `open-datasets/icentia11k`.
- `tepna-stage-respacc-mg`, `verity-check` and `refold-hrn-2026-09-22` →
  `/mnt/nas/tepna-corpus/workshop-imports/rig-local-2026-12-25/`. These are our own recordings and folds,
  not public sets. Three files in `analysis/published-numbers/` name the first one by its old path.
- The capture mirror `/srv/scratch/tepna-smoketest/captures` is a link to
  `/mnt/nas/tepna-corpus/smoketest-captures` since 2026-12-25.
  The NAS tree had no new file after 2026-11-20 and lacked files from 2026-11-09 on, until this copy. A NAS file with other content went to
  `_archive/smoketest-captures-replaced-2026-12-25/` first.

⚠️ **`find` finds nothing at an old path**, because it does not follow a link at its start point. Use
`find -L` or a trailing slash. The section on the four locations has the measurement.

⚠️ **`find -newer` does not find what `rsync -a` wrote.** On 2026-10-18 the archive pull filled
`/srv/data`, and a search by modification time found no new file, because `rsync -a` keeps the source
times. `find -newerct` (inode change time) found the writer at once. Use it when a disk fills and
nothing looks new.

**TrueNAS exports are rig-only** (`hosts: [192.168.0.57]`), rw, `mapall_user/group = truenas_admin`
so NFS writes and vigil's ssh pushes share one owner. NFS was enabled 2026-09-20 on the owner's
instruction; before that the host answered ping and SMB but **111 and 2049 were closed**, which is
why an earlier probe concluded "no NAS" — a service-level negative that reads like a host-level one.
⚠️ `truenas.local` does **not** resolve (no mDNS); the host is `192.168.0.142` on the LAN and also
`truenas` → `100.83.91.77` on the tailnet. Probing the wrong name returns a clean, wrong negative.

**The NAS copy was verified 2026-09-20 by path AND size, both directions, over 60,380 files** — 0 on
the source absent from the NAS; 2 extras on the NAS (a 0-byte probe and a parked 93 MB git bundle).
Method: `find -printf '%P\t%s'` on both roots, `comm` on the sorted pairs. **Not** by `df` — zstd
makes `df` read ~40 % low and produced a "27 % done" progress report when the copy was ~80 % done.
Apparent size is **173.8 GB**, not the 162 GB `du` reports in blocks. ⚠️ **This is a BACKUP, not the
primary.** Every tool still resolves to `/srv/data/tepna-corpus/` through the 391 symlinks; repointing
to NFS is an architecture decision (latency on a 60k-file tree), and until it is made, deleting the
local copy would break every reader. `/srv/data` sits at 96 %, ~8 days of headroom at 0.6 GB/12 h. — **Superseded 2026-10-21:**
`/srv/data/tepna-corpus` is itself a symlink to `/mnt/nas/tepna-corpus`, so the canonical root IS
the NFS copy and no local corpus remains on `/srv/data`, which read 83 % with 40 G free on
2026-11-01. The latency question the paragraph above defers therefore has a
practical answer; the numbers in it describe the pre-2026-10-21 arrangement.

**Capacity is no longer the constraint; the local disk is.** The corpus grew **22.5 GB in the last
30 days** (`find -mtime -30`), so 7.5 TB is ~27 years before zstd (3.75× on this data), while
`/srv/data` runs at **95 %**. Read free space with `logicalused`, never `df` — compression makes
`df` understate what a dataset actually holds.

### ⚠️ `find -type f` DOES NOT SEE THE SYMLINKS, and that nearly cost two ECG nights

The consolidation above left **391 symlinks** at the primary checkout's untracked `uploads/` paths.
`find -type f` skips symlinks silently, so a comparison run that way measures the ~535 **tracked**
files and reports on all of them. Measured 2026-09-20 while deciding whether a 13 GB superseded tree
was safe to delete: that method reported **691 MB of recordings unique to the doomed tree, including
two H10 raw-ECG nights**. Re-run against the canonical root — 33,074 files — **0 were absent**, and
both "unique" nights were *more* complete in the corpus (30 and 29 files) than in the tree being
protected. Real arithmetic, wrong population.

**So: compare against `/srv/data/tepna-corpus/`, not against a checkout, and use `-type f -o -type
l` or resolve through the links.** The same family is already recorded in
`DEEP-AUDIT-VI-FOLLOWUPS`: *"The two read DIFFERENT corpus roots."*

⚠️ **And duplication of CONTENT says nothing about working-tree STATE.** The same tree, proven
byte-for-byte duplicated, still held a `.git` with **187 uncommitted modifications** that no bundle
covered. Snapshot any tree carrying a `.git` before deleting it, however well duplicated its files
are (`git bundle create … --all` after a temp-index `commit-tree`, per `CLAUDE.md` §👥.2).

## The four locations

Counts re-measured **2026-08-15** and they grow with every capture night — read them as scale, not as
a checksum.

| path | files | what it is | what it is for |
|---|---|---|---|
| `<primary checkout>/uploads` | 777 (**435 gitignored**, 136 tracked) | fixture inputs + committed goldens | the only one that satisfies `verify-fixtures` / the regen family — this is what `DEX_UPLOADS` wants |
| `~/tepna-smoketest/captures` | 11,646 | capture-host output, per-night tri-device | folding nights through the Integrator; `tools/trio-batch.mjs` reads this shape |
| `/run/media/…/Ecg nightly` | 1,980 | Polar Sensor Logger corpus (~19 GB) | the vendor-decode reference — validating our PMD decoders against PSL's own output |
| `vigil:/srv/tepna/captures` | 6,827 across 28 nights | the capture box, **freshest data** | anything needing recent nights; reachable over `ssh vigil` |

⚠️ **Row 2 is a SYMLINK, and `find` silently reports nothing through it.**
`~/tepna-smoketest/captures` → `/srv/data/tepna-smoketest-captures`. `find` does not follow
symlinked *start points* by default (`-P`), so it treats the path as a plain file, matches nothing, and
**exits 0 with no error**. Measured 2026-08-27:

```sh
find  ~/tepna-smoketest/captures  -name '*_ECG.txt' | wc -l   # → 0     ← false "no data"
find -L ~/tepna-smoketest/captures -name '*_ECG.txt' | wc -l  # → 505
find  ~/tepna-smoketest/captures/ -name '*_ECG.txt' | wc -l   # → 505   (trailing slash)
ls    ~/tepna-smoketest/captures/*/*_ECG.txt      | wc -l     # → 505   (glob follows)
```

**Use `find -L`, or a trailing slash, or a glob.** The tell that it is the instrument and not the
corpus: a child directory searches fine while its parent returns zero — and `ls` disagrees with `find`
on the same tree. This is the same class as the space above (a silent empty result standing in for an
error, `CLAUDE.md` §👥.4b), and it cost real time before it was spotted: it presents as *"the box
captures aren't on this machine"*, which is a statement about the corpus while being a statement about
`find`.

⚠️ **Do not diagnose it with stderr suppressed.** `2>/dev/null` also hides an absent binary, so a
`… | wc -l` of 0 can mean "no matches", "not a directory", or "command not found" — three different
facts wearing one number. Drop the redirect first.

⚠️ **`Ecg nightly` contains a space.** Quote it. An unquoted path silently becomes two arguments and
the tool reports an empty corpus rather than an error — a false "no data" of the kind
`CLAUDE.md` §👥.4b is about.

⚠️ **`uploads/` holds two different kinds of file** and conflating them is worse than the problem this
file solves: 435 gitignored raw recordings (what `DEX_UPLOADS` redirects) and 136 git-**tracked**
committed artifacts, including every `*_equiv.node-export.json` a regen *writes*. Raw inputs resolve
through `corpusSearch`; **fixture outputs are always written to the `uploads/` of the checkout you are
running in.** Routing the write side through `DEX_UPLOADS` would make a worktree regen rewrite a
tracked file in another checkout, invisibly. See `tools/regen-goldens-core.mjs` §CORPUS ≠ FIXTURES.

## The CPAP corpus — a subdirectory of row 3, and it was there the whole time

Added 2026-08-17 while re-measuring `OXYDEX-PB-DETECTOR` §3.3's κ. Three shipped tools need a CPAP
export set:

| tool | needs |
|---|---|
| `tools/cpap-corpus.mjs` | `--root <dir>` — a ResMed tree, `<root>/YYYYMMDD/YYYYMMDD_HHMMSS_{BRP,PLD,SA2,EVE,CSL}.edf`; builds the export set |
| `tools/pb-agreement.mjs` | `--cpap <cpap-exports.json>` from the above |
| `tools/pb-fusion-blast.mjs` | the same |

| path | nights | files | what it is |
|---|---|---|---|
| **`<647A>/Ecg nightly/CPAP`** | **192** (2026-01-11 → 07-21) | 1194 | the ResMed corpus, already in card layout — point `--root` straight at it |
| `/run/media/michal/data/Ecg-nightly-archive/CPAP` | 192 | 1194 | a **byte-identical mirror** (0 name or size differences) on the second volume — ⚠️ **as measured 2026-08-17, BEFORE the volume failed; see the box below** |

> 🔴 **THE `data` VOLUME (sdb1) IS FAILING — DO NOT REMOUNT IT, AND DO NOT MEASURE AGAINST ITS MIRROR (2026-09-01).**
> It threw Buffer I/O errors **with lost async page writes**, stopped, re-attached, and now sits unmounted
> (kernel log 2026-09-01 10:21). Two separate facts, and they are about two DIFFERENT subtrees — do not
> merge them:
>
> - **The `Ecg-nightly-archive` ECG portion is INCOMPLETE**: June 10–27 only, **15 of 31 scorable nights**.
>   It is not a stale copy of a complete set, it is a partial one, and it **already flattered two candidates
>   above their pre-stated bar** in the PPG-FOOT residual campaign before a canonical re-run on the primary
>   corpus caught it (`PPG-FOOT-PLACEMENT-FOLLOWUPS-2026-09-01-BRIEF.md` §4). A subset measured as though it
>   were the whole is exactly the shape no gate here can see.
> - **The `CPAP` subtree row above** was verified byte-identical on 2026-08-17, which is *before* the I/O
>   errors. That verdict is not evidence about the volume today and must not be re-quoted as current.
>
> **Ruling 2026-09-06** (owner expressed no preference; taken at session level, deliberately reversible):
> the mirror is **kept, not deleted** — if the disk proves unrecoverable those 15 nights may be the only
> copy, and deletion is the one choice that cannot be undone. What mattered was the misreading hazard, and
> a coverage statement removes that without destroying bytes. Whether the disk itself is trustworthy, and
> whether the partial mirror should eventually go, remain owner/hardware calls.

> 🔴 **AN EARLIER VERSION OF THIS SECTION SAID THE CPAP CORPUS WAS ON THE *OTHER* VOLUME. IT WAS NOT —
> and the misdiagnosis is more useful than the fact.** The sequence, 2026-08-17:
>
> 1. I searched `<647A>` for `DATALOG` and `STR.edf`, got nothing, and wrote *"the corpus is not on
>    this machine."* **Neither marker exists in this layout** — the nights are date-named folders
>    directly, and there is no `STR.edf` anywhere in it. I searched for the wrong thing.
> 2. **That `find` also TIMED OUT at 120 s and was backgrounded; its output file was empty.** I read an
>    empty file from an *incomplete* search as a negative result. This is `CLAUDE.md` §👥.4b exactly: a
>    query that never finished, reported as an answer.
> 3. On being told the corpus existed, I found the `/data` mirror and concluded *"it was on the volume
>    I never searched"* — a tidy story that explained the symptom and was still wrong. It is on **both**.
>
> Two mounted volumes do exist (`ls -d /run/media/michal/*/`) and that is worth knowing. But the volume
> was never the problem: **`<647A>/Ecg nightly/CPAP` was inside a path this file already listed.**
> A wrong search term plus an unfinished search produced a false absence, and the first explanation
> that fitted the evidence was accepted without re-testing it against the volume I had already walked.

⚠️ `uploads/` also holds **3** flat CPAP nights (2026-06-12, -13, -16) as loose `*_CSL/EVE/BRP/PLD/SA2.edf`.
They are fixture inputs, **not** a corpus — do not point `--root` at `uploads/`.

⚠️ **And the wrong-layout failure is silent.** `cpap-corpus.mjs --root` pointed at a directory holding
the right files in the wrong shape does not error: it prints
`nights: 0 | therapy hours: – (0 of 0 night(s) carry it) | ganglior events: 0` and **writes a valid,
empty exports file**. It exits 2, because no night computed (`exitCodeFor`), but a caller that reads
only the `--out` file never sees the exit code. Downstream that reads as *"the comparison ran and found no agreement"* — a different and much
worse claim than *"the corpus was absent"*. Check the night count, never the exit code
(`CLAUDE.md` §👥.4b).

## Regenerating a fixture may be an `ssh` job

`verify-fixtures` only *re-runs* the app on committed-and-gitignored inputs, so it is a local job
against the first row. But when a fixture has genuinely **moved** and needs regenerating against
recent recordings, the data may only exist on `vigil` — the box is where capture happens and the
freshest nights have not been copied down. That constraint is not visible from the regen tools.

## Do not

- **Do not copy the corpus into worktrees.** 435 files of personal overnight physiology, duplicated
  per worktree, is a storage-and-privacy answer to a documentation problem.
- **Do not make `verify-fixtures` fail open when the corpus is absent.** Its refusal is the entire
  design (`FIXTURE-VERIFICATION-GATE-2026-07-14`: *a verification you didn't run is precisely the
  false claim being abolished*). The search improves the **message**, never the verdict.
- **Do not relax §👥.1.** The worktree rule exists because sessions destroyed each other's work. The
  fix is to make the corpus reachable from a worktree, not to stop isolating.

## Cross-references

- `FIXTURE-CORPUS-REACHABILITY-2026-08-09-BRIEF.md` — the measurement and the proposals this executes.
- `FIXTURE-VERIFICATION-GATE-2026-07-14-BRIEF.md` — `verifiedUnder`, `computeHash`, and why the
  refusal must stay.
- `REGEN-CORPUS-PATH-FOLLOWUPS-2026-08-03-BRIEF.md` / `-II` — how the two halves of the fixture
  workflow came to share one resolver.
- `CLAUDE.md` §👥.1 (the worktree mandate) and §🔏 (the re-verification mandate).
