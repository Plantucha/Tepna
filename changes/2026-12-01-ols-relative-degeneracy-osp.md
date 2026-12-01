---
bump: patch
type: fixed
---

Seven cross-night engines refused a flat x on an ABSOLUTE floor, `Math.abs(den) < 1e-12`, and `den`
carries the scale of the x values. A flat x reaches exactly 0 only where x is exact in binary, so the
floor caught 600 samples of 0.5 and passed 600 samples of 0.4. The fit then answered a slope out of
rounding noise alone.

Measured 2026-12-01 at `f76a4efce` in a vm, over y = i mod 7 and 600 points: a flat x of 0.1 answered a
slope of 10.18 and 1/3 answered -320 in `ecgdex`, `glucodex`, `hrvdex`, `motiondex`, `oxydex`, `ppgdex`
and `pulsedex`. `cpapdex-cross.js` answered null at every x, because Magpie landed the relative test
there in #5844. This change ports that test, with its measurement, to the other seven files.

No live path reached the defect: the callers pass the night index or days since the first night, and a
flat `days` means equal stamps, where `den` is exactly 0. The new floor reads the spread of x against
x's own origin, and both live axes start at 0. The suite holds the tightest of them, six recordings ten
minutes apart, and a NaN in x still answers null.
