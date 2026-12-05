---
bump: patch
type: fixed
brief: none
---

CPAPDex weighs a night's ODI by its oximetry hours, not by its mask-on hours. In the ODI trend, 15 min of oximetry weighed as much as 6 h (Tern batch 77 A4). A metric def in `crossnight-envelope.js` can now carry its own `weightOf`. The envelope reads it with the same clamp, floor and absent flag as the item weight. Each series row publishes it in `metricWeights`, and the Integrator store hands it to the engines for that metric. A metric without `weightOf` keeps the item weight, so no other metric changes.

The night ODI pool now counts the sessions it leaves out. When one session carries denominators, a session with a rate but no denominator stays out of the pool. The ODI block now publishes `poolExcluded` with the session count, the night count and the reason `no-denominator` (Tern batch 77 A5).
