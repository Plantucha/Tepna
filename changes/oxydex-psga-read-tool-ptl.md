---
bump: patch
type: added
nodes: [OxyDex]
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

**A new tool checks if scored sleep stages sit where the pulse is. After that it reads the OxyDex stage network once.**

- `tools/oxydex-psga-read.mjs` moves the labels from 20 epochs early to 20 epochs late. Near a shift of zero, the pulse must differ most between wake and sleep.
- The network runs only after that gate passes.
- `--measure` tells how many late nights the gate can miss, on made-up nights.
- It also tells how often the gate fails labels that sit right.
- The tool opens no record until a stamped text names the bytes of the deciding files.
- A recording is out when its first hour file is absent or its hour files do not follow each other.
- A folder with another count of recordings opens no file.
- A file that the disk refuses, or that ends early, stops the run before the gate. The tool then prints no figure.
- This change holds the tool only. It holds no result.
