---
bump: minor
type: added
---

feat(analysis): the trio night refuses when a device clock steps during the night

The three-cornered hat subtracts two heart rates of the same second. After a step in one time column,
each later second of that device is a different second, and the page gave the larger σ̂ with no word.
The seam files do not show it, because the capture writes a row only above its own limit.

The trio worker now reads the lag between each pair of devices along the night. A lag that moves by
1.5 s or more refuses the night as `clock-step`, with the size. A breath can also move the lag. So a move
needs a second look over a longer mean.

The night page and the power page show one of three states: a step, no step found, or not checked.
"No step found" gives the part of the night that was read, and names what the check cannot see. When less
than half of the night was read, the headline gives that part.

"Not checked" gives the size of a move that the second look did not find. The pages also give the count
and the limit of each recorded seam file.

Tested on made-up nights only. The figures of a night with no step do not change.
