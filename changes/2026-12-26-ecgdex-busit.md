---
bump: minor
type: added
nodes: [ECGDex]
---

ECGDex has a better AF screen: Busit 0.3.

In short recordings at rest, its original program gave a false flag for 2 of 560 people without known fibrillation. On the same 560 people, the earlier rule gave 32.

The screen now also names a short episode. No study has tested the answer "short irregular episode". The earlier rule stays on the card, for comparison only.

In the export, `afScreen` holds the new answer with `engine: "busit-0.3"`. The old fields are in `afScreen.rrRule`.
