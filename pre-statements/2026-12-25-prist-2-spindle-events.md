<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: Prist 2, spindle events on a prefrontal headband

**The stamped text. Ibis, 2026-12-25.** Nobody edits this file after its stamp. A correction is a new file, `2026-12-25-prist-2-spindle-events.note-N.md`, with its own stamps. No run starts before the GO of Kestrel. Kestrel gave the name on the word of the owner (board #25469).

The facts of the set come from its public record page.

## What the author saw before the stamp

The download came on 2026-12-25, after the word of the owner (board #25454). The author then listed the names and the sizes of the files in the archive. That list includes the mark files.

The mark files of the two experts differ in size on some nights, and a size hints at a count of marks. The files of AT are the smaller ones on most nights. The choice of AT follows the earlier rule of this text, the expert whom the set names first. No limit of this text moved after that (board #25456).

## The question

Do the events of the detector A7 in EEGDex agree with one expert, in N2, on a prefrontal home headband?

## The code under test

- `detectSpindles(x, fs)` of `eegdex-stage-features.js`, with its default thresholds.
- The tool is `tools/spindle-round2-score.mjs`. It takes the match rule, the jackknife and L5 from the tool of round one.
- The SHA-256 of the tool before the stamp is `7d672b2b05c9a103ffcf89172cb878088856d9f6dd49769e737cf9e8f193af44`. After the stamp only its two values `PRE` and `PRE_SHA256` change. Tern reads that difference before the GO.
- The tool refuses the run if one of these four files has another SHA-256:

| File | SHA-256 |
|---|---|
| `eegdex-stage-features.js` | `18c39c9e92507acfea1bc1a84b36b61d4bd0c620a7fa2bbcb025bca150446c4a` |
| `eegdex-dsp.js` | `b7585c500386ec222cc16c1f23873ca078618ec9c6793fd4ef25c3be7ea030dd` |
| `cpapdex-edf.js` | `d9e3078c30ba951a4681f5263eaf79808264c16589d4656d78ff46f24774a6ee` |
| `tools/prist-score.mjs` | `0d0ff71351b6ccf7eb5d158fa4a963de0224e927d68b21372b294d06b463aaec` |

- No constant moves after this text. No constant comes from DREAMS or from the test set.
- **Comparison, a description:** `detectSpindles` of `eegdex-dsp.js`, the rule of the page, on the same segments.

## The set

- `prefSLEEP-8` v1.3, Zenodo 22975566, CC BY 4.0, 186,534,139 bytes, md5 `6c414a2d5e18d4ece16136ca97c0f392`.
- The SHA-256 of the archive is `0fc6887d76f48c8a8e8e9144bdc97b20f924d7c9ebf254374751ea6e3e17b73b`. The tool checks this value and not the md5.
- 8 home nights of 8 adults, one night each. ZMax prefrontal headband, two channels, EDF.
- Two experts marked spindles in ten N2 segments of 3 min for each night. That is 30 min a night and 240 min in all.
- The package also holds the spindle model of its authors. The study does not run that model and does not open its output.

## What the text files of the set say

The author read `README.md`, `metadata/data_dictionary.md`, `LICENSE` and `sumow/LICENSE` before the stamp (board #25458). The author opened no signal, no mark, no segment list and no other file.

1. **Channel.** The experts saw one channel: `EEG R` for `delta`, and `EEG L` for the other seven nights.
2. **Rate and unit.** 256 Hz. The text files do not name the unit in the EDF header.
3. **Segments.** One CSV file for each night, with `start_sample` and `end_sample`. The index starts at 1, and the two ends are inside the segment. Each segment has 46,080 samples.
4. **Marks.** One CSV file for each expert and night, with `start_sample` and `end_sample` and the same index. The set left out two marks of AT that have a length of one sample interval.
5. **Independence.** The two experts, AT and JS, marked the spindles independently. The set gives no agreed version.
6. **Not stated:** if an expert saw the output of a detector, and how the authors chose the segments. The original files of the marking program hold a field `sigmaFreq` with the values 9 and 16. The text does not say what the program did with it.
7. **A trap.** `metadata/recordings.csv` holds the count of marks of each expert. Nobody opens it before the read. The study does not need it, because the README gives the channel.

## The input path

1. **Channel.** `EEG R` for `delta`, and `EEG L` for the other nights. The label must be exact. If the file has no such label, or two of them, the tool refuses it.
2. **Unit.** From the header. The legal units are V, mV and microvolts. The tool changes V and mV to microvolts with a fixed factor. If the header gives no unit, or any other unit, the tool refuses the file. A7 has an absolute limit.
3. **Index.** Sample `s` of the set is index `s - 1` of the signal, and its time is `(s - 1) / 256` s. The end of a mark or a segment is its last sample. Thus the tool adds one sample to get the end time. The set does not say how it counts over an absent record. So the tool refuses a file that declares a gap, or that lost whole records at an unknown place. The status is then UNKNOWN.
4. **Signal.** The whole night goes into the detector, because its baseline needs 30 s around each window. No resample and no added filter.
5. **Score.** Only the time inside the segments has a score. The rest of the night is not spindle-free, so an event there counts for nothing.
6. **Edges.** Two marks of one expert that overlap become one, as in round one. The tool cuts an event and a mark at the edge of a segment. If the cut leaves less than 0.3 s, that piece leaves the score. The result counts these pieces. A short mark that no edge cuts stays.
   - The tool merges the marks first, on the whole night, and cuts them after that. It does not merge the events of a detector.
   - If two segments touch, a mark or an event across that edge becomes two.
7. **Absent signal.** A sample is absent if the signal holds one value for 0.5 s or more. That is 128 equal samples or more. This rule reads the whole night, not only the segments. The page has the same limit of 0.5 s.
   - The detectors get no value for such a sample. A segment with an absent sample leaves the population for both sides, with a count. Absent time is never 0.
   - An absent sample outside a segment does not remove that segment. Only the windows of A7 that touch the sample have no value. The baseline of A7 uses the other windows.
8. **Stages.** The rule of the page needs a stage for each 30 s. These epochs start at the start of the recording, not at the start of a segment. So a segment can have 5 full epochs and not 6. It gets `light` in each epoch that lies fully in a segment, and no stage elsewhere. The result gives the count of these epochs.
9. **Order.** The tool reads and checks all files of all nights before it runs a detector. Thus a refusal comes before each score.

## The references

- **Reference 1, for the lines:** expert AT, whom the set names first.
- **Reference 2, a description:** expert JS.
- **The two experts against each other:** a description. The study does not merge them.

## The statistics

The statistics of round one apply with no change. The match rule has an overlap of 0.2 and the same order of ties. The study pools the counts. The lower end is the jackknife with the t factor. The unit is the night (m = 8, t = 2.365). With 7 nights t is 2.447, and with 6 nights it is 2.571.

| Line | Quantity | Passes when |
|---|---|---|
| L1 | F1 by event | the jackknife lower end is 0.40 or more |
| L2 | recall by event | the jackknife lower end is 0.30 or more |
| L3 | precision by event | the jackknife lower end is 0.30 or more |
| L5 | median ratio of detections to marks, by night | the median and each leave-one-out median are from 0.67 to 1.50 |

A night with fewer than 5 marks has no ratio in L5.

- **PASS:** all four lines pass. **FAIL:** one line or more fails.
- **UNDERPOWERED:** under 6 nights with a score, or under 200 marks of expert AT. The tool tests this first, and then no line exists.
  - One segment with a full signal is sufficient for a night with a score.
  - The tool counts the marks after the merge, the cut and the 0.3 s rule. It counts only in segments with a full signal.
- **UNKNOWN:** a digest differs, the tool refuses a file, or its selftest fails. A crash of the tool before it prints a figure is also UNKNOWN. No score exists in this case. A note with its own stamp can then repair the path, because nobody saw a result.

**Descriptions, with no line:**

- the overlaps 0.1, 0.25 and 0.3
- each night by itself
- the context test of the paper at 0.9 (see below)
- the rule of the page
- the median sigma power of each night against the limit of 1.25
- the marks that only the absolute limit removes (see below)
- the slope of the spectrum of each night, beside L3 (see below)

**The marks that only the absolute limit removes** (Tern #25073). The tool runs A7 a second time with no absolute limit, and the other three limits stay. It counts each mark that this run finds and the main run misses. The absolute limit also sets the ends of an event, so the count includes marks lost by a shorter event.

For each night, the result gives the count and its share of the missed marks. For the set, it gives the two counts. This run is not a candidate, and nobody tunes a limit from it.

**The context test.** The tool reads the 30 s around each event. It divides the power from 0.5 to 8 Hz by the power from 16 to 32 Hz. The event stays if log10 of that ratio is above 0.9.

- The powers are sums over windows of 4 s with a step of 2 s. A window with an absent sample leaves the sums.
- At the two ends of the night, the 30 s stop at the end of the recording.
- An event with no full window leaves the list.

**The slope** (Tern #25073). The signal is that of the scored segments. The tool computes the power spectrum with Hann windows of 4 s and a step of 2 s. It takes the median over the windows of a night. A straight line then goes through log power against log frequency, from 2 to 30 Hz without 10 to 17 Hz. The slope is the negative of its gradient, as in the design note.

On made-up noise, A7 gave 4.5 false events per minute at slope 1.5, and 8.9 at slope 1.

## The expected result, stated before the read

- The paper gives F1 0.70 on C3-M2. A frontal pair with a small signal can only make the absolute limit harder.
- Thus the author expects more missed marks than false events, and L2 or L5 is the likely line to fail.
- `UNDERPOWERED` is possible. A published mean of an automatic count on this headband type is 1.01 events per minute. At that rate 240 min gives about 240 marks.

## What a result changes

- **PASS:** a proposal to Tern to use A7 for the spindle density of the page. That is its own unit. The grade is a ruling, not a result of this text.
- **FAIL:** the page keeps `heuristic`. Nobody changes a constant and reads this set again.

## Limits

- Eight persons, one device, N2 only. The study says nothing about deep sleep or a clinical montage.
- The experts marked chosen segments. The set does not state the rule of the choice.
- The set does not say if an expert saw the output of a detector. If an expert saw it, the agreement can read too high. The result text repeats these two sentences beside a pass.
- The marking program has a field `sigmaFreq`, 9 and 16. An expert possibly saw a filtered signal. If so, the marks are not marks on the raw signal, and the agreement can move up or down. The writer of the result repeats this limit beside each status, not only beside a pass.
- One read. No second read of this set for this question.

## Before the read

The selftest of the tool uses made-up files only, and its 48 checks pass. The detections as marks pass all lines. The same marks moved by 3 s fail L1, L2 and L3. L5 stays a pass there, because it reads only the count. Three times the marks fail L5.

Tern and one more bird read this text. Then come the stamp, the stamp check and the GO of Kestrel. After the stamp, one commit writes the path and the digest of this text into the tool. Until then the tool refuses to unpack and to run.

**The start.** The run starts from one clean commit, and the GO request names that commit. The tool does not check `tools/nsrr-eeg-ingest.mjs`, which loads the code, so the commit fixes that file.

The output goes to one new file outside the repo. The start refuses if that file is there, because the shell option `noclobber` is on. Thus a second start of the same command reads nothing. After a crash, the note with its own stamp names a new file.

The folder `<set>` comes from `--unpack` of this tool, under the same GO:

```sh
node tools/spindle-round2-score.mjs --unpack --archive <archive> --to <set>
mkdir /srv/data/prist2-run
set -o noclobber
node tools/spindle-round2-score.mjs --run --archive <archive> --set <set> --json > /srv/data/prist2-run/result.json
```
