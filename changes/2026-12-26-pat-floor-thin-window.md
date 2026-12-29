---
bump: patch
type: fixed
nodes: [PAT]
---

The PAT pages now count a 10-minute floor window that has fewer than 100 packets, or none. Before, such a window was in no count, so a stream that became thin after 40 minutes read as "4 of 4 windows usable". The window is now refused with the reason `few-packets`, and both pages give the number for each device. A short remainder at the end of a recording is also such a window. No floor and no corrected figure changes. The card can now warn that under half of the windows of a device anchor the floor.
