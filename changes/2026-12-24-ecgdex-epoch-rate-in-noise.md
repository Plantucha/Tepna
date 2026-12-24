---
bump: minor
type: fixed
brief: none
---

The ECGDex 5-minute heart rate is absent when most of its beats are not reliable.

The beat filter compares each beat with the quality of the same recording. When noise fills about half of a recording, the noise passes the filter. A 5-minute row then showed a wrong rate, for example 120 bpm for a true 70.

- The heart-rate line refuses the seconds that no beat supports. A 5-minute window now has no row when more than half of its beats are in such seconds. The refused list names the cause, `untrusted-beats`.
- A window that already had a cause keeps it. A window with no beats is still `no-beats`.
- The export can have fewer 5-minute rows and more refused windows. The Integrator shows the new cause in words.
- Wrong rows can stay when noise fills half of a recording or more. In made-up noise the rule removed 82 % of the wrong rows. It kept 99.7 % of the correct rows.

The check used made-up signals only.
