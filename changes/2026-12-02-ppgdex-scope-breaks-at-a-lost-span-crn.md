---
bump: patch
type: fixed
brief: none
---

The PpgDex scope now places each sample at its time on the axis, not at its index. The trace stops at each lost span, the scope shades the hole and names its length, and the mini-map marks it. The scope reads the holes from the coverage that the DSP already publishes, so the page adds no second gap rule.

The AI and PI drift charts now get every window, with a null for each refused window, so each chart breaks at the hole. A second session of the same length no longer opens with the y window of the first session.

Fleet-Session: Crane
