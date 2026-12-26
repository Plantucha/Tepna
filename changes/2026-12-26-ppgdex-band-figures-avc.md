---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---

PpgDex keeps three significant figures in a band power below 100 ms². Before, a band from 1 ms² was a whole number, so a true 1.4 ms² printed as 1. Total power stays the exact sum of the three bands. The page shows it with no floating-point dust.
