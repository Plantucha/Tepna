---
bump: minor
type: added
brief: ABSENCE-SURVEY-2026-09-22-BRIEF.md
---

# PulseDex names the recordings a cross-recording metric dropped, and what ordered the series

`crossNight` drops a recording with no finite value and then publishes `n` over the survivors.
A 20-recording window with 6 absent values read `n: 14`.
No key told the reader which 6 recordings went.

The `crossNight` engine region is byte-identical across six `*-cross.js` files.
The test group "Cross-Dex constant drift (P12)" holds that identity.
So this census sits in the PulseDex block layer, outside the engine.
The sibling `cpapdex-cross.js` already annotates its rows there, and it names `weighedNights` and
`unweighedNights` per metric.

Each metric row now carries three more fields.
`droppedItems` gives the count, the undated count, and one stamp and one date per dropped recording.
`undatedKept` counts the survivors that carry no finite stamp.
`orderBasis` reads `date` when every survivor carries a stamp, and `arrival` when one does not.

A gap between recordings only reduces coverage, and reduced coverage annotates (owner ruling
2026-09-17).
So the fields annotate, and no metric refuses.
An undated recording still earns its place by arriving, so the index trend keeps publishing, and
`orderBasis` now names the axis that ordered it.

The fields are additive.
The committed PulseDex series fixture moved, and `tools/regen-pulsedex-goldens.mjs` regenerated it.
The per-node key count in `tests/dex-tests.js` moved from 24 to 27 for PulseDex alone.
