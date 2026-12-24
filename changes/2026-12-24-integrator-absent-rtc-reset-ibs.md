---
bump: patch
type: fixed
---
Integrator: an export with no `rtcResetSuspect` field now reads as "unknown" and not as "no reset". The value stays "no reset" when the export has a verified RTC read, because OxyDex tests for a reset before it verifies the read. No veto and no finding changes.
