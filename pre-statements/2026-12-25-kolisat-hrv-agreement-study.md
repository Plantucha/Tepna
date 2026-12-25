<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Kolisat: PulseDex and HRVDex against public HRV tools on open RR records

- **State:** DRAFT 6 with the commit and the hashes, for the last check before the stamp. No stamp and no read. The sets, both tools and the read loop are in place.
- **Written:** 2026-12-25, from set pages, tool pages and source code only. No data file is open.
- **Author:** the fleet session Petrel, an AI session, for the owner.

## 1. The question

PulseDex computes heart-rate variability from RR intervals. HRVDex computes more numbers from a summary.
Does each number agree with a public tool that reads the same intervals?

- **Formula (arms A and H):** both sides read the same intervals between normal beats. A difference comes from the code.
- **Page (arm C):** PulseDex cleans the raw intervals itself. The reference reads the beats that people labelled normal.

A pass says that the number is the one that its name promises. It says nothing about health, age norms or a diagnosis.

## 2. What is known before the read

- The status audit lists a comparison with Kubios or NeuroKit2 on the same RR as absent.
- A known-answer test of the scoring tool ran on made-up intervals, at steps of 1 ms and 7.8125 ms. All 126 legs passed.
- The same test holds the reader of the annotation files, the seven lines and the rules of section 9.
- The driver of R1 and R2 passes 31 legs with stand-ins.
- The read loop passes 25 legs with the real packages. Its records are made up, in a temporary folder.
- The driver also passes 14 legs with the real packages, on made-up intervals.
- The test of the driver with the real packages had 36 windows for each of arms A and C.
  Its intervals hold three tones of known power. I saw these results:
  - VLF misses the agreement of R1 and R2: 83 % of windows, and L4 asks for 90 %.
  - LF of arm C misses the median ratio of L7: 0.87, and L7 asks for 0.90 or more.
  - Each other figure of arms A and C with a value from R1 passes. PIP, IALS, PSS and arm H were not in this test.
  - I changed no limit after it. I changed one setting of R2, in section 5.
- In the test of the scoring tool, each figure stood against its written definition. No outside tool took part.
- The 1 % limit of the class `ends` came after a look at made-up records. The typical difference there was 0.26 %.
- All other limits come from reasoning. No comparison on a real record chose them.

## 3. The data

| Role | Set | Records | Reason |
|---|---|---|---|
| all lines of section 8 | `nsr2db` 1.0.0, ODC-By 1.0, 11.1 MB | 54 | long records with labelled beats; no earlier use in this repository |
| reported, no line | `chf2db` 1.0.0, ODC-By 1.0, 6.4 MB | 29 | low variability and many ectopic beats |
| reported, no line, arm A only | `rr-interval-healthy-subjects` 1.0.0, CC BY 4.0, 87.9 MB | 147 | high rates: 71 of the 147 are under one year old |

- `nsrdb`, `mitdb` and `slpdb` do not serve. We chose the jump limit of the cleaner on the first two and tested it on the third.
- `nsr2db` and `nsrdb` can share people, and the pages do not say. Only arm C uses the jump limit, so the result of arm C names this limit.
- The step of `nsr2db` is 7.8125 ms, and a chest strap gives 1 ms. A pass does not prove the fragmentation figures at 1 ms.
- The set of 147 gives intervals with no beat labels. The tool reads each file with a number as its name, and it takes each beat as normal.
  A value that is no positive number refuses the file.
- The set of 147 has its artifacts cut out and the parts joined. A window can thus cross a joint that no file marks. That is one reason for no line.

**The digest of a set** is the SHA-256 of its sorted `sha256sum` lines. It covers all files of the set, without `SHA256SUMS.txt`.

