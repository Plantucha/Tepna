# Note 1 to the text of the Prist spindle study

Date: 2026-12-23. This note belongs to `2026-12-23-prist-spindle-count.md`, SHA-256 `14cdfc9cd7262e9a7a4feb7632d72ac3b3538c06f41347a2bdaae2b32fbda5df`.

The writer of this note has opened no data file and no label of the set. The archive is still packed. This note moves no line, no limit and no count of the text. It records the readings of the text that the scoring tool applies, and the hash of that tool. Tern read the tool at two heads (board #21571 and #21585) and accepted each reading below.

## The scoring tool

| file | SHA-256 |
|---|---|
| `tools/prist-score.mjs`, commit `f1efe15f4` of PR #8624 | `20805e912f64bf04ba295277471d9266ca3de91ad5346affdf41b92b2aeebf6e` |

The run uses this tool and no other. If the tool changes before the run, a new note gives the new hash.

## The readings of the text

- **a.** A mark is outside the full excerpt when it starts before 0 s. It is also outside when it ends more than one sample period after the last sample. The tolerance of one sample allows for marks that the experts rounded.
- **b.** Expert against expert: each list of marks gets the same merge, span cut and removal of step 5. Thus expert 2 stands in the place of the rule. The figures of the two experts against each other cover NREM epochs only.
- **c.** "Fewer than six values" counts the 5 s values that the hypnogram file holds for the epoch.
- **d.** The bootstrap uses the generator mulberry32 with the seed 20261223.
- **e.** "The marks of expert 1 that start after 1,000 s" reads the raw list, before the merge.
- **f.** The second set with the removed marks as FN adds each removed mark to the FN count. It runs no new match. Thus no removed mark can turn an FP into a TP.
- **g.** An EDF with one signal gives that signal. An EDF with more signals gives the one label that holds the site of the PDF (C3 or CZ). No such label, or two of them, is a refusal. The result prints the label of each excerpt.
- **h.** A closed file gets its size and no digest. The text asks for the digest of each unpacked file, and it also closes some of these files. The closed list wins.

## The tolerance at the overlap limit

The match rule takes a pair when its overlap is 0.20 or more. The tool reads this limit with a tolerance of 1e-9. The tie order of the greedy match uses the same tolerance. Without it, a pair on a grid of 5 ms can come out below 0.20 in floating point. Example: a detection from 0 s to 0.1 s and a mark from 0 s to 0.02 s give 0.19999999999999998.

## Two sentences for the result

1. The lower end of L1, L2 and L3 is a jackknife on m excerpts. It says less than a nominal 95 %. The result says this in its first lines.
2. The figures of the two experts against each other cover NREM epochs only (reading b).

## The order that stays

1. PR #8624 merges.
2. The run starts from the merge commit of #8624, because a later merge can move `eegdex-dsp.js`. The tool refuses when the digest of that file moves.
3. The coordinator gives the GO for one `--unpack` and one `--run`.
