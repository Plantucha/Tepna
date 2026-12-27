---
bump: patch
type: added
nodes: [oxydex]
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

**A new tool runs the stage and pulse gate on sets whose labels are known to sit right.**

- `tools/oxydex-psga-control.mjs` runs gate B1 of `tools/oxydex-psga-read.mjs` five times. The labels as they are must pass.
- The same labels 5 epochs late and 5 epochs early must fail.
- Two more runs move the labels 3 epochs. They decide how small an error of the labels the gate can claim to see.
- A night that is in the pool two times counts one time.
- `--measure` tells how often the control passes on made-up nights.
- The tool opens no file of a set until a stamped text names the bytes of the deciding files.
- This change holds the tool only. It holds no result.
