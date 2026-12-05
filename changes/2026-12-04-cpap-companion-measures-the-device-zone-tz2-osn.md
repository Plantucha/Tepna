---
bump: patch
type: fixed
brief: VIGIL-ZONE-TRAVELS-2026-12-04-BRIEF.md
---

# The CPAP clock companion measures the device zone of each night (TZ-2)

The companion placed each night with one constant zone for the SD clock of the machine.
A machine whose clock is set to a different zone then got a window in the wrong place.

- The companion now measures the zone from the night's own data.
- The zone is the file stamp minus the device clock reading at a session start that the box saw.
- The result must be near a quarter hour. A result off that grid gets the reason `device-zone-off-grid`.
- A night with no start that the box saw gets the reason `no-witnessed-session-start`.
- A night with no measured zone carries `deviceZoneMin: null`, no window and no offset.
- The constant stays as `deviceZoneExpectedMin`, and `deviceZoneAsExpected` reports a difference.
