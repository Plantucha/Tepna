---
bump: patch
type: fixed
brief: none
---

PulseDex grades each value against one limit pair. Before this change the hero, the tiles and the table each held their own limits, and one value got two colours on one page. An `SDNN` of 32 ms was amber in the table and red in the hero.

The first number is the good limit and the second is the low limit. `SDNN` has 50 and 35, and `rMSSD` 35 and 20. `Energy` has 60 and 40, and `Coherence` 50 and 30. `Baevsky SI` is good to 150 and high above 200. The `ABS` tile shows a value far from 0 as out of balance.

The `RSA Proxy` row is empty when the HF power is absent. It showed 0.

The registry gives the direction that the table grades. `PNS Effic` is better when low. `LF/HF`, `ABS` and `Stress-Focus` have a target in the middle, so they have no better direction. The registry holds no entry for the `HTN Pattern`, which the node removed before.
