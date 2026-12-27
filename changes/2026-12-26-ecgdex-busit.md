---
bump: minor
type: added
nodes: [ECGDex]
---

ECGDex has a better AF screen: Busit 0.3.

In short recordings at rest, its original program gave a false flag for 2 of 560 people without known fibrillation. The earlier rule gave one for 6.07 % of 1121 people.

The screen now also names a short episode. The earlier rule stays on the card, for comparison only.

In the export, `afScreen` holds the new answer with `engine: "busit-0.3"`. The old fields are in `afScreen.rrRule`.
