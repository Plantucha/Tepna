---
bump: patch
type: fixed
brief: none
---

The trio-eligible population names every night it rejects and counts every file it drops. The status is UNKNOWN when the tool could not judge (Tern batch 102, rows A1 and A2).

`tools/trio-eligible-nights.mjs` published `rejected` as one subtraction. A reader could see how many night folders fell out, and never which ones or why. Each rejected night now carries its reasons from a published vocabulary. The reasons separate a folder short on exports from a fold the stamp never accepted. The per-reason tally comes from the classifier.

Three silent `continue` statements dropped a tracked file with no counter. Four kinds of file left no trace. A path outside a night folder, and a file that is not a node-export. A node outside the trio, and a second export of one node. The tool counts all four by reason and publishes the total.

The population block wrote `excluded: 0` as a constant. It now reads its three counts from the classifier. The block excludes a night whose `.trio-stamp` did not parse, because the fold instrument said nothing about it. That night read as a refusal before, and then as a disagreement with the tracked tree.

A run that accepts no night published a corpus of 0 under PASS. The status is UNKNOWN for that run, and for a corpus with no tracked night at all. The suite holds the committed artifact to an accepted list above zero. The tool selftest grew from 20 legs to 42. The published window count stays 17.

Source: Tern batch 102, rows A1 and A2 (board #11886, #11915).
