---
bump: patch
type: fixed
brief: none
---

A sample row the disk refused still reached the capture-host sidecars. They described spans and counter steps of samples that are in no file (CLAUDE.md §∅, Tern batch 29 rows ABS-2 and ABS-4, board #11104).

`StreamWriter._row` in `capture-host/writers.py` threw away the result of `_WriteHealth.put`. A refused row never reaches the file, and `rows_lost` counts it. Every writer fed its annotation anyway. `_row` now returns whether the row landed. The run sidecar, the counter-gap sidecar and the one-shot gravity note all read that result, so a refused row gets none of them. `examined` now holds against the file's own row count, and a long refused span publishes no `stuck` run.

The counter chain does not advance over a frame absent from the file. The next frame that lands steps from the last one a reader can find. Its row then reports the hole the file really has.

The seam feeds stay unconditional. `write_hr` already feeds a device clock for a row that never carries one, because 'not recorded' and 'not observed' are different facts.

`_RunSidecar.close` wrote its trailer inside the same `try` as the per-channel final lines. That trailer is the line that says the file looked, and it is the only place `errors` ever reaches a reader. So one failed channel line took the whole census with it. The trailer now gets its own attempt, after those lines. It also reports that failure, because the `except` above it increments `errors` first.

Four tests hold the four halves. Each refuses rows through a handle that raises. A hand plant proved each one: the three absence tests read red with the write result discarded. The trailer test reads red with the trailer back inside the finals' `try`.

The diff put four `_RunSidecar` methods in the mutation gate's scope and it reported 63 survivors. 50 are
killed by 17 new cases in `capture-host/tests/test_run_sidecar.py`: the sidecar's name and its resume, the
recent-window bound, a sidecar whose open failed, `emit_run`'s stamping and its window-less rows, a gap run
left at EOF, the undecided channel that releases what it buffered, the teardown error census, and both
edges of the before-window. The remaining 13 are unreachable defaults and one dead declaration; each is
declared in `capture-host/tools/mutate-equivalence.json` with an argument about the code, and the
`writers.py` ratchet catches up with the file it guards.
