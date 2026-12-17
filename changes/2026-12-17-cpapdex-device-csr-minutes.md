---
bump: patch
type: fixed
brief: none
---

CPAPDex no longer shows the Cheyne-Stokes minutes of the device as a percent. The `CSR` field of
`STR.edf` holds minutes. CPAPDex now divides it by the `Duration` of the same day, and it keeps the
minutes in `deviceCsrMin`. A day with no `Duration` gets no percent. The cross-check against periodic
breathing no longer reports a false discrepancy on these days.
