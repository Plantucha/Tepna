---
bump: minor
type: added
brief: CPAP-AS11-BLE-WIRE-NOW-2026-09-07-BRIEF.md
---

Decode the flow, pressure and leak that the CPAP machine archives, and score them against its card.

The capture box already pulls these signals over Bluetooth each morning, and nothing read them. Over 11
nights in a row, flow and pressure agree with the card at a correlation of 0.995 or better. The time
stamps of the archive slip by up to 6 seconds in a night, and the new command measures that slip.
