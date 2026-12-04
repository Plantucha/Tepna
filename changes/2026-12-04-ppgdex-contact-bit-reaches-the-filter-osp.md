<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---
Read the device skin-contact bit in the PPI comparison, and null a bit the device does not support.

A PPI row the device wrote while it touched no skin measured nothing, so it leaves the comparison the
way a blocker-flagged row already does. `nDeviceContactZero` publishes the count whenever it fires,
and a series with every row off-skin refuses with the named reason `device-reports-no-skin-contact`.

The parser stored the wrong quantity under the name `contact`. The PSL header spells the status bit
and the capability bit with one word, and a last-match-wins loop kept the second. The header resolver now
keeps both, and `skinContactSupported 0` makes the status beside it null.

A clean series publishes neither new key, so every PpgDex fixture keeps its bytes.
