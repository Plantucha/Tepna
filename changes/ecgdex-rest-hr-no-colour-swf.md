---
bump: patch
type: changed
brief: none
---
ECGDex: the rest HR takes no colour from the age estimate of the app.

- The estimate `expRHR` is `60 + 0.12 × (age − 30)`. It is a line of the app and it has no source.
- Three places show the rest HR with no colour: the tile, the table row and the bench card.
- The tile shows "app estimate ~N bpm" for an entered age, in place of "age norm ~N".
- The second limit of 62 bpm is gone. It had no source.
- No value moves. The export still carries `expectedRestHRForAge`.
