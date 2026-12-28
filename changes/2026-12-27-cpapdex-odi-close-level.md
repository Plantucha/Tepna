---
bump: minor
type: fixed
apps: [CPAPDex]
---

- **One second above the limit, or one second with no value, no longer splits a desaturation.** The oximeter lane of
  CPAPDex now closes an event on the median of five samples, with the same rules as OxyDex. The suite gives both apps the
  same made-up nights and compares each event. The ODI of a night can go up or down.
- **An event over a gap states it.** `duration` counts the seconds that have a value, and `missingSec` counts the others.
- **A desaturation of 5 minutes or more keeps its length.** It stopped at about 4.5 minutes before.
- **The self-gate judges each stretch of an event.** One fast fall no longer takes out the slow falls behind it.
- **Each length is in seconds.** The lane counted samples, so at 0.5 Hz a fall had to last 20 s. The lane now reads the
  rate that the file states. A file at 1 Hz does not change by this rule.
- **A long gap leaves no reference for a short time.** After it, the lane needs 60 values before it calls a fall, as in
  OxyDex. One value was enough before.
