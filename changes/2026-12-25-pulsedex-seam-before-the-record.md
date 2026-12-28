---
bump: patch
type: fixed
brief: none
---

A clock seam that the capture box recorded before a PulseDex record starts no longer refuses the variability of the whole record. PulseDex put such a seam on the first beat. It now counts the seam as unplaced and says how many seams came before the start. A seam exactly on the first beat stays placed, and it refuses nothing because it breaks no join between two beats.
