# Starnout: does the "expected rMSSD for your age" hold for healthy people?

- **State:** the text for the stamp. Tern accepted the design in draft 3 (`1d43b6643066`, #28697) and draft 6 (`c92df71c9c7f`, #28952). Since draft 6, the code hashes, this line and the date changed. The paragraph on the inverted lead and the length of six sentences also changed. No data file is open.
- **Written:** 2026-12-26 and 2026-12-27, from public texts, source code and made-up signals. No data file of either set was open for this text.
- **Author:** the fleet session Plover, an AI session. **Name:** from the owner (#25469).
- **Lock:** a read needs the stamp, an ACCEPT of Tern and the GO of Kestrel.

## 1. The question

ECGDex and PpgDex show an expected rMSSD for the age of a person.
Is that value the median of healthy people of that age, in a short record awake?
If not, does a published table by age come closer?

A pass says nothing about a night record, about health, or about one person.

## 2. Code under test

Main `b934119bf4`.

| File | SHA-256, first 16 | Part |
|---|---|---|
| `clock.js` | `14cfe2fde372afd0` | loads before the detector |
| `kernel-constants.js` | `a76d3b2e939794c7` | loads before the detector |
| `ecgdex-dsp.js` | `8d2d06fdbb1e7c58` | beats and rMSSD |
| `ecgdex-profile.js` | `9c44a85f0a0d914f` | `expectedRmssd` |
| `ppgdex-profile.js` | `6faa4a44575ffa75` | `expectedRmssd` |
| `tools/ecg-physionet-differential.mjs` | `12e075953c56f829` | loads the detector and reads the beat marks |
| `tools/prist-score.mjs` | `0d0ff71351b6ccf7` | the random generator |
| `tools/build-core.js` | `9637af0e56077801` | changes the text of a module before it loads |

The tool holds the full digest of each file, and it refuses when one of the eight is absent from the list.

**old** = `max(12, round(58 × exp(−0.018 × (age − 20))))`. Both files have the same formula. No source gives the numbers 58 and 0.018.

On this commit the two pages differ:

- PpgDex says "app estimate" and gives no grade from the age.
- ECGDex still says "median (Nunan trend)", "above", "about typical" and "below". It also still colours the value: red at 0.70 of the expected value or below. The commit `a1bf52a12c` of Swift removes the colour and is not on main.

**The inverted-lead fault.** ECGDSP had a fault on an inverted lead. The repair is on main (`42373c00d8`), and this commit has it. The tool never turns a signal over.

## 3. The second candidate

**table** = the medians by age of Voss 2015 (PMC4378923, supplement S1, tables C and E). The ECG was 5 minutes long, awake and lying.

| Age, years | 25–34 | 35–44 | 45–54 | 55–64 | 65–74 |
|---|---|---|---|---|---|
| table C, women, ms | 38.4 | 30.5 | 23.7 | 18.9 | 16.9 |
| table E, men, ms | 36.2 | 28.7 | 21.5 | 17.5 | 16.7 |

A second reader compared the ten values with the supplement, and they are equal (#28714).

1. The value of a group is the geometric mean of the medians of women and men. The five values are 37.3, 29.6, 22.6, 18.2 and 16.8 ms.
2. The values sit at ages 29.5, 39.5, 49.5, 59.5 and 69.5.
3. Between two of these ages, the logarithm of the value goes in a straight line. Outside them the table has no value.

## 4. What is known before the read

**The read is not blind.**

- **Busit read both sets on 2026-12-19**, for false alarms of rhythm. It published no rMSSD. Its result gives the number of persons in each age group, the short recordings and the absent samples. This text uses those counts.
- ECGDex prints one share from that read of Autonomic Aging.
- The paper of the set shows rMSSD by age in a figure. Its text says that the value falls to about age 50 and then stays nearly constant. I read the text and not the figure.
- Voss used the KORA S4 cohort of Augsburg. The set comes from Jena. Authors of both papers work in Jena, and neither paper names a shared person.

**The two candidates differ by a known amount.** This is arithmetic, not data.

| Age group | 30–34 | 35–39 | 40–44 | 45–49 | 50–54 | 55–59 | 60–64 | 65–69 |
|---|---|---|---|---|---|---|---|---|
| old, ms | 47 | 43 | 39 | 36 | 33 | 30 | 27 | 25 |
| table, ms | 35.2 | 31.3 | 27.7 | 24.2 | 21.4 | 19.2 | 17.8 | 17.1 |
| table ÷ old | 0.75 | 0.73 | 0.71 | 0.67 | 0.65 | 0.64 | 0.66 | 0.69 |

## 5. Data

| Role | Set | Expected | Licence |
|---|---|---|---|
| gate of the reader | Fantasia 1.0.0 (10.13026/C2RG61) | 40 persons, each with beat marks, 250 Hz | ODC-By 1.0 |
| the one read | Autonomic Aging 1.0.0 (10.13026/2hsy-t491) | 1,121 persons, 1,120 with a signal file, 1000 Hz | ODbL 1.0 |

| Archive | SHA-256 | Bytes | Files |
|---|---|---|---|
| Fantasia | `74f38705641af7cd0bc38a247b41de16eb75584b852122723ae24dbd4e01c5ee` | 306,763,953 | 159 |
| Autonomic Aging | `c507c284fb8432a6361f94f2c8d41f38e2768f993ccfc8aabdf33c67a70916bd` | 5,578,641,955 | 2,245 |

The persons of Autonomic Aging lay on a tilt table, after some minutes of rest. The set excludes ill people and people with heart-active drugs.

**Signal files in each band, before any exclusion** (sum 1,120, from the result of Busit):

| 18–29 | 30–39 | 40–49 | 50–59 | 60–69 | 70 or more | no age |
|---|---|---|---|---|---|---|
| 697 | 148 | 100 | 68 | 43 | 39 | 25 |

**The digest of a set** is the SHA-256 of its own `SHA256SUMS.txt`. The tool then checks each file that this list names.

- Fantasia: `2bb7ba43abd719ab0814061976b25117f878f2f19e0b56acf2faf6d04630165f`
- Autonomic Aging: `e28d7b0dec258039a7ffebebe91189c2e2f0b6197add0b97b63428ef48ba85ca`

**The tool refuses the set (exit 2)** when a digest, the number of persons, the number of signal files or one band count differs. This check takes the digest of each file, and it reads the file names and the age table. It runs before the tool decodes any signal.

## 6. Method

1. **Age.** The set gives a code for a group. The age is the middle of the group: 32 for the group 30 to 34. A person with no code leaves the study.
2. **Lead.** Lead II. If no channel has that name, the first channel with ECG in its name.
3. **Window.** Minutes 2 to 7 of the recording. If that part has an absent sample, the window is the first 5 minutes after minute 2 with none. With no such part, the person leaves.
4. **Rate.** The median of the window goes to zero, in microvolts. Then comes a low-pass filter at 50 Hz (Hamming, 0.2 s long, no delay). Linear steps then give 130 Hz, the rate of the chest strap.
5. **Beats and rMSSD.** `ECGDSP.analyze` from the shipped file, on the window. The figure is `rmssd`, the value of the whole window.
6. **Usable.** The person counts when two conditions are true. The intervals with no correction add up to 240 s or more. `correctionRate` is a finite number of 5 or less. An absent rate is an exclusion.
7. **Error.** A throw or a null value is an exclusion with its reason. It is never a zero.

No person decides anything in the run. The tool applies each rule.

**Why the filter.** I made 48 signals with known beats, at 1000 Hz. Linear steps alone gave an error up to 5.4 ms at 130 Hz. With the filter, the largest error was 0.7 ms.

## 7. Figures, lines and results

The figure of a person is the measured rMSSD divided by the expected value. The bands with a verdict are 30–39, 40–49, 50–59 and 60–69. Each candidate gets its own result.

**A band is valid** with 30 usable persons or more, and with 75 % or more of its persons usable. The 75 % decides in each band with a verdict, so the true floors are 111, 75, 51 and 33 persons.

The first row that applies is the result:

| Order | Result | Condition |
|---|---|---|
| 1 | fail | the 99 % interval of one valid band or more is fully outside 0.85 to 1.15 |
| 2 | `UNDERPOWERED` | one of the four bands is not valid |
| 3 | pass | the median of each band is from 0.85 to 1.15, and the 95 % interval of the pooled median is inside those limits |
| 4 | not decided | each other case |

- **Interval:** percentile, 2,000 draws of persons in each band, with the seed 20261226.
- **Pooled median:** the geometric mean of the four band medians. Each band has the same weight.
- **0.85 and 1.15** are the limits that ECGDex uses for "about typical".

**Why four bands and no merge.** Band 60–69 has only 43 persons. A merge of 50 to 69 would hide an error. One test had a true ratio of 0.70 in the persons from 60 on, and 1.00 in all others. At a spread of 0.55, the merged form still passed 61 % of runs. The four bands passed 4 %.

**Reach, from made-up persons.** 800 runs for each cell, with bands of 141, 95, 65 and 41. The spread of the logarithm of rMSSD has no source here, so the table shows three values.

| True ratio | Result | Spread 0.45 | 0.55 | 0.65 |
|---|---|---|---|---|
| 1.00 | pass | 87 % | 69 % | 52 % |
| 0.90 | pass | 28 % | 19 % | 11 % |
| 0.80 | fail | 27 % | 22 % | 16 % |
| 0.75 | fail | 83 % | 69 % | 49 % |
| 0.70 | fail | 100 % | 97 % | 88 % |

**The same table at the floors**, with bands of 111, 75, 51 and 33:

| True ratio | Result | Spread 0.45 | 0.55 | 0.65 |
|---|---|---|---|---|
| 1.00 | pass | 77 % | 57 % | 32 % |
| 0.90 | pass | 20 % | 14 % | 8 % |
| 0.80 | fail | 23 % | 15 % | 14 % |
| 0.75 | fail | 74 % | 56 % | 40 % |
| 0.70 | fail | 99 % | 91 % | 80 % |

Thus the study finds a large error in all bands well. A correct candidate can still end as "not decided".

**The weak place is one bad band.** Take a true ratio of 0.70 in the band 60–69 only, and a spread of 0.55.
With nearly all persons, the result is "not decided" in 68 % of runs and a fail in 30 %. At the floors, it is 74 % and 23 %.
Thus "not decided" does not clear the band 60–69.

**Descriptions with no line:**

- the bands 18–29 and 70 or more, for **old** only
- the share of persons at 0.70 or below for **old**, for each band
- women and men apart
- the same figures at 1000 Hz, and for the whole recording
- the exclusions for each band and each reason

## 8. Gates before the read

A gate that fails stops the study.

1. 24 fixed made-up signals come back within 1 ms through steps 4 and 5. Their true rMSSD is 10 to 61 ms, at 1000 Hz.
2. Fantasia takes the same window and the same filter. The rMSSD agrees with the beat marks within 10 % for 36 of 40 persons or more. An excluded person counts as no agreement. The reference uses each pair of intervals between three normal beats in line. A person with fewer than 100 such pairs counts as no agreement.
3. Made-up persons at the expected value give a pass. Persons at 0.60 of it give a fail. A band 60–69 with 32 usable persons gives `UNDERPOWERED`. A made-up person with a null `correctionRate` is an exclusion.
4. The table gives its five values at the five ages, and no value at 29 or 70.
5. Both copies of the formula give the same value for each age from 18 to 92.
6. A wrong digest, a wrong count and an absent file each refuse the set.
7. The tool stops with exit 2 when one source file does not load.
8. A crash gives `NOT_RUN` with exit 2, and it names the stage and the place in the code. It never looks like a fail.
9. The verdict object is about **old**. The proposal takes **old** first and **table** second.

The marks of Fantasia are 4 ms apart. That alone adds about 0.3 ms to an rMSSD of 12 ms.

## 9. The run

- The tool is `tools/starnout.mjs`. Plover builds it. Kestrel names a different bird for the read.
- **The order:** the gates on made-up input, the stamp, the ACCEPT of Tern and the GO of Kestrel. Then comes Fantasia (gate 2), and Autonomic Aging is last.
- Autonomic Aging opens only after a pass of gate 2 with the same tool hash. A failed gate 2 goes into the result, and the study ends.
- After the stamp, the tool does not change. A changed tool needs a new stamp, and gate 2 runs again.
- One command does both sets in this order. It starts with the self-test, and it refuses without the stamp files, the stamped text and the stamped code.
- A stamped note names the SHA-256 of the tool, because the tool holds the digest of this text.
- One run is the one read of Autonomic Aging. The printed stage decides what a crash is. Before the stage "the signals of Autonomic Aging, a read", the set had no read. In that stage, the crash goes into the result, and a second run needs a new decision.
- The result has pooled figures only. Rows of persons stay on the rig.

## 10. What I expect

I expect **old** to fail. I expect **table** to pass or to stay not decided. The Voss medians are the reason.

## 11. What each result changes

| old | table | Proposal |
|---|---|---|
| fail | pass | the table replaces the formula, `emerging`, for short records awake |
| pass | any | the formula stays, `emerging`, for short records awake |
| fail | any other | no expected value and no word such as "typical" |
| any other | any | no change of the grade |

- If the table replaces the formula, a person below 29.5 or above 69.5 years gets no expected value. The page says why.
- A colour comes back only after a pass, and only for a short record awake.
- A night record gets no colour until a night source exists.
- The study fits no new formula. A fit on this set needs a second set to test it.

## 12. Limits

- The persons were healthy, awake and lying in a laboratory. A usual user can have a lower value.
- Voss put interpolated beats in the place of ectopic beats, and a person examined the intervals. ECGDex corrects beats by its own rule. The two rMSSD values can differ a little.
- An age code covers 5 years. The error of the middle changes the old value by about 5 % at most.
- PpgDex gives an optical rMSSD with its own error. This study tests the expected value only.
- A record that the reader cannot decode is an exclusion with its reason, and not a crash.
- The made-up signals of gate 1 have simple beats. Gate 2 is the test on real ECG.
- From a true rMSSD of 40 ms, ECGDSP can correct true beats. In 180 made-up signals at 40, 50 and 60 ms, 11 were more than 1 ms too low. The lowest ratio was 0.947.
- The error grows with rMSSD. At 130 ms the median of 60 signals was 2.2 % too low, and the lowest was 11.9 % too low.
