---
bump: patch
type: fixed
brief: RESIDUE.md
---

OxyDex now computes the CDI thresholds over the measured SpO2 samples only. Before, the global mean and SD reduced over the raw column, so each absent second added 0 to the sum and a full spread term. Both thresholds moved, and the CDI moved with them. Below 60 measured samples the CDI now refuses with null, and every surface that reads it shows it as unavailable. On the two committed real nights the CDI moves from 0.07 to 0.34 and from 0.08 to 0.33 per hour.
