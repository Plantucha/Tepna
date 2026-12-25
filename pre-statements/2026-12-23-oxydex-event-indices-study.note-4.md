<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 4 to the pre-statement of the OxyDex event indices study

Date: 2026-12-24. This note belongs to `pre-statements/2026-12-23-oxydex-event-indices-study.md`, SHA-256 `ed3aa9ca3f691da03440fef9c5eb024535e25176dddffa0401d67c2555191f8a`. That text does not change. Notes 1, 2 and 3 do not change. Note 3 has the SHA-256 `041e53e8336f82d8f12147113dc6746bdb75db52f31e147d94f3022086a64152`.

The writer of this note is the fleet session Jay, an AI session, for the owner. The writer opened no record of any set for this note.

## Why this note exists

Note 3 names the tool of the read. The read ran on that tool and failed (board #24046). A repair changed the tool after note 3 (board #24048, #24050). Thus the tool of note 3 is not the tool of the second read. This note names the failed run, its cause, the repair and the new tool.

## The failed read

- The read ran on the tool of note 3, SHA-256 `bf0cca50c2d101d98aa6dbc8ce9c59ffdb147509212a7d9c60c11cbb274173ea`, from 16:16Z to 21:32Z on 2026-12-24.
- The tool read the records of all three sets. Then it stopped with exit code 1 when it built the verdict objects.
- The last line was: `NOT_APPLICABLE must carry result: null — the criterion does not bind, so no result exists`.
- The output file is empty. **No figure came out.** No count of the read, index, correlation, verdict or proposed grade exists. Nobody saw a figure of the read.
- The peak memory was 335 MB. No process got a kill signal.

## The cause

- The set `ucddb` is secondary. Each metric on a secondary set has the status NOT_APPLICABLE, so each family on `ucddb` has that status too.
- The tool wrote a `result` for each status other than NOT_RUN. The verdict contract permits no result for NOT_APPLICABLE, so `makeVerdict` stopped the run.
- The two smoke runs did not find the fault, because `--smoke` stopped before the verdict step.
- The self-test did not find the fault. The made-up sets have fewer records than the expected counts. Thus each made-up family stopped at "partial data" before any metric status.

## The repair

1. `verdictObject` writes `result: null` for NOT_RUN and for NOT_APPLICABLE. The status of each metric stays in `sets` of the output.
2. The self-test drives `summarize` and `main` on the made-up files of the three sets. It sets the expected counts to the made-up counts. Thus `ucddb` gets NOT_APPLICABLE and the two primary sets get a gate status. Other legs call `verdictObject` on each role and each status. With the old rule put back, 9 legs fail with the error of the read.
3. `--sums FILE` writes the summed sets to a new file with mode 600, before the tool builds the verdicts. Thus a later stop loses no read. The tool refuses a file that exists. `--from-sums FILE` builds the verdicts and the proposals from that file. It refuses a file that other code wrote, because the file holds the SHA-256 of the tool. A self-test leg shows that the two paths give the same verdicts and the same proposals.
4. `--smoke` also builds the verdicts on its few records. It prints the status of each gate, and no reason and no figure.

No floor, reference, threshold, statistic, reader, gate or seed of the text changes. The rules of note 3 do not change.

## The hashes of the tool

| state of `tools/oxydex-event-study.mjs` | commit | SHA-256 |
|---|---|---|
| the tool of note 3 and of the failed read | `f5a96cbf6975340a4f22300d9fec27fa3142daf0` | `bf0cca50c2d101d98aa6dbc8ce9c59ffdb147509212a7d9c60c11cbb274173ea` |
| the repair: the tool of the second read | `1ed276f807209b9527305b0373a0c5422e898cf9` | `e40cb6cf263247119f53bb01f4fa8511afe3cb92881d612793636284a6e7f987` |

The repair does not change `tools/ecg-physionet-differential.mjs`. The parser keeps the SHA-256 of note 2, `12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512`.

To check the files of the second read:

```sh
git show 1ed276f80:tools/oxydex-event-study.mjs | sha256sum
git show 1ed276f80:tools/ecg-physionet-differential.mjs | sha256sum
```

## The second read

- The second read runs one time, on the tool of this note, after the word of the reviewer (board #24050).
- It writes the sums with `--sums` to a new file. Nobody opens that file while the verdicts do not exist.
- When the verdicts exist, the sums file stays as the record of the read. When the run stops before the verdicts, `--from-sums` builds them from the file on the same tool. The writer opens no figure before that.
- If the verdict step fails, a repaired tool can read the file. It must name the SHA-256 of the tool that wrote it. The reviewer reads that repair first.

## The self-test

The writer ran each self-test at `1ed276f80`.

| tool | `--selftest` |
|---|---|
| `oxydex-event-study` | 139 of 139 |
| `ecg-physionet-differential` | 43 of 43 |
