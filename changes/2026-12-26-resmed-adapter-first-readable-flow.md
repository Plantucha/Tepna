---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---
The ResMed adapter of the Data Unifier and OverDex now takes the first session with a readable flow. Before, it read the first session only. It thus refused a night that opened with an event file alone, although a later session had a flow. The start time comes from the same session as the flow.
