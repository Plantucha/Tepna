---
bump: patch
type: fixed
---

The OxyDex summary CSV no longer stops when a sleep stage has desaturations with no recorded depth. That stage now prints `depth not recorded` with its event count. The mean depth of a stage now divides by the events that carry a depth, as the fusion card and the JSON export already do. A stage with some depths names how many events they come from. A stage with a depth on each event keeps its text.
