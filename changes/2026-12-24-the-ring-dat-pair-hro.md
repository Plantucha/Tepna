---
bump: patch
type: fixed
brief: none
---

capture-host: the night QC now finds the stored file of the ring and reads the ring's clock error from it.

- The search looked for the stored `.dat` in the night folder, under a name that holds the device id. The pull writes it into `stored/`, and the name holds no id. So no real night had a fit.
- The QC now fits the four nearest stored files at most. The fit selects the file, and the name stamp makes only the short list. A night with no pair names the reason.
- The digest printed the start delay between the two files as a clock error. It now prints the name stamp minus the fitted start of the file.
- The digest compared that value with a drift. It now prints the distance from the clock readings of the ring. It adds a warning past 8 s. A clock set or a reset in the night stops the comparison.
