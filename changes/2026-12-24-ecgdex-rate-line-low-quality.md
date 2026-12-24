---
bump: patch
type: added
brief: none
---

The ECGDex CVHR card now says when wrong seconds can stay in the heart-rate line.

- The filter that removes wrong seconds compares each part of a recording with the rest of it. When much of the recording is noise, the filter cannot see the noise. The card then shows a sentence. It shows when at least one third of the one-minute windows have a low beat quality. The line and the CVHR index do not change.
- The two limits are our own choice, from made-up signals only. The sentence also shows for some recordings with a correct line.
- The count of long-short intervals now goes up only when the interval got a new value. So the counts of the two causes together are never more than the count of corrected intervals. We know no recording where the count was wrong.
