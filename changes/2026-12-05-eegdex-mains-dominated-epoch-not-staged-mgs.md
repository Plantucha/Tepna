---
bump: patch
type: fixed
---

EEGDex refuses an epoch whose variance sits in one mains tone (residue row `2026-12-04-eegdex-an-open-input-with-line-noise-stages-as-sleep`).

An open lead carries only line noise. It neither rails nor holds a constant run, so the run census passed it and the stage model staged it as sleep. The epoch then counted in sleep efficiency.

A new detector reads the share of the epoch variance that one sinusoid holds at 50 or 60 Hz. It sweeps each line by 0.3 Hz either way, because mains drifts. An epoch at 0.5 or above reads `absentReason: 'mains-dominated'`, with no stage and no confidence. Each hypnogram row now carries `mainsShare`. The share is null when the sample rate cannot hold the line.

The night-level mains quality cell stays as it was. This change adds no night census.

`computeHash` moves for the EEGDex bundle, so I regenerated its fixtures.
