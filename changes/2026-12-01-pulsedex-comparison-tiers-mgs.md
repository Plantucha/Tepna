---
bump: patch
type: fixed
---

The PulseDex comparison card no longer draws a fabricated `experimental` disc on eight tiles.

`Bias`, `Limits of agreement`, `Mean abs diff`, `Within 25 ms`, `Correlation`, `Δ rMSSD`, `rMSSD ratio` and
`Transit-time variability` resolved to no `PULSE_REGISTRY` entry, so the badge fallback drew a hollow
`experimental` disc with no cite. Seven now inherit `measured` from a named sibling; the transit-time
surrogate has no sibling and reads `heuristic`. Decision #10743.
