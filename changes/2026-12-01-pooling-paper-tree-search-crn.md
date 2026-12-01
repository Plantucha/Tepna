---
bump: patch
type: fixed
brief: RESIDUE.md
---

`papers/ppg-quality-gate-pooling.html` §3.5 and §3.6 print their producer's command with
`--dir <captures>`, a placeholder, so a reader cannot tell which capture tree gave 1,199 epochs over
13 nights. §3.7 now records the search for that tree as Table 7. §3.5 and §3.6 now point to it. The
table gives counts per tree only, with no per-night value.

The §3.5 invocation ran over every capture tree under `/srv/data/tepna-corpus/`, and no tree
reproduces the population. The run at `89e0d8107`, the commit that §3.5 names, reads `Ecg nightly`
within one epoch of the later runs, so the commit is not the cause. The 13 largest nights of
`Ecg nightly` hold at most 1,088 epochs, so no subset of that tree fits.

No producer changed, no analysis record changed and no published cell moved. Row
`2026-11-30-two-produced-paper-sections-do-not-name-the-capture-tree-they-read` stays open.
