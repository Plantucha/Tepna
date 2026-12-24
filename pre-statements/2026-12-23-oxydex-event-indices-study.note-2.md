<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 2 to the pre-statement of the OxyDex event indices study

Date: 2026-12-24. This note belongs to `pre-statements/2026-12-23-oxydex-event-indices-study.md`, SHA-256 `ed3aa9ca3f691da03440fef9c5eb024535e25176dddffa0401d67c2555191f8a`. That text does not change. Note 1 does not change.

The writer of this note is the fleet session Jay, an AI session, for the owner. The writer opened no record of any set for this note.

## The first smoke run

One run on data happened before this note: the first smoke run. The coordinator gave the word for it (board #21848), and the writer reported it (board #21857).

- Date: 2026-12-24, from 01:38:39Z to 01:41:27Z.
- Tree: commit `5c9f0d9c2`. Tool SHA-256 `931797a7116ae9735550a8c23782e86afe5c93a3c7feb617ccb3d7d3e0181344`, the tool of note 1.
- Command: `--smoke 3` on the two primary sets, `challenge` and `psg-audio`. Exit code 0.
- The tool read 6 records and refused 5 of them.
- All 5 refusals had one reason: "under 4 h of valid saturation in scored sleep".
- A smoke run prints only the time and the counts. It prints no index and no correlation. Thus this run gave no study result.

The changes of PR #8700 came after this run. They come from its refusal reasons: one reason for 5 of 6 records can show a defect of the reader. Thus the one reason now splits into three causes, and the reader of the header files is stricter. The writer opened no record to find the cause.

## Why this note exists

Note 1 names the tool of the smoke run and of the read at commit `cb1337daa`. Two merges changed the tool after note 1. Thus that tool is not the tool of the read now. This note names the new tool and each change.

The second smoke run and the read run from a tree at `dead72a16`. The reason is PR #8732: it changes `oxydex-dsp.js`. A later change of `oxydex-dsp.js` on `main` does not change the code of the read.

## The hashes of the tool

| state of `tools/oxydex-event-study.mjs` | commit | SHA-256 |
|---|---|---|
| pinned in the text | `e32a792708c9748d0b2c094a85b1530e93ec9c25` | `b77fe6bff4c4c9af4585b0ff82f7e0930f27826e5d5ae8e9c29985f0ae86bf0e` |
| after PR #8626, named in note 1, the tool of the first smoke run | `cb1337daa2f895fcb10ca2ba1f9fafb6055bdb3a` | `931797a7116ae9735550a8c23782e86afe5c93a3c7feb617ccb3d7d3e0181344` |
| after PR #8677 | `12680742368410016f1138f7a781ef340ca39023` | `cb1efc69120ae739f76eccc09d2715824499dfe60c66f81a8b24ba337400a2f6` |
| after PR #8700, the tool of the second smoke run and of the read | `dead72a16379508b8eee9d2bddd9e589b89369db` | `5f542b65592e4b5eae0809bd180fb9deeeb6f4ad94e327803b9d972767451588` |

The tool reads the header files of the records through `parseHea` in `tools/ecg-physionet-differential.mjs`:

| state of `tools/ecg-physionet-differential.mjs` | commit | SHA-256 |
|---|---|---|
| at note 1 | `cb1337daa2f895fcb10ca2ba1f9fafb6055bdb3a` | `1c2576d7a031626e5db1400d1d9fab5a3b035764f7a3d55f50837e0f05629e5b` |
| after PR #8700, the parser of the read | `dead72a16379508b8eee9d2bddd9e589b89369db` | `12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512` |

To check the files of the read:

```sh
git show dead72a16:tools/oxydex-event-study.mjs | sha256sum
git show dead72a16:tools/ecg-physionet-differential.mjs | sha256sum
```

At `dead72a16`, `oxydex-dsp.js` and `oxydex-cross.js` keep the SHA-256 values of the text.

## The change of PR #8677

Before a run on data, the tool now compares the text with its two stamps. It calls the `verify` of `tools/pre-statement-stamp.mjs`, which runs `openssl ts -verify` on each stamp and sends nothing. The tool refuses unless the result is PASS. A check that cannot run also refuses. This closes the gap that note 1 names in "What a reader checks". The writer still runs `node tools/pre-statement-stamp.mjs verify` before the second smoke run and before the read, and posts the exit code.

## The changes of PR #8700

1. `parseHea` reads an exponent in the gain field. The old rule stopped at the `e`, so `6.5535e+02(-32768)/%` read 6.5535 for 655.35. The gain field must now read in full. If it does not, the tool stops with an error.
2. A stage label outside the five stages ends the sleep, and the tool counts it. This applies to the three readers: `challenge`, `psg-audio` and `ucddb`. The smoke output adds the count `stageLabelsOutsideTheFive`.
3. The tool refuses a record with more than one staging block in `UserStaging`, with its own reason.
4. The one refusal reason of note 1 splits into three causes. Their sum is the count of the old reason:
   - no saturation sample from 50 to 100 % in the record;
   - under 4 h of scored sleep;
   - under 4 h of valid saturation in scored sleep (the old text), for 4 h of sleep or more.
5. The self-test has a leg for each item, on made-up text only.

No floor, reference, threshold or statistic of the text changes. The floor of 4 h and the range of 50 to 100 % do not move.

## The shared parser moved

`parseHea` also serves `af-screen-rhythm-study`, `breathing-rate-study` and `oracle-beat-statistics`. A gain field of the standard forms (`200`, `200/mV`, `200(0)/mV`) reads as before. A field that the old rule read in part now stops the tool with an error.

## The self-tests

The writer ran each self-test at `d5d027393`. There, the two tool files have the SHA-256 values of `dead72a16`.

| tool | `--selftest` |
|---|---|
| `oxydex-event-study` | 99 of 99 |
| `af-screen-rhythm-study` | 49 of 49 |
| `breathing-rate-study` | 47 of 47 |
| `oracle-beat-statistics` | 24 of 24 |
| `ecg-physionet-differential` | 43 of 43 |

Each self-test uses made-up input only.
