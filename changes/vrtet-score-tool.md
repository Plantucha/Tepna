---
bump: patch
type: added
---
A new tool, `tools/vrtet-score.mjs`, holds the scoring core of study 6 (Vrtet): does the motion vote of ECGDex agree with a sleep laboratory? It takes each vote from the shipped `ECGDSP.accExtras` and each posture from the shipped `MOTIONDSP.classifyGravity`, so it copies no rule. It splits the recordings by file name, builds the 5-minute reference, computes kappa with a bootstrap interval over recordings, and finds the axis map among the 24 rotations. Its known-answer test runs on made-up nights only. The tool has no reader of a real set yet.
