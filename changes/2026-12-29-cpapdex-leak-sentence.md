---
bump: patch
type: fixed
apps: [CPAPDex]
brief: none
---

The leak row of the page no longer calls the AHI trustworthy. Before this change the page said "leak within validity threshold" up to 10 % of large leak. The machine can miss events while the leak is above 24 L/min, so that sentence promised too much. The page now names the share of the mask-on time, or says that the night has no large leak. The export does not change.
