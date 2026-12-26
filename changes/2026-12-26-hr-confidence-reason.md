---
bump: patch
type: fixed
---

`ECGDSP.hrConfidence` says why its map is empty. A record with fewer than 20 beats, or with no peak list, gave an empty map and nothing else. The map stays empty. It now carries the reason and the beat count, in the same fields as the map of `beatConfidence`.

No page and no export changes.
