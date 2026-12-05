---
bump: patch
type: fixed
brief: none
---

# One fleet name list, with the six new birds on it

`board-note.mjs`, `compute-feeder.mjs`, `pr-walker.mjs` and `pr-caps.mjs` each held a hand-written roster
that ended at `tern`. `pr-open` posts through `board-note`, so it refused a new bird, and no merge note
reached one.

`tools/fleet-names.mjs` now holds the list once, and each tool reads it. It adds rook, lark, kite, ibis,
swift and egret, and the suffixes rok, lrk, kit, ibs, swf and egr. Swift and egret join the junior suffixes
beside mgs, cr1 and osn. Only `rok` has a branch on main today. The other five suffixes come from the
roster.
