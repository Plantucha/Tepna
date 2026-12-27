---
bump: patch
type: fixed
---

fix(ppgdex): a limb position, a runs value and an index place each name what is absent

The limb-position chips of PpgDex give the epochs with no position one share with the name "not determined". Before, `unknown` had a chip as if it were a position, and an epoch with no value had none.

An empty value field of a runs row reads as null. Before, it read as the value 0. The span of the run does not change.

`relSecFilledRows` counts each row with no device counter when a file has a counter in fewer than 22 rows. Before, it stayed 0 there, although each such row has an estimated place.
