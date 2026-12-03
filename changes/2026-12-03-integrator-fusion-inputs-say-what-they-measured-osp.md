---
bump: patch
type: fixed
brief: none
---

The Integrator's fusion inputs now state what they measured (Tern batch 113, rows A1, A2 and A3).

**A1.** `fuseRespirationRate` asked `_overlapVerified` about the first two records of its group, and published that answer as `overlapVerified` beside `n: 3`. Three files, one of them with a start and no end, read `n 3` and `overlapVerified true` while nobody had measured the third window. The flag also moved with load order. `_mayOverlap` admits an unknown window, so every seed grows a group of the same size and the first seed survives.

The flag now folds over every PAIR of the sources the block names. `windowUnknownSources` names the records that left it unverified, and `overlapPairsVerified` counts the pairs the fold proved over `overlapPairs`. The prose rode the same block and claimed independent estimates in silence; it now names the unverified source. The committed night twins carry three sources with three verified pairs, so their flag stays `true`.

**A2.** `_recSig` held the node, the site, the event count, the first and last event stamp and the RMSSD/SDNN pair. A metrics-only export carries none of them. Two ECGDex files of 1000 and 9000 beats signed alike, `dedupeRecs` kept whichever loaded first, and the warning called the second a duplicate. No count reported the loss.

The signature now also reads the envelope's comparable content. That is the summary blocks a node writes numbers into, with the event channel and `recording` left out. Stamps and identifiers live in `recording`, and the dedupe already decides on those. The adapter computes the digest, because the envelope does not survive it. An envelope that states no comparable scalar yields the same empty digest on both sides, so identical content-less copies still collapse.

**A3.** An absent `ganglior_events` key became `[]`, so the record published `nEvents: 0` and a drop count of 0. Both read as measurements of a channel nobody wrote. The record now carries `eventsChannel`, which reads `present`, `empty` or `absent`. An absent channel gives `nEvents: null` and a drop count of null under the reason `no-event-channel`. The export's node card names that reason, and the two chips that print the count say "no event channel" instead of a number.

23 new assertions pin all three rows, each control, and the order independence the fold restores.

Source: Tern batch 113, rows A1, A2 and A3 (board #11974); audit `ABS-integrator-fusion-inputs.md`.
