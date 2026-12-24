---
bump: patch
type: fixed
---

PpgDex keeps the beats of slow, deep breathing. `correctRR` compared each interval with the median of the last 7 kept intervals. That median follows a breath late. Beats on the steep part of a deep breath fell outside the 30 % band, and the rule dropped them. On made-up beats at 6 breaths per minute with a swing of 300 ms, the old rule kept 329 of 600 intervals at worst.

Now a rejected interval stays when four conditions hold. It is in range, and the interval before it is in the output. It is within 30 % of the median of the two intervals on each side. It changes by at most 30 % from the interval before it. Such an interval does not enter the reference, so the rule only turns rejections into keeps.

The kept interval does not count in `nCorr` or `nDropped`. A new field `nSmoothKept` counts it.

The deciding run used made-up beats on seeds 101 to 120, with a noise of 10 ms. Each breathing record kept 600 of 600 intervals. Of 22,044 planted artifacts that the old rule rejects, the new rule keeps 3. Each of the 3 follows a planted interval that the old rule already kept. With a noise of 60 ms, the rule keeps 0.16 % of the plants. No real night has read this change.

`nCorr` goes down, so the foot-or-peak choice, `correctionRate`, `validatePPI` and the export field `nCorrected` can move.
