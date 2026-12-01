---
bump: patch
type: fixed
---

Four windowed OxyDex night metrics added an ABSENT second to their arithmetic as a measured 0. The
binner publishes `hr: null` wherever it measured under 60 covered seconds and `parseCSV` writes
`spo2: null` for a hole, and `null + n` is `n` in JavaScript, so the hole entered each sum without a
`|| 0` anywhere in sight — the pattern lens does not find these, only the arithmetic around the hit.

- `computeSleepArch` took its 60-second HR mean and SD over the raw window. An all-absent minute had
  mean 0 and SD 0, the most stable minute a night can hold, and `sd < 5` IS the onset test — so the
  recording's first dropout was published as the sleep onset (`solMin 0.0` on the planted night). The
  mean and the SD now read the measured members only, and a window below a two-thirds support floor
  declares nothing.
- The same function's 5-minute centred smoother counted a hole in its sample count while adding 0 BPM
  to its sum, so the smoothed HR curve dived across every hole and the dive was counted as an
  ultradian valley. The window now adds and subtracts measured members under one test, so the count
  is the window's MEASURED support, and the valley comparison refuses an absent member — `null < 70`
  is true, so an absent neighbour used to make its own index a valley.
- `detectSpikes` summed an absent second into its 10-second baseline as 0 BPM, so the baseline ran low
  and `peakRise12 = peak − bl` ran high: a flat 80 BPM night with an absent baseline window reported
  an 80 BPM "rise" as an arousal spike. The baseline reads measured seconds only, needs five of its
  ten, and the trigger sample is read under `_has` like the two lookaheads beside it.
- `computeODI2` and `computeSpO2Overshoot` ran the same sum over SpO2. This one fails the OTHER way:
  a hole pulls the baseline DOWN, so a measured descent no longer clears `baseline − 2` and the event
  is swallowed — always the reassuring reading. On the planted night 300 absent seconds dropped the
  baseline from 95 % to about 6 % and hid a measured 95 → 92 descent entirely.
- `computeSpO2Overshoot` carried two more: `null < local − 1` is true, so an absent sample opened a
  re-rise nobody had recorded a descent for and the recovery was published as a reactive overshoot;
  and its post-window mean summed absent seconds as 0 %, under-reporting the overshoot it measures.

Six regression assertions pin the repairs, each beside a CONTROL that replaces the hole with a genuine
measurement and must still report the event — a fix that silences the detector is not a fix. Measured
against `26fe72f33` with the same inputs: `solMin` 0.0 → null, `ultradianValleys` 1 → 0, spikes 1 → 0,
`odi2Count` 0 → 1, `overshootCount` 1 → none; every control unchanged.
