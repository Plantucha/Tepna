---
bump: patch
type: fixed
---

Four windowed OxyDex night metrics added an ABSENT second to their arithmetic as a measured 0. The
binner publishes `hr: null` wherever it measured under 60 covered seconds. `parseCSV` writes
`spo2: null` for a hole. `null + n` is `n` in JavaScript, so the hole entered each sum with no
`|| 0` anywhere in sight. The pattern lens cannot find these. Only the arithmetic around the hit can.

- `computeSleepArch` took its 60-second HR mean and SD over the raw window. An all-absent minute had
  mean 0 and SD 0, the most stable minute a night can hold. `sd < 5` IS the onset test, so the
  function reported the recording's first dropout as the sleep onset. It read `solMin 0.0` on the
  planted night. The mean and the SD now read the measured members only. A window under a
  two-thirds support floor declares nothing.
- The same function's 5-minute centred smoother counted a hole in its sample count and added 0 BPM
  to its sum. The smoothed HR curve therefore dived across every hole, and the valley detector read
  the dive as an ultradian valley. The window now adds and subtracts measured members under one
  test, so the count carries the window's MEASURED support. The valley comparison refuses an absent
  member. `null < 70` is true, so an absent neighbour used to make its own index a valley.
- `detectSpikes` summed an absent second into its 10-second baseline as 0 BPM. The baseline ran low,
  so `peakRise12 = peak − bl` ran high. A flat 80 BPM night with an absent baseline window reported
  an 80 BPM rise as an arousal spike. The baseline reads measured seconds only, and needs five of
  its ten. The trigger sample now reads under `_has`, like the two lookaheads beside it.
- `computeODI2` and `computeSpO2Overshoot` ran the same sum over SpO2. This one fails the OTHER way.
  A hole pulls the baseline DOWN, so a measured descent no longer clears `baseline − 2` and the
  function drops the event. That is always the reassuring reading. On the planted night 300 absent
  seconds dropped the baseline from 95 % to about 6 %, and hid a measured 95 → 92 descent.
- `computeSpO2Overshoot` carried two more. `null < local − 1` is true, so an absent sample opened a
  re-rise that no descent preceded, and the function published the recovery as a reactive overshoot.
  Its post-window mean also summed absent seconds as 0 %, which under-reports the overshoot it
  measures.

Six regression assertions pin the repairs. Each one sits beside a CONTROL that replaces the hole with
a genuine measurement, and the control must still report the event. A fix that silences the detector
is not a fix.

| metric | before | after | control |
|---|---|---|---|
| `computeSleepArch` `solMin` | 0.0 | `null` | 0.0 both |
| `computeSleepArch` `ultradianValleys` | 1 | 0 | 1 both |
| `detectSpikes` spike count | 1 | 0 | 1 both |
| `computeODI2` `odi2Count` | 0 | 1 | 1 both |
| `computeSpO2Overshoot` `overshootCount` | 1 | none | 1 both |

The before column is `26fe72f33`. The after column is this branch. Both columns read the same planted
inputs.
