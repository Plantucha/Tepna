---
bump: minor
type: added
---

CPAPDex reads the measured AS11 clock offset of each night and puts the CPAP events on host time.

The box writes `Tepna_CPAPCLOCK.json` (`tepna.cpap-clock/1`) per card night. CPAPDex now reads that file
beside the EDFs. It matches each session to the companion whose anchor window holds the session start,
so each night uses its own measured offset. CPAPDex carries no offset from one night to another.

The shift is `(hostZoneMin − deviceZoneMin)·60 000 − offsetSec·1000` ms. CPAPDex applies it once, after
the parse and before the night build. The night header names the rung: `measured-disciplined` when the
box clock was held to PPS, `measured-host-relative` when not, and "device clock — not aligned" with a
reason when no companion covers the session. The export writes `recording.clockAlignment` on every
night; with no companion it states `rung: "none"` and `offsetSec: null`, never `0`.

Brief: `briefs/CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md` §4 (unit 2).
