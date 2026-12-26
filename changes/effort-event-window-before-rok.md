---
bump: patch
type: added
---

feat(tools): the effort study can stop at a date, and can count its nights before it opens one

- `--before <YYYY-MM-DD>` offers only the night folders with an earlier date. The record then names the date and the count.
- With `--before`, a file whose name states a start at 12:00 of that day or later stays closed. The tool prints how many.
- `--count` prints the number of offered folders, and of those with a clock companion. It opens no night.
- `--min-nights <n>` and `--min-companions <n>` stop a run over fewer nights before it opens the first one.
- A file that cannot be read leaves its night out with a reason. The run goes on with the other nights.
- An absolute `--out` names a private record outside the checkout, for its owner only. The tool replaces no file.
