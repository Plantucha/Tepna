---
bump: patch
type: fixed
---

ECGDex says what its tile counts and axes are.

- The Correction rate tile names its ectopy count "interval-filter ectopy" and its tooltip says the
  Ectopy card counts beats the N / PVC / PAC classifier labelled, so the two counts differ.
- The RSA phase chart labels its axis modulo 360° and says one cycle is drawn twice.
- The HRV Stability y-axis shows two decimals, so a ln-scale range no longer reads 0 / 0.
- The CVHR chart says its axis spans the 1 Hz smoothed series' own range.
- The sleep stage chips say when the rounded shares add to a number other than 100.
