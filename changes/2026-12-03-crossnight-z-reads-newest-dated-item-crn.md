---
bump: patch
type: fixed
---

The crossnight z now describes the newest dated item, never an undated one (Tern batch 76, A4).

The envelope sorts an undated item last, and each node engine takes its last point as the z subject. A night with no date therefore got the z and the headline. Now the envelope gives the engine the undated items first and the dated items after them, so the newest dated item is the z subject. The undated items stay in the baseline and in the central statistics.

With no dated item, `zLatest` is null and `baseline.zReason` is `no-dated-item`. The headline fires only for the newest dated item.
