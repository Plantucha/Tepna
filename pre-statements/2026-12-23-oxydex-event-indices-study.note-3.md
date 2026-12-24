<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 3 to the pre-statement of the OxyDex event indices study

Date: 2026-12-24. This note belongs to `pre-statements/2026-12-23-oxydex-event-indices-study.md`, SHA-256 `ed3aa9ca3f691da03440fef9c5eb024535e25176dddffa0401d67c2555191f8a`. That text does not change. Note 1 and note 2 do not change.

The writer of this note is the fleet session Jay, an AI session, for the owner. The writer opened no record of any set for this note.

<!-- DRAFT: the hash and the commit below are of the local branch `claude/event-study-stage-readers-avc` at `496b5b6a3`. They change if the read of Tern changes the tool. Replace each DRAFT value with the value on main before the stamp, and remove this comment. -->

## Why this note exists

Note 2 names the tool of the second smoke run and of the read at commit `dead72a16`. A repair of the stage readers changed the tool after note 2 (board #22561, #22567). Thus that tool is not the tool of the read now. This note names the new tool and each new rule.

## The runs on data

- One smoke run exists: the first smoke run of note 2, on the tool of note 1. It gave no study result.
- The second smoke run did not run. The coordinator put it on hold until the repair (board #22565).
- No read ran. No result of the read exists.

The second smoke run and the read run on the tool of this note.

## The hashes of the tool

| state of `tools/oxydex-event-study.mjs` | commit | SHA-256 |
|---|---|---|
| after PR #8700, named in note 2 | `dead72a16379508b8eee9d2bddd9e589b89369db` | `5f542b65592e4b5eae0809bd180fb9deeeb6f4ad94e327803b9d972767451588` |
| after the repair of the stage readers, the tool of the second smoke run and of the read | DRAFT `496b5b6a3` | DRAFT `bf0cca50c2d101d98aa6dbc8ce9c59ffdb147509212a7d9c60c11cbb274173ea` |

The repair does not change `tools/ecg-physionet-differential.mjs`. The parser of the read keeps the SHA-256 of note 2, `12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512`.

To check the files of the read:

```sh
git show DRAFT:tools/oxydex-event-study.mjs | sha256sum
git show DRAFT:tools/ecg-physionet-differential.mjs | sha256sum
```

## The new rules of the stage readers

1. **`ucddb`, each line.** Each line of a stage file is one epoch of 30 s. A line outside the digits 0 to 5 is no sleep. The tool counts it in `otherStages` by its form. Empty lines at the end of the file are no epochs.
2. **A record with no scored stage.** A `psg-audio` or `ucddb` record with no scored stage gets the refusal "no scored stage". These two sets score stages, so one record with none is a gap in its scores. The whole recording stands for the sleep only in a set that scores no stages at all. The new count `sleepIsTheWholeRecording` gives the number of such records, in the smoke output and in the full output.
3. **`psg-audio`, a stage with no type.** A stage with a start and no `Type` ends the sleep. The tool counts it as "no type". A stage with no readable start refuses the record, with the reason "a stage with no readable start".
4. **`psg-audio`, `NonREM4`.** `NonREM4` counts as `NonREM3`, thus as sleep. This changes rule 2 of note 2 for this one label. Note 2 says that a label outside the five stages ends the sleep. `NonREM4` is deep sleep in the old rules, and the newer rules join it to stage 3. `ucddb` already counts its digit 5 as sleep.
5. **`psg-audio`, the scorer.** Only the `UserStaging` block counts. The tool refuses a record with no `UserStaging` block, with the reason "no UserStaging block". No machine stage enters the reference. The question of the text is what "a sleep technologist scored", and machine stages are not that.
6. **`psg-audio`, the tag.** The `UserStaging` tag matches also with attributes.
7. **`ucddb`, the end of the scores.** The scores end 30 s after the start of the last line. A later second is no sleep. A second that nobody scored is absent, so it cannot be sleep. `otherStages` does not count this end.

In `psg-audio`, the first reason that applies names the refusal. The order is "no UserStaging block", "more than one staging block in UserStaging", "a stage with no readable start", "no scored stage".

**One limit.** The `challenge` and `psg-audio` files write a stage only at its start. They do not give the end of the last stage. Thus in these two sets the last stage goes on to the end of the recording.

No floor, reference, threshold or statistic of the text changes. The floor of 4 h and the range of 50 to 100 % do not move.

## The self-test

The self-test of the repaired tool has a leg for each rule, on made-up text only. DRAFT: the count of legs and the writer's run.
