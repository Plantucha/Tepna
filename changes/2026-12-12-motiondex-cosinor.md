---
bump: patch
type: added
brief: none
---
MotionDex publishes the 24 h cosinor fit (MET-7c). The activity block fits one 24 h cosine by least squares to the valid hourly ENMO values. It reads the MESOR, the amplitude, the acrophase and the percentage rhythm. The node-export carries the four values under `motion`, with `cosinorReason` beside them.

The model follows Cornelissen 2014. The node places each hourly value at the midpoint of its clock hour. It reports the acrophase as the clock minute of the fitted peak, and the percentage rhythm as a fraction of the hourly variance.

Each refusal has a name. The fit needs 24 valid hours, else it refuses with `span-below-24h`. A record without a wall clock, or with a clock seam, refuses the fit. A record with no hourly variance refuses with `no-variance`.

The registry grades the four ids `experimental`. They read ENMO from a chest sensor without autocalibration, and nobody validated the fit on a chest. The citation ledger gains the Cornelissen 2014 DOI.