| Set | Files | Bytes | Digest |
|---|---|---|---|
| `nsr2db` | 110 | 11,657,648 | `6fbee04d51da3ee3126712e7a95931b3e8a3b91c14d43059eec2aef3302e8a4b` |
| `chf2db` | 61 | 6,691,509 | `475c85607471431bc467c1f97d2fe07a8e6c78dfbc5ed9abc225fda6228c9bd0` |
| `rr-interval-healthy-subjects` | 149 | 92,202,009 | `bda4813c130dfc611bd4a344d0f9f62cccd7e09f5c4e9d3cf989c18a3dfddda3` |

Each file also equals the hash that the set page gives.
A download and a digest do not count as a read. The digest step prints no value of a record.

## 4. The code under test

The code under test is six files: `clock.js`, `kernel-constants.js`, `clock-seam.js`, `quantity.js`, `pulsedex-dsp.js` and `hrvdex-dsp.js`.

- The commit of `main` is `d55c83f25f316e4a779363c7e5ee573f8ecf64cc`, of 2026-12-25. The table below gives the SHA-256 of each file.
- The read loop loads the code from an export of that commit and not from a checkout that moves.
- The text also fixes the hash of each repo tool that the study loads. This includes the local files that those tools import.
  The tools are `tools/build-core.js`, `tools/ecg-physionet-differential.mjs` and `tools/oracle-beat-statistics.mjs`.
- The text fixes the scoring tool, the read loop, the driver, their five tests and the lock file too. The list has 23 files today.
- Before the read loop opens a record, it compares four things. A difference gives exit 2:
  - this text with the hash of the stamp;
  - each of the 23 files with the table below;
  - the versions of all 33 packages with the lock file;
  - each of the three sets with its digest in section 3.
- The read loop also stops if its output folder exists. Thus a second read cannot replace the first.
- Thus a repair that lands between the stamp and the read cannot change the code under test without a sign.
- The study does not edit the code.
- The page calls sample entropy, DFA α2 and the fragmentation figures from `pulsedex-app.js`. The tool does not load that file.
  It calls the same functions with the arguments of the page: m = 2, and a tolerance of 0.2 of the SDNN of the window.

**The hashes.** The six files under test and the nine repo tools are of the commit above. The eight files of the study are of 2026-12-25.

| File | SHA-256 |
|---|---|
| `clock.js` | `14cfe2fde372afd0cd717e082f90392bb4189ca7615ad0ec42afbf6d1e9be511` |
| `kernel-constants.js` | `a76d3b2e939794c74cb371ed46c6570c79e742862ed907ea5c41cf748804d492` |
| `clock-seam.js` | `2f0de1c7c5c7e0446e6c67325b746b1d6bd1a074977fcaa60f5ce616ba12161e` |
| `quantity.js` | `ab80bccf612daf9c8b09cdd4eaa61b5c811b9119cc77b256c97e1e4df954bfb4` |
| `pulsedex-dsp.js` | `5cfde43332da4e5ac6f3a65bc9bf0d00a97b54d19278dd325f1747d14d63e615` |
| `hrvdex-dsp.js` | `fe739deed07d333d54381f611adc86ec1131ff73d59c170cb561171e66677de0` |
| `analysis-stats.js` | `f70bcb80b45225040c7ac314410aab5743287f01df87a547e435806bb9dc6efc` |
| `tools/argv-guard.mjs` | `6cc2ff01d61b48c40f4119f7037023cba5f63a8870547b511e33fefb574d1a4a` |
| `tools/build-core.js` | `9637af0e5607780106437e060852ac79aa8ca53e1a05d4810b9cb2b080940c4f` |
| `tools/ecg-physionet-differential.mjs` | `12e075953c56f82931d7e06dd31b8a3f071333c6b99698014476caebe4e7f512` |
| `tools/oracle-beat-statistics.mjs` | `ad24e2235ac7bfac0d3efe9841a1693643821b09cbf51ef8b6df053f1c052ec7` |
| `tools/verdict-emit.mjs` | `ab0eccce110258d23975796ea40845e9a7ef642b39446e5df7d4c928085cbf4a` |
| `tools/verdict-exit.mjs` | `05afdd90355a333b990967727b496f52b4d4aee9a1109ce848aa4d830d16e43c` |
| `tools/write-root.mjs` | `ca9e18b5cd7af2ba21aefbd4cabf9f8c4cf156fc77e6d5342783a7fb3c264fce` |
| `verdict.js` | `f018cfbebd28ad3a5f0e1540740b4e717a5659a718b1af64d14054b6654d436e` |
| `study/hrv-agreement-score.mjs` | `836fbec7ba497707997b91c1d10961880af9e9b19aa32b9aeda399a7ee3dff06` |
| `study/hrv-agreement-kat.mjs` | `47c8f5c77252ce037ec6eb19e57ccca5066a1f3ec9a88a53fbd6590f2374d712` |
| `study/hrv-agreement-read.mjs` | `1fcddc1ece220c874fbc34708ff5c1c30229569f0d9bbde868da1ffde18ab496` |
| `study/hrv-agreement-read-kat.mjs` | `e4bdc72ce62707afec36388aa93ec427f87bb7cad10ff42e4e7bc280d2d3f887` |
| `study/hrv-reference-driver.py` | `a67e876fb0e0b37b1ffea817d590159c3f72c3545e63516fa03cfbe78a4c9b50` |
| `study/hrv-reference-driver-kat.py` | `21139c2db51768390899a437c54e3d6204b4664b3dab7e9506d1386c30aa22b0` |
| `study/hrv-reference-real-kat.mjs` | `ed598f237bbca722c0e3aec6e54ab0ffa2e867f23be101b2407d11730e0b075d` |
| `study/kolisat-requirements.lock` | `2bcc7d30775686ea01ef09bb1173d63d426af70f16ac79cbf5abccb954fcf22b` |

