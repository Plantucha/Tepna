<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: removed
nodes: [OxyDex, suite]
brief: DEEP-AUDIT-II-2026-07-18-BRIEF.md
---
Remove OxyDex's derived-tile panel writes, which painted nothing. They are 22 writes to 20 ids no
page defines. Three of them reported MAP, pulse pressure and the Baevsky AP over profile numbers
the wearer never entered.

The shared `#dexProfilePanel` still shows BMI, IBW, MAP and pulse pressure, and it refuses each card
until the wearer enters the terms (`DexProfile.derive` + `_profDerivable`). The dead-field-hints gate
now resolves `pd_*` and `*Sub` as well as `lbl_*`: 22 dead on main, 0 after, measured over all 8 nodes.
No measured value moved — the 6 OxyDex fixtures carry only the new `manifestHash` / `computeHash`.
