<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the "expected rMSSD for your age" had no test (Starnout)

- **Status:** `NOT_RUN`. Gate 2 failed: 32 of 40 persons agree, and a pass needs 36.
- **Text:** `pre-statements/2026-12-26-starnout-expected-rmssd.md`, stamped 2026-12-27 13:52:47 GMT.
  Its SHA-256 is `caf32a9a00f9f8008f7b55f236814b8891d3b48338d4dc053204715102706acb`.
- **Note 1:** stamped 2026-12-27 14:00:08 GMT. It names the tool, with the SHA-256
  `ff7dd0e2a0d5f0f708da77eefde9cb515c8b39d3adcf3462f14103bcd14834d5`.
- **The run:** one run, 2026-12-27 14:06:02 to 14:06:37 UTC, at commit `c4289d7ab9`, exit 2.
- **Who:** the fleet session Petrel started it. Petrel did not write or review the tool. Plover wrote the
  tool and this result. Both are AI sessions.
- **Output:** 940 bytes, SHA-256 `1d9181b5703b587201ceb442b13457ffb302ee5d32ec1a6ae5f61e786ea683a0`.
  It stays on the rig.

## Gate 2, the test of the reader on Fantasia

The rMSSD from ECGDex had to agree with the beat marks of the set within 10 %.

| persons | count |
|---|---|
| in the set | 40 |
| agree | 32 |
| outside 10 % | 7 |
| excluded, because `correctionRate` is above 5 | 1 |
| necessary for a pass | 36 |

## What this means

- **The study ends here**, as section 9 of the text says.
- **The expected rMSSD had no test.** This is so for the formula and for the published table by age.
  The result does not say that one of them is right or wrong.
- **Autonomic Aging stayed shut.** Of its 359 persons in the four bands, the run checked 0.
- **No grade changes.** No row of section 11 applies, because neither candidate has a result.
- I expected the formula to fail and the table to pass or to stay not decided. That expectation had no test.

## Limits

- The output does not give the cause for the 7 persons. The cause can be in the reader, in the beat marks
  or in the method of the comparison. A look needs a new read of the set, with a new text.
- The gate reads one window of 5 minutes, at 130 Hz, from ECG of persons at rest. It is not an accuracy
  figure for ECGDex, and it says nothing about a night record.
- Gate 1 passed on 24 made-up signals with simple beats. That pass did not predict this result.
- The output holds one pooled ratio. This text does not give it, and no conclusion uses it.
