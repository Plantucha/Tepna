<!--
  EDGE-SETTLE-FLOOR-2026-10-18-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
  Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
  project root, or http://www.apache.org/licenses/LICENSE-2.0
-->
**Status:** DONE — 2026-12-17 · **Created:** 2026-10-18 · **Residue:** 2026-10-20-edge-settle-floors-pool-fold-rejected-nights

# Edge-settle floor: one fixed settle time per sensor, one common start for fusion

## 1 · The ruling

The owner ruled on 2026-10-17 (EDT). A sensor's signal is not clean at the start and the end of a session. The suite starts its compute when the last sensor has settled, and stops when the first sensor stops being clean. The owner agreed to the plan in §3 with "i agree, write it up".

Rule 0: `session start end transient settle trim common overlap window across sensors` → `docs/EVENT-LEXICON.md`, `OXYDEX-PB-DETECTOR-2026-08-09-BRIEF.md`, `WEARABLE-SYNC-2026-07-31-BRIEF.md`, `capture-host/nightqc.py`, `PPGDEX-ALGORITHM-DEEP-DIVE-2026-07-21-BRIEF.md` §1.5. No prior work sets a settle floor for every node.

## 2 · What exists today

| node | edge handling on main, 2026-10-18 |
|---|---|
| OxyDex | `trimSensorWarmup` trims a frozen placeholder run at each edge. It is adaptive; 0, 8 and 25 s are seen. |
| ECGDex | Only the HR correlation skips the first 60 s (`ecgdex-dsp.js`, the electrode-settling lead-in). Every metric reads the whole record. |
| PpgDex | Nothing. Polar advises to ignore the first seconds, because the autogain steps at the start. |
| fusion | `tools/trio-batch.mjs` and `tools/pat-three-corner.mjs` cut the legs to their three-way overlap. They do not remove settling. |

## 3 · The measurement

