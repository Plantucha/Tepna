---
bump: patch
type: fixed
brief: none
---

Make the Nights index refuse the hours and the coverage of a stream whose clock went back (reason `clock-seam`).

- A read error has no figure and no cache entry.
- The session end is null when no end is known.
- A wear decision holds for 300 s. Between two equal decisions it holds longer.
- The new fields `worn_held_s` and `unworn_held_s` publish that longer hold.
