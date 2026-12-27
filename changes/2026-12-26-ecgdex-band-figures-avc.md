---
bump: patch
type: fixed
nodes: [ECGDex]
brief: none
---

ECGDex keeps three significant figures in a band power below 100 ms². Before, a band from 1 ms² was a whole number, so a true 1.4 ms² printed as 1. Total power stays the exact sum of the three bands. The page and the Welltory CSV show it with no floating-point dust.
