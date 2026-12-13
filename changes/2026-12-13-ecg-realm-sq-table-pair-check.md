---
bump: patch
type: fixed
brief: RESIDUE.md
---

The shared ECGDex leg in the realm manifest now carries sq-table.js (Shrike 555). Before, ECG_REALM and OXY_ECG_REALM loaded ecgdex-dsp.js without it. The export builder then threw by name, and measurement-walk.mjs died at its ECGDex recompute with exit 2. A new realm-manifest leg reds any realm that loads an SQTable-reading DSP without sq-table.js.

The ECG pair generator drops its own patch for that module. Its check now exits 1 when the committed export is absent, because it compared nothing. It also reads the paired OxyDex fixture and refuses when the ECG start is not that night's t0 plus the device offset. This change regenerates the committed ECG pair export, because a later ECGDex change had moved nine fields. The paired OxyDex fixture keeps its output, and only its input hash moves in the ledger.
