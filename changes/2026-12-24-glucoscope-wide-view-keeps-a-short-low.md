---
bump: patch
type: fixed
---

**The GlucoDex scope keeps a short low in a wide view.** A read of `glucodex-render.js` found two faults, and each one has a test.

- A wide view now draws the lowest and the highest cell of each pixel bucket. Before, the scope drew each k-th cell and dropped the others. In a 90-day view, a 60-minute low was in the trace at about half of its positions. The minimap has the same repair.
- A run of `Low` or `High` rows now breaks the line in each view. Before, the line joined the two sides of a run shorter than the draw step. Its shade is now one pixel wide or more.
