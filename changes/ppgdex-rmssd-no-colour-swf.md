---
bump: patch
type: changed
brief: none
---
PPGDex: the rMSSD takes no colour from the age estimate of the app.

- The estimate `expRmssd` is a line that the app fitted. It has no source, and the flat limit of 30 ms has none.
- Four places show the rMSSD with no colour: the tile, the hero subscore, the bench card and the table row.
- The tile shows "app estimate ~N ms" for an entered age. With no entered age it shows "no reference with a source".
- The hero note gives the measured value and the app estimate only. The words "above", "about typical" and "below" are gone.
- The two advice texts, "favourable parasympathetic tone" and "watch recovery & load", are gone.
- No value moves. The export still carries `expectedRmssd`.
