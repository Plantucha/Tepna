---
bump: patch
type: fixed
brief: none
---

# Three fold readers take the night's stated zone, and refuse a night whose zone no reader can decide

`jitterfloor.night_floor`, `nightqc.arrival_quality` and `nightqc._rtc_span_h` each built a
`LocalStampResolver` with no zone. A fall-back hour then resolved against the READER's process zone.
One archive night therefore answered differently on the capture box and on a rig.

- Each reader takes the night's stated zone, which `night_zone` reads under unit TZ-1.
- A zone the night REFUSES yields no number. The floor refuses, the arrival offsets refuse, and the
  RTC span refuses, each under a reason that names the NIGHT.
- The device-only fields survive a refusal, because the device counter reads no zone.
