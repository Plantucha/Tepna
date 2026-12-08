<!--
  BATTERY-VS-SIGNAL-QUALITY-2026-11-29-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-11-29 (§1–§6 are the pre-state, frozen and committed before any outcome existed; §7 holds the run on percent) · **Created:** 2026-11-29

# Battery level against signal quality — the pre-state, then the run on percent

The owner asked in chat whether a device's battery level or its voltage changes the data the box
collects. Kestrel split the answer (board #10121): Heron writes the Muse `cell_mv` to LINK, so
voltage starts to collect; this brief answers the percent half from the two months that already
exist. The first commit of this branch holds §1 to §6, before the study ran. §7 reports what it found.

## 1 · Prior work this brief builds on

Rule 0: `battery percent versus signal quality study link drops RSSI` → `capture-host/writers.py`
`LinkLogWriter`, `briefs/VIGIL-COEXISTENCE-AND-RANGE-2026-07-26-BRIEF.md` §4,
`capture-host/tests/test_link_rssi.py`.

| what | where |
|---|---|
| the LINK sidecar, its columns and why it is a sidecar | `capture-host/writers.py` `LinkLogWriter` |
| RSSI cannot see a link that dropped; the drop count is the instrument | `VIGIL-COEXISTENCE-AND-RANGE-2026-07-26-BRIEF` §4 |
| a positive or zero RSSI is a sentinel, not a measurement | `capture-host/link_rssi.py`, `test_link_rssi.py` |
| the quality facts each node already computes | `SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF` §2 |
| what the box records for battery today, per device | board #10121 |

## 2 · The population

The live box tree, `vigil:/srv/tepna/captures`: 448 `*_LINK.csv` files, 72 night folders,
2026-09-27 to 2026-11-29, 703,088 rows, one header shape across all 448. 119 `*_OXYFRAME.txt` files.
§7 widens this to the canonical archive, which is the same tree's superset.

Five device names appear. The tool groups them by `address`, never by name: a re-pair renamed the
Verity mid-night once, and one sensor then held two keys (`writers.py` comment, 2026-07-26).

| device | rows | connected rows | rows with a battery percent | observed percent range |
|---|---|---|---|---|
| Wellue O2Ring-S | 213,486 | 100,276 | 150,129 | 45–100 |
| Polar Sense 0C301E3F (Verity) | 213,485 | 177,686 | 195,625 | 37–100 |
| Polar H10 02849638 | 213,485 | 63,742 | 91,107 | 10–100 |
| Muse S Athena | 46,551 | 15,268 | 25,184 | 1–100 |
| COOSPO 808S 0022265 | 16,077 | 0 | 0 | none |

No row carries `battery_pct` 0. The writer blanks an absent value (`writers.py`: "blank, never a
fabricated 0"), so the ∅ rule holds in this column at the writer.

## 3 · A battery percent on a disconnected row is a re-stamped cache — excluded

`capture.py` writes the LINK row's battery from `STATUS` (`st.get("battery")`), and nothing clears
that entry when the link drops. The same line writes `rssi` from the current poll instead, after a
measured defect: carrying the `STATUS` value forward "fabricated the run of identical readings". The
battery column still carries it forward.

Measured over the whole population: 105,621 battery-bearing rows sit on a `connected=0` row, and
the value changes on 21 of them (0.02 %). A frozen cache, re-stamped about every 25 s, is not
distinguishable from a measurement by any consumer.

Two consequences, both pre-stated:

1. **Every arm of this study reads `connected=1` rows only.** The report names the excluded count.
2. The defect is a finding this brief does not fix. §7.4 logs it for routing and repairs nothing,
   because a code fix to `capture-host/` is Heron's lane and this unit is an analysis.

## 4 · The outcomes, and the two that cannot run

| outcome | source | runs here |
|---|---|---|
| link drops per connected hour | LINK `link_epoch` increments | yes, primary |
| RSSI median, dBm | LINK `rssi_dbm` | yes, secondary — it cannot see a drop (§1) |
| O2Ring perfusion index | OXYFRAME `pi_pct` | yes, primary for the ring |
| O2Ring contact | OXYFRAME `contact` | yes |
| `frames_dropped`, `frames_duplicated` | LINK | **NOT RUN** — 0 of 703,088 rows carry either value |
| ECG and PPG quality flags | raw streams, a DSP pass | **NOT RUN** — out of this unit; it needs a node run per night |

The report declares the two NOT RUN outcomes and drops neither. `frames_dropped` is a column the box never
fills; that absence is itself reportable.

OXYFRAME is the strongest arm: its `battery_pct` sits on the same row as the physiology, written
from the device frame, so it needs no cross-stream join.

## 5 · The confound, and the design that answers it

Within one night the battery falls with time. A within-night battery slope IS the time-of-night
slope, and no amount of data separates them (Kestrel, #10121 item 3).

The design therefore never uses a within-night slope. It stratifies by **clock hour** and makes the
battery contrast **between nights at the same time of night**:

1. Parse each `Phone timestamp` by regex to a floating `tMs` under the Clock Contract. Never
   `new Date(str)`.
2. Bin every row by its UTC hour of `tMs` (the floating hour, which is the wall-clock hour).
3. Per (`address`, clock hour, night), reduce to one point: the night's median battery percent in
   that hour, and the night's outcome in that hour.
4. Per (`address`, clock hour) stratum, take the Spearman rank correlation of those night points.
5. Pool the strata per device and outcome: a mean of the per-stratum rho, weighted by the stratum's
   night count.

A stratum contributes only with **≥ 5 nights**. A device and outcome report only with **≥ 3**
contributing strata.

## 6 · The decision rule, frozen

For each device and outcome:

- **PRESENT** when the pooled |rho| ≥ 0.3, the sign agrees in ≥ two thirds of the contributing
  strata, and ≥ 3 strata contribute.
- **INCONCLUSIVE** when the pooled battery spread over the contributing strata is < 15 percentage
  points. Reason `battery-range-too-narrow`. A device that never left 95–100 % cannot answer the
  question, and that is not a null result.
- **ABSENT AT THIS POWER** otherwise. The report must then state the power it had: nights, strata
  and the battery range covered. The phrase is deliberate: this study can fail to see an effect,
  and it may not report that as "no effect".

The run emits one `tepna.verdict/1` object, gate `battery-quality-study`, scope `internal`.
`PASS` means every offered device and outcome reached a call; `SHORTFALL` means at least one came
back INCONCLUSIVE, underpowered or NOT_RUN; `FAIL` means the tool could not read its population.
**An arm the run never attempted stays in the denominator** (report 471.3, 2026-12-08). A corpus that
answered two arms of six is not a full pass over two, so `excluded` carries the other four and the
headline falls to SHORTFALL.

A rho is not a cause. A PRESENT call says the two move together at the same time of night; it does
not say the battery caused it. The brief says so before the numbers exist.

## 7 · The run

`node tools/battery-quality-study.mjs --captures <dir>`.

**The population grew between §2 and the run, and only in one direction.** §2 named the live box
tree, which the box rotates. `docs/CORPUS-LOCATIONS.md` names its archive,
`uploads/vigil-archive/captures` → `/mnt/nas/vigil-archive`, and that archive is the superset: 128
night folders against 72, 1,260 LINK files against 448. The primary run reads the archive, because
`docs/CORPUS-LOCATIONS.md` names that path and a reader can reach it. The rule of §5 and §6 did not
move.

The whole verdict is `analysis/battery_quality_study_2026-11-29.json`. 128 nights, 1,260 LINK files,
1,206 OXYFRAME files, 662,375 connected LINK rows. The reader dropped 155,669 disconnected battery
rows under §3.

**CLAIM batteryArmsPresent = 0 FROM analysis/battery_quality_study_2026-11-29.json#result/arms_present_count**
of 10 eligible arms. No device and no outcome reached the frozen |rho| ≥ 0.3.

| device | source | outcome | call | pooled rho | strata | night-points | battery spread | sign agreement |
|---|---|---|---|---|---|---|---|---|
| Muse S Athena | LINK | drops per connected hour | ABSENT AT THIS POWER | −0.064 | 8 | 94 | 98 pp | 0.500 |
| Muse S Athena | LINK | RSSI median | ABSENT AT THIS POWER | −0.261 | 8 | 96 | 99 pp | **1.000** |
| Polar H10 | LINK | drops per connected hour | ABSENT AT THIS POWER | −0.003 | 13 | 1001 | 90 pp | 0.615 |
| Polar H10 | LINK | RSSI median | ABSENT AT THIS POWER | −0.029 | 13 | 1022 | 90 pp | 0.769 |
| Polar Verity | LINK | drops per connected hour | ABSENT AT THIS POWER | −0.054 | 24 | 2619 | 94 pp | 0.625 |
| Polar Verity | LINK | RSSI median | ABSENT AT THIS POWER | 0.237 | 24 | 2643 | 94 pp | **1.000** |
| Wellue O2Ring | LINK | drops per connected hour | ABSENT AT THIS POWER | 0.060 | 23 | 1563 | 55 pp | 0.565 |
| Wellue O2Ring | LINK | RSSI median | ABSENT AT THIS POWER | 0.067 | 23 | 1626 | 55 pp | 0.652 |
| Wellue O2Ring | OXYFRAME | perfusion index median | ABSENT AT THIS POWER | −0.251 | 21 | 1326 | 56 pp | 0.857 |
| Wellue O2Ring | OXYFRAME | contact share | ABSENT AT THIS POWER | −0.245 | 22 | 1372 | 56 pp | 0.864 |
| COOSPO 808S | LINK | — | NOT RUN | — | — | — | — | — |
| all | LINK | `frames_dropped` | NOT RUN | — | — | — | — | — |
| all | raw streams | ECG and PPG quality flags | NOT RUN | — | — | — | — | — |

The §2 population gives the same answer under the same rule: 0 of 10 arms present over 64 nights,
448 LINK files and 356,976 connected rows. Every rho there sits inside ±0.27. The two runs agree.

### 7.1 · The answer to the owner's question, in one line

Over 128 nights, on four devices, battery percent does not predict link drops, RSSI, perfusion index
or finger contact at the same time of night. The power behind that is real, not nominal: the battery
spread per device reaches 55 to 99 percentage points, and the largest arm holds 2,643 night-points.
A reader may treat a low battery as a reason to recharge, and not as a reason to distrust a night.

### 7.2 · Four arms sit just under the line, and the sign is consistent

| arm | rho | strata agreeing on the sign |
|---|---|---|
| Muse RSSI | −0.261 | 8 of 8 |
| Polar Verity RSSI | 0.237 | 24 of 24 |
| O2Ring perfusion index | −0.251 | 18 of 21 |
| O2Ring contact share | −0.245 | 19 of 22 |

Four of 10 arms land in 0.24 to 0.26 against a line of 0.3, and each holds its sign across almost
every clock hour. The rule predates the numbers, so every call stays ABSENT. A reader should know
the shape anyway: it is what a weak monotone effect looks like, and it is also what a shared
confound looks like, because the nights that start at a low charge are a different set of nights.

The two RSSI arms disagree in DIRECTION. On the Muse a lower battery goes with a weaker link; on the
Verity it goes with a stronger one. A transmit-power droop cannot produce both. That disagreement is
itself a reason not to read a cause into 0.25.

**This is where the voltage work should look first** (#10121 item 1). When `battery_mv` collects,
re-run this tool with `cell_mv` as the exposure on the Muse. A vendor percent is slew limited and
quantised; a cell voltage is neither.

### 7.3 · What this study does not say

- It is not causal. A rho is a co-movement inside one clock hour.
- It did not test the end of the discharge curve. A stratum needs ≥ 5 nights, and a device under
  10 % reaches too few clock hours to build one. A cliff in the last few percent stays consistent
  with every number above.
- It did not test ECG or PPG waveform quality, nor `frames_dropped`, for the reasons in §4.
- It reads percent as the device reports it. A vendor percent is a fuel-gauge estimate, and not a
  measurement of the cell.

### 7.4 · Residue this run found, and did not fix

1. **A LINK battery percent on a disconnected row is a re-stamped `STATUS` cache** (§3).
   `capture.py` writes `st.get("battery")` while it writes `rssi` from the current poll, because an
   earlier unit cured the identical defect in that column. In the archive, 155,669 rows carry the
   frozen value. Over the §2 tree, where this measurement ran row by row, the value changes on 21 of
   105,623 such rows. No consumer can tell one from a true sample. The repair belongs in
   `capture-host/`, which is Heron's lane.
2. **`frames_dropped` and `frames_duplicated` are columns the box never fills.** 0 of 662,375
   connected rows carry either value, across 1,260 files and 128 nights. Either the counter reaches
   the writer and the writer drops it, or nothing ever sets it. A column that is always blank is a
   promise the sidecar does not keep.
3. **The COOSPO 808S 0022265 never connects.** 16,077 rows name it, not one holds a live link, and
   it carries no battery and no RSSI. It may be a configured device that nobody uses.
