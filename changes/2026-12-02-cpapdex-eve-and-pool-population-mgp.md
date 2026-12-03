---
bump: patch
type: fixed
---

CPAPDex no longer reports a residual-event index for a night nobody scored. A session whose device wrote no EVE lane publishes `null` for `residualAHI`, `obstructiveIndex`, `centralIndex` and `hypopneaIndex`, with `eveObserved: false` and the reason `no-eve-lane`. An EVE file that scored nothing keeps its real 0, because the discriminator is file presence. The night divides by the scored hours. A two-session night with one EVE file reads the real rate, and no longer half of it. `eveObservedHours` and `eveObservedSessions` publish that population.

The night's periodic-breathing share now takes its seconds and its duration from the same sessions. A session with a CSL lane and an unknown envelope leaves both sides. Before this its seconds entered the numerator, and its `null` duration added 0 to the denominator, which published a share above 100 %.

The pooled leak and pressure values carry their population and their reason: `leakObservedSessions`, `pressureObservedSessions` and a `leakReason`. The night's `maskOnReason` now tells a night with no pressure channel from a BRP-sourced night, where the mask-on slice is empty by design.

The export frame reads its self-gate from the Pulse lane the node measured, rather than from the literal `active` it published for every session. A session with no oximetry claims no gate at all. A night whose oximeter answered and whose airflow scoring did not now carries a note that names the absent side.
