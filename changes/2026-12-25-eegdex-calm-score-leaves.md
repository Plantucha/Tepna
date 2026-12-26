---
bump: major
type: fixed
brief: none
---

EEGDex no longer names a `Calm` score. The node never computed it: its text gave a blend of band ratios with no weights defined. Each night showed a dash with a reason, and the guide showed a card.

The table row, the metric entry, the guide card and the export field `refused.calmScore` leave. That field was always `null`. A stored review that still has it opens as before, and the page draws no row for it. No computed number changes. `% Contact` and `FAA` stay, each with its own reason.
