---
bump: patch
type: fixed
brief: RESIDUE.md
---

WXT-10: four instrument tools stop printing values that they did not measure (Shrike 769, 774, 778, 781).

- `tools/ble-jitter-probe.py` reads the wall-clock stamps of `btmon -t` and `btmon -T` as full times. It refuses a second stamp form in one stream.
- `tools/ble-jitter-probe.py` gives a report under a header with no stamp no time, and counts it. The jitter column label is `hIQR`, which is the statistic that the code computes.
- `tools/box-sample.mjs` prints why a host did not answer, and a bounded run exits 1 when a sample got no answer.
- `tools/box-sample.mjs` writes `unit_active` as 0 only for `inactive` and `failed`. Other states, and a unit file that is not loaded, give null. Its git call has a deadline.
- `tools/buzz-onset-extract.mjs` stops a sustained run at a gap of more than three sample intervals. It refuses a baseline with a MAD of 0.
- `tools/buzz-onset-extract.mjs` exits 1 when it finds no onset. A dropout in the matched-filter grid is null, and the correlation skips it.
- `tools/drift-report.js` prints the block count beside the ppm, and prints an absent term as `absent`, not as 0.
- `tools/drift-report.js` and `tools/trio-batch.mjs` print every closure refusal, also one with no excluded leg.
