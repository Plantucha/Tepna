---
bump: patch
type: fixed
brief: none
---

Fail the night back-check when clips or a held value take more than 1 % of one file, and not for one clipped region. The old limit failed each archived night, so the verdict said nothing. The result still counts each clipped region and now gives its share of the file. A count with no readable share is UNKNOWN.
