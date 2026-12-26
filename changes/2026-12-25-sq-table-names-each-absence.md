---
bump: patch
type: fixed
brief: none
---

The signal-quality table and the clock-drift panels print the reason when they have no number. On an ECG recording with no time reference, two drift panels showed only a title. The code counted absent windows as points of a line. Each empty panel now states its reason, and a recording with one window has a reason of its own.

When a sidecar removes a window, the ECGDex page now shows the count of windows before and after. It showed two dashes and called them a defect. A count in such a pair has no decimals. No export changes.
