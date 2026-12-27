---
bump: minor
type: fixed
apps: [OxyDex]
---

- **One second above the limit no longer splits or hides a desaturation.** ODI-4, ODI-3 and each metric of the same events
  now close an event on the median of five samples, not on one sample. An event counts when that level stays low for 10 s.
- **Two short falls to 90 with one second at 93 between them read as one event,** and a fall with a short rise in each nine
  seconds counts. A clean fall keeps each field of its event.
- A train of small rises, each less than the limit, reads as one event. The rate goes down on such a record.
