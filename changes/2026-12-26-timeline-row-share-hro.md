---
bump: patch
type: fixed
brief: none
---

Publish the share of the expected rows beside the span of each stream on the capture timeline (`row_share_pct`).

- The share carries its rate and the basis of that rate. An absent share has a named reason.
- The stream card says "spans" and not "captured", because a hole inside a file does not lower the span.
