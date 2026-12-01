---
bump: minor
type: changed
---

The PAT foot legs run on the raw O2Ring pleth by default again. The marker mask is opt-in.

#6366 made the mask the default on 2026-11-30: hold the `156` beat-marker rows over before detection, then drop every foot that touches a marker. The full corpus census (`tools/pat-mask-census.mjs`, 3,893 recordings walked) then moved 338 of 869 judged ring recordings past the bar that Wren pre-stated on 2026-09-26. So decision #10704 put the default back.

`opts.holdGaps: true` still runs the hold and the drop in `pat-feasibility-worker.js ppgFootTimes` and in its three ported copies. Without it, every leg runs as it did before 2026-11-30, and `gapFeetDropped` is `null`.
