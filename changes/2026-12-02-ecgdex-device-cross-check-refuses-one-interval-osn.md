---
bump: patch
type: fixed
---

ECGDex: the device-RR card refuses a device series that holds one finite interval. It names the reason `no-successive-pairs`. The card printed `null%` with two green pills and the line "Self-RR validated" over that series. A null difference now prints an em dash in the neutral class and takes no pill. The validation line needs both the RMSSD and the SDNN difference.

The device-HR card badges the `Mean abs error` and `Correlation r` rows. The ECGDex registry grades both `measured`, as the PulseDex registry grades its two siblings. The Bland–Altman plot draws nothing when the limits are null or no pair exists.
