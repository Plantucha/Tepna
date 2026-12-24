---
bump: patch
type: fixed
---

**The σ-window derivation refuses each ECG beat that a hole with no length reaches.** The ECG merge writes `unmeasuredGaps`, but no reader used the list. In the stretch after such a hole, each beat stands early by a length that nobody measured, and `derive-sigma-window.mjs` wrote an HR row for it.

Now `beatsOverUnmeasured` in `tools/trio-fold-merge.mjs` puts each stretch on the beat clock of the DSP. It uses the device counter when the record has one, and else the index clock with the dead time of each measured gap. It refuses each beat whose interval touches a stretch, under the reason `unmeasured-gap`. The derivation skips those beats, and it prints the count. A record that does not say where its stretch ends gives null and refuses no beat.

`tools/trio-batch.mjs` still gives the ECGDex export over such a stretch. A refusal there needs an epoch reason in `ecgdex-dsp.js`, so this change does not close that site.
