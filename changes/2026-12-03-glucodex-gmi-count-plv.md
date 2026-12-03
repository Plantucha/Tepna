---
bump: patch
type: fixed
---

GlucoDex publishes the count behind the GMI on both export roads (GW-2, Tern batch 116 B2).

`coreMetrics` computes the GMI from the mean of every analysable reading, and it publishes `n` and `nTir` beside it. The node-export `glucose` block and the summary `glycemic` block dropped both counts. A consumer that reads `gmi` alone could not tell ten readings over 50 minutes from a 14-day wear.

Both blocks now carry `n` and `nTir`. `n` counts the analysable readings behind the mean and the GMI. `nTir` is the time-in-range denominator, with the censored `Low` and `High` rows. A result with no count publishes `null` for each, never 0.
