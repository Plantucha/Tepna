---
bump: patch
type: fixed
brief: none
---

# The cross-night slope per recording reads the position of each item

- The eight cross-night engines fitted the slope per recording against the rank of each observed point. A recording with an absent value lost its place, so the slope read too steep. Eight recordings with one absent value read 1.21 for a true 1.0.
- Each engine now fits against the position that the envelope gives each item. A series without positions keeps the rank axis.
