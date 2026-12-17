<!-- SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-16 (**All four acceptance items hold on vigil. The box folds its own nights each day under the 4 GB fence, and a box fold equals the rig fold of the same night. The measurement is under items 3 and 4. The clauses below are history.**) (**BUILT 2026-10-17 (Heron, rig): the protected-tenant item ships as FILES — `capture-host/systemd/tepna-fold.service` with its timer, a negative `OOMScoreAdjust` on `capture-host/deploy/tepna-capture.service`, the wrapper `capture-host/deploy/tepna-fold.sh`, and a planner in `tools/trio-batch.mjs` that reads its own cgroup ceiling, so the fence lowers the probe instead of killing the children the probe started. Re-read on the box that evening: the capture daemon still carries no memory cap and a neutral OOM rank, and `node` is still absent — so the INSTALL and the Node runtime stay the owner's, and the on-box items keep waiting for box figures.**) (**Reconciled 2026-09-25 against `origin/main`: item (2) below is stale — P0 WAS executed 2026-09-11 (the "P0 EXECUTED 2026-09-11 (Osprey)" clause further down), backed by #2350's heap-cap sweep (fold peak 1.80–2.67 GB on the heaviest night, `CHILD_HEAP_MB = 2048` at `tools/trio-batch.mjs:689`), so the 4 GB fold bar is met and `node` on vigil is the blocker that remains.** **TRIAGED 2026-09-25 (Wren, box + tree; rule 0: "vigil self sustained folding fold nights on the box without rig")**: still a real owner-mandated unit, NOT built; its two blockers are both unchanged, and one reduction step has landed that this header never recorded. (1) `node` is still ABSENT on vigil (`which node` empty, 2026-09-24), so acceptance 1–4 "on vigil itself" cannot run at all. Installing it is a box change, the owner's. (2) The rig-side P0 heap profile (approved 2026-09-07, Kestrel) has NO recorded result in the tree, RESIDUE or the log since 2026-09-06. (3) NEW: #2439 (2026-09-13) streams `_ECG.txt` in bounded chunks on the Node fold path, which is the kind of P1/P2 reduction this brief calls mandatory. Its effect on the fold's PEAK is unmeasured, so it does not move the 2026-09-06 INFEASIBLE-AS-IS verdict until P0 re-measures. Next: P0 on rig (Kestrel), then node on vigil (owner).) · **Residue:** 2026-09-06-folding-brief-assumes-8gb, 2026-09-20-capture-daemon-startup-peak-1-3gb · (**DRAIN 2026-09-20 (Wren, box): the Done-when cannot be attempted on vigil today for a reason no header names — `node` is NOT INSTALLED on the box** (`which node` empty; the memory `vigil box capabilities` has said so since 09-07), so acceptance 1–4 "on vigil itself" is blocked on the owner installing a Node runtime on the production box before any fold unit can exist. Also measured: no fold/trio systemd unit exists; the capture daemon runs with `MemoryMax=infinity` and `OOMScoreAdjust=0`, so acceptance 2's protected-tenant settings are not in place either (owner-side, `tepna-capture.service`). ⚠️ And the tenant itself has moved: `tepna-capture` today reads **VmHWM 1.30 GB / VmRSS 447 MB** (steady over a minute, 44 min after a clean 07:06 restart) against the **89 MB** this header cites from 09-06 — a startup transient of ~1.3 GB and a ~5× larger steady state, unattributed (the end-of-night back-check #2315 landed 09-07 and is the candidate, not the finding) → residue. Box RAM 15.4 GB total / 13 GB available, unchanged. #2702's retention gate and the NAS path do not touch folding; a fold on the box reads the local captures tree.) (**P0 EXECUTED 2026-09-11 (Osprey) and its PREMISE IS REFUTED — acceptance 1 is already MET; remainder is BOX-blocked, not memory-blocked.** The "~17-25 GB per trio-batch worker" in §What-is-measured is a correct measurement of code that no longer exists: it predates #2030 (`cardiorespCoupling refuses an implausible span`, 09-01 08:06, 91 min after this brief was written) and #2061 (the PpgDex sibling, 09-01 22:04) — both "refuses an implausible span instead of ALLOCATING it", which IS the 17-25 GB mechanism. Reproduced: pre-#2030 code SIGKILLs on the 2026-08-23 trigger night, post-fix folds it in 0.79 GB. Four real box nights on current code, child process, `/usr/bin/time -v`: **2026-08-31 (THE OOM night, 92 files) 1.61 GB · 2026-08-13 (1388 files, this brief's own "~1400-file night") 1.82 GB · 2026-07-18 (2282 files) 2.28 GB · 2026-08-06 (260 MB single ECG) 2.68 GB** — all exit 0, all under the 4 GB bar. ⚠️ P0's three-way question (a/b/c) therefore has NO COST LEFT TO ATTRIBUTE and was deliberately not run as a heap profile; bands and a refusal clause for exactly this case were written BEFORE measuring. What the sweep DID find: peak RSS tracks the heap CEILING V8 is given, not live data — 1.80 GB at a 1536 MB cap vs 2.67 GB at 8192, wall time FLAT at ~2:35 for identical exports — so the child cap is now a measured 2048 MB (#2350, `CHILD_HEAP_MB`), saving ~0.66 GB/child for nothing lost. **P1/P2 have no measured need: re-open only if a night exceeds 4 GB.** Hypothesis (a) "whole-night text dominates" is separately REFUTED — a bounded lazy ECG reader moved peak -1 % and wall -37 %. Remainder: acceptance 2-4 (systemd unit, MemoryMax, OOMScoreAdjust, scheduling) are BOX work on vigil, owner-authorized, and Wren's 09-06 box measurement (15.4 GB total / 12.9 available, not the 8 GB this brief assumes) stands as the authority there. Note 12 x 2.7 GB still exceeds 15.4 GB, so trio-batch AUTO `--jobs` sizing remains load-bearing. Owner: Heron (box side). Superseding the earlier line: drain triage 2026-09-02 — SURVIVES as a real owner-mandated work-unit, not parked. Owner: Kestrel (P0 heap profile of one box night through `trio-batch`, on rig-x870, at a fresh-budget window) → Heron (the protected-tenant units on the box, owner-authorized). Next step: P0 — measure where the 17–25 GB/worker goes before designing anything) · (**P0 BOX-SIDE MEASURED 2026-09-06 (Wren, on vigil, read-only, bands pre-stated before measuring):** the box is **15.4 GB total / 12.9 GB available**, NOT the 8 GB this brief assumes — see §P0-box below, and the 8 GB premise is logged as `2026-09-06-folding-brief-assumes-8gb`. Verdict **INFEASIBLE AS-IS**: a 17–25 GB fold exceeds physical RAM, so P1/P2 reduction is mandatory rather than optional, and the reduced target must peak **under ~10 GB**. Capture is NOT the constraint — the daemon's peak RSS is **89 MB** (VmHWM; systemd MemoryPeak 71.6 MB), i.e. 0.6 % of RAM. Disk and CPU are both FEASIBLE with wide margin (167 GB free against 1.3 GB/night; 78.9 % idle). The rig-side heap profile — which allocation dominates — remains Kestrel's and is untouched by this) · **Created:** 2026-09-01 · **Owner ruling 2026-09-07:** **P0 APPROVED** — the rig-side heap profile, **Kestrel**. · **RE-VERIFIED 2026-11-04 (Osprey), tree-only: the protected-tenant files all still ship, and the remainder is the INSTALL.** `capture-host/systemd/tepna-fold.service`, `capture-host/deploy/tepna-fold.sh` and `capture-host/deploy/tepna-capture.service` are present, and the service carries `OOMScoreAdjust=-500` with the box measurement that motivated it in a comment beside it. No commit since the 10-17 stamp changes the fence. Installing it and putting a Node runtime on the box stay the owner's, so the on-box items still wait on box figures. · **RE-MEASURED 2026-11-29 (Heron, box read-only; rule 0: "bluetoothd --experimental drop-in on vigil"): BOTH BLOCKERS THIS HEADER NAMES ARE GONE, AND ONE COMMAND IS OWED.** The units were installed on vigil on 2026-10-18 11:57 and carry the repo's exact bytes; `systemctl show tepna-capture.service` answers `OOMScoreAdjust=-500` on an `active` daemon; and **`node` v22.22.1 is on the box**, so the Node runtime no longer blocks acceptance 1–4. What remains is the enable: `systemctl is-enabled tepna-fold.timer` answers `disabled` and `journalctl -u tepna-fold` holds no entry, so the box has folded nothing in the six weeks since the files landed. `capture-host/deploy/enable-fold-timer.sh` is the owner's script for that one step. · **THE FIRST TWO ACCEPTANCE ITEMS NOW HOLD — 2026-11-30 (Heron, box read-only): THE TIMER IS ENABLED AND THE FIRST ON-BOX FOLD RAN.** Rule 0: "fold run SIGTERM at the systemd timeout loses the fold ledger and verdict". The status moves to IN-PROGRESS, because the first two acceptance items now hold on the box and the rest do not. `tepna-fold.timer` fired 15:09:55Z and planned the box's whole trio backlog. It folded part of it under `MemoryMax=4G` with `oom_kill 0`, and its 3 h `TimeoutStartSec` then reached it. `tepna-capture.service` stayed `active` at `NRestarts=0`. The acceptance stamps below carry every night count and fence figure, and board #10489 holds the read. The Done-when still waits: no run has byte-matched these exports against a dev-box fold of the same night. Two findings ride board #10489. A cap kill loses the run's own fold ledger and verdict. And the deployed tree fast-forwarded mid-run at 17:04:38Z, so part of the run spawned from a different `tools/trio-batch.mjs` than the parent loaded, which #6338 now stops.

# Vigil self-sustained folding — fit a night's fold into an 8 GB box that is also capturing

**One-line: owner requirement (2026-09-01): production vigil will have NO dev-box access — folding
and QC must run on the box itself, so trio-batch's ~17–25 GB-per-night memory footprint is now a
blocking defect, not a dev-box scheduling nuisance.**

## The requirement, verbatim

> "at some point vigil in production won't have access to dev box. it have to be self sustainable"

Today the architecture leans on `tepna-archive-pull.timer` shipping every night to the 64 GB dev
machine daily, where folding happens (or fails to — see below). That pull is an **interim**, not the
design: production vigil = capture + fold + QC on 8 GB RAM, alone.

## What is measured (2026-08-31 → 09-01, the OOM night)

- A **box-captured night needs ~17–25 GB per trio-batch worker** to fold. Direct: the kernel OOM
  log shows one node worker at **17.4 GB anon-RSS** (22:53:29); a 12-worker fold peaked **54.2 G**,
  2 workers **48 G**, AUTO **50 G** — three OOM kills in one refold, all on the box-capture trees.
  Phone-tree nights fold at the tool's ~0.9 GB design envelope; box nights are ~25× over it.
- The cost is **representation, not data**: a full night of every stream held as `Float64Array` is
  tens of MB (130 Hz ECG × 8 h ≈ 3.7 M samples ≈ 30 MB; everything else smaller). The waste is
  whole-file `readFileSync` UTF-16 strings, `split()` line materialization, and per-row objects.
  `trio-batch.mjs` streams nothing; the DSPs take whole text in (browser-shared contract).
- `trio-batch.mjs` already does the *containment* correctly: process-per-night children, AUTO jobs
  probed from free RAM, per-child `--max-old-space-size` from the budget. **Never force `--jobs`**
  past it (that is how all three OOMs happened). Containment does not help an 8 GB box: a cap on a
  17 GB need means the fold always dies.

## Pre-stated acceptance (written BEFORE the profile, per house rule)

1. **A real box night folds in ≤ 4 GB peak RSS** (systemd `MemoryPeak` of the fold unit, on a real
   ~1400-file night from `smoketest-captures`), leaving headroom for daemon + OS on 8 GB.
   **MET 2026-11-30 (Heron, box read-only) — 37 real box nights, with one qualification on the
   number.** `tepna-fold.service` fired 15:09:55Z, planned 57 nights and folded 37 before its 3 h
   `TimeoutStartSec` reached it. `MemoryPeak` answers 4294967296 B, which is `MemoryMax` to the byte,
   so the figure reads the FENCE and never the fold's own peak. `memory.events` reads `max 20010`,
   `oom 0`, `oom_kill 0`: the cgroup refused 20010 allocations and killed nothing. So the item holds
   in its own sense: a real box night folds inside 4 GB. The natural peak stays unmeasured under a cap
   this tight.

   The planner sized itself at start: `concurrency: 1 — cpu allows 3, memory allows 1 @ ~2.4 GB/night
   ⇒ min = 1 · child heap 2048 MB`. 37 `.trio-stamp` files carry that day's mtime, so the SIGTERM cost
   no stamp. Board #10489.
2. **Capture is the protected tenant**: the fold runs as its own systemd unit with `MemoryMax`
   sized to the box, `nice`, scheduled in the daytime dead zone after capture closes; the capture
   daemon carries negative `OOMScoreAdjust`. The failure mode must be "tonight's fold is missing",
   never "tonight's recording is lost".
   **BUILT 2026-10-17 (Heron, rig) — the rails ship as files, the install is owed:**
   `capture-host/systemd/tepna-fold.service` with its timer, `OOMScoreAdjust=-500` on
   `capture-host/deploy/tepna-capture.service`, the wrapper `capture-host/deploy/tepna-fold.sh`, and a
   planner in `tools/trio-batch.mjs` that reads its own cgroup ceiling. The item reads met once the
   owner installs the units on vigil and restarts the capture daemon.
   **RE-MEASURED 2026-11-29 (Heron, box read-only) — the install is DONE; the enable is owed.**
   `/etc/systemd/system/tepna-fold.service` and `tepna-fold.timer` landed on 2026-10-18 11:57 and carry
   the repo's exact bytes, the live daemon answers `OOMScoreAdjust=-500`, and `node` v22.22.1 sits on
   the box. `systemctl is-enabled tepna-fold.timer` answers `disabled`, and `journalctl -u tepna-fold`
   holds no entry at all, so the fence has never run. `capture-host/deploy/enable-fold-timer.sh` arms
   it: it names every absent input and refuses, installs the units from the repo when they drift,
   pre-dates the timer's own stamp so the first firing waits for the 10:00 dead zone instead of
   replaying the missed one at whatever hour the script runs, enables the TIMER and never the oneshot
   service, and restarts nothing. The owner runs it.
   **MET 2026-11-30 (Heron, box read-only) — the enable happened, and the protection held.**
   `tepna-fold.timer` fired at 15:09:55Z, so the six-week silence the clause above records is over.
   The oneshot ran 3 h under `MemoryMax=4G` in the 10:00 EST dead zone, and `tepna-capture.service`
   answered `active (running)` with `NRestarts=0` and `MemoryPeak` 5.88 GiB across the whole run.

   The failure mode this item demands is the one that happened. The fold ended `Result=timeout` with
   20 of 57 nights unfolded, and the box lost no recording. Board #10489.
3. **Node-export bytes are unchanged** by any memory work (substance-diff over the refolded corpus,
   volatile keys stripped) — this is a representation change, gate-provable as export-inert.
   **MET 2026-12-16 (Heron).** One memory change landed on the fold path: #2439 streams `_ECG.txt` in
   chunks. Its `verify-fixtures` run reproduced the corpus-backed fixtures. P1 and P2 were not necessary,
   because P0 measured one child at 1.61 to 2.68 GB.

   The box and the rig then folded the same night, 2026-12-10, from the same code (`codeDigest`
   `fecb82091f990ff9`) and the same inputs (`inputsContent` `a0dc8df5e7a89a4a`). The rig ran under the
   same 4 GB cap, on Node v22.23.1 against v22.22.1 on the box. The five node-exports have equal lengths.
   Each pair differs in one key, `schema.generated`. The agreement file is equal byte for byte.

   The arrival file differs in one key, `files`: 13 on the box and 14 on the rig. The NAS mirror holds 50
   zero-byte files for that night that the box does not hold, and one is an arrival file. This is one
   night, not the whole corpus.
4. The DSPs' whole-text browser contract is **not forked**: memory work lands in the Node fold path
   (trio-batch feeding/sequencing) unless the profile proves DSP-internal storage dominates.
   **MET 2026-12-16 (Heron, tree).** #2439 added `ECGDSP.parseECGLines` beside `parseECG(text)`. The
   browser entry point keeps its whole-text contract and delegates to the one parse body.

**The steady state (box read-only, 2026-12-16).** From 2026-12-07 to 2026-12-16 the daily run
folded 16 to 18 nights, newest first, and then stopped at its deadline. The one exception is 2026-12-09.
The code digest moved between the runs of all other days, so each run started again at the newest night. The newest nights therefore carry the code of the day, and the older ones stay stale. A day with no
digest change continues: on 2026-12-09 the count went from 17 to 43 of 57.

## Plan

- **P0 — heap-profile one box night** (the gate on everything else; ~20 min once the current refold
  frees the RAM). Which allocation dominates: (a) fragment concatenation / whole-night text held at
  once, (b) per-row parse objects inside the DSPs, (c) retained per-night results in the child?
  Decide P1 vs P2 from evidence, not the hypothesis above.
### P0 box-side — what the box actually has (measured 2026-09-06, Wren)

Read-only, on the live box, nothing restarted and nothing competing with a recording. **Bands were
stated before the numbers were taken**, because a headroom verdict is exactly the kind that gets
fitted to whatever is measured: FEASIBLE ≥ 26 GB available · MARGINAL 10–26 GB · INFEASIBLE < 10 GB ·
disk needs ≥ 2× a night's raw bytes · CPU needs ≥ 50 % sustained idle.

| quantity | measured | source |
|---|---|---|
| RAM total / available | **15 366 MB / 12 924 MB** | `free -m`, idle, no device recording |
| swap | 4 095 MB, **16 KB used** | `swapon --show`, `/proc/meminfo` |
| CommitLimit / Committed_AS | 11 470 MB / 2 607 MB (8.9 GB headroom) | `/proc/meminfo`, `overcommit_memory=0` (heuristic) |
| daemon RSS (peak) | **89 MB** VmRSS = VmHWM | `/proc/<MainPID>/status` |
| daemon peak, systemd | 71.6 MB; per-run 67.4–68.1 MB across last night | `MemoryPeak`, journal run summaries |
| disk free (`/srv`, `/opt` — one volume) | **167 GB** of 233 GB | `df -h` |
| one night's raw bytes | 1.3 GB (2026-09-05, 10 h, 4 devices + CPAP) | `du -sh` |
| CPU idle | **78.9 %** cumulative, 4 cores | `/proc/stat`, 5 s sample |

**Verdict: INFEASIBLE AS-IS on RAM; FEASIBLE on disk and CPU.** A 17–25 GB fold does not fit in
15.4 GB of physical RAM, and 12.9 GB available plus 4 GB of swap (16.9 GB) only reaches the bottom of
that range while guaranteeing thrash — so P1/P2 are not optimisations here, they are the gate. A
reduced fold should target a peak **under ~10 GB** to run beside capture with the page cache intact.

**Capture is not what is squeezing the box, and that is the load-bearing finding for the design.** The
daemon's high-water mark is 89 MB — 0.6 % of RAM — so we do not need to schedule folding around
capture's memory at all; the whole 12.9 GB is available to it. The interesting constraint is CPU
contention and I/O, not co-residency, and both measure comfortable (78.9 % idle, 128× disk headroom).

⚠️ **THE 8 GB PREMISE DOES NOT DESCRIBE THIS BOX.** The brief designs against "8 GB RAM, alone";
vigil measures 15.4 GB. Two readings are possible and they lead to different designs, so this is
recorded rather than resolved here: either the 8 GB refers to FUTURE production hardware (the
`HP 800 G3 mini` / `MINIX Z100` choice still open in `VIGIL-OFFLOAD-AND-RETENTION`), in which case the
headroom is *worse* than measured and the under-10 GB target becomes an under-5 GB one; or it is a
stale assumption about this machine, in which case there is ~60 % more room than the plan assumes.
**Which box the requirement targets is an owner question, and the P1/P2 sizing depends on the answer.**

**ANSWERED 2026-10-25 (Heron, rig): the question no longer reaches a design, and the measurement says
so without the owner's word.** No constant in the tree states the box's RAM. `planConcurrency` in
`tools/trio-batch.mjs` reads `os.freemem()`, `os.totalmem()` and the unit's own cgroup ceiling at run
time, and `hostBudgetFrom` keeps the smaller of free memory and total minus the 2 GB reserve. The
shipped `capture-host/systemd/tepna-fold.service` then carries `MemoryMax=4G`, and `budgetFromFence`
keeps the smaller of host budget and fence, so the fence is the tighter number on BOTH hosts: 3.5 GB
after the coordinator's reserve, which `jobsFromBudget` turns into ONE child either way. One child
peaks at 1.61 to 2.68 GB over the four real box nights P0 measured, so it clears a 4 GB fence under
both readings.

Four known answers in `trio-batch.mjs --selftest` pin it: an 8 GB host budgets 6 GB, the measured box
budgets 13 GB, and each plans one child under the shipped fence. The P1 and P2 sizing this section
makes conditional therefore has no live dependent. What remains of the question is a PROCUREMENT one
and it belongs to `VIGIL-OFFLOAD-AND-RETENTION`, where the hardware choice sits. Residue row
`2026-09-06-folding-brief-assumes-8gb` reads this as its answer.

- **P1 — per-fragment sequencing in trio-batch** (if P0 blames concatenation): feed each parser only
  its own fragment file, release between; peak drops from whole-night to largest-fragment. No DSP
  contract change.
- **P2 — typed-array columns inside the DSP parse path** (only if P0 demands): the real ~10× win if
  row objects dominate, but it touches browser-shared modules → re-bundle + provenance regen + equiv
  gates. Not started without P0's evidence.
- **P3 — vigil rails**: the fold unit (systemd, `MemoryMax`, schedule-after-capture, capture
  `OOMScoreAdjust` protection), plus on-box QC already present. Route A (dev-box fold post-pull)
  stays the interim until P0–P2 land, then becomes the redundant copy, not the dependency.

## Done when

Acceptance 1–4 hold on vigil itself: a scheduled on-box fold of a real night completes under the
budget with capture running, and the produced node-exports byte-match the dev-box fold of the same
night (volatile keys aside).

VERIFIED-BY capture-host/tests/test_fold_unit.py#test_the_fold_is_capped_at_the_briefs_own_pre_stated_bar
