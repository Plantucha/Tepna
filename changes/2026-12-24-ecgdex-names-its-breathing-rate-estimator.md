---
bump: patch
type: fixed
---

The ECGDex export now names the estimator that gave its breathing rate. The rate is the median of the 5-minute epochs, or the peak of one window when fewer than 3 epochs have a rate. The export gave the same method text for the two. A null rate now has no method. The rate itself does not change.
