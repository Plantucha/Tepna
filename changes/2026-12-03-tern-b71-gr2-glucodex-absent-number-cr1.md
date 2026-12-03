---
bump: patch
type: fixed
brief: none
---

GlucoDex no longer draws or grades a number it did not measure (GR-2, Tern batch 71 A4–A7).

- **A4.** The scatter drops a point with an absent axis value and says why. Before, a null risk drew at x = 0.5.
- **A5.** The TIR card prints the reading count.
- **A6.** A null GMI prints a dash and grades neutral. Before, it printed `null%` and graded ok.
- **A7.** An empty distribution is a refusal. Before, it drew 28 empty bars.
