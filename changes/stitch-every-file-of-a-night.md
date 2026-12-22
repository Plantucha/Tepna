---
bump: patch
type: fixed
---
The 31-night stitch reads every matching file of a night in name order. It read the first file only, so a night with a reconnect lost the rest while the manifest said that it contributed. The leading `#` lines of a file no longer become the header of the output. The manifest now lists each file with its row count and its `#` lines, and each lost file with a reason. A file whose column names differ from the first header is a gap. A night without a PASS verdict inside the window is a gap too.

The CPAP clock companion carries a `generation` number, and the next harvest rewrites each companion of an older build.
