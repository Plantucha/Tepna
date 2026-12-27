---
bump: minor
type: fixed
apps: [OxyDex]
---

- **One second above the limit no longer splits or hides a desaturation.** An event now closes on the
  median of five samples, not on one sample. This is so for ODI-4, ODI-3 and each metric of the same events. An event counts when that level stays low for 10 s.
- **Two short falls to 90 with one second at 93 between them read as one event.** A fall with a short rise in each nine
  seconds counts. A clean fall keeps each field of its event.
- **Falls with no full rise between them read as one event, and the time between them is in its duration.** Five slow falls
  to 91 with 60 s at 94 between them counted as 4 ODI-4 events and count as 1 now, with a duration of 283 s. Each later fall
  is only 3 points deep, so ODI-3 counts all 5. The rate goes down on such a record.
- **A short dip sets no start and no end.** Only a stretch of 10 s or more does. A shorter stretch joins its neighbour when
  the pause between them is less than 10 s.
- **The self-gate judges each stretch of an event.** The event starts at the first stretch that passes, so one fast fall no
  longer takes out the slow falls behind it. The limit of 1.5 % per second does not change.
- **The Lapat AHI estimate keeps its own count.** Its coefficients come from a fit on the old rule, so the 3 % count for it
  still closes on one sample. The page says that this count can differ from ODI-3.
