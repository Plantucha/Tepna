---
nodes: [ECGDex]
bump: patch
type: fixed
date: 2026-12-31
---

**ECGDex says why the surges index is absent.** Before, three places gave no cause, and two of them printed the word "null".

- The tile, the surges chart and the table now show a dash and the cause.
- The tile of the summary showed a code. It now shows words.
- The cause is in words, and they are the same words as in the sleep card.
- A recording of less than 90 minutes is too short for the surge search, and the tile says so.
- One cause said that too much of the recording is close to a dropout. But noise can be the cause too. The text now names a stretch with no usable beat, and it says "more than half".

No calculated value changes.
