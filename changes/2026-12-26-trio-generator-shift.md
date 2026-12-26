---
bump: patch
type: fixed
brief: none
---

**The random generator of the sensor trio pages loses no bit now.** The generator of the page and of its worker used a shift that keeps the sign. It reached half of the states that it can hold, and one seed made it stop at 0. Now it is the generator of the WebGPU lane.

Each figure that the CPU draws moves a little for the same seed. The power tables of a run with no WebGPU are such figures. The bootstrap interval of a night is one too. It is on three pages: trio power, trio night and sigma with no reference. The four simulation tables of the paper come from a WebGPU run, so they do not move. The figures of that paper and its interval for one night come from the old generator.