`tools/edge-settle.mjs` (#3620) measures the settle time per sensor and edge from the trio node exports. A bin is 10 s. The settle point is the first or the last 60 s run of clean bins. An edge over 600 s is late wear, not settling: the tool counts it and leaves it out of the distribution.

The population is the **90 nights the fold folded**, read from each night's own `.trio-stamp`, run on 2026-10-20. Values are seconds.

The first run of this table, on 2026-10-18, walked all 147 night directories under `uploads/trio`. 57 of those are nights the fold REJECTS. They keep the exports of whenever the night last passed. The floors therefore pooled two code eras, which residue `2026-10-20-edge-settle-floors-pool-fold-rejected-nights` logged.

Two of the six floors move when the run reads the stamp. PPG start p95 is 270 s, not 280 s. O2Ring end p95 is 50 s, not 40 s.

`tools/edge-settle.mjs --all-nights` still reproduces the 2026-10-18 numbers exactly.

| sensor | edge | n | p50 | p90 | p95 | max | late wear |
|---|---|---|---|---|---|---|---|
| ECG | start | 90 | 0 | 110 | 140 | 520 | 0 |
| ECG | end | 82 | 10 | 170 | 210 | 300 | 8 |
| PPG | start | 81 | 30 | 210 | **270** | 390 | 9 |
| PPG | end | 80 | 30 | 230 | 260 | 460 | 10 |
| O2Ring | start | 90 | 0 | 40 | 60 | 100 | 0 |
| O2Ring | end | 89 | 0 | 30 | **50** | 220 | 1 |

| device start spread, 90 multi-sensor nights | seconds |
|---|---|
| p50 | 143 |
| p90 | 1734 |
| max | 9501 |

The device start spread is larger than the settle time. So the common start must come from the start stamps of each night. The settle time itself can be a constant.

## 4 · The design

### 4.1 · A fixed constant per sensor, from p95

| sensor | start floor | end floor |
|---|---|---|
| ECG (H10) | 140 s | 210 s |
| PPG (Verity Sense) | 270 s | 260 s |
| O2Ring | 60 s | 50 s |

Reasons:

1. **Fixed, not per night.** A cut that each night measures on its own signal lets the data choose the data. Clean nights then keep more than noisy nights, and the rule alone cannot reproduce a result. A fixed rule gives the same cut for the same input.
2. **Per sensor, not one 300 s cut.** The sensors settle at different speeds. A single 300 s cut removes clean O2Ring and ECG data and buys nothing. The common start, not the cut length, aligns the windows (§4.2).
3. **p95, not the maximum.** The maximum (PPG 390 s, ECG 520 s) would remove minutes on every other night. The per-beat quality gate in each node already removes bad beats in the remaining 5 %.

### 4.2 · One common window in fusion

The owner asked whether different start times make the three-cornered hat lopsided. They do only if each leg starts its 5-min windows at its own point. So fusion uses one window for every leg:

- **Common start** = MAX over the sensors present of (`t0Ms` + start floor).
- **Common end** = MIN over the sensors present of (end `tMs` − end floor).
- Every leg starts its 5-min epoch grid at the common start.

A node opened alone has one sensor. It starts at its own `t0Ms` + start floor.

### 4.3 · The trimmed edge is coverage, not a seam

The owner's ruling of 2026-09-17 applies: a discontinuity refuses, a reduced coverage annotates. The floor reduces coverage. Each export keeps the full recording span. It adds the computed span and the floor that set it beside the metrics. It never writes a 0 or a null into the trimmed samples. The captured bytes stay as they are.

### 4.4 · The caveat

The floors come from the same nights that the hat analyses. This is acceptable for two reasons. The floor is a data-quality rule, not the quantity the hat tests. It is also the same constant on every night, so it cannot favour one result.

**This sentence was false when first written, and the measurement that made it true is §3.** The 2026-10-18 run pooled 57 nights the fold rejects, and the hat solves none of them. Reading `.trio-stamp` makes the population and the hat's population the same 90 nights. The claim now holds by construction, not by assumption.

## 5 · Done when

- [x] 1. One shared constant table holds the six floors. A comment names the source: this brief, 2026-10-20 and the 90 folded nights. `kernel-constants.js` is the candidate, because all 8 bundles carry it (`CLAUDE.md` §👥.3).
- [x] 2. ECGDex, PpgDex and OxyDex compute from `t0Ms` + start floor to end − end floor. OxyDex keeps `trimSensorWarmup`; the floor applies after it.
- [x] 3. Each export carries `recording.computeStartMs`, `recording.computeEndMs` and the floor values used. `recording.startEpochMs` stays the first valid sample.
- [x] 4. Fusion starts every leg's epoch grid at the common start of §4.2. Fusion here is `tools/trio-batch.mjs`, the Integrator and `tools/pat-three-corner.mjs`. *(2026-12-17. The batch fold gives one window to every node. The Integrator holds 5-min values and no beats, so it cannot cut a leg again. It pairs the epochs by their instant and states how far each leg stands from the common grid.)*
- [x] 5. A test plants an artefact at the start of each sensor. Each metric must not change with and without the artefact. *(Amended 2026-12-17. The item asked for 200 s on every sensor, and 200 s runs past the 140 s ECG floor and the 60 s O2Ring floor. The test plants 200 s on PPG and fills the floor on ECG and O2Ring, 139 s and 59 s. A control plants the same artefact past each floor, and the metrics move.)*
- [x] 6. A test plants three legs with different starts. All three epoch grids must start at the same `tMs`.
- [x] 7. Its `tools/regen-<node>-goldens.mjs` regenerates each moved fixture. `tools/verify-fixtures.mjs` re-verifies the corpus fixtures.
- [x] 8. `tools/edge-settle.mjs` runs in `npm run check` as a tripwire. A new device or firmware that settles slower turns its verdict red. The next unit then measures the floors again. *(2026-12-19. The floors made the check blind. It measured the settle time on exports that the floor already cut, so it measured the delay after the floor. The fold now measures the settle time on the whole record, before the cut, and writes it as `recording.edgeSettle.measured`. The check judges that number. A cut export without that number gives `NOT_APPLICABLE`, reason `floor-applied`, and never a `PASS`.)*
- [x] 9. `npm run check` exits 0. `Dex-Test-Suite.html?full` is all green.

**Correction, 2026-12-19.** The folds of items 3 and 4 did not hold the window. `export-schema.js` did not list `computeStartMs`, `computeEndMs`, `edgeSettle`, `epochGridStartMs` and `epochGridSource`, so the export scrub removed them from every fold. The floors and the common grid stayed, because the nodes apply them before the export. No reader of a fold built a common window, and no reader said so.

The list now holds the five keys. `tests/trio-fold-export-tests.mjs` folds a planted night of each node and fails on a key that the scrub removes with no stated reason.

The sigma of 18 nights fell by about half after items 2 and 4. A board note gave the common window as the cause. The cause is the common grid, because those 18 folds held no window.

**Measured again, 2026-12-19: the floors stay.** The first minutes after a floor are less clean than the middle of the night. The floors came from a clean run of 60 s, so a longer run can ask for a higher floor. This measurement tests that.

The rule came before the run. A higher floor is worth it only when the extra cut removes at least as many unclean bins as clean ones. The data are the 127 stamped nights that main held before the floors, with the bins of `tools/edge-settle-core.mjs`.

| sensor and edge | extra cut | unclean share of the cut | middle of the night | unclean removed per night | clean lost per night |
|---|---|---|---|---|---|
| ECG start | 140 to 320 s | 7.0 % | 4.4 % | 13 s | 167 s |
| ECG end | 210 to 690 s | 13.3 % | 4.4 % | 64 s | 416 s |
| PPG start | 270 to 540 s | 15.9 % | 4.0 % | 43 s | 227 s |
| PPG end | 260 to 990 s | 14.8 % | 4.0 % | 108 s | 622 s |

- The stretch after a floor is less clean, as the row said. No extra cut comes near the bar of 50 %.
- A longer run does not measure the settle time. With a run of 1200 s the ECG start reads 2160 s at the 95th percentile. That number counts a movement at any hour, and not the sensor that settles.
- The ring stays at its floors too. Its extra cuts hold 6.5 % unclean bins or less, and the middle of its night holds 7.1 %.
- **Not measured:** the change of RMSSD or SDNN under a higher floor.

**State, 2026-12-31: the floors stay, and the ECG question rests.** The settle tripwire failed for ECG on a newer and larger set of nights. One count then tested the change of code as a possible cause. It read the same 93 nights under the old code and under the new code.

- The ECG start and the ECG end pass under both codes. So the change of code alone does not cause the fail on these 93 nights.
- The count gives no cause for the other nights. Nobody compared those nights under both codes.
- No floor moves. A longer floor cuts good signal from the nights that pass.
- The newer nights stay closed for this question, and no timer runs the tripwire over all nights. CI runs the self-test of `verify:edge-settle` only, since #9671 took the folds out of git.

VERIFIED-BY tests/dex-tests.js#EDGE-SETTLE · no metric reads the settling edge, and the time base does not move

## 6 · Open

1. **GlucoDex, CPAPDex, MotionDex and HRVDex** are not in the measured population. They need their own measurement before they get a floor.
2. **The release bump.** A moved fixture output is a PATCH. A changed metric identity would be a MAJOR. This brief changes the span of each metric, not its identity, so the expected bump is PATCH.
3. **The ECG fail on the newer nights has no known cause.** A new count of those nights needs a word of the owner first.
