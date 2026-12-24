---
bump: patch
type: fixed
brief: none
---

Five absence faults of `capture-host/allan.py`. `segments_by_gap` cuts a series also where a sample
time goes back, and on each side of a time that is `None` or not finite. `stability` says
`no-finite-sample` for a series with no finite sample, where it said `too-few-taus`.

A `None` classification has a reason beside it (`classification_reason`, `mdev_classification_reason`, and
`reasons` from `identify`). `mtie.flat` is `None` when the longest window holds no excursion (0/0).
`noise_id` gives a refusal record with a reason for each cause and never a bare `None`. A clean series
keeps each value.
