---
bump: patch
type: fixed
brief: none
---

The Integrator no longer compares the positions of an old ECGDex or MotionDex file. The old axis rule can exchange side and upright, so one body in an old and a new file gave a low agreement.

In an old file, the windows on the side and upright now have no position, and `old-axis-rule` is their reason. Back and front stay. A pair with an old file gives `null` for `agreePct` and `kappa`, with the same reason. The strips and the position lane say that the position is not known there. The share on the back counts these windows in its total.

With an old and a new file, the strips take the positions from the new one. When the dots and the strip on Breathing Events use different files, the note names both.
