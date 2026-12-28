---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex names an apnea type only when it asserts the confirmed count.

- The type came from the latency of the pairs alone. A night with a count at or below chance, or with no chance level, still read "obstructive-type".
- Such a night now has no type. The tile and the CSV give the reason, and the story has no type sentence.
- The latency stays as a number, with its count of pairs.
- Export: `apneaType` is null there. The new key `apneaTypeReason` holds the reason, for example `at-or-below-chance` or `no-shared-window`.
