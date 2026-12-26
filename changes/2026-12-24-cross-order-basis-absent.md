---
bump: patch
type: fixed
---

**A cross-recording metric with no value no longer names an order.** All eight nodes gave `orderBasis: "date"` for a metric that no recording holds. No value was there to put in order.

`orderBasis` is now `null` when the metric has no value. A metric with one value or more keeps `date` or `arrival`, as before.
