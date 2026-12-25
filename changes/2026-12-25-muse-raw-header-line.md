---
bump: patch
type: fixed
brief: none
---

**A complete Muse night no longer reads as cut.** The recorder writes a header as the first line of each raw Muse file. The reader counted that line as a damaged row, so EEGDex marked each complete night as truncated in the export and in the stored review.

The reader now knows the exact header text, and only as the first line of a file. The same text in a later line stays a refused row. A file with only a header now says that it holds no row.
