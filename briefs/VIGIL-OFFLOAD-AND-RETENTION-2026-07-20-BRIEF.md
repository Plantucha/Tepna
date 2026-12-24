<!--
  VIGIL-OFFLOAD-AND-RETENTION-2026-07-20-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** PROPOSED (core BUILT, remainder the trend of the free space — verified 2026-12-24, Wren, vigil read-only. The seal prune is on, the git store is packed and the stitch tree holds one copy of each file. The free space went from 24.3 GiB to 77.0 GiB in one day. The trend needs more nights. See §The clean-up of 2026-12-24.) · Previous header: PROPOSED (core BUILT, remainder the seal copy and its prune — verified 2026-12-16, Heron, vigil and NAS read-only. The prune runs each night, and the full round trip is MET. The free space still falls, because no window prunes the sealed nights in `outbox/`. See §Re-measured 2026-12-16.) · Previous header: PROPOSED (core BUILT, remainder one defect and one trend — verified 2026-11-29, Kestrel, vigil read-only, after the owner said "this was decided and already done". The owner's decision is made and deployed: the config sets `storage.keep_nights: 60`, and the nightly rsync mirror to the NAS is ARMED. The prune does not run. Heron traced it in board #10227: the `.archived` marker sits inside each night folder, so the confirm dry-run lists it as unsent. The gate then holds every night past the window, and the held set grows each day. Heron logs it as a residue row in PR #6234. The free-space trend has one reading only: 84 GB free of 233 GB. The owner gate is discharged.) · Previous header: PROPOSED (core BUILT, remainder owner-gated — **TRIAGED 2026-09-25 (Wren, box + tree; rule 0: "vigil offload retention archive NAS mirror keep nights")**. Done-when, item by item: **(2) MET.** A nightly mirror runs: the #2720 fix (20bf94e0, a config-authored rsync target never armed the poller) is on main and in the RUNNING daemon (/api/version 2cd12712, 2026-09-24); the journal shows `archive: ARMED — rsync://…vigil-archive/captures` after each restart and 28 archive lines on 2026-09-24; 61 of 62 night dirs carry `.archived`; parity by this brief's own instrument (`find -type f` + `du -sb`), box vs NAS: 2026-09-22 975,757,885 B both sides, 2026-09-23 794,587,485 B both sides (the NAS holds +1 file, the marker; plain `du` shows 199 MB on the NAS because of ZFS compression, not truncation). **(1) and (4) OPEN, owner:** `storage.keep_nights: 0`, so there is no local prune and no full round-trip box → target → prune; the 2026-09-07 ruling below stands and is not re-raised. **(3) OPEN:** the disk is 143 GB free of 233 GB (2026-09-24) and cannot trend flat while nothing is pruned (~0.9 GB/night). ⚠️ A night now exists in THREE places (box, NAS, rig pulls), so parity claims must name which pair. · EARLIER: IN-PROGRESS — 2026-09-20 (MOVED TODAY: TrueNAS NFS enabled and mounted on rig via fstab (3 exports, 7.5 TB), the 162 GB canonical corpus migrated to it, and the archive push configured on vigil. Software half was already built (`nightarchive.py` + `archive_poller`, FINISHED-WORK-IMPROVEMENTS B2). REMAINING, and none of it is a decision: #2720 (the poller never armed off a config-authored target) must deploy; then one real night must round-trip box → NAS; then `storage.keep_nights` moves off 0 — that last one IS an owner call and is deliberately left at 0 until the round-trip is proven)) · **Created:** 2026-07-20 · **Owner ruling 2026-09-07:** **NOT approved** — brief unchanged. Recorded so the decision is not re-raised as though it were still open. ⚠️ **2026-09-20 (Heron) — THE RULING STANDS AND IS NOT RE-RAISED HERE. What changed is beneath it: the brief's own next step would have been DESTRUCTIVE until 2026-09-20.** This plan ends in "Heron (config + first pruned round-trip)" over a TRANSFER target. Verified at the source across #2702: `storage_poller` computed `archive_enabled = bool(acfg.get("enabled")) and bool(acfg.get("dest"))`, and a transfer (rsync-over-SSH) config is `target`-only with **no `dest`** — so the gate was False, `plan_prune` (age-based by design) ran with **nothing protecting it**, and nights flattened into one directory. Both fixed in #2702, which also records why an `.archived` marker alone would not have sufficed: the marker says a copy was once MADE, not that it still EXISTS, and on this box **6 of 10 nights carried it while the backup volume was absent**. ⚠️ **Read this as a precondition repaired, NOT as a reason to re-open the decision.** It changes the risk of the step the brief already describes; it does not bear on whether the owner wants the offload. If the ruling is ever revisited, `keep_nights` off 0 over a transfer target is now gated — and it was not when the ruling was made. · **RE-VERIFIED 2026-11-04 (Osprey), tree-only: unchanged, and the open items are the owner's by construction.** Retention is still opt-in and still off by default: `keep_nights: 0` at `config.example.yaml:169`, and `capture.py:9681` reads an unset window as never prune. The prune planner exists behind it (`diskguard.plan_prune`, guarded at `capture.py:9689`). So the code half of items (1) and (4) is built and the remainder is a box setting plus a transport the owner chooses. Item (3) cannot change while nothing prunes. A rig session can advance none of this.

_Executes E6 of `VIGIL-OBSERVED-ERRORS-2026-07-20-BRIEF.md` (retention + offload are off in the config).
Deployment / config work — no `*-dsp.js` or bundle change._

> ## ⚠️ Re-measured on the live box 2026-08-04 (`ssh vigil`) — read this before acting on anything below
>
> **The box was REPLACED.** Every number in this brief describes hardware that is gone, so the premises
> need re-reading rather than re-executing. Measured now, against the three items its header block lists
> as *"Still blocking DONE"*:
>
> | blocker as stated | measured 2026-08-04 |
> |---|---|
> | (1) archive `dest` is a **removable disk, unmounted** at the 2026-07-22 check → a mount guard is owed | **Superseded.** There is no archive `dest` at all now, and that is deliberate: `config.yaml:14` reads *"Archive is DELIBERATELY absent until you set a target in the monitor's Storage card."* The failure mode is no longer *"a configured mirror silently drops when its disk is absent"* — it is *"no mirror is configured, on purpose, pending an owner target."* A mount guard is still worth having; it is no longer the blocker |
> | (2) disk pressure is real — **17 GB of 158 GB, 90 % used** | **Gone. 19 G used of 98 G — 20 % used.** The volume is a different size, which is the tell that this is a different machine. ⚠️ The *"flat trend over a keep-window"* Done-when item is still **not demonstrated** — there is now no pressure to demonstrate it against |
> | (3) production-box + TrueNAS-pull **owner decisions** | Unchanged — still open, still the owner's |
>
> **The core deliverable is measurably NOT happening:** **0** `.archived` markers across the **11** night
> directories on the box (2026-07-25 → 2026-08-04). Nights are not leaving. The single-copy risk this
> brief exists to defuse is live again on the new hardware — it is simply no longer *urgent*, because the
> disk sits at 20 %.
>
> **Retention itself cannot be judged from this snapshot, and I am not claiming it works.** `keep_nights: 14`
> is set and there are 11 night dirs, so pruning is **not yet due** — 11 < 14 proves nothing either way.
> (My first count said "16 nights"; it had counted `cpap`, `device-mirror`, `stored`, `status.json` and
> `watchdog.log` as nights. The real figure is 11 — count the thing, not the directory listing.)
>
> **Disposition: stays PROPOSED, and correctly so** — the requirement is unmet and the §"Open items" owner
> decisions are genuinely open. What changed is that this is no longer a *pressure* problem to solve before
> the disk fills; it is a durability problem with one clear next action: set an archive target in the
> monitor's Storage card, then re-check for `.archived` markers.

> **INTERIM EXECUTED (2026-07-20) — the single-copy risk is defused; the production/NAS decision is still
> open, so this stays PROPOSED.** On the reference box: (a) `nightarchive.archive_night` was validated on
> real nights → a second physical disk (idempotent, sizes-match, marker dropped, NTFS `copy2` clean);
> (b) the existing completed nights were mirrored so every finished night now lives on **two disks**;
> (c) `storage.keep_nights: 14` + `archive.enabled` (Option 2, local second disk) were set in `config.yaml`,
> so future nights auto-mirror and the box prunes its own old primaries. The TrueNAS (`192.168.0.142`, SMB
> + SSH both reachable) remains the eventual off-machine home — that plus the production-box choice below
> are the remaining owner decisions.
>
> **RE-VERIFIED LIVE 2026-07-22** (`rig-x870`, daemon under a `systemd --user` service): `config.yaml`
> confirms `storage.keep_nights: 14`, `min_free_gb: 2`, `archive.enabled: true`,
> `dest: /run/media/michal/data/tepna-archive` (Option 2, a second local disk), `poll_sec: 3600`; and
> `.archived` markers are present on **5 completed nights (2026-07-16…20)** — the nightly mirror is
> demonstrably running. `capture.py` carries the archive poller + **6 `asyncio.to_thread` offloads**
> (PR #292), so enabling `archive.enabled` is on safe code. **Two "Done when" items now met** (keep_nights
> non-zero + pruning strict-date dirs with tonight protected; mirror running with completed nights on the
> target). **Still blocking DONE:** (1) the archive `dest` is a *removable* disk and was **unmounted at the
> 2026-07-22 check** — a mount guard / `RequiresMountsFor` for the archive path is owed so a missing disk
> never silently drops the mirror; (2) disk pressure is real (**17 GB of 158 GB, 90 % used**) — the flat-
> trend "Done when" item is not yet demonstrated over a keep-window; (3) the production-box + TrueNAS-pull
> owner decisions below remain open.

# Get finished nights off the box automatically, and let the box reclaim its own space

**Out-of-suite (`capture-host/`, deploy config).** The capture box writes ~1.5 GB/night and, at the
current `keep_nights: 0`, **never deletes anything**. A 240 GB SSD therefore fills in **~3–4 months**,
after which capture fails *silently* (a full filesystem makes `StreamWriter`'s fsync start failing while
the daemon still looks alive — the exact morning-only failure the guardrails exist to prevent). This
brief settles how nights leave the box and how the box reclaims space, and records the decision so it is
not re-litigated.

## The decision — automatic nightly mirror + retention, NOT manual monthly

A manual "copy to the NAS once a month, then wipe the box" scheme is the cheapest in *setup effort* and
was the first instinct, but it is rejected:

- **It re-opens a month-wide single-copy window.** For up to ~29 days the ONLY copy of a night is the
  box's single SSD. Cheap SSDs fail suddenly, not gradually — a failure on day 28 loses ~28
  **unrecoverable** nights. This is precisely the exposure the rest of the Vigil work closed.
- **It is a human step, so someone will eventually skip it.** The design goal is "the box protects a night
  without you watching"; a monthly ritual is the opposite of that.
- **It is not actually cheaper in money.** The NAS/disk is the same either way; the only thing manual
  buys is skipping a one-time setup, at the cost of permanent risk + a recurring chore.
- **Capacity was never the reason to copy** — 30 nights is only ~45 GB, well inside 240 GB. Cadence is
  purely a risk/effort question, and nightly wins it.

**What is adopted instead** — both halves already exist in code; this is configuration, not development:

1. **Nightly mirror** — `nightarchive.py` + `capture.archive_poller`. Each COMPLETED night (never
   tonight — it is still open for writing) is mirrored to `archive.dest`. Idempotent + resumable via a
   per-night `.archived` marker, and it **MIRRORS, never moves** — copy and delete are deliberately
   separate concerns, so a failed/slow copy can never be what deletes a night.
2. **Retention** — `storage.keep_nights: 14` prunes the LOCAL copy of night dirs older than the newest
   14, but only ever the strict `YYYY-MM-DD` dirs, and **tonight is always protected**. A local night is
   only reclaimed well after it is safely on the NAS.

Net effect: every night is on two disks within ~24 h (vs up to ~30 days), the box self-manages space,
and there is **zero recurring manual step**. 14 nights local also preserves the ~2-week window the
crossnight / trend work leans on.

### Config to set (deploy config, edit the file — deliberately OUT of `settings_schema`)
```yaml
storage:
  keep_nights: 14         # was 0 (never prune). Local copy pruned AFTER it is mirrored; tonight always kept.
  min_free_gb: 2
  poll_sec: 300
archive:
  enabled: true           # was false
  dest: "<transport-dependent — see below>"
  poll_sec: 3600
```

## Dependency (already landed)

`archive_night()` is a synchronous `shutil.copy2` walk (~2 GB / ~1500 files) and used to run **inline on
the capture event loop** — a slow or hung `dest` would have starved every capture task and stopped the
`WatchdogSec=120` heartbeat, restarting the daemon mid-night. **PR #292 moved it (and the QC scan + the
retention rmtree) onto `asyncio.to_thread`.** Enabling `archive.enabled` is therefore only safe on the
merged code — do not enable it on a build predating #292.

## Transport — decide with the hardware, then fill `dest`

Ranked safest-first for an unattended bedside recorder. The rule: **the recorder should not be able to
hang on something it does not own.**

1. **NAS PULLS from the box (preferred if the NAS is the target).** Leave `archive.enabled: false` and
   let TrueNAS (`192.168.0.142`) run a scheduled **Rsync Task over SSH** pulling
   `…/tepna-smoketest/captures/` into a dataset, scheduled for **after wake (~08:00)** so tonight's dir
   is closed first. Nothing is mounted on the recorder, so a NAS outage is invisible to capture. Probed
   2026-07-20: **SMB (445) open, NFS (2049)/rpcbind (111) closed**, so NFS is not currently an option;
   the pull path sidesteps that entirely. `storage.keep_nights` still does the local reclaim.
2. **Local disk (if the box gets its own big drive — e.g. a Pi/N100/800-G3-mini with a 2 TB NVMe).**
   `archive.dest` = a local path on that disk; the copy becomes a local filesystem move with **no mount,
   no protocol, no network partition**. Simplest and most robust; retention still prunes the primary
   captures dir.
3. **Box PUSHES to a mount (last resort).** `sudo apt install cifs-utils`, an `/etc/fstab` CIFS entry,
   credentials in `/etc/cifs-tepna.cred` (`0600`, NOT in `fstab`), `archive.dest = /mnt/nas/tepna`,
   `archive.enabled: true`. Works, and #292 makes a mount hang non-fatal — but it couples the recorder's
   health to the NAS's, which options 1–2 avoid.

**SMB stays as-is regardless** — it is the right surface for a Windows box to *browse* the archive, which
is orthogonal to how the bytes get there.

## ⏱ RE-MEASURED ON THE LIVE BOX — 2026-08-17

Every number below is from the box, not the brief. **The urgency is lower than stated and the
configured mitigation is inert.**

| | measured |
|---|---|
| disk | 233 G total, **188 G free** — 16 % used |
| captures | **22.7 G across 24 nights** (2026-07-25 → 08-17) → **0.95 GB/night** |
| runway at that rate | **198 nights ≈ 6.6 months** before the disk is full |
| `storage.keep_nights` | **0** — retention is OFF, deliberately, with an explicit guard |
| `storage.min_free_gb` | 2 |

⚠️ **THE CONFIGURED ARCHIVE DESTINATION CANNOT FREE ANY SPACE.** `dest: /srv/tepna/archive`

- the directory **does not exist** on the box, and
- if created it resolves to `/dev/mapper/ubuntu--vg-ubuntu--lv` — **the same filesystem as
  `/srv/tepna/captures`**, and
- there is **no off-box mount of any kind** (`findmnt -t nfs,cifs,nfs4` returns nothing).

So "archiving" today would copy bytes from one directory to another on one disk. A reader checking
only that `dest` is set would conclude offload is configured; it is configured and inert. This is the
archive-bypass recorded elsewhere as *latent* — confirmed latent, and here is why: there is nowhere
for the bytes to go.

**What this changes about the plan:** nothing about the requirement, only its sequencing. There is no
disk emergency inside ~6 months, so the offload target can be chosen deliberately rather than under
pressure — and `keep_nights` **must not** be raised off 0 until a verified off-box copy exists, or
pruning would delete the only copy. The `Done when` ordering below already says this; the measurement
confirms the order is the safe one and there is time to honour it.

**Re-measure before acting**, with the commands that produced the table — the box is the authority and
this section will age:

```sh
ssh vigil "df -h /srv/tepna | tail -1; du -sh /srv/tepna/captures; \
           grep -A3 '^storage:' /opt/tepna/capture-host/config.yaml; \
           findmnt -t nfs,cifs,nfs4 -n"
```

## Open items (need an owner decision + root)

- [x] **Production box chosen** — leaning HP EliteDesk 800 G3 mini (~$135, powerful/serviceable, quiet
      fan) vs a fanless N100 (e.g. MINIX Z100-0dB, ~$345, silent premium). Decides transport 1 vs 2. The
      existing USB BLE dongle moves to production either way; note `config.yaml` pins `adapter:` to a MAC,
      which changes on migration. **ANSWERED 2026-12-16: the production box is vigil, in use since 2026-07.**
- [x] **Transport chosen** → fill `dest` (or set up the TrueNAS Rsync Task). **ANSWERED 2026-12-16: rsync from the box to the NAS, the form in item (2) of the 09-25 header.**
- [x] **Root-level setup** (SSH key for the pull, or `cifs-utils` + `fstab` for a mount) — needs owner
      go-ahead; not done unattended. **MET 2026-12-16: the push runs each night, so the setup is in place.**
- [x] Confirm the production drive is a real SSD/NVMe, not eMMC/SD (endurance is a non-issue —
      ~1.5 GB/night is >100 years on an 80 TBW drive — but SD-class storage is where the QC re-scan
      stalls bite hardest, per #292). **MET 2026-12-16: the drive is a 238.5 GB SATA disk that reports as non-rotational.**

## Done when

- [x] `storage.keep_nights` set to a non-zero window and verified pruning only old strict-date dirs, **HALF 2026-11-29 (Kestrel, vigil read-only): `keep_nights: 60` is set, but the confirm gate holds every old night, so no prune has run (board #10227).**
      tonight protected. **MET 2026-12-16: the box holds 60 nights, the hold list is empty, and the log names one pruned night per day since 2026-11-30.**
- [x] Nightly mirror running (auto `nightarchive`, or a TrueNAS pull) and a completed night confirmed **MET: see item (2) in the 09-25 header.**
      present on the NAS/target **before** its local copy is reclaimed.
- [ ] A full disk is no longer reachable in normal operation: free space trends flat, not down. **NOT MET 2026-12-22: see §Re-measured 2026-12-22.**
- [ ] Header flipped to `Status: DONE` once a real night has round-tripped box → target → local prune.

## Re-measured 2026-12-16

Heron read vigil and the NAS read-only at 22:40 EST.

| reading | value |
|---|---|
| nights on the box | 60, from 2026-10-18 to 2026-12-16 |
| nights that retention holds back | 0 |
| pruned nights 2026-09-27 to 2026-10-17 on the NAS | 21 of 21 |
| free space, 2026-09-24 | 143 GB of 233 GB |
| free space, 2026-11-29 | 84 GB |
| free space, 2026-12-16 | 45 GB |

Three trees use the space:

- **The nights, 84 GB.** A night is larger now: about 1.0 GB in October, and 1.7 GB on average from 2026-12-02 to
  2026-12-15. The window is full, so this tree grows only until the old small nights leave. That adds about 19 GB.
- **The derived stitch, 35 GB.** Each stitch rewrites it, so it does not grow with the nights.
- **The sealed nights in `outbox/`, 22 GB.** No window prunes them. The box held 63 seals, and 5 of them belong to
  nights that the prune removed. Each new night adds about 0.47 GB.

With the seals as they are, the disk fills in about 55 nights, near 2027-02-09. That is an estimate from the rates
above.

**The box now names the seals.** `status.json` gives `storage.seals_gb`, and the low-disk alert gives the size and
the path. The report deletes nothing.

### Decision: how long the box keeps a seal

On 2026-12-16 the mirror did not copy `outbox/`, so each seal had one copy that this read can see. The raw night of
each seal is on the NAS.

**Option A (Heron, 2026-12-16):** copy `outbox/` to the NAS. Then prune a seal when its raw night leaves the box and
the box confirms the NAS copy. The disk then settles near 20 GB free.

The rejected options:

- Keep each seal on the box forever. The disk then fills.
- Prune a seal with its night, with no copy. The raw night stays on the NAS, but the sealed file is lost.

- [x] Copy the seals to the NAS, beside the nights. The key `archive.include_seals` turns the copy off. Only the seals
  and their records go. The patient card is in the same folder, and it holds the key that opens the seals.
- [x] Build the prune, off by default. A deletion on the box is the owner's, so the owner sets the key. **MET
  2026-12-17: `storage.prune_seals`. It deletes a seal only when three things are true.** Its night is past
  `keep_nights`. The box holds no night that old. The rsync archive proves by checksum that it has the same bytes. The
  verdict and the anchor stay on the box, and the seal audit holds the archive copy against them.
- [x] The owner sets `storage.prune_seals: true` on the box, after the first archive run copies the outbox. **MET
      2026-12-24: the setting is on, and the first run removed 12 seals.**
      **READY 2026-12-22: the archive run copied the outbox. See §Re-measured 2026-12-22.**
      The value `report` deletes nothing, and the status then names each seal that `true` would delete.

## Re-measured 2026-12-22

Heron read vigil and the NAS read-only at 14:40 EST. No recording was in progress. Kestrel asked for this check in
board #18830.

### The seals are ready for the prune

| reading | value |
|---|---|
| seals on the box | 70, for the nights 2026-10-13 to 2026-12-21, 24.9 GiB |
| seals on the NAS | 70 |
| seals with the same SHA-256 on the box and on the NAS | 70 of 70 |
| NAS copies that agree with the hash in the write-time record | 70 of 70 |
| seals that the first run of the prune deletes | 10, for the nights 2026-10-13 to 2026-10-22, 2.2 GiB |

The count of 10 comes from `seal_prune.past_retention` on the NAS copy, with the nights that the box holds. After the
first run, one old seal leaves each day.

### What used the space

The free space was 45 GB on 2026-12-16 and 36.1 GiB on 2026-12-22. No tool keeps a history of the free space, so the
table derives each night from the sizes of its parts.

| date | new night | new seal | pruned night | net use (GiB) |
|---|---|---|---|---|
| 2026-12-17 | 2.15 | 0.53 | 0.85 | 1.84 |
| 2026-12-18 | 1.14 | 0.58 | 0.94 | 0.77 |
| 2026-12-19 | 2.28 | 0.28 | 0.98 | 1.59 |
| 2026-12-20 | 1.73 | 0.61 | 0.87 | 1.47 |
| 2026-12-21 | 0.47 | 0.46 | 1.04 | -0.12 |
| 2026-12-22 | 1.08 | 0.13 | 0.45 | 0.76 |
| sum | 8.86 | 2.59 | 5.13 | 6.32 |

The other 2.6 GiB is not capture data. Since 2026-12-16 the box wrote 1.0 GB of files in its git store. It wrote 1.5 GB
in the home directory, as session logs and tool versions. The derived stitch stayed at 34 GiB.

### The git store holds loose objects that nothing packs

`/opt/tepna/.git` uses 12.3 GiB. 10.9 GiB of it is 69,384 loose objects, and git packs at about 6,700. An empty
`gc.pid.lock` from 2026-08-23 is in that folder. On the rig, `git gc --auto` with such a lock stops with "Unable to
create gc.pid.lock". The updater runs git with `-q`, so nothing reports the failure. What left the lock is not known.

The rig stores 230,909 objects in 2.7 GB. At that density, a clean-up on the box frees about 10 GiB. That is an estimate.

### Projection

Each row uses the mean of the last 30 nights: 1.71 GiB for a night and 0.46 GiB for its seal.

| case | result |
|---|---|
| no seal prune, other growth 0.35 GiB each day | the disk is full near 2027-01-17 |
| no seal prune, no other growth | the disk is full near 2027-02-07 |
| seal prune, other growth 0.35 GiB each day | the disk is full near 2027-02-14 |
| seal prune, no other growth | the free space settles near 17 GiB |

**The seal prune alone is not sufficient.** The other growth must also stop, and the git store is one part of it that a
clean-up stops.

- [x] Remove the stale lock and pack the git store of the box. A deletion on the box is the owner's. **MET 2026-12-24,
      Heron, on the word of the owner.**
- [x] Make the updater report a git lock that is older than one day. **MET 2026-12-22: `tepna-update.sh` warns after
      each fetch and names the lock. It removes nothing.**

### The step of 2026-12-23: the derived tree

The free space was 36.1 GiB on 2026-12-22 and 25.8 GiB on 2026-12-23 (vigil, `df`, read-only). The 31-day stitch tree
grew from 34 GiB to 43 GiB in the same day. PR 8496 made the stitch read every file of a night, and the next run wrote
the tree again. This is one step and not a daily rate, so the table above still gives the rates.

Six tools share five inputs, and each tool wrote its own copy. A sampled hash (64 blocks of 64 KiB in each file) and an
equal size show 46.3 GB in the output files and 13.5 GB of distinct content. Thus about 30 GiB is copies.

- [x] Write each combined file once and link it into each tool folder (`stitch_31d.py`, 2026-12-23).
- [x] Confirm the free space on the box after the next stitch run with that code. The copies stay until that run.
      **MET 2026-12-24: 24.3 GiB before the run and 54.8 GiB after it.**

### The clean-up of 2026-12-24

All readings are `df` on vigil, read-only. The table gives the free space after each step.

| step, 2026-12-24 (EST) | free space |
|---|---|
| before the stitch run, 08:05 | 24.3 GiB |
| the stitch run made the links, 10:21 | 54.8 GiB |
| 17 old worktrees removed, by 14:31 | 62.4 GiB |
| the git store packed, by 14:42 | 74.6 GiB (62.4 and the 12.2 that the run freed) |
| 12 seals of 2026-10-13 to 2026-10-24 pruned, 18:40 | 77.0 GiB |

The stitch tree uses 12.6 GiB. Its 15 linked names are 5 files on the disk. The git store uses 0.8 GiB.

These steps are gains of one day and not a rate. The box "free space trends flat, not down" stays open, because it needs
readings over more nights. The projection table above is from before these steps.
