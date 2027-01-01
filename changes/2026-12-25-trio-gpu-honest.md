---
bump: patch
type: fixed
---

**The WebGPU lane of the sensor trio power page no longer counts a window that did not run.** A buffer of zeros read as a negative variance in every window, with no error. One such window now stops the run, and the page shows the count.

**A lost graphics device no longer stays in use.** After a failure the page gives the reason, and the next run asks for a new device. If none comes, the worker pool runs. The lane name of a finished run stays with its figures.
