---
bump: patch
type: fixed
---

**The clock check gives no verdict for a window over a step that it could not settle.** A clock can step in the last rows of a file. The scan listed such a step as unsettled, but the verdict for the window still said continuous, with 100 % coverage. The verdict is now empty, and it names the reason `clock-step-unsettled`. One late row still keeps its verdict, and two late rows together do not.

A dropout directly after a late row now counts as lost time. The count of dropouts in an export can go up for such a file.
