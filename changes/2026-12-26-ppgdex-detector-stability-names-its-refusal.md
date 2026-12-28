---
bump: patch
type: fixed
brief: none
---

PpgDex names the cause when it gives no detector stability. There are six causes, for example too few beats or too few device markers. Before this change each cause gave a bare null, and the card of a recording with device markers then showed nothing.

The card now prints the cause with its counts. The export has the new key `stabilityReason` beside the absent value.
