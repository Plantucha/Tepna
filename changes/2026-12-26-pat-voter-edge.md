---
bump: patch
type: fixed
---

fix(tools): the PAT half point is read on the channel that gave the feet

With one voting optical channel, the PPG loader of the PAT tools read the half point and the CFD
point on another channel. It now reads both on the voter. With two or more voters nothing changes.

The record now holds the number of voters, and it says if the reference channel voted.
`pat-fiducial-compare` and `pat-window-oracle` print that mark for each night, with a count.

An absent sample before the crossing now gives `null` and not `NaN`. The pick rule and each published
PAT figure stay.

`pat-matchrate-strict` now refuses an unknown flag with exit 2. Before, `--selftest` ran the whole
study and exited 0, and the tool has no selftest.
