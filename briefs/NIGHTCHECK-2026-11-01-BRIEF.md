<!--
  NIGHTCHECK-2026-11-01-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
  Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
  project root, or http://www.apache.org/licenses/LICENSE-2.0
-->
**Status:** DONE — 2026-11-29 · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** Each §3.x tick rests on box-local evidence that the repo cannot show: no committed artifact records the approval, the dry run, the report, the timer or the board post, and the script stays off `capture-host/` by this brief's own design. §5.2's two rows are both in the ledger and both read closed, where the lane cited one. The move item stays owner-gated. · ✅ **MOVED 2026-11-29 (§6):** the repo half of §5.1 landed — `capture-host/nightcheck.py` under the capture-host gate, synthetic fixtures under its coverage floor, with the nine verdicts valid under both halves of the contract. The box copy and its timer are UNTOUCHED: pointing them at the deployed tree is a deploy, and a deploy on vigil is owner-authorized. · **Created:** 2026-11-01

# An automatic morning check reads each capture night against nine criteria

**What this is.** The owner asked for automatic checks of the 2026-11-01 night, after the box evening
of `BOX-EVENING-2026-10-26-BRIEF.md`. Kestrel and Wren proposed five checks on the board (thread 7,
#2837). The owner added four more on 2026-11-01. This brief states the nine criteria and records each
result.

## 1 · Scope

A read-only script on the capture box reads one night. The window runs from 18:00 on the night date
to 07:30 on the next day, in box local time. The script reads the capture journal, the system
journal, the watchdog log and the night folders. It writes one report and one `tepna.verdict/1`
object per check, under the Wren home folder.

The script writes nothing under the box system paths. It needs no `sudo`, and it restarts no unit.
A one-shot systemd user timer starts it at 07:30. Wren reads the report at resume and records it in
§4.

The script stays box-local for this unit. It reads box-local logs that no committed fixture holds.
A move into `capture-host/` needs synthetic fixtures and the capture-host gate (§5, open item 1).

## 2 · The nine criteria

The criteria come before the data. No threshold below comes from the night it judges.

| # | gate | reads | PASS when |
|---|---|---|---|
| 1 | `nightcheck-radioclock-census` | `*_RADIOCLOCK.csv` sidecars | each Polar device has a sidecar with rows |
| 2 | `nightcheck-radio-anchor-spread` | sidecar frame-change rows | robust spread below 2 ms for each Polar device |
| 3 | `nightcheck-quiet-restart` | capture journal | no `sensor offline` alert within 10 min after a daemon start |
| 4 | `nightcheck-idle-off-mid-pull` | capture journal | no `night ended` alert within 5 min after an idle-off inside a pull |
| 5 | `nightcheck-rtc-push-time` | capture journal | each `RTC pushed to host` stamp within 2 s of its log time |
| 6 | `nightcheck-coverage-census` | night folders | each worn device has stream files with a last write in the window |
| 7 | `nightcheck-watchdog-false-restart` | watchdog log, capture journal | no watchdog restart within 35 min after an offline-recording op or a ring pull |
| 8 | `nightcheck-update-restart` | system journal | no auto-update restart from 21:00 to 07:00, unless its own update run wrote a charger links line or `box is idle` |
| 9 | `nightcheck-h10-connect-rate` | capture journal, system journal | fewer than 20 H10 connect timeouts in each clock hour, counted from the occurrence number of each line; UNKNOWN when a run reached occurrence 9, or when the run at the window start wrote no line |

Notes on the criteria:

- **2026-12-24 (#8814):** the population of checks 1, 2 and 6 changed. §6.6 states the present rule.
- Check 2 takes `d = last_sensor_ns/1e6 − anchor_us/1e3` on each frame-change row. It takes each
  residual against a running median of width 21. The spread is 1.4826 × MAD of the residuals.
- The spread bands come from `RADIO-CLOCK-SIDECAR-2026-09-07`: below 2 ms reads as a radio clock,
  2 ms to 50 ms as a jitter aid, and above 50 ms as no use.
- The ring writes no sensor stamp, so check 2 reads the Polar devices only.
- Checks 3, 4 and 7 to 9 are owner additions or witnesses for open residue rows.

| check | why |
|---|---|
| 3 | a second witness for #4224 |
| 4 | evidence for row `2026-11-01-ring-idle-off-mid-pull-sends-a-false-night-ended` |
| 5 | the 2026-11-01 05:43 push carried the pre-DST offset (§4.1) |
| 7 | the 2026-11-01 15:00 watchdog restart (§4.1) |
| 8 | owner addition: auto-update restarts in worn hours |
| 9 | owner addition: H10 connect failures |

## 3 · Acceptance

- [x] The owner approved the timer and the nine checks (2026-11-01).
- [x] A dry run on the 2026-10-31 night emits nine verdict objects and a report (§4.1).
- [x] The report carries no serial, no address and no device file name.
- [x] The timer runs on 2026-11-02 at 07:30 and reads the 2026-11-01 night (§4.2).
- [x] Wren posts the result to Kestrel on the board.

## 4 · Results

### 4.1 · Dry run on the 2026-10-31 night (run 2026-11-01, 3.9 s, 65 MB peak)

That night ran the build before #4224. Check 3 fails by construction on that build, so the dry run
tests the script, not the fix.

| # | status | measurement |
|---|---|---|
| 1 | PASS | Sense 39288 rows, 17:21 → 05:42 · H10 130546 rows, 22:40 → 05:44 |
| 2 | FAIL | Sense 158.227 ms over 39168 frame changes (no use) · H10 26.114 ms over 130544 (jitter aid) |
| 3 | FAIL | 8 of 8 daemon starts sent 3 `sensor offline` alerts each; 26 in the window |
| 4 | PASS | 7 pulls, 2 idle-off lines, 0 inside a pull |
| 5 | FAIL | 1 of 3 pushes off: 05:43:05 pushed 06:43:05 (Δ +3600 s) |
| 6 | PASS | ring, H10 and Sense streams each have a last write from 05:43 to 05:44 |
| 7 | NOT_APPLICABLE | no watchdog restart in the window |
| 8 | FAIL | 2 of 8 auto-update restarts at 05:50 and 06:01, with no links line |
| 9 | PASS | peak 18 H10 connect timeouts in one hour (20:00) |

Findings from the dry run and the same day:

1. **RTC push after DST.** The daemon process that started before the 02:00 DST change kept the EDT
   offset. At 05:43:05 EST it set the ring 1 h ahead. Each push after the 07:01 restart matched its
   log time.
2. **Watchdog restart for an explained silence.** At 15:00 the watchdog restarted the daemon. The
   ring and the Sense had no sample for about 1750 s. The Sense was in an offline-recording op, and
   the ring was off the finger. The connected-but-silent rule reads neither state.
3. **U6, first night.** Check 2 gives one night of the U6 radio-anchor read for
   `DEVICE-TIME-HANDLING-2026-10-29`. Neither Polar device reads in the radio band. One night does
   not decide U6.

Wren proposes residue rows for findings 1 and 2. Kestrel sequences them. The watchdog script is a box
file, so a change to it is the owner's call.

### 4.2 · The 2026-11-01 night (timer run 2026-11-02 07:30:03)

The timer ran on time and emitted nine verdict objects and a report. The window is 11-01 18:00 to
11-02 07:30.

| # | status | measurement |
|---|---|---|
| 1 | PASS | Sense 30458 rows, 19:55 → 04:09 · H10 95768 rows, 22:15 → 04:11 · ring 193976 rows, 22:19 → 07:29 |
| 2 | FAIL | Sense 156.929 ms over 30257 frame changes (no use) · H10 19.133 ms over 95767 (jitter aid) · the ring has no sensor clock |
| 3 | PASS | 7 daemon starts, 0 `sensor offline` alerts in the window |
| 4 | PASS | 12 pulls, 15 idle-off lines, 1 inside a pull, no night-ended alert after it |
| 5 | PASS | 5 of 5 pushes at Δ 0 s |
| 6 | PASS | ring, H10 and Sense streams each have a last write from 04:09 to 04:11 |
| 7 | NOT_APPLICABLE | no watchdog restart in the window |
| 8 | FAIL, PASS after the fix | 6 auto-update restarts: 4 with charger links only, 2 at 05:04 and 06:02 after `box is idle` |
| 9 | PASS | peak 18 H10 connect timeouts in one hour (06:00) |

Findings:

1. **#4224 holds on a real night.** Seven daemon starts sent no `sensor offline` alert. The dry run
   on the night before #4224 counted 26.
2. **RTC push.** All five pushes matched the host time. This night had no DST change, so it does not
   test finding 1 of §4.1.
3. **Check 8 had a defect.** The script read the clock and the BLE links line only. Before the
   05:04 and 06:02 restarts, the update script logged `box is idle`. The H10 and the Sense last wrote
   at 04:11, and the ring at 04:13. So the update path deferred correctly, and the FAIL is false.
   Wren fixed the script on 2026-11-02: a restart after `box is idle` does not count. A rerun on this
   night gives PASS for check 8. The rerun reads the files as they were after 07:30, so this section
   takes only check 8 from it.
4. **The dry run had the same defect.** It explains the 05:50 and 06:01 FAIL in §4.1.
5. **U6, second night.** The Sense reads 157 ms and the H10 reads 19 ms. Both nights give the same
   bands, and neither Polar device reads in the radio band. Kestrel decides if two nights are
   enough for U6.

## 5 · Open items

- [x] **1.** Move the script into `capture-host/` with synthetic fixtures, if the owner wants the
      check kept. Discharged 2026-11-29 (§6). The repo half only — the box still runs its own copy.
- [x] **2.** Log the two proposed residue rows from §4.1 when Kestrel sequences them. Both rows were
      already in `briefs/RESIDUE.md` and both read closed at the 2026-11-04 triage.

## 6 · The move into `capture-host/` (2026-11-29)

The check ran box-local for a month under the Wren home folder, where no committed fixture could
reach it and no gate could run it. It is now `capture-host/nightcheck.py`, with
`capture-host/tests/test_nightcheck.py` beside it: 91 tests, 100 % statement and branch coverage
under `capture-host/check.sh`, and a row in `tools/verdict-adoption.json` whose `emits.cmd` the
adoption gate runs on every push.

**The nine criteria did not change.** What changed is the shape, and three things the move found.

### 6.1 · The shape

Every check is now a pure function over already-read input — journal rows, sidecar reads, file stats,
watchdog lines. The box script computed all nine at module import from the live journal, so importing
it was running it, and nothing could be tested without the box. The readers that touch the box are
six named functions, and `--sample` / `--sample-json` run the identical nine checks over synthetic
input.

### 6.2 · Three verdict shapes the contract refuses, emitted nightly for a month

The box script hand-built its objects. `verdict.make` validates them, and it refused all nine:

| shape | where | why it is refused |
|---|---|---|
| `producedBy.commit: null` with no `commitReason` | all nine | absence must say why (§∅) |
| `criterion.direction: "lt"` | checks 2 and 9 | the contract has four directions, and `lt` is not one |
| a null `result` on `NOT_RUN` | check 2 on the 2026-11-01 night | a NOT_RUN carries `result: null`, and check 2 carried neither shape |

Nothing read the objects back, so nothing said so. Check 9's rule is restated as its exact integer
equivalent (`lte 19`, since a count per hour is an integer); check 2's is restated as the decision it
actually makes — no Polar device outside the radio band — because the band boundary is strict and the
contract has no strict-less direction.

### 6.3 · Check 1 published a denominator its own criterion did not use

Its criterion is "each Polar device has a sidecar with rows", with the threshold in DEVICES. The box
script published `checked = eligible = len(files)` beside it, so the equality was unfalsifiable: a
night with two sidecars for one device and none for the other read `2 of 2`. It now counts devices, a
sidecar with zero rows counts as no sidecar, and a config with no Polar device reads NOT_APPLICABLE
instead of a PASS over nothing.

### 6.4 · What the port reproduces on the real 2026-11-01 night

Run on the box against the live journal (5,283 capture rows, 68,246 system rows) and compared to the
box script's own recorded verdicts:

| check | box, 2026-11-02 | port, 2026-11-29 | reading |
|---|---|---|---|
| 3 · quiet restart | PASS 7/7 | PASS 7/7 | identical |
| 4 · idle-off mid pull | PASS 12/12 | PASS 12/12 | identical |
| 5 · RTC push | PASS 5/5 | PASS 5/5 | identical |
| 7 · watchdog | NOT_APPLICABLE 0/0 | NOT_APPLICABLE 0/0 | identical |
| 9 · H10 connect rate | PASS 13/13 | PASS 13/13 | identical |
| 8 · update restart | FAIL, 2 in worn hours | PASS, 0 | the port matches Wren's FIXED rerun (`2026-11-01.rerun-check8.verdicts.json`, PASS 6/6, `in_worn_hours: 0`), not the defect of §4 finding 3 |
| 1 · sidecar census | PASS 3/3 files | PASS 2/2 devices | the §6.3 denominator fix |
| 2 · anchor spread | FAIL, H10 n=95767 spread 19.133 | FAIL, H10 n=199113 spread 18.988 | same status, same bands. The arithmetic is IDENTICAL: the box script's own check-2 code, run over today's bytes, gives 199113 / 18.988 too |
| 6 · stream census | PASS 26 files | PASS 17 files | the same mtime selection over changed bytes |

**The three that differ all differ for one reason, and it is a finding, not a port defect: checks 1,
2 and 6 select their input BY MTIME, so a re-run after any later touch reads a different population.**
The night's five sidecars were rewritten on 2026-11-03 between 04:15 and 04:20 — the H10 file now
holds 199,116 lines where the box read 95,767 frame changes — and the stream census fell from 26
files to 17. §4 finding 3 already noted that a rerun "reads the files as they were after 07:30"; the
measurement here is that the bytes themselves moved. A night-scoped check that re-reads by mtime
cannot be re-run for the same answer, and nothing in the three verdicts says so.

### 6.5 · What is NOT done

- The box still runs `~/wren-nightcheck/nightcheck.py` and its own 07:30 timer. Pointing them at the
  deployed tree, and retiring the box copy, is a deploy on vigil: **owner-authorized only** (§7).
- The mtime selection of §6.4 is unchanged here, so the three night-scoped checks still cannot be
  re-run for the same answer. A capture-stamp window instead of an mtime window is the fix, and it
  moves a pre-stated criterion, so it is a separate unit.

### 6.6 · The population of checks 1, 2 and 6 (2026-12-24, #8814)

The table in §2 keeps the text of 2026-11-01. These rules of `capture-host/nightcheck.py` replaced a part of it:

- **Check 6** counts devices, not files. Each device of the config must have a stream file that holds
  bytes, unless the config marks it `optional: true`. A device with no such file gives SHORTFALL. Before,
  one file of the ring gave PASS for a night with no chest strap file.
- **Checks 1 and 2** leave out an `optional` device that has no sidecar. Check 2 gives FAIL when
  a device reads above the band. With no such device, it gives SHORTFALL when it judged one Polar device
  and could not judge another.
- **Check 4** also reads the line `stored-session pull was abandoned` as the end of a pull.
- **A sidecar that does not read** gives NOT_RUN for checks 1 and 2, and the other seven checks run.
  Before, one bad byte stopped the run with no report.

These rules are in the repo copy. This note does not say which copy the box runs (§6.5).