**The time of the stamp.** Eight waiting branches change `clock.js`, `pulsedex-dsp.js` or `hrvdex-dsp.js`. The stamp does not wait for them.
On 62 made-up windows, each branch gave the same figures of this study as its base, and each base gave those of the commit.
Energy, Focus and Coherence leave PulseDex in waiting branches, and the study does not judge those three.

The result speaks for the commit above. A later commit can take it only if the same comparison shows no difference.

## 5. The references

| Name | Tool | Runs as | Role |
|---|---|---|---|
| R1 | NeuroKit2 0.3.0, MIT | a separate Python process | first reference |
| R2 | hrv-analysis 1.0.6, GPL-3 | a separate Python process | second reference, by other authors |
| R3 | `tools/oracle-beat-statistics.mjs` | our own second reading of two papers | sample entropy and fragmentation only |

- R1 and R2 live in an environment outside the repository. `kolisat-requirements.lock` fixes each of the 33 packages by version and hash.
  Its SHA-256 is `2bcc7d30775686ea01ef09bb1173d63d426af70f16ac79cbf5abccb954fcf22b`.
- R3 is internal. A match with R3 alone proves no agreement with an outside tool. The result says this beside each such figure.
- R3 judges PIP, IALS and PSS, because the definitions of R1 differ there. R1 judges sample entropy, and the result also gives R3.

**When the references disagree.** The tool first compares R2 with R1, by the limit of the figure.

The share of windows that must agree is the share of the figure in section 8. For L1 it is 99 %, and for L4 it is 90 %.
If R2 misses that share, the figure gets no verdict from this study. R1 alone judges a figure that R2 does not give.
R2 has this vote only if it gives a value in at least 80 % of the windows. In arm H it votes on each figure but LFnu and HFnu.

The result then also says if PulseDex misses both references. That is a sign of an error, but it is no verdict.

**Settings of R1**

