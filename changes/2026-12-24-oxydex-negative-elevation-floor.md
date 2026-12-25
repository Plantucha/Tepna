---
bump: patch
type: fixed
brief: none
---

OxyDex no longer raises the SpO₂ norm for an elevation below sea level.

- An elevation of −400 m gave an adjustment of −1. Thus each SpO₂ threshold of the night cards moved up by 1 %. The altitude rule lowers the norm above sea level only.
- The adjustment now has a floor of 0, the sea-level answer. The cap of 7 does not change. An elevation that is not measured still gives 0.
