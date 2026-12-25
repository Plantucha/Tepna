<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: Prist 2, spindle events on a prefrontal headband

**Date:** 2026-12-25. **Status: FAIL.** Lines L1, L2 and L5 do not pass. Line L3 passes.

- **Pre-statement:** `pre-statements/2026-12-25-prist-2-spindle-events.md`, SHA-256 `8771661a1bfc93cd7b9a0a23dcc1f22ba2c708bc6d2b2cf2979e9b7d3b36e7ac`, stamped 2026-12-25 11:12:24 GMT (DigiCert, Sectigo).
- **The read:** one `--run`, from 11:19:12 to 11:27:59 UTC on 2026-12-25, under the GO of the coordinator (board #25581). It ran in a clean worktree at `e06294968c32209be33eaa2a7dd555fe18be706e`. There was no other start.
- **Tool:** `tools/spindle-round2-score.mjs` `03fa3dcdb99730bcb8854a52e92bfdbe89acd2e3d35a8a06246ac2ffc9131c92`. The four files of the code under test had the digests of the stamped text.
- **Report of the tool:** SHA-256 `35143c89a4c2d1ce9c0cedd12ba1e82d824ea763ce6af5dcc6e982f0ecfa8d68`. It stays on the rig.
- **Set:** prefSLEEP-8 v1.3, Zenodo 22975566.
- **Credit,** in the words of the readme of the set:

  > N. Grieger, A. Tröger, J. Schneider, P. Ritter, S. Bialonski. A wearable prefrontal EEG dataset with expert sleep-stage and spindle annotations. 2026.

- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0). The figures below are our own computations from the set.
- **No endorsement:** the authors of the set did not check, support or agree with EEGDex.

## The four lines

The tool read 8 nights, checked 8 and excluded none. Expert AT has 653 marks in 237 min of N2. The lower end is the jackknife lower end over the nights (m = 8, t = 2.365).

| Line | Quantity | Pooled | Lower end | Limit | Result |
|---|---|---|---|---|---|
| L1 | F1 by event | 0.414 | 0.281 | 0.40 or more | fail |
| L2 | recall by event | 0.274 | 0.159 | 0.30 or more | fail |
| L3 | precision by event | 0.848 | 0.699 | 0.30 or more | pass |
| L5 | median ratio detections / marks | 0.293 | leave-one-out 0.222 to 0.364 | 0.67 to 1.50 | fail |

L1 reads the lower end. The pooled F1 of 0.414 is above 0.40, and its lower end is not. For L5, the ratio of each of the 8 nights is outside the limits. No night has fewer than 5 marks.

## Counts by night

| Night | N2 (min) | Marks, AT | Detections | TP | FP | FN | F1 | Ratio | Marks, JS |
|---|---|---|---|---|---|---|---|---|---|
| alpha | 27 | 105 | 44 | 41 | 3 | 64 | 0.550 | 0.419 | 105 |
| charlie | 30 | 84 | 40 | 35 | 5 | 49 | 0.565 | 0.476 | 97 |
| delta | 30 | 98 | 51 | 34 | 17 | 64 | 0.456 | 0.520 | 122 |
| echo | 30 | 22 | 0 | 0 | 0 | 22 | none | 0.000 | 50 |
| hotel | 30 | 129 | 47 | 44 | 3 | 85 | 0.500 | 0.364 | 178 |
| india | 30 | 81 | 18 | 16 | 2 | 65 | 0.323 | 0.222 | 124 |
| juliett | 30 | 73 | 9 | 7 | 2 | 66 | 0.171 | 0.123 | 149 |
| kilo | 30 | 61 | 2 | 2 | 0 | 59 | 0.063 | 0.033 | 117 |
| all | 237 | 653 | 211 | 179 | 32 | 474 | 0.414 | — | 942 |

- One segment of `alpha` has an absent sample. By the stamped rule it left the population, with the 7 marks of AT that it holds.
- `echo` has no detection, so it has no F1. Its 22 marks count as missed marks.
- The tool merged no mark of AT and cut no mark of AT. It dropped one detection of `delta` that was too short.
- The tool merged no mark of JS, cut none and dropped none.

## Descriptions, with no line

