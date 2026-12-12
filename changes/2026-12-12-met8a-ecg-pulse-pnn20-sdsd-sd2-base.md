---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish pNN20 and SDSD, and name the series that SD2 reads

- Both nodes publish `pnn20`: the share of successive interval differences over 20 ms (Mietus et al. 2002, Heart, doi:10.1136/heart.88.4.378). It reads the same pairs as `pnn50`. A pair across a removed interval leaves the numerator and the denominator. With no measured pair, the value is null.
- ECGDex publishes `pnn20` on the basis of its `pnn50`. On a long record that is the 5-min epoch median, else the whole record. PulseDex publishes the whole-record value, as it does for `pnn50`.
- Both nodes publish `sdsd`, the spread that SD1 comes from. It refuses when SD1 refuses.
- Each Poincaré block now carries `sd2Base`. ECGDex removes each gap-spanning interval and does not interpolate (`whole-record-gaps-removed` or `representative-5min-gaps-removed`). PulseDex reads the whole cleaned record, with each artifact beat replaced in place (`whole-record-artifacts-replaced`). A tool that interpolates across removed spans keeps their variance, so it gives a higher SD2 on the same record. The value is null when SD2 is null.
- Both registries grade `pnn20` and `sdsd` validated. The SD2 citation in each registry names the base.
- The new test group holds 35 legs on synthetic records. Against the DSPs on main, 21 legs fail.
- The edit moves the `pulsedex-dsp.js` digest in the treatment-response yield pin. A paper-scale re-run held the yield at 233 intervention and 239 flat-control, and the pin history records the move.
