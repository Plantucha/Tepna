---
bump: patch
type: fixed
brief: RESIDUE.md
---

`cpapdex-cross.js` holds two arms that weight a night by its MASK-ON hours. The envelope arm reads
`crossnight-envelope.js`, which floors an unmeasured night at `W_FLOOR = 0.05` and counts it on
`weightAbsentCount`. The legacy fallback arm passed `nightWeight(n)` straight into `crossNight`, and
`nightWeight` answers `null` when the night states no usage hours.

`crossNight` reads `p.w != null ? p.w : 1`. A `null` weight therefore became `1`, so an unmeasured
night weighed MORE than every night that stated its hours. The §∅ rule says a consumer cannot null
what it cannot distinguish, and a derived weight is the measured exception: nulling it does not refuse,
it promotes the night to a full recording.

The fallback arm now floors the weight at `W_FLOOR` and reports the absence out of band on
`block.weightAbsentCount`. `ecgdex-cross.js` took this shape first in PR #6802. The key is always
present, never conditional. A reader can tell "no night was unmeasured" from "this build does not
report the count".

Measured on two nights, `residualAHI` 10 and 20, the second night without usage hours:

| arm | before | after |
|---|---|---|
| fallback mean | 15 | 10.48 |
| `weightAbsentCount` | absent | 1 |

A night that MEASURES 0.1 usage hours also gives mean 10.48, and it reports
`weightAbsentCount: 0`. The flag is the only thing that separates an absence from a measured
near-zero night.

`tests/dex-tests.js` gains a 12-assertion group that builds `CPAPCross` in a realm with no
`crossnight-envelope.js`. The group reaches the fallback arm, which no other test covered. Against
`origin/main` the group reds on mean 15 and on the absent count.
