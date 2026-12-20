---
bump: patch
type: fixed
brief: EDGE-SETTLE-FLOOR-2026-10-18-BRIEF.md
---

The export keeps the settled window that each node computed on. The scrub list did not name the five window keys, so each export lost them and fusion found no common window.

The trio fold now measures the settle time before the cut and writes it in the export. The settle check judges that time. It gives no verdict on a cut export that does not hold it.

The Integrator and `tools/tch-multinight.mjs` give the reason when the sensors have no common window.
