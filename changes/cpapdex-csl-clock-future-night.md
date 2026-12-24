---
bump: patch
type: fixed
brief: none
---

Correct the CPAPDex time of periodic breathing and the 30-day compliance.

The Cheyne-Stokes file has its own start time. Each periodic-breathing span now uses it, so the event and the percentage put the span at its true place in the therapy. A file with no start time keeps the old place and names the reason.

A night that starts more than one day after the computer time no longer enters the 30-day compliance or the trends beside it. The tile states how many nights were left out.
