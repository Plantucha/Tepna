---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish the LF and HF peak frequencies and the VHF band

- `lfPeakHz` and `hfPeakHz` give the frequency of the largest spectral bin in each band. This is the centre frequency that the Task Force (1996) names for each component.
- `vhf` gives the power from 0.4 to 0.5 Hz. It stays outside total power, so `tp` still equals the sum of VLF, LF and HF.
- A band with no power holds no peak. That peak is null and names the cause.
- A series whose Nyquist sits below 0.5 Hz cannot hold the whole VHF band. VHF is null there and names the Nyquist.
- A long record takes the median over its scored 5 min windows. A PulseDex refusal carries the record's own reason.
- Both node exports carry the new fields in `hrv.frequency`. The ECGDex summary export carries them too.
- Both registries grade the peaks emerging. VHF is heuristic, because its band edges have no cited definition.