| Setting | Default | Here | Reason |
|---|---|---|---|
| `normalize` of `hrv_frequency` | `True` | `False` | the default divides by the maximum, and the unit ms² is lost |
| `psd_method` | `welch` | `welch` for the powers, `lomb` for LF/HF | see below |
| lower limit of VLF | 0.0033 Hz | 0.003 Hz | the limit in PulseDex |
| total power | the sum of all bands of the tool | VLF + LF + HF | the definition in PulseDex and HRVDex |
| DFA windows | 4 to 11, and 12 or more | 4 to 16, and 16 to 64, each width with four boxes or more | the box widths in PulseDex |
| `overlap` of `fractal_dfa` | `True` | `False` | the paper and PulseDex put the boxes side by side |
| tolerance of sample entropy | from the tool | 0.2 of the SDNN of the window | the definition in PulseDex |

PulseDex uses the method of Lomb and Scargle, and it scales the spectrum to the variance in ms².
The Lomb powers of R1 and R2 have no such scale, so the powers compare with Welch. A ratio needs no scale, so LF/HF compares on Lomb.

Welch interpolates the series, and that can lower HF. R2 has one setting that is not its default: `interpolation_method="cubic"`, not `linear`.
With `linear`, R2 gave 0.71 of a made-up HF tone. With `cubic` it gave 1.02, and R1 gave 1.00. This text fixes the setting before any read.

The result also gives the figures of R1 with all defaults, with no line. A user who runs the tool sees those.

## 6. Differences that the source shows

I read R1 at its tag `v0.3.0`, and R2 on its main branch. I then checked the installed files of both for the rows on pNN50, SDSD, PIP, PSS, IALS, PAS and Guzik. They agree with this table.

| Figure | PulseDex | Reference | Treatment |
|---|---|---|---|
| pNN50, pNN20 | divides by the count of differences | R1 divides by that count plus one | the tool multiplies R1 by (n + 1) / n |
| SDSD | divides by n minus 1 | R2 divides by n | the tool converts R2 |
| PIP, PSS, IALS | the definitions of the paper | R1 differs in level steps and in the unit | R3 judges |
| Guzik index | squared distances, as the paper | R1 uses plain distances | against the definition only, outside the lines |
| PAS | the share of differences in alternation runs | R1 gives the share of segments | two different figures, thus no verdict |
| SD2 | from SDNN and SD1 | from the points of the plot | a small end effect, inside the limit |

## 7. The windows

**Beats.** A mark counts as a beat only if its code is a beat code of WFDB. The code `N` is normal, and each other beat code is not.
A mark that is not a beat, an interval over 3 s, or two beats at the same time make a hole. A window does not cross a hole.

**The reader** is `readAtr` with `BEAT_CODES`, from `tools/ecg-physionet-differential.mjs`. The scoring tool adds four refusals:

- a header with no sampling rate;
- a file with no end mark, because `readAtr` gives no sign when a file is cut;
- a file in which the time goes back;
- a file with no beat.

**Time.** A window holds all beats from its first beat to 300 s after it. The tool moves its start by one beat.
Each hour counts from the first beat of the record. It gives at most one window to each of arms A and C.

**Arm A.** The first window of the hour in which each beat is normal.

- PulseDex reads the intervals of the window in ms, not rounded.
- The references read the intervals after `artifactClean`, the cleaner of PulseDex. So the two sides read one series.
- The result gives the count of windows in which the cleaner changed an interval.

**A cut window.** PulseDex can leave a run of beats out of its figures (`beatsExcluded`). The two sides then do not read one series.
Such a window leaves arms A and H, and the result counts it as `cut`. The hour gets no other window.

If more than 5 % of the windows of arm A are cut, L1 to L5 are `UNKNOWN`.
A window that PulseDex refuses is not cut. It stays and counts as unanswered. Arm C does not change.

**Arm H.** The windows of arm A. HRVDex reads the summary of R1, not rounded: mean RR, SDNN, RMSSD, pNN50 and the Welch powers.
Its columns `d_sd1`, `d_sd2`, `d_sd1_sd2`, `d_cvi`, `d_csi`, `d_cv_calc`, `d_lfnu` and `d_hfnu` then stand against R1 on the intervals.
LFnu and HFnu come from the same Welch powers on both sides. The scores of HRVDex have no reference tool, so the study does not judge them.

**Arm C.** The first window of the hour in which 1 % to 10 % of the beats are not normal.

