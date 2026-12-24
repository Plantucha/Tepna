---
bump: patch
type: fixed
brief: none
---

GlucoDex no longer calls an ECG night "aligned" or "clear" when the glucose sensor recorded nothing during it. With no reading in that time, the page gives no verdict and says why. Less than 15 minutes of glucose on the ECG night also gives no "none", because an episode needs 15 minutes. An episode that was found stays.

When the sensor covered part of the night, the page and the export state the covered minutes. The text then says "none in the covered part", not "no nocturnal hypos on the ECG night".

Four smaller repairs:

- An absent nocturnal risk shows a dash, not the word "null".
- The overnight variability leaves out the false lows of a pressed sensor.
- An empty meal time adds no meal. Before, it added one at 07:30.
- A change of the meals redraws the fusion card.
