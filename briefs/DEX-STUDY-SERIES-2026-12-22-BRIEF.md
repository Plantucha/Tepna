<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS — 2026-12-26 (the scoring tool of Modrat is on main, #8508, and the scoring core of Vrtet, #8513. The stamped pre-statement of Modrat is on main, #8593. Vrtet is read, 2026-12-24: the stage vote is not decided, and its texts are not on main. Modrat is read: FAIL, 2026-12-25, #8906. Bodovat waits for four choices of the owner. Round 2 of study 2 is read, #8524. Prist is read: FAIL, 2026-12-24) · **Created:** 2026-12-22

# The study series after studies 1 to 3: names, order, sessions and the home of each part

## Prior work

- `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md` ranks seven studies and sets the conduct of each
  study. This brief changes neither.
- Studies 1, 2 and 3 each have a read. Their results are under `pre-statements/`.
- `papers/odi4-ahi-bias.html` gives the size that a study of the 4 % desaturation index needs.

## Why

The owner approved the next studies and their names on 2026-12-22. Before that day, studies 4 to 7
had no name and no session. No rule said where each part of a study lives. Without that rule, a
session can put a private row in a public pull request.

## Scope

### The names

| Name | Study of the evidence brief | Question | Kind | Effort |
|---|---|---|---|---|
| Modrat | 4 | Do the OxyDex event indices agree with laboratory scoring? | evidence study | 40 |
| Bodovat | 7 | Which composite scores stay, and at which grade? | a ruling of the owner for each score | 10 |
| Vrtet | 6 | Does the motion stage vote agree with laboratory stages, and is the body position right? | evidence study | 35 |
| Tikat | 5, part 1 | How exact is the beat timing from PPG against ECG? | model line | 60 |
| Drimat | 5, part 2 | Can the PPG beats give the sleep stages? | model line | 130 |
| Prist | not in the chart | Do the EEGDex spindle counts agree with the expert marks of an open set? | evidence study | 30 |
| no new name | 2, round 2 | Does the median of the epoch rates repair the PpgDex breathing rate? | evidence study, second round | 15 |

Tikat (named Tepat until 2026-12-25): the owner changed the name, because the old name is too close to
the brand name Tepna. The study does not change.

The effort column is an estimate of the coordinator. It is not a measurement. The scale puts the
stage refit Klimbat at 100. On that scale study 1 (Chrupat) was 15, Lapat was 50 and Busit was 70.

### The home of each part

| Part | Evidence study | Model line |
|---|---|---|
| Pre-statement with its stamps | public repository, `pre-statements/` | private repository |
| Tool with its known-answer test | public repository, `tools/` | private repository |
| Pooled result | public repository, `pre-statements/` | private repository; a public report needs the owner's word |
| Row for one record or one night | the rig only | the rig only |
| Raw signal and label | the rig or the NAS only | the rig or the NAS only |
| Fitted model or net | none exists | the rig only, until the owner decides its licence |
| Night of the owner | the rig only, never a cloud service | the rig only, never a cloud service |

- An evidence study tests shipped code. It changes no constant.
- A model line fits something new. It lives in a private repository from its first day.
- A study that fails and then gets a refit becomes a model line. It moves to a private repository
  at that point. Study 3 and study 1 each took this path.
- A new private repository on GitHub needs the owner's yes. Until then the line uses a local
  repository with no remote.
- A closed set stays closed. The coordinator holds the list.

### The sessions

| Name | Pre-statement | Build | Start |
|---|---|---|---|
| Modrat | Jay | Plover repaired the dip-slope fault of OxyDex first (#8732) | read 2026-12-25: FAIL, see `pre-statements/2026-12-23-oxydex-event-indices-study.result.md` |
| Bodovat | Lark writes one sheet for each score; the owner rules | one pull request for each node | after round 2 of study 2 |
| Vrtet | Rook | Rook | 2026-12-22, with the licence and sensor-site check |
| Tikat | Swift | Swift | after its open PpgDex pull requests |
| Drimat | Osprey | Osprey | after Tikat has a result |
| Prist | Rook | Rook; Ibis repaired the channel rule (#8654) | read 2026-12-24: FAIL, see `pre-statements/2026-12-24-spindle-count-study.result.md` |
| Study 2, round 2 | Lark | none; the estimator is a function of the tool | 2026-12-22 |

A pre-statement is research work. The coordinator gives it to a session on the research model
while that budget lasts.

### The conduct

The conduct section of the evidence brief applies to each name. This brief adds four rules.

1. The first product of each name is a pre-statement of text only.
2. The session posts each candidate set with its licence, and the coordinator answers before a read.
3. The coordinator reviews the pre-statement before the stamp, and no run starts before the stamp.
4. Each study has one run, and a missed line closes the idea.

A variant of a closed idea is a new idea with new lines.

## The order

1. Study 2, round 2: stamp, tool hash, one run, report. **Read on 2026-12-23** (#8524). The median of
   the epoch rates met all six lines, on the same 81 records as round 1. So the result supports a code
   change and no higher grade. That change of `freq.respRate` is a different unit, and it is not on main.
   The result is `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.result.md`.
2. Modrat: **read on 2026-12-25** (#8906). Status `FAIL`: no index met all its gates. Family P
   (`pbIndex` and `csScore`) is `UNKNOWN` on `psg-audio`, because that set has too few positive records. The run used the code
   after the repair of the dip slope (#8732), not the stamped file. Notes 1 to 4 of the pre-statement hold
   the changes after the stamp.
   The result is `pre-statements/2026-12-23-oxydex-event-indices-study.result.md`.
3. Vrtet: read on 2026-12-24, one read of the test part of COVISLEEP. Status `UNKNOWN`: 71 records checked
   of 74. Question 1, the stage vote, is not decided. Question 2 passes: the share from `stageConsensus`
   rises with the stage kappa of a recording, but weakly (rho 0.35, 55 recordings). No grade changes, and
   no second read of the test part runs.
   The pre-statement took posture out of the study, so **no study has tested the body position**.
4. Bodovat: round 2 of the sheets is done, 2026-12-25 (Energy, Focus, Coherence, ANS Load, Stress AUC).
   The owner has four choices open. Energy and Focus leave PulseDex, unless the owner reverses that.
5. Tikat: pre-statement, stamp, development, one read.
6. Drimat: starts after Tikat has a result.
7. Prist: done 2026-12-24. One read, status FAIL: L1, L3 and L5 do not pass. No third run.
   Prist 2 is a new study with its own pre-statement and another set. It is read, 2026-12-25 (#8993).
   Status `FAIL`: L1, L2 and L5 do not pass, and L3 passes.
8. Starnout: the expected rMSSD for an age, a name that the owner added later. One run, 2026-12-27.
   Status `NOT_RUN`: gate 2 failed, with 32 of 40 persons in agreement and 36 necessary. The study ended
   there, so the expected rMSSD had no test and no grade changes. Autonomic Aging stayed shut.
   The result is `pre-statements/2026-12-26-starnout-expected-rmssd.result.md`.

## Acceptance

- [ ] Each name has a stamped pre-statement, or a dated reason for none.
- [ ] Each evidence study has a tool whose known-answer test joins the tool test run.
- [ ] Each report states the population, the window and every count beside each rate.
- [ ] Each metric that a study covers has a grade proposal in its own pull request, or a reason for none.
- [ ] No pull request of the series carries a row for one record or one night.

## Trigger

The owner approved the names and the projects on 2026-12-22. The owner ordered a session for Modrat
on the same day.

## Notes

- Study 5 has two names because part 2 needs the result of part 1.
- Prist is not in the chart of the evidence brief. Its open set is on the rig only, and no file of it is in a repository.
