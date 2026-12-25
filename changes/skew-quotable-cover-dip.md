---
bump: patch
type: fixed
---

**A clock rate is quotable only where the points cover the span.** `clock_offset.estimate` read the span from the first point to the last point. One far point gave a recording of 17 minutes a baseline of 8 h. With that point 300 ms early, `certified` and `skew_quotable` were both true at -10.4 ppm for a true rate of 0.

The result now carries `span_mid80_sec`, the span of the middle 80 % of the points. `skew_quotable` needs that span to reach 0.8 of the one hour floor, and it needs the two earlier conditions too. The offset and `ok` do not change. Only tests read `skew_quotable` outside its own file today.
