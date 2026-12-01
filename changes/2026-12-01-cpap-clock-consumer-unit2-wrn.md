---
bump: minor
type: added
---

CPAPDex reads the measured AS11 clock offset of each night and declares it beside the device clock.

The box writes `Tepna_CPAPCLOCK.json` (`tepna.cpap-clock/1`) per card night. CPAPDex now reads that file
beside the EDFs. It matches each session to the companion whose anchor window holds the session start,
so each night uses its own measured offset. CPAPDex carries no offset from one night to another.

CPAPDex does not move a time. The device axis stays verbatim (INV3 and INV4 of the STR ingest brief).
The export writes `recording.clockAlignment` on every night, with the rung and
`shiftMs = (hostZoneMin − deviceZoneMin)·60 000 − offsetSec·1000`. A consumer that wants the host axis
adds `shiftMs`. The night header names the rung and shows the host start beside the device start. With
no companion, the export states `rung: "none"` and `offsetSec: null`, never `0`.

Brief: `briefs/CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md` §4 (unit 2).
