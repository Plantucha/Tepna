---
bump: patch
type: fixed
brief: none
---
PPGDex: a value that is no number is no beat, and a dropped inertial row has a count.

- `correctRR` drops an interval that is not a finite number, with flag 1. It kept such a value as a beat and put it in the reference.
- `parseSensorXYZ` counts a row with a bad `x` in `_nonFiniteDropped`, and a short row in the new `_shortDropped`. A second header line gets no count.
- The inertial runs sidecar adds no span for a row with an empty duration. The new `noDuration` holds the count of such rows.
- `analyzeMotion` gives no cover to a row with no host stamp when the record has a blanking run. The new `nAccUnplacedByBlanking` holds the count of such rows. It is null when the record has no blanking run.
