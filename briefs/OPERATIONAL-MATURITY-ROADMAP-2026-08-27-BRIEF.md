<!--
  OPERATIONAL-MATURITY-ROADMAP-2026-08-27-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** DONE — 2026-12-23 (**The owner closed this charter on 2026-12-23, with its limits stated.** The ruling block under §14 holds the basis and the limits. The owner kept this charter open for §13 and §14 on 2026-09-06. §13 has its answer since 2026-09-15, and the evidence block under §14 answers §14.) · **Residue:** 2026-09-15-capture-rss-step-plateau · Previously: PROPOSED (re-verified 2026-09-25, Kestrel triage, docs only: §17 stands at 13 of 18 — no commit since #2551 has touched this brief, and the five open boxes are unchanged on `origin/main`: 7 device-identity is still HALF (renumbering tested, reboot survival not), 8 `O2RING-AUTONOMOUS-HARVEST` is still PROPOSED, 9 `CPAP-ACQUISITION-HARDENING-AUDIT` is still PROPOSED, 16 long-run is still PARTIAL, 17 has no box evidence. What DID change: box 17 now has a MECHANISM — the SOLID-NIGHT programme (`SOLID-NIGHT-2026-09-23-BRIEF.md`, IN-PROGRESS; `capture-host/solid_night.py` #3037 emits a nightly `tepna.verdict/1`) is exactly the witnessed hardware validation §17 gates on, with an exit at 14 consecutive solid nights; night 1 is 2026-09-24. So §13/§14 are no longer "untouched" in the sense of unscheduled — they are what that programme measures nightly, and this charter's remaining ticks come from ITS verdicts, not from a rig session. Parked 2026-09-05 — 🟢 **OWNER RULING 2026-09-06 — the §15 NULL RESULT DOES NOT CLOSE THE CHARTER; it stays OPEN for §13/§14.** Asked directly and answered: the audit establishes that every mechanism the roadmap proposes has an implementation, NOT that the system is unattended-ready, and whether those implementations hold over 72 unattended hours is exactly §13 (resource budget) and §14 (long-run behaviour) — untouched, and box-bound. **Owner:** Heron, on vigil, when the box is free; deploys there stay owner-authorized. Prior drain stamp, Magpie. This is the owner's verbatim charter, not a work-plan a session executes: its §1 audit and §15 ranking were executed in `OPERATIONAL-MATURITY-AUDIT-2026-08-27-BRIEF.md` and returned a NULL RESULT — all eight priorities already implemented, nothing ranks P0/P1, so under §15 the correct action is to build nothing. What the charter still owes is §13/§14 (resource budget, long-run tests) and §17's witnessed hardware validation, all of which need the box. **Owner:** the owner, for whether the null result closes the charter or §13/§14 re-open it; Heron for the box runs. **Next step:** none a rig session can schedule; the §17 checkboxes are ticked only from box evidence) · **§17 ticked 2026-09-15 (Kestrel, owner-directed): 13 of 18, each with its evidence inline; boxes 7, 8, 9, 16, 17 left OPEN with reasons. A tick means the TREE carries it, never that 72 unattended hours demonstrated it — 16 and 17 are the charter's actual gate.** · **Created:** 2026-08-27 · **Owner-issued directive** (verbatim charter, relayed via the coordinator session; received complete, no truncation) · **Children/interlocks:** `O2RING-AUTONOMOUS-HARVEST-2026-08-26-BRIEF.md` (§10 preserves it), `OXYII-DAT-AUTO-HARVEST-REFINEMENT-2026-08-24-BRIEF.md`, `CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23-BRIEF.md` (§11's ground), the AS11 session-detection line, `CAPTURE-HOST-UNWIRED-MACHINERY-FOLLOWUPS-2026-08-15-BRIEF.md` · **Distinct from:** `STRATEGIC-PRIORITIES-2026-08-26-BRIEF.md` (competitive agenda) and `MEASUREMENT-PROVENANCE-ROADMAP-2026-08-26-BRIEF.md` (measurement layer) — this one is the OPERATIONAL/RELIABILITY umbrella · **Affects:** `capture-host/` orchestration, resource ownership, recovery, health telemetry · **RE-VERIFIED 2026-11-04 (Osprey), tree-only: the §17 tally is unchanged, and it is the same five items.** Two of the five wait on briefs that are themselves still PROPOSED (`O2RING-AUTONOMOUS-HARVEST-2026-08-26`, `CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23`), and the other three want box evidence rather than code. So the roadmap cannot move from the tree, and a tree-only pass can only re-affirm it.

# Operational maturity roadmap — an unattended, self-recovering, multi-device instrument

## Coordinator preamble (not part of the charter)

- Charter received COMPLETE 2026-08-27 ~00:30 EDT, verbatim below. Twin-check performed before
  filing (doc-search, the 08-24-brief lesson): no supersession — the named siblings answer
  different questions.
- **This is the umbrella; the audit (§1) is the first deliverable and much of it already EXISTS in
  the children** — the OXYII architecture map, the CPAP hardening audit, the delta map on the
  O2Ring charter, the unwired-machinery followups. §1's five-way classification is a CONSOLIDATION
  over those, not a fresh read.
- **Sequencing:** the O2Ring charter's overnight build completes first (in flight now). §13's
  measurements and §14's long-run physical tests need the box (returns ~2026-08-28). §15's ranking
  gate (P0–P4, implement P0/P1 only) is the anti-overbuild control and binds every implementer.
- Lane: Vigil box leads (capture-host); coordinator holds the §17 acceptance skeleton.

---

## THE CHARTER (owner's text, verbatim)

OBJECTIVE

Perform a focused architecture audit of current Tepna and implement the highest-value operational
improvements needed to make Tepna an unattended, self-recovering, multi-device acquisition system.
This is NOT a request to redesign Tepna or add features for the sake of feature count. The
objective is: REAL DEVICES → AUTONOMOUS ACQUISITION → RESOURCE-AWARE ORCHESTRATION → RECOVERY →
VERIFIED ARTIFACTS → ACQUISITION EVIDENCE → DEX / INTEGRATOR. The system should increasingly
behave like a reliable scientific instrument rather than a collection of scripts that happen to
work.

### 1. AUDIT CURRENT TEPNA BEFORE CODING

Read the current HEAD in detail. Map the existing implementations for: O2Ring · CPAP/AS11 · H10 ·
Verity · PPS/clock · BLE adapters · capture sessions · acquisition evidence · artifact storage ·
`.dat` harvesting · reconciliation · retry/recovery · lifecycle/provenance · configuration ·
execution-witness telemetry · resource ownership. For every proposed improvement determine:
ALREADY IMPLEMENTED · PARTIALLY IMPLEMENTED · IMPLEMENTED BUT NOT WIRED · MISSING · NOT NEEDED.
Do not duplicate existing functionality.

### 2. PRIORITY #1 — AUTONOMOUS RECOVERY

Make recovery a normal operating mode. Identify every important failure boundary: BLE disconnect ·
adapter failure · device disappearance · host reboot · process restart · partial transfer ·
corrupt artifact · stale temporary artifact · timeout · competing acquisition · device state
transition during an operation. For each one define: detection · safe state · retry policy ·
backoff · maximum attempts · recovery path · evidence. The system should converge toward the
correct state rather than require manual intervention. Do not create infinite retry loops.

### 3. PRIORITY #2 — ACQUISITION RESOURCE MANAGER

Audit all shared resources: BLE adapters · BLE connections · CPU · RAM · disk I/O · network ·
timing/PPS resources. Determine which operations can safely execute concurrently and which require
exclusive ownership. Implement the smallest useful resource-management layer. Examples: O2Ring
harvest must not disrupt CPAP capture · a BLE reconnect should not steal an adapter from another
active acquisition · a large artifact operation should not starve real-time acquisition · critical
timing acquisition must have priority over housekeeping. Use explicit ownership/priority rather
than accidental ordering. Do not build a heavyweight scheduler unless the existing architecture
actually requires one.

### 4. PRIORITY #3 — OPPORTUNISTIC ACQUISITION

Make expensive operations conditional. Before initiating a connection or harvest ask: Is the
device present? Is the operation actually needed? Is the device in the required state? Is the
artifact likely finalized? Is another acquisition currently critical? Is enough deadline budget
remaining? Has this recording already been harvested? If the answer is uncertain: defer rather
than blindly connect. Use existing device evidence rather than arbitrary timers whenever possible.

### 5. PRIORITY #4 — UNIFIED DEVICE ORCHESTRATION

Evaluate whether Tepna needs a lightweight acquisition orchestrator above individual device
drivers. The orchestrator should coordinate. It should NOT absorb device-specific protocol logic.
Each device driver remains responsible for its own protocol and device-state interpretation. The
orchestrator is responsible for: scheduling · resource ownership · lifecycle · recovery ·
prioritization · coordination.

```
             ACQUISITION ORCHESTRATOR
                /    /    \    \
             O2Ring CPAP  H10  Verity
                \    \    /    /
                 SHARED RESOURCES
                        │
                   CLOCK CONTRACT
                        │
               ACQUISITION EVIDENCE
```

### 6. PRIORITY #5 — DEVICE DISCOVERY AND STABLE IDENTITY

Audit whether device identity survives: reboot · BLE adapter renumbering · reconnect · temporary
disappearance · multiple similar devices. Never depend solely on dynamic identifiers such as
hci0/hci1 when a stable physical identity is available. The system should automatically rebind a
known device to its current transport representation. Unknown devices must not silently replace
known devices.

### 7. PRIORITY #6 — LONG-RUN HEALTH MONITORING

Add lightweight operational health telemetry. Track: acquisition uptime · last successful
capture · last successful harvest · BLE reconnect count · failed operations · deferred
operations · queue depth · stale sessions · artifact failures · clock health · resource
contention. The purpose is detecting silent degradation. A system that has technically been
running for 72 hours but has not actually acquired anything must be visibly unhealthy. Do not
create a generic monitoring platform. Keep this specific to Tepna acquisition.

### 8. PRIORITY #7 — SELF-HEALING WITH BOUNDS

Where safe, allow Tepna to recover automatically: reconnect BLE · restart a failed acquisition ·
retry a failed artifact · reconcile missed recordings · clean stale temporary state · rebind
adapters. But every recovery action must have: bounded retries · cooldown · observable reason ·
final failure state. Never let self-healing hide a persistent hardware failure.

### 9. PRIORITY #8 — ACQUISITION/ANALYSIS BOUNDARY

Audit every Dex input path. Ensure Dexes receive raw data + acquisition metadata + acquisition
evidence without having to reconstruct transport facts independently. Do not move scientific
algorithms into the orchestrator. Do not allow acquisition failures to silently become
physiological findings. Keep acquisition evidence separate from event evidence.

### 10. PRESERVE O2RING AUTONOMOUS HARVESTING

The O2Ring autonomous harvesting work should remain integrated with the roadmap. Ensure presence ·
connection · recording state · end detection · finalization · harvest · verification · commit ·
disconnect are separate observable stages. The periodic reconciliation poller remains the safety
net. Do not replace it with event-driven harvesting.

### 11. CPAP OPERATIONAL MATURITY

Audit CPAP acquisition for unattended operation. Verify: automatic startup · device discovery ·
adapter stability · therapy-state detection · stream ownership · disconnect recovery · session
termination · artifact persistence · restart recovery. Do not redesign CPAP scientific
interpretation. Focus on reliable acquisition.

### 12. EXECUTION-WITNESS REQUIREMENT

Every important autonomous path must distinguish: CODE EXISTS · CONFIGURATION ENABLED · SYSTEM
ARMED · EVENT OBSERVED · ACTION EXECUTED · SIDE EFFECT OCCURRED · ARTIFACT CREATED · ARTIFACT
VERIFIED · STATE COMMITTED. Tests must not be allowed to pass merely because a helper function
ran. Where possible, prove: trigger → production path → actual side effect.

### 13. RESOURCE-BUDGET AUDIT

Measure rather than guess. Determine actual: BLE connection count · connection duration · scan
duty cycle · CPU usage · RAM usage · disk throughput · network activity. Identify operations that
can interfere with real-time capture. Establish practical budgets only where measurements
demonstrate that budgets are necessary. Do not optimize hypothetical bottlenecks.

> ### MEASURED 2026-09-15/16 (Kestrel) — `tools/box-sample.mjs`, read-only ssh, 60 s cadence
>
> **538 samples across five process lifetimes**, including one uninterrupted 3.5 h night cycle with
> three devices connected. §13 says to establish budgets ONLY where measurement demonstrates one is
> necessary; exactly one is.
>
> | quantity | measured |
> |---|---|
> | **memory PEAK** (`VmHWM`) | **~760–769 MB**, reproducible across cycles · cgroup `memory.peak` 737.5 MB |
> | memory steady state, 1 device (day) | ~250–320 MB |
> | memory steady state, 3 devices (night) | ~420–500 MB |
> | CPU, daemon | 1.3–6.8 % idle/day · 12–15 % under a 3-device night |
> | BLE LE connections | 0–3 concurrent, `hci0` carrying all of them |
> | load average | 0.02–0.54 |
> | disk | 32 % of 233 G, flat across the window |
>
> 🔴 **THE ONE BUDGET THE MEASUREMENT DEMANDS: a `MemoryMax` must accommodate ~760 MB, NOT the
> steady state.** A cap sized from steady-state RSS would sit at roughly a THIRD of the startup
> transient and OOM the daemon on every start — the failure direction that kills the capture rather
> than merely wasting headroom. **No cap is set here**; box config is owner-authorized.
>
> ⚠️ **SAMPLED RSS UNDERSTATES THE PEAK BY 32 %** — the 60 s series' own maximum was 514.6 MB against
> a kernel `VmHWM` of 759.4 MB. A sampler cannot see a transient shorter than its cadence, so the two
> instruments answer different questions and neither replaces the other: **sampling for the SHAPE,
> `VmHWM`/`memory.peak` for the CAP.** Quoting either alone misleads.
>
> ⚠️ **NO LEAK.** The peak SATURATES (increments +580 → +47 → +33 → +2 → +11 → 0 MB) and then holds
> flat for hours, including across a load increase that raised steady state by ~40 %. RSS itself
> steps and plateaus and repeatedly comes DOWN — cumulative down exceeded cumulative up — which a
> leak cannot do. Three earlier framings of this same data were wrong and are withdrawn: a rate
> ("~39 MB/h"), an endpoint ("87 → 444 MB over 9.1 h"), and "the peak stops moving". Each was one
> number standing in for a curve; only the dense series with `VmHWM` separated them.
>
> ⚠️ **CYCLE LENGTH IS NOT A PROPERTY OF THE DAEMON.** `tepna-update.timer` fired 17:35:43 EDT against
> an `ActiveEnterTimestamp` of 17:35:48, and 4 stop/starts occurred in 6 h: restarts are
> **deploy-driven**, so a session landing PRs truncates the very series it is measuring. **A 72 h
> unattended run therefore requires a DEPLOY FREEZE, not merely a free box** — a constraint on §17.
>
> Not established: what allocates the ~580 MB startup transient (no attribution attempted); whether
> that transient recurs mid-cycle; behaviour beyond ~3.5 h. Residue:
> `2026-09-15-capture-rss-step-plateau` · `2026-09-15-capture-rss-peak-is-startup` ·
> `2026-09-15-capture-rss-peak-saturates`.

### 14. TEST LONG-RUN BEHAVIOR

Add tests for repeated operation, not only single success: 100 reconnects · repeated device
disappearance · repeated partial downloads · host restart during acquisition · poller/event
races · adapter renumbering · multiple simultaneous devices · long idle periods · repeated
recordings. Where feasible, perform long-running physical-box tests. The objective is to expose
failures that occur only after hours or days.

> **§14 BOX EVIDENCE — 2026-12-23 (Heron, with the read of Wren).** This block is not charter text. The owner accepted
> it as the answer to §14, in the ruling block below.
>
> **Software half.** `capture-host/tests/test_long_run_repeated.py` names the audit of the nine items. Eight had a
> test before it, and that file closed the ninth.
>
> **Physical half, read on the box on 2026-12-23.**
> - **Nights.** The run of SOLID nights is 26 nights long, from 2026-11-22 to 2026-12-17. The bar was 14. The night of
>   2026-12-18 is UNKNOWN, and the four nights after it are SOLID.
> - **Commands of a person in that run.** The sudo log holds six typed commands that stopped or started the daemon or
>   the box. On 2026-11-23 they were a stop and a start at 12:03 and a reboot at 18:14. On 2026-11-27 they were two
>   restarts, at 14:00 and 14:08. On 2026-12-11 the night-seal script restarted the daemon at 18:39. No typed command
>   stopped the daemon between 19:00 and 12:00.
> - **Requests through the page of the daemon in that run.** The same log holds 16 of them: ten deploys, five restarts
>   and one reboot. Four came before 06:00, on 2026-11-24 and 2026-12-14. The log does not say if a person or a program
>   asked. The box did not reboot on 2026-12-14. So the run had persons near it, and it was not unattended.
> - **The longest stretch with no command of a person to the daemon.** It went from 2026-12-05 11:37 to 2026-12-11
>   18:39, which is 151 hours. Its six nights are SOLID. The updater restarted the daemon in it, and the watchdog reset
>   the radio one time. A person typed four other commands in it. Two were for the fold service, and two were runs of
>   the night-seal script that changed nothing.
> - **Faults that the box repaired.** The watchdog reset the Bluetooth service for a wedged adapter 11 times from
>   2026-11-03 to 2026-12-23. Nine of these fell in the run of SOLID nights, two of them at 23:00 on 2026-12-13 and at
>   00:30 on 2026-12-14. After each one of the nine, the next check 30 minutes later found no wedge. No person took part.
> - **Daemon ends.** The capture daemon ended 280 times from 2026-11-03 to 2026-12-23. systemd recorded each end as
>   "Deactivated successfully". It recorded no failed exit and no scheduled restart. This count does not show the
>   radio faults, because a reset restarts the Bluetooth service and not the daemon.
> - **The longest process.** One daemon process ran for 75.0 hours, from 2026-11-19 04:35 to 2026-11-22 07:35. A radio
>   reset fell inside it, and the process went on. It covers three nights. 2026-11-19 and 2026-11-20 are SOLID. The
>   night of 2026-11-21 is FAIL, because the daemon dropped the chest strap as not worn.
>
> ⚠️ **Limits.** The question of the owner was 72 unattended hours. The one process that ran so long holds a FAIL night,
> so it does not answer the question alone. The box updates itself, so long processes are rare: 5 of about 290 ran for
> more than 24 hours, and the median is 1.8 hours. The run of SOLID nights covers the box and its restarts, not one
> process over many days.

> **OWNER RULING — 2026-12-23: the charter closes, with the limits stated.** This block is not charter text. The owner
> gave the answer to Kestrel at 23:39Z, and the board entry #21739 holds it. The answer covers boxes 8 and 16 of §17.
>
> **Basis.** The stretch of 151 hours from 2026-12-05 11:37 to 2026-12-11 18:39. The sudo log shows no
> command of a person to the daemon in it, and its six nights are SOLID.
>
> **Limits that stay true after the closure.**
> - **A person typed other commands in that stretch.** The sudo log shows them on 2026-12-06 and 2026-12-09, for the
>   fold service and for the night-seal script. None of them stopped the daemon.
> - **The one process of 75.0 hours holds a FAIL night.** So no single process shows 72 hours with only SOLID nights.
>   The stretch shows the box with its restarts, not one process.

### 15. DO NOT OVERBUILD

Do NOT automatically implement all roadmap items. After the audit, rank each proposed improvement:
P0 — correctness/safety problem · P1 — major unattended-operation gap · P2 — meaningful
reliability improvement · P3 — convenience · P4 — unnecessary complexity. Implement P0/P1 first.
If an existing mechanism already solves a problem adequately: KEEP IT.

### 16. SYNTHETIC GOLDENS

Do not make Synthetic Goldens the center of this roadmap. Use them where they naturally provide
regression coverage for: recovery · state transitions · resource conflicts · malformed
acquisitions · duplicate events. Production architecture must remain independent of the golden
system.

### 17. ACCEPTANCE CRITERIA (verbatim checkbox skeleton)

> **Ticked 2026-09-15 (Kestrel), owner-directed, 13 of 18.** ⚠️ **READ THE TICK BASIS BEFORE TRUSTING A
> TICK.** This header previously said the boxes tick *only from box evidence*. The owner directed a
> verification-and-tick pass, so each box below carries the evidence that ticked it and **the five that
> genuinely need the box are left UNTICKED with the reason** — a tick here means "the tree carries this",
> never "72 unattended hours demonstrated it". Structural/mechanism evidence and behavioural evidence are
> not interchangeable, which is the whole reason the original restriction existed.
>
> **State on 2026-12-23 (Heron):** box evidence now ticks 7, 9 and 17, and the ruling of the owner ticks 8 and 16. So
> all 18 have a tick. The next lines are the state of 2026-09-15.
>
> **The five open boxes are 7, 8, 9, 16, 17** — and 16/17 are the charter's real gate: the null result
> established that every mechanism has an implementation, NOT that the system is unattended-ready.

- [x] Current architecture is audited before modification. — **`OPERATIONAL-MATURITY-AUDIT` DONE 2026-09-15**, independently re-verified against main.
- [x] Existing functionality is reused rather than duplicated. — **§15 returned a NULL RESULT**: all eight priorities already implemented, so nothing was built to duplicate anything.
- [x] Important failure modes have explicit recovery behavior. — `keep_running` 21 · `backoff` 154, and the recovery is capped (see box 15).
- [x] BLE/resource ownership is explicit where necessary. — `offline_lock` 68 · `blocking_devices` 40 · `_set_active_adapter` 4.
- [x] Critical acquisition has priority over housekeeping. — `probe_justified` 9 · `pull_deadline` 24.
- [x] Expensive operations are initiated opportunistically. — `probe_justified` gates the expensive probe on justification rather than on a schedule.
- [x] Device identity survives adapter renumbering/reboots. — **Box evidence, 2026-12-23.** `ADAPTERHCI.csv` holds three radios over six reboots, from 2026-10-29 to 2026-12-20. Two of them exchanged their `hci` numbers at the reboot of 2026-11-03 and again at the one of 2026-12-20. The pin stayed on the same radio in each row of the file. That column compares addresses, so it cannot show which radio carried a link. The signal strength reads show it: `hcitool` answers only when the link is on the index that the daemon names. From 2026-11-03 to 2026-12-20 the daemon named `hci2`, and 283,428 of 283,436 rows of a connected device have a reading. Since 2026-12-20 it names `hci1`, and 16,666 of 16,669 have one. The archive has recorded files for the nights around each reboot. Before 2026-12-23 this box read: **HALF met, so left open.** Renumbering IS tested: `test_resolve_cpap_adapter_maps_a_MAC_to_the_CURRENT_hci` (`tests/test_as11_shadow_wire.py:144`), plus `resolve_hci` 42 · `is_expected_ring` 22. **"Survives reboots" is a behavioural claim with no box evidence** — a mechanism being present is not the mechanism holding across a reboot.
- [x] Autonomous O2Ring harvesting integrates with the resource model. — **Ticked by the ruling of the owner on 2026-12-23. Box evidence, 2026-12-23.** The brief is DONE by owner ruling of 2026-10-27. From 2026-12-09 to 2026-12-23 the not-worn trigger completed 29 pulls from the ring with no person. 13 of them brought a new file, and 16 found nothing new. Three pulls failed. When a pull failed, the log named the hourly poller as the backstop. ⚠️ The presence arm is off on the box, and no coexistence matrix ran. The rows `2026-10-27-o2ring-attended-ring-night-owed` and `2026-10-27-o2ring-passive-scan-before-coexistence` hold that part. Before 2026-12-23 this box read: **`O2RING-AUTONOMOUS-HARVEST-2026-08-26-BRIEF.md` is still PROPOSED.**
- [x] CPAP acquisition can recover without manual intervention where safe. — **Tree and box evidence, 2026-12-23.** `CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23-BRIEF.md` is DONE: tests back its 12 invariants. On the box the harvest settles its debt at each daemon start with no person. ⚠️ The one live session with a lifecycle file had no fault. Tests alone show the recovery of a broken live stream. Before 2026-12-23 this box read: **`CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23-BRIEF.md` is still PROPOSED**; its §7 recovery model is settled, but the brief is not closed.
- [x] Event-driven and reconciliation mechanisms converge safely. — reconciliation is present as the safety net across `acq_evidence.py` · `cpap_job.py` · `cpap_inventory_adapter.py` · `oxy_restart.py` (141 mentions).
- [x] Acquisition evidence remains authoritative. — **`ACQ-EVIDENCE-CONTRACT-2026-08-24-BRIEF.md` DONE 2026-08-26.**
- [x] Dex scientific logic remains unchanged. — ⚠️ **ticked STRUCTURALLY, and the naive check would have been WRONG.** The DSPs have changed a great deal since 2026-08-27 (`ecgdex-dsp.js` 16 commits, `ppgdex-dsp.js` 15, `integrator-dsp.js` 9, …), so "no DSP changed" is false. What holds is that **§15's null result means nothing was built under this roadmap**, and the §13/§14 work is `capture-host/` (Python) and `tools/` — neither is inlined into any Dex bundle, so it cannot move a `computeHash`. Those DSP commits descend from other work units.
- [x] Operational health is observable. — `link_epoch` 71 · `last_sample` 12 · `data_stale_sec` 5.
- [x] ENABLED / ARMED / EXECUTED / COMMITTED remain distinguishable. — `ENABLED` 13 · `ARMED` 36 · `EXECUTED` 2 · `COMMITTED` 76, plus `VERIFYING` 19 as a separate observable stage.
- [x] Recovery is bounded and cannot loop forever. — capped in every path: `min(backoff * 2, 300)` (`capture.py` `run_polar`), `_RECONNECT_BACKOFF_CAP_S` (`capture.py` `_RECONNECT_BACKOFF_CAP_S`), `BACKOFF_MAX` (`cpap_live.py:25`), `backoff_cap` (`settings_schema.py` `power.reconnect_backoff_cap_sec`).
- [x] Long-run/restart/race behavior is tested. — **Ticked by the ruling of the owner on 2026-12-23.** Both halves have evidence, in the block under §14. The basis is the stretch of 151 hours. ⚠️ One process ran for more than 72 hours, and it holds a FAIL night. Before 2026-12-23 this box read: **PARTIAL.** The software half is real (50 write attempts under `ENOSPC` in `test_resource_orchestration.py`, 1000 in `test_cpap_acq.py`, 120 in `test_link_distress_wire.py`). The **physical half is not started**, and §14's own objective is "failures that occur only after hours or days", which no unit test reaches. ⚠️ A grep count over-reads this: `bytes(range(60))` is a payload, not 60 reconnects.
- [x] Physical hardware validates the most important autonomous paths. — **Box evidence, 2026-12-23.** `SOLID-NIGHT-2026-09-23-BRIEF.md` is DONE: its bar of 14 consecutive SOLID nights fell on 2026-12-05, on the real devices. Before 2026-12-23 this box read: **No box evidence.** This is the charter's gate.
- [x] No unnecessary framework or abstraction is introduced. — P#4's claim is an ABSENCE and it still holds: **0** `class *Manager`, **0** `class *Orchestrator`, **0** `Semaphore` in `capture-host/`.

### FINAL DESIGN PRINCIPLE

Do not make Tepna "bigger." Make it harder to break. The ideal result is a capture box that can be
left running unattended and will: discover devices → acquire simultaneously → coordinate shared
resources → recognize state changes → harvest when appropriate → recover from transient failures →
verify artifacts → preserve provenance → reconcile anything missed → report when something
genuinely requires attention. The system should fail SAFE, recover AUTOMATICALLY when safe, and
make every important autonomous action auditable. Implement only the smallest changes necessary to
move current Tepna toward that behavior.

**CHARTER COMPLETE — received in one delivery 2026-08-27; nothing invented, nothing omitted.**

VERIFIED-BY capture-host/tests/test_long_run_repeated.py#test_repeated_disappearance_neither_accumulates_nor_pins_a_stale_index
