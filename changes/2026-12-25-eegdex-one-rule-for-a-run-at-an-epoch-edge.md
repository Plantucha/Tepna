---
bump: minor
type: fixed
brief: none
---

**One rule now decides a flat run and a rail run that cross an epoch edge.** The full run must reach the limit. An epoch counts its own part when that part reaches the limit, and also when the part outside does not. One last sample of a flat epoch thus refuses no other epoch. A rail run of 30 samples, 15 on each side of an edge, now refuses the two epochs.

**A flat run of three levels counts on a record with a scale.** The reader stores such a record as float32, and rounding makes its smallest step a little less than one count. The limit is now 2.5 counts, and it was 2. Four levels stay signal.

**The band shares of a stage leave out an epoch below the band-cover floor.** Each stage row in `stageBandPowers` has a new field, `noBandPowerEpochs`, with the number of these epochs. A stage that has epochs and no share gives `no-band-power` or `no-spectrum`. It gave `no-epoch-of-stage`, which is not true for that night.
