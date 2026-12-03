---
bump: patch
type: fixed
---

# The Integrator reports an unknown end, keeps a fused pair to one night, and compares a measured zero (ID-1)

Six rows of the absence read on `integrator-dsp.js` and `integrator-render.js` (Tern batch 84).

- **M1** An export with no events and no declared end kept `endMs` at its own start, so `recWindow`
  answered a window of zero width. The page then said an 8 h partner "does not overlap" it. The end
  stays null, the window is null, and the fusion lists the record with the reason `end-unknown`.
- **M2** Two resource blocks took the first finger record and the first partner record on the bus. On
  a multi-night bus that compared two nights as one session. Both blocks now pick the pair through
  `_mayOverlap`, take the largest measured overlap, and refuse when every pair is disjoint.
- **L1** Two sources that both measured RMSSD 0 read "not compared". Equal values publish a
  divergence of 0. A spread over a zero median publishes null with the reason `zero-median`.
- **L2** A declared zone offset moved the minutes and not the bounds, so one pair printed 420 min
  beside bounds spanning 480. One frame now carries both.
- **L3** An ECGDex record that measured HR and scored no event read "Chest ECG unavailable". A live-HR
  field keeps the node, and `nEvents` stays for the fallback note.
- **I1** The re-sourced HRV note printed "SDNN null ms". The clause leaves with the value.

New keys: `window.nodesEndUnknown`, a node card's `windowReason`, `divergenceReason` on each spread
and on the HRV block, `overlapVerified` and `overlapMin` on both resource blocks, and
`corroboratorsExcluded`.
