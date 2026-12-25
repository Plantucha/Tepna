---
bump: patch
type: fixed
---
`ADAPTERHCI.csv` has a new last column, `bluez_lists`: what BlueZ says of each radio at each poll. The column is empty when BlueZ gives no answer. An old file keeps its bytes, and the new header goes in one time below the old rows.

The night verdict of the radios reads the column with its present rule. A radio that BlueZ does not list for two polls in a row is FAIL. For one poll it is SHORTFALL. This is true also when each probe of the radio answered. An old row reads null, and the verdict of an old night does not change.
