---
bump: patch
type: fixed
brief: RESIDUE.md
---

WXT-19: eleven tools count and name the input that they did not read (Shrike 2127, 2140, 2129, 2176, 2190, 2204, 2202, 2158, 2199).

- `tools/corpus-tier.mjs` refuses a stated `--keep` or `--nas-min-files` that is blank or has no value. Before, a blank `--keep` read as 0 and tiered the whole corpus.
- `tools/estate-drift.mjs` names each vigil directory and file that its remote walk could not read. Each one makes the run a SHORTFALL.
- `tools/cpap-sa2-agreement.mjs` prints the subtrees that its SA2 walk could not enter.
- `tools/mask-h10-offset-bar.mjs` counts the directories that its walk could not list. A PASS over a tree with such a directory is a SHORTFALL.
- `tools/oxy-hr-bias.mjs` counts each file and night that legs 1, 2 and 3 skip, by cause. Leg 2 prints its count before the exit for no paired epochs.
- `tools/nsrr-aai-overlap.mjs`, `tools/nsrr-oxstat-validate.mjs` and `tools/nsrr-ahi-refit.mjs` count each record that they refuse or skip, by cause.
- `tools/ppg-fusion-e3.mjs` names why it dropped an H10 ECG file. A recording whose nearby ECG did not read is no longer reported as one that no ECG overlaps.
- `tools/ecg-template-xcorr-residual.mjs` counts an unreadable subtree once, also when three walks found it.
- `tools/consensus-dissent-core.mjs` prints a stream with no corrected count as unreported, not as 0 corrected.
