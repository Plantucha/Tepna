---
bump: major
type: changed
brief: none
---

Remove the HRV Score of PpgDex. The export has no `ansReadinessScore` key, and the hero shows the measured rMSSD in ms. The tile, the registry entry and the guide card are gone.
The rMSSD takes a colour only against the age norm, on the hero, the tile, the bench card and the table row. It takes no colour above 250 ms or with no entered age. The registry depth of rMSSD is `basic`.
