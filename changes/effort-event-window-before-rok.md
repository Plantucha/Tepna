---
bump: patch
type: added
---

feat(tools): the effort study can stop at a date, and can count its nights before it opens one

- `--before <YYYY-MM-DD>` offers only the night folders with an earlier date. The record then names the date and the count.
- `--count` prints the number of offered folders and opens none of them.
- `--min-nights <n>` stops a run over fewer folders before it opens the first one.
