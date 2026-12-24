---
bump: minor
type: fixed
---
MotionDex keeps the breathing rate of each part of a chest recording that changes its sample rate. One step for the full recording set the filter and the coverage limit. When the fast part had more rows, the slower hours thus had no rate and read as not recorded.

- MotionDex now finds each stretch of one sample rate. Each stretch has its own filter and its own coverage limit.
- A new stretch starts when the median step of a 30 s block changes by a factor of 2 or more.
- A stretch below 4 rows in each second stays without a rate, as before.
- A recording with one sample rate keeps its numbers.

Two limits stay. Up to two windows beside a change of rate can read as not recorded. When most rows are in a part below 4 rows in each second, the full recording is still refused as `chest-rate-too-low`.

The check used made-up signals only. No real recording with a change of rate is known.
