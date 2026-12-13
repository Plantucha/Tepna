---
bump: minor
type: added
brief: none
---
EEGDex publishes the band shares of each sleep stage (MET-9b). The analysis carries `stageBands`, and the node-export sleep block carries it as `stageBandPowers`. The self-ingest view reads it back as `stageBands`.

Each stage row holds `epochs`, `rel` and `reason`. Each share in `rel` is the percent median of one engine band. The median runs over the epochs that the nulled series scored as that stage. The unit is the percent unit that the night `rel` uses.

An epoch with a hole has no band shares. It drops out of every row and never reads as a zero share. A stage with no epoch reads `rel: null` with `epochs: 0` and `no-epoch-of-stage`. A night with no scored epoch that carries band shares reads `byStage: null`. Its reason is `no-scored-epoch-with-bands`.

The manifest grades the id `heuristic`. The shares are an established readout, but this suite's own fit selects each epoch, and no scored reference has measured that fit. The benchmark pilot asked for per-stage band powers (board #15054, item 9).
