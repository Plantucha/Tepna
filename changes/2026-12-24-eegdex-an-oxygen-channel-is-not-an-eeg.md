---
bump: patch
type: fixed
brief: none
---

EEGDex no longer stages a channel that is not an EEG. It took the first label with an electrode name, so a channel `O2 Sat` at the start of the header became a night of sleep stages. The node now reads the unit of the channel. A label with a stated unit that is not a voltage is not a candidate. A label that names an ECG, EMG, EOG or leg signal needs the word `EEG` to be a candidate. A label with the word `EEG` goes before a bare electrode name.

The page and the export state which rule chose the channel. An absent unit does not refuse the channel, and the export then says `unit-not-stated`. Two new reasons name a refusal: `eeg-label-not-voltage` and `named-channel-not-voltage`.
