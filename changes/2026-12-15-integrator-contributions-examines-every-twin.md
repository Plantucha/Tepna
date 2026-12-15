---
bump: patch
type: fixed
brief: RESIDUE.md
---

The integrator-contributions gate no longer reports a full pass over a corpus it did not fully read (Shrike 575).

- A new check fails when the corpus holds a twin that no check reads.
- The population counts the checks that ran, so a new check moves it.
- The verdict names any source file the run read that differs from the commit.
- An unknown flag now refuses with exit 2, before the gate runs.
