---
bump: patch
type: fixed
brief: none
---

ECGDex printed a resting HR that was the night floor plus 8, and it gave that sum a colour against the age norm. The 8 is an assumption of the app. The tile, the hero line and the table row now print the measured floor as "Night HR floor". They print the count of epoch rates and give no colour. An entered resting HR keeps its name and its grade.

The VO₂max estimate still uses the floor plus 8, and its note says that the 8 is an assumption of the app. The export does not change.

The line of the expected rMSSD said "median (Nunan trend)". It says "app estimate".

A gravity vector of size 0 gave the position "Right side" at a tilt of 90°. It gives "Unknown" and no tilt.

A seam stamp from before sample 0 went on the first beat, or the settle edge counted it as placed. The seam is unplaced, and `unplacedBeforeStart` counts it. The compare is with the time of sample 0.

A row of the ACC runs sidecar with an empty duration counted as a run of 0 ms. The row adds no span, and `noDuration` counts it.
