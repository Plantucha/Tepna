---
bump: patch
type: fixed
brief: none
---

ECGDex reads the device stamp of each ECG row as an integer. Before, a stamp of 18 digits lost up to 64 ns, and a counter drawn at 130 Hz passed as a real clock. One count over 206 strap recordings found no real clock near the limit. That count holds no export of the phone logger.

The rate, the span, the drift and the spread of the device clock change in their last digits. The recording length and the content ID of an export change with them. In the fixtures, no verdict and no grade changes.
