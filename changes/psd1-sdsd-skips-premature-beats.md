---
bump: patch
type: fixed
---
PulseDex SDSD, RMSSD, pNN50, pNN20 and the heart rate asymmetry indices skip each difference beside a premature beat. The cleaner kept frequent premature beats, so SDSD read the ectopy and not the sinus rhythm. A premature beat is a short interval with a sudden fall before it and a sudden rise after it. The RMSSD and pNN50 of each window skip the same differences. New fields count the differences that the metrics read. The beats stay in the series for the rate, the clock and every other metric.
