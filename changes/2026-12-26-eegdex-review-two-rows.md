---
bump: patch
type: fixed
nodes: [EEGDex]
brief: none
---

The EEGDex review names an old stage name, and it counts the stretches behind the slow-wave decay.

- **Old stage names:** an export from before 2026-11-26 can hold the stages W, N1, N2 and N3. The page hatched these epochs and said nothing, so a scored night looked unscored. Now the card counts these epochs, lists the names and says that each one has a score. It maps no name to its four classes.
- **Slow-wave decay:** the review said "least squares over — NREM stretches". The export now holds `swaPopulation`, with the stretches of the night, the measured ones and the excluded ones. For an older export, the review counts the stored stretches and leaves the excluded count as a dash.
- **Changed file:** a `swaPopulation` that holds a number or a text printed "undefined". It now reads as an older export.
- **Hatched columns:** the note now covers an old stage name and a column that merges epochs.
