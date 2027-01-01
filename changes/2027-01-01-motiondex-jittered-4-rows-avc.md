---
bump: patch
type: fixed
---
MotionDex keeps the respiratory rate of a chest stream at 4 rows in each second when its stamps have jitter. The median step of such a stream falls on either side of 250 ms by chance, and the limit had no margin. The node thus refused a part of the records as `chest-rate-too-low`. The limit now accepts a median step up to 2 % longer (255 ms). MotionDex still refuses a stream at 3.8 rows in each second or slower.

One limit stays: stamps on a coarse grid (20 ms or 100 ms) can still put the median step at 260 ms or more. The node then gives no rate, with the reason `chest-rate-too-low`.