- PulseDex reads all intervals and cleans them itself.
- The references read only intervals between two normal beats that follow each other.
- SDNN uses all such intervals together. RMSSD and pNN50 use only differences inside one unbroken run.
  R1 reads each run alone, and the tool joins the runs by their count of differences.
- The spectrum of R1 reads those intervals at their real times. R2 takes no times, so R1 alone judges L7.

**A figure that PulseDex does not give.** The window stays in the arm and counts as unanswered. The result counts it by its reason.
If PulseDex refuses a window, the tool computes no figure for it.
Draft 1 let such a window leave the arm, and that could hide a refusal.

## 8. The lines

`d` is the relative difference: PulseDex or HRVDex minus the reference, divided by the reference.

| Line | Class | Figures | The figure passes when |
|---|---|---|---|
| L1 | exact, arm A | mean RR, HR, SDNN, RMSSD, SDSD, pNN50, pNN20, SD1, Porta index | `d` is within 0.5 % in at least 99 % of windows |
| L2 | ends, arm A | SD2 | `d` is within 1 % in at least 99 % of windows |
| L3 | parameter, arm A | sample entropy, DFA α1, DFA α2, PIP, IALS, PSS | `d` is within 2 % in at least 95 % of windows |
| L4 | spectrum, arm A | TP, VLF, LF, HF, LF/HF | the median ratio is 0.95 to 1.05, and 90 % of windows are 0.80 to 1.25 |
| L5 | arm H | SD1, CVI, CV, LFnu, HFnu by the rule of L1; SD2, SD1/SD2, CSI by the rule of L2 | each rule as above |
| L6 | time, arm C | SDNN, RMSSD, pNN50 | the median of the absolute `d` is at most 5 %, and 90 % of windows are within 15 % |
| L7 | spectrum, arm C | LF, HF, LF/HF | the median ratio is 0.90 to 1.11, and 80 % of windows are 0.70 to 1.43 |

**For each figure of each line**, the code must also give a value in at least 80 % of the windows that have a reference value.

**Small values**

- One unit of the last printed digit is always inside the limit.
- pNN50, pNN20, PIP and PSS always have a limit of 0.5 points or more, and IALS has 0.005 or more.
- If the reference is under ten units of the last printed digit, only the two rules above apply.

**The share** counts windows, so a long record weighs more than a short one. The verdict uses the share itself.

**The interval.** Each share gets a 95 % interval from 2,000 draws of records, not windows, with the seed 20261224.
The interval informs the reader and changes no verdict. A figure whose true share is at the limit passes about half of the time.

## 9. The verdict

The tool applies these rules in this order to each figure:

1. The judging reference has a value in under 80 % of the windows: `NOT_APPLICABLE`, with the reason `reference-absent`.
   Two references that disagree: `NOT_APPLICABLE`, with the reason `references-disagree`.
2. Fewer than 40 records with a value, and at least 80 % of the windows answered: `UNDERPOWERED`.
3. One rule of section 8 missed: `FAIL`, with the name of each missed rule. A miss of the 80 % answers alone has the reason `answers`.
4. Otherwise: `PASS`.

**A line** is `FAIL` if one of its figures fails. The rule on cut windows in section 7 comes before this. It is `PASS` only if all its figures pass.
In each other case it is `UNKNOWN`, so one figure with no verdict makes its line `UNKNOWN`. The result names each figure that got no verdict, beside the status of its line.

**The study** is `PASS` only if all seven lines pass. It is `FAIL` if one line fails, and `UNKNOWN` in each other case.

**A record that the tool cannot read** leaves the study. The result counts it by its reason. With one or more such records, the study cannot be `PASS`.

No verdict comes from `chf2db` or from the set of 147. The result gives their tables with no status.

The result also gives the bias and the 95 % limits of agreement of each figure.
A failed window goes into the local result file with its count of intervals. The published tables hold pooled counts only.

## 10. What each outcome does

