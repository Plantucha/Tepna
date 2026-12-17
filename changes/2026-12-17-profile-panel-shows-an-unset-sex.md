---
bump: patch
type: fixed
brief: none
---
The profile panel showed `Male` as the selected sex for a person who never answered. The choice had no chip, and its caption read the same as an entered value. A man could not confirm it, because a list sends no event for the option already shown.

The list now starts at `Not set`, with a `default` chip and a caption that names the Male default. A person can choose Male, choose Female or clear the choice again. The norms still run on the declared default until a person answers. OxyDex, HRVDex, PulseDex, ECGDex, PpgDex and GlucoDex all carry this panel.
