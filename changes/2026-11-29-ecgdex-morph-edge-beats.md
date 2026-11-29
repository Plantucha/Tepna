---
bump: patch
type: fixed
nodes: [ECGDex]
brief: none
---

`ECGMorph.classifyBeats` published the first and last beat of every record as NORMAL beats that nothing examined. It filled every type with `'N'` and classified beats 1 to `n - 2`. Beat 0 has no left neighbour for the local median RR. The last beat has no next RR for the pause test. 

The default reads `'U'` now. The loop writes `'N'` only where three measurements described the beat. Those three are the local median RR, the width median and the template correlation.

Three readers took a phantom normal as measured. `beatsAssessed` divides `pvcBurden`, so two unexamined beats per record deflated the burden toward the reassuring side of the 0.5 % and 3 % severity bands. The bigeminy test let beat 0 stand as the `'N'` half of a cycle. And `medianBeat` admitted either edge as a template beat.

The committed ECGDex fixture reads `quality.n` 274 over 52 unassessed beats, where it read 276 over 50. The 60 s synthetic fixture assessed two beats before this change, and both of them were the edges. It publishes no `ectopy` burden now. It keeps the `pvc` count of 0 beside a `quality.n` of 0, so the basis stays legible.

Residue row `2026-11-28-ecgdex-morph-edge-beats-default-to-normal`.
