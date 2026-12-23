---
bump: patch
type: fixed
---

**One pair of clocks no longer moves a node.** Two nodes give one delay between them, and that delay cannot show which clock is wrong. The Integrator moved both nodes, in opposite directions, so the delay came back with the opposite sign and their events did not fuse. A pairwise finding now needs two or more partner nodes. With one partner no node moves, and the page prints one line for the pair.

The export has two new lists in `clockSkew`. `unattributed` holds each pair that disagrees and names no node. Each entry has the place of its two records, the matched events, the two event counts and `fitAgrees`. The rows of `pairs` have the same places.

The page prints the size of the delay only when a confident fit agrees with it. That fit reads the two records of the pair, so the order of the files does not change the line. If no fit agrees, the page says that the events are too few or too weak to compare the two clocks. `notApplied` holds each pairwise finding that the pooled fit held back.

When the pooled fit moves a node, no pairwise finding moves a second node. A measured shift and a readback of a device clock work as before.
