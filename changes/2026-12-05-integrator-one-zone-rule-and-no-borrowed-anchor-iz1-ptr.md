---
bump: patch
type: fixed
brief: none
---

Integrator: `segmentsOverlap` now applies the zone rule of `overlapInterval` and `overlapIntervals`,
so two sparse records in two declared zones get one answer from all three readers. An envelope that
declares no start no longer dates a clock-only event row from a sibling row's stamp: the row refuses
under `no-date-anchor`, and the record, the file warning and the chip carry its count.
