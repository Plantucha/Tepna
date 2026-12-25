---
bump: patch
type: fixed
brief: none
---

**The settings request refuses a part that is not an object.** A list in the place of an object gave the answer 500.
The answer is now 400, it names the part, and no setting changes.

**A device that nobody measured has no storage cost.** The settings page gave a Muse the cost of an O2Ring. The page
now counts the selected streams that have no measured cost and names them beside the total.

**The alert decodes the topic from the address.** A topic with a percent code in its address went out with the code
in its name.
