---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---
The comparison of a live flow with the card flow now refuses a pair whose clock offset is outside its reach of 5 s. Before, it compared different breaths and still gave a scale, a bias and two limits.

- A second search over 310 s only refuses. It never aligns the files.
- It needs 5 min of overlap at each offset. For shorter files the card says that no wide search ran.
- The pressure has no such rule. Its card warns when the comparison refuses the flow of the same files.
- When the comparison refuses every channel, the page now shows the reason of each channel.
- The ground of the rule is made-up flow only.
