---
bump: patch
type: fixed
brief: none
---
Three analysis tools name the input that they did not read (WXT-23).

- `tools/consensus-refpick-dissent.mjs`: the walk catches each entry apart and names each path that did not list or stat. One bad entry no longer drops the entries after it. A clean run with an unread entry is a SHORTFALL (Shrike 2624).
- `tools/mask-h10-offset-bar.mjs`: `pairNight` names each export that did not read or parse, and a pair with no overlap says so. Before, both read "no ring PPG export beside an H10 ECG export" (Shrike 2625).
- `tools/oxy-hr-bias.mjs`: LEG 2 prints its refused and short counts before the exit for no paired epochs (Shrike 2626).
