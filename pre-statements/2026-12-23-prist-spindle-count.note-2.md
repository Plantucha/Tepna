<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 2 to the text of the Prist spindle study

Date: 2026-12-23. This note belongs to `2026-12-23-prist-spindle-count.md`, SHA-256 `14cdfc9cd7262e9a7a4feb7632d72ac3b3538c06f41347a2bdaae2b32fbda5df`. It follows note 1, SHA-256 `b5503c95ea1df82bfcdc777ce423321ca875d081f40c3f32c97611d5a0662896`.

This note moves no line, no limit and no count of the text. It changes one reading of note 1, and it gives the hash of the repaired tool. The writer of this note opened no file of the set.

## What happened before this note

The first run started from commit `89a3ab841` on 2026-12-23 at 22:47Z. It refused with `central-channel-not-one` at excerpt 2. The verdict is `NOT_RUN`, with 0 of 8 excerpts checked.

- The tool had read excerpt 1 completely: the signal, the hypnogram and the marks of both experts.
- The tool had not read the marks of excerpt 2 or of a later excerpt.
- The tool computed no score and printed no figure of the marks. No person saw a mark or a signal.
- Thus the marks of excerpt 1 are not spent (Tern, board #21712). No choice in this note comes from them.

## The labels of the headers

After the refusal, the coordinator read the header bytes of the eight EDF files (board #21717). That read opened no sample, no hypnogram, no mark and no closed file. Its result is this table:

| Excerpt | Signals | Rate of the EEG signals | Labels that hold the site | Label that the study reads |
|---|---|---|---|---|
| 1 | 20 | 100 Hz | `C3-A1` | `C3-A1` |
| 2 | 28 | 200 Hz | `CZ-A1`, `CZ2-A1` | `CZ-A1` |
| 3 | 20 | 50 Hz | `C3-A1` | `C3-A1` |
| 4 | 28 | 200 Hz | `CZ-A1`, `CZ2-A1` | `CZ-A1` |
| 5 | 28 | 200 Hz | `CZ-A1`, `CZ2-A1` | `CZ-A1` |
| 6 | 28 | 200 Hz | `CZ-A1`, `CZ2-A1` | `CZ-A1` |
| 7 | 28 | 200 Hz | `CZ-A1` | `CZ-A1` |
| 8 | 28 | 200 Hz | `CZ-A1`, `CZ2-A1` | `CZ-A1` |

Five excerpts hold a second signal, `CZ2-A1`. The tool looked for the site inside the label, so it found two labels there. The stamped text names the full label of each excerpt, from pages 19 and 20 of the PDF. The last column is that name. The rates are the rates of the stamped text.

## The new reading g

This reading replaces reading g of note 1:

- **g.** The channel is the signal whose whole label is the name in the stamped text. That name is C3-A1 for excerpts 1 and 3, and CZ-A1 for the other six. Case and outer spaces do not count. No such label, or two of them, is a refusal. The result prints the label of each excerpt.

Reading g of note 1 also took the signal of an EDF that holds one signal only. That part is gone, because no file of the set has one signal.

The other readings of note 1 stay.

## The scoring tool

| file | SHA-256 |
|---|---|
| `tools/prist-score.mjs` | `0d0ff71351b6ccf7eb5d158fa4a963de0224e927d68b21372b294d06b463aaec` |

The run uses this tool and no other. This hash replaces the hash in note 1. If the tool changes before the run, a new note gives the new hash. The tool has two changes:

1. It takes the channel by the new reading g. Five new legs of the self-test read made-up EDF files through the reader of the study.
2. The self-test accepts two states of `eegdex-dsp.js` in the tree: the stamped digest, or the refusal of a moved digest. The refusal of the run did not change.

The code under test did not change. Its SHA-256 is still `c9b370742c1b832dd641dd92ddedd007146ab6ec14074ac2536f442f20890cfa`.

## The order that stays

1. The pull request with this note and the repaired tool merges.
2. The run starts from the merge commit of that pull request. This replaces step 2 of note 1.
3. The coordinator gives a new GO for one `--run`. No second unpack takes place.
