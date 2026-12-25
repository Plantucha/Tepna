---
bump: patch
type: fixed
brief: none
---

**The 31-day comparison no longer shifts a corner by the error of a device clock.** The three corners carry the time of the capture-host. The tool subtracted the skew in `CLOCKSYNC.csv` from that time. That skew is the error of the clock in the device, so the shift moved a corner whose time was correct.

- `tools/stitch-31d-run.mjs` shifts no corner. Each night and the result name the axis `host`.
- Each night keeps the skew as a note for its corner, with the event name. `resynced` is an error before a repair, and `uncorrectable` is an error that stayed.
- An `unreadable` clock gives its event and no number.
- The status `clock-unusable` and the two counts of uncorrected nights are gone, because no night needs that correction.
- `SIDECARS.json` holds `clock_notes` in the place of `clock_offsets`. A skew that is not finite is absent from it, because JSON has no such number.

A result that is on disk stays as it is until the next run of the tool.