| Comparison | TP | FP | FN | Recall | Precision | F1 |
|---|---|---|---|---|---|---|
| A7 against AT, overlap 0.1 | 189 | 22 | 464 | 0.289 | 0.896 | 0.438 |
| A7 against AT, overlap 0.25 | 169 | 42 | 484 | 0.259 | 0.801 | 0.391 |
| A7 against AT, overlap 0.3 | 161 | 50 | 492 | 0.247 | 0.763 | 0.373 |
| A7 against JS | 191 | 20 | 751 | 0.203 | 0.905 | 0.331 |
| JS against AT | 548 | 394 | 105 | 0.839 | 0.582 | 0.687 |
| A7 with the context test, against AT | 179 | 32 | 474 | 0.274 | 0.848 | 0.414 |
| the rule of the page, against AT | 605 | 1144 | 48 | 0.926 | 0.346 | 0.504 |

The rule of the page had no line in this study, so its row is not a pass for that rule.

The rule of the page got 474 epochs of 30 s: 54 for `alpha` and 60 for each other night.

**The marks that only the absolute limit removes.** A second run of A7 with no absolute limit finds 325 of the 474 missed marks. This count includes marks lost by a shorter event. This run is not a candidate, and nobody tunes a limit from it.

| Night | Missed marks | Found with no absolute limit | Share | Median sigma power | Slope of the spectrum |
|---|---|---|---|---|---|
| alpha | 64 | 51 | 0.80 | -0.14 | 2.35 |
| charlie | 49 | 24 | 0.49 | 0.04 | 2.03 |
| delta | 64 | 42 | 0.66 | 0.11 | 2.19 |
| echo | 22 | 10 | 0.45 | -0.13 | 1.90 |
| hotel | 85 | 74 | 0.87 | -0.28 | 2.21 |
| india | 65 | 47 | 0.72 | -0.06 | 2.00 |
| juliett | 66 | 35 | 0.53 | 0.03 | 2.50 |
| kilo | 59 | 42 | 0.71 | -0.25 | 2.26 |

The absolute limit on the sigma power is 1.25, on the same log scale.

## What the result changes

- The page keeps `heuristic` for the spindle density. Nobody changes a constant and reads this set again.
- The stamped text expected more missed marks than false events, and L2 or L5 as the likely line to fail. The run has 474 missed marks and 32 false events, and both lines fail.

## Limits

- Eight persons, one device, N2 only. The study says nothing about deep sleep or a clinical montage.
- The experts marked chosen segments. The set does not state the rule of the choice.
- The marking program has a field `sigmaFreq`, 9 and 16. An expert possibly saw a filtered signal. If so, the marks are not marks on the raw signal, and the agreement can move up or down.
- The set does not say if an expert saw the output of a detector.
- One read. No second read of this set for this question.

## The files that the tool read

The author opened no signal file and no mark file of the set. The tool read them. No file of the set is in this repository.

