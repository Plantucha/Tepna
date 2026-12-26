---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---
The ResMed adapter of the Data Unifier and OverDex now takes the first session with a readable flow. Before, it read the first session only. A night that opened with an event file alone was refused, although a later session had a flow. The start time comes from the same session as the flow.
