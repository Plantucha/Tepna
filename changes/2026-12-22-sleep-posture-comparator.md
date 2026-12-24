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

The chest motion vote ranks the windows of one night, so its count of wake windows is not time awake. The card says so, and the common share of all sources leaves the vote out. Below 48 shared windows (4 h), the card marks the agreement beyond chance with "few windows".

ECGDex takes the vote from the motion index before it rounds the index. On a night where the motion has no range, no window has a vote, and the card names that reason.

The motion index of ECGDex compares epochs inside one night. Its level does not give an amount of motion. A night with no range now states that reason beside the index.
