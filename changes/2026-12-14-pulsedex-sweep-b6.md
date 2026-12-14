---
bump: patch
type: fixed
brief: RESIDUE.md
---
PulseDex keeps six unmeasured values unknown (API sweep B6).
NN50 over no read pair, and the PB index over a series with no band power, now read null.
SD1 and SD2 now read null when SDSD has fewer than two differences, never 0.
The export window count reads null when no window pass ran, in step with `hrv.time.epochs`.
A blank cell in a seam sidecar row now reads as absent, never as a 0 ms step.
The corrected-pair census now counts read pairs only, so it never exceeds `pairs`.
