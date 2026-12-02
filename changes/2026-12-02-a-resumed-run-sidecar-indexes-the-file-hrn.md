---
bump: patch
type: fixed
brief: none
---

A run sidecar's `first_index` named a row position in a file nobody held. On a resumed stream file the column counted from 0 again (CLAUDE.md §∅, Tern batch 29 row ABS-3 part 1, board #11104).

`_RunSidecar` counts the samples it feeds per channel, and `examined` reports that count. The count is not the row's position in the stream file the moment a session reopens onto rows an earlier session wrote. So every index in a resumed sidecar fell short by those earlier rows. The rows above it in the same file named real positions.

`capture-host/writers.py` gains `_existing_rows`, which counts the data rows a stream file already holds. `_RunSidecar.__init__` reads it once, so `feed` stays O(1). A new `_pub_index` adds that base to each local index. The whole column then reads on one axis.

An unreadable file gives an absent index, never a 0. `_existing_rows` answers None, and the cell goes empty. A 0 would claim the span began at the top of a file it did not begin in. A reader cannot tell that 0 from the truth. An absent file answers 0, because the next row a writer appends is row 0.

Four tests hold it. One resumes onto five rows and reads the index as 8. One points the sidecar at an unreadable path and reads an empty cell. One pads a file past 64 kB and counts past a single block. One separates an absent file from an unreadable one. A hand plant proved the first two: both read red when `_pub_index` returns the local index.

No other module reads `first_index`. `parsePinnedRuns` reads columns 0 and 5 only, and nightqc computes its own index.
