---
bump: minor
type: fixed
brief: PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md
---

PpgDex shows the amplitude LF %, HF % and LF/HF only when the pulse height holds a wave above the noise in both bands. Before this, a steady pulse height read an LF/HF near 0.35, which was the noise of the detector. A weak true ratio of 4 read 0.80.

The three figures are now absent for many records. The card and the export then name the cause, for example `no-hf-wave`. The export has one new count, `nWindowsReadable`. The two shares are now shares of the amplitude variance.

A wrist record under about 15 minutes gets no value, because the rule needs 5 windows after the edge cut.

Limit: a made-up record with one steady wave and noise of 0.01 % or less can still show a ratio near 100,000. No optical sensor is that quiet.
