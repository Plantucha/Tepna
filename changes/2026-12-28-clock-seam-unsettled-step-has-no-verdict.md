---
bump: patch
type: fixed
---

**The clock check gives no verdict for a window over a step that it could not settle.** A clock can step in the last rows of a file. The scan listed such a step as unsettled, but the verdict for the window still said continuous, with 100 % coverage. The verdict is now empty, and it names the reason `clock-step-unsettled`. No number in OxyDex or PulseDex changes.
