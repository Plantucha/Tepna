---
bump: patch
type: fixed
---

GlucoDex measures the warm-up window in time from each wear start (GW-1, Tern batch 116 B3). An off-grid `Low` or `High` row keeps its out-of-range time (B1).

The warm-up pass read a window of `Math.round(60 / step)` cells and needed more than 4 numeric cells in it. A 2-hour warm-up therefore published its second hour, with a `nocturnal_hypo` event at conf 0.97. A 15-minute export holds 4 cells an hour, so the pass could never fire on it.

The window is now time on the grid's own clock. A producer that knows the device declares `warmupMin`, on the frame or as `opts.warmupMin`, and the pass tests that length as one block. With no declaration, the pass tests the first hour, then each next hour that still reads as warm-up, to a cap of 2 hours. The coverage floor is 20 minutes of cells, which equals the old floor at a 5-minute cadence. The result and both exports publish `warmupWindow` with the length and its source, `declared` or `default`.

A censored row took a cell only when it was strictly nearer than every numeric reading. A `Low` row at the stamp of a numeric reading, or between two numeric readings, thus owned no cell. The file's `Low` then left no below-range time, and `outOfRange.below` read 0.

A censored row now wins a tie. A row that owns no cell rides beside its nearest cell as one censored cell of time. It counts in `outOfRange`, in the time-below share and in the per-day share, and `outOfRange.offGrid` names it. The measured value beside the row stays as it is. An off-grid row inside a suppressed warm-up moves to the `warmedOver` census, as a censored cell does.
