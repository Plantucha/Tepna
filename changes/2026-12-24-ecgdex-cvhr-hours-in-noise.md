---
bump: minor
type: fixed
brief: none
---

The ECGDex CVHR index does not count noise as recording time.

The index is the number of events for each hour. In noise the events disappear, but the noise seconds stayed in the hours. The index was then too low.

- The seconds that the heart-rate line refuses, with the reason `untrusted-beats`, leave the hours of the index. A second that is near a dropout leaves only one time.
- An event in a refused second does not count.
- The CVHR index, its events and its hours can change in a recording with noise. When more than half of the time is refused, the index is absent, with the reason `cvhr-exclusion-covers-most-of-span`.
- A made-up signal of 30 min has a true index of 72. With noise in 30 % of it, the index is now 70.7.

The check used made-up signals only.
