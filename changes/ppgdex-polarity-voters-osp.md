---
bump: patch
type: fixed
brief: none
---

PpgDex takes the pulse polarity only from channels that show a plausible pulse rate and that share their beats with another channel. Before, two channels with no pulse, or with noise, could outvote the one good channel. PpgDex then read the good channel upside down, and each beat time moved. The two consensus workers and the study tools use the same rule.
