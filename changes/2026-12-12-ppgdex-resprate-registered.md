---
bump: patch
type: added
brief: none
---
PpgDex registers its respiration rate (MET-2). The node exported `hrv.frequency.respRate` with no registry id, so no consumer could badge it. The new `respRate` id carries the grade `experimental`, because no run has held the estimator against a flow or belt reference on a PPG site.

A null rate now names its cause in `respRateReason`: `span-below-band-resolution`, `variance-below-floor`, `no-hf-peak` or `fewer-than-8-intervals`. The key rides only beside a null, so an export with a rate keeps its bytes. This change also corrects a comment that said the export carried the per-epoch rate. The epoch projection is a whitelist and names no `respRate`.
