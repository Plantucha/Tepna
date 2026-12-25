---
bump: patch
type: fixed
---
ECGDex: noise no longer reads as a good breathing signal of the chest accelerometer.

- The limit for a "high" epoch was 3 dB. On made-up white noise, 73 % of the epochs passed it. The limit is 8.6 dB now. At most 5 % pass at each rate from 4 Hz to 25 Hz.
- The new limit costs weak breaths. The test used noise of 5 mg. The limit drops 49 % of the correct epochs of a 1 mg breath. It drops 11 % at 1.5 mg, 1 % at 2 mg and none from 3 mg.
- Motion noise is not white. The grade of the breathing rate stays where it was.
- The verdict on the two breathing rates uses the mean absolute error only. That error is never smaller than the bias. A high correlation with a bias of 5 per minute read "strong" before. It reads "poor" now, on the card and in the export.
