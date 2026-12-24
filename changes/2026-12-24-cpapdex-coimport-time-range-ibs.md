---
bump: patch
type: fixed
---
CPAPDex: the co-import of an ECGDex export refuses a surge time that does not exist, for example `25:00:00`. Before, it moved the surge to a later time. The time `24:00:00` stays valid and means the next midnight. When no surge has a readable time, the page shows no corroboration share and states the reason.
