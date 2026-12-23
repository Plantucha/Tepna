---
bump: patch
type: added
---
A new tool, `tools/vrtet-score.mjs`, holds the scoring core of study 6 (Vrtet): does the motion vote of ECGDex agree with a sleep laboratory? It takes each vote from the shipped `ECGDSP.accExtras` and each posture from the shipped `MOTIONDSP.classifyGravity`, so it copies no rule. It splits the recordings by file name and builds the 5-minute reference. It computes kappa with a bootstrap interval over persons.

Its gates read the point and the interval. Three floors come before pass and fail: the count of recordings, the voted share and the covered share. The tool puts each sample in the slot of its own stamp, so an absent row moves no later epoch.

Its known-answer test runs on made-up nights only. The tool has no reader of a real set yet.
