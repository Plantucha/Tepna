---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish the four symbolic dynamics families

- Both nodes quantise the analysed window into 6 equal bins over its own range. Each 3-beat word then falls into one family: 0V, 1V, 2LV or 2UV. The source is Porta et al. 2001 (IEEE Trans Biomed Eng, doi:10.1109/10.959324).
- Each figure is the share of all words in its family. A word across a removed member leaves the count.
- The window is the representative 5 min window on a long record, and the whole record on a short one. ECGDex reads the window SampEn reads, with its splice mask.
- PulseDex `windowAnalysis` now returns the removal mask of each window in `segBrks`. The representative window then reads its own mask.
- A window with no range, too few intervals or no whole word gives null and a named reason. A PulseDex refusal of the whole record carries the record's own reason.
- The ECGDex summary export and the PulseDex node-export carry a `symbolicDynamics` block. The block names the window and the word count. The ECGDex HRV table shows four rows.
- Both registries grade the four families emerging. The citation ledger holds the new DOI.
