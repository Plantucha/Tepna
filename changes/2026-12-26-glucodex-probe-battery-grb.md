---
bump: patch
type: fixed
brief: none
---

fix(tools): the GlucoDex probe battery covers the export road, the clock seam and the censored cells

The mutation equivalence tool calls a mutant equivalent when no answer of its family moves. The GlucoDex
battery had no family for 54 functions, and no input for a clock seam or for a `Low` or `High` cell. A
fault there read the same as an equivalent mutant. No DSP changes.

- New families cover both export builders, `compute`, `glucoComputeResult`, the quality table, the
  reload and the event order. `probe-reach` now reports 0 functions with no family.
- `analyze` now gets censored cells, clock seams, a warm-up, sensor changes and absent values. `parseCSV`
  gets zones, `Low` and `High` cells, repeated stamps and contradictory day orders.
- The clamp detector gets a rail at both ends, and a rail on each edge of the known vendor band.
- The realm loads the five shared modules that the export road reads. Without them the quality table,
  the timing block, the content id and the cross-night block were always null.
- The meal and nutrition cases had the wrong shape, so no meal and no nutrition day ever matched. They
  now have the shape that the source reads.
- `tests/glucodex-battery-tests.mjs` is new. It puts 48 hand-made mutants on the source, one at a time,
  and asks if the family for that function sees each one.
