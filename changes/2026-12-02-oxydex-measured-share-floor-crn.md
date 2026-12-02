---
bump: patch
type: fixed
brief: none
---

OxyDex no longer calls a night "Clean night" or flags it `OK` when less than half of its rows hold a measured SpO₂. Below that 50 % floor the flags carry `NOT_FULLY_ASSESSED` with the measured share, and the impression line names the share. A burden that OxyDex finds on such a night keeps its severity word.
