---
bump: minor
type: added
nodes: [Integrator, ECGDex, MotionDex, OxyDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator compares four sources on asleep or awake: the ECG stage network, the EEG stage network, the ring and the chest motion vote. It shows the share of equal answers and the agreement beyond chance. It also compares awake, REM and non-REM between the two networks. A graph shows one lane for each source.

A second card compares the posture of ECGDex with the posture of MotionDex. It says which accelerometer MotionDex read.

ECGDex exports the motion vote of each window. MotionDex exports the posture runs of the night. OxyDex exports its asleep or awake segments. An absent source keeps its name and its reason.

The registries of ECGDex and OxyDex now hold the grade of the motion vote and of the asleep or awake segments.