| File | Bytes | SHA-256 |
|---|---|---|
| `eeg/alpha.edf` | 32,702,208 | `8c8fe85f96ce5bf39f3dffb730e534744c3b57f16c1425f5e280e67d061193a7` |
| `annotations/spindles/n2_segments/alpha_n2_segments.csv` | 445 | `6e99b12c11c8c7acd8815d5a9a895cca1840b8eb0cf171594db5863008b0c82a` |
| `annotations/spindles/events/alpha_spindles_at.csv` | 2,135 | `45e4fe3495ea6634e714cf92494cfd6c3579fd8a2bde3499d2fc6746e12c4cc6` |
| `annotations/spindles/events/alpha_spindles_js.csv` | 2,125 | `6a59a9af970bb3f531af745a9228b3f6e0803765d5497c54814385927ed86742` |
| `eeg/charlie.edf` | 22,999,808 | `3931d8625b98c38875f0eab837f46a959cd89323d90df001b7e954b9a106f881` |
| `annotations/spindles/n2_segments/charlie_n2_segments.csv` | 438 | `b4a667dab4af8e836aaf4bfb225529b650a6a8964581455771e7bafabbf36423` |
| `annotations/spindles/events/charlie_spindles_at.csv` | 1,580 | `c067fc872ce11aa903cc68bde307e1d21bbbe096b4a4112d2d728f37c8f78c3a` |
| `annotations/spindles/events/charlie_spindles_js.csv` | 1,797 | `3efa74a3c8ea4f1b7aecc3edc6801437ac379ab669d7f03a2ad4b782970e4a4c` |
| `eeg/delta.edf` | 28,217,088 | `259c795accdb94bc11835fd69976f1281dfa544539de35e8b431cbfe3d77c4dc` |
| `annotations/spindles/n2_segments/delta_n2_segments.csv` | 436 | `a315691ab0861864cb54f8371731542da643acfc429fe2f6faf679d8dae3dcb1` |
| `annotations/spindles/events/delta_spindles_at.csv` | 1,806 | `30da6a711b3a7e93d9a8f559e878bf2ea4f37b64b77fb0ad49aa156f04930443` |
| `annotations/spindles/events/delta_spindles_js.csv` | 2,253 | `37b078eff41f73202ee5f867740547ebdc09774daddf87b5be708ee4f6391142` |
| `eeg/echo.edf` | 34,852,608 | `82e34e5929b355bc736044c4867a06cfe837dae3db7207e391592ca400958131` |
| `annotations/spindles/n2_segments/echo_n2_segments.csv` | 448 | `05e7aa4900d97c2db8cd76cce669f3451d6a98a026335044b550e4d20764705d` |
| `annotations/spindles/events/echo_spindles_at.csv` | 442 | `a117ce54172629892343550e89b56d5b373f81da14cdb2c28c8905f79126f730` |
| `annotations/spindles/events/echo_spindles_js.csv` | 974 | `4e3d560c41d72e8d9cb2959c2a1b371d2edbcf8e3a6849f6fb09129a9f23f109` |
| `eeg/hotel.edf` | 32,287,488 | `d2da6181c6df7d6153dcc25a9a08f8fde3b9ff42aea54b670dcfd397ffc5c6da` |
| `annotations/spindles/n2_segments/hotel_n2_segments.csv` | 449 | `09011953afaa42b7beb41e06802dca2a2e093350db459eefa2e760117237f42f` |
| `annotations/spindles/events/hotel_spindles_at.csv` | 2,505 | `b3e10e64a230a263f6f15961ac63af0c37d8497817cab067e3a91f907c68822b` |
| `annotations/spindles/events/hotel_spindles_js.csv` | 3,485 | `5ab5f041679e66459ed7a59b8600c612fb716fa289624e969d544954f8a819f6` |
| `eeg/india.edf` | 32,205,568 | `311b724a5cd04a8b6f0d9aec314d689182ce0babf248c55c9fb6574efb8b6e95` |
| `annotations/spindles/n2_segments/india_n2_segments.csv` | 447 | `a2de06cc7fe636714e74e1b3bfe9c71e0fb721170f1c7ac7fc0f184becd479e8` |
| `annotations/spindles/events/india_spindles_at.csv` | 1,563 | `2c23c0200cdcc090db1df87a84c06b3528f5c64294a2f15cac19cbf5d4919dd0` |
| `annotations/spindles/events/india_spindles_js.csv` | 2,405 | `f75ee159e3de7a2af184a3d9aa59ac063e303a10fba93ddda1fea2b6ae077f0d` |
| `eeg/juliett.edf` | 27,679,488 | `cdfdf8d6d843d1f92f979564113c48238d51e6beda64f5db5bd7cab91b15fa9b` |
| `annotations/spindles/n2_segments/juliett_n2_segments.csv` | 438 | `d1f232d530a21f002894732ef40fe49d2114c4a6b4792430b78db2c43535a64f` |
| `annotations/spindles/events/juliett_spindles_at.csv` | 1,369 | `c18af6969fdfc60a6bf49b3d85ab3a1c2320b7c28130f1b1e225ea8f4e77ba4e` |
| `annotations/spindles/events/juliett_spindles_js.csv` | 2,787 | `b5b5802549e27405fcc9501b196ffbda533761aab884d221bd8da57b5ed2d74b` |
| `eeg/kilo.edf` | 29,655,808 | `3da7d7c4076a6caddc87c850d8a97b24b8e20cbf16180624f7a2157cbaf4e5b1` |
| `annotations/spindles/n2_segments/kilo_n2_segments.csv` | 447 | `70de9be068b77c5ab440d23d23db22a6dce824a528dbc6f75a6b456b6998c86e` |
| `annotations/spindles/events/kilo_spindles_at.csv` | 1,183 | `53b1d3607c1512f1fa01357ad476775a9b3648ecf2c97636c2892e79a42dc9a9` |
| `annotations/spindles/events/kilo_spindles_js.csv` | 2,265 | `a2306935c874333d5b7092edb558604f963581dc55cc027616b2d73790a41bd8` |
