---
bump: patch
type: added
---
The spindle study Prist has its scoring tool, `tools/prist-score.mjs`, and its stamped pre-statement, `pre-statements/2026-12-23-prist-spindle-count.md`. The text asks if the spindle detections of EEGDex agree with the marks of expert 1 of the DREAMS Sleep Spindles Database. Two time-stamp services stamped the text before any read of a mark.

The tool applies the text and nothing else. It loads `eegdex-dsp.js` and refuses when its digest is not the stamped one. It prints counts and statistics only, and it never opens the closed files of the archive. Its self-test holds the known answers of the text on made-up input, and one test group requires them. The run waits for the GO of the coordinator. No file of the set is in this change.

Each run prints the full report with the credit of the set and its licence name. The self-test runs before each real run, and a red leg refuses the run. A refused run prints a verdict of the status NOT_RUN with the reason.
