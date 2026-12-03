---
bump: patch
type: fixed
brief: none
---

The Integrator's motion gate now scores each HRV night over that night's own window. It also states the denominator behind its coverage (Tern batch 110, rows A1 and A2).

`gateHRVByMotion` built its window as `min(start)` to `max(end)` over every HRV source on the bus. `runFusion` then attached that one answer to every HRV consensus block. Two nights a day apart therefore shared a 26-hour window. The epochs of whichever night carried motion decided `quiet` for both. The other night then read a verdict over a stretch of clock it never occupied. The header over the gate always promised the window the HRV sources share.

So the gate now takes the INTERSECTION, which is the quantity that header names. `fuseHRVConsensus` publishes each block's own bounds as `windowMs`, beside the `window` label that names a day and carries no span. `runFusion` scores one gate per block over those bounds. A block whose sources share no window takes a refusal under its own name, `block-sources-share-no-window`. A bus with no MotionDex still attaches nothing, so those exports keep their bytes.

The result also carries `windowEpochs`, the epochs the window HOLDS. It sits beside the `coveredEpochs` that the accelerometer recorded. One recorded epoch of 240 used to publish `quiet: true` with `coverageAssumed: false` beside it. That pair stated no assumption while the gate assumed the other 239 epochs. 

Half the window is now the floor, inclusive, matching the half-coverage bar the kernel's `QFLOOR` sets. Below it `quiet` reads null under `coverage-below-floor`. The fraction and both counts still publish, because reduced coverage annotates where a discontinuity refuses. A declared `activityCadenceSec` sizes the window. Without one the gate measures the median inter-epoch delta. A series too short to hold one delta yields `windowEpochs: null`, under the reason `window-epochs-unknown`.

Two refusals replace one borrowed null. Motion that covers nothing inside the window now reads `no-recorded-epoch-in-window`. It used to return the same null as a bus carrying no MotionDex at all.

14 new assertions pin the two nights, the floor and its boundary, both unknown-denominator paths and each named reason.

Source: Tern batch 110, rows A1 and A2 (board #11953, #11959); audit `ABS-motiondex-activity-sleep.md`.
