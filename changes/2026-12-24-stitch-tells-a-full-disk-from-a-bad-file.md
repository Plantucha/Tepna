---
bump: patch
type: fixed
brief: none
---

Repairs of the 31-night stitch.

- **A full disk.** A write error on the output read as a bad source file. The night became a gap, and later runs kept that gap. The error now ends the stitch, the old output stays, and the next run writes all of it again.
- **A source file that does not read** stays a gap in that run, but the result has no key. The next run reads again.
- **The cost:** while such a file does not read, each run reads all the nights of that tool again. The log names the file.
- **A damaged record.** A verdict or an audit that holds a list or one word no longer stops the stitch. It counts as absent.
