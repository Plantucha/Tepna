---
bump: minor
type: changed
brief: none
---

ECGDex reads the T-wave alternans figure in windows of 128 beats. The running averages forget a beat after about 16 beats, so the old figure described the end of the record and not the night. On made-up beats with an alternans of 100 µV in all but the last 60 beats, the old figure lost most of it.

Each window now gives the mean difference between the odd and the even beats. The page and the export give the median window, the number of windows and the largest window with its time. `nBeats` is the number of beats in one window.

Each figure has a noise control. The control reads the same beats in the order A, A, B, B, which cannot hold an alternans. So it is the figure that the noise of this record gives.

`tWaveAlternans.abnormal` and `tWaveAlternans.thresholdUv` leave the export, because the limit had no noise floor. The new fields are `controlUv`, `nWindows`, `max` and `controlMaxUv`. `twa` stays, and it is the median window. The values in an export change. The grade stays `experimental`.
