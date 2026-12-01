---
bump: patch
type: changed
brief: none
---

Four tools now keep the Clock Contract. The board prints a post time in UTC and names the zone. `usage-guard --since` refuses an ISO instant that has no zone. The PR walker reads an unparseable `mergedAt` as absent, never as epoch 0. The board no longer returns an unused UTC `today` field.

Two other findings are not defects: the seam-sidecar mtime day and the archive "today" are floating local dates by design. Each of these lines now has a comment that says why.
