---
bump: patch
type: fixed
---

The two ECGDex exports now name the estimator that gave the breathing rate. The rate is the median of the 5-minute epochs, or the peak of one window when fewer than 3 epochs have a rate. The node-export gave the same method text for the two, and the summary export gave no method. A null rate now has no method. The rate itself does not change.
