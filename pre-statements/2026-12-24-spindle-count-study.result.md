<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the EEGDex spindle counts against expert marks (Prist)

**Date:** 2026-12-24. **Status: FAIL.** Lines L1, L3 and L5 do not pass. Line L2 passes.

- **Pre-statement:** `pre-statements/2026-12-23-prist-spindle-count.md`, SHA-256 `14cdfc9cd7262e9a7a4feb7632d72ac3b3538c06f41347a2bdaae2b32fbda5df`, stamped 2026-12-23 17:40:08 GMT (DigiCert, Sectigo).
- **Notes:** note 1 and note 2 (`3beeaf8c9bea5c0ddb82a5dc0b330caa188b7765a4f7a7f940b1b89f88cee1b2`). Before the run, the stamp check gave exit 0 on the text and on note 2.
- **The read:** one `--run` at 2026-12-24 02:09 UTC, under the GO of the coordinator (board #21882). It ran in a worktree at `c362c3348`. The first run (GO #21708) refused before it scored: `central-channel-not-one: excerpt 2`. Note 2 repaired that, and nobody runs the study a third time.
- **Code:** `tools/prist-score.mjs` `0d0ff71351b6ccf7eb5d158fa4a963de0224e927d68b21372b294d06b463aaec`; `eegdex-dsp.js` `c9b370742c1b832dd641dd92ddedd007146ab6ec14074ac2536f442f20890cfa`; reader `cpapdex-edf.js` `d9e3078c30ba951a4681f5263eaf79808264c16589d4656d78ff46f24774a6ee`.
- **Report of the tool:** SHA-256 `a7838c22175ba8a009cb6334ad5bc1ed2276beaff92f35bbf3cbbf27b72ae0da`. It stays on the rig.
- **Set:** DREAMS Sleep Spindles Database.
- **Credit,** in the words of the readme of the set:

  > University of Mons, TCTS Laboratory (Stéphanie Devuyst, Thierry Dutoit), and Université Libre de Bruxelles, CHU de Charleroi Sleep Laboratory (Myriam Kerkhofs).

- **Licence:** Creative Commons Attribution-NonCommercial-NoDerivs 3.0 Unported (CC BY-NC-ND 3.0).
- **No endorsement:** the authors of the set did not check, support or agree with EEGDex.

## The four lines

The tool read 8 excerpts, checked 8 and excluded none. Reference 1 has 322 marks in the first 1,000 s of each excerpt. The lower end is the jackknife lower end over the excerpts (m = 8, t = 2.365).

| Line | Quantity | Pooled | Lower end | Limit | Result |
|---|---|---|---|---|---|
| L1 | F1 by event | 0.454 | 0.298 | 0.40 or more | fail |
| L2 | recall by event | 0.894 | 0.848 | 0.30 or more | pass |
| L3 | precision by event | 0.304 | 0.163 | 0.30 or more | fail |
| L5 | median ratio detections / marks | 2.59 | leave-one-out 2.41 to 2.77 | 0.67 to 1.50 | fail |

No line has an excerpt with no value. No line passes only because of the removal of marks. For L5, the ratio of each of the 8 excerpts is outside 0.67 to 1.50, and no excerpt has fewer than 5 marks.

## Counts by excerpt

| Excerpt | Rate (Hz) | Channel | NREM (min) | Marks, ref. 1 | Marks removed | Detections | TP | FP | FN | F1 | Marks, ref. 2 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 100 | C3-A1 | 11.667 | 51 | 1 | 123 | 49 | 74 | 2 | 0.563 | 115 |
| 2 | 200 | CZ-A1 | 16.667 | 60 | 0 | 118 | 52 | 66 | 8 | 0.584 | 52 |
| 3 | 50 | C3-A1 | 15.667 | 5 | 0 | 129 | 4 | 125 | 1 | 0.060 | 40 |
| 4 | 200 | CZ-A1 | 10.167 | 12 | 32 | 72 | 9 | 63 | 3 | 0.214 | 22 |
| 5 | 200 | CZ-A1 | 13.667 | 56 | 0 | 129 | 52 | 77 | 4 | 0.562 | 86 |
| 6 | 200 | CZ-A1 | 15.667 | 72 | 0 | 134 | 62 | 72 | 10 | 0.602 | 87 |
| 7 | 200 | CZ-A1 | 16.167 | 18 | 0 | 108 | 15 | 93 | 3 | 0.238 | none |
| 8 | 200 | CZ-A1 | 12.167 | 48 | 0 | 133 | 45 | 88 | 3 | 0.497 | none |

- In each excerpt the tool merged no mark and cut no mark. It found no mark after the edge of the span. It excluded no epoch for a hole, for no baseline or for a short length.
- The vote of the stages had 0 ties and 0 epochs with no stage in each excerpt.
- One mark was shorter than 0.4 s, in excerpt 4.
- Reference 2 removed 4 marks in excerpt 3 and 3 in excerpt 4. The set has no reference 2 for excerpts 7 and 8.

## The descriptions

These figures are not lines, and they do not change the status.

- **Removed marks as misses:** pooled F1 0.443; lower ends L1 0.280, L2 0.601, L3 0.163.
- **Bootstrap:** 2000 draws, seed 20261223, 0 draws with no value. Intervals: recall 0.856 to 0.928, precision 0.183 to 0.398, F1 0.302 to 0.552.
- **Spearman correlation of the rates**, by excerpt: 0.619 (n = 8).
- **Other overlap limits:** F1 0.457 at IoU 0.1, 0.450 at IoU 0.25, 0.443 at IoU 0.3.
- **The six 200 Hz excerpts:** F1 0.490; lower ends L1 0.344, L2 0.835, L3 0.200.
- **Reference 2,** excerpts 1 to 6: F1 0.424; lower ends L1 0.292, L2 0.897, L3 0.167.
- **The two experts against each other,** excerpts 1 to 6: F1 0.696, recall 0.613, precision 0.805.

## What follows

- The detector finds most expert marks, but about 7 of 10 detections match no mark of reference 1.
- `spindleDensity` stays `heuristic` (Tern, board #21896). The stamped text forbids any tuning of the detector on this set.
- The sentence "no expert-scored spindle has judged it" is no longer true. Its repair is a separate change (Tern, board #21896).

## The files that the tool read

No person opened a file of the set. The tool did not read the 16 files of the two closed families (`Automatic_detection_excerpt1.txt` to `…8.txt` and `excerpt1.txt` to `excerpt8.txt`), nor the licence file. No file of the set and no converted copy is in this repository.

The unpack wrote 47 files. This list gives the digest of each of the 30 files that the run read. The digests of the other 17 files are not here, because a digest of a closed file needs a read of its bytes.

| File | Bytes | SHA-256 |
|---|---|---|
| `excerpt1.edf` | 5,423,376 | `b7db5e7059f0dc504040a06c867f7885bace3eada37a6476732920338b0f7105` |
| `Visual_scoring1_excerpt1.txt` | 1,219 | `ed8c470f93b8ce9c34082fc02bdee89f216dcefc5976208478a055d259db9910` |
| `Visual_scoring2_excerpt1.txt` | 2,668 | `55c6a83ede5670acddac73fcc72937cd80e3d3e4d117013b79659ed0f4be0321` |
| `Hypnogram_excerpt1.txt` | 1,093 | `24e4d037f7a4c5827bd4d15e013ad9b5a0be17fa31e9af255f4c6fb423cc2d63` |
| `excerpt2.edf` | 16,585,424 | `9523c6428e0408da9dc041c6aa5acfe65c07ed0a0115d6f331ca989873627e48` |
| `Visual_scoring1_excerpt2.txt` | 1,403 | `1d1ba20ad9c79a2c2fce99a9a1441921e5ece55c25c511de40769e2493f092b1` |
| `Visual_scoring2_excerpt2.txt` | 1,219 | `2c14f5355e9f602e95154d4b88e50a4c520ed92623601dd41482edd1dfb34882` |
| `Hypnogram_excerpt2.txt` | 1,093 | `921d73cd148b4ae2dd688ee57d0d8d799f3f4c1f94fb89abe0f9211ac897f481` |
| `excerpt3.edf` | 2,723,376 | `c829bdca73ad29c12c965b61522a4eae74763b38d6cc6ac8724e6e70cdf56438` |
| `Visual_scoring1_excerpt3.txt` | 138 | `84152d37bb85e59b884f0f20bd4b14cc9e9230fe41fa925f8f2c16765d32f40f` |
| `Visual_scoring2_excerpt3.txt` | 1,035 | `74deab795d1348da27e4d258f77a958f29d8a0f5f5481b18e024c737f5bb3f44` |
| `Hypnogram_excerpt3.txt` | 1,093 | `82bbb93c852bd53f117f40909fe7c35987b16487d29ecdfc82e3c94e9e9ebd28` |
| `excerpt4.edf` | 16,585,424 | `ec43d45f3311f1237b12452f9a45eb10b7f9d9848f426b2161b825652dca104b` |
| `Visual_scoring1_excerpt4.txt` | 1,035 | `818ba5e84a71fc4c5d396ad98b0ed2043bda0d273b33c66221a77f5a342d719d` |
| `Visual_scoring2_excerpt4.txt` | 598 | `8f26ec4cfd9d284143084d73d25cf626b97974c28bc3ec5fd0eecd0689e5c5f0` |
| `Hypnogram_excerpt4.txt` | 1,093 | `a82badb924c1ac5d60900b05c8a24c786a01df893f58673b88ee40eecf813589` |
| `excerpt5.edf` | 16,585,424 | `b7a886b5fa8f2ebc5169bb28198c1c235892ccc726034893ffaf070cd67eab16` |
| `Visual_scoring1_excerpt5.txt` | 1,311 | `da3a95166af45d97cef279d9739e3d77764cf6cc6b4f3463347e644a832a9e1b` |
| `Visual_scoring2_excerpt5.txt` | 2,001 | `56889ffa95acdc8e2123a6710d048ee29d0424f236336e6804de4cb262f3414c` |
| `Hypnogram_excerpt5.txt` | 1,093 | `58f31182ee076b240e865b13ef5f0e6ca255e49993602aa3964716882ae0473f` |
| `excerpt6.edf` | 16,585,424 | `ac70c0c53a59d7e7cf67cc9fdc3956b980ebdb666ce3cc1073d449a4862935d3` |
| `Visual_scoring1_excerpt6.txt` | 1,679 | `b934a17dbf7fbb092bd47582190bb13b663d85f0a6467f687e696e632fdde448` |
| `Visual_scoring2_excerpt6.txt` | 2,024 | `189087a2f8ca218aa67d5f7fabb981e0ed204b98ddb986175180c2c994f6f969` |
| `Hypnogram_excerpt6.txt` | 1,093 | `2477c4922c7de30ee386ae54e802344b9176207076382c71af4f70cb2d1dab58` |
| `excerpt7.edf` | 16,585,424 | `490e36b61fafe521589a924013972b54a8142dbb83797c7343e26f6e4c7a0e84` |
| `Visual_scoring1_excerpt7.txt` | 437 | `ea7feab018aa13854b902d4050025a4fe55788ab7031aeecc1298d00fe392ca3` |
| `Hypnogram_excerpt7.txt` | 1,093 | `f98a4c082bd23860c94191a6c719f8c6b92195a45038acb51d2e9ea4f3e95840` |
| `excerpt8.edf` | 16,585,424 | `33a37b946b5fdfa7ea992d471c925855f299a31b45ac21136c9f76e273ecace1` |
| `Visual_scoring1_excerpt8.txt` | 1,127 | `ecf06febc4165d65d062d7dba16ec78ecc98d2aa3b03d91009e128d353cfff5a` |
| `Hypnogram_excerpt8.txt` | 1,093 | `4ebe727a1859d2aff1053806c0e4af1af47d4a166d550eea7521c7ea2330eebf` |
