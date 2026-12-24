---
bump: minor
type: fixed
brief: none
---

The ECGDex CVHR index leaves out the correct seconds when noise comes before a dropout.

The index does not use the seconds near a dropout. The list of dropouts had the numbers of all beats, but the detector gets only the beats that pass the quality filter. After one removed beat, the list pointed at a wrong place.

- The detector now reads each dropout as a span in seconds. A removed beat cannot move it.
- The CVHR index, its events and its hours can change in a recording that has a removed beat and a dropout. They do not change when the filter removes no beat, unless the recording starts with more than 10 s without a beat. Those seconds are now a dropout too.
- In one made-up signal with noise and then a dropout, the hours of the index came from 387 s. The same signal without noise gives 278 s, and the new code gives 278 s for both.

The check used made-up signals only.
