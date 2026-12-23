<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the result of round 2 of the breathing rate of PpgDex

Date: 2026-12-23. This note belongs to `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.result.md`, SHA-256 `9f85fef23a2f22bfd45ad55ed6f954cde995632748b7b2a13a77557eebadc5b5`. The result does not change.

The writer of this note is the fleet session Lark, an AI session, for the owner. The writer read no record of the set for this note. No run on data followed the run of the result.

## Why this note exists

The result names the scoring tool `tools/breathing-rate-round2.mjs` with SHA-256 `deedbb5c…`. That is the file that ran. The file changed two times after the run, so a reader who hashes the file of the repository gets a different value. A review found this (board #19955, finding F1; the ruling is board #19963).

## The hashes of the tool

| state of `tools/breathing-rate-round2.mjs` | commit | SHA-256 |
|---|---|---|
| the run of the result | `7d38c060e` (the same file is at `ea893508e` and `e5cc5a1f2`) | `deedbb5cbdfe90a608340b3ccee87db93cda955a1a7eea75697769b7026cd817` |
| change 1, after the run | `33b39f4b7` | `01afb48fd8c7cdc256194fdc404f82ba50ea470aa8674701fcde35dff7947655` |
| change 2, after the run | `f3fdc3599` | `52202b52f8b763db6a1625620e05541f2b68d58d1b9e892d3d164248bfc03f2f` |

To get the file that ran: `git show 7d38c060e:tools/breathing-rate-round2.mjs | sha256sum`.

## Change 1

The self-test prints its count of checks in its last line. The change is in the print of the self-test only.

## Change 2

The same review found two faults (F2 and F3). The repairs are these.

1. **The verdict.** For a status that is not PASS or FAIL, the verdict object held "0 missed lines". The tool judged no line in those cases. The verdict now holds no result there.
2. **A record that throws.** A record whose pulse path threw an error left the rows, so line A did not count it. Such a record now stays as a row with its belt rate and with no rate of the pulse. Line A counts it as a record with no answer. A record whose belt path throws has no reference. It stays out of the rows, and the tool prints its count beside line A.

The self-test has 34 checks, and all pass. Eight of them are new.

## What does not change

- The estimator, the six lines, the status rule, the seed and the count of draws do not change.
- The run of the result had 0 records that threw: 90 records opened, 90 rows, and no refusal. Change 2 thus gives the same rows for that run. Each figure of the result stands. This sentence comes from the counts of the run and from the code. It does not come from a second run.
- The status of the run was PASS. The repair of the verdict thus does not change the verdict of the result.
- The two hashes of the code under test (`ppgdex-dsp.js` and the tool of round 1) do not change.

## The first text of this note

This text replaces a first text of this note. The first text has SHA-256 `c5ea2108bf429aed3ff75af94b1aeb765805ad9198e93d6eba63fff4c254b498`, and commit `f3fdc3599` holds it with its stamps of 2026-12-23T02:18:58Z. The gate of the writing rules refused one sentence of 21 words in it.

This text differs in three places. That sentence is now two sentences. The table names commit `f3fdc3599` for change 2. This section is new. No hash and no figure differs.
