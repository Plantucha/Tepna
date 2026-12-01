---
bump: patch
type: changed
brief: none
---

The suite now kills eight mutants that survived the Shrike spine sweeps of 2026-12-01 (`kernel-constants.js`, `dex-export.js`, `metric-registry.js`). The change adds tests only.

- `fnv1a` must return the 32-bit FNV-1a reference value for three strings.
- `exportName` must keep the `HHMM` stamp when `spanDays` is 0.
- `coverageFromSegments` must merge two segments that touch exactly.
- The registry fallbacks must hide an unknown depth or an unregistered metric behind Advanced.
- An unknown evidence grade must get the Experimental badge.
- `setTier` must return the tier that it applied.
- With no stored tier, `getTier` must read Core.

The clock sweep had no survivors. X5 and K5 are equivalent, so they need no test.
