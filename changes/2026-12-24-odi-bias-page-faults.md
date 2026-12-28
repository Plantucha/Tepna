---
bump: patch
type: fixed
---

The paper page `odi-bias-analysis` gets seven repairs, and the cohort runner names one bad database state.

A large load draws all four figures. The Bland-Altman figure found its minimum with `Math.min.apply`, and Chrome refused that call at 130,000 pairs. The page permits 200,000. After the error two figures and the table stayed empty and the downloads stayed shut, and the status line gave the load as done. The minimum now comes from a loop.

"Load synthetic cohort" makes no database. Before, a click with no cohort database made an empty one at version 1. The cohort runner then found no result store and each of its transactions failed. The page now stops that open and says "no cohort DB found".

The repair does not mend a browser profile that already holds the empty database. The cohort runner now names that state in its status line and says how to repair it. It starts no run on such a database.

A load replaces the pairs of its own source. Before, a second click of a loader added each pair again, and a second NSRR file selection added the first records again. Each copy made the intervals narrower than the data permits.

Each night that gives no pair is a counted drop with a reason. The new reasons are `read-failed` and `analysis-failed`. A synthetic pair with an absent side and an NSRR record with no reference AHI get the reasons `no-odi` and `no-reference-ahi`. Before, these nights left only a console line.

`odi-bias-stats.json` has three new fields. `syntheticCap` gives the limit and says if the limit stopped the load; it is null before a synthetic load. Each `perSource` row and each `bySeverity` row has `ahiZeroDropped`, the count of pairs with an AHI of 0 that the row does not read.

`odi-bias-results.csv` puts a field with a comma, a quote or a line break in quotes. A record name with a comma moved the columns before.

The bootstrap frees its button after an error and removes the result of the earlier run at its start. The status of an NSRR load reads "NSRR: 3 record(s)", the count that the page holds, in the place of "+3".
