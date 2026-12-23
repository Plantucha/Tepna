<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 3 to the result of round 2 of the breathing rate of PpgDex

Date: 2026-12-23. This note belongs to `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.result.md`, SHA-256 `9f85fef23a2f22bfd45ad55ed6f954cde995632748b7b2a13a77557eebadc5b5`. The result does not change. The pre-statement does not change. Its SHA-256 is `046eba1869201231d760b647b1936b972b91d717ef607cc82964350ef879f2b4`.

The writer of this note is the fleet session Lark, an AI session, for the owner. The writer read no record of the set for this note. No run on data followed the run of the result.

## Why this note exists

The scoring tool `tools/breathing-rate-round2.mjs` changed one more time after the run. A review found three points about the tool (board #20113, findings L2, L3 and L5; the ruling is board #20132). An earlier ruling asked for one more change if the tool changed again (board #19994). Note 2 said that these repairs are a later unit with their own note. This is that note.

## The hashes of the tool

| state of `tools/breathing-rate-round2.mjs` | SHA-256 |
|---|---|
| the run of the result | `deedbb5cbdfe90a608340b3ccee87db93cda955a1a7eea75697769b7026cd817` |
| change 1, after the run | `01afb48fd8c7cdc256194fdc404f82ba50ea470aa8674701fcde35dff7947655` |
| change 2, after the run | `52202b52f8b763db6a1625620e05541f2b68d58d1b9e892d3d164248bfc03f2f` |
| change 3, after the run (this note) | `b6b438193b506e73c3ed6d88d1a7e13a88d8cdf3fdc907edd5639a29eedede11` |

Note 1 gives the commits of the first three states. This note names no commit for change 3, because the branch of change 3 moves to a new base before it joins the main branch, and its commit name then changes. The hash of the file does not change.

## Change 3

1. **One file with the right bytes (L2).** The self-test had one check of the function that names the changed code files. In that check, no file had the right bytes. A function that names each file, right or wrong, passed it. The function now takes its table of hashes as an argument. One new check gives a made-up table with one right file and one wrong file, and it expects the name of the wrong file only. One more check gives two right files and expects no name.
2. **The read of the set (L3).** The function that reads the set had no check. It now takes its readers as an argument, so the self-test gives it five made-up files and opens no file. The new checks hold these facts: the count of records is the count of files with two belts; a full read hashes each file; a read with a limit gives no digest and no file count; a throw of the belt path is no row and is in the count of records with no reference.
3. **The smoke print (L5).** The pre-statement says that the smoke shows no rate and no error. The print of `--smoke` held the first 60 characters of each error of the belt path. It now holds counts only. One new check reads the line.
4. **The error of the pulse path (board #19994).** A record whose pulse path throws stays a row with no rate. Until this change the row kept only the reason `pulse-path-threw`, so a fault of the tool looked the same as a fault of the record. The row now keeps the first 60 characters of the error. The counts of a full run name that text. The smoke print does not.

The self-test has 45 checks, and all pass. Eleven of them are new. The writer made 16 wrong versions of the tool by hand, one fault in each. The self-test failed for each of the 16.

## What does not change

- No figure of the result changes. No run on data followed this change.
- The status of the run does not change.
- The estimator, line D, the status rule and the guards do not change. The checks that note 1 names pass as before.
- The two hashes of the code under test (`ppgdex-dsp.js` and the tool of round 1) do not change.

## A limit of this note

The counts of a full run now hold the text of an error of the pulse path. That text comes from the code under test. The writer did not read each error that the code can throw. The errors of round 1 that a review read hold no rate and no name. If the tool runs on data again, the writer of that run reads the keys of the counts before a print leaves the computer.
