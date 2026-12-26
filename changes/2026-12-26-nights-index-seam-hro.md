---
bump: patch
type: fixed
brief: none
---

Make the Nights index refuse the hours and the coverage of a stream whose clock went back (reason `clock-seam`), give a read error no figure and no cache entry, publish a null session end when no end is known, and hold a wear decision for 300 s, with a longer hold between two equal decisions in the new fields `worn_held_s` and `unworn_held_s`.