| Outcome | Proposal |
|---|---|
| A figure passes in arm A or H | its grade stays, and its citation can get the measured share |
| It fails because of a definition | the guide names the definition, or the code changes in its own pull request |
| It fails because of an error | a repair; a `validated` card loses that grade until the repair is proved |
| It fails in arm C and passes in arm A | the card says that its figure depends on the cleaning step |
| It fails on `answers` alone | the card does not change; the result states the share of refused windows and their reasons |
| It gets no verdict | no change, and the audit still lists the comparison as absent; if PulseDex misses both references, the coordinator gets a finding |

No outcome raises a grade. That needs a study of what the figure means for a person.
A repair after a fail needs a new study with new data before it can claim a pass here.

A refusal with a reason is correct behaviour. Thus a fail on `answers` is no error of the code, but the line still fails.

## 11. What I expect

I wrote this before any read. It comes from the source code and not from a comparison.

| Line | I expect | Why it can fail |
|---|---|---|
| L1 | pass | a definition that I read wrongly in the fixed version of R1 |
| L2 | pass | a short window at a slow rate has a larger end effect |
| L3 | can fail | sample entropy can count its pairs in another way, and the fragmentation figures react to the 7.8125 ms step |
| L4 | unknown | R2 cuts its series into parts of 64 s, and R1 cuts the 300 s into parts of at most 150 s, so VLF has very few points in both. They then disagree there |
| L5 | pass | the same cause as L2 |
| L6 | can fail | PulseDex refuses a window with too many beats that it cannot repair, and arm C goes up to 10 %. The reason is then `answers` |
| L7 | can fail | the same refusals, and LF missed its limit on made-up intervals |

**The power against the true tone.** The made-up intervals hold three tones of known power. Each number is the median power of a tool divided by the true power, over 36 windows.

| Band | Arm A: R1 | Arm A: R2 | Arm A: PulseDex | Arm C: R1 | Arm C: PulseDex |
|---|---|---|---|---|---|
| VLF | 0.95 | 1.17 | 1.01 | 0.95 | 1.03 |
| LF | 1.01 | 1.01 | 1.00 | 1.02 | 0.91 |
| HF | 1.00 | 1.02 | 1.05 | 0.94 | 1.02 |

If LF of arm C fails in L7, this table points to PulseDex: it lost 9 % of the true LF, and R1 was 2 % high.
For HF of arm C it points to R1, which lost 6 %. Real records have no known tone, so the read cannot repeat this test.

Thus I do not expect a `PASS` of the study. The most probable result is `FAIL`, and the lines that pass keep their value.
I do not change a limit because of this table.

## 12. The conduct

1. The scoring tool passes its known-answer test on made-up intervals. The test also holds the annotation reader:
   the beat code, the time step, a long gap, a mark that is not a beat, and each refusal of section 7. The driver of R1 and R2 and the read loop pass theirs too, with the fixed versions.
2. The owner allows the download and the install. The digests and hashes then go into this text.
3. The coordinator reviews the final text. `tools/pre-statement-stamp.mjs` stamps it, with the hash of each tool file in the text.
4. The reader runs the `verify` step of that tool and posts its exit code with the hash of the text.
5. One read follows, on the word of the coordinator. All figures go into the result, also each fail and each refusal.
6. If the read stops before it prints a figure, it can start again one time, with the same files. The result states the stop.
7. If the read stops after it printed a figure, the study is `UNKNOWN` until the coordinator rules.
8. A defect of the tool that is found after the read gets a dated note with both results. The stamped text does not change.

## 13. Not in this study

- **Whole-record figures:** SDANN, SDNN index, triangular index, TINN and ULF. Draft 1 had them.
  Beats that are not normal leave gaps in a record of 24 hours. Each tool places the segments over a gap in its own way.
- **Figures with no reference in R1 to R3:** the band peaks, symbolic words, the ANS balances, vagal efficiency and SDNN-Z.
- **Sets that need a beat detector first:** Fantasia and Autonomic Aging.
