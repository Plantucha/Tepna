---
bump: patch
type: fixed
---

**Four small repairs to the GlucoDex page.** A read of `glucodex-render.js` found them, and each one has a test.

- A record with less than one hour of data now gives its active time in minutes. Before, a record of 25 minutes printed `0h`.
- The AGP draws the median and the bands of each half hour at the middle of that half hour. Before, they sat 15 minutes early and the band stopped at 23:30.
- The legend of the glucose histogram now names grid cells. It gives the count of the cells that the cleaner filled across short gaps.
- One zoom step no longer makes the scope view wider than a short record.
