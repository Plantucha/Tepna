---
bump: patch
type: fixed
---

ECGDex and PpgDex find the movements of a night that also has a strong get-up. Before, the threshold was the mean plus 3 SD of the whole night. On made-up nights of 8 hours, one strong get-up hid 80 of 81 planted movements. On a night with noise only, the same threshold gave 229 to 572 false onsets. Now the threshold is the largest of three values:

- The mean plus 3 SD, taken again three times with each cell cut at the last threshold.
- Eight times the median of the covered cells.
- A floor of 8 mg, or the same share of full scale for the gyroscope.

ECGDex now takes the change of the chest signal over about 20 ms at each sample rate. Before, it took two neighbour samples, so at 200 Hz the new threshold hid each turn of a made-up strap. Below 75 Hz nothing changes.

One hour of strong movement still hides the other movements. A noisy sensor can also hide weak movements, because the limit of eight medians rises with the noise. One made-up strap at 50 Hz had noise of 2 mg to each side. There, turns of 150 mg disappear. The old threshold found them all.

Inside 30 seconds the first candidate stands, as before. So a lower threshold can move a mark to a weaker peak in front. Two counts on open data with wrist sensors had their lines set before the run:

- **First set, 30 nights, about 50 to 57 Hz:** the rate line passed. The median was 13.4 onsets per hour. The line on kept onsets failed. The line asks that 95 % of the old onsets keep their time within 5 seconds. Of the 29 judged nights, 21 were below it. The 30-second rule caused each loss, not the threshold.
- **Second set, 25 people with a sensor on each wrist, 85.7 Hz:** the test of "strongest first" failed. The median agreement of the two wrists was 0.283 for it and 0.294 for "first wins". So "first wins" stays.

Both counts took two neighbour samples. That is the form of this change below 75 Hz only. So the second count, at 85.7 Hz, does not test the 20 ms form.

No count compared the new threshold with the old one on the agreement of two sensors. That comparison is not measured. No open count used a chest sensor.
