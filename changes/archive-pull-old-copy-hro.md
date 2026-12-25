---
bump: patch
type: fixed
brief: none
---

The daily pull from the box keeps the old copy of a file that changed.

- **Before:** a file that the box cut to 0 bytes replaced the good copy in the archive. The log said `EXIT=0` and named nothing.
- **Now:** the old copy goes to a folder beside `captures`, one for each run. The log names the file with both sizes, and `SMALLER` marks a file that lost bytes.
- **A file that only grew** gets no old copy, because the new file holds each old byte.
- **No place for the old copy:** the run takes new files only, says so, and ends as a failure.
