---
nodes: [CPAPDex, ECGDex, GlucoDex, HRVDex, Integrator, MotionDex, OxyDex, PpgDex, PulseDex]
bump: patch
type: fixed
date: 2026-12-31
---

**An export no longer names a file that its page let go.** The record of inputs could only grow. After
Stop or Clear, an export still named the files of the load that you stopped or the recordings that you
removed.

Now Stop takes out each file that gave nothing to the page, and Clear takes out all of them. A
read that ends late adds nothing. No calculated value changes.
