<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the OxyDex stage network on nights scored alone

- **Written:** 2026-12-26, before the read. Author: the fleet session Petrel, an AI session, for the owner.
- **Answers:** the open box of `briefs/KLIMBAT-STAGERS-2026-12-05-BRIEF.md` on nights scored one at a time.
- **State:** draft. It has no stamp, no ACCEPT and no GO. Nobody scores a night before all three.

## 1. The question

OxyDex scores one night at a time. The published figure of its network comes from batches of nights.
How far does the agreement with the human stages move when the network scores each night alone?

## 2. This is not a blind test

The set is Challenge 2018, 994 nights. No fit of a released oximeter network used it. But the
Klimbat work scored its stage line on this set seven times while that line was built. The result is
a check of the page, and it is not a new test of the network. The result file says this in its first
paragraph.

The set also has no pulse channel. Its pulse columns come from the beats of the ECG. So the read
does not show how the network does with the pulse of a ring.

The read starts from the stored feature tables of the release. The page makes its columns from the
SpO2 and pulse series of a file, and this read does not test that code. So the figure describes the
networks, and not the full page. The result says this beside the figure.

## 3. What is known before the read

| figure | value | source |
|---|---|---|
| full released oximeter line, each night alone | 0.5088 (0.4988 to 0.5190) | pre-statement `2026-12-06-nights-scored-alone` of Klimbat release `v0.4.0`, result file |
| the same line in batches | 0.5104 | the same |
| alone minus batches, paired | -0.0016 (-0.0021 to -0.0010) | the same |
| the five feature networks of the page, in batches | 0.475 | the Klimbat oximetry paper, Table 2 |
| the five feature networks, each night alone | not found | this read |

The full line holds more networks than the page. So the first three rows do not answer the question.

## 4. The input

- The stored feature tables of the release, tag `oxy1`: 994 nights, one table and one label list each.
- The stored batched mean of the same five networks: one file for each of the 994 nights.
- The model file that the page carries: `oxy-klimbat-feature-net-v0.4.0-f16.json`.

On 2026-12-26 the author counted these files by name. The author opened none of them.
The lab script `ens46.py` wrote the stored means, as 32-bit floats. The file sizes agree with that
type and with the epoch count of the tables, for all 994 nights.

The tool also takes the same five networks in full precision. `tools/klimbat-seqnet-convert.mjs`
makes that file from the release weights, and it checks each one against the release manifest. It
serves one count in step 2 and no figure. The file exists since 2026-12-26, and section 11 names it.

## 5. The two arms

- **Alone:** `netMeanPosterior` of `oxydex-stager.js`, on one night at a time. The page does not call
  this function. It runs the same networks through `netOpen`, `netStep` and `netFinish`. The
  self-test of the tool runs both on made-up nights. Each epoch must get the same class.
- **Batched:** the stored mean. The tool does not make it again.

In both arms the stage is the class with the largest mean posterior. The page keeps its weights in
half precision, and the stored mean comes from the full weights. So the difference holds both
effects, and the result says so.

## 6. The order of the read

1. **No label.** Each table must have its batched file, with the same number of epochs. Each table
   must hold all columns that the model file names. A fault stops the read, and the result names it.
2. **No label.** Each mean posterior must be a finite number, or the read stops. Then the tool counts
   the epochs where the two arms choose a different class. In the release, scoring alone changed
   1.9 % of the epochs of one network. More than 5 % stops the read. That stop is an answer: the
   result gives the share, and it says that the two arms differ more than the plan expected.
3. **Labels, batched arm only.** The pooled kappa must round to 0.475. If it does not, the read stops.
   That figure is already public, so this step shows nothing new.
4. **Labels, alone arm.** The figures of section 7, one time.

Step 2 also counts the epochs where half and full precision choose a different class, each night
alone. That count shows how much the storage changes. It stops nothing.

A stop is a result. It goes into the result file with its step. A second run needs a new GO.

## 7. The figures

- **Primary:** pooled four-class kappa of the alone arm, over all epochs with a human stage.
- **Primary:** the paired difference, alone minus batched.
- The central 95 % of both, over nights drawn again 2,000 times, seed 1. Both arms use the same draws.
- Kappa for each night, as quartiles. A night with fewer than two human classes is left out and counted.
- Recall and precision of each class, and the confusion table.
- **Second view:** the same figures over the epochs that the page shows. The page gives no stage to
  an epoch with too little blood oxygen, or to a night with no oxygen or no pulse columns.
  These epochs leave both arms, so the paired difference uses the same epochs in each arm.
  The result gives the count of epochs and nights that this rule removes.

The result gives `checked`, `excluded` and `eligible` for nights and epochs. No figure of one night
and no night id leaves the read.

## 8. What I expect

Alone minus batched is from -0.010 to +0.005.

## 9. What follows

- The brief gets the figure and a tick in its box. The page text gets a figure only by its own PR.
- A difference above 0.010, in either direction, starts a search for the cause. That search
  uses no label, and it comes before any text changes.
- The grade stays `experimental`, whatever the figure is.
- The read changes no weight, no refusal rule and no choice between models.

## 10. What this text leaves out

- It opens no other set. PSG-Audio is a second text with its own stamp and its own GO.
- It opens no night of the owner and no restricted cohort.

## 11. The files that decide a figure

The tool opens no table while one of these files has other bytes.

| file | SHA-256 |
|---|---|
| `tools/oxydex-solo-nights-read.mjs` | `5eaef931dd4da70279048729bba75c8a11b2750040abf7dc288ebaadd9b5bb94` |
| `oxydex-stager.js` | `fe39944df4b08b2a28ce68e637af4d5a0341754a252688e38d49250164b3e16e` |
| `tools/seqnet-infer.mjs` | `30ad476b1d4e0dd5f5e63edae3ae081956159b85d6531e6beec976f7f3444190` |
| `tools/stage-lab-core.mjs` | `91339d2645c2224dedc516791e8eb8cb647a9cfc3480ee67073c26d6cce3bdff` |
| `oxy-klimbat-feature-net-v0.4.0-f16.json` | `a1088b0b5c1af86b6a02e546bc9b73d7ac132aff22236b4842f114621900cb4f` |
| `oxy-klimbat-feature-net-v0.4.0-f32.json`, full precision, not in the repository | `6144b7226623be8a606f682e330e49fa5d6550ee31dd5fb168b9425920b56df7` |

## 12. Before the GO

1. Tern accepts the text and the tool. The author built the tool on made-up tables only.
2. The text gets its stamps. The tool reads no table when a stamp does not match the text.
3. Kestrel gives the GO.

Fleet-Session: Petrel
