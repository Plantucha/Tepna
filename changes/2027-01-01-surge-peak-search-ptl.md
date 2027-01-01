---
bump: minor
type: fixed
brief: none
---

ECGDex and PpgDex count heart-rate surges that come 31 to 33 seconds apart. Before, the search for the peak of a surge could take the peak of the next one. In made-up records, up to 4 in 10 of such surges were then lost.

- The search for a peak now stops when the heart rate falls 5 bpm from its highest point.
- Surges less than 25 seconds apart are outside the count. When they outnumber the counted surges, the index is absent.
- The reason is then "surges come less than 25 seconds apart".
- ECGDex uses the same rule for each third of the night. If one third fails it, the change of the surges over the night is absent.
- In ECGDex, a 5-minute window with such surges and no counted surge stays out of the coupling baseline.
- For surges of 5 bpm that come 24 to 27 seconds apart, the index falls. It was too low there before too.
- Both guides and the surge card of ECGDex say that the index can miss surges less than about 30 seconds apart.

GlucoDex reads the change over the night from an ECGDex file, so its autonomic risk can move for such a night.

No evidence grade changes, and the limits for the length of a surge stay the same.
