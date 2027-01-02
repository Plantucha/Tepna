---
bump: patch
type: added
brief: none
---

**The workbench of the capture box has a System page, at `/workbench-system`.** It shows the devices, the CPAP card
and its live link, the network, the clock of the box, the capture settings, the alerts and the daemon.

The page sends the same requests as the monitor. A button that stops something asks first, and the question names each
sensor that is on the body. When the box refuses, the page asks a second time. A restart is done only when the daemon
has a new start time. A part with no answer says so, and the other parts stay. No calculation, threshold, signal file
or present route changes.
