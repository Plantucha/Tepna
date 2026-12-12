---
bump: patch
type: added
brief: none
---
MotionDex publishes the nonparametric rest-activity set (MET-7b). The activity block reads IS, IV, L5, M10 and RA (relative amplitude) from the mean ENMO of each covered 30 s epoch. The node-export carries the five values under `motion`, with `isIvReason` and `l5M10Reason` beside them.

The formulas follow Van Someren 1999, as Blume 2016 states them for nparACT. The node steps the L5 and M10 windows by one 30 s epoch, where nparACT steps them by 1 min. IV sums only the differences between consecutive valid hours. An hour is valid when the coverage floors pass two thirds of its epochs.

Each refusal has a name. IS refuses with `fewer-than-two-days` unless each hour of day holds 2 valid hours, because one value per hour of day reads 1 by construction. A span under 24 h refuses each pair with `span-below-24h`. A record without a wall clock, or with a clock seam, refuses the set.

The registry grades the five ids `experimental`. They read ENMO from a chest sensor without autocalibration, and nobody validated the set on a chest. The citation ledger gains the Van Someren 1999 and Blume 2016 DOIs.
