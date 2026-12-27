---
bump: minor
type: fixed
nodes: [ECGDex]
brief: none
---

**ECGDex reads an inverted lead like an upright one when the main wave clearly points down.** Each detector accepts a positive peak only. On an inverted lead, each beat sat about 32 ms late, and its beat score fell below the floor for a type. A made-up record with ten PVCs then gave none.

`mainWaveDirection` gives one ratio for the record: the reach of the wave below its local median, divided by the reach above it. At 3 or more, `detectOriented` places the beats on a copy with the opposite sign. Below 3 no beat moves. A usual upright beat with an S wave of 2.4 times R stays below 2.6, also with noise.

A record that points down in some blocks of 10 minutes and up in others keeps its samples as they are. A block with fewer than 60 beats has no vote. A block of noise alone has none either, because its ratio is near 0.9 and the limit for "up" is 0.7.

These readers use the copy: the band-pass filter, both detectors, `refinePeaks`, and the lobe widths of the beat types. These readers use the samples as recorded:

- the rail count, the flat spans, the kurtosis and the other terms of the beat score that read samples
- the shape match of the beat types
- the median beat, with R, T, P and the ST level
- the QTc trend and the T-wave alternans
- the height of each beat for the breathing rate, and the trace

So an inverted record gives a negative R amplitude, and the page says "the main wave points down". It names no electrode, because the shape cannot tell one. The export holds the ratio, the turn and the reason in `quality.mainWave`.

The workers of PAT Feasibility and of the sensor trio call the same function, so their beats move with those of ECGDex. The ST level no longer has "up" as its good direction.

The code also turns over an upright lead with an S wave of more than three times R. All its beats then move by one constant time. An inverted lead with a ratio from 1 to 3 stays as it was, and the export says that the direction is not clear.

The test input is made up, at 130 Hz.

Three offline tools hold a copy of the R-peak function of the PAT worker: `beat-correspondence`, `pat-literature-spec` and `pat-matchrate-strict`. They now find the first beats in the same way. On a made-up inverted record, the old copies put a beat up to 31 ms off.
