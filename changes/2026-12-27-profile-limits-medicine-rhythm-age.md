---
bump: minor
type: fixed
nodes: [ECGDex, PpgDex, PulseDex, HRVDex, OxyDex, GlucoDex, CPAPDex]
---

The shared profile now knows when a personal number has no meaning.

- One table gives the limits for a beta blocker, for atrial fibrillation and for an age below 18. It gives the reason in words for each limit.
- An age below 18 stays the age that you entered. Before, the profile replaced it with 42 and used that in the formulas for adults.
- With an age below 18, the panel shows no highest heart rate, VO₂, weight class or energy need. With a beta blocker, it shows no highest heart rate from the age formula. A highest rate that you enter stays.
- The panel shows "Not answered" for the medicine, rhythm and CPAP questions until you answer. Before, it showed "No".
- ECGDex: only a VO₂ that you enter is your entered ground truth. Before, an estimate from a different app could take that name.
