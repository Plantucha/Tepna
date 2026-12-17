---
bump: patch
type: fixed
brief: none
---

Nine PAT, pulse and breathing tools state the files, beats and nights behind each figure.

- `tools/pat-seams.mjs` is new. It reads the clock seams that the box recorded beside an ECG and a PPG stream, and it names each stream with no list.
- `pat-dip-index` and `pat-dip-validate` pass those seams to the detector. `pat-fiducial-compare` refuses a night with a seam in the shared stretch.
- `oracle-ppg-device-beats` applies its matched-share band, names the statistic that missed, and does not count an unnamed file as a night.
- `pat-finger-coupler` and `pat-fiducial-compare` score only the beats in the stretch that both trains cover.
- `pat-ecg-axis-residual` prints no shift for a night whose axis was not corrected.
- `pat-fiducial-jitter` counts the files and beats behind each pair, and it exits 2 when no file has a reportable pair.
- `pat-buzz-stability` sorts its events by time, and it gives no verdict when the slope has no error bound.
- `pb-operating-point` names each file that it did not score, and it no longer claims a sweep.
