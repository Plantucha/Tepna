---
bump: minor
type: fixed
apps: [OxyDex]
---

- **The page names the falls that the ODI leaves out.** Each place that shows ODI-4 or ODI-3 gives the count and
  the reason, for example "160 falls left out: faster than 1.5 % per second". The CSV has a row for it, and the
  export has `artifactFastFall` for both indices. No limit changes.
- **No green band hides a higher rate.** When the ODI-4 with the falls left out is in a higher band, the headline,
  the sidebar and the phone header show no green.
- **"Clean night" has two new limits.** The line says "Quiet night with falls left out" when the page shows no green for
  that reason. It says "Quiet night with a low value" when the lowest SpO₂ is below 90 %. No score changes.
- **A recording of 200,000 samples opens.** Before, a recording longer than about 125,000 samples ended in an error.
- **The page and the guide say that oximeters can read too high on dark skin.** Tepna did not measure this.
