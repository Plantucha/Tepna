---
bump: patch
type: changed
---

Pin each browser-lane skip by its key, not by one count.
The browser lane had one `budget` ceiling in `tests/expected-skips.json`. The
rule said that it may only shrink, but it rose ten times in nineteen days, from
190 to 200. On 2026-11-30 it was equal to its census of 200. Thus the next new
skip made the lane red for that author. Also, a count cannot see a swap.

Now `browserLane.pins` names each skip by its `group :: test` key: 185 pins and
15 `corpusPins`. The data comes from a corpus-free tree at `eb12b8971`.

The gate makes the lane red for two causes. A skip with no pin is the first. A
pin with no skip is the second: that leg now runs, so its pin goes. A corpus
pin can go stale in a checkout that holds the recordings, and the gate
accepts that. The `reasonClasses` and `reasonInNameOnly` checks stay.
