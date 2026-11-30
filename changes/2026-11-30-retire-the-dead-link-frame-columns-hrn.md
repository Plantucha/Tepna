<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: changed
---

`Tepna_*_LINK.csv` no longer declares `frames_dropped` or `frames_duplicated`. No code on the box ever
filled either one: 450 files, 705 328 data rows, 0 rows with a value in either column. No
producer exists to wire, so this change retires the pair rather than filling it — `loss_audit`
measures per-stream gaps
against each device's own timestamp axis, not per-link frames, and a BLE notification stream exposes no
loss or duplication counter at all, so a 25 s telemetry sampler could only fill those cells by
inventing a denominator (§∅).

Retiring the two moved `link_epoch`, `address` and `battery_mv` two places left in files written from
now on. The five reading columns do not move, and this unit measured every in-tree LINK reader first:
all six resolve their columns by header name, per file. The 450 archived files keep their own layout, so
the night's `README-SIDECARS.txt` still names the retired pair and still says that a blank in it is an
absent measurement and never a zero.
