---
bump: patch
type: fixed
---

**The GlucoDex fusion card computes the slope that it names, and seven texts match their values.** A read of `glucodex-app.js` found them, and each one has a test.

- With no slope in the ECG export, GlucoDex now fits the SD of ln RMSSD of each 30-minute window. Before, it fitted the level of ln RMSSD and printed that slope under the name of the SD slope.
- The risk value no longer takes the level of ln RMSSD. Below 12 epochs or three windows, the slope is absent and the page gives the reason.
- The green note on the fusion card now gives the shared minutes of the ECG and the CGM record. It also says that the glucose values are from the full CGM record.
- A fall of the dawn median now prints its own sign. Before, a fall of 10 printed `+-10`.
- The day table, the excursion rate and two table notes now follow the display unit.
- An absent percentage no longer takes the red colour, and an absent nutrition match no longer prints `0 shared days`.
