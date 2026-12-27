---
bump: patch
type: fixed
---

fix(integrator): the device AHI comes only from a CPAP night that overlaps the oximetry night

- **Device AHI.** The card took the first CPAP file and tested no time, so a CPAP night one week later gave
  its AHI to the oximetry night. Only a CPAP night with recorded time in common counts now. If none has, the
  card shows no AHI and gives the reason. If more than one has, the card names each night and gives no gap
  to the confirmed index.
- **Heart rate.** Two files of one node gave a different bias in each file order. The file with more windows
  is now in the comparison, and the page names the other file with the reason.
