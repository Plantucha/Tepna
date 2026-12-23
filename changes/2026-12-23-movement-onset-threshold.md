---
bump: patch
type: fixed
---

ECGDex and PpgDex find the movements of a night that also has a strong get-up. Before, the threshold was the mean plus 3 SD of the whole night. On made-up nights of 8 hours, one strong get-up hid 80 of 81 planted movements. On a night with noise only, the same threshold gave 229 to 572 false onsets. Now the threshold is the largest of three values:

- The mean plus 3 SD, taken again three times with each cell cut at the last threshold.
- Eight times the median of the covered cells.
- A floor of 8 mg, or the same share of full scale for the gyroscope.

One hour of strong movement still hides the other movements.

Inside 30 seconds the first candidate stands, as before. So a lower threshold can move a mark to a weaker peak in front. Two counts on open data with wrist sensors had their lines set before the run:

- **First set, 30 nights:** the rate line passed, with a median of 13.4 onsets per hour. The line on kept onsets failed. In 21 of 29 judged nights, less than 95 % of the old onsets kept their time within 5 seconds. The 30-second rule caused each loss, not the threshold.
- **Second set, 25 people with a sensor on each wrist:** the test of "strongest first" failed. The median agreement of the two wrists was 0.283 for it and 0.294 for "first wins". So "first wins" stays.

No count compared the new threshold with the old one on the agreement of two sensors. That comparison is not measured. No open count used a chest sensor.
