---
bump: patch
type: fixed
---
The 31-night stitch reads every matching file of a night, in the order of the start stamp in the file name. It read the first file only, so a night with a reconnect lost the rest while the manifest said that it contributed. The leading `#` lines of a file no longer become the header of the output. The manifest now lists each file with its row count and its `#` lines, and each lost file with a reason. A file whose column names differ from the first header is a gap. A night without a PASS verdict inside the window is a gap too.

A file with column names and no data row is lost with the reason `no-rows`, and its night no longer counts as contributing. The manifest names each night whose files come from more than one device identity (`mixed_identity`). A file that starts before the end of an earlier file of that night has the mark `overlaps`, because the rows step back in time there.

The CPAP clock companion carries a `generation` number, and the next harvest rewrites each companion of an older build.
