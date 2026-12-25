---
bump: patch
type: changed
brief: none
---
ECGDex: the rMSSD takes no colour from the age estimate of the app.

- The estimate `expRmssd` is a line that the app fitted. It has no source.
- `rmssdGrade` gives the neutral class on each arm. For an entered age its text is "App estimate ~N ms · not graded".
- Thus five places show no colour: the hero, the tile, the rMSSD row, the ln(rMSSD) row and the bench card.
- The hero note gives the measured value and the app estimate only. The words "above", "about typical" and "below" are gone.
- The reference column of the two rows shows "app estimate N", with no "≥".
- No value moves. The export still carries `expectedRMSSDForAge`.
