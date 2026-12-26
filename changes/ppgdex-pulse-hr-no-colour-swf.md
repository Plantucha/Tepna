---
bump: patch
type: changed
brief: none
---
PPGDex: the pulse HR takes no colour from the age estimate of the app.

- The estimate `expRHR` is `60 + 0.12 × (age − 30)`. It is a line of the app and it has no source.
- The bench card shows the pulse HR with no colour.
- The Pulse HR tile shows "app estimate ~N bpm" for an entered age, in place of "age norm ~N".
- The profile list says "app estimate for the age" in place of "age-typical resting".
- No value moves. The result still carries `expRHR`.
