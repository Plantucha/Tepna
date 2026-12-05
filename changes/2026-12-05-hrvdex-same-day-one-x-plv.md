---
bump: patch
type: fixed
brief: none
---

# Two HRVDex sessions on one day share one x on a trend chart

The trend charts placed each session row by its index.
So a day with two sessions took two slots and read two days wide.
The chart engine now takes an optional `xDays` list, one day number per point, and places each point by its day.
`mkChart` passes the list to each line chart over the trend labels. A bar chart keeps its slots.
A list of the wrong length, out of order, with an absent day or over one day keeps the index axis.
