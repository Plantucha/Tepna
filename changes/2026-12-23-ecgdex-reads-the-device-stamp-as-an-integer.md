---
bump: patch
type: fixed
brief: none
---

ECGDex reads the device stamp of each ECG row as an integer. Before, a stamp of 18 digits lost up to 64 ns, and a counter drawn at 130 Hz passed as a real clock.

The rate, the span, the drift and the spread of the device clock change in their last digits. The recording length and the content ID of an export change with them. In one made-up fixture, the drawn counter is now named, and its drift is null. No grade changes.
