---
bump: patch
type: fixed
brief: none
---

A `Mean RR` cell of `0` now reads as absence at both HRVDex summary ingests. A mean interval of 0 ms
says the window held no beat, and a negative one says nothing a clock can produce.

The CSV reader and the foreign node-export seed both pass the mean interval through a new
`intervalOrNull`, the twin of the `rateOrNull` that already nulls a 0 bpm rate on the line above each
ingest. The export then publishes `meanRR: null` in `measurements[]` instead of a `0` that a consumer
reads as a mean.

SDNN and rMSSD keep their `0`. A dispersion of 0 ms is a reachable reading on a perfectly regular
record, so a value-keyed guard there would discard a measurement.

No measured output moves. The three HRVDex goldens regenerate unchanged, because no fixture carries a
zero mean interval. HRVDex `manifestHash` 941246f75ce0 to 706760760ab7, and the compute closure
c21853035523 to 3f3e372a0d63. The suite gains 14 assertions.

Tern batch 106 A1.
