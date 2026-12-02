---
bump: patch
type: fixed
---

ECGDex: a record whose beats all carry one stamp spans no time, and the node now refuses its HRV statistics. `analyze` gave `rmssd 0`, `sdnn 0`, `hr 60` and one 5-min epoch for that record, each a statistic of a 1000 ms interval that the node supplied. Those figures are now null, the result names the cause in `hrvAbsentReason: 'zero-span'`, and the epoch moves to `epochsRefused` under the same name. The two exports carry `hrv.absentReason` for that record only, and the Baevsky geometry refuses with the other figures.

The page draws the refusal. The KPI tiles print an em dash in the neutral grade, with the reason. They printed `0ms` in the concern colour and the word `null`. The results table states the reason on each refused row. A null heart rate, PLV, RSA ratio, ectopy burden or mean SQI now prints an em dash and takes no grade.

The quality card reads "span unmeasured" where it read "0 of null min span". The median-beat chart draws no QT bar and no QT key when the node withheld QT, where it drew a bar labelled "QT nullms".
