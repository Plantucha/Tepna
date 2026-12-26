---
bump: patch
type: fixed
brief: none
---

Start the window of the reconnect backoff rate at the start of the daemon. It started at the first backoff of a device before. A device that was quiet for hours now gets its rate and its budget warning in its first storm. In the first hour of the daemon the rate stays null with its reason.
