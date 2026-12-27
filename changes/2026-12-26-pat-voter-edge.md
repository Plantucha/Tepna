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

The four PAT tools now meet the tool requirements of board #29353. Each one refuses an unknown flag
with exit 2. `pat-matchrate-strict` ran the whole study there before. It has a self-test of 20 legs now,
on made-up trains. It exits 2 when it scores no night, and so does `pat-fiducial-compare`. Both exited 0.

`pat-window-oracle` refuses a `--half-width` or `--search-max` that is no number above 0. Its header
prints the search limit of the run. New legs start each tool and read the exit code.
