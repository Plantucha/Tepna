---
bump: patch
type: fixed
brief: none
---

- **The archive export names an overlap of two rounds.** One round filled the shared time, and the samples of the other one reached no file. The export now gives the time and the number of these samples.
- **The card comparison checks the sample rate of the card.** A card at another rate gave a low correlation with no reason. The tool now names the two rates, scores none of these blocks and ends with code 1.
- **The end of a CPAP session reads only the end of the clock file.** The read of the whole file held the event loop for longer each day.
- **The AS11 frame reader keeps the good frame after a cut one.** When the link lost bytes, the reader removed the next frame together with the bad one.
