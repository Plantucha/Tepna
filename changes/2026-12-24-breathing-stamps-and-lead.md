---
bump: patch
type: fixed
---
The breathing page now compares the host time with the device time of the strap, ECG and pulse files. Two small steps back of the host clock add up, so a file whose clock lost more than 5 seconds gets a refusal. The page saw only one step at a time before.

ECGDex and the breathing page read the height of a beat with the sign of the lead. A recording with the two electrodes the other way round now gives a breathing rate from its beats. It gave none before.
