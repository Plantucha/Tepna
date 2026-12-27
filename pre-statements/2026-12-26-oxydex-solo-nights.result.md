<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the OxyDex stage network on nights scored alone

**This is not a blind test.** The set is Challenge 2018, 994 nights. The Klimbat work scored its stage
line on this set seven times while that line was built. No fit of a released oximeter network used the
set. So the result is a check of the page, and it is not a new test of the network.

- **Pre-statement:** `pre-statements/2026-12-26-oxydex-solo-nights.md`, stamped 2026-12-26 21:05:03 GMT
  (DigiCert) and 21:05:04 GMT (Sectigo).
- **The read:** one run, from 2026-12-26 21:16 UTC to 21:39 UTC, at commit `79a7e1f038`.
- **Output of the tool:** SHA-256 `9d2f61a04cc5ba515d376a745dca1795f0ad5d283fd14eb678596e42067d38fa`.

## The answer

**Status: PASS.** The kappa of nights scored alone is 0.4719. The difference from the batches is
−0.0027. The limit was 0.010 in either direction.

| check of the pre-statement | answer |
|---|---|
| the stamps and the bytes of the named files | met |
| not more than 5 % of the epochs change class | met: 17,174 of 919,246, 1.9 % |
| the batches give the public 0.475 | met: 0.4746 |
| the difference is 0.010 or less | met |

## The pooled kappa, four classes

The brackets hold the central 95 %, over nights drawn again 2,000 times.

| view | epochs | alone | batched | alone minus batched |
|---|---|---|---|---|
| all epochs with a human stage | 892,262 | 0.4719 (0.4612 to 0.4826) | 0.4746 (0.4638 to 0.4853) | −0.0027 (−0.0036 to −0.0017) |
| the epochs that the page shows | 884,805 | 0.4676 (0.4568 to 0.4783) | 0.4702 (0.4595 to 0.4810) | −0.0026 (−0.0035 to −0.0017) |

- The pre-statement expected a difference from −0.010 to +0.005. The result is in that range.
- The interval of the difference does not hold zero. So the loss is small, but it is there.
- The page keeps its weights in half precision, and the batches come from the full weights. The
  difference holds both effects. Half precision changes the class of 25 epochs.

## The nights and the epochs

| | checked | excluded | eligible |
|---|---|---|---|
| nights | 994 | 0 | 994 |
| epochs with a human stage, first view | 892,262 | 0 | 892,262 |
| epochs with a human stage, second view | 884,805 | 7,457 | 892,262 |

26,984 more epochs have no human stage. The page shows no stage on 9,169 epochs, with or without a
human stage. It refuses no whole night.

## The nights scored alone, by class

Kappa for each night, as lower quartile, median and upper quartile: 0.345 / 0.474 / 0.577 over
993 nights. One night has fewer than two human classes, and only the quartiles leave it out.

| class | recall, all epochs | precision, all epochs | recall, shown epochs | precision, shown epochs |
|---|---|---|---|---|
| wake | 67.4 % | 57.9 % | 66.4 % | 56.6 % |
| light | 71.8 % | 75.7 % | 71.9 % | 75.7 % |
| deep | 57.2 % | 55.0 % | 57.2 % | 55.3 % |
| REM | 57.0 % | 58.8 % | 57.1 % | 58.8 % |

The table gives the epochs of the first view.

| the person says | network: wake | light | deep | REM |
|---|---|---|---|---|
| wake | 106,427 | 40,331 | 2,655 | 8,532 |
| light | 64,962 | 369,536 | 43,215 | 37,135 |
| deep | 2,898 | 39,847 | 58,707 | 1,140 |
| REM | 9,655 | 38,475 | 2,078 | 66,669 |

## Limits

- **Not blind.** The first paragraph gives the reason.
- **No oximeter pulse.** The pulse columns of this set come from the beats of the ECG. So the read does
  not show the result with the pulse of a ring.
- **The networks, and not the full page.** The read starts from stored feature tables. It does not test
  the code that makes the columns on the page.

The grade stays `experimental`. This result changes no weight, no refusal rule and no text of the page.
