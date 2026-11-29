<!--
  BATTERY-VS-SIGNAL-QUALITY-2026-11-29-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS (§1–§6 are the pre-state, frozen before any outcome was computed; §7 holds the run on percent) · **Created:** 2026-11-29

# Battery level against signal quality — the pre-state, then the run on percent

The owner asked in chat whether a device's battery level or its voltage changes the data the box
collects. Kestrel split the answer (board #10121): Heron writes the Muse `cell_mv` to LINK, so
voltage starts to collect; this brief answers the percent half from the two months that already
exist. §1 to §6 were written and committed before the study ran. §7 reports what it found.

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

448 `*_LINK.csv` files under `/srv/tepna/captures`, 72 night folders, 2026-09-27 to 2026-11-29,
703,088 rows. One header shape across all 448 files. 119 `*_OXYFRAME.txt` files.

Five device names appear. They are grouped by `address`, never by name: a re-pair renamed the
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

1. **Every arm of this study reads `connected=1` rows only.** The excluded count is reported.
2. The defect is a finding this brief does not fix. It is logged for routing, not repaired here,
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

The two NOT RUN outcomes are declared, not dropped. `frames_dropped` is a column the box never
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
`PASS` means every eligible device and outcome reached a call; `SHORTFALL` means at least one came
back INCONCLUSIVE or underpowered; `FAIL` means the tool could not read its population.

A rho is not a cause. A PRESENT call says the two move together at the same time of night; it does
not say the battery caused it. The brief says so before the numbers exist.

## 7 · The run

Pending — §7 lands with the tool's output.
