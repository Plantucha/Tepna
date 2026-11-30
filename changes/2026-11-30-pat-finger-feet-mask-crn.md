---
bump: minor
type: changed
---

The PAT foot legs now mask the O2Ring beat markers by default, the way PpgDex does.

Before this change, `pat-feasibility-worker.js ppgFootTimes` ran `detectChannel` on the raw O2Ring pleth,
with the `156` beat-marker rows still in it. Now it holds the marker rows over before detection
(`holdOverGaps`). It also drops every foot that touches a marker (`PPGDSP.gapBeats`, the same call
`PPGDSP.analyze` makes). The mask is the node's own `rec.gap`. Thus the PAT tools and PpgDex agree on
which rows are absent. The record gains `gapFeetDropped`: `null` where `parsePPG` published no mask or
the raw leg ran, and a measured count (0 included) where the drop ran.

The three ported copies (`tools/pat-matchrate-strict.mjs`, which nine tools import,
`tools/pat-literature-spec.mjs` and `tools/beat-correspondence.mjs`) run the same two steps through one
exported `holdOverGaps` / `dropGapFeet`. `opts.holdGaps === false` keeps the raw leg in the worker, and
only `tools/pat-mask-census.mjs` asks for it.

Published PAT numbers move. `tools/pat-mask-census.mjs` measured the move (#5818): the finger feet shift
by a constant −0.74..−0.49 ms per night on 68 of 70 ring nights, and 2.0–3.3 % of feet move or drop on 6
older nights (07-21..08-05). PAT Feasibility and PAT Classic vs Fused carry the worker. No
provenance-ledger bundle carries it.

Decision #10512 (Crane, under CLAUDE.md §7). The owner can overrule it.
