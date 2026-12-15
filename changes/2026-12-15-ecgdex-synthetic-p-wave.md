---
bump: patch
type: fixed
brief: RESIDUE.md
---

The ECGDex synthetic record now drops the P wave on a PVC and shrinks it on a PAC.
The edits read the template's own P and S centres, not literals that matched no row.
