---
bump: major
type: changed
brief: none
---

Remove the HRV Score of PpgDex. The export has no `ansReadinessScore` key, and the hero shows the measured rMSSD in ms. The tile, the registry entry and the guide card are gone.
The rMSSD takes no colour on the hero, the tile, the bench card and the table row. One rule names why, for example a short record or a value above 250 ms. The registry depth of rMSSD is `basic`.

The Poincaré axes SD1 and SD2 take no colour, because SD1 is the rMSSD divided by √2.
