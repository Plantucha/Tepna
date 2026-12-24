---
bump: patch
type: fixed
brief: none
---

EEGDex refuses a stage model file that holds a value which is not a finite number, and names the field, the place and the value. It also refuses a file whose epoch length is not 30 s. A sample rate that gives an odd number of samples in the 2 s window (for example 125.5 Hz) now reads `sample-rate-unsupported`. Before, it gave alpha and arousal columns of 0. The stages of the shipped model at a supported rate do not change.
