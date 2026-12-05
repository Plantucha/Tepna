---
bump: minor
type: added
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

# OxyDex stages every night with the Klimbat oximeter network

OxyDex now carries a stage network and scores each loaded night with it. The reader loads no file and
sets no switch. The network is the oximeter feature network of Klimbat release v0.1.0: five fitted
members, averaged. Its weights are CC BY 4.0.

The page stores each weight in half precision, which makes the file 2.9 MB. A test holds that file
against posteriors of the unrounded weights. The mean posterior stays within 2e-4 and no epoch changes
its stage, on 680 epochs of four synthetic tables.

The section shows a strip and a count of scored epochs. It shows no stage minutes. The grade is
`experimental`, because the paper tested the network on clinic oximeters and not on a ring. The fitted
formula stays on its switch, and the loaded control net did not change.
