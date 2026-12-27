---
bump: patch
type: fixed
brief: none
---

**capture-host: a hole in the device stamps of a CPAP recording gets a row beside the EDF.** The live EDF
puts each batch directly behind the last one. When the device left a hole, every later sample stood too
early, and no file said it. The skip file now has a kind for each row: a skipped batch, a hole or an
overlap. The last two have their length in milliseconds.

A step of 1,000 ms or less gets no row, because
the EDF states its start in whole seconds. Small steps in one direction add up. The bytes of the EDF do
not change, and no sample fills a hole. The night report states the count and the total length. It still
reads a skip file of the old shape.

Three smaller repairs come with it. A last-use stamp of the CPAP with the year 0 is now an absent value,
and it raises no error. The box watchdog names a connected device that has no sample stamp in its log. It
restarts nothing for that device. The CPAP inventory now replaces the night summary in one step, so a full
disk leaves the old summary whole.
