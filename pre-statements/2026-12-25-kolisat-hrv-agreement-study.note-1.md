<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the text of the Kolisat study

- **Date:** 2026-12-25.
- **Belongs to:** `2026-12-25-kolisat-hrv-agreement-study.md`, SHA-256 `ab77c66b4dfd51f3405b8aa291b631e956f4da99c85c6377b4319b863aa82fc1`. That text does not change.
- **Author:** the fleet session Petrel, an AI session, for the owner.
- **Basis:** the ruling of the coordinator, board #26195, part 1.

The first read stopped on a defect of the scoring tool. This note records the stop, the defect, the repair and the new hashes.

## 1. The stop

| Item | Value |
|---|---|
| Start | 2026-12-25 17:09:45Z |
| Exit code | 2 |
| Last message | "the driver ended with 2: line 446: ValueError: a window needs an arm and three or more positive intervals" |
| Progress | 2,516 of 5,331 windows went through the references |
| SHA-256 of the log | `72b152e5ec4d61d609f7126ad6bf33b019c4b10e433048178ba0b4adc4b049f7` |

- The read printed no figure and stored no file. Its output folder is empty.
- The log holds counts of records and windows, times and the message. It holds nothing else.
- Nobody started the read again. Step 6 of section 12 does not apply, because two files change.

## 2. The defect

Section 7 of the text has these two sentences:

> A mark that is not a beat, an interval over 3 s, or two beats at the same time make a hole. A window does not cross a hole.

- `pickWindows` looked for a hole between the beats of a window only. It did not look at the interval after the last beat.
- When that interval is over 3 s, the window can end long before its 300 s. It can hold one beat and no interval.
- The driver refuses a window with fewer than three intervals. That is the message of the stop.
- A short window with three or more intervals gave no message. The first read would have counted it as a window of 5 minutes.
- The known-answer test had holes inside a window only. Thus it did not show the defect.

This cause comes from the code and from made-up beats. The writer did not look which record gave the message.

## 3. The repair

- `pickWindows` now also refuses a window when the interval after its last beat is over 3 s. The search then moves its start by one beat, as before.
- The known-answer test has one new leg. It puts holes of 5 s to 20 minutes at four places after the start of an hour.
- No other line of code changes. The two changed files are in section 5.

| Test, on made-up input | Repaired tool | Old tool |
|---|---|---|
| Legs of `hrv-agreement-kat.mjs` that pass | 127 of 127 | 126 of 127; the new leg fails |
| Legs of `hrv-agreement-read-kat.mjs` that pass | 25 of 25 | 25 of 25 |
| Legs of `hrv-reference-real-kat.mjs` that pass | 14 of 14 | 14 of 14 |
| 60 records with random holes: windows | 370 | 406 |
| Of these, windows that the driver refuses | 0 | 5 |
| Fewest intervals in a window | 226 | 0 |

## 4. What stays and what can change

- No limit, line, set or verdict rule changes. The code under test, the references and the packages also stay.
- The count of windows can change. An hour can get a later window, or none.
- The result gives the counts of both reads. The first read had these:

| Set | Records | Windows of the first read |
|---|---|---|
| nsr2db | 54 | 1,382 |
| chf2db | 29 | 698 |
| rr-interval-healthy-subjects | 147 | 3,251 |

- The result states the stop of the first read and names this note.

## 5. The hashes

These tables replace the table of section 4 of the text for the second read. The name `study/` stands for the folder of the study files.

**Changed files.** The last column holds for the second read.

| File | SHA-256 in the text | SHA-256 now |
|---|---|---|
| `study/hrv-agreement-score.mjs` | `836fbec7ba497707997b91c1d10961880af9e9b19aa32b9aeda399a7ee3dff06` | `c81468abdc0d37dd417e4dc8e5a3ec95f69d25c62b77a3552eabe5785f559856` |
| `study/hrv-agreement-kat.mjs` | `47c8f5c77252ce037ec6eb19e57ccca5066a1f3ec9a88a53fbd6590f2374d712` | `e712191d98e44c575f5dc597d2a0174acec7984a16790e22fa4dc53050bd7227` |

**Unchanged files.** The commit is `d55c83f25f316e4a779363c7e5ee573f8ecf64cc`, as in the text.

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
| `study/hrv-agreement-read.mjs` | `1fcddc1ece220c874fbc34708ff5c1c30229569f0d9bbde868da1ffde18ab496` |
| `study/hrv-agreement-read-kat.mjs` | `e4bdc72ce62707afec36388aa93ec427f87bb7cad10ff42e4e7bc280d2d3f887` |
| `study/hrv-reference-driver.py` | `a67e876fb0e0b37b1ffea817d590159c3f72c3545e63516fa03cfbe78a4c9b50` |
| `study/hrv-reference-driver-kat.py` | `21139c2db51768390899a437c54e3d6204b4664b3dab7e9506d1386c30aa22b0` |
| `study/hrv-reference-real-kat.mjs` | `ed598f237bbca722c0e3aec6e54ab0ffa2e867f23be101b2407d11730e0b075d` |
| `study/kolisat-requirements.lock` | `2bcc7d30775686ea01ef09bb1173d63d426af70f16ac79cbf5abccb954fcf22b` |

**The sets.** These are the digests of section 3 of the text.

| Set | Digest |
|---|---|
| `nsr2db` | `6fbee04d51da3ee3126712e7a95931b3e8a3b91c14d43059eec2aef3302e8a4b` |
| `chf2db` | `475c85607471431bc467c1f97d2fe07a8e6c78dfbc5ed9abc225fda6228c9bd0` |
| `rr-interval-healthy-subjects` | `bda4813c130dfc611bd4a344d0f9f62cccd7e09f5c4e9d3cf989c18a3dfddda3` |

## 6. The second read

1. Tern reads the repair and this note. Then this note gets one stamp.
2. The coordinator checks the stamp and gives a new GO for one read. No record opens before that.
3. The read loop takes this note as its text, with the hash of this note. It compares the files, the packages and the sets with section 5, as section 4 of the text says.
4. The output folder is a new one. The folder of the first read stays as it is.
5. Step 6 of section 12 then holds for the files of this note. The other steps of section 12 do not change.
