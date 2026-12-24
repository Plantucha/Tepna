---
bump: patch
type: fixed
---
OxyDex: `compute` can now say why it built no night.

`oxyComputeNight` answers null for a file with no row and for a coarse file. Before this change, a caller of `OxyDex.compute` could not tell the two apart.

- The new `OxyDex.computeRefusal(input)` names the reason: `no-rows`, or `cadence-too-coarse` with the words of the cadence rule.
- `OxyDex.compute(input, { refusal: true })` returns `{ refused: true, reason, detail }` in place of null.
- Without the flag, `compute` still answers null. Each older caller reads what it read.

The Data Unifier and OverDex do not set the flag yet. Each of them reads any object as an export, so a refusal object would reach a download or the fusion.
