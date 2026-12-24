---
bump: patch
type: fixed
---

**Clocks that all disagree now get a line on the page.** The Integrator names a wrong clock only when two or more partner nodes agree about it. When three clocks all disagreed, or a third node took no side, it named no node. It also said nothing about the pairs that disagreed.

`clockSkew.unattributed` in the export now holds these pairs too, with the reason `no-single-clock`. The reason `one-pair-only` stays for a node with one partner. A pair stays out of the list when a finding names one of its two nodes. The page prints one line for each pair, and no more nodes move than before.
